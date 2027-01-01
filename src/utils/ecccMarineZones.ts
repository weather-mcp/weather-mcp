/**
 * Environment Canada marine zones (`marineweather-realtime`): the match of a point to zone outlines
 * and the section copy. Pure, zero I/O (service fetches -> pure util computes -> handler renders).
 * The service imports `MARINE_ZONE_MATCH_KM` from here, never the reverse.
 *
 * Match rule (design D2): a zone applies when its outer ring contains the point (holes honoured), or
 * its nearest outer-ring edge is at most `MARINE_ZONE_MATCH_KM` away. The published outlines are coarse
 * in both directions, so containment alone misses open water. Nearest first, feed order on a tie. A
 * zone with no usable geometry is skipped. Alone, a box would list a neighbour that only touches the
 * request box (Howe Sound at a point in the Strait of Georgia), so no box decides a match.
 *
 * Event status (D3): `IN EFFECT` is in effect, `ENDED` is dropped, anything else (and a missing status)
 * is kept and printed as published. An unknown word is never read as ended.
 *
 * Every member of the body is untrusted: a member of the wrong shape means "no events" here, never a
 * throw. A body whose warning list is unreadable is refused earlier, by the service (R3), so it never
 * reaches this module as a "none".
 */
import { distanceToRingKm, pointInRing, type Ring } from './pointInPolygon.js';
import { isCalendarDate } from './noaaForecastPeriod.js';
import { clockText } from './timezone.js';
import { plainPublishedText, singleLineText } from './upstreamText.js';
import type { TimeFormat } from '../config/units.js';
import type { GeoMetMarineFeature } from '../types/geomet.js';

/** The kilometres from a zone's outline within which it still applies to the point. */
export const MARINE_ZONE_MATCH_KM = 10;

/**
 * From this age on, a zone's page with no warning says nothing about now. A project limit: on 2027-01-01 188 of the 204
 * zones were from that day, and the other 16 up to 4 months old, most of them closed for the season.
 */
export const MARINE_PAGE_OLD_AFTER_MS = 24 * 60 * 60 * 1000;

/** How far ahead of this server's clock a page may be dated and still be a current one. */
const MARINE_CLOCK_SKEW_MS = 5 * 60 * 1000;

