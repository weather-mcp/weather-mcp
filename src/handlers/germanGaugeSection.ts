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
 * 2. A supplied country code that is not empty and not `de`: the same. The place
 *    is known to be elsewhere, so it is not sent to the German service. No code
 *    (`null`, `''`, `undefined`) is unknown and goes on.
 * 3. The cached station list for the point. A failure is `''`.
 * 4. `selectPegelGauges` against `Date.now()` read after the answer (a cached
 *    list never carries a clock). Nothing to show: no country lookup.
 * 5. The country is `de`: a positive test, never `!== 'fr'`. A supplied code
 *    short-circuits the lookup and step 1 already passed, so the code always
 *    carries the geography (G99). No Nominatim service and no code, a failed
 *    lookup or any other answer: no section. The resolver logs a failed lookup
 *    itself. A point in the Czech box can have both sections waiting for the
 *    country, so the handler hands both one lookup (G401).
 * 6. `formatPegelSection`.
 *
 * **The wait.** Steps 3-6 run under `runBoundedSection` with `PEGEL_SECTION_WAIT_MS`, started after the steps before
 * them. The helper holds the timer, the clock test (G293) and the rule that one line at most explains a
 * missing section; its header states them. A late answer is still cached for the next call.
 *
 * **Logs.** The service logs and marks each request failure (`loggedFailure.ts`);
 * this module warns only for a failure nobody logged, with class and code only.
 * No coordinate, station, waterway or notice text in any log line.
 */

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
import { runBoundedSection, type WaitState } from '../utils/boundedSection.js';
import { isKnownOtherCountry, resolveCountryCode, type CountryLookup } from '../utils/locationResolver.js';
import { logger, describeErrorForLogging } from '../utils/logger.js';
import { wasLogged } from '../utils/loggedFailure.js';

function warnOmitted(error: unknown): void {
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
  latitude: number,
  longitude: number,
  prefs: UnitPreferences,
  detail: string,
  state: WaitState,
  lookupCountry: CountryLookup
): Promise<string> {
  // 3. The station list; a failure nobody logged earns one warn.
  let stations;
  try {
    stations = await service.getStationsNear(latitude, longitude);
  } catch (error) {
    return state.omit(() => {
      if (!wasLogged(error)) warnOmitted(error);
    });
  }

  // 4. Selection against the clock as it is now, after the answer. None: no country lookup.
  const max = detail === 'full' ? PEGEL_WATERWAYS_SHOWN_FULL : PEGEL_WATERWAYS_SHOWN;
  const gauges = selectPegelGauges(stations, latitude, longitude, max, Date.now());
  if (gauges.length === 0) return '';

  // 5. Country is `de`, a positive test. The resolver warns on a failed lookup itself.
  const { countryCode } = await lookupCountry();
  if (countryCode?.toLowerCase() !== 'de') return '';

  // 6. Render.
  return formatPegelSection(gauges, prefs, detail) ?? '';
}

/**
 * The German gauge section for a point, without a leading or trailing newline,
 * or `''` when there is none, anything fails or the wait expires. Never rejects.
 *
 * @param resolvedCountryCode The place's country code when the resolver already
 *   knows it (saved or geocoded location), in any casing.
 * @param lookupCountry The handler's one lookup for this answer, shared with the Czech
 *   section. Without it the section asks for itself.
 */
export async function buildGermanGaugeSection(
  service: PegelonlineService,
  nominatimService: NominatimService | undefined,
  latitude: number,
  longitude: number,
  resolvedCountryCode: string | undefined,
  prefs: UnitPreferences,
  detail: string,
  lookupCountry: CountryLookup = () => resolveCountryCode(resolvedCountryCode, latitude, longitude, nominatimService)
): Promise<string> {
  // 1. Box pre-gate: routing only, never a rendered claim (G53). Before the timer.
  if (!isInPegelDomain(latitude, longitude)) return '';
  // 2. A known country that is not Germany sends nothing.
  if (isKnownOtherCountry(resolvedCountryCode, 'de')) return '';

  return runBoundedSection(
    PEGEL_SECTION_WAIT_MS,
    (state) => germanGaugeWork(service, latitude, longitude, prefs, detail, state, lookupCountry),
    (error) => {
      if (!wasLogged(error)) warnOmitted(error);
    },
    () => logger.info('German river gauge section omitted: wait expired', { service: 'PEGELONLINE' })
  );
}
