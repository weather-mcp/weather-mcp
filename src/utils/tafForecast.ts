/**
 * TAF airport selection and forecast-group decoding — pure functions, no I/O.
 *
 * A TAF is issued for an airport, not for a point, so the caller's job is to
 * pick the nearest airport that has a current forecast and say how far away
 * it is. Fetching, including the tier widening over `SEARCH_TIERS`, is the
 * handler's job; this module only scores what it is given.
 *
 * Groups are decoded by field name from `fcsts[]`, never from `rawTAF`. The one exception is the weather (`readWeather`).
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
  /** `initial` for a null change; `FM`, `TEMPO`, `BECMG`, `PROB`; any other string verbatim; '' for what is no text. */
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
  /** True when every layer of a `clouds` array has a known cover and the vertical visibility can be read; false backs no word about the ceiling. */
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
  /** The raw text has weather, or AWC sent some, that stands in no line because the text could not be read with certainty. */
  isWeatherLeftOut?: true;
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

/** One weather group: intensity or `VC`, one descriptor, then the phenomena (`-FZRASN`, `VCSH`, `+TSRAGR`); or `NSW`. */
const WEATHER_WORD =
  /^(?:NSW|(?:[+-]|VC)?(?=[A-Z])(?:MI|PR|BC|DR|BL|SH|TS|FZ)?(?:DZ|RA|SN|SG|IC|PL|GR|GS|UP|BR|FG|FU|VA|DU|SA|HZ|PY|PO|SQ|FC|SS|DS)*)$/;

/** Every other word that a forecast group can have: wind, visibility, cloud, shear, temperature, pressure, icing. */
const OTHER_WORD = new RegExp(`^(?:${[
  'NSC|NCD|SKC|CLR|WSCONDS',
  '(?:\\d{3}|VRB)P?\\d{2,3}(?:GP?\\d{2,3})?(?:KT|MPS|KMH)|\\d{3}V\\d{3}',
  '\\d|[PM]?\\d{1,2}(?:/\\d{1,2})?SM|\\d{4}(?:NDV|[NSEW]{1,2})?',
  '(?:FEW|SCT|BKN|OVC|VV)(?:\\d{3}|///)(?:CB|TCU|///)?',
  'WS\\d{3}/\\d{5,6}(?:KT|MPS)|T[XN]?M?\\d{2}/\\d{4}Z|QNH\\d{4}INS|[56]\\d{5}'
].join('|')})$`);

/** One forecast group of the raw text: what it is and when, and its weather words. */
interface RawGroup {
  key: string;
  change: string;
  weather: string[];
  isCavok: boolean;
}

/** What a raw group and a decoded row have in common. Times in epoch seconds; the end of `initial` and FM is not stated. */
const groupKey = (change: string, chance: unknown, start: unknown, end?: unknown): string =>
  [change, chance ?? '', start, end ?? ''].join(' ');

function rowKey(row: TafForecastGroup): string {
  const change = row.fcstChange || 'initial';
  const end = change === 'initial' || change === 'FM' ? undefined : change === 'BECMG' ? row.timeBec : row.timeTo;
  return groupKey(change, row.probability, row.timeFrom, end);
}

/** `DDHH` or `DDHHMM` as the instant nearest to `near`, in epoch seconds. Hour 24 is the end of its day. */
function instantOf(text: string | undefined, near: number): number | undefined {
  const [, day, hour, minute] = (/^(\d{2})(\d{2})(\d{2})?$/.exec(text ?? '') ?? []).map(part => Number(part ?? 0));
  if (day === undefined || minute > 59 || hour * 60 + minute > 24 * 60) return undefined;
  const date = new Date(near * 1000);
  return [-1, 0, 1]
    .map(months => new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, day)))
    .filter(midnight => midnight.getUTCDate() === day)
    .map(midnight => midnight.getTime() / 1000 + hour * 3600 + minute * 60)
    .find(instant => Math.abs(instant - near) < 14 * 86_400);
}

/** The station of the header. `LAST` opens a note on amendments. */
const STATION = /^(?!LAST$)[A-Z][A-Z0-9]{3}$/;

/** What ends a forecast: a remark, or the note on amendments of US bulletins (`AMD NOT SKED`, `LAST NO AMDS AFT 0103`). */
const ENDING = /^(?:\W*(?:RMK|REMARK)|(?:AMD|LAST)$)/i;

/**
 * The words between the header (`TAF`, `AMD` or `COR`, station, issue time) and the end of the report: its first `=`, or
 * an ending. `hasHeader` is false when the station or the issue time is missing.
 */
