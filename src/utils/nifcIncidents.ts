/**
 * Pure selection of the fires NIFC reports without a mapped outline (get_wildfire_info).
 *
 * The outline layer (perimeters) answers for fires that have a mapped edge; the
 * incident-location layer answers for every reported fire, with a point of origin. A
 * report whose IRWIN id belongs to any outline in the answer is measured to that outline
 * already, so it is left out here. What remains is split into named fires (10 acres or
 * more) and counted ones (under 10 acres, or no size). No I/O, no logging.
 *
 * A truncated outline page only leaves more reports in, never fewer, so a trimmed outline
 * set is safe for exclusion (G8). It also makes no nearest claim here: the caller must read
 * the truncation flag of both layers before it says "no fire" or "the nearest".
 *
 * It also joins the pages of a search that needs two boxes at the 180 degree line, and holds the
 * rule for a long-unreported fire (old, small, no containment figure), which sets no danger level;
 * the caller must still name that fire.
 *
 * And it holds the one rule for an outline's type (`outlineFireType`), read from the outline's own
 * category and the incident rows with the same id. Only a prescribed burn may be left out of a
 * danger level: a fire of unknown type is assessed as a wildfire.
 */

import type {
  FirePerimeterFeature,
  IncidentLocationFeature,
  NIFCIncidentResponse,
  NIFCQueryResponse
} from '../types/wildfire.js';
import { calculateDistance } from './distance.js';
import { displayValue } from './displayBanding.js';
import { singleLineText } from './upstreamText.js';

/** Reports of at least this many acres (at one decimal) are listed by name. This server's own limit. */
export const NAMED_REPORT_MIN_ACRES = 10;

/**
 * Parse NIFC's `attr_PercentContained` into a containment percentage, or
 * `null` meaning "NIFC published no usable containment for this incident".
 *
 * `0` is a real reading and `null` is a sentinel. Both occur live — 11 and 50
 * rows respectively in a 200-feature sample of the current perimeters layer —
 * and only the second is absence. A truthy guard suppresses both, which is the
 * defect this replaces.
 *
 * Out-of-range values take the same path as absent ones, and are not clamped.
 * A `150` is not a containment percentage; clamping it would print a figure
 * NIFC never published *and* exclude the fire from the assessment — the less
 * cautious reading of garbage.
 *
 * A `null` containment still counts as uncontained: an unknown containment is
 * not evidence of containment. The one exception is a long-unreported fire
 * (`isLongUnreported`), which sets no danger level.
 */
export function parseContainment(raw: unknown): number | null {
  return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 && raw <= 100
    ? raw
    : null;
}

/**
 * True when the containment *displays* as 100% (99.5 and up): the figure is printed with no decimals.
 * The one rule for "contained", for the danger level and for the place of an outline that has none.
 * `null` is not contained: a missing figure is not evidence of containment.
 */
export function isShownContained(containment: number | null): boolean {
  return containment !== null && displayValue(containment, 0) >= 100;
}

/**
 * Parse NIFC's reported point of origin, or `null` when either coordinate is
 * unusable.
 *
 * Usable means finite, in coordinate range, and **non-zero**. No incident in
 * NIFC's covered set (US, PR, VI, GU) can sit on the equator or the prime
 * meridian, so a `0` is a second "not recorded" encoding beside `null`
 * (GOTCHAS G56), not a coordinate. Treating it as one would measure the fire
 * thousands of km away and drop it at the radius filter; treating it as absent
 * keeps the fire listed as unlocated, the cautious direction.
 */
export function parseOrigin(rawLat: unknown, rawLon: unknown): { latitude: number; longitude: number } | null {
  if (typeof rawLat !== 'number' || typeof rawLon !== 'number') return null;
  if (!Number.isFinite(rawLat) || !Number.isFinite(rawLon)) return null;
  if (rawLat === 0 || rawLon === 0) return null;
  if (rawLat < -90 || rawLat > 90 || rawLon < -180 || rawLon > 180) return null;
  return { latitude: rawLat, longitude: rawLon };
}

/**
 * The first acreage field that is a finite number greater than zero, or `null`
 * meaning "NIFC published no size". Zero is absent here, unlike containment: a
 * mapped perimeter of zero area is not a reading, it is a second "not
 * recorded" encoding (GOTCHAS G56). The old `|| 0` printed `0 acres`.
 */
export function parseAcres(candidates: unknown[]): number | null {
  for (const raw of candidates) {
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw;
  }
  return null;
}

/**
 * NIFC's discovery timestamp (epoch ms) as a `Date`, or `null` meaning "NIFC
 * published no discovery date". Epoch `0` is absent, not 1 January 1970: no
 * current incident was discovered then. A finite value outside the `Date`
 * range (e.g. `Number.MAX_VALUE`) is absent too. The old fallback was
 * `new Date()`, which printed today's date and `Days Active: 0`.
 */
