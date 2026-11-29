/**
 * NHC active-storm feed parsing, forecast-cone KML parsing and containment.
 *
 * Pure and I/O-free. The service fetches, this module narrows. Every guard
 * here either skips one bad record (a sibling is still usable) or throws (the
 * whole answer is unusable): a feed that is not the expected envelope is never
 * read as "no storms" (G4), and a cone that cannot be read is a cone failure,
 * never a cone that happens not to contain the point.
 */

import { XMLParser, XMLValidator } from 'fast-xml-parser';
import type { NhcStorm } from '../types/nhc.js';
import { pointInRing, type Ring } from './pointInPolygon.js';
import { bearingDegrees, calculateDistance, compassPoint, kmToMiles } from './distance.js';
import { formatInTimezoneWithZone } from './timezone.js';
import type { TimeFormat } from '../config/units.js';

/** Largest answer the service accepts, feed or cone: 1 MiB (measured: 19 KB cone, 15 KB four-storm feed). */
export const NHC_MAX_RESPONSE_BYTES = 1024 * 1024;

/** Records kept from one feed; the cap removes lines only and backs no claim. */
export const NHC_MAX_STORMS = 30;

/** Vertices accepted in one cone ring. A trimmed polygon changes containment, so over the cap is a refusal. */
export const NHC_MAX_RING_VERTICES = 20_000;

/** Rings accepted in one cone file. */
export const NHC_MAX_RINGS = 16;

/**
 * Deepest `Document`/`Folder` nesting read in one cone file (the `kml` root is 0; a real NHC cone is
 * `Document`→`Placemark`, depth 1). A deeper file is refused like the other caps, never read in part:
 * skipping a deeper polygon would be a silent trim (diff-review codex-M1).
 */
export const KML_MAX_FOLDER_DEPTH = 8;

/** Minimum vertices of a usable ring (a closed triangle). */
const MIN_RING_VERTICES = 4;

/** Size guard for the KML text, after inflation (the KMZ reader caps inflation at 4 MiB). */
const MAX_KML_CHARS = 4 * 1024 * 1024;

/**
 * The only cone URL form the service will request. It lives here and not in
 * the service because the status drift guard scans every `scheme://host`
 * literal in `src/services/*.ts`, comments included.
 */
export const NHC_CONE_URL_RE =
  /^https:\/\/www\.nhc\.noaa\.gov\/storm_graphics\/api\/[A-Z]{2}\d{6}_\d{3}A?adv_CONE\.kmz$/;

/** True when `url` is a string naming an NHC forecast-cone KMZ in the one accepted form. */
export function isNhcConeUrl(url: unknown): url is string {
  return typeof url === 'string' && NHC_CONE_URL_RE.test(url);
}

/**
 * The file name of an accepted cone URL (`AL092024_016Aadv_CONE.kmz`), or
 * `undefined` when the URL is not accepted. Used as a cache-key component
 * instead of the URL, which holds `:` (G5).
 */
