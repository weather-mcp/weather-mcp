/**
 * The satellite pick (`satelliteFor`) and the frame URL it drives
 * (`GibsService.getSatelliteImagery`), src/services/gibs.ts.
 *
 * The rule is nearest sub-satellite longitude (GOES-East -75.2, GOES-West
 * -137.2, Himawari-9 140.7), a seam going to the earlier entry. The seams are
 * literals because the distance formula does not tie exactly on them in
 * floating point (codex-R2): at 32.75 it gives GOES-East 107.95000000000005
 * and Himawari-9 107.94999999999999. These tests pin the winner on each seam,
 * hold each literal to its midpoint, and hold the pick to the distance formula
 * everywhere off the seams.
 */

import { describe, it, expect } from 'vitest';
import {
  GibsService,
  SATELLITE_LAYERS,
  SATELLITE_SEAMS,
  SATELLITE_SUB_LONGITUDES,
  satelliteFor,
  type GibsSatellite,
} from '../../src/services/gibs.js';

const ORDER: readonly GibsSatellite[] = ['GOES-East', 'GOES-West', 'Himawari-9'];

/** Angular longitude distance in degrees, 0-180. */
function distance(longitude: number, sub: number): number {
  return Math.abs((((longitude - sub) % 360) + 540) % 360 - 180);
}

/** The nearest-sub-point rule computed directly (strictly smaller wins). */
function nearestByFormula(longitude: number): GibsSatellite {
  let best = ORDER[0];
  for (const sat of ORDER.slice(1)) {
    if (distance(longitude, SATELLITE_SUB_LONGITUDES[sat]) < distance(longitude, SATELLITE_SUB_LONGITUDES[best])) {
      best = sat;
    }
  }
  return best;
}

describe('satelliteFor — sub-points and seams', () => {
  it('declares the sub-points in tie-break order', () => {
    expect(Object.keys(SATELLITE_SUB_LONGITUDES)).toEqual(ORDER);
    expect(SATELLITE_SUB_LONGITUDES).toEqual({ 'GOES-East': -75.2, 'GOES-West': -137.2, 'Himawari-9': 140.7 });
  });

  it('picks each satellite at its own sub-point', () => {
    expect(satelliteFor(-75.2)).toBe('GOES-East');
    expect(satelliteFor(-137.2)).toBe('GOES-West');
    expect(satelliteFor(140.7)).toBe('Himawari-9');
  });

  it('holds each seam literal to the midpoint of its two sub-points', () => {
    const e = SATELLITE_SUB_LONGITUDES['GOES-East'];
    const w = SATELLITE_SUB_LONGITUDES['GOES-West'];
    const h = SATELLITE_SUB_LONGITUDES['Himawari-9'];
    expect(SATELLITE_SEAMS.goesEastWest).toBeCloseTo((e + w) / 2, 9);
    expect(SATELLITE_SEAMS.goesWestHimawari).toBeCloseTo((w + h - 360) / 2, 9);
    expect(SATELLITE_SEAMS.goesEastHimawari).toBeCloseTo((e + h) / 2, 9);
    expect(SATELLITE_SEAMS).toEqual({ goesEastWest: -106.2, goesWestHimawari: -178.25, goesEastHimawari: 32.75 });
  });

  it('is equidistant on each seam (to 1e-9), so the seam is a tie the table order breaks', () => {
    const d = (lon: number, sat: GibsSatellite): number => distance(lon, SATELLITE_SUB_LONGITUDES[sat]);
    expect(Math.abs(d(-106.2, 'GOES-East') - d(-106.2, 'GOES-West'))).toBeLessThan(1e-9);
    expect(Math.abs(d(-178.25, 'GOES-West') - d(-178.25, 'Himawari-9'))).toBeLessThan(1e-9);
    expect(Math.abs(d(32.75, 'GOES-East') - d(32.75, 'Himawari-9'))).toBeLessThan(1e-9);
  });

  it('gives each exact seam to the earlier entry (explicit, not the floating-point formula)', () => {
    expect(satelliteFor(-106.2)).toBe('GOES-East');
    expect(satelliteFor(-178.25)).toBe('GOES-West');
    expect(satelliteFor(32.75)).toBe('GOES-East');
    // The reason the seams are literals: the raw formula hands 32.75 to Himawari-9.
    expect(nearestByFormula(32.75)).toBe('Himawari-9');
  });

  it('flips just past each seam (1e-9 degrees)', () => {
    expect(satelliteFor(-106.2 + 1e-9)).toBe('GOES-East');
    expect(satelliteFor(-106.2 - 1e-9)).toBe('GOES-West');
    expect(satelliteFor(-178.25 + 1e-9)).toBe('GOES-West');
    expect(satelliteFor(-178.25 - 1e-9)).toBe('Himawari-9');
    expect(satelliteFor(32.75 - 1e-9)).toBe('GOES-East');
    expect(satelliteFor(32.75 + 1e-9)).toBe('Himawari-9');
  });

  it('picks the expected satellite one degree either side of each seam', () => {
    expect(satelliteFor(-105.2)).toBe('GOES-East');
    expect(satelliteFor(-107.2)).toBe('GOES-West');
    expect(satelliteFor(-177.25)).toBe('GOES-West');
    expect(satelliteFor(-179.25)).toBe('Himawari-9');
    expect(satelliteFor(31.75)).toBe('GOES-East');
    expect(satelliteFor(33.75)).toBe('Himawari-9');
  });

  it('picks Himawari-9 on both spellings of 180 and either side of the antimeridian (G205)', () => {
    expect(satelliteFor(180)).toBe('Himawari-9');
    expect(satelliteFor(-180)).toBe('Himawari-9');
    expect(satelliteFor(179)).toBe('Himawari-9');
    expect(satelliteFor(-179)).toBe('Himawari-9');
  });

  it('agrees with the nearest-sub-point formula at every 0.01 degree off the seams', () => {
    const seams = Object.values(SATELLITE_SEAMS);
    let checked = 0;
    for (let i = -18000; i <= 18000; i++) {
      const lon = i / 100;
      if (seams.some(s => Math.abs(lon - s) < 1e-6)) continue;
      if (satelliteFor(lon) !== nearestByFormula(lon)) {
        throw new Error(`satelliteFor(${lon}) = ${satelliteFor(lon)}, formula = ${nearestByFormula(lon)}`);
      }
      checked++;
    }
    expect(checked).toBe(36001 - 3);
  });
});

