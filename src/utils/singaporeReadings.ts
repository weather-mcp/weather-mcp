/**
 * NEA Singapore measured readings (WBGT, rain, air temperature, relative humidity): pure,
 * zero-I/O middle layer.
 *
 * Three-layer split: `NeaSingaporeService` fetches each national file, this module parses it,
 * judges a reading against a clock it is handed, selects the station and renders the section, and
 * the handler decides when the section runs. This module owns the constants below; the service
 * imports them from here, never the reverse. It makes no network call and imports no service.
 *
 * Posture (G4, G6, G7, G8, G56, G162, G197, G242, G246):
 * - A body with no usable envelope throws one fixed error and is never cached. A list over
 *   `NEA_MAX_ENTRIES` throws before any station is kept.
 * - Every upstream field is read as `unknown`, by name. The WBGT time is `datetime`, the instant
 *   of the reading. `updatedTimestamp` is the publication time and is never read.
 * - A number is a finite number or a plain decimal string. `"NA"`, `""`, `null` and `"0x1A"` are
 *   never numbers, and 0 stays a reading.
 * - The cache holds the parsed stations with the file's instant. Age, range-of-time and the
 *   station choice are computed on every call.
 * - The heat-stress word is NEA's own, from a closed list. This module computes no band.
 */

import { DateTime } from 'luxon';
import type { UnitPreferences } from '../config/units.js';
import { calculateDistance, kmToMiles } from './distance.js';
import { displayValue } from './displayBanding.js';
import { formatObservationAge } from './timezone.js';
import {
  convertDistanceFromKm,
  convertPrecipFromMm,
  convertTemperatureFromC,
  distanceLabel,
  temperatureLabel
} from './unitFormat.js';
import { singleLineText } from './upstreamText.js';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/**
 * The box a Singapore point must sit in before any request is made (inclusive on both sides). A
 * request filter only, never a rendered claim: it holds Johor Bahru and the Riau coast beside
 * it, and the country test decides what the section says (G53).
 */
export const SINGAPORE_BOX = {
  minLatitude: 1.13,
  maxLatitude: 1.49,
  minLongitude: 103.58,
  maxLongitude: 104.15
} as const;

/** Stations farther than this from the point are not used, in kilometres. */
export const NEA_RADIUS_KM = 10;
/** A file whose newest record is older than this is not shown: exactly 60 min is shown, 1 ms more is not. */
export const NEA_MAX_AGE_MS = 60 * 60 * 1000;
/** A stamp this far ahead of the clock reads as just now; one millisecond more is not a reading. */
export const NEA_FUTURE_SKEW_MS = 5 * 60 * 1000;
/** Most entries any one list may hold (about 90 is the most seen). A longer list throws (G8). */
export const NEA_MAX_ENTRIES = 500;
/** Largest answer body the service accepts (20 times the largest measured). */
export const NEA_MAX_RESPONSE_BYTES = 256 * 1024;
/** The one wait for the whole section, in milliseconds. */
export const NEA_SECTION_WAIT_MS = 6_000;
/** Plausible values, inclusive. A value outside its range is not a reading. */
export const NEA_RANGES = {
  wbgt: { min: 10, max: 45 },
  rainfall: { min: 0, max: 50 },
  temperature: { min: 10, max: 45 },
  humidity: { min: 1, max: 100 }
} as const;
/** The licence the notice links to. Only this module holds it (G218). */
export const NEA_LICENCE_URL = 'https://data.gov.sg/open-data-licence';
/** The zone every shown time and the access date use. */
export const NEA_TIME_ZONE = 'Asia/Singapore';

/** Fixed message: the answer was not a usable file. */
export const NEA_UNUSABLE_MESSAGE = 'NEA Singapore returned an unusable response';

/** NEA's heat-stress words, matched exactly. Any other word shows the value with no level. */
export const NEA_HEAT_LEVELS = ['Low', 'Moderate', 'High'] as const;

// The upstream's type and unit strings for the three station files, matched exactly (G242).
const READING_TYPES = {
  rainfall: { type: 'TB1 Rainfall 5 Minute Total F', unit: 'mm' },
  temperature: { type: 'DBT 1M F', unit: 'deg C' },
  humidity: { type: 'RH 1M F', unit: 'percentage' }
} as const;

