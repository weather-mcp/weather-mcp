/**
 * NOAA Storm Prediction Center categorical convective outlook: parse, point
 * lookup, window and line rendering (pure — no I/O, and no clock read: `now`
 * is always injected).
 *
 * The three-layer split: the service fetches and imports its constants from
 * here, this module computes, the handler renders the line.
 *
 * What the GeoJSON says (verified against SPC's archive, 2026-11-28):
 *   - categories are NESTED polygons (a MRGL point is also inside TSTM), so a
 *     point's category is the MAXIMUM `DN` of the features containing it;
 *   - `DN` is TSTM 2, MRGL 3, SLGT 4, ENH 5, MDT 6, HIGH 8 (7 does not exist);
 *   - a quiet day is ONE placeholder feature (`DN: 0`, `LABEL: ""`, an empty
 *     `GeometryCollection`), not `features: []`;
 *   - GeoJSON positions are `[lon, lat]`; `pointInRing` takes `[lat, lon]`.
 *
 * Positive assertion only: a `null` from `spcCategoryAt` asserts nothing, so
 * callers must never render it as an all-clear.
 */
import { DateTime } from 'luxon';
import { pointInRing, type Ring } from './pointInPolygon.js';
import type { TimeFormat } from '../config/units.js';
import type { SpcFeature, SpcFeatureCollection, SpcFeatureProperties } from '../types/spc.js';

/**
 * Largest measured outlook answer is 7,387 B; the largest measured storm-report CSV
 * is 108,979 B (`200412_rpts_filtered.csv`, 800 lines). 1 MiB is 9.6x the larger.
 */
export const SPC_MAX_RESPONSE_BYTES = 1024 * 1024;

/**
 * A superset of the contiguous US (Ballast Key 24.52 N, Northwest Angle
 * 49.38 N, Cape Alava -124.74, West Quoddy -66.95). It backs no rendered
 * claim, so a superset is safe: outside it the caller makes no request.
 */
export const SPC_DOMAIN_BOX = {
  minLat: 24.0,
  maxLat: 50.0,
  minLon: -126.0,
  maxLon: -66.0,
} as const;

export function isInSpcDomain(latitude: number, longitude: number): boolean {
  return (
    Number.isFinite(latitude) &&
    Number.isFinite(longitude) &&
    latitude >= SPC_DOMAIN_BOX.minLat &&
    latitude <= SPC_DOMAIN_BOX.maxLat &&
    longitude >= SPC_DOMAIN_BOX.minLon &&
    longitude <= SPC_DOMAIN_BOX.maxLon
  );
}

/** The outlook arrived in a shape this module does not understand. Fixed text, no upstream content. */
export class SpcShapeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SpcShapeError';
  }
}

/** One parsed day file. Features stay raw; `spcCategoryAt` narrows what it reads. */
export interface SpcDayOutlook {
  readonly features: readonly SpcFeature[];
}

export interface SpcCategoryHit {
  /** SPC's own label: `MRGL`, `SLGT`, `ENH`, `MDT` or `HIGH`. */
  readonly label: string;
  /** `Slight Risk (level 2 of 5)`. */
  readonly description: string;
  /** Window start, epoch ms. */
  readonly validMs: number;
  /** Window end, epoch ms. */
  readonly expireMs: number;
}

/** The label table. The level is data here, never computed from `DN`. */
const SPC_LEVELS: Readonly<Record<string, string>> = {
  MRGL: 'Marginal Risk (level 1 of 5)',
  SLGT: 'Slight Risk (level 2 of 5)',
  ENH: 'Enhanced Risk (level 3 of 5)',
  MDT: 'Moderate Risk (level 4 of 5)',
  HIGH: 'High Risk (level 5 of 5)',
};

