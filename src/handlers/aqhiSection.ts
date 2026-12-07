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
 * 2. The nearest AQHI community within 25 km over the whole cached list. None:
 *    no country lookup, so a northern-US point pays one cached list read.
 * 3. The country is `ca` — a positive test, never `!== 'us'`. A supplied code
 *    short-circuits the lookup and steps 1-2 already passed, so the code always
 *    carries the geography (G99). No Nominatim service and no code, a failed
 *    lookup, `us` or any other code: no section.
 * 4. The observation and the forecast for that community, concurrently, each
 *    classified at read time against `Date.now()`; a rejected part is `failed`.
 *
 * **The wait (S10).** Steps 1-4 race one ref'd timer of `AQHI_SECTION_WAIT_MS`
 * started before any of them (G114), cleared in a `finally`, its callback bound
 * to the scheduling context (G201). On expiry: one `info` and `''`. The work is
 * not cancelled (its results are cached for the next call); its rejection
 * handler is attached before the race, and its own omission logs are skipped
 * once the wait has expired, so a call writes one section line at most.
 *
 * **Logs.** The service logs and marks each request failure (`loggedFailure.ts`);
 * this module warns only for a failure nobody logged, with class and code only.
 * No coordinate, community name, `location_id` or URL in any log line.
 */

import { AsyncResource } from 'node:async_hooks';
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
import { isInCanadaGaugeBox } from '../utils/geography.js';
import { resolveCountryCode } from '../utils/locationResolver.js';
import { logger, describeErrorForLogging } from '../utils/logger.js';
import { wasLogged } from '../utils/loggedFailure.js';
import { guessTimezoneFromCoords } from '../utils/timezone.js';
import { resolveUnitPreferences } from '../utils/unitPreferences.js';

type OmitReason = 'list' | 'parts' | 'section';

/** Shared between the race and the work: once true, the work writes no omission log. */
interface WaitState {
  expired: boolean;
}

/**
 * A failed part's cause: the rejection, or `undefined` when the body arrived
 * and the classifier refused it (nobody logged that).
 */
interface PartFailure {
  error: unknown;
}

function warnOmitted(state: WaitState, reason: OmitReason, error: unknown): void {
  if (state.expired) return;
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
  // 1. Box pre-gate: routing only, never a rendered claim (G53).
  if (!isInCanadaGaugeBox(latitude, longitude)) return '';

  // 2. The nearest community within 25 km. None: no country lookup.
  let stations: AqhiCommunity[];
  try {
    ({ stations } = await service.getStations());
  } catch (error) {
    if (!wasLogged(error)) warnOmitted(state, 'list', error);
    return '';
  }
  const nearest = nearestAqhiCommunity(stations, latitude, longitude);
  if (nearest === null) return '';

  // 3. Country is `ca`, a positive test. The resolver warns on a failed lookup itself.
  const { countryCode } = await resolveCountryCode(resolvedCountryCode, latitude, longitude, nominatimService);
  if (countryCode?.toLowerCase() !== 'ca') return '';

  // 4. Both parts concurrently, classified at read time.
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
    const unlogged = failures.find(failure => !wasLogged(failure.error));
    if (unlogged !== undefined) {
      warnOmitted(state, 'parts', unlogged.error);
    } else if (!state.expired) {
      logger.info('AQHI section omitted: no current content', {
        service: 'EcccAqhi',
        observation: observation.state,
        forecast: forecast.state,
      });
    }
    return '';
  }

  // 5. Render: the point's zone (S7) and the env-default units (S8; the tool has no unit parameters).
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
  const state: WaitState = { expired: false };
  const EXPIRED = Symbol('expired');
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Ref'd on purpose (G114): it is the bound on this section, and it is cleared below.
  const expiry = new Promise<typeof EXPIRED>(resolve => {
    timer = setTimeout(AsyncResource.bind(() => resolve(EXPIRED)), AQHI_SECTION_WAIT_MS);
  });

  // The rejection handler is attached before the race, so a late failure is never unhandled.
  const work = aqhiSectionWork(service, nominatimService, latitude, longitude, resolvedCountryCode, state).catch(
    (error: unknown) => {
      if (!wasLogged(error)) warnOmitted(state, 'section', error);
      return '';
    }
  );

  try {
    const result = await Promise.race([work, expiry]);
    if (result === EXPIRED) {
      state.expired = true;
      logger.info('AQHI section omitted: wait expired', { service: 'EcccAqhi' });
      return '';
    }
    return result;
  } finally {
    clearTimeout(timer);
  }
}
