/**
 * NOAA current conditions: the gust that NWS leaves out of a report whose wind it decoded, read from the
 * raw text of the same report. It is on the wind line, with a label, and nothing else uses it.
 *
 * Reports are recorded ones from api.weather.gov (December 2026), named by station and time; a changed or
 * made-up one says so. The clock stands 15 minutes after each report. Fixture builders follow
 * tests/unit/noaa-raw-report-reading.test.ts (copied, not imported).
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
import { textOf } from '../helpers/toolResult.js';

const PLACE = { latitude: 42.55, longitude: -92.4 };
const LABEL = ' (gust read from the raw text of the same report)';

const quantity = (unitCode: string, value: unknown, qualityControl = 'V') =>
  ({ unitCode: `wmoUnit:${unitCode}`, value, qualityControl });
const DROPPED = quantity('km_h-1', null, 'Z');

interface Recorded {
  id: string;
  at: string;
  text?: string;
  tempC?: number | null;
  dewC?: number | null;
  rh?: number | null;
  dir?: number | null;
  wind?: number | null;
  pressure?: number | null;
  windChill?: number | null;
}

function report(row: Recorded, more: object = {}): ObservationResponse {
  return {
    properties: {
      station: `https://api.weather.gov/stations/${row.id}`,
      timestamp: row.at,
      rawMessage: row.text,
      textDescription: 'Cloudy',
      temperature: quantity('degC', row.tempC ?? null),
      dewpoint: quantity('degC', row.dewC ?? null),
      windDirection: quantity('degree_(angle)', row.dir ?? null),
      windSpeed: quantity('km_h-1', row.wind ?? null),
      windGust: DROPPED,
      barometricPressure: quantity('Pa', row.pressure ?? null),
      visibility: quantity('m', 9660),
      relativeHumidity: quantity('percent', row.rh ?? null),
      windChill: quantity('degC', row.windChill ?? null),
      heatIndex: quantity('degC', null),
      ...more,
    },
  } as unknown as ObservationResponse;
}

const KALO: Recorded = {
  id: 'KALO', at: '2026-12-23T20:54:00+00:00', tempC: -5.6, dewC: -7.8, rh: 84.474607439206, dir: 320, wind: 33.48,
  pressure: 99490, windChill: -14.170947711191667,
  text: 'KALO 232054Z AUTO 32018G30KT 6SM -SN BR BKN019 OVC024 M06/M08 A2938 RMK AO2 PK WND 32035/1957 SNB26 SLP960 P0000 60001 T10561078 55004',
};
const KDVL: Recorded = {
  id: 'KDVL', at: '2026-12-23T06:56:00+00:00', tempC: -7.8, dewC: -10.6, rh: 80.303848053131, dir: 290, wind: 38.88,
  windChill: -17.68044087401691,
  text: 'KDVL 230656Z AUTO 29021G25KT 10SM OVC018 M08/M11 A2971 RMK AO2 PK WND 29028/0641 SNE50 SLP092 P0000 T10781106 FZRANO',
};
const KFFX: Recorded = {
  id: 'KFFX', at: '2026-12-24T03:35:00+00:00', tempC: 11, dewC: 9, rh: 87.476252351683, pressure: 98850,
  text: 'KFFX 240335Z AUTO 21018G30KT 4SM RA BR SCT012 BKN027 OVC039 11/09 A2919 RMK AO2 PK WND 20030/30 PRESRR',
};
const KPHT: Recorded = {
  id: 'KPHT', at: '2026-12-24T05:15:00+00:00', tempC: 1, dewC: -4, rh: 69.270470217067, wind: 11.16, pressure: 100950,
  text: 'KPHT 240515Z AUTO VRB06G21KT 260V320 10SM OVC035 01/M04 A2981 RMK A01',
};
const KFOK: Recorded = {
  id: 'KFOK', at: '2026-12-24T23:00:00+00:00', tempC: 16.1, dewC: 16.1, rh: 100, dir: 220, wind: 18.36, pressure: 100480,
  text: 'KFOK 242300Z 22010G37KT 3SM -RA BR OVC004 16/16 A2967 RMK AO2 P0000 T01610161',
};
const KALO_LINE = `**Wind:** 21 mph from 320°, gusting to 34 mph${LABEL}`;

const withoutText = (body: ObservationResponse): ObservationResponse =>
  ({ ...body, properties: { ...body.properties, rawMessage: undefined } });

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

interface Bodies {
  id: string;
  latest: ObservationResponse;
  /** The station's list, newest first. Left out: `latest` alone. */
  list?: ObservationResponse[];
  /** The point has no station, and the station is one of the forecast office. */
  office?: true;
  gridpoint?: object;
}

