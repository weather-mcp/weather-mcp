/**
 * The `## Measured nearby (airport report)` section of `get_current_conditions`: the nearest airport's METAR below a
 * model answer, where no section of a national service stands. When it is asked for, and the bounded wait.
 *
 * **Garnish, and its failure posture lives here and nowhere else.** `startAirportNearby` never throws, the function that
 * it returns never rejects, and `airportNearbyText` never throws. Its absence asserts nothing, so no schema,
 * description or doc may say that the tool "checks" airports. No retry, no country lookup.
 *
 * **A national section goes first.** When one has text, this one has none, and nobody waits for it. When the request
 * starts is the caller's choice:
 * - with `early`, beside the main request, once that promise says that nothing else answers;
 * - without it, only after every other section ended with nothing. So a country with many stations of its own costs
 *   no request in most answers.
 *
 * **The wait** is `AIRPORT_WAIT_MS` from the main answer, or from the end of the other sections, and never ends later than
 * `MEASURED_SECTION_WAIT_MS` after the main answer, when those end too. So no answer takes longer than the slowest one
 * with a national section could. A request on its way goes on, and its answer is cached.
 *
 * The choice is made again at the handler's last clock (G385). **Logs:** one line for a failure that nobody logged, with
 * class and code only. No coordinate, station or URL.
 */

import type { UnitPreferences } from '../config/units.js';
import type { AviationWeatherService } from '../services/aviationWeather.js';
import type { MetarObservation } from '../types/aviationWeather.js';
import { AIRPORT_WAIT_MS, formatAirportSection, selectAirportReport } from '../utils/airportReport.js';
import { runBoundedSection } from '../utils/boundedSection.js';
import { logger, describeErrorForLogging } from '../utils/logger.js';
import { wasLogged } from '../utils/loggedFailure.js';
import { MEASURED_SECTION_WAIT_MS } from '../utils/measuredNearby.js';
import { guessTimezoneFromCoords } from '../utils/timezone.js';

/** The one method the section asks for; a test hands in a plain fake. */
export type AirportReportsSource = Pick<AviationWeatherService, 'getAirportReportsNear'>;

/** Reports of which one can be shown, with what the choice needs. */
export interface AirportInHand {
  reports: readonly MetarObservation[];
  latitude: number;
  longitude: number;
  elevationM: number;
  /** The temperature of the main answer in °C, unrounded and unchecked. */
  mainTemperatureC: unknown;
}

const LOG_SERVICE = 'AirportReports';

function warnOmitted(error: unknown): void {
  if (wasLogged(error)) return;
  const described = describeErrorForLogging(error);
  logger.warn('Airport report section omitted', {
    service: LOG_SERVICE,
    reason: 'section',
    errorClass: described.name,
    ...(described.code !== undefined ? { code: described.code } : {})
  });
}

function choose(hand: AirportInHand, nowMs: number): ReturnType<typeof selectAirportReport> {
  return selectAirportReport(hand.reports, hand.latitude, hand.longitude, hand.elevationM, nowMs, hand.mainTemperatureC);
}

/**
 * @param early Whether one of the sections that can be known before the main answer has text. Given, the request starts as soon
 *   as it says no. Absent, the request waits for `answered` below. Must not reject.
 * @returns A function to call once, when the main answer is there, with its elevation, its unrounded temperature in °C and
 *   whether any other station section has text, which must not reject. When there is no model answer, call it with `undefined`:
 *   that ends the section, and a request that has not started never does.
 */
export function startAirportNearby(
  source: AirportReportsSource,
  latitude: number,
  longitude: number,
  early?: Promise<boolean>
): (elevationM: unknown, mainTemperatureC?: unknown, answered?: Promise<boolean>) => Promise<AirportInHand | null> {
  let ended = false;
  /** `null` when another section answers. The async frame turns a synchronous throw into a rejection. */
  const readUnless = async (answered: Promise<boolean>): Promise<MetarObservation[] | null> =>
    (await answered) || ended ? null : source.getAirportReportsNear(latitude, longitude);

  const started = early === undefined ? undefined : readUnless(early);
  // A main request that fails abandons this one, so its rejection is handled from the start.
  started?.catch(() => undefined);

  return async (elevationM, mainTemperatureC, answered = Promise.resolve(false)) => {
    if (typeof elevationM !== 'number' || !Number.isFinite(elevationM)) {
      ended = true;
      return null;
    }
    const lastMs = performance.now() + MEASURED_SECTION_WAIT_MS;
    if (started === undefined && (await answered)) return null;
    const waitMs = Math.min(AIRPORT_WAIT_MS, lastMs - performance.now());
    if (waitMs <= 0) return null;

    let inHand: AirportInHand | null = null;
    // The helper races texts, so reports in hand are a word that is never shown.
    const outcome = await runBoundedSection(
      waitMs,
      async () => {
        // Another section with text ends the wait at once.
        const otherAnswers = new Promise<null>((resolve) => {
          void answered.then((yes) => { if (yes) resolve(null); });
        });
        const reports = await Promise.race([started ?? readUnless(answered), otherAnswers]);
        if (reports === null) return '';
        const hand = { reports, latitude, longitude, elevationM, mainTemperatureC };
        if (choose(hand, Date.now()) === null) return '';
        inHand = hand;
        return 'in hand';
      },
      warnOmitted,
      () => logger.info('Airport report section omitted: wait expired', { service: LOG_SERVICE })
    );
    ended = true;
    return outcome === '' ? null : inHand;
  };
}

/**
 * The section's text in the point's own time zone, without a leading or trailing newline, or `''` for none.
 * Never throws.
 *
 * @param nowMs The clock after the handler's last wait.
 */
export function airportNearbyText(inHand: AirportInHand | null, prefs: UnitPreferences, nowMs: number): string {
  if (inHand === null) return '';
  try {
    const chosen = choose(inHand, nowMs);
    return chosen === null
      ? ''
      : formatAirportSection(chosen, prefs, guessTimezoneFromCoords(inHand.latitude, inHand.longitude));
  } catch (error) {
    warnOmitted(error);
    return '';
  }
}
