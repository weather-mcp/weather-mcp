/**
 * The `## NEA two-hour forecast (Singapore)` section of `get_forecast`: routing, the one national file and
 * the bounded wait.
 *
 * **Garnish, and its failure posture lives here and nowhere else.** `buildSingaporeForecastSection` never
 * rejects and returns `''` for no section. Its absence asserts nothing, least of all dry weather, so no schema,
 * description or doc may say the tool "checks" NEA. No retry.
 *
 * **Routing, in this order** (Pattern 8; each step ends with `''` when it fails):
 * 1. `isInSingaporeBox`: a request filter only, never rendered (G53). Outside it: no timer, no request, no
 *    country lookup, no log.
 * 2. A supplied country code that is not `sg`, in any casing: `''`, also before the timer and with no request.
 *    An empty, missing or non-string code goes on (G261).
 * 3. `getForecast`. No coordinate is sent.
 * 4. `selectNeaTwoHourForecast` against `Date.now()` read after the answer. Nothing to show: `''` and no
 *    country lookup. The nearest area is the only one that is tried.
 * 5. The country is `sg`: a positive test. The box holds a part of Johor and Batam, so distance alone cannot
 *    decide. A supplied code short-circuits the lookup and step 1 already passed (G99). The resolver logs a failed
 *    lookup itself (G244); the MET Malaysia section can share that lookup near the Johor Strait, and each resolver
 *    call can then write its own line (G401).
 * 6. The choice once more with a new clock, because the period can end during the lookup, and the render with that
 *    same clock.
 *
 * **The wait.** Steps 3-6 run under `runBoundedSection` with `NEA_FORECAST_SECTION_WAIT_MS`. The work tests
 * `isOver()` before the lookup and after the render, so a text that is finished late is not shown (G293). The request
 * may run on, and its late answer is cached for the next call.
 *
 * **Logs.** The service logs and marks each request failure (`loggedFailure.ts`); this module warns only for a
 * failure nobody logged, with class and code only. No coordinate, area or URL in any log line.
 */

import type { UnitPreferences } from '../config/units.js';
import type { NeaTwoHourForecastService } from '../services/neaTwoHourForecast.js';
import type { NominatimService } from '../services/nominatim.js';
import { runBoundedSection, type WaitState } from '../utils/boundedSection.js';
import { isKnownOtherCountry, resolveCountryCode } from '../utils/locationResolver.js';
import { logger, describeErrorForLogging } from '../utils/logger.js';
import { wasLogged } from '../utils/loggedFailure.js';
import {
  NEA_FORECAST_SECTION_WAIT_MS,
  formatSingaporeForecastSection,
  selectNeaTwoHourForecast
} from '../utils/singaporeForecast.js';
import { isInSingaporeBox } from '../utils/singaporeReadings.js';

/** What the section needs from the handler: the reader (a test hands in a plain fake) and the country lookup. */
export interface SingaporeForecastDeps {
  service: Pick<NeaTwoHourForecastService, 'getForecast'>;
  nominatimService: NominatimService;
}

function warnOmitted(error: unknown): void {
  const described = describeErrorForLogging(error);
  logger.warn('Singapore two-hour forecast section omitted', {
    service: 'NeaTwoHour',
    reason: 'section',
    errorClass: described.name,
    ...(described.code !== undefined ? { code: described.code } : {})
  });
}

async function singaporeForecastWork(
  deps: SingaporeForecastDeps,
  state: WaitState,
  latitude: number,
  longitude: number,
  resolvedCountryCode: string | undefined,
  prefs: UnitPreferences
): Promise<string> {
  // 3. The async frame turns a synchronous throw into a rejection.
  const file = await deps.service.getForecast();

  // 4. Against the clock as it is now, after the answer. None: no country lookup.
  if (selectNeaTwoHourForecast(file, latitude, longitude, Date.now()) === null) return '';

  // Synchronous work can pass the limit with no timer able to fire (G293).
  if (state.isOver()) return '';

  // 5. Country is `sg`, a positive test. The resolver warns on a failed lookup itself.
  const { countryCode } = await resolveCountryCode(resolvedCountryCode, latitude, longitude, deps.nominatimService);
  if (countryCode?.toLowerCase() !== 'sg') return '';

  // 6. The period can have ended during the lookup.
  const nowMs = Date.now();
  const selected = selectNeaTwoHourForecast(file, latitude, longitude, nowMs);
  if (selected === null) return '';
  const text = formatSingaporeForecastSection(selected, prefs, nowMs);
  // A text that is finished late is not shown; the helper would return it.
  if (state.isOver()) return '';
  return text;
}

/**
 * NEA's two-hour forecast section for a point, without a leading or trailing newline, or `''` when there is
 * none, anything fails or the wait expires. Never rejects.
 *
 * @param resolvedCountryCode The place's country code when the resolver already knows it (saved or geocoded
 *   location), in any casing.
 */
export async function buildSingaporeForecastSection(
  deps: SingaporeForecastDeps,
  latitude: number,
  longitude: number,
  resolvedCountryCode: string | undefined,
  prefs: UnitPreferences
): Promise<string> {
  // 1. Box pre-gate: routing only, never a rendered claim (G53). Before the timer.
  if (!isInSingaporeBox(latitude, longitude)) return '';
  // 2. A known country that is not Singapore sends nothing.
  if (isKnownOtherCountry(resolvedCountryCode, 'sg')) return '';

  return runBoundedSection(
    NEA_FORECAST_SECTION_WAIT_MS,
    (state) => singaporeForecastWork(deps, state, latitude, longitude, resolvedCountryCode, prefs),
    (error) => {
      if (!wasLogged(error)) warnOmitted(error);
    },
    () => logger.info('Singapore two-hour forecast section omitted: wait expired', { service: 'NeaTwoHour' })
  );
}
