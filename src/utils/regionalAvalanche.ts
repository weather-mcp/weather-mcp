/**
 * The avalanche warning services of Austria and the Italian Alps: which one, and which of its regions, holds a point, and what its bulletin
 * says for that region (pure, no I/O, no clock of its own).
 *
 * The outlines are a committed file, so the place can never fail and never needs a request. It is a static import on
 * purpose: a lazy one could fail.
 *
 * Contract data. **A region without a level is only absent from its file, so "absent" is said only of a file that was
 * read whole** and that names no region which the outlines lack. A new number means that the outlines are older than the
 * bulletin, and then the point can lie in a region that is not known here. Anything between that and a usable level
 * could not be read. A level is shown also when another bulletin of the file is damaged.
 *
 * A file that was cut is stricter, because the part that is gone can name the region again, with a higher level: a level that
 * was kept is then a least one, and a word or a bulletin that is over proves nothing.
 *
 * All levels of a region are kept, the highest first: the first one of a file is often not the highest (12 April 2026,
 * "low" with no height after "considerable below 3,000 m"). One that cannot be read never drops the others, and then the
 * danger may be higher. A height that cannot be read never drops its level.
 *
 * AINEVA's bulletins run from midnight to midnight, so in the evening the latest one is for tomorrow. A list can then have
 * the bulletin that follows it (`next`), or say that today's could not be read (`todayUnread`). Today's level is the
 * answer, and the next one stands beside it and is never mixed with it.
 */

import { AVALANCHE_REGIONS } from '../data/avalancheRegions.js';
import type { CaamlBulletin, CaamlBulletins, CaamlProblem, CaamlRating } from '../types/caamlBulletin.js';
import type { Shortened } from './avalancheForecast.js';
import { capInstantMs } from './capTime.js';
import { isWithinKm, placeOf } from './metAlertsMatch.js';
import type { NveFailureReason } from './nveFailure.js';
import { KM_PER_DEGREE, type Ring } from './pointInPolygon.js';
import { LEVEL_WORDS, PERIODS, plainName, plainText, readPeriod, type SlfPeriod, type SlfValidity } from './slfBulletin.js';

export type AvalancheServiceId = 'AT-02' | 'AT-03' | 'AT-04' | 'AT-05' | 'AT-06' | 'AT-07' | 'AT-08' |
  'IT-32-BZ' | 'IT-32-TN' | 'IT-21' | 'IT-23' | 'IT-25' | 'IT-34' | 'IT-36';

export interface AvalancheService {
  id: AvalancheServiceId;
  /** Its name in a heading or a sentence: "Avalanche Warning Service Tyrol". */
  title: string;
  /** "Tyrol". */
  area: string;
  country: 'at' | 'it';
  /** The page of its bulletin, for people. */
  link: string;
  /** The name that it asks for, word for word. Absent for a service that is not read. */
  credit?: string;
}

/** One of AINEVA's areas. `owner` is the owner of the data, as AINEVA's open-data page lists it (read 2026-12-27). */
const ainevaService = (id: AvalancheServiceId, area: string, owner: string): AvalancheService => ({
  id,
  title: `AINEVA avalanche service ${area}`,
  area,
  country: 'it',
  link: 'https://bollettini-en.aineva.it',
  credit: `${owner}, AINEVA`
});

/**
 * The credits are licence texts, as each service asks (read 2026-12-27). Do not reword.
 *
 * Marche (`IT-57`) is not here: its bulletin and the outlines give one number to two areas, so its level could stand for
 * the wrong mountains.
 */
export const AVALANCHE_SERVICES: readonly AvalancheService[] = [
  {
    id: 'AT-02',
    title: 'Avalanche Warning Service Carinthia',
    area: 'Carinthia',
    country: 'at',
    link: 'https://avalanche.report',
    credit: 'Avalanche Warning Service Carinthia, Office of the Carinthian Provincial Government'
  },
  {
    id: 'AT-03',
    title: 'Avalanche Warning Service Lower Austria',
    area: 'Lower Austria',
    country: 'at',
    link: 'https://www.lawinenwarndienst-niederoesterreich.at',
    credit: 'Lawinenwarndienst Niederösterreich, Amt der NÖ Landesregierung'
  },
  {
    id: 'AT-04',
    title: 'Avalanche Warning Service Upper Austria',
    area: 'Upper Austria',
    country: 'at',
    link: 'https://oberoesterreich.avalanche-warnings.eu',
    credit: 'Lawinenwarndienst Oberösterreich, Amt der Oö. Landesregierung'
  },
  {
    id: 'AT-05',
    title: 'Avalanche Warning Service Salzburg',
    area: 'Salzburg',
    country: 'at',
    link: 'https://lawine.salzburg.at/en',
    credit: 'Land Salzburg, Lawinenwarndienst Salzburg, CC BY 4.0'
  },
  {
    id: 'AT-06',
    title: 'Avalanche Warning Service Styria',
    area: 'Styria',
    country: 'at',
    link: 'https://lawine-steiermark.at',
    credit:
      'Lawinenwarndienst Steiermark, Amt der Steiermärkischen Landesregierung. ' +
      'Datenquelle: CC-BY-4.0 Land Steiermark - data.steiermark.gv.at'
  },
  {
    id: 'AT-07',
    title: 'Avalanche Warning Service Tyrol',
    area: 'Tyrol',
    country: 'at',
    link: 'https://avalanche.report',
    credit: 'Avalanche Warning Service of the Province of Tyrol'
  },
  // No licence was found for its bulletin, so it is never asked. Its outlines are here so that the answer can say that.
  { id: 'AT-08', title: 'Avalanche Warning Service Vorarlberg', area: 'Vorarlberg', country: 'at', link: 'https://warnung.vorarlberg.at' },
  {
    id: 'IT-32-BZ',
    title: 'Avalanche Warning Service South Tyrol',
    area: 'South Tyrol',
    country: 'it',
    link: 'https://avalanche.report',
    credit: 'Avalanche Warning Service of the Autonomous Province of Bolzano'
  },
  {
    id: 'IT-32-TN',
    title: 'Avalanche Warning Service Trentino',
    area: 'Trentino',
    country: 'it',
    link: 'https://avalanche.report',
    credit: 'Avalanche Warning Service of the Autonomous Province of Trento'
  },
  ainevaService('IT-21', 'Piedmont', 'Agenzia Regionale per la Protezione Ambientale del Piemonte'),
  ainevaService('IT-23', 'Aosta Valley', "Regione Autonoma Valle d'Aosta"),
  ainevaService('IT-25', 'Lombardy', 'Centro Nivometeorologico (CNM) di ARPA Lombardia'),
  ainevaService('IT-34', 'Veneto', 'Agenzia Regionale per la Prevenzione e Protezione Ambientale del Veneto'),
  ainevaService('IT-36', 'Friuli Venezia Giulia', 'Protezione Civile della Regione Autonoma Friuli Venezia Giulia')
];

