/**
 * The daily rip current risk in an NWS surf zone forecast (product `SRF`): pure, zero-I/O middle layer.
 *
 * Three-layer split: `NOAAService` fetches the text of one forecast office, this module reads the risk
 * words and the rip current headline of one public zone from it against a clock it is handed and
 * renders the block, and the handler decides when the section runs. This module owns the constants
 * below. It makes no network call and knows no country: routing belongs to the section (G53). One log
 * line exists, for a text over the size limit.
 *
 * Posture (G4, G8, G87, G162, G203, G232, G233, G262, G272, G295):
 * - This is beach-safety text, so anything that is not read with certainty is refused, and nothing is
 *   guessed, merged or carried over. An unreadable value drops its **day**; an unusable zone line,
 *   expiry or heading set drops the **segment**; a bad issue time or an oversize text drops the whole
 *   text. The answer is then `null`, which asserts nothing.
 * - A segment runs from its zone line to `$$`. Its days end at `&&` when it has one, because a legend
 *   below repeats the words `Rip Current Risk`. A piece with no closing `$$` is a cut text.
 * - Day names are absolute, counted from the issue date in the point's zone, never from the UTC date
 *   and never from the clock at read time. A block whose last date has ended is not kept.
 * - Any heading ends the block before it, known or not, and the risk line is the first line of its day,
 *   so a word cannot reach the wrong day over a damaged heading. Below the words only a known field may
 *   follow, so a place that lost its indentation cannot be left out unseen.
 * - The NWS's own rip current headline is printed word for word above the days: it can say High where
 *   the day words do not. It is not interpreted, ranked or compared with them. One that cannot be read
 *   cleanly, or rip current words where no headline or day word is due, drops the **segment**, because
 *   the days alone could understate the risk. A headline with no readable day prints nothing.
 * - Every unusable value is decided here, before the render, so "is there anything to show" and the
 *   render read the same days.
 * - The caveat is part of the one formatter: no risk word can be printed without it.
 */

import { DateTime, IANAZone } from 'luxon';
import type { NwsTextProduct } from '../types/noaa.js';
import { alertsToolPointer } from './alertsToolPointer.js';
import { logger } from './logger.js';
import { formatInTimezoneWithZone } from './timezone.js';
import { defaultUnitPreferences } from '../config/units.js';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Longest text read, in bytes (21,489 is the most seen). A longer one is refused whole (G8). */
export const RIP_CURRENT_MAX_TEXT_BYTES = 262_144;
/** Longest line that is matched, in characters. A longer one still ends or spoils what it stands in. */
export const RIP_CURRENT_MAX_LINE = 200;
/** Most physical lines one zone line may wrap over, its expiry included. */
export const RIP_CURRENT_MAX_ZONE_LINES = 10;
/** A text issued longer ago than this is not used: exactly 30 h is used, 1 ms more is not. */
export const RIP_CURRENT_MAX_AGE_MS = 30 * 60 * 60 * 1000;
/** An issue time up to this far ahead of the clock is usable: a text can be stamped ahead of its release. */
export const RIP_CURRENT_FUTURE_SKEW_MS = 60 * 60 * 1000;
/** The latest expiry after the issue time that is believed (25.8 h is the most seen). */
export const RIP_CURRENT_MAX_VALIDITY_MS = 48 * 60 * 60 * 1000;
/** A day further than this after the issue date is not read (two is the most seen). */
export const RIP_CURRENT_MAX_DAYS_AHEAD = 2;
/** `TONIGHT` in a text issued before this local hour, with no today block, does not say which night it is. */
export const RIP_CURRENT_DAY_START_HOUR = 6;
/** Most places in one split value, and the longest place name. */
export const RIP_CURRENT_MAX_PLACES = 8;
export const RIP_CURRENT_MAX_PLACE_LENGTH = 40;
/** Longest office name printed; a longer one gives way to the office code. */
export const RIP_CURRENT_MAX_OFFICE_LENGTH = 40;
/** Longest rip current headline, joined, in characters (98 is the most seen). */
export const RIP_CURRENT_MAX_HEADLINE_LENGTH = 200;
/** Most physical lines of one headline (two is the most seen). */
export const RIP_CURRENT_MAX_HEADLINE_LINES = 4;
/** Most rip current headlines in one segment (one is the most seen). */
export const RIP_CURRENT_MAX_HEADLINES = 3;
/** The one wait for the whole section, in milliseconds. */
export const RIP_CURRENT_SECTION_WAIT_MS = 6_000;

