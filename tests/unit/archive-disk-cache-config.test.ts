/**
 * WEATHER_ARCHIVE_DISK_CACHE parsing in src/config/cache.ts (plan-archive-disk-cache T4).
 * Same load pattern as cache-config-env.test.ts: stub, reset modules, re-import (G21);
 * the warning is observed on console.warn (G34).
 */

import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';

type CacheConfigType = (typeof import('../../src/config/cache.js'))['CacheConfig'];

let warnSpy: MockInstance<typeof console.warn>;

async function load(env: Record<string, string | undefined>): Promise<CacheConfigType> {
  for (const key of ['CACHE_ENABLED', 'WEATHER_ARCHIVE_DISK_CACHE']) {
    vi.stubEnv(key, undefined);
  }
  for (const [key, value] of Object.entries(env)) {
    vi.stubEnv(key, value);
  }
  vi.resetModules();
  const mod = await import('../../src/config/cache.js');
  return mod.CacheConfig;
}

function warnings(): string[] {
  return warnSpy.mock.calls.map((call) => String(call[0]));
}

beforeEach(() => {
  warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  warnSpy.mockRestore();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('WEATHER_ARCHIVE_DISK_CACHE', () => {
  it('defaults to on, silently', async () => {
    const config = await load({});
    expect(config.diskEnabled).toBe(true);
    expect(warnings()).toEqual([]);
  });

  it.each(['false', 'FALSE', ' False ', '0'])('%j turns it off, silently', async (raw) => {
    const config = await load({ WEATHER_ARCHIVE_DISK_CACHE: raw });
    expect(config.diskEnabled).toBe(false);
    expect(warnings()).toEqual([]);
  });

  it.each(['true', '1'])('%j keeps it on, silently', async (raw) => {
    const config = await load({ WEATHER_ARCHIVE_DISK_CACHE: raw });
    expect(config.diskEnabled).toBe(true);
    expect(warnings()).toEqual([]);
  });

  it.each(['off', 'yes', ''])('%j stays on with one warning naming the variable', async (raw) => {
    const config = await load({ WEATHER_ARCHIVE_DISK_CACHE: raw });
    expect(config.diskEnabled).toBe(true);
    const w = warnings();
    expect(w).toHaveLength(1);
    expect(w[0]).toContain('WEATHER_ARCHIVE_DISK_CACHE');
  });

  it('CACHE_ENABLED=false leaves diskEnabled true (the bypass is applied at the entries)', async () => {
    const config = await load({ CACHE_ENABLED: 'false' });
    expect(config.enabled).toBe(false);
    expect(config.diskEnabled).toBe(true);
  });
});
