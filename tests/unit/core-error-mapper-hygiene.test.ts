import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AxiosError, type AxiosInstance } from 'axios';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { NOAAService } from '../../src/services/noaa.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';
import {
  ApiError,
  DataNotFoundError,
  InvalidLocationError,
  ServiceUnavailableError,
  formatErrorForUser
} from '../../src/errors/ApiError.js';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { stubAdapter, type Answer } from '../helpers/stubAdapter.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { MetnoService } from '../../src/services/metno.js';
import type { MetnoDailyAggregate, MetnoDailyForecast } from '../../src/utils/metnoParse.js';

/**
 * Pins the NOAA and Open-Meteo error-mapper table: ETIMEDOUT is unavailability (and still
 * retried), the generic fallback is fixed text, a null error body does not throw a TypeError,
 * and neither NOAA's nor Open-Meteo's thrown errors carry the upstream text. Every row drives the real service through a
 * stub adapter, so the real response interceptor runs (G45, G70). The request count on each
 * row is the positive control that the stub reached the mapper.
 */

const POINT = { lat: 39.7392, lon: -104.9903 };
const BACKOFF_BUDGET_MS = 30_000;
const SENTINEL = 'zq-core-axios-sentinel';

type Svc = 'NOAA' | 'Open-Meteo';
type Drive = {
  service: Svc;
  label: string;
  /** Adapter calls an ETIMEDOUT makes at the default maxRetries. */
  ladder: number;
  make: (opts?: { maxRetries: number }) => { client: AxiosInstance; call: () => Promise<unknown> };
};

const privateClient = (service: object, key: string): AxiosInstance =>
  (service as unknown as Record<string, AxiosInstance>)[key];

const DRIVES: Drive[] = [
  {
    service: 'Open-Meteo',
    label: 'archive client',
    ladder: 4,
    make: (opts) => {
      const s = new OpenMeteoService(opts);
      return {
        client: privateClient(s, 'client'),
        call: () => s.getHistoricalWeather(POINT.lat, POINT.lon, '2024-01-01', '2024-01-02')
      };
    }
  },
  {
    service: 'Open-Meteo',
    label: 'forecast client',
    ladder: 4,
    make: (opts) => {
      const s = new OpenMeteoService(opts);
      return { client: privateClient(s, 'forecastClient'), call: () => s.getForecast(POINT.lat, POINT.lon) };
    }
  },
  {
    service: 'NOAA',
    label: 'points client',
    ladder: 4,
    make: (opts) => {
      const s = new NOAAService(opts);
      return { client: privateClient(s, 'client'), call: () => s.getPointData(POINT.lat, POINT.lon) };
    }
  },
  {
    // The NWPS client has no retry ladder: one request, whatever the code.
    service: 'NOAA',
    label: 'NWPS client',
    ladder: 1,
    make: (opts) => {
      const s = new NOAAService(opts);
      return { client: privateClient(s, 'nwpsClient'), call: () => s.getNWPSGauge('TOPK1') };
    }
  }
];

async function settleRejection(start: () => Promise<unknown>): Promise<unknown> {
  const pending = start().then(
    () => new Error('expected a rejection, got a resolution'),
    (e: unknown) => e
  );
  await vi.advanceTimersByTimeAsync(BACKOFF_BUDGET_MS);
  return pending;
}

/** A counted adapter that rejects with a code-less AxiosError carrying `message`. */
function codeLessRejection(client: AxiosInstance, message: string): { calls: () => number } {
  let n = 0;
  client.defaults.adapter = (config) => {
    n += 1;
    return Promise.reject(new AxiosError(message, undefined, config));
  };
  return { calls: () => n };
}

