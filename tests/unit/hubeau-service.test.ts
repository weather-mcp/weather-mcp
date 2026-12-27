/**
 * Unit tests for `HubeauService` (`src/services/hubeau.ts`).
 *
 * `vi.mock('axios')` exposes only `default.create`; no socket is opened. Bodies are the recorded answers in
 * `tests/fixtures/hubeau/`. The clock is fake for `Date` only, so the service and its caches move together (G306).
 */

import { readFileSync } from 'node:fs';
import { describe, it, expect, beforeEach, afterEach, vi, type MockInstance } from 'vitest';

const { mockGet, mockCreate } = vi.hoisted(() => {
  const mockGet = vi.fn();
  return {
    mockGet,
    mockCreate: vi.fn((config: unknown) => ({
      config,
      get: (...args: unknown[]) => mockGet(...args)
    }))
  };
});

vi.mock('axios', () => ({ default: { create: mockCreate } }));

import { HubeauService } from '../../src/services/hubeau.js';
import { Cache } from '../../src/utils/cache.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';
import { wasLogged } from '../../src/utils/loggedFailure.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';

const NOW = Date.parse('2026-12-27T02:10:00Z');
const LAT = 48.8566;
const LON = 2.3522;
const CODES = ['F700000103', 'F664000602'];

const capture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../fixtures/hubeau/${name}.json`, import.meta.url), 'utf8'));
const STATIONS = capture('stations-paris');
const READINGS = capture('readings-paris-radius');
const EMPTY = capture('readings-empty');

const ok = (data: unknown, status = 200) => Promise.resolve({ data, status });
const axiosErr = (props: { code?: string; message?: string; status?: number }) =>
  Object.assign(new Error(props.message ?? 'boom https://hubeau.eaufrance.fr/x?latitude=48.86&code_entite=F700000103'), {
    code: props.code,
    response: props.status === undefined ? undefined : { status: props.status }
  });

type Call = (service: HubeauService) => Promise<unknown>;
const stations: Call = service => service.getStationsNear(LAT, LON);
const readings: Call = service => service.getLatestReadings(LAT, LON, CODES);
/** Name, call, a good body, the literal key, the literal time to live. */
const BOTH: Array<[string, Call, unknown, string, number]> = [
  ['getStationsNear', stations, STATIONS, 'hubeau:stations:48.86:2.35', 86_400_000],
  ['getLatestReadings', readings, READINGS, 'hubeau:readings:48.86:2.35', 600_000]
];

describe('HubeauService', () => {
  let warn: MockInstance;
  let error: MockInstance;
  let set: MockInstance;
  const savedEnabled = CacheConfig.enabled;
  const enable = (on: boolean): void => {
    (CacheConfig as { enabled: boolean }).enabled = on;
  };

  beforeEach(() => {
    mockGet.mockReset();
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    set = vi.spyOn(Cache.prototype, 'set');
    enable(true);
  });

  afterEach(() => {
    enable(savedEnabled);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('builds two clients: one limit each, 30 s, no redirect', () => {
    mockCreate.mockClear();
    new HubeauService();
    const configs = mockCreate.mock.calls.map(call => call[0] as Record<string, unknown>);
    expect(configs.map(c => [c.maxContentLength, c.maxBodyLength, c.maxRedirects, c.timeout])).toEqual([
      [1_048_576, 1_048_576, 0, 30_000],
      [4_194_304, 4_194_304, 0, 30_000]
    ]);
  });

  it('sends the station query', async () => {
    mockGet.mockImplementation(() => ok(STATIONS));
    expect(await new HubeauService().getStationsNear(LAT, LON)).toHaveLength(57);
    expect(mockGet.mock.calls).toEqual([[
      'https://hubeau.eaufrance.fr/api/v2/hydrometrie/referentiel/stations',
      {
        params: {
          latitude: 48.86,
          longitude: 2.35,
          distance: 26,
          en_service: true,
          format: 'json',
          fields: 'code_station,libelle_station,libelle_cours_eau,longitude_station,latitude_station',
          page: 1,
          size: 500
        }
      }
    ]]);
  });

  it('sends the reading query, and takes a cut page (HTTP 206)', async () => {
    mockGet.mockImplementation(() => ok(capture('readings-page-206'), 206));
    const answer = await new HubeauService({ baseUrl: 'http://127.0.0.1:9' }).getLatestReadings(LAT, LON, CODES);
    expect([...answer.keys()]).toEqual(['V300002001']);
    expect(mockGet.mock.calls).toEqual([[
      'http://127.0.0.1:9/api/v2/hydrometrie/observations_tr',
      {
        params: {
          code_entite: 'F700000103,F664000602',
          grandeur_hydro: 'H,Q',
          date_debut_obs: '2026-12-26T20:10:00Z',
          sort: 'desc',
          fields: 'code_station,grandeur_hydro,date_obs,resultat_obs,code_methode_obs,code_qualification_obs',
          size: 2000
        }
      }
    ]]);
  });

  it('no codes: an empty answer, no request, nothing cached', async () => {
    expect((await new HubeauService().getLatestReadings(LAT, LON, [])).size).toBe(0);
    expect(mockGet).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
  });

  describe.each(BOTH)('%s', (operation, call, good, key, ttl) => {
    it.each<[string, () => Promise<unknown>, string, number | undefined, string | undefined]>([
      ['429', () => Promise.reject(axiosErr({ status: 429 })), "Hub'Eau rate limit exceeded", 429, undefined],
      ['500', () => Promise.reject(axiosErr({ status: 500 })), "Hub'Eau server error (status 500)", 500, undefined],
      ['400', () => Promise.reject(axiosErr({ status: 400 })), "Hub'Eau returned status 400", 400, undefined],
      ['a timeout', () => Promise.reject(axiosErr({ code: 'ECONNABORTED' })), "Hub'Eau request timed out", undefined, 'ECONNABORTED'],
      ['oversize', () => Promise.reject(axiosErr({ code: 'ERR_BAD_RESPONSE', message: 'maxContentLength size of 1 exceeded' })), "Hub'Eau response too large", undefined, 'ERR_BAD_RESPONSE'],
      ['refused', () => Promise.reject(axiosErr({ code: 'ECONNREFUSED' })), "Unable to connect to the Hub'Eau service", undefined, 'ECONNREFUSED'],
      ['unknown', () => Promise.reject(axiosErr({ code: 'EWHATEVER' })), "Unknown error occurred while contacting the Hub'Eau service", undefined, 'EWHATEVER'],
      ['an empty body', () => ok(''), "Hub'Eau returned an unusable response", 200, 'UNUSABLE_BODY'],
      ['a body with no data', () => ok({ count: 0 }), "Hub'Eau returned an unusable response", 200, 'UNUSABLE_BODY']
    ])('%s: fixed text, one warn, nothing cached, asked again next time', async (_name, answer, text, status, code) => {
      mockGet.mockImplementation(answer);
      const service = new HubeauService();
      const thrown = await call(service).catch((e: unknown) => e);
      expect((thrown as Error).message).toBe(text);
      expect(wasLogged(thrown)).toBe(true);
      expect(warn.mock.calls).toEqual([["Hub'Eau request failed", { service: 'HubEau', operation, status, code }]]);
      expect(set).not.toHaveBeenCalled();
      expect(mockGet).toHaveBeenCalledTimes(1);

      mockGet.mockImplementation(() => ok(good));
      await call(service);
      expect(mockGet).toHaveBeenCalledTimes(2);
      // No address, host, coordinate, code or name in a message or a log line.
      const said = JSON.stringify([(thrown as Error).message, warn.mock.calls, error.mock.calls]);
      for (const needle of ['http', 'eaufrance', '48.8', '2.35', 'F70', 'Seine']) {
        expect(said).not.toContain(needle);
      }
    });

    it('writes one entry under a literal key, and the second call in the cell sends nothing', async () => {
      mockGet.mockImplementation(() => ok(good));
      const service = new HubeauService();
      const first = await call(service);
      expect(await call(service)).toBe(first);
      expect(mockGet).toHaveBeenCalledTimes(1);
      expect(set.mock.calls).toEqual([[key, first, ttl]]);
    });

    it('keeps an empty answer', async () => {
      mockGet.mockImplementation(() => ok(EMPTY));
      const service = new HubeauService();
      await call(service);
      await call(service);
      expect(mockGet).toHaveBeenCalledTimes(1);
    });

    it('two calls at once send one request', async () => {
      let release: (v: unknown) => void = () => undefined;
      mockGet.mockImplementation(() => new Promise(resolve => { release = resolve; }));
      const service = new HubeauService();
      const both = Promise.all([call(service), call(service)]);
      release({ data: good, status: 200 });
      const [a, b] = await both;
      expect(a).toBe(b);
      expect(mockGet).toHaveBeenCalledTimes(1);
    });

    it('CACHE_ENABLED=false keeps nothing and reads nothing that is held (G169)', async () => {
      mockGet.mockImplementation(() => ok(good));
      const service = new HubeauService();
      await call(service);
      set.mockClear();
      enable(false);
      await call(service);
      await call(service);
      expect(mockGet).toHaveBeenCalledTimes(3);
      expect(set).not.toHaveBeenCalled();
    });

    it('a spent tool budget is the timeout text, with no request (G249)', async () => {
      const thrown = await runWithToolBudget(0, () => call(new HubeauService())).catch((e: unknown) => e);
      expect((thrown as Error).message).toBe("Hub'Eau request timed out");
      expect(wasLogged(thrown)).toBe(true);
      expect(mockGet).not.toHaveBeenCalled();
      expect(warn.mock.calls).toEqual([
        ["Hub'Eau request failed", { service: 'HubEau', operation, status: undefined, code: 'ECONNABORTED' }]
      ]);
    });
  });

  describe('one breaker for both kinds of request', () => {
    const down = () => Promise.reject(axiosErr({ code: 'ECONNABORTED' }));
    const SKIPPED = "Hub'Eau request skipped: the source is resting";
    const text = (call: Promise<unknown>): Promise<string> => call.then(() => 'an answer', (e: Error) => e.message);
    let clock: number;
    beforeEach(() => {
      clock = 1_000;
      vi.spyOn(performance, 'now').mockImplementation(() => clock);
      vi.spyOn(logger, 'info').mockImplementation(() => undefined);
      vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
    });

    it('three failures in a row, of either kind, rest both; after 60 s one request asks again', async () => {
      mockGet.mockImplementation(down);
      const service = new HubeauService();
      for (const call of [stations, readings, stations]) expect(await text(call(service))).toBe("Hub'Eau request timed out");
      const skipped = await readings(service).catch((e: unknown) => e);
      expect((skipped as Error).message).toBe(SKIPPED);
      expect(wasLogged(skipped)).toBe(true);
      expect(await text(stations(service))).toBe(SKIPPED);
      expect(mockGet).toHaveBeenCalledTimes(3);
      // Three failures and the one line about the rest.
      expect(warn).toHaveBeenCalledTimes(4);

      mockGet.mockImplementation((url: string) => ok(url.endsWith('/stations') ? STATIONS : READINGS));
      clock += 59_999;
      expect(await text(stations(service))).toBe(SKIPPED);
      clock += 1;
      expect(await text(stations(service))).toBe('an answer');
      expect(await text(readings(service))).toBe('an answer');
      expect(mockGet).toHaveBeenCalledTimes(5);
    });

    it('an answer after 15 s is a success: it ends the row of failures', async () => {
      mockGet.mockImplementation(down);
      const service = new HubeauService();
      await text(stations(service));
      await text(stations(service));
      mockGet.mockImplementationOnce(() => { clock += 15_000; return ok(STATIONS); });
      expect(await text(stations(service))).toBe('an answer');
      expect(await text(readings(service))).toBe("Hub'Eau request timed out");
      expect(await text(readings(service))).toBe("Hub'Eau request timed out");
      expect(mockGet).toHaveBeenCalledTimes(5);
    });

    it('answers that are kept are given while the source rests', async () => {
      mockGet.mockImplementation(() => ok(STATIONS));
      const service = new HubeauService();
      await stations(service);
      mockGet.mockImplementation(down);
      for (let i = 0; i < 3; i++) await text(readings(service));
      expect(await text(readings(service))).toBe(SKIPPED);
      expect(await text(stations(service))).toBe('an answer');
    });
  });

  it('after 10 minutes only the readings are asked again, from a new start time', async () => {
    mockGet.mockImplementation((url: string) => ok(url.endsWith('/stations') ? STATIONS : READINGS));
    const service = new HubeauService();
    const asked = (path: string): number => mockGet.mock.calls.filter(call => String(call[0]).endsWith(path)).length;
    const round = async (): Promise<number[]> => {
      await stations(service);
      await readings(service);
      return [asked('/stations'), asked('/observations_tr')];
    };
    expect(await round()).toEqual([1, 1]);
    vi.setSystemTime(NOW + 599_999);
    expect(await round()).toEqual([1, 1]);
    vi.setSystemTime(NOW + 600_001);
    expect(await round()).toEqual([1, 2]);
    const params = (mockGet.mock.calls[2]?.[1] as { params: Record<string, unknown> }).params;
    expect(params.date_debut_obs).toBe('2026-12-26T20:20:00Z');
    vi.setSystemTime(NOW + 86_400_001);
    expect(await round()).toEqual([2, 3]);
  });
});
