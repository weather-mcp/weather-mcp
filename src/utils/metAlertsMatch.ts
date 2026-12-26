/**
 * MET Norway's MetAlerts list: read one body, and group its entries for a place (pure, no I/O).
 *
 * Contract data, so nothing is dropped without a word. A damaged entry stays an entry, an entry whose
 * outline cannot be used goes to a group of its own, and an entry is out of force only on a known sign:
 * the level green, or one of the four CAP words for a message that is not real. The type `Cancel` alone
 * is not one (G371): such an entry stays in force and is marked.
 *
 * An end arrives as a green `Update` that can still have the severity `Severe`, so the colour decides
 * and the severity does not (recorded 2026-12-25: 13 of 568 entries, all "cancelled" or "downgraded").
 *
 * An entry whose interval has ended stays in the list, with its times. The list is at most 30 minutes
 * old, and to hide a warning because of a time is the unsafe side.
 */

import { capTestWord } from './capTestWord.js';
import { capInstantMs } from './capTime.js';
import { distanceToRingKm, pointInAnyRing, type Ring } from './pointInPolygon.js';

/** The most entries that are read. The 30-day list had 568; the list that is read had 21. */
export const METALERTS_MAX_FEATURES = 5000;

/**
 * A list made longer ago than this is named as old. Normally it is less than about 31 minutes old: it is
 * made up to 37 seconds before it is served (ten answers, 2026-12-25) and held here for 30 minutes at most.
 */
const METALERTS_MAX_AGE_MS = 3 * 60 * 60 * 1000;

export type MetAlertsColour = 'red' | 'orange' | 'yellow' | 'green';

const COLOURS: readonly MetAlertsColour[] = ['red', 'orange', 'yellow', 'green'];

export interface MetAlertsEntry {
  /** The CAP identifier, as MeteoAlarm has it too. */
  id?: string;
  title?: string;
  event?: string;
  area?: string;
  severity?: string;
  certainty?: string;
  description?: string;
  instruction?: string;
  consequences?: string;
  /** Absent when no level could be read. Such an entry is in force. */
  colour?: MetAlertsColour;
  from?: string;
  /** The end of the interval. Named as `compareByColourThenSeverity` reads it. */
  expires?: string;
  state: 'inForce' | 'ended' | 'test';
  /** In force by its level, although its type is `Cancel`. */
  sentAsCancel?: true;
  /** The outer rings that could be read, `[lat, lon]`, one with no area included: a point on it still matches. */
  rings: readonly Ring[];
  /** Whether every part of the outline could be used and encloses an area, and there was at least one. */
  outlineComplete: boolean;
}

export interface MetAlertsList {
  entries: readonly MetAlertsEntry[];
  /** More entries came than are read. */
  trimmed: boolean;
  /** When MET Norway made the list, as published. */
  updated?: string;
}

/** Inclusive on all four edges. */
export interface MetAlertsBox {
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
}