/** Whether the bulletin of a service may be read, and is. */
export const isReadService = (service: AvalancheService): service is AvalancheService & { id: Exclude<AvalancheServiceId, 'AT-08'> } =>
  service.credit !== undefined;

/** Between two services the outlines leave narrow gaps (the widest one found needs 0.3 km), and they miss the border of Italy by up to 0.22 km. */
export const AVALANCHE_MARGIN_KM = 0.5;

export interface AvalancheRegion {
  id: string;
  name: string;
  service: AvalancheService;
}

/** The regions of a point, more than one on an edge or in a gap. Empty: outside all of them. */
export interface AvalanchePlace {
  regions: readonly AvalancheRegion[];
  /** In Italy: no outline holds the point, and these are the regions within the margin. */
  inMargin?: true;
  /** Outside all regions, in Italy. */
  inItaly?: true;
}

interface Outline extends AvalancheRegion {
  rings: readonly Ring[];
  box: { minLat: number; maxLat: number; minLon: number; maxLon: number };
}

/** The scale of the coding in `src/data/avalancheRegions.ts`. */
const COORD_SCALE = 10_000;

function decodeRing(coded: readonly number[]): Ring {
  const ring: Array<[number, number]> = [];
  let [lat, lon] = [0, 0];
  for (let i = 0; i < coded.length; i += 2) {
    lat += coded[i];
    lon += coded[i + 1];
    // From whole numbers, so that a corner is the very number that the source has.
    ring.push([lat / COORD_SCALE, lon / COORD_SCALE]);
  }
  return ring;
}

let decoded: readonly Outline[] | undefined;

/** All outlines, decoded at the first use and kept. */
function outlines(): readonly Outline[] {
  decoded ??= AVALANCHE_REGIONS.flatMap(({ id, name, rings: coded }) => {
    const service = AVALANCHE_SERVICES.find(one => id.startsWith(`${one.id}-`));
    if (service === undefined) {
      return [];
    }
    const rings = coded.map(decodeRing);
    const box = { minLat: Infinity, maxLat: -Infinity, minLon: Infinity, maxLon: -Infinity };
    for (const [lat, lon] of rings.flat()) {
      box.minLat = Math.min(box.minLat, lat);
      box.maxLat = Math.max(box.maxLat, lat);
      box.minLon = Math.min(box.minLon, lon);
      box.maxLon = Math.max(box.maxLon, lon);
    }
    return [{ id, name, service, rings, box }];
  });
  return decoded;
}

/**
 * The avalanche regions of a point, or `undefined` in a country that has none here. **The country goes first**, because
 * the outlines and the map behind the country do not agree to the metre on the border: a place in Switzerland, France,
 * Austria or Slovenia never gets the level of an Italian region, and no service of one country is asked for the other.
 *
 * An edge is inside, tested with the slack for rounding of `placeOf`. A point in no region gets every region of its
 * country within `AVALANCHE_MARGIN_KM`: between two services there are gaps, and on the border of Italy the outlines miss
 * summits like the Matterhorn. In Italy the place then says so (`inMargin`).
 */