export function parseDiscoveryDate(raw: unknown): Date | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return null;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** A fire discovered more than this many whole days ago may be long unreported. This server's own limit. */
export const LONG_UNREPORTED_MIN_DAYS = 30;

/** A fire that displays as under this many acres (no decimals) may be long unreported. This server's own limit. */
export const LONG_UNREPORTED_MAX_ACRES = 1000;

/**
 * Whole days from `date` to `nowMs`, rounded down. This is the count `**Days Active:**` prints.
 * A date after `nowMs` gives a negative count.
 */
export function wholeDaysSince(date: Date, nowMs: number): number {
  return Math.floor((nowMs - date.getTime()) / 86_400_000);
}

/**
 * The largest usable size among the candidates (finite and above zero, as in `parseAcres`),
 * or `null` when none is usable. The rule tests this size, so a small figure cannot hide a
 * large one.
 */
export function largestAcres(candidates: unknown[]): number | null {
  let largest: number | null = null;
  for (const raw of candidates) {
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0 && (largest === null || raw > largest)) {
      largest = raw;
    }
  }
  return largest;
}

/**
 * True when a fire has no containment figure, was discovered more than 30 whole days ago,
 * and is known to be under 1,000 acres. Such a fire sets no danger level.
 *
 * Both limits are this server's own heuristics, not NIFC's. Every doubt returns `false`:
 * a figure (even 0), a missing or future discovery date, an unknown size, or 1,000 acres or
 * more keeps today's behaviour. A future date gives a negative day count, so it fails the
 * day test without a check of its own. The size is read as it displays, with no decimals.
 *
 * A missing figure is not evidence that a fire is out, so the caller must still name the
 * fire and say that no level was set for it.
 */
export function isLongUnreported(fire: FireAgeFacts, nowMs: number): boolean {
  return fire.discoveryDate !== null && fire.acres !== null && !keepsLevel(fire, nowMs);
}

/**
 * An IRWIN id as a comparison key: a string, trimmed, braces removed, lower case. `null` when
 * it is not a string or nothing is left. The two layers write the same id with and without braces.
 */
export function normalizeIrwinId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const id = raw.trim().replace(/[{}]/g, '').trim().toLowerCase();
  return id.length > 0 ? id : null;
}

/** The usable IRWIN ids of an outline, from both of its id fields. */
export function outlineIrwinIds(outline: FirePerimeterFeature): string[] {
  const attrs: Record<string, unknown> = isPlainObject(outline?.attributes) ? outline.attributes : {};
  return [attrs.attr_IrwinID, attrs.poly_IRWINID]
    .map(normalizeIrwinId)
    .filter((id): id is string => id !== null);
}

/** The values of one fire that the long-unreported rule reads. */
export interface FireAgeFacts {
  containment: number | null;
  discoveryDate: Date | null;
  acres: number | null;
}

/**
 * What the incident list says about each IRWIN id, planned burns left out. A fire in both layers is
 * shown once, with its outline, but the two rows can disagree, so the incident row still counts as
 * evidence (`keepsLevel`).
 */
export function incidentFactsById(incidents: readonly IncidentLocationFeature[]): Map<string, FireAgeFacts[]> {
  const byId = new Map<string, FireAgeFacts[]>();
  for (const incident of incidents) {
    const attrs: Record<string, unknown> = isPlainObject(incident?.attributes) ? incident.attributes : {};
    const id = normalizeIrwinId(attrs.IrwinID);
    if (id === null || categoryOf(attrs.IncidentTypeCategory) === 'RX') continue;
    const facts: FireAgeFacts = {
      containment: parseContainment(attrs.PercentContained),
      discoveryDate: parseDiscoveryDate(attrs.FireDiscoveryDateTime),
      acres: parseAcres([attrs.IncidentSize])
    };
    byId.set(id, [...(byId.get(id) ?? []), facts]);
  }
  return byId;
}

/**
 * The usable categories of each IRWIN id's incident rows, in row order. A row with no usable id or
 * no usable category adds nothing.
 */
export function incidentCategoriesById(incidents: readonly IncidentLocationFeature[]): Map<string, string[]> {
  const byId = new Map<string, string[]>();
  for (const incident of incidents) {
    const attrs: Record<string, unknown> = isPlainObject(incident?.attributes) ? incident.attributes : {};
    const id = normalizeIrwinId(attrs.IrwinID);
    const category = categoryOf(attrs.IncidentTypeCategory);
    if (id === null || category === null) continue;
    byId.set(id, [...(byId.get(id) ?? []), category]);
  }
  return byId;
}