const LATITUDE_MAX = 90;
const LONGITUDE_MAX = 180;
const MINUTE_MS = 60_000;

/** A full ISO 8601 stamp that names its offset. A stamp with no offset is a wall clock, not an instant (G162). */
const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
/** A plain decimal. Rejects `""`, `"1e2"`, `"0x1A"`, `" 1"` and `"NA"` (G56). */
const PLAIN_DECIMAL = /^-?\d+(?:\.\d+)?$/;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type NeaProduct = 'wbgt' | 'rainfall' | 'temperature' | 'humidity';

/** One station as cached: what the file published, never an age or a verdict (G6, G7). */
export interface NeaStation {
  name: string;
  latitude: number;
  longitude: number;
  /** Absent when the station published no number, or one out of range. */
  value?: number;
  /** WBGT only: NEA's own word as published, absent when it was not a string. */
  level?: string;
}

export interface NeaFeed {
  /** The newest record's instant, milliseconds since the epoch. */
  observedAtMs: number;
  stations: NeaStation[];
}

export interface NeaReading {
  name: string;
  distanceKm: number;
  /** As published: degrees Celsius, millimetres or percent. */
  value: number;
  /** WBGT only, and only one of NEA's three words. */
  level?: (typeof NEA_HEAT_LEVELS)[number];
  observedAtMs: number;
  /** Whole minutes, floored, never below 0. */
  ageMinutes: number;
}

export type NeaReadings = Partial<Record<NeaProduct, NeaReading | null | undefined>>;

// ---------------------------------------------------------------------------
// Domain
// ---------------------------------------------------------------------------

/**
 * True when the point is inside the Singapore box. A request filter only: it is never a rendered
 * claim about where the stations are valid (G53, G99).
 */
export function isInSingaporeBox(latitude: number, longitude: number): boolean {
  return (
    Number.isFinite(latitude) &&
    Number.isFinite(longitude) &&
    latitude >= SINGAPORE_BOX.minLatitude &&
    latitude <= SINGAPORE_BOX.maxLatitude &&
    longitude >= SINGAPORE_BOX.minLongitude &&
    longitude <= SINGAPORE_BOX.maxLongitude
  );
}

// ---------------------------------------------------------------------------
// Parse
// ---------------------------------------------------------------------------

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A finite number, or a plain decimal string. Never `Number(x)` alone: it turns `""` and `null` into 0 (G56). */
export function readNumber(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'string' && PLAIN_DECIMAL.test(value)) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function inRange(product: NeaProduct, value: number | undefined): number | undefined {
  if (value === undefined) return undefined;
  const range = NEA_RANGES[product];
  return value >= range.min && value <= range.max ? value : undefined;
}

/** The instant of a stamp that names its offset, or `undefined`. */
export function instantMs(value: unknown): number | undefined {
  if (typeof value !== 'string' || !ISO_WITH_OFFSET.test(value)) return undefined;
  // Date.parse rolls 2026-02-30 into March; Luxon refuses an impossible calendar date (G272).
  if (!DateTime.fromISO(value, { setZone: true }).isValid) return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
}

export function unusable(): Error {
  return new Error(NEA_UNUSABLE_MESSAGE);
}

/** The list at `value`, or a throw: not an array, or over the cap, before any entry is read (G8). */
export function boundedList(value: unknown): unknown[] {
  if (!Array.isArray(value) || value.length > NEA_MAX_ENTRIES) throw unusable();
  return value;
}

/** The envelope's `data` object, after `code` is exactly 0. */
export function envelopeData(body: unknown): Record<string, unknown> {
  if (!isRecord(body) || body.code !== 0) throw unusable();
  const data = body.data;
  if (!isRecord(data)) throw unusable();
  return data;
}

/** A `{ latitude, longitude }` object with two readable numbers in range, or `undefined`. */
export function coordinates(location: unknown): { latitude: number; longitude: number } | undefined {
  if (!isRecord(location)) return undefined;
  const latitude = readNumber(location.latitude);
  const longitude = readNumber(location.longitude);
  if (latitude === undefined || longitude === undefined) return undefined;
  if (Math.abs(latitude) > LATITUDE_MAX || Math.abs(longitude) > LONGITUDE_MAX) return undefined;
  return { latitude, longitude };
}

