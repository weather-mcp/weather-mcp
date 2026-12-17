/**
 * Unit tests for `MeteoSwissService` (`src/services/meteoSwiss.ts`).
 *
 * `vi.mock('axios')` exposes only `default.create`; no socket is opened. Bodies are the captures in
 * `tests/fixtures/meteoswiss/`, read as `Buffer`, never as text (they are Windows-1252 with CRLF).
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

import { MeteoSwissService, METEOSWISS_REQUEST_TIMEOUT_MS } from '../../src/services/meteoSwiss.js';
import { METEOSWISS_UNUSABLE_MESSAGE } from '../../src/utils/meteoSwissObserved.js';
import { Cache } from '../../src/utils/cache.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';
import { wasLogged } from '../../src/utils/loggedFailure.js';

const fixture = (name: string): Buffer => readFileSync(new URL(`../fixtures/meteoswiss/${name}`, import.meta.url));

const STATIONS = fixture('stations.csv');
const INVENTORY = fixture('inventory.csv');
const BER_HISTORICAL = fixture('ber-historical.csv');
const BER_RECENT = fixture('ber-recent.csv');
const HTML_PAGE = Buffer.from('<html><body>Forbidden</body></html>');

const BASE = 'https://data.geo.admin.ch/ch.meteoschweiz.ogd-smn';

function ok(data: unknown) {
  return Promise.resolve({ data, status: 200 });
}

function axiosErr(props: { code?: string; message?: string; status?: number; response?: object }) {
  return Object.assign(new Error(props.message ?? 'boom https://data.geo.admin.ch/ch.meteoschweiz.ogd-smn/ber/x'), {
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

/** The Bern file as another station's own file. */
function fileFor(body: Buffer, code: string): Buffer {
  return Buffer.from(body.toString('latin1').replace(/^BER;/gm, `${code};`), 'latin1');
}

function fileCacheOf(service: MeteoSwissService): Cache<unknown> {
  return (service as unknown as { fileCache: Cache<unknown> }).fileCache;
}

function listCacheOf(service: MeteoSwissService): Cache<unknown> {
  return (service as unknown as { listCache: Cache<unknown> }).listCache;
}

/** Three-letter codes for the 33-file test: AAA, AAB, ... */
function code(i: number): string {
  return `A${String.fromCharCode(65 + Math.floor(i / 26))}${String.fromCharCode(65 + (i % 26))}`;
}