/** The reported point of origin of an incident row, or `null` when it has no usable one. */
function incidentPoint(incident: IncidentLocationFeature): ReturnType<typeof parseOrigin> {
  const geometry: Record<string, unknown> = isPlainObject(incident?.geometry) ? incident.geometry : {};
  const attrs: Record<string, unknown> = isPlainObject(incident?.attributes) ? incident.attributes : {};
  return parseOrigin(geometry.y, geometry.x) ?? parseOrigin(attrs.InitialLatitude, attrs.InitialLongitude);
}

/**
 * The place of a fire whose outline row has no usable place: the nearest reported point, inside the
 * radius, of the incident rows with one of its ids. `selectReportedFires` leaves those rows out,
 * because the fire is listed with its outline. `null` when there is none: a point beyond the radius
 * must not take a fire out of the answer that is in it today.
 */
export function reportedPointOfOutline(
  irwinIds: readonly string[],
  incidents: readonly IncidentLocationFeature[],
  latitude: number,
  longitude: number,
  radius: number
): { latitude: number; longitude: number; distance: number } | null {
  let nearest: { latitude: number; longitude: number; distance: number } | null = null;
  for (const incident of incidents) {
    const id = normalizeIrwinId(isPlainObject(incident?.attributes) ? incident.attributes.IrwinID : null);
    if (id === null || !irwinIds.includes(id)) continue;
    const point = incidentPoint(incident);
    if (point === null) continue;
    const distance = calculateDistance(latitude, longitude, point.latitude, point.longitude);
    if (distance <= radius && (nearest === null || distance < nearest.distance)) {
      nearest = { ...point, distance };
    }
  }
  return nearest;
}

/** What a mapped fire is, and whether the incident list overrode a prescribed-burn label. */
export interface OutlineFireType {
  type: 'Wildfire' | 'Prescribed Fire' | 'Unknown';
  isComplex: boolean;
  overridesBurn: boolean;
}

/**
 * The type of a mapped fire, from its own category and the categories of the incident rows with
 * the same id (empty when there is none, or when the list was not read).
 *
 * An outline that says `WF` or `CX` is believed. Otherwise a `WF` or `CX` in any row decides, `CX`
 * first. No row may turn an outline into a prescribed burn, because that would remove its level.
 */
export function outlineFireType(category: unknown, incidentCategories: readonly string[]): OutlineFireType {
  const own = categoryOf(category);
  if (own === 'WF' || own === 'CX') {
    return { type: 'Wildfire', isComplex: own === 'CX', overridesBurn: false };
  }
  const isBurn = own === 'RX';
  const isComplex = incidentCategories.includes('CX');
  if (isComplex || incidentCategories.includes('WF')) {
    return { type: 'Wildfire', isComplex, overridesBurn: isBurn };
  }
  return { type: isBurn ? 'Prescribed Fire' : 'Unknown', isComplex: false, overridesBurn: false };
}

/**
 * True when one usable value contradicts "old, small and with no containment figure": any
 * containment figure, 1,000 acres or more, or a discovery 30 days ago or newer (a future date
 * included). A missing value contradicts nothing.
 */
export function keepsLevel(facts: FireAgeFacts, nowMs: number): boolean {
  return facts.containment !== null
    || (facts.acres !== null && displayValue(facts.acres, 0) >= LONG_UNREPORTED_MAX_ACRES)
    || (facts.discoveryDate !== null && wholeDaysSince(facts.discoveryDate, nowMs) <= LONG_UNREPORTED_MIN_DAYS);
}

/** One reported fire, with every value already decided usable or `null`. */
export interface ReportedFire {
  name: string;
  /** Km to the reported point of origin, or `null` when the row has no usable point. */
  distance: number | null;
  acres: number | null;
  containment: number | null;
  discoveryDate: Date | null;
  /** Category `CX`. */
  isComplex: boolean;
  /** False when the category is missing or not one this server knows (`WF`, `CX`). */
  typeReported: boolean;
}

export interface ReportedFireSelection {
  /** 10 acres or more at one decimal, nearest first, unlocated last in upstream order. */
  named: ReportedFire[];
  /** Under 10 acres or no size, same order. */
  small: ReportedFire[];
}

