/**
 * Tests for NASA FIRMS hotspot parsing, region selection, radius filtering,
 * and clustering (src/utils/firmsHotspots.ts).
 *
 * Pure, deterministic, no I/O and no mocks. CSV fixtures are small inline
 * excerpts that preserve the shape of both live-captured header variants
 * (see docs/plans/global-wildfire-plan.md "Live re-verification notes") — never
 * multi-MB payloads.
 */

import { describe, it, expect } from 'vitest';
import {
  parseFIRMSCsv,
  pickRegionFile,
  filterByRadius,
  clusterDetections,
  MAX_RADIUS_DETECTIONS,
  REGION_DEFINITIONS
} from '../../src/utils/firmsHotspots.js';
import type { FIRMSDetection } from '../../src/types/firms.js';

/** Area API shape: 14 columns, `instrument` present, abbreviated confidence, unpadded acq_time. */
const AREA_API_CSV =
  'latitude,longitude,bright_ti4,scan,track,acq_date,acq_time,satellite,instrument,confidence,version,bright_ti5,frp,daynight\n' +
  '40.1,-3.5,335.2,0.38,0.36,2026-08-13,215,N,VIIRS,n,2.0NRT,297.6,15.3,D\n' +
  '40.2,-3.6,310.0,0.39,0.37,2026-08-13,215,N,VIIRS,h,2.0NRT,290.1,42.7,D\n';

/** Flat-file shape: 13 columns, no `instrument`, spelled-out confidence, zero-padded acq_time. */
const FLAT_FILE_CSV =
  'latitude,longitude,bright_ti4,scan,track,acq_date,acq_time,satellite,confidence,version,bright_ti5,frp,daynight\n' +
  '40.1,-3.5,335.2,0.38,0.36,2026-08-13,0048,N,nominal,2.0NRT,297.6,15.3,N\n' +
  '40.2,-3.6,310.0,0.39,0.37,2026-08-13,0048,N,low,2.0NRT,290.1,8.4,N\n';

/** Seeded random numbers in [0, 1), so a failing case repeats. */
function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The point `km` from (lat, lon) along the great circle at `bearing` degrees, on the 6371 km sphere. */
function destination(lat: number, lon: number, km: number, bearing: number): [number, number] {
  const r = Math.PI / 180;
  const delta = km / 6371;
  const phi = lat * r;
  const theta = bearing * r;
  const lat2 = Math.asin(Math.sin(phi) * Math.cos(delta) + Math.cos(phi) * Math.sin(delta) * Math.cos(theta));
  const lon2 =
    lon * r +
    Math.atan2(Math.sin(theta) * Math.sin(delta) * Math.cos(phi), Math.cos(delta) - Math.sin(phi) * Math.sin(lat2));
  return [lat2 / r, ((((lon2 / r + 180) % 360) + 360) % 360) - 180];
}