/** From a fixed list, never from `Intl`. Index 0 is Luxon weekday 1. */
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/** Two-letter prefixes of marine zones. `MP` is not one: it is the Northern Marianas' public prefix. */
const MARINE_PREFIXES = new Set([
  'AM', 'AN', 'GM', 'LC', 'LE', 'LH', 'LM', 'LO', 'LS', 'PH', 'PK', 'PM', 'PS', 'PZ', 'SL'
]);

const PUBLIC_ZONE = /^[A-Z]{2}Z\d{3}$/;
const OFFICE_CODE = /^[A-Z]{3}$/;
/** A full ISO 8601 stamp that names its offset. A stamp with no offset is a wall clock, not an instant (G162). */
const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

const SEGMENT_END = '$$';
const DAYS_END = '&&';
/** The start of a zone line, a county (`C`) line included: that one is a segment too, but not readable. */
const ZONE_LINE_START = /^[A-Z]{2}[CZ]\d{3}[->]/;
const ZONE_LINE_END = /-(\d{6})-$/;
const ZONE_PART = /^(?:([A-Z]{2})Z)?(\d{3})(?:>(\d{3}))?$/;

/** A day heading alone on its line. */
const HEADING = /^\.([A-Z][A-Z ]*)\.{3,}$/;
/**
 * What ends a day block: a line that opens with one or two dots, with or without prose after its
 * heading, or a heading that lost its first dot. Three dots open a headline, which ends nothing.
 */
const BLOCK_END = /^(?:[ \t]*\.{1,2}[^.]|[A-Z][A-Z ]*\.{3,}[ \t]*$)/;
/**
 * Any line that speaks of the risk, readable or not, matched on its letters alone. Two in one block, or
 * an unreadable one, drop the day.
 */
