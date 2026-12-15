/**
 * The `## Measured in Singapore (NEA)` section of `get_current_conditions`:
 * routing, the four national files and the bounded wait.
 *
 * **Garnish, and its failure posture lives here and nowhere else.**
 * `buildSingaporeSection` never rejects and returns `''` for no section. Its
 * absence asserts nothing, so no schema, description or doc may say the tool
 * "checks" Singapore stations. No retry.
 *
 * **Routing, in this order** (Pattern 8; each step ends with `''` when it fails):
 * 1. `isInSingaporeBox`: a request filter only, never rendered (G53). Outside
 *    it: no timer, no request, no country lookup, no log.
 * 2. A supplied country code that is not `sg` (the box also holds parts of Johor
 *    and the Riau Islands): the same, nothing is sent. An empty code is no code.
 * 3. The four files at once. Each is caught on its own, a synchronous throw
 *    included: a failed file gives no reading for its product.
 * 4. `selectNeaReading` per file against `Date.now()` read after the answers
 *    (a cached file never carries a clock). Nothing to show: no country lookup.
 * 5. The country is `sg`: a positive test, never `!== 'my'`. A supplied code
 *    short-circuits the lookup and step 1 already passed, so the code always
 *    carries the geography (G99). No Nominatim service and no code, a failed
 *    lookup or any other code: no section. The resolver logs a failed lookup
 *    itself (G244).
 * 6. `formatSingaporeSection`.
 *
 * **The wait.** Steps 3-6 race one ref'd timer of `NEA_SECTION_WAIT_MS` armed
 * after step 2 (G114), cleared in a `finally`, its callback bound to the
 * scheduling context (G201). On expiry: one `info` and `''`. The work is not
 * cancelled (a late file is cached for the next call); its rejection handler is
 * attached before the race and its omission log is skipped once the wait has
 * expired, so a call writes one section line at most.
 *
 * **Logs.** The service logs and marks each request failure (`loggedFailure.ts`);
 * this module warns only for a failure nobody logged, with class and code only.
 * No coordinate, station or URL in any log line.
 */

import { AsyncResource } from 'node:async_hooks';
import type { UnitPreferences } from '../config/units.js';
import type { NeaSingaporeService } from '../services/neaSingapore.js';
import type { NominatimService } from '../services/nominatim.js';
import {
  NEA_SECTION_WAIT_MS,
  formatSingaporeSection,
  isInSingaporeBox,
  selectNeaReading,
  type NeaFeed,
  type NeaProduct,
  type NeaReadings,
} from '../utils/singaporeReadings.js';
import { resolveCountryCode } from '../utils/locationResolver.js';
import { logger, describeErrorForLogging } from '../utils/logger.js';
import { wasLogged } from '../utils/loggedFailure.js';

/** The four readers the section uses; a test hands in a plain fake. */
export type SingaporeReadingsSource = Pick<
  NeaSingaporeService,
  'getWbgt' | 'getRainfall' | 'getTemperature' | 'getHumidity'
>;

/** Shared between the race and the work: once true, the work writes no omission log. */
interface WaitState {
  expired: boolean;
}

const PRODUCTS: readonly { product: NeaProduct; read: (service: SingaporeReadingsSource) => Promise<NeaFeed> }[] = [
  { product: 'wbgt', read: (service) => service.getWbgt() },
  { product: 'rainfall', read: (service) => service.getRainfall() },
  { product: 'temperature', read: (service) => service.getTemperature() },
  { product: 'humidity', read: (service) => service.getHumidity() },
];

function warnOmitted(state: WaitState, error: unknown): void {
  if (state.expired) return;
  const described = describeErrorForLogging(error);
  logger.warn('Singapore readings section omitted', {
    service: 'NEA',
    reason: 'section',
    errorClass: described.name,
    ...(described.code !== undefined ? { code: described.code } : {}),
  });
}

/** One file: the feed, or `null` after a failure (warned here only when nobody logged it). */
async function readFeed(
  read: (service: SingaporeReadingsSource) => Promise<NeaFeed>,
  service: SingaporeReadingsSource,
  state: WaitState
): Promise<NeaFeed | null> {
  try {
    // `read` may throw synchronously; the async frame turns that into a rejection.
    return await read(service);
  } catch (error) {
    if (!wasLogged(error)) warnOmitted(state, error);
    return null;
  }
}

async function singaporeWork(
  service: SingaporeReadingsSource,
  nominatimService: NominatimService | undefined,
  latitude: number,
  longitude: number,
  resolvedCountryCode: string | undefined,
  prefs: UnitPreferences,
  state: WaitState
): Promise<string> {
  // 2. All four start before any settles.
  const feeds = await Promise.all(PRODUCTS.map(({ read }) => readFeed(read, service, state)));

  // 3. Selection against the clock as it is now, after the answers. None: no country lookup.
  const nowMs = Date.now();
  const readings: NeaReadings = {};
  let any = false;
  PRODUCTS.forEach(({ product }, index) => {
    const feed = feeds[index];
    if (feed === null || feed === undefined) return;
    const reading = selectNeaReading(feed, latitude, longitude, nowMs);
    if (reading !== null) {
      readings[product] = reading;
      any = true;
    }
  });
  if (!any) return '';

  // 5. Country is `sg`, a positive test. The resolver warns on a failed lookup itself.
  const { countryCode } = await resolveCountryCode(resolvedCountryCode, latitude, longitude, nominatimService);
  if (countryCode?.toLowerCase() !== 'sg') return '';

  // 6. Render.
  return formatSingaporeSection(readings, prefs, nowMs) ?? '';
}

/**
 * The Singapore section for a point, without a leading or trailing newline, or
 * `''` when there is none, anything fails or the wait expires. Never rejects.
 *
 * @param resolvedCountryCode The place's country code when the resolver already
 *   knows it (saved or geocoded location), in any casing.
 */
export async function buildSingaporeSection(
  service: SingaporeReadingsSource,
  nominatimService: NominatimService | undefined,
  latitude: number,
  longitude: number,
  resolvedCountryCode: string | undefined,
  prefs: UnitPreferences
): Promise<string> {
  // 1. Box pre-gate: routing only, never a rendered claim (G53). Before the timer.
  if (!isInSingaporeBox(latitude, longitude)) return '';
  // 2. A known country that is not Singapore sends nothing. An empty code is no code, and so is
  // anything that is not a string: this step is outside the catch below, so it must not throw.
  if (typeof resolvedCountryCode === 'string' && resolvedCountryCode !== '' && resolvedCountryCode.toLowerCase() !== 'sg') {
    return '';
  }

  const state: WaitState = { expired: false };
  const EXPIRED = Symbol('expired');
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Ref'd on purpose (G114): it is the bound on this section, and it is cleared below.
  const expiry = new Promise<typeof EXPIRED>((resolve) => {
    timer = setTimeout(AsyncResource.bind(() => resolve(EXPIRED)), NEA_SECTION_WAIT_MS);
  });

  // The rejection handler is attached before the race, so a late failure is never unhandled.
  const work = singaporeWork(service, nominatimService, latitude, longitude, resolvedCountryCode, prefs, state).catch(
    (error: unknown) => {
      if (!wasLogged(error)) warnOmitted(state, error);
      return '';
    }
  );

  try {
    const result = await Promise.race([work, expiry]);
    if (result === EXPIRED) {
      state.expired = true;
      logger.info('Singapore readings section omitted: wait expired', { service: 'NEA' });
      return '';
    }
    return result;
  } finally {
    clearTimeout(timer);
  }
}
