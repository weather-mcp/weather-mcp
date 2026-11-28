import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// The `vi.mock('axios')` template of metar-service.test.ts (the METAR lock, not edited): `get`
// routes a rejection through the service's own registered error interceptor before it reaches the
// retry logic, exactly as real axios does, so the retry decision sees the mapped error (G70).
const { mockGet } = vi.hoisted(() => ({
  mockGet: vi.fn()
}));

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => {
      let errorInterceptor: ((error: unknown) => Promise<never>) | undefined;
      return {
        get: (...args: unknown[]) =>
          mockGet(...args).catch((error: unknown) => {
            if (errorInterceptor) {
              return errorInterceptor(error);
            }
            throw error;
          }),
        defaults: { headers: { common: {} as Record<string, string> } },
        interceptors: {
          response: {
            use: (_onFulfilled: unknown, onRejected: (error: unknown) => Promise<never>) => {
              errorInterceptor = onRejected;
            }
          }
        }
      };
    })
  }
}));

import { AviationWeatherService } from '../../src/services/aviationWeather.js';
import { ApiError, ServiceUnavailableError } from '../../src/errors/ApiError.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';
import type { BoundingBox } from '../../src/types/aviationWeather.js';

const BOX: BoundingBox = { minLat: 39, minLon: -106, maxLat: 41, maxLon: -103 };
const UNEXPECTED = 'AviationWeather API returned an unexpected response';

const STATION_ROW = { icaoId: 'KDEN', site: 'Denver Intl', lat: 39.85, lon: -104.66, siteType: ['METAR', 'TAF'] };
const TAF_ROW = { icaoId: 'KDEN', rawTAF: 'TAF KDEN 281720Z 2818/2924 18010KT P6SM FEW200', fcsts: [] };
const METAR_ROW = { icaoId: 'KDEN', rawOb: 'METAR KDEN 281753Z 18010KT 10SM FEW200 10/M05 A3001' };
const PIREP_ROW = { obsTime: 1795885200, lat: 40.1, lon: -104.2, rawOb: 'DEN UA /OV DEN/TM 1800/FL080/TP B737/TB LGT' };

function ok(data: unknown, status = 200) {
  return Promise.resolve({ data, status });
}

function statusRejection(status: number) {
  return Promise.reject({
    response: { status, data: '<html><body>Service Unavailable</body></html>', headers: { 'content-type': 'text/html' } }
  });
}

const networkError = (message: string, code: string) => Object.assign(new Error(message), { code });

/** Start the call, drive the clock past every backoff, then settle it (G133: start, advance, await). */
async function runToSettled<T>(start: () => Promise<T>): Promise<{ value?: T; error?: unknown }> {
  const settled = start().then(
    value => ({ value }),
    (error: unknown) => ({ error })
  );
  await vi.advanceTimersByTimeAsync(30_000);
  return settled;
}

type Method = 'stationInfo' | 'tafById' | 'tafBox' | 'metarById' | 'pirepBox';

/** One entry per new method: how to call it, the request it must make, and a one-row answer. */
const METHODS: Record<
  Method,
  {
    call: (service: AviationWeatherService) => Promise<unknown>;
    path: string;
    params: Record<string, string>;
    row: Record<string, unknown>;
    retried: boolean;
    emptyResult: null | [];
  }
> = {
  stationInfo: {
    call: s => s.getStationInfo('KDEN'),
    path: '/stationinfo',
    params: { ids: 'KDEN', format: 'json' },
    row: STATION_ROW,
    retried: true,
    emptyResult: null
  },
  tafById: {
    call: s => s.getTafByStation('KDEN'),
    path: '/taf',
    params: { ids: 'KDEN', format: 'json' },
    row: TAF_ROW,
    retried: true,
    emptyResult: null
  },
  tafBox: {
    call: s => s.getTafsInBoundingBox(BOX),
    path: '/taf',
    params: { bbox: '39,-106,41,-103', format: 'json' },
    row: TAF_ROW,
    retried: true,
    emptyResult: []
  },
  metarById: {
    call: s => s.getMetarByStation('KDEN'),
    path: '/metar',
    params: { ids: 'KDEN', format: 'json' },
    row: METAR_ROW,
    retried: false,
    emptyResult: null
  },
  pirepBox: {
    call: s => s.getPirepsInBoundingBox(BOX, 3),
    path: '/pirep',
    params: { bbox: '39,-106,41,-103', age: '3', format: 'json' },
    row: PIREP_ROW,
    retried: false,
    emptyResult: []
  }
};