export function avalanchePlaceAt(latitude: number, longitude: number, country: string | undefined): AvalanchePlace | undefined {
  if (country !== 'at' && country !== 'it') {
    return undefined;
  }
  // The box is wider by the margin, and a degree of longitude is shorter than one of latitude (G344).
  const latMargin = AVALANCHE_MARGIN_KM / KM_PER_DEGREE;
  const lonMargin = latMargin / Math.cos((latitude * Math.PI) / 180);
  const near = outlines().filter(
    ({ box, service }) =>
      service.country === country &&
      latitude >= box.minLat - latMargin && latitude <= box.maxLat + latMargin &&
      longitude >= box.minLon - lonMargin && longitude <= box.maxLon + lonMargin
  );
  const holding = near.filter(({ rings }) => placeOf({ rings, outlineComplete: true }, latitude, longitude) === 'over');
  const found = holding.length > 0 ? holding : near.filter(outline => isWithinKm(outline, latitude, longitude, AVALANCHE_MARGIN_KM));
  const regions = found.map(({ id, name, service }) => ({ id, name, service }));
  if (country === 'at') {
    return { regions };
  }
  return { regions, ...(regions.length === 0 ? { inItaly: true } : holding.length === 0 ? { inMargin: true } : {}) };
}

/** The longest file had 6 bulletins, and 40 regions in one. A cut list does not count as whole. */
export const REGIONAL_MAX_BULLETINS = 100;
const MAX_REGIONS = 200;
/** Three levels at most were seen for one region. */
const MAX_LEVELS = 6;
const MAX_PROBLEMS = 10;
/** Above every mountain of the Alps. */
const MAX_HEIGHT_M = 9_000;

const HOUR_MS = 3_600_000;
/** A bulletin is shown for this long after its end, with a line that says so. After it, its level could mislead. */
const SHOWN_AFTER_END_MS = 48 * HOUR_MS;
/** A service whose last bulletin ended less than this ago has a gap; after it, its season is over. */
const GAP_AFTER_END_MS = 14 * 24 * HOUR_MS;

export type HeightLimit = number | 'treeline';
/** In metres. `none`: the bulletin gives no height. `unreadable`: it gives something that is not one. */
export type RegionalHeights = { from?: HeightLimit; to?: HeightLimit } | 'none' | 'unreadable';

export interface RegionalLevel {
  level: number;
  /** "Considerable". */
  name: string;
  period: SlfPeriod;
  heights: RegionalHeights;
}

/** What the bulletin has in place of a level. */
export interface RegionalWord {
  word: 'no rating' | 'no snow';
  period: SlfPeriod;
  heights: RegionalHeights;
}

export interface RegionalProblem {
  /** "Wind slab". Absent when it cannot be read. */
  name?: string;
  period: SlfPeriod;
  /** "considerable". */
  levelWord?: string;
  /** Clockwise from north. Absent when not given, or when one of them cannot be read. */
  slopes?: readonly string[];
  heights: RegionalHeights;
}

interface BulletinBase {
  /** Its regions of this service, those of other services left out. */
  regionIds: readonly string[];
  /** A region of the file is named here by a number that cannot be read, or that the outlines do not have. */
  lostNumber?: true;
}

export interface RegionalRated extends BulletinBase, SlfValidity {
  state: 'rated';
  /** Never empty, the highest first. */
  levels: readonly RegionalLevel[];
  words: readonly RegionalWord[];
  /** Another level could not be read, or was cut. */
  mayBeHigher: boolean;
  problems: Shortened<RegionalProblem>;
  /** The two texts on the danger. */
  highlights?: string;
  comment?: string;
  /** Those of the two that hold only an error of the publisher's text generator, and are left out. */
  unusableTexts?: ReadonlyArray<'highlights' | 'comment'>;
  publishedMs?: number;
}

export interface RegionalWordOnly extends BulletinBase, SlfValidity {
  state: 'wordOnly';
  /** Never empty. */
  words: readonly RegionalWord[];
}

/** The validity stands when it could be read and only the levels could not. */
export type RegionalBulletin = RegionalRated | RegionalWordOnly | (BulletinBase & Partial<SlfValidity> & { state: 'unreadable' });

export interface RegionalBulletinList {
  /** Never empty. */
  bulletins: readonly RegionalBulletin[];
  /** False when a bulletin or the number of a region could not be read, when a list was cut, or when no region of the service is named. */
  whole: boolean;
  /** More bulletins, or more regions in one, came than are read. */
  trimmed: boolean;
  /** A region of this service is named that the outlines do not have. */
  unknownRegion: boolean;
  /** The ends of validity that could be read, in ms, for `freshUntil`. */
  boundariesMs: readonly number[];
  /** The latest file, which has not begun, when this one is the file of today. */
  next?: RegionalBulletinList;
  /** This is the latest file, which has not begun, and the file of today could not be read. Never beside `next`. */
  todayUnread?: NveFailureReason;
}

const SLOPES: readonly unknown[] = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? (value as unknown[]) : []);

/** Undefined when it is no limit. 0 has a meaning only as a lower one. */
function readLimit(value: unknown, least: number): HeightLimit | undefined {
  if (value === 'treeline') {
    return value;
  }
  const metres = typeof value === 'string' && /^\d{1,5}$/.test(value) ? Number(value) : -1;
  return metres >= least && metres <= MAX_HEIGHT_M ? metres : undefined;
}

