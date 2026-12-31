/**
 * METAR station selection and field parsing — pure functions, no I/O.
 *
 * The aviationweather.gov bbox endpoint returns every station in the box with
 * no distance field and no useful sort order (the first five latitudes of a
 * 242-station response were 42.4, 42.21, 41.88, 44.38, 40.63). Choosing which
 * station answers "what is the weather here" is therefore entirely
 * client-side, and it is the design-sensitive part of the feature: a METAR is
 * a real measurement *at an airport*, which may be far from the caller's
 * point, and observations age.
 *
 * This module mirrors how `pickChannelCell` isolates the rivers heuristic —
 * all the judgement lives here, unit-tested without HTTP. Fetching, including
 * the bbox tier widening, is the caller's job; `SEARCH_TIERS` below is the
 * ladder it should walk.
 *
 * See docs/metar-plan.md D3 (station selection) and D4 (parsing helpers).
 */

import { calculateDistance, bearingDegrees } from './distance.js';
import { hasText } from './noaaForecastPeriod.js';
import { windDirectionFromDegrees } from './units.js';
import type { MetarObservation } from '../types/aviationWeather.js';

/**
 * Search radii, in degrees of great-circle arc, tried in order until one yields a
 * usable station. Widening exists because global coverage is thin — 0.5°
 * boxes over Nairobi, Mumbai, Amazonia, and Patagonia each returned only one
 * or two stations, while the same box over the US returned hundreds.
 *
 * A degree of longitude shrinks with latitude, so a box of the same number of
 * degrees on both axes is too narrow away from the equator: at 79° N, 5° is
 * 106 km. The boxes come from `sphericalCapBoxes` (`tafForecast.ts`), which
 * hold the whole circle at any latitude and over the date line.
 *
 * The ladder is exported so the handler iterates it rather than hardcoding
 * degrees; the picker itself is pure and simply scores whatever it is given.
 */
export const SEARCH_TIERS = [0.5, 2.0, 5.0] as const;

/** Observations at or below this age are preferred outright. */
export const FRESH_MAX_AGE_MINUTES = 90;

/**
 * Observations older than `FRESH_MAX_AGE_MINUTES` but within this bound are
 * accepted with a `stale` flag; anything older is not a station at all.
 */
export const STALE_MAX_AGE_MINUTES = 6 * 60;

/** At or below this distance the station renders without comment. */
export const NEAR_MAX_KM = 100;

/** Beyond this distance there is no usable station, however fresh it is. */
export const FAR_MAX_KM = 250;

/**
 * A chosen station, with everything the formatter needs to let a reader judge
 * how much the number is worth.
 */
export interface StationPick {
  /** The winning observation, passed through unchanged. */
  observation: MetarObservation;
  /** Great-circle distance from the requested point, in kilometres. */
  distanceKm: number;
  /** 16-point compass direction of the station from the requested point. */
  bearing: string;
  /** Observation age in whole minutes at `now`. */
  ageMinutes: number;
  /** True when the observation is older than 90 minutes (but within 6 hours). */
  stale: boolean;
  /** True when the station is 100-250 km away and warrants a distance caveat. */
  far: boolean;
  /** True when this stale report is not the newest one near by (for a far station: in reach). */
  newerNearby?: true;
  /** True when a nearer station was seen whose last report is older than this one's group allows. */
  nearerOlder?: true;
  /** Radius in degrees of the search tier that produced this station, when the caller supplied it. */
  tierDegrees?: number;
}

/**
 * Age of an observation in whole minutes.
 *
 * `obsTime` is epoch **seconds** — not milliseconds, and not one of the two
 * ISO strings that sit beside it in the same object. Getting this wrong
 * yields an age off by a factor of a thousand, which is the single easiest
 * bug in this feature.
 */
function ageInMinutes(observation: MetarObservation, now: Date): number {
  return (now.getTime() - observation.obsTime * 1000) / 60000;
}

/**
 * One row of a METAR answer, or `null` when it lacks what the choice and the text need: the station, its place, the
 * time and the raw report. A missing name is the station's identifier, and clouds that are no list are not given.
 * The numbers stay as they came: each is tested where it is printed. The only reader of a row of the search.
 */
