/**
 * SNOTEL snowpack: pure station pick, data parse and section copy.
 *
 * Zero I/O, no clock read, no config import. The service fetches, this module
 * narrows and computes, the handler renders. A pure module cannot log, so a
 * trimmed station list is reported as a flag for the service to warn on.
 *
 * Verified live 2026-11-30: 919 active sites in AK AZ CA CO ID MT NM NV OR SD UT
 * WA WY; the data call lists elements in no fixed order, so elements are read
 * by `elementCode`.
 */

import type {
  SnotelDataElement,
  SnotelDataEntry,
  SnotelMedianPeak,
  SnotelStationRow,
  SnotelValue
} from '../types/snotel.js';
import type { UnitPreferences } from '../config/units.js';
import { bearingDegrees, calculateDistance, compassPoint } from './distance.js';
import { convertDistanceFromKm, distanceLabel } from './unitFormat.js';
import { oneLine } from './stormReports.js';
import { finiteOrNull } from './finiteSample.js';

export interface SnotelStation {
  /** e.g. '415:CO:SNTL'. */
  triplet: string;
  name: string;
  stateCode: string;
  elevationFt: number;
  latitude: number;
  longitude: number;
}

export interface SnotelStationList {
  stations: SnotelStation[];
  trimmed: boolean;
  skippedRows: number;
}

/** `date` is the site's own published day, `YYYY-MM-DD`. */
export interface SnotelReading {
  date: string;
  value: number;
  median: number | undefined;
}

export interface SnotelSiteData {
  /** Latest WTEQ (inches) with a finite value. */
  swe: SnotelReading | undefined;
  /** Latest SNWD (inches) with a finite value. */
  depth: { date: string; value: number } | undefined;
  medianPeak: { month: number; day: number; value: number } | undefined;
  /** The median date on which the snow water at the site reaches its end; a young site has none. */
  medianMeltout?: { month: number; day: number };
  /** Any WTEQ or SNWD element whose `storedUnitCode` is not `in`. */
  unknownUnit: boolean;
}

/** Thrown with a fixed message, never body text. */
export class SnotelShapeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnotelShapeError';
  }
}

/** Station list measured at 407,574 B; 10.3x. */
export const SNOTEL_MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
/** 919 measured, 2.2x. */
export const SNOTEL_MAX_STATIONS = 2000;
/** Per element; the window is 8 dates. */
export const SNOTEL_MAX_VALUES = 64;
export const SNOTEL_RADIUS_KM = 25;
export const SNOTEL_WINDOW_DAYS = 8;
/**
 * The longest wait for the section: its two requests run one after the other. Measured 2026-12-25, site list plus one
 * site's data: 1.6 to 2.1 s in four cold pairs, 1.8 to 6.9 s in eight more, and 11.4 s for one call through the built server.
 */
export const SNOWPACK_SECTION_WAIT_MS = 20_000;
/** Measured extremes (lat 32.92-70.28, lon -164.92 to -103.79) plus about 1.5 degrees. A request gate only. */
export const SNOTEL_SUPERSET_BOX = { south: 31.5, north: 71.5, west: -168.0, east: -102.5 } as const;

const TRIPLET_PATTERN = /^\d+:[A-Z]{2}:SNTL$/;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86_400_000;
const NAME_MAX_CHARS = 80;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
const MM_PER_INCH = 25.4;
const CM_PER_INCH = 2.54;
const FEET_PER_METER = 3.28084;

export function inSnotelSupersetBox(lat: number, lon: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= SNOTEL_SUPERSET_BOX.south &&
    lat <= SNOTEL_SUPERSET_BOX.north &&
    lon >= SNOTEL_SUPERSET_BOX.west &&
    lon <= SNOTEL_SUPERSET_BOX.east
  );
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function parseSnotelStations(body: unknown): SnotelStationList {
  if (!Array.isArray(body)) {
    throw new SnotelShapeError('SNOTEL station list is not usable');
  }
  const stations: SnotelStation[] = [];
  let usable = 0;
  let skippedRows = 0;
  let trimmed = false;
  for (const raw of body as unknown[]) {
    const row: SnotelStationRow | undefined = isRecord(raw) ? (raw as SnotelStationRow) : undefined;
    const triplet = row?.stationTriplet;
    const name = row?.name;
    const elevation = row?.elevation;
    const lat = row?.latitude;
    const lon = row?.longitude;
    if (
      row === undefined ||
      typeof triplet !== 'string' ||
      !TRIPLET_PATTERN.test(triplet) ||
      typeof name !== 'string' ||
      !isFiniteNumber(elevation) ||
      !isFiniteNumber(lat) ||
      !isFiniteNumber(lon) ||
      lat < -90 ||
      lat > 90 ||
      lon < -180 ||
      lon > 180
    ) {
      skippedRows++;
      continue;
    }
    usable++;
    if (stations.length >= SNOTEL_MAX_STATIONS) {
      trimmed = true;
      continue;
    }
    stations.push({
      triplet,
      name: name.trim(),
      stateCode: typeof row.stateCode === 'string' ? row.stateCode : '',
      elevationFt: elevation,
      latitude: lat,
      longitude: lon
    });
  }
  if (usable === 0) {
    throw new SnotelShapeError('SNOTEL station list is not usable');
  }
  return { stations, trimmed, skippedRows };
}

