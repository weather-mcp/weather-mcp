/**
 * The amounts of a US station's last hourly report, for a newest report that names rain or snow and
 * gives no amount, or that is a special one with an amount. The 5-minute reports of an airport station
 * cannot carry one: they have no `precipitationLastHour` key. The hourly report has the key, with a value
 * or with `null`, and is sent in minutes 50 to 59. A special report has the key too, but its amount counts
 * from the last hourly report, so it can cover only a few minutes: the handler shows it under a label of
 * its own, and `pickHourlyPrecipitation` never takes it.
 *
 * No amount found is never a statement that it was dry. Pure: the handler makes the request.
 */

import type { ObservationResponse, QuantitativeValue } from '../types/noaa.js';
import { isUsableObservationMember, readableObservation } from './observationCore.js';
import { isCalendarDate } from './noaaForecastPeriod.js';
import { isReportOfStation } from './officeStations.js';

/** The oldest report that asks, and the oldest hourly report that answers. Inclusive. */
export const HOURLY_PRECIPITATION_MAX_AGE_MINUTES = 90;
/** Rows of the station's recent list. 20 reached back at least 2.2 hours at 16 live stations. */
export const HOURLY_PRECIPITATION_ROWS = 20;
/** The most time that the request may add to an answer. */
export const HOURLY_PRECIPITATION_BUDGET_MS = 2_000;
/**
 * What must be left of the tool call after that time, or no request is made: the usual timeout of one whole
 * request (30 s), so that a slow list never costs a later step of the same answer its time. The sections of
 * a summary run beside each other and do not take time from one another.
 */
export const HOURLY_PRECIPITATION_RESERVE_MS = 30_000;

const FIRST_HOURLY_MINUTE = 50;
const MAX_AGE_MS = HOURLY_PRECIPITATION_MAX_AGE_MINUTES * 60_000;
const HOUR_MS = 3_600_000;
const PRECIPITATION_WORDS = /rain|snow|drizzle|precipitation|pellets|hail|thunder/i;
/** NWS quality flags of a value it rejected (`X`) or questions (`Q`). */
const REFUSED_FLAGS: readonly unknown[] = ['X', 'Q'];

/**
 * An observed amount in mm, or `null` when it is not a finite number of 0 or more, or when NWS rejected or
 * questions it. Any other flag, and none, is accepted. A 0 is a trace.
 */
export function observedPrecipitationMm(quantity: QuantitativeValue | null | undefined): number | null {
  const value = quantity?.value;
  if (typeof value !== 'number' || REFUSED_FLAGS.includes(quantity?.qualityControl)) return null;
  const mm = quantity?.unitCode?.includes('mm') ? value : value * 25.4;
  return Number.isFinite(mm) && mm >= 0 ? mm : null;
}

/** The units an amount from the list may have. Any other, or none, gives no amount: 3.6 of an unknown unit is not 3.6 in. */
const KNOWN_UNIT = /^(?:wmoUnit:|unit:)?(?:mm|\[in_i\]|in)$/;

function acceptedMm(quantity: QuantitativeValue | null | undefined): number | null {
  if (typeof quantity?.unitCode !== 'string' || !KNOWN_UNIT.test(quantity.unitCode)) return null;
  return observedPrecipitationMm(quantity);
}

/** A readable time whose date is in the calendar: `Date.parse` reads 31 November as 1 December. */
function hasRealTime(entry: unknown): entry is ObservationResponse {
  return isUsableObservationMember(entry) && isCalendarDate(entry.properties.timestamp.slice(0, 10));
}

/**
 * Is this an hourly report, so that its amount covers the last hour? It needs a readable time in minutes 50
 * to 59 UTC and the key, whatever the key holds: an hourly report with a damaged amount is still hourly.
 * `readableObservation` deletes a damaged field together with its key and names it in `unreadable`.
 */
export function isHourlyReport(observation: ObservationResponse, unreadable: readonly string[] = []): boolean {
  return hasRealTime(observation) &&
    ('precipitationLastHour' in observation.properties || unreadable.includes('precipitationLastHour')) &&
    new Date(observation.properties.timestamp).getUTCMinutes() >= FIRST_HOURLY_MINUTE;
}

/**
 * Is the station's recent list worth a request? Only when the report shown is recent and not itself the
 * hourly report, and either has a last-hour amount, which then counts from the last hourly report only, or
 * names rain or snow and holds none of the three amounts. An amount asks whatever the text says.
 * `unreadable` names the fields that `readableObservation` removed from it. A report ahead of the clock
 * counts as current, as in the handler.
 */