function fake({ id, latest, list = [latest], office, gridpoint = {} }: Bodies) {
  const station = {
    geometry: { type: 'Point', coordinates: [PLACE.longitude, PLACE.latitude + 0.05] },
    properties: { stationIdentifier: id, name: 'Alpha Field', timeZone: 'America/Chicago' },
  };
  return {
    getStations: vi.fn().mockResolvedValue({ type: 'FeatureCollection', features: office ? [] : [station] }),
    getOfficeStations: vi.fn().mockResolvedValue({ stations: office ? [station] : [], failed: false }),
    getLatestObservation: vi.fn().mockResolvedValue(latest),
    getObservations: vi.fn().mockResolvedValue({ type: 'FeatureCollection', features: list }),
    getGridpointDataByCoordinates: vi.fn().mockResolvedValue({ properties: gridpoint }),
  };
}

type Handler = typeof handleGetCurrentConditions | typeof handleGetWeatherSummary;

async function render(
  noaa: ReturnType<typeof fake>, extra: Record<string, unknown> = {}, handler: Handler = handleGetCurrentConditions
): Promise<string> {
  return textOf(
    await handler(
      { ...PLACE, source: 'noaa', ...extra },
      noaa as unknown as NOAAService,
      { getCurrentConditions: vi.fn(), getWeatherDescription: vi.fn() } as unknown as OpenMeteoService,
      { isAvailable: () => false } as unknown as NCEIService,
      {} as unknown as LocationStore,
      {} as unknown as GeocodingService
    )
  );
}

const clock = (at: string, minutesAfter = 15): void => {
  vi.setSystemTime(Date.parse(at) + minutesAfter * 60_000);
};
const windLines = (text: string): string[] => text.split('\n').filter(line => line.startsWith('**Wind:**'));
const otherLines = (text: string): string[] => text.split('\n').filter(line => !line.startsWith('**Wind:**'));

