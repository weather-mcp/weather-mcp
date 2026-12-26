/**
 * NVE's avalanche regions and daily ratings: read the two bodies, and find the region of a point (pure, no I/O,
 * no clock of its own).
 *
 * Contract data. **A missing rating is never "no danger", and level 0 is never a level.** NVE fills a day with no
 * rating with a whole row: level "0", id 0, "No Rating" and a `PublishTime` that is only the start of the day. The
 * same row stands for summer, for a region that is not rated daily and for a rating that is not published yet. So a
 * day is `rated`, `none` or `unreadable`, decided here and not at the render, and everything that is not exactly the
 * first or the second is the third.
 *
 * Measured 2026-12-26: 46 regions with one outline each, no point in two of them, and in the season 2025/26 every
 * type A region rated on each day from 1 December to 31 May (4,368 ratings, no gap). Type B regions were rated on 15
 * days in all, with level 4, or level 3 on the days after a 4.
 */

import type { NveProblem, NveRegion, NveWarning } from '../types/avalanche.js';
import { hasNoArea, placeOf } from './metAlertsMatch.js';
import { addCalendarDays, localDateOf } from './pastDays.js';
import type { Ring } from './pointInPolygon.js';
import { singleLineText } from './upstreamText.js';

/** NVE's English page of the whole bulletins. It answered 200 on 2026-12-26. */
export const AVALANCHE_LINK = 'https://www.varsom.no/en/avalanches/avalanche-warnings/';

/** The credit that NVE asks for, word for word (`api.nve.no`, read 2026-12-26). */
const AVALANCHE_CREDIT = 'Varsler fra Snøskredvarslingen i Norge og www.varsom.no';

/** The line that the answer prints for the source, with that credit and the licence. */
export const AVALANCHE_ATTRIBUTION =
  `Avalanche danger: ${AVALANCHE_CREDIT} (NVE; NLOD, CC BY 3.0, https://creativecommons.org/licenses/by/3.0/no/deed.no). ` +
  'Texts as published, not all fields shown.';

/** Measured for the season 2025/26, on 2026-12-26. A fact about that winter, not a promise about the next. */
export const AVALANCHE_LAST_SEASON = 'last winter from 1 December to 31 May';

/** The list had 46 regions. A longer one is cut and then counts as not whole. */
export const AVALANCHE_MAX_REGIONS = 200;
/** The longest outline had 2,946 positions. */
const MAX_POSITIONS = 10_000;
/** Three days are asked, and three rows came. */
export const AVALANCHE_MAX_ROWS = 10;
/** Problems, pieces of advice and weather sentences of one day: at most four of each were seen. */
const MAX_ITEMS = 10;
const MAX_NAME_LENGTH = 80;
/** Norway's highest top is 2,469 m. */
const MAX_HEIGHT_M = 2_500;
/** The sides of a mountain in the order of NVE's eight characters. */
const SLOPES = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;

export interface AvalancheRegion {
  id: number;
  /** One line with no Markdown marks. Absent when nothing usable was published. */
  name?: string;
  /** Absent when it is neither of the two. */
  type?: 'A' | 'B';
}

export interface AvalancheRegionList {
  regions: ReadonlyArray<AvalancheRegion & { rings: readonly Ring[] }>;
  /** False when an entry could not be read or the list was cut. Then "in no region" is not known. */
  whole: boolean;
  /** More regions came than are read. */
  trimmed: boolean;
}

/** The first items of a list, and how many are left out. */
export interface Shortened<T> {
  items: readonly T[];
  leftOut: number;
}

/** Heights in metres. Only `from`: above it, and `from: 0` alone is all heights. Only `to`: below it. Both: between. */
export interface ProblemHeights {
  from?: number;
  to?: number;
}

/** A part that is absent was missing, unknown or contradictory. NVE may have given a value. */
export interface AvalancheProblem {
  name?: string;
  text?: string;
  /** The names of the marked sides, clockwise from N. All eight are eight names. Never empty. */
  slopes?: readonly string[];
  heights?: ProblemHeights;
}