function readHeights(value: unknown): RegionalHeights {
  if (value === undefined) {
    return 'none';
  }
  const { lowerBound, upperBound } = record(value);
  if (lowerBound === undefined && upperBound === undefined) {
    const isEmpty = typeof value === 'object' && value !== null && !Array.isArray(value) && Object.keys(value).length === 0;
    return isEmpty ? 'none' : 'unreadable';
  }
  const [from, to] = [readLimit(lowerBound, 0), readLimit(upperBound, 1)];
  const isDamaged = (lowerBound !== undefined && from === undefined) || (upperBound !== undefined && to === undefined);
  const isContradiction = from !== undefined && to !== undefined && (from === to || (from !== 'treeline' && to !== 'treeline' && from > to));
  return isDamaged || isContradiction ? 'unreadable' : { ...(from === undefined ? {} : { from }), ...(to === undefined ? {} : { to }) };
}

function readRating(value: unknown): RegionalLevel | RegionalWord | undefined {
  const { mainValue, elevation, validTimePeriod } = record(value) as CaamlRating;
  const where = { period: readPeriod(validTimePeriod), heights: readHeights(elevation) };
  if (mainValue === 'no_rating' || mainValue === 'no_snow') {
    return { word: mainValue === 'no_snow' ? 'no snow' : 'no rating', ...where };
  }
  const known = LEVEL_WORDS.find(([word]) => word === mainValue);
  return known === undefined ? undefined : { level: known[1], name: known[2], ...where };
}

/** Undefined when there is nothing in it to show. */
function readProblem(value: unknown): RegionalProblem | undefined {
  const { problemType, elevation, validTimePeriod, dangerRatingValue, aspects } = record(value) as CaamlProblem;
  const type = typeof problemType === 'string' ? plainName(problemType.replaceAll('_', ' ')) : undefined;
  const heights = readHeights(elevation);
  const levelWord = LEVEL_WORDS.find(([word]) => word === dangerRatingValue)?.[2].toLowerCase();
  const sides = list(aspects);
  const slopes = sides.length > 0 && sides.every(side => SLOPES.includes(side)) ? (SLOPES as readonly string[]).filter(side => sides.includes(side)) : undefined;
  if (type === undefined && slopes === undefined && levelWord === undefined && typeof heights === 'string') {
    return undefined;
  }
  return {
    ...(type === undefined ? {} : { name: type.charAt(0).toUpperCase() + type.slice(1) }),
    period: readPeriod(validTimePeriod),
    ...(levelWord === undefined ? {} : { levelWord }),
    ...(slopes === undefined ? {} : { slopes }),
    heights
  };
}

/** The first problems. One with nothing readable, and a value that is no list, count as left out. */
function readProblems(value: unknown): Shortened<RegionalProblem> {
  if (value === undefined || value === null) {
    return { items: [], leftOut: 0 };
  }
  if (!Array.isArray(value)) {
    return { items: [], leftOut: 1 };
  }
  const items = (value as unknown[])
    .slice(0, MAX_PROBLEMS)
    .map(readProblem)
    .filter((problem): problem is RegionalProblem => problem !== undefined);
  return { items, leftOut: value.length - items.length };
}

/** What the text generator of the services leaves in a file when it fails (Lombardy, 28 and 29 December 2026). No other text is judged. */
const GENERATOR_ERROR = /Error: Incomplete joker sentence/i;

function readBulletin(bulletin: CaamlBulletin, regionIds: readonly string[]): RegionalBulletin {
  const { startTime, endTime } = record(bulletin.validTime);
  const [startMs, endMs] = [capInstantMs(startTime), capInstantMs(endTime)];
  if (startMs === undefined || endMs === undefined || endMs <= startMs) {
    return { state: 'unreadable', regionIds };
  }
  const ratings = list(bulletin.dangerRatings).map(readRating);
  const levels = ratings
    .filter((rating): rating is RegionalLevel => rating !== undefined && 'level' in rating)
    .sort((a, b) => b.level - a.level || PERIODS.indexOf(a.period) - PERIODS.indexOf(b.period));
  const words = ratings.filter((rating): rating is RegionalWord => rating !== undefined && 'word' in rating).slice(0, MAX_LEVELS);
  const mayBeHigher = ratings.includes(undefined) || levels.length > MAX_LEVELS;
  const base = { regionIds, startMs, endMs, words };
  if (levels.length === 0) {
    return words.length > 0 && !mayBeHigher ? { state: 'wordOnly', ...base } : { state: 'unreadable', regionIds, startMs, endMs };
  }
  const activity = record(bulletin.avalancheActivity);
  const texts = { highlights: plainText(activity.highlights), comment: plainText(activity.comment) };
  const unusableTexts = (['highlights', 'comment'] as const).filter(name => GENERATOR_ERROR.test(texts[name] ?? ''));
  const usable = (name: 'highlights' | 'comment'): string | undefined => (unusableTexts.includes(name) ? undefined : texts[name]);
  const [highlights, comment, publishedMs] = [usable('highlights'), usable('comment'), capInstantMs(bulletin.publicationTime)];
  return {
    state: 'rated',
    ...base,
    levels: levels.slice(0, MAX_LEVELS),
    mayBeHigher,
    problems: readProblems(bulletin.avalancheProblems),
    ...(highlights === undefined ? {} : { highlights }),
    ...(comment === undefined ? {} : { comment }),
    ...(unusableTexts.length === 0 ? {} : { unusableTexts }),
    ...(publishedMs === undefined ? {} : { publishedMs })
  };
}

let knownIds: ReadonlySet<string> | undefined;

const isOf = (id: string, service: AvalancheServiceId): boolean => id === service || id.startsWith(`${service}-`);

