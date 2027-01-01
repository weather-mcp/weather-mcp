/**
 * TAF airport selection and forecast-group decoding — pure functions, no I/O.
 *
 * A TAF is issued for an airport, not for a point, so the caller's job is to
 * pick the nearest airport that has a current forecast and say how far away
 * it is. Fetching, including the tier widening over `SEARCH_TIERS`, is the
 * handler's job; this module only scores what it is given.
 *
 * Groups are decoded by field name from `fcsts[]`, never from `rawTAF`, which only tests and joins the weather tokens.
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

const WEATHER_DESCRIPTORS = ['MI', 'PR', 'BC', 'DR', 'BL', 'SH', 'TS', 'FZ'];
const WEATHER_PHENOMENA =
  'DZ|RA|SN|SG|IC|PL|GR|GS|UP|BR|FG|FU|VA|DU|SA|HZ|PY|PO|SQ|FC|SS|DS';
const WEATHER_GROUP = new RegExp(
  `^([+-]|VC)?((?:${WEATHER_DESCRIPTORS.join('|')})?(?:${WEATHER_PHENOMENA})*)$`
);

interface WeatherGroup {
  text: string;
  /** `+`, `-`, `VC` or ''. */
  prefix: string;
  codes: string[];
}

/** A weather group such as `-FZRASN`. Undefined for any other word; no code stands twice in a real group. */
function parseWeatherGroup(word: string): WeatherGroup | undefined {
  const match = WEATHER_GROUP.exec(word);
  const codes = match?.[2].match(/../g);
  if (!match || !codes || new Set(codes).size !== codes.length) return undefined;
  return { text: word, prefix: match[1] ?? '', codes };
}

/** The weather groups of the raw text, behind the validity time, so that no station code is read as weather. */
function rawWeatherGroups(words: readonly string[]): WeatherGroup[] {
  const validity = words.findIndex(word => /^\d{4}\/\d{4}$/.test(word));
  return words
    .slice(validity + 1)
    .map(word => parseWeatherGroup(word.replace(/=$/, '')))
    .filter((group): group is WeatherGroup => group !== undefined);
}

/** The codes of neighbouring tokens as one list. A descriptor that AWC repeats (`-SHSN -SHRA`) counts once. */
function joinedCodes(tokens: readonly WeatherGroup[]): string {
  const codes: string[] = [];
  for (const piece of tokens) {
    for (const code of piece.codes) {
      if (!WEATHER_DESCRIPTORS.includes(code) || !codes.includes(code)) codes.push(code);
    }
  }
  return codes.join('');
}

/**
 * The weather of one group, no less than the raw text and nothing that is not in it.
 *
 * AWC sends a mixed group in parts (`-SNRA` as `-SN -RA`). Neighbouring parts whose codes are together those of one raw
 * group give that raw group, the longest run first. A piece alone is kept when it stands whole in the raw text or is a
 * part of a raw group. Any other is dropped: AWC can invent one (the "GRID" of an NZSP remark read as "GR").
 */
function weatherText(wxString: string, rawWords: readonly string[]): string | undefined {
  const whole = new Set(rawWords);
  const rawGroups = rawWeatherGroups(rawWords);
  const tokens = wxString.split(/\s+/).filter(word => word.length > 0);
  const parsed = tokens.map(parseWeatherGroup);
  const kept: string[] = [];
  let i = 0;
  while (i < tokens.length) {
    let used = 0;
    for (let end = tokens.length; end > i + 1 && used === 0; end--) {
      const run = parsed.slice(i, end).filter((piece): piece is WeatherGroup => piece !== undefined);
      if (run.length !== end - i) continue;
      const codes = joinedCodes(run);
      const source = rawGroups.find(group => group.prefix === run[0].prefix && group.codes.join('') === codes);
      if (source !== undefined) {
        kept.push(source.text);
        used = end - i;
      }
    }
    if (used === 0) {
      const piece = parsed[i];
      const isPart = piece !== undefined && rawGroups.some(group => piece.codes.every(code => group.codes.includes(code)));
      if (whole.has(tokens[i]) || isPart) kept.push(tokens[i]);
      used = 1;
    }
    i += used;
  }
  return kept.length > 0 ? kept.join(' ') : undefined;
}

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
      ...(typeof layer.cover === 'string' ? { cover: layer.cover } : {}),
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
  const rawWords = typeof taf.rawTAF === 'string' ? taf.rawTAF.split(/\s+/) : [];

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
    if (typeof group.wxString === 'string') {
      const weather = weatherText(group.wxString, rawWords);
      if (weather !== undefined) decoded.weather = weather;
    }
    const windShear = windShearOf(group);
    if (windShear !== undefined) decoded.windShear = windShear;
    const stormClouds = stormCloudsOf(group);
    if (stormClouds.length > 0) decoded.stormClouds = stormClouds;
    groups.push(decoded);
  }

  return { groups, truncated, skipped };
}