describe('parseFIRMSCsv', () => {
  describe('Area API shape (14 columns, with instrument)', () => {
    it('should parse every column by header name, including instrument', () => {
      const rows = parseFIRMSCsv(AREA_API_CSV);

      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatchObject({
        latitude: 40.1,
        longitude: -3.5,
        frp: 15.3,
        satellite: 'N',
        instrument: 'VIIRS',
        daynight: 'D'
      });
    });

    it('should normalize abbreviated confidence values', () => {
      const rows = parseFIRMSCsv(AREA_API_CSV);

      expect(rows[0].confidence).toBe('nominal'); // 'n'
      expect(rows[1].confidence).toBe('high'); // 'h'
    });

    it('should assemble an unpadded acq_time into the correct UTC timestamp', () => {
      const rows = parseFIRMSCsv(AREA_API_CSV);

      // "215" -> padded "0215" -> 02:15 UTC
      expect(rows[0].acquiredAt).toBe('2026-08-13T02:15:00.000Z');
    });
  });

  describe('flat-file shape (13 columns, no instrument)', () => {
    it('should parse every column by header name and omit instrument', () => {
      const rows = parseFIRMSCsv(FLAT_FILE_CSV);

      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatchObject({
        latitude: 40.1,
        longitude: -3.5,
        frp: 15.3,
        satellite: 'N',
        daynight: 'N'
      });
      expect(rows[0].instrument).toBeUndefined();
    });

    it('should pass spelled-out confidence values through unchanged', () => {
      const rows = parseFIRMSCsv(FLAT_FILE_CSV);

      expect(rows[0].confidence).toBe('nominal');
      expect(rows[1].confidence).toBe('low');
    });

    it('should assemble a zero-padded acq_time into the correct UTC timestamp', () => {
      const rows = parseFIRMSCsv(FLAT_FILE_CSV);

      // "0048" -> 00:48 UTC
      expect(rows[0].acquiredAt).toBe('2026-08-13T00:48:00.000Z');
    });
  });

  describe('confidence normalization', () => {
    it('should normalize an unrecognized confidence value to unknown', () => {
      const csv =
        'latitude,longitude,acq_date,acq_time,satellite,confidence,frp,daynight\n' +
        '10,20,2026-08-13,1200,N,garbled,5,D\n';

      expect(parseFIRMSCsv(csv)[0].confidence).toBe('unknown');
    });

    it('should normalize a missing confidence column to unknown', () => {
      const csv =
        'latitude,longitude,acq_date,acq_time,satellite,frp,daynight\n' +
        '10,20,2026-08-13,1200,N,5,D\n';

      expect(parseFIRMSCsv(csv)[0].confidence).toBe('unknown');
    });
  });

  describe('defensive frp parsing', () => {
    it('should keep the row with frp: 0 when frp is non-numeric', () => {
      const csv =
        'latitude,longitude,acq_date,acq_time,satellite,confidence,frp,daynight\n' +
        '10,20,2026-08-13,1200,N,nominal,not-a-number,D\n';

      const rows = parseFIRMSCsv(csv);
      expect(rows).toHaveLength(1);
      expect(rows[0].frp).toBe(0);
    });

    it('should keep the row with frp: 0 when the frp column is absent', () => {
      const csv =
        'latitude,longitude,acq_date,acq_time,satellite,confidence,daynight\n' +
        '10,20,2026-08-13,1200,N,nominal,D\n';

      const rows = parseFIRMSCsv(csv);
      expect(rows).toHaveLength(1);
      expect(rows[0].frp).toBe(0);
    });
  });

  describe('row dropping', () => {
    it('should drop a row with a missing latitude', () => {
      const csv =
        'latitude,longitude,acq_date,acq_time,satellite,confidence,frp,daynight\n' +
        ',20,2026-08-13,1200,N,nominal,5,D\n' +
        '10,20,2026-08-13,1200,N,nominal,5,D\n';

      expect(parseFIRMSCsv(csv)).toHaveLength(1);
    });

    it('should drop a row with a non-numeric longitude', () => {
      const csv =
        'latitude,longitude,acq_date,acq_time,satellite,confidence,frp,daynight\n' +
        '10,not-a-number,2026-08-13,1200,N,nominal,5,D\n';

      expect(parseFIRMSCsv(csv)).toHaveLength(0);
    });

    it('should drop a row with an unparseable acquisition timestamp', () => {
      const csv =
        'latitude,longitude,acq_date,acq_time,satellite,confidence,frp,daynight\n' +
        '10,20,not-a-date,1200,N,nominal,5,D\n';

      expect(parseFIRMSCsv(csv)).toHaveLength(0);
    });
  });

  describe('malformed input tolerance', () => {
    it('should tolerate CRLF line endings', () => {
      const csv = AREA_API_CSV.replace(/\n/g, '\r\n');
      expect(parseFIRMSCsv(csv)).toHaveLength(2);
    });

    it('should tolerate trailing blank lines', () => {
      const csv = FLAT_FILE_CSV + '\n\n\n';
      expect(parseFIRMSCsv(csv)).toHaveLength(2);
    });

    it('should return an empty array for a header-only payload', () => {
      const csv = 'latitude,longitude,acq_date,acq_time,satellite,confidence,frp,daynight\n';
      expect(parseFIRMSCsv(csv)).toEqual([]);
    });

    it('should return an empty array for empty input', () => {
      expect(parseFIRMSCsv('')).toEqual([]);
    });
  });
});

