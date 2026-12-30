/**
 * SLF's avalanche bulletin for Switzerland: read the national list, and find the region of a point (pure, no I/O, no
 * clock of its own).
 *
 * Contract data. **A region without a level is never "no danger", and a half-filled entry is never "no level".** In
 * version 5 a region without a level has no `validTime`, `dangerRatings` or `bulletinID` at all; version 4 leaves such
 * a region out, and then Zurich and a point abroad look the same. So an entry is `unrated` only when all three are
 * absent, its region is named, and nothing else of a published bulletin is there. Anything between that and a usable
 * level is `unreadable`. And a region whose outline is broken can hold any point, so then only a level is an answer.
 *
 * A region can have two levels for one day, and the first is not always the highest (12 April 2026: moderate all day,
 * considerable later). All are kept, the highest first.
 *
 * Measured 2026-12-27: 149 regions, 135 with a level; one closed outline each, 215 positions at most, and no point of
 * a grid in two of them. In August 2026 all 149 were there and none had a level.
 */

import type { SlfCollection, SlfFeature, SlfProblem, SlfProperties, SlfRating } from '../types/slfBulletin.js';
import type { Shortened } from './avalancheForecast.js';
import { capInstantMs } from './capTime.js';
import { hasNoArea, placeOf } from './metAlertsMatch.js';
import type { Ring } from './pointInPolygon.js';
import { singleLineText } from './upstreamText.js';

/** SLF's English page of the whole bulletin. */
export const SLF_BULLETIN_LINK = 'https://www.slf.ch/en/avalanche-bulletin-and-snow-situation/';

/** SLF asks for its name as a clearly visible reference, with a link to www.slf.ch (read 2026-12-27). */
export const SLF_ATTRIBUTION =
  'Avalanche danger: WSL Institute for Snow and Avalanche Research SLF, https://www.slf.ch ' +
  '(CC BY 4.0, https://creativecommons.org/licenses/by/4.0/). ' +
  'Not all fields shown; this server picks the region and takes out the HTML marks.';

/** The list had 149 regions. A longer one is cut and then counts as not whole. */
export const SLF_MAX_REGIONS = 400;
/** In all parts of an outline together. The longest outline had 215 positions. */
const MAX_POSITIONS = 10_000;
/** Two levels at most were seen for one region. */
const MAX_LEVELS = 4;
/** Two problems at most were seen for one region. */
const MAX_PROBLEMS = 10;
/** The longest danger text had 651 characters. */
const MAX_TEXT_LENGTH = 2_000;
const MAX_NAME_LENGTH = 80;

/** A list and not an object, so that a word such as "constructor" finds nothing (G117). */
export const LEVEL_WORDS: ReadonlyArray<readonly [word: string, level: number, name: string]> = [
  ['low', 1, 'Low'],
  ['moderate', 2, 'Moderate'],
  ['considerable', 3, 'Considerable'],
  ['high', 4, 'High'],
  ['very_high', 5, 'Very high']
];
const SUBDIVISIONS: ReadonlyArray<readonly [word: string, mark: string]> = [['minus', '-'], ['neutral', '='], ['plus', '+']];

/** Of the day. `unknown` is a value that is missing or that SLF does not describe. */
export type SlfPeriod = 'all_day' | 'earlier' | 'later' | 'unknown';
/** The order of equal levels. */
export const PERIODS: readonly SlfPeriod[] = ['all_day', 'earlier', 'later', 'unknown'];

export interface SlfLevel {
  level: number;
  /** SLF's word, "Considerable". */
  name: string;
  /** As SLF writes the subdivision, "3-". */
  subLevel?: string;
  period: SlfPeriod;
}

/** What SLF writes in place of a level. */
export interface SlfWord {
  word: 'no rating' | 'no snow';
  period: SlfPeriod;
}

export interface SlfProblemText {
  /** "Wind slab". Absent when nothing usable was given. */
  name?: string;
  period: SlfPeriod;
  /** SLF's word for the level of this problem, "very high". */
  levelWord?: string;
  /** SLF's own sentence on level, slopes and heights. */
  coreZone?: string;
  comment?: string;
}

export interface SlfValidity {
  startMs: number;
  endMs: number;
}

/** The entry of one region that could be read as far as its validity. */
interface SlfPublished extends SlfValidity {
  /** One line with no Markdown marks. */
  region: string;
}

