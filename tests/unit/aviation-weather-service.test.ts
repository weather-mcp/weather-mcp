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

import { AviationWeatherService, EMPTY_FEED_RESPONSE } from '../../src/services/aviationWeather.js';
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

    it.each([
      ['S6', 'getTafByStation', TAF_ROW],
      ['H15s', 'getMetarByStation', METAR_ROW]
    ] as const)('%s: %s returns the row whose icaoId matches, not the first row, and null when none does', async (_id, method, row) => {
      mockGet.mockImplementationOnce(() => ok([{ ...row, icaoId: 'KCOS' }, row]));
      expect(await new AviationWeatherService()[method]('KDEN')).toEqual(row);

      mockGet.mockImplementationOnce(() => ok([{ ...row, icaoId: 'KCOS' }]));
      expect(await new AviationWeatherService()[method]('KDEN')).toBeNull();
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
    const EMPTY_BODY_204: [string, unknown, number] = ["'' with 204", '', 204];
    const EMPTIES: Array<[string, unknown, number]> = [
      EMPTY_BODY_204,
      ["'  \\n' with 200", '  \n', 200],
      ['[] with 200', [], 200]
    ];

    for (const name of METHOD_NAMES) {
      // parseRows is shared by every method: the full table runs on tafBox, the other methods keep one row each for their own empty result.
      it.each(name === 'tafBox' ? EMPTIES : [EMPTY_BODY_204])(`${name}: %s reads as the empty result`, async (_label, data, status) => {
        mockGet.mockImplementation(() => ok(data, status));
        const service = new AviationWeatherService();

        expect(await METHODS[name].call(service)).toEqual(METHODS[name].emptyResult);
      });
    }
  });

  describe('unexpected 200 bodies throw, never read as empty (G4)', () => {
    const EMPTY_OBJECT_SHAPE: [string, unknown] = ['{}', {}];
    const SHAPES: Array<[string, unknown]> = [
      EMPTY_OBJECT_SHAPE,
      ['a short non-JSON string', 'Service maintenance'],
      ['an array holding a string', ['KDEN']],
      ['an array holding null', [null]],
      ['null', null]
    ];

    for (const name of METHOD_NAMES) {
      // parseRows is shared by every method: the full table runs on tafBox, the other methods keep one row each.
      it.each(name === 'tafBox' ? SHAPES : [EMPTY_OBJECT_SHAPE])(`${name}: %s throws the fixed message`, async (_label, data) => {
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

    const BAD_STATION_IDS = ['KJ:K', 'kden', 'KDE', 'KDENX', 'KDEN,EGLL', ''];

    for (const [label, call] of calls) {
      // assertStationId is shared by all three methods: getStationInfo runs every identifier, the others keep 'kden'.
      it.each(label === 'getStationInfo' ? BAD_STATION_IDS : ['kden'])(`${label} refuses %j before any request`, async id => {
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

describe('AviationWeatherService — SIGMET and G-AIRMET world feeds', () => {
  const originalEnabled = CacheConfig.enabled;
  const NOW_S = Math.floor(Date.now() / 1000);

  const SIGMET_ROW = {
    icaoId: 'KKCI',
    seriesId: '8',
    hazard: 'CONV',
    validTimeFrom: NOW_S - 3600,
    validTimeTo: NOW_S + 3600,
    geom: 'AREA',
    coords: [{ lat: 40, lon: -100 }, { lat: 41, lon: -99 }, { lat: 40, lon: -98 }],
    rawSigmet: 'WSUS32 KKCI 282055\nSIGC\nCONVECTIVE SIGMET 8C'
  };
  const EXPIRED_SIGMET_ROW = { ...SIGMET_ROW, seriesId: '7', validTimeFrom: NOW_S - 7200, validTimeTo: NOW_S - 3600 };
  const GAIRMET_ROW = {
    product: 'SIERRA',
    hazard: 'IFR',
    forecastHour: 3,
    validTime: '2026-11-28T18:00:00Z',
    geometryType: 'AREA',
    coords: [{ lat: '45.64', lon: '-110.20' }, { lat: '46.00', lon: '-109.00' }, { lat: '45.00', lon: '-109.00' }]
  };
  const NEXT_CYCLE_ROW = { ...GAIRMET_ROW, forecastHour: 0, validTime: '2026-11-28T21:00:00Z' };

  type Feed = 'sigmet' | 'gairmet0' | 'gairmet3' | 'gairmet6';

  const FEEDS: Record<
    Feed,
    {
      call: (service: AviationWeatherService) => Promise<unknown[]>;
      path: string;
      params: Record<string, string>;
      row: Record<string, unknown>;
    }
  > = {
    sigmet: { call: s => s.getSigmets(), path: '/sigmet', params: { format: 'json' }, row: SIGMET_ROW },
    gairmet0: {
      call: s => s.getGAirmets(0),
      path: '/gairmet',
      params: { format: 'json', fore: '0' },
      row: GAIRMET_ROW
    },
    gairmet3: {
      call: s => s.getGAirmets(3),
      path: '/gairmet',
      params: { format: 'json', fore: '3' },
      row: GAIRMET_ROW
    },
    gairmet6: {
      call: s => s.getGAirmets(6),
      path: '/gairmet',
      params: { format: 'json', fore: '6' },
      row: GAIRMET_ROW
    }
  };

  const FEED_NAMES = Object.keys(FEEDS) as Feed[];

  // All four feeds share pullFeed and parseFeed; fore 3 and 6 differ from fore 0 only by the fore parameter and the cache key,
  // which "request path and params" and "hold their own entry" check for every feed.
  const PULL_FEEDS: Feed[] = ['sigmet', 'gairmet0'];

  /** A promise and the function that resolves it, so two callers can be held on one pull. */
  function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }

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
    it.each(FEED_NAMES)('%s requests the exact path and params', async name => {
      const f = FEEDS[name];
      mockGet.mockImplementation(() => ok([f.row]));
      const service = new AviationWeatherService();

      expect(await f.call(service)).toEqual([f.row]);

      expect(mockGet).toHaveBeenCalledTimes(1);
      expect(mockGet).toHaveBeenCalledWith(f.path, { params: f.params });
      expect(Object.keys(mockGet.mock.calls[0][1].params)).toEqual(Object.keys(f.params));
    });

    it('refuses a forecast hour outside 0, 3 and 6 before any request', async () => {
      const service = new AviationWeatherService();

      await expect(service.getGAirmets(9 as 0)).rejects.toThrow(
        'Invalid G-AIRMET forecast hour: must be 0, 3 or 6'
      );
      expect(mockGet).not.toHaveBeenCalled();
    });
  });

  describe('strict envelope (G4, G111)', () => {
    it.each(FEED_NAMES)('%s: [] with 200 is returned as []', async name => {
      mockGet.mockImplementation(() => ok([]));
      const service = new AviationWeatherService();

      expect(await FEEDS[name].call(service)).toEqual([]);
    });

    // A world feed with no body has said nothing; it is not an honest empty.
    const SHAPES: Array<[string, unknown, number]> = [
      ['{} with 200', {}, 200],
      ['an error object with 200', { error: 'maintenance' }, 200],
      ['a short non-JSON string with 200', 'Service maintenance', 200],
      ['an HTML page with 200', '<html><body>Maintenance</body></html>', 200],
      ['null with 200', null, 200],
      ['an array holding a string', ['SIGMET'], 200],
      ['an array holding null', [null], 200]
    ];

    // An empty body (G111: `''`, never `null`) has its own fixed message; same class, one request.
    const EMPTY_BODIES: Array<[string, unknown, number]> = [
      ["'' with 204", '', 204],
      ["'' with 200", '', 200],
      ["'  \\n' with 200", '  \n', 200]
    ];

    for (const name of PULL_FEEDS) {
      it.each(EMPTY_BODIES)(`${name}: %s throws the empty-response message`, async (_label, data, status) => {
        mockGet.mockImplementation(() => ok(data, status));
        const service = new AviationWeatherService();

        const error = await FEEDS[name].call(service).then(
          () => undefined,
          (e: unknown) => e
        );

        expect(error).toBeInstanceOf(ApiError);
        expect(error).not.toBeInstanceOf(ServiceUnavailableError);
        expect((error as ApiError).message).toBe(EMPTY_FEED_RESPONSE);
        expect((error as ApiError).userMessage).toBe(EMPTY_FEED_RESPONSE);
        expect(mockGet).toHaveBeenCalledTimes(1);
      });

      it.each(SHAPES)(`${name}: %s throws the fixed message`, async (_label, data, status) => {
        mockGet.mockImplementation(() => ok(data, status));
        const service = new AviationWeatherService();

        const error = await FEEDS[name].call(service).then(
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

    it('an unexpected body is not cached: the next call requests again', async () => {
      let call = 0;
      mockGet.mockImplementation(() => {
        call += 1;
        return call === 1 ? ok('', 204) : ok([SIGMET_ROW]);
      });
      const service = new AviationWeatherService();

      await expect(service.getSigmets()).rejects.toThrow(EMPTY_FEED_RESPONSE);
      expect(await service.getSigmets()).toEqual([SIGMET_ROW]);
      expect(mockGet).toHaveBeenCalledTimes(2);
    });

    it('an empty G-AIRMET answer is not cached: the next call requests again', async () => {
      let call = 0;
      mockGet.mockImplementation(() => {
        call += 1;
        return call === 1 ? ok('', 204) : ok([]);
      });
      const service = new AviationWeatherService();

      await expect(service.getGAirmets(0)).rejects.toThrow(EMPTY_FEED_RESPONSE);
      expect(await service.getGAirmets(0)).toEqual([]);
      expect(mockGet).toHaveBeenCalledTimes(2);
    });
  });

  describe('retry (contract)', () => {
    it.each(PULL_FEEDS)('%s: a 503 is retried', async name => {
      let call = 0;
      mockGet.mockImplementation(() => {
        call += 1;
        return call === 1 ? statusRejection(503) : ok([FEEDS[name].row]);
      });
      const service = new AviationWeatherService();
      vi.useFakeTimers();

      const { value, error } = await runToSettled(() => FEEDS[name].call(service));

      expect(error).toBeUndefined();
      expect(value).toEqual([FEEDS[name].row]);
      expect(mockGet).toHaveBeenCalledTimes(2);
    });

    it.each(PULL_FEEDS)('%s: a timeout is not retried (G137)', async name => {
      mockGet.mockImplementation(() =>
        Promise.reject(networkError('timeout of 30000ms exceeded', 'ECONNABORTED'))
      );
      const service = new AviationWeatherService();
      vi.useFakeTimers();

      const { error } = await runToSettled(() => FEEDS[name].call(service));

      expect(mockGet).toHaveBeenCalledTimes(1);
      expect(error).toBeInstanceOf(ServiceUnavailableError);
    });
  });

  describe('caching and in-flight dedupe', () => {
    it.each(PULL_FEEDS)('%s: a second call is served from cache', async name => {
      mockGet.mockImplementation(() => ok([FEEDS[name].row]));
      const service = new AviationWeatherService();

      const first = await FEEDS[name].call(service);
      const second = await FEEDS[name].call(service);

      expect(mockGet).toHaveBeenCalledTimes(1);
      expect(second).toEqual(first);
    });

    it('each G-AIRMET forecast hour and the SIGMET feed hold their own entry', async () => {
      mockGet.mockImplementation((path: string) => ok([path === '/sigmet' ? SIGMET_ROW : GAIRMET_ROW]));
      const service = new AviationWeatherService();

      for (const name of FEED_NAMES) {
        await FEEDS[name].call(service);
      }
      for (const name of FEED_NAMES) {
        await FEEDS[name].call(service);
      }

      expect(mockGet).toHaveBeenCalledTimes(4);
      expect(mockGet.mock.calls.map(c => c[1].params.fore ?? 'sigmet')).toEqual(['sigmet', '0', '3', '6']);
    });

    it.each(PULL_FEEDS)('%s: two concurrent calls make one request', async name => {
      const gate = deferred<{ data: unknown; status: number }>();
      mockGet.mockImplementation(() => gate.promise);
      const service = new AviationWeatherService();

      const a = FEEDS[name].call(service);
      const b = FEEDS[name].call(service);
      gate.resolve({ data: [FEEDS[name].row], status: 200 });

      expect(await a).toEqual([FEEDS[name].row]);
      expect(await b).toEqual([FEEDS[name].row]);
      expect(mockGet).toHaveBeenCalledTimes(1);
    });

    it.each(PULL_FEEDS)('%s: concurrent calls share one pull with the cache disabled (G169)', async name => {
      (CacheConfig as { enabled: boolean }).enabled = false;
      const gate = deferred<{ data: unknown; status: number }>();
      mockGet.mockImplementation(() => gate.promise);
      const service = new AviationWeatherService();

      const both = Promise.all([FEEDS[name].call(service), FEEDS[name].call(service)]);
      gate.resolve({ data: [FEEDS[name].row], status: 200 });

      expect(await both).toEqual([[FEEDS[name].row], [FEEDS[name].row]]);
      expect(mockGet).toHaveBeenCalledTimes(1);
    });

    it.each(PULL_FEEDS)('%s: after a rejected pull the next call requests again', async name => {
      let call = 0;
      mockGet.mockImplementation(() => {
        call += 1;
        return call === 1 ? statusRejection(404) : ok([FEEDS[name].row]);
      });
      const service = new AviationWeatherService();

      const [first, second] = await Promise.allSettled([FEEDS[name].call(service), FEEDS[name].call(service)]);
      expect(first.status).toBe('rejected');
      expect(second.status).toBe('rejected');
      expect(mockGet).toHaveBeenCalledTimes(1);

      expect(await FEEDS[name].call(service)).toEqual([FEEDS[name].row]);
      expect(mockGet).toHaveBeenCalledTimes(2);
    });

    it.each(PULL_FEEDS)('%s: with the cache disabled nothing is written', async name => {
      mockGet.mockImplementation(() => ok([FEEDS[name].row]));
      const service = new AviationWeatherService();

      (CacheConfig as { enabled: boolean }).enabled = false;
      await FEEDS[name].call(service);
      (CacheConfig as { enabled: boolean }).enabled = true;
      await FEEDS[name].call(service);

      expect(mockGet).toHaveBeenCalledTimes(2);
    });

    it.each(PULL_FEEDS)('%s: with the cache disabled every call requests', async name => {
      mockGet.mockImplementation(() => ok([FEEDS[name].row]));
      const service = new AviationWeatherService();
      (CacheConfig as { enabled: boolean }).enabled = false;

      await FEEDS[name].call(service);
      await FEEDS[name].call(service);

      expect(mockGet).toHaveBeenCalledTimes(2);
    });
  });

  describe('the cached list is complete and unfiltered (G6)', () => {
    it('the cached SIGMET list still holds an expired item', async () => {
      mockGet.mockImplementation(() => ok([EXPIRED_SIGMET_ROW, SIGMET_ROW]));
      const service = new AviationWeatherService();

      expect(await service.getSigmets()).toEqual([EXPIRED_SIGMET_ROW, SIGMET_ROW]);
      expect(await service.getSigmets()).toEqual([EXPIRED_SIGMET_ROW, SIGMET_ROW]);
      expect(mockGet).toHaveBeenCalledTimes(1);
    });

    it('the cached G-AIRMET list still holds an item that expired', async () => {
      const expired = { ...GAIRMET_ROW, tag: '1W', expireTime: NOW_S - 3600 };
      mockGet.mockImplementation(() => ok([expired, GAIRMET_ROW]));
      const service = new AviationWeatherService();

      await service.getGAirmets(3);
      expect(await service.getGAirmets(3)).toEqual([expired, GAIRMET_ROW]);
      expect(mockGet).toHaveBeenCalledTimes(1);
    });
  });

  describe('a G-AIRMET cycle change is never cached (GD2 rule 0)', () => {
    it.each([0, 3, 6] as const)('fore=%s: a two-validTime pull is returned whole and not cached', async hour => {
      const twoCycles = [GAIRMET_ROW, NEXT_CYCLE_ROW];
      mockGet.mockImplementation(() => ok(twoCycles));
      const service = new AviationWeatherService();

      expect(await service.getGAirmets(hour)).toEqual(twoCycles);
      expect(await service.getGAirmets(hour)).toEqual(twoCycles);

      expect(mockGet).toHaveBeenCalledTimes(2);
    });

    it('the next call after a cycle change caches the settled snapshot', async () => {
      let call = 0;
      mockGet.mockImplementation(() => {
        call += 1;
        return ok(call === 1 ? [GAIRMET_ROW, NEXT_CYCLE_ROW] : [NEXT_CYCLE_ROW, { ...NEXT_CYCLE_ROW, tag: '2W' }]);
      });
      const service = new AviationWeatherService();

      await service.getGAirmets(0);
      await service.getGAirmets(0);
      await service.getGAirmets(0);

      expect(mockGet).toHaveBeenCalledTimes(2);
    });

    it('an item with no validTime beside a dated one keeps the pull out of the cache', async () => {
      const undated = { ...GAIRMET_ROW, validTime: undefined };
      mockGet.mockImplementation(() => ok([GAIRMET_ROW, undated]));
      const service = new AviationWeatherService();

      await service.getGAirmets(3);
      await service.getGAirmets(3);

      expect(mockGet).toHaveBeenCalledTimes(2);
    });

    it('the SIGMET feed is cached whatever its items carry', async () => {
      mockGet.mockImplementation(() => ok([SIGMET_ROW, { ...SIGMET_ROW, validTime: 'x' }]));
      const service = new AviationWeatherService();

      await service.getSigmets();
      await service.getSigmets();

      expect(mockGet).toHaveBeenCalledTimes(1);
    });
  });
});

// ---------------------------------------------------------------------------
// Diff-review gate rows (claude-MAJOR-5: S8, S15, S16). Each entry expires at its own TTL, never
// at the 24 h station-info one: still served one millisecond before it, requested again one
// millisecond after. The cache reads `Date.now`, so the fake clock moves by `setSystemTime` (G133).
// ---------------------------------------------------------------------------

describe('AviationWeatherService — each entry expires at its own TTL (claude-MAJOR-5)', () => {
  const originalEnabled = CacheConfig.enabled;
  const START = Date.UTC(2026, 10, 28, 18, 0, 0);
  const SIGMET_ROW = { icaoId: 'KKCI', seriesId: '8', hazard: 'CONV', rawSigmet: 'CONVECTIVE SIGMET 8C' };
  const GAIRMET_ROW = { product: 'SIERRA', hazard: 'IFR', forecastHour: 3, validTime: '2026-11-28T18:00:00Z' };

  const ENTRIES: Array<{
    name: string;
    call: (service: AviationWeatherService) => Promise<unknown>;
    row: Record<string, unknown>;
    ttl: () => number;
  }> = [
    { name: 'getSigmets (S8)', call: s => s.getSigmets(), row: SIGMET_ROW, ttl: () => CacheConfig.ttl.alerts },
    { name: 'getGAirmets(0) (S8)', call: s => s.getGAirmets(0), row: GAIRMET_ROW, ttl: () => CacheConfig.ttl.alerts },
    { name: 'getGAirmets(3) (S8)', call: s => s.getGAirmets(3), row: GAIRMET_ROW, ttl: () => CacheConfig.ttl.alerts },
    { name: 'getGAirmets(6) (S8)', call: s => s.getGAirmets(6), row: GAIRMET_ROW, ttl: () => CacheConfig.ttl.alerts },
    { name: 'getTafByStation (S15)', call: s => s.getTafByStation('KDEN'), row: TAF_ROW, ttl: () => CacheConfig.ttl.aviationTaf },
    { name: 'getTafsInBoundingBox', call: s => s.getTafsInBoundingBox(BOX), row: TAF_ROW, ttl: () => CacheConfig.ttl.aviationTaf },
    { name: 'getPirepsInBoundingBox (S16)', call: s => s.getPirepsInBoundingBox(BOX, 3), row: PIREP_ROW, ttl: () => CacheConfig.ttl.alerts }
  ];

  beforeEach(() => {
    mockGet.mockReset();
    (CacheConfig as { enabled: boolean }).enabled = true;
    vi.useFakeTimers();
    vi.setSystemTime(START);
  });

  afterEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = originalEnabled;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('the TTLs these rows rely on are shorter than the station-info entry', () => {
    expect(CacheConfig.ttl.alerts).toBeLessThan(CacheConfig.ttl.aviationStationInfo);
    expect(CacheConfig.ttl.aviationTaf).toBeLessThan(CacheConfig.ttl.aviationStationInfo);
  });

  it.each(ENTRIES)('$name: served from cache until its TTL, requested again after it', async entry => {
    mockGet.mockImplementation(() => ok([entry.row]));
    const service = new AviationWeatherService();

    await entry.call(service);
    vi.setSystemTime(START + entry.ttl() - 1);
    await entry.call(service);
    expect(mockGet).toHaveBeenCalledTimes(1);

    vi.setSystemTime(START + entry.ttl() + 1);
    await entry.call(service);
    expect(mockGet).toHaveBeenCalledTimes(2);
  });
});