describe('pickRegionFile', () => {
  it('should route a central-Europe point to Europe', () => {
    // Berlin
    expect(pickRegionFile(52.5, 13.4, 0)).toBe('Europe');
  });

  it('should route a CONUS point to USA_contiguous_and_Hawaii', () => {
    // Denver
    expect(pickRegionFile(39.7, -104.9, 0)).toBe('USA_contiguous_and_Hawaii');
  });

  it('should route a Hawaii point to USA_contiguous_and_Hawaii via its second box', () => {
    // Honolulu
    expect(pickRegionFile(21.3, -157.8, 0)).toBe('USA_contiguous_and_Hawaii');
  });

  it('should route a Middle East gap point to Global by design', () => {
    // Riyadh — sits between the Europe, Africa, and Russia_Asia insets
    expect(pickRegionFile(24.7, 46.7, 0)).toBe('Global');
  });

  it('should route a mid-ocean point to Global', () => {
    // South Pacific, far from any coastline
    expect(pickRegionFile(0, -140, 0)).toBe('Global');
  });

  it('should route a clearly-Canadian point to Canada', () => {
    // Edmonton — well north of the 50°N conservative bound
    expect(pickRegionFile(53.5, -113.5, 0)).toBe('Canada');
  });

  it('should route US–Canada border-band cities to Global, never a cross-border cut', () => {
    // The border band belongs to no inset: a wrong regional file would
    // silently miss detections (regional cuts stop at the border), so
    // ambiguous points pay the Global-file bandwidth cost instead.
    expect(pickRegionFile(43.65, -79.38, 0)).toBe('Global'); // Toronto
    expect(pickRegionFile(49.28, -123.12, 0)).toBe('Global'); // Vancouver
    expect(pickRegionFile(47.61, -122.33, 0)).toBe('Global'); // Seattle
    expect(pickRegionFile(42.36, -71.06, 0)).toBe('Global'); // Boston
  });
});

describe('pickRegionFile: the file must cover the whole search circle', () => {
  it.each([
    ['Berlin, 100 km', 52.5, 13.4, 100, 'Europe'],
    ['Berlin, 1350 km', 52.5, 13.4, 1350, 'Europe'],
    ['Berlin, 1400 km: the circle passes 34°E', 52.5, 13.4, 1400, 'Global'],
    ['Mersin, the point alone', 36.8, 34.63, 0, 'Global'],
    ['Mersin, 30 km', 36.8, 34.63, 30, 'Global'],
    ['Mersin, 100 km', 36.8, 34.63, 100, 'Global'],
    ['Calgary, 100 km', 51.05, -114.07, 100, 'Canada'],
    ['Calgary, 300 km: the circle passes the border', 51.05, -114.07, 300, 'Global'],
    ['just inside the Europe edge', 45, 33.9, 0, 'Europe'],
    ['on the Europe edge', 45, 34, 0, 'Europe'],
    ['just past the Europe edge', 45, 34.1, 0, 'Global'],
    ['on the corner of the Europe box', 36, 34, 0, 'Europe'],
    ['on the corner of the Europe box, 1 km', 36, 34, 1, 'Global'],
    ['centre in the Europe box, circle in it too', 37, 33.8, 10, 'Europe'],
    ['centre in the Europe box, circle past it', 37, 33.8, 150, 'Global'],
    ['latitude 65, the circle just fits Canada', 65, -65.7, 500, 'Canada'],
    // The width at the centre latitude (10.6586°) would fit here; the circle's (10.6909°) does not.
    ['latitude 65, the circle just passes Canada', 65, -65.67, 500, 'Global'],
    ['the seam of the two CONUS boxes, the point alone', 35, -95, 0, 'USA_contiguous_and_Hawaii'],
    ['the seam of the two CONUS boxes, 100 km', 35, -95, 100, 'Global'],
    ['Fiji, a circle over the 180° line', -17.7, 178, 500, 'Global'],
    ['the North Pole', 90, 0, 100, 'Global'],
    ['the South Pole', -90, 0, 100, 'Global'],
    ['east of the Alaska box', 60, -137, 50, 'Global'],
    ['inside the Alaska box', 60, -147, 50, 'Alaska']
  ])('%s', (_name, latitude, longitude, radiusKm, file) => {
    expect(pickRegionFile(latitude, longitude, radiusKm)).toBe(file);
  });

  it('returns a regional file only when one region holds every point of the circle', () => {
    const random = mulberry32(20261222);
    let regional = 0;
    for (let i = 0; i < 6000; i++) {
      const latitude = random() * 180 - 90;
      const longitude = random() * 360 - 180;
      const radiusKm = random() * 500;
      const file = pickRegionFile(latitude, longitude, radiusKm);
      if (file === 'Global') continue;
      regional += 1;
      const boxes = REGION_DEFINITIONS.find(region => region.file === file)?.boxes ?? [];
      for (let bearing = 0; bearing < 360; bearing += 10) {
        const [lat, lon] = destination(latitude, longitude, radiusKm, bearing);
        const held = boxes.some(b => lat >= b.south && lat <= b.north && lon >= b.west && lon <= b.east);
        if (!held) {
          expect.fail(`${file}: ${latitude}, ${longitude}, ${radiusKm} km, bearing ${bearing} is outside its boxes`);
        }
      }
    }
    expect(regional).toBeGreaterThan(500);
  });
});

