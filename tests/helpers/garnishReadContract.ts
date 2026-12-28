/**
 * The rules that every read of a keyless garnish service must hold, as one table-driven suite: the
 * bounded client, the fixed texts, what is cached, the cache switch, the shared pull, the breaker and
 * the silence of the logs. The test file mocks `axios` at `create` and hands its two mocks in.
 */

import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { CacheConfig } from '../../src/config/cache.js';
import { CIRCUIT_BREAKER } from '../../src/config/circuitBreaker.js';
import { logger } from '../../src/utils/logger.js';
import { wasLogged } from '../../src/utils/loggedFailure.js';

export interface GarnishRead<S> {
  /** The operation in the log lines. */
  operation: string;
  /** The `service` log field. */
  service: string;
  /** The subject of every fixed text, e.g. `Finnish station readings`. */
  label: string;
  /** The subject of the two connection texts, e.g. `the Finnish station readings service`. */
  contact: string;
  make: () => S;
  call: (service: S) => Promise<unknown>;
  /** A usable body. */
  body: () => unknown;
  /** Which client of the service this read uses, in the order that the service builds them. */
  client: number;
  maxBytes: number;
  /** The request cap in milliseconds. Default 5 seconds. */
  timeoutMs?: number;
  accept: string;
  /** The instant of a dated fixture, for `Date.now`. Default the real time. The breaker's clock is another one. */
  nowMs?: number;
  /** Bodies that must be refused, by name. The empty body is always among them. */
  unusable: Array<[string, () => unknown]>;
  /** Text that no message or log argument may hold. */
  secrets: string[];
}

const OK = 200;

