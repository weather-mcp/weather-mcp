/**
 * Pure core of MET Norway's radar nowcast (`get_forecast`, `granularity: "minutely"`, in Norway, Sweden,
 * Finland, Åland and Denmark): the request box, the countries, the reader, the choice of steps and every text.
 *
 * Zero I/O. The service and the handler import from here, never the reverse.
 *
 * **A missing rate is never dry.** Where no radar reaches, MET Norway answers HTTP 200 with one step and no
 * `precipitation_rate`. So `radar_coverage` is read first, only `ok` gives amounts, a rate that is missing or
 * not usable is `null` and prints `no data`, and only a whole series of zeros gives the "no rain or snow" line.
 */

import { DateTime } from 'luxon';
import type { UnitPreferences } from '../config/units.js';
import { zoneAtInstant } from './timezone.js';
import { convertPrecipFromMm, formatLuxonTime, precipitationDisplayValue } from './unitFormat.js';

const MINUTE_MS = 60_000;

/**
 * Where a request can be worth it: the mainlands of the four countries and Åland, Bornholm included. A filter
 * only, never a coverage claim (G53): the box also holds northern Germany, Poland and the Baltic states, so the
 * country is tested too. Svalbard, Jan Mayen, the Faroe Islands, Greenland and Iceland are outside it.
 */
const NORDIC_NOWCAST_BOX = { latMin: 54, latMax: 71.5, lonMin: 4, lonMax: 32 } as const;

/** Inclusive bounds. */
export function isInNordicNowcastBox(latitude: number, longitude: number): boolean {
  return (
    latitude >= NORDIC_NOWCAST_BOX.latMin &&
    latitude <= NORDIC_NOWCAST_BOX.latMax &&
    longitude >= NORDIC_NOWCAST_BOX.lonMin &&
    longitude <= NORDIC_NOWCAST_BOX.lonMax
  );
}

/**
 * The countries that are asked, with the clock of each inside the box: the one list of them. The zone comes from
 * the tested country, because the zone of the coordinates can be the neighbour's near a border (G400).
 */
const NORDIC_NOWCAST_ZONES: Readonly<Record<string, string>> = {
  no: 'Europe/Oslo',
  se: 'Europe/Stockholm',
  fi: 'Europe/Helsinki',
  ax: 'Europe/Mariehamn',
  dk: 'Europe/Copenhagen'
};

/** The zone of a country that is asked, in any casing, or `undefined` for every other value. Own keys only (G117). */
export function nordicNowcastZone(countryCode: unknown): string | undefined {
  if (typeof countryCode !== 'string') return undefined;
  const code = countryCode.toLowerCase();
  return Object.prototype.hasOwnProperty.call(NORDIC_NOWCAST_ZONES, code) ? NORDIC_NOWCAST_ZONES[code] : undefined;
}

/** The published distance between two steps. */
const STEP_MS = 5 * MINUTE_MS;
/** 23 steps were seen. More than this is another product, and is refused before a step is read (G8). */
const MAX_STEPS = 60;
/** Project limit: the picture is renewed every few minutes, and an older one says little about the next hour. */
const MAX_AGE_MS = 30 * MINUTE_MS;
/** How far `updated_at` may be ahead of this computer's clock. */
const MAX_LEAD_MS = 10 * MINUTE_MS;

export interface RadarStep {
  /** Start of the step, epoch ms. */
  atMs: number;
  /** mm/h, 0 or more. `null` is not known, never dry. */
  rateMmH: number | null;
}

export interface RadarSeries {
  /** When MET Norway made the nowcast, epoch ms. */
  updatedAtMs: number;
  steps: RadarStep[];
}

export type MetnoNowcast =
  | ({ status: 'ok' } & RadarSeries)
  | { status: 'no-coverage' }
  | { status: 'unavailable' };

/** The one text for a body that cannot be used. It never reaches an answer. */
export const METNO_NOWCAST_UNREADABLE = 'MET Norway radar nowcast answer is not readable';