export interface RatedDay {
  date: string;
  state: 'rated';
  level: number;
  /** NVE's word with its number, "3 Considerable". Absent when it does not fit the level. */
  levelName?: string;
  outlook: boolean;
  mainText?: string;
  /** NVE's emergency note, when one is given. */
  emergency?: string;
  /** "2026-12-25 15:43", as published. */
  published?: string;
  problems: Shortened<AvalancheProblem>;
  advice: Shortened<string>;
  weather: Shortened<string>;
  /** The Norwegian texts as published, each only when it has text. */
  norwegian: { assessment?: string; snowSurface?: string; weakLayers?: string; activity?: string; observations?: string };
  /** Another row for the day could not be read. */
  mayBeHigher: boolean;
}

export type AvalancheDay = RatedDay | { date: string; state: 'none' | 'unreadable' };

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

/** A name for use inside bold text. */
function plainName(value: unknown): string | undefined {
  return singleLineText(singleLineText(value)?.replace(/[*_`]/g, '').slice(0, MAX_NAME_LENGTH));
}

const POSITION = /^(-?\d{1,3}(?:\.\d+)?),(-?\d{1,3}(?:\.\d+)?)$/;

/**
 * One outline, "lat,lon lat,lon …"; undefined when any position cannot be used, when it encloses no area, or when the
 * last position is not the first one again. NVE closes every outline, so an open one was cut, and a point that the
 * lost part held would read as outside.
 */
function readOutline(value: unknown): Ring | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const positions = value.trim().split(/\s+/);
  if (positions.length > MAX_POSITIONS) {
    return undefined;
  }
  const ring: Array<[number, number]> = [];
  for (const position of positions) {
    const match = POSITION.exec(position);
    const [lat, lon] = match ? [Number(match[1]), Number(match[2])] : [NaN, NaN];
    if (!(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180)) {
      return undefined;
    }
    ring.push([lat, lon]);
  }
  const [first, last] = [ring[0], ring[ring.length - 1]];
  const closed = first[0] === last[0] && first[1] === last[1];
  return !closed || hasNoArea(ring) ? undefined : ring;
}

function readRegion(value: unknown): AvalancheRegionList['regions'][number] | undefined {
  const { Id, Name, TypeName, Polygon } = record(value) as NveRegion;
  if (typeof Id !== 'number' || !Number.isSafeInteger(Id) || Id <= 0 || !Array.isArray(Polygon) || Polygon.length === 0) {
    return undefined;
  }
  const outlines = (Polygon as unknown[]).slice(0, MAX_ITEMS).map(readOutline);
  const rings = outlines.filter((ring): ring is Ring => ring !== undefined);
  if (rings.length !== Polygon.length) {
    return undefined;
  }
  const name = plainName(Name);
  return {
    id: Id,
    ...(name === undefined ? {} : { name }),
    ...(TypeName === 'A' || TypeName === 'B' ? { type: TypeName } : {}),
    rings
  };
}

/** The regions in one body, or undefined when it holds no list or an empty one: that is a failure. */
export function readRegions(body: unknown): AvalancheRegionList | undefined {
  if (!Array.isArray(body) || body.length === 0) {
    return undefined;
  }
  const read = (body as unknown[]).slice(0, AVALANCHE_MAX_REGIONS).map(readRegion);
  const regions = read.filter((region): region is NonNullable<typeof region> => region !== undefined);
  return { regions, whole: regions.length === body.length, trimmed: body.length > AVALANCHE_MAX_REGIONS };
}

/**
 * The region of a point, `'outside'` all of them, or `'unknown'` when no region matched and the list is not whole.
 *
 * An edge is inside, tested with the slack for rounding of `placeOf`, because `pointInRing` alone misses most
 * midpoints of a shared edge. A point on the edge of two regions takes the one that is rated daily.
 */
export function regionAt(
  { regions, whole }: AvalancheRegionList,
  latitude: number,
  longitude: number
): AvalancheRegion | 'outside' | 'unknown' {
  const matches = regions.filter(({ rings }) => placeOf({ rings, outlineComplete: true }, latitude, longitude) === 'over');
  const match = matches.find(({ type }) => type === 'A') ?? matches[0];
  if (match === undefined) {
    return whole ? 'outside' : 'unknown';
  }
  const { id, name, type } = match;
  return { id, ...(name === undefined ? {} : { name }), ...(type === undefined ? {} : { type }) };
}

/** Today and the next two days in Norway, by the calendar and not by adding 24 hours. */
export function osloDates(nowMs: number): readonly string[] {
  const today = localDateOf(nowMs, 'Europe/Oslo');
  const next = [1, 2].map(days => (today === undefined ? undefined : addCalendarDays(today, days)));
  return [today, ...next].filter((date): date is string => date !== undefined);
}

/** `YYYY-MM-DD` when it is a real calendar date. Never through `Date` with the time, which has no zone. */
function realDate(date: string): string | undefined {
  return addCalendarDays(date, 0) === date ? date : undefined;
}

/** The date a row is for, or undefined when it cannot be read. */
function rowDate(row: Record<string, unknown>): string | undefined {
  const match = typeof row.ValidFrom === 'string' ? /^(\d{4}-\d{2}-\d{2})(?:T|$)/.exec(row.ValidFrom) : null;
  return match ? realDate(match[1]) : undefined;
}

function publishedTime(value: unknown): string | undefined {
  const match =
    typeof value === 'string'
      ? /^(\d{4}-\d{2}-\d{2})T((?:[01]\d|2[0-3]):[0-5]\d)(?::[0-5]\d(?:\.\d+)?)?$/.exec(value)
      : null;
  return match && realDate(match[1]) !== undefined ? `${match[1]} ${match[2]}` : undefined;
}

/** What `read` makes of the first items. An item it cannot use, or a value that is no list, is counted as left out. */
function shorten<T>(value: unknown, read: (item: unknown) => T | undefined): Shortened<T> {
  if (value === null || value === undefined) {
    return { items: [], leftOut: 0 };
  }
  if (!Array.isArray(value)) {
    return { items: [], leftOut: 1 };
  }
  const items = (value as unknown[]).slice(0, MAX_ITEMS).map(read).filter((item): item is NonNullable<typeof item> => item !== undefined);
  return { items, leftOut: value.length - items.length };
}

/** The marked sides, or undefined for anything but eight characters of 0 and 1 with a 1 in them. Nothing is padded. */
function readSlopes(value: unknown): readonly string[] | undefined {
  if (typeof value !== 'string' || !/^[01]{8}$/.test(value) || !value.includes('1')) {
    return undefined;
  }
  return SLOPES.filter((_, index) => value[index] === '1');
}

const isHeight = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_HEIGHT_M;

/**
 * The heights of a problem, or undefined when they are missing, unknown or contradictory.
 *
 * `ExposedHeight1` is the **upper** height. With codes 1 and 2 only it counts, and a second height that is neither 0
 * nor the same contradicts the code. A second height over the first fits no code. Code 3 (above the one and below the
 * other) is documented, but the one bulletin that can be compared (Indre Fjordane, 2024-03-13) uses it for the band
 * between, so it is not read.
 */
function readHeights(fill: unknown, upper: unknown, lower: unknown): ProblemHeights | undefined {
  if (!isHeight(upper) || !isHeight(lower)) {
    return undefined;
  }
  const single = lower === 0 || lower === upper;
  if (fill === 1 && single) {
    return { from: upper };
  }
  if (fill === 2 && single && upper > 0) {
    return { to: upper };
  }
  return fill === 4 && upper > lower ? { from: lower, to: upper } : undefined;
}

/** Undefined only with neither name nor text. The codes never add or drop a problem. */
function readProblem(value: unknown): AvalancheProblem | undefined {
  const problem = record(value) as NveProblem;
  const name = singleLineText(problem.AvalancheProblemTypeName);
  const text = singleLineText(problem.TriggerSenitivityPropagationDestuctiveSizeText);
  if (name === undefined && text === undefined) {
    return undefined;
  }
  const slopes = readSlopes(problem.ValidExpositions);
  const heights = readHeights(problem.ExposedHeightFill, problem.ExposedHeight1, problem.ExposedHeight2);
  return { name, text, ...(slopes === undefined ? {} : { slopes }), ...(heights === undefined ? {} : { heights }) };
}

const textOf = (value: unknown): string | undefined => singleLineText(record(value).Text);

/** The raw text, when something is left of it once controls and white space are set aside. */
const prose = (value: unknown): string | undefined =>
  typeof value === 'string' && singleLineText(value) !== undefined ? value : undefined;

/** "3 Considerable" for level 3. Any other form, and any mark in it, gives nothing, and the number stands alone. */
function levelNameOf(value: unknown, level: number): string | undefined {
  const name = singleLineText(value);
  return name !== undefined && /^\d \p{L}[\p{L} -]{0,40}$/u.test(name) && name.startsWith(`${level} `) ? name : undefined;
}

type RowResult = RatedDay | 'none' | 'unreadable';

function readRow(row: Record<string, unknown>, regionId: number, date: string): RowResult {
  const warning = row as NveWarning;
  // First, for a zero row too: another region's "No Rating" says nothing about this one.
  if (warning.RegionId !== regionId) {
    return 'unreadable';
  }
  const { RegId, DangerLevel } = warning;
  if (typeof DangerLevel !== 'string' || !/^[0-5]$/.test(DangerLevel) || typeof RegId !== 'number') {
    return 'unreadable';
  }
  const level = Number(DangerLevel);
  if (level === 0) {
    return RegId === 0 ? 'none' : 'unreadable';
  }
  if (!Number.isSafeInteger(RegId) || RegId <= 0) {
    return 'unreadable';
  }
  const emergency = singleLineText(warning.EmergencyWarning);
  return {
    date,
    state: 'rated',
    level,
    levelName: levelNameOf(warning.DangerLevelName, level),
    outlook: warning.IsTendency === true,
    mainText: singleLineText(warning.MainText),
    emergency: emergency?.toLowerCase() === 'not given' ? undefined : emergency,
    published: publishedTime(warning.PublishTime),
    problems: shorten(warning.AvalancheProblems, readProblem),
    advice: shorten(warning.AvalancheAdvices, textOf),
    weather: shorten(record(warning.MountainWeather).MeasurementTexts, textOf),
    norwegian: {
      assessment: prose(warning.AvalancheDanger),
      snowSurface: prose(warning.SnowSurface),
      weakLayers: prose(warning.CurrentWeaklayers),
      activity: prose(warning.LatestAvalancheActivity),
      observations: prose(warning.LatestObservations)
    },
    mayBeHigher: false
  };
}

/**
 * One outcome for each asked date, or undefined when the body holds no list or more rows than are read.
 *
 * A date with no row is unreadable. Of two ratings the higher one counts. A row that cannot be read makes its date
 * unreadable, or marks the rating beside it; a row whose date cannot be read may be for any of them, so it counts
 * for each.
 */
export function readDays(body: unknown, regionId: number, dates: readonly string[]): readonly AvalancheDay[] | undefined {
  if (!Array.isArray(body) || body.length > AVALANCHE_MAX_ROWS) {
    return undefined;
  }
  const rows = (body as unknown[]).map(row => ({ row: record(row), date: rowDate(record(row)) }));
  return dates.map((date): AvalancheDay => {
    const results = rows
      .filter(entry => entry.date === date || entry.date === undefined)
      .map((entry): RowResult => (entry.date === undefined ? 'unreadable' : readRow(entry.row, regionId, date)));
    const unreadable = results.includes('unreadable');
    const rated = results.filter((result): result is RatedDay => typeof result === 'object');
    if (rated.length > 0) {
      const highest = rated.reduce((best, day) => (day.level > best.level ? day : best));
      return { ...highest, mayBeHigher: unreadable };
    }
    return { date, state: unreadable || results.length === 0 ? 'unreadable' : 'none' };
  });
}
