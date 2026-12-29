/**
 * MET Malaysia's warning list, read and judged (`get_alerts` in Malaysia). Pure: no I/O, and no clock of its own.
 *
 * The list is the present state, not a history, and it is no CAP. It gives no severity, identifier or area. What was
 * seen in 16 lists of July 2025 and September to December 2026 decides the rules here:
 *
 * - **An end at midnight can be a day too early.** Until October 2026 a period through a whole day ended at `T00:00:00` of
 *   that day, while its own text said "until Friday, 16 October 2026". Read as written, a warning in force would be
 *   hidden. So an end at midnight counts to the end of that day.
 * - **One bulletin is several rows**, equal but for the period. They are one entry, and the periods can have a gap.
 * - **A bulletin that is over can stay in the list**, or come back after weeks. It is named, never dropped.
 * - **A cyclone row was always there**, "No Advisory" when there is none. So a list without one is in doubt, and an
 *   empty list is a fault and not a quiet day.
 *
 * In doubt a warning stays. An end hides a warning only when every period of it has a usable one, the list was read
 * whole, and the text gives no later "until". The text can only keep a warning longer, never end it.
 * Nothing that depends on the clock is in the list (G7); `malaysiaWarningsAt` works it out for each call.
 */

import type { MetMalaysiaWarningIssue, MetMalaysiaWarningRow } from '../types/metMalaysiaWarning.js';
import { capInstantMs } from './capTime.js';
import { singleLineText } from './upstreamText.js';

/** Largest seen: 18.5 KB. */
export const MALAYSIA_WARNINGS_MAX_RESPONSE_BYTES = 512 * 1024;

/** Most seen: 6. */
export const MALAYSIA_WARNINGS_MAX_ROWS = 200;

/** Project limit: the longest gap between two issue times seen is 7 hours. */
export const MALAYSIA_WARNINGS_OLD_MS = 12 * 3_600_000;

/** Project limit: an issue time further ahead of the clock says nothing about the age of the list. */
export const MALAYSIA_WARNINGS_MAX_AHEAD_MS = 60 * 60_000;

export const MALAYSIA_WARNINGS_LINK = 'https://www.met.gov.my';

/** CC BY 4.0 asks for the source and for a word on changes. */
export const MALAYSIA_WARNINGS_CREDIT =
  'Data source: MET Malaysia (Malaysian Meteorological Department) via data.gov.my (CC BY 4.0); ' +
  'text shown as issued, time zone added by this server.';

const DAY_MS = 86_400_000;
/** Malaysia has one zone and no summer time. The list gives its times without it. */
const MALAYSIA_OFFSET = '+08:00';
const MALAYSIA_OFFSET_MS = 8 * 3_600_000;

/** One bulletin: the rows that are equal but for their period. Raw values, so that nothing is lost and no clock is in it. */
export interface MalaysiaBulletin {
  issued: unknown;
  titleEn: unknown;
  titleBm: unknown;
  headingEn: unknown;
  headingBm: unknown;
  textEn: unknown;
  textBm: unknown;
  instructionEn: unknown;
  instructionBm: unknown;
  periods: Array<{ from: unknown; to: unknown }>;
}

export interface MalaysiaWarningList {
  bulletins: MalaysiaBulletin[];
  /** Rows that hold no title, heading or text at all. */
  unreadable: number;
  /** The list was longer than the limit, so its end was not read. */
  trimmed: boolean;
}

/** A published time with its zone. */
export interface MalaysiaTime {
  ms: number;
  /** As published, with the zone that this server added where there was none. */
  iso: string;
}

export interface MalaysiaEndTime extends MalaysiaTime {
  /** `iso` is a midnight, and `ms` is later: the end of that day, or 24 hours on when it is no midnight in Malaysia. */
  readAs?: 'end of day' | '24 hours later';
  /** The text gives a later end, in these words, and `ms` is that one. */
  textSays?: string;
}

export type MalaysiaEnd =
  | ({ state: 'certain' } & MalaysiaEndTime)
  /** The list was not read whole, so a later period can be missing. */
  | ({ state: 'uncertain' } & MalaysiaEndTime)
  /** `last`: other periods of the bulletin do have one. */
  | { state: 'none'; last?: MalaysiaEndTime }
  | { state: 'unusable' };

export interface MalaysiaWarning {
  bulletin: MalaysiaBulletin;
  end: MalaysiaEnd;
  /** Set when no period of it has begun, or when it is between two of them: the next one. */
  starts?: MalaysiaTime;
}

export interface MalaysiaWarningsNow {
  /** In force, announced, or not known to be over. Those not about the sea first, then the newest issue. */
  warnings: MalaysiaWarning[];
  /** Bulletins that say that a warning is over. */
  terminations: MalaysiaBulletin[];
  /** Bulletins whose own end has passed. */
  over: Array<{ bulletin: MalaysiaBulletin; end: MalaysiaEndTime }>;
  /** "No Advisory": there is no tropical cyclone. */
  status: MalaysiaBulletin[];
  doubts: MalaysiaDoubts;
}

