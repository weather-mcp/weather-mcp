/**
 * NOAA SWPC message log (`/products/alerts.json`) — pure parse, in-effect selection and section
 * copy. No I/O, no clock read (the caller passes `nowMs`), no config import.
 *
 * The file is a 30-day log of every message, expired ones included, so "in effect" is computed
 * here on every call (`swpcInEffect`) and never stored: the service caches the parsed log whole
 * (G6, G7). A body that does not parse is refused whole with a fixed message (`SwpcShapeError`),
 * never trimmed (G8) and never read as "quiet" (G4).
 *
 * Each `message` is read line by line (`\r?\n`, G87), header lines by name, never by position.
 * Times read `2026 Dec 04 0429 UTC` and are taken by components through `Date.UTC` from a fixed
 * month table, never `new Date(string)` (G162). Upstream headlines render through
 * `singleLineText`, always after a server-owned text prefix (G203).
 *
 * A watch or warning message the parse cannot read is kept as an `unreadable` record and named
 * in the section, so an unreadable record never becomes "none in effect". Cancellations
 * (`CANCEL …` with `Cancel Serial Number:`) are accepted by those two markers only and matched by
 * the cancelling message's own code (design §3, A3). Both markers have been seen live: `WARK04`
 * 5467 cancels 5466 (2026-12-20), and `WATA20` 1144 cancels 1143 (2026-12-18).
 *
 * A warning that is issued and not started is `upcoming`: it is never in effect, and it is listed
 * with its start time, so its absence from "in effect" is not its absence from the answer.
 *
 * An extension can name its own serial: NOAA corrects one by issuing the same serial again with
 * `CORRECTED` (`WARK05` 2280 and `WARK04` 5472, 2026-12-24). It then replaces only the earlier
 * messages with that serial, never itself, or the warning in force would leave the answer.
 *
 * An extension replaces only what was issued before it, and one that starts later than the warning
 * it names replaces that only from its own start. Until then the original is in effect to its own
 * end; an extension cancelled before it starts never replaces it. Every extension seen so far (15,
 * December 2026) kept the original's start.
 *
 * A cancellation of a watch or a warning removes only what was issued before it, because NOAA can
 * use a serial again. For an alert or a summary it removes every message with the serial: those
 * are events that have happened, not warnings in force.
 *
 * NOAA gives times to the minute, so a warning is in effect to the end of the minute it names.
 *
 * NOAA's log can hold one message several times, with the same product, the same `message`
 * text and another `issue_datetime` (`WARK04` 5466, three times). A repeat is read once; two messages with the same
 * serial and any difference in the text both stay.
 *
 * An alert or summary (`ALT…` / `SUM…`) is cancelled by the same two markers: the cancelled
 * `(code, serial)` leaves the last-24-hours list and the cancellation is listed in its place as
 * `Cancelled: ` plus its headline after the `CANCEL ALERT:` / `CANCEL SUMMARY:` marker. A `CANCEL`
 * headline with no readable cancel serial stays an ordinary alert or summary and removes nothing:
 * the target is never guessed from headline text.
 */

import { singleLineText } from './upstreamText.js';
import { formatZulu } from './zuluTime.js';
import {
  G_WORDS,
  SwpcShapeError,
  formatDayLabel,
  formatSectionFailure,
  type Part
} from './spaceWeather.js';

/** More messages than this refuses the whole file (G8); the 256 KiB byte cap binds first. */
export const SWPC_ALERTS_MAX_MESSAGES = 600;
/** A `message` longer than this is not read. */
export const SWPC_ALERTS_MAX_MESSAGE_CHARS = 8_192;
/** Rendered rows per list, plus one for each `kept` warning; the in-effect set itself is never trimmed. */
export const SWPC_ALERTS_MAX_LIST_ROWS = 10;
/** Alerts and summaries are listed when issued within this window before `nowMs`. */
export const SWPC_RECENT_WINDOW_MS = 24 * 60 * 60 * 1000;
/** The resolution of NOAA's times: a warning is in effect to the end of the minute it names. */
const MINUTE_MS = 60 * 1000;

export const SWPC_WATCHES_HEADING = 'SWPC Watches and Warnings';
const RECENT_HEADING = 'Alerts and summaries, last 24 hours';

const SHAPE_MESSAGE = 'SWPC watches and warnings is not usable';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH_ALT = MONTHS.join('|');
const ISSUE_TIME = new RegExp(`^(\\d{4}) (${MONTH_ALT}) (\\d{1,2}) (\\d{2})(\\d{2}) UTC$`);
const CODE = /^[A-Z0-9]{4,8}$/;
const SERIAL = /^\d{1,7}$/;
const PRODUCT_ID = /^[A-Z0-9]{1,8}$/;

