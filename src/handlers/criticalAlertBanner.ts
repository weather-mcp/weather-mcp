/**
 * The one place that fetches for the life-threatening alert banner.
 *
 * `get_forecast`, `get_current_conditions` and `get_weather_summary` all call
 * `resolveCriticalAlertBanner` rather than each doing their own fetch-gate-format
 * sequence, so the **failure posture exists once**. Three copies of a safety
 * failure posture is how one copy drifts, and the copy that drifts is the one
 * that renders a fabricated all-clear.
 *
 * The posture itself is D1 of the design plan: **silent omit**, one log line
 * per failure (this module's warn, or the NOAA client's own when it already
 * logged that failure), and no retries — the fetch passes `maxRetries: 0`, so NOAA's
 * 429/5xx ladder never runs here. That is only safe because the banner is a
 * positive assertion — its absence claims nothing. `get_alerts` still serves
 * the same data under full contract rules, where a failure propagates. Nothing
 * in a tool description, schema or doc may ever say these three tools "check
 * for alerts", or absence silently becomes an implied all-clear.
 *
 * NWS also sends messages that are not real (`status` Test, Exercise, System or
 * Draft). A test never sets off the banner. When a test would have, and no real
 * alert does, a quiet notice in the same place says that it is a test.
 *
 * `get_weather_summary` looks twice (`secondLookBanner`): its alerts section reads the same list with
 * retries, so it can hold a warning that the one try here did not get.
 *
 * The gate, the selection and the copy all live in `src/utils/criticalAlert.ts`,
 * which is pure and zero-I/O. This module is the glue between that and the
 * service, and holds no display logic of its own.
 */

import { defaultUnitPreferences, type TimeFormat } from '../config/units.js';
import { NOAAService } from '../services/noaa.js';
import { isInUS, isInNwsTerritory } from '../utils/geography.js';
import { logger } from '../utils/logger.js';
import { wasLogged } from '../utils/loggedFailure.js';
import type { ResolvedLocation } from '../utils/locationResolver.js';
import { NWS_CODE_ALONE, NWS_CODE_PLUS_BOX } from '../utils/nwsJurisdiction.js';
import { nwsTestStatus } from '../utils/nwsTestStatus.js';
import {
  formatCriticalAlertBanner,
  formatNwsTestNotice,
  isCriticalAlertBanner,
  isOverAlert,
  selectCriticalAlert,
  type CriticalAlertCandidate,
} from '../utils/criticalAlert.js';

/**
 * The HTTP status an error carries, or `undefined`.
 *
 * Reads the two shapes this path can see — an `ApiError` subclass's
 * `statusCode`, and an axios error's `response.status` — and nothing else. A
 * bare number is the whole of what is logged: no message, no config, no URL.
 */
function httpStatusOf(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) {
    return undefined;
  }
  const record = error as { statusCode?: unknown; response?: { status?: unknown } };
  if (typeof record.statusCode === 'number') {
    return record.statusCode;
  }
  if (typeof record.response?.status === 'number') {
    return record.response.status;
  }
  return undefined;
}

