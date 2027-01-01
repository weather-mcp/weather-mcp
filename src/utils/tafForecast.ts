/**
 * TAF airport selection and forecast-group decoding — pure functions, no I/O.
 *
 * A TAF is issued for an airport, not for a point, so the caller's job is to
 * pick the nearest airport that has a current forecast and say how far away
 * it is. Fetching, including the tier widening over `SEARCH_TIERS`, is the
 * handler's job; this module only scores what it is given.
 *
 * Groups are decoded by field name from `fcsts[]`, never from `rawTAF`. The one exception is the weather (`weatherOfGroups`).
 * The three-layer split holds: the service fetches, this module computes, the
 * handler renders. Constants come from `metarStation.ts` and are not copied.
 */

import { calculateDistance, bearingDegrees } from './distance.js';
import { windDirectionFromDegrees } from './units.js';
import {
  FAR_MAX_KM,
  NEAR_MAX_KM,
  SEARCH_TIERS,
  parseVisibilityMiles,
  parseWindDirection,
  type ParsedVisibility
} from './metarStation.js';
import type { BoundingBox } from './geohash.js';
import type { TafForecast, TafForecastGroup } from '../types/aviationWeather.js';

/** Most forecast groups decoded for one TAF (measured maximum 11). */
export const MAX_TAF_GROUPS = 40;

/** Earth radius, km: the sphere `calculateDistance` uses. */
export const EARTH_RADIUS_KM = 6371;

/** Kilometres per degree of great-circle arc on that sphere (about 111.195). */
export const KM_PER_ARC_DEGREE = (Math.PI * EARTH_RADIUS_KM) / 180;

