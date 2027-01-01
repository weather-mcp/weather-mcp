/**
 * Unit tests for the scan time on satellite answers of get_weather_imagery
 * (.devdocs/plan-satellite-scan-time-impl.md T4): the single-frame
 * `**Scan time:**` line from one HEAD on the frame's URL, the composite credit
 * sentence from the window's tile times, the composite cache keeping the time
 * of the PNG it stores (G7), and the HEAD and the composite starting together
 * (G200).
 *
 * Mocks are shaped as in imagery-satellite-composite.test.ts: `basemapService`
 * is replaced by stubs, everything else in basemap.js is real. The stubs carry
 * no default scan time a present-case row could lean on (G95): every row that
 * expects a time passes it. Assertions read the one line they are about, never
 * the whole text (G96, G62).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { PNG } from 'pngjs';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { ScanTimeSummary } from '../../src/utils/gibsScanTime.js';

const { mockAxiosGet } = vi.hoisted(() => ({ mockAxiosGet: vi.fn() }));
vi.mock('axios', () => ({
  default: {
    get: (...args: unknown[]) => mockAxiosGet(...args),
    // importOriginal() of basemap.js constructs the real (unused) singleton's client.
    create: () => ({
      get: () => Promise.reject(new Error('unmocked basemap client')),
      head: () => Promise.reject(new Error('unmocked basemap client')),
    }),
  },
}));

const { mockGetPrecipitationRadar } = vi.hoisted(() => ({ mockGetPrecipitationRadar: vi.fn() }));
vi.mock('../../src/services/rainviewer.js', () => ({
  rainViewerService: {
    getPrecipitationRadar: (...args: unknown[]) => mockGetPrecipitationRadar(...args),
  },
}));

const { mockGetSatelliteWindow, mockGetBaseWindow, mockGetScanTime } = vi.hoisted(() => ({
  mockGetSatelliteWindow: vi.fn(),
  mockGetBaseWindow: vi.fn(),
  mockGetScanTime: vi.fn(),
}));
vi.mock('../../src/services/basemap.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/services/basemap.js')>();
  return {
    ...actual,
    basemapService: {
      getSatelliteWindow: (...args: unknown[]) => mockGetSatelliteWindow(...args),
      getBaseWindow: (...args: unknown[]) => mockGetBaseWindow(...args),
      getScanTime: (...args: unknown[]) => mockGetScanTime(...args),
    },
  };
});

import { handleGetWeatherImagery } from '../../src/handlers/weatherImageryHandler.js';
import { gibsService } from '../../src/services/gibs.js';
import { CacheConfig } from '../../src/config/cache.js';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const locationStore = {} as unknown as LocationStore;
const geocodingService = {} as unknown as GeocodingService;

/** The render clock: 66 minutes after SCAN_A. */
const NOW = new Date('2026-12-06T09:16:00Z');
const SCAN_A = new Date('2026-12-06T08:10:00Z');
const SCAN_B = new Date('2026-12-06T08:20:00Z');
const SIZE = 512;

const MIAMI = { latitude: 25.7617, longitude: -80.1918 };
const TOKYO = { latitude: 35.6762, longitude: 139.6503 };

/** A distinct GOES-East point per row (0.5° steps), so every composite cache key differs. */
function goesAt(i: number): { latitude: number; longitude: number } {
  return { latitude: MIAMI.latitude, longitude: MIAMI.longitude + 0.5 * i };
}

/** A distinct Himawari-9 point per row. */
function himawariAt(i: number): { latitude: number; longitude: number } {
  return { latitude: TOKYO.latitude, longitude: TOKYO.longitude + 0.5 * i };
}

function solid(rgba: [number, number, number, number]): PNG {
  const png = new PNG({ width: SIZE, height: SIZE });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = rgba[0];
    png.data[i + 1] = rgba[1];
    png.data[i + 2] = rgba[2];
    png.data[i + 3] = rgba[3];
  }
  return png;
}

/**
 * A covered satellite window. `scanTime` has no default (G95): `undefined`
 * leaves the key off the window, which is the absent case.
 */
function coveredWindow(scanTime: ScanTimeSummary | undefined): Record<string, unknown> {
  const window: Record<string, unknown> = {
    satellite: solid([10, 150, 60, 255]),
    features: solid([0, 0, 0, 0]),
  };
  if (scanTime !== undefined) {
    window.scanTime = scanTime;
  }
  return window;
}

