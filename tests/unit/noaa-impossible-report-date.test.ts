/**
 * NOAA station reports dated on a day that the calendar does not have.
 *
 * `Date.parse` reads 31 November as 1 December, so such a report had an age that nobody sent. It counts
 * as a report with no readable time, in every reader of the list. The clock stands on the day that the
 * bad date rolls into: with any other clock the report is too old with or without the check (G272).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { ObservationResponse } from '../../src/types/noaa.js';
import { formatInTimezoneWithZone } from '../../src/utils/timezone.js';
import { formatNamedDateTimeInZone } from '../../src/utils/timezone.js';
import { textOf } from '../helpers/toolResult.js';

const WASHINGTON = { latitude: 38.8951, longitude: -77.0364 };
const NOW = '2026-12-01T19:00:00Z';
/** `Date.parse` reads it as 1 December, 40 minutes before the clock. */
const BAD_TIME = '2026-11-31T18:20:00Z';
const GOOD_TIME = '2026-12-01T17:48:00Z';

const quantity = (unitCode: string, value: unknown) => ({ unitCode: `wmoUnit:${unitCode}`, value });

/** A decoded report; hot enough for a heat line unless told otherwise. */
const report = (id: string, timestamp: string, tempC = 35): ObservationResponse =>
  ({
    properties: {
      station: `https://api.weather.gov/stations/${id}`,
      timestamp,
      textDescription: '',
      temperature: quantity('degC', tempC),
      dewpoint: quantity('degC', tempC - 9),
      windDirection: quantity('degree_(angle)', 270),
      windSpeed: quantity('km_h-1', 10),
      windGust: quantity('km_h-1', null),
      barometricPressure: quantity('Pa', 101500),
      visibility: quantity('m', 16090),
      relativeHumidity: quantity('percent', 60),
    },
  }) as unknown as ObservationResponse;

/** Stations by id, nearest first, each with its reports, newest first. */
function buildNoaaFake(stations: Record<string, ObservationResponse[]>) {
  return {
    getStations: vi.fn().mockResolvedValue({
      type: 'FeatureCollection',
      features: Object.keys(stations).map((id, index) => ({
        geometry: { type: 'Point', coordinates: [WASHINGTON.longitude, WASHINGTON.latitude + 0.05 * (index + 1)] },
        properties: { stationIdentifier: id, name: `${id} Field`, timeZone: 'America/New_York' },
      })),
    }),
    getOfficeStations: vi.fn().mockResolvedValue({ stations: [], failed: false }),
    getLatestObservation: vi.fn(async (id: string) => stations[id]![0]!),
    getObservations: vi.fn(async (id: string) => ({ type: 'FeatureCollection', features: stations[id]! })),
    getGridpointDataByCoordinates: vi.fn().mockResolvedValue({ properties: {} }),
  };
}

type Handler = typeof handleGetCurrentConditions | typeof handleGetWeatherSummary;
const TOOLS: Array<[string, Handler, Record<string, unknown>]> = [
  ['get_current_conditions', handleGetCurrentConditions, {}],
  ['get_weather_summary', handleGetWeatherSummary, { include: ['current'] }],
];

const render = async (stations: Record<string, ObservationResponse[]>, handler: Handler, extra: Record<string, unknown>): Promise<string> =>
  textOf(
    await handler(
      { ...WASHINGTON, source: 'noaa', time_format: '24h', ...extra },
      buildNoaaFake(stations) as unknown as NOAAService,
      { getCurrentConditions: vi.fn(), getWeatherDescription: vi.fn() } as unknown as OpenMeteoService,
      { isAvailable: () => false } as unknown as NCEIService,
      {} as unknown as LocationStore,
      {} as unknown as GeocodingService
    )
  );

/** The date comes from the server's own formatter: its text differs between Node versions (G75, G365). */
const timeLine = (timestamp: string, age: string): string =>
  `**Time:** ${formatInTimezoneWithZone(timestamp, 'America/New_York', 'medium', '24h')} (${age})`;
