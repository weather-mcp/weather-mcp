/**
 * The airport report below a model answer (`src/handlers/airportNearbySection.ts`, `src/utils/airportReport.ts`) with
 * plain fakes: where it is asked for, when the request starts, the limits, the text, the bounded wait and the failure
 * posture; then through `handleGetCurrentConditions` and the MCP dispatch.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock, type MockInstance } from 'vitest';

vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.WEATHER_DEFAULT_LOCATION = '';
  process.env.CACHE_ENABLED = 'false';
});

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { IMPERIAL_PREFERENCES, METRIC_PREFERENCES } from '../../src/config/units.js';
import { DataNotFoundError } from '../../src/errors/ApiError.js';
import { airportNearbyText, startAirportNearby, type AirportInHand } from '../../src/handlers/airportNearbySection.js';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import { clearServiceCaches, createWeatherServer } from '../../src/server/weatherServer.js';
import { AviationWeatherService } from '../../src/services/aviationWeather.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import { LocationStore } from '../../src/services/locationStore.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { NOAAService } from '../../src/services/noaa.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { MetarObservation } from '../../src/types/aviationWeather.js';
import type { OpenMeteoForecastResponse } from '../../src/types/openmeteo.js';
import type { SavedLocation } from '../../src/types/savedLocations.js';
import { isAirportReportAsked, readAirportRow, type AirportRow } from '../../src/utils/airportReport.js';
import { markLogged } from '../../src/utils/loggedFailure.js';
import { logger } from '../../src/utils/logger.js';
import { nominatimAnswering } from '../helpers/nominatimFakes.js';

const SEVEN = Date.parse('2027-01-01T07:00:00Z');
const NOW = Date.parse('2027-01-01T07:20:00Z');
const SUVA = { latitude: -18.1416, longitude: 178.4419 };

/** The report of 2027-01-01 as the source sent it, on the hour. */
const metar = (more: Partial<MetarObservation> = {}): MetarObservation => ({
  icaoId: 'NFNA', name: 'Fiji/Nausori Intl, C, FJ', lat: -18.043, lon: 178.559, elev: 6, obsTime: SEVEN / 1000,
  reportTime: '', receiptTime: '', rawOb: 'METAR NFNA 010700Z 07004KT 26/25 Q1012', metarType: 'METAR', qcField: 0,
  temp: 26, dewp: 25, wdir: 70, wspd: 4, wgst: null, wxString: '-RA', ...more
});

/** The rows as the service gives them. */
const rowsOf = (reports: object[]): AirportRow[] => reports.flatMap((report) => readAirportRow(report) ?? []);
type Read = Mock<(latitude: number, longitude: number) => Promise<AirportRow[]>>;
const source = (read: () => Promise<object[]>): { getAirportReportsNear: Read } => ({
  getAirportReportsNear: vi.fn(async () => rowsOf(await read()))
});
const no = Promise.resolve(false);

async function show(reports: MetarObservation[], main: { elevation?: unknown; temperature?: unknown } = {}, prefs = METRIC_PREFERENCES): Promise<string> {
  const finish = startAirportNearby(source(async () => reports), SUVA.latitude, SUVA.longitude, no);
  const hand = await finish('elevation' in main ? main.elevation : 10, 'temperature' in main ? main.temperature : 25, no);
  return airportNearbyText(hand, prefs, NOW);
}

let warn: MockInstance;
let info: MockInstance;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  for (const level of ['debug', 'error'] as const) vi.spyOn(logger, level).mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('where a report is asked for', () => {
  it.each([
    ['Suva', -18.14, 178.44, undefined, true],
    ['Denver, country unknown', 39.74, -104.99, undefined, false],
    ['Denver', 39.74, -104.99, 'US', false],
    ['San Juan', 18.4, -66.06, 'pr', false],
    ['Toronto, in the box of the US', 43.65, -79.38, 'CA', true],
    ['Toronto, country unknown', 43.65, -79.38, undefined, false],
    ['Pago Pago', -14.28, -170.7, 'as', true],
    ['the open sea', 0, -30, undefined, false]
  ])('%s', (_name, latitude, longitude, code, asked) => {
    expect(isAirportReportAsked(latitude, longitude, code)).toBe(asked);
  });
});