const RISK_LETTERS = /^ripcurrents?(?:risk|$)/;
const RISK_LINE = /^Rip Current Risk\*?\.{3,}([^.].*)?$/;
const PLACE_LINE = /^[ \t]+([^ \t].*?)\.{3,}([^.].*)$/;
const VALUE = /^(Low|Moderate|High)(?: \*)?\.?$/;
const PLACE_NAME = /^(?=.*[A-Za-z])[A-Za-z0-9][A-Za-z0-9 /.'&-]*$/;

/** The fields that may stand below the risk words, as the offices name them. */
const NEXT_FIELD = new RegExp(
  '^(?:Surf Height|Surf Temperature|Swell/Period|Offshore Swell|Offshore Waves|Water Temperature|' +
    'High Temperature|Low Temperature|Max Heat Index|UV Index|Thunderstorm Potential|Waterspout Risk|' +
    'Weather|Winds?|Tides|Astronomical Tides|Sunrise|Sunset|Remarks)\\*{0,2}(?:\\.{3}|$)'
);

const HEADLINE_DOTS = '...';
/**
 * A day heading, known or not, with its own words. Two dots open none here: that may be a headline
 * that lost one.
 */
const HEADING_START = /^[ \t]*\.([^.].*?)(?:\.{3}|$)/;
const RIP_CURRENT = /\brip currents?\b/i;
const HEADLINE_TEXT = /^[A-Za-z0-9 /.,:;'&()-]+$/;

const OFFICE_LINE = /^National Weather Service (.+)$/;
const OFFICE_NAME = /^[A-Za-z][A-Za-z /.'-]*$/;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** The NWS's own word. */
export type RipCurrentLevel = 'Low' | 'Moderate' | 'High';

/** One word, for the whole zone or for one named place of it. */
export interface RipCurrentValue {
  place?: string;
  level: RipCurrentLevel;
}

/** One day block: its absolute English name and its words, in the text's order, never merged. */
export interface RipCurrentDay {
  name: string;
  values: RipCurrentValue[];
}

/** What one text says of one zone. `days` is never empty. */
export interface RipCurrentRisk {
  zone: string;
  /** The office's name from the text, without its state code, or `null` when it has no printable one. */
  officeName: string | null;
  /** The issue time as published. */
  issuedAt: string;
  /** The IANA zone the days were counted in; the issue time is printed in it too. */
  timeZone: string;
  /** The NWS's rip current headlines, word for word, in the text's order. Usually one or none. */
  headlines: string[];
  days: RipCurrentDay[];
}

// ---------------------------------------------------------------------------
// Zone of the point
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The public forecast zone of a `/points` answer (`FLZ173`), or `null`. A marine point has none: its
 * zone is in no surf text, and moving it to a beach would name one the user did not choose.
 */
export function publicZoneOf(points: unknown): string | null {
  const properties = isRecord(points) ? points.properties : undefined;
  if (!isRecord(properties) || properties.type === 'marine') return null;
  const url = properties.forecastZone;
  if (typeof url !== 'string') return null;
  const zone = url.slice(url.lastIndexOf('/') + 1);
  return PUBLIC_ZONE.test(zone) && !MARINE_PREFIXES.has(zone.slice(0, 2)) ? zone : null;
}

// ---------------------------------------------------------------------------
// Lines, zones and times
// ---------------------------------------------------------------------------

/** The line without the spaces that offices pad it with, or `undefined` when it is too long to match. */
function matchable(line: string): string | undefined {
  return line.length > RIP_CURRENT_MAX_LINE ? undefined : line.replace(/[ \t]+$/, '');
}

function instantMs(value: unknown): number | undefined {
  if (typeof value !== 'string' || !ISO_WITH_OFFSET.test(value)) return undefined;
  // Date.parse rolls 2026-02-30 into March; Luxon refuses an impossible calendar date (G272).
  if (!DateTime.fromISO(value, { setZone: true }).isValid) return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
}

/** A calendar date as a count of days, so that a clock change cannot move it. */
function dayNumber(date: DateTime): number {
  return Date.UTC(date.year, date.month - 1, date.day) / 86_400_000;
}

/**
 * `DDHHMM` as an instant: the first real UTC date with that day number on or after the issue date, in
 * the issue month or the next. `undefined` for a day, hour or minute that does not exist.
 */
function expiryMs(stamp: string, issuedMs: number): number | undefined {
  const day = Number(stamp.slice(0, 2));
  const hour = Number(stamp.slice(2, 4));
  const minute = Number(stamp.slice(4, 6));
  // Luxon reads 24:00 as the next midnight.
  if (hour > 23 || minute > 59) return undefined;
  const issued = DateTime.fromMillis(issuedMs, { zone: 'utc' });
  for (const months of [0, 1]) {
    const month = issued.startOf('month').plus({ months });
    const at = DateTime.utc(month.year, month.month, day, hour, minute);
    if (at.isValid && dayNumber(at) >= dayNumber(issued)) return at.toMillis();
  }
  return undefined;
}

interface ZoneLine {
  parts: string[];
  expiry: string;
  /** Index of the line after it. */
  next: number;
}

/** The zone line that opens at `start`, joined over its physical lines, or `undefined`. */
function readZoneLine(lines: readonly string[], start: number): ZoneLine | undefined {
  let joined = '';
  const end = Math.min(lines.length, start + RIP_CURRENT_MAX_ZONE_LINES);
  for (let i = start; i < end; i++) {
    const line = matchable(lines[i]);
    // It wraps at a hyphen only; anything else is another line.
    if (line === undefined || !line.endsWith('-')) return undefined;
    joined += line;
    const match = ZONE_LINE_END.exec(joined);
    if (match) return { parts: joined.slice(0, match.index).split('-'), expiry: match[1], next: i + 1 };
  }
  return undefined;
}

/** Whether the zone line lists `zone`; `undefined` when any part has another form. Ranges are not expanded. */
function listsZone(parts: readonly string[], zone: string): boolean | undefined {
  const wantedPrefix = zone.slice(0, 2);
  const wanted = Number(zone.slice(3));
  let prefix: string | undefined;
  let found = false;
  for (const part of parts) {
    const match = ZONE_PART.exec(part);
    if (!match) return undefined;
    prefix = match[1] ?? prefix;
    const from = Number(match[2]);
    const to = match[3] === undefined ? from : Number(match[3]);
    if (prefix === undefined || to < from) return undefined;
    if (prefix === wantedPrefix && wanted >= from && wanted <= to) found = true;
  }
  return found;
}

// ---------------------------------------------------------------------------
// Headlines
// ---------------------------------------------------------------------------

/** The letters of the text alone, in lower case: what stands between or inside its words is not seen. */
function lettersOf(text: string): string {
  return text.replace(/[^A-Za-z]+/g, '').toLowerCase();
}

/**
 * Whether the text may speak of rip currents. Wider than what is printed (`RIP_CURRENT`): the word
 * "rip" alone counts, because the rest of a damaged headline may be lost.
 */
function namesRipCurrent(text: string): boolean {
  return /\brip\b/i.test(text) || lettersOf(text).includes('ripcurrent');
}

interface Headline {
  text: string;
  closed: boolean;
  /** Physical lines it stands on. */
  lineCount: number;
}

/**
 * The headline that opens at `start`, joined with one space. It runs to the line that ends with three
 * dots. A blank line, a day heading or the next headline before that leaves it open.
 */
function readHeadline(lines: readonly string[], start: number): Headline {
  const parts: string[] = [];
  let closed = false;
  for (let i = start; i < lines.length && !closed; i++) {
    const line = lines[i].trim();
    if (i > start && (line === '' || line.startsWith(HEADLINE_DOTS) || HEADING_START.test(line))) break;
    const part = i === start ? line.replace(/^\.+/, '') : line;
    closed = part.endsWith(HEADLINE_DOTS);
    let end = part.length;
    while (closed && part[end - 1] === '.') end--;
    parts.push(part.slice(0, end).trim());
  }
  return { text: parts.join(' ').replace(/ {2,}/g, ' '), closed, lineCount: parts.length };
}

/**
 * The rip current headlines between the zone line and the first day heading, or `null` when the segment
 * is refused: one of them is open, over a limit or holds an unexpected character, or the words stand
 * elsewhere above the days, over the pieces of a broken headline, or in a headline among the days.
 */
function readHeadlines(body: readonly string[]): string[] | null {
  const headlines: string[] = [];
  const others: string[] = [];
  let inDays = false;
  for (let i = 0; i < body.length; ) {
    if (!body[i].startsWith(HEADLINE_DOTS)) {
      // The next line is there for a heading whose own dots stand on it.
      const joined = body[i].trim() === '' ? '' : `${body[i]} ${body[i + 1] ?? ''}`;
      const heading = HEADING_START.exec(joined)?.[1];
      if (heading !== undefined) {
        // A headline that lost two of its dots is not a day. One that does not close may wrap further.
        if (namesRipCurrent(heading) || !joined.includes(HEADLINE_DOTS)) return null;
        inDays = true;
      }
      if (!inDays) others.push(body[i]);
      i++;
      continue;
    }
    const { text, closed, lineCount } = readHeadline(body, i);
    i += lineCount;
    if (!namesRipCurrent(text)) {
      others.push(text);
      continue;
    }
    if (inDays || !closed || lineCount > RIP_CURRENT_MAX_HEADLINE_LINES) return null;
    if (text.length > RIP_CURRENT_MAX_HEADLINE_LENGTH) return null;
    if (!HEADLINE_TEXT.test(text) || !RIP_CURRENT.test(text)) return null;
    headlines.push(text);
  }
  if (headlines.length > RIP_CURRENT_MAX_HEADLINES || namesRipCurrent(others.join(' '))) return null;
  return headlines;
}

// ---------------------------------------------------------------------------
// Day blocks
// ---------------------------------------------------------------------------

interface NamedDay {
  name: string;
  /** Days from the issue date to the last date the block covers. */
  lastOffset: number;
}

/**
 * The absolute name of a day heading, or `null` for one that is skipped: a form outside the known set,
 * a date too far ahead, or a relative word whose day is not known.
 */
function nameDay(heading: string, issued: DateTime, sawToday: boolean): NamedDay | null {
  const issueDay = WEEKDAYS[issued.weekday - 1];
  if (heading === 'TODAY' || heading === 'REST OF TODAY') return { name: issueDay, lastOffset: 0 };
  // After midnight and before dawn, "tonight" may be the night that is ending.
  const relativeIsKnown = sawToday || issued.hour >= RIP_CURRENT_DAY_START_HOUR;
  if (heading === 'TONIGHT') return relativeIsKnown ? { name: `${issueDay} night`, lastOffset: 0 } : null;

  const match = /^(THIS AFTERNOON THROUGH |THROUGH )?([A-Z]+DAY)( NIGHT)?$/.exec(heading);
  if (!match) return null;
  const [, range, word, night] = match;
  const index = WEEKDAYS.findIndex((weekday) => weekday.toUpperCase() === word);
  if (index === -1 || (range !== undefined && night !== undefined)) return null;
  const lastOffset = (index + 1 - issued.weekday + 7) % 7;
  if (lastOffset > RIP_CURRENT_MAX_DAYS_AHEAD) return null;
  const weekday = WEEKDAYS[index];
  if (range === undefined) return { name: night === undefined ? weekday : `${weekday} night`, lastOffset };
  if (range === 'THROUGH ') return { name: `Through ${weekday}`, lastOffset };
  // An afternoon "through" its own day: today, or a week from now.
  if (!relativeIsKnown || lastOffset === 0) return null;
  return { name: `${issueDay} afternoon through ${weekday}`, lastOffset };
}

function readLevel(text: string): RipCurrentLevel | undefined {
  return VALUE.exec(text)?.[1] as RipCurrentLevel | undefined;
}

function isIndented(line: string): boolean {
  return /^[ \t]+[^ \t]/.test(line);
}

/** Whether the value ends before `index`: the next line with text, if there is one, is a known field. */
function valueEnds(lines: readonly string[], index: number): boolean {
  const next = lines.slice(index).find((line) => line.trim() !== '');
  return next === undefined || NEXT_FIELD.test(next.trimEnd());
}

function speaksOfRisk(line: string): boolean {
  return RISK_LETTERS.test(lettersOf(line));
}

/** The words of one day block, or `null` when it does not open with one risk line, read with certainty. */
function readDayValues(lines: readonly string[]): RipCurrentValue[] | null {
  const at = lines.findIndex((line) => line.trim() !== '');
  if (at === -1 || lines.slice(at + 1).some(speaksOfRisk)) return null;
  const line = matchable(lines[at]);
  const match = line === undefined ? null : RISK_LINE.exec(line);
  if (!match) return null;

  if (match[1] !== undefined) {
    const level = readLevel(match[1]);
    return level === undefined || !valueEnds(lines, at + 1) ? null : [{ level }];
  }

  // The split form: one word for each place, on the indented lines straight below.
  const values: RipCurrentValue[] = [];
  let i = at + 1;
  for (; i < lines.length && isIndented(lines[i]); i++) {
    const text = matchable(lines[i]);
    const parts = text === undefined ? null : PLACE_LINE.exec(text);
    if (!parts) return null;
    const place = parts[1].trim().replace(/ {2,}/g, ' ');
    const level = readLevel(parts[2]);
    if (level === undefined || place.length > RIP_CURRENT_MAX_PLACE_LENGTH || !PLACE_NAME.test(place)) return null;
    // One place with two words has no word.
    if (values.some((value) => value.place === place)) return null;
    values.push({ place, level });
  }
  if (values.length === 0 || values.length > RIP_CURRENT_MAX_PLACES || !valueEnds(lines, i)) return null;
  return values;
}

/** The days of one segment that have a word and have not ended, in the text's order. */
function readDays(body: readonly string[], issued: DateTime, today: number): RipCurrentDay[] {
  const blocks: { day: NamedDay; lines: string[] }[] = [];
  const names = new Set<string>();
  let current: string[] | undefined;
  let sawToday = false;
  for (const line of body) {
    if (!BLOCK_END.test(line)) {
      current?.push(line);
      continue;
    }
    // An indented one may be a place that cannot be read, so the block it ends keeps it.
    if (isIndented(line)) current?.push(line);
    current = undefined;
    const heading = HEADING.exec(matchable(line) ?? '')?.[1];
    if (heading === undefined) continue;
    const day = nameDay(heading, issued, sawToday);
    if (heading === 'TODAY' || heading === 'REST OF TODAY') sawToday = true;
    if (day === null) continue;
    // Two blocks for one day: which word is meant is not known.
    if (names.has(day.name)) return [];
    names.add(day.name);
    current = [];
    blocks.push({ day, lines: current });
  }

  const days: RipCurrentDay[] = [];
  for (const { day, lines } of blocks) {
    if (dayNumber(issued) + day.lastOffset < today) continue;
    const values = readDayValues(lines);
    if (values !== null) days.push({ name: day.name, values });
  }
  return days;
}

// ---------------------------------------------------------------------------
// Selection
// ---------------------------------------------------------------------------

/** The office name above the first zone line, without its state code, or `null` when it is not printable. */
function readOfficeName(lines: readonly string[]): string | null {
  for (const raw of lines) {
    if (ZONE_LINE_START.test(raw)) return null;
    const match = OFFICE_LINE.exec(matchable(raw) ?? '');
    if (!match) continue;
    const name = match[1].replace(/ [A-Z]{2}$/, '');
    return name.length <= RIP_CURRENT_MAX_OFFICE_LENGTH && OFFICE_NAME.test(name) ? name : null;
  }
  return null;
}

/** The pieces of the text that a `$$` closes. What follows the last one is a cut or empty piece. */
function closedPieces(lines: readonly string[]): string[][] {
  const pieces: string[][] = [];
  let piece: string[] = [];
  for (const line of lines) {
    if (matchable(line) === SEGMENT_END) {
      pieces.push(piece);
      piece = [];
    } else {
      piece.push(line);
    }
  }
  return pieces;
}

/** The day lines of a piece that lists `zone` and has not expired, or `undefined`. */
function liveSegmentBody(
  piece: readonly string[],
  zone: string,
  issuedMs: number,
  nowMs: number
): string[] | undefined {
  const start = piece.findIndex((line) => ZONE_LINE_START.test(line));
  if (start === -1) return undefined;
  const zoneLine = readZoneLine(piece, start);
  if (zoneLine === undefined || listsZone(zoneLine.parts, zone) !== true) return undefined;
  const expires = expiryMs(zoneLine.expiry, issuedMs);
  if (expires === undefined || expires <= issuedMs || expires - issuedMs > RIP_CURRENT_MAX_VALIDITY_MS) {
    return undefined;
  }
  if (nowMs >= expires) return undefined;
  const rest = piece.slice(zoneLine.next);
  // A second zone line means that a `$$` is missing, and the days below it are another zone's.
  if (rest.some((line) => ZONE_LINE_START.test(line))) return undefined;
  const end = rest.findIndex((line) => matchable(line) === DAYS_END);
  return end === -1 ? rest : rest.slice(0, end);
}

/**
 * What the text says of the rip current risk in `zone` at `nowMs`, or `null` when it says nothing that
 * can be shown. `timeZone` is the point's IANA zone; the days are counted in it, and one that is not
 * known gives `null`, because the issue day would be a guess. Never throws.
 */
export function selectRipCurrentRisk(
  product: Pick<NwsTextProduct, 'issuanceTime' | 'productText'>,
  zone: string,
  timeZone: string,
  nowMs: number
): RipCurrentRisk | null {
  const { issuanceTime, productText } = product;
  if (typeof productText !== 'string' || !PUBLIC_ZONE.test(zone) || !Number.isFinite(nowMs)) return null;
  if (typeof timeZone !== 'string' || !IANAZone.isValidZone(timeZone)) return null;
  const issuedMs = instantMs(issuanceTime);
  if (issuedMs === undefined) return null;
  if (nowMs - issuedMs > RIP_CURRENT_MAX_AGE_MS || issuedMs - nowMs > RIP_CURRENT_FUTURE_SKEW_MS) return null;

  const bytes = Buffer.byteLength(productText);
  if (bytes > RIP_CURRENT_MAX_TEXT_BYTES) {
    logger.warn('Surf zone forecast text exceeds the size limit', {
      bytes,
      maxBytes: RIP_CURRENT_MAX_TEXT_BYTES,
      securityEvent: true
    });
    return null;
  }

  const lines = productText.split(/\r?\n/);
  const bodies = closedPieces(lines)
    .map((piece) => liveSegmentBody(piece, zone, issuedMs, nowMs))
    .filter((body) => body !== undefined);
  // The zone in two live segments: which one is meant is not known.
  if (bodies.length !== 1) return null;

  const headlines = readHeadlines(bodies[0]);
  if (headlines === null) return null;

  const issued = DateTime.fromMillis(issuedMs, { zone: timeZone });
  const today = dayNumber(DateTime.fromMillis(nowMs, { zone: timeZone }));
  const days = readDays(bodies[0], issued, today);
  if (days.length === 0) return null;
  return { zone, officeName: readOfficeName(lines), issuedAt: issuanceTime, timeZone, headlines, days };
}

// ---------------------------------------------------------------------------
// Block copy
// ---------------------------------------------------------------------------

const SCOPE = 'for beaches of the zone, not for one beach.';
/** A headline can be read hours after its issue, and it is printed as published. */
const HEADLINE_CLOCK = 'Words such as today or this evening in the headline count from that time.';
/** The place to look for statements in force follows it (`alertsToolPointer`). */
const CAVEAT =
  'Low does not mean safe: rip currents can still occur, ' +
  'above all near jetties, piers and reefs. A day not listed does not mean low risk. ' +
  'Check the flags and ask the lifeguards.';

/** ICU prints a narrow no-break space before AM/PM; the line carries a plain one (G75). */
function issuedText(risk: RipCurrentRisk): string {
  return formatInTimezoneWithZone(risk.issuedAt, risk.timeZone, 'medium', defaultUnitPreferences.timeFormat).replace(/[\u202F\u00A0\u2009]/g, ' ');
}

/**
 * The block, with no blank line at either end: the headline if there is one, the words, then the issue
 * time and the caveat, each a paragraph of its own (G233). `officeCode` stands in for an office name
 * that cannot be printed.
 */
export function formatRipCurrentBlock(risk: RipCurrentRisk, officeCode: string): string {
  const office = risk.officeName ?? (OFFICE_CODE.test(officeCode) ? officeCode : null);
  const source = office === null ? 'NWS' : `NWS ${office}`;
  const days = risk.days.map(({ name, values }) => {
    const words = values.map(({ place, level }) => (place === undefined ? level : `${place} ${level}`));
    return `${name}: ${words.join(', ')}.`;
  });
  const hasHeadline = risk.headlines.length > 0;
  // Several are separated as in the text itself.
  const headline = hasHeadline ? `**NWS headline when issued:** ${risk.headlines.join(' ... ')}\n\n` : '';
  return (
    `${headline}**Rip current risk (${source}, ${risk.zone}):** ${days.join(' ')}\n\n` +
    `*Issued ${issuedText(risk)} ${SCOPE} ${hasHeadline ? `${HEADLINE_CLOCK} ` : ''}${CAVEAT} ${alertsToolPointer('ripCurrent')}*`
  );
}
