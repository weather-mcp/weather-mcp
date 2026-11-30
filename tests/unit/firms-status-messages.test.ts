/**
 * FIRMS status-specific failure messages (firms-status-messages, T2).
 *
 * Drives the real `FIRMSService` through `stubAdapter` on its private client, on both mappers
 * (Area API and keyless flat file), then through `handleGetWildfireInfo`. A 429 names a rate
 * limit, any 5xx names a temporary outage, and every other status keeps the generic text.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { AxiosError, type AxiosInstance, type InternalAxiosRequestConfig } from 'axios';
import { FIRMSService, FIRMSKeyRejectedError } from '../../src/services/firms.js';
import { FIRMS_PRODUCTS } from '../../src/utils/firmsProducts.js';
import { handleGetWildfireInfo } from '../../src/handlers/wildfireHandler.js';
import { logger } from '../../src/utils/logger.js';
import { stubAdapter } from '../helpers/stubAdapter.js';
import type { NIFCService } from '../../src/services/nifc.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';

const MAP_KEY_FIXTURE = 'zq-firms-map-hyg-4471';

const RATE_LIMIT = 'FIRMS service rate limit reached. Please try again later.';
const UNAVAILABLE = 'FIRMS service is temporarily unavailable. Please try again later.';
const GENERIC = 'FIRMS service returned an error response.';
const INVALID_QUERY = 'Invalid query parameters for FIRMS service.';
const FILE_NOT_FOUND = 'FIRMS regional data file not found.';

const PRODUCT = FIRMS_PRODUCTS[0]!;

function privateClient(svc: FIRMSService): AxiosInstance {
  return (svc as unknown as { client: AxiosInstance }).client;
}

async function rejection(call: () => Promise<unknown>): Promise<unknown> {
  try {
    await call();
  } catch (error) {
    return error;
  }
  throw new Error('the call must reject');
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Area API status table', () => {
  const rows: Array<{ status: number; message: string }> = [
    { status: 429, message: RATE_LIMIT },
    { status: 500, message: UNAVAILABLE },
    { status: 502, message: UNAVAILABLE },
    { status: 503, message: UNAVAILABLE },
    { status: 504, message: UNAVAILABLE },
    { status: 599, message: UNAVAILABLE },
    { status: 600, message: GENERIC },
    { status: 499, message: GENERIC },
    { status: 403, message: GENERIC },
    { status: 404, message: GENERIC },
    { status: 301, message: GENERIC },
    { status: 302, message: GENERIC },
  ];

  it.each(rows)('status $status -> $message', async ({ status, message }) => {
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    const svc = new FIRMSService({ mapKey: MAP_KEY_FIXTURE });
    stubAdapter(privateClient(svc), { status, data: '' });
    const error = await rejection(() => svc.getDetectionsByBbox(-1, -1, 1, 1, 1, PRODUCT));
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(FIRMSKeyRejectedError);
    expect((error as Error).message).toBe(message);
  });

  it('400 with an Invalid MAP_KEY body -> FIRMSKeyRejectedError', async () => {
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    const svc = new FIRMSService({ mapKey: MAP_KEY_FIXTURE });
    stubAdapter(privateClient(svc), { status: 400, data: 'Invalid MAP_KEY.' });
    const error = await rejection(() => svc.getDetectionsByBbox(-1, -1, 1, 1, 1, PRODUCT));
    expect(error).toBeInstanceOf(FIRMSKeyRejectedError);
  });

  it('400 with any other body -> invalid-query text', async () => {
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    const svc = new FIRMSService({ mapKey: MAP_KEY_FIXTURE });
    stubAdapter(privateClient(svc), { status: 400, data: 'Bad bbox.' });
    const error = await rejection(() => svc.getDetectionsByBbox(-1, -1, 1, 1, 1, PRODUCT));
    expect((error as Error).message).toBe(INVALID_QUERY);
  });
});

describe('flat-file status table', () => {
  const rows: Array<{ status: number; message: string }> = [
    { status: 429, message: RATE_LIMIT },
    { status: 500, message: UNAVAILABLE },
    { status: 502, message: UNAVAILABLE },
    { status: 503, message: UNAVAILABLE },
    { status: 504, message: UNAVAILABLE },
    { status: 599, message: UNAVAILABLE },
    { status: 600, message: GENERIC },
    { status: 404, message: FILE_NOT_FOUND },
    { status: 499, message: GENERIC },
    { status: 403, message: GENERIC },
    { status: 301, message: GENERIC },
    { status: 302, message: GENERIC },
  ];

  it.each(rows)('status $status -> $message', async ({ status, message }) => {
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    const svc = new FIRMSService({ mapKey: '' });
    stubAdapter(privateClient(svc), { status, data: '' });
    const error = await rejection(() => svc.getDetectionsByRegion('Europe', PRODUCT));
    expect((error as Error).message).toBe(message);
  });
});

describe('key sentinel on 429 and 502', () => {
  function rejectingAdapter(svc: FIRMSService, status: number): void {
    privateClient(svc).defaults.adapter = (config) => {
      const url = `https://firms.example.invalid/${MAP_KEY_FIXTURE}/x`;
      const response = {
        status,
        statusText: '',
        headers: {},
        data: `upstream said no for ${MAP_KEY_FIXTURE}`,
        config,
        request: {},
      };
      return Promise.reject(
        new AxiosError(
          `Request to ${url} failed with status ${status} (${MAP_KEY_FIXTURE})`,
          undefined,
          config as InternalAxiosRequestConfig,
          { path: url },
          response,
        ),
      );
    };
  }

  function spyAll() {
    return (['debug', 'info', 'warn', 'error'] as const).map((m) =>
      vi.spyOn(logger, m).mockImplementation(() => undefined),
    );
  }

  function serialized(spies: ReturnType<typeof spyAll>): string {
    return spies
      .flatMap((spy) => spy.mock.calls)
      .map((args) =>
        JSON.stringify(args, (_k, v: unknown) =>
          v instanceof Error ? { message: v.message, stack: v.stack } : v,
        ),
      )
      .join('\n');
  }

  it.each([
    { status: 429, message: RATE_LIMIT },
    { status: 502, message: UNAVAILABLE },
  ])('status $status: key in no thrown message and no logger argument', async ({ status, message }) => {
    const spies = spyAll();
    const svc = new FIRMSService({ mapKey: MAP_KEY_FIXTURE });
    rejectingAdapter(svc, status);

    const error = await rejection(() => svc.getDetectionsByBbox(-1, -1, 1, 1, 1, PRODUCT));
    expect((error as Error).message).toBe(message);
    expect((error as Error).message).not.toContain(MAP_KEY_FIXTURE);

    const keylessErr = await rejection(() => {
      const keyless = new FIRMSService({ mapKey: '' });
      rejectingAdapter(keyless, status);
      return keyless.getDetectionsByRegion('Europe', PRODUCT);
    });
    expect((keylessErr as Error).message).toBe(message);

    const availabilitySvc = new FIRMSService({ mapKey: MAP_KEY_FIXTURE });
    rejectingAdapter(availabilitySvc, status);
    // Check the detection paths' log calls before clearing warn for the availability assertion.
    expect(serialized(spies)).not.toContain(MAP_KEY_FIXTURE);
    const warn = spies[2]!;
    warn.mockClear();
    await expect(availabilitySvc.getProductAvailability()).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    const [msg, meta] = warn.mock.calls[0]!;
    expect(msg).toBe('FIRMS data availability check failed');
    expect(meta).toEqual({ status, code: undefined });
    expect(Object.keys(meta as object).sort()).toEqual(['code', 'status']);

    expect(serialized(spies)).not.toContain(MAP_KEY_FIXTURE);
  });
});

describe('get_wildfire_info renders the status message', () => {
  const emptyStore = {} as unknown as LocationStore;
  const emptyGeocoding = {} as unknown as GeocodingService;
  const neverNifc = {
    queryFirePerimeters: vi.fn(async () => {
      throw new Error('NIFC must not be called');
    }),
  } as unknown as NIFCService;
  const australia = { reverseCountry: vi.fn(async () => 'au') } as unknown as NominatimService;
  const CANBERRA = { latitude: -35.28, longitude: 149.13 };

  async function run(mapKey: string, status: number) {
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
    const firms = new FIRMSService({ mapKey });
    const recorded = stubAdapter(privateClient(firms), { status, data: '' });
    const result = await handleGetWildfireInfo(
      { ...CANBERRA },
      neverNifc,
      emptyStore,
      emptyGeocoding,
      firms,
      australia,
    );
    return { result, urls: recorded.map((r) => r.url ?? '') };
  }

  it('row A: keyed Area API, 429 for every request -> rate-limit text, isError', async () => {
    const { result, urls } = await run(MAP_KEY_FIXTURE, 429);
    expect(urls.some((u) => u.includes('/api/area/csv/'))).toBe(true);
    expect(result.content[0].text).toContain(`Error details: ${RATE_LIMIT}`);
    expect(result.isError).toBe(true);
  });

  it('row B: keyless flat file, 502 -> unavailable text, isError', async () => {
    const { result, urls } = await run('', 502);
    expect(urls.some((u) => u.includes('/data/active_fire/'))).toBe(true);
    expect(result.content[0].text).toContain(`Error details: ${UNAVAILABLE}`);
    expect(result.isError).toBe(true);
  });
});
