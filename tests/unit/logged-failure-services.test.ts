/**
 * The services mark the errors they have already logged (loggedFailure). NOAA marks only its 429 and
 * non-404 4xx errors; SPC marks every request error. Everything that logs nothing stays unmarked.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AxiosError, AxiosHeaders } from 'axios';
import type { AxiosResponse, InternalAxiosRequestConfig } from 'axios';

const { mockGet, handlers } = vi.hoisted(() => ({
  mockGet: vi.fn(),
  handlers: [] as Array<(e: unknown) => unknown>
}));

// `get` rejections run through the captured response-interceptor rejected handler, so the real
// handleError builds the error the caller sees.
vi.mock('axios', async (importOriginal) => {
  const actual = await importOriginal<typeof import('axios')>();
  return {
    ...actual,
    default: {
      ...actual.default,
      create: vi.fn(() => {
        let rejected: ((e: unknown) => unknown) | undefined;
        return {
          get: async (...args: unknown[]) => {
            try {
              return await mockGet(...args);
            } catch (e) {
              if (rejected !== undefined) return rejected(e);
              throw e;
            }
          },
          interceptors: {
            response: {
              use: (_ok: unknown, bad: (e: unknown) => unknown) => {
                rejected = bad;
                handlers.push(bad);
              }
            }
          }
        };
      })
    }
  };
});

import { NOAAService } from '../../src/services/noaa.js';
import { SpcService } from '../../src/services/spc.js';
import { RateLimitError, InvalidLocationError } from '../../src/errors/ApiError.js';
import { logger } from '../../src/utils/logger.js';
import { wasLogged } from '../../src/utils/loggedFailure.js';

function httpError(status: number, data: unknown = { detail: 'detail text' }): AxiosError {
  const config = { headers: new AxiosHeaders() } as InternalAxiosRequestConfig;
  const response = { status, statusText: '', headers: {}, config, data } as AxiosResponse;
  return new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config, undefined, response);
}

function codeError(code: string, message = 'boom'): AxiosError {
  return new AxiosError(message, code, { headers: new AxiosHeaders() } as InternalAxiosRequestConfig);
}

function handle(svc: NOAAService, e: AxiosError): Promise<never> {
  return (svc as unknown as { handleError: (e: AxiosError) => Promise<never> }).handleError(e);
}

async function caught(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error('expected a rejection');
}

beforeEach(() => {
  mockGet.mockReset();
  handlers.length = 0;
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('NOAA handleError marks only what it logs', () => {
  it('marks the 429 RateLimitError', async () => {
    const e = await caught(handle(new NOAAService(), httpError(429)));
    expect(e).toBeInstanceOf(RateLimitError);
    expect(wasLogged(e)).toBe(true);
  });

  it.each([400, 403])('marks the %i InvalidLocationError', async (status) => {
    const e = await caught(handle(new NOAAService(), httpError(status)));
    expect(e).toBeInstanceOf(InvalidLocationError);
    expect(wasLogged(e)).toBe(true);
  });

  it.each([
    ['404', httpError(404)],
    ['301', httpError(301)],
    ['500', httpError(500)],
    ['503', httpError(503)],
    ['ECONNABORTED', codeError('ECONNABORTED')],
    ['ECONNREFUSED', codeError('ECONNREFUSED')],
    ['oversize', codeError('ERR_BAD_RESPONSE', 'maxContentLength size of 1 exceeded')],
    ['generic', codeError('EWHATEVER')]
  ])('leaves the %s error unmarked', async (_n, err) => {
    const e = await caught(handle(new NOAAService(), err));
    expect(wasLogged(e)).toBe(false);
  });
});

describe('NOAA through withRetry', () => {
  it('a getAlerts 429 rejects marked, through the real handler', async () => {
    mockGet.mockRejectedValue(httpError(429));
    const e = await caught(new NOAAService().getAlerts(39.74, -104.99, true, 0));
    expect(e).toBeInstanceOf(RateLimitError);
    expect(wasLogged(e)).toBe(true);
  });

  it('rejects with one instance across a single attempt (same object as handleError built)', async () => {
    const err = httpError(400);
    mockGet.mockRejectedValue(err);
    const svc = new NOAAService();
    const built: unknown[] = [];
    const orig = (svc as unknown as { handleError: (e: AxiosError) => Promise<never> }).handleError.bind(svc);
    // The interceptor closed over `this.handleError` at construction; spy through the prototype.
    vi.spyOn(NOAAService.prototype as unknown as { handleError: (e: AxiosError) => Promise<never> }, 'handleError')
      .mockImplementation(async (e: AxiosError) => {
        try {
          return await orig(e);
        } catch (x) {
          built.push(x);
          throw x;
        }
      });
    const e = await caught(new NOAAService().getAlerts(39.74, -104.99, true, 0));
    expect(built).toHaveLength(1);
    expect(e).toBe(built[0]);
    expect(wasLogged(e)).toBe(true);
  });
});

describe('SPC request errors', () => {
  it.each([
    ['503', Object.assign(new Error('x'), { code: 'ERR_BAD_RESPONSE', response: { status: 503 } })],
    ['timeout', Object.assign(new Error('x'), { code: 'ECONNABORTED' })]
  ])('marks the %s failure and logs once', async (_n, err) => {
    mockGet.mockRejectedValue(err);
    const e = await caught(new SpcService().getDayOutlook(1));
    expect(wasLogged(e)).toBe(true);
    expect(logger.error).toHaveBeenCalledTimes(1);
  });

  it('leaves a refused body unmarked', async () => {
    mockGet.mockResolvedValue({ status: 200, data: { type: 'Nope' } });
    const e = await caught(new SpcService().getDayOutlook(1));
    expect(wasLogged(e)).toBe(false);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('shares one marked instance across concurrent callers', async () => {
    mockGet.mockRejectedValue(Object.assign(new Error('x'), { code: 'ERR_BAD_RESPONSE', response: { status: 503 } }));
    const s = new SpcService();
    const [a, b] = await Promise.all([caught(s.getDayOutlook(1)), caught(s.getDayOutlook(1))]);
    expect(a).toBe(b);
    expect(wasLogged(a)).toBe(true);
    expect(mockGet).toHaveBeenCalledTimes(1);
  });
});