describe('filterByRadius', () => {
  const ORIGIN_LAT = 0;
  const ORIGIN_LON = 0;
  const KM_PER_DEGREE_LAT = (6371 * Math.PI) / 180;

  function detectionAt(kmNorth: number, frp = 10): FIRMSDetection {
    return {
      latitude: ORIGIN_LAT + kmNorth / KM_PER_DEGREE_LAT,
      longitude: ORIGIN_LON,
      frp,
      confidence: 'nominal',
      acquiredAt: '2026-08-14T00:00:00.000Z',
      daynight: 'D',
      satellite: 'N'
    };
  }

  it('should keep only detections within the radius', () => {
    const detections = [detectionAt(10), detectionAt(200)];
    const result = filterByRadius(detections, ORIGIN_LAT, ORIGIN_LON, 100);

    expect(result.detections).toHaveLength(1);
    expect(result.truncated).toBe(false);
  });

  it('should cap results at MAX_RADIUS_DETECTIONS and flag truncation', () => {
    const detections: FIRMSDetection[] = [];
    for (let i = 0; i < MAX_RADIUS_DETECTIONS + 500; i++) {
      // Spread over 0-49.9 km, all comfortably inside a 100 km radius.
      detections.push(detectionAt(i / 100));
    }

    const result = filterByRadius(detections, ORIGIN_LAT, ORIGIN_LON, 100);

    expect(result.detections).toHaveLength(MAX_RADIUS_DETECTIONS);
    expect(result.truncated).toBe(true);
  });

  it('should not flag truncation when the count is exactly at the cap', () => {
    const detections: FIRMSDetection[] = [];
    for (let i = 0; i < MAX_RADIUS_DETECTIONS; i++) {
      detections.push(detectionAt(i / 100));
    }

    const result = filterByRadius(detections, ORIGIN_LAT, ORIGIN_LON, 100);

    expect(result.detections).toHaveLength(MAX_RADIUS_DETECTIONS);
    expect(result.truncated).toBe(false);
  });
});

