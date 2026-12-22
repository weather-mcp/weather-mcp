/**
 * The satellite fire search reads a file that covers the whole search circle, and measures each
 * cluster to its nearest detection.
 *
 * Every row enters `handleGetWildfireInfo` with the real `FIRMSService` behind an axios mock that
 * answers by file name, so the file the handler chose decides what the answer can show. The clock is
 * frozen (Date only) at NOW, and every detection is one hour old.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { mockGet, mockCreate } = vi.hoisted(() => ({
  mockGet: vi.fn(),
  mockCreate: vi.fn()
}));

vi.mock('axios', async () => {
  const actual = await vi.importActual<typeof import('axios')>('axios');
  mockCreate.mockImplementation(() => ({ get: mockGet }));
  return {
    default: {
      ...actual.default,
      create: mockCreate,
      isAxiosError: actual.default.isAxiosError
    }
  };
});

import { handleGetWildfireInfo } from '../../src/handlers/wildfireHandler.js';
import { FIRMSService } from '../../src/services/firms.js';
import { logger } from '../../src/utils/logger.js';
import type { NIFCService } from '../../src/services/nifc.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';

const NOW = Date.parse('2026-12-22T12:00:00.000Z');
const FRESH = new Date(NOW - 600_000).toUTCString();
const REJECTED_KEY = 'search-area-test-key';

const HEADER =
  'latitude,longitude,bright_ti4,scan,track,acq_date,acq_time,satellite,confidence,version,bright_ti5,frp,daynight';
const row = (lat: number, lon: number, frp = 12): string =>
  `${lat},${lon},330.0,0.4,0.4,2026-12-22,1100,N20,nominal,2.0NRT,290.0,${frp},D`;
const csv = (...rows: string[]): string => [HEADER, ...rows].join('\n') + '\n';
/** A detection far from every search point, so a file is not empty. */
const DISTANT = row(-15.8, -47.9);

const isRanged = (config: unknown): boolean =>
  (config as { headers?: Record<string, string> } | undefined)?.headers?.Range !== undefined;

/**
 * NOAA-20 answers with `files` by region name. NOAA-21 answers every file with a distant row, so
 * each near detection is counted once. A file not listed is a failed request.
 */
function serve(files: Record<string, string>): void {
  mockGet.mockImplementation(async (url: string) => {
    if (url.includes('/api/area/csv/')) {
      throw Object.assign(new Error('refused'), {
        isAxiosError: true,
        response: { status: 400, data: 'Invalid MAP_KEY.' }
      });
    }
    const region = /_VIIRS_C2_(\w+)_24h\.csv$/.exec(url)?.[1];
    if (region === undefined) throw new Error('no answer for this address in the test');
    const body = url.includes('/noaa-20-viirs-c2/') ? files[region] : csv(DISTANT);
    if (body === undefined) throw new Error(`no ${region} file in the test`);
    return { data: body, status: 200, headers: { 'last-modified': FRESH } };
  });
}

/** Every flat file read whole, as `<satellite directory> <region>`, sorted. */
const filesRead = (): string[] =>
  mockGet.mock.calls
    .filter(call => !isRanged(call[1]))
    .map(call => /active_fire\/([\w-]+)\/csv\/\w+?_VIIRS_C2_(\w+)_24h\.csv$/.exec(String(call[0])))
    .flatMap(match => (match ? [`${match[1]} ${match[2]}`] : []))
    .sort();
const GLOBAL_ONCE_EACH = ['noaa-20-viirs-c2 Global', 'noaa-21-viirs-c2 Global'];

async function render(latitude: number, longitude: number, radius: number, mapKey = ''): Promise<string> {
  const result = await handleGetWildfireInfo(
    { latitude, longitude, radius, source: 'firms' },
    { queryFirePerimeters: vi.fn() } as unknown as NIFCService,
    {} as unknown as LocationStore,
    {} as unknown as GeocodingService,
    new FIRMSService({ mapKey })
  );
  expect(result.isError).toBeUndefined();
  return result.content[0].text;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  for (const level of ['debug', 'info', 'warn', 'error'] as const) {
    vi.spyOn(logger, level).mockImplementation(() => undefined);
  }
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  mockGet.mockReset();
  mockCreate.mockClear();
});