const METHOD_NAMES = Object.keys(METHODS) as Method[];

describe('AviationWeatherService — TAF, station info, station METAR and PIREPs', () => {
  const originalEnabled = CacheConfig.enabled;

  beforeEach(() => {
    mockGet.mockReset();
    (CacheConfig as { enabled: boolean }).enabled = true;
  });

  afterEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = originalEnabled;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('request path and params', () => {
    it.each(METHOD_NAMES)('%s requests the exact path and params', async name => {
      const m = METHODS[name];
      mockGet.mockImplementation(() => ok([m.row]));
      const service = new AviationWeatherService();

      await m.call(service);

      expect(mockGet).toHaveBeenCalledTimes(1);
      expect(mockGet).toHaveBeenCalledWith(m.path, { params: m.params });
      // Key order is part of the query string the client builds.
      expect(Object.keys(mockGet.mock.calls[0][1].params)).toEqual(Object.keys(m.params));
    });

    it('clamps a bounding box before the request', async () => {
      mockGet.mockImplementation(() => ok([]));
      const service = new AviationWeatherService();

      await service.getTafsInBoundingBox({ minLat: -95, minLon: -190, maxLat: 95, maxLon: -170 });

      expect(mockGet.mock.calls[0][1].params.bbox).toBe('-90,-180,90,-170');
    });
  });

  describe('one-row answers', () => {
    it('returns the station row whose icaoId matches, and null when none does', async () => {
      mockGet.mockImplementationOnce(() => ok([STATION_ROW]));
      mockGet.mockImplementationOnce(() => ok([{ ...STATION_ROW, icaoId: 'KCOS' }]));
      const service = new AviationWeatherService();

      expect(await service.getStationInfo('KDEN')).toEqual(STATION_ROW);
      expect(await service.getStationInfo('KAPA')).toBeNull();
    });

    it('returns the TAF and the METAR of the station asked for', async () => {
      mockGet.mockImplementationOnce(() => ok([TAF_ROW]));
      mockGet.mockImplementationOnce(() => ok([METAR_ROW]));
      const service = new AviationWeatherService();

      expect(await service.getTafByStation('KDEN')).toEqual(TAF_ROW);
      expect(await service.getMetarByStation('KDEN')).toEqual(METAR_ROW);
    });

    it('returns every row of a box answer unchanged', async () => {
      mockGet.mockImplementationOnce(() => ok([TAF_ROW, { ...TAF_ROW, icaoId: 'KCOS' }]));
      mockGet.mockImplementationOnce(() => ok([PIREP_ROW, PIREP_ROW]));
      const service = new AviationWeatherService();

      expect(await service.getTafsInBoundingBox(BOX)).toHaveLength(2);
      expect(await service.getPirepsInBoundingBox(BOX, 3)).toHaveLength(2);
    });
  });

  describe('empty answers (G111: axios delivers an empty body as an empty string)', () => {
    const EMPTIES: Array<[string, unknown, number]> = [
      ["'' with 204", '', 204],
      ["'  \\n' with 200", '  \n', 200],
      ['[] with 200', [], 200]
    ];

    for (const name of METHOD_NAMES) {
      it.each(EMPTIES)(`${name}: %s reads as the empty result`, async (_label, data, status) => {
        mockGet.mockImplementation(() => ok(data, status));
        const service = new AviationWeatherService();

        expect(await METHODS[name].call(service)).toEqual(METHODS[name].emptyResult);
      });
    }
  });

  describe('unexpected 200 bodies throw, never read as empty (G4)', () => {
    const SHAPES: Array<[string, unknown]> = [
      ['{}', {}],
      ['a short non-JSON string', 'Service maintenance'],
      ['an array holding a string', ['KDEN']],
      ['an array holding null', [null]],
      ['null', null]
    ];

    for (const name of METHOD_NAMES) {
      it.each(SHAPES)(`${name}: %s throws the fixed message`, async (_label, data) => {
        mockGet.mockImplementation(() => ok(data));
        const service = new AviationWeatherService();

        const error = await METHODS[name].call(service).then(
          () => undefined,
          (e: unknown) => e
        );

        expect(error).toBeInstanceOf(ApiError);
        expect(error).not.toBeInstanceOf(ServiceUnavailableError);
        expect((error as ApiError).message).toBe(UNEXPECTED);
        expect((error as ApiError).userMessage).toBe(UNEXPECTED);
        expect(mockGet).toHaveBeenCalledTimes(1);
      });
    }
  });

  describe('retry by call site (G132)', () => {
    for (const name of METHOD_NAMES) {
      const m = METHODS[name];
      const expectedCalls = m.retried ? 2 : 1;
      it(`${name}: a 503 makes ${expectedCalls} call(s)`, async () => {
        let call = 0;
        mockGet.mockImplementation(() => {
          call += 1;
          return call === 1 ? statusRejection(503) : ok([m.row]);
        });
        const service = new AviationWeatherService();
        vi.useFakeTimers();

        const { value, error } = await runToSettled(() => m.call(service));

        expect(mockGet).toHaveBeenCalledTimes(expectedCalls);
        if (m.retried) {
          expect(error).toBeUndefined();
          expect(value).not.toBeNull();
        } else {
          expect(error).toBeInstanceOf(ServiceUnavailableError);
        }
      });
    }

    it.each(METHOD_NAMES)('%s: a timeout is not retried (G137)', async name => {
      mockGet.mockImplementation(() =>
        Promise.reject(networkError('timeout of 30000ms exceeded', 'ECONNABORTED'))
      );
      const service = new AviationWeatherService();
      vi.useFakeTimers();

      const { error } = await runToSettled(() => METHODS[name].call(service));

      expect(mockGet).toHaveBeenCalledTimes(1);
      expect(error).toBeInstanceOf(ServiceUnavailableError);
      expect((error as ServiceUnavailableError).causeCode).toBe('ECONNABORTED');
      expect((error as ServiceUnavailableError).userMessage).toBe('AviationWeather API request timed out');
    });

    it('a sustained 503 on a contract method runs the whole ladder (4 calls)', async () => {
      mockGet.mockImplementation(() => statusRejection(503));
      const service = new AviationWeatherService();
      vi.useFakeTimers();

      const { error } = await runToSettled(() => service.getTafByStation('KDEN'));

      expect(mockGet).toHaveBeenCalledTimes(4);
      expect(error).toBeInstanceOf(ServiceUnavailableError);
    });
  });

  describe('caching', () => {
    it.each(METHOD_NAMES)('%s: a second identical call makes no request', async name => {
      mockGet.mockImplementation(() => ok([METHODS[name].row]));
      const service = new AviationWeatherService();

      const first = await METHODS[name].call(service);
      const second = await METHODS[name].call(service);

      expect(mockGet).toHaveBeenCalledTimes(1);
      expect(second).toEqual(first);
    });

    it('a station that is not found is requested again each time', async () => {
      mockGet.mockImplementation(() => ok('', 204));
      const service = new AviationWeatherService();

      expect(await service.getStationInfo('KDEN')).toBeNull();
      expect(await service.getStationInfo('KDEN')).toBeNull();

      expect(mockGet).toHaveBeenCalledTimes(2);
    });

    it('a no-TAF answer is served from cache', async () => {
      mockGet.mockImplementation(() => ok([]));
      const service = new AviationWeatherService();

      expect(await service.getTafByStation('KGAI')).toBeNull();
      expect(await service.getTafByStation('KGAI')).toBeNull();

      expect(mockGet).toHaveBeenCalledTimes(1);
    });

    it('a no-METAR answer is served from cache', async () => {
      mockGet.mockImplementation(() => ok('', 204));
      const service = new AviationWeatherService();

      expect(await service.getMetarByStation('KGAI')).toBeNull();
      expect(await service.getMetarByStation('KGAI')).toBeNull();

      expect(mockGet).toHaveBeenCalledTimes(1);
    });

    it('distinct stations, boxes and ages do not share an entry', async () => {
      mockGet.mockImplementation(() => ok([]));
      const service = new AviationWeatherService();

      await service.getTafByStation('KDEN');
      await service.getTafByStation('KCOS');
      await service.getPirepsInBoundingBox(BOX, 3);
      await service.getPirepsInBoundingBox(BOX, 6);
      await service.getTafsInBoundingBox(BOX);
      await service.getTafsInBoundingBox({ ...BOX, maxLat: 42 });

      expect(mockGet).toHaveBeenCalledTimes(6);
    });

    it('the station TAF, station METAR and box TAF entries do not collide', async () => {
      mockGet.mockImplementation((path: string) => ok(path === '/metar' ? [METAR_ROW] : [TAF_ROW]));
      const service = new AviationWeatherService();

      expect(await service.getTafByStation('KDEN')).toEqual(TAF_ROW);
      expect(await service.getMetarByStation('KDEN')).toEqual(METAR_ROW);
      expect(mockGet).toHaveBeenCalledTimes(2);
    });

    it('a failed request is not cached', async () => {
      let call = 0;
      mockGet.mockImplementation(() => {
        call += 1;
        return call === 1 ? statusRejection(404) : ok([TAF_ROW]);
      });
      const service = new AviationWeatherService();

      await expect(service.getTafByStation('KDEN')).rejects.toThrow(ApiError);
      expect(await service.getTafByStation('KDEN')).toEqual(TAF_ROW);
      expect(mockGet).toHaveBeenCalledTimes(2);
    });

    // G169: the write guard is the one a test can see. Call with the cache off, turn it on, call
    // again: a write that ignored the switch would answer the second call from cache.
    it.each(METHOD_NAMES)('%s: with the cache disabled nothing is written', async name => {
      mockGet.mockImplementation(() => ok([METHODS[name].row]));
      const service = new AviationWeatherService();

      (CacheConfig as { enabled: boolean }).enabled = false;
      await METHODS[name].call(service);
      (CacheConfig as { enabled: boolean }).enabled = true;
      await METHODS[name].call(service);

      expect(mockGet).toHaveBeenCalledTimes(2);
    });

    it.each(METHOD_NAMES)('%s: with the cache disabled every call requests', async name => {
      mockGet.mockImplementation(() => ok([METHODS[name].row]));
      const service = new AviationWeatherService();
      (CacheConfig as { enabled: boolean }).enabled = false;

      await METHODS[name].call(service);
      await METHODS[name].call(service);

      expect(mockGet).toHaveBeenCalledTimes(2);
    });
  });

  describe('station identifier re-check (G5)', () => {
    const calls: Array<[string, (s: AviationWeatherService, id: string) => Promise<unknown>]> = [
      ['getStationInfo', (s, id) => s.getStationInfo(id)],
      ['getTafByStation', (s, id) => s.getTafByStation(id)],
      ['getMetarByStation', (s, id) => s.getMetarByStation(id)]
    ];

    for (const [label, call] of calls) {
      it.each(['KJ:K', 'kden', 'KDE', 'KDENX', 'KDEN,EGLL', ''])(`${label} refuses %j before any request`, async id => {
        const service = new AviationWeatherService();

        await expect(call(service, id)).rejects.toThrow(
          'Invalid station identifier: must be a four-character ICAO identifier'
        );
        expect(mockGet).not.toHaveBeenCalled();
      });
    }
  });

  describe('logs never carry the station identifier', () => {
    const SENTINEL = 'ZQ9X';

    const ANSWERS: Array<[string, () => Promise<unknown>]> = [
      ['a row', () => ok([{ icaoId: SENTINEL, rawTAF: `TAF ${SENTINEL}`, rawOb: `METAR ${SENTINEL}` }])],
      ['a 204', () => ok('', 204)],
      ['a 503', () => statusRejection(503)],
      ['a 404 with a JSON message naming it', () =>
        Promise.reject({ response: { status: 404, data: { message: `unknown ${SENTINEL}` }, headers: {} } })],
      ['an unexpected shape', () => ok({ station: SENTINEL })],
      ['a refused connection', () => Promise.reject(networkError(`connect ECONNREFUSED ${SENTINEL}`, 'ECONNREFUSED'))]
    ];

    it.each(ANSWERS)('after %s, no logger argument contains the sentinel', async (_label, answer) => {
      const spies = [
        vi.spyOn(logger, 'debug').mockImplementation(() => {}),
        vi.spyOn(logger, 'info').mockImplementation(() => {}),
        vi.spyOn(logger, 'warn').mockImplementation(() => {}),
        vi.spyOn(logger, 'error').mockImplementation(() => {})
      ];
      mockGet.mockImplementation(answer);
      const service = new AviationWeatherService({ maxRetries: 0 });

      for (const call of [
        () => service.getStationInfo(SENTINEL),
        () => service.getTafByStation(SENTINEL),
        () => service.getMetarByStation(SENTINEL),
        // A second pass reads from cache where the first wrote.
        () => service.getStationInfo(SENTINEL),
        () => service.getTafByStation(SENTINEL),
        () => service.getMetarByStation(SENTINEL)
      ]) {
        await call().catch(() => undefined);
      }

      expect(mockGet).toHaveBeenCalled();
      for (const spy of spies) {
        for (const args of spy.mock.calls) {
          expect(JSON.stringify(args)).not.toContain(SENTINEL);
        }
      }
    });
  });
});