/** The record with the newest readable stamp (the first on a tie); a record with no readable stamp is skipped. */
export function newestRecord(
  records: readonly unknown[],
  stampField: 'datetime' | 'timestamp'
): { record: Record<string, unknown>; observedAtMs: number } {
  let best: { record: Record<string, unknown>; observedAtMs: number } | undefined;
  for (const entry of records) {
    if (!isRecord(entry)) continue;
    const observedAtMs = instantMs(entry[stampField]);
    if (observedAtMs === undefined) continue;
    if (best === undefined || observedAtMs > best.observedAtMs) best = { record: entry, observedAtMs };
  }
  if (best === undefined) throw unusable();
  return best;
}

/**
 * Parse the WBGT file by field name. Throws a fixed error on a body with no usable envelope (`''`,
 * the 404 body and `code` other than 0 included), on a list over `NEA_MAX_ENTRIES` (before any
 * station is kept, G8), on no record with a readable `datetime`, and on a newest record with no
 * readable station (G4). The newest `datetime` decides, wherever it sits in the list (P3); an older
 * record never stands in. `updatedTimestamp` is never read (G246). A station with `"NA"` is
 * readable and carries no value.
 */
export function parseNeaWbgt(body: unknown): NeaFeed {
  const data = envelopeData(body);
  const records = boundedList(data.records);
  const { record, observedAtMs } = newestRecord(records, 'datetime');
  const item = record.item;
  if (!isRecord(item)) throw unusable();
  const readings = boundedList(item.readings);

  const stations: NeaStation[] = [];
  for (const entry of readings) {
    if (!isRecord(entry)) continue;
    const station = entry.station;
    if (!isRecord(station)) continue;
    const name = singleLineText(station.name);
    if (name === undefined) continue;
    const where = coordinates(entry.location);
    if (where === undefined) continue;
    const parsed: NeaStation = { name, ...where };
    const value = inRange('wbgt', readNumber(entry.wbgt));
    if (value !== undefined) parsed.value = value;
    if (typeof entry.heatStress === 'string') parsed.level = entry.heatStress;
    stations.push(parsed);
  }
  if (stations.length === 0) throw unusable();
  return { observedAtMs, stations };
}

/**
 * Parse one of the three station files (rain, temperature, humidity) by field name. Throws a fixed
 * error on a body with no usable envelope, on a `readingType` or `readingUnit` that is not the known
 * string for the product (S4, G242), on a list over `NEA_MAX_ENTRIES` (G8), on no record with a
 * readable `timestamp`, and on no station that is readable and joined by id to the newest record's
 * `data` (G4). The newest `timestamp` decides; an older record never stands in. A joined station
 * with no usable number is kept without a value, so a file of `"NA"` is an answer with nothing to
 * show. The first entry of a repeated id is used.
 */
export function parseNeaStationFeed(
  product: Exclude<NeaProduct, 'wbgt'>,
  body: unknown
): NeaFeed {
  const data = envelopeData(body);
  const known = READING_TYPES[product];
  if (data.readingType !== known.type || data.readingUnit !== known.unit) throw unusable();
  const stationList = boundedList(data.stations);
  const records = boundedList(data.readings);
  const { record, observedAtMs } = newestRecord(records, 'timestamp');
  const values = boundedList(record.data);

  const byId = new Map<string, unknown>();
  for (const entry of values) {
    if (!isRecord(entry) || typeof entry.stationId !== 'string' || entry.stationId.length === 0) continue;
    if (!byId.has(entry.stationId)) byId.set(entry.stationId, entry.value);
  }

  const stations: NeaStation[] = [];
  for (const entry of stationList) {
    if (!isRecord(entry) || typeof entry.id !== 'string' || !byId.has(entry.id)) continue;
    const name = singleLineText(entry.name);
    if (name === undefined) continue;
    const where = coordinates(entry.location);
    if (where === undefined) continue;
    const parsed: NeaStation = { name, ...where };
    const value = inRange(product, readNumber(byId.get(entry.id)));
    if (value !== undefined) parsed.value = value;
    stations.push(parsed);
  }
  if (stations.length === 0) throw unusable();
  return { observedAtMs, stations };
}