describe('satelliteFor — named places', () => {
  const cases: Array<[string, number, GibsSatellite]> = [
    ['Tokyo', 139.69, 'Himawari-9'],
    ['Sydney', 151.21, 'Himawari-9'],
    ['Manila', 120.98, 'Himawari-9'],
    ['Jakarta', 106.85, 'Himawari-9'],
    ['Delhi', 77.21, 'Himawari-9'],
    ['Honolulu', -157.86, 'GOES-West'],
    ['Anchorage', -149.9, 'GOES-West'],
    ['Phoenix', -112.07, 'GOES-West'],
    ['Denver', -104.99, 'GOES-East'],
    ['London', -0.13, 'GOES-East'],
  ];
  for (const [name, lon, sat] of cases) {
    it(`${name} (${lon}) → ${sat}`, () => {
      expect(satelliteFor(lon)).toBe(sat);
    });
  }
});

/**
 * G53: the pick now decides which disk a rendered coverage claim rests on. Each
 * extreme of every region the copy names goes to a satellite whose sub-point is
 * within 70 degrees of longitude, so no named region is handed to a far disk.
 * Whether a pixel is actually on the disk is decided later by the alpha test.
 */
describe('satelliteFor — extremes of the named regions (G53)', () => {
  const extremes: Array<[string, number, GibsSatellite]> = [
    // The Americas
    ['Cape Prince of Wales, Alaska (west of the mainland)', -168.09, 'GOES-West'],
    ['Attu Island, Aleutians (west, across 180)', 172.9, 'Himawari-9'],
    ['Ponta do Seixas, Brazil (east)', -34.79, 'GOES-East'],
    ['Cape Race, Newfoundland', -53.07, 'GOES-East'],
    ['Cape Horn (south)', -67.27, 'GOES-East'],
    // The eastern Pacific
    ['Galápagos', -90.97, 'GOES-East'],
    ['Clipperton Island', -109.22, 'GOES-West'],
    ['Pitcairn', -130.1, 'GOES-West'],
    // East Asia
    ['Kashgar, China (west)', 75.99, 'Himawari-9'],
    ['Minamitorishima, Japan (east)', 153.98, 'Himawari-9'],
    ['Chukotka, Russia (Cape Dezhnev)', -169.65, 'GOES-West'],
    // Australia
    ['Steep Point (west)', 113.15, 'Himawari-9'],
    ['Cape Byron (east)', 153.64, 'Himawari-9'],
    // The western Pacific
    ['Guam', 144.79, 'Himawari-9'],
    ['Fiji (Suva)', 178.44, 'Himawari-9'],
    ['Taveuni, Fiji (across 180)', -179.97, 'Himawari-9'],
    ['Tonga (Nukuʻalofa)', -175.2, 'GOES-West'],
    ['Samoa (Apia)', -171.77, 'GOES-West'],
  ];
  for (const [name, lon, sat] of extremes) {
    it(`${name} (${lon}) → ${sat}, within 70 degrees of its sub-point`, () => {
      expect(satelliteFor(lon)).toBe(sat);
      expect(distance(lon, SATELLITE_SUB_LONGITUDES[sat])).toBeLessThan(70);
    });
  }
});

