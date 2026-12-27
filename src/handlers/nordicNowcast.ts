/**
 * The radar step of `get_forecast` with `granularity: "minutely"` in Norway, Sweden, Finland, Åland and Denmark:
 * who is asked, the country, the bounded wait and MET Norway's radar nowcast.
 *
 * **Contract, stated by the caller.** `resolveNordicNowcast` never rejects, but it hides nothing: each outcome is a
 * status, and the `minutely` arm of `forecastHandler.ts` turns `unavailable` and `failed` into a note above a model
 * answer, a text or an error. No status but `radar` carries a text, so none of them can read as dry. No retry.
 *
 * **Routing, in this order:**
 * 1. `isInNordicNowcastBox`: a filter only, never rendered (G53). Outside it: no timer, lookup, request or log.
 * 2. A supplied country code that is not one of the five, in any casing: `not-asked`, nothing sent. An empty,
 *    missing or non-string code is no code (G261).
 * 3. No code: the country lookup, for `COUNTRY_WAIT_MS` at most. The box also holds northern Germany, Poland and the
 *    Baltic states, so a positive test decides (G99). A failed or late lookup gives today's answer: `not-asked`.
 * 4. The request, then the choice of steps and the text with one clock read after the answer (G385).
 *
 * **Logs.** The country resolver logs a failed lookup itself (G244) and the service its own failures
 * (`loggedFailure.ts`); this module writes one info line for an ended wait and one warn for a failure nobody logged,
 * with class and code only.
 */

import type { UnitPreferences } from '../config/units.js';
import type { MetnoNowcastService } from '../services/metnoNowcast.js';
import type { NominatimService } from '../services/nominatim.js';
import { SectionWaitExpiredError, withinSectionWait } from '../utils/boundedSection.js';
import { resolveCountryCode } from '../utils/locationResolver.js';
import { logger, describeErrorForLogging } from '../utils/logger.js';
import { wasLogged } from '../utils/loggedFailure.js';
import {
  formatRadarNowcast,
  isInNordicNowcastBox,
  nordicNowcastZone,
  selectNowcastSteps
} from '../utils/metnoNowcast.js';

/** How long the country lookup may hold back the weather model's answer. */
const COUNTRY_WAIT_MS = 4_000;

/** What the radar step needs from the handler: the reader (a test hands in a plain fake) and the country lookup. */
export interface NordicNowcastDeps {
  service: Pick<MetnoNowcastService, 'getNowcast'>;
  nominatimService: NominatimService;
}

export type NordicNowcastOutcome =
  /** The radar answer, whole. */
  | { status: 'radar'; text: string }
  /** `not-asked`: the answer must be the one without this step. The others are what the radar product said. */
  | { status: 'not-asked' | 'no-coverage' | 'unavailable' | 'failed' };

/** The clock zone of the place's country when it is one of the five, else `undefined`. Never rejects. */
async function resolveNordicZone(
  nominatimService: NominatimService,
  latitude: number,
  longitude: number,
  suppliedCode: unknown
): Promise<string | undefined> {
  if (typeof suppliedCode === 'string' && suppliedCode !== '') return nordicNowcastZone(suppliedCode);

  const endsAtMs = performance.now() + COUNTRY_WAIT_MS;
  try {
    const { countryCode } = await withinSectionWait(COUNTRY_WAIT_MS, () =>
      resolveCountryCode(undefined, latitude, longitude, nominatimService)
    );
    // Synchronous work can pass the limit before the timer's callback runs (G293).
    if (performance.now() >= endsAtMs) throw new SectionWaitExpiredError();
    return nordicNowcastZone(countryCode);
  } catch (error) {
    if (error instanceof SectionWaitExpiredError) {
      logger.info('Radar nowcast not asked: country lookup wait expired', { service: 'MetNoNowcast' });
    } else {
      warnFailed(error);
    }
    return undefined;
  }
}

function warnFailed(error: unknown): void {
  const described = describeErrorForLogging(error);
  logger.warn('Radar nowcast step failed', {
    service: 'MetNoNowcast',
    errorClass: described.name,
    ...(described.code !== undefined ? { code: described.code } : {})
  });
}

/**
 * MET Norway's radar nowcast for a point, or why there is none. Never rejects.
 *
 * @param resolvedCountryCode The place's country code when the resolver already knows it (saved or geocoded
 *   location), in any casing.
 */
export async function resolveNordicNowcast(
  deps: NordicNowcastDeps,
  latitude: number,
  longitude: number,
  resolvedCountryCode: string | undefined,
  prefs: UnitPreferences
): Promise<NordicNowcastOutcome> {
  if (!isInNordicNowcastBox(latitude, longitude)) return { status: 'not-asked' };
  const zone = await resolveNordicZone(deps.nominatimService, latitude, longitude, resolvedCountryCode);
  if (zone === undefined) return { status: 'not-asked' };

  try {
    const nowcast = await deps.service.getNowcast(latitude, longitude);
    if (nowcast.status !== 'ok') return { status: nowcast.status };

    const steps = selectNowcastSteps(nowcast, Date.now());
    if (steps === null) {
      logger.warn('Radar nowcast not used: too old, too far ahead, or no rate left', { service: 'MetNoNowcast' });
      return { status: 'failed' };
    }
    return { status: 'radar', text: formatRadarNowcast(nowcast.updatedAtMs, steps, zone, prefs) };
  } catch (error) {
    if (!wasLogged(error)) warnFailed(error);
    return { status: 'failed' };
  }
}
