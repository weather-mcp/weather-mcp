/**
 * The observations request never asks NOAA for more rows than it gives: api.weather.gov answers
 * `limit=744` with HTTP 400. The cache key keeps the limit as asked. HTTP is stubbed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FormatConstants } from '../../src/config/displayThresholds.js';
import { NOAAService } from '../../src/services/noaa.js';
import { Cache } from '../../src/utils/cache.js';

interface NoaaPrivate {
  makeRequest: (url: string) => Promise<unknown>;
  cache: { set: (key: string, value: unknown, ttl: number) => void };
}

const START = new Date('2026-12-20T00:00:00Z');
const END = new Date('2026-12-22T23:59:59.999Z');

describe('the row limit of a NOAA observations request', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-23T16:15:00Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('is 500 at most', () => {
    expect(FormatConstants.maxNoaaObservations).toBe(500);
  });

  it.each([[744, 500], [501, 500], [500, 500], [499, 499], [168, 168], [1, 1]])('asked %i, sent %i', async (asked, sent) => {
    const service = new NOAAService();
    const inner = service as unknown as NoaaPrivate;
    const request = vi.spyOn(inner, 'makeRequest').mockResolvedValue({ features: [] });
    const set = vi.spyOn(inner.cache, 'set');
    await service.getObservations('KDEN', START, END, asked);
    expect(request.mock.calls.map(c => c[0])).toEqual([
      `/stations/KDEN/observations?start=2026-12-20T00%3A00%3A00.000Z&end=2026-12-22T23%3A59%3A59.999Z&limit=${sent}`
    ]);
    expect(set.mock.calls.map(c => c[0])).toEqual([
      Cache.generateKey('observations', 'KDEN', START.toISOString(), END.toISOString(), asked)
    ]);
  });
});