export function nearestSnotelStation(
  list: SnotelStationList,
  lat: number,
  lon: number
): { station: SnotelStation; distanceKm: number; bearingDeg: number } | undefined {
  // A site from a retained prefix may not be the nearest (G8).
  if (list.trimmed) return undefined;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return undefined;
  const found: Array<{ station: SnotelStation; distanceKm: number }> = [];
  for (const station of list.stations) {
    const distanceKm = calculateDistance(lat, lon, station.latitude, station.longitude);
    if (distanceKm <= SNOTEL_RADIUS_KM) found.push({ station, distanceKm });
  }
  if (found.length === 0) return undefined;
  found.sort((a, b) =>
    a.distanceKm !== b.distanceKm
      ? a.distanceKm - b.distanceKm
      : a.station.triplet < b.station.triplet
        ? -1
        : a.station.triplet > b.station.triplet
          ? 1
          : 0
  );
  const best = found[0];
  return {
    station: best.station,
    distanceKm: best.distanceKm,
    bearingDeg: bearingDegrees(lat, lon, best.station.latitude, best.station.longitude)
  };
}

function utcDateString(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getUTCFullYear()).padStart(4, '0')}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

/** The UTC date of `nowMs` and the date 7 days earlier (8 dates inclusive). */
export function snotelWindow(nowMs: number): { beginDate: string; endDate: string } {
  const d = new Date(nowMs);
  const endDayMs = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  return {
    beginDate: utcDateString(endDayMs - (SNOTEL_WINDOW_DAYS - 1) * DAY_MS),
    endDate: utcDateString(endDayMs)
  };
}