/**
 * The banner for this point, or `''` — which is every path but one.
 *
 * In order:
 *
 * 1. **NWS-jurisdiction pre-filter.** `country_code` when the resolution path
 *    knew one, geography otherwise — `isInUS` **or** `isInNwsTerritory`, the
 *    latter covering the four territories `isInUS` deliberately leaves out
 *    (Guam, the southern Marianas, the USVI, American Samoa). `isInUS` is not
 *    widened to absorb them because it backs a *rendered* NWPS coverage claim in
 *    `get_river_conditions`, where Puerto Rico is gauged and Guam is not
 *    (GOTCHAS G53). The code path is the two sets in `src/utils/nwsJurisdiction.ts`, and there are two of
 *    them because a code settles `us` and `pr` on its own while the four
 *    territory codes must also satisfy `isInNwsTerritory` — `MP` names a
 *    territory NWS serves only the southern half of. NOAA is the only upstream
 *    in v1 (D2), so a point outside NWS jurisdiction returns without making any
 *    request at all.
 * 2. **One fetch, no retries.** The fetch passes `maxRetries: 0`, opting out
 *    of NOAA's 429/5xx retry ladder. `getAlerts` caches on its own point-keyed
 *    alerts entry with the five-minute alerts TTL (`src/services/noaa.ts`), so a
 *    banner fetch and a real `get_alerts` call within five minutes share one
 *    request. This module deliberately builds no key and declares no TTL of its
 *    own — that is what keeps risk floor F5 untripped, and the acceptance check
 *    for it is a grep of this file for either construct.
 * 3. **Any failure is silent.** One log line and `''`: this module's warn, or
 *    none here when the NOAA client already logged and marked the failure
 *    (`loggedFailure.ts`). Never a
 *    "could not check alerts" note: repeated benign warnings during an upstream
 *    outage train readers to ignore the banner slot, which is worse than
 *    nothing at all.
 * 4. **Real alerts first, then tests.** The first real alert that passes the gate
 *    gives the banner, wherever a test stands in the list, and its count holds
 *    real alerts only. If none passes but a message marked as a test does, the
 *    test notice is returned in its place. A message whose status is absent or
 *    cannot be read counts as real (`nwsTestStatus.ts`).
 * 5. **All-or-nothing.** With neither, this emits nothing — no header, no rule,
 *    no "no critical alerts" line.
 *
 * **G53 is not tripped by the pre-filter.** These are bounding boxes, but
 * nothing about any box is rendered: a false negative omits a
 * positive-assertion-only element and claims nothing.
 *
 * **A false positive is not free.** A point the CONUS or Hawaii box admits but
 * NWS does not serve — Toronto `43.65, -79.38`; Midway `28.21, -177.38`, which
 * sits inside the Hawaii box — draws HTTP 400 `Parameter "point" is invalid:
 * out of bounds`, not a 200-empty collection. A pre-filter false positive can
 * still cost a request. When NWS returns the recognized out-of-bounds alerts
 * response, the NOAA client logs the refusal at INFO, marks it, and caches the
 * verdict if caching is enabled. The banner adds no warning on a fresh or
 * cached refusal. That request is still the reason `isInNwsTerritory`'s boxes
 * are drawn tightly to the islands rather than generously — unlike
 * `isInGreatBritain`, whose false positive is one cheap Nominatim call.
 * `get_weather_summary` avoids the request when its country pre-check names a
 * non-NWS country inside the head start; `get_forecast` and
 * `get_current_conditions` on coordinate input still pay it.
 *
 * @param noaaService The NOAA client; its `getAlerts` is the only method called
 * @param resolved The already-resolved location, carrying `country_code` when known
 * @param timezone IANA zone the banner's expiry is rendered in
 * @param timeFormat The clock of the call (12-hour or 24-hour); the server's own when the caller names none
 * @returns The formatted banner, the test notice, or `''`
 */
export async function resolveCriticalAlertBanner(
  noaaService: Pick<NOAAService, 'getAlerts'>,
  resolved: ResolvedLocation,
  timezone?: string,
  timeFormat: TimeFormat = defaultUnitPreferences.timeFormat
): Promise<string> {
  const { latitude, longitude } = resolved;

  // country_code first, geography second. A saved or geocoded location already
  // knows its country, so the common case costs no geography at all. Casing
  // follows the upstream source (saved locations store "US", geocoders vary),
  // hence the case-insensitive compare.
  //
  // The conjunction on the territory arm is not decoration: a code from
  // NWS_CODE_PLUS_BOX must also satisfy the box, because `MP` names a territory
  // NWS serves only the southern half of. See the two sets' comments in `src/utils/nwsJurisdiction.ts`.
  const countryCode =
    typeof resolved.country_code === 'string' && resolved.country_code.length > 0
      ? resolved.country_code.toLowerCase()
      : undefined;

  const isNwsServed =
    countryCode !== undefined
      ? NWS_CODE_ALONE.has(countryCode) ||
        (NWS_CODE_PLUS_BOX.has(countryCode) && isInNwsTerritory(latitude, longitude))
      : isInUS(latitude, longitude) || isInNwsTerritory(latitude, longitude);

  if (!isNwsServed) {
    return '';
  }

  try {
    const alerts = await noaaService.getAlerts(latitude, longitude, true, 0);

    const features = Array.isArray(alerts?.features) ? alerts.features : [];
    if (features.length === 0) {
      return '';
    }

    // `properties` is required on the documented shape but a third-party
    // response may omit it, so the map tolerates a feature without one rather
    // than throwing inside a garnish path.
    // A list that is kept for some minutes can hold an alert that has ended since.
    const nowMs = Date.now();
    const candidates: CriticalAlertCandidate[] = features
      .map((feature) => (feature?.properties ?? {}) as CriticalAlertCandidate)
      .filter((candidate) => !isOverAlert(candidate, nowMs));

    const real = candidates.filter((candidate) => nwsTestStatus(candidate) === undefined);
    const critical = selectCriticalAlert(real);
    if (critical) {
      return formatCriticalAlertBanner(critical, real.length, timezone, timeFormat);
    }

    const test = selectCriticalAlert(
      candidates.filter((candidate) => nwsTestStatus(candidate) !== undefined)
    );
    const status = nwsTestStatus(test);
    return test && status ? formatNwsTestNotice(test, status, real.length) : '';
  } catch (error) {
    // Exactly one line per failure: this warn when the NOAA client did not log
    // the failure, otherwise the client's own (it marked the error). The warn
    // carries no URL and no raw axios error. The banner is
    // garnish (D1): this must add no latency and must never rethrow, because
    // the forecast the caller actually asked for still has to render.
    //
    // The impl plan's contract is "no URL and no raw axios error", and
    // `error.message` was carrying exactly that — "Request failed with status
    // code 503" is the axios message, and an axios message is one upstream
    // change away from carrying the request URL with it. What is logged is
    // therefore the error's *type* and its status, the shape this project
    // already uses for key-bearing services, which is what a reader of these
    // logs actually needs to tell a 404 from an outage.
    if (!wasLogged(error)) {
      logger.warn('Critical-alert banner lookup failed; omitting the banner', {
        service: 'NOAA',
        securityEvent: true,
        errorType: error instanceof Error ? error.constructor.name : 'Unknown',
        status: httpStatusOf(error),
      });
    }
    return '';
  }
}