export interface TafPick {
  taf: TafForecast;
  distanceKm: number;
  /** 16-point compass direction of the airport from the requested point. */
  bearing: string;
  /** True when the airport is 100-250 km away and warrants a distance caveat. */
  far: boolean;
  /** Half-height in degrees of the search tier that produced this airport, when supplied. */
  tierDegrees?: number;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * Choose the nearest airport that has a current TAF.
 *
 * A candidate needs finite coordinates, a non-empty `rawTAF`, and a
 * `validTimeTo` (epoch seconds) later than `now`. Nearest wins; a tie keeps
 * input order. Beyond `FAR_MAX_KM` there is no pick.
 *
 * With `tierDegrees`, a pick counts at that tier only when it lies within
 * `tierDegrees * KM_PER_ARC_DEGREE` km, the circle the tier's spherical-cap
 * box (`sphericalCapBoxes`) is sure to contain. Otherwise the result is
 * `null` and the caller widens. The last
 * tier accepts up to `FAR_MAX_KM`. So a corner airport never beats a nearer
 * one just outside an edge.
 */
export function pickNearestTaf(
  tafs: TafForecast[],
  latitude: number,
  longitude: number,
  now: Date,
  tierDegrees?: number
): TafPick | null {
  const nowMs = now.getTime();
  let best: { taf: TafForecast; distanceKm: number; lat: number; lon: number } | undefined;

  for (const taf of tafs) {
    const { lat, lon } = taf;
    if (!isFiniteNumber(lat) || !isFiniteNumber(lon)) continue;
    if (typeof taf.rawTAF !== 'string' || taf.rawTAF.length === 0) continue;
    if (!isFiniteNumber(taf.validTimeTo) || taf.validTimeTo * 1000 <= nowMs) continue;
    const distanceKm = calculateDistance(latitude, longitude, lat, lon);
    if (best === undefined || distanceKm < best.distanceKm) {
      best = { taf, distanceKm, lat, lon };
    }
  }

  if (best === undefined || best.distanceKm > FAR_MAX_KM) {
    return null;
  }

  if (tierDegrees !== undefined) {
    const lastTier = SEARCH_TIERS[SEARCH_TIERS.length - 1];
    if (tierDegrees < lastTier && best.distanceKm > tierDegrees * KM_PER_ARC_DEGREE) {
      return null;
    }
  }

  return {
    taf: best.taf,
    distanceKm: best.distanceKm,
    bearing: windDirectionFromDegrees(bearingDegrees(latitude, longitude, best.lat, best.lon)),
    far: best.distanceKm > NEAR_MAX_KM,
    ...(tierDegrees === undefined ? {} : { tierDegrees })
  };
}

/** Decimal places kept on a search-box edge. The AWC answers HTTP 400 to a `bbox` value with more than 6. */
export const BOX_EDGE_DECIMALS = 4;

/** The largest multiple of `1 / scale` not above `value` (never rounds a minimum inward). */
function floorEdge(value: number, scale: number): number {
  const scaled = Math.floor(value * scale);
  const edge = scaled / scale;
  return edge > value ? (scaled - 1) / scale : edge;
}

/** The smallest multiple of `1 / scale` not below `value` (never rounds a maximum inward). */
function ceilEdge(value: number, scale: number): number {
  const scaled = Math.ceil(value * scale);
  const edge = scaled / scale;
  return edge < value ? (scaled + 1) / scale : edge;
}

/**
 * Round a search box outward to `decimals` places (`BOX_EDGE_DECIMALS` when
 * not given): the minima down, the maxima up, so the rounded box always
 * contains the unrounded one. Edges are clamped to +-90 latitude and +-180
 * longitude. Used by `sphericalCapBoxes`,
 * `AviationWeatherService.getMetarsInBoundingBox` and, at 2 places,
 * `FIRMSService.getDetectionsByBbox` and `NOAAService.getNWPSGaugesInBoundingBox`.
 */
export function roundBoxOutward(box: BoundingBox, decimals: number = BOX_EDGE_DECIMALS): BoundingBox {
  const scale = 10 ** decimals;
  return {
    minLat: Math.max(-90, floorEdge(box.minLat, scale)),
    minLon: Math.max(-180, floorEdge(box.minLon, scale)),
    maxLat: Math.min(90, ceilEdge(box.maxLat, scale)),
    maxLon: Math.min(180, ceilEdge(box.maxLon, scale))
  };
}

/**
 * The boxes that contain every point within `arcDegrees` of great-circle arc
 * of the point (a spherical cap). Half-height is `arcDegrees`; half-width is
 * `asin(sin(arcDegrees) / cos(latitude))`, the cap's widest longitude. When
 * the cap reaches or passes a pole (`|latitude| + arcDegrees >= 90`), or the
 * asin argument reaches 1, the box spans every longitude and runs to that
 * pole. There is no cosine floor: a floor narrows the box near a pole.
 *
 * Returns one box, or two slices that meet at +-180 when the window crosses
 * the antimeridian, so the service's clamp never cuts the box. Latitude is
 * clamped to +-90. Every edge is rounded outward to 4 decimal places
 * (`roundBoxOutward`). Shared by every search that asks for a box and then
 * filters by distance: a rendered "none within" claim rests on this box
 * holding the whole circle (G53).
 */
export function sphericalCapBoxes(latitude: number, longitude: number, arcDegrees: number): BoundingBox[] {
  const minLat = Math.max(-90, latitude - arcDegrees);
  const maxLat = Math.min(90, latitude + arcDegrees);
  const toRadians = Math.PI / 180;
  const asinArgument = Math.sin(arcDegrees * toRadians) / Math.cos(latitude * toRadians);

  if (Math.abs(latitude) + arcDegrees >= 90 || asinArgument >= 1) {
    return [roundBoxOutward({ minLat, minLon: -180, maxLat, maxLon: 180 })];
  }

  const lonOffset = Math.asin(asinArgument) / toRadians;
  const rawWest = longitude - lonOffset;
  const rawEast = longitude + lonOffset;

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
 * The search box for one tier: the spherical cap of `tierDegrees` of arc
 * (`tierDegrees * KM_PER_ARC_DEGREE` km), so each tier contains the circle
 * its acceptance in `pickNearestTaf` promises, and the widest tier contains
 * the 250 km circle at any latitude, poles included (G53). See
 * `sphericalCapBoxes` for the shape, the antimeridian slices and rounding.
 */
export function tafSearchBox(latitude: number, longitude: number, tierDegrees: number): BoundingBox[] {
  return sphericalCapBoxes(latitude, longitude, tierDegrees);
}

/** One decoded forecast group. Optional fields are absent when the group does not state them. */
export interface TafGroup {
  fromMs: number;
  toMs: number;
  /** `initial` for a null change; `FM`, `TEMPO`, `BECMG`, `PROB`; any other string verbatim. */
  change: string;
  probability?: number;
  /** BECMG transition end, ms. */
  becomingMs?: number;
  windDirection?: number | 'variable';
  /** Knots. 0 is calm, a reading. */
  windSpeedKt?: number;
  gustKt?: number;
  visibility?: ParsedVisibility;
  /** Feet AGL: lowest BKN/OVC/OVX base, or a vertical visibility. */
  ceilingFt?: number;
  /** What set `ceilingFt`: the layer's cover, or `VV` for a vertical visibility. Present exactly when `ceilingFt` is. */
  ceilingCover?: 'BKN' | 'OVC' | 'OVX' | 'VV';
  /**
   * A BKN/OVC/OVX layer has no height, and no vertical visibility stands for it: the ceiling can be lower than
   * `ceilingFt`, or its height is not known at all when that is absent.
   */
  hasLayerWithoutHeight?: true;
  /** True when the group carries a `clouds` array; false means the clouds were not stated. */
  cloudsStated: boolean;
  weather?: string;
  /** Low-level wind shear: the wind at `heightFt`. */
  windShear?: { heightFt: number; direction?: number | 'variable'; speedKt?: number };
  /** Layers of towering cumulus (TCU) or cumulonimbus (CB), of any cover. */
  stormClouds?: Array<{ type: 'TCU' | 'CB'; cover?: string; baseFt?: number }>;
}

export interface DecodedTaf {
  groups: TafGroup[];
  truncated: boolean;
  /** Groups dropped for a non-finite window. */
  skipped: number;
}

const CEILING_COVERS = new Set(['BKN', 'OVC', 'OVX']);

type CeilingCover = NonNullable<TafGroup['ceilingCover']>;

function isCeilingCover(cover: unknown): cover is 'BKN' | 'OVC' | 'OVX' {
  return typeof cover === 'string' && CEILING_COVERS.has(cover);
}

function ceilingOf(group: TafForecastGroup): { ft: number; cover: CeilingCover } | undefined {
  let lowest: { ft: number; cover: CeilingCover } | undefined;
  if (Array.isArray(group.clouds)) {
    for (const layer of group.clouds) {
      const cover = layer?.cover;
      if (!isCeilingCover(cover)) continue;
      if (isFiniteNumber(layer.base) && (lowest === undefined || layer.base < lowest.ft)) {
        lowest = { ft: layer.base, cover };
      }
    }
  }
  if (isFiniteNumber(group.vertVis) && (lowest === undefined || group.vertVis < lowest.ft)) {
    lowest = { ft: group.vertVis, cover: 'VV' };
  }
  return lowest;
}

/** One weather group: intensity or `VC`, one descriptor, then the phenomena (`-FZRASN`, `VCSH`, `+TSRAGR`). */
const WEATHER_WORD =
  /^(?:[+-]|VC)?(?=[A-Z])(?:MI|PR|BC|DR|BL|SH|TS|FZ)?(?:DZ|RA|SN|SG|IC|PL|GR|GS|UP|BR|FG|FU|VA|DU|SA|HZ|PY|PO|SQ|FC|SS|DS)*$/;

/** Words of letters only that belong to a forecast. Any other such word starts free text, which is no forecast. */
const FORECAST_WORDS = new Set(['CAVOK', 'NSW', 'NSC', 'NCD', 'SKC', 'CLR', 'WSCONDS', 'KT', 'MPS', 'SM']);

/** Most parts of one `wxString` that are read (a real one has up to three or four). */
export const MAX_WEATHER_PARTS = 40;

/** One forecast group as it stands in the raw text. */
interface RawGroup {
  /** In the words of `fcstChange`; `initial` for the first. */
  change: string;
  probability?: number;
  /** `DDHH` or `DDHHMM`. Absent when the text has no time that can be read: such a group matches nothing. */
  start?: string;
  /** `DDHH`: the end of the group, for BECMG the end of the change. */
  end?: string;
  /** Its words, without the change words and without free text. */
  words: string[];
}

/**
 * Cut the raw text into its forecast groups. Station, issue time and remarks are in none of them, so a station called
 * RASN and the GRID of a remark are never weather.
 */
function rawGroupsOf(rawTaf: string): RawGroup[] {
  const words = rawTaf.trim().replace(/=+$/, '').split(/\s+/);
  let i = 0;
  while (/^(?:TAF|AMD|COR)$/.test(words[i] ?? '')) i += 1;
  i += 1; // the station
  while (/^(?:AMD|COR|\d{4,6}Z)$/.test(words[i] ?? '')) i += 1;

  const readPeriod = (group: RawGroup): void => {
    const period = /^(\d{4})\/(\d{4})$/.exec(words[i] ?? '');
    if (period === null) return;
    [, group.start, group.end] = period;
    i += 1;
  };
  let group: RawGroup = { change: 'initial', words: [] };
  readPeriod(group);
  const groups = [group];
  let isFreeText = false;
  while (i < words.length) {
    const word = words[i].replace(/=+$/, '');
    i += 1;
    if (word === 'RMK') break;
    const from = /^FM(\d{4}|\d{6})$/.exec(word);
    const chance = /^PROB(\d{2})$/.exec(word);
    if (from !== null || chance !== null || /^(?:TEMPO|BECMG|INTER)$/.test(word)) {
      group = { change: word, words: [] };
      if (from !== null) {
        group.change = 'FM';
        group.start = from[1];
      } else {
        if (chance !== null) {
          group.change = 'PROB';
          group.probability = Number(chance[1]);
          if (/^(?:TEMPO|INTER)$/.test(words[i] ?? '')) {
            group.change = words[i];
            i += 1;
          }
        }
        readPeriod(group);
      }
      groups.push(group);
      isFreeText = false;
    } else if (!isFreeText) {
      isFreeText = /^[A-Z]{2,}$/.test(word) && !WEATHER_WORD.test(word) && !FORECAST_WORDS.has(word);
      if (!isFreeText) group.words.push(word);
    }
  }
  return groups;
}

/** Whether `DDHH` or `DDHHMM` names this instant. `0124` is 00 UTC of the 2nd. */
function isAtRawTime(rawTime: string | undefined, seconds: unknown): boolean {
  if (rawTime === undefined || !isFiniteNumber(seconds)) return false;
  const [day, hour, minute] = [rawTime.slice(0, 2), rawTime.slice(2, 4), rawTime.slice(4, 6)].map(Number);
  // The day is that of the hour before, so that hour 24 counts for its own day.
  const before = new Date((seconds - hour * 3600 - minute * 60) * 1000);
  return before.getTime() % 86_400_000 === 0 && before.getUTCDate() === day;
}

/** Same change, same chance and same times. */
function isSameGroup(raw: RawGroup, group: TafForecastGroup): boolean {
  if (raw.change !== (group.fcstChange || 'initial') || raw.probability !== (group.probability ?? undefined)) return false;
  if (!isAtRawTime(raw.start, group.timeFrom)) return false;
  return raw.end === undefined || raw.change === 'initial' || isAtRawTime(raw.end, raw.change === 'BECMG' ? group.timeBec : group.timeTo);
}

const weatherParts = (group: TafForecastGroup): string[] =>
  typeof group.wxString === 'string' ? group.wxString.trim().split(/\s+/, MAX_WEATHER_PARTS) : [];

/**
 * The weather of each group, word for word from its own place in the raw text. AWC sends a mixed group in parts
 * (`-SNRA` as `-SN -RA`) and can invent one (the GRID of a remark as `GR`), so its `wxString` is not printed there.
 *
 * Which place is a group's own must be certain: one raw group with its change, chance and times, no second group of AWC
 * that fits it, and no raw group that AWC left out (its weather could have been put into another). Else the parts of AWC are kept that stand as whole words in some forecast group of the raw text.
 */
function weatherOfGroups(groups: readonly TafForecastGroup[], rawTaf: unknown): Array<string | undefined> {
  const rawGroups = typeof rawTaf === 'string' ? rawGroupsOf(rawTaf) : [];
  const anywhere = new Set(rawGroups.flatMap(raw => raw.words));
  const places = groups.map(group => rawGroups.filter(raw => isSameGroup(raw, group)));
  const claims = new Map<RawGroup, number>();
  for (const raw of places.flat()) claims.set(raw, (claims.get(raw) ?? 0) + 1);

  return groups.map((group, index) => {
    const parts = weatherParts(group);
    const [own, ...others] = places[index];
    const isCertain = claims.size === rawGroups.length && own !== undefined && others.length === 0 && claims.get(own) === 1;
    const weather = isCertain
      ? own.words.filter(word => WEATHER_WORD.test(word) || parts.includes(word))
      : parts.filter(part => anywhere.has(part));
    return weather.length > 0 ? weather.join(' ') : undefined;
  });
}

const CLOUD_COVERS = new Set(['FEW', 'SCT', 'BKN', 'OVC', 'OVX']);

function windShearOf(group: TafForecastGroup): TafGroup['windShear'] {
  if (!isFiniteNumber(group.wshearHgt)) return undefined;
  const direction = parseWindDirection(group.wshearDir ?? undefined);
  return {
    heightFt: group.wshearHgt,
    ...(direction === undefined ? {} : { direction }),
    ...(isFiniteNumber(group.wshearSpd) ? { speedKt: group.wshearSpd } : {})
  };
}

function stormCloudsOf(group: TafForecastGroup): NonNullable<TafGroup['stormClouds']> {
  const layers = Array.isArray(group.clouds) ? group.clouds : [];
  return layers.flatMap(layer => {
    const type = layer?.type;
    if (type !== 'TCU' && type !== 'CB') return [];
    return [{
      type,
      ...(typeof layer.cover === 'string' && CLOUD_COVERS.has(layer.cover) ? { cover: layer.cover } : {}),
      ...(isFiniteNumber(layer.base) ? { baseFt: layer.base } : {})
    }];
  });
}

/** Decode `fcsts[]` by field name. */
export function decodeTafGroups(taf: TafForecast): DecodedTaf {
  const all = Array.isArray(taf.fcsts) ? taf.fcsts : [];
  const truncated = all.length > MAX_TAF_GROUPS;
  const source = truncated ? all.slice(0, MAX_TAF_GROUPS) : all;
  const groups: TafGroup[] = [];
  let skipped = 0;
  const usable = source.filter(group => isFiniteNumber(group?.timeFrom) && isFiniteNumber(group?.timeTo));
  const weathers = weatherOfGroups(usable, taf.rawTAF);

  for (const group of source) {
    if (!isFiniteNumber(group?.timeFrom) || !isFiniteNumber(group?.timeTo)) {
      skipped += 1;
      continue;
    }
    const change =
      typeof group.fcstChange === 'string' && group.fcstChange.length > 0 ? group.fcstChange : 'initial';
    const decoded: TafGroup = {
      fromMs: group.timeFrom * 1000,
      toMs: group.timeTo * 1000,
      change,
      cloudsStated: Array.isArray(group.clouds) && group.clouds.length > 0
    };
    if (isFiniteNumber(group.probability)) decoded.probability = group.probability;
    if (isFiniteNumber(group.timeBec)) decoded.becomingMs = group.timeBec * 1000;
    const direction = parseWindDirection(group.wdir ?? undefined);
    if (direction !== undefined) decoded.windDirection = direction;
    if (group.wspd != null && isFiniteNumber(group.wspd)) decoded.windSpeedKt = group.wspd;
    if (group.wgst != null && isFiniteNumber(group.wgst)) decoded.gustKt = group.wgst;
    const visibility = parseVisibilityMiles(group.visib ?? undefined);
    if (visibility !== undefined) decoded.visibility = visibility;
    const ceiling = ceilingOf(group);
    if (ceiling !== undefined) {
      decoded.ceilingFt = ceiling.ft;
      decoded.ceilingCover = ceiling.cover;
    }
    if (
      !isFiniteNumber(group.vertVis) &&
      Array.isArray(group.clouds) &&
      group.clouds.some(layer => isCeilingCover(layer?.cover) && !isFiniteNumber(layer.base))
    ) {
      decoded.hasLayerWithoutHeight = true;
    }
    const weather = weathers[groups.length];
    if (weather !== undefined) decoded.weather = weather;
    const windShear = windShearOf(group);
    if (windShear !== undefined) decoded.windShear = windShear;
    const stormClouds = stormCloudsOf(group);
    if (stormClouds.length > 0) decoded.stormClouds = stormClouds;
    groups.push(decoded);
  }

  return { groups, truncated, skipped };
}