function readReport(rawTaf: string): { hasHeader: boolean; body: string[] } {
  const words = rawTaf.split('=', 1)[0].trim().split(/\s+/);
  let next = 0;
  const skip = (pattern: RegExp): boolean => pattern.test(words[next] ?? '') && ++next > 0;
  while (skip(/^(?:TAF|AMD|COR)$/));
  const hasStation = skip(STATION);
  while (skip(/^(?:AMD|COR)$/));
  const hasIssueTime = skip(/^\d{6}Z$/);
  while (skip(/^(?:AMD|COR)$/));
  // With no time behind it, the `AMD` was no part of the header but opened a note (`AMD NOT SKED`).
  if (/^(?:AMD|COR)$/.test(words[next - 1] ?? '') && !/^\d/.test(words[next] ?? '')) return { hasHeader: false, body: [] };
  const ending = words.findIndex((word, index) => index >= next && ENDING.test(word));
  return { hasHeader: hasStation && hasIssueTime, body: words.slice(next, ending < 0 ? undefined : ending) };
}

/** Read the body in full, or not at all: one word or time that is not understood gives `undefined`. */
function readRawGroups(words: readonly string[], near: number): RawGroup[] | undefined {
  const groups: RawGroup[] = [];
  let next = 0;
  const openPeriod = (change: string, chance?: number): boolean => {
    const [from, to, ...more] = (words[next++] ?? '').split('/');
    const [start, end] = [from, to].map(time => (time?.length === 4 ? instantOf(time, near) : undefined));
    if (start === undefined || end === undefined || end <= start || more.length > 0) return false;
    groups.push({ key: groupKey(change, chance, start, change === 'initial' ? undefined : end), change, weather: [], isCavok: false });
    return true;
  };
  if (!openPeriod('initial')) return undefined;
  while (next < words.length) {
    const word = words[next++];
    const chance = /^PROB(\d{2})$/.exec(word)?.[1];
    if (chance !== undefined) {
      const change = /^(?:TEMPO|INTER)$/.test(words[next] ?? '') ? words[next++] : 'PROB';
      if (!openPeriod(change, Number(chance))) return undefined;
    } else if (/^(?:TEMPO|BECMG|INTER)$/.test(word)) {
      if (!openPeriod(word)) return undefined;
    } else if (/^FM\d{6}$/.test(word)) {
      const start = instantOf(word.slice(2), near);
      if (start === undefined) return undefined;
      groups.push({ key: groupKey('FM', undefined, start), change: 'FM', weather: [], isCavok: false });
    } else if (WEATHER_WORD.test(word)) {
      groups[groups.length - 1].weather.push(word);
    } else if (word === 'CAVOK') {
      groups[groups.length - 1].isCavok = true;
    } else if (!OTHER_WORD.test(word)) {
      return undefined;
    }
  }
  return groups;
}

/** How many groups a body has, also one that is not read in full. `PROB30 TEMPO` opens one. */
function countGroups(body: readonly string[]): number {
  return 1 + body.filter((word, index) =>
    /^(?:FM\d|BECMG|PROB)/.test(word) || (/^(?:TEMPO|INTER)/.test(word) && !/^PROB\d+$/.test(body[index - 1] ?? ''))).length;
}

function countOf(keys: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
  return counts;
}

/** A row that AWC sent as documented: a window, and change, chance, transition end and weather of their own type. */
function isWholeRow(row: TafForecastGroup | null): boolean {
  const isAbsentOr = (type: string, value: unknown): boolean => value === undefined || value === null || typeof value === type;
  return isFiniteNumber(row?.timeFrom) && isFiniteNumber(row.timeTo) &&
    isAbsentOr('string', row.fcstChange) && isAbsentOr('number', row.probability) &&
    isAbsentOr('number', row.timeBec) && isAbsentOr('string', row.wxString);
}

/**
 * The weather words of each raw group, by key, when this forecast is certain; else `undefined`. Certain is a report with
 * station, issue time and period, read in full, with one row for each of its groups and no other row, and every row whole
 * and within the limit. Groups that are alike are left out of the map.
 *
 * A BECMG that states no weather does not end it: AWC carries the words of the group in force (initial, FM or BECMG) into
 * its row, and it gets the raw words of that group. When AWC carries anything else, or nothing while there is weather, the
 * answer is `'not carried'`: not certain, and a line lacks weather. For CAVOK AWC sends `NSW`. It carries nothing into FM,
 * TEMPO, INTER or PROB (907 bulletins, 2027-01-01).
 */
