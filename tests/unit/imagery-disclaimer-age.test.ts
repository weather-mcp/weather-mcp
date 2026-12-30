/**
 * Satellite disclaimers point at the scan time, never a fixed delay
 * (.devdocs/plan-imagery-outline-claims-impl.md A4, T3). Assertions read the
 * `disclaimer` field alone, never the whole reply (G62).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { PNG } from 'pngjs';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';

vi.mock('../../src/services/rainviewer.js', () => ({
  rainViewerService: {
    getPrecipitationRadar: () => Promise.resolve([]),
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

import { getWeatherImagery, handleGetWeatherImagery } from '../../src/handlers/weatherImageryHandler.js';

const AGE_SENTENCE =
  'Imagery is not live: the scan time printed with each image shows its age when the tile service reports it.';

const RAINVIEWER_DISCLAIMER =
  'RainViewer states: "Open ocean and high-latitude polar regions usually lack ground radar entirely and are not covered." For official forecasts, consult local meteorological services.';

describe('satellite disclaimer age wording', () => {
  it.each([
    ['GOES-East', { latitude: 40.7128, longitude: -74.006 }],
    ['GOES-West', { latitude: 37.7749, longitude: -122.4194 }],
    ['Himawari-9', { latitude: 35.6762, longitude: 139.6503 }],
  ])('%s disclaimer ends with the scan-time sentence', async (_name, point) => {
    const response = await getWeatherImagery({ ...point, type: 'satellite' });
    expect((response.disclaimer ?? '').endsWith(AGE_SENTENCE)).toBe(true);
    expect(response.disclaimer ?? '').not.toContain('processing delay');
    expect(response.disclaimer ?? '').not.toContain('minutes');
  });

  it.each(['radar', 'precipitation'] as const)('a %s disclaimer names the places without radar and no fixed delay', async (type) => {
    const response = await getWeatherImagery({ latitude: 40.7128, longitude: -74.006, type });
    expect(response.disclaimer).toBe(RAINVIEWER_DISCLAIMER);
    expect(response.disclaimer ?? '').not.toContain(AGE_SENTENCE);
  });
});

describe('satellite composite reply: the age sentence beside two different scan times', () => {
  const NOW = new Date('2026-12-06T09:16:00Z');
  const SCAN_A = new Date('2026-12-06T08:10:00Z');
  const SCAN_B = new Date('2026-12-06T08:20:00Z');
  const SIZE = 512;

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

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    mockGetSatelliteWindow.mockReset();
    mockGetBaseWindow.mockReset();
    mockGetScanTime.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps the HEAD scan time line and the composite range credit, and never says "the scan time above"', async () => {
    mockGetScanTime.mockResolvedValue(SCAN_A);
    mockGetSatelliteWindow.mockImplementation(() =>
      Promise.resolve({
        satellite: solid([10, 150, 60, 255]),
        features: solid([0, 0, 0, 0]),
        scanTime: { kind: 'range', earliest: SCAN_A, latest: SCAN_B },
      })
    );

    const result = await handleGetWeatherImagery(
      { latitude: 25.7617, longitude: -80.1918, type: 'satellite', composite: true },
      {} as unknown as LocationStore,
      {} as unknown as GeocodingService
    );
    const first = result.content[0] as { type: 'text'; text: string };
    const lines = first.text.split('\n');

    expect(lines).toContain(
      '**Scan time:** 2026-12-06T08:10:00.000Z (about 66 min old, as the tile service reported when this answer was made)'
    );
    expect(lines).toContain(
      '*Satellite imagery: NOAA GOES-East ABI GeoColor. Scan times 2026-12-06T08:10:00.000Z to 2026-12-06T08:20:00.000Z (the tiles come from different scans).*'
    );
    const disclaimerLines = lines.filter((l) => l.includes('DISCLAIMER:'));
    expect(disclaimerLines).toHaveLength(1);
    expect(disclaimerLines[0]).toContain(AGE_SENTENCE);
    expect(disclaimerLines[0]).not.toContain('the scan time above');
  });
});