/**
 * The banner after a second look at a list of alerts that another part of the same answer has loaded.
 * It makes no request.
 *
 * A banner that is there already stays, whatever the list says. Otherwise the list gives the text, by
 * the same place test and the same rules as the first look, and a test notice of the first look stays
 * when the list gives nothing. The posture is the one above: nothing is said when there is nothing.
 *
 * @param first What the first look gave: the banner, the test notice, or `''`
 * @param alerts The list, as `getAlerts` returned it
 * @param resolved The same place as in the first look
 * @param timezone IANA zone the banner's expiry is rendered in
 * @param timeFormat As in the first look
 */
export async function secondLookBanner(
  first: string,
  alerts: Awaited<ReturnType<NOAAService['getAlerts']>>,
  resolved: ResolvedLocation,
  timezone: string | undefined,
  timeFormat: TimeFormat
): Promise<string> {
  if (isCriticalAlertBanner(first)) {
    return first;
  }
  const second = await resolveCriticalAlertBanner({ getAlerts: async () => alerts }, resolved, timezone, timeFormat);
  return second === '' ? first : second;
}

/**
 * The banner a failed weather request is carrying, if any.
 *
 * A `Symbol.for` key rather than a named property: it cannot collide with any
 * field on an `ApiError` subclass, it does not appear in `JSON.stringify`, and
 * it survives being rethrown unchanged through the handlers' existing
 * fallback `catch` blocks.
 */
const CRITICAL_ALERT_BANNER = Symbol.for('weather-mcp.critical-alert-banner');

/**
 * Carry an already-resolved banner on an error about to be thrown.
 *
 * `get_forecast` and `get_current_conditions` resolve the banner concurrently
 * with the weather body. When the body fails, the warning is the half the
 * caller most needs, so it travels with the error to the one place that renders
 * errors (`src/server/weatherServer.ts`) instead of being dropped. This keeps error formatting
 * and error logging at that single site rather than duplicating either here.
 *
 * `get_forecast` and `get_alerts` (`handleNationalCapBesideGoogle`) also carry safety lines that are no
 * banner this way: what an answer in place of the error would have said.
 *
 * An empty banner attaches nothing at all, so a failure with no critical alert
 * — every point outside NWS jurisdiction, and every point inside it with nothing
 * life-threatening active — is byte-identical to what it was before.
 *
 * @param error The error being thrown; returned unchanged for `throw` chaining
 * @param banner The resolved banner, or `''`
 * @returns The same error
 */
export function carryCriticalAlertBannerOnError(error: unknown, banner: string): unknown {
  if (banner && typeof error === 'object' && error !== null) {
    (error as Record<symbol, unknown>)[CRITICAL_ALERT_BANNER] = banner;
  }
  return error;
}

/**
 * The banner carried by an error, or `''`.
 *
 * Read once, by the dispatch's error path. Returning `''` for every error that
 * carries nothing is what keeps the existing error output unchanged.
 *
 * @param error The caught error
 * @returns The carried banner, or `''`
 */
export function criticalAlertBannerFromError(error: unknown): string {
  if (typeof error === 'object' && error !== null) {
    const banner = (error as Record<symbol, unknown>)[CRITICAL_ALERT_BANNER];
    if (typeof banner === 'string') {
      return banner;
    }
  }
  return '';
}