/**
 * Whether a number is that of a region, of this service or another. A file can name regions of its neighbours, and they are left
 * out. But a damaged number must not pass as one of those: `AT-0721` and `IT-345` have the form of a number, so one of Austria,
 * or of Italy with a digit, must also belong to a service of the table. `IT-MeteoMont-01` is a number of another publisher.
 */
const isRegionNumber = (id: string): boolean =>
  /^[A-Z]{2}(-[A-Z0-9]+)+$/.test(id) && (!/^(AT|IT-\d)/.test(id) || AVALANCHE_SERVICES.some(service => isOf(id, service.id)));

/** The file of one service, or undefined when the body holds no bulletin: that is a failure, never "no level". */
export function readRegionalBulletin(body: unknown, service: AvalancheServiceId): RegionalBulletinList | undefined {
  const rows = list((record(body) as CaamlBulletins).bulletins);
  if (rows.length === 0) {
    return undefined;
  }
  knownIds ??= new Set(AVALANCHE_REGIONS.map(({ id }) => id));
  let trimmed = rows.length > REGIONAL_MAX_BULLETINS;
  let idsRead = true;
  const boundariesMs = new Set<number>();
  const bulletins = rows.slice(0, REGIONAL_MAX_BULLETINS).map(row => {
    const bulletin = record(row) as CaamlBulletin;
    const regions = list(bulletin.regions);
    trimmed ||= regions.length > MAX_REGIONS;
    const ids = regions.slice(0, MAX_REGIONS).map(region => {
      const { regionID } = record(region);
      return typeof regionID === 'string' ? regionID.trim().toUpperCase() : '';
    });
    // One lost number can be the region that is asked for, so the file then proves nothing about an absent one.
    idsRead &&= ids.length > 0 && ids.every(isRegionNumber);
    const endMs = capInstantMs(record(bulletin.validTime).endTime);
    if (endMs !== undefined) {
      boundariesMs.add(endMs);
    }
    const mine = ids.filter(id => isOf(id, service));
    const isLost = ids.length === 0 || !ids.every(isRegionNumber) || mine.some(id => !knownIds?.has(id));
    return { ...readBulletin(bulletin, mine), ...(isLost && { lostNumber: true as const }) };
  });
  const named = bulletins.flatMap(({ regionIds }) => regionIds);
  return {
    bulletins,
    // A file that names no region of its own service is not the one that was asked for.
    whole: !trimmed && idsRead && named.length > 0 && bulletins.every(({ state }) => state !== 'unreadable'),
    trimmed,
    unknownRegion: named.some(id => !knownIds?.has(id)),
    boundariesMs: [...boundariesMs]
  };
}

function validitiesOf({ bulletins }: RegionalBulletinList): readonly SlfValidity[] {
  return bulletins.flatMap(({ startMs, endMs }) => (startMs === undefined || endMs === undefined ? [] : [{ startMs, endMs }]));
}

/** Whether a bulletin of the file is in force, also one whose levels cannot be read. */
export const isAnyInForce = (list: RegionalBulletinList, nowMs: number): boolean => validitiesOf(list).some(validity => inForce(validity, nowMs));

/** Whether the file is only for later: it has a validity that can be read, and none of them has begun. */
export function isForLater(list: RegionalBulletinList, nowMs: number): boolean {
  const validities = validitiesOf(list);
  return validities.length > 0 && validities.every(({ startMs }) => nowMs < startMs);
}

/** The list by the clock of the answer: midnight can pass between the read and the text. */
function atClock(list: RegionalBulletinList, nowMs: number): RegionalBulletinList {
  if (list.next !== undefined && !isAnyInForce(list, nowMs) && isAnyInForce(list.next, nowMs)) {
    return list.next;
  }
  return list.todayUnread !== undefined && isAnyInForce(list, nowMs) ? { ...list, todayUnread: undefined } : list;
}

/** One settled read of a service. */
export type RegionalRead = { ok: true; value: RegionalBulletinList } | { ok: false; error: unknown };

interface SameLevel {
  region: AvalancheRegion;
  levels: readonly RegionalLevel[];
}

interface RegionBulletin {
  region: AvalancheRegion;
  bulletin: RegionalRated;
  /** All levels of each other bulletin for the region with the same validity and with other levels. */
  others: ReadonlyArray<readonly RegionalLevel[]>;
}

type RegionReading =
  /** `sameLevel`: other regions of the place with the same highest level at other heights or times, those levels alone.
   *  `higherNotInForce`: other regions of the place with a higher level whose bulletin is over or has not begun, beside a
   *  level in force. The higher one first. */
  | (RegionBulletin & { state: 'rated'; mayBeHigher: boolean; sameLevel: readonly SameLevel[]; higherNotInForce: readonly RegionBulletin[] })
  /** The bulletin has a word in place of a level. */
  | { state: 'wordOnly'; region: AvalancheRegion; bulletin: RegionalWordOnly }
  /** The file names other regions. `validities`: of its bulletins, each once. Never empty. */
  | { state: 'noLevel'; region: AvalancheRegion; validities: readonly SlfValidity[] }
  /** Over for more than 48 hours. `othersNewer`: other regions of the file have a later bulletin. */
  | { state: 'over'; region: AvalancheRegion; endMs: number; othersNewer: boolean }
  /** `failure` is the failed read; without it the file came, and what it says for the region cannot be known. */
  | { state: 'unread'; region: AvalancheRegion; failure?: { error: unknown } }
  /** Vorarlberg. */
  | { state: 'notRead'; region: AvalancheRegion };

