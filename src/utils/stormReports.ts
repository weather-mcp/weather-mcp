import { UnitPreferences } from '../config/units.js';
import { bearingDegrees, calculateDistance } from './distance.js';
import { displayValue } from './displayBanding.js';
import { isInUS } from './geography.js';
import { isInWesternAleutians } from './nwsJurisdiction.js';
import { UNSAFE_TEXT_CHAR_CLASS } from './upstreamText.js';
import { convertDistanceFromKm } from './unitFormat.js';

/**
 * SPC local storm reports: parse one `YYMMDD_rpts_filtered.csv` day file, gate a
 * date range, and select the reports near a point (pure; no I/O, no clock read).
 *
 * The file holds three sections (tornado, wind, hail), each with its own header
 * row. Columns are read by header name; the section kind comes from the
 * magnitude column's name. A `"` in a comment is literal: the feed does not quote.
 */

export type StormReportKind = 'tornado' | 'wind' | 'hail';

export interface StormReport {
  kind: StormReportKind;
  /** `HHMM` UTC, validated 0000-2359. */
  hhmm: string;
  /** Raw tornado scale (three column spellings, below) / Speed / Size field, trimmed. */
  magnitude: string;
  location: string;
  county: string;
  state: string;
  lat: number;
  lon: number;
  /** Raw, not yet collapsed to one line. */
  comments: string;
}

export interface StormReportFile {
  reports: StormReport[];
  /** True when the file held more than `STORM_REPORT_MAX_ROWS` data rows. `reports` is then empty (G8). */
  trimmed: boolean;
  /** Data rows that could not be read. The section states the count: any of them may be near the point. */
  skippedRows: number;
}

export interface NearbyStormReport extends StormReport {
  distanceKm: number;
  bearingDeg: number;
}

/** Fixed message; never carries body text. */
export class SpcStormReportShapeError extends Error {
  constructor() {
    super('SPC storm reports file has an unexpected shape');
    this.name = 'SpcStormReportShapeError';
  }
}

export const STORM_REPORT_MAX_ROWS = 5000;
/** 25 statute miles. */
export const STORM_REPORT_RADIUS_KM = 40.2336;
export const STORM_REPORT_MAX_LISTED = 10;
export const STORM_REPORT_MAX_DAYS = 7;
export const STORM_REPORT_ARCHIVE_START = '2011-10-01';

const KIND_ORDER: Record<StormReportKind, number> = { tornado: 0, wind: 1, hail: 2 };
/**
 * SPC has spelled the tornado column three ways: `F-Scale` to 2012-08-05, `F Scale`
 * on 2012-08-06, `F_Scale` since. Exact names only: another one is a changed file.
 */
const MAGNITUDE_COLUMN_KIND: Record<string, StormReportKind> = {
  'F-Scale': 'tornado',
  'F Scale': 'tornado',
  F_Scale: 'tornado',
  Speed: 'wind',
  Size: 'hail',
};
const COMMON_COLUMNS = ['Time', 'Location', 'County', 'State', 'Lat', 'Lon', 'Comments'] as const;

interface SectionHeader {
  kind: StormReportKind;
  index: Record<string, number>;
  width: number;
}

function parseHeader(fields: string[]): SectionHeader {
  const names = fields.map((f) => f.trim());
  const magnitudeName = names.find((n) => Object.prototype.hasOwnProperty.call(MAGNITUDE_COLUMN_KIND, n));
  if (magnitudeName === undefined) throw new SpcStormReportShapeError();
  const index: Record<string, number> = {};
  names.forEach((n, i) => {
    if (!(n in index)) index[n] = i;
  });
  for (const c of COMMON_COLUMNS) {
    if (!(c in index)) throw new SpcStormReportShapeError();
  }
  return { kind: MAGNITUDE_COLUMN_KIND[magnitudeName], index: { ...index, magnitude: index[magnitudeName] }, width: names.length };
}

function validHhmm(s: string): boolean {
  if (!/^\d{4}$/.test(s)) return false;
  const hh = Number(s.slice(0, 2));
  const mm = Number(s.slice(2, 4));
  return hh < 24 && mm < 60;
}