export interface MetAlertsGroups {
  /** In force and drawn over the point. */
  over: MetAlertsEntry[];
  /** In force with no usable outline, or with a damaged part and no match: it may apply to the point. */
  uncertain: MetAlertsEntry[];
  /** In force, drawn at the place but not over the point. */
  around: MetAlertsEntry[];
  /** Cancelled, downgraded or test messages for the point, the place, or an area that cannot be read. */
  ended: MetAlertsEntry[];
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

function colourWord(value: unknown): MetAlertsColour | undefined {
  const word = text(value)?.trim().toLowerCase();
  return COLOURS.find(colour => colour === word);
}

/**
 * The colour of `awareness_level` ("2; yellow; Moderate"), else of `riskMatrixColor`. Green ends a
 * warning, so the second field may say green only when the first one is absent, not when it is damaged.
 */
function colourOf(properties: Record<string, unknown>): MetAlertsColour | undefined {
  const level = properties.awareness_level;
  const first = colourWord(text(level)?.split(';')[1]);
  if (first !== undefined) {
    return first;
  }
  const second = colourWord(properties.riskMatrixColor);
  return second === 'green' && level !== undefined && level !== null ? undefined : second;
}

function stateOf(properties: Record<string, unknown>, colour: MetAlertsColour | undefined): MetAlertsEntry['state'] {
  if (capTestWord(properties.status) !== undefined) {
    return 'test';
  }
  return colour === 'green' ? 'ended' : 'inForce';
}

type Position = Ring[number];

/**
 * Whether `point` is on the line through `a` and `b`, but for rounding. Decimal coordinates are not exact in
 * binary, so the midpoint of a sloping edge can miss the line by a last digit. Each difference of two
 * coordinates is wrong by about one rounding step of the larger one, so the slack is a few such steps times
 * the length: less than a millimetre on the ground.
 */
function onLine([lat, lon]: Position, a: Position, b: Position): boolean {
  const dLat = b[0] - a[0];
  const dLon = b[1] - a[1];
  const size = Math.max(Math.abs(lat), Math.abs(lon), Math.abs(a[0]), Math.abs(a[1]), Math.abs(b[0]), Math.abs(b[1]));
  const slack = 4 * Number.EPSILON * size * (Math.abs(dLat) + Math.abs(dLon));
  return Math.abs(dLon * (lat - a[0]) - dLat * (lon - a[1])) <= slack;
}

/** Whether the point is on an edge of the ring. `pointInRing` accepts exact equality only. */
function onEdge(point: Position, ring: Ring): boolean {
  const between = (value: number, one: number, other: number): boolean =>
    value >= Math.min(one, other) && value <= Math.max(one, other);
  return ring.some((a, index) => {
    const b = ring[(index + 1) % ring.length];
    return between(point[0], a[0], b[0]) && between(point[1], a[1], b[1]) && onLine(point, a, b);
  });
}

/**
 * Whether the ring encloses no area, but for rounding: all positions on one line, a ring that goes out and
 * back over a corner, or two equal halves drawn in opposite directions. It is damaged, so it proves neither
 * where the warning applies nor where it does not. The slack is that of `onLine`, once for each triangle.
 */
export function hasNoArea(ring: Ring): boolean {
  let area = 0;
  let slack = 0;
  for (let index = 2; index < ring.length; index++) {
    const [lat0, lon0] = ring[0];
    const [a, b] = [ring[index - 1], ring[index]];
    const [aLat, aLon, bLat, bLon] = [a[0] - lat0, a[1] - lon0, b[0] - lat0, b[1] - lon0];
    const size = Math.max(...[lat0, lon0, ...a, ...b].map(Math.abs));
    area += aLon * bLat - aLat * bLon;
    slack += 4 * Number.EPSILON * size * (Math.abs(aLat) + Math.abs(aLon) + Math.abs(bLat) + Math.abs(bLon));
  }
  return Math.abs(area) <= slack;
}

/** One outer ring from GeoJSON's `[lon, lat]` to `[lat, lon]`; undefined when any position cannot be used. */
function readRing(value: unknown): Ring | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const ring: Array<[number, number]> = [];
  for (const position of value as unknown[]) {
    const [lon, lat]: unknown[] = Array.isArray(position) ? position : [];
    if (
      typeof lat !== 'number' || typeof lon !== 'number' ||
      !(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180)
    ) {
      return undefined;
    }
    ring.push([lat, lon]);
  }
  return ring;
}

/** The outer rings only. A hole is not subtracted, which is the cautious side; none was seen. */
function readOutline(geometry: unknown): Pick<MetAlertsEntry, 'rings' | 'outlineComplete'> {
  const { type, coordinates } = record(geometry);
  const polygons: unknown[] =
    type === 'Polygon' ? [coordinates] : type === 'MultiPolygon' && Array.isArray(coordinates) ? coordinates : [];
  const outer = polygons.map(polygon => (Array.isArray(polygon) ? readRing(polygon[0]) : undefined));
  const rings = outer.filter((ring): ring is Ring => ring !== undefined);
  return { rings, outlineComplete: rings.length > 0 && rings.length === outer.length && !rings.some(hasNoArea) };
}