export function needsHourlyPrecipitation(
  observation: ObservationResponse,
  unreadable: readonly string[],
  nowMs: number
): boolean {
  if (!hasRealTime(observation)) return false;
  const { properties } = observation;
  if (nowMs - Date.parse(properties.timestamp) > MAX_AGE_MS || isHourlyReport(observation, unreadable)) return false;
  if (observedPrecipitationMm(properties.precipitationLastHour) !== null) return true;
  return PRECIPITATION_WORDS.test(properties.textDescription ?? '') &&
    observedPrecipitationMm(properties.precipitationLast3Hours) === null &&
    observedPrecipitationMm(properties.precipitationLast6Hours) === null;
}

/**
 * Has this report no place at all for rain or snow? True only when it has no weather text, no weather code, no amount and
 * an empty raw text. The raw text decides: an airport that saw no rain sends one, and leaves the other three empty, so
 * for it the silence does mean something (KCCU, 2026-12-31: `AUTO 24007KT 10SM CLR M04/M13 A3015 RMK AO2`). NWS gives
 * it as `''` for road, snow and citizen stations; one that is missing proves nothing. A field that is there and could
 * not be read, or an amount that NWS refused, is not silence.
 */
export function isSilentOnPrecipitation(observation: ObservationResponse, unreadable: readonly string[]): boolean {
  const { textDescription, presentWeather, rawMessage, ...rest } = observation.properties;
  const amounts = ['precipitationLastHour', 'precipitationLast3Hours', 'precipitationLast6Hours'] as const;
  const isBlank = (value: unknown): boolean => value === undefined || value === null || (typeof value === 'string' && value.trim() === '');
  return isBlank(textDescription) && typeof rawMessage === 'string' && isBlank(rawMessage) &&
    (isBlank(presentWeather) || (Array.isArray(presentWeather) && presentWeather.length === 0)) &&
    amounts.every(field => isBlank(rest[field]?.value) && !unreadable.includes(field)) &&
    !unreadable.includes('textDescription');
}

export interface HourlyPrecipitation {
  /** When the hour of the amounts ended: the report's own time. */
  timestamp: string;
  lastHour: QuantitativeValue;
  last3Hours?: QuantitativeValue;
  last6Hours?: QuantitativeValue;
}

/**
 * The amounts of the last hourly report in a station's recent list, or `null`.
 *
 * Only the newest clock hour with an hourly report counts. When that hour gives no usable amount, or is
 * ahead of the clock, the answer is `null`, never an older hour. With two reports in the hour the larger amount wins, because
 * the later one counts on from the same start; if equal, the newest.
 *
 * A row that names another station than `stationId` is left out.
 */
export function pickHourlyPrecipitation(
  features: unknown,
  nowMs: number,
  stationId?: string
): HourlyPrecipitation | null {
  if (!Array.isArray(features)) return null;
  const hourly = (features as unknown[])
    .filter(hasRealTime)
    .filter(row => stationId === undefined || isReportOfStation(row.properties, stationId))
    .filter(row => isHourlyReport(row))
    .map(row => ({ row, at: Date.parse(row.properties.timestamp) }));
  const clockHour = (at: number): number => Math.floor(at / HOUR_MS);
  const newestHour = hourly.reduce((newest, { at }) => Math.max(newest, clockHour(at)), -Infinity);

  let best: { mm: number; at: number; found: HourlyPrecipitation } | null = null;
  for (const { row, at } of hourly) {
    const ageMs = nowMs - at;
    if (clockHour(at) !== newestHour || ageMs < 0 || ageMs > MAX_AGE_MS) {
      continue;
    }
    const { timestamp, precipitationLastHour, precipitationLast3Hours, precipitationLast6Hours } =
      readableObservation(row).observation.properties;
    const mm = acceptedMm(precipitationLastHour);
    if (mm === null || precipitationLastHour === undefined) continue;
    if (best !== null && (mm < best.mm || (mm === best.mm && at <= best.at))) continue;
    best = {
      mm,
      at,
      found: {
        timestamp,
        lastHour: precipitationLastHour,
        last3Hours: acceptedMm(precipitationLast3Hours) === null ? undefined : precipitationLast3Hours,
        last6Hours: acceptedMm(precipitationLast6Hours) === null ? undefined : precipitationLast6Hours,
      },
    };
  }
  return best?.found ?? null;
}
