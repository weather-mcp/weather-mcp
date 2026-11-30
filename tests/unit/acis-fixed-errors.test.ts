/**
 * Pins the ACIS fixed error table. Every row drives a fresh, real `AcisService` through its
 * private axios client, so each message is the one the real response interceptor throws (G45).
 * Every row also asserts exactly one adapter request (garnish, no retry) and that no sentinel
 * text from the body or the axios message reaches the thrown message.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import type { AxiosInstance, InternalAxiosRequestConfig } from 'axios';
import { AxiosError } from 'axios';
import { AcisService } from '../../src/services/acis.js';
import { getRecordsLine } from '../../src/utils/records.js';
import { logger } from '../../src/utils/logger.js';
import { CONNECTION_FAILURE_CODES } from '../../src/utils/connectionFailure.js';
import { stubAdapter } from '../helpers/stubAdapter.js';

const BODY_SENTINEL = 'zq-acis-body-sentinel';
const AXIOS_SENTINEL = 'zq-acis-axios-sentinel';
const ID_SENTINEL = 'zq-acis-station-sentinel';

function clientOf(svc: AcisService): AxiosInstance {
  return (svc as unknown as { client: AxiosInstance }).client;
}

async function failure(call: () => Promise<unknown>): Promise<Error> {
  try {
    await call();
  } catch (error) {
    expect(error).toBeInstanceOf(Error);
    return error as Error;
  }
  throw new Error('the call must reject');
}

function expectNoSentinel(message: string): void {
  expect(message).not.toContain(BODY_SENTINEL);
  expect(message).not.toContain(AXIOS_SENTINEL);
}

async function viaStub(
  answer: Parameters<typeof stubAdapter>[1],
): Promise<{ message: string; requests: number }> {
  const svc = new AcisService();
  const recorded = stubAdapter(clientOf(svc), answer);
  const error = await failure(() => svc.findRecordsStation(39.74, -104.99));
  expectNoSentinel(error.message);
  return { message: error.message, requests: recorded.length };
}

async function viaRejection(
  make: (config: InternalAxiosRequestConfig) => unknown,
): Promise<{ message: string; requests: number }> {
  const svc = new AcisService();
  let requests = 0;
  clientOf(svc).defaults.adapter = (config) => {
    requests += 1;
    return Promise.reject(make(config));
  };
  const error = await failure(() => svc.findRecordsStation(39.74, -104.99));
  expectNoSentinel(error.message);
  return { message: error.message, requests };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ACIS fixed error table', () => {
  describe('HTTP status', () => {
    it.each([500, 502, 503, 429])('%i with a body sentinel gives the status text only', async (status) => {
      const r = await viaStub({ status, data: { message: BODY_SENTINEL } });
      expect(r.message).toBe(`ACIS API returned status ${status}`);
      expect(r.requests).toBe(1);
    });

    it('404 with an empty body (data: "") gives the status text', async () => {
      const r = await viaStub({ status: 404, data: '' });
      expect(r.message).toBe('ACIS API returned status 404');
      expect(r.requests).toBe(1);
    });

    it('301 with a body gives the status text, never followed', async () => {
      const r = await viaStub({ status: 301, data: { message: 'moved' } });
      expect(r.message).toBe('ACIS API returned status 301');
      expect(r.requests).toBe(1);
    });
  });

  describe('mapper never reads the body (G180)', () => {
    it.each([301, 500])('status %i: fixed text and zero reads of response.data', async (status) => {
      const svc = new AcisService();
      let reads = 0;
      const handle = (svc as unknown as { handleError(e: unknown): Promise<never> }).handleError.bind(svc);
      const error = await failure(() =>
        handle({
          response: {
            status,
            get data() {
              reads += 1;
              return { message: BODY_SENTINEL };
            },
          },
        }),
      );
      expect(error.message).toBe(`ACIS API returned status ${status}`);
      expect(reads).toBe(0);
    });
  });

  describe('timeouts', () => {
    it.each(['ECONNABORTED', 'ETIMEDOUT'])('%s gives the timeout text', async (code) => {
      const r = await viaStub({ code });
      expect(r.message).toBe('ACIS request timed out');
      expect(r.requests).toBe(1);
    });
  });

  describe('connection failure set', () => {
    it.each([...CONNECTION_FAILURE_CODES])('%s gives the connect text', async (code) => {
      const r = await viaStub({ code });
      expect(r.message).toBe('Unable to connect to ACIS API');
      expect(r.requests).toBe(1);
    });

    it.each(['ECONNRESET', 'EAI_AGAIN'])('names %s explicitly', async (code) => {
      expect(CONNECTION_FAILURE_CODES.has(code)).toBe(true);
      const r = await viaStub({ code });
      expect(r.message).toBe('Unable to connect to ACIS API');
      expect(r.requests).toBe(1);
    });
  });

  describe('fallback', () => {
    it.each(['EPROTO', 'ERR_CANCELED'])('%s gives the generic text', async (code) => {
      const r = await viaStub({ code });
      expect(r.message).toBe('ACIS request failed');
      expect(r.requests).toBe(1);
    });

    it('ERR_BAD_RESPONSE with message "stream aborted" gives the generic text', async () => {
      const r = await viaRejection((config) => new AxiosError('stream aborted', 'ERR_BAD_RESPONSE', config));
      expect(r.message).toBe('ACIS request failed');
      expect(r.requests).toBe(1);
    });

    it('a code-less rejection carrying a sentinel message gives the generic text', async () => {
      const r = await viaRejection((config) => new AxiosError(AXIOS_SENTINEL, undefined, config));
      expect(r.message).toBe('ACIS request failed');
      expect(r.requests).toBe(1);
    });
  });

  describe('oversize', () => {
    it('ERR_BAD_RESPONSE with a maxContentLength message gives the too-large text', async () => {
      const r = await viaRejection(
        (config) => new AxiosError('maxContentLength size of 2097152 exceeded', 'ERR_BAD_RESPONSE', config),
      );
      expect(r.message).toBe('ACIS response too large');
      expect(r.requests).toBe(1);
    });
  });

  describe('non-object rejection', () => {
    it('a raw string gives the unknown-error text', async () => {
      const r = await viaRejection(() => 'not an object');
      expect(r.message).toBe('Unknown error occurred while contacting ACIS');
      expect(r.requests).toBe(1);
    });
  });

  describe('records line (garnish)', () => {
    it('a 500 with a body sentinel resolves undefined and warns the fixed text only', async () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const svc = new AcisService();
      const recorded = stubAdapter(clientOf(svc), { status: 500, data: { message: BODY_SENTINEL } });

      const line = await getRecordsLine(svc, 39.74, -104.99, 8, 12);

      expect(line).toBeUndefined();
      expect(recorded).toHaveLength(1);
      const fields = warn.mock.calls.map((c) => c[1] as Record<string, unknown>).find((f) => 'error' in f);
      expect(fields?.error).toBe('ACIS API returned status 500');
      expect(JSON.stringify(warn.mock.calls)).not.toContain(BODY_SENTINEL);
    });

    it('a malformed StnData warns the fixed text, without the station id', async () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const svc = new AcisService();
      const paths: string[] = [];
      clientOf(svc).defaults.adapter = (config) => {
        paths.push(String(config.url));
        const data = String(config.url).endsWith('/StnMeta')
          ? {
              meta: [
                {
                  name: 'DENVER TEST',
                  sids: [ID_SENTINEL],
                  ll: [-104.99, 39.74],
                  valid_daterange: [
                    ['1945-01-01', '2026-08-01'],
                    ['1945-01-01', '2026-08-01'],
                  ],
                },
              ],
            }
          : {};
        return Promise.resolve({ status: 200, statusText: '', headers: {}, data, config, request: {} });
      };

      const line = await getRecordsLine(svc, 39.74, -104.99, 8, 12);

      expect(paths).toEqual(['/StnMeta', '/StnData']);
      expect(line).toBeUndefined();
      const fields = warn.mock.calls.map((c) => c[1] as Record<string, unknown>).find((f) => 'error' in f);
      expect(fields?.error).toBe('Malformed ACIS StnData response');
      expect(JSON.stringify(warn.mock.calls)).not.toContain(ID_SENTINEL);
    });
  });
});