export interface MalaysiaDoubts {
  unreadable: number;
  trimmed: boolean;
  noCycloneRow: boolean;
  /** Bulletins with no issue time or no text that can be read. The answer says so at each one. */
  damaged: number;
  /** The age of the newest issue time when it is over the limit; `'unknown'` when no issue time can be used. */
  age?: number | 'unknown';
}

const isBlank = (value: unknown): boolean => singleLineText(value) === undefined;

/**
 * The list as it was published, or `undefined` when it is no answer: not an array, empty, or without one readable row.
 * An empty list is a fault, because the row on tropical cyclones was in every list.
 */
export function readMalaysiaWarnings(body: unknown): MalaysiaWarningList | undefined {
  if (!Array.isArray(body) || body.length === 0) {
    return undefined;
  }
  const bulletins = new Map<string, MalaysiaBulletin>();
  let unreadable = 0;
  for (const row of body.slice(0, MALAYSIA_WARNINGS_MAX_ROWS) as unknown[]) {
    const bulletin = bulletinOf(row);
    if (bulletin === undefined) {
      unreadable++;
      continue;
    }
    // The whole content is the key: a title alone would join two bulletins, and one that differs only in Malay is another
    const { periods, ...content } = bulletin;
    const key = JSON.stringify(Object.values(content));
    const known = bulletins.get(key);
    if (known) {
      known.periods.push(...periods);
    } else {
      bulletins.set(key, bulletin);
    }
  }
  if (bulletins.size === 0) {
    return undefined;
  }
  // The order of the rows changes between two reads, so one bulletin must not look like two
  for (const bulletin of bulletins.values()) {
    const byText = new Map(bulletin.periods.map(period => [JSON.stringify(period), period]));
    bulletin.periods = [...byText.keys()].sort().flatMap(key => byText.get(key) ?? []);
  }
  return { bulletins: [...bulletins.values()], unreadable, trimmed: body.length > MALAYSIA_WARNINGS_MAX_ROWS };
}