type RatedReading = Extract<RegionReading, { state: 'rated' }>;

/**
 * What the next bulletin says for the place, over all of its regions, so its region can be another than the one shown for
 * today. `none`: a level could not be found in a whole file. `unread`: it cannot be known.
 *
 * `beside`: a region of the place that has a higher level after the start of the next bulletin too, or the same one at
 * other heights or times. It can be of a service whose own bulletin runs on (Trentino's ends at 17:00).
 */
export type NextBulletin =
  | (Omit<RatedReading, 'sameLevel' | 'higherNotInForce'> & { beside: ReadonlyArray<SameLevel & { endMs: number; isHigher: boolean }> })
  | { state: 'none' | 'unread'; region: AvalancheRegion };

export type RegionalAnswer = (RegionReading | { state: 'outside'; inItaly?: true }) & {
  /** The point is in no outline, and the region is within the margin. In Italy only. */
  inMargin?: true;
  /** Whether an empty weather list may keep its ✅. Never a reason to add one. */
  allClear: 'keep' | 'rated' | 'unread';
  /** Present when a service of the place has a file of today and a next one. */
  next?: NextBulletin;
  /** The services whose latest file has not begun and whose file of today could not be read. Never empty. */
  todayUnread?: ReadonlyArray<{ service: AvalancheService; reason: NveFailureReason }>;
  /** The services whose file was read, for the credit. */
  credited: readonly AvalancheService[];
  /**
   * One text for each level that was read for a region of the place, shown or not, and for the next bulletin; the same for
   * the same level in another answer. A level that is hidden behind a higher one is in it, or it would read as one more in
   * a later answer that has lost the higher one.
   */
  levelIds: readonly string[];
};

const inForce = ({ startMs, endMs }: SlfValidity, nowMs: number): boolean => nowMs >= startMs && nowMs < endMs;
const highest = ({ levels }: RegionalRated): number => levels[0].level;

function distinct(validities: readonly SlfValidity[]): readonly SlfValidity[] {
  return [...new Map(validities.map(({ startMs, endMs }) => [`${startMs} ${endMs}`, { startMs, endMs }])).values()];
}

function readingOf(region: AvalancheRegion, read: RegionalRead | undefined, nowMs: number): RegionReading {
  if (!isReadService(region.service)) {
    return { state: 'notRead', region };
  }
  if (read?.ok !== true) {
    return { state: 'unread', region, failure: { error: read?.error } };
  }
  const { bulletins, whole, trimmed, unknownRegion } = read.value;
  const readable = bulletins.filter(one => one.state !== 'unreadable');
  const lastEnd = (of: readonly SlfValidity[]): number => of.reduce((last, { endMs }) => Math.max(last, endMs), -Infinity);
  const isOver = (endMs: number): boolean => nowMs - endMs > SHOWN_AFTER_END_MS;

  const mine = readable.filter(({ regionIds }) => regionIds.includes(region.id));
  // Whether another bulletin can have a level for this region that is not known. A region can stand in two bulletins, so a lost
  // number can be this region's. In a bulletin that names this region it changes nothing: that level is known.
  const damaged = trimmed || bulletins.some(({ state, regionIds, lostNumber }) => (regionIds.includes(region.id) ? state === 'unreadable' : lostNumber));
  if (mine.length === 0) {
    if (damaged || !whole || unknownRegion) {
      return { state: 'unread', region };
    }
    const endMs = lastEnd(readable);
    return isOver(endMs) ? { state: 'over', region, endMs, othersNewer: false } : { state: 'noLevel', region, validities: distinct(readable) };
  }

  const recent = mine.filter(({ endMs }) => !isOver(endMs));
  // A region can stand in two bulletins of one file, with other levels (Lombardy, 28 December 2026). Those in force go first.
  const current = recent.filter(one => inForce(one, nowMs));
  const candidates = current.length > 0 ? current : recent;
  const rated = candidates.filter((one): one is RegionalRated => one.state === 'rated');
  if (rated.length > 0) {
    const bulletin = rated.reduce((best, one) => (isMoreCautious(one, best) ? one : best));
    const others = new Map(
      rated.filter(({ startMs, endMs }) => startMs === bulletin.startMs && endMs === bulletin.endMs).map(one => [levelsId(one), one.levels])
    );
    others.delete(levelsId(bulletin));
    return {
      state: 'rated', region, bulletin, mayBeHigher: damaged || rated.some(one => one.mayBeHigher), sameLevel: [], higherNotInForce: [], others: [...others.values()]
    };
  }
  if (damaged) {
    return { state: 'unread', region };
  }
  const word = candidates.find((one): one is RegionalWordOnly => one.state === 'wordOnly');
  const endMs = lastEnd(mine);
  return word === undefined
    ? { state: 'over', region, endMs, othersNewer: lastEnd(readable) > endMs }
    : { state: 'wordOnly', region, bulletin: word };
}

/**
 * Whether an empty weather list may keep its ✅ beside this region. A bulletin that is over, or has not begun, says nothing
 * for now, so it takes the ✅ away as a level does, until the season counts as over.
 */
