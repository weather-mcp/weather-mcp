/**
 * The `## Measured River Gauges (Germany)` section of `get_river_conditions`:
 * routing, gauge selection and the bounded wait.
 *
 * **Garnish, and its failure posture lives here and nowhere else.**
 * `buildGermanGaugeSection` never rejects and returns `''` for no section. Its
 * absence asserts nothing, so no schema, description or doc may say the tool
 * "checks" German gauges. No retry.
 *
 * **Routing, in this order** (Pattern 8; each step ends with `''` when it fails):
 * 1. `isInPegelDomain`: a request filter only, never rendered (G53). Outside it:
 *    no timer, no request, no country lookup, no log.
 * 2. The cached station list for the point. A failure is `''`.
 * 3. `selectPegelGauges` against `Date.now()` read after the answer (a cached
 *    list never carries a clock). Nothing to show: no country lookup.
 * 4. The country is `de`: a positive test, never `!== 'fr'`. A supplied code
 *    short-circuits the lookup and step 1 already passed, so the code always
 *    carries the geography (G99). No Nominatim service and no code, a failed
 *    lookup or any other code: no section. The resolver logs a failed lookup
 *    itself.
 * 5. `formatPegelSection`.
 *
 * **The wait.** Steps 2-5 race one ref'd timer of `PEGEL_SECTION_WAIT_MS`
 * armed after step 1 (G114), cleared in a `finally`, its callback bound to the
 * scheduling context (G201). On expiry: one `info` and `''`. The work is not
 * cancelled (a late answer is cached for the next call); its rejection handler
 * is attached before the race and its omission log is skipped once the wait has
 * expired, so a call writes one section line at most.
 *
 * **Logs.** The service logs and marks each request failure (`loggedFailure.ts`);
 * this module warns only for a failure nobody logged, with class and code only.
 * No coordinate, station, waterway or notice text in any log line.
 */

import { AsyncResource } from 'node:async_hooks';
import type { UnitPreferences } from '../config/units.js';
import type { NominatimService } from '../services/nominatim.js';
import type { PegelonlineService } from '../services/pegelonline.js';
import {
  PEGEL_SECTION_WAIT_MS,
  PEGEL_WATERWAYS_SHOWN,
  PEGEL_WATERWAYS_SHOWN_FULL,
  formatPegelSection,
  isInPegelDomain,
  selectPegelGauges,
} from '../utils/pegelGauges.js';
import { resolveCountryCode } from '../utils/locationResolver.js';
import { logger, describeErrorForLogging } from '../utils/logger.js';
import { wasLogged } from '../utils/loggedFailure.js';

/** Shared between the race and the work: once true, the work writes no omission log. */
interface WaitState {
  expired: boolean;
}

function warnOmitted(state: WaitState, error: unknown): void {
  if (state.expired) return;
  const described = describeErrorForLogging(error);
  logger.warn('German river gauge section omitted', {
    service: 'PEGELONLINE',
    reason: 'section',
    errorClass: described.name,
    ...(described.code !== undefined ? { code: described.code } : {}),
  });
}

async function germanGaugeWork(
  service: PegelonlineService,
  nominatimService: NominatimService | undefined,
  latitude: number,
  longitude: number,
  resolvedCountryCode: string | undefined,
  prefs: UnitPreferences,
  detail: string,
  state: WaitState
): Promise<string> {
  // 2. The station list; a failure nobody logged earns one warn.
  let stations;
  try {
    stations = await service.getStationsNear(latitude, longitude);
  } catch (error) {
    if (!wasLogged(error)) warnOmitted(state, error);
    return '';
  }

  // 3. Selection against the clock as it is now, after the answer. None: no country lookup.
  const max = detail === 'full' ? PEGEL_WATERWAYS_SHOWN_FULL : PEGEL_WATERWAYS_SHOWN;
  const gauges = selectPegelGauges(stations, latitude, longitude, max, Date.now());
  if (gauges.length === 0) return '';

  // 4. Country is `de`, a positive test. The resolver warns on a failed lookup itself.
  const { countryCode } = await resolveCountryCode(resolvedCountryCode, latitude, longitude, nominatimService);
  if (countryCode?.toLowerCase() !== 'de') return '';

  // 5. Render.
  return formatPegelSection(gauges, prefs, detail) ?? '';
}

/**
 * The German gauge section for a point, without a leading or trailing newline,
 * or `''` when there is none, anything fails or the wait expires. Never rejects.
 *
 * @param resolvedCountryCode The place's country code when the resolver already
 *   knows it (saved or geocoded location), in any casing.
 */
export async function buildGermanGaugeSection(
  service: PegelonlineService,
  nominatimService: NominatimService | undefined,
  latitude: number,
  longitude: number,
  resolvedCountryCode: string | undefined,
  prefs: UnitPreferences,
  detail: string
): Promise<string> {
  // 1. Box pre-gate: routing only, never a rendered claim (G53). Before the timer.
  if (!isInPegelDomain(latitude, longitude)) return '';

  const state: WaitState = { expired: false };
  const EXPIRED = Symbol('expired');
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Ref'd on purpose (G114): it is the bound on this section, and it is cleared below.
  const expiry = new Promise<typeof EXPIRED>(resolve => {
    timer = setTimeout(AsyncResource.bind(() => resolve(EXPIRED)), PEGEL_SECTION_WAIT_MS);
  });

  // The rejection handler is attached before the race, so a late failure is never unhandled.
  const work = germanGaugeWork(
    service,
    nominatimService,
    latitude,
    longitude,
    resolvedCountryCode,
    prefs,
    detail,
    state
  ).catch((error: unknown) => {
    if (!wasLogged(error)) warnOmitted(state, error);
    return '';
  });

  try {
    const result = await Promise.race([work, expiry]);
    if (result === EXPIRED) {
      state.expired = true;
      logger.info('German river gauge section omitted: wait expired', { service: 'PEGELONLINE' });
      return '';
    }
    return result;
  } finally {
    clearTimeout(timer);
  }
}