// ---------------------------------------------------------------------------
// Selection
// ---------------------------------------------------------------------------

function compareText(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function heatLevel(word: string | undefined): NeaReading['level'] {
  return NEA_HEAT_LEVELS.find((level) => level === word);
}

/**
 * The reading to show for one product, or `null`. The file's age is judged first: a newest stamp
 * more than `NEA_FUTURE_SKEW_MS` ahead of the clock or more than `NEA_MAX_AGE_MS` behind it gives
 * `null`. Then the nearest station **with a value** within `NEA_RADIUS_KM` of the point; a nearer
 * station with no value is passed over. Ties break by name, so the input order changes nothing.
 */
export function selectNeaReading(
  feed: NeaFeed,
  latitude: number,
  longitude: number,
  nowMs: number
): NeaReading | null {
  if (!Number.isFinite(nowMs) || !Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  const elapsedMs = nowMs - feed.observedAtMs;
  if (-elapsedMs > NEA_FUTURE_SKEW_MS || elapsedMs > NEA_MAX_AGE_MS) return null;

  let best: { station: NeaStation & { value: number }; distanceKm: number } | undefined;
  for (const station of feed.stations) {
    if (station.value === undefined) continue;
    const distanceKm = calculateDistance(latitude, longitude, station.latitude, station.longitude);
    if (!Number.isFinite(distanceKm) || distanceKm > NEA_RADIUS_KM) continue;
    if (
      best === undefined ||
      distanceKm < best.distanceKm ||
      (distanceKm === best.distanceKm && compareText(station.name, best.station.name) < 0)
    ) {
      best = { station: { ...station, value: station.value }, distanceKm };
    }
  }
  if (best === undefined) return null;

  const reading: NeaReading = {
    name: best.station.name,
    distanceKm: best.distanceKm,
    value: best.station.value,
    observedAtMs: feed.observedAtMs,
    ageMinutes: Math.max(0, Math.floor(elapsedMs / MINUTE_MS))
  };
  const level = heatLevel(best.station.level);
  if (level !== undefined) reading.level = level;
  return reading;
}

// ---------------------------------------------------------------------------
// Section copy
// ---------------------------------------------------------------------------

const HEADING = '## Measured in Singapore (NEA)';
const NOTE_BASE =
  "Readings from NEA's own instruments, separate from the main report above. Each line is one station's reading, and NEA may correct it later.";
const NOTE_WBGT =
  ' NEA measured the WBGT in this section. If the main report also shows an estimated WBGT, it assumes full sun and can differ substantially when the sun is down, low or behind cloud.';

const DATASET_NAMES: Record<NeaProduct, string> = {
  wbgt: 'WBGT',
  rainfall: 'rainfall',
  temperature: 'air temperature',
  humidity: 'relative humidity'
};
const PRODUCT_ORDER: readonly NeaProduct[] = ['wbgt', 'rainfall', 'temperature', 'humidity'];

function fixed(value: number, decimals: number): string {
  const text = displayValue(value, decimals).toFixed(decimals);
  // toFixed prints a rounded-away negative as "-0.0"; keep the sign out of the line.
  return /^-0(?:\.0+)?$/.test(text) ? text.slice(1) : text;
}

/** Temperature in the preferred unit first and the other in brackets, both from the published °C. */
function temperatureText(celsius: number, prefs: UnitPreferences): string {
  const own = `${fixed(convertTemperatureFromC(celsius, prefs), 1)}${temperatureLabel(prefs)}`;
  const otherPrefs: UnitPreferences = { ...prefs, temperature: prefs.temperature === 'F' ? 'C' : 'F' };
  const other = `${fixed(convertTemperatureFromC(celsius, otherPrefs), 1)}${temperatureLabel(otherPrefs)}`;
  return `${own} (${other})`;
}

/** Rain in the preferred unit; inches carry the published millimetres beside them. */
function rainText(mm: number, prefs: UnitPreferences): string {
  if (prefs.precipitation === 'mm') return `${fixed(mm, 1)} mm`;
  return `${fixed(convertPrecipFromMm(mm, prefs), 2)} in (${fixed(mm, 1)} mm)`;
}

/** The distance in the preferred unit first and the other in brackets, ending in ` away`. */
export function distanceText(km: number, prefs: UnitPreferences): string {
  const own = `${fixed(convertDistanceFromKm(km, prefs), 1)} ${distanceLabel(prefs)}`;
  const other = prefs.distance === 'km' ? `${fixed(kmToMiles(km), 1)} mi` : `${fixed(km, 1)} km`;
  return `${own} (${other}) away`;
}

export function clockText(ms: number, prefs: UnitPreferences): string {
  const zoned = DateTime.fromMillis(ms, { zone: NEA_TIME_ZONE, locale: 'en-US' });
  return zoned.toFormat(prefs.timeFormat === '24h' ? 'HH:mm' : 'h:mm a');
}

function placeText(reading: NeaReading, prefs: UnitPreferences): string {
  const name = singleLineText(reading.name) ?? 'unnamed station';
  return `${name}, ${distanceText(reading.distanceKm, prefs)}`;
}

function when(reading: NeaReading, prefs: UnitPreferences): string {
  return `${clockText(reading.observedAtMs, prefs)} (${formatObservationAge(reading.ageMinutes)})`;
}

/**
 * The licence sentence both NEA sections end with. `datasets` is the readings it names; the access
 * date is the Singapore date of `nowMs`.
 */
export function neaLicenceLine(datasets: string, nowMs: number): string {
  const accessed = DateTime.fromMillis(nowMs, { zone: NEA_TIME_ZONE, locale: 'en-US' }).toFormat('yyyy-MM-dd');
  return (
    `*Contains information from the National Environment Agency's ${datasets}, ` +
    `accessed on ${accessed} from data.gov.sg, which is made available under the terms of the ` +
    `Singapore Open Data Licence version 1.0 (${NEA_LICENCE_URL}).*`
  );
}

function datasetList(shown: readonly NeaProduct[]): string {
  const names = shown.map((product) => DATASET_NAMES[product]);
  const list =
    names.length <= 2 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return `${list} readings`;
}

/**
 * The section text, or `null` when no product has a reading. Lines in the order heat stress, rain,
 * temperature, humidity; a product with no reading gets no line. The access date is the Singapore
 * date of `nowMs`. The WBGT sentences of the note appear only beside a WBGT line (nothing to
 * compare otherwise). Station names go through `singleLineText` after a server-owned prefix (G203),
 * and each block is its own paragraph (G233).
 */
export function formatSingaporeSection(
  readings: NeaReadings,
  prefs: UnitPreferences,
  nowMs: number
): string | null {
  const lines: string[] = [];
  const shown: NeaProduct[] = [];
  for (const product of PRODUCT_ORDER) {
    const reading = readings[product];
    if (reading === null || reading === undefined) continue;
    shown.push(product);
    if (product === 'wbgt') {
      const level = reading.level === undefined ? '' : `, NEA level: ${reading.level}`;
      lines.push(
        `- **Heat stress (WBGT):** ${temperatureText(reading.value, prefs)}${level}. ` +
          `15-minute average at ${placeText(reading, prefs)}, stamped ${when(reading, prefs)}`
      );
    } else if (product === 'rainfall') {
      lines.push(
        `- **Rain:** ${rainText(reading.value, prefs)}. ` +
          `5-minute total at ${placeText(reading, prefs)}, stamped ${when(reading, prefs)}`
      );
    } else if (product === 'temperature') {
      lines.push(
        `- **Temperature:** ${temperatureText(reading.value, prefs)}. At ${placeText(reading, prefs)}, ${when(reading, prefs)}`
      );
    } else {
      lines.push(`- **Humidity:** ${fixed(reading.value, 0)}%. At ${placeText(reading, prefs)}, ${when(reading, prefs)}`);
    }
  }
  if (shown.length === 0) return null;

  const note = `*${NOTE_BASE}${shown.includes('wbgt') ? NOTE_WBGT : ''}*`;
  return [HEADING, lines.join('\n'), note, neaLicenceLine(datasetList(shown), nowMs)].join('\n\n');
}