describe('clusterDetections', () => {
  const ORIGIN_LAT = 0;
  const ORIGIN_LON = 0;
  const KM_PER_DEGREE_LAT = (6371 * Math.PI) / 180;

  function detectionAt(kmNorth: number, frp: number, overrides: Partial<FIRMSDetection> = {}): FIRMSDetection {
    return {
      latitude: kmNorth / KM_PER_DEGREE_LAT,
      longitude: 0,
      frp,
      confidence: 'nominal',
      acquiredAt: '2026-08-14T00:00:00.000Z',
      daynight: 'D',
      satellite: 'N',
      ...overrides
    };
  }

  it('should return an empty array for empty input', () => {
    expect(clusterDetections([], ORIGIN_LAT, ORIGIN_LON)).toEqual([]);
  });

  it('should fold many nearby rows into a single cluster', () => {
    const detections = [
      detectionAt(0.1, 5),
      detectionAt(0.2, 8),
      detectionAt(0.3, 3),
      detectionAt(0.4, 12),
      detectionAt(0.5, 1)
    ];

    const clusters = clusterDetections(detections, ORIGIN_LAT, ORIGIN_LON);

    expect(clusters).toHaveLength(1);
    expect(clusters[0].count).toBe(5);
    expect(clusters[0].maxFrp).toBe(12);
  });

  it('should keep two detections just over 2 km apart as separate clusters', () => {
    const detections = [detectionAt(0, 10), detectionAt(2.5, 10)];

    const clusters = clusterDetections(detections, ORIGIN_LAT, ORIGIN_LON);

    expect(clusters).toHaveLength(2);
  });

  it('should merge two detections just under 2 km apart into one cluster', () => {
    const detections = [detectionAt(0, 10), detectionAt(1.5, 10)];

    const clusters = clusterDetections(detections, ORIGIN_LAT, ORIGIN_LON);

    expect(clusters).toHaveLength(1);
    expect(clusters[0].count).toBe(2);
  });

  it('should assign the founding (highest-FRP) detection deterministically regardless of input order', () => {
    // Two far-apart pairs so each becomes its own cluster; each pair's
    // highest-FRP row should become that cluster's founder no matter which
    // order the rows arrive in.
    const original = [
      detectionAt(0, 5, { satellite: 'LOW' }),
      detectionAt(0.1, 40, { satellite: 'HIGH' }),
      detectionAt(500, 5, { satellite: 'FAR-LOW' }),
      detectionAt(500.1, 40, { satellite: 'FAR-HIGH' })
    ];
    const reversed = [...original].reverse();

    const fromOriginal = clusterDetections(original, ORIGIN_LAT, ORIGIN_LON);
    const fromReversed = clusterDetections(reversed, ORIGIN_LAT, ORIGIN_LON);

    expect(fromOriginal).toEqual(fromReversed);
    // Nearest cluster (near-origin pair) always founded by its own highest-FRP
    // member, regardless of the traversal order used to discover it.
    expect(fromOriginal[0].satellites).toEqual(['HIGH', 'LOW']);
    expect(fromOriginal[0].maxFrp).toBe(40);
  });

  it('should sort returned clusters nearest-first', () => {
    const detections = [detectionAt(300, 10), detectionAt(10, 10), detectionAt(150, 10)];

    const clusters = clusterDetections(detections, ORIGIN_LAT, ORIGIN_LON);

    expect(clusters.map(c => Math.round(c.distanceKm))).toEqual([10, 150, 300]);
  });

  it('should report day/night mix and confidence summary correctly', () => {
    const detections = [
      detectionAt(0, 10, { daynight: 'D', confidence: 'high' }),
      detectionAt(0.1, 5, { daynight: 'N', confidence: 'low' }),
      detectionAt(0.2, 1, { daynight: 'N', confidence: 'unknown' })
    ];

    const clusters = clusterDetections(detections, ORIGIN_LAT, ORIGIN_LON);

    expect(clusters).toHaveLength(1);
    expect(clusters[0].dayCount).toBe(1);
    expect(clusters[0].nightCount).toBe(2);
    expect(clusters[0].confidenceCounts).toEqual({ low: 1, nominal: 0, high: 1, unknown: 1 });
  });

  it('should report the newest acquiredAt in the cluster', () => {
    const detections = [
      detectionAt(0, 10, { acquiredAt: '2026-08-14T01:00:00.000Z' }),
      detectionAt(0.1, 5, { acquiredAt: '2026-08-14T03:00:00.000Z' }),
      detectionAt(0.2, 1, { acquiredAt: '2026-08-14T02:00:00.000Z' })
    ];

    const clusters = clusterDetections(detections, ORIGIN_LAT, ORIGIN_LON);

    expect(clusters[0].newestAcquiredAt).toBe('2026-08-14T03:00:00.000Z');
  });

  it('should compute a 16-point bearing from the requested point to the cluster', () => {
    const detections = [detectionAt(50, 10)]; // due north
    const clusters = clusterDetections(detections, ORIGIN_LAT, ORIGIN_LON);

    expect(clusters[0].bearing).toBe('N');
  });

  it('should not include raw brightness fields in cluster output', () => {
    const detections = [detectionAt(0, 10)];
    const clusters = clusterDetections(detections, ORIGIN_LAT, ORIGIN_LON);

    expect(clusters[0]).not.toHaveProperty('bright_ti4');
    expect(clusters[0]).not.toHaveProperty('bright_ti5');
  });
});

