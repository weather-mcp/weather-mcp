/**
 * The `## Environment Canada forecast` section of `get_forecast`: routing, the one GeoMet city
 * forecast request and the bounded wait.
 *
 * **Garnish, and its failure posture lives here and nowhere else.** `buildCityForecastSection`
 * never rejects and returns `''` for no section. Its absence asserts nothing, so no schema,
 * description or doc may say the tool "checks" Environment Canada. No retry.
 *
 * **Routing, in this order** (Pattern 8; each step ends with `''` when it fails):
 * 1. `isInCanadaGaugeBox`: a request filter only, never rendered (G53). Outside it: no timer, no
 *    request, no country lookup, no log.
 * 2. A supplied country code that is not `ca`, in any casing: `''`, also before the timer and with
 *    no request. An empty, missing or non-string code goes on.
 * 3. `getForecastsNear`. A synchronous throw is caught like a rejection.
 * 4. `selectCityForecast` with `days`, against `Date.now()` read after the answer (a cached place
 *    carries no clock). Nothing to show: `''` and no country lookup.
 * 5. The country is `ca`: a positive test, never `!== 'us'`. A supplied code short-circuits the
 *    lookup and step 1 already passed (G99). The resolver logs a failed lookup itself (G244).
 * 6. `formatCityForecastSection` in the point's own time zone.
 *
 * **The wait.** Steps 3-6 race one ref'd timer of `CITY_FORECAST_SECTION_WAIT_MS` armed after
 * steps 1-2 (G114), cleared in a `finally`, its callback bound to the scheduling context (G201).
 * The end instant (`performance.now()`) is kept beside it and read before step 5 and once after
 * the race, because synchronous work can pass the limit with no timer callback able to run (G293).
 * On expiry: one `info` and `''`. The work is not cancelled (a late answer is cached for the next
 * call); its rejection handler is attached before the race and its omission log is skipped once
 * the wait is over, so a call writes one section line at most.
 *
 * **Logs.** The service logs and marks each request failure (`loggedFailure.ts`); this module
 * warns only for a failure nobody logged, with class and code only. No coordinate, place, region
 * or URL in any log line.
 */

import { AsyncResource } from 'node:async_hooks';
import type { UnitPreferences } from '../config/units.js';
import type { EcccCityForecastService } from '../services/ecccCityForecast.js';
import type { NominatimService } from '../services/nominatim.js';
import {
  CITY_FORECAST_SECTION_WAIT_MS,
  formatCityForecastSection,
  selectCityForecast
} from '../utils/cityForecast.js';
import { isInCanadaGaugeBox } from '../utils/geography.js';
import { guessTimezoneFromCoords } from '../utils/timezone.js';
import { resolveCountryCode } from '../utils/locationResolver.js';
import { logger, describeErrorForLogging } from '../utils/logger.js';
import { wasLogged } from '../utils/loggedFailure.js';

/** What the section needs from the handler: the reader (a test hands in a plain fake) and the country lookup. */
export interface CityForecastDeps {
  service: Pick<EcccCityForecastService, 'getForecastsNear'>;
  nominatimService: NominatimService;
}

/** Shared between the race and the work: once over, the work asks for nothing and logs nothing. */
interface WaitState {
  expired: boolean;
  /** The `performance.now()` instant at which the wait ends. */
  endsAtMs: number;
}

/** True once the flag is set or the clock has reached the end of the wait; sets the flag. No log. */
function waitIsOver(state: WaitState): boolean {
  if (state.expired) return true;
  if (performance.now() >= state.endsAtMs) {
    state.expired = true;
    return true;
  }
  return false;
}

function warnOmitted(state: WaitState, error: unknown): void {
  // The clock too: a failure can land past the limit before the timer can fire (G293).
  if (waitIsOver(state)) return;
  const described = describeErrorForLogging(error);
  logger.warn('Canadian city forecast section omitted', {
    service: 'EcccCityForecast',
    reason: 'section',
    errorClass: described.name,
    ...(described.code !== undefined ? { code: described.code } : {})
  });
}

async function cityForecastWork(
  deps: CityForecastDeps,
  state: WaitState,
  latitude: number,
  longitude: number,
  resolvedCountryCode: string | undefined,
  days: number,
  prefs: UnitPreferences
): Promise<string> {
  // 3. The async frame turns a synchronous throw into a rejection.
  const places = await deps.service.getForecastsNear(latitude, longitude);

  // 4. Selection against the clock as it is now, after the answer. None: no country lookup.
  const selected = selectCityForecast(places, latitude, longitude, Date.now(), days);
  if (selected === null) return '';

  // Synchronous work can pass the limit with no timer able to fire (G293).
  if (waitIsOver(state)) return '';

  // 5. Country is `ca`, a positive test. The resolver warns on a failed lookup itself.
  const { countryCode } = await resolveCountryCode(
    resolvedCountryCode,
    latitude,
    longitude,
    deps.nominatimService
  );
  if (countryCode?.toLowerCase() !== 'ca') return '';

  // 6. Render.
  return formatCityForecastSection(selected, prefs, guessTimezoneFromCoords(latitude, longitude));
}

/**
 * The Environment Canada city forecast section for a point, without a leading or trailing
 * newline, or `''` when there is none, anything fails or the wait expires. Never rejects.
 *
 * @param resolvedCountryCode The place's country code when the resolver already knows it (saved
 *   or geocoded location), in any casing.
 * @param days The forecast days the handler shows; the section carries those days only.
 */
export async function buildCityForecastSection(
  deps: CityForecastDeps,
  latitude: number,
  longitude: number,
  resolvedCountryCode: string | undefined,
  days: number,
  prefs: UnitPreferences
): Promise<string> {
  // 1. Box pre-gate: routing only, never a rendered claim (G53). Before the timer.
  if (!isInCanadaGaugeBox(latitude, longitude)) return '';
  // 2. A known country that is not Canada sends nothing. An empty code is no code, and so is
  // anything that is not a string: this step is outside the catch below, so it must not throw.
  if (typeof resolvedCountryCode === 'string' && resolvedCountryCode !== '' && resolvedCountryCode.toLowerCase() !== 'ca') {
    return '';
  }

  const state: WaitState = { expired: false, endsAtMs: performance.now() + CITY_FORECAST_SECTION_WAIT_MS };
  const EXPIRED = Symbol('expired');
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Ref'd on purpose (G114): it is the bound on this section, and it is cleared below.
  const expiry = new Promise<typeof EXPIRED>((resolve) => {
    timer = setTimeout(AsyncResource.bind(() => resolve(EXPIRED)), CITY_FORECAST_SECTION_WAIT_MS);
  });

  // The rejection handler is attached before the race, so a late failure is never unhandled.
  const work = cityForecastWork(deps, state, latitude, longitude, resolvedCountryCode, days, prefs).catch(
    (error: unknown) => {
      if (!wasLogged(error)) warnOmitted(state, error);
      return '';
    }
  );

  try {
    const result = await Promise.race([work, expiry]);
    if (result === EXPIRED || waitIsOver(state)) {
      state.expired = true;
      logger.info('Canadian city forecast section omitted: wait expired', { service: 'EcccCityForecast' });
      return '';
    }
    return result;
  } finally {
    clearTimeout(timer);
  }
}