function allClearOf(one: RegionReading, nowMs: number): 'keep' | 'rated' | 'unread' {
  switch (one.state) {
    case 'rated':
      return 'rated';
    case 'over':
      return nowMs - one.endMs < GAP_AFTER_END_MS ? 'unread' : 'keep';
    case 'noLevel':
      return one.validities.some(validity => inForce(validity, nowMs)) ? 'keep' : 'unread';
    case 'wordOnly':
      return inForce(one.bulletin, nowMs) ? 'keep' : 'unread';
    default:
      return 'unread';
  }
}

/** Of several regions without a level, after those that take the ✅ away. */
const STATE_ORDER: ReadonlyArray<RegionReading['state']> = ['unread', 'notRead', 'over', 'wordOnly', 'noLevel'];

const topLevels = ({ levels }: RegionalRated): readonly RegionalLevel[] => levels.filter(({ level }) => level === levels[0].level);
const heightsAndTimes = (bulletin: RegionalRated): string => topLevels(bulletin).map(({ heights, period }) => `${heightsId(heights)} ${period}`).join();

/** How many metres the highest level covers, for the order of two regions alone. No limit, or one that cannot be read, is all of them. */
function reach(bulletin: RegionalRated): number {
  // The tree line of the Alps, roughly.
  const metres = (limit: HeightLimit): number => (limit === 'treeline' ? 2_000 : limit);
  return Math.max(...topLevels(bulletin).map(({ heights }) =>
    typeof heights === 'string' ? MAX_HEIGHT_M : metres(heights.to ?? MAX_HEIGHT_M) - metres(heights.from ?? 0)));
}

/** All levels as one text that is the same for the same levels. */
const levelsId = ({ levels }: RegionalRated): string => levels.map(({ level, heights, period }) => `${level} ${heightsId(heights)} ${period}`).join();

/**
 * Of two bulletins for one region: the higher level, then the one whose highest level covers more metres, then the higher
 * second level. The last steps only make the choice the same for both orders of a file.
 */
function isMoreCautious(one: RegionalRated, best: RegionalRated): boolean {
  const second = ({ levels }: RegionalRated): number => levels[1]?.level ?? 0;
  const more = highest(one) - highest(best) || reach(one) - reach(best) || second(one) - second(best);
  const text = (of: RegionalRated): string => `${levelsId(of)} ${JSON.stringify(of)}`;
  return more === 0 ? text(one) < text(best) : more > 0;
}

const isRated = (one: RegionReading): one is RatedReading => one.state === 'rated';

/**
 * The one reading for a place. A level in force goes before a higher one that is over or has not begun, and that one is
 * named beside it (`higherNotInForce`): the first is what the services say now, and nothing says that the danger went down.
 * With no level in force the higher one goes first. Then the one that covers more metres.
 *
 * @param of  `next`: of the bulletins that follow, the higher level goes first, whatever the clock says
 */
function chosen(readings: readonly RegionReading[], nowMs: number, of: 'now' | 'next'): RegionReading {
  const rated = readings.filter(isRated);
  if (rated.length > 0) {
    const best = rated.reduce((first, one) => {
      const level = highest(one.bulletin) - highest(first.bulletin);
      const clock = Number(inForce(one.bulletin, nowMs)) - Number(inForce(first.bulletin, nowMs));
      const more = (of === 'now' ? clock || level : level || clock) || reach(one.bulletin) - reach(first.bulletin);
      return more > 0 ? one : first;
    });
    const isOpen = readings.some(one => one.state === 'unread' || one.state === 'notRead' || (one.state === 'rated' && one.mayBeHigher));
    const others = rated.filter(({ bulletin }) =>
      highest(bulletin) === highest(best.bulletin) && inForce(bulletin, nowMs) === inForce(best.bulletin, nowMs) &&
      heightsAndTimes(bulletin) !== heightsAndTimes(best.bulletin));
    const higherNotInForce = rated
      .filter(({ bulletin }) => highest(bulletin) > highest(best.bulletin) && !inForce(bulletin, nowMs))
      .sort((a, b) => highest(b.bulletin) - highest(a.bulletin) || (a.region.id < b.region.id ? -1 : 1))
      .map(({ region, bulletin, others: second }) => ({ region, bulletin, others: second }));
    return { ...best, mayBeHigher: isOpen, sameLevel: others.map(({ region, bulletin }) => ({ region, levels: topLevels(bulletin) })), higherNotInForce };
  }
  const endOf = (one: RegionReading): number => (one.state === 'over' ? one.endMs : 0);
  const keeps = (one: RegionReading): number => Number(allClearOf(one, nowMs) === 'keep');
  return [...readings].sort((a, b) => keeps(a) - keeps(b) || STATE_ORDER.indexOf(a.state) - STATE_ORDER.indexOf(b.state) || endOf(b) - endOf(a))[0];
}

/**
 * The next bulletin, chosen apart from today's: of two regions with the same level today the other one can have the higher
 * level tomorrow. A region whose service has no next file takes part with the bulletin it has, as far as that one runs on.
 *
 * @param today  the readings of today, in the order of `regions`
 * @param shown  the one of them that is shown
 * @param laterOnly  services whose file has not begun and takes part here alone
 */
