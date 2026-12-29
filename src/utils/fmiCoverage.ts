/**
 * The shared reader core of the Finnish Meteorological Institute's coverage answers (open data WFS,
 * `multipointcoverage`): the envelope, and the join of positions with values. Pure, zero I/O.
 * `fmiObservations.ts` reads the present readings through it, `fmiDaily.ts` the daily values.
 *
 * One answer holds one coverage: a list of station points, a list of positions (`lat lon unixtime`), a
 * list of value rows and the names of the fields in their order.
 *
 * Posture (G3, G4, G8, G197):
 * - The two lists carry no key between them, so they are joined by their order. An answer with a
 *   different number of positions and value rows is refused, and so are more rows than the caller allows,
 *   `numberMatched` or `numberReturned` above the members sent, more than one member, and a field that
 *   is missing, repeated or not one that was asked for.
 * - **The two lists have no CDATA.** `parseXml` trims the pieces of a value that CDATA splits before it joins them, so
 *   `3 <![CDATA[8]]>` would read `38` (G345). A list with CDATA is refused, whatever the lengths. In a name it is let through.
 * - A question that no station answers is an HTTP 200 answer with no member and `numberMatched="0"`: no rows.
 *   A row list in which no row can be read is refused, so `rows` is empty for that honest answer only.
 * - A row belongs to the station with the same latitude and longitude text. A place that two stations
 *   share belongs to none.
 * - **A row that cannot be read is left out and counted, never dropped in silence.** The caller decides
 *   what the counts mean: a missing row can read like a day with no value.
 * - The time is seconds since 1970, **negative before that** and short near it, so the caller hands in its
 *   own test of the text.
 * - FMI sends no units and no quality flag. `NaN` is how it writes "no value".
 * - `parseXml` is the guarded parser of the alert feeds (size, DOCTYPE, well-formed, one root). Its own
 *   error texts never leave this module.
 */

import { parseXml } from './capParse.js';
import { isPlausiblePosition } from './measuredNearby.js';
import { singleLineText } from './upstreamText.js';

