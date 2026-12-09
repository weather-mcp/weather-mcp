import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NOAAService } from '../../src/services/noaa.js';
import { Cache } from '../../src/utils/cache.js';
import { CacheConfig } from '../../src/config/cache.js';

type NoaaPrivate = {
  makeRequest: (...args: Parameters<NOAAService['makeRequest']>) => Promise<unknown>;
  cache: NOAAService['cache'];
};

/**
 * A getObservations call with no range is "the latest N" (the nulled-latest fallback):
 * its own key, on the current-conditions clock. Only Date is faked; HTTP is stubbed.
 */
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 10, 25, 18);

describe('NOAAService.getObservations with no range', () => {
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
    const requestSpy = vi
      .spyOn(service as unknown as NoaaPrivate, 'makeRequest')
      .mockResolvedValue({ features: [] });
    return { service, setSpy, requestSpy };
  }

  it('uses its own key and the current-conditions TTL', async () => {
    const { service, setSpy } = setup();
    await service.getObservations('KAAA', undefined, undefined, 3);
    expect(setSpy.mock.calls[0][0]).toBe(Cache.generateKey('observations-recent', 'KAAA', 3));
    expect(setSpy.mock.calls[0][2]).toBe(CacheConfig.ttl.currentConditions);
  });

  it('requests the same URL as before', async () => {
    const { service, requestSpy } = setup();
    await service.getObservations('KAAA', undefined, undefined, 3);
    expect(requestSpy.mock.calls[0][0]).toBe('/stations/KAAA/observations?limit=3');
  });

  it('keeps a start-only call on its own key and the recentHistorical TTL', async () => {
    const { service, setSpy } = setup();
    await service.getObservations('KAAA', new Date(NOW - 3 * DAY), undefined, 3);
    await service.getObservations('KAAA', undefined, undefined, 3);
    expect(setSpy.mock.calls[0][0]).not.toBe(setSpy.mock.calls[1][0]);
    expect(setSpy.mock.calls[0][2]).toBe(CacheConfig.ttl.recentHistorical);
    expect(setSpy.mock.calls[1][2]).toBe(CacheConfig.ttl.currentConditions);
  });

  it('hits the cache inside the TTL and requests again after it', async () => {
    const { service, requestSpy } = setup();
    await service.getObservations('KAAA', undefined, undefined, 3);
    await service.getObservations('KAAA', undefined, undefined, 3);
    expect(requestSpy).toHaveBeenCalledTimes(1);
    vi.setSystemTime(NOW + CacheConfig.ttl.currentConditions + 1000);
    await service.getObservations('KAAA', undefined, undefined, 3);
    expect(requestSpy).toHaveBeenCalledTimes(2);
  });
});
