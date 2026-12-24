/**
 * The `## Air Quality Health Index (Canada)` section of `get_air_quality`:
 * routing, the two per-community parts and the bounded wait.
 *
 * **Garnish, and its failure posture lives here and nowhere else.**
 * `buildAqhiSection` never rejects and returns `''` for no section. A section
 * renders only when the observation or the forecast holds content (`value` or
 * `stale`); its absence asserts nothing, so no schema, description or doc may
 * say the tool "checks" Canadian air quality. No retry.
 *
 * **Routing, in this order** (Pattern 8; each step ends with `''` when it fails):
 * 1. `isInCanadaGaugeBox` — a request filter only, never rendered (G53). Outside
 *    it: no ECCC request and no country lookup.
 * 2. A supplied country code that is not `ca`, in any casing: the same. An empty
 *    or missing code goes on.
 * 3. The nearest AQHI community within 25 km over the whole cached list. None:
 *    no country lookup, so a northern-US point whose country is not known pays
 *    one cached list read.
 * 4. The country is `ca` — a positive test, never `!== 'us'`. A supplied code
 *    short-circuits the lookup and steps 1 and 3 already passed, so the code always
 *    carries the geography (G99). No Nominatim service and no code, a failed
 *    lookup, `us` or any other code: no section.
 * 5. The observation and the forecast for that community, concurrently, each
 *    classified at read time against `Date.now()`; a rejected part is `failed`.
 *
 * **The wait.** Steps 3-6 run under `runBoundedSection` with `AQHI_SECTION_WAIT_MS`, started after the steps before
 * them. The helper holds the timer, the clock test (G293) and the rule that one line at most explains a
 * missing section; its header states them. A late answer is still cached for the next call.
 *
 * **Logs.** The service logs and marks each request failure (`loggedFailure.ts`);
 * this module warns only for a failure nobody logged, with class and code only.
 * No coordinate, community name, `location_id` or URL in any log line.
 */

import type { EcccAqhiService } from '../services/ecccAqhi.js';
import type { NominatimService } from '../services/nominatim.js';
import {
  AQHI_SECTION_WAIT_MS,
  aqhiSectionHasContent,
  formatAqhiSection,
  nearestAqhiCommunity,
  parseAqhiObservation,
  parseAqhiPeriodForecast,
  type AqhiCommunity,
  type AqhiForecastPart,
  type AqhiObservationPart,
} from '../utils/ecccAqhi.js';
import { runBoundedSection, type WaitState } from '../utils/boundedSection.js';
import { isInCanadaGaugeBox } from '../utils/geography.js';
import { isKnownOtherCountry, resolveCountryCode } from '../utils/locationResolver.js';
import { logger, describeErrorForLogging } from '../utils/logger.js';
import { wasLogged } from '../utils/loggedFailure.js';
import { guessTimezoneFromCoords } from '../utils/timezone.js';
import { resolveUnitPreferences } from '../utils/unitPreferences.js';

type OmitReason = 'list' | 'parts' | 'section';

/**
 * A failed part's cause: the rejection, or `undefined` when the body arrived
 * and the classifier refused it (nobody logged that).
 */
interface PartFailure {
  error: unknown;
}

function warnOmitted(reason: OmitReason, error: unknown): void {
  const described = describeErrorForLogging(error);
  logger.warn('AQHI section omitted', {
    service: 'EcccAqhi',
    reason,
    errorClass: error === undefined ? 'unusable' : described.name,
    ...(described.code !== undefined ? { code: described.code } : {}),
  });
}

function classifyObservation(
  settled: PromiseSettledResult<unknown>,
  id: string,
  now: number,
  failures: PartFailure[]
): AqhiObservationPart {
  if (settled.status === 'rejected') {
    failures.push({ error: settled.reason });
    return { state: 'failed' };
  }
  const part = parseAqhiObservation(settled.value, id, now);
  if (part.state === 'failed') failures.push({ error: undefined });
  return part;
}

function classifyForecast(
  settled: PromiseSettledResult<unknown>,
  id: string,
  now: number,
  failures: PartFailure[]
): AqhiForecastPart {
  if (settled.status === 'rejected') {
    failures.push({ error: settled.reason });
    return { state: 'failed' };
  }
  const part = parseAqhiPeriodForecast(settled.value, id, now);
  if (part.state === 'failed') failures.push({ error: undefined });
  return part;
}

async function aqhiSectionWork(
  service: EcccAqhiService,
  nominatimService: NominatimService | undefined,
  latitude: number,
  longitude: number,
  resolvedCountryCode: string | undefined,
  state: WaitState
): Promise<string> {
  // 3. The nearest community within 25 km. None: no country lookup.
  let stations: AqhiCommunity[];
  try {
    ({ stations } = await service.getStations());
  } catch (error) {
    return state.omit(() => {
      if (!wasLogged(error)) warnOmitted('list', error);
    });
  }
  const nearest = nearestAqhiCommunity(stations, latitude, longitude);
  if (nearest === null) return '';

  // 4. Country is `ca`, a positive test. The resolver warns on a failed lookup itself.
  const { countryCode } = await resolveCountryCode(resolvedCountryCode, latitude, longitude, nominatimService);
  if (countryCode?.toLowerCase() !== 'ca') return '';

  // 5. Both parts concurrently, classified at read time.
  const id = nearest.community.id;
  const [observationResult, forecastResult] = await Promise.allSettled([
    service.getLatestObservation(id),
    service.getLatestPeriodForecast(id),
  ]);
  const now = Date.now();
  const failures: PartFailure[] = [];
  const observation = classifyObservation(observationResult, id, now, failures);
  const forecast = classifyForecast(forecastResult, id, now, failures);

  if (!aqhiSectionHasContent({ observation, forecast })) {
    return state.omit(() => {
      const unlogged = failures.find(failure => !wasLogged(failure.error));
      if (unlogged !== undefined) {
        warnOmitted('parts', unlogged.error);
      } else {
        logger.info('AQHI section omitted: no current content', {
          service: 'EcccAqhi',
          observation: observation.state,
          forecast: forecast.state,
        });
      }
    });
  }

  // 6. Render: the point's zone (S7) and the env-default units (S8; the tool has no unit parameters).
  return formatAqhiSection(
    { community: nearest.community, distanceKm: nearest.distanceKm, observation, forecast },
    resolveUnitPreferences(undefined),
    guessTimezoneFromCoords(latitude, longitude)
  );
}

/**
 * The AQHI section for a point, without a leading or trailing newline, or `''`
 * when there is none, anything fails or the wait expires. Never rejects.
 *
 * @param resolvedCountryCode The place's country code when the resolver already
 *   knows it (saved or geocoded location), in any casing.
 */
export async function buildAqhiSection(
  service: EcccAqhiService,
  nominatimService: NominatimService | undefined,
  latitude: number,
  longitude: number,
  resolvedCountryCode: string | undefined
): Promise<string> {
  // 1. Box pre-gate: routing only, never a rendered claim (G53). Before the timer.
  if (!isInCanadaGaugeBox(latitude, longitude)) return '';
  // 2. A known country that is not Canada sends nothing.
  if (isKnownOtherCountry(resolvedCountryCode, 'ca')) return '';

  return runBoundedSection(
    AQHI_SECTION_WAIT_MS,
    (state) => aqhiSectionWork(service, nominatimService, latitude, longitude, resolvedCountryCode, state),
    (error) => {
      if (!wasLogged(error)) warnOmitted('section', error);
    },
    () => logger.info('AQHI section omitted: wait expired', { service: 'EcccAqhi' })
  );
}
