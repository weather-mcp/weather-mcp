/**
 * The US Drought Monitor county line in `get_current_conditions`' fire-weather
 * section (`include_fire_weather`), on the NOAA, Open-Meteo and METAR paths.
 *
 * **Garnish, and its failure posture lives here and nowhere else.** The line
 * depends only on the place, so the handler starts it once, before the source
 * arms, and every path awaits the same promise at its append site.
 * `resolveDroughtLine` never rejects: any failure of either request, a refused
 * body, a stale map or the row cap gives `''`. The service warns and marks a
 * request failure (`loggedFailure.ts`); this module warns only for a failure
 * nobody logged. No retry. The line's absence asserts nothing, so no schema,
 * description or doc may say the tool "checks for drought".
 *
 * **The wait is limited** to `DROUGHT_LINE_WAIT_MS` (`runBoundedSection`), so a
 * dead server does not hold the answer. This module writes at most one line that
 * explains a missing line: its own warn inside the wait, or the expired `info`
 * after it. The work is not stopped, so a late answer is still cached for the
 * next call.
 *
 * The coverage claim rests on two signals: the Census county answer (the point
 * is inside a real US county) and USDM's own row for that county. The
 * NWS-candidate box is only a request filter, tested before the wait: it keeps a coordinate that
 * cannot be in a US county from being sent to a US server, and backs no
 * rendered claim. A known non-US country code can only exclude.
 *
 * Logs carry `{ service, stage, errorType }`: no coordinate, FIPS, county,
 * state or URL.
 */

import type { UsdmService } from '../services/usdm.js';
import { isNwsOfficeCandidate } from '../utils/nwsJurisdiction.js';
import { DROUGHT_LINE_WAIT_MS, summarizeDrought, formatDroughtLine } from '../utils/droughtMonitor.js';
import { logger } from '../utils/logger.js';
import { wasLogged } from '../utils/loggedFailure.js';
import { runBoundedSection, type WaitState } from '../utils/boundedSection.js';

type DroughtStage = 'county' | 'statistics' | 'parse';

function errorType(error: unknown): string {
  return error instanceof Error ? error.constructor.name : typeof error;
}

/**
 * The line's text, or `''`. A failure goes up to `runBoundedSection`; `progress`
 * belongs to one call and tells its failure line how far the work came.
 */
async function droughtWork(
  usdm: UsdmService,
  latitude: number,
  longitude: number,
  nowMs: number,
  progress: { stage: DroughtStage },
  state: WaitState
): Promise<string> {
  const fips = await usdm.getCountyFips(latitude, longitude);
  if (fips === null) {
    // Not in a US county (Toronto): the not-covered answer, not a failure.
    return '';
  }
  progress.stage = 'statistics';
  const rows = await usdm.getCountyRows(fips, nowMs);
  progress.stage = 'parse';
  const summary = summarizeDrought(rows, nowMs);
  if (summary === null) {
    // A county USDM does not publish: not a failure.
    return '';
  }
  if (summary === 'stale') {
    return state.omit(() =>
      logger.warn('US Drought Monitor map is stale; omitting the drought line', {
        service: 'USDM',
        stage: 'stale',
        errorType: 'stale',
      })
    );
  }
  return formatDroughtLine(summary);
}

/** One warn for a failure, unless the service already logged it. */
function warnUnlessLogged(error: unknown, stage: DroughtStage): void {
  if (!wasLogged(error)) {
    logger.warn('US Drought Monitor lookup failed; omitting the drought line', {
      service: stage === 'county' ? 'Census' : 'USDM',
      stage,
      errorType: errorType(error),
      securityEvent: true,
    });
  }
}

/**
 * The drought line for the county at a point, without a trailing newline, or
 * `''` when there is none, anything fails or the wait ends. Never rejects.
 *
 * @param countryCode The place's country code when the resolver knows it, in
 *   any casing. A code can only exclude.
 * @param nowMs The clock the request window and the staleness test read.
 */
export async function resolveDroughtLine(
  usdm: UsdmService,
  latitude: number,
  longitude: number,
  countryCode?: string,
  nowMs: number = Date.now()
): Promise<string> {
  // Pre-filter: no timer and no request for a point that cannot be in a US county.
  // A stored code can be any JSON value (G261), and this test is outside the guarded work.
  const code = typeof countryCode === 'string' ? countryCode : undefined;
  if (!isNwsOfficeCandidate(latitude, longitude, code)) {
    return '';
  }
  const progress: { stage: DroughtStage } = { stage: 'county' };
  return runBoundedSection(
    DROUGHT_LINE_WAIT_MS,
    (state) => droughtWork(usdm, latitude, longitude, nowMs, progress, state),
    (error) => warnUnlessLogged(error, progress.stage),
    () => logger.info('US Drought Monitor line omitted: wait expired', { service: 'USDM' })
  );
}
