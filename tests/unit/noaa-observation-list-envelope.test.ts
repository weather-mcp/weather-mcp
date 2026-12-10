import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NOAAService } from '../../src/services/noaa.js';
import { Cache } from '../../src/utils/cache.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';

type NoaaPrivate = {
  makeRequest: (...args: Parameters<NOAAService['makeRequest']>) => Promise<unknown>;
  cache: NOAAService['cache'];
};

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 10, 25, 18);
const START = new Date(NOW - 20 * DAY);
const END = new Date(NOW - 10 * DAY);
const STATION = 'KZZZ';

type Call = (service: NOAAService) => Promise<unknown>;
const recent: Call = (s) => s.getObservations(STATION, undefined, undefined, 3);
const ranged: Call = (s) => s.getObservations(STATION, START, END, 3);

describe('NOAAService.getObservations list envelope', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function setup() {
    const service = new NOAAService();
    service.clearCache();
    const setSpy = vi.spyOn((service as unknown as NoaaPrivate).cache, 'set');
    const requestSpy = vi.spyOn(service as unknown as NoaaPrivate, 'makeRequest');
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    return { service, setSpy, requestSpy, warnSpy };
  }

  const branches: Array<[string, Call]> = [
    ['no-range', recent],
    ['closed range', ranged]
  ];

  describe.each(branches)('%s', (_name, call) => {
    it('returns a body with no features as is, does not cache it, then caches a good one', async () => {
      const { service, setSpy, requestSpy } = setup();
      const bad = { type: 'FeatureCollection' };
      const good = { features: [{ properties: { temperature: { value: 1 }, timestamp: '2026-11-25T17:00:00Z' } }] };
      requestSpy.mockResolvedValueOnce(bad).mockResolvedValue(good);

      expect(await call(service)).toBe(bad);
      expect(setSpy).not.toHaveBeenCalled();
      expect(await call(service)).toBe(good);
      expect(setSpy).toHaveBeenCalledTimes(1);
      expect(await call(service)).toBe(good);
      expect(requestSpy).toHaveBeenCalledTimes(2);
    });

    it('caches features: []', async () => {
      const { service, setSpy, requestSpy } = setup();
      requestSpy.mockResolvedValue({ features: [] });
      await call(service);
      await call(service);
      expect(setSpy).toHaveBeenCalledTimes(1);
      expect(requestSpy).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['null', null],
      ['a string', 'oops'],
      ['an array', []],
      ['features as a string', { features: 'x' }],
      ['features as an object', { features: {} }]
    ])('does not cache %s', async (_label, body) => {
      const { service, setSpy, requestSpy } = setup();
      requestSpy.mockResolvedValue(body);
      expect(await call(service)).toBe(body);
      await call(service);
      expect(setSpy).not.toHaveBeenCalled();
      expect(requestSpy).toHaveBeenCalledTimes(2);
    });
  });

  it('keeps the key and TTL for features: [] on both branches', async () => {
    const { service, setSpy, requestSpy } = setup();
    requestSpy.mockResolvedValue({ features: [] });
    await recent(service);
    await ranged(service);
    expect(setSpy.mock.calls[0][0]).toBe(Cache.generateKey('observations-recent', STATION, 3));
    expect(setSpy.mock.calls[0][2]).toBe(CacheConfig.ttl.currentConditions);
    expect(setSpy.mock.calls[1][0]).toBe(
      Cache.generateKey('observations', STATION, START.toISOString(), END.toISOString(), 3)
    );
    expect(setSpy.mock.calls[1][2]).toBe(Infinity);
  });

  it('caches a populated list under the same keys', async () => {
    const { service, setSpy, requestSpy } = setup();
    const body = { features: [{ properties: { timestamp: '2026-11-25T17:00:00Z' } }, { properties: { timestamp: '2026-11-25T17:00:00Z' } }] };
    requestSpy.mockResolvedValue(body);
    await recent(service);
    await ranged(service);
    expect(setSpy.mock.calls[0][0]).toBe(Cache.generateKey('observations-recent', STATION, 3));
    expect(setSpy.mock.calls[1][0]).toBe(
      Cache.generateKey('observations', STATION, START.toISOString(), END.toISOString(), 3)
    );
    expect(setSpy.mock.calls[0][1]).toBe(body);
  });

  it('warns once per malformed body with the ranged flag and no station id', async () => {
    const { service, requestSpy, warnSpy } = setup();
    requestSpy.mockResolvedValue({});
    await recent(service);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy.mock.calls[0][0]).toBe('NOAA observation list has no features array; not cached');
    expect(warnSpy.mock.calls[0][1]).toEqual({ service: 'NOAA', ranged: false });
    await ranged(service);
    expect(warnSpy).toHaveBeenCalledTimes(2);
    expect(warnSpy.mock.calls[1][1]).toEqual({ service: 'NOAA', ranged: true });
    expect(JSON.stringify(warnSpy.mock.calls)).not.toContain(STATION);
  });

  it('does not warn for a well-formed body', async () => {
    const { service, requestSpy, warnSpy } = setup();
    requestSpy.mockResolvedValue({ features: [] });
    await recent(service);
    expect(warnSpy).not.toHaveBeenCalled();
  });
});