function readEntry(value: unknown): MetAlertsEntry {
  const feature = record(value);
  const properties = record(feature.properties);
  const interval = record(feature.when).interval;
  const times: unknown[] = Array.isArray(interval) ? interval : [];
  const colour = colourOf(properties);
  const state = stateOf(properties, colour);
  return {
    id: text(properties.id),
    title: text(properties.title),
    event: text(properties.eventAwarenessName) ?? text(properties.event),
    area: text(properties.area),
    severity: text(properties.severity),
    certainty: text(properties.certainty),
    description: text(properties.description),
    instruction: text(properties.instruction),
    consequences: text(properties.consequences),
    colour,
    from: text(times[0]),
    expires: text(times[1]),
    state,
    ...(state === 'inForce' && properties.type === 'Cancel' ? { sentAsCancel: true } : {}),
    ...readOutline(feature.geometry)
  };
}

/** The list in one body, or undefined when the body holds no list: that is a failure, never "no warnings". */
export function readMetAlerts(body: unknown): MetAlertsList | undefined {
  const { features, lastChange } = record(body);
  if (!Array.isArray(features)) {
    return undefined;
  }
  return {
    entries: (features as unknown[]).slice(0, METALERTS_MAX_FEATURES).map(readEntry),
    trimmed: features.length > METALERTS_MAX_FEATURES,
    updated: text(lastChange)
  };
}

/**
 * Whether a list is still renewed, by the time at which it was made. A time ahead of this computer's clock is
 * not old, because that clock may be wrong. Asked at each call and never kept with the list (G6).
 */
export function metAlertsAge(updated: string | undefined, nowMs: number): 'current' | 'old' | 'unknown' {
  const madeMs = capInstantMs(updated);
  if (madeMs === undefined) {
    return 'unknown';
  }
  return nowMs - madeMs > METALERTS_MAX_AGE_MS ? 'old' : 'current';
}

/** An outline as both warning lists give it: the rings that could be read, and whether those are all of it. */
export interface WarningOutline {
  rings?: readonly Ring[];
  outlineComplete?: boolean;
}

/**
 * Where a warning is drawn: over the point (edges included), away from it, or `uncertain` when it is not drawn
 * over the point but a part of its outline is missing or damaged, so that it may apply there (G8).
 *
 * No outline that is read here is near 180 degrees, so the plain ring test is enough (G205).
 */
export function placeOf(
  { rings = [], outlineComplete }: WarningOutline,
  latitude: number,
  longitude: number
): 'over' | 'uncertain' | 'elsewhere' {
  if (pointInAnyRing(latitude, longitude, rings) || rings.some(ring => onEdge([latitude, longitude], ring))) {
    return 'over';
  }
  return outlineComplete === true ? 'elsewhere' : 'uncertain';
}

/**
 * Whether an edge of the outline is at most `km` kilometres from the point, the limit included.
 *
 * Ask `placeOf` first, and this only for `elsewhere`. The distance is to the edge from both sides, so deep inside
 * a large area the answer is false, and an outline that is not whole proves nothing about the parts it lacks.
 */
export function isWithinKm({ rings = [] }: WarningOutline, latitude: number, longitude: number, km: number): boolean {
  return rings.some(ring => distanceToRingKm(latitude, longitude, ring) <= km);
}

/** Whether the bounding box of a ring touches the box, edges included. */
export function touches(ring: Ring, box: MetAlertsBox): boolean {
  // `some`, not `Math.max(...)`: a long ring would overflow the call stack.
  return (
    ring.some(([lat]) => lat >= box.minLat) && ring.some(([lat]) => lat <= box.maxLat) &&
    ring.some(([, lon]) => lon >= box.minLon) && ring.some(([, lon]) => lon <= box.maxLon)
  );
}

/**
 * The entries that matter for a point in the box of its place. An entry that is drawn whole and away
 * from the place is on the mainland or far off, and is in no group.
 */
export function groupMetAlerts(
  entries: readonly MetAlertsEntry[],
  box: MetAlertsBox,
  latitude: number,
  longitude: number
): MetAlertsGroups {
  const groups: MetAlertsGroups = { over: [], uncertain: [], around: [], ended: [] };
  for (const entry of entries) {
    const drawn = placeOf(entry, latitude, longitude);
    const where =
      drawn !== 'elsewhere' ? drawn : entry.rings.some(ring => touches(ring, box)) ? 'around' : undefined;
    if (where !== undefined) {
      groups[entry.state === 'inForce' ? where : 'ended'].push(entry);
    }
  }
  return groups;
}