export function describeGarnishRead<S>(mockGet: Mock, mockCreate: Mock, read: GarnishRead<S>): void {
  const { label, contact } = read;
  const ok = (data: unknown): Promise<unknown> => Promise.resolve({ data, status: OK });
  const failure = (props: { code?: string; message?: string; status?: number }): Error =>
    Object.assign(new Error(props.message ?? `boom ${read.secrets.join(' ')}`), {
      code: props.code,
      response: props.status === undefined ? undefined : { status: props.status }
    });
  const textOf = (error: unknown): string => (error as Error).message;

  describe(`${read.service} ${read.operation}: the rules of a garnish read`, () => {
    const savedCache = CacheConfig.enabled;
    const savedBreaker = CIRCUIT_BREAKER.enabled;
    const setCache = (enabled: boolean): void => {
      (CacheConfig as { enabled: boolean }).enabled = enabled;
    };
    let clock: number;

    beforeEach(() => {
      mockGet.mockReset();
      mockCreate.mockClear();
      setCache(true);
      clock = 1_000;
      vi.spyOn(performance, 'now').mockImplementation(() => clock);
      if (read.nowMs !== undefined) vi.spyOn(Date, 'now').mockReturnValue(read.nowMs);
      for (const level of ['warn', 'info', 'debug', 'error'] as const) {
        vi.spyOn(logger, level).mockImplementation(() => undefined);
      }
    });

    afterEach(() => {
      setCache(savedCache);
      CIRCUIT_BREAKER.enabled = savedBreaker;
      vi.restoreAllMocks();
    });

    it('bounds its client: the byte limit both ways, no redirect, the request cap', () => {
      read.make();
      const config = mockCreate.mock.calls[read.client]?.[0] as Record<string, unknown>;
      expect(config.maxContentLength).toBe(read.maxBytes);
      expect(config.maxBodyLength).toBe(read.maxBytes);
      expect(config.maxRedirects).toBe(0);
      expect(config.timeout).toBe(read.timeoutMs ?? 5_000);
      expect((config.headers as Record<string, string>).Accept).toBe(read.accept);
    });

    it.each<[string, Parameters<typeof failure>[0], string]>([
      ['429', { status: 429 }, `${label} rate limit exceeded`],
      ['503', { status: 503 }, `${label} server error (status 503)`],
      ['404', { status: 404 }, `${label} returned status 404`],
      ['301', { status: 301 }, `${label} returned status 301`],
      ['oversize', { code: 'ERR_BAD_RESPONSE', message: 'maxContentLength size of 1 exceeded' }, `${label} response too large`],
      ['timeout', { code: 'ECONNABORTED' }, `${label} request timed out`],
      ['refused', { code: 'ECONNREFUSED' }, `Unable to connect to ${contact}`],
      ['unknown', { code: 'EWHATEVER' }, `Unknown error occurred while contacting ${contact}`]
    ])('maps %s to a fixed text: one request, one warn, marked logged, not cached', async (_name, props, text) => {
      mockGet.mockImplementation(() => Promise.reject(failure(props)));
      const service = read.make();
      const error = await read.call(service).catch((e: unknown) => e);
      expect(textOf(error)).toBe(text);
      expect(wasLogged(error)).toBe(true);
      expect(mockGet).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(vi.mocked(logger.warn).mock.calls[0]).toEqual([
        `${label} request failed`,
        { service: read.service, operation: read.operation, status: props.status, code: props.code }
      ]);
      mockGet.mockImplementation(() => ok(read.body()));
      await read.call(service);
      expect(mockGet).toHaveBeenCalledTimes(2);
    });

    it.each([['an empty body', () => ''] as [string, () => unknown], ...read.unusable])(
      'refuses %s with one warn and does not cache it',
      async (_name, body) => {
        mockGet.mockImplementation(() => ok(body()));
        const service = read.make();
        const error = await read.call(service).catch((e: unknown) => e);
        expect(textOf(error)).toBe(`${label} returned an unusable response`);
        expect(logger.warn).toHaveBeenCalledTimes(1);
        expect(vi.mocked(logger.warn).mock.calls[0]?.[1]).toMatchObject({ code: 'UNUSABLE_BODY', status: OK });
        await read.call(service).catch(() => undefined);
        expect(mockGet).toHaveBeenCalledTimes(2);
      }
    );

    it('sends one request for two calls, one after the other or together', async () => {
      mockGet.mockImplementation(() => ok(read.body()));
      const service = read.make();
      const [a, b] = await Promise.all([read.call(service), read.call(service)]);
      expect(b).toEqual(a);
      expect(await read.call(service)).toEqual(a);
      expect(mockGet).toHaveBeenCalledTimes(1);
    });

    it('with the cache off it neither writes nor reads an entry (G169)', async () => {
      mockGet.mockImplementation(() => ok(read.body()));
      const service = read.make();
      setCache(false);
      await read.call(service);
      setCache(true);
      await read.call(service);
      expect(mockGet).toHaveBeenCalledTimes(2);
      setCache(false);
      await read.call(service);
      expect(mockGet).toHaveBeenCalledTimes(3);
    });

    it('rests after three failures, for 60 seconds on the monotonic clock (G271)', async () => {
      const service = read.make();
      const skipped = `${label} request skipped: the source is resting`;
      mockGet.mockImplementation(() => Promise.reject(failure({ code: 'ECONNABORTED' })));
      const ask = (): Promise<string> => read.call(service).then(() => 'answered', textOf);
      for (let i = 0; i < 3; i++) await ask();
      expect(await ask()).toBe(skipped);
      clock += 59_999;
      expect(await ask()).toBe(skipped);
      expect(mockGet).toHaveBeenCalledTimes(3);
      clock += 1;
      mockGet.mockImplementation(() => ok(read.body()));
      expect(await ask()).toBe('answered');
      expect(mockGet).toHaveBeenCalledTimes(4);
    });

    it('with the breaker switch off at construction, five failures are five requests', async () => {
      CIRCUIT_BREAKER.enabled = false;
      const service = read.make();
      mockGet.mockImplementation(() => Promise.reject(failure({ code: 'ECONNABORTED' })));
      for (let i = 0; i < 5; i++) await read.call(service).catch(() => undefined);
      expect(mockGet).toHaveBeenCalledTimes(5);
    });

    it('puts no URL, coordinate or station in a thrown text or a log argument (G123)', async () => {
      const service = read.make();
      const thrown: string[] = [];
      const ask = (): Promise<unknown> => read.call(service).catch((e: unknown) => thrown.push(textOf(e)));
      mockGet.mockImplementation(() => ok(`<x>${read.secrets.join(' ')}`));
      await ask();
      mockGet.mockImplementation(() => Promise.reject(failure({ code: 'ECONNREFUSED' })));
      for (let i = 0; i < 4; i++) await ask();
      clock += 60_000;
      mockGet.mockImplementation(() => ok(read.body()));
      await read.call(service);
      const logged: unknown[][] = [];
      for (const spy of [logger.warn, logger.info, logger.debug, logger.error]) logged.push(...vi.mocked(spy).mock.calls);
      const text = JSON.stringify([thrown, logged]);
      // Both state lines are in the set, so the search below reads them.
      expect(text).toContain('"state":"opened"');
      expect(text).toContain('"state":"recovered"');
      expect(read.secrets.length).toBeGreaterThan(2);
      for (const secret of ['http', ...read.secrets]) expect(text).not.toContain(secret);
    });
  });
}
