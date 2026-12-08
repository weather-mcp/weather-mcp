/**
 * Orchestrates the US daily temperature-records line appended to the
 * `include_normals` output of `get_forecast` and `get_current_conditions`
 * (see design plan D4).
 *
 * Records are garnish, never load-bearing: this module resolves a station,
 * fetches its daily record table, and formats one line — but any failure
 * anywhere in that chain (no station nearby, malformed response, network
 * error, both sides missing for the date) is caught here, logged as a
 * warning, and turned into `undefined`. Callers must never let a records
 * lookup fail the primary weather response.
 */

import { AcisService, dayOfYearIndex } from '../services/acis.js';
import { UnitPreferences, IMPERIAL_PREFERENCES } from '../config/units.js';
import { temperatureLabel, formatDistanceFromKm } from './unitFormat.js';
import { finiteOrNull } from './finiteSample.js';
import { calculateDistance } from './distance.js';
import { singleLineText } from './upstreamText.js';
import { logger, redactCoordinatesForLogging } from './logger.js';

/** Attribution line rendered immediately after the records line. */
const RECORDS_ATTRIBUTION = 'Records: NOAA Regional Climate Centers (ACIS)';

export const MONTH_NAMES = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'
];

/**
 * Climate records are stored canonically in °F (ACIS's `maxt`/`mint` are
 * Fahrenheit). Convert to the caller's preferred units for display, mirroring
 * `formatNormals`'s `normalTempToPref` helper. Returns `null` when the
 * conversion overflows; that side is then treated as absent.
 */
function fahrenheitToPref(fahrenheit: number, prefs: UnitPreferences): number | null {
  return finiteOrNull(
    prefs.temperature === 'C'
      ? Math.round(((fahrenheit - 32) * 5) / 9)
      : Math.round(fahrenheit)
  );
}

/**
 * The period clause of the records line. A station whose last year of data is before the previous
 * UTC year is closed and renders its range (`records 1840–2003`, en dash U+2013); any other station,
 * or one with no known end year, renders `records since <start>`. The previous year counts as open
 * so the 30-day station cache cannot make an active station look closed in January (plan A4).
 *
 * @param startYear - First year of the station's period of record.
 * @param endYear - Last year of the station's period of record, or undefined when unknown.
 * @param currentUtcYear - The current UTC year, read once by the caller.
 */
export function formatRecordsPeriod(
  startYear: number,
  endYear: number | undefined,
  currentUtcYear: number
): string {
  if (endYear !== undefined && endYear < currentUtcYear - 1) {
    return `records ${startYear}\u2013${endYear}`;
  }
  return `records since ${startYear}`;
}

/**
 * The `**Records station:**` line: the station's name through `singleLineText` (G203), and its
 * distance from the caller's point when that distance is finite (plan A2).
 *
 * @param name - The station name as ACIS published it.
 * @param distanceKm - Distance from the caller's point in km, or undefined when the station has no coordinates.
 * @param prefs - Unit preferences for the distance.
 */
export function formatRecordsStationLine(
  name: unknown,
  distanceKm: number | undefined,
  prefs: UnitPreferences
): string {
  const label = singleLineText(name) ?? 'unnamed station';
  const distance =
    distanceKm !== undefined && Number.isFinite(distanceKm)
      ? ` — ${formatDistanceFromKm(distanceKm, prefs)} away`
      : '';
  return `**Records station:** ${label}${distance}`;
}

/**
 * Build the "**Records for <Month Day>:** ..." line, the `**Records station:**`
 * line and the attribution line for a US location and calendar date, or `undefined` if records are
 * unavailable for any reason.
 *
 * @param acisService - The ACIS client.
 * @param latitude - Latitude. The caller gates on the US box; the country, when known, picks the
 *   station's country (design D2).
 * @param longitude - Longitude.
 * @param month - Month (1-12).
 * @param day - Day of month (1-31).
 * @param prefs - Unit preferences for temperature display (defaults to imperial).
 * @param countryCode - The resolved country code, or undefined for raw coordinates (today's pick).
 * @returns The formatted records, station and attribution lines, or `undefined` on failure.
 */
export async function getRecordsLine(
  acisService: AcisService,
  latitude: number,
  longitude: number,
  month: number,
  day: number,
  prefs: UnitPreferences = IMPERIAL_PREFERENCES,
  countryCode?: string
): Promise<string | undefined> {
  const redacted = redactCoordinatesForLogging(latitude, longitude);

  try {
    const station = await acisService.findRecordsStation(latitude, longitude, countryCode);
    const records = await acisService.getDailyRecords(
      station.id,
      station.name,
      station.porStartYear
    );

    const index = dayOfYearIndex(month, day);
    const slot = records.days[index];

    if (!slot || (!slot.high && !slot.low)) {
      logger.warn('ACIS records slot has no usable high/low for this date', {
        ...redacted,
        month,
        day
      });
      return undefined;
    }

    const tempUnit = temperatureLabel(prefs);
    const parts: string[] = [];
    const high = slot.high ? fahrenheitToPref(slot.high.value, prefs) : null;
    const low = slot.low ? fahrenheitToPref(slot.low.value, prefs) : null;
    if (slot.high && high !== null) {
      parts.push(`High ${high}${tempUnit} (${slot.high.year})`);
    }
    if (slot.low && low !== null) {
      parts.push(`Low ${low}${tempUnit} (${slot.low.year})`);
    }
    if (parts.length === 0) {
      logger.warn('ACIS records slot has no displayable high/low for this date', {
        ...redacted,
        month,
        day
      });
      return undefined;
    }

    const currentUtcYear = new Date().getUTCFullYear();
    const dateLabel = `${MONTH_NAMES[month - 1]} ${day}`;
    const period = formatRecordsPeriod(station.porStartYear, station.porEndYear, currentUtcYear);
    const recordsLine = `**Records for ${dateLabel}:** ${parts.join(' · ')} — ${period}`;
    const distanceKm =
      station.latitude !== undefined && station.longitude !== undefined
        ? calculateDistance(latitude, longitude, station.latitude, station.longitude)
        : undefined;
    const stationLine = formatRecordsStationLine(station.name, distanceKm, prefs);

    // Blank lines between the three, so a Markdown client renders each as its own paragraph (G233).
    return `${recordsLine}\n\n${stationLine}\n\n${RECORDS_ATTRIBUTION}`;
  } catch (error) {
    logger.warn('Failed to fetch US temperature records; omitting records line', {
      ...redacted,
      month,
      day,
      error: error instanceof Error ? error.message : String(error)
    });
    return undefined;
  }
}