function windowAnswers(scanTime: ScanTimeSummary | undefined): void {
  mockGetSatelliteWindow.mockImplementation(() => Promise.resolve(coveredWindow(scanTime)));
}

async function imagery(
  p: { latitude: number; longitude: number },
  type: 'satellite' | 'radar',
  composite: boolean
): Promise<{ content: Array<{ type: string; text?: string; data?: string }> }> {
  return handleGetWeatherImagery(
    { latitude: p.latitude, longitude: p.longitude, type, composite },
    locationStore,
    geocodingService
  );
}

function textOf(result: { content: Array<{ type: string; text?: string }> }): string {
  const first = result.content[0] as { type: 'text'; text: string };
  expect(first.type).toBe('text');
  return first.text;
}

/** The lines of the text that start with `prefix`. */
function linesStartingWith(text: string, prefix: string): string[] {
  return text.split('\n').filter((line) => line.startsWith(prefix));
}

/** The one `**Scan time:**` line (G96: the line, not the text). */
function scanTimeLine(text: string): string {
  const lines = linesStartingWith(text, '**Scan time:**');
  expect(lines).toHaveLength(1);
  return lines[0] as string;
}

/** The one composite credit line, `*Satellite imagery: …*`. */
function creditLine(text: string): string {
  const lines = linesStartingWith(text, '*Satellite imagery:');
  expect(lines).toHaveLength(1);
  return lines[0] as string;
}

function frameUrl(p: { latitude: number; longitude: number }): string {
  const frame = gibsService.getSatelliteImagery(p.latitude, p.longitude)[0];
  expect(frame).toBeDefined();
  return (frame as { url: string }).url;
}

/** Let every queued promise reaction run (no timers are involved). */
async function flush(): Promise<void> {
  for (let i = 0; i < 50; i++) {
    await Promise.resolve();
  }
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void } {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const SCAN_A_LINE =
  '**Scan time:** 2026-12-06T08:10:00.000Z (about 66 min old, as the tile service reported when this answer was made)';
const NOT_REPORTED_LINE = '**Scan time:** not reported by the tile service';
const UNAVAILABLE_NOTE =
  '\n*Composite map unavailable for this request — the tile URLs and interactive-map link above still apply.*\n';

let enabledBefore: boolean;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  enabledBefore = CacheConfig.enabled;
  mockAxiosGet.mockReset();
  mockGetPrecipitationRadar.mockReset();
  mockGetBaseWindow.mockReset();
  mockGetSatelliteWindow.mockReset();
  mockGetScanTime.mockReset();
});

