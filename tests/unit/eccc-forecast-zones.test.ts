/**
 * Whether a point lies in no public forecast zone of Environment Canada
 * (src/utils/ecccForecastZones.ts), against the committed table.
 *
 * The points at the 5 km edge were measured against the table on 2026-12-24; the distance stands
 * beside each. They are literals, so a change of the margin turns them red (G160).
 */

import { describe, it, expect } from 'vitest';
import {
  ECCC_FORECAST_ZONES,
  ECCC_FORECAST_ZONES_DATE,
  ECCC_FORECAST_ZONES_VERSION
} from '../../src/data/ecccForecastZones.js';
import { OUTSIDE_FORECAST_ZONES_REASON, isOutsideForecastZones } from '../../src/utils/ecccForecastZones.js';

type Row = [place: string, latitude: number, longitude: number];

const NO_ZONE: Row[] = [
  ['Mary River mine', 71.33, -79.37],
  ['Diavik mine', 64.5, -110.29],
  ['Auyuittuq', 66.9, -65.6],
  ['Virginia Falls, Nahanni', 61.61, -125.74],
  ['Torngat', 59.4, -63.6],
  ['Mould Bay', 76.24, -119.35],
  ['Isachsen', 78.78, -103.53],
  ['Ennadai', 61.13, -100.88],
  ['Ekati', 64.72, -110.61],
  ['Wager Bay', 65.6, -88.5],
  ['the middle of Nunavik', 58.5, -74],
  ['the middle of Hudson Bay', 60, -86]
];

const IN_A_ZONE_OR_SOUTH: Row[] = [
  ['Resolute', 74.7, -94.83],
  ['Grise Fiord', 76.42, -82.9],
  ['Nanisivik', 73.04, -84.55],
  ['Iqaluit', 63.75, -68.52],
  ['Yellowknife', 62.45, -114.37],
  ['Kuujjuaq', 58.1, -68.4],
  ['Schefferville', 54.8, -66.83],
  ['Nain', 56.54, -61.69],
  ['Fort Severn', 56.0, -87.63],
  ['Radisson', 53.79, -77.62],
  ['Churchill', 58.77, -94.17],
  ['Edmonton', 53.54, -113.49],
  ['Vancouver', 49.28, -123.12],
  ['Toronto', 43.65, -79.38],
  ['the Strait of Georgia', 49.2, -123.7],
  ['Lake Ontario', 43.6, -77.5]
];

describe('isOutsideForecastZones', () => {
  it.each(NO_ZONE)('%s: no zone', (_place, latitude, longitude) => {
    expect(isOutsideForecastZones(latitude, longitude)).toBe(true);
  });

  it.each(IN_A_ZONE_OR_SOUTH)('%s: the usual answer', (_place, latitude, longitude) => {
    expect(isOutsideForecastZones(latitude, longitude)).toBe(false);
  });

  it('starts at 50 degrees north', () => {
    // Mid-Pacific, about 620 km from the nearest zone.
    expect(isOutsideForecastZones(49.99, -140)).toBe(false);
    expect(isOutsideForecastZones(50, -140)).toBe(true);
  });

  it.each([
    ['south of Yellowknife', 62.215, -114.37, false], // 3.95 km
    ['south of Yellowknife', 62.195, -114.37, true], // 5.98 km
    ['north of Baker Lake', 64.545, -96.02, false], // 3.89 km
    ['north of Baker Lake', 64.565, -96.02, true], // 6.12 km
    // About 1 m on each side of 5 km, so that a smaller margin shows.
    ['north of Baker Lake', 64.55496604163856, -96.02, false],
    ['north of Baker Lake', 64.55496605962499, -96.02, true],
    ['north of Iqaluit', 63.995, -68.52, false], // 3.89 km
    ['north of Iqaluit', 64.015, -68.52, true], // 6.12 km
    // Due west, so that a margin that forgets how short a degree of longitude is shows here (G269).
    // Geometry only: both points are in Alaska.
    ['west of Beaver Creek', 62, -141.08, false], // 4.18 km
    ['west of Beaver Creek', 62, -141.12, true] // 6.26 km
  ])('the 5 km edge, %s at %f, %f: %s', (_place, latitude, longitude, expected) => {
    expect(isOutsideForecastZones(latitude, longitude)).toBe(expected);
  });

  it('the zone that is one point in the table is still in it', () => {
    // It lies inside its neighbours, so only the table itself shows that it is there.
    expect(ECCC_FORECAST_ZONES.filter(outline => outline.length < 6)).toEqual([[5060, -11970]]);
    expect(isOutsideForecastZones(50.6, -119.7)).toBe(false);
  });

  it('no number, no claim', () => {
    expect(isOutsideForecastZones(Number.NaN, -100)).toBe(false);
  });
});

describe('the table', () => {
  it('has the outlines, points and version of the read', () => {
    expect(ECCC_FORECAST_ZONES).toHaveLength(262);
    expect(ECCC_FORECAST_ZONES.reduce((sum, outline) => sum + outline.length / 2, 0)).toBe(6605);
    expect(ECCC_FORECAST_ZONES.every(outline => outline.length % 2 === 0)).toBe(true);
    expect(ECCC_FORECAST_ZONES_VERSION).toBe('6.15.0');
  });

  it('gives its date to the reason', () => {
    expect(ECCC_FORECAST_ZONES_DATE).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(OUTSIDE_FORECAST_ZONES_REASON).toBe(
      `Environment Canada's public forecast zones (list of ${ECCC_FORECAST_ZONES_DATE}) do not reach this point, so a warning for it may be missing here.`
    );
  });
});
