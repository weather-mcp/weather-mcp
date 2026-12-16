/**
 * NEA Singapore regional air quality (24-hour PSI and one-hour PM2.5): pure, zero-I/O middle layer.
 *
 * Three-layer split: `NeaSingaporeService` fetches each file, this module parses it, judges a
 * reading against a clock it is handed and renders the section, and the handler decides when the
 * section runs. This module owns the constants below; the service imports them from here, never
 * the reverse. It makes no network call and imports no service.
 *
 * Posture (G4, G7, G8, G56, G162, G246, G262):
 * - A body with no usable envelope, no readable `timestamp`, no `readings` object, no product
 *   group or a group with none of the five region keys throws one fixed error and is never
 *   cached. A list over `NEA_MAX_ENTRIES` throws before any item is read.
 * - Every upstream field is read as `unknown`, by name. The reading's time is `timestamp`.
 *   `updatedTimestamp` and `regionMetadata` are never read.
 * - A value is usable in the parser or it is absent from the feed: a finite number or a plain
 *   decimal string from 0 to 1000. `null`, `"NA"` and `-1` are never readings, and 0 stays one.
 * - The cache holds the parsed regions with the file's instant. Age is computed on every call.
 * - The PSI word is NEA's own, from its published table, chosen from the integer shown. PM2.5
 *   has no word. No region is chosen for a point and no PSI is shown as an AQI.
 */

import type { UnitPreferences } from '../config/units.js';
import { displayValue } from './displayBanding.js';
import {
  NEA_FUTURE_SKEW_MS,
  boundedList,
  clockText,
  envelopeData,
  isRecord,
  neaLicenceLine,
  newestRecord,
  readNumber,
  unusable
} from './singaporeReadings.js';
import { formatObservationAge } from './timezone.js';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** The two region files. */
export type NeaAirProduct = 'psi' | 'pm25';

/** NEA's five regions, in the order the table prints them. */
export const NEA_REGIONS = ['north', 'south', 'east', 'west', 'central'] as const;
export type NeaRegion = (typeof NEA_REGIONS)[number];

/** A file whose newest item is older than this is not shown: exactly 2 h is shown, 1 ms more is not. */
export const NEA_AIR_MAX_AGE_MS = 2 * 60 * 60 * 1000;
/** Plausible values, inclusive. A value outside this range is not a reading. */
export const NEA_AIR_RANGE = { min: 0, max: 1000 } as const;

/** The group each file's reading sits in, matched exactly. */
const GROUP_NAMES: Record<NeaAirProduct, string> = {
  psi: 'psi_twenty_four_hourly',
  pm25: 'pm25_one_hourly'
};

/** NEA's PSI words, from its published table, with the highest figure of each. Above the last: Hazardous. */
const PSI_WORDS: readonly { upTo: number; word: string }[] = [
  { upTo: 50, word: 'Good' },
  { upTo: 100, word: 'Moderate' },
  { upTo: 200, word: 'Unhealthy' },
  { upTo: 300, word: 'Very unhealthy' }
];
const PSI_TOP_WORD = 'Hazardous';

/** NEA's own list of towns by region. Only this module holds it (G218). */
const NEA_REGIONS_URL = 'https://www.nea.gov.sg/resources/faqs/pollution-control';

const MINUTE_MS = 60_000;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** One file as cached: what it published, never an age or a verdict (G7). */
export interface NeaRegionFeed {
  /** The newest item's instant, milliseconds since the epoch. */
  observedAtMs: number;
  /** A region with no usable value is absent. */
  regions: Partial<Record<NeaRegion, number>>;
}

export interface NeaRegionReading {
  observedAtMs: number;
  /** Whole minutes, floored, never below 0. */
  ageMinutes: number;
  regions: Partial<Record<NeaRegion, number>>;
}

export type NeaAirReadings = Partial<Record<NeaAirProduct, NeaRegionReading | null | undefined>>;

// ---------------------------------------------------------------------------
// Parse
// ---------------------------------------------------------------------------

function usableValue(value: unknown): number | undefined {
  const number = readNumber(value);
  if (number === undefined) return undefined;
  return number >= NEA_AIR_RANGE.min && number <= NEA_AIR_RANGE.max ? number : undefined;
}

/**
 * Parse one region file by field name. Throws a fixed error on a body with no usable envelope (`''`,
 * the 404 body and `code` other than 0 included), on a list over `NEA_MAX_ENTRIES` (G8), on no item
 * with a readable `timestamp`, on a newest item with no `readings` object, on a product group that
 * is missing or not an object and on a group with none of the five region keys (G4). The newest
 * `timestamp` decides, wherever it sits in the list; an older item never stands in. A group whose
 * five keys are all `null` is an answer with nothing to show.
 */
