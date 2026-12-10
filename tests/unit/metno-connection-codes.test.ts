/**
 * MET Norway request-failure mapping (G138): every code the shared mapper
 * treats as a connection failure or a timeout gets its fixed message, and
 * met.no never retries, so each case asserts exactly one request.
 *
 * Scaffold follows `metno-service.test.ts`: hoisted `mockGet`, `axios` mocked
 * down to `default.create`, injected clock, logger spied. No network.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';

const { mockGet } = vi.hoisted(() => ({
  mockGet: vi.fn()
}));

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => ({
      get: (...args: unknown[]) => mockGet(...args)
    }))
  }
}));

import { MetnoService } from '../../src/services/metno.js';
import { CONNECTION_FAILURE_CODES } from '../../src/utils/connectionFailure.js';
import { logger } from '../../src/utils/logger.js';

const TZ = 'Europe/Oslo';
const LAT = 59.9139;
const LON = 10.7522;
const NOW = Date.parse('2026-09-11T00:00:00Z');

const CONNECT_TEXT = 'Unable to connect to MET Norway';
const TIMEOUT_TEXT = 'MET Norway forecast request timed out';
const UNKNOWN_TEXT = 'Unknown error occurred while contacting MET Norway';

describe('MetnoService request-failure mapping (G138)', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    mockGet.mockReset();
    warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
  });

  async function failWith(rejection: unknown): Promise<Error> {
    mockGet.mockImplementation(() => Promise.reject(rejection));
    const service = new MetnoService({ now: () => NOW });
    let thrown: unknown;
    try {
      await service.getForecast(LAT, LON, TZ);
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(Error);
    return thrown as Error;
  }

  describe('connection failure codes', () => {
    it.each([...CONNECTION_FAILURE_CODES])(
      '%s -> connect text, one request',
      async (code) => {
        const error = await failWith({ code });
        expect(error.message).toBe(CONNECT_TEXT);
        expect(mockGet).toHaveBeenCalledTimes(1);
      }
    );

    it('the shared set names ENETUNREACH and EHOSTUNREACH', () => {
      expect(CONNECTION_FAILURE_CODES.has('ENETUNREACH')).toBe(true);
      expect(CONNECTION_FAILURE_CODES.has('EHOSTUNREACH')).toBe(true);
    });

    it('ENETUNREACH -> connect text, one request', async () => {
      const error = await failWith({ code: 'ENETUNREACH' });
      expect(error.message).toBe(CONNECT_TEXT);
      expect(mockGet).toHaveBeenCalledTimes(1);
    });

    it('EHOSTUNREACH -> connect text, one request', async () => {
      const error = await failWith({ code: 'EHOSTUNREACH' });
      expect(error.message).toBe(CONNECT_TEXT);
      expect(mockGet).toHaveBeenCalledTimes(1);
    });
  });

  describe('timeout codes', () => {
    it.each(['ECONNABORTED', 'ETIMEDOUT', 'ERR_CANCELED'])(
      '%s -> timeout text, one request',
      async (code) => {
        const error = await failWith({ code });
        expect(error.message).toBe(TIMEOUT_TEXT);
        expect(mockGet).toHaveBeenCalledTimes(1);
      }
    );
  });

  describe('response failures', () => {
    it('oversize (ERR_BAD_RESPONSE + maxContentLength) -> too large, one request', async () => {
      const error = await failWith({
        code: 'ERR_BAD_RESPONSE',
        message: 'maxContentLength size of 2000000 exceeded'
      });
      expect(error.message).toBe('MET Norway forecast response too large');
      expect(mockGet).toHaveBeenCalledTimes(1);
    });

    it.each([
      [429, 'MET Norway forecast rate limit exceeded'],
      [403, 'MET Norway forecast is not available'],
      [500, 'MET Norway forecast is not available'],
      [404, 'MET Norway forecast returned status 404'],
      [302, 'MET Norway forecast returned status 302']
    ])('HTTP %i -> %s, one request', async (status, text) => {
      const error = await failWith({ response: { status } });
      expect(error.message).toBe(text);
      expect(mockGet).toHaveBeenCalledTimes(1);
    });
  });

  describe('unmapped failures', () => {
    it.each([
      ['a code in neither set (EACCES)', { code: 'EACCES' }],
      ['a bare object', {}]
    ])('%s -> unknown text, one request', async (_name, rejection) => {
      const error = await failWith(rejection);
      expect(error.message).toBe(UNKNOWN_TEXT);
      expect(mockGet).toHaveBeenCalledTimes(1);
    });
  });

  describe('hygiene for the newly mapped codes', () => {
    it.each(['ENETUNREACH', 'EHOSTUNREACH'])(
      '%s leaks no endpoint, URL or coordinate in the message or logger arguments',
      async (code) => {
        const error = await failWith({
          code,
          message: `connect ${code} https://api.met.no/weatherapi/locationforecast/2.0/complete?lat=${LAT}&lon=${LON}`
        });
        const forbidden = ['api.met.no', 'https://', '59.9139', '10.7522'];
        const logged = JSON.stringify([...warnSpy.mock.calls, ...errorSpy.mock.calls]);
        for (const needle of forbidden) {
          expect(error.message).not.toContain(needle);
          expect(logged).not.toContain(needle);
        }
      }
    );
  });
});