export function readMetarRow(value: unknown): MetarObservation | null {
  const row = (value ?? {}) as Partial<MetarObservation>;
  // 8.64e12 seconds: the last instant that a Date can hold.
  const inRange = (n: unknown, limit: number): boolean => typeof n === 'number' && Math.abs(n) <= limit;
  if (!hasText(row.icaoId) || !hasText(row.rawOb) || !inRange(row.lat, 90) || !inRange(row.lon, 180) || !inRange(row.obsTime, 8.64e12)) {
    return null;
  }
  return {
    ...(row as MetarObservation),
    name: hasText(row.name) ? row.name : row.icaoId,
    clouds: Array.isArray(row.clouds) ? row.clouds : undefined,
    fltCat: hasText(row.fltCat) ? row.fltCat : undefined
  };
}

/**
 * Choose the station that best answers "what is the weather at this point", from every report seen so far.
 *
 * Only reports at most 6 hours old from at most `FAR_MAX_KM` away count. Of those, the nearest one from the first of
 * these groups that is not empty:
 *
 * 1. fresh (at most 90 minutes: METARs are issued hourly near :53, plus reporting lag) and at most `NEAR_MAX_KM` away
 * 2. stale and at most `NEAR_MAX_KM` away
 * 3. fresh and further away
 * 4. stale and further away
 *
 * So a fresh report replaces an older one from a nearer station only near by, and a fresher but farther station does
 * not beat a nearer fresh one. Ties in distance resolve to the first station in input order. A future-dated report
 * (clock skew) counts as current. The input must hold only rows from `readMetarRow`.
 *
 * @param tierDegrees - Radius of the widest search tier asked for so far, recorded on the result
 * @returns The chosen station, or null when none qualifies
 */
export function pickNearestStation(
  stations: MetarObservation[],
  latitude: number,
  longitude: number,
  now: Date = new Date(),
  tierDegrees?: number
): StationPick | null {
  const all = stations.map(observation => ({
    observation,
    ageMinutes: ageInMinutes(observation, now),
    distanceKm: calculateDistance(latitude, longitude, observation.lat, observation.lon)
  }));
  const group = ({ ageMinutes, distanceKm }: { ageMinutes: number; distanceKm: number }): number =>
    (distanceKm > NEAR_MAX_KM ? 2 : 0) + (ageMinutes > FRESH_MAX_AGE_MINUTES ? 1 : 0);

  let best: (typeof all)[number] | undefined;
  const eligible = all.filter(c => c.ageMinutes <= STALE_MAX_AGE_MINUTES && c.distanceKm <= FAR_MAX_KM);
  for (const candidate of eligible) {
    const order = best ? group(candidate) - group(best) || candidate.distanceKm - best.distanceKm : -1;
    if (order < 0) best = candidate;
  }
  if (!best) return null;

  const chosen = best;
  const stale = chosen.ageMinutes > FRESH_MAX_AGE_MINUTES;
  const far = chosen.distanceKm > NEAR_MAX_KM;
  const newerNearby = stale && eligible.some(c => (far || c.distanceKm <= NEAR_MAX_KM) && c.ageMinutes < chosen.ageMinutes);
  const nearerOlder = all.some(c => c.distanceKm < chosen.distanceKm);
  return {
    observation: chosen.observation,
    distanceKm: chosen.distanceKm,
    bearing: windDirectionFromDegrees(
      bearingDegrees(latitude, longitude, chosen.observation.lat, chosen.observation.lon)
    ),
    ageMinutes: Math.max(0, Math.round(chosen.ageMinutes)),
    stale,
    far,
    ...(newerNearby ? { newerNearby } : {}),
    ...(nearerOlder ? { nearerOlder } : {}),
    ...(tierDegrees === undefined ? {} : { tierDegrees })
  };
}

/**
 * The nearest station within `FAR_MAX_KM` whose last report is too old for an answer. For the text of an answer with no
 * station, so that a place with a silent airport does not read as one with none. Its values are never shown.
 */