/** Lowest `DN` that renders (Marginal). TSTM is 2. */
const MIN_RENDERED_DN = 3;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseSpcCategoricalOutlook(body: unknown): SpcDayOutlook {
  if (!isPlainObject(body)) {
    throw new SpcShapeError('SPC outlook is not a JSON object');
  }
  const collection = body as SpcFeatureCollection;
  if (collection.type !== 'FeatureCollection') {
    throw new SpcShapeError('SPC outlook is not a FeatureCollection');
  }
  if (!Array.isArray(collection.features)) {
    throw new SpcShapeError('SPC outlook has no features array');
  }
  return { features: collection.features };
}

/** One GeoJSON ring `[[lon, lat], …]` to the `[lat, lon]` order `pointInRing` takes. */
function toLatLonRing(ring: unknown): Ring {
  if (!Array.isArray(ring)) {
    throw new SpcShapeError('SPC polygon ring is not an array');
  }
  const out: Array<[number, number]> = [];
  for (const position of ring as unknown[]) {
    if (
      !Array.isArray(position) ||
      position.length < 2 ||
      typeof position[0] !== 'number' ||
      typeof position[1] !== 'number' ||
      !Number.isFinite(position[0]) ||
      !Number.isFinite(position[1])
    ) {
      throw new SpcShapeError('SPC polygon position is not a finite [lon, lat]');
    }
    out.push([position[1], position[0]]);
  }
  return out;
}

/** GeoJSON polygon semantics: inside ring 0 and inside none of the holes (rings 1..n). */
function inPolygon(lat: number, lon: number, polygon: unknown): boolean {
  if (!Array.isArray(polygon)) {
    throw new SpcShapeError('SPC polygon is not an array of rings');
  }
  if (polygon.length === 0) {
    return false;
  }
  const rings = (polygon as unknown[]).map(toLatLonRing);
  if (!pointInRing(lat, lon, rings[0])) {
    return false;
  }
  for (let i = 1; i < rings.length; i++) {
    if (pointInRing(lat, lon, rings[i])) {
      return false;
    }
  }
  return true;
}

function featureContains(feature: SpcFeature, lat: number, lon: number): boolean {
  const geometry = feature.geometry;
  if (!isPlainObject(geometry)) {
    throw new SpcShapeError('SPC feature has no geometry');
  }
  if (geometry.type === 'GeometryCollection') {
    if (Array.isArray(geometry.geometries) && geometry.geometries.length === 0) {
      return false;
    }
    throw new SpcShapeError('SPC feature has a non-empty GeometryCollection');
  }
  if (geometry.type === 'Polygon') {
    return inPolygon(lat, lon, geometry.coordinates);
  }
  if (geometry.type === 'MultiPolygon') {
    if (!Array.isArray(geometry.coordinates)) {
      throw new SpcShapeError('SPC MultiPolygon has no coordinates array');
    }
    return (geometry.coordinates as unknown[]).some((polygon) => inPolygon(lat, lon, polygon));
  }
  throw new SpcShapeError('SPC feature has an unsupported geometry type');
}

/** Compact `YYYYMMDDHHMM` as a UTC instant, built with `Date.UTC` (never `new Date('YYYY-…')`). */
function parseCompactUtc(value: unknown): number | undefined {
  if (typeof value !== 'string' || !/^\d{12}$/.test(value)) {
    return undefined;
  }
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(4, 6));
  const day = Number(value.slice(6, 8));
  const hour = Number(value.slice(8, 10));
  const minute = Number(value.slice(10, 12));
  const ms = Date.UTC(year, month - 1, day, hour, minute);
  const check = new Date(ms);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day ||
    check.getUTCHours() !== hour ||
    check.getUTCMinutes() !== minute
  ) {
    return undefined;
  }
  return ms;
}

/** An ISO string that names an instant (`Z` or a numeric offset), never a wall clock. */
function parseIsoInstant(value: unknown): number | undefined {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/.test(value)) {
    return undefined;
  }
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
}

function windowOf(feature: SpcFeature): { validMs: number; expireMs: number } {
  const props: SpcFeatureProperties = feature.properties ?? {};
  let validMs = parseIsoInstant(props.VALID_ISO);
  let expireMs = parseIsoInstant(props.EXPIRE_ISO);
  if (validMs === undefined || expireMs === undefined) {
    validMs = parseCompactUtc(props.VALID);
    expireMs = parseCompactUtc(props.EXPIRE);
  }
  if (validMs === undefined || expireMs === undefined || expireMs <= validMs) {
    throw new SpcShapeError('SPC feature has no usable validity window');
  }
  return { validMs, expireMs };
}

