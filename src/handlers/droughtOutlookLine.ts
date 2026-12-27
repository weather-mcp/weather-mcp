/**
 * NOAA's drought outlook at the point, one line below the US Drought Monitor's county line in
 * `get_current_conditions`' fire-weather section (`include_fire_weather`), on the NOAA, Open-Meteo and
 * METAR paths. The text, the date rules and the limits are in `src/utils/cpcDroughtOutlook.ts`.
 *
 * **Garnish, and its failure posture lives here and nowhere else.** `resolveDroughtOutlookLine` never
 * rejects. No drought word on either map, no county, a failure of everything or the end of the wait
 * gives `''`; a map that fails beside a drought word on the other one is "not available here". No retry.
 * The line's absence asserts nothing, so no schema, description or doc may say that the tool checks for
 * drought.
 *
 * **The county comes first.** Being in a US county is the positive test for the place: `null` (Toronto)
 * and a failure end the line before any map is asked. The county line asks for the same county in the
 * same run, so the two share one request or the cache. That line also waits longer and always runs
 * beside this one, so it owns the warning about a failed county lookup, and nothing is written here. The
 * NWS-candidate box only filters requests, tested before the wait. A known non-US code can only exclude.
 *
 * **The wait is limited** to `DROUGHT_OUTLOOK_WAIT_MS`. A line finished after the limit is dropped, and the
 * maps stay in the cache for the next call.
 *
 * **The clock** is read once, after the map answers, and not after the handler's last wait (G385): every
 * limit of a map is a whole UTC day, and every place with a line is hours behind UTC. A map that runs out
 * while the answer is on its way is still valid at the place.
 *
 * Logs carry `{ service, stage, errorType }`: no coordinate, county code or URL.
 */

import type { DroughtOutlookSource } from '../services/cpcDroughtOutlook.js';
import type { UsdmService } from '../services/usdm.js';
import {
  DROUGHT_OUTLOOK_WAIT_MS,
  formatDroughtOutlookLine,
  isDroughtMapCurrent,
  type DroughtOutlookGap,
  type DroughtOutlookArea,
  type DroughtOutlookMap
} from '../utils/cpcDroughtOutlook.js';
import { runBoundedSection, type WaitState } from '../utils/boundedSection.js';
import { logger } from '../utils/logger.js';
import { wasLogged } from '../utils/loggedFailure.js';
import { isNwsOfficeCandidate } from '../utils/nwsJurisdiction.js';

const SERVICE = 'CpcDroughtOutlook';

function errorType(error: unknown): string {
  return error instanceof Error ? error.constructor.name : typeof error;
}

function warnUnlessLogged(message: string, error: unknown, stage: DroughtOutlookMap | 'line'): void {
  if (!wasLogged(error)) logger.warn(message, { service: SERVICE, stage, errorType: errorType(error) });
}

/** One warn for a map that failed and that nobody logged, or that is out of date. */
function explainMap(
  map: DroughtOutlookMap,
  result: PromiseSettledResult<DroughtOutlookGap | DroughtOutlookArea>,
  line: string,
  nowMs: number
): void {
  if (result.status === 'rejected') {
    warnUnlessLogged(line === '' ? 'Drought outlook line omitted' : 'Drought outlook line incomplete', result.reason, map);
  } else if (result.value.kind === 'area' && !isDroughtMapCurrent(result.value, map, nowMs)) {
    logger.warn('Drought outlook map is out of date', { service: SERVICE, stage: map, errorType: 'out-of-date' });
  }
}

async function outlookWork(
  outlook: DroughtOutlookSource,
  usdm: Pick<UsdmService, 'getCountyFips'>,
  latitude: number,
  longitude: number,
  state: WaitState
): Promise<string> {
  let fips: string | null;
  try {
    fips = await usdm.getCountyFips(latitude, longitude);
  } catch {
    // The county line has the warning.
    return '';
  }
  // Not in a US county, or too late to start a request.
  if (fips === null || state.isOver()) return '';

  const [monthly, seasonal] = await Promise.allSettled([
    outlook.getMonthly(latitude, longitude),
    outlook.getSeasonal(latitude, longitude)
  ]);
  const nowMs = Date.now();
  const line = formatDroughtOutlookLine(
    monthly.status === 'fulfilled' ? monthly.value : 'failed',
    seasonal.status === 'fulfilled' ? seasonal.value : 'failed',
    nowMs
  );
  // By the clock: the timer cannot run during the parse (G293).
  if (state.isOver()) return '';
  explainMap('monthly', monthly, line, nowMs);
  explainMap('seasonal', seasonal, line, nowMs);
  return line;
}

/**
 * The drought outlook line at a point, without a trailing newline, or `''` when there is none, everything
 * fails or the wait ends. Never rejects. Call it beside `resolveDroughtLine`, in the same synchronous run.
 *
 * @param countryCode The place's country code when the resolver knows it, in any casing.
 */
export async function resolveDroughtOutlookLine(
  outlook: DroughtOutlookSource,
  usdm: Pick<UsdmService, 'getCountyFips'>,
  latitude: number,
  longitude: number,
  countryCode?: string
): Promise<string> {
  // Pre-filter: no timer and no request for a point that cannot be in a US county.
  // It is outside the guarded work, and a stored code can be any JSON value (G261): the test reads only a string.
  if (!isNwsOfficeCandidate(latitude, longitude, countryCode)) return '';
  return runBoundedSection(
    DROUGHT_OUTLOOK_WAIT_MS,
    (state) => outlookWork(outlook, usdm, latitude, longitude, state),
    (error) => warnUnlessLogged('Drought outlook line omitted', error, 'line'),
    () => logger.info('Drought outlook line omitted: wait expired', { service: SERVICE })
  );
}
