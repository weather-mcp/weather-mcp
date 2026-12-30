/**
 * NOAA current conditions from a station report that is dated later than this computer's clock.
 *
 * Up to five minutes ahead is ordinary clock skew and reads "just now". Past that, the time line and a
 * warning say that the report is ahead; the station, its values and its heat or frostbite line stay,
 * because the server cannot tell a wrong report from a wrong clock. Only the sun is then not known.
 * Fixture builders follow tests/unit/noaa-raw-report-reading.test.ts (copied, not imported).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { ObservationResponse } from '../../src/types/noaa.js';
import { isSunUp } from '../../src/utils/astronomy.js';
import { formatInTimezoneWithZone } from '../../src/utils/timezone.js';
import { textOf } from '../helpers/toolResult.js';

const WASHINGTON = { latitude: 38.8951, longitude: -77.0364 };
/** 14:00 in Washington: the sun is up. */
const NOW = Date.parse('2026-08-13T18:00:00Z');
const MINUTE = 60_000;

/** A time so many milliseconds ahead of the clock; behind it when negative. */
const ahead = (ms: number): string => new Date(NOW + ms).toISOString();
const quantity = (unitCode: string, value: unknown) => ({ unitCode: `wmoUnit:${unitCode}`, value });

function observation(id: string, timestamp: string, more: object = {}): ObservationResponse {
  return {
    properties: {
      station: `https://api.weather.gov/stations/${id}`,
      timestamp,
      textDescription: '',
      temperature: quantity('degC', null),
      dewpoint: quantity('degC', null),
      windDirection: quantity('degree_(angle)', null),
      windSpeed: quantity('km_h-1', null),
      windGust: quantity('km_h-1', null),
      barometricPressure: quantity('Pa', null),
      visibility: quantity('m', 16090),
      relativeHumidity: quantity('percent', null),
      ...more,
    },
  } as unknown as ObservationResponse;
}

/** A decoded report; 35 °C and humid unless told otherwise. */
const decoded = (id: string, timestamp: string, tempC = 35, more: object = {}): ObservationResponse =>
  observation(id, timestamp, {
    temperature: quantity('degC', tempC), dewpoint: quantity('degC', tempC - 9), windDirection: quantity('degree_(angle)', 270),
    windSpeed: quantity('km_h-1', 10), barometricPressure: quantity('Pa', 101500), relativeHumidity: quantity('percent', 60), ...more,
  });

/** Three reports of a station with no decoded values, an hour apart, whose raw text reads as `groups`. */
const rawList = (id: string, groups: string, newestMs: number): ObservationResponse[] =>
  [0, 60, 120].map(older => {
    const timestamp = ahead(newestMs - older * MINUTE);
    const time = timestamp.slice(8, 10) + timestamp.slice(11, 13) + timestamp.slice(14, 16);
    return observation(id, timestamp, { rawMessage: `${id} ${time}Z ${groups}` });
  });

const HOT = '18005KT 10SM CLR 35/26 A2990 RMK AO2 T03500260';
const COLD = '31025KT 10SM CLR M25/M30 A2990 RMK AO2 T12501300';

/** Stations by id, nearest first, each with its reports, newest first. */
function buildNoaaFake(stations: Record<string, ObservationResponse[]>) {
  const ids = Object.keys(stations);
  return {
    getStations: vi.fn().mockResolvedValue({
      type: 'FeatureCollection',
      features: ids.map((id, index) => ({
        geometry: { type: 'Point', coordinates: [WASHINGTON.longitude, WASHINGTON.latitude + 0.05 * (index + 1)] },
        properties: { stationIdentifier: id, name: `${id} Field`, timeZone: 'America/New_York' },
      })),
    }),
    getOfficeStations: vi.fn().mockResolvedValue({ stations: [], failed: false }),
    getLatestObservation: vi.fn(async (id: string) => stations[id]![0]!),
    getObservations: vi.fn(async (id: string, _from: unknown, _to: unknown, limit: number) => {
      if (limit !== 3) throw new Error('failed');
      return { type: 'FeatureCollection', features: stations[id]! };
    }),
    getGridpointDataByCoordinates: vi.fn().mockResolvedValue({ properties: {} }),
  };
}

type Handler = typeof handleGetCurrentConditions | typeof handleGetWeatherSummary;
const TOOLS: Array<[string, Handler, Record<string, unknown>]> = [
  ['get_current_conditions', handleGetCurrentConditions, {}],
  ['get_weather_summary', handleGetWeatherSummary, { include: ['current'] }],
];

async function render(
  stations: Record<string, ObservationResponse[]>, handler: Handler = handleGetCurrentConditions, extra: Record<string, unknown> = {}
): Promise<string> {
  return textOf(
    await handler(
      { ...WASHINGTON, source: 'noaa', time_format: '24h', ...extra },
      buildNoaaFake(stations) as unknown as NOAAService,
      { getCurrentConditions: vi.fn(), getWeatherDescription: vi.fn() } as unknown as OpenMeteoService,
      { isAvailable: () => false } as unknown as NCEIService,
      {} as unknown as LocationStore,
      {} as unknown as GeocodingService
    )
  );
}

/** The date comes from the server's own formatter: its text differs between Node versions (G75, G365). */
const timeLine = (timestamp: string, age: string, format: '12h' | '24h' = '24h'): string =>
  `**Time:** ${formatInTimezoneWithZone(timestamp, 'America/New_York', 'medium', format)} (${age})`;
const WARNING =
  "⚠️ **This observation is dated later than this computer's clock**, so its age is unknown. The report's time or the clock is wrong. The observation may be old.";
