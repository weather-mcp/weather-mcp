/**
 * Unit tests for `SmhiService` (`src/services/smhi.ts`).
 *
 * `vi.mock('axios')` exposes only `default.create`; no socket is opened. Bodies are the live
 * captures in `tests/fixtures/smhi/`.
 */

import { readFileSync } from 'node:fs';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { mockGet, mockCreate } = vi.hoisted(() => {
  const mockGet = vi.fn();
  return {
    mockGet,
    mockCreate: vi.fn((config: unknown) => ({
      config,
      get: (...args: unknown[]) => mockGet(...args)
    }))
  };
});

vi.mock('axios', () => ({ default: { create: mockCreate } }));

import { SmhiService, SMHI_REQUEST_TIMEOUT_MS } from '../../src/services/smhi.js';
import { SMHI_MAX_FILES, SMHI_MAX_RESPONSE_BYTES, SMHI_UNUSABLE_MESSAGE } from '../../src/utils/smhiObserved.js';
import { Cache } from '../../src/utils/cache.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';
import { wasLogged } from '../../src/utils/loggedFailure.js';

const fixture = (name: string): string =>
  readFileSync(new URL(`../fixtures/smhi/${name}`, import.meta.url), 'utf8');

const STATIONS_HIGH = JSON.parse(fixture('stations-high.json')) as unknown;
const STATIONS_PRECIP = JSON.parse(fixture('stations-precip.json')) as unknown;
const HIGH_ARCHIVE = fixture('archive-high-98230.csv');
const NOT_FOUND_PAGE = fixture('not-found.html');

const BASE = 'https://opendata-download-metobs.smhi.se/api/version/latest/';

function ok(data: unknown) {
  return Promise.resolve({ data, status: 200 });
}

function axiosErr(props: { code?: string; message?: string; status?: number; response?: object }) {
  return Object.assign(new Error(props.message ?? 'boom https://opendata-download-metobs.smhi.se/x/98230'), {
    code: props.code,
    response: props.response ?? (props.status === undefined ? undefined : { status: props.status })
  });
}

/** A proxy's refusal as `proxyTunnel.ts` hands it to the request. */
function refused(status: number) {
  return axiosErr({
    message: 'Request failed with status code',
    response: {
      status,
      statusText: 'Proxy refused CONNECT',
      request: { protocol: 'https:', socket: { encrypted: false } }
    }
  });
}

/** The fixture file as station `id`'s own file. */
function fileFor(id: number): string {
  return HIGH_ARCHIVE.replace(';98230;', `;${id};`);
}

function fileCacheOf(service: SmhiService): Cache<unknown> {
  return (service as unknown as { fileCache: Cache<unknown> }).fileCache;
}

function stationCacheOf(service: SmhiService): Cache<unknown> {
  return (service as unknown as { stationCache: Cache<unknown> }).stationCache;
}