/** A status text that says that nobody forecasts the zone now. Any other text changes no sentence. */
const FORECASTS_STOPPED =
  /\bno (?:\w+ )?forecasts?\b|\bforecasts?\b.*\b(?:ended|unavailable|suspended|discontinued|terminated|ceased|stopped|(?:not|no longer|(?:are|is)n['’]t)(?: \w+){0,3} (?:available|issued))\b/i;

const CANADIAN_WATERS_MIN_LAT = 41;
const CANADIAN_WATERS_MAX_LAT = 84;
const CANADIAN_WATERS_MIN_LON = -141;
const CANADIAN_WATERS_MAX_LON = -52;

/**
 * Whether a point lies in the box that makes an unknown-country point ask for marine zones.
 * ROUTING ONLY: it decides whether a request is made. No rendered sentence may be derived from it
 * (G53); the claim a reader sees comes only from a zone match.
 */
export function isInCanadianWatersBox(latitude: number, longitude: number): boolean {
  return (
    latitude >= CANADIAN_WATERS_MIN_LAT &&
    latitude <= CANADIAN_WATERS_MAX_LAT &&
    longitude >= CANADIAN_WATERS_MIN_LON &&
    longitude <= CANADIAN_WATERS_MAX_LON
  );
}

export type MarineEventStatus = 'in-effect' | { other: string } | 'unpublished';

export interface MarineEvent {
  name: string;
  status: MarineEventStatus;
}

export interface MarinePart {
  name: string;
  events: MarineEvent[];
}

export interface MatchedMarineZone {
  name: string;
  /** 0 when the point is inside the outline. */
  distanceKm: number;
  /** `YYYY-MM-DD HH:MM UTC`, always the 24-hour clock (`formatMarineSection` prints it in the form that is set), or `undefined` when the feed gave no usable instant (I9). */
  updated: string | undefined;
  /** The same instant in milliseconds, for the age of the page at each answer. */
  updatedMs: number | undefined;
  /** Parts that hold at least one event that is not ended, in feed order. */
  parts: MarinePart[];
  /** What the page says of its own forecasts, such as `Forecasts have ended for the season.`; empty when it says nothing. */
  statements: string[];
  /** True when one of those texts, for the zone or a part of it, says that forecasts have ended or are unavailable. */
  forecastsStopped: boolean;
}

export type MarineReadResult = { ok: true; zones: MatchedMarineZone[] } | { ok: false };

const UNNAMED_ZONE = 'Unnamed marine zone';
const UNNAMED_EVENT = 'Unnamed marine warning';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** `{ en }` text through `singleLineText`; `undefined` when absent or unusable. */
function englishText(value: unknown): string | undefined {
  return isRecord(value) ? singleLineText(value.en) : undefined;
}

function readVertex(value: unknown): readonly [number, number] | undefined {
  if (!Array.isArray(value) || value.length < 2) return undefined;
  const lon: unknown = value[0];
  const lat: unknown = value[1];
  if (typeof lon !== 'number' || typeof lat !== 'number') return undefined;
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return undefined;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return undefined;
  return [lat, lon];
}

/** A GeoJSON `[lon, lat]` ring as a `[lat, lon]` ring; unusable vertices dropped, under 3 left is none. */
function readRing(value: unknown): Ring | undefined {
  if (!Array.isArray(value)) return undefined;
  const ring: Array<readonly [number, number]> = [];
  for (const vertex of value as unknown[]) {
    const read = readVertex(vertex);
    if (read) ring.push(read);
  }
  return ring.length >= 3 ? ring : undefined;
}

interface ZonePolygon {
  outer: Ring;
  holes: Ring[];
}

function readPolygon(rings: unknown): ZonePolygon | undefined {
  if (!Array.isArray(rings) || rings.length === 0) return undefined;
  const outer = readRing((rings as unknown[])[0]);
  if (!outer) return undefined;
  const holes: Ring[] = [];
  for (const candidate of (rings as unknown[]).slice(1)) {
    const hole = readRing(candidate);
    if (hole) holes.push(hole);
  }
  return { outer, holes };
}

export function readPolygons(geometry: unknown): ZonePolygon[] {
  if (!isRecord(geometry)) return [];
  const { type, coordinates } = geometry;
  if (type === 'Polygon') {
    const polygon = readPolygon(coordinates);
    return polygon ? [polygon] : [];
  }
  if (type === 'MultiPolygon' && Array.isArray(coordinates)) {
    const polygons: ZonePolygon[] = [];
    for (const member of coordinates as unknown[]) {
      const polygon = readPolygon(member);
      if (polygon) polygons.push(polygon);
    }
    return polygons;
  }
  return [];
}

/** Whether one of the polygons holds the point. A hole is outside. */
export function polygonsContain(latitude: number, longitude: number, polygons: readonly ZonePolygon[]): boolean {
  return polygons.some(({ outer, holes }) =>
    pointInRing(latitude, longitude, outer) && !holes.some((hole) => pointInRing(latitude, longitude, hole)));
}

/** Whether every ring of the geometry is whole: it has an area, it closes, and none of its points is unusable. */
function isWholeOutline(geometry: unknown): boolean {
  if (!isRecord(geometry)) return false;
  const members: unknown = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
  const isWholeRing = (value: unknown): boolean => {
    const ring = readRing(value);
    if (ring === undefined || ring.length !== (value as unknown[]).length) return false;
    const [first, last] = [ring[0], ring[ring.length - 1]];
    const twiceArea = ring.reduce((sum, [lat, lon], i) => {
      const [nextLat, nextLon] = ring[(i + 1) % ring.length];
      return sum + (lon - first[1]) * (nextLat - first[0]) - (nextLon - first[1]) * (lat - first[0]);
    }, 0);
    return first[0] === last[0] && first[1] === last[1] && Math.abs(twiceArea) > 1e-12;
  };
  return Array.isArray(members) && members.length > 0 &&
    members.every((rings: unknown) => Array.isArray(rings) && rings.length > 0 && rings.every(isWholeRing));
}

/**
 * Whether the area can hold the point: it does, its edge is within `marginKm`, or its outline is missing or damaged, so
 * that nobody can say that the point is outside (G381).
 */
export function mayHoldPoint(latitude: number, longitude: number, geometry: unknown, marginKm: number): boolean {
  const polygons = readPolygons(geometry);
  return polygons.length === 0 || !isWholeOutline(geometry) || polygonsContain(latitude, longitude, polygons) ||
    polygons.some(({ outer, holes }) => [outer, ...holes].some((ring) => distanceToRingKm(latitude, longitude, ring) <= marginKm));
}

/** Kilometres from the point to the zone: 0 inside (a hole is outside), else the nearest outer edge. */
function distanceToZoneKm(latitude: number, longitude: number, polygons: readonly ZonePolygon[]): number {
  if (polygonsContain(latitude, longitude, polygons)) return 0;
  let best = Infinity;
  for (const polygon of polygons) {
    best = Math.min(best, distanceToRingKm(latitude, longitude, polygon.outer));
  }
  return best;
}

function readStatus(value: unknown): MarineEventStatus | 'ended' {
  const text = englishText(value);
  if (text === undefined) return 'unpublished';
  const word = text.toUpperCase();
  if (word === 'IN EFFECT') return 'in-effect';
  if (word === 'ENDED') return 'ended';
  return { other: text };
}

function readParts(warnings: unknown, zoneName: string): MarinePart[] {
  if (!isRecord(warnings) || !Array.isArray(warnings.locations)) return [];
  const parts: MarinePart[] = [];
  for (const location of warnings.locations as unknown[]) {
    if (!isRecord(location) || !Array.isArray(location.events)) continue;
    const partName = englishText(location.name) ?? zoneName;
    const events: MarineEvent[] = [];
    for (const event of location.events as unknown[]) {
      if (!isRecord(event)) continue;
      const status = readStatus(event.status);
      if (status === 'ended') continue;
      events.push({ name: englishText(event.name) ?? UNNAMED_EVENT, status });
    }
    if (events.length > 0) parts.push({ name: partName, events });
  }
  return parts;
}

const OFFSET_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;

/**
 * The status texts of the zone's forecasts. One text for the whole zone stands alone; where the parts differ, each text
 * has the name of its part.
 */
function readStatements(regularForecast: unknown): string[] {
  if (!isRecord(regularForecast) || !Array.isArray(regularForecast.locations)) return [];
  const read = (regularForecast.locations as unknown[]).filter(isRecord).map((location) => ({
    name: plainPublishedText(englishText(location.name)),
    text: plainPublishedText(englishText(location.statusStatement))
  }));
  const shared = read.every(({ text }) => text === read[0].text);
  const texts = read.flatMap(({ name, text }) =>
    text === undefined ? [] : [shared || name === undefined ? text : `${name}: ${text}`]);
  return [...new Set(texts)];
}

/**
 * The instant of an ISO string that carries `Z` or a numeric offset and parses; `undefined`
 * otherwise. A naive time is not a UTC time, and is never read in the server's zone (G162, I9).
 */
function readUpdated(value: unknown): number | undefined {
  if (typeof value !== 'string' || !OFFSET_INSTANT.test(value)) return undefined;
  // `Date.parse` reads 29 February 2026 as 1 March (G355).
  if (!isCalendarDate(value.slice(0, 10))) return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
}

const utcText = (ms: number): string => `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

/**
 * The zones that apply to the point, nearest first (feed order on a tie), each with the events not
 * ended. A zone with no usable geometry, or beyond `MARINE_ZONE_MATCH_KM`, is left out.
 */
export function matchMarineZones(
  latitude: number,
  longitude: number,
  features: readonly GeoMetMarineFeature[]
): MatchedMarineZone[] {
  const matched: Array<{ zone: MatchedMarineZone; order: number }> = [];
  features.forEach((feature, order) => {
    if (!isRecord(feature)) return;
    const polygons = readPolygons(feature.geometry);
    if (polygons.length === 0) return;
    const distanceKm = distanceToZoneKm(latitude, longitude, polygons);
    if (!(distanceKm <= MARINE_ZONE_MATCH_KM)) return;
    const properties = isRecord(feature.properties) ? feature.properties : {};
    const area = isRecord(properties.area) ? properties.area : undefined;
    const name = englishText(area?.value) ?? UNNAMED_ZONE;
    const updatedMs = readUpdated(properties.lastUpdated);
    const statements = readStatements(properties.regularForecast);
    matched.push({
      order,
      zone: {
        name,
        distanceKm,
        updated: updatedMs === undefined ? undefined : utcText(updatedMs),
        updatedMs,
        parts: readParts(properties.warnings, name),
        statements,
        forecastsStopped: statements.some((text) => FORECASTS_STOPPED.test(text))
      }
    });
  });
  matched.sort((a, b) => a.zone.distanceKm - b.zone.distanceKm || a.order - b.order);
  return matched.map((entry) => entry.zone);
}

/** True for a failed read or any matched zone: the one place a handler decides SCOPE and NO-CHECK. */
export function hasMarineSection(result: MarineReadResult): boolean {
  return !result.ok || result.zones.length > 0;
}

export const MARINE_HEAD = '## Marine warnings — Environment Canada';
export const MARINE_FAIL =
  '⚠️ Environment Canada marine warnings could not be read — if this point is on or near Canadian waters, this is not an all-clear.';
export const MARINE_ATTRIBUTION =
  '*Marine warnings: Environment and Climate Change Canada (MSC GeoMet), shown unaltered.*';
export const MARINE_NEAR_OUTLINE =
  "*Matched within 10 km of this zone's outline; the point is outside it.*";

/**
 * A point closer than this to an outline is on it: a point on a border two zones share is inside one
 * and a rounding error outside the other, and "the point is outside it" would read as a distance.
 */
export const MARINE_ON_OUTLINE_KM = 0.01;

function statusSuffix(status: MarineEventStatus): string {
  if (status === 'in-effect') return '';
  if (status === 'unpublished') return ' (status not published)';
  return ` (status: ${status.other})`;
}

/** The lines for a zone with no warning on its page. Only a page of the last day, of a zone with forecasts, shows that none is in effect. */
function noWarningLines(zone: MatchedMarineZone, updated: string | undefined, nowMs: number): string[] {
  const { name, updatedMs } = zone;
  const age = updatedMs === undefined ? Infinity : nowMs - updatedMs;
  const isCurrent = age >= -MARINE_CLOCK_SKEW_MS && age <= MARINE_PAGE_OLD_AFTER_MS;
  const page = `Environment Canada's marine page for ${name}`;
  const says = zone.statements.join(' / ');
  if (zone.forecastsStopped) {
    const time = updated === undefined ? 'update time not published' : `updated ${updated}`;
    return [`${page} (${time}) lists no marine warning, but that does not show whether one applies now. The page says: ${says}`];
  }
  const unknown = 'so it does not show whether a marine warning is in effect now.';
  return [
    isCurrent
      ? `No marine warning is in effect for ${name} on Environment Canada's marine page (updated ${updated}).`
      : updated === undefined
        ? `${page} has no readable update time, ${unknown}`
        : age < 0
          ? `${page} has an update time that is still ahead (${updated}), ${unknown}`
          : `${page} was last updated ${updated}, ${unknown}`,
    ...(zone.statements.length === 0 ? [] : [`Environment Canada says on that page: ${says}`])
  ];
}

function formatZone(zone: MatchedMarineZone, timeFormat: TimeFormat, nowMs: number): string {
  const updated = zone.updated?.replace(/\d{2}:\d{2}/, (time) => clockText(time, timeFormat));
  const lines: string[] = [`### ${zone.name}`];
  if (zone.distanceKm >= MARINE_ON_OUTLINE_KM) lines.push(MARINE_NEAR_OUTLINE);
  const events = zone.parts.flatMap((part) =>
    part.events.map((event) => `- **${event.name}** — ${part.name}${statusSuffix(event.status)}`)
  );
  if (events.length === 0) {
    lines.push(...noWarningLines(zone, updated, nowMs));
  } else {
    lines.push(events.join('\n'));
    lines.push(
      updated === undefined
        ? '*Environment Canada marine page for this zone: update time not published.*'
        : `*Environment Canada marine page for this zone updated ${updated}.*`
    );
  }
  return lines.join('\n\n');
}

/**
 * The marine section, or `''` for a successful read with no zone. Every line is its own paragraph or
 * list item (G233); the text ends with one blank line.
 */
export function formatMarineSection(
  result: MarineReadResult,
  options: { attribution: boolean; timeFormat: TimeFormat; nowMs?: number }
): string {
  if (!hasMarineSection(result)) return '';
  const blocks: string[] = [MARINE_HEAD];
  if (result.ok) {
    for (const zone of result.zones) blocks.push(formatZone(zone, options.timeFormat, options.nowMs ?? Date.now()));
  } else {
    blocks.push(MARINE_FAIL);
  }
  if (options.attribution) blocks.push(MARINE_ATTRIBUTION);
  return `${blocks.join('\n\n')}\n\n`;
}
