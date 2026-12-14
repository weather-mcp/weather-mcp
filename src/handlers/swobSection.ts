/**
 * The `## Measured nearby (Environment Canada)` section of `get_current_conditions`: routing, the
 * one ECCC station request and the bounded wait.
 *
 * **Garnish, and its failure posture lives here and nowhere else.** `buildSwobSection` never
 * rejects and returns `''` for no section. Its absence asserts nothing, so no schema,
 * description or doc may say the tool "checks" Canadian stations. No retry.
 *
 * **Routing, in this order** (Pattern 8; each step ends with `''` when it fails):
 * 1. `isInCanadaGaugeBox`: a request filter only, never rendered (G53). Outside it: no timer, no
 *    request, no country lookup, no log.
 * 2. A supplied country code that is not `ca`, in any casing: `''`, also before the timer and with
 *    no request. An empty or missing code goes on.
 * 3. `getReadingsNear`. A synchronous throw is caught like a rejection.
 * 4. `selectSwobReading` against `Date.now()` read after the answer (a cached row carries no
 *    clock). Nothing to show: `''` and no country lookup.
 * 5. The country is `ca`: a positive test, never `!== 'us'`. A supplied code short-circuits the
 *    lookup and step 1 already passed, so the code always carries the geography (G99). The
 *    resolver logs a failed lookup itself (G244).
 * 6. `formatSwobSection` in the point's own time zone.
 *
 * **The wait.** Steps 3-6 race one ref'd timer of `SWOB_SECTION_WAIT_MS` armed after steps 1-2
 * (G114), cleared in a `finally`, its callback bound to the scheduling context (G201). On expiry:
 * one `info` and `''`. The work is not cancelled (a late answer is cached for the next call); its
 * rejection handler is attached before the race and its omission log is skipped once the wait has
 * expired, so a call writes one section line at most.
 *
 * **Logs.** The service logs and marks each request failure (`loggedFailure.ts`); this module
 * warns only for a failure nobody logged, with class and code only. No coordinate, station or URL
 * in any log line.
 */

import { AsyncResource } from 'node:async_hooks';
import type { UnitPreferences } from '../config/units.js';
import type { EcccSwobService } from '../services/ecccSwob.js';
import type { NominatimService } from '../services/nominatim.js';
import { SWOB_SECTION_WAIT_MS, formatSwobSection, selectSwobReading } from '../utils/swobReadings.js';
import { isInCanadaGaugeBox } from '../utils/geography.js';
import { guessTimezoneFromCoords } from '../utils/timezone.js';
import { resolveCountryCode } from '../utils/locationResolver.js';
import { logger, describeErrorForLogging } from '../utils/logger.js';
import { wasLogged } from '../utils/loggedFailure.js';

/** The one reader the section uses; a test hands in a plain fake. */
export type SwobReadingsSource = Pick<EcccSwobService, 'getReadingsNear'>;

/** Shared between the race and the work: once true, the work writes no omission log. */
interface WaitState {
  expired: boolean;
}

function warnOmitted(state: WaitState, error: unknown): void {
  if (state.expired) return;
  const described = describeErrorForLogging(error);
  logger.warn('Canadian station section omitted', {
    service: 'EcccSwob',
    reason: 'section',
    errorClass: described.name,
    ...(described.code !== undefined ? { code: described.code } : {}),
  });
}

async function swobWork(
  service: SwobReadingsSource,
  nominatimService: NominatimService | undefined,
  latitude: number,
  longitude: number,
  resolvedCountryCode: string | undefined,
  prefs: UnitPreferences
): Promise<string> {
  // 3. The async frame turns a synchronous throw into a rejection.
  const rows = await service.getReadingsNear(latitude, longitude);

  // 4. Selection against the clock as it is now, after the answer. None: no country lookup.
  const reading = selectSwobReading(rows, latitude, longitude, Date.now());
  if (reading === null) return '';

  // 5. Country is `ca`, a positive test. The resolver warns on a failed lookup itself.
  const { countryCode } = await resolveCountryCode(resolvedCountryCode, latitude, longitude, nominatimService);
  if (countryCode?.toLowerCase() !== 'ca') return '';

  // 6. Render.
  return formatSwobSection(reading, prefs, guessTimezoneFromCoords(latitude, longitude));
}

/**
 * The Canadian station section for a point, without a leading or trailing newline, or `''` when
 * there is none, anything fails or the wait expires. Never rejects.
 *
 * @param resolvedCountryCode The place's country code when the resolver already knows it (saved
 *   or geocoded location), in any casing.
 */
export async function buildSwobSection(
  service: SwobReadingsSource,
  nominatimService: NominatimService | undefined,
  latitude: number,
  longitude: number,
  resolvedCountryCode: string | undefined,
  prefs: UnitPreferences
): Promise<string> {
  // 1. Box pre-gate: routing only, never a rendered claim (G53). Before the timer.
  if (!isInCanadaGaugeBox(latitude, longitude)) return '';
  // 2. A known country that is not Canada sends nothing. An empty code is no code, and so is
  // anything that is not a string: this step is outside the catch below, so it must not throw.
  if (typeof resolvedCountryCode === 'string' && resolvedCountryCode !== '' && resolvedCountryCode.toLowerCase() !== 'ca') {
    return '';
  }

  const state: WaitState = { expired: false };
  const EXPIRED = Symbol('expired');
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Ref'd on purpose (G114): it is the bound on this section, and it is cleared below.
  const expiry = new Promise<typeof EXPIRED>((resolve) => {
    timer = setTimeout(AsyncResource.bind(() => resolve(EXPIRED)), SWOB_SECTION_WAIT_MS);
  });

  // The rejection handler is attached before the race, so a late failure is never unhandled.
  const work = swobWork(service, nominatimService, latitude, longitude, resolvedCountryCode, prefs).catch(
    (error: unknown) => {
      if (!wasLogged(error)) warnOmitted(state, error);
      return '';
    }
  );

  try {
    const result = await Promise.race([work, expiry]);
    if (result === EXPIRED) {
      state.expired = true;
      logger.info('Canadian station section omitted: wait expired', { service: 'EcccSwob' });
      return '';
    }
    return result;
  } finally {
    clearTimeout(timer);
  }
}
