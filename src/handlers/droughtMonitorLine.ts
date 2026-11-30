/**
 * The US Drought Monitor county line in `get_current_conditions`' fire-weather
 * section (`include_fire_weather`), on the NOAA, Open-Meteo and METAR paths.
 *
 * **Garnish, and its failure posture lives here and nowhere else.** The line
 * depends only on the place, so the handler starts it once, before the source
 * arms, and every path awaits the same promise at its append site.
 * `resolveDroughtLine` never rejects: any failure of either request, a refused
 * body, a stale map or the row cap gives `''` and exactly one warn. The service
 * warns and marks a request failure (`loggedFailure.ts`); this module warns only
 * for a failure nobody logged. No retry. The line's absence asserts nothing, so
 * no schema, description or doc may say the tool "checks for drought".
 *
 * The coverage claim rests on two signals: the Census county answer (the point
 * is inside a real US county) and USDM's own row for that county. The
 * NWS-candidate box below is only a request filter: it keeps a coordinate that
 * cannot be in a US county from being sent to a US server, and backs no
 * rendered claim. A known non-US country code can only exclude.
 *
 * Logs carry `{ service, stage, errorType }`: no coordinate, FIPS, county,
 * state or URL.
 */

import type { UsdmService } from '../services/usdm.js';
import { isNwsOfficeCandidate } from '../utils/nwsJurisdiction.js';
import { summarizeDrought, formatDroughtLine } from '../utils/droughtMonitor.js';
import { logger } from '../utils/logger.js';
import { wasLogged } from '../utils/loggedFailure.js';

type DroughtStage = 'county' | 'statistics' | 'parse';

function errorType(error: unknown): string {
  return error instanceof Error ? error.constructor.name : typeof error;
}

/**
 * The drought line for the county at a point, without a trailing newline, or
 * `''` when there is none or anything fails. Never rejects.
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
  let stage: DroughtStage = 'county';
  try {
    // Pre-filter: no request for a point that cannot be in a US county.
    if (!isNwsOfficeCandidate(latitude, longitude, countryCode)) {
      return '';
    }
    const fips = await usdm.getCountyFips(latitude, longitude);
    if (fips === null) {
      // Not in a US county (Toronto): the not-covered answer, not a failure.
      return '';
    }
    stage = 'statistics';
    const rows = await usdm.getCountyRows(fips, nowMs);
    stage = 'parse';
    const summary = summarizeDrought(rows, nowMs);
    if (summary === null) {
      // A county USDM does not publish: not a failure.
      return '';
    }
    if (summary === 'stale') {
      logger.warn('US Drought Monitor map is stale; omitting the drought line', {
        service: 'USDM',
        stage: 'stale',
        errorType: 'stale',
      });
      return '';
    }
    return formatDroughtLine(summary);
  } catch (error) {
    if (!wasLogged(error)) {
      logger.warn('US Drought Monitor lookup failed; omitting the drought line', {
        service: stage === 'county' ? 'Census' : 'USDM',
        stage,
        errorType: errorType(error),
        securityEvent: true,
      });
    }
    return '';
  }
}
