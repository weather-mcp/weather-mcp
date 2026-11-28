/**
 * Nearby pilot report (PIREP) selection and ordering — pure functions, no I/O.
 *
 * The service fetches a search box; this module keeps the reports that lie
 * inside the radius and the age window, orders them newest first, and shapes
 * each for the handler to render. Fields are read by name, and every field of
 * the third-party row is checked before use (`null` is not 0).
 */

import { calculateDistance, bearingDegrees } from './distance.js';
import { windDirectionFromDegrees } from './units.js';
import { roundBoxOutward } from './tafForecast.js';
import type { BoundingBox } from './geohash.js';
import type { PilotReport } from '../types/aviationWeather.js';

/** Search radius around the point, kilometres (100 nautical miles). */
export const PIREP_RADIUS_KM = 185.2;
/** Oldest report kept, hours. */
export const PIREP_MAX_AGE_HOURS = 3;
/** Most reports listed; the rest are counted. */
export const PIREP_LIST_CAP = 10;
/** Kilometres in one nautical mile. */
export const KM_PER_NAUTICAL_MILE = 1.852;
/** Row count at which the upstream answer may have been truncated. */
export const PIREP_UPSTREAM_ROW_CEILING = 400;

/** Kilometres per degree of latitude, rounded up so the box errs toward containing the circle. */
const KM_PER_DEGREE = 111.2;
/** Floor on cos(latitude) so a box near a pole stays finite. */
const MIN_COS_LATITUDE = 0.1;
const MS_PER_HOUR = 3_600_000;

export interface ListedPirep {
  obsMs: number;
  distanceNm: number;
  /** 16-point compass direction of the report from the requested point. */
  bearing: string;
  /** Hundreds of feet; absent when the report gives none or 0. */
  flightLevel?: number;
  aircraft?: string;
  /** Intensity as reported (`NEG` included), with the type when present. */
  turbulence?: string;
  icing?: string;
  urgent: boolean;
  raw: string;
}

export interface PirepSelection {
  listed: ListedPirep[];
  moreCount: number;
  /** Rows dropped for a missing or non-finite time or coordinate. */
  unusable: number;
  /** True when the row count reached the upstream ceiling, so rows may be missing. */
  atUpstreamCeiling: boolean;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function describeHazard(intensity: unknown, type: unknown): string | undefined {
  const int = nonEmpty(intensity);
  if (int === undefined) return undefined;
  const kind = nonEmpty(type);
  return kind === undefined ? int : `${int} ${kind}`;
}

function parseFlightLevel(value: unknown): number | undefined {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return isFiniteNumber(n) && n > 0 ? n : undefined;
}

/**
 * The search box for the radius: half-height `PIREP_RADIUS_KM / 111.2`
 * degrees, half-width that value over `max(cos(latitude), 0.1)`. Returns one
 * box, or two slices that meet at +-180 when the window crosses the
 * antimeridian, by the rule at `wildfireHandler.ts` (longitude slices), so
 * the service's clamp never cuts the box. Latitude is clamped to +-90.
 * Every edge is rounded outward to 4 decimal places (`roundBoxOutward`).
 */
export function pirepSearchBox(latitude: number, longitude: number): BoundingBox[] {
  const half = PIREP_RADIUS_KM / KM_PER_DEGREE;
  const minLat = Math.max(-90, latitude - half);
  const maxLat = Math.min(90, latitude + half);
  const lonOffset = half / Math.max(Math.cos((latitude * Math.PI) / 180), MIN_COS_LATITUDE);
  const rawWest = longitude - lonOffset;
  const rawEast = longitude + lonOffset;

  if (lonOffset >= 180) {
    return [roundBoxOutward({ minLat, minLon: -180, maxLat, maxLon: 180 })];
  }
  if (rawWest < -180) {
    return [
      roundBoxOutward({ minLat, minLon: rawWest + 360, maxLat, maxLon: 180 }),
      roundBoxOutward({ minLat, minLon: -180, maxLat, maxLon: rawEast })
    ];
  }
  if (rawEast > 180) {
    return [
      roundBoxOutward({ minLat, minLon: rawWest, maxLat, maxLon: 180 }),
      roundBoxOutward({ minLat, minLon: -180, maxLat, maxLon: rawEast - 360 })
    ];
  }
  return [roundBoxOutward({ minLat, minLon: rawWest, maxLat, maxLon: rawEast })];
}

/**
 * Keep reports within the radius and no older than the age window, newest
 * first (equal times keep input order). A future-dated report counts as
 * current. `listed` is the first `PIREP_LIST_CAP`; `moreCount` is the rest.
 */
export function selectPireps(
  rows: PilotReport[],
  latitude: number,
  longitude: number,
  now: Date
): PirepSelection {
  const nowMs = now.getTime();
  const oldestMs = nowMs - PIREP_MAX_AGE_HOURS * MS_PER_HOUR;
  let unusable = 0;
  const kept: ListedPirep[] = [];

  for (const row of rows) {
    const { obsTime, lat, lon } = row;
    if (!isFiniteNumber(obsTime) || !isFiniteNumber(lat) || !isFiniteNumber(lon)) {
      unusable += 1;
      continue;
    }
    const obsMs = obsTime * 1000;
    if (obsMs < oldestMs) continue;
    const distanceKm = calculateDistance(latitude, longitude, lat, lon);
    if (distanceKm > PIREP_RADIUS_KM) continue;

    const flightLevel = parseFlightLevel(row.fltLvl);
    const aircraft = nonEmpty(row.acType);
    const turbulence = describeHazard(row.tbInt1, row.tbType1);
    const icing = describeHazard(row.icgInt1, row.icgType1);

    kept.push({
      obsMs,
      distanceNm: distanceKm / KM_PER_NAUTICAL_MILE,
      bearing: windDirectionFromDegrees(bearingDegrees(latitude, longitude, lat, lon)),
      ...(flightLevel === undefined ? {} : { flightLevel }),
      ...(aircraft === undefined ? {} : { aircraft }),
      ...(turbulence === undefined ? {} : { turbulence }),
      ...(icing === undefined ? {} : { icing }),
      urgent: row.pirepType === 'Urgent PIREP',
      raw: typeof row.rawOb === 'string' ? row.rawOb : ''
    });
  }

  kept.sort((a, b) => b.obsMs - a.obsMs);

  return {
    listed: kept.slice(0, PIREP_LIST_CAP),
    moreCount: Math.max(0, kept.length - PIREP_LIST_CAP),
    unusable,
    atUpstreamCeiling: rows.length >= PIREP_UPSTREAM_ROW_CEILING
  };
}
