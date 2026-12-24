/**
 * The time limits of the office station step, through the real NOAA client.
 *
 * A mocked `axios.create` ignores the deadline, so here a real `NOAAService` sits behind a routed
 * adapter wrapped in `withRequestDeadline`, as in `noaa-empty-core-walk-budget.test.ts`. The service
 * is built before the fake timers (G133), and `performance.now` follows the faked Date (G155). No
 * test waits real time and none opens a socket.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import type { AxiosAdapter, AxiosResponse, InternalAxiosRequestConfig } from 'axios';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { NOAAService } from '../../src/services/noaa.js';
import { CacheConfig } from '../../src/config/cache.js';
import { withRequestDeadline } from '../../src/utils/httpDeadline.js';
import { remainingToolBudgetMs, runWithToolBudget } from '../../src/utils/toolBudget.js';
import { ServiceUnavailableError } from '../../src/errors/ApiError.js';
import { logger } from '../../src/utils/logger.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import { textOf } from '../helpers/toolResult.js';

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../fixtures/nws-office/${name}`, import.meta.url), 'utf8'));
const OFFICE = fixture('afc-office.json');
const STATIONS = fixture('afc-stations.json');

const ANCHORAGE = { latitude: 61.2181, longitude: -149.9003 };
const NOW = new Date('2026-12-24T18:00:00Z');
const POINTS = { properties: { cwa: 'AFC', gridId: 'AER', gridX: 143, gridY: 236 } };

/** What a request does: answer at once, answer after `ms`, or never. */
type Behavior = { body: unknown; ms?: number } | 'hang';
type Script = Array<[RegExp, Behavior]>;

let noaa: NOAAService;
let calls: Array<{ url: string; at: number }>;
const originalEnabled = CacheConfig.enabled;

