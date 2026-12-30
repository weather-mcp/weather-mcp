import { describe, it, expect, afterEach } from 'vitest';
import { Cache } from '../../src/utils/cache.js';

describe('Cache.delete', () => {
  let cache: Cache<string>;

  afterEach(() => {
    cache.destroy();
  });

  it('removes one entry, so the next get is a miss, and reports that it was present', () => {
    cache = new Cache<string>(10, 2_147_483_647);
    cache.set('a', 'one', 60_000);
    cache.set('b', 'two', 60_000);

    expect(cache.delete('a')).toBe(true);
    expect(cache.get('a')).toBeUndefined();
    expect(cache.get('b')).toBe('two');
    expect(cache.getStats().size).toBe(1);
  });

  it('returns false for an absent key and changes nothing', () => {
    cache = new Cache<string>(10, 2_147_483_647);
    cache.set('b', 'two', 60_000);

    expect(cache.delete('a')).toBe(false);
    expect(cache.get('b')).toBe('two');
    expect(cache.getStats().size).toBe(1);
  });

  it('is not counted as an eviction', () => {
    cache = new Cache<string>(10, 2_147_483_647);
    cache.set('a', 'one', 60_000);
    cache.delete('a');

    expect(cache.getStats().evictions).toBe(0);
  });

  it("removes the '' key (generateKey() with no parts)", () => {
    cache = new Cache<string>(10, 2_147_483_647);
    cache.set('', 'empty', 60_000);

    expect(cache.delete('')).toBe(true);
    expect(cache.get('')).toBeUndefined();
  });

  it('deleteWhere removes the entries that its test names, and counts no eviction and no miss', () => {
    cache = new Cache<string>(10, 2_147_483_647);
    ['a', 'b', 'c'].forEach(key => cache.set(key, key, 60_000));
    cache.deleteWhere((key, value) => key !== 'b' || value !== 'b');

    expect(cache.getStats()).toMatchObject({ size: 1, evictions: 0, hits: 0, misses: 0 });
    expect(['a', 'b', 'c'].map(key => cache.get(key))).toEqual([undefined, 'b', undefined]);
  });
});
