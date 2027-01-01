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
 * - with `early`, beside the main request, once that promise says that nothing else answers. Its reports are kept when
 *   they arrive within the wait, also after another section had text: that text can pass its age limit while
 *   the answer waits for something else, and this section then takes its place (G441). Nobody waits for that;
 * - without it, only after every other section ended with nothing. So a country with many stations of its own costs
 *   no request in most answers.
 *
 * **The wait** is `AIRPORT_WAIT_MS` from the main answer, or from the end of the sections that the request waited for when
 * that is later (the time of Canada and Singapore is not charged to the airport), and never ends later than
 * `MEASURED_SECTION_WAIT_MS` after the main answer, when those end too. So no answer takes longer than the slowest one
 * with a national section could. A request on its way goes on, and its answer is cached.
 *
 * The clock decides as well as the timer, so an answer after the wait is never shown (G293).
 *
 * The choice is made again at the handler's last clock (G385), and the time is printed in the zone of the main report.
 *
 * **Logs:** one line for a section that is left out, and none when the service wrote one. After an expired wait the line comes when
 * the request ends, because only then is it known who writes it. Class and code only: no coordinate, station or URL.
 */

import type { UnitPreferences } from '../config/units.js';
import type { AviationWeatherService } from '../services/aviationWeather.js';
import { AIRPORT_WAIT_MS, formatAirportSection, selectAirportReport, type AirportRow } from '../utils/airportReport.js';
import { runBoundedSection } from '../utils/boundedSection.js';
import { logger, describeErrorForLogging } from '../utils/logger.js';
import { markLogged, wasLogged } from '../utils/loggedFailure.js';
import { MEASURED_SECTION_WAIT_MS } from '../utils/measuredNearby.js';
import { zoneNameFromCoords } from '../utils/timezone.js';

/** The one method the section asks for; a test hands in a plain fake. */
export type AirportReportsSource = Pick<AviationWeatherService, 'getAirportReportsNear'>;

/** Reports of which one can be shown, with what the choice needs. */
export interface AirportInHand {
  /** Empty until they arrive, when another section has text. */
  reports: readonly AirportRow[];
  latitude: number;
  longitude: number;
  elevationM: number;
  /** The temperature of the main answer in °C, unrounded and unchecked. */
  mainTemperatureC: unknown;
  /** The zone of the main report's clock. Absent: the one of the coordinates. */
  timezone?: string;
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
  // Two answers can share one request and so one failure.
  markLogged(error);
}

/** The one line after an expired wait: at the end of the request, because the service may have written it. */
function logExpired(reading: Promise<unknown> = Promise.resolve()): void {
  void reading.then(
    () => logger.info('Airport report section omitted: wait expired', { service: LOG_SERVICE }),
    warnOmitted
  );
}

function choose(hand: AirportInHand, nowMs: number): ReturnType<typeof selectAirportReport> {
  return selectAirportReport(hand.reports, hand.latitude, hand.longitude, hand.elevationM, nowMs, hand.mainTemperatureC);
}

/**
 * @param early Whether one of the sections that can be known before the main answer has text. Given, the request starts as soon
 *   as it says no. Absent, the request waits for `answered` below. Must not reject.
 * @returns A function to call as soon as the main answer is there, because the wait starts with the call: with its
 *   elevation, its unrounded temperature in °C, whether any other station section has text (must not reject), and the zone of
 *   its clock. When there is no model answer, call it with `undefined`: that ends the section, and a request that has not
 *   started never does.
 */
export function startAirportNearby(
  source: AirportReportsSource,
  latitude: number,
  longitude: number,
  early?: Promise<boolean>
): (elevationM: unknown, mainTemperatureC?: unknown, answered?: Promise<boolean>, timezone?: string) => Promise<AirportInHand | null> {
  let ended = false;
  /** `null` when another section answers. The async frame turns a synchronous throw into a rejection. */
  const readUnless = async (answered: Promise<boolean>): Promise<AirportRow[] | null> =>
    (await answered) || ended ? null : source.getAirportReportsNear(latitude, longitude);

  /** What `others` said, and when. */
  const endOf = (others: Promise<boolean>): Promise<{ yes: boolean; atMs: number }> =>
    others.then((yes) => ({ yes, atMs: performance.now() }));

  // Before the read, so that the time is noted before the request starts.
  const earlyEnd = early === undefined ? undefined : endOf(early);
  const started = early === undefined ? undefined : readUnless(early);
  // A main request that fails abandons this one, so its rejection is handled from the start.
  started?.catch(() => undefined);

  return async (elevationM, mainTemperatureC, answered = Promise.resolve(false), timezone) => {
    if (typeof elevationM !== 'number' || !Number.isFinite(elevationM)) {
      ended = true;
      return null;
    }
    const mainMs = performance.now();
    const others = await (earlyEnd ?? endOf(answered));
    if (others.yes) return null;
    // The request starts when the others end, so their time is not charged to it.
    const endMs = Math.min(Math.max(mainMs, others.atMs) + AIRPORT_WAIT_MS, mainMs + MEASURED_SECTION_WAIT_MS);
    const waitMs = endMs - performance.now();
    if (waitMs <= 0) {
      logExpired(started);
      return null;
    }

    const hand: AirportInHand = {
      reports: [], latitude, longitude, elevationM, mainTemperatureC, ...(timezone === undefined ? {} : { timezone })
    };
    const reading = started ?? readUnless(answered);
    // The helper races texts, so what ended the wait is a word that is never shown.
    const outcome = await runBoundedSection(
      waitMs,
      (state) => {
        // Another section with text ends the wait at once.
        const otherAnswers = new Promise<string>((resolve) => {
          void answered.then((yes) => { if (yes) resolve('another section'); });
        });
        const read = reading.then((reports) => {
          if (reports === null || state.isOver()) return '';
          hand.reports = reports;
          return 'in hand';
        });
        return Promise.race([read, otherAnswers]);
      },
      warnOmitted,
      () => logExpired(reading)
    );
    ended = true;
    return outcome === '' ? null : hand;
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
      : formatAirportSection(chosen, prefs, inHand.timezone ?? zoneNameFromCoords(inHand.latitude, inHand.longitude));
  } catch (error) {
    warnOmitted(error);
    return '';
  }
}
