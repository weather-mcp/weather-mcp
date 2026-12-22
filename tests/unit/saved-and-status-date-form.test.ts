/**
 * The saved-location dates and the status check time name the month, in the zone of this computer.
 * The clock is the server's own setting, read once when its module loads (G21), so each row loads fresh.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { textOf } from '../helpers/toolResult.js';

const ORIGINAL_TZ = process.env.TZ;
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'date-form-'));
  process.env.TZ = 'UTC';
  vi.resetModules();
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  if (ORIGINAL_TZ === undefined) delete process.env.TZ; else process.env.TZ = ORIGINAL_TZ;
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.resetModules();
});

const dateLines = (text: string): string[] =>
  text.replace(/[\u202F\u00A0]/g, ' ').split('\n').filter(l => /^\*\*(Saved|Updated|Last Updated|Check Time):\*\*/.test(l));

async function views(clock: string, savedAt: string, updatedAt: string): Promise<{ list: string[]; single: string[] }> {
  vi.stubEnv('WEATHER_TIME_FORMAT', clock);
  const { LocationStore } = await import('../../src/services/locationStore.js');
  const handlers = await import('../../src/handlers/savedLocationsHandler.js');
  const file = join(dir, 'locations.json');
  writeFileSync(file, JSON.stringify({
    home: { name: 'Seattle, WA', latitude: 47.6, longitude: -122.3, saved_at: savedAt, updated_at: updatedAt }
  }));
  const store = new LocationStore(file);
  return {
    list: dateLines(textOf(await handlers.handleListSavedLocations(store))),
    single: dateLines(textOf(await handlers.handleGetSavedLocation({ alias: 'home' }, store)))
  };
}

describe('saved-location dates', () => {
  it.each([
    ['12h', 'Apr 3, 2026, 5:30 PM', 'Mar 4, 2026, 5:05 AM'],
    ['24h', 'Apr 3, 2026, 17:30', 'Mar 4, 2026, 05:05']
  ])('%s clock', async (clock, saved, updated) => {
    const { list, single } = await views(clock, '2026-04-03T17:30:00.000Z', '2026-03-04T05:05:00.000Z');
    expect(list).toEqual(['**Saved:** Apr 3, 2026', '**Updated:** Mar 4, 2026']);
    expect(single).toEqual([`**Saved:** ${saved}`, `**Last Updated:** ${updated}`]);
  });

  it('are in the zone of this computer', async () => {
    process.env.TZ = 'Asia/Tokyo';
    const at = '2026-04-03T17:30:00.000Z';
    const { list, single } = await views('24h', at, at);
    expect(list).toEqual(['**Saved:** Apr 4, 2026']);
    expect(single).toEqual(['**Saved:** Apr 4, 2026, 02:30']);
  });
});

describe('the status check time', () => {
  it.each([
    ['12h', 'UTC', '2026-04-03T17:30:00Z', 'Apr 3, 2026, 5:30 PM'],
    ['24h', 'UTC', '2026-03-04T17:30:00Z', 'Mar 4, 2026, 17:30'],
    ['24h', 'Asia/Tokyo', '2026-04-03T17:30:00Z', 'Apr 4, 2026, 02:30']
  ])('%s clock in %s', async (clock, zone, now, expected) => {
    process.env.TZ = zone;
    vi.stubEnv('WEATHER_TIME_FORMAT', clock);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(now));
    const { handleCheckServiceStatus } = await import('../../src/handlers/statusHandler.js');
    const service = {
      checkServiceStatus: vi.fn().mockResolvedValue({ operational: true, message: 'ok', statusPage: 'x', timestamp: now }),
      getCacheStats: vi.fn().mockReturnValue({ size: 0, maxSize: 1, hits: 0, misses: 0, evictions: 0, hitRate: 0 })
    };
    const text = textOf(await handleCheckServiceStatus(service as never, service as never));
    expect(dateLines(text)).toEqual([`**Check Time:** ${expected}`]);
  });
});