/** The start tag of one of the two numeric lists and, before the next end tag, CDATA. */
const SPLIT_LIST =
  /<(?:[^\s<>/:]+:)?(?:positions|doubleOrNilReasonTupleList)(?:\s[^>]*)?>[^<]*(?:<(?!\/|!\[CDATA\[)[^<]*)*<!\[CDATA\[/;

/** What the caller asked for, and its limits. */
export interface FmiCoverageSpec<F extends string> {
  /** Every field that was asked for. The answer must hold these and no other, in any order. */
  readonly fields: readonly F[];
  /** Most value rows (inclusive). */
  readonly maxRows: number;
  /** Largest body in bytes (inclusive). */
  readonly maxBytes: number;
  /** The fixed text of every refusal. */
  readonly message: string;
  /** Whether a time text is a whole number of seconds that the caller can use. */
  readonly isTimeText: (text: string) => boolean;
}

export interface FmiCoverageRow<F extends string> {
  /** Digits only. */
  stationId: string;
  /** Upstream text on one line. */
  name: string;
  latitude: number;
  longitude: number;
  timeMs: number;
  /** A field with no value is not there. */
  values: Partial<Record<F, number>>;
}

export interface FmiCoverage<F extends string> {
  /** The readable rows in the order of the answer. */
  rows: Array<FmiCoverageRow<F>>;
  /** Rows whose time text failed the caller's test. The time is tested first, so each row is in one count. */
  badTimeRows: number;
  /** Rows at a place that no station of the answer has, or more than one. */
  unlistedRows: number;
  /** Rows at a place that is no place on the globe. */
  badPlaceRows: number;
}

type Node = Record<string, unknown>;

function isNode(value: unknown): value is Node {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The node at a path of element names, or `undefined`. A repeated element on the way is no single node. */
function nodeAt(root: unknown, ...path: string[]): unknown {
  let node: unknown = root;
  for (const name of path) {
    if (!isNode(node)) return undefined;
    node = node[name];
  }
  return node;
}

/** The parser gives one child as an object and several as an array. */
function asList(value: unknown): unknown[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

function countOf(value: unknown): number | undefined {
  return typeof value === 'string' && /^\d{1,9}$/.test(value) ? Number(value) : undefined;
}

/** A plain decimal number, else `undefined`: `NaN` is how FMI writes "no value". */
function decimal(text: string): number | undefined {
  return /^-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?$/.test(text) ? Number(text) : undefined;
}

interface Site {
  stationId: string;
  name: string;
}

/** The stations by the text of their place. A place that two stations share is left out. */
function sitesByPlace(points: unknown): Map<string, Site> {
  const sites = new Map<string, Site>();
  const seen = new Set<string>();
  const shared = new Set<string>();
  for (const member of asList(points)) {
    for (const point of asList(nodeAt(member, 'Point'))) {
      const pos = nodeAt(point, 'pos');
      if (typeof pos !== 'string') continue;
      const place = pos.trim().split(/\s+/).join(' ');
      if (seen.has(place)) shared.add(place);
      seen.add(place);
      const id = nodeAt(point, '@_id');
      const stationId = typeof id === 'string' ? /^point-(\d+)$/.exec(id)?.[1] : undefined;
      const name = singleLineText(nodeAt(point, 'name'));
      if (stationId !== undefined && name !== undefined) sites.set(place, { stationId, name });
    }
  }
  for (const place of shared) sites.delete(place);
  return sites;
}

/**
 * The rows of one answer, from the XML text. Throws one error with the caller's fixed text on every refusal
 * named in the module comment. No row at all means that no station answered.
 */
export function parseFmiCoverage<F extends string>(body: unknown, spec: FmiCoverageSpec<F>): FmiCoverage<F> {
  const unusable = (): Error => new Error(spec.message);
  const wordsOf = (value: unknown): string[] => {
    if (typeof value !== 'string') throw unusable();
    return value.split(/\s+/).filter((word) => word !== '');
  };

  if (typeof body !== 'string') throw unusable();
  let collection: unknown;
  try {
    collection = nodeAt(parseXml(body, spec.maxBytes), 'FeatureCollection');
  } catch {
    throw unusable();
  }
  if (!isNode(collection)) throw unusable();
  const members = asList(collection.member);
  const matched = countOf(collection['@_numberMatched']);
  const returned = countOf(collection['@_numberReturned']);
  if (matched === undefined || matched > members.length || members.length > 1) throw unusable();
  if (returned !== undefined && returned > members.length) throw unusable();
  const coverage: FmiCoverage<F> = { rows: [], badTimeRows: 0, unlistedRows: 0, badPlaceRows: 0 };
  if (members.length === 0) return coverage;

  const observation = nodeAt(members[0], 'GridSeriesObservation');
  const sites = sitesByPlace(
    nodeAt(observation, 'featureOfInterest', 'SF_SpatialSamplingFeature', 'shape', 'MultiPoint', 'pointMember')
  );
  const result = nodeAt(observation, 'result', 'MultiPointCoverage');

  if (SPLIT_LIST.test(body)) throw unusable();

  // The fields in the order of the value rows. Exactly the ones asked for, each once.
  const names = asList(nodeAt(result, 'rangeType', 'DataRecord', 'field')).map((field) => nodeAt(field, '@_name'));
  const order = names.filter((name): name is F => spec.fields.some((known) => known === name));
  if (names.length !== spec.fields.length || new Set(order).size !== spec.fields.length) throw unusable();

  const positions = wordsOf(nodeAt(result, 'domainSet', 'SimpleMultiPoint', 'positions'));
  const values = wordsOf(nodeAt(result, 'rangeSet', 'DataBlock', 'doubleOrNilReasonTupleList'));
  const count = positions.length / 3;
  // The two lists are joined by order alone, so any difference in length makes every row doubtful.
  if (count === 0 || !Number.isInteger(count) || values.length !== count * order.length) throw unusable();
  if (count > spec.maxRows) throw unusable();

  for (let i = 0; i < count; i++) {
    const [latText, lonText, timeText] = positions.slice(i * 3, i * 3 + 3);
    if (!spec.isTimeText(timeText)) {
      coverage.badTimeRows++;
      continue;
    }
    const site = sites.get(`${latText} ${lonText}`);
    if (site === undefined) {
      coverage.unlistedRows++;
      continue;
    }
    const latitude = decimal(latText);
    const longitude = decimal(lonText);
    if (latitude === undefined || longitude === undefined || !isPlausiblePosition(latitude, longitude)) {
      coverage.badPlaceRows++;
      continue;
    }
    const row: FmiCoverageRow<F> = { ...site, latitude, longitude, timeMs: Number(timeText) * 1000, values: {} };
    order.forEach((field, column) => {
      const value = decimal(values[i * order.length + column]);
      if (value !== undefined) row.values[field] = value;
    });
    coverage.rows.push(row);
  }
  if (coverage.rows.length === 0) throw unusable();
  return coverage;
}
