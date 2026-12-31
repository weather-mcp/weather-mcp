/**
 * The time limit on the extra NOAA station reads, through the real NOAA client.
 *
 * When the nearest station's fresh report has no core reading, the walk holds it and
 * reads the next stations for at most 6 s in all (`emptyCoreSearchMs`). The unit test
 * `noaa-empty-core-station-walk.test.ts` uses a fake service, which cannot show that
 * a request really stops. Here a real `NOAAService` sits behind a routed adapter that
 * is wrapped in `withRequestDeadline`, so the request deadline and the retry ladder
 * are the real ones (G70). A bare stub adapter would ignore the tool budget.
 *
 * The service is built before the fake timers (G133). The clock is faked for Date and
 * the timers, and `performance.now` follows the faked Date (G155). Each test starts the
 * call, then moves the clock, then reads the result (never `runAllTimersAsync`).
 * No test waits real time and none opens a socket.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AxiosError } from 'axios';
import type { AxiosAdapter, AxiosResponse, InternalAxiosRequestConfig } from 'axios';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import { NOAAService } from '../../src/services/noaa.js';
import { CacheConfig } from '../../src/config/cache.js';
import { withRequestDeadline } from '../../src/utils/httpDeadline.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';
import { logger } from '../../src/utils/logger.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import { textOf } from '../helpers/toolResult.js';

/** Washington, DC: inside the US routing boxes, so auto routes to NOAA. */
const POINT = { latitude: 38.8951, longitude: -77.0364 };
const NOW = new Date('2026-08-13T12:00:00Z');
const KM_PER_DEGREE = (6371 * Math.PI) / 180;
const GRID = { gridId: 'XYZ', gridX: 1, gridY: 1 };

const minutesAgo = (minutes: number): string => new Date(NOW.getTime() - minutes * 60_000).toISOString();

/** A GeoJSON position `km` due north of the requested point. */
const north = (km: number) => ({
  type: 'Point',
  coordinates: [POINT.longitude, POINT.latitude + km / KM_PER_DEGREE],
});

const quantity = (unitCode: string, value: number | null) => ({ unitCode: `wmoUnit:${unitCode}`, value });

/** A report with a time and the four core values null. */
const emptyReport = (id: string, timestamp: string) => ({
  properties: {
    station: `https://api.weather.gov/stations/${id}`,
    timestamp,
    textDescription: '',
    temperature: quantity('degC', null),
    dewpoint: quantity('degC', null),
    windSpeed: quantity('km_h-1', null),
    barometricPressure: quantity('Pa', null),
  },
});

const reading = (id: string, timestamp: string) => ({
  properties: {
    station: `https://api.weather.gov/stations/${id}`,
    timestamp,
    textDescription: 'Sunny',
    temperature: quantity('degC', 18),
    dewpoint: quantity('degC', 10),
    windSpeed: quantity('km_h-1', 10),
    barometricPressure: quantity('Pa', 101500),
  },
});

/** What a station's request does. */
type Behavior =
  | { kind: 'body'; body: unknown }
  | { kind: 'delay'; ms: number; body: unknown }
  | { kind: 'hang' }
  | { kind: 'fail503' };

const body = (value: unknown): Behavior => ({ kind: 'body', body: value });
const hang: Behavior = { kind: 'hang' };
const fail503: Behavior = { kind: 'fail503' };

interface StationScript {
  id: string;
  km: number;
  latest: Behavior;
  /** Default: an empty list. */
  list?: Behavior;
}

const emptyList = body({ type: 'FeatureCollection', features: [] });

const ALPHA: StationScript = { id: 'KAAA', km: 5, latest: body(emptyReport('KAAA', minutesAgo(5))) };
const BRAVO = (latest: Behavior, list?: Behavior): StationScript => ({ id: 'KBBB', km: 12, latest, list });
const CHARLIE = (latest: Behavior): StationScript => ({ id: 'KCCC', km: 20, latest });

interface Call {
  url: string;
  /** Milliseconds of faked time since the test started. */
  at: number;
}

let noaa: NOAAService;
let calls: Call[];
let startedAt: number;
const originalEnabled = CacheConfig.enabled;