export function pickSilentStation(
  stations: MetarObservation[],
  latitude: number,
  longitude: number,
  now: Date
): { observation: MetarObservation; distanceKm: number; ageMinutes: number } | null {
  const silent = stations
    .map(observation => ({
      observation,
      ageMinutes: ageInMinutes(observation, now),
      distanceKm: calculateDistance(latitude, longitude, observation.lat, observation.lon)
    }))
    .filter(({ ageMinutes, distanceKm }) => ageMinutes > STALE_MAX_AGE_MINUTES && distanceKm <= FAR_MAX_KM);
  return silent.sort((a, b) => a.distanceKm - b.distanceKm)[0] ?? null;
}

/**
 * Whether a wider search can still change the choice or what the answer says of it, when every place within
 * `coveredKm` has been asked for. A fresh station near by is enough: the answer makes no claim about others. A stale
 * one near by needs all of `NEAR_MAX_KM`, and one further away, which the answer calls the nearest, all up to itself.
 */
export function isSearchDone(pick: StationPick, coveredKm: number): boolean {
  if (pick.far) return pick.distanceKm <= coveredKm;
  return !pick.stale || coveredKm >= NEAR_MAX_KM;
}

/** Visibility in statute miles, with the `"10+"` qualifier preserved rather than flattened to a bare 10. */
export interface ParsedVisibility {
  miles: number;
  qualifier?: 'plus';
}

/**
 * Parse the `visib` field, which is genuinely polymorphic: a plain number at
 * some stations, but a string at most — `"10+"` is the majority case, and
 * fractions like `"1/2"` and `"1 1/2"` appear in low visibility.
 *
 * The `"+"` matters. Reporting `"10+"` as `10` states a measurement the
 * station did not make: 10+ means "at least 10", which is the difference
 * between a ceiling and a floor.
 *
 * @returns The parsed value, or undefined when the field is absent or unparseable
 */
export function parseVisibilityMiles(v: number | string | undefined): ParsedVisibility | undefined {
  if (typeof v === 'number') {
    return Number.isFinite(v) ? { miles: v } : undefined;
  }
  if (typeof v !== 'string') {
    return undefined;
  }

  const trimmed = v.trim();
  if (trimmed.length === 0) {
    return undefined;
  }

  const qualifier = trimmed.endsWith('+') ? ('plus' as const) : undefined;
  const body = (qualifier ? trimmed.slice(0, -1) : trimmed).trim();

  // "1 1/2" — a whole part and a fraction.
  const mixed = body.match(/^(\d+)\s+(\d+)\/(\d+)$/);
  if (mixed) {
    const denominator = Number(mixed[3]);
    if (denominator === 0) return undefined;
    const miles = Number(mixed[1]) + Number(mixed[2]) / denominator;
    return qualifier ? { miles, qualifier } : { miles };
  }

  // "1/2" — a bare fraction.
  const fraction = body.match(/^(\d+)\/(\d+)$/);
  if (fraction) {
    const denominator = Number(fraction[2]);
    if (denominator === 0) return undefined;
    const miles = Number(fraction[1]) / denominator;
    return qualifier ? { miles, qualifier } : { miles };
  }

  // "10", "0.5" — a plain number, possibly with the qualifier stripped above.
  if (/^\d*\.?\d+$/.test(body)) {
    const miles = Number(body);
    if (!Number.isFinite(miles)) return undefined;
    return qualifier ? { miles, qualifier } : { miles };
  }

  return undefined;
}

/**
 * Parse the `wdir` field, which is degrees at most stations and the literal
 * `"VRB"` when the wind is variable.
 *
 * Returning `'variable'` rather than a number keeps the formatter from
 * printing a bogus compass point for a wind that has no direction.
 *
 * @returns Degrees, the string 'variable', or undefined when absent or unparseable
 */
export function parseWindDirection(v: number | string | undefined): number | 'variable' | undefined {
  if (typeof v === 'number') {
    return Number.isFinite(v) ? v : undefined;
  }
  if (typeof v !== 'string') {
    return undefined;
  }

  const trimmed = v.trim();
  if (trimmed.toUpperCase() === 'VRB') {
    return 'variable';
  }
  if (/^\d*\.?\d+$/.test(trimmed)) {
    const degrees = Number(trimmed);
    return Number.isFinite(degrees) ? degrees : undefined;
  }

  return undefined;
}