describe('MeteoSwissService', () => {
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
    expect(METEOSWISS_REQUEST_TIMEOUT_MS).toBe(6_000);
    mockCreate.mockClear();
    new MeteoSwissService();
    const config = mockCreate.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(config.maxContentLength).toBe(67_108_864);
    expect(config.maxBodyLength).toBe(67_108_864);
    expect(config.maxRedirects).toBe(0);
    expect(typeof config.adapter).toBe('function');
    expect(config.timeout).toBe(Math.min(CacheConfig.apiTimeoutMs, 6_000));
  });

  describe('request', () => {
    it('asks for the exact URL of each of the four request kinds, as bytes', async () => {
      mockGet.mockImplementation((url: string) => {
        if (url.endsWith('ogd-smn_meta_stations.csv')) return ok(STATIONS);
        if (url.endsWith('ogd-smn_meta_datainventory.csv')) return ok(INVENTORY);
        return ok(url.endsWith('_historical.csv') ? BER_HISTORICAL : BER_RECENT);
      });
      const service = new MeteoSwissService();
      expect((await service.getStations()).length).toBeGreaterThan(0);
      expect((await service.getInventory()).size).toBeGreaterThan(0);
      expect((await service.getFile('BER', 'historical')).station).toBe('BER');
      expect((await service.getFile('BER', 'recent')).station).toBe('BER');
      const calls = mockGet.mock.calls as Array<[string, { headers?: Record<string, string>; responseType?: string }]>;
      expect(calls.map((c) => c[0])).toEqual([
        `${BASE}/ogd-smn_meta_stations.csv`,
        `${BASE}/ogd-smn_meta_datainventory.csv`,
        `${BASE}/ber/ogd-smn_ber_d_historical.csv`,
        `${BASE}/ber/ogd-smn_ber_d_recent.csv`
      ]);
      for (const call of calls) {
        expect(call[1].responseType).toBe('arraybuffer');
      }
    });

    it('honours a baseUrl override, with or without a trailing slash', async () => {
      mockGet.mockImplementation(() => ok(STATIONS));
      await new MeteoSwissService({ baseUrl: 'http://127.0.0.1:9/ogd/' }).getStations();
      expect((mockGet.mock.calls[0] as [string])[0]).toBe('http://127.0.0.1:9/ogd/ogd-smn_meta_stations.csv');
    });

    it('refuses a code outside three capitals or digits, and a period it does not know, with no request', async () => {
      const service = new MeteoSwissService();
      for (const bad of ['be', 'ber', 'B:R', '../x', 'BERN', '', 'B R']) {
        await expect(service.getFile(bad, 'recent')).rejects.toThrow(METEOSWISS_UNUSABLE_MESSAGE);
      }
      await expect(service.getFile('BER', 'latest' as 'recent')).rejects.toThrow(METEOSWISS_UNUSABLE_MESSAGE);
      expect(mockGet).not.toHaveBeenCalled();
    });

    it('reads Windows-1252 names from the bytes it is given', async () => {
      mockGet.mockImplementation(() => ok(STATIONS));
      const stations = await new MeteoSwissService().getStations();
      expect(stations.map((s) => s.name)).toContain('Zürich / Fluntern');
    });
  });

  describe('failures', () => {
    const cases: Array<[string, { status?: number; code?: string; message?: string }, string]> = [
      ['403', { status: 403 }, 'MeteoSwiss returned status 403'],
      ['404', { status: 404 }, 'MeteoSwiss returned status 404'],
      ['429', { status: 429 }, 'MeteoSwiss rate limit exceeded'],
      ['503', { status: 503 }, 'MeteoSwiss server error (status 503)'],
      ['301', { status: 301 }, 'MeteoSwiss returned status 301'],
      ['timeout', { code: 'ECONNABORTED' }, 'MeteoSwiss request timed out'],
      ['connection', { code: 'ECONNREFUSED' }, 'Unable to connect to the MeteoSwiss service'],
      [
        'oversize',
        { code: 'ERR_BAD_RESPONSE', message: 'maxContentLength size of 67108864 exceeded' },
        'MeteoSwiss response too large'
      ],
      ['unexpected', { code: 'EWHATEVER' }, 'Unknown error occurred while contacting the MeteoSwiss service']
    ];

    it.each(cases)('%s gives its fixed text, one request, one warn, the logged mark, and is asked again', async (_name, props, text) => {
      mockGet.mockImplementation(() => Promise.reject(axiosErr(props)));
      const service = new MeteoSwissService();
      const error = await service.getFile('BER', 'recent').then(() => undefined, (e: Error) => e);
      expect(error?.message).toBe(text);
      expect(wasLogged(error as Error)).toBe(true);
      expect(mockGet).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(errorSpy).not.toHaveBeenCalled();
      expect(fileCacheOf(service).getStats().size).toBe(0);
      await service.getFile('BER', 'recent').catch(() => undefined);
      expect(mockGet).toHaveBeenCalledTimes(2);
    });

    it('a 404 on a list is a failure too, and is not cached', async () => {
      mockGet.mockImplementation(() => Promise.reject(axiosErr({ status: 404 })));
      const service = new MeteoSwissService();
      const error = await service.getInventory().then(() => undefined, (e: Error) => e);
      expect(error?.message).toBe('MeteoSwiss returned status 404');
      expect(wasLogged(error as Error)).toBe(true);
      expect(listCacheOf(service).getStats().size).toBe(0);
    });

    it('logs only service, product, status and code: no station, URL or host', async () => {
      mockGet.mockImplementation(() => Promise.reject(axiosErr({ status: 429, code: 'ERR_BAD_REQUEST' })));
      await new MeteoSwissService().getFile('BER', 'historical').catch(() => undefined);
      const args = warnSpy.mock.calls[0] as [string, Record<string, unknown>];
      expect(args[1]).toEqual({ service: 'MeteoSwiss', product: 'historical', status: 429, code: 'ERR_BAD_REQUEST' });
      const text = JSON.stringify(warnSpy.mock.calls);
      expect(text).not.toContain('BER');
      expect(text).not.toContain('ber');
      expect(text).not.toContain('geo.admin');
      expect(text).not.toContain('http');
    });

    it('an HTML page with status 200 is refused, not cached, and asked again', async () => {
      mockGet.mockImplementation(() => ok(HTML_PAGE));
      const service = new MeteoSwissService();
      for (let i = 0; i < 2; i++) {
        const error = await service.getFile('BER', 'recent').then(() => undefined, (e: Error) => e);
        expect(error?.message).toBe(METEOSWISS_UNUSABLE_MESSAGE);
        expect(wasLogged(error as Error)).toBe(true);
      }
      expect(mockGet).toHaveBeenCalledTimes(2);
      expect(fileCacheOf(service).getStats().size).toBe(0);
    });

    it('a string body, which axios never gives for bytes, is refused', async () => {
      mockGet.mockImplementation(() => ok(BER_RECENT.toString('latin1')));
      await expect(new MeteoSwissService().getFile('BER', 'recent')).rejects.toThrow(METEOSWISS_UNUSABLE_MESSAGE);
    });

    it('a list that is not a list is refused and not cached', async () => {
      mockGet.mockImplementation(() => ok(HTML_PAGE));
      const service = new MeteoSwissService();
      await expect(service.getStations()).rejects.toThrow(METEOSWISS_UNUSABLE_MESSAGE);
      await expect(service.getInventory()).rejects.toThrow(METEOSWISS_UNUSABLE_MESSAGE);
      expect(listCacheOf(service).getStats().size).toBe(0);
    });

    it('a body for another station is refused', async () => {
      mockGet.mockImplementation(() => ok(fileFor(BER_RECENT, 'LUG')));
      await expect(new MeteoSwissService().getFile('BER', 'recent')).rejects.toThrow(METEOSWISS_UNUSABLE_MESSAGE);
    });
  });

  describe('a refused tunnel', () => {
    it('with status 404 is a connection failure and is not cached (two requests)', async () => {
      mockGet.mockRejectedValueOnce(refused(404)).mockImplementationOnce(() => ok(BER_RECENT));
      const service = new MeteoSwissService();
      const error = await service.getFile('BER', 'recent').then(() => undefined, (e: Error) => e);
      expect(error?.message).toBe('Unable to connect to the MeteoSwiss service');
      expect(wasLogged(error as Error)).toBe(true);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect((warnSpy.mock.calls[0] as [string, Record<string, unknown>])[1].status).toBeUndefined();
      expect((await service.getFile('BER', 'recent')).station).toBe('BER');
      expect(mockGet).toHaveBeenCalledTimes(2);
    });

    it('with status 429 is a connection failure, not a rate limit', async () => {
      mockGet.mockRejectedValue(refused(429));
      const error = await new MeteoSwissService().getStations().then(() => undefined, (e: Error) => e);
      expect(error?.message).toBe('Unable to connect to the MeteoSwiss service');
      expect(mockGet).toHaveBeenCalledTimes(1);
      expect((warnSpy.mock.calls[0] as [string, Record<string, unknown>])[1].status).toBeUndefined();
    });
  });

  describe('cache', () => {
    it('keeps both lists and a parsed file, each asked once', async () => {
      mockGet.mockImplementation((url: string) =>
        ok(url.endsWith('stations.csv') ? STATIONS : url.endsWith('datainventory.csv') ? INVENTORY : BER_RECENT)
      );
      const service = new MeteoSwissService();
      for (let i = 0; i < 2; i++) {
        await service.getStations();
        await service.getInventory();
        await service.getFile('BER', 'recent');
      }
      expect(mockGet).toHaveBeenCalledTimes(3);
    });

    it('asks for a recent file again after 1 hour, and a list or a historical file after 24 hours', async () => {
      const HOUR = 3_600_000;
      const t0 = Date.parse('2026-12-16T09:00:00Z');
      vi.useFakeTimers({ toFake: ['Date'], now: t0 });
      try {
        mockGet.mockImplementation((url: string) => {
          if (url.endsWith('stations.csv')) return ok(STATIONS);
          if (url.endsWith('datainventory.csv')) return ok(INVENTORY);
          return ok(url.endsWith('_historical.csv') ? BER_HISTORICAL : BER_RECENT);
        });
        const service = new MeteoSwissService();
        const asked = async (hours: number): Promise<string[]> => {
          vi.setSystemTime(t0 + hours * HOUR);
          mockGet.mockClear();
          await service.getFile('BER', 'recent');
          await service.getStations();
          await service.getInventory();
          await service.getFile('BER', 'historical');
          return mockGet.mock.calls.map((call) => String(call[0]).replace(`${BASE}/`, ''));
        };
        const recent = 'ber/ogd-smn_ber_d_recent.csv';
        expect(await asked(0)).toHaveLength(4);
        expect(await asked(0.99)).toEqual([]);
        expect(await asked(1.01)).toEqual([recent]);
        expect(await asked(23.99)).toEqual([recent]);
        expect(await asked(24.01)).toEqual([
          'ogd-smn_meta_stations.csv',
          'ogd-smn_meta_datainventory.csv',
          'ber/ogd-smn_ber_d_historical.csv'
        ]);
      } finally {
        vi.useRealTimers();
      }
    });

    it('with the cache off asks twice and writes nothing', async () => {
      (CacheConfig as { enabled: boolean }).enabled = false;
      mockGet.mockImplementation((url: string) => ok(url.endsWith('stations.csv') ? STATIONS : BER_RECENT));
      const service = new MeteoSwissService();
      await service.getFile('BER', 'recent');
      await service.getFile('BER', 'recent');
      await service.getStations();
      await service.getStations();
      expect(mockGet).toHaveBeenCalledTimes(4);
      expect(fileCacheOf(service).getStats().size).toBe(0);
      expect(listCacheOf(service).getStats().size).toBe(0);
    });

    it('two cold calls at once make one request', async () => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      mockGet.mockImplementation(async () => {
        await gate;
        return { data: BER_RECENT, status: 200 };
      });
      const service = new MeteoSwissService();
      const a = service.getFile('BER', 'recent');
      const b = service.getFile('BER', 'recent');
      release();
      const [fa, fb] = await Promise.all([a, b]);
      expect(fa).toBe(fb);
      expect(mockGet).toHaveBeenCalledTimes(1);
    });

    it('holds at most 32 files: the 33rd removes one', async () => {
      mockGet.mockImplementation((url: string) => {
        const c = /\/([a-z0-9]{3})\/ogd-smn_/.exec(url)?.[1]?.toUpperCase() ?? 'BER';
        return ok(fileFor(BER_RECENT, c));
      });
      const service = new MeteoSwissService();
      for (let i = 0; i < 33; i++) {
        await service.getFile(code(i), 'recent');
      }
      expect(fileCacheOf(service).getStats().size).toBe(32);
      mockGet.mockClear();
      await service.getFile(code(32), 'recent');
      expect(mockGet).not.toHaveBeenCalled();
      await service.getFile(code(0), 'recent');
      expect(mockGet).toHaveBeenCalledTimes(1);
    });

    it('keys hold fixed words and a checked code', async () => {
      mockGet.mockImplementation((url: string) => ok(url.endsWith('stations.csv') ? STATIONS : BER_HISTORICAL));
      const service = new MeteoSwissService();
      await service.getFile('BER', 'historical');
      await service.getStations();
      const fileKeys = (fileCacheOf(service) as unknown as { cache: Map<string, unknown> }).cache.keys();
      expect([...fileKeys]).toEqual([Cache.generateKey('meteoswiss-file', 'BER', 'historical')]);
      const listKeys = (listCacheOf(service) as unknown as { cache: Map<string, unknown> }).cache.keys();
      expect([...listKeys]).toEqual([Cache.generateKey('meteoswiss-list', 'stations')]);
    });
  });
});