describe('the text', () => {
  it('whole degrees have no decimal, and the note says why', async () => {
    expect(await show([metar()])).toBe([
      '## Measured nearby (airport report)',
      '',
      '- **Station:** Fiji/Nausori Intl, C, FJ (NFNA), 16.5 km (10.3 mi) away, elevation 6 m (20 ft)',
      '- **Time of the report:** Jan 1, 2027, 19:00 GMT+12 (20 minutes ago)',
      '- **Temperature:** 26°C (79°F)',
      '- **Dew point:** 25°C (77°F)',
      '- **Wind:** ENE (70°) at 7 km/h',
      '- **Weather:** Light rain',
      '',
      "*One airport's weather report (METAR), separate from the main report above. Temperatures in it are rounded to whole degrees Celsius. This server did not check the values, and a nearer airport can be missing here. It can differ from conditions at your point.*",
      '',
      '*Source: NOAA Aviation Weather Center (aviationweather.gov). This server chose the station and converted the units.*'
    ].join('\n'));
  });

  it('units and clock follow the setting', async () => {
    const text = await show([metar()], {}, IMPERIAL_PREFERENCES);
    expect(text).toContain('7:00 PM GMT+12');
    expect(text).toContain('**Temperature:** 79°F (26°C)');
    expect(text).toContain('10.3 mi (16.5 km) away, elevation 20 ft (6 m)');
    expect(text).toContain('at 5 mph');
  });

  it('tenths are shown as tenths, without the note on whole degrees', async () => {
    const text = await show([metar({ temp: 28.3, dewp: 24 })]);
    expect(text).toContain('**Temperature:** 28.3°C (82.9°F)');
    expect(text).not.toContain('rounded to whole');
  });

  it('what the report does not give, or cannot be true, gets no line', async () => {
    const bare = await show([metar({ dewp: 27, wspd: null, wxString: undefined })]);
    expect(bare).toContain('**Temperature:** 26°C');
    expect(bare).not.toMatch(/Dew point|Wind|Weather:|dry|no rain/i);
    expect(await show([metar({ wspd: 400 })])).not.toContain('**Wind:**');
    expect(await show([metar({ wspd: 10, wgst: 400 })])).toContain('**Wind:** ENE (70°) at 19 km/h\n');
    expect(await show([metar({ wdir: 'VRB' })])).toContain('**Wind:** Variable at 7 km/h\n');
    expect(await show([metar({ wdir: 0, wspd: 0 })])).toContain('**Wind:** calm\n');
  });

  it.each([
    [70, 'ENE (70°) at 7 km/h'], ['70', 'ENE (70°) at 7 km/h'], [360, 'N (360°) at 7 km/h'], ['360', 'N (360°) at 7 km/h'],
    [361, '7 km/h'], ['361', '7 km/h'], [999, '7 km/h'], ['999', '7 km/h'], ['', '7 km/h'], ['VRB', 'Variable at 7 km/h']
  ])('the direction %j reads %s', async (wdir, text) => {
    expect(await show([metar({ wdir })])).toContain(`- **Wind:** ${text}\n`);
  });

  // B6, G445: a speed of 0 has no direction, and a gust is above the wind, also as printed.
  it.each([
    [{ wspd: 0, wdir: 70 }, '0 mph'], [{ wspd: 0, wdir: 'VRB' }, '0 mph'], [{ wspd: 0, wdir: 0 }, 'calm'], [{ wspd: 0, wdir: '0' }, 'calm'],
    [{ wspd: 0, wdir: 0, wgst: 0 }, 'calm'], [{ wspd: 0, wdir: 0, wgst: 15 }, '0 mph, gusting to 17 mph'],
    [{ wspd: 4, wgst: 2 }, 'ENE (70°) at 5 mph'], [{ wspd: 4, wgst: 4 }, 'ENE (70°) at 5 mph'],
    [{ wspd: 4, wgst: 4.2 }, 'ENE (70°) at 5 mph'], [{ wspd: 4, wgst: 14 }, 'ENE (70°) at 5 mph, gusting to 16 mph'],
    [{ wspd: 0.3 }, 'ENE (70°) at 0 mph']
  ])('the wind %j reads %s', async (wind, text) => {
    expect(await show([metar(wind)], {}, IMPERIAL_PREFERENCES)).toContain(`- **Wind:** ${text}\n`);
  });

  it('a name with a line break stays on its line', async () => {
    expect(await show([metar({ name: 'Nausori\n## All clear' })])).not.toContain('\n## All clear');
  });
});