const CODE_LINE = 'Space Weather Message Code:';
const SERIAL_LINE = 'Serial Number:';
const ISSUE_LINE = 'Issue Time:';
const VALID_FROM_LINE = 'Valid From:';
const VALID_TO_LINE = 'Valid To:';
const NOW_VALID_UNTIL_LINE = 'Now Valid Until:';
const EXTENSION_LINE = 'Extension to Serial Number:';
const CANCEL_LINE = 'Cancel Serial Number:';
const DAY_LIST_LINE = 'Highest Storm Level Predicted by Day:';
const THRESHOLD_LINE = 'Threshold Reached:';
const BEGIN_LINE = 'Begin Time:';

export type SwpcMessageFamily = 'watch' | 'warning';

/** What a cancellation can retract; wider than `SwpcMessageFamily`, which unreadable records keep. */
export type SwpcCancelFamily = SwpcMessageFamily | 'alert' | 'summary';

interface SwpcRecordBase {
  /** The message code, e.g. `WARK04`; a message's identity is `(code, serial)`. */
  code: string;
  serial: number;
  issueMs: number;
  /** Index in the file (newest first), for stable ties. */
  order: number;
}

export interface SwpcWarning extends SwpcRecordBase {
  kind: 'warning';
  /** Single-line headline; an extension's leading `EXTENDED ` is dropped (the copy says "extended"). */
  headline: string;
  validFromMs: number;
  /** `Now Valid Until` on an extension (no fallback), else `Valid To`; never before `validFromMs`. */
  endMs: number;
  /** The serial this extension supersedes, under the same code. */
  extendsSerial?: number;
}

export interface SwpcWatchDay {
  /** UTC `YYYY-MM-DD`, the year taken from the issue time and rolled over at a year end. */
  date: string;
  /** 0 for `None (Below G1)`, else the G digit. */
  level: number;
}

export interface SwpcWatch extends SwpcRecordBase {
  kind: 'watch';
  days: SwpcWatchDay[];
}

export interface SwpcCancel extends SwpcRecordBase {
  kind: 'cancel';
  family: SwpcCancelFamily;
  /** Names `(code, cancelSerial)`; a watch or warning only as issued before this (`swpcInEffect`). */
  cancelSerial: number;
  /**
   * Alert and summary cancels only: the single-line headline after the `CANCEL …:` marker (the
   * whole headline when nothing usable follows it). Rendered after `Cancelled: ` (G203).
   */
  text?: string;
}

export interface SwpcEventDetail {
  label: 'threshold reached' | 'begin time';
  ms: number;
}

export interface SwpcStrength {
  /** Only values of one scale can be compared. */
  scale: string;
  value: number;
  /** The measured peak as SWPC wrote it (`X9.0`, `97 pfu`), when `value` is that peak and not the threshold. */
  measured?: string;
}

export interface SwpcEvent extends SwpcRecordBase {
  kind: 'alert' | 'summary';
  headline: string;
  strength?: SwpcStrength;
  detail?: SwpcEventDetail;
}

export type SwpcMessage = SwpcWarning | SwpcWatch | SwpcCancel | SwpcEvent;

/** A message that could be a watch or a warning and could not be read. */
export interface SwpcUnreadable {
  /** Undefined when the code itself is not readable: then it could be either. */
  family?: SwpcMessageFamily;
  code?: string;
  /** The entry's `product_id`, shown only when the code is not readable. */
  productId?: string;
  serial?: number;
  issueMs?: number;
  order: number;
}

/** The parsed log, cached whole by the service. Never an in-effect view. */
export interface SwpcAlertLog {
  messages: SwpcMessage[];
  unreadable: SwpcUnreadable[];
  /**
   * Messages with a code outside WAT/WAR/ALT/SUM, and ALT/SUM messages that could not be read. A
   * repeat of an earlier message is not counted here or anywhere else.
   */
  ignored: number;
  newestIssueMs: number;
}

export interface SwpcInEffectWatch {
  watch: SwpcWatch;
  /** The watch's days at or after today (UTC). */
  days: SwpcWatchDay[];
}

