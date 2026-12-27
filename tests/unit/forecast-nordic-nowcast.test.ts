/**
 * `get_forecast` at `granularity: "minutely"` in the Nordic countries: MET Norway's radar nowcast first, the
 * 15-minute model second, one answer (T3 of .devdocs/plan-nordic-rain-nowcast-impl.md).
 *
 * The first part drives the real `handleGetForecast` with plain fake services, the frame of
 * tests/unit/forecast-minutely.test.ts, and compares whole texts with the call that has 18 arguments (G96). The
 * second part goes through the real MCP dispatch, with the factory's own services stubbed at the prototype.
 *
 * The radar bodies are the live answers of 2026-12-27, 18:09Z. Every text expected here is a literal (G160).
 */

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';

// Pinned before the static imports below evaluate (G61, G158).
vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'nordic-nowcast-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
  process.env.CACHE_ENABLED = 'false';
  process.env.WEATHER_UNITS = 'metric';
});

import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { createWeatherServer, clearServiceCaches } from '../../src/server/weatherServer.js';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { criticalAlertBannerFromError } from '../../src/handlers/criticalAlertBanner.js';
import * as nordic from '../../src/handlers/nordicNowcast.js';
import { formatErrorForUser } from '../../src/errors/ApiError.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { MetnoNowcastService } from '../../src/services/metnoNowcast.js';
import { NOAAService } from '../../src/services/noaa.js';
import { NominatimService } from '../../src/services/nominatim.js';
import { OpenMeteoService, type NowcastResult } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MetnoService } from '../../src/services/metno.js';
import { logger } from '../../src/utils/logger.js';
import { markLogged } from '../../src/utils/loggedFailure.js';
import { readMetnoNowcast, type MetnoNowcast } from '../../src/utils/metnoNowcast.js';
import { textOf } from '../helpers/toolResult.js';

const NOW = Date.parse('2026-12-27T18:09:10Z');
const MINUTE = 60_000;

const OSLO = { latitude: 59.9139, longitude: 10.7522 };
const COPENHAGEN = { latitude: 55.6761, longitude: 12.5683 };
const AARHUS = { latitude: 56.1629, longitude: 10.2039 };
/** In the box and covered by ICON-D2, but German: the row for the country test. */
const FLENSBURG = { latitude: 54.7836, longitude: 9.4321 };
const TALLINN = { latitude: 59.437, longitude: 24.7536 };

const NOTE_F =
  "*MET Norway's radar nowcast could not be used just now, so this answer is from a weather model, not from radar.*";
const NOTE_U =
  "*MET Norway's radar is temporarily unavailable here, so this answer is from a weather model, not from radar.*";
const ERROR_E =
  'MET Norway\'s radar nowcast could not be used just now, and no 15-minute precipitation model covers this place. This is not a forecast of dry weather. Try again in a few minutes, or use granularity "hourly".';
const TEXT_N_START =
  "# Radar Precipitation Nowcast\n\nMET Norway's radar nowcast does not cover this place: it is out of range of the radars, or mountains block them. No 15-minute";
const TEXT_T_START =
  "# Radar Precipitation Nowcast\n\nMET Norway's radar nowcast has no precipitation forecast for this place at the moment: the radar is temporarily unavailable. No 15-minute";
const MODEL_HEADING = '# 15-Minute Precipitation Nowcast\n\n';