function nextOf(
  regions: readonly AvalancheRegion[], lists: RegionalLists, today: readonly RegionReading[], shown: RegionReading, laterOnly: ReadonlySet<AvalancheService>, nowMs: number
): NextBulletin | undefined {
  const nextList = ({ service }: AvalancheRegion): RegionalBulletinList | undefined => {
    const read = lists.get(service.id);
    return read?.ok !== true ? undefined : laterOnly.has(service) ? read.value : read.value.next;
  };
  const following = regions.flatMap(region => {
    const value = nextList(region);
    return value === undefined ? [] : [readingOf(region, { ok: true, value }, nowMs)];
  });
  if (following.length === 0) {
    return undefined;
  }
  const best = chosen(following, nowMs, 'next');
  if (best.state !== 'rated') {
    return { state: following.some(({ state }) => state === 'unread') ? 'unread' : 'none', region: best.region };
  }
  const { state, region: nextRegion, bulletin: nextBulletin, others } = best;
  const runningOn = today.filter(one => nextList(one.region) === undefined && (!isRated(one) || one.bulletin.endMs > nextBulletin.startMs));
  const beside = [...following, ...runningOn.filter(one => one.region !== shown.region)].filter(isRated).flatMap(({ region, bulletin }) => {
    const more = highest(bulletin) - highest(nextBulletin);
    return more > 0 || (more === 0 && heightsAndTimes(bulletin) !== heightsAndTimes(nextBulletin))
      ? [{ region, levels: topLevels(bulletin), endMs: bulletin.endMs, isHigher: more > 0 }]
      : [];
  });
  const isOpen = runningOn.some(one => one.state === 'unread' || one.state === 'notRead' || (isRated(one) && one.mayBeHigher));
  return { state, region: nextRegion, bulletin: nextBulletin, others, mayBeHigher: best.mayBeHigher || isOpen, beside };
}

type RegionalLists = ReadonlyMap<AvalancheServiceId, RegionalRead>;

const levelIdsOf = ({ region, bulletin }: Pick<RegionBulletin, 'region' | 'bulletin'>): readonly string[] =>
  bulletin.levels.map(({ level, period, heights }) => [region.service.id, bulletin.startMs, level, heightsId(heights), period].join(' '));

/**
 * What the bulletins say for a place. `reads` has the settled read of each service of the place that is read, and
 * `nowMs` is the clock after the last wait. The section, the headline and the summary all use this one result.
 *
 * On an edge the region with the highest level in force counts, a higher one that is over or has not begun is named beside
 * it, and one that is not known makes the level a least one.
 * That is so too for another service whose file of today could not be read; for the service of the level itself a line
 * says it (`todayUnread`). Such a service has only tomorrow's level, so it does not compete with a level in force.
 *
 * The next bulletin can only take a ✅ away: with a level, and when it cannot be known.
 */
export function regionalAnswer(
  { regions, inMargin, inItaly }: AvalanchePlace,
  reads: ReadonlyMap<AvalancheServiceId, RegionalRead>,
  nowMs: number
): RegionalAnswer {
  if (regions.length === 0) {
    return { state: 'outside', ...(inItaly && { inItaly }), allClear: 'keep', credited: [], levelIds: [] };
  }
  const lists: RegionalLists = new Map([...reads].map(([id, read]) => [id, read.ok ? { ok: true, value: atClock(read.value, nowMs) } : read]));
  const today = regions.map(region => readingOf(region, lists.get(region.service.id), nowMs));
  const services = [...new Set(regions.map(({ service }) => service))];
  const todayUnread = services.flatMap(service => {
    const read = lists.get(service.id);
    return read?.ok === true && read.value.todayUnread !== undefined ? [{ service, reason: read.value.todayUnread }] : [];
  });
  // A level in force goes before a level for tomorrow, also a higher one: that one is then the next bulletin's.
  const unreadToday = new Set(todayUnread.map(({ service }) => service));
  const readToday = today.filter(({ region }) => !unreadToday.has(region.service));
  const hasLevelNow = readToday.some(one => isRated(one) && inForce(one.bulletin, nowMs));
  const best = chosen(hasLevelNow ? readToday : today, nowMs, 'now');
  const answer = best.state === 'rated' && todayUnread.some(({ service }) => service !== best.region.service) ? { ...best, mayBeHigher: true } : best;
  const next = nextOf(regions, lists, today, answer, hasLevelNow ? unreadToday : new Set(), nowMs);
  const alone = allClearOf(answer, nowMs);
  const nextClear = next?.state === 'rated' || next?.state === 'unread' ? next.state : 'keep';
  const isCredited = (answer.state !== 'unread' && answer.state !== 'notRead') || next?.state === 'rated';
  return {
    ...answer,
    allClear: alone === 'keep' ? nextClear : alone,
    credited: isCredited ? services.filter(({ id }) => reads.get(id)?.ok) : [],
    levelIds: [...today.filter(isRated).flatMap(levelIdsOf), ...(next?.state === 'rated' ? levelIdsOf(next) : [])],
    ...(inMargin && { inMargin }),
    ...(next && { next }),
    ...(todayUnread.length > 0 && { todayUnread })
  };
}

const heightsId = (heights: RegionalHeights): string => (typeof heights === 'string' ? heights : `${heights.from ?? ''}-${heights.to ?? ''}`);