describe('get_wildfire_info keyless: the file covers the whole search circle', () => {
  const FILES = { Global: csv(row(36.8, 35.2), DISTANT), Europe: csv(DISTANT) };
  const KEY_REJECTED = '*Note: FIRMS_MAP_KEY was rejected; showing keyless 24-hour data.*';

  it.each([
    ['Mersin, no key', 36.8, 34.63, 100, '', '50.8 km'],
    ['Mersin, a rejected key', 36.8, 34.63, 100, REJECTED_KEY, '50.8 km'],
    // This centre is inside the Europe box, so only the radius sends the search to Global.
    ['a centre inside the Europe box, no key', 37, 33.8, 150, '', '126.5 km'],
    ['a centre inside the Europe box, a rejected key', 37, 33.8, 150, REJECTED_KEY, '126.5 km']
  ])('%s: lists the fire past the Europe edge', async (_name, latitude, longitude, radius, mapKey, distance) => {
    serve(FILES);
    const text = await render(latitude, longitude, radius, mapKey);

    expect(text).toContain('🔥 **1 satellite fire detection in the last 24 h');
    expect(text).toContain(`**Distance:** ${distance} (`);
    expect(text).not.toContain('No satellite fire detections');
    expect(text.includes(KEY_REJECTED)).toBe(mapKey !== '');
    expect(filesRead()).toEqual(GLOBAL_ONCE_EACH);
  });

  it('lists a fire east of the Alaska file', async () => {
    serve({ Global: csv(row(60, -137), DISTANT), Alaska: csv() });
    const text = await render(60, -137, 50);

    expect(text).toContain('🔥 **1 satellite fire detection in the last 24 h');
    expect(text).toContain('**Center:** 60.0000, -137.0000\n');
    expect(filesRead()).toEqual(GLOBAL_ONCE_EACH);
  });
});

describe('get_wildfire_info keyless: a cluster is measured to its nearest detection', () => {
  const LISBON = [38.72, -9.14] as const;
  const THREE = [row(38.71998, -9.07084, 30), row(38.71999, -9.08352, 20), row(38.71997, -9.05816, 10)];

  /** One cluster's own block, from its heading to its rule. */
  function clusterBlock(text: string, ordinal: number): string {
    const block = new RegExp(`## Detection Cluster ${ordinal}\\n\\n[\\s\\S]*?\\n---\\n`).exec(text)?.[0];
    if (block === undefined) throw new Error(`no cluster ${ordinal} in the answer`);
    return block;
  }

  it.each([
    ['as listed', THREE],
    ['reversed', [...THREE].reverse()]
  ])('4.9 km to the nearest, 6.0 km to the mean → EXTREME DANGER, %s', async (_name, rows) => {
    serve({ Europe: csv(...rows) });
    const text = await render(...LISBON, 100);

    expect(clusterBlock(text, 1)).toContain(
      '**Detections:** 3 hotspots (3 day / 0 night)\n' +
      '**Distance:** 4.9 km (3.04 mi) E\n' +
      '**Measured to:** nearest detection\n' +
      '**Center:** 38.7200, -9.0708\n'
    );
    expect(text).toContain('⚠️ **EXTREME DANGER** - Satellite fire detections within 5 km\n');
    expect(text).not.toContain('HIGH ALERT');
  });

  it('lists the cluster with the nearest detection first', async () => {
    serve({
      Europe: csv(
        row(38.71993, -9.01205, 30),
        row(38.71994, -9.02473, 20),
        row(38.71992, -8.99938, 10),
        row(38.71994, -9.26103, 15)
      )
    });
    const text = await render(...LISBON, 100);

    expect(clusterBlock(text, 1)).toContain('**Distance:** 10.0 km (6.21 mi) E\n**Measured to:** nearest detection\n');
    expect(clusterBlock(text, 2)).toContain('**Distance:** 10.5 km (6.52 mi) W\n**Center:** ');
  });

  it('prints a single detection as before, with no Measured to line', async () => {
    serve({ Europe: csv(row(38.71998, -9.07084, 30)) });
    const text = await render(...LISBON, 100);

    expect(clusterBlock(text, 1)).toBe(
      '## Detection Cluster 1\n\n' +
      '**Detections:** 1 hotspot (1 day / 0 night)\n' +
      '**Distance:** 6.0 km (3.73 mi) E\n' +
      '**Center:** 38.7200, -9.0708\n' +
      '**Peak intensity:** 30.0 MW (fire radiative power)\n' +
      '**Newest detection:** 1 hour ago\n' +
      '**Confidence:** 1 nominal\n' +
      '**Satellite:** NOAA-20 (VIIRS)\n' +
      '\n---\n'
    );
    expect(text).not.toContain('Measured to');
  });
});