function unreadable(): never {
  throw new Error(METNO_NOWCAST_UNREADABLE);
}

/** The fields of an untrusted value, or none when it is not an object. */
function fieldsOf(value: unknown): Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

const UTC_SECOND = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

/** Epoch ms of `2026-12-27T18:10:00Z`; refuses any other form and a time that does not exist (G162, G272). */
function readUtc(value: unknown): number {
  if (typeof value !== 'string' || !UTC_SECOND.test(value)) return unreadable();
  const ms = Date.parse(value);
  if (!Number.isFinite(ms) || new Date(ms).toISOString() !== value.replace('Z', '.000Z')) return unreadable();
  return ms;
}

/**
 * Read one answer. `radar_coverage` comes first and decides alone for `no coverage` and `temporarily unavailable`:
 * their body can hold steps, and nothing in them is read. Throws `METNO_NOWCAST_UNREADABLE` for anything else that
 * is not a whole `ok` series: an unknown word, another unit, a bad time, a gap, too many steps or no rate at all.
 */
export function readMetnoNowcast(body: unknown): MetnoNowcast {
  const properties = fieldsOf(fieldsOf(body).properties);
  const meta = fieldsOf(properties.meta);

  if (meta.radar_coverage === 'no coverage') return { status: 'no-coverage' };
  if (meta.radar_coverage === 'temporarily unavailable') return { status: 'unavailable' };
  if (meta.radar_coverage !== 'ok') return unreadable();

  if (fieldsOf(meta.units).precipitation_rate !== 'mm/h') return unreadable();
  const updatedAtMs = readUtc(meta.updated_at);
  const series = properties.timeseries;
  if (!Array.isArray(series) || series.length > MAX_STEPS) return unreadable();

  const steps = series.map((entry: unknown): RadarStep => {
    const step = fieldsOf(entry);
    const rate = fieldsOf(fieldsOf(fieldsOf(step.data).instant).details).precipitation_rate;
    return {
      atMs: readUtc(step.time),
      rateMmH: typeof rate === 'number' && Number.isFinite(rate) && rate >= 0 ? rate : null
    };
  });
  if (steps.some((step, i) => i > 0 && step.atMs - steps[i - 1].atMs !== STEP_MS)) return unreadable();
  if (steps.every(step => step.rateMmH === null)) return unreadable();

  return { status: 'ok', updatedAtMs, steps };
}

/**
 * The steps that have not ended at `nowMs`, or `null` when the series cannot be used now: it is too old or too far
 * ahead, every step has ended, the first step that is left starts more than 15 minutes ahead (the clock lead plus one
 * step), or no step that is left has a rate. A fresh `updated_at` does not prove that the steps are about now, and zeros
 * for a later time would read as "no rain" today. Call it for each answer; never store its result (G6).
 */
export function selectNowcastSteps(series: RadarSeries, nowMs: number): RadarStep[] | null {
  const ageMs = nowMs - series.updatedAtMs;
  if (ageMs > MAX_AGE_MS || ageMs < -MAX_LEAD_MS) return null;
  const live = series.steps.filter(step => step.atMs + STEP_MS > nowMs);
  if (live.length > 0 && live[0].atMs - nowMs > MAX_LEAD_MS + STEP_MS) return null;
  return live.some(step => step.rateMmH !== null) ? live : null;
}

const HEADING = '# Radar Precipitation Nowcast';

/** The credit that CC BY 4.0 asks for, with the link to the licence and the note on changes. */
const CREDIT =
  '---\n' +
  '*Forecast data by MET Norway (CC BY 4.0: https://creativecommons.org/licenses/by/4.0/). This server converted times and units where needed.*\n';

/** Text N: no radar reaches the place, and no 15-minute model covers it. */
export const RADAR_NO_COVERAGE_TEXT =
  `${HEADING}\n\n` +
  "MET Norway's radar nowcast does not cover this place: it is out of range of the radars, or mountains block them. " +
  'No 15-minute precipitation model covers it either. This is not a forecast of dry weather. ' +
  'Use granularity "hourly" for an hour-by-hour forecast here.\n\n' +
  CREDIT;

