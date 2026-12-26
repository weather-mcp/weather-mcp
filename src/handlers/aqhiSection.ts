/**
 * The `## Air Quality Health Index (Canada)` section of `get_air_quality`:
 * routing, the two per-community parts and the bounded wait.
 *
 * **Garnish, and its failure posture lives here and nowhere else.**
 * `fetchAqhiSection` never rejects, `aqhiSectionText` never throws, and both
 * have an answer for "no section" (`null`, `''`). A section
 * renders only when the observation or the forecast holds content (`value` or
 * `stale`); its absence asserts nothing, so no schema, description or doc may
 * say the tool "checks" Canadian air quality. No retry.
 *
 * **Two steps, because the text has a clock** (G385). `fetchAqhiSection` starts
 * beside the main request and ends with the classified parts. `aqhiSectionText`
 * runs after the handler's last wait, with the handler's own clock: a text made
 * earlier could miss that the local day turned while another request ran.
 * `buildAqhiSection` is the two in a row.
 *
 * **Routing, in this order** (Pattern 8; each step ends with no section when it fails):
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
 * **The wait.** Steps 3-5 run under `runBoundedSection` with `AQHI_SECTION_WAIT_MS`, started after the steps before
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
  type AqhiSectionInput,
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
): Promise<AqhiSectionInput | null> {
  // 3. The nearest community within 25 km. None: no country lookup.
  let stations: AqhiCommunity[];
  try {
    ({ stations } = await service.getStations());
  } catch (error) {
    state.omit(() => {
      if (!wasLogged(error)) warnOmitted('list', error);
    });
    return null;
  }
  const nearest = nearestAqhiCommunity(stations, latitude, longitude);
  if (nearest === null) return null;

  // 4. Country is `ca`, a positive test. The resolver warns on a failed lookup itself.
  const { countryCode } = await resolveCountryCode(resolvedCountryCode, latitude, longitude, nominatimService);
  if (countryCode?.toLowerCase() !== 'ca') return null;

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
    state.omit(() => {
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
    return null;
  }
  return { community: nearest.community, distanceKm: nearest.distanceKm, observation, forecast };
}

/**
 * The classified parts for a point, or `null` when there is no section, anything
 * fails or the wait expires. Never rejects.
 *
 * @param resolvedCountryCode The place's country code when the resolver already
 *   knows it (saved or geocoded location), in any casing.
 */
export async function fetchAqhiSection(
  service: EcccAqhiService,
  nominatimService: NominatimService | undefined,
  latitude: number,
  longitude: number,
  resolvedCountryCode: string | undefined
): Promise<AqhiSectionInput | null> {
  // 1. Box pre-gate: routing only, never a rendered claim (G53). Before the timer.
  if (!isInCanadaGaugeBox(latitude, longitude)) return null;
  // 2. A known country that is not Canada sends nothing.
  if (isKnownOtherCountry(resolvedCountryCode, 'ca')) return null;

  let parts: AqhiSectionInput | null = null;
  // The helper races texts, so parts in hand are a word that is never shown.
  const outcome = await runBoundedSection(
    AQHI_SECTION_WAIT_MS,
    async (state) => {
      parts = await aqhiSectionWork(service, nominatimService, latitude, longitude, resolvedCountryCode, state);
      return parts === null ? '' : 'in hand';
    },
    (error) => {
      if (!wasLogged(error)) warnOmitted('section', error);
    },
    () => logger.info('AQHI section omitted: wait expired', { service: 'EcccAqhi' })
  );
  return outcome === '' ? null : parts;
}

/**
 * The section's text, without a leading or trailing newline, or `''` for none. Never throws. It stands in the
 * point's zone (S7) and the env-default units (S8; the tool has no unit parameters).
 *
 * @param nowMs The clock after the handler's last wait.
 */
export function aqhiSectionText(
  parts: AqhiSectionInput | null,
  latitude: number,
  longitude: number,
  nowMs: number
): string {
  if (parts === null) return '';
  try {
    return formatAqhiSection(
      parts,
      resolveUnitPreferences(undefined),
      guessTimezoneFromCoords(latitude, longitude),
      nowMs
    );
  } catch (error) {
    if (!wasLogged(error)) warnOmitted('section', error);
    return '';
  }
}

/** Both steps in a row, for a caller that waits for nothing else. Never rejects; `''` for no section. */
export async function buildAqhiSection(
  service: EcccAqhiService,
  nominatimService: NominatimService | undefined,
  latitude: number,
  longitude: number,
  resolvedCountryCode: string | undefined
): Promise<string> {
  const parts = await fetchAqhiSection(service, nominatimService, latitude, longitude, resolvedCountryCode);
  return aqhiSectionText(parts, latitude, longitude, Date.now());
}