function bulletinOf(value: unknown): MalaysiaBulletin | undefined {
  if (!isPlainObject(value)) {
    return undefined;
  }
  const row = value as MetMalaysiaWarningRow;
  const issue: MetMalaysiaWarningIssue = isPlainObject(row.warning_issue) ? row.warning_issue : {};
  const shown = [issue.title_en, issue.title_bm, row.heading_en, row.heading_bm, row.text_en, row.text_bm];
  if (shown.every(isBlank)) {
    return undefined;
  }
  // `null` for a missing field, so that both are one thing
  return {
    issued: issue.issued ?? null,
    titleEn: issue.title_en ?? null,
    titleBm: issue.title_bm ?? null,
    headingEn: row.heading_en ?? null,
    headingBm: row.heading_bm ?? null,
    textEn: row.text_en ?? null,
    textBm: row.text_bm ?? null,
    instructionEn: row.instruction_en ?? null,
    instructionBm: row.instruction_bm ?? null,
    periods: [{ from: row.valid_from ?? null, to: row.valid_to ?? null }]
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A time of the list. One without a zone is Malaysian time; one with a zone keeps it. Never the zone of this computer (G162). */
export function malaysiaTime(value: unknown): MalaysiaTime | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const iso = /T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(value) ? `${value}${MALAYSIA_OFFSET}` : value;
  const ms = capInstantMs(iso);
  return ms === undefined ? undefined : { ms, iso };
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

/** The latest "until 9:00 PM; Tuesday, 29 December 2026" of an English text; a day with no hour is its end. Other forms are not read. */
function endInText(text: unknown): { ms: number; words: string } | undefined {
  let latest: { ms: number; words: string } | undefined;
  const form = /\buntil (?:(\d{1,2})(?:[:.](\d{2}))? ?([AP])M[;,]? )?(?:on )?(?:[a-z]+day,? )?(\d{1,2}) ([a-z]+) (\d{4})\b/gi;
  for (const [words, hour, minute = '00', half = '', day, month, year] of (singleLineText(text) ?? '').matchAll(form)) {
    const at = [year, String(MONTHS.indexOf(month.toLowerCase()) + 1).padStart(2, '0'), day.padStart(2, '0')].join('-');
    const hours = hour === undefined ? 24 : (Number(hour) % 12) + (half.toUpperCase() === 'P' ? 12 : 0);
    const time = malaysiaTime(`${at}T${String(hours).padStart(2, '0')}:${minute}:00`);
    if (time !== undefined && (latest === undefined || time.ms > latest.ms)) {
      latest = { ms: time.ms, words };
    }
  }
  return latest;
}

function endTime(value: unknown): MalaysiaEndTime | undefined {
  const time = malaysiaTime(value);
  if (time === undefined) {
    return undefined;
  }
  // The last second of an hour is in it: `T23:59:59` is a whole day
  if (/T\d{2}:59:59/.test(time.iso)) {
    return { ...time, ms: time.ms + 1000 };
  }
  const isWrittenMidnight = /T00:00(?::00(?:\.0+)?)?(?:Z|[+-])/.test(time.iso);
  // `T24:00` is the end of its day already
  const isMidnightThere = (time.ms + MALAYSIA_OFFSET_MS) % DAY_MS === 0 && !time.iso.includes('T24:');
  if (!isWrittenMidnight && !isMidnightThere) {
    return time;
  }
  return { ...time, ms: time.ms + DAY_MS, readAs: isWrittenMidnight && isMidnightThere ? 'end of day' : '24 hours later' };
}

type PeriodEnd = MalaysiaEndTime | 'none' | 'unusable';

function periodEnd({ from, to }: MalaysiaBulletin['periods'][number]): PeriodEnd {
  if (to === null || (typeof to === 'string' && isBlank(to))) {
    return 'none';
  }
  const end = endTime(to);
  const start = malaysiaTime(from);
  // An end that is not after its own start is a mistake, and a mistake never ends a warning
  return end === undefined || (start !== undefined && end.ms <= start.ms) ? 'unusable' : end;
}

function endOf(bulletin: MalaysiaBulletin, isWholeList: boolean): MalaysiaEnd {
  const ends = bulletin.periods.map(periodEnd);
  if (ends.includes('unusable')) {
    return { state: 'unusable' };
  }
  const times = ends.filter((end): end is MalaysiaEndTime => typeof end === 'object');
  const last = times.reduce<MalaysiaEndTime | undefined>((best, end) => (best && best.ms >= end.ms ? best : end), undefined);
  if (last === undefined || times.length < ends.length) {
    return { state: 'none', ...(last && { last }) };
  }
  const issued = malaysiaTime(bulletin.issued);
  if (issued !== undefined && last.ms <= issued.ms) {
    return { state: 'unusable' };
  }
  const inText = endInText(bulletin.textEn);
  return {
    state: isWholeList ? 'certain' : 'uncertain',
    ...last,
    ...(inText !== undefined && inText.ms > last.ms && { ms: inText.ms, textSays: inText.words })
  };
}

/**
 * The next start, when no period that is not over has begun. A period with no readable start may have begun. Each period is
 * judged by its own end, so a broken one does not open another again; only when the ends as a whole contradict the issue
 * time is none of them believed.
 */
function nextStart(bulletin: MalaysiaBulletin, end: MalaysiaEnd, isWholeList: boolean, nowMs: number): MalaysiaTime | undefined {
  if (!isWholeList) {
    return undefined;
  }
  const ends = bulletin.periods.map(periodEnd);
  const areAllDoubted = end.state === 'unusable' && !ends.includes('unusable');
  const left = bulletin.periods.filter((_, at) => {
    const own = ends[at];
    return areAllDoubted || typeof own !== 'object' || own.ms > nowMs;
  });
  const starts = left.map(({ from }) => malaysiaTime(from));
  let next: MalaysiaTime | undefined;
  for (const start of starts) {
    if (start === undefined || start.ms <= nowMs) {
      return undefined;
    }
    next = next === undefined || start.ms < next.ms ? start : next;
  }
  return next;
}

/** Title and heading both say so, and there is no period: anything else is a warning. */
function isCycloneStatus({ titleEn, headingEn, periods }: MalaysiaBulletin): boolean {
  return [titleEn, headingEn].every(value => singleLineText(value) === 'No Advisory') &&
    periods.every(({ from, to }) => from === null && to === null);
}

/** Names with a capital each, as in "Perlis & Kedah". One word of prose, such as "remains", ends the match. */
const NAME = String.raw`\(?(?:(?:[A-Z]\.)+ )?[A-Z][a-z]+\)?`;
const NAMES = String.raw`${NAME}(?:(?:,| &| and| •)? ${NAME})*`;
const TERMINATED = new RegExp(String.raw`^(?:The w|W)arning(?: on ${NAMES})?(?: for ${NAMES})? is (?:now )?terminated\.?$`);
const LIMITED = /\b(?:except|excluding|but|not|only|part|partial|until)\b/i;

/** One plain sentence that is the whole text: "Warning on Thunderstorms for Perlis & Kedah is now terminated." */
function saysTerminated(value: unknown): boolean {
  const text = singleLineText(value) ?? '';
  return (TERMINATED.test(text) || /^(?:the )?warning is (?:now )?terminated\.?$/i.test(text)) && !LIMITED.test(text);
}

/** Heading, text and any instruction say so and nothing more. Anything else can keep a warning for another area, and stays one. */
function isTermination({ headingEn, textEn, instructionEn, instructionBm }: MalaysiaBulletin): boolean {
  const heading = singleLineText(headingEn) ?? '';
  return /^termination of [a-z& ]+$/i.test(heading) && !LIMITED.test(heading) && saysTerminated(textEn) &&
    (isBlank(instructionEn) ? isBlank(instructionBm) : saysTerminated(instructionEn));
}

const matches = (value: unknown, pattern: RegExp): boolean => pattern.test(singleLineText(value) ?? '');

const isCycloneRow = ({ titleEn, titleBm }: MalaysiaBulletin): boolean =>
  matches(titleEn, /advisory|cyclone|tropical|typhoon/i) || matches(titleBm, /nasihat/i);

/** For the order alone: its long text speaks mostly of foreign waters. */
const isSeaBulletin = ({ titleEn, titleBm }: MalaysiaBulletin): boolean =>
  matches(titleEn, /rough seas/i) || matches(titleBm, /laut bergelora/i);

/** The newest issue first, an unreadable one before all, and then by the content, so that the order of the rows never shows. */
function byIssue(a: MalaysiaBulletin, b: MalaysiaBulletin): number {
  const [first, second] = [a, b].map(({ issued }) => malaysiaTime(issued)?.ms ?? Infinity);
  if (first !== second) {
    return second > first ? 1 : -1;
  }
  // No two bulletins have the same content, so the periods never decide
  const [textA, textB] = [a, b].map(bulletin => JSON.stringify(bulletin));
  return textA < textB ? -1 : textA > textB ? 1 : 0;
}

export function malaysiaWarningsAt(list: MalaysiaWarningList, nowMs: number): MalaysiaWarningsNow {
  // A row that is missing can be the last period of a bulletin that stands here (G8)
  const isWholeList = !list.trimmed && list.unreadable === 0;
  const now: MalaysiaWarningsNow = { warnings: [], terminations: [], over: [], status: [], doubts: doubtsOf(list, nowMs) };
  for (const bulletin of [...list.bulletins].sort(byIssue)) {
    if (isCycloneStatus(bulletin)) {
      now.status.push(bulletin);
    } else if (isTermination(bulletin)) {
      now.terminations.push(bulletin);
    } else {
      const end = endOf(bulletin, isWholeList);
      if (end.state === 'certain' && end.ms <= nowMs) {
        now.over.push({ bulletin, end });
      } else {
        const starts = nextStart(bulletin, end, isWholeList, nowMs);
        now.warnings.push({ bulletin, end, ...(starts && { starts }) });
      }
    }
  }
  now.warnings.sort((a, b) => Number(isSeaBulletin(a.bulletin)) - Number(isSeaBulletin(b.bulletin)));
  return now;
}

function doubtsOf({ bulletins, unreadable, trimmed }: MalaysiaWarningList, nowMs: number): MalaysiaDoubts {
  const issued = bulletins.flatMap(bulletin => malaysiaTime(bulletin.issued)?.ms ?? []);
  // One wrong date in the future must not hide a list that stopped (G295)
  const newest = Math.max(...issued.filter(ms => ms <= nowMs + MALAYSIA_WARNINGS_MAX_AHEAD_MS));
  const ageMs = nowMs - newest;
  return {
    unreadable,
    trimmed,
    noCycloneRow: !bulletins.some(isCycloneRow),
    damaged: bulletins.filter(({ issued, textEn, textBm }) => malaysiaTime(issued) === undefined || (isBlank(textEn) && isBlank(textBm))).length,
    ...(!Number.isFinite(newest) ? { age: 'unknown' as const } : ageMs > MALAYSIA_WARNINGS_OLD_MS ? { age: ageMs } : {})
  };
}

export function hasMalaysiaDoubt({ unreadable, trimmed, noCycloneRow, damaged, age }: MalaysiaDoubts): boolean {
  return unreadable > 0 || trimmed || noCycloneRow || damaged > 0 || age !== undefined;
}

/**
 * How long a list may be held: `wholeMs`, but not past the next end of a warning in it. `shortMs` is the least, and it is
 * all for a list in doubt or with a bulletin that is over, because a new one comes within minutes.
 */
export function malaysiaWarningsHoldMs(list: MalaysiaWarningList, nowMs: number, wholeMs: number, shortMs: number): number {
  const { warnings, over, doubts } = malaysiaWarningsAt(list, nowMs);
  if (over.length > 0 || hasMalaysiaDoubt(doubts)) {
    return shortMs;
  }
  const ends = warnings.flatMap(({ end }) => (end.state === 'certain' ? end.ms - nowMs : []));
  return Math.max(shortMs, Math.min(wholeMs, ...ends));
}