const WARNING = '⚠️ **This observation has no readable time**, so its age is unknown. It may be old.';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(NOW) });
});
afterEach(() => {
  vi.useRealTimers();
});

describe.each(TOOLS)('a newest report dated 31 November, through %s', (_tool, handler, extra) => {
  it('is shown with no time when no other report is there; the values and the heat line stay', async () => {
    const lines = (await render({ KAAA: [report('KAAA', BAD_TIME)] }, handler, extra)).split('\n');
    expect(lines).toContain("**Time:** not readable in the station's report");
    expect(lines).toContain(WARNING);
    expect(lines).toContain('**Temperature:** 95°F');
    expect(lines.filter(line => line.startsWith('🥵 **Heat stress (Extreme):**'))).toHaveLength(1);
    expect(lines.join('\n')).not.toMatch(/ ago\)|just now/);
  });

  it('gives way to a good report of the same station, with its true age', async () => {
    const text = await render({ KAAA: [report('KAAA', BAD_TIME), report('KAAA', GOOD_TIME, 18)] }, handler, extra);
    expect(text.split('\n')).toContain(timeLine(GOOD_TIME, '1.2 hours ago'));
    expect(text).toContain('**Temperature:** 64°F');
    expect(text).not.toContain(WARNING);
  });

  it('gives way to a good report of the next station, and the note says why', async () => {
    const text = await render({ KAAA: [report('KAAA', BAD_TIME)], KBBB: [report('KBBB', GOOD_TIME, 18)] }, handler, extra);
    expect(text).toContain('**Station:** https://api.weather.gov/stations/KBBB');
    expect(text.split('\n')).toContain(timeLine(GOOD_TIME, '1.2 hours ago'));
    expect(text).toContain('*Nearest station (KAAA) gave no readable observation time; showing KBBB Field (KBBB)');
  });
});

describe('a real date is read as before', () => {
  it.each([
    ['a leap day', '2028-02-29T18:20:00Z'],
    ['30 November', '2026-11-30T18:20:00Z'],
    ['1 December by its own offset, still 30 November in UTC', '2026-12-01T00:20:00+02:00'],
  ])('%s', async (_name, timestamp) => {
    vi.setSystemTime(Date.parse(timestamp) + 40 * 60_000);
    const text = await render({ KAAA: [report('KAAA', timestamp)] }, handleGetCurrentConditions, {});
    expect(text.split('\n')).toContain(timeLine(timestamp, '40 minutes ago'));
  });
});

describe('past weather with one report dated 31 November', () => {
  it('leaves that row out and counts it', async () => {
    const OLDER_TIME = '2026-11-30T17:48:00Z';
    const features = [report('KAAA', BAD_TIME, 25), report('KAAA', GOOD_TIME, 18), report('KAAA', OLDER_TIME, 10)];
    const text = textOf(
      await handleGetHistoricalWeather(
        { ...WASHINGTON, start_date: '2026-11-29', end_date: '2026-12-01', time_format: '24h' },
        { getHistoricalObservations: vi.fn().mockResolvedValue({ features }) } as unknown as NOAAService,
        { getHistoricalWeather: vi.fn(), getWeatherDescription: vi.fn() } as unknown as OpenMeteoService,
        {} as unknown as LocationStore,
        {} as unknown as GeocodingService
      )
    );
    expect(text).toContain('**Number of observations:** 2');
    expect(text).toContain("*1 observation in NOAA's answer could not be read and is not shown.*");
    const heading = (time: string): string => `## ${formatNamedDateTimeInZone(new Date(time), '24h', 'America/New_York')}`;
    const rows = text.split('\n').filter(line => /^## |\*\*Temperature:\*\*/.test(line));
    expect(rows).toEqual([heading(GOOD_TIME), '- **Temperature:** 64°F', heading(OLDER_TIME), '- **Temperature:** 50°F']);
  });
});