/** Text T: the radar is out, and no 15-minute model covers the place. */
export const RADAR_UNAVAILABLE_TEXT =
  `${HEADING}\n\n` +
  "MET Norway's radar nowcast has no precipitation forecast for this place at the moment: the radar is temporarily unavailable. " +
  'No 15-minute precipitation model covers it either. This is not a forecast of dry weather. ' +
  'Use granularity "hourly" for an hour-by-hour forecast here.\n\n' +
  CREDIT;

/** Note U, above a model answer. */
export const RADAR_UNAVAILABLE_NOTE =
  "*MET Norway's radar is temporarily unavailable here, so this answer is from a weather model, not from radar.*";

/** Note F, above a model answer. */
export const RADAR_FAILED_NOTE =
  "*MET Norway's radar nowcast could not be used just now, so this answer is from a weather model, not from radar.*";

/** Error E: the radar nowcast failed, and no 15-minute model covers the place. */
export const RADAR_FAILED_ERROR =
  "MET Norway's radar nowcast could not be used just now, and no 15-minute precipitation model covers this place. " +
  'This is not a forecast of dry weather. Try again in a few minutes, or use granularity "hourly".';

/** One rate as a number (D5): no band word. Zero is tested on the raw rate, so a small rate never reads `none`. */
function rateCell(rateMmH: number | null, prefs: UnitPreferences): string {
  if (rateMmH === null) return 'no data';
  if (rateMmH === 0) return 'none';
  const metric = prefs.precipitation === 'mm';
  if (precipitationDisplayValue(rateMmH, prefs) === 0) return metric ? 'under 0.1 mm/h' : 'under 0.01 in/h';
  return `${convertPrecipFromMm(rateMmH, prefs).toFixed(metric ? 1 : 2)} ${metric ? 'mm/h' : 'in/h'}`;
}

/**
 * The radar answer for the steps that `selectNowcastSteps` left (one at least).
 *
 * @param zone The zone of the tested country (`nordicNowcastZone`). It is asked at each instant, so a clock change
 *   inside the range moves the later times, and both zone names are printed.
 */
export function formatRadarNowcast(
  updatedAtMs: number,
  steps: readonly RadarStep[],
  zone: string,
  prefs: UnitPreferences
): string {
  const at = (ms: number): DateTime => DateTime.fromMillis(ms, { zone: zoneAtInstant(zone, ms) });
  const time = (ms: number): string => formatLuxonTime(at(ms), prefs);
  const zoneName = (ms: number): string => at(ms).offsetNameShort ?? zone;

  const firstMs = steps[0].atMs;
  const lastMs = steps[steps.length - 1].atMs;
  const range = `from ${time(firstMs)} to ${time(lastMs)}`;
  const zoneNames =
    zoneName(firstMs) === zoneName(lastMs) ? zoneName(firstMs) : `${zoneName(firstMs)}, then ${zoneName(lastMs)}`;

  let output = `${HEADING}\n\n`;
  output += `**Source:** MET Norway radar nowcast, updated ${time(updatedAtMs)} (${zoneName(updatedAtMs)})\n`;
  output += `*Every 5 minutes ${range}, local time (${zoneNames}). The radar picture is moved forward in time: rain or snow that forms later is not in it.*\n\n`;

  if (steps.length > 1 && steps.every(step => step.rateMmH === 0)) {
    output += `**No rain or snow is expected by radar at this place ${range}.** This is not a promise of dry weather.\n\n`;
  } else {
    output += '| Time | Precipitation rate |\n|------|--------------------|\n';
    for (const step of steps) {
      output += `| ${time(step.atMs)} | ${rateCell(step.rateMmH, prefs)} |\n`;
    }
    output += '\n';
  }
  return output + CREDIT;
}
