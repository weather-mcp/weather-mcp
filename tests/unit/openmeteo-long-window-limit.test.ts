import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { AxiosInstance } from 'axios';
// axios's own unsafe subpath export, as tests/helpers/stubAdapter.ts uses it
import settle from 'axios/unsafe/core/settle.js';
import {
  OpenMeteoService,
  OPENMETEO_DAILY_LIMIT_MESSAGE,
  OPENMETEO_HOURLY_LIMIT_MESSAGE,
  isLongWindowLimit
} from '../../src/services/openmeteo.js';
import { NOAAService } from '../../src/services/noaa.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';
import { wasLogged } from '../../src/utils/loggedFailure.js';
import { CLIMATE_TREND_RATE_LIMIT_MESSAGE } from '../../src/utils/climateTrend.js';
import { RateLimitError, formatErrorForUser } from '../../src/errors/ApiError.js';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { stubAdapter } from '../helpers/stubAdapter.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { MetnoService } from '../../src/services/metno.js';
import type { MetnoDailyAggregate, MetnoDailyForecast } from '../../src/utils/metnoParse.js';

/**
 * A daily or hourly Open-Meteo limit (a 429 whose `reason` names it) is answered at once
 * with fixed text: one request, no ladder, no normals retry. It stays a retryable
 * `RateLimitError`, so get_forecast `auto` still falls back to MET Norway. Any other 429
 * keeps today's retried path and text (G10). Every row drives the real response
 * interceptor through a stub adapter on the private client (G70); the request count is the
 * positive control that the stub reached the mapper.
 */

const POINT = { lat: 39.7392, lon: -104.9903 };
const BACKOFF_BUDGET_MS = 30_000;

const DAILY = { error: true, reason: 'Daily API request limit exceeded. Please try again tomorrow.' };
const DAILY_SHORT = { error: true, reason: 'Daily API request limit exceeded.' };
const HOURLY = { error: true, reason: 'Hourly API request limit exceeded. Please try again in the next hour.' };
const MINUTELY = { error: true, reason: 'Minutely API request limit exceeded. Please try again in one minute.' };

const DAILY_TEXT = "Open-Meteo's daily request limit for this server is reached. It resets at 00:00 UTC.";
const HOURLY_TEXT = "Open-Meteo's hourly request limit for this server is reached. Try again in the next hour.";

const UNCLASSIFIED_TEXT = new RateLimitError('OpenMeteo').userMessage;

const privateClient = (service: object, key: string): AxiosInstance =>
  (service as unknown as Record<string, AxiosInstance>)[key];

/** A stub adapter that answers each request with the next body in turn (the last one repeats). */
function sequencedAdapter(client: AxiosInstance, bodies: unknown[]): number[] {
  const calls: number[] = [];
  client.defaults.adapter = (config) =>
    new Promise((resolve, reject) => {
      const index = Math.min(calls.length, bodies.length - 1);
      calls.push(index);
      settle(resolve, reject, {
        status: 429,
        statusText: '',
        headers: {},
        data: bodies[index],
        config,
        request: {}
      });
    });
  return calls;
}

async function settleRejection(start: () => Promise<unknown>): Promise<unknown> {
  const pending = start().then(
    () => new Error('expected a rejection, got a resolution'),
    (e: unknown) => e
  );
  await vi.advanceTimersByTimeAsync(BACKOFF_BUDGET_MS);
  return pending;
}

function rateLimitWarns(): number {
  return vi.mocked(logger.warn).mock.calls.filter((c) => c[0] === 'Rate limit exceeded').length;
}

type Drive = {
  label: string;
  clientKey: string;
  call: (s: OpenMeteoService) => Promise<unknown>;
};

const DRIVES: Drive[] = [
  {
    label: 'archive (getHistoricalWeather)',
    clientKey: 'client',
    call: (s) => s.getHistoricalWeather(POINT.lat, POINT.lon, '2024-01-01', '2024-01-02')
  },
  {
    label: 'forecast (getForecast)',
    clientKey: 'forecastClient',
    call: (s) => s.getForecast(POINT.lat, POINT.lon)
  },
  {
    label: 'agriculture archive (getAgriculturalSeasonDays)',
    clientKey: 'client',
    call: (s) => s.getAgriculturalSeasonDays(POINT.lat, POINT.lon, '2024-04-01', '2024-04-10')
  }
];

