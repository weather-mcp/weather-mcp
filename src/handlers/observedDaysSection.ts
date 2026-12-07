/**
 * The RCC ACIS observed station-days section of `get_historical_weather`.
 *
 * Garnish, and the one place its failure posture lives: `resolveObservedDaysSection`
 * never rejects. It renders the official daily record (high, low, precipitation,
 * snowfall, snow depth) of the nearest station with a usable record for the range,
 * or returns `''`. Any failure (a throw, an unusable body, no qualifying station, too
 * little tool budget) omits the section silently, with one log line and no retry.
 * Its absence asserts nothing: the main answer above it stands as it was, and no
 * sentence anywhere says this section checks or covers a place.
 *
 * Gate: `isUsStationPoint` (`nwsJurisdiction.ts`, shared with the normals cascade): `isInUS` **and** a resolved
 * country that NWS serves (`isNwsCountryCode`: `us` and its territories, as the storm section) or none, so a border point that
 * resolved to Canada never gets a US station. Raw coordinates carry no country, so a
 * point such as Windsor, Ontario still passes on the box alone: the deliberate
 * residual, as in `stormReportsSection.ts` and the SPC outlook line. The section is
 * positive-only and claims no coverage either way, so G53's rendered-claim rule does
 * not bind on that edge.
 *
 * Budget (G220): the section starts beside the main lookup, so nothing waits on it
 * until the end, and no section runs after it. The station list takes what the budget
 * spares above the day step's reserve and a 1 s margin, from a 5 s floor up to a 20 s
 * ceiling (`acisStationListTimeoutMs`); the day fetch carries its own 5 s cap (the
 * service's `normalsTimeoutMs`). The pick is skipped when the tool budget left cannot
 * cover both requests at 5 s plus one `MIN_RETRY_ATTEMPT_MS` (15,000 ms); the day
 * fetch is skipped when it cannot cover one request plus one attempt (10,000 ms), and a
 * list that runs to its cap leaves the day fetch admitted. A skip logs one `info`,
 * never a `warn`. No other step's deadline is changed (G200), and no timer is armed
 * here (G201).
 */

import type { AcisService } from '../services/acis.js';
import type { UnitPreferences } from '../config/units.js';
import {
  expectedDates,
  formatObservedSection,
  selectObservedStation,
  summarizeObservedDays,
  usableRangeDays
} from '../utils/acisObserved.js';
import { ACIS_NORMALS_REQUEST_TIMEOUT_MS, acisStationListTimeoutMs } from '../utils/acisNormals.js';
import { MIN_RETRY_ATTEMPT_MS, remainingToolBudgetMs } from '../utils/toolBudget.js';
import { isUsStationPoint } from '../utils/nwsJurisdiction.js';
import { logger, redactCoordinatesForLogging } from '../utils/logger.js';
import { wasLogged } from '../utils/loggedFailure.js';

/**
 * Both ACIS requests at their 5 s floor, plus one attempt's worth: 15,000 ms. The gate
 * counts the station list at its 5 s floor; above the gate the list takes what the day
 * step's reserve spares, up to 20 s.
 */
const OBSERVED_PICK_MIN_BUDGET_MS = 2 * ACIS_NORMALS_REQUEST_TIMEOUT_MS + MIN_RETRY_ATTEMPT_MS;
/** The day request at its cap, plus one attempt's worth: 10,000 ms. */
const OBSERVED_DAYS_MIN_BUDGET_MS = ACIS_NORMALS_REQUEST_TIMEOUT_MS + MIN_RETRY_ATTEMPT_MS;

/** True when a tool budget is in force and holds no more than `minimumMs`. */
function budgetTooShort(
  step: 'pick' | 'days',
  minimumMs: number,
  latitude: number,
  longitude: number
): boolean {
  const remaining = remainingToolBudgetMs();
  if (remaining === undefined || remaining > minimumMs) return false;
  logger.info('Skipping ACIS observed section; too little tool budget left', {
    ...redactCoordinatesForLogging(latitude, longitude),
    step,
    remainingMs: Math.round(remaining)
  });
  return true;
}

function todayUtc(): string {
  return new Date(Date.now()).toISOString().slice(0, 10);
}

function yesterdayUtc(): string {
  return new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
}

/** The section text with a leading newline, or `''`. Never rejects. */
export async function resolveObservedDaysSection(
  acisService: AcisService,
  latitude: number,
  longitude: number,
  startDate: string,
  endDate: string,
  countryCode: string | undefined,
  prefs: UnitPreferences
): Promise<string> {
  try {
    if (!isUsStationPoint(latitude, longitude, countryCode)) return '';
    const today = todayUtc();
    const usableDays = usableRangeDays(startDate, endDate, today);
    if (usableDays === 0) return '';
    // Both requests, their cache keys and the 80 % threshold cover the same days: through
    // yesterday UTC, as today is not yet a record. An older end is unchanged. The row cap
    // reads the requested span.
    const yesterday = yesterdayUtc();
    const end = endDate < yesterday ? endDate : yesterday;
    const requestedDays = expectedDates(startDate, endDate).length;

    if (budgetTooShort('pick', OBSERVED_PICK_MIN_BUDGET_MS, latitude, longitude)) return '';
    // Read once, right after the gate and before any await (G20); `undefined` outside a
    // budget scope keeps the old four-argument call (G93).
    const listTimeoutMs = acisStationListTimeoutMs(remainingToolBudgetMs(), OBSERVED_DAYS_MIN_BUDGET_MS);
    const candidates =
      listTimeoutMs === undefined
        ? await acisService.findObservedStations(latitude, longitude, startDate, end)
        : await acisService.findObservedStations(latitude, longitude, startDate, end, listTimeoutMs);
    const selection = selectObservedStation(candidates, latitude, longitude, usableDays);
    if (selection === null) {
      logger.info('No ACIS observed station qualifies; section omitted', {
        ...redactCoordinatesForLogging(latitude, longitude),
        candidates: candidates.length
      });
      return '';
    }

    if (budgetTooShort('days', OBSERVED_DAYS_MIN_BUDGET_MS, latitude, longitude)) return '';
    const days = await acisService.getObservedDays(selection.candidate.sid, startDate, end);
    const summary = summarizeObservedDays(days, today);
    return formatObservedSection(selection.candidate, selection.distanceKm, selection.precipOnly, summary, requestedDays, prefs);
  } catch (error) {
    if (!wasLogged(error)) {
      logger.warn('ACIS observed section failed; omitted', {
        service: 'ACIS',
        errorClass: error instanceof Error ? error.name : typeof error
      });
    }
    return '';
  }
}
