/**
 * Computed normals count the days of the place: the archive is asked with the standard time of the zone as a fixed
 * offset, which depends on neither the clock nor Node's zone data. `makeRequest` is spied, so nothing is sent.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ArchiveTableStore } from '../../src/services/archiveTableStore.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { computeNormalsTable, getNormalsTableCacheKey, NORMALS_TABLE_KIND } from '../../src/utils/normals.js';
import { standardOffsetLabel } from '../../src/utils/pastClock.js';
import { zoneNameFromCoords } from '../../src/utils/timezone.js';
import type { OpenMeteoHistoricalResponse } from '../../src/types/openmeteo.js';

type Private = { makeRequest: (url: string, params: Record<string, string | number>) => Promise<unknown> };

/** Every day of 1991 to 2020 with one high, in °C. */
function answer(high: number): OpenMeteoHistoricalResponse {
  const time = Array.from({ length: 10_958 }, (_, i) => new Date(Date.UTC(1991, 0, 1 + i)).toISOString().slice(0, 10));
  return {
    latitude: 0, longitude: 0, elevation: 0, generationtime_ms: 1, utc_offset_seconds: 0, timezone: 'GMT', timezone_abbreviation: 'GMT',
    daily: { time, temperature_2m_max: time.map(() => high), temperature_2m_min: time.map(() => 0), precipitation_sum: time.map(() => 1) }
  };
}

function serviceWith(high = 10) {
  const service = new OpenMeteoService();
  const spy = vi.spyOn(service as unknown as Private, 'makeRequest').mockResolvedValue(answer(high));
  return { service, spy };
}

/** The parameters of the one request for a point. */
async function asked(latitude: number, longitude: number): Promise<Record<string, string | number>> {
  const { service, spy } = serviceWith();
  await service.getClimateNormals(latitude, longitude, 1, 15);
  expect(spy).toHaveBeenCalledTimes(1);
  return spy.mock.calls[0][1];
}

const versions = Object.getOwnPropertyDescriptor(process, 'versions') as PropertyDescriptor;

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
afterEach(() => {
  Object.defineProperty(process, 'versions', versions);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const CLOCKS = ['2027-01-15T12:00:00Z', '2027-07-15T12:00:00Z'];

describe('the standard time of a zone', () => {
  it.each(CLOCKS)('is the same whatever the clock says (%s)', now => {
    vi.setSystemTime(new Date(now));
    const zones = {
      'America/Denver': 'GMT-7', 'Europe/Dublin': 'GMT', 'Asia/Kathmandu': 'GMT+5:45', 'Australia/Lord_Howe': 'GMT+10:30',
      // The south has its standard time in July, and Almaty was at +6 in 2020 and is at +5 now.
      'Australia/Sydney': 'GMT+10', 'Asia/Almaty': 'GMT+6', 'Pacific/Kiritimati': 'GMT+14', UTC: 'GMT'
    };
    expect(Object.fromEntries(Object.keys(zones).map(zone => [zone, standardOffsetLabel(zone)]))).toEqual(zones);
  });

  it('is a label that Open-Meteo takes, for every zone', () => {
    const zones = Intl.supportedValuesOf('timeZone');
    expect(zones.length).toBeGreaterThan(400);
    expect(zones.filter(zone => !/^GMT([+-]\d{1,2}(:(15|30|45))?)?$/.test(standardOffsetLabel(zone)))).toEqual([]);
  });
});

describe('the request', () => {
  it.each(CLOCKS)('Kansas City, on %s: the same offset, and the point of the caller', async now => {
    vi.setSystemTime(new Date(now));
    expect(await asked(39.0997, -94.5786)).toMatchObject({ timezone: 'GMT-6', latitude: 39.0997, longitude: -94.5786 });
  });

  it.each(['2026a', '2026e'])('Vancouver with zone data %s', async tz => {
    Object.defineProperty(process, 'versions', { ...versions, value: { ...process.versions, tz } });
    vi.setSystemTime(new Date(CLOCKS[0]));
    expect((await asked(49.2827, -123.1207)).timezone).toBe('GMT-8');
  });

  it('two points of one cell have one offset, that of the cell', async () => {
    expect([zoneNameFromCoords(40.103, -7.034), zoneNameFromCoords(40.103, -7.028)]).toEqual(['Europe/Lisbon', 'Europe/Madrid']);
    expect(getNormalsTableCacheKey(40.103, -7.034)).toBe(getNormalsTableCacheKey(40.103, -7.028));
    expect((await asked(40.103, -7.034)).timezone).toBe('GMT+1');
    expect((await asked(40.103, -7.028)).timezone).toBe('GMT+1');
  });
});

describe('tables on disk', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'wx-normals-days-')); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('a table with UTC days is not read, not changed and not removed', async () => {
    const [lat, lon] = [39.0997, -94.5786];
    const store = (): ArchiveTableStore => new ArchiveTableStore(dir);
    store().write({ ...NORMALS_TABLE_KIND, version: 1 }, getNormalsTableCacheKey(lat, lon), computeNormalsTable(answer(35)));
    const [old] = readdirSync(dir);
    expect(old).toMatch(/^normals-v1-/);
    const state = () => ({ bytes: readFileSync(join(dir, old), 'utf8'), time: statSync(join(dir, old)).mtimeMs });
    const before = state();

    const first = serviceWith(10);
    first.service.useArchiveTableStore(store());
    // 10 °C
    expect((await first.service.getClimateNormals(lat, lon, 1, 15)).tempHigh).toBe(50);
    expect(first.spy).toHaveBeenCalledTimes(1);
    expect(state()).toEqual(before);
    expect(readdirSync(dir).filter(name => name.startsWith('normals-v2-'))).toHaveLength(1);

    const second = serviceWith(20);
    second.service.useArchiveTableStore(store());
    expect((await second.service.getClimateNormals(lat, lon, 7, 4)).tempHigh).toBe(50);
    expect(second.spy).not.toHaveBeenCalled();
  });
});