const body = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../fixtures/metno-nowcast/${name}.json`, import.meta.url), 'utf8'));
const rain = (): MetnoNowcast => readMetnoNowcast(body('vaasa-rain'));
/** Rates only in the first step, which ends at 18:15Z. */
const endingRain = (): MetnoNowcast => {
  const read = rain();
  if (read.status !== 'ok') throw new Error('fixture');
  return { ...read, steps: read.steps.slice(0, 3).map((s, i) => (i === 0 ? s : { ...s, rateMmH: null })) };
};

/** Zeros that lie a day ahead, under a fresh `updated_at`. */
const tomorrowDry = (): MetnoNowcast => {
  const read = readMetnoNowcast(body('oslo-dry'));
  if (read.status !== 'ok') throw new Error('fixture');
  return { ...read, steps: read.steps.map(s => ({ ...s, atMs: s.atMs + 86_400_000 })) };
};

/** An ICON-D2 answer with rain in the second quarter. */
const modelAnswer = (): NowcastResult => ({
  status: 'covered',
  model: 'icon_d2',
  response: {
    latitude: 55.68,
    longitude: 12.56,
    utc_offset_seconds: 3600,
    timezone: 'Europe/Copenhagen',
    timezone_abbreviation: 'GMT+1',
    minutely_15: {
      time: ['2026-12-27T19:00', '2026-12-27T19:15', '2026-12-27T19:30', '2026-12-27T19:45', '2026-12-27T20:00'],
      precipitation: [0, 0.2, 0, 0, 0],
      precipitation_probability: [10, 12, 14, 16, 18]
    }
  }
});
const notCovered = (): NowcastResult => ({ status: 'not-covered', model: null });

type Fake = ReturnType<typeof vi.fn>;
type RadarFn = MetnoNowcastService['getNowcast'];
type CountryFn = NominatimService['reverseCountry'];
interface Setup {
  radar: Mock<RadarFn>;
  model: Fake;
  country: Mock<CountryFn>;
  noaaAlerts: Fake;
}
function setup(radar: MetnoNowcast | Error, model: NowcastResult | Error, country: unknown = 'no'): Setup {
  const settle = (value: unknown): Fake =>
    value instanceof Error ? vi.fn().mockRejectedValue(value) : vi.fn().mockResolvedValue(value);
  return { radar: settle(radar) as unknown as Mock<RadarFn>, model: settle(model), country: settle(country) as unknown as Mock<CountryFn>, noaaAlerts: vi.fn() };
}

const refuse = (name: string): Fake => vi.fn().mockRejectedValue(new Error(`${name} must not be called`));

/** The handler with the radar step (19 arguments) or without it (18). */
async function run(args: Record<string, unknown>, s: Setup, withRadar = true, countryCode?: unknown): Promise<string> {
  const store = {
    get: (alias: string) =>
      alias === 'here' ? { name: 'Here', ...args.point as object, country_code: countryCode } : undefined,
    getAll: () => ({})
  } as unknown as LocationStore;
  const { point, ...rest } = args;
  const where = countryCode === undefined ? (point as object) : { location_name: 'here' };
  const result = await handleGetForecast(
    { granularity: 'minutely', ...where, ...rest },
    { getAlerts: s.noaaAlerts, getPointData: refuse('NOAA') } as unknown as NOAAService,
    { getNowcast: s.model, getForecast: refuse('forecast') } as unknown as OpenMeteoService,
    store,
    { geocode: refuse('geocoding') } as unknown as GeocodingService,
    { isAvailable: () => false } as unknown as NCEIService,
    undefined,
    true,
    { getForecast: refuse('MET Norway forecast') } as unknown as MetnoService,
    undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    ...(withRadar
      ? [{ service: { getNowcast: s.radar }, nominatimService: { reverseCountry: s.country } as unknown as NominatimService }]
      : [])
  );
  return textOf(result);
}
const failureOf = (promise: Promise<unknown>): Promise<Error> =>
  promise.then(
    () => { throw new Error('expected a rejection'); },
    (error: unknown) => error as Error
  );

beforeEach(() => {
  for (const level of ['info', 'warn', 'error'] as const) {
    vi.spyOn(logger, level).mockImplementation(() => undefined);
  }
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('one source answers', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  });

  it('Oslo: the radar answers, on the clock of Norway, and Open-Meteo is not asked', async () => {
    const s = setup(rain(), notCovered());
    const text = await run({ point: OSLO }, s);
    expect(text).toMatch(/^# Radar Precipitation Nowcast\n\n\*\*Source:\*\* MET Norway radar nowcast, updated 19:07 \(GMT\+1\)\n/);
    expect(text).toContain('| 19:10 | 0.4 mm/h |\n| 19:15 | 0.4 mm/h |\n| 19:20 | 0.5 mm/h |\n');
    expect(s.radar.mock.calls).toEqual([[59.9139, 10.7522]]);
    expect(s.model).not.toHaveBeenCalled();
  });

  it('Copenhagen: the radar answers although the model covers it, and Open-Meteo is not asked', async () => {
    const s = setup(rain(), modelAnswer(), 'dk');
    expect(await run({ point: COPENHAGEN }, s)).toContain('# Radar Precipitation Nowcast');
    expect(s.model).not.toHaveBeenCalled();
  });

  it('Aarhus, no coverage: the model answer, byte for byte and with no note', async () => {
    const s = setup({ status: 'no-coverage' }, modelAnswer(), 'dk');
    const text = await run({ point: AARHUS }, s);
    expect(text).toContain('| 19:15 | light |');
    expect(text).toBe(await run({ point: AARHUS }, setup(rain(), modelAnswer()), false));
    expect(s.radar).toHaveBeenCalledTimes(1);
  });

  it('no coverage and no model: text N', async () => {
    const text = await run({ point: OSLO }, setup({ status: 'no-coverage' }, notCovered()));
    expect(text.startsWith(TEXT_N_START)).toBe(true);
    expect(text).toContain('This is not a forecast of dry weather.');
    expect(text).not.toMatch(/none|\| /);
  });

  it('radar out: the model answer with note U, or text T with no note', async () => {
    const covered = await run({ point: COPENHAGEN }, setup({ status: 'unavailable' }, modelAnswer(), 'dk'));
    const plain = await run({ point: COPENHAGEN }, setup(rain(), modelAnswer()), false);
    expect(covered).toBe(plain.replace(MODEL_HEADING, `${MODEL_HEADING}${NOTE_U}\n\n`));

    const text = await run({ point: OSLO }, setup({ status: 'unavailable' }, notCovered()));
    expect(text.startsWith(TEXT_T_START)).toBe(true);
    expect(text).not.toContain('so this answer is from a weather model');
    expect(text).not.toMatch(/none|\| /);
  });

  /** Every way in which the radar answer is not usable. `at` is the time of the call. */
  const old = NOW + 31 * MINUTE;
  it.each<[string, () => MetnoNowcast | Error, number]>([
    ['a failed request', () => new Error('MET Norway radar nowcast request timed out'), NOW],
    ['a series that is too old', rain, old],
    ['a dry series that starts a day ahead', tomorrowDry, NOW],
    ['a series whose steps with a rate have ended', endingRain, Date.parse('2026-12-27T18:15:00Z')]
  ])('%s: the model answer with note F, or error E', async (_name, radar, at) => {
    vi.setSystemTime(at);
    const covered = await run({ point: COPENHAGEN }, setup(radar(), modelAnswer(), 'dk'));
    const plain = await run({ point: COPENHAGEN }, setup(rain(), modelAnswer()), false);
    expect(covered).toBe(plain.replace(MODEL_HEADING, `${MODEL_HEADING}${NOTE_F}\n\n`));
    expect(covered).toContain('ICON-D2');
    expect(covered).not.toContain('No rain or snow is expected');

    const s = setup(radar(), notCovered());
    const error = await failureOf(run({ point: OSLO }, s));
    expect(error.message).toBe(ERROR_E);
    expect(formatErrorForUser(error)).toBe(`Error: ${ERROR_E}`);
    expect(criticalAlertBannerFromError(error)).toBe('');
    expect(s.noaaAlerts).not.toHaveBeenCalled();
  });

  it('the last instant at which one step with a rate is left still gives the radar table', async () => {
    vi.setSystemTime(Date.parse('2026-12-27T18:14:59.999Z'));
    const text = await run({ point: OSLO }, setup(endingRain(), notCovered()));
    expect(text).toContain('| 19:10 | 0.4 mm/h |\n| 19:15 | no data |\n| 19:20 | no data |\n');
  });

  it("Open-Meteo's own error passes through unchanged", async () => {
    const own = new Error('Open-Meteo is down');
    for (const status of ['no-coverage', 'unavailable'] as const) {
      expect(await failureOf(run({ point: COPENHAGEN }, setup({ status }, own, 'dk')))).toBe(own);
    }
    expect(await failureOf(run({ point: COPENHAGEN }, setup(new Error('x'), own, 'dk')))).toBe(own);
  });

  it('a failure is logged once, without the place', async () => {
    const lines = (): unknown[][] => vi.mocked(logger.warn).mock.calls;
    await run({ point: COPENHAGEN }, setup(new TypeError('at 55.6761'), modelAnswer(), 'dk'));
    expect(lines()).toEqual([['Radar nowcast step failed', { service: 'MetNoNowcast', errorClass: 'TypeError' }]]);
    vi.mocked(logger.warn).mockClear();
    const logged = new Error('x');
    markLogged(logged);
    await run({ point: COPENHAGEN }, setup(logged, modelAnswer(), 'dk'));
    expect(lines()).toEqual([]);
  });
});

describe('who is asked', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  });

  /** The answer is the one without the radar step, and MET Norway got no request. */
  async function expectUntouched(args: Record<string, unknown>, s: Setup, code?: unknown): Promise<void> {
    const text = await run(args, s, true, code);
    expect(text).toBe(await run(args, s, false, code));
    expect(s.radar).not.toHaveBeenCalled();
  }

  it.each<[string, object, () => NowcastResult]>([
    ['Hamburg', { latitude: 53.55, longitude: 10 }, modelAnswer],
    ['Tokyo', { latitude: 35.6762, longitude: 139.6503 }, notCovered],
    ['Detroit', { latitude: 42.3314, longitude: -83.0458 }, modelAnswer],
    ['Longyearbyen', { latitude: 78.2232, longitude: 15.6267 }, notCovered]
  ])('%s is outside the box: no lookup, no request', async (_name, point, model) => {
    const s = setup(rain(), model());
    await expectUntouched({ point }, s);
    expect(s.country).not.toHaveBeenCalled();
  });

  it.each<[string, object, unknown, () => NowcastResult]>([
    ['Flensburg', FLENSBURG, 'de', modelAnswer],
    ['Tallinn', TALLINN, 'ee', notCovered],
    ['open sea', { latitude: 57, longitude: 5 }, null, modelAnswer]
  ])('%s is in the box but in no Nordic country: one lookup, no request', async (_name, point, country, model) => {
    const s = setup(rain(), model(), country);
    await expectUntouched({ point }, s);
    expect(s.country).toHaveBeenCalledTimes(1);
  });

  it('a supplied other country: no lookup and no request', async () => {
    const s = setup(rain(), modelAnswer());
    await expectUntouched({ point: FLENSBURG }, s, 'DE');
    expect(s.country).not.toHaveBeenCalled();
  });

  it.each(['NO', 'no', 'SE', 'FI', 'AX', 'DK'])('a supplied %s: no lookup, one request', async code => {
    const s = setup(rain(), modelAnswer(), 'de');
    expect(await run({ point: OSLO }, s, true, code)).toContain('# Radar Precipitation Nowcast');
    expect(s.country).not.toHaveBeenCalled();
  });

  it.each([[''], [null], [7]])('a supplied %j is no code: one lookup', async code => {
    const s = setup(rain(), modelAnswer(), 'no');
    // Called directly: a saved file can hold any of these.
    const outcome = await nordic.resolveNordicNowcast(
      { service: { getNowcast: s.radar }, nominatimService: { reverseCountry: s.country } as unknown as NominatimService },
      OSLO.latitude, OSLO.longitude, code as string, { precipitation: 'mm', timeFormat: '24h' } as never
    );
    expect(outcome.status).toBe('radar');
    expect(s.country).toHaveBeenCalledTimes(1);
  });

  it('source "openmeteo" never asks the radar, nor for a country', async () => {
    const s = setup(rain(), modelAnswer(), 'dk');
    await expectUntouched({ point: COPENHAGEN, source: 'openmeteo' }, s);
    expect(s.country).not.toHaveBeenCalled();
  });

  it('source "noaa" keeps its error', async () => {
    const s = setup(rain(), modelAnswer());
    await expect(run({ point: OSLO, source: 'noaa' }, s)).rejects.toThrow(
      'granularity "minutely" uses Open-Meteo 15-minute model data; use source "auto" or "openmeteo"'
    );
    expect(s.radar).not.toHaveBeenCalled();
  });

  it('a failed lookup: the answer without the radar step', async () => {
    await expectUntouched({ point: COPENHAGEN }, setup(rain(), modelAnswer(), new Error('lookup')));
  });
});

describe('the wait for the country', () => {
  const deps = (s: Setup): nordic.NordicNowcastDeps => ({
    service: { getNowcast: s.radar },
    nominatimService: { reverseCountry: s.country } as unknown as NominatimService
  });
  const prefs = { precipitation: 'mm', timeFormat: '24h' } as never;
  const EXPIRED = ['Radar nowcast not asked: country lookup wait expired', { service: 'MetNoNowcast' }];

  it.each([[3_999, 'radar'], [4_001, 'not-asked']])('a lookup that ends after %i ms: %s', async (ms, status) => {
    vi.useFakeTimers({ now: NOW });
    const s = setup(rain(), modelAnswer());
    s.country.mockImplementation(() => new Promise(resolve => setTimeout(() => resolve('no'), ms)));
    const outcome = nordic.resolveNordicNowcast(deps(s), OSLO.latitude, OSLO.longitude, undefined, prefs);
    await vi.advanceTimersByTimeAsync(5_000);
    expect((await outcome).status).toBe(status);
    expect(s.radar).toHaveBeenCalledTimes(status === 'radar' ? 1 : 0);
    expect(vi.mocked(logger.info).mock.calls).toEqual(status === 'radar' ? [] : [EXPIRED]);
  });

  it('a lookup that rejects after the wait has ended adds only its own warning', async () => {
    vi.useFakeTimers({ now: NOW });
    const s = setup(rain(), modelAnswer());
    s.country.mockImplementation(
      () => new Promise((_, reject) => setTimeout(() => reject(new Error('lookup')), 4_050))
    );
    let settled: nordic.NordicNowcastOutcome | undefined;
    void nordic
      .resolveNordicNowcast(deps(s), OSLO.latitude, OSLO.longitude, undefined, prefs)
      .then(outcome => { settled = outcome; });
    await vi.advanceTimersByTimeAsync(3_999);
    expect(settled).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toEqual({ status: 'not-asked' });
    expect(vi.mocked(logger.warn)).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1_000);
    expect(vi.mocked(logger.info).mock.calls).toEqual([EXPIRED]);
    // The resolver's own line, and none of this step.
    expect(vi.mocked(logger.warn).mock.calls.map(call => call[0])).toEqual([
      'Reverse country lookup failed; falling back to coordinate routing'
    ]);
    expect(s.radar).not.toHaveBeenCalled();
  });

  it('a lookup that lands past the limit before the timer could fire is late too', async () => {
    vi.useFakeTimers({ now: NOW });
    const s = setup(rain(), modelAnswer());
    let clock = 1_000;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    s.country.mockImplementation(async () => {
      clock += 4_001;
      return 'no';
    });
    expect(await nordic.resolveNordicNowcast(deps(s), OSLO.latitude, OSLO.longitude, undefined, prefs)).toEqual({
      status: 'not-asked'
    });
    expect(s.radar).not.toHaveBeenCalled();
    expect(vi.mocked(logger.info).mock.calls).toEqual([EXPIRED]);
  });
});

describe('through the dispatch', () => {
  let tempDir: string;
  let client: Client;
  let radar: ReturnType<typeof vi.spyOn>;
  let model: ReturnType<typeof vi.spyOn>;
  let step: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    clearServiceCaches();
    vi.spyOn(NominatimService.prototype, 'reverseCountry').mockResolvedValue('no');
    vi.spyOn(NOAAService.prototype, 'getAlerts').mockResolvedValue({ features: [] } as never);
    radar = vi.spyOn(MetnoNowcastService.prototype, 'getNowcast').mockResolvedValue(rain());
    model = vi.spyOn(OpenMeteoService.prototype, 'getNowcast').mockResolvedValue(notCovered());
    const daily = {
      latitude: 59.91, longitude: 10.75, elevation: 5, utc_offset_seconds: 3600, timezone: 'Europe/Oslo',
      daily: { time: ['2026-12-27', '2026-12-28'], temperature_2m_max: [3, 4], temperature_2m_min: [-1, 0] },
      hourly: { time: ['2026-12-27T19:00', '2026-12-27T20:00'], temperature_2m: [3, 4] }
    };
    vi.spyOn(OpenMeteoService.prototype, 'getForecast').mockResolvedValue(daily as never);
    vi.spyOn(OpenMeteoService.prototype, 'getSeasonalAnomalies').mockRejectedValue(new Error('no seasonal data'));
    step = vi.spyOn(nordic, 'resolveNordicNowcast');

    tempDir = mkdtempSync(join(tmpdir(), 'weather-mcp-nordic-'));
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createWeatherServer({ locationStore: new LocationStore(join(tempDir, 'locations.json')) });
    await server.connect(serverTransport);
    client = new Client({ name: 'nordic-nowcast-test', version: '0.0.0' });
    await client.connect(clientTransport);
  });
  afterEach(async () => {
    await client.close();
    clearServiceCaches();
    rmSync(tempDir, { recursive: true, force: true });
  });

  async function call(name: string, args: Record<string, unknown>): Promise<{ text: string; isError: unknown }> {
    const result = await client.callTool({ name, arguments: { ...OSLO, ...args } });
    return { text: (result.content as Array<{ text: string }>).map(block => block.text).join('\n'), isError: result.isError };
  }

  it('get_forecast shows the radar table', async () => {
    const { text, isError } = await call('get_forecast', { granularity: 'minutely' });
    expect(text).toContain('| 19:10 | 0.4 mm/h |');
    expect(isError).toBeUndefined();
    expect(model).not.toHaveBeenCalled();
  });

  it('error E is an error result', async () => {
    radar.mockRejectedValue(new Error('x'));
    expect(await call('get_forecast', { granularity: 'minutely' })).toEqual({ text: `Error: ${ERROR_E}`, isError: true });
  });

  it('no other view and not the summary starts the radar step; minutely does', async () => {
    for (const granularity of ['daily', 'hourly', 'seasonal']) {
      await call('get_forecast', { granularity });
    }
    const { text } = await call('get_weather_summary', { include: ['forecast'] });
    expect(text).toContain('Forecast');
    expect(step).not.toHaveBeenCalled();
    expect(radar).not.toHaveBeenCalled();
    await call('get_forecast', { granularity: 'minutely' });
    expect(step).toHaveBeenCalledTimes(1);
    expect(radar).toHaveBeenCalledTimes(1);
  });
});