describe('clusterDetections: distance, bearing and order use the nearest detection', () => {
  const LISBON = [38.72, -9.14] as const;

  function at(latitude: number, longitude: number, frp: number): FIRMSDetection {
    return {
      latitude,
      longitude,
      frp,
      confidence: 'nominal',
      acquiredAt: '2026-12-22T11:00:00.000Z',
      daynight: 'D',
      satellite: 'N20'
    };
  }

  // The nearest is neither the first nor the last one processed.
  const THREE = [at(38.71998, -9.07084, 30), at(38.71999, -9.08352, 20), at(38.71997, -9.05816, 10)];

  it.each([
    ['as listed', THREE],
    ['reversed', [...THREE].reverse()]
  ])('measures to the nearest member and keeps the mean as the center, %s', (_name, detections) => {
    const clusters = clusterDetections(detections, ...LISBON);

    expect(clusters).toHaveLength(1);
    expect(clusters[0].count).toBe(3);
    expect(clusters[0].distanceKm).toBeCloseTo(4.9, 2); // the mean is 6.00 km away
    expect(clusters[0].centroid.latitude).toBeCloseTo(38.71998, 6);
    expect(clusters[0].centroid.longitude).toBeCloseTo(-9.07084, 6);
  });

  it('sorts by the nearest member, not by the mean', () => {
    const clusters = clusterDetections(
      [
        at(38.71993, -9.01205, 30),
        at(38.71994, -9.02473, 20),
        at(38.71992, -8.99938, 10),
        at(38.71994, -9.26103, 15)
      ],
      ...LISBON
    );

    // The group's mean is 11.10 km away, past the single one.
    expect(clusters.map(c => [c.count, c.distanceKm.toFixed(2), c.bearing])).toEqual([
      [3, '10.00', 'E'],
      [1, '10.50', 'W']
    ]);
  });

  it('takes the bearing of the nearest member', () => {
    const clusters = clusterDetections([at(38.72, -9.12847, 30), at(38.7285, -9.14, 20)], ...LISBON);

    expect(clusters).toHaveLength(1);
    expect(clusters[0].bearing).toBe('N'); // the mean is to the NE, the first one to the E
    expect(clusters[0].distanceKm).toBeCloseTo(0.945, 3);
  });

  it('keeps the member processed first when two are equally near', () => {
    expect(clusterDetections([at(0, 0.008, 30), at(0, -0.008, 20)], 0, 0).map(c => c.bearing)).toEqual(['E']);
    expect(clusterDetections([at(0, 0.008, 20), at(0, -0.008, 30)], 0, 0).map(c => c.bearing)).toEqual(['W']);
  });

  // Equal intensities are processed in input order, so the reversed list starts on the other side.
  it.each([
    ['two members', [179.995, -179.995], '105.4'],
    ['three members, two on the east side', [179.99, 179.992, -179.995], '104.9'],
    ['three members, two on the west side', [179.995, -179.995, -179.994], '105.4']
  ])('places a cluster over the 180° line on the line: %s', (_name, longitudes, distance) => {
    for (const order of [longitudes, [...longitudes].reverse()]) {
      const clusters = clusterDetections(order.map(lon => at(-17.7, lon, 10)), -17.7, 179);

      expect(clusters).toHaveLength(1);
      const fromLine = 180 - Math.abs(clusters[0].centroid.longitude);
      expect(fromLine).toBeGreaterThanOrEqual(0);
      expect(fromLine).toBeLessThanOrEqual(0.01);
      expect(clusters[0].distanceKm.toFixed(1)).toBe(distance);
      expect(clusters[0].bearing).toBe('E');
    }
  });

  it('gives the true mean longitude over the 180° line', () => {
    const clusters = clusterDetections([179.99, 179.992, -179.995].map(lon => at(-17.7, lon, 10)), -17.7, 179);
    expect(clusters[0].centroid.longitude).toBeCloseTo(179.99567, 5);
  });
});

describe('clusterDetections — satellites', () => {
  const det = (kmNorth: number, frp: number, satellite: string): FIRMSDetection => ({
    latitude: kmNorth / 111.19,
    longitude: 0,
    frp,
    confidence: 'nominal',
    acquiredAt: '2026-08-14T00:00:00.000Z',
    daynight: 'D',
    satellite
  });

  it('lists every satellite once, sorted', () => {
    const input = [det(0.1, 9, 'N20'), det(0.2, 8, 'N21'), det(0.3, 7, 'N20')];
    expect(clusterDetections(input, 0, 0)[0].satellites).toEqual(['N20', 'N21']);
  });

  it('gives the same answer for reversed input', () => {
    const input = [det(0.1, 9, 'N20'), det(0.2, 8, 'N21'), det(0.3, 7, 'N20')];
    expect(clusterDetections([...input].reverse(), 0, 0)[0].satellites).toEqual(['N20', 'N21']);
  });

  it('keeps two clusters with different single codes apart', () => {
    const input = [det(0.1, 9, 'N20'), det(500, 8, 'N21')];
    const out = clusterDetections(input, 0, 0);
    expect(out.map((c) => c.satellites)).toEqual([['N20'], ['N21']]);
  });

  it('drops empty codes', () => {
    const mixed = clusterDetections([det(0.1, 9, ''), det(0.2, 8, 'N21')], 0, 0);
    expect(mixed[0].satellites).toEqual(['N21']);
    expect(clusterDetections([det(0.1, 9, ''), det(0.2, 8, '')], 0, 0)[0].satellites).toEqual([]);
  });
});