const DEFAULTS: Script = [
  [/^\/points\//, { body: POINTS }],
  [/^\/gridpoints\/AER\/143,236\/stations$/, { body: { type: 'FeatureCollection', features: [] } }],
  [/^\/offices\/AFC$/, { body: OFFICE }],
  [/^\/stations\?id=/, { body: STATIONS }],
];

function install(script: Script): void {
  const inner: AxiosAdapter = config => {
    const url = config.url ?? '';
    calls.push({ url, at: Date.now() - NOW.getTime() });
    const behavior = [...script, ...DEFAULTS].find(([pattern]) => pattern.test(url))?.[1];
    if (behavior === undefined) throw new Error(`unrouted request ${url}`);
    if (behavior === 'hang') return new Promise<AxiosResponse>(() => {});
    const answer = {
      status: 200, statusText: 'OK', headers: {}, config: config as InternalAxiosRequestConfig, data: behavior.body,
    } as AxiosResponse;
    const { ms } = behavior;
    return ms === undefined ? Promise.resolve(answer) : new Promise(resolve => setTimeout(() => resolve(answer), ms));
  };
  const client = (noaa as unknown as { client: { defaults: { adapter: unknown } } }).client;
  client.defaults.adapter = withRequestDeadline(inner);
}

/** Start `run` and note when it settled. Nothing is awaited, so the test moves the clock next. */
function start<T>(run: () => Promise<T>, budgetMs?: number): { at?: number; value?: T; error?: unknown } {
  const state: { at?: number; value?: T; error?: unknown } = {};
  (budgetMs === undefined ? run() : runWithToolBudget(budgetMs, run)).then(
    value => { state.value = value; state.at = Date.now() - NOW.getTime(); },
    (error: unknown) => { state.error = error; state.at = Date.now() - NOW.getTime(); }
  );
  return state;
}

const FAILED = { stations: [], failed: true };

beforeEach(() => {
  (CacheConfig as { enabled: boolean }).enabled = false;
  noaa = new NOAAService();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  vi.setSystemTime(NOW);
  calls = [];
  vi.spyOn(performance, 'now').mockImplementation(() => 1_000 + (Date.now() - NOW.getTime()));
  vi.spyOn(Math, 'random').mockReturnValue(0);
  for (const level of ['warn', 'info', 'error', 'debug'] as const) {
    vi.spyOn(logger, level).mockImplementation(() => {});
  }
});

afterEach(() => {
  (CacheConfig as { enabled: boolean }).enabled = originalEnabled;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('getOfficeStations: 6 s for all its requests together', () => {
  const ask = () => noaa.getOfficeStations(ANCHORAGE.latitude, ANCHORAGE.longitude);

  it.each([
    ['the point', [[/^\/points\//, 'hang']]],
    ['the office', [[/^\/offices\//, 'hang']]],
    ['the stations', [[/^\/stations\?id=/, 'hang']]],
    ['the stations, after a slow office', [[/^\/offices\//, { body: OFFICE, ms: 4_000 }], [/^\/stations\?id=/, 'hang']]],
  ] as Array<[string, Script]>)('%s hangs', async (_name, script) => {
    install(script);
    const state = start(ask);

    await vi.advanceTimersByTimeAsync(5_990);
    expect(state.at).toBeUndefined();
    await vi.advanceTimersByTimeAsync(60);
    expect(state.value).toEqual(FAILED);
    expect(state.at).toBeLessThanOrEqual(6_050);
  });

  it.each([35_000, 10_000])('with %i ms of the call left, no request is made', async left => {
    install([]);
    const state = start(ask, left);
    await vi.advanceTimersByTimeAsync(0);
    expect(state.value).toEqual(FAILED);
    expect(calls).toEqual([]);
  });

  it('with 37 s of the call left it stops after 2 s', async () => {
    install([[/^\/offices\//, 'hang']]);
    const state = start(ask, 37_000);
    await vi.advanceTimersByTimeAsync(1_990);
    expect(state.at).toBeUndefined();
    await vi.advanceTimersByTimeAsync(60);
    expect(state.value).toEqual(FAILED);
  });
});

describe('get_current_conditions: the fallback keeps its time', () => {
  /** The model answers 28 s after it is asked, which is inside its own request timeout of 30 s. */
  function current(): Promise<string> {
    const openMeteo = {
      getCurrentConditions: vi.fn(() => new Promise(resolve => setTimeout(() => resolve({
        latitude: 61.22, longitude: -149.9, utc_offset_seconds: -32400, timezone: 'America/Anchorage', elevation: 30,
        current_units: { temperature_2m: '°F' },
        current: { time: '2026-12-24T09:00', interval: 900, temperature_2m: 28 },
      }), 28_000))),
      getWeatherDescription: vi.fn(() => 'Overcast'),
    };
    return handleGetCurrentConditions(
      { ...ANCHORAGE, units: 'imperial' }, noaa, openMeteo as unknown as OpenMeteoService,
      { isAvailable: () => false } as unknown as NCEIService, {} as LocationStore, {} as GeocodingService
    ).then(textOf);
  }
  const MODEL_NOTE = 'NOAA could not provide its current observations for this location; showing Open-Meteo model data';

  it('both office requests hang: the model answers', async () => {
    install([[/^\/offices\//, 'hang'], [/^\/stations\?id=/, 'hang']]);
    const state = start(current, 55_000);
    await vi.advanceTimersByTimeAsync(34_100);
    expect(state.error).toBeUndefined();
    expect(state.value).toContain(MODEL_NOTE);
  });

  it('every office station hangs: their reads end after 6 s, and the model answers', async () => {
    install([[/^\/stations\/[A-Z]+\/observations/, 'hang']]);
    const state = start(current, 55_000);
    await vi.advanceTimersByTimeAsync(33_900);
    expect(state.at).toBeUndefined();
    await vi.advanceTimersByTimeAsync(200);
    expect(state.error).toBeUndefined();
    expect(state.value).toContain(MODEL_NOTE);
    // One limit for all of them: the first station spent it, so the others were not asked
    const asked = calls.filter(call => call.url.includes('/observations'));
    expect(asked.map(call => call.url)).toEqual(['/stations/PAMR/observations/latest']);
  });

  it('with 38 s left the station reads end after 3 s, so the model keeps its own 30 s and a margin', async () => {
    install([[/^\/stations\/[A-Z]+\/observations/, 'hang']]);
    const state = start(current, 38_000);
    await vi.advanceTimersByTimeAsync(31_100);
    expect(state.error).toBeUndefined();
    expect(state.value).toContain(MODEL_NOTE);
  });
});

describe('get_weather_summary: the later sections keep their time', () => {
  it('the office, every station and the model hang: the NWS forecast is still there', async () => {
    const hang = () => new Promise((_resolve, reject) => {
      setTimeout(() => reject(new ServiceUnavailableError('OpenMeteo')), Math.min(30_000, remainingToolBudgetMs() ?? 30_000));
    });
    const openMeteo = new Proxy({}, { get: (_target, name) => (name === 'then' ? undefined : vi.fn(hang)) });
    const period = {
      number: 1, name: 'Today', startTime: '2026-12-24T09:00:00-09:00', endTime: '2026-12-24T18:00:00-09:00',
      isDaytime: true, temperature: 23, temperatureUnit: 'F', windSpeed: '5 mph', windDirection: 'N',
      shortForecast: 'Light Snow', detailedForecast: 'Light snow all day.',
    };
    install([
      [/^\/offices\/AFC$/, { body: OFFICE, ms: 5_500 }], [/^\/stations\/[A-Z]+\/observations/, 'hang'],
      [/\/forecast\?/, { body: { properties: { periods: [period] } }, ms: 7_000 }], [/^\/gridpoints\/AER\/143,236$/, { body: { properties: {} } }],
    ]);
    const state = start(() => handleGetWeatherSummary(
      { ...ANCHORAGE, units: 'imperial', include: ['current', 'forecast'] }, noaa, openMeteo as unknown as OpenMeteoService,
      { isAvailable: () => false } as unknown as NCEIService, {} as LocationStore, {} as GeocodingService
    ).then(textOf), 55_000);

    await vi.advanceTimersByTimeAsync(55_000);
    expect(state.error).toBeUndefined();
    expect(state.value).toContain('current (unavailable)');
    expect(state.value).toContain('Light Snow');
    expect(state.value).not.toContain('forecast (unavailable)');
  });
});