/** Route every NOAA request of the real client to the script. */
function installAdapter(stations: StationScript[]): void {
  const answer = (config: InternalAxiosRequestConfig, data: unknown): AxiosResponse =>
    ({ status: 200, statusText: 'OK', headers: {}, config, data }) as AxiosResponse;

  const play = (config: InternalAxiosRequestConfig, behavior: Behavior): Promise<AxiosResponse> => {
    switch (behavior.kind) {
      case 'body':
        return Promise.resolve(answer(config, behavior.body));
      case 'delay':
        return new Promise(resolve => setTimeout(() => resolve(answer(config, behavior.body)), behavior.ms));
      case 'hang':
        return new Promise<AxiosResponse>(() => {});
      case 'fail503': {
        const response = { status: 503, statusText: '', headers: {}, config, data: {} } as AxiosResponse;
        return Promise.reject(
          new AxiosError('Request failed with status code 503', 'ERR_BAD_RESPONSE', config, undefined, response)
        );
      }
    }
  };

  const inner: AxiosAdapter = config => {
    const url = config.url ?? '';
    calls.push({ url, at: Date.now() - startedAt });
    if (url.startsWith('/points/')) {
      return Promise.resolve(answer(config, { properties: GRID }));
    }
    if (url === `/gridpoints/${GRID.gridId}/${GRID.gridX},${GRID.gridY}/stations`) {
      return Promise.resolve(
        answer(config, {
          type: 'FeatureCollection',
          features: stations.map(({ id, km }) => ({
            geometry: north(km),
            properties: { stationIdentifier: id, name: `${id} Field`, timeZone: 'America/New_York' },
          })),
        })
      );
    }
    if (url === `/gridpoints/${GRID.gridId}/${GRID.gridX},${GRID.gridY}`) {
      return Promise.resolve(answer(config, { properties: {} }));
    }
    const match = /^\/stations\/([A-Z]+)\/observations(\/latest)?/.exec(url);
    const station = stations.find(candidate => candidate.id === match?.[1]);
    if (!match || !station) {
      throw new Error(`unrouted request ${url}`);
    }
    return play(config, match[2] ? station.latest : (station.list ?? emptyList));
  };

  const client = (noaa as unknown as { client: { defaults: { adapter: unknown } } }).client;
  client.defaults.adapter = withRequestDeadline(inner);
}

interface CallState {
  settled: boolean;
  text: string;
  error: unknown;
}

/** Start the handler. Nothing is awaited here, so the test moves the clock next. */
function start(extra: Record<string, unknown> = {}, outerBudgetMs?: number): CallState {
  const state: CallState = { settled: false, text: '', error: undefined };
  const run = async (): Promise<void> => {
    const openMeteo = { getCurrentConditions: vi.fn(), getWeatherDescription: vi.fn() };
    const result = await handleGetCurrentConditions(
      { ...POINT, ...extra },
      noaa,
      openMeteo as unknown as OpenMeteoService,
      { isAvailable: () => false } as unknown as NCEIService,
      {} as unknown as LocationStore,
      {} as unknown as GeocodingService
    );
    state.text = textOf(result);
  };
  const call = outerBudgetMs === undefined ? run() : runWithToolBudget(outerBudgetMs, run);
  call.then(
    () => { state.settled = true; },
    (error: unknown) => { state.settled = true; state.error = error; }
  );
  return state;
}

/** The code of the station whose reading is shown; its whole line is held in `noaa-station-line.test.ts`. */
const stationLine = (text: string): string | undefined =>
  /^\*\*Station:\*\* .+ \(([A-Z0-9]+)\)(?:, .+)?$/m.exec(text)?.[1];
const shows = (id: string): string => id;
const NO_CORE_NOTE =
  'ℹ️ **This station observation has no readable temperature, dew point, wind speed or barometric pressure.** For an airport report, call get_current_conditions with source "metar".';
const substitutionLines = (text: string): string[] =>
  text.split('\n').filter(line => line.includes('; showing '));
const requested = (id: string): Call[] => calls.filter(call => call.url.startsWith(`/stations/${id}/`));

/** The report the walk holds: the nearest station's, with today's note and no substitution. */
function expectHeldReport(state: CallState): void {
  expect(state.error).toBeUndefined();
  expect(stationLine(state.text)).toBe(shows('KAAA'));
  expect(state.text.split('\n')).toContain(NO_CORE_NOTE);
  expect(substitutionLines(state.text)).toEqual([]);
}

