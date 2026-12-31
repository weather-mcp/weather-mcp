import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import type { AxiosInstance } from 'axios';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { ApiError, InvalidLocationError, formatErrorForUser } from '../../src/errors/ApiError.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';
import { stubAdapter, type Answer } from '../helpers/stubAdapter.js';

/**
 * Open-Meteo's `reason` is never quoted in a thrown error: a 400 and any other 4xx throw fixed
 * text (G203). Every row drives the real interceptor through a stub adapter (G70); the request
 * count is each row's positive control. Absence is asserted by the exact sentinel (G62).
 */

const SENTINEL = 'zq-om-reason-sentinel';
const POINT = { lat: 39.7392, lon: -104.9903 };
const FIXED_400 =
  'Invalid request parameters\n\nPlease verify:\n' +
  '- Coordinates are valid (latitude: -90 to 90, longitude: -180 to 180)\n' +
  '- Date range is valid (1940 to today)\n' +
  '- Parameters are correctly formatted';

type Make = () => { client: AxiosInstance; call: () => Promise<unknown> };

const priv = (s: object, key: string): AxiosInstance => (s as unknown as Record<string, AxiosInstance>)[key];

const CLIENTS: Array<[string, Make]> = [
  ['forecast client', () => {
    const s = new OpenMeteoService({ maxRetries: 0 });
    return { client: priv(s, 'forecastClient'), call: () => s.getForecast(POINT.lat, POINT.lon) };
  }],
  ['archive client', () => {
    const s = new OpenMeteoService({ maxRetries: 0 });
    return { client: priv(s, 'client'), call: () => s.getHistoricalWeather(POINT.lat, POINT.lon, '2024-01-01', '2024-01-02') };
  }]
];

async function drive(make: Make, answer: Answer): Promise<{ error: unknown; requests: number }> {
  const { client, call } = make();
  const recorded = stubAdapter(client, answer);
  const error = await call().then(() => new Error('expected a rejection'), (e: unknown) => e);
  return { error, requests: recorded.length };
}

describe('Open-Meteo error text is fixed', () => {
  const originalEnabled = CacheConfig.enabled;
  let warn: MockInstance<typeof logger.warn>;

  beforeEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = false;
    warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    vi.spyOn(logger, 'info').mockImplementation(() => {});
    vi.spyOn(logger, 'error').mockImplementation(() => {});
    vi.spyOn(logger, 'debug').mockImplementation(() => {});
  });

  afterEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = originalEnabled;
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  describe.each(CLIENTS)('400 on the %s', (_label, make) => {
    it('throws the no-reason bytes, never the reason', async () => {
      const ref = await drive(make, { status: 400, data: {} });
      warn.mockClear();
      const { error, requests } = await drive(make, { status: 400, data: { error: true, reason: SENTINEL } });
      expect(requests).toBe(1);
      expect(error).toBeInstanceOf(InvalidLocationError);
      const err = error as InvalidLocationError;
      expect(err.message).toBe(FIXED_400);
      expect(err.message).toBe((ref.error as Error).message);
      expect(err.userMessage).toBe((ref.error as InvalidLocationError).userMessage);
      expect(err.message).not.toContain(SENTINEL);
      expect(err.userMessage).not.toContain(SENTINEL);
      expect(formatErrorForUser(err)).not.toContain(SENTINEL);
      const security = warn.mock.calls.filter((c) => (c[1] as { securityEvent?: boolean } | undefined)?.securityEvent);
      expect(security).toHaveLength(1);
    });

    it('says that the model has no data for a valid place, and gives no false advice', async () => {
      const { error } = await drive(make, { status: 400, data: { error: true, reason: 'No data is available for this location' } });
      expect(error).toBeInstanceOf(InvalidLocationError);
      expect(formatErrorForUser(error as Error)).toBe(
        'Open-Meteo API Error: Open-Meteo has no data for this place: its model does not cover it. This says nothing about the conditions there.'
      );
    });

    it('takes only the exact reason for that', async () => {
      for (const reason of ['No data is available for this location (model offline)', 'No data', 'no data is available for this location']) {
        const { error } = await drive(make, { status: 400, data: { error: true, reason } });
        expect(formatErrorForUser(error as Error)).not.toContain('its model does not cover it');
      }
    });

    it('keeps the reason out of the log without LOG_PII', async () => {
      await drive(make, { status: 400, data: { error: true, reason: SENTINEL } });
      expect(JSON.stringify(warn.mock.calls)).not.toContain(SENTINEL);
    });

    it('logs the reason under LOG_PII', async () => {
      vi.stubEnv('LOG_PII', 'true');
      const { error } = await drive(make, { status: 400, data: { error: true, reason: SENTINEL } });
      expect((error as Error).message).toBe(FIXED_400);
      expect(formatErrorForUser(error as Error)).not.toContain(SENTINEL);
      const call = warn.mock.calls.find((c) => c[0] === 'Invalid request parameters');
      expect((call?.[1] as { reason?: string }).reason).toBe(SENTINEL);
    });

    it.each<[string, unknown]>([
      ['null', null],
      ['empty string', ''],
      ['empty object', {}],
      ['empty reason', { reason: '' }],
      ['numeric reason', { reason: 42 }]
    ])('a %s body gives the reference message', async (_name, data) => {
      const { error, requests } = await drive(make, { status: 400, data });
      expect(requests).toBe(1);
      expect(error).toBeInstanceOf(InvalidLocationError);
      expect((error as Error).message).toBe(FIXED_400);
    });
  });

  describe.each(CLIENTS)('other status on the %s', (_label, make) => {
    it.each([418, 404])('%i carries fixed text and one warn', async (status) => {
      const { error, requests } = await drive(make, { status, data: { error: true, reason: SENTINEL } });
      expect(requests).toBe(1);
      expect(error).toBeInstanceOf(ApiError);
      const err = error as ApiError;
      expect(err.userMessage).toBe('Request failed');
      expect(err.message).toBe(`Open-Meteo API error (${status})`);
      expect(err.isRetryable).toBe(false);
      expect(formatErrorForUser(err)).not.toContain(SENTINEL);
      expect(warn.mock.calls).toHaveLength(1);
      expect(warn.mock.calls[0]).toEqual(['Open-Meteo API error', { service: 'OpenMeteo', status }]);
    });

    it('418 under LOG_PII logs the reason', async () => {
      vi.stubEnv('LOG_PII', 'true');
      const { error } = await drive(make, { status: 418, data: { error: true, reason: SENTINEL } });
      expect((error as ApiError).userMessage).toBe('Request failed');
      expect(formatErrorForUser(error as Error)).not.toContain(SENTINEL);
      expect(warn.mock.calls).toHaveLength(1);
      expect(warn.mock.calls[0]).toEqual(['Open-Meteo API error', { service: 'OpenMeteo', status: 418, reason: SENTINEL }]);
    });

    it.each<[string, unknown]>([['empty string', ''], ['null', null]])(
      '418 with a %s body: same text, no reason key even under LOG_PII',
      async (_name, data) => {
        vi.stubEnv('LOG_PII', 'true');
        const { error } = await drive(make, { status: 418, data });
        expect((error as ApiError).userMessage).toBe('Request failed');
        expect(warn.mock.calls).toHaveLength(1);
        expect(warn.mock.calls[0][1]).not.toHaveProperty('reason');
      }
    );
  });
});