export function coneFileName(url: string): string | undefined {
  if (!isNhcConeUrl(url)) return undefined;
  return url.slice(url.lastIndexOf('/') + 1);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const DECIMAL_RE = /^[+-]?(\d+(\.\d*)?|\.\d+)$/;

/**
 * A finite number, or a plain decimal string that reads as one; anything else
 * is `undefined`. Refuses `''`, `'NaN'`, `'Infinity'`, hex, exponents and
 * objects. NHC publishes `intensity` and `pressure` as strings.
 */
export function parseNhcNumber(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!DECIMAL_RE.test(trimmed)) return undefined;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

function stringField(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function nestedString(parent: unknown, key: string): string | undefined {
  return isPlainObject(parent) ? stringField(parent[key]) : undefined;
}

/** Read one raw record; `undefined` when it lacks an id or a usable centre. */
function readStorm(raw: unknown): NhcStorm | undefined {
  if (!isPlainObject(raw)) return undefined;
  const id = stringField(raw.id);
  const latitude = raw.latitudeNumeric;
  const longitude = raw.longitudeNumeric;
  if (id === undefined) return undefined;
  if (typeof latitude !== 'number' || !Number.isFinite(latitude) || latitude < -90 || latitude > 90) {
    return undefined;
  }
  if (typeof longitude !== 'number' || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
    return undefined;
  }

  const storm: NhcStorm = { id, latitude, longitude };
  const name = stringField(raw.name);
  if (name !== undefined) storm.name = name;
  const classification = stringField(raw.classification);
  if (classification !== undefined) storm.classification = classification;
  const intensityKt = parseNhcNumber(raw.intensity);
  if (intensityKt !== undefined) storm.intensityKt = intensityKt;
  const pressureMb = parseNhcNumber(raw.pressure);
  if (pressureMb !== undefined) storm.pressureMb = pressureMb;
  const movementDir = parseNhcNumber(raw.movementDir);
  if (movementDir !== undefined) storm.movementDir = movementDir;
  const movementSpeedMph = parseNhcNumber(raw.movementSpeed);
  if (movementSpeedMph !== undefined) storm.movementSpeedMph = movementSpeedMph;
  const lastUpdate = stringField(raw.lastUpdate);
  if (lastUpdate !== undefined) storm.lastUpdate = lastUpdate;
  const advisoryNumber = nestedString(raw.publicAdvisory, 'advNum');
  if (advisoryNumber !== undefined) storm.advisoryNumber = advisoryNumber;
  const advisoryIssued = nestedString(raw.publicAdvisory, 'issuance');
  if (advisoryIssued !== undefined) storm.advisoryIssued = advisoryIssued;
  const coneUrl = nestedString(raw.trackCone, 'kmzFile');
  if (coneUrl !== undefined) storm.coneUrl = coneUrl;
  return storm;
}

export interface ParsedCurrentStorms {
  storms: NhcStorm[];
  /** True when the feed held more than `NHC_MAX_STORMS` usable records. */
  trimmed: boolean;
}

/**
 * Parse the decoded `CurrentStorms.json` body.
 *
 * An envelope that is not an object with an `activeStorms` array throws (an
 * empty string, `null`, `{}`, an HTML page, `{ activeStorms: {} }`): a quiet
 * ocean is `activeStorms: []`, and nothing else is read as one (G4, G111). A
 * record without a string id or an in-range numeric centre is skipped and its
 * siblings are kept.
 */
export function parseCurrentStorms(body: unknown): ParsedCurrentStorms {
  if (!isPlainObject(body) || !Array.isArray(body.activeStorms)) {
    throw new Error('NHC storm feed returned an unexpected shape');
  }
  const storms: NhcStorm[] = [];
  let trimmed = false;
  for (const raw of body.activeStorms as unknown[]) {
    const storm = readStorm(raw);
    if (storm === undefined) continue;
    if (storms.length >= NHC_MAX_STORMS) {
      trimmed = true;
      break;
    }
    storms.push(storm);
  }
  return { storms, trimmed };
}

/** One `XMLParser`, configured once. Entities are off: nothing in a cone needs one. */
const kmlParser = new XMLParser({
  removeNSPrefix: true,
  ignoreAttributes: true,
  parseTagValue: false,
  trimValues: true,
  processEntities: false,
  isArray: (name: string) =>
    name === 'Document' || name === 'Folder' || name === 'Placemark' || name === 'Polygon'
});

const KML_UNREADABLE = 'NHC cone file is not usable';

function asArray(value: unknown): unknown[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

function readCoordinates(text: unknown): Array<[number, number]> {
  if (typeof text !== 'string') throw new Error(KML_UNREADABLE);
  const tuples = text.split(/\s+/).filter(token => token !== '');
  if (tuples.length > NHC_MAX_RING_VERTICES) throw new Error(KML_UNREADABLE);
  const ring: Array<[number, number]> = [];
  for (const tuple of tuples) {
    const parts = tuple.split(',');
    if (parts.length < 2 || parts.length > 3) throw new Error(KML_UNREADABLE);
    const lon = parseNhcNumber(parts[0]);
    const lat = parseNhcNumber(parts[1]);
    if (parts.length === 3 && parseNhcNumber(parts[2]) === undefined) throw new Error(KML_UNREADABLE);
    if (lon === undefined || lat === undefined) throw new Error(KML_UNREADABLE);
    if (lat < -90 || lat > 90 || !(lon > -360 && lon <= 360)) throw new Error(KML_UNREADABLE);
    ring.push([lat, lon]);
  }
  if (ring.length < MIN_RING_VERTICES) throw new Error(KML_UNREADABLE);
  return ring;
}

function collectPolygons(node: unknown, into: Record<string, unknown>[], depth: number): void {
  if (!isPlainObject(node)) return;
  if (depth > KML_MAX_FOLDER_DEPTH) throw new Error(KML_UNREADABLE);
  for (const placemark of asArray(node.Placemark)) {
    if (!isPlainObject(placemark)) continue;
    for (const polygon of asArray(placemark.Polygon)) {
      if (isPlainObject(polygon)) into.push(polygon);
    }
  }
  for (const polygon of asArray(node.Polygon)) {
    if (isPlainObject(polygon)) into.push(polygon);
  }
  for (const folder of asArray(node.Folder)) collectPolygons(folder, into, depth + 1);
  for (const doc of asArray(node.Document)) collectPolygons(doc, into, depth + 1);
}

/**
 * Parse a cone KML into outer rings in `[lat, lon]` order (the order
 * `pointInRing` takes; KML stores `lon,lat`).
 *
 * Throws, with one fixed message, on anything it does not recognise: a DOCTYPE,
 * malformed or multi-root XML, a Polygon with `innerBoundaryIs`, a non-finite
 * or out-of-range tuple, a ring over 20,000 vertices, more than 16 rings, or no
 * polygon at all. A trimmed polygon would change containment, so over-cap input
 * is refused and never cut. A thrown cone is a cone failure, which only drops
 * a sentence at the render.
 */
export function parseConeKml(kml: string): Ring[] {
  if (typeof kml !== 'string' || kml.length > MAX_KML_CHARS) throw new Error(KML_UNREADABLE);
  const stripped = kml.replace(/^\uFEFF/, '').trimStart();
  if (/<!DOCTYPE/i.test(stripped)) throw new Error(KML_UNREADABLE);
  if (XMLValidator.validate(stripped) !== true) throw new Error(KML_UNREADABLE);

  let parsed: unknown;
  try {
    parsed = kmlParser.parse(stripped);
  } catch {
    throw new Error(KML_UNREADABLE);
  }
  if (!isPlainObject(parsed)) throw new Error(KML_UNREADABLE);
  // Exactly one non-PI root, not an array (G3), and it is `kml`.
  const rootKeys = Object.keys(parsed).filter(key => !key.startsWith('?'));
  if (rootKeys.length !== 1 || rootKeys[0] !== 'kml' || Array.isArray(parsed.kml)) {
    throw new Error(KML_UNREADABLE);
  }

  const polygons: Record<string, unknown>[] = [];
  collectPolygons(parsed.kml, polygons, 0);
  if (polygons.length === 0 || polygons.length > NHC_MAX_RINGS) throw new Error(KML_UNREADABLE);

  const rings: Ring[] = [];
  for (const polygon of polygons) {
    if (polygon.innerBoundaryIs !== undefined) throw new Error(KML_UNREADABLE);
    const outer = polygon.outerBoundaryIs;
    if (!isPlainObject(outer) || !isPlainObject(outer.LinearRing)) throw new Error(KML_UNREADABLE);
    rings.push(readCoordinates(outer.LinearRing.coordinates));
  }
  return rings;
}

/**
 * Whether the point is inside any ring of a cone, across the antimeridian.
 *
 * A ring whose longitude span exceeds 180 degrees crosses +/-180, so its
 * negative longitudes gain 360 (the `aviationHazards.ts` normalisation). The
 * point is then tested at `lon`, `lon + 360` and `lon - 360`, so it matches
 * whichever side of the date line the caller's longitude falls on. Rings that
 * enclose a pole are a stated non-case: a cone never encloses one.
 * `pointInPolygon.ts` has no wrap handling and is not edited.
 */
export function pointInCone(lat: number, lon: number, rings: readonly Ring[]): boolean {
  for (const ring of rings) {
    let minLon = Infinity;
    let maxLon = -Infinity;
    for (const [, vertexLon] of ring) {
      if (vertexLon < minLon) minLon = vertexLon;
      if (vertexLon > maxLon) maxLon = vertexLon;
    }
    const unwrapped: Ring =
      maxLon - minLon > 180
        ? ring.map(([vLat, vLon]) => [vLat, vLon < 0 ? vLon + 360 : vLon] as const)
        : ring;
    for (const candidate of [lon, lon + 360, lon - 360]) {
      if (pointInRing(lat, candidate, unwrapped)) return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// Qualification, staleness and the rendered line (GD1-GD3)
// ---------------------------------------------------------------------------

/** A storm whose centre is this near (km, inclusive) qualifies without a cone. */
export const TROPICAL_CONTEXT_RADIUS_KM = 1000;

/** A record older than this (ms) is a dead feed and is skipped: 24 hours. */
export const NHC_MAX_RECORD_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * The cone test's result as the line sees it. `unknown` covers a cone that
 * failed, is absent (a post-tropical or potential cyclone) or could not be
 * tested; `outside` and `unknown` render identically, and neither is a claim.
 */
export type ConeOutcome = 'inside' | 'outside' | 'unknown';

export interface TropicalCycloneHit {
  /** Great-circle distance from the point to the storm centre, km. */
  distanceKm: number;
  /** True only on a successful containment test. */
  inCone: boolean;
}

/**
 * Whether a storm qualifies for the point, and the facts the line needs.
 * Qualifies when the centre is within 1,000 km (inclusive) or the cone
 * contains the point; otherwise `null`.
 */
export function qualifies(
  storm: NhcStorm,
  latitude: number,
  longitude: number,
  coneOutcome: ConeOutcome
): TropicalCycloneHit | null {
  const distanceKm = calculateDistance(latitude, longitude, storm.latitude, storm.longitude);
  const inCone = coneOutcome === 'inside';
  if (!Number.isFinite(distanceKm)) return null;
  if (distanceKm <= TROPICAL_CONTEXT_RADIUS_KM || inCone) return { distanceKm, inCone };
  return null;
}

/** Nearest centre first; ties by storm id (ascending). Returns a new array. */
export function orderTropicalCycloneHits<T extends { storm: NhcStorm; hit: TropicalCycloneHit }>(
  items: readonly T[]
): T[] {
  return [...items].sort((a, b) => {
    if (a.hit.distanceKm !== b.hit.distanceKm) return a.hit.distanceKm - b.hit.distanceKm;
    return a.storm.id < b.storm.id ? -1 : a.storm.id > b.storm.id ? 1 : 0;
  });
}

/** An ISO 8601 instant that names its zone (`Z` or an offset); a naive wall clock is refused (G162). */
const ISO_WITH_ZONE_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;

function parseZonedInstant(value: string | undefined): number | undefined {
  if (value === undefined || !ISO_WITH_ZONE_RE.test(value)) return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
}

/** Whether the record's `lastUpdate` is parseable (with a zone) and at most 24 h before `nowMs`. */
export function isFresh(storm: NhcStorm, nowMs: number): boolean {
  const updated = parseZonedInstant(storm.lastUpdate);
  if (updated === undefined || !Number.isFinite(nowMs)) return false;
  return nowMs - updated <= NHC_MAX_RECORD_AGE_MS;
}

const CLASSIFICATION_LABELS: Record<string, string> = Object.assign(Object.create(null) as Record<string, string>, {
  TD: 'Tropical Depression',
  STD: 'Subtropical Depression',
  TS: 'Tropical Storm',
  STS: 'Subtropical Storm',
  HU: 'Hurricane',
  PTC: 'Post-Tropical Cyclone',
  PC: 'Potential Tropical Cyclone'
});

const CLASSIFICATION_CODE_RE = /^[A-Z]{2,3}$/;
const STORM_NAME_RE = /^[A-Za-z][A-Za-z' -]{0,39}$/;
const STORM_ID_RE = /^[A-Za-z0-9]{1,12}$/;
const ADVISORY_NUMBER_RE = /^\d{1,3}[A-Za-z]?$/;

const KT_TO_MPH = 1.15078;
const KT_TO_KMH = 1.852;
const MPH_TO_KMH = 1.609344;

function positive(value: number | undefined): value is number {
  return value !== undefined && Number.isFinite(value) && value > 0;
}

function labelAndCode(classification: string | undefined): { label: string; code?: string } {
  if (classification === undefined || !CLASSIFICATION_CODE_RE.test(classification)) {
    return { label: 'Tropical cyclone' };
  }
  if (Object.prototype.hasOwnProperty.call(CLASSIFICATION_LABELS, classification)) {
    return { label: CLASSIFICATION_LABELS[classification], code: classification };
  }
  return { label: 'Tropical cyclone', code: classification };
}

function displayName(storm: NhcStorm): string | undefined {
  if (storm.name !== undefined && STORM_NAME_RE.test(storm.name)) return storm.name;
  return STORM_ID_RE.test(storm.id) ? storm.id.toUpperCase() : undefined;
}

function normaliseSpaces(text: string): string {
  return text.replace(/[\u202F\u00A0]/g, ' ');
}

function movementClause(storm: NhcStorm): string | undefined {
  const speed = storm.movementSpeedMph;
  if (speed === undefined || !Number.isFinite(speed) || speed < 0) return undefined;
  const mph = Math.round(speed);
  if (mph === 0) return 'nearly stationary';
  const speedText = `${mph} mph (${Math.round(speed * MPH_TO_KMH)} km/h)`;
  const dir = storm.movementDir;
  if (dir === undefined || !Number.isFinite(dir)) return `moving at ${speedText}`;
  return `moving ${compassPoint(((dir % 360) + 360) % 360)} at ${speedText}`;
}

/**
 * One rendered line, ending in a newline. Each clause whose inputs are absent
 * is dropped whole. Nothing here says a storm is absent, outside, or that
 * nothing was found; the cone sentence renders only when `hit.inCone` is true.
 * No Saffir-Simpson category is computed (NHC's own text names it).
 *
 * @param zone IANA zone of the point (`guessTimezoneFromCoords`), for the issue time.
 */
export function formatTropicalCycloneLine(
  storm: NhcStorm,
  hit: TropicalCycloneHit,
  zone: string,
  timeFormat: TimeFormat,
  latitude: number,
  longitude: number
): string {
  const { label, code } = labelAndCode(storm.classification);
  const name = displayName(storm);
  const head = [label, name].filter((part): part is string => part !== undefined).join(' ') +
    (code !== undefined ? ` (${code})` : '');

  const segments: string[] = [head];

  const strength: string[] = [];
  if (positive(storm.intensityKt)) {
    const kt = storm.intensityKt;
    strength.push(
      `${Math.round(kt)} kt (${Math.round(kt * KT_TO_MPH)} mph, ${Math.round(kt * KT_TO_KMH)} km/h)`
    );
  }
  if (positive(storm.pressureMb)) strength.push(`${Math.round(storm.pressureMb)} mb`);
  if (strength.length > 0) segments.push(strength.join(', '));

  const km = Math.round(hit.distanceKm);
  let position: string;
  if (km < 1) {
    position = 'at this point';
  } else {
    const compass = compassPoint(bearingDegrees(latitude, longitude, storm.latitude, storm.longitude));
    position = `${km} km (${Math.round(kmToMiles(hit.distanceKm))} mi) ${compass} of this point`;
  }
  const movement = movementClause(storm);
  segments.push(movement === undefined ? position : `${position}, ${movement}`);

  let text = `🌀 **Tropical cyclone:** ${segments.join(' — ')}.`;
  if (hit.inCone) text += ' This point is inside its 5-day forecast cone.';

  const advisory =
    storm.advisoryNumber !== undefined && ADVISORY_NUMBER_RE.test(storm.advisoryNumber)
      ? storm.advisoryNumber
      : undefined;
  const issued =
    parseZonedInstant(storm.advisoryIssued) !== undefined
      ? normaliseSpaces(formatInTimezoneWithZone(storm.advisoryIssued as string, zone, 'medium', timeFormat))
      : undefined;
  if (advisory !== undefined && issued !== undefined) text += ` NHC advisory ${advisory}, issued ${issued}.`;
  else if (advisory !== undefined) text += ` NHC advisory ${advisory}.`;
  else if (issued !== undefined) text += ` NHC advisory issued ${issued}.`;

  return `${text}\n`;
}