/**
 * The convective category at a point: the maximum `DN` among containing
 * features. `null` for below Marginal, nothing containing the point, the
 * quiet-day placeholder, or no features. Throws `SpcShapeError` for a shape it
 * cannot read: a feature at Marginal or above with an unreadable geometry, an
 * unknown label, or no usable window — silence there would be a false all-clear.
 */
export function spcCategoryAt(outlook: SpcDayOutlook, lat: number, lon: number): SpcCategoryHit | null {
  let best: SpcFeature | null = null;
  let bestDn = -Infinity;
  for (const feature of outlook.features) {
    if (typeof feature !== 'object' || feature === null) {
      throw new SpcShapeError('SPC feature is not an object');
    }
    const dn = feature.properties?.DN;
    if (typeof dn !== 'number' || !Number.isFinite(dn)) {
      throw new SpcShapeError('SPC feature has no numeric DN');
    }
    if (dn < MIN_RENDERED_DN) {
      continue; // TSTM and the placeholder never render and cannot change the maximum
    }
    // Every feature at Marginal or above is tested, so a broken one always surfaces.
    if (featureContains(feature, lat, lon) && dn > bestDn) {
      best = feature;
      bestDn = dn;
    }
  }
  if (best === null) {
    return null;
  }
  const label = best.properties?.LABEL;
  const description = typeof label === 'string' && Object.hasOwn(SPC_LEVELS, label) ? SPC_LEVELS[label] : undefined;
  if (label === undefined || description === undefined) {
    throw new SpcShapeError('SPC feature has an unrecognised category label');
  }
  const { validMs, expireMs } = windowOf(best);
  return { label, description, validMs, expireMs };
}

function normaliseSpaces(text: string): string {
  return text.replace(/[\u202f\u00a0\u2009]/g, ' ');
}

function formatInstant(ms: number, zone: string, timeFormat: TimeFormat): { text: string; zoneLabel: string } {
  const dt = DateTime.fromMillis(ms, { zone }).setLocale('en-US');
  if (!dt.isValid) {
    throw new SpcShapeError('SPC window could not be placed in the point time zone');
  }
  // The 1630Z issue starts on a half hour.
  const text = dt.toFormat(timeFormat === '24h' ? 'HH:mm ccc' : dt.minute === 0 ? 'h a ccc' : 'h:mm a ccc');
  const zoneLabel = dt.offsetNameShort || dt.toFormat("'UTC'Z");
  return { text: normaliseSpaces(text), zoneLabel: normaliseSpaces(zoneLabel) };
}

/**
 * `⛈️ **SPC convective outlook:** Slight Risk (level 2 of 5), 7 AM Sun – 6 AM Mon CST`.
 * One zone label when both ends share it, each after its own time otherwise
 * (a DST change inside the window). The label is luxon's `offsetNameShort`.
 */
export function formatSpcOutlookLine(hit: SpcCategoryHit, zone: string, timeFormat: TimeFormat): string {
  const start = formatInstant(hit.validMs, zone, timeFormat);
  const end = formatInstant(hit.expireMs, zone, timeFormat);
  const range =
    start.zoneLabel === end.zoneLabel
      ? `${start.text} – ${end.text} ${end.zoneLabel}`
      : `${start.text} ${start.zoneLabel} – ${end.text} ${end.zoneLabel}`;
  return `⛈️ **SPC convective outlook:** ${hit.description}, ${range}`;
}

/** True when the window has not expired and overlaps `[nowMs, rangeEndMs)`. */
export function spcDayInRange(hit: SpcCategoryHit, nowMs: number, rangeEndMs: number): boolean {
  return hit.expireMs > nowMs && hit.validMs < rangeEndMs;
}