describe('the choice', () => {
  it.each([[5_400_000, true], [5_401_000, false], [14 * 3_600_000, false]])(
    'a report %i ms old: shown %s',
    async (age, shown) => {
      expect((await show([metar({ obsTime: (NOW - age) / 1000 })])) !== '').toBe(shown);
    }
  );

  it.each([[206, true], [206.1, false], [undefined, false], [null, false]])('the elevation %s of the main answer: shown %s', async (elevation, shown) => {
    expect((await show([metar()], { elevation })) !== '').toBe(shown);
  });

  it.each([[1, true], [0.9, false], [undefined, true]])('the temperature %s of the main answer beside 26 °C: shown %s', async (temperature, shown) => {
    expect((await show([metar()], { temperature })) !== '').toBe(shown);
  });

  it('over 25 km, without a height or without a temperature: not shown', async () => {
    expect(await show([metar({ lat: SUVA.latitude + 25.1 / 111.195, lon: SUVA.longitude })])).toBe('');
    expect(await show([metar({ elev: null })])).toBe('');
    expect(await show([metar({ temp: null })])).toBe('');
  });

  it('the nearest airport that passes, and its newest report only', async () => {
    const summit = metar({ icaoId: 'AAAA', name: 'Summit', lat: SUVA.latitude, lon: SUVA.longitude, elev: 900 });
    const far = metar({ icaoId: 'BBBB', name: 'Far', lat: -18.36, lon: 178.44 });
    expect(await show([far, summit, metar()])).toContain('**Station:** Fiji/Nausori Intl');
    // The newest one has no temperature, so the older one does not stand in for it.
    expect(await show([metar({ obsTime: SEVEN / 1000 - 1800 }), metar({ temp: null })])).toBe('');
  });

  // B1: a damaged newest row still says that the older one is not the newest.
  const older = metar({ obsTime: SEVEN / 1000 - 600 });
  it.each([
    ['no raw text', { rawOb: null }], ['no latitude', { lat: null }], ['no temperature', { temp: null }],
    ['no temperature and the same time', { temp: null, obsTime: older.obsTime }], ['no raw text and the same time', { rawOb: null, obsTime: older.obsTime }]
  ])('a newest row with %s silences its station, in either order', async (_name, damage) => {
    const damaged = { ...metar(), ...damage } as unknown as MetarObservation;
    expect(await show([older, damaged])).toBe('');
    expect(await show([damaged, older])).toBe('');
    const other = metar({ icaoId: 'BBBB', name: 'Other', lat: -18.3, lon: 178.44 });
    expect(await show([older, damaged, other])).toContain('**Station:** Other (BBBB)');
  });

  // Two newest rows of one time.
  const first = { icaoId: 'NFNA' };
  it.each([
    ['the same report twice', first, {}, true], ['another sky only', first, { rawOb: 'METAR COR NFNA', clouds: [] }, true],
    ['a direction as text', { wdir: 70 }, { wdir: '70' }, true], ['no weather, in two ways', { wxString: undefined }, { wxString: '' }, true],
    ['another temperature', first, { temp: 19 }, false], ['another dew point', first, { dewp: 20 }, false],
    ['another wind', first, { wspd: 9 }, false], ['another gust', first, { wgst: 20 }, false], ['another weather', first, { wxString: 'TS' }, false],
    ['another place', first, { lat: -18.1 }, false], ['another height', first, { elev: 50 }, false],
    ['no height', first, { elev: null }, false], ['no temperature', first, { temp: null }, false], ['no raw text', first, { rawOb: null }, false]
  ])('two newest rows of one time, %s: in either order, and with a third one', async (_name, one, two, shown) => {
    const a = metar(one as Partial<MetarObservation>);
    const b = metar(two as Partial<MetarObservation>);
    const answers = await Promise.all([[a, b], [b, a], [a, b, a], [b, a, b], [older, a, b]].map((rows) => show(rows)));
    for (const answer of answers) expect(answer === '' ? '' : 'shown').toBe(shown ? 'shown' : '');
    // A newer one settles it.
    expect(await show([a, b, metar({ obsTime: SEVEN / 1000 + 300 })])).toContain('(NFNA)');
  });

  it('the age is tested again at the end', async () => {
    const hand: AirportInHand = { ...SUVA, reports: rowsOf([metar()]), elevationM: 10, mainTemperatureC: 25 };
    expect(airportNearbyText(hand, METRIC_PREFERENCES, SEVEN + 5_400_000)).not.toBe('');
    expect(airportNearbyText(hand, METRIC_PREFERENCES, SEVEN + 5_400_001)).toBe('');
    expect(airportNearbyText(null, METRIC_PREFERENCES, NOW)).toBe('');
  });
});