describe('NOAA and Open-Meteo error mapper table', () => {
  const originalEnabled = CacheConfig.enabled;

  beforeEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = false;
    vi.useFakeTimers();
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

  describe.each(DRIVES)('$service $label', (drive) => {
    const unavailable = `${drive.service} API is currently unavailable`;

    it('ETIMEDOUT is a ServiceUnavailableError with fixed text, at the unchanged attempt count', async () => {
      const { client, call } = drive.make();
      const recorded = stubAdapter(client, { code: 'ETIMEDOUT' });
      const result = await settleRejection(call);
      expect(result).toBeInstanceOf(ServiceUnavailableError);
      expect((result as ServiceUnavailableError).causeCode).toBe('ETIMEDOUT');
      expect((result as ServiceUnavailableError).message).toBe(unavailable);
      expect(recorded).toHaveLength(drive.ladder);
    });

    it('ETIMEDOUT with maxRetries 0 makes one call', async () => {
      const { client, call } = drive.make({ maxRetries: 0 });
      const recorded = stubAdapter(client, { code: 'ETIMEDOUT' });
      const result = await settleRejection(call);
      expect(result).toBeInstanceOf(ServiceUnavailableError);
      expect((result as ServiceUnavailableError).causeCode).toBe('ETIMEDOUT');
      expect(recorded).toHaveLength(1);
    });

    it('control: ECONNABORTED makes one call', async () => {
      const { client, call } = drive.make();
      const recorded = stubAdapter(client, { code: 'ECONNABORTED' });
      const result = await settleRejection(call);
      expect(result).toBeInstanceOf(ServiceUnavailableError);
      expect((result as ServiceUnavailableError).causeCode).toBe('ECONNABORTED');
      expect(recorded).toHaveLength(1);
    });

    it('generic fallback (EPROTO) is fixed, retryable text', async () => {
      const { client, call } = drive.make();
      const recorded = stubAdapter(client, { code: 'EPROTO' });
      const result = await settleRejection(call);
      expect(result).toBeInstanceOf(ApiError);
      expect(result).not.toBeInstanceOf(ServiceUnavailableError);
      const err = result as ApiError;
      expect(err.message).toBe(`${drive.service} API request failed`);
      expect(err.userMessage).toBe(`Request failed before ${drive.service} answered.`);
      expect(err.isRetryable).toBe(true);
      expect(`${err.message}|${err.userMessage}`).not.toContain('EPROTO');
      expect(recorded.length).toBeGreaterThanOrEqual(1);
    });

    it('generic fallback (code-less error) never carries the axios message', async () => {
      const { client, call } = drive.make();
      const adapter = codeLessRejection(client, SENTINEL);
      const result = await settleRejection(call);
      expect(result).toBeInstanceOf(ApiError);
      const err = result as ApiError;
      expect(err.message).toBe(`${drive.service} API request failed`);
      expect(err.userMessage).toBe(`Request failed before ${drive.service} answered.`);
      expect(err.isRetryable).toBe(true);
      expect(err.message).not.toContain(SENTINEL);
      expect(err.userMessage).not.toContain(SENTINEL);
      expect(formatErrorForUser(err)).not.toContain(SENTINEL);
      expect(adapter.calls()).toBeGreaterThanOrEqual(1);
    });
  });

  // Null-safe body: each status, four body shapes, one class and one message.
  const BODIES: Array<[string, unknown]> = [
    ['null', null],
    ['undefined', undefined],
    ['empty string', ''],
    ['empty object', {}]
  ];
  type BodyRow = {
    name: string;
    drive: Drive;
    status: number;
    check: (err: unknown) => void;
  };
  const omForecast = DRIVES[1];
  const noaaPoints = DRIVES[2];
  const BODY_ROWS: BodyRow[] = [
    {
      name: 'Open-Meteo 400',
      drive: omForecast,
      status: 400,
      check: (err) => {
        expect(err).toBeInstanceOf(InvalidLocationError);
        expect((err as Error).message.startsWith('Invalid request parameters')).toBe(true);
      }
    },
    {
      name: 'Open-Meteo 404',
      drive: omForecast,
      status: 404,
      check: (err) => {
        expect(err).toBeInstanceOf(ApiError);
        expect((err as ApiError).userMessage).toBe('Request failed');
      }
    },
    {
      name: 'NOAA 404',
      drive: noaaPoints,
      status: 404,
      check: (err) => {
        expect(err).toBeInstanceOf(DataNotFoundError);
        expect((err as Error).message.startsWith('Location not found')).toBe(true);
      }
    },
    {
      name: 'NOAA 403',
      drive: noaaPoints,
      status: 403,
      check: (err) => {
        expect(err).toBeInstanceOf(InvalidLocationError);
        expect((err as Error).message).toBe('Invalid request');
      }
    }
  ];

  describe.each(BODY_ROWS)('$name body shapes', (row) => {
    it.each(BODIES)('%s body gives the same class and message as an empty object', async (_label, data) => {
      const { client, call } = row.drive.make();
      const answer: Answer = { status: row.status, data };
      const recorded = stubAdapter(client, answer);
      const result = await settleRejection(call);
      expect(result).not.toBeInstanceOf(TypeError);
      row.check(result);
      expect(recorded).toHaveLength(1);

      const ref = row.drive.make();
      stubAdapter(ref.client, { status: row.status, data: {} });
      const refResult = await settleRejection(ref.call);
      expect((result as Error).message).toBe((refResult as Error).message);
    });
  });

  describe('thrown text: neither NOAA nor Open-Meteo keeps the upstream text (control for the log gate)', () => {
    // plan-openmeteo-error-classes T1: the Open-Meteo reason is no longer quoted.
    it('Open-Meteo 400 reason is not in the thrown message', async () => {
      const { client, call } = omForecast.make();
      stubAdapter(client, { status: 400, data: { reason: 'zq-om-reason' } });
      const result = await settleRejection(call);
      expect(result).toBeInstanceOf(InvalidLocationError);
      expect((result as Error).message).not.toContain('zq-om-reason');
      const ref = omForecast.make();
      stubAdapter(ref.client, { status: 400, data: {} });
      const refResult = await settleRejection(ref.call);
      expect((result as Error).message).toBe((refResult as Error).message);
    });

    it('NOAA 400 detail is not in the thrown message', async () => {
      const { client, call } = noaaPoints.make();
      stubAdapter(client, { status: 400, data: { detail: 'zq-noaa-detail' } });
      const result = await settleRejection(call);
      expect(result).toBeInstanceOf(InvalidLocationError);
      expect((result as Error).message).not.toContain('zq-noaa-detail');
      const ref = noaaPoints.make();
      stubAdapter(ref.client, { status: 400, data: {} });
      const refResult = await settleRejection(ref.call);
      expect((result as Error).message).toBe((refResult as Error).message);
    });

    it('a non-string Open-Meteo reason takes the fixed fallback, never TypeError', async () => {
      const { client, call } = omForecast.make();
      stubAdapter(client, { status: 400, data: { reason: { toString: null } } });
      const result = await settleRejection(call);
      expect(result).toBeInstanceOf(InvalidLocationError);
      expect(result).not.toBeInstanceOf(TypeError);
      expect((result as Error).message).toContain('Invalid request parameters');
    });

    it('a non-string NOAA detail takes the title, then the fixed fallback, never TypeError', async () => {
      const titled = noaaPoints.make();
      stubAdapter(titled.client, { status: 400, data: { detail: { toString: null }, title: 'zq-noaa-title' } });
      const withTitle = await settleRejection(titled.call);
      expect(withTitle).toBeInstanceOf(InvalidLocationError);
      expect((withTitle as Error).message).toBe('Invalid request');
      expect((withTitle as Error).message).not.toContain('zq-noaa-title');

      const bare = noaaPoints.make();
      stubAdapter(bare.client, { status: 404, data: { detail: { toString: null } } });
      const withoutTitle = await settleRejection(bare.call);
      expect(withoutTitle).not.toBeInstanceOf(TypeError);
      expect((withoutTitle as Error).message).toContain('Location not found');
    });
  });

  describe('get_forecast auto serves met.no on an Open-Meteo ETIMEDOUT', () => {
    const TOKYO = { latitude: 35.6762, longitude: 139.6503, days: 5 };

    // Builder copied from noaa-openmeteo-connect-codes.test.ts (not imported).
    function metnoAggregate(): MetnoDailyAggregate {
      const days: MetnoDailyForecast[] = Array.from({ length: 6 }, (_, i) => {
        const date = `2026-09-${String(11 + i).padStart(2, '0')}`;
        return {
          date,
          startsAt: `${date}T00:00:00.000+09:00`,
          hoursCovered: 24,
          complete: true,
          temperatureMaxC: 17,
          temperatureMinC: 10,
          temperatureBasis: 'window',
          precipitationMm: 0,
          precipitationProbabilityMaxPct: 10,
          windSpeedMaxMps: 4,
          windFromDirectionDeg: 180,
          symbolCode: 'partlycloudy_day'
        };
      });
      return {
        timezone: 'Asia/Tokyo',
        elevationM: 20,
        days,
        completeDayCount: days.length,
        entriesSeen: days.length * 4,
        entriesAggregated: days.length * 4,
        entriesTrimmed: false
      };
    }

    // Preservation check: the old generic ApiError was retryable too, so this row stays green
    // when the ETIMEDOUT mapping is dropped. The class/causeCode rows above are what go red.
    it('one adapter request, one met.no call, the met.no rendering', async () => {
      const openMeteo = new OpenMeteoService({ maxRetries: 0 });
      const recorded = stubAdapter(privateClient(openMeteo, 'forecastClient'), { code: 'ETIMEDOUT' });
      const metno = { getForecast: vi.fn().mockResolvedValue(metnoAggregate()) };
      const pending = handleGetForecast(
        { ...TOKYO },
        {} as unknown as NOAAService,
        openMeteo,
        { get: () => undefined, getAll: () => ({}) } as unknown as LocationStore,
        {} as unknown as GeocodingService,
        { isAvailable: () => false } as unknown as NCEIService,
        undefined,
        undefined,
        metno as unknown as MetnoService
      );
      await vi.advanceTimersByTimeAsync(BACKOFF_BUDGET_MS);
      const result = await pending;
      const text = result.content.map((b) => b.text).join('\n');
      expect(recorded).toHaveLength(1);
      expect(metno.getForecast).toHaveBeenCalledTimes(1);
      expect(text).toContain('*Open-Meteo is not responding; showing MET Norway model data instead.*');
      expect(text).toContain('*Forecast data by MET Norway (CC BY 4.0)*');
    });
  });
});