describe('Open-Meteo daily and hourly limits', () => {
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

  it('the fixed texts are the agreed sentences', () => {
    expect(OPENMETEO_DAILY_LIMIT_MESSAGE).toBe(DAILY_TEXT);
    expect(OPENMETEO_HOURLY_LIMIT_MESSAGE).toBe(HOURLY_TEXT);
  });

  describe.each(DRIVES)('$label', ({ clientKey, call }) => {
    it.each([
      ['DAILY', DAILY, DAILY_TEXT],
      ['DAILY_SHORT', DAILY_SHORT, DAILY_TEXT],
      ['HOURLY', HOURLY, HOURLY_TEXT]
    ])('%s: one request, fixed text, still retryable, marked and logged once', async (_name, body, text) => {
      const s = new OpenMeteoService();
      const recorded = stubAdapter(privateClient(s, clientKey), { status: 429, data: body });
      const err = await settleRejection(() => call(s));
      expect(recorded).toHaveLength(1);
      expect(err).toBeInstanceOf(RateLimitError);
      const rl = err as RateLimitError;
      expect(rl.userMessage).toBe(text);
      expect(rl.isRetryable).toBe(true);
      expect(isLongWindowLimit(rl)).toBe(true);
      expect(wasLogged(rl)).toBe(true);
      expect(rateLimitWarns()).toBe(1);
    });
  });

  describe('archive: an unclassified 429 keeps the retried path (G10 control)', () => {
    it.each([
      ['MINUTELY', MINUTELY],
      ['lower-case daily', { error: true, reason: 'daily API request limit exceeded' }],
      ['{}', {}],
      ['null', null],
      ["'' (G111)", ''],
      ['non-string reason', { reason: 42 }]
    ])('%s: four requests, the generic text, unmarked', async (_name, body) => {
      const s = new OpenMeteoService();
      const recorded = stubAdapter(privateClient(s, 'client'), { status: 429, data: body });
      const err = await settleRejection(() =>
        s.getHistoricalWeather(POINT.lat, POINT.lon, '2024-01-01', '2024-01-02')
      );
      expect(recorded).toHaveLength(4);
      expect(err).toBeInstanceOf(RateLimitError);
      expect((err as RateLimitError).userMessage).toBe(UNCLASSIFIED_TEXT);
      expect(isLongWindowLimit(err)).toBe(false);
    });

    it('MINUTELY then DAILY: two requests, ends with the daily text', async () => {
      const s = new OpenMeteoService();
      const calls = sequencedAdapter(privateClient(s, 'client'), [MINUTELY, DAILY]);
      const err = await settleRejection(() =>
        s.getHistoricalWeather(POINT.lat, POINT.lon, '2024-01-01', '2024-01-02')
      );
      expect(calls).toEqual([0, 1]);
      expect((err as RateLimitError).userMessage).toBe(DAILY_TEXT);
      expect(isLongWindowLimit(err)).toBe(true);
    });
  });

  describe('climate normals', () => {
    const RETRY_WARN = 'Climate normals archive pull rate-limited, retrying once';
    const retryWarns = (): number =>
      vi.mocked(logger.warn).mock.calls.filter((c) => c[0] === RETRY_WARN).length;

    it('DAILY: one request, rejects, no retry warn', async () => {
      const s = new OpenMeteoService();
      const recorded = stubAdapter(privateClient(s, 'client'), { status: 429, data: DAILY });
      const err = await settleRejection(() => s.getClimateNormals(POINT.lat, POINT.lon, 1, 15));
      expect(recorded).toHaveLength(1);
      expect(err).toBeInstanceOf(RateLimitError);
      expect((err as RateLimitError).userMessage).toBe(DAILY_TEXT);
      expect(retryWarns()).toBe(0);
    });

    it('{}: two requests, as today', async () => {
      const s = new OpenMeteoService();
      const recorded = stubAdapter(privateClient(s, 'client'), { status: 429, data: {} });
      const err = await settleRejection(() => s.getClimateNormals(POINT.lat, POINT.lon, 1, 15));
      expect(recorded).toHaveLength(2);
      expect(err).toBeInstanceOf(RateLimitError);
      expect(retryWarns()).toBe(1);
    });
  });

  it('climate trend: DAILY makes one request and keeps its own text', async () => {
    const s = new OpenMeteoService();
    const recorded = stubAdapter(privateClient(s, 'client'), { status: 429, data: DAILY });
    const err = await settleRejection(() => s.getClimateTrendTable(POINT.lat, POINT.lon, 2025));
    expect(recorded).toHaveLength(1);
    expect(err).toBeInstanceOf(RateLimitError);
    expect((err as RateLimitError).userMessage).toBe(CLIMATE_TREND_RATE_LIMIT_MESSAGE);
  });

  describe('get_forecast', () => {
    const TOKYO = { latitude: 35.6762, longitude: 139.6503, days: 5 };

    // Builder copied from core-error-mapper-hygiene.test.ts (not imported).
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

    function drive(source: 'auto' | 'openmeteo', body: unknown) {
      // Default maxRetries: a ladder before the fallback would show as more than one request.
      const openMeteo = new OpenMeteoService();
      const recorded = stubAdapter(privateClient(openMeteo, 'forecastClient'), { status: 429, data: body });
      const metno = { getForecast: vi.fn().mockResolvedValue(metnoAggregate()) };
      const pending = handleGetForecast(
        { ...TOKYO, source },
        {} as unknown as NOAAService,
        openMeteo,
        { get: () => undefined, getAll: () => ({}) } as unknown as LocationStore,
        {} as unknown as GeocodingService,
        { isAvailable: () => false } as unknown as NCEIService,
        undefined,
        undefined,
        metno as unknown as MetnoService
      );
      return { recorded, metno, pending };
    }

    it.each([
      ['DAILY', DAILY],
      ['HOURLY', HOURLY]
    ])('auto, %s: one Open-Meteo request, then the met.no forecast', async (_name, body) => {
      const { recorded, metno, pending } = drive('auto', body);
      const settled = pending.then(
        (r) => r,
        (e: unknown) => e
      );
      await vi.advanceTimersByTimeAsync(BACKOFF_BUDGET_MS);
      const result = await settled;
      expect(result).not.toBeInstanceOf(Error);
      const text = (result as { content: Array<{ text: string }> }).content.map((b) => b.text).join('\n');
      expect(recorded).toHaveLength(1);
      expect(metno.getForecast).toHaveBeenCalledTimes(1);
      expect(text).toContain('*Forecast data by MET Norway (CC BY 4.0)*');
    });

    it('forced openmeteo, DAILY: the error propagates with the daily text', async () => {
      const { recorded, metno, pending } = drive('openmeteo', DAILY);
      const err = await settleRejection(() => pending);
      expect(recorded).toHaveLength(1);
      expect(metno.getForecast).not.toHaveBeenCalled();
      expect(err).toBeInstanceOf(RateLimitError);
      expect(formatErrorForUser(err as Error)).toContain(OPENMETEO_DAILY_LIMIT_MESSAGE);
    });
  });
});