describe('the extra NOAA station reads: time limit through the real client', () => {
  beforeEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = false;
    // Built before the fake timers, so its cache-cleanup interval stays real (G133).
    noaa = new NOAAService();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    vi.setSystemTime(NOW);
    startedAt = Date.now();
    calls = [];
    vi.spyOn(performance, 'now').mockImplementation(() => 1_000 + (Date.now() - NOW.getTime()));
    vi.spyOn(Math, 'random').mockReturnValue(0);
    vi.spyOn(logger, 'warn').mockImplementation(() => {});
    vi.spyOn(logger, 'info').mockImplementation(() => {});
    vi.spyOn(logger, 'error').mockImplementation(() => {});
    vi.spyOn(logger, 'debug').mockImplementation(() => {});
  });

  afterEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = originalEnabled;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('shows the held report at 6 s when the second station hangs (case 1)', async () => {
    installAdapter([ALPHA, BRAVO(hang)]);
    const state = start();

    await vi.advanceTimersByTimeAsync(5_899);
    expect(state.settled).toBe(false);
    expect(requested('KBBB').map(call => call.at)).toEqual([0]);

    await vi.advanceTimersByTimeAsync(151);
    expect(state.settled).toBe(true);
    expectHeldReport(state);
  });

  it('spends one 6 s limit on two hanging stations, not two (case 2)', async () => {
    installAdapter([ALPHA, BRAVO(hang), CHARLIE(hang)]);
    const state = start();

    await vi.advanceTimersByTimeAsync(6_050);
    expect(state.settled).toBe(true);
    expectHeldReport(state);
    // The limit was spent on the second station, so the third was never asked.
    expect(requested('KCCC')).toEqual([]);
  });

  it('ends the retry ladder of a station that answers 503 inside the limit (case 3)', async () => {
    installAdapter([ALPHA, BRAVO(fail503)]);
    const state = start();

    await vi.advanceTimersByTimeAsync(6_050);
    expect(state.settled).toBe(true);
    expectHeldReport(state);
    // One retry fits after a 500 ms backoff; a second would leave under 5 s.
    expect(requested('KBBB').map(call => call.url)).toEqual([
      '/stations/KBBB/observations/latest',
      '/stations/KBBB/observations/latest',
    ]);
    expect(requested('KBBB')[1].at).toBe(500);
  });

  it('shows the held report at 6 s when the second station list hangs (case 4)', async () => {
    installAdapter([ALPHA, BRAVO(body(emptyReport('KBBB', minutesAgo(5))), hang)]);
    const state = start();

    await vi.advanceTimersByTimeAsync(5_899);
    expect(state.settled).toBe(false);
    expect(requested('KBBB').map(call => call.url)).toEqual([
      '/stations/KBBB/observations/latest',
      '/stations/KBBB/observations?limit=3',
    ]);

    await vi.advanceTimersByTimeAsync(151);
    expect(state.settled).toBe(true);
    expectHeldReport(state);
  });

  it.each([5_900, 5_999])(
    'shows the held report by 6 s when the second latest answers empty at %i ms and its list starts with almost nothing left (case 4b)',
    async answeredAt => {
      const emptyAgain = emptyReport('KBBB', minutesAgo(5));
      installAdapter([ALPHA, BRAVO({ kind: 'delay', ms: answeredAt, body: emptyAgain }, hang), CHARLIE(hang)]);
      const state = start();

      await vi.advanceTimersByTimeAsync(answeredAt - 1);
      expect(state.settled).toBe(false);
      expect(requested('KBBB')).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(1);
      // The list request starts when the latest answer lands, with 6000 - answeredAt ms left.
      expect(requested('KBBB').map(call => [call.url, call.at])).toEqual([
        ['/stations/KBBB/observations/latest', 0],
        ['/stations/KBBB/observations?limit=3', answeredAt],
      ]);

      await vi.advanceTimersByTimeAsync(6_050 - answeredAt);
      expect(state.settled).toBe(true);
      expectHeldReport(state);
      expect(requested('KCCC')).toEqual([]);
    }
  );

  it('uses the time the tool call has left when that is under 6 s (case 5)', async () => {
    installAdapter([ALPHA, BRAVO(hang)]);
    const state = start({}, 3_000);

    await vi.advanceTimersByTimeAsync(2_899);
    expect(state.settled).toBe(false);

    await vi.advanceTimersByTimeAsync(151);
    expect(state.settled).toBe(true);
    expectHeldReport(state);
  });

  it('leaves the rest of the call its own budget after the 6 s limit ends (case 6)', async () => {
    installAdapter([ALPHA, BRAVO(hang)]);
    const state = start({ include_fire_weather: true }, 55_000);

    await vi.advanceTimersByTimeAsync(6_100);
    expect(state.settled).toBe(true);
    expectHeldReport(state);
    const gridpoint = calls.filter(call => call.url === '/gridpoints/XYZ/1,1');
    expect(gridpoint).toHaveLength(1);
    expect(gridpoint[0].at).toBeGreaterThanOrEqual(6_000);
    expect(state.text.split('\n')).toContain('## Fire Weather');
  });

  it('chooses a second station that answers at 2 s (case 7)', async () => {
    installAdapter([ALPHA, BRAVO({ kind: 'delay', ms: 2_000, body: reading('KBBB', minutesAgo(20)) })]);
    const state = start();

    await vi.advanceTimersByTimeAsync(1_999);
    expect(state.settled).toBe(false);

    await vi.advanceTimersByTimeAsync(51);
    expect(state.settled).toBe(true);
    expect(state.error).toBeUndefined();
    expect(stationLine(state.text)).toBe(shows('KBBB'));
    expect(substitutionLines(state.text)).toHaveLength(1);
  });
});