afterEach(() => {
  (CacheConfig as { enabled: boolean }).enabled = enabledBefore;
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------
// Single frame
// ---------------------------------------------------------------------------

describe('single-frame satellite answer: the **Scan time:** line', () => {
  it('GOES: a reported time prints the scan time and its age, in place of **Timestamp:**', async () => {
    const p = goesAt(0);
    mockGetScanTime.mockResolvedValue(SCAN_A);

    const text = textOf(await imagery(p, 'satellite', false));

    expect(scanTimeLine(text)).toBe(SCAN_A_LINE);
    expect(linesStartingWith(text, '**Timestamp:**')).toEqual([]);
    expect(linesStartingWith(text, '*Generated:')).toEqual([`*Generated: ${NOW.toISOString()}*`]);
    expect(mockGetScanTime).toHaveBeenCalledTimes(1);
    expect(mockGetScanTime).toHaveBeenCalledWith(frameUrl(p));
    expect(mockGetSatelliteWindow).not.toHaveBeenCalled();
  });

  it('Himawari-9: the same line, and still no GOES or GeoColor wording', async () => {
    const p = himawariAt(0);
    mockGetScanTime.mockResolvedValue(SCAN_A);

    const text = textOf(await imagery(p, 'satellite', false));

    expect(scanTimeLine(text)).toBe(SCAN_A_LINE);
    expect(linesStartingWith(text, '**Timestamp:**')).toEqual([]);
    expect(linesStartingWith(text, '*Generated:')).toEqual([`*Generated: ${NOW.toISOString()}*`]);
    expect(mockGetScanTime).toHaveBeenCalledTimes(1);
    expect(mockGetScanTime).toHaveBeenCalledWith(frameUrl(p));
    expect(text).not.toContain('GeoColor');
    expect(text).not.toContain('GOES');
  });

  it('GOES: no time reported (null) says so', async () => {
    const p = goesAt(1);
    mockGetScanTime.mockResolvedValue(null);

    const text = textOf(await imagery(p, 'satellite', false));

    expect(scanTimeLine(text)).toBe(NOT_REPORTED_LINE);
    expect(linesStartingWith(text, '**Timestamp:**')).toEqual([]);
    expect(mockGetScanTime).toHaveBeenCalledTimes(1);
  });

  it('Himawari-9: no time reported (null) says so', async () => {
    const p = himawariAt(1);
    mockGetScanTime.mockResolvedValue(null);

    const text = textOf(await imagery(p, 'satellite', false));

    expect(scanTimeLine(text)).toBe(NOT_REPORTED_LINE);
  });

  it('a HEAD that rejects anyway still answers, with the not-reported line', async () => {
    const p = goesAt(2);
    mockGetScanTime.mockRejectedValue(new Error('unexpected'));

    const text = textOf(await imagery(p, 'satellite', false));

    expect(scanTimeLine(text)).toBe(NOT_REPORTED_LINE);
  });

  it('a radar answer never asks for a scan time and keeps its **Timestamp:** line', async () => {
    const stamp = new Date(NOW.getTime() - 5 * 60_000);
    mockGetPrecipitationRadar.mockResolvedValue([
      {
        url: 'https://tilecache.rainviewer.com/v2/radar/scan-time-1/512/6/17/27/2/1_1.png',
        timestamp: stamp,
        description: 'Test frame',
      },
    ]);

    const text = textOf(await imagery(goesAt(3), 'radar', false));

    expect(linesStartingWith(text, '**Timestamp:**')).toEqual([`**Timestamp:** Dec 6, 2026, 4:11 AM EST (about 5 min old)`]);
    expect(linesStartingWith(text, '**Scan time:**')).toEqual([]);
    expect(mockGetScanTime).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Composite credit line
// ---------------------------------------------------------------------------

describe('satellite composite: the credit line names the window scan time', () => {
  it('GOES single time → "Scan time <ISO>."', async () => {
    mockGetScanTime.mockResolvedValue(SCAN_A);
    windowAnswers({ kind: 'single', at: SCAN_A });

    const result = await imagery(goesAt(10), 'satellite', true);

    expect(result.content).toHaveLength(2);
    expect(creditLine(textOf(result))).toBe(
      '*Satellite imagery: NOAA GOES-East ABI GeoColor. Scan time 2026-12-06T08:10:00.000Z.*'
    );
    expect(scanTimeLine(textOf(result))).toBe(SCAN_A_LINE);
  });

  it('GOES range → the range sentence', async () => {
    mockGetScanTime.mockResolvedValue(SCAN_A);
    windowAnswers({ kind: 'range', earliest: SCAN_A, latest: SCAN_B });

    const credit = creditLine(textOf(await imagery(goesAt(11), 'satellite', true)));

    expect(credit).toBe(
      '*Satellite imagery: NOAA GOES-East ABI GeoColor. Scan times 2026-12-06T08:10:00.000Z to 2026-12-06T08:20:00.000Z (the tiles come from different scans).*'
    );
  });

  it('GOES none → "did not report"', async () => {
    mockGetScanTime.mockResolvedValue(SCAN_A);
    windowAnswers({ kind: 'none' });

    const credit = creditLine(textOf(await imagery(goesAt(12), 'satellite', true)));

    expect(credit).toBe('*Satellite imagery: NOAA GOES-East ABI GeoColor. The tile service did not report the scan time.*');
  });

  it('GOES window with no scanTime key → "did not report"', async () => {
    mockGetScanTime.mockResolvedValue(SCAN_A);
    windowAnswers(undefined);

    const credit = creditLine(textOf(await imagery(goesAt(13), 'satellite', true)));

    expect(credit).toBe('*Satellite imagery: NOAA GOES-East ABI GeoColor. The tile service did not report the scan time.*');
  });

  it('Himawari-9 single time → the Himawari credit ends with the scan time, and no GOES or GeoColor wording', async () => {
    mockGetScanTime.mockResolvedValue(SCAN_A);
    windowAnswers({ kind: 'single', at: SCAN_A });

    const text = textOf(await imagery(himawariAt(10), 'satellite', true));
    const credit = creditLine(text);

    expect(credit.startsWith('*Satellite imagery: Himawari-9 (Japan Meteorological Agency) via NASA GIBS')).toBe(true);
    expect(credit.endsWith('it is not true colour. Scan time 2026-12-06T08:10:00.000Z.*')).toBe(true);
    expect(text).not.toContain('GeoColor');
    expect(text).not.toContain('GOES');
  });
});

// ---------------------------------------------------------------------------
// Composite cache
// ---------------------------------------------------------------------------

describe('satellite composite cache keeps the scan time of the PNG it stores (G7)', () => {
  it('a hit returns the stored single time, not the window time of a later call', async () => {
    (CacheConfig as { enabled: boolean }).enabled = true;
    const p = goesAt(20);
    mockGetScanTime.mockResolvedValue(SCAN_A);

    windowAnswers({ kind: 'single', at: SCAN_A });
    const first = creditLine(textOf(await imagery(p, 'satellite', true)));
    windowAnswers({ kind: 'single', at: SCAN_B });
    const second = creditLine(textOf(await imagery(p, 'satellite', true)));

    expect(mockGetSatelliteWindow).toHaveBeenCalledTimes(1);
    expect(first).toBe('*Satellite imagery: NOAA GOES-East ABI GeoColor. Scan time 2026-12-06T08:10:00.000Z.*');
    expect(second).toBe(first);
  });

  it('a hit on a range entry keeps the range', async () => {
    (CacheConfig as { enabled: boolean }).enabled = true;
    const p = goesAt(21);
    mockGetScanTime.mockResolvedValue(SCAN_A);

    windowAnswers({ kind: 'range', earliest: SCAN_A, latest: SCAN_B });
    await imagery(p, 'satellite', true);
    windowAnswers({ kind: 'single', at: SCAN_B });
    const second = creditLine(textOf(await imagery(p, 'satellite', true)));

    expect(mockGetSatelliteWindow).toHaveBeenCalledTimes(1);
    expect(second).toBe(
      '*Satellite imagery: NOAA GOES-East ABI GeoColor. Scan times 2026-12-06T08:10:00.000Z to 2026-12-06T08:20:00.000Z (the tiles come from different scans).*'
    );
  });

  it('an outline-dropped composite names its scan time and is not cached', async () => {
    (CacheConfig as { enabled: boolean }).enabled = true;
    const p = goesAt(23);
    mockGetScanTime.mockResolvedValue(SCAN_A);
    mockGetSatelliteWindow.mockImplementation(() =>
      Promise.resolve({
        satellite: solid([10, 150, 60, 255]),
        features: null,
        outlineDropCause: { layer: 'Reference_Features', status: 503 },
        scanTime: { kind: 'single', at: SCAN_A },
      })
    );

    const first = creditLine(textOf(await imagery(p, 'satellite', true)));
    const second = creditLine(textOf(await imagery(p, 'satellite', true)));

    expect(first).toContain('Scan time 2026-12-06T08:10:00.000Z.');
    expect(second).toContain('Scan time 2026-12-06T08:10:00.000Z.');
    expect(mockGetSatelliteWindow).toHaveBeenCalledTimes(2);
  });

  it('with the cache off, the second call re-fetches and carries the new time', async () => {
    (CacheConfig as { enabled: boolean }).enabled = false;
    const p = goesAt(22);
    mockGetScanTime.mockResolvedValue(SCAN_A);

    windowAnswers({ kind: 'single', at: SCAN_A });
    await imagery(p, 'satellite', true);
    windowAnswers({ kind: 'single', at: SCAN_B });
    const second = creditLine(textOf(await imagery(p, 'satellite', true)));

    expect(mockGetSatelliteWindow).toHaveBeenCalledTimes(2);
    expect(second).toBe('*Satellite imagery: NOAA GOES-East ABI GeoColor. Scan time 2026-12-06T08:20:00.000Z.*');
  });
});

// ---------------------------------------------------------------------------
// Concurrency (G200): the HEAD and the composite start together
// ---------------------------------------------------------------------------

describe('the scan-time HEAD and the satellite composite run side by side', () => {
  it('a composite that finishes after the HEAD still attaches its PNG', async () => {
    const p = goesAt(30);
    const head = deferred<Date | null>();
    const win = deferred<Record<string, unknown>>();
    mockGetScanTime.mockReturnValue(head.promise);
    mockGetSatelliteWindow.mockReturnValue(win.promise);

    let settled = false;
    const pending = imagery(p, 'satellite', true).then((r) => {
      settled = true;
      return r;
    });
    await flush();
    expect(mockGetSatelliteWindow).toHaveBeenCalledTimes(1);
    expect(mockGetScanTime).toHaveBeenCalledTimes(1);

    head.resolve(SCAN_A);
    await flush();
    expect(settled).toBe(false);

    win.resolve(coveredWindow({ kind: 'single', at: SCAN_A }));
    const result = await pending;

    expect(result.content).toHaveLength(2);
    expect(result.content[1]).toMatchObject({ type: 'image', mimeType: 'image/png' });
    const text = textOf(result);
    expect(scanTimeLine(text)).toBe(SCAN_A_LINE);
    expect(creditLine(text)).toBe('*Satellite imagery: NOAA GOES-East ABI GeoColor. Scan time 2026-12-06T08:10:00.000Z.*');
  });

  it('a slow HEAD does not delay the start of getSatelliteWindow', async () => {
    const p = goesAt(31);
    const head = deferred<Date | null>();
    mockGetScanTime.mockReturnValue(head.promise);
    windowAnswers({ kind: 'single', at: SCAN_A });

    let settled = false;
    const pending = imagery(p, 'satellite', true).then((r) => {
      settled = true;
      return r;
    });
    await flush();
    expect(mockGetSatelliteWindow).toHaveBeenCalledTimes(1);
    expect(settled).toBe(false);

    head.resolve(SCAN_A);
    const result = await pending;

    expect(result.content).toHaveLength(2);
    expect(scanTimeLine(textOf(result))).toBe(SCAN_A_LINE);
  });

  it('a composite that rejects while the HEAD is pending ends in the unavailable note, never an unhandled rejection', async () => {
    const p = goesAt(32);
    const head = deferred<Date | null>();
    mockGetScanTime.mockReturnValue(head.promise);
    mockGetSatelliteWindow.mockImplementation(() => Promise.reject(new Error('window failed')));

    const pending = imagery(p, 'satellite', true);
    await flush();
    head.resolve(SCAN_A);
    const result = await pending;

    expect(result.content).toHaveLength(1);
    const text = textOf(result);
    expect(text.endsWith(UNAVAILABLE_NOTE)).toBe(true);
    expect(scanTimeLine(text)).toBe(SCAN_A_LINE);
  });
});

describe('an old scan behind the attached map or the link', () => {
  const ago = (minutes: number, from = NOW): Date => new Date(from.getTime() - minutes * 60_000);
  const MAP_IS_OLD = '⚠️ **The attached map is old and does not show the present state.**';

  it('is judged for each of them by its own scan', async () => {
    const answer = async (i: number, link: number, map: ScanTimeSummary): Promise<string> => {
      mockGetScanTime.mockResolvedValue(ago(link));
      windowAnswers(map);
      return textOf(await imagery(goesAt(i), 'satellite', true));
    };
    const old = await answer(40, 10, { kind: 'single', at: ago(3 * 24 * 60) });
    expect(old).toContain('(about 10 min old');
    expect(old).toContain(`${MAP_IS_OLD} The satellite scans every 10 minutes; this server calls a picture old from 3 hours on.\n\n**Composited map attached:**`);
    expect(old).not.toContain('This satellite picture is old');
    expect(await answer(41, 10, { kind: 'range', earliest: ago(200), latest: ago(10) })).toContain('⚠️ **A part of the attached map is old');
    expect(await answer(42, 10, { kind: 'range', earliest: ago(300), latest: ago(200) })).toContain(MAP_IS_OLD);
    const link = await answer(43, 200, { kind: 'single', at: ago(10) });
    expect(link).toContain('This satellite picture is old');
    expect(link).not.toContain('attached map is old');
    expect(await answer(44, 10, { kind: 'single', at: ago(179) })).not.toContain('is old');
  });

  it('has the age that it has after the last wait', async () => {
    for (const composite of [false, true]) {
      vi.setSystemTime(NOW);
      windowAnswers({ kind: 'single', at: ago(10) });
      mockGetScanTime.mockImplementation(async () => {
        vi.setSystemTime(NOW.getTime() + 2000);
        return new Date(ago(180).getTime() + 1000);
      });
      const text = textOf(await imagery(goesAt(45), 'satellite', composite));
      expect(text).toContain('(about 3 h 0 min old');
      expect(text).not.toContain('Current Imagery');
    }
  });
});