describe('NOAA gust from the raw text beside a decoded wind', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    clock(KALO.at);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each<[string, Handler, Record<string, unknown>, string]>([
    ['imperial', handleGetCurrentConditions, {}, KALO_LINE],
    ['metric', handleGetCurrentConditions, { units: 'metric' }, `**Wind:** 33 km/h from 320°, gusting to 55 km/h${LABEL}`],
    ['the summary', handleGetWeatherSummary, { include: ['current'] }, KALO_LINE],
  ])('%s: the gust with its label, and every other line as without the text (KALO 232054Z)', async (_label, handler, extra, line) => {
    const body = report(KALO);
    const text = await render(fake({ id: 'KALO', latest: body }), extra, handler);
    const before = await render(fake({ id: 'KALO', latest: withoutText(body) }), extra, handler);

    expect(windLines(text)).toEqual([line]);
    expect(windLines(before)).toEqual([line.slice(0, line.indexOf(', gusting'))]);
    expect(otherLines(text)).toEqual(otherLines(before));
  });

  it('shows the gust of a variable wind, with no direction (KPHT 240515Z)', async () => {
    clock(KPHT.at);
    const text = await render(fake({ id: 'KPHT', latest: report(KPHT) }));
    expect(windLines(text)).toEqual([`**Wind:** 7 mph, gusting to 24 mph${LABEL}`]);
  });

  it('has no limit on the gap between wind and gust (KFOK 242300Z)', async () => {
    clock(KFOK.at);
    const text = await render(fake({ id: 'KFOK', latest: report(KFOK) }));
    expect(windLines(text)).toEqual([`**Wind:** 11 mph from 220°, gusting to 43 mph${LABEL}`]);
  });

  describe('the whole answer equals the one without the text', () => {
    const NO_WIND = '**Wind:** NWS gives no readable wind speed for this report';
    const same = async (row: Recorded, more: object, line: string): Promise<void> => {
      clock(row.at);
      const body = report(row, more);
      const text = await render(fake({ id: row.id, latest: body }));
      expect(windLines(text)).toEqual([line]);
      expect(text).toBe(await render(fake({ id: row.id, latest: withoutText(body) })));
    };

    it('when NWS gives a gust, also when the text has another one (made up: 25 kt)', () =>
      same(KALO, { windGust: quantity('km_h-1', 46.44, 'C') }, '**Wind:** 21 mph from 320°, gusting to 29 mph'));
    it('when the gust is not above 1.2 times the wind (KDVL 230656Z)', () =>
      same(KDVL, {}, '**Wind:** 24 mph from 290°'));
    it('when NWS gives no wind (KFFX 240335Z)', () => same(KFFX, {}, NO_WIND));
    it('when the gust has a wrong type (made up)', () => same(KALO, { windGust: '45' }, '**Wind:** 21 mph from 320°'));
    it('when the value of the gust has a wrong type (made up)', () =>
      same(KALO, { windGust: quantity('km_h-1', '45', 'Z') }, '**Wind:** 21 mph from 320°'));
    it('when the wind has a wrong type (made up)', () => same(KALO, { windSpeed: '45' }, NO_WIND));
    it('when the report names another station than the one asked (made up)', () =>
      same(KALO, { station: 'https://api.weather.gov/stations/KBBB' }, '**Wind:** 21 mph from 320°'));
  });

  it('takes the text of the list entry that is shown when `latest` has no values', async () => {
    const latest = report({ id: 'KALO', at: '2026-12-23T21:00:00+00:00' });
    const text = await render(fake({ id: 'KALO', latest, list: [latest, report(KALO)] }));
    expect(windLines(text)).toEqual([KALO_LINE]);
  });

  it('holds for a station of the forecast office', async () => {
    const text = await render(fake({ id: 'KALO', latest: report(KALO), office: true }));
    expect(windLines(text)).toEqual([KALO_LINE]);
  });

  it('puts no label on a report that is read from its raw text as a whole (values taken out)', async () => {
    const empty = { temperature: DROPPED, dewpoint: DROPPED, windSpeed: DROPPED, windDirection: DROPPED, barometricPressure: DROPPED };
    const older = { ...KALO, at: '2026-12-23T19:54:00+00:00', text: KALO.text?.replace('232054Z', '231954Z') };
    const list = [report(KALO, empty), report(older, empty)];
    const text = await render(fake({ id: 'KALO', latest: list[0], list }));
    expect(text).toContain('NWS gives no decoded values for this station report.');
    expect(windLines(text)).toEqual(['**Wind:** 21 mph from 320°, gusting to 34 mph']);
  });

  describe('beside a warning about the time of the report', () => {
    it.each<[string, number, string]>([
      ['3 hours old', 180, '**This observation is 3 hours old**'],
      ['20 minutes ahead of the clock', -20, 'ahead of'],
    ])('%s: the warning and the gust', async (_label, minutes, warning) => {
      clock(KALO.at, minutes);
      const text = await render(fake({ id: 'KALO', latest: report(KALO) }));
      expect(text).toContain(warning);
      expect(windLines(text)).toEqual([KALO_LINE]);
    });

    it('no readable time: no gust', async () => {
      const body = report({ ...KALO, at: '' });
      const text = await render(fake({ id: 'KALO', latest: body, list: [] }));
      expect(text).toContain('no readable time');
      expect(windLines(text)).toEqual(['**Wind:** 21 mph from 320°']);
    });
  });

  describe('nothing is computed from the gust', () => {
    // Made up, in the form of the recorded ones
    const cold: Recorded = {
      id: 'KALO', at: '2026-12-23T20:54:00+00:00', tempC: -25, dewC: -30, rh: 62, dir: 310, wind: 18.36, pressure: 101250,
      text: 'KALO 232054Z AUTO 31010G38KT 10SM CLR M25/M30 A2990 RMK AO2 T12501300',
    };
    const hot: Recorded = {
      id: 'KALO', at: '2026-08-13T18:54:00+00:00', tempC: 35, dewC: 26, rh: 60, dir: 180, wind: 9.36, pressure: 101250,
      text: 'KALO 131854Z AUTO 18005G25KT 10SM CLR 35/26 A2990 RMK AO2 T03500260',
    };
    const redFlag = { redFlagThreatIndex: { values: [{ validTime: '2026-12-23T12:00:00+00:00/P1D', value: 60 }] } };

    it.each<[string, Recorded, RegExp, Record<string, unknown>]>([
      ['the frostbite line', cold, /^🥶 \*\*Frostbite risk \(/m, {}],
      ['the heat line', hot, /^🥵 \*\*Heat stress \(/m, {}],
      ['the fire weather section', KALO, /Red Flag Threat:\*\* 60 /, { include_fire_weather: true }],
    ])('%s is the same', async (_label, row, expected, extra) => {
      clock(row.at);
      const body = report(row);
      const text = await render(fake({ id: 'KALO', latest: body, gridpoint: redFlag }), extra);
      const before = await render(fake({ id: 'KALO', latest: withoutText(body), gridpoint: redFlag }), extra);
      expect(before).toMatch(expected);
      expect(windLines(text)[0]).toContain(LABEL);
      expect(windLines(before)[0]).not.toContain('gust');
      expect(otherLines(text)).toEqual(otherLines(before));
    });
  });

  it('leaves the cached body as it is, and gives the same answer twice', async () => {
    const body = deepFreeze(report(KALO));
    const noaa = fake({ id: 'KALO', latest: body });
    const first = await render(noaa);
    expect(windLines(first)).toEqual([KALO_LINE]);
    expect(await render(noaa)).toBe(first);
  });

  it('makes no request more than without the text', async () => {
    const [noaa, plain] = [report(KALO), withoutText(report(KALO))].map(latest => fake({ id: 'KALO', latest }));
    expect(windLines(await render(noaa))).toEqual([KALO_LINE]);
    await render(plain);
    const calls = (one: ReturnType<typeof fake>) => Object.values(one).map(method => method.mock.calls);
    expect(calls(noaa)).toEqual(calls(plain));
  });
});