export interface SlfRated extends SlfPublished {
  state: 'rated';
  /** Never empty, the highest first. */
  levels: readonly SlfLevel[];
  words: readonly SlfWord[];
  publishedMs?: number;
  problems: Shortened<SlfProblemText>;
  /** Another level for the region could not be read, or was cut. */
  mayBeHigher: boolean;
  /** The point is on an edge, and a level of the region on the other side could not be read. */
  isBesideDoubt?: true;
}

export interface SlfWordOnly extends SlfPublished {
  state: 'wordOnly';
  words: readonly SlfWord[];
}

type SlfReading = SlfRated | SlfWordOnly | { state: 'unrated'; region: string } | { state: 'unreadable' };

export interface SlfEntry {
  reading: SlfReading;
  /** Absent when the outline cannot be used. Such an entry matches no point. */
  rings?: readonly Ring[];
}

export interface SlfBulletinList {
  entries: readonly SlfEntry[];
  /** False when an entry or an outline could not be read, or when the list was cut. */
  whole: boolean;
  /** More regions came than are read. */
  trimmed: boolean;
  /** The ends of validity and the times of the next update that could be read, in ms. */
  boundariesMs: readonly number[];
}

/** What the list says for one point. `unreadable`: it cannot be known, so it is a failure. */
export type SlfAnswer =
  | SlfRated
  | SlfWordOnly
  /** `validities`: of the entries that have one, each once. The region itself has none. Never empty. */
  | { state: 'unrated'; region: string; validities: readonly SlfValidity[] }
  | { state: 'noBulletin' }
  | { state: 'outside' };

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** `customData.CH`, where SLF keeps what CAAML has no field for. */
const swissData = (value: unknown): Record<string, unknown> => record(record(value).CH);

/** One line with the HTML marks taken out and no other change, cut at the limit. */
export function plainText(value: unknown): string | undefined {
  const text = typeof value === 'string' ? singleLineText(value.replace(/<\/?[a-z!][^<>]*>/gi, ' ')) : undefined;
  return text !== undefined && text.length > MAX_TEXT_LENGTH
    ? `${text.slice(0, MAX_TEXT_LENGTH).replace(/[\uD800-\uDBFF]$/, '').trimEnd()} …`
    : text;
}