export function parseNeaRegionFile(product: NeaAirProduct, body: unknown): NeaRegionFeed {
  const data = envelopeData(body);
  const items = boundedList(data.items);
  const { record, observedAtMs } = newestRecord(items, 'timestamp');
  const readings = record.readings;
  if (!isRecord(readings)) throw unusable();
  const group = readings[GROUP_NAMES[product]];
  if (!isRecord(group)) throw unusable();
  if (!NEA_REGIONS.some((region) => Object.hasOwn(group, region))) throw unusable();

  const regions: Partial<Record<NeaRegion, number>> = {};
  for (const region of NEA_REGIONS) {
    const value = usableValue(group[region]);
    if (value !== undefined) regions[region] = value;
  }
  return { observedAtMs, regions };
}

// ---------------------------------------------------------------------------
// Selection
// ---------------------------------------------------------------------------

/**
 * The reading to show for one file, or `null`. The age is judged first: a newest stamp more than
 * `NEA_FUTURE_SKEW_MS` ahead of the clock or more than `NEA_AIR_MAX_AGE_MS` behind it gives `null`.
 * Then `null` again when no region has a value. Nothing about age is kept in the feed (G7).
 */
export function selectNeaRegionReading(feed: NeaRegionFeed, nowMs: number): NeaRegionReading | null {
  if (!Number.isFinite(nowMs)) return null;
  const elapsedMs = nowMs - feed.observedAtMs;
  if (-elapsedMs > NEA_FUTURE_SKEW_MS || elapsedMs > NEA_AIR_MAX_AGE_MS) return null;
  if (!NEA_REGIONS.some((region) => feed.regions[region] !== undefined)) return null;
  return {
    observedAtMs: feed.observedAtMs,
    ageMinutes: Math.max(0, Math.floor(elapsedMs / MINUTE_MS)),
    regions: { ...feed.regions }
  };
}

// ---------------------------------------------------------------------------
// Section copy
// ---------------------------------------------------------------------------

const HEADING = '## Air Quality Measured in Singapore (NEA)';
const NOT_PUBLISHED = 'not published';
const NOTE_BASE =
  `Measured by NEA and reported for five regions, not for this point. Use the row for the region your town is in (NEA's list: ${NEA_REGIONS_URL}). ` +
  'Any AQI or PM2.5 elsewhere in this report comes from a model.';
const NOTE_PSI =
  " The PSI is Singapore's own index and its words are NEA's. Do not compare it with a US or European AQI.";

/** NEA's word for a PSI, chosen from the integer that is shown. */
function psiWord(shown: number): string {
  return PSI_WORDS.find((band) => shown <= band.upTo)?.word ?? PSI_TOP_WORD;
}

function psiCell(value: number | undefined): string {
  if (value === undefined) return NOT_PUBLISHED;
  const shown = displayValue(value, 0);
  return `${shown.toFixed(0)} (${psiWord(shown)})`;
}

function pm25Cell(value: number | undefined): string {
  if (value === undefined) return NOT_PUBLISHED;
  return `${displayValue(value, 0).toFixed(0)} μg/m³`;
}

function regionLabel(region: NeaRegion): string {
  return `${region.charAt(0).toUpperCase()}${region.slice(1)}`;
}

function stampText(reading: NeaRegionReading, prefs: UnitPreferences): string {
  return `${clockText(reading.observedAtMs, prefs)}, Singapore time (${formatObservationAge(reading.ageMinutes)})`;
}

/**
 * The section text, or `null` when neither product has a reading. A product with no reading has no
 * column, no time line and, for the PSI, none of the two sentences about it in the note. The access
 * date is the Singapore date of `nowMs`. The two time lines are list items (G233). No line names a
 * distance or calls the PSI an AQI. No blank line at either end.
 */
export function formatSingaporeAirSection(
  readings: NeaAirReadings,
  prefs: UnitPreferences,
  nowMs: number
): string | null {
  const psi = readings.psi ?? null;
  const pm25 = readings.pm25 ?? null;
  if (psi === null && pm25 === null) return null;

  const header = ['Region'];
  const rule = ['---'];
  if (psi !== null) {
    header.push('24-hour PSI');
    rule.push('---');
  }
  if (pm25 !== null) {
    header.push('1-hour PM2.5');
    rule.push('---');
  }
  const rows = NEA_REGIONS.map((region) => {
    const cells = [regionLabel(region)];
    if (psi !== null) cells.push(psiCell(psi.regions[region]));
    if (pm25 !== null) cells.push(pm25Cell(pm25.regions[region]));
    return `| ${cells.join(' | ')} |`;
  });
  const table = [`| ${header.join(' | ')} |`, `|${rule.join('|')}|`, ...rows].join('\n');

  const times: string[] = [];
  if (psi !== null) times.push(`- **24-hour PSI:** covers the 24 hours to ${stampText(psi, prefs)}`);
  if (pm25 !== null) times.push(`- **1-hour PM2.5:** one-hour average, stamped ${stampText(pm25, prefs)}`);

  const note = `*${NOTE_BASE}${psi !== null ? NOTE_PSI : ''}*`;
  const datasets =
    psi !== null && pm25 !== null
      ? '24-hour PSI and one-hour PM2.5 readings'
      : psi !== null
        ? '24-hour PSI readings'
        : 'one-hour PM2.5 readings';
  return [HEADING, table, times.join('\n'), note, neaLicenceLine(datasets, nowMs)].join('\n\n');
}