export interface SelectReportedFiresInput {
  latitude: number;
  longitude: number;
  radius: number;
  outlines: readonly FirePerimeterFeature[];
  incidents: readonly IncidentLocationFeature[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** An incident category as a comparison key: trimmed, upper case, `null` when there is none. */
function categoryOf(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const category = raw.trim().toUpperCase();
  return category.length > 0 ? category : null;
}

function byDistance(a: ReportedFire, b: ReportedFire): number {
  if (a.distance === null && b.distance === null) return 0;
  if (a.distance === null) return 1;
  if (b.distance === null) return -1;
  return a.distance - b.distance;
}

/**
 * The incident rows that have no mapped outline in the answer, inside the radius, split by size.
 * Never throws on a malformed row: a row with no readable attributes is an unsized, unlocated report.
 */
export function selectReportedFires(input: SelectReportedFiresInput): ReportedFireSelection {
  const { latitude, longitude, radius, outlines, incidents } = input;

  // IDs of every outline in the answer, before any radius test: a fire whose outline lies
  // beyond the radius is measured to that outline, not reported here.
  const outlineIds = new Set<string>();
  for (const outline of outlines) {
    for (const id of outlineIrwinIds(outline)) outlineIds.add(id);
  }

  const named: ReportedFire[] = [];
  const small: ReportedFire[] = [];

  for (const incident of incidents) {
    const attrs: Record<string, unknown> = isPlainObject(incident?.attributes) ? incident.attributes : {};

    const category = categoryOf(attrs.IncidentTypeCategory);
    if (category === 'RX') continue;

    const id = normalizeIrwinId(attrs.IrwinID);
    if (id !== null && outlineIds.has(id)) continue;

    const point = incidentPoint(incident);
    const distance = point ? calculateDistance(latitude, longitude, point.latitude, point.longitude) : null;
    if (distance !== null && distance > radius) continue;

    const acres = parseAcres([attrs.IncidentSize]);
    const report: ReportedFire = {
      name: singleLineText(attrs.IncidentName) ?? 'Unknown Fire',
      distance,
      acres,
      containment: parseContainment(attrs.PercentContained),
      discoveryDate: parseDiscoveryDate(attrs.FireDiscoveryDateTime),
      isComplex: category === 'CX',
      typeReported: category === 'WF' || category === 'CX'
    };

    if (acres !== null && displayValue(acres, 1) >= NAMED_REPORT_MIN_ACRES) {
      named.push(report);
    } else {
      small.push(report);
    }
  }

  named.sort(byDistance);
  small.sort(byDistance);
  return { named, small };
}

/**
 * Put the rows of several pages together, in page order. A row is dropped only when a row of an
 * earlier page has the same key; a `null` key is never a repeat. Repeats inside one page stay.
 */
function joinRows<T>(pages: ReadonlyArray<{ features: T[] }>, keyOf: (row: T) => string | null): T[] {
  const earlier = new Set<string>();
  const joined: T[] = [];
  for (const page of pages) {
    const keys = page.features.map(keyOf);
    page.features.forEach((row, i) => {
      const key = keys[i];
      if (key === null || !earlier.has(key)) joined.push(row);
    });
    for (const key of keys) {
      if (key !== null) earlier.add(key);
    }
  }
  return joined;
}

/**
 * An outline's identity across pages: its whole content, rings included. Each page is cached by
 * itself, so two pages can hold different versions of one fire. Both versions stay: an older copy
 * outside the radius must not hide a newer one that has grown into it. That shows too much and
 * never too little. `null` when the row has no finite `OBJECTID` or no readable attributes.
 */
function outlineKey(outline: FirePerimeterFeature): string | null {
  const attrs: Record<string, unknown> = isPlainObject(outline?.attributes) ? outline.attributes : {};
  if (typeof attrs.OBJECTID !== 'number' || !Number.isFinite(attrs.OBJECTID)) return null;
  return JSON.stringify(outline);
}

/**
 * An incident's identity across pages: its IRWIN id and its whole content. Two rows of one id that
 * differ both stay, which shows too much and never too little. `null` when the row has no usable id.
 */
function incidentKey(incident: IncidentLocationFeature): string | null {
  const attrs: Record<string, unknown> = isPlainObject(incident?.attributes) ? incident.attributes : {};
  const id = normalizeIrwinId(attrs.IrwinID);
  return id === null ? null : JSON.stringify([id, incident]);
}

/**
 * One outline answer from the pages of one search. The answer is cut when any page was. One page
 * is returned as it is.
 */
export function joinOutlinePages(pages: readonly NIFCQueryResponse[]): NIFCQueryResponse {
  if (pages.length === 1) return pages[0];
  return {
    features: joinRows(pages, outlineKey),
    exceededTransferLimit: pages.some(page => Boolean(page.exceededTransferLimit))
  };
}

/** One incident answer from the pages of one search, by the same rules as `joinOutlinePages`. */
export function joinIncidentPages(pages: readonly NIFCIncidentResponse[]): NIFCIncidentResponse {
  if (pages.length === 1) return pages[0];
  return {
    features: joinRows(pages, incidentKey),
    exceededTransferLimit: pages.some(page => Boolean(page.exceededTransferLimit))
  };
}