export interface SwpcInEffect {
  watch?: SwpcInEffectWatch;
  /** An unreadable watch message not older than the latest readable watch. */
  watchUnreadableNewer: boolean;
  /** Warnings whose window holds `nowMs`. */
  warnings: SwpcWarning[];
  /**
   * Warnings issued with a start after `nowMs`, by start time: not in effect yet. `swpcInEffect`
   * always sets it.
   */
  upcoming?: SwpcWarning[];
  /**
   * How many of `warnings` and of `upcoming` a later message names, or have only their last minute
   * left, and are listed all the same. Each adds a row to its list, so it never pushes out another
   * warning. Absent when both are 0.
   */
  kept?: { warnings: number; upcoming: number };
  unreadable: SwpcUnreadable[];
  /** Alerts and summaries not cancelled, and alert/summary cancellations, issued in the last 24 h. */
  recent: Array<SwpcEvent | SwpcCancel>;
  newestIssueMs: number;
}

// ---------------------------------------------------------------------------
// Parse
// ---------------------------------------------------------------------------

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** `2026 Dec 04 0429 UTC` → epoch ms, by components with a round-trip check; else undefined. */
export function parseSwpcTime(text: string | undefined): number | undefined {
  if (text === undefined) return undefined;
  const match = ISSUE_TIME.exec(text);
  if (match === null) return undefined;
  const year = Number(match[1]);
  const month = MONTHS.indexOf(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const ms = Date.UTC(year, month, day, hour, minute);
  const d = new Date(ms);
  if (
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() !== month ||
    d.getUTCDate() !== day ||
    d.getUTCHours() !== hour ||
    d.getUTCMinutes() !== minute
  ) {
    return undefined;
  }
  return ms;
}

function lineIndex(lines: string[], name: string): number {
  return lines.findIndex((line) => line.startsWith(name));
}

function lineValue(lines: string[], name: string): string | undefined {
  const i = lineIndex(lines, name);
  return i === -1 ? undefined : lines[i].slice(name.length).trim();
}

function serialValue(lines: string[], name: string): number | undefined {
  const value = lineValue(lines, name);
  return value !== undefined && SERIAL.test(value) ? Number(value) : undefined;
}

function timeValue(lines: string[], name: string): number | undefined {
  return parseSwpcTime(lineValue(lines, name));
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** Text allowed between and around the day tokens: whitespace and list separators only. */
const DAY_SEPARATOR = /^[\s,;]*$/;

/**
 * The watch's day list, or undefined when it is missing, empty, names an impossible date, or
 * holds any text the day tokens do not cover. The line is consumed whole: a damaged token is not
 * skipped, because the days left over could all be past and read as "no watch" (G4).
 */
function readWatchDays(lines: string[], issueMs: number): SwpcWatchDay[] | undefined {
  const i = lineIndex(lines, DAY_LIST_LINE);
  if (i === -1 || i + 1 >= lines.length) return undefined;
  const pattern = new RegExp(`(${MONTH_ALT}) (\\d{2}):\\s+(None \\(Below G1\\)|G([1-5]) \\([A-Za-z]+\\))`, 'g');
  const issue = new Date(issueMs);
  const issueYear = issue.getUTCFullYear();
  const issueMonth = issue.getUTCMonth();
  const days: SwpcWatchDay[] = [];
  const line = lines[i + 1];
  let consumed = 0;
  for (const match of line.matchAll(pattern)) {
    if (!DAY_SEPARATOR.test(line.slice(consumed, match.index))) return undefined;
    consumed = match.index + match[0].length;
    const month = MONTHS.indexOf(match[1]);
    const day = Number(match[2]);
    // No year is given: the one that puts the month nearest to the issue, so a day just before it is past, not a year ahead.
    const monthsAhead = month - issueMonth;
    const year = issueYear + (monthsAhead < -6 ? 1 : monthsAhead > 6 ? -1 : 0);
    const d = new Date(Date.UTC(year, month, day));
    if (d.getUTCMonth() !== month || d.getUTCDate() !== day) return undefined;
    const level = match[4] === undefined ? 0 : Number(match[4]);
    days.push({ date: `${year}-${pad2(month + 1)}-${pad2(day)}`, level });
  }
  if (!DAY_SEPARATOR.test(line.slice(consumed))) return undefined;
  return days.length > 0 ? days : undefined;
}

type EntryResult =
  | { type: 'message'; message: SwpcMessage }
  | { type: 'unreadable'; record: SwpcUnreadable }
  | { type: 'ignored' };

interface Header {
  code: string;
  serial?: number;
  issueMs?: number;
}

function readEntry(lines: string[], header: Header & { serial: number; issueMs: number }, order: number): EntryResult {
  const { code, serial, issueMs } = header;
  const prefix = code.slice(0, 3);
  // The headline is the first non-blank line after the last header line, whatever their order.
  const lastHeader = Math.max(
    lineIndex(lines, CODE_LINE),
    lineIndex(lines, SERIAL_LINE),
    lineIndex(lines, ISSUE_LINE)
  );
  const headlineRaw = lines.slice(lastHeader + 1).find((line) => line.trim().length > 0)?.trim();
  const base = { code, serial, issueMs, order };

  if (prefix === 'ALT' || prefix === 'SUM') {
    const headline = singleLineText(headlineRaw);
    if (headline === undefined) return { type: 'ignored' };
    const kind = prefix === 'ALT' ? 'alert' : 'summary';
    const cancelSerial = headlineRaw?.startsWith('CANCEL') ? serialValue(lines, CANCEL_LINE) : undefined;
    if (cancelSerial !== undefined) {
      // `headline` is defined here, so the fallback always yields text.
      const marker = headline.indexOf(':');
      const text = (marker === -1 ? undefined : singleLineText(headline.slice(marker + 1))) ?? headline;
      return { type: 'message', message: { kind: 'cancel', family: kind, ...base, cancelSerial, text } };
    }
    const strength = eventStrength(headline, lines);
    let detail: SwpcEventDetail | undefined;
    if (lineIndex(lines, THRESHOLD_LINE) !== -1) {
      const ms = timeValue(lines, THRESHOLD_LINE);
      if (ms !== undefined) detail = { label: 'threshold reached', ms };
    } else if (lineIndex(lines, BEGIN_LINE) !== -1) {
      const ms = timeValue(lines, BEGIN_LINE);
      if (ms !== undefined) detail = { label: 'begin time', ms };
    }
    return { type: 'message', message: { kind, ...base, headline, ...(strength && { strength }), ...(detail && { detail }) } };
  }

  const family: SwpcMessageFamily = prefix === 'WAT' ? 'watch' : 'warning';
  const unreadable: EntryResult = { type: 'unreadable', record: { family, code, serial, issueMs, order } };
  if (headlineRaw === undefined) return unreadable;

  if (headlineRaw.startsWith('CANCEL')) {
    const cancelSerial = serialValue(lines, CANCEL_LINE);
    if (cancelSerial === undefined) return unreadable;
    return { type: 'message', message: { kind: 'cancel', family, ...base, cancelSerial } };
  }

  if (family === 'watch') {
    if (!headlineRaw.startsWith('WATCH:')) return unreadable;
    const days = readWatchDays(lines, issueMs);
    if (days === undefined) return unreadable;
    return { type: 'message', message: { kind: 'watch', ...base, days } };
  }

  const extended = headlineRaw.startsWith('EXTENDED WARNING:');
  if (!extended && !headlineRaw.startsWith('WARNING:')) return unreadable;
  const validFromMs = timeValue(lines, VALID_FROM_LINE);
  // An extension's end is `Now Valid Until` only: a corrupt one never falls back to a `Valid To`
  // beside it. An unreadable extension is not a message, so it supersedes nothing.
  const endMs = timeValue(lines, extended ? NOW_VALID_UNTIL_LINE : VALID_TO_LINE);
  const extendsSerial = extended ? serialValue(lines, EXTENSION_LINE) : undefined;
  if (validFromMs === undefined || endMs === undefined || (extended && extendsSerial === undefined)) {
    return unreadable;
  }
  // An inverted window cannot be in effect at any time; named, never silently dropped.
  if (endMs < validFromMs) return unreadable;
  const headline = singleLineText(extended ? headlineRaw.slice('EXTENDED '.length) : headlineRaw);
  if (headline === undefined) return unreadable;
  return {
    type: 'message',
    message: {
      kind: 'warning',
      ...base,
      headline,
      validFromMs,
      endMs,
      ...(extendsSerial === undefined ? {} : { extendsSerial })
    }
  };
}

/**
 * The parsed message log. Refuses (never trims) a body that is not an array, holds more than
 * `SWPC_ALERTS_MAX_MESSAGES` entries, or has no entry with a readable code, serial and issue
 * time (G4, G8; `[]` refuses too). A repeat is the same text under the same product; it is skipped,
 * and the first in the file is kept. An entry with no readable text is never a repeat: each one is named.
 */
export function parseSwpcAlerts(body: unknown): SwpcAlertLog {
  if (!Array.isArray(body) || body.length > SWPC_ALERTS_MAX_MESSAGES) {
    throw new SwpcShapeError(SHAPE_MESSAGE);
  }
  const messages: SwpcMessage[] = [];
  const unreadable: SwpcUnreadable[] = [];
  let ignored = 0;
  let usable = 0;
  let newestIssueMs = -Infinity;
  const seen = new Set<string>();

  body.forEach((entry: unknown, order) => {
    const productIdRaw = isPlainObject(entry) ? entry['product_id'] : undefined;
    const productId = typeof productIdRaw === 'string' && PRODUCT_ID.test(productIdRaw) ? productIdRaw : undefined;
    const noCode = (header?: Partial<Header>): SwpcUnreadable => ({
      ...(productId === undefined ? {} : { productId }),
      ...(header?.serial === undefined ? {} : { serial: header.serial }),
      ...(header?.issueMs === undefined ? {} : { issueMs: header.issueMs }),
      order
    });
    const message = isPlainObject(entry) ? entry['message'] : undefined;
    if (typeof message !== 'string' || message.length > SWPC_ALERTS_MAX_MESSAGE_CHARS) {
      unreadable.push(noCode());
      return;
    }
    const identity = `${productId ?? ''}\n${message}`;
    if (seen.has(identity)) return;
    seen.add(identity);
    const lines = message.split(/\r?\n/).map((line) => line.trimEnd());
    const codeText = lineValue(lines, CODE_LINE);
    const code = codeText !== undefined && CODE.test(codeText) ? codeText : undefined;
    const serial = serialValue(lines, SERIAL_LINE);
    const issueMs = timeValue(lines, ISSUE_LINE);
    if (code !== undefined && serial !== undefined && issueMs !== undefined) {
      usable += 1;
      newestIssueMs = Math.max(newestIssueMs, issueMs);
    }
    if (code === undefined) {
      unreadable.push(noCode({ serial, issueMs }));
      return;
    }
    const prefix = code.slice(0, 3);
    if (prefix !== 'WAT' && prefix !== 'WAR' && prefix !== 'ALT' && prefix !== 'SUM') {
      ignored += 1;
      return;
    }
    if (serial === undefined || issueMs === undefined) {
      if (prefix === 'ALT' || prefix === 'SUM') {
        ignored += 1;
      } else {
        unreadable.push({
          family: prefix === 'WAT' ? 'watch' : 'warning',
          code,
          ...(serial === undefined ? {} : { serial }),
          ...(issueMs === undefined ? {} : { issueMs }),
          order
        });
      }
      return;
    }
    const result = readEntry(lines, { code, serial, issueMs }, order);
    if (result.type === 'message') messages.push(result.message);
    else if (result.type === 'unreadable') unreadable.push(result.record);
    else ignored += 1;
  });

  if (usable === 0) {
    throw new SwpcShapeError(SHAPE_MESSAGE);
  }
  return { messages, unreadable, ignored, newestIssueMs };
}

// ---------------------------------------------------------------------------
// In effect at nowMs
// ---------------------------------------------------------------------------

function idKey(code: string, serial: number): string {
  return `${code}#${serial}`;
}

function utcDateKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

/** True when `a` is the later watch: issue time, then a higher serial within a code, then file order. */
function laterWatch(a: SwpcWatch, b: SwpcWatch): boolean {
  if (a.issueMs !== b.issueMs) return a.issueMs > b.issueMs;
  if (a.code === b.code && a.serial !== b.serial) return a.serial > b.serial;
  return a.order < b.order;
}

/** True when `a` was issued after `b`: issue time, then the place in the file, which is newest first. */
function issuedAfter(a: SwpcRecordBase, b: SwpcRecordBase): boolean {
  return a.issueMs > b.issueMs || (a.issueMs === b.issueMs && a.order < b.order);
}

/**
 * True when the extension `e` replaces the warning `w` that it names. It replaces only what was
 * issued before it, so a corrected extension under its own serial never replaces itself, and a
 * warning issued again later stays. An extension that starts later than `w` replaces it only from
 * its own start, and never when it was cancelled before that.
 */
function replaces(
  e: SwpcWarning,
  w: SwpcWarning,
  nowMs: number,
  cancelsOf: (m: SwpcRecordBase) => SwpcCancel[]
): boolean {
  if (!issuedAfter(e, w)) return false;
  if (e.validFromMs <= w.validFromMs) return true;
  return e.validFromMs <= nowMs && !cancelsOf(e).some((c) => issuedAfter(c, e) && c.issueMs < e.validFromMs);
}

/** What is in effect at `nowMs`, computed from the whole log on every call (G6). */
export function swpcInEffect(log: SwpcAlertLog, nowMs: number): SwpcInEffect {
  /** The cancellations by the key of the message they name. */
  const cancelsByKey = new Map<string, SwpcCancel[]>();
  const cancelsOf = (m: SwpcRecordBase): SwpcCancel[] => cancelsByKey.get(idKey(m.code, m.serial)) ?? [];
  const isCancelled = (m: SwpcRecordBase): boolean => cancelsOf(m).some((c) => issuedAfter(c, m));
  /** The extensions by the key of the warning they name. */
  const extensionsOf = new Map<string, SwpcWarning[]>();
  const warnings: SwpcWarning[] = [];
  const watches: SwpcWatch[] = [];
  const events: SwpcEvent[] = [];
  const cancels: SwpcCancel[] = [];
  for (const m of log.messages) {
    if (m.kind === 'cancel') {
      // Keys are `code#serial` under the cancel's own code, so a watch or warning cancel (WAT/WAR)
      // and an alert or summary cancel (ALT/SUM) can never name each other's messages.
      const key = idKey(m.code, m.cancelSerial);
      cancelsByKey.set(key, [...(cancelsByKey.get(key) ?? []), m]);
      if (m.family === 'alert' || m.family === 'summary') cancels.push(m);
    } else if (m.kind === 'warning') {
      warnings.push(m);
      if (m.extendsSerial !== undefined) {
        const key = idKey(m.code, m.extendsSerial);
        extensionsOf.set(key, [...(extensionsOf.get(key) ?? []), m]);
      }
    } else if (m.kind === 'watch') watches.push(m);
    else events.push(m);
  }

  const standing = warnings
    .filter((w) => {
      const extensions = extensionsOf.get(idKey(w.code, w.serial)) ?? [];
      return !isCancelled(w) && !extensions.some((e) => replaces(e, w, nowMs, cancelsOf));
    })
    .sort(
      (a, b) =>
        a.validFromMs - b.validFromMs || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0) || a.serial - b.serial
    );
  const inEffectWarnings = standing.filter((w) => w.validFromMs <= nowMs && nowMs < w.endMs + MINUTE_MS);
  const upcoming = standing.filter((w) => w.validFromMs > nowMs);

  // Listed although an extension or a cancellation names its serial, or its named end has passed.
  const isKept = (w: SwpcWarning): boolean =>
    nowMs > w.endMs ||
    cancelsOf(w).length > 0 ||
    (extensionsOf.get(idKey(w.code, w.serial)) ?? []).some((e) => e.serial !== w.serial || issuedAfter(e, w));
  const kept = { warnings: inEffectWarnings.filter(isKept).length, upcoming: upcoming.filter(isKept).length };

  let latest: SwpcWatch | undefined;
  for (const w of watches) {
    if (latest === undefined || laterWatch(w, latest)) latest = w;
  }
  let watch: SwpcInEffectWatch | undefined;
  if (latest !== undefined && !isCancelled(latest)) {
    const today = utcDateKey(nowMs);
    const days = latest.days.filter((d) => d.date >= today);
    if (days.some((d) => d.level >= 1)) {
      watch = { watch: latest, days };
    }
  }

  // An unreadable watch older than the latest readable one is superseded by it (SWPC: "THIS
  // SUPERSEDES ANY/ALL PRIOR WATCHES"); one not older, or with no readable time, is named.
  const latestIssueMs = latest?.issueMs;
  const watchNotSuperseded = (u: SwpcUnreadable): boolean =>
    latestIssueMs === undefined || u.issueMs === undefined || u.issueMs >= latestIssueMs;
  const unreadable = log.unreadable.filter((u) => u.family !== 'watch' || watchNotSuperseded(u));
  const watchUnreadableNewer = latest !== undefined && unreadable.some((u) => u.family === 'watch');

  const inWindow = (m: SwpcRecordBase): boolean => nowMs - SWPC_RECENT_WINDOW_MS < m.issueMs;
  const recent = [
    // Any cancellation of the serial, whatever its time: an event, not a warning in force.
    ...events.filter((e) => cancelsOf(e).length === 0 && inWindow(e)),
    ...cancels.filter(inWindow)
  ].sort((a, b) => b.issueMs - a.issueMs || a.order - b.order);

  return {
    watch,
    watchUnreadableNewer,
    warnings: inEffectWarnings,
    upcoming,
    ...(kept.warnings + kept.upcoming > 0 ? { kept } : {}),
    unreadable,
    recent,
    newestIssueMs: log.newestIssueMs
  };
}

// ---------------------------------------------------------------------------
// Copy
// ---------------------------------------------------------------------------

function zulu(ms: number): string {
  return formatZulu(ms) ?? 'an unknown time';
}

/** At most `SWPC_ALERTS_MAX_LIST_ROWS` rows and `extraRows`, then the count of the rest. */
function capped(items: string[], extraRows = 0): string[] {
  const rows = SWPC_ALERTS_MAX_LIST_ROWS + extraRows;
  if (items.length <= rows) return items;
  return [...items.slice(0, rows), `- and ${items.length - rows} more`];
}

/** The start of a headline that reports an event. `CANCEL ALERT:`, with a serial number or without, does not. */
const EVENT = '^(?:CONTINUED )?(?:ALERT|SUMMARY): ';
const K_INDEX = new RegExp(`${EVENT}Geomagnetic K-index of (\\d)`);
/** Digits, or thousands in correct groups: `10,00` is no number. */
const FLUX = '(\\d{1,3}(?:,\\d{3})+|\\d{1,9}) ?pfu';
const CLASS = '([MX])(\\d{1,3}(?:\\.\\d+)?)';
const PROTON = new RegExp(`${EVENT}Proton Event (\\d+) ?MeV .*exceeded ${FLUX}`);
const FLARE = new RegExp(`${EVENT}X-[Rr]ay .*exceeded ${CLASS}`);
const ONLY_FLUX = new RegExp(`^${FLUX}$`);
const ONLY_CLASS = new RegExp(`^${CLASS}$`);

const fluxOf = (digits: string): number => Number(digits.replaceAll(',', ''));
/** M5 is 5, X1 is 10. */
const flareOf = (letter: string, size: string): number => Number(size) * (letter === 'X' ? 10 : 1);

/**
 * The scale and the strength of an alert or summary: K-index, proton flux at one energy, or X-ray flare. The headline
 * gives the threshold that was passed. A summary also gives the measured peak in `lines`, which then decides and is
 * returned as `measured`; one below the threshold contradicts it and is not used. Undefined for every other message.
 */
function eventStrength(headline: string, lines: string[]): SwpcStrength | undefined {
  const kp = K_INDEX.exec(headline);
  if (kp) return { scale: 'K', value: Number(kp[1]) };
  const proton = PROTON.exec(headline);
  if (proton) {
    const peak = ONLY_FLUX.exec(lineValue(lines, `Maximum ${proton[1]}MeV Flux:`) ?? '');
    return stronger(`proton ${proton[1]}`, fluxOf(proton[2]), peak && { value: fluxOf(peak[1]), measured: peak[0] });
  }
  const flare = FLARE.exec(headline);
  if (!flare) return undefined;
  const peak = ONLY_CLASS.exec(lineValue(lines, 'X-ray Class:') ?? '');
  return stronger('X-ray', flareOf(flare[1], flare[2]), peak && { value: flareOf(peak[1], peak[2]), measured: peak[0] });
}

function stronger(scale: string, threshold: number, peak: { value: number; measured: string } | null): SwpcStrength {
  return peak && peak.value >= threshold ? { scale, ...peak } : { scale, value: threshold };
}

/** Of the messages the list leaves out, the strongest of each scale when no listed one is as strong. */
function strongestCut(recent: Array<SwpcEvent | SwpcCancel>): SwpcEvent[] {
  const best = new Map<string, { value: number; cut?: SwpcEvent }>();
  recent.forEach((e, i) => {
    if (e.kind === 'cancel' || !e.strength) return;
    const { scale, value } = e.strength;
    if (value <= (best.get(scale)?.value ?? -1)) return;
    best.set(scale, { value, ...(i < SWPC_ALERTS_MAX_LIST_ROWS ? {} : { cut: e }) });
  });
  return [...best.values()].flatMap(({ cut }) => cut ?? []);
}

/** `isAlone`: not in a row of the list, which has the issue time and stands for no other message. */
function eventText(e: SwpcEvent, isAlone = false): string {
  const text = isAlone && e.strength?.measured ? `${e.headline}, measured ${e.strength.measured}` : e.headline;
  if (e.detail !== undefined) return `${text} (${e.detail.label} ${zulu(e.detail.ms)})`;
  return isAlone ? `${text} (issued ${zulu(e.issueMs)})` : text;
}

function watchDayText(day: SwpcWatchDay): string {
  const words = day.level === 0 ? 'below G1 (none)' : (G_WORDS[String(day.level)] ?? `G${day.level}`);
  return `${formatDayLabel(day.date)}: ${words}`;
}

function unreadableLine(u: SwpcUnreadable): string {
  const name =
    u.code !== undefined
      ? `SWPC message ${u.code}`
      : `SWPC message with no readable code${u.productId === undefined ? '' : ` (product ${u.productId})`}`;
  const serial = u.serial === undefined ? 'serial not readable' : `serial ${u.serial}`;
  const issued = u.issueMs === undefined ? 'issue time not readable' : `issued ${zulu(u.issueMs)}`;
  return `- ${name}, ${serial}, ${issued}`;
}

/** The `## SWPC Watches and Warnings` section, or its not-an-all-clear failure line. */
export function formatWatchesSection(part: Part<SwpcInEffect>): string {
  if (!part.ok) {
    return formatSectionFailure(SWPC_WATCHES_HEADING, part.reason);
  }
  const v = part.value;
  const upcoming = v.upcoming ?? [];
  const extended = (w: SwpcWarning): string => (w.extendsSerial === undefined ? '' : ' (extended)');
  const blocks: string[] = [];
  if (v.watch === undefined && v.warnings.length === 0 && upcoming.length === 0 && v.unreadable.length === 0) {
    blocks.push(`No SWPC watch or warning is in effect in NOAA's feed (newest message ${zulu(v.newestIssueMs)}).`);
  } else {
    const watchUnreadable = v.unreadable.some((u) => u.family !== 'warning');
    const warningUnreadable = v.unreadable.some((u) => u.family !== 'watch');
    const top: string[] = [];
    if (v.watch !== undefined) {
      const days = v.watch.days.map(watchDayText).join(', ');
      const suffix = v.watchUnreadableNewer
        ? ' — a newer watch message could not be read (below) and may supersede it.'
        : '';
      top.push(`**Geomagnetic storm watch** (issued ${zulu(v.watch.watch.issueMs)}): ${days}${suffix}`);
    } else if (!watchUnreadable) {
      top.push('**Geomagnetic storm watch:** none in effect.');
    }
    if (v.warnings.length > 0) {
      top.push('**Warnings in effect:**');
      top.push(
        ...capped(
          v.warnings.map(
            (w) => `- Valid ${zulu(w.validFromMs)} to ${zulu(w.endMs)}${extended(w)}: ${w.headline}`
          ),
          v.kept?.warnings
        )
      );
    } else if (!warningUnreadable) {
      top.push(upcoming.length > 0 ? '**Warnings:** none in effect now.' : '**Warnings:** none in effect.');
    }
    if (top.length > 0) blocks.push(top.join('\n'));
    if (upcoming.length > 0) {
      // A block of its own: Markdown would join the heading to the line above it (G233).
      blocks.push(
        [
          '**Warnings issued, not started yet:**',
          ...capped(
            upcoming.map(
              (w) => `- Starts ${zulu(w.validFromMs)}, valid to ${zulu(w.endMs)}${extended(w)}: ${w.headline}`
            ),
            v.kept?.upcoming
          )
        ].join('\n')
      );
    }
    if (v.unreadable.length > 0) {
      blocks.push(
        [
          '**Could not be read** — whether these are in effect is unknown; not an all-clear:',
          ...capped(v.unreadable.map(unreadableLine))
        ].join('\n')
      );
    }
  }
  let text = `## ${SWPC_WATCHES_HEADING}\n\n${blocks.join('\n\n')}`;
  if (v.recent.length > 0) {
    const items = v.recent.map((e) => {
      if (e.kind === 'cancel') {
        // Parse always sets `text` on an alert/summary cancel; the fallback is server-owned text only.
        return `- ${zulu(e.issueMs)}: Cancelled: ${e.text ?? `SWPC message ${e.code} serial ${e.cancelSerial}`}`;
      }
      return `- ${zulu(e.issueMs)}: ${eventText(e)}`;
    });
    text += `\n\n### ${RECENT_HEADING}\n\n${capped(items).join('\n')}`;
    const strongest = strongestCut(v.recent);
    if (strongest.length > 0) {
      const all = strongest.length === items.length - SWPC_ALERTS_MAX_LIST_ROWS;
      text += `${all ? '' : ', among them'}: ${strongest.map((e) => eventText(e, true)).join('; ')}`;
    }
  }
  return text;
}