function certainWeather(
  { hasHeader, body }: ReturnType<typeof readReport>,
  rows: readonly TafForecastGroup[]
): Map<string, string[]> | 'not carried' | undefined {
  if (!hasHeader || rows.length > MAX_TAF_GROUPS || !rows.every(isWholeRow)) return undefined;
  const rawGroups = readRawGroups(body, rows[0]?.timeFrom ?? NaN);
  if (rawGroups === undefined) return undefined;
  const rawCounts = countOf(rawGroups.map(raw => raw.key));
  const rowCounts = countOf(rows.map(rowKey));
  if (rawCounts.size !== rowCounts.size || [...rawCounts].some(([key, count]) => count !== rowCounts.get(key))) return undefined;

  const rowByKey = new Map(rows.map(row => [rowKey(row), row]));
  const certain = new Map<string, string[]>();
  let inForce: { sent: string; weather: string[] } | undefined;
  for (const { key, change, weather: stated, isCavok } of rawGroups) {
    const isAlone = rawCounts.get(key) === 1;
    const sent = rowByKey.get(key)?.wxString ?? '';
    let weather = stated;
    if (stated.length === 0 && isCavok) {
      weather = sent === 'NSW' ? [sent] : [];
    } else if (stated.length === 0 && change === 'BECMG' && isAlone) {
      const isAllCarried = sent === '' ? inForce?.weather.every(word => word === 'NSW') : inForce?.sent === sent;
      if (inForce === undefined || !isAllCarried) return 'not carried';
      weather = sent === '' ? [] : inForce.weather;
    }
    if (isAlone) certain.set(key, weather);
    if (/^(?:initial|FM|BECMG)$/.test(change)) inForce = isAlone ? { sent, weather } : undefined;
  }
  return certain;
}

/**
 * The weather of each row, word for word from its own group of the raw text. AWC sends a mixed group in parts (`-SNRA`
 * as `-SN -RA`) and can invent one (the GRID of a remark as `GR`), so its `wxString` is not printed there.
 *
 * When the forecast is not certain, and for groups that are alike, the words of `wxString` are kept that stand whole in
 * the body of the report: AWC can put the weather of a group that it left out into another. `isLeftOut` tells then
 * whether a word of a row was dropped, a weather word of the body stands in fewer `shown` rows than groups, or the text has
 * weather and AWC did not carry it, or sent more or fewer rows than the text has groups.
 */
function readWeather(
  rows: readonly TafForecastGroup[],
  shown: readonly TafForecastGroup[],
  rawTaf: unknown
): { weatherOf: (row: TafForecastGroup) => string[]; isLeftOut: boolean } {
  const report = readReport(typeof rawTaf === 'string' ? rawTaf : '');
  const standing = new Set(report.body);
  const found = certainWeather(report, rows);
  const certain = found === 'not carried' ? undefined : found;
  const sentWords = (row: TafForecastGroup): string[] =>
    (typeof row.wxString === 'string' ? row.wxString.split(/\s+/) : []).filter(word => word !== '');
  const certainOf = (row: TafForecastGroup): string[] | undefined => certain?.get(rowKey(row));
  const weatherOf = (row: TafForecastGroup): string[] => certainOf(row) ?? sentWords(row).filter(word => standing.has(word));

  const isDropped = (word: string): boolean => !standing.has(word) &&
    !(word === 'GR' && standing.has('GRID')) && !(word === 'NSW' && standing.has('CAVOK'));
  const stated = countOf(report.body.flatMap(word => word.split('/')).filter(word => WEATHER_WORD.test(word)));
  const printed = countOf(shown.flatMap(weatherOf));
  const isLeftOut = shown.some(row => certainOf(row) === undefined && sentWords(row).some(isDropped)) ||
    [...stated].some(([word, count]) => count > (printed.get(word) ?? 0)) ||
    ([...stated.keys()].some(word => word !== 'NSW') && (found === 'not carried' || shown.length !== countGroups(report.body)));
  return { weatherOf, isLeftOut };
}

const CLOUD_COVERS = new Set(['FEW', 'SCT', 'BKN', 'OVC', 'OVX']);

/** The covers that say something about a ceiling: that there is one, or that there is none. */
const KNOWN_COVERS = new Set<unknown>([...CLOUD_COVERS, 'CLR', 'SKC', 'NSC', 'NCD', 'CAVOK']);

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
  const { weatherOf, isLeftOut } = readWeather(all, usable, taf.rawTAF);

  for (const group of source) {
    if (!isFiniteNumber(group?.timeFrom) || !isFiniteNumber(group?.timeTo)) {
      skipped += 1;
      continue;
    }
    // A change of another type is not "initial": the empty text reads as not stated.
    const change = typeof (group.fcstChange ?? '') === 'string' ? group.fcstChange || 'initial' : '';
    const decoded: TafGroup = {
      fromMs: group.timeFrom * 1000,
      toMs: group.timeTo * 1000,
      change,
      cloudsStated: Array.isArray(group.clouds) && group.clouds.length > 0 &&
        group.clouds.every(layer => KNOWN_COVERS.has(layer?.cover)) && (group.vertVis == null || isFiniteNumber(group.vertVis))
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
    const weather = weatherOf(group).join(' ');
    if (weather !== '') decoded.weather = weather;
    const windShear = windShearOf(group);
    if (windShear !== undefined) decoded.windShear = windShear;
    const stormClouds = stormCloudsOf(group);
    if (stormClouds.length > 0) decoded.stormClouds = stormClouds;
    groups.push(decoded);
  }

  return { groups, truncated, skipped, ...(isLeftOut ? { isWeatherLeftOut: true } : {}) };
}