function finiteInRange(s: string, limit: number): number | undefined {
  if (s.trim() === '') return undefined;
  const n = Number(s);
  if (!Number.isFinite(n) || Math.abs(n) > limit) return undefined;
  return n;
}

/**
 * Parse one report-day CSV. Refuses (throws) a body that is not a non-empty
 * string or that does not carry all three sections exactly once. A file over
 * `STORM_REPORT_MAX_ROWS` data rows returns no reports and `trimmed: true`.
 */
export function parseStormReportCsv(body: unknown): StormReportFile {
  if (typeof body !== 'string' || body.length === 0) throw new SpcStormReportShapeError();

  const lines = body.split(/\r?\n/).filter((l) => l.trim() !== '');
  const reports: StormReport[] = [];
  const seen = new Set<StormReportKind>();
  let header: SectionHeader | undefined;
  let skippedRows = 0;
  let dataRows = 0;
  let overCap = false;

  for (const line of lines) {
    const fields = line.split(',');
    if (fields[0].trim() === 'Time') {
      header = parseHeader(fields);
      if (seen.has(header.kind)) throw new SpcStormReportShapeError();
      seen.add(header.kind);
      continue;
    }
    if (header === undefined) throw new SpcStormReportShapeError();

    dataRows += 1;
    if (dataRows > STORM_REPORT_MAX_ROWS) {
      // G8: a defensive cap never asserts absence, so keep none of the partial set.
      // Keep scanning, so the section headers are still checked below: an over-cap
      // body that lacks a section is malformed, not trimmed.
      overCap = true;
      continue;
    }

    if (fields.length < header.width) {
      skippedRows += 1;
      continue;
    }
    // Extra fields rejoin into Comments, which is the last column.
    let row = fields;
    if (fields.length > header.width) {
      if (header.index.Comments !== header.width - 1) {
        skippedRows += 1;
        continue;
      }
      row = [...fields.slice(0, header.width - 1), fields.slice(header.width - 1).join(',')];
    }

    const hhmm = row[header.index.Time].trim();
    const lat = finiteInRange(row[header.index.Lat], 90);
    const lon = finiteInRange(row[header.index.Lon], 180);
    if (!validHhmm(hhmm) || lat === undefined || lon === undefined) {
      skippedRows += 1;
      continue;
    }
    reports.push({
      kind: header.kind,
      hhmm,
      magnitude: row[header.index.magnitude].trim(),
      location: row[header.index.Location].trim(),
      county: row[header.index.County].trim(),
      state: row[header.index.State].trim(),
      lat,
      lon,
      comments: row[header.index.Comments].trim(),
    });
  }

  if (seen.size !== 3) throw new SpcStormReportShapeError();
  if (overCap) return { reports: [], trimmed: true, skippedRows: 0 };
  return { reports, trimmed: false, skippedRows };
}

/** True when the point may have SPC reports: `isInUS`, or the western Aleutians west of 180°. */
export function isStormReportPoint(latitude: number, longitude: number): boolean {
  return isInUS(latitude, longitude) || isInWesternAleutians(latitude, longitude);
}

function parseDay(s: string): number | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s.split('T')[0]);
  if (!m) return undefined;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const t = Date.UTC(y, mo - 1, d);
  const back = new Date(t);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return undefined;
  return t;
}

function formatDay(t: number): string {
  return new Date(t).toISOString().slice(0, 10);
}

/**
 * The inclusive list of SPC report days for a request, or `null` when the gate
 * fails: a malformed date, an end before the start, more than
 * `STORM_REPORT_MAX_DAYS` days, or a start before `STORM_REPORT_ARCHIVE_START`.
 * Never reads the local zone (G162).
 */
export function stormReportDays(startDate: string, endDate: string): string[] | null {
  if (typeof startDate !== 'string' || typeof endDate !== 'string') return null;
  const start = parseDay(startDate);
  const end = parseDay(endDate);
  if (start === undefined || end === undefined || end < start) return null;
  const archive = parseDay(STORM_REPORT_ARCHIVE_START);
  if (archive === undefined || start < archive) return null;
  const DAY = 86_400_000;
  const count = Math.round((end - start) / DAY) + 1;
  if (count > STORM_REPORT_MAX_DAYS) return null;
  const days: string[] = [];
  for (let i = 0; i < count; i += 1) days.push(formatDay(start + i * DAY));
  return days;
}

