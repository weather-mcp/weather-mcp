/**
 * `NominatimService.reverseCountry` refuses a malformed country code instead of caching it.
 *
 * A well-formed code (two letters once trimmed and lowercased) is returned and cached; an absent
 * code (`error`, no `address`, `country_code` undefined, null or `''`) is `null` and cached, as
 * before. Anything else present — a code of the wrong length, digits, whitespace only, a non-string,
 * a non-object `address`, a null body — throws a fixed `ServiceUnavailableError` and is NOT cached,
 * so the next call asks again. `ttl.reverseCountry` is `Infinity`: a cached malformed answer would
 * become a permanent routing fact (G7, G53).
 *
 * G48: every malformed input below is injected. No live Nominatim answer has been seen to carry one.
 * These tests prove the guard, not that production reaches it.
 *
 * The axios mock is copied from `tests/unit/reverse-country.test.ts:1-56` (not imported: that file
 * is a lock). A rejection is routed through the service's own interceptor, as real axios does.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { RequestSpacer } from '../../src/utils/requestSpacer.js';
import { ServiceUnavailableError } from '../../src/errors/ApiError.js';
import { logger } from '../../src/utils/logger.js';

const { mockGet, mockUse } = vi.hoisted(() => ({
  mockGet: vi.fn(),
  mockUse: vi.fn()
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
        interceptors: {
          response: {
            use: (onFulfilled: unknown, onRejected: (error: unknown) => Promise<never>) => {
              errorInterceptor = onRejected;
              mockUse(onFulfilled, onRejected);
            }
          }
        }
      };
    })
  }
}));

import { NominatimService } from '../../src/services/nominatim.js';

function jsonResponse(data: unknown, status = 200) {
  return Promise.resolve({ data, status });
}

const MALFORMED_MESSAGE = 'Nominatim returned a country code this server cannot read.';

// Coordinates chosen so their digits are easy to search for in the logger arguments.
const LAT = 51.5074;
const LON = -0.1278;

/** A zero-interval spacer: a re-request in these tests must not wait a real second. */
function makeService(): NominatimService {
  return new NominatimService({ spacer: new RequestSpacer(0) });
}

async function expectMalformed(promise: Promise<unknown>): Promise<void> {
  const error = await promise.then(
    () => {
      throw new Error('expected a rejection');
    },
    (e: unknown) => e
  );
  expect(error).toBeInstanceOf(ServiceUnavailableError);
  expect((error as ServiceUnavailableError).userMessage).toBe(MALFORMED_MESSAGE);
}

describe('NominatimService.reverseCountry — malformed country code', () => {
  beforeEach(() => {
    mockGet.mockReset();
    mockUse.mockClear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('1: trims and lowercases " US " to "us", and caches it', async () => {
    mockGet.mockImplementation(() => jsonResponse({ address: { country_code: ' US ' } }));
    const service = makeService();

    expect(await service.reverseCountry(LAT, LON)).toBe('us');
    expect(await service.reverseCountry(LAT, LON)).toBe('us');
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a three-letter code', 'usa'],
    ['a digit', '1x'],
    ['whitespace only', '  '],
    ['a number', 42],
    ['an object', {}],
    ['a boolean', false],
    ['an array', ['us']]
  ])('2: %s rejects with the fixed error and is not cached', async (_label, value) => {
    mockGet.mockImplementation(() =>
      jsonResponse({ address: { country_code: value as unknown } })
    );
    const service = makeService();

    await expectMalformed(service.reverseCountry(LAT, LON));
    await expectMalformed(service.reverseCountry(LAT, LON));
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['an empty string', ''],
    ['null', null]
  ])('3: %s country_code is no country, cached', async (_label, value) => {
    mockGet.mockImplementation(() => jsonResponse({ address: { country_code: value } }));
    const service = makeService();

    expect(await service.reverseCountry(LAT, LON)).toBeNull();
    expect(await service.reverseCountry(LAT, LON)).toBeNull();
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it('3: a null address is no country, cached', async () => {
    mockGet.mockImplementation(() => jsonResponse({ address: null }));
    const service = makeService();

    expect(await service.reverseCountry(LAT, LON)).toBeNull();
    expect(await service.reverseCountry(LAT, LON)).toBeNull();
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it('4: two concurrent calls share one request and both reject; a third call re-requests', async () => {
    mockGet.mockImplementation(() => jsonResponse({ address: { country_code: 'usa' } }));
    const service = makeService();

    const first = service.reverseCountry(LAT, LON);
    const second = service.reverseCountry(LAT, LON);
    await Promise.all([expectMalformed(first), expectMalformed(second)]);
    expect(mockGet).toHaveBeenCalledTimes(1);

    await expectMalformed(service.reverseCountry(LAT, LON));
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['a JSON null body', null],
    ['a boolean false body', false],
    ['a number 0 body', 0],
    ['a string body', 'gb'],
    ['an array body', ['gb']],
    ['an array address', { address: [] }],
    ['a string address', { address: 'GB' }],
    ['a boolean address', { address: false }]
  ])('4b: %s rejects with the fixed error and is not cached', async (_label, body) => {
    mockGet.mockImplementation(() => jsonResponse(body));
    const service = makeService();

    await expectMalformed(service.reverseCountry(LAT, LON));
    await expectMalformed(service.reverseCountry(LAT, LON));
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('4c: a malformed body is not cached, so a later valid answer resolves', async () => {
    mockGet
      .mockImplementationOnce(() => jsonResponse(false))
      .mockImplementationOnce(() => jsonResponse({ address: { country_code: 'gb' } }));
    const service = makeService();

    await expectMalformed(service.reverseCountry(LAT, LON));
    expect(await service.reverseCountry(LAT, LON)).toBe('gb');
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('keeps an error answer as no country even beside a malformed address', async () => {
    mockGet.mockImplementation(() => jsonResponse({ error: 'Unable to geocode', address: [] }));
    const service = makeService();

    expect(await service.reverseCountry(LAT, LON)).toBeNull();
  });

  it('5: warns once with the value type and securityEvent, never the value or the point', async () => {
    mockGet.mockImplementation(() => jsonResponse({ address: { country_code: 'usa' } }));
    const warn = vi.spyOn(logger, 'warn');
    const service = makeService();

    await expectMalformed(service.reverseCountry(LAT, LON));

    const malformedWarns = warn.mock.calls.filter(([message]) =>
      String(message).startsWith('Nominatim reverse answer has a malformed')
    );
    expect(malformedWarns).toHaveLength(1);
    expect(malformedWarns[0]).toEqual([
      'Nominatim reverse answer has a malformed country code',
      { service: 'Nominatim', valueType: 'string', securityEvent: true }
    ]);

    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).not.toContain('usa');
    expect(logged).not.toContain('51.5');
    expect(logged).not.toContain('0.12');
  });

  it('does not cache a non-2xx (629) rejection: the next call re-requests', async () => {
    mockGet.mockImplementation(() =>
      Promise.reject(
        Object.assign(new Error('Request failed with status code 629'), {
          response: { status: 629, data: {} }
        })
      )
    );
    const service = makeService();

    await expect(service.reverseCountry(LAT, LON)).rejects.toBeInstanceOf(ServiceUnavailableError);
    await expect(service.reverseCountry(LAT, LON)).rejects.toBeInstanceOf(ServiceUnavailableError);
    expect(mockGet).toHaveBeenCalledTimes(2);
  });
});