describe('GibsService.getSatelliteImagery — frame URL', () => {
  const service = new GibsService();
  const BASE = 'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best';

  it('builds a Himawari-9 frame on Level6 at zoom 5 with the infrared description', () => {
    const [frame] = service.getSatelliteImagery(35.6762, 139.6503); // Tokyo
    expect(frame.url).toBe(
      `${BASE}/Himawari_AHI_Band13_Clean_Infrared/default/GoogleMapsCompatible_Level6/5/12/28.png`
    );
    expect(frame.description).toBe('Himawari-9 clean infrared (Band 13) satellite (latest)');
  });

  it('clamps a Himawari frame zoom to 6, its matrix set maximum', () => {
    const url = service.buildTileUrl(SATELLITE_LAYERS['Himawari-9'], 35.6762, 139.6503, 7);
    expect(url).toMatch(/\/GoogleMapsCompatible_Level6\/6\/\d+\/\d+\.png$/);
  });

  // Literals computed on `main` @ 70c0ac5e's formula (Level7, zoom 5) before the pick changed;
  // a GOES frame at a point whose satellite did not change must not move.
  const goes: Array<[string, number, number, string, string]> = [
    ['New York', 40.7128, -74.006, 'GOES-East', `${BASE}/GOES-East_ABI_GeoColor/default/GoogleMapsCompatible_Level7/5/12/9.png`],
    ['Denver', 39.7392, -104.9903, 'GOES-East', `${BASE}/GOES-East_ABI_GeoColor/default/GoogleMapsCompatible_Level7/5/12/6.png`],
    ['Miami', 25.7617, -80.1918, 'GOES-East', `${BASE}/GOES-East_ABI_GeoColor/default/GoogleMapsCompatible_Level7/5/13/8.png`],
    ['Seattle', 47.6062, -122.3321, 'GOES-West', `${BASE}/GOES-West_ABI_GeoColor/default/GoogleMapsCompatible_Level7/5/11/5.png`],
    ['Honolulu', 21.3069, -157.8583, 'GOES-West', `${BASE}/GOES-West_ABI_GeoColor/default/GoogleMapsCompatible_Level7/5/14/1.png`],
    ['London', 51.5074, -0.1278, 'GOES-East', `${BASE}/GOES-East_ABI_GeoColor/default/GoogleMapsCompatible_Level7/5/10/15.png`],
  ];
  for (const [name, lat, lon, sat, expected] of goes) {
    it(`keeps the ${name} GOES frame URL and description unchanged`, () => {
      const [frame] = service.getSatelliteImagery(lat, lon);
      expect(frame.url).toBe(expected);
      expect(frame.description).toBe(`${sat} GeoColor satellite (latest)`);
    });
  }
});