describe('SmhiService', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;
  const savedEnabled = CacheConfig.enabled;

  beforeEach(() => {
    mockGet.mockReset();
    warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    (CacheConfig as { enabled: boolean }).enabled = true;
  });

  afterEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = savedEnabled;
    vi.restoreAllMocks();
  });

  it('pins the caps to literals, and both axios limits to the byte cap (G160)', () => {
    expect(SMHI_MAX_RESPONSE_BYTES).toBe(33_554_432);
    expect(SMHI_REQUEST_TIMEOUT_MS).toBe(6_000);
    expect(SMHI_MAX_FILES).toBe(32);
    mockCreate.mockClear();
    new SmhiService();
    const config = mockCreate.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(config.maxContentLength).toBe(33_554_432);
    expect(config.maxBodyLength).toBe(33_554_432);
    expect(config.maxRedirects).toBe(0);
    expect(typeof config.adapter).toBe('function');
    expect(config.timeout).toBe(Math.min(CacheConfig.apiTimeoutMs, 6_000));
  });

  describe('request', () => {
    it('asks for the exact URL of each list', async () => {
      mockGet.mockImplementation((url: string) =>
        ok(url.endsWith('/20.json') ? STATIONS_HIGH : STATIONS_PRECIP)
      );
      const service = new SmhiService();
      expect((await service.getStations('high')).length).toBeGreaterThan(0);
      expect((await service.getStations('precip')).length).toBeGreaterThan(0);
      const calls = mockGet.mock.calls as Array<[string, { headers?: Record<string, string>; responseType?: string }]>;
      expect(calls.map((c) => c[0])).toEqual([`${BASE}parameter/20.json`, `${BASE}parameter/5.json`]);
      expect(calls[0]?.[1].headers?.Accept).toBe('application/json');
      expect(calls[0]?.[1].responseType).toBeUndefined();
    });

    it('asks for the exact URL of each of the six file kinds, as text', async () => {
      mockGet.mockImplementation((url: string) => {
        const element = url.includes('/parameter/20/') ? 'high' : url.includes('/parameter/19/') ? 'low' : 'precip';
        return ok(element === 'high' ? HIGH_ARCHIVE : element === 'low' ? fixture('archive-low-98230.csv') : fixture('archive-precip-98230.csv'));
      });
      const service = new SmhiService();
      for (const element of ['high', 'low', 'precip'] as const) {
        for (const period of ['corrected-archive', 'latest-months'] as const) {
          const file = await service.getFile(element, 98230, period);
          expect(file?.station).toBe(98230);
          expect(file?.element).toBe(element);
        }
      }
      const calls = mockGet.mock.calls as Array<[string, { headers?: Record<string, string>; responseType?: string }]>;
      expect(calls.map((c) => c[0])).toEqual([
        `${BASE}parameter/20/station/98230/period/corrected-archive/data.csv`,
        `${BASE}parameter/20/station/98230/period/latest-months/data.csv`,
        `${BASE}parameter/19/station/98230/period/corrected-archive/data.csv`,
        `${BASE}parameter/19/station/98230/period/latest-months/data.csv`,
        `${BASE}parameter/5/station/98230/period/corrected-archive/data.csv`,
        `${BASE}parameter/5/station/98230/period/latest-months/data.csv`
      ]);
      for (const call of calls) {
        expect(call[1].responseType).toBe('text');
      }
    });

    it('honours a baseUrl override, with or without a trailing slash', async () => {
      mockGet.mockImplementation(() => ok(STATIONS_HIGH));
      await new SmhiService({ baseUrl: 'http://127.0.0.1:9/api' }).getStations('high');
      expect((mockGet.mock.calls[0] as [string])[0]).toBe('http://127.0.0.1:9/api/parameter/20.json');
    });

    it('refuses a station number that is not a positive whole number, with no request', async () => {
      const service = new SmhiService();
      await expect(service.getFile('high', 0, 'latest-months')).rejects.toThrow(SMHI_UNUSABLE_MESSAGE);
      await expect(service.getFile('high', 1.5, 'latest-months')).rejects.toThrow(SMHI_UNUSABLE_MESSAGE);
      expect(mockGet).not.toHaveBeenCalled();
    });
  });

  describe('a 404', () => {
    it('on a file is null, is cached, logs nothing and is not asked again', async () => {
      mockGet.mockImplementation(() => Promise.reject(axiosErr({ status: 404 })));
      const service = new SmhiService();
      expect(await service.getFile('high', 98230, 'latest-months')).toBeNull();
      expect(await service.getFile('high', 98230, 'latest-months')).toBeNull();
      expect(mockGet).toHaveBeenCalledTimes(1);
      expect(warnSpy).not.toHaveBeenCalled();
      expect(errorSpy).not.toHaveBeenCalled();
      expect(fileCacheOf(service).getStats().size).toBe(1);
    });

    it('on a list throws, logs once and is not cached', async () => {
      mockGet.mockImplementation(() => Promise.reject(axiosErr({ status: 404 })));
      const service = new SmhiService();
      const error = await service.getStations('high').then(() => undefined, (e: Error) => e);
      expect(error?.message).toBe('SMHI returned status 404');
      expect(wasLogged(error as Error)).toBe(true);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(stationCacheOf(service).getStats().size).toBe(0);
    });
  });

  describe('failures', () => {
    const cases: Array<[string, { status?: number; code?: string; message?: string }, string]> = [
      ['429', { status: 429 }, 'SMHI rate limit exceeded'],
      ['503', { status: 503 }, 'SMHI server error (status 503)'],
      ['301', { status: 301 }, 'SMHI returned status 301'],
      ['timeout', { code: 'ECONNABORTED' }, 'SMHI request timed out'],
      ['connection', { code: 'ECONNREFUSED' }, 'Unable to connect to the SMHI service'],
      [
        'oversize',
        { code: 'ERR_BAD_RESPONSE', message: 'maxContentLength size of 33554432 exceeded' },
        'SMHI response too large'
      ],
      ['unexpected', { code: 'EWHATEVER' }, 'Unknown error occurred while contacting the SMHI service']
    ];

    it.each(cases)('%s gives its fixed text, one request, one warn and the logged mark', async (_name, props, text) => {
      mockGet.mockImplementation(() => Promise.reject(axiosErr(props)));
      const service = new SmhiService();
      const error = await service.getFile('high', 98230, 'latest-months').then(() => undefined, (e: Error) => e);
      expect(error?.message).toBe(text);
      expect(wasLogged(error as Error)).toBe(true);
      expect(mockGet).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(fileCacheOf(service).getStats().size).toBe(0);
    });

    it('logs only service, product, status and code: no station, URL or host', async () => {
      mockGet.mockImplementation(() => Promise.reject(axiosErr({ status: 429, code: 'ERR_BAD_REQUEST' })));
      await new SmhiService().getFile('low', 98230, 'corrected-archive').catch(() => undefined);
      const args = warnSpy.mock.calls[0] as [string, Record<string, unknown>];
      expect(args[1]).toEqual({ service: 'SMHI', product: 'low-archive', status: 429, code: 'ERR_BAD_REQUEST' });
      const text = JSON.stringify(warnSpy.mock.calls);
      expect(text).not.toContain('98230');
      expect(text).not.toContain('smhi.se');
      expect(text).not.toContain('http');
    });

    it('an HTML page with status 200 is refused, not cached, and asked again', async () => {
      mockGet.mockImplementation(() => ok(NOT_FOUND_PAGE));
      const service = new SmhiService();
      for (let i = 0; i < 2; i++) {
        const error = await service.getFile('high', 98230, 'latest-months').then(() => undefined, (e: Error) => e);
        expect(error?.message).toBe(SMHI_UNUSABLE_MESSAGE);
        expect(wasLogged(error as Error)).toBe(true);
      }
      expect(mockGet).toHaveBeenCalledTimes(2);
      expect(fileCacheOf(service).getStats().size).toBe(0);
    });

    it('a list that is not a list is refused and not cached', async () => {
      mockGet.mockImplementation(() => ok('<html></html>'));
      const service = new SmhiService();
      await expect(service.getStations('precip')).rejects.toThrow(SMHI_UNUSABLE_MESSAGE);
      expect(stationCacheOf(service).getStats().size).toBe(0);
    });

    it('a body for another station is refused', async () => {
      mockGet.mockImplementation(() => ok(fileFor(11111)));
      await expect(new SmhiService().getFile('high', 98230, 'latest-months')).rejects.toThrow(SMHI_UNUSABLE_MESSAGE);
    });
  });

  describe('a refused tunnel', () => {
    it('with status 404 is a connection failure, not a missing file, and is not cached (two requests)', async () => {
      mockGet.mockRejectedValueOnce(refused(404)).mockImplementationOnce(() => ok(HIGH_ARCHIVE));
      const service = new SmhiService();
      const error = await service.getFile('high', 98230, 'latest-months').then(() => undefined, (e: Error) => e);
      expect(error?.message).toBe('Unable to connect to the SMHI service');
      expect(wasLogged(error as Error)).toBe(true);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect((warnSpy.mock.calls[0] as [string, Record<string, unknown>])[1].status).toBeUndefined();
      const file = await service.getFile('high', 98230, 'latest-months');
      expect(file?.station).toBe(98230);
      expect(mockGet).toHaveBeenCalledTimes(2);
    });

    it('with status 429 is a connection failure, not a rate limit', async () => {
      mockGet.mockRejectedValue(refused(429));
      const error = await new SmhiService().getStations('high').then(() => undefined, (e: Error) => e);
      expect(error?.message).toBe('Unable to connect to the SMHI service');
      expect(mockGet).toHaveBeenCalledTimes(1);
      expect((warnSpy.mock.calls[0] as [string, Record<string, unknown>])[1].status).toBeUndefined();
    });

    it('a real 404 is still cached as a missing file', async () => {
      mockGet.mockRejectedValueOnce(axiosErr({
        status: 404,
        response: { status: 404, statusText: 'Not Found', request: { protocol: 'https:', socket: { encrypted: true } } }
      }));
      const service = new SmhiService();
      expect(await service.getFile('high', 98230, 'corrected-archive')).toBeNull();
      expect(await service.getFile('high', 98230, 'corrected-archive')).toBeNull();
      expect(mockGet).toHaveBeenCalledTimes(1);
    });
  });

  describe('cache', () => {
    it('keeps a parsed list and a parsed file, each asked once', async () => {
      mockGet.mockImplementation((url: string) => ok(url.endsWith('.json') ? STATIONS_HIGH : HIGH_ARCHIVE));
      const service = new SmhiService();
      await service.getStations('high');
      await service.getStations('high');
      await service.getFile('high', 98230, 'latest-months');
      await service.getFile('high', 98230, 'latest-months');
      expect(mockGet).toHaveBeenCalledTimes(2);
    });

    it('asks for a recent file again after 1 hour, a list after 24 hours and an archive file or a 404 after 7 days', async () => {
      const HOUR = 3_600_000;
      const t0 = Date.parse('2026-12-16T09:00:00Z');
      vi.useFakeTimers({ toFake: ['Date'], now: t0 });
      try {
        mockGet.mockImplementation((url: string) => {
          if (url.endsWith('.json')) return ok(STATIONS_HIGH);
          return url.includes('/station/1/') ? Promise.reject(axiosErr({ status: 404 })) : ok(HIGH_ARCHIVE);
        });
        const service = new SmhiService();
        const asked = async (hours: number): Promise<string[]> => {
          vi.setSystemTime(t0 + hours * HOUR);
          mockGet.mockClear();
          await service.getFile('high', 98230, 'latest-months');
          await service.getStations('high');
          await service.getFile('high', 98230, 'corrected-archive');
          expect(await service.getFile('high', 1, 'corrected-archive')).toBeNull();
          return mockGet.mock.calls.map((call) => String(call[0]).replace(/^.*parameter\/20/, ''));
        };
        const recent = '/station/98230/period/latest-months/data.csv';
        const archive = ['/station/98230/period/corrected-archive/data.csv', '/station/1/period/corrected-archive/data.csv'];
        expect(await asked(0)).toHaveLength(4);
        expect(await asked(0.99)).toEqual([]);
        expect(await asked(1.01)).toEqual([recent]);
        expect(await asked(24.01)).toEqual([recent, '.json']);
        const before = await asked(167.99);
        expect(before).not.toContain(archive[0]);
        expect(before).not.toContain(archive[1]);
        expect(await asked(168.01)).toEqual(archive);
      } finally {
        vi.useRealTimers();
      }
    });

    it('a file whose only row is cut short is refused, not kept', async () => {
      const lines = HIGH_ARCHIVE.split(/\r?\n/);
      const first = lines.findIndex((line) => line.startsWith('Från Datum')) + 1;
      const cut = [...lines.slice(0, first), (lines[first] as string).split(';').slice(0, 3).join(';')].join('\n');
      mockGet.mockImplementationOnce(() => ok(cut)).mockImplementation(() => ok(HIGH_ARCHIVE));
      const service = new SmhiService();
      await expect(service.getFile('high', 98230, 'latest-months')).rejects.toThrow(SMHI_UNUSABLE_MESSAGE);
      expect((await service.getFile('high', 98230, 'latest-months'))?.days.length).toBeGreaterThan(0);
      expect(mockGet).toHaveBeenCalledTimes(2);
    });

    it('with the cache off asks twice and writes nothing', async () => {
      (CacheConfig as { enabled: boolean }).enabled = false;
      mockGet.mockImplementation(() => ok(HIGH_ARCHIVE));
      const service = new SmhiService();
      await service.getFile('high', 98230, 'latest-months');
      await service.getFile('high', 98230, 'latest-months');
      expect(mockGet).toHaveBeenCalledTimes(2);
      expect(fileCacheOf(service).getStats().size).toBe(0);
      mockGet.mockImplementation(() => ok(STATIONS_HIGH));
      await service.getStations('high');
      expect(stationCacheOf(service).getStats().size).toBe(0);
    });

    it('two cold calls at once make one request', async () => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      mockGet.mockImplementation(async () => {
        await gate;
        return { data: HIGH_ARCHIVE, status: 200 };
      });
      const service = new SmhiService();
      const a = service.getFile('high', 98230, 'latest-months');
      const b = service.getFile('high', 98230, 'latest-months');
      release();
      const [fa, fb] = await Promise.all([a, b]);
      expect(fa).toBe(fb);
      expect(mockGet).toHaveBeenCalledTimes(1);
    });

    it('holds at most 32 files: the 33rd removes one', async () => {
      mockGet.mockImplementation((url: string) => {
        const id = Number(/station\/(\d+)\//.exec(url)?.[1]);
        return ok(fileFor(id));
      });
      const service = new SmhiService();
      for (let id = 1; id <= 33; id++) {
        await service.getFile('high', id, 'latest-months');
      }
      expect(fileCacheOf(service).getStats().size).toBe(32);
      mockGet.mockClear();
      await service.getFile('high', 33, 'latest-months');
      expect(mockGet).not.toHaveBeenCalled();
      await service.getFile('high', 1, 'latest-months');
      expect(mockGet).toHaveBeenCalledTimes(1);
    });

    it('keys hold the parameter, station and period as numbers and fixed words', async () => {
      mockGet.mockImplementation(() => ok(HIGH_ARCHIVE));
      const service = new SmhiService();
      await service.getFile('high', 98230, 'corrected-archive');
      const keys = (fileCacheOf(service) as unknown as { cache: Map<string, unknown> }).cache.keys();
      expect([...keys]).toEqual([Cache.generateKey('smhi-file', 20, 98230, 'corrected-archive')]);
    });
  });
});