/**
 * The SPC report day before `day`. Its file runs to 12:00 UTC on `day`, so it holds the reports from the
 * first hours of `day` in local time.
 */
export function previousReportDay(day: string): string {
  const t = parseDay(day);
  if (t === undefined) throw new SpcStormReportShapeError();
  return formatDay(t - 86_400_000);
}

/** The instant of a report: `HHMM >= 1200` is on `reportDay`, earlier is on the next UTC date. */
export function reportInstantUtc(reportDay: string, hhmm: string): Date {
  const day = parseDay(reportDay);
  if (day === undefined || !validHhmm(hhmm)) throw new SpcStormReportShapeError();
  const hh = Number(hhmm.slice(0, 2));
  const mm = Number(hhmm.slice(2, 4));
  const nextDay = hh < 12 ? 86_400_000 : 0;
  return new Date(day + nextDay + hh * 3_600_000 + mm * 60_000);
}

/**
 * The radius as the reader sees it: 25 miles, or its km equivalent, rounded to
 * one decimal in the caller's unit (G69).
 */
export function stormReportRadiusDisplay(prefs: UnitPreferences): number {
  return displayValue(convertDistanceFromKm(STORM_REPORT_RADIUS_KM, prefs), 1);
}

function sortKey(hhmm: string): number {
  const n = Number(hhmm);
  return n >= 1200 ? n : n + 2400;
}

/**
 * Reports within the radius, nearest first. A report is kept when its distance,
 * rounded to one decimal in the caller's distance unit, is no more than the
 * radius rounded the same way, so a rendered distance never exceeds the radius
 * its heading states (G69). Ties break by report-day order, then kind.
 */
export function selectNearbyReports(
  file: StormReportFile,
  lat: number,
  lon: number,
  prefs: UnitPreferences
): { listed: NearbyStormReport[]; remainder: number } {
  const radius = stormReportRadiusDisplay(prefs);
  const near: NearbyStormReport[] = [];
  for (const r of file.reports) {
    const distanceKm = calculateDistance(lat, lon, r.lat, r.lon);
    if (displayValue(convertDistanceFromKm(distanceKm, prefs), 1) > radius) continue;
    near.push({ ...r, distanceKm, bearingDeg: bearingDegrees(lat, lon, r.lat, r.lon) });
  }
  near.sort(
    (a, b) =>
      a.distanceKm - b.distanceKm ||
      sortKey(a.hhmm) - sortKey(b.hhmm) ||
      KIND_ORDER[a.kind] - KIND_ORDER[b.kind]
  );
  return {
    listed: near.slice(0, STORM_REPORT_MAX_LISTED),
    remainder: Math.max(0, near.length - STORM_REPORT_MAX_LISTED),
  };
}

/**
 * The report day closes at 12:00 UTC on the next date. More than 48 h past the
 * close the file is final; before that it is still filling or being corrected.
 */
export function stormReportTtlMs(reportDay: string, nowMs: number, finalMs: number, fillingMs: number): number {
  const day = parseDay(reportDay);
  if (day === undefined) return fillingMs;
  const closeMs = day + 86_400_000 + 12 * 3_600_000;
  return nowMs - closeMs > 48 * 3_600_000 ? finalMs : fillingMs;
}

/**
 * Whitespace, the shared control/bidi class and the two line separators, one run at a time.
 * No `u` flag, as at every other splice site of the class.
 */
const ONE_LINE_FOLD = new RegExp(
  `[\\s${UNSAFE_TEXT_CHAR_CLASS}${String.raw`\u2028\u2029`}]+`,
  'g',
);

/**
 * Collapse whitespace and the shared control/bidi class to single spaces, trim, and cut to
 * `maxChars` with a trailing `…`. The text is rendered outside any code span,
 * so nothing is escaped (G116).
 */
export function oneLine(text: string, maxChars: number): string {
  const flat = text
    .replace(ONE_LINE_FOLD, ' ')
    .trim();
  if (flat.length <= maxChars) return flat;
  return `${flat.slice(0, Math.max(0, maxChars - 1))}…`;
}