const FULL_SUN = '*Estimated from temperature and humidity assuming full sun; thresholds vary with acclimatization.*';
const OVERCAST = 'but the sky was overcast at observation time, so actual heat stress is likely lower than estimated.';

const count = (text: string, line: string): number => text.split('\n').filter(l => l === line).length;
const riskLine = (text: string): string | undefined => text.split('\n').find(line => /^(🥵|🥶)/u.test(line));
const withoutTime = (text: string): string[] =>
  text.split('\n').filter(line => line !== '' && !line.startsWith('**Time:**') && line !== WARNING);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('a NOAA station report dated later than the clock', () => {
  const kinds: Array<[string, string, (newestMs: number) => ObservationResponse[]]> = [
    ['hot, in raw text', '🥵', ms => rawList('KAAA', HOT, ms)],
    ['cold, in raw text', '🥶', ms => rawList('KAAA', COLD, ms)],
    ['hot, decoded', '🥵', ms => [decoded('KAAA', ahead(ms))]],
  ];
  describe.each(TOOLS)('%s', (_tool, handler, extra) => {
    it.each(kinds)('20 minutes ahead, %s: the text says so, and all else is as for a report dated now', async (_kind, sign, reports) => {
      const text = await render({ KAAA: reports(20 * MINUTE) }, handler, extra);
      expect(count(text, timeLine(ahead(20 * MINUTE), "20 minutes ahead of this computer's clock"))).toBe(1);
      expect(count(text, WARNING)).toBe(1);
      expect(text).not.toContain('just now');

      const current = await render({ KAAA: reports(0) }, handler, extra);
      expect(current).toContain('(just now)');
      expect(riskLine(current)).toContain(sign);
      expect(riskLine(text)).toBe(riskLine(current));
      expect(withoutTime(text)).toEqual(withoutTime(current));
    });
  });

  it('puts the time, the warning and the values in that order', async () => {
    const text = await render({ KAAA: [decoded('KAAA', ahead(20 * MINUTE))] }, handleGetCurrentConditions, { time_format: '12h' });
    expect(text.split('\n').slice(2, 8)).toEqual([
      '**Station:** https://api.weather.gov/stations/KAAA',
      timeLine(ahead(20 * MINUTE), "20 minutes ahead of this computer's clock", '12h'),
      '',
      WARNING,
      '',
      '**Temperature:** 95°F',
    ]);
  });

  it.each<[number, string, number]>([
    [300_000, 'just now', 0],
    [300_001, "5 minutes ahead of this computer's clock", 1],
  ])('%i ms ahead reads "%s"', async (ms, age, warnings) => {
    const text = await render({ KAAA: [decoded('KAAA', ahead(ms))] });
    expect(count(text, timeLine(ahead(ms), age))).toBe(1);
    expect(count(text, WARNING)).toBe(warnings);
  });

  it('10 hours ahead, at midnight: the heat line stays and does not say that the sun was down', async () => {
    const later = ahead(600 * MINUTE);
    expect(isSunUp(WASHINGTON.latitude, WASHINGTON.longitude, new Date(later))).toBe(false);
    const text = await render({ KAAA: [decoded('KAAA', later)] });
    expect(count(text, timeLine(later, "10 hours ahead of this computer's clock"))).toBe(1);
    expect(riskLine(text)).toContain('🥵');
    expect(riskLine(text)).toContain(FULL_SUN);
    expect(text).not.toContain('the sun was down');
  });

  it('20 minutes ahead under an overcast sky: the cloud layer is of the same report, so the heat line still names it', async () => {
    const cloudLayers = [{ base: quantity('m', 1500), amount: 'OVC' }];
    const text = await render({ KAAA: [decoded('KAAA', ahead(20 * MINUTE), 35, { cloudLayers })] });
    expect(count(text, WARNING)).toBe(1);
    expect(riskLine(text)).toContain(OVERCAST);
  });

  it('sends the answer to no other station: the values are those of the same report dated now', async () => {
    const answer = (ms: number) => render({ KAAA: [decoded('KAAA', ahead(ms))], KBBB: [decoded('KBBB', ahead(-10 * MINUTE), 18)] });
    const text = await answer(20 * MINUTE);
    expect(text).toContain('**Station:** https://api.weather.gov/stations/KAAA');
    expect(text).toContain('**Temperature:** 95°F');
    expect(withoutTime(text)).toEqual(withoutTime(await answer(0)));
  });
});

describe('a report behind the clock, or with no time, reads as before', () => {
  const VALUES = [
    '',
    '**Temperature:** 64°F',
    '**Dewpoint:** 48°F',
    '**Humidity:** 60%',
    '**Wind:** 6 mph from 270°',
    '**Pressure:** 29.97 inHg (altimeter setting)',
    '**Visibility:** 10.0 miles (clear)',
  ];
  it.each<[string, string, string, string]>([
    ['3 hours old', ahead(-180 * MINUTE), timeLine(ahead(-180 * MINUTE), '3 hours ago'),
      '⚠️ **This observation is 3 hours old** — the station may have stopped reporting. Conditions may have changed substantially.'],
    ['undated', '', "**Time:** not readable in the station's report",
      '⚠️ **This observation has no readable time**, so its age is unknown. It may be old.'],
  ])('%s', async (_name, timestamp, time, warning) => {
    const text = await render({ KAAA: [decoded('KAAA', timestamp, 18)] });
    expect(text.split('\n---')[0]!.trimEnd().split('\n')).toEqual([
      '# Current Weather Conditions', '', '**Station:** https://api.weather.gov/stations/KAAA', time, '', warning, ...VALUES,
    ]);
  });
});
