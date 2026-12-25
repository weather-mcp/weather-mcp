/**
 * MET Norway's MetAlerts list: read one body, and group its entries for a place (pure, no I/O).
 *
 * Contract data, so nothing is dropped without a word. A damaged entry stays an entry, an entry whose
 * outline cannot be used goes to a group of its own, and an entry is out of force only on a known sign:
 * the level green, the type `Cancel`, or one of the four CAP words for a message that is not real.
 *
 * An end arrives as a green `Update` that can still have the severity `Severe`, so the colour decides
 * and the severity does not (recorded 2026-12-25: 13 of 568 entries, all "cancelled" or "downgraded").
 *
 * An entry whose interval has ended stays in the list, with its times. The list is at most 30 minutes
 * old, and to hide a warning because of a time is the unsafe side.
 */

import { capTestWord } from './capTestWord.js';
import { pointInAnyRing, type Ring } from './pointInPolygon.js';

/** The most entries that are read. The 30-day list had 568; the list that is read had 21. */
export const METALERTS_MAX_FEATURES = 500;

export type MetAlertsColour = 'red' | 'orange' | 'yellow' | 'green';

const COLOURS: readonly MetAlertsColour[] = ['red', 'orange', 'yellow', 'green'];

export interface MetAlertsEntry {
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
  /** The usable outer rings, `[lat, lon]`. */
  rings: readonly Ring[];
  /** Whether every part of the outline could be used, and there was at least one. */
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
  return colour === 'green' || properties.type === 'Cancel' ? 'ended' : 'inForce';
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
  return new Set(ring.map(point => point.join())).size < 3 ? undefined : ring;
}

/** The outer rings only. A hole is not subtracted, which is the cautious side; none was seen. */
function readOutline(geometry: unknown): Pick<MetAlertsEntry, 'rings' | 'outlineComplete'> {
  const { type, coordinates } = record(geometry);
  const polygons: unknown[] =
    type === 'Polygon' ? [coordinates] : type === 'MultiPolygon' && Array.isArray(coordinates) ? coordinates : [];
  const outer = polygons.map(polygon => (Array.isArray(polygon) ? readRing(polygon[0]) : undefined));
  const rings = outer.filter((ring): ring is Ring => ring !== undefined);
  return { rings, outlineComplete: rings.length > 0 && rings.length === outer.length };
}

function readEntry(value: unknown): MetAlertsEntry {
  const feature = record(value);
  const properties = record(feature.properties);
  const interval = record(feature.when).interval;
  const times: unknown[] = Array.isArray(interval) ? interval : [];
  const colour = colourOf(properties);
  return {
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
    state: stateOf(properties, colour),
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

/** Whether the bounding box of a ring touches the box, edges included. */
function touches(ring: Ring, box: MetAlertsBox): boolean {
  // `some`, not `Math.max(...)`: a long ring would overflow the call stack.
  return (
    ring.some(([lat]) => lat >= box.minLat) && ring.some(([lat]) => lat <= box.maxLat) &&
    ring.some(([, lon]) => lon >= box.minLon) && ring.some(([, lon]) => lon <= box.maxLon)
  );
}

/**
 * The entries that matter for a point in the box of its place. An entry that is drawn whole and away
 * from the place is on the mainland or far off, and is in no group.
 *
 * Neither box is near 180 degrees, so the plain ring test is enough (G205).
 */
export function groupMetAlerts(
  entries: readonly MetAlertsEntry[],
  box: MetAlertsBox,
  latitude: number,
  longitude: number
): MetAlertsGroups {
  const groups: MetAlertsGroups = { over: [], uncertain: [], around: [], ended: [] };
  for (const entry of entries) {
    const where = pointInAnyRing(latitude, longitude, entry.rings)
      ? 'over'
      : !entry.outlineComplete
        ? 'uncertain'
        : entry.rings.some(ring => touches(ring, box))
          ? 'around'
          : undefined;
    if (where !== undefined) {
      groups[entry.state === 'inForce' ? where : 'ended'].push(entry);
    }
  }
  return groups;
}