function validDate(s: unknown): s is string {
  if (typeof s !== 'string') return false;
  const m = DATE_PATTERN.exec(s);
  if (m === null) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  // Round-trip through Date.UTC so an impossible calendar date (2026-02-31) is refused.
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

/**
 * The latest usable value (finite, not negative, valid date); a bad row is skipped, never read
 * as 0. Snow water and depth cannot be negative (sensor drift publishes small negatives), and a
 * negative median is treated as unpublished (diff review codex-BLOCKER-1).
 */
function latestValue(values: SnotelValue[]): { date: string; value: number; median: number | undefined } | undefined {
  let best: { date: string; value: number; median: number | undefined } | undefined;
  for (const v of values) {
    if (typeof v !== 'object' || v === null) continue;
    if (!validDate(v.date)) continue;
    if (v.value == null || !Number.isFinite(v.value) || v.value < 0) continue;
    if (best === undefined || v.date > best.date) {
      best = {
        date: v.date,
        value: v.value,
        median: v.median != null && Number.isFinite(v.median) && v.median >= 0 ? v.median : undefined
      };
    }
  }
  return best;
}

function readValues(el: SnotelDataElement): SnotelValue[] {
  const values = el.values;
  if (values == null) return [];
  if (!Array.isArray(values)) throw new SnotelShapeError('SNOTEL data is not usable');
  if (values.length > SNOTEL_MAX_VALUES) throw new SnotelShapeError('SNOTEL data is not usable');
  return values;
}

/** A date of any year: whole numbers that the calendar has, or undefined. */
function readMonthDay(month: unknown, day: unknown): { month: number; day: number } | undefined {
  if (
    isFiniteNumber(month) &&
    Number.isInteger(month) &&
    month >= 1 &&
    month <= 12 &&
    isFiniteNumber(day) &&
    Number.isInteger(day) &&
    day >= 1 &&
    // A leap-year round trip refuses an impossible date such as Feb 31 (Feb 29 stays valid).
    new Date(Date.UTC(2000, month - 1, day)).getUTCDate() === day
  ) {
    return { month, day };
  }
  return undefined;
}

function readMedianPeak(p: SnotelMedianPeak | null | undefined): SnotelSiteData['medianPeak'] {
  if (typeof p !== 'object' || p === null) return undefined;
  const date = readMonthDay(p.month, p.day);
  return date !== undefined && isFiniteNumber(p.value) && p.value >= 0 ? { ...date, value: p.value } : undefined;
}

/** `undefined` means no data for the triplet (`[]` or an entry that is absent). */
export function parseSnotelData(body: unknown, triplet: string): SnotelSiteData | undefined {
  if (!Array.isArray(body)) {
    throw new SnotelShapeError('SNOTEL data is not usable');
  }
  const entry = (body as unknown[]).find(
    (e): e is SnotelDataEntry => isRecord(e) && e.stationTriplet === triplet
  );
  if (entry === undefined) return undefined;
  const elements = entry.data;
  if (elements != null && !Array.isArray(elements)) {
    throw new SnotelShapeError('SNOTEL data is not usable');
  }

  let swe: SnotelReading | undefined;
  let depth: SnotelSiteData['depth'];
  let medianPeak: SnotelSiteData['medianPeak'];
  let medianMeltout: SnotelSiteData['medianMeltout'];
  let unknownUnit = false;

  for (const el of elements ?? []) {
    if (typeof el !== 'object' || el === null) continue;
    const code = el.stationElement?.elementCode;
    if (code !== 'WTEQ' && code !== 'SNWD') continue;
    const values = readValues(el);
    if (el.stationElement?.storedUnitCode !== 'in') {
      unknownUnit = true;
      continue;
    }
    const latest = latestValue(values);
    if (code === 'WTEQ') {
      if (latest !== undefined) swe = latest;
      medianPeak = readMedianPeak(el.timingCentralTendencies?.medianPeak);
      const meltout = el.timingCentralTendencies?.medianMeltout;
      medianMeltout = readMonthDay(meltout?.month, meltout?.day);
    } else if (latest !== undefined) {
      depth = { date: latest.date, value: latest.value };
    }
  }
  return { swe, depth, medianPeak, medianMeltout, unknownUnit };
}

/** Reads the raw published values: a summer day with both 0, or a young site at 0 with no median, renders nothing. */
export function hasSnowToReport(data: SnotelSiteData): boolean {
  const swe = data.swe;
  return (
    swe !== undefined &&
    (swe.value > 0 || (swe.median !== undefined && swe.median > 0))
  );
}

function monthDay(date: string): string {
  const m = DATE_PATTERN.exec(date);
  if (m === null) return date;
  return `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}`;
}

/** `null` when the metric conversion overflows: the caller omits the value. */
function sweText(inches: number, prefs: UnitPreferences): string | null {
  if (prefs.precipitation !== 'mm') return `${inches.toFixed(1)} in`;
  const mm = finiteOrNull(inches * MM_PER_INCH);
  return mm === null ? null : `${Math.round(mm)} mm`;
}

/** `null` when the metric conversion overflows: the caller omits the clause. */
function depthText(inches: number, prefs: UnitPreferences): string | null {
  if (prefs.precipitation !== 'mm') return `${Math.round(inches)} in`;
  const cm = finiteOrNull(inches * CM_PER_INCH);
  return cm === null ? null : `${Math.round(cm)} cm`;
}

function elevationText(feet: number, prefs: UnitPreferences): string {
  const fmt = new Intl.NumberFormat('en-US');
  return prefs.distance === 'km'
    ? `${fmt.format(Math.round(feet / FEET_PER_METER))} m`
    : `${fmt.format(Math.round(feet))} ft`;
}

export function formatSnowpackSection(
  station: SnotelStation,
  distanceKm: number,
  bearingDeg: number,
  data: SnotelSiteData,
  prefs: UnitPreferences
): string {
  const swe = data.swe;
  if (swe === undefined) {
    throw new SnotelShapeError('SNOTEL snow water equivalent is missing');
  }
  // SWE is the section's subject: an overflowing value omits the section.
  const sweShown = sweText(swe.value, prefs);
  if (sweShown === null) return '';
  const shownDistance = Math.round(convertDistanceFromKm(distanceKm, prefs));
  const label = distanceLabel(prefs);
  const distance = shownDistance < 1 ? `less than 1 ${label}` : `${shownDistance} ${label}`;

  let pct: string;
  if (swe.median === undefined) {
    pct = 'no median is published for this site';
  } else if (swe.median > 0) {
    const percent = finiteOrNull((100 * swe.value) / swe.median);
    const medianShown = sweText(swe.median, prefs);
    // The percent is a comparison against the median: it leaves with it (G68).
    pct = percent === null || medianShown === null
      ? 'no median is published for this site'
      : `${Math.round(percent)}% of median (${medianShown})`;
  } else {
    pct = 'above a median of 0';
  }

  let depthClause = '';
  if (data.depth !== undefined) {
    const on = data.depth.date !== swe.date ? ` on ${monthDay(data.depth.date)}` : '';
    const depthShown = depthText(data.depth.value, prefs);
    if (depthShown !== null) depthClause = ` · snow depth ${depthShown}${on}`;
  }

  const lines = [
    '',
    '## Mountain Snowpack (SNOTEL)',
    '',
    `**${oneLine(station.name, NAME_MAX_CHARS)} SNOTEL** (${elevationText(station.elevationFt, prefs)}, ${distance} ${compassPoint(bearingDeg)}) — snow water equivalent ${sweShown} on ${monthDay(swe.date)}, ${pct}${depthClause}.`
  ];
  const season: string[] = [];
  if (data.medianPeak !== undefined) {
    const p = data.medianPeak;
    const peakShown = sweText(p.value, prefs);
    if (peakShown !== null) season.push(`Median peak ${peakShown} around ${MONTHS[p.month - 1]} ${p.day}.`);
  }
  if (data.medianMeltout !== undefined) {
    const m = data.medianMeltout;
    season.push(`Median date the snow is gone: around ${MONTHS[m.month - 1]} ${m.day}.`);
  }
  if (season.length > 0) lines.push(season.join(' '));
  lines.push(
    '*Measured at the SNOTEL site, not at this location; snowpack changes sharply with elevation and exposure.*',
    '*Source: USDA NRCS SNOTEL*'
  );
  return lines.join('\n');
}