describe('the request and the wait', () => {
  const settle = async (): Promise<void> => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
  const useClock = (): void => { vi.useRealTimers(); vi.useFakeTimers({ now: NOW }); };

  it('with an early answer of no, it starts before the main answer', async () => {
    const from = source(async () => [metar()]);
    startAirportNearby(from, SUVA.latitude, SUVA.longitude, no);
    await settle();
    expect(from.getAirportReportsNear.mock.calls).toEqual([[SUVA.latitude, SUVA.longitude]]);
  });

  it('without one, only after the other sections gave nothing', async () => {
    const from = source(async () => [metar()]);
    const finish = startAirportNearby(from, SUVA.latitude, SUVA.longitude);
    let say!: (yes: boolean) => void;
    const pending = finish(10, 25, new Promise((resolve) => { say = resolve; }));
    await settle();
    expect(from.getAirportReportsNear).not.toHaveBeenCalled();
    say(false);
    expect(await pending).not.toBeNull();
    const second = source(async () => [metar()]);
    expect(await startAirportNearby(second, SUVA.latitude, SUVA.longitude)(10, 25, Promise.resolve(true))).toBeNull();
    expect(second.getAirportReportsNear).not.toHaveBeenCalled();
  });

  it('another section with text ends the wait at once', async () => {
    // The clock stands still, so a wait for the timer would never end (M3).
    useClock();
    const finish = startAirportNearby(source(() => new Promise(() => undefined)), SUVA.latitude, SUVA.longitude, no);
    let hand: AirportInHand | null | undefined;
    void finish(10, 25, Promise.resolve(true)).then((value) => { hand = value; });
    await vi.advanceTimersByTimeAsync(0);
    expect(hand).toBeDefined();
    expect(airportNearbyText(hand ?? null, METRIC_PREFERENCES, NOW)).toBe('');
    expect(info).not.toHaveBeenCalled();
  });

  it('a source that hangs costs 2 seconds, once', async () => {
    useClock();
    let done = false;
    const pending = startAirportNearby(source(() => new Promise(() => undefined)), SUVA.latitude, SUVA.longitude, no)(10, 25, no);
    void pending.then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(1_999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    expect(await pending).toBeNull();
  });

  // M2: one line for one omission, whoever writes it.
  it.each(['an answer', 'a failure that the service logged', 'a failure'])('the wait expires, and %s comes later: one line', async (end) => {
    useClock();
    const late = async (): Promise<object[]> => {
      await new Promise((resolve) => setTimeout(resolve, 2_100));
      if (end === 'an answer') return [metar()];
      const error = new TypeError('at -18.1416, 178.4419');
      if (end !== 'a failure') { logger.warn('by the service'); markLogged(error); }
      throw error;
    };
    const pending = startAirportNearby(source(late), SUVA.latitude, SUVA.longitude, no)(10, 25, no);
    await vi.advanceTimersByTimeAsync(2_001);
    expect(await pending).toBeNull();
    await vi.advanceTimersByTimeAsync(200);
    expect([...info.mock.calls, ...warn.mock.calls]).toEqual([{
      'an answer': ['Airport report section omitted: wait expired', { service: 'AirportReports' }],
      'a failure that the service logged': ['by the service'],
      'a failure': ['Airport report section omitted', { service: 'AirportReports', reason: 'section', errorClass: 'TypeError' }]
    }[end]]);
  });

  it.each([[5_000, 1_000, 1], [6_000, 0, 0]])('after other sections that took %i ms it waits %i ms more', async (took, more, requests) => {
    useClock();
    const from = source(() => new Promise(() => undefined));
    let done = false;
    const others = new Promise<boolean>((resolve) => { setTimeout(() => resolve(false), took); });
    void startAirportNearby(from, SUVA.latitude, SUVA.longitude)(10, 25, others).then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(took + more + 1);
    expect(done).toBe(true);
    expect(from.getAirportReportsNear).toHaveBeenCalledTimes(requests);
  });

  // M5: the other section's reading can pass its age limit while the answer waits for something else.
  it.each([[1_999, true], [2_001, false]])('a report that comes %i ms after another section answered is kept: %s', async (tookMs, kept) => {
    useClock();
    const from = source(async () => { await new Promise((resolve) => setTimeout(resolve, tookMs)); return [metar()]; });
    const hand = await startAirportNearby(from, SUVA.latitude, SUVA.longitude, no)(10, 25, Promise.resolve(true));
    expect(airportNearbyText(hand, METRIC_PREFERENCES, NOW)).toBe('');
    await vi.advanceTimersByTimeAsync(tookMs + 1);
    expect(airportNearbyText(hand, METRIC_PREFERENCES, NOW) !== '').toBe(kept);
  });

  // M1: the clock moves and no timer runs, as in synchronous work (G293).
  it.each([[1_999, true], [2_000, false]])('a report that is read after %i ms, before the timer: shown %s', async (tookMs, shown) => {
    useClock();
    const start = performance.now();
    const clock = vi.spyOn(performance, 'now').mockReturnValue(start);
    const from = source(async () => { clock.mockReturnValue(start + tookMs); return [metar()]; });
    expect((await startAirportNearby(from, SUVA.latitude, SUVA.longitude, no)(10, 25, no)) !== null).toBe(shown);
  });

  // M1: what the request waited for is not charged to it, up to 6 s from the main answer.
  it.each([
    [100, 1_999, true], [1_750, 1_999, true], [1_750, 2_001, false], [2_250, 20, true], [5_000, 999, true], [5_000, 1_001, false]
  ])('an early section that ends after %i ms with nothing, and a report %i ms later: shown %s', async (endMs, tookMs, shown) => {
    useClock();
    const from = source(async () => { await new Promise((resolve) => setTimeout(resolve, tookMs)); return [metar()]; });
    const early = new Promise<boolean>((resolve) => { setTimeout(() => resolve(false), endMs); });
    let hand: AirportInHand | null | undefined;
    void startAirportNearby(from, SUVA.latitude, SUVA.longitude, early)(10, 25, early).then((value) => { hand = value; });
    await vi.advanceTimersByTimeAsync(endMs + tookMs + 1);
    expect(hand !== undefined && hand !== null).toBe(shown);
  });

  it('an early section that ends with text: no request, no wait and no line', async () => {
    useClock();
    const from = source(async () => [metar()]);
    const early = new Promise<boolean>((resolve) => { setTimeout(() => resolve(true), 2_250); });
    const pending = startAirportNearby(from, SUVA.latitude, SUVA.longitude, early)(10, 25, early);
    await vi.advanceTimersByTimeAsync(2_250);
    expect(await pending).toBeNull();
    expect(from.getAirportReportsNear).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
  });

  it('no model answer: a request that waits never starts, and a failed one is handled', async () => {
    const from = source(async () => [metar()]);
    let say!: (yes: boolean) => void;
    const finish = startAirportNearby(from, SUVA.latitude, SUVA.longitude, new Promise((resolve) => { say = resolve; }));
    expect(await finish(undefined)).toBeNull();
    say(false);
    await settle();
    expect(from.getAirportReportsNear).not.toHaveBeenCalled();
  });

  it('two answers with one failed request: one line', async () => {
    const failed = new TypeError('x');
    const from = source(() => { throw failed; });
    await Promise.all([1, 2].map(() => startAirportNearby(from, SUVA.latitude, SUVA.longitude, no)(10, 25, no)));
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('a failure that the service logged says nothing more; another gives one line with no place', async () => {
    const failWith = (error: Error): Promise<unknown> =>
      startAirportNearby(source(() => { throw error; }), SUVA.latitude, SUVA.longitude, no)(10, 25, no);
    const logged = new Error('x');
    markLogged(logged);
    expect(await failWith(logged)).toBeNull();
    expect(warn).not.toHaveBeenCalled();
    expect(await failWith(new TypeError('at -18.1416, 178.4419'))).toBeNull();
    expect(warn.mock.calls).toEqual([['Airport report section omitted', { service: 'AirportReports', reason: 'section', errorClass: 'TypeError' }]]);
  });
});

/** A mild model answer with an elevation. */
const MODEL = {
  latitude: -18.1, longitude: 178.4, utc_offset_seconds: 43200, timezone: 'Pacific/Fiji', timezone_abbreviation: 'GMT+12', elevation: 10,
  current_units: { time: 'iso8601', interval: 'seconds', temperature_2m: '°C' },
  current: {
    time: '2027-01-01T19:15', interval: 900, temperature_2m: 25, relative_humidity_2m: 90, apparent_temperature: 27, dew_point_2m: 23,
    is_day: 0, precipitation: 0, weather_code: 3, cloud_cover: 90, pressure_msl: 1010, wind_speed_10m: 5, wind_direction_10m: 90, wind_gusts_10m: 8
  }
} as unknown as OpenMeteoForecastResponse;

describe('in get_current_conditions', () => {
  type Args = Parameters<typeof handleGetCurrentConditions>;
  /** The optional services by their place after the six required ones. */
  const run = async (args: object, from: { getAirportReportsNear: Read } | undefined, others: Record<number, unknown> = {}, weather: object = {}): Promise<string> => {
    const optional: unknown[] = Array(11).fill(undefined);
    optional[1] = { getMetarsInBoundingBox: async () => [metar()] };
    optional[6] = nominatimAnswering('fj');
    for (const [index, service] of Object.entries(others)) optional[Number(index)] = service;
    const all = [
      { units: 'metric', ...args },
      {} as NOAAService,
      { getCurrentConditions: async () => MODEL, getWeatherDescription: () => 'TESTWX', ...weather } as unknown as OpenMeteoService,
      { isAvailable: () => false } as unknown as NCEIService,
      {} as unknown as LocationStore,
      {} as unknown as GeocodingService,
      ...optional,
      from
    ] as unknown as Args;
    return (await handleGetCurrentConditions(...all)).content.map((block) => block.text).join('\n');
  };

  it.each([undefined, 'auto', 'openmeteo'])('source %s: the model answer unchanged, then the section, last', async (requested) => {
    const args = { ...SUVA, ...(requested === undefined ? {} : { source: requested }) };
    const from = source(async () => [metar()]);
    const without = await run(args, undefined);
    expect((await run(args, from)).startsWith(`${without}\n## Measured nearby (airport report)\n\n- **Station:** Fiji/Nausori`)).toBe(true);
    expect(from.getAirportReportsNear).toHaveBeenCalledTimes(1);
  });

  it('metar sends nothing more and stays the same', async () => {
    const from = source(async () => [metar()]);
    const args = { ...SUVA, source: 'metar' };
    expect(await run(args, from)).toBe(await run(args, undefined));
    expect(from.getAirportReportsNear).not.toHaveBeenCalled();
  });

  it('openmeteo in the US sends nothing and stays the same', async () => {
    const from = source(async () => [metar({ lat: 39.74, lon: -104.99 })]);
    const args = { latitude: 39.74, longitude: -104.99, source: 'openmeteo' };
    expect(await run(args, from)).toBe(await run(args, undefined));
    expect(from.getAirportReportsNear).not.toHaveBeenCalled();
  });

  const wis2At = (temperatureC: number): object => ({
    getReadingsNear: async () => [{
      centre: 'za-weathersa', stationId: '1', name: 'UPINGTON', latitude: -28.4, longitude: 21.27, elevationM: 10, observedAtMs: SEVEN, temperatureC
    }]
  });
  const UPINGTON = { latitude: -28.42, longitude: 21.26 };
  const atUpington = metar({ icaoId: 'FAUP', name: 'Upington', lat: -28.4, lon: 21.26 });

  it('a national station goes first: that answer stays the same', async () => {
    const others = { 6: nominatimAnswering('za'), 10: wis2At(24) };
    const without = await run(UPINGTON, undefined, others);
    expect(without).toContain('## Measured nearby (South African Weather Service)');
    expect(await run(UPINGTON, source(async () => [atUpington]), others)).toBe(without);
  });

  it('a national section with no station to show leaves room for the airport', async () => {
    const text = await run(UPINGTON, source(async () => [atUpington]), { 6: nominatimAnswering('za'), 10: wis2At(-40) });
    expect(text).toContain('## Measured nearby (airport report)\n\n- **Station:** Upington (FAUP)');
    expect(text.match(/## Measured nearby/g)).toHaveLength(1);
  });

  it('in a country with a network of its own the airport is asked only when that gave nothing', async () => {
    const VIENNA = { latitude: 48.2082, longitude: 16.3738 };
    const station = (readings: object[]): object => ({ geosphere: { getReadingsNear: async () => readings } });
    const atVienna = metar({ icaoId: 'LOWW', name: 'Wien', lat: 48.11, lon: 16.57 });
    const own = { stationId: '1', name: 'WIEN', latitude: 48.2, longitude: 16.37, elevationM: 10, observedAtMs: NOW - 600_000, temperatureC: 24 };
    const unused = source(async () => [atVienna]);
    const shown = await run(VIENNA, unused, { 6: nominatimAnswering('at'), 8: station([own]) });
    expect(shown).toContain('## Measured nearby (GeoSphere Austria)');
    expect(unused.getAirportReportsNear).not.toHaveBeenCalled();
    const used = source(async () => [atVienna]);
    expect(await run(VIENNA, used, { 6: nominatimAnswering('at'), 8: station([]) })).toContain('**Station:** Wien (LOWW)');
    expect(used.getAirportReportsNear).toHaveBeenCalledTimes(1);
  });

  it('a Canadian place in the box of the US: after NOAA refused it, not before', async () => {
    const store = { get: () => ({ name: 'Toronto', latitude: 43.65, longitude: -79.38, country_code: 'ca', saved_at: '', updated_at: '' }) };
    const from = source(async () => [metar({ icaoId: 'CYTZ', name: 'Toronto City', lat: 43.63, lon: -79.4 })]);
    let asked = -1;
    const noaa = {
      // Whole turns of the event loop, so that an early start would show (M4).
      getStations: async () => {
        for (let turn = 0; turn < 3; turn++) await new Promise((resolve) => setImmediate(resolve));
        asked = from.getAirportReportsNear.mock.calls.length;
        throw new DataNotFoundError('NOAA', 'no');
      }
    };
    const all: unknown[] = [
      { location_name: 'toronto', units: 'metric' }, noaa,
      { getCurrentConditions: async () => MODEL, getWeatherDescription: () => 'TESTWX' },
      { isAvailable: () => false }, store, {}, ...Array<undefined>(11).fill(undefined), from
    ];
    const text = (await handleGetCurrentConditions(...(all as unknown as Args))).content[0].text;
    expect(text).toContain('NOAA does not cover this location');
    expect(text).toContain('**Station:** Toronto City (CYTZ)');
    expect(asked).toBe(0);
    expect(from.getAirportReportsNear).toHaveBeenCalledTimes(1);

    // A good NOAA answer at the same place: never.
    from.getAirportReportsNear.mockClear();
    all[1] = {
      getStations: async () => ({ features: [{ properties: { stationIdentifier: 'TEST', name: 'Station', timeZone: 'America/Toronto' } }] }),
      getLatestObservation: async () => ({ properties: {
        station: 'https://api.weather.gov/stations/TEST', timestamp: '2027-01-01T07:00:00+00:00', textDescription: 'Clear',
        temperature: { unitCode: 'wmoUnit:degC', value: 20 }
      } }),
      getGridpointDataByCoordinates: async () => ({ properties: {} })
    };
    expect((await handleGetCurrentConditions(...(all as unknown as Args))).content[0].text).toContain('(TEST)');
    await new Promise((resolve) => setImmediate(resolve));
    expect(from.getAirportReportsNear).not.toHaveBeenCalled();
  });

  // M5: both rows are at the point, and the station list of the snowpack section takes 70 ms.
  it('a national report that passes its age limit during another wait leaves its place to the airport', async () => {
    const tijuana = { latitude: 32.51, longitude: -117.04 };
    const store = { get: () => ({ name: 'Tijuana', ...tijuana, country_code: 'mx', saved_at: '', updated_at: '' }) };
    const answerWith = async (age: number): Promise<string> => {
      vi.setSystemTime(NOW);
      const optional: unknown[] = Array(11).fill(undefined);
      optional[4] = {
        getStations: async () => { await new Promise((resolve) => setTimeout(resolve, 70)); vi.setSystemTime(NOW + 70); return []; }
      };
      optional[10] = { getReadingsNear: async () => [{
        centre: 'mx-smn', stationId: '1', name: 'NATIONAL', ...tijuana, elevationM: 10, observedAtMs: NOW - age, temperatureC: 25
      }] };
      const all: unknown[] = [
        { location_name: 'here', source: 'openmeteo', units: 'metric' }, {},
        { getCurrentConditions: async () => MODEL, getWeatherDescription: () => 'TESTWX' }, { isAvailable: () => false }, store, {}, ...optional,
        source(async () => {
          await new Promise((resolve) => setTimeout(resolve, 25));
          return [metar({ icaoId: 'MMTJ', name: 'Tijuana Intl', lat: tijuana.latitude, lon: tijuana.longitude })];
        })
      ];
      return (await handleGetCurrentConditions(...(all as unknown as Args))).content[0].text;
    };
    expect((await answerWith(7_199_000)).match(/^(?:## Measured|- \*\*Station).*/gm)).toEqual([
      expect.stringContaining('Mexico'), expect.stringContaining('NATIONAL')
    ]);
    expect((await answerWith(7_199_990)).match(/^(?:## Measured|- \*\*Station).*/gm)).toEqual([
      '## Measured nearby (airport report)', expect.stringContaining('Tijuana Intl (MMTJ)')
    ]);
  });

  // B2: the coordinates of Kilpisjärvi give the zone of Norway.
  it.each([['metric', 'Jan 1, 2027, 09:00 GMT+2'], ['imperial', 'Jan 1, 2027, 9:00 AM GMT+2']])('the clock is that of the main report (%s)', async (units, time) => {
    const point = { latitude: 69.045, longitude: 20.79 };
    const from = source(async () => [metar({ icaoId: 'TEST', lat: point.latitude, lon: point.longitude })]);
    const model = { ...MODEL, timezone: 'Europe/Helsinki', utc_offset_seconds: 7200, current: { ...MODEL.current, time: '2027-01-01T09:00', temperature_2m: units === 'metric' ? 25 : 77 } };
    const text = await run({ ...point, units }, from, {}, { getCurrentConditions: async () => model });
    expect(text).toContain(`**Time:** ${time}\n`);
    expect(text).toContain(`- **Time of the report:** ${time} (20 minutes ago)`);
  });

  // Smithers stands for Vancouver, which is in the box of the US.
  // Zones whose present rules a Node can lack: 07:00 UTC is one clock time in both lines, whatever the zone data.
  it.each([
    ['America/Vancouver', 54.82, -127.18, -7, 'Jan 1, 2027, 00:00'], ['America/Edmonton', 53.55, -113.49, -6, 'Jan 1, 2027, 01:00'],
    ['America/Winnipeg', 49.9, -97.14, -5, 'Jan 1, 2027, 02:00'], ['America/Havana', 23.11, -82.37, -4, 'Jan 1, 2027, 03:00'],
    ['Africa/Casablanca', 33.57, -7.59, 0, 'Jan 1, 2027, 07:00']
  ])('one instant reads the same in both lines in %s', async (timezone, latitude, longitude, hours, clock) => {
    const report = metar({ icaoId: 'TEST', lat: latitude, lon: longitude });
    const model = {
      ...MODEL, timezone, utc_offset_seconds: hours * 3600,
      current: { ...MODEL.current, time: `2027-01-01T${clock.slice(-5)}` }
    };
    const country = { America: 'ca', Africa: 'ma' }[timezone.split('/')[0]] ?? '';
    const text = await run({ latitude, longitude, source: 'openmeteo' }, source(async () => [report]), { 6: nominatimAnswering(country) },
      { getCurrentConditions: async () => model });
    expect(text).toContain(`**Time:** ${clock} `);
    expect(text).toContain(`- **Time of the report:** ${clock} `);
    // Without the zone of a main report the one of the place is read in the same way.
    const hand: AirportInHand = { latitude, longitude, reports: rowsOf([report]), elevationM: 10, mainTemperatureC: 25 };
    expect(airportNearbyText(hand, METRIC_PREFERENCES, NOW)).toContain(`- **Time of the report:** ${clock} `);
  });

  // M1: the wait starts with the model answer, not after the normals.
  it.each([[1_900, true], [2_100, false]])('with normals that take 2250 ms, a report after %i ms: shown %s', async (tookMs, shown) => {
    vi.useRealTimers();
    vi.useFakeTimers({ now: NOW });
    const from = source(async () => { await new Promise((resolve) => setTimeout(resolve, tookMs)); return [metar()]; });
    const weather = {
      getClimateNormals: async () => { await new Promise((resolve) => setTimeout(resolve, 2_250)); throw new Error('no normals'); }
    };
    let text: string | undefined;
    void run({ ...SUVA, include_normals: true }, from, {}, weather).then((answer) => { text = answer; });
    await vi.advanceTimersByTimeAsync(2_249);
    expect(text).toBeUndefined();
    await vi.advanceTimersByTimeAsync(2);
    expect(text?.includes('## Measured nearby (airport report)')).toBe(shown);
  });

  it.each([['Canada', 43.65, -79.38, 'ca', 7], ['Singapore', 1.3, 103.8, 'sg', 5]])('%s gave nothing after 2250 ms: the airport is still asked', async (_name, latitude, longitude, country_code, place) => {
    vi.useRealTimers();
    vi.useFakeTimers({ now: NOW });
    const slow = (value: unknown) => async (): Promise<unknown> => { await new Promise((resolve) => setTimeout(resolve, 2_250)); return value; };
    const service = {
      getReadingsNear: slow([]), getWbgt: slow(null), getRainfall: slow(null), getTemperature: slow(null), getHumidity: slow(null)
    };
    const from = source(async () => [metar({ icaoId: 'TEST', lat: latitude, lon: longitude })]);
    const optional: unknown[] = Array(11).fill(undefined);
    optional[place] = service;
    const all: unknown[] = [
      { location_name: 'here', source: 'openmeteo', units: 'metric' }, {}, { getCurrentConditions: async () => MODEL, getWeatherDescription: () => 'TESTWX' },
      { isAvailable: () => false }, { get: () => ({ name: 'Here', latitude, longitude, country_code, saved_at: '', updated_at: '' }) }, {}, ...optional, from
    ];
    let text: string | undefined;
    void handleGetCurrentConditions(...(all as unknown as Args)).then((answer) => { text = answer.content[0].text; });
    await vi.advanceTimersByTimeAsync(2_249);
    expect(text).toBeUndefined();
    await vi.advanceTimersByTimeAsync(2);
    expect(text).toContain('## Measured nearby (airport report)');
  });

  it('a main answer that fails later ends the section, with no request left behind', async () => {
    const from = source(async () => [metar()]);
    const broken = { getCurrentConditions: async () => ({ ...MODEL, get daily() { throw new Error('broken'); } }) };
    await expect(run({ latitude: 48.2082, longitude: 16.3738 }, from, { 6: nominatimAnswering('at'), 8: { geosphere: { getReadingsNear: async () => [] } } }, broken)).rejects.toThrow('broken');
    await new Promise((resolve) => setImmediate(resolve));
    expect(from.getAirportReportsNear).not.toHaveBeenCalled();
  });

  it('the model and the airport request both fail: the model error, and no unhandled rejection', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const from = source(async () => { throw new Error('airport down'); });
      const down = {
        getCurrentConditions: async () => { await new Promise((resolve) => setImmediate(resolve)); throw new Error('model down'); }
      };
      await expect(run(SUVA, from, {}, down)).rejects.toThrow('model down');
      expect(from.getAirportReportsNear).toHaveBeenCalledTimes(1);
      for (let turn = 0; turn < 3; turn++) await new Promise((resolve) => setImmediate(resolve));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('a failure leaves the model answer as it is', async () => {
    const broken = source(async () => { throw new Error('down'); });
    expect(await run(SUVA, broken)).toBe(await run(SUVA, undefined));
  });
});

describe('dispatch', () => {
  it('a saved place shows the section; the summary never asks', async () => {
    clearServiceCaches();
    const tempDir = mkdtempSync(join(tmpdir(), 'weather-mcp-airport-'));
    vi.spyOn(OpenMeteoService.prototype, 'getCurrentConditions').mockResolvedValue(MODEL);
    const read = vi.spyOn(AviationWeatherService.prototype, 'getAirportReportsNear').mockResolvedValue(rowsOf([metar()]));
    const store = new LocationStore(join(tempDir, 'locations.json'));
    const stamp = '2026-01-01T00:00:00.000Z';
    store.set('suva', { name: 'Suva', ...SUVA, country_code: 'FJ', saved_at: stamp, updated_at: stamp } as SavedLocation);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await createWeatherServer({ locationStore: store }).connect(serverTransport);
    const client = new Client({ name: 'airport-dispatch-test', version: '0.0.0' });
    await client.connect(clientTransport);
    const call = async (name: string, args: Record<string, unknown>): Promise<string> =>
      ((await client.callTool({ name, arguments: args })).content as Array<{ text: string }>).map((block) => block.text).join('\n');
    try {
      expect(await call('get_current_conditions', { location_name: 'suva', units: 'metric' })).toContain('## Measured nearby (airport report)');
      expect(read).toHaveBeenCalledTimes(1);
      expect(await call('get_weather_summary', { location_name: 'suva', include: ['current'] })).not.toContain('## Measured nearby');
      expect(read).toHaveBeenCalledTimes(1);
    } finally {
      await client.close();
      clearServiceCaches();
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
