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
import { KM_PER_ARC_DEGREE, sphericalCapBoxes } from './tafForecast.js';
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
/**
 * How far ahead of now a report's time may be and still count as current, ms. A report beyond it
 * is unusable: it cannot be from "the last 3 hours". The tolerance absorbs clock skew between the
 * reporting chain and this host; the precedent is the strike buffer's `STRIKE_FUTURE_SKEW_MS`
 * (review claude-MINOR-2 / codex-BLOCKER-2).
 */
export const PIREP_FUTURE_SKEW_MS = 5 * 60 * 1000;
/** Row count at which the upstream answer may have been truncated. */
export const PIREP_UPSTREAM_ROW_CEILING = 400;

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
  /**
   * Rows dropped for a missing or non-finite time or coordinate, or, within the radius, a time
   * more than `PIREP_FUTURE_SKEW_MS` ahead of now.
   */
  unusable: number;
  /** True when the row count reached the upstream ceiling, so rows may be missing. */
  atUpstreamCeiling: boolean;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** A single-line field with every whitespace run collapsed to one space (review claude-MINOR-3). */
function nonEmpty(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.replace(/\s+/g, ' ').trim();
  return text.length > 0 ? text : undefined;
}

function describeHazard(intensity: unknown, type: unknown): string | undefined {
  const int = nonEmpty(intensity);
  if (int === undefined) return undefined;
  const kind = nonEmpty(type);
  return kind === undefined ? int : `${int} ${kind}`;
}

/**
 * The report's hazard from its two values: `LGT CHOP and MOD CHOP`. A second value that repeats the first or is a
 * negative (`NEG` at other heights, `NEGclr`) adds no hazard and is left to the raw report.
 */
function describeBoth(int1: unknown, type1: unknown, int2: unknown, type2: unknown): string | undefined {
  const first = describeHazard(int1, type1);
  const second = describeHazard(int2, type2);
  if (second === undefined || second === first || second.startsWith('NEG')) return first;
  return first === undefined ? second : `${first} and ${second}`;
}

function parseFlightLevel(value: unknown): number | undefined {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return isFiniteNumber(n) && n > 0 ? n : undefined;
}

/**
 * The search box for the radius: the spherical cap of `PIREP_RADIUS_KM`
 * (`sphericalCapBoxes`), so the box holds every point of the 100 nm circle
 * at any latitude, poles included. One box, or two slices that meet at +-180
 * near the antimeridian; every edge rounded outward to 4 decimal places.
 */
export function pirepSearchBox(latitude: number, longitude: number): BoundingBox[] {
  return sphericalCapBoxes(latitude, longitude, PIREP_RADIUS_KM / KM_PER_ARC_DEGREE);
}

/**
 * Keep reports within the radius and no older than the age window, newest
 * first (equal times keep input order). A report within the radius dated
 * more than `PIREP_FUTURE_SKEW_MS` ahead of now is counted as unusable, not
 * listed. `listed` is the first `PIREP_LIST_CAP`; `moreCount` is the rest.
 */
export function selectPireps(
  rows: PilotReport[],
  latitude: number,
  longitude: number,
  now: Date
): PirepSelection {
  const nowMs = now.getTime();
  const oldestMs = nowMs - PIREP_MAX_AGE_HOURS * MS_PER_HOUR;
  const newestMs = nowMs + PIREP_FUTURE_SKEW_MS;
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
    if (obsMs > newestMs) {
      unusable += 1;
      continue;
    }

    const flightLevel = parseFlightLevel(row.fltLvl);
    const aircraft = nonEmpty(row.acType);
    const turbulence = describeBoth(row.tbInt1, row.tbType1, row.tbInt2, row.tbType2);
    const icing = describeBoth(row.icgInt1, row.icgType1, row.icgInt2, row.icgType2);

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