/** A name for use inside bold text. */
export function plainName(value: unknown): string | undefined {
  return singleLineText(plainText(value)?.replace(/[*_`]/g, '').slice(0, MAX_NAME_LENGTH).replace(/[\uD800-\uDBFF]$/, ''));
}

/** GeoJSON has `lon,lat`. It is turned to `lat,lon` here and nowhere else. */
function readRing(value: unknown): Ring | undefined {
  if (!Array.isArray(value) || value.length === 0) {
    return undefined;
  }
  const ring: Array<[number, number]> = [];
  for (const position of value as unknown[]) {
    const [lon, lat]: unknown[] = Array.isArray(position) ? position : [];
    // The tests are false for NaN too.
    if (typeof lat !== 'number' || typeof lon !== 'number' || !(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180)) {
      return undefined;
    }
    ring.push([lat, lon]);
  }
  const [first, last] = [ring[0], ring[ring.length - 1]];
  // SLF closes every outline. An open one was cut, and a point that the lost part held would read as outside.
  const closed = first[0] === last[0] && first[1] === last[1];
  return !closed || hasNoArea(ring) ? undefined : ring;
}

/** Every ring of the outline, or undefined when any part cannot be used. A second ring (a hole) was never seen. */
function readOutline(geometry: unknown): readonly Ring[] | undefined {
  const { type, coordinates } = record(geometry);
  const polygons: unknown[] =
    type === 'Polygon' ? [coordinates] : type === 'MultiPolygon' && Array.isArray(coordinates) ? coordinates : [];
  const rows = polygons.flatMap(polygon => (Array.isArray(polygon) ? (polygon as unknown[]) : []));
  if (rows.reduce<number>((sum, row) => sum + (Array.isArray(row) ? row.length : 0), 0) > MAX_POSITIONS) {
    return undefined;
  }
  const outlines = polygons.map(polygon => (Array.isArray(polygon) && polygon.length === 1 ? readRing(polygon[0]) : undefined));
  const rings = outlines.filter((ring): ring is Ring => ring !== undefined);
  return rings.length > 0 && rings.length === outlines.length ? rings : undefined;
}

export const readPeriod = (value: unknown): SlfPeriod => PERIODS.find(period => period === value) ?? 'unknown';

function readRating(value: unknown): SlfLevel | SlfWord | undefined {
  const rating = record(value) as SlfRating;
  const period = readPeriod(rating.validTimePeriod);
  if (rating.mainValue === 'no_rating' || rating.mainValue === 'no_snow') {
    return { word: rating.mainValue === 'no_snow' ? 'no snow' : 'no rating', period };
  }
  const known = LEVEL_WORDS.find(([word]) => word === rating.mainValue);
  if (known === undefined) {
    return undefined;
  }
  const [, level, name] = known;
  const subdivision = swissData(rating.customData).subdivision;
  const mark = SUBDIVISIONS.find(([word]) => word === subdivision)?.[1];
  return { level, name, ...(mark === undefined ? {} : { subLevel: `${level}${mark}` }), period };
}

/** Undefined when there is nothing in it to show. */
function readProblem(value: unknown): SlfProblemText | undefined {
  const problem = record(value) as SlfProblem;
  const type = typeof problem.problemType === 'string' ? plainName(problem.problemType.replaceAll('_', ' ')) : undefined;
  const coreZone = plainText(swissData(problem.customData).coreZoneText);
  const comment = plainText(problem.comment);
  if (type === undefined && coreZone === undefined && comment === undefined) {
    return undefined;
  }
  const levelWord = LEVEL_WORDS.find(([word]) => word === problem.dangerRatingValue)?.[2].toLowerCase();
  return {
    ...(type === undefined ? {} : { name: type.charAt(0).toUpperCase() + type.slice(1) }),
    period: readPeriod(problem.validTimePeriod),
    ...(levelWord === undefined ? {} : { levelWord }),
    ...(coreZone === undefined ? {} : { coreZone }),
    ...(comment === undefined ? {} : { comment })
  };
}

/** The first problems. One with nothing readable, and a value that is no list, count as left out. */
function readProblems(value: unknown): Shortened<SlfProblemText> {
  if (value === undefined || value === null) {
    return { items: [], leftOut: 0 };
  }
  if (!Array.isArray(value)) {
    return { items: [], leftOut: 1 };
  }
  const items = (value as unknown[])
    .slice(0, MAX_PROBLEMS)
    .map(readProblem)
    .filter((problem): problem is SlfProblemText => problem !== undefined);
  return { items, leftOut: value.length - items.length };
}

/** The name of the region for use in bold text. */
function regionName(id: unknown, regions: unknown): string {
  const name = plainName(record(Array.isArray(regions) ? regions[0] : undefined).name);
  return name ?? (typeof id === 'string' && /^[\w-]{1,20}$/.test(id) ? `SLF region ${id.replaceAll('_', '-')}` : 'this region');
}

function readEntry(feature: SlfFeature): SlfReading {
  const properties = record(feature.properties) as SlfProperties;
  const region = regionName(feature.id, properties.regions);
  // A `null` is not "absent": it was never seen in these three.
  if (properties.validTime === undefined && properties.dangerRatings === undefined && properties.bulletinID === undefined) {
    // The recorded form of an entry with no level names its region and has nothing of a bulletin. Another one is damaged.
    // A field that is not known here does not count, or a new one of SLF would make every such region a failure.
    const { name, regionID } = record(Array.isArray(properties.regions) ? properties.regions[0] : undefined);
    const named = [name, regionID].some(text => typeof text === 'string' && text.trim() !== '');
    const published = [properties.avalancheProblems, properties.publicationTime, properties.nextUpdate].some(field => field !== undefined);
    return named && !published ? { state: 'unrated', region } : { state: 'unreadable' };
  }

  const { startTime, endTime } = record(properties.validTime);
  const [startMs, endMs] = [capInstantMs(startTime), capInstantMs(endTime)];
  const { dangerRatings } = properties;
  if (startMs === undefined || endMs === undefined || endMs <= startMs || !Array.isArray(dangerRatings)) {
    return { state: 'unreadable' };
  }
  const ratings = (dangerRatings as unknown[]).map(readRating);
  const found = ratings
    .filter((rating): rating is SlfLevel => rating !== undefined && 'level' in rating)
    .sort((a, b) => b.level - a.level || PERIODS.indexOf(a.period) - PERIODS.indexOf(b.period));
  const words = ratings.filter((rating): rating is SlfWord => rating !== undefined && 'word' in rating).slice(0, MAX_LEVELS);
  const mayBeHigher = ratings.includes(undefined) || found.length > MAX_LEVELS;
  const validity = { region, startMs, endMs };
  if (found.length === 0) {
    return words.length > 0 && !mayBeHigher ? { state: 'wordOnly', ...validity, words } : { state: 'unreadable' };
  }
  const publishedMs = capInstantMs(properties.publicationTime);
  return {
    state: 'rated',
    ...validity,
    levels: found.slice(0, MAX_LEVELS),
    words,
    ...(publishedMs === undefined ? {} : { publishedMs }),
    problems: readProblems(properties.avalancheProblems),
    mayBeHigher
  };
}

/** The list in one body, or undefined when it holds none or an empty one: that is a failure. */
export function readBulletin(body: unknown): SlfBulletinList | undefined {
  const { type, features } = record(body) as SlfCollection;
  if (type !== 'FeatureCollection' || !Array.isArray(features) || features.length === 0) {
    return undefined;
  }
  const trimmed = features.length > SLF_MAX_REGIONS;
  const kept = (features as unknown[]).slice(0, SLF_MAX_REGIONS).map(feature => record(feature) as SlfFeature);
  const entries = kept.map((feature): SlfEntry => {
    const rings = readOutline(feature.geometry);
    return { reading: readEntry(feature), ...(rings === undefined ? {} : { rings }) };
  });
  const boundaries = kept.flatMap(({ properties }) => {
    const { validTime, nextUpdate } = record(properties) as SlfProperties;
    return [capInstantMs(record(validTime).endTime), capInstantMs(nextUpdate)];
  });
  return {
    entries,
    whole: !trimmed && entries.every(({ reading, rings }) => rings !== undefined && reading.state !== 'unreadable'),
    trimmed,
    boundariesMs: [...new Set(boundaries.filter((ms): ms is number => ms !== undefined))]
  };
}

/**
 * What the list says for a point, or undefined when that cannot be known.
 *
 * An edge is inside, tested with the slack for rounding of `placeOf`. On the edge of two regions the one with the
 * highest level counts, then one that cannot be read, then a word in place of a level, then none. The order of the list
 * decides only between two regions with the same level.
 */
export function bulletinAt(list: SlfBulletinList, latitude: number, longitude: number): SlfAnswer | undefined {
  const matches = list.entries
    .filter(({ rings }) => rings !== undefined && placeOf({ rings, outlineComplete: true }, latitude, longitude) === 'over')
    .map(({ reading }) => reading);
  const rated = matches.filter((reading): reading is SlfRated => reading.state === 'rated');
  if (rated.length > 0) {
    const highest = rated.reduce((best, one) => (one.levels[0].level > best.levels[0].level ? one : best));
    // On an edge the neighbour counts too: a level of it that could not be read may be the higher one.
    const isBesideDoubt = matches.some(reading =>
      reading !== highest && (reading.state === 'unreadable' || (reading.state === 'rated' && reading.mayBeHigher)));
    return isBesideDoubt ? { ...highest, isBesideDoubt } : highest;
  }
  // The region that holds the point, or its neighbour on an edge, can be one that was cut off or has no usable outline.
  if (list.trimmed || list.entries.some(({ rings }) => rings === undefined) || matches.some(({ state }) => state === 'unreadable')) {
    return undefined;
  }
  const word = matches.find((reading): reading is SlfWordOnly => reading.state === 'wordOnly');
  if (word) {
    return word;
  }
  const unrated = matches.find(({ state }) => state === 'unrated') as { state: 'unrated'; region: string } | undefined;
  const validities = new Map<string, SlfValidity>();
  for (const { reading } of list.entries) {
    if (reading.state === 'rated' || reading.state === 'wordOnly') {
      const { startMs, endMs } = reading;
      validities.set(`${startMs} ${endMs}`, { startMs, endMs });
    }
  }
  if (unrated && validities.size > 0) {
    return { ...unrated, validities: [...validities.values()] };
  }
  // Both are claims about all regions, so they need a list that was read whole.
  if (!list.whole) {
    return undefined;
  }
  return unrated ? { state: 'noBulletin' } : { state: 'outside' };
}

/**
 * Until when a list that was asked for at `startedMs` may be used again: `holdMs`, but never past the first end of
 * validity or time of the next update after that start.
 */
export function freshUntil({ boundariesMs }: Pick<SlfBulletinList, 'boundariesMs'>, startedMs: number, holdMs: number): number {
  return boundariesMs.reduce((until, ms) => (ms > startedMs ? Math.min(until, ms) : until), startedMs + holdMs);
}
