/**
 * The modelled-water section of `get_marine_conditions`: sea surface temperature and the modelled
 * high and low tide windows from Open-Meteo Marine (`.devdocs/plan-marine-modelled-tide-sst.md`
 * §1, §2, §5, §6; impl plan GD6-GD8).
 *
 * Garnish:
 * - `fetchModelledWaterData` never rejects. A failure resolves to `{ kind: 'failed' }`, so a
 *   handler that abandons the promise (the report threw) leaves no unhandled rejection. One
 *   request, no retry (the service passes a retry count of 0).
 * - The section waits at most 12 s for that request. An expired wait is a failure like any other. The
 *   request goes on, and a late answer is still cached for the next call.
 * - Any failure renders no section and logs one warn with the error class and code only, skipped
 *   when the service already logged that failure (`loggedFailure.ts`). No coordinate, URL or
 *   message is logged.
 * - A trimmed series is never used (G8): one `securityEvent` warn, and the SST part only.
 * - Official predictions win (§5): when the observed section lists CO-OPS predictions, the
 *   modelled tide list is omitted. The window test is `tidePredictionsInWindow`, the same one
 *   the observed tide part renders from, judged at the observed data's own `nowMs`.
 * - The render needs the handler's timezone, so it runs after the report exists
 *   (`appendModelledSection`).
 */

import type { TemperatureUnit } from '../config/units.js';
import type { OpenMeteoService } from '../services/openmeteo.js';
import { DataNotFoundError } from '../errors/ApiError.js';
import { withinSectionWait } from '../utils/boundedSection.js';
import { logger } from '../utils/logger.js';
import { wasLogged } from '../utils/loggedFailure.js';
import {
  SEA_LEVEL_MAX_SAMPLES,
  formatModelledSection,
  parseSeaLevelResponse,
  type ParsedSeaLevel,
} from '../utils/modelledTide.js';
import { tidePredictionsInWindow } from '../utils/tides.js';
import type { ObservedWaterData } from './observedWaterSection.js';

/** The Open-Meteo method the section calls. */
export type ModelledWaterSource = Pick<OpenMeteoService, 'getSeaLevelAndTemperature'>;

export type ModelledWaterData =
  | { kind: 'data'; parsed: ParsedSeaLevel; nowMs: number }
  | { kind: 'failed'; error: unknown };

/**
 * The wait for the request. About 25 times the slowest of 24 answers on 2026-12-26, all from one hour
 * (G224). The NOAA parts of the same answer can take 12 s too.
 */
const MODELLED_WATER_WAIT_MS = 12_000;

/**
 * Fetch and parse the sea-level and SST answer. Never rejects (GD8). A body that is not a plain
 * object is a failure, as the service itself treats it.
 */
export async function fetchModelledWaterData(
  lat: number,
  lon: number,
  source: ModelledWaterSource,
  nowMs: number
): Promise<ModelledWaterData> {
  try {
    const body: unknown = await withinSectionWait(MODELLED_WATER_WAIT_MS, () =>
      source.getSeaLevelAndTemperature(lat, lon)
    );
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      return {
        kind: 'failed',
        error: new DataNotFoundError('OpenMeteo', 'No sea level data available for the specified location'),
      };
    }
    const parsed = parseSeaLevelResponse(body);
    if (parsed.trimmed) {
      logger.warn('Modelled sea level series exceeds the sample cap; tide part omitted', {
        maxSamples: SEA_LEVEL_MAX_SAMPLES,
        securityEvent: true,
      });
    }
    return { kind: 'data', parsed, nowMs };
  } catch (error) {
    return { kind: 'failed', error };
  }
}

function errorTypeOf(error: unknown): string {
  return error instanceof Error ? error.constructor.name : typeof error;
}

function logFailure(error: unknown): void {
  if (wasLogged(error)) return;
  // A mapped ServiceUnavailableError keeps the transport code as causeCode (as the NOAA fallback
  // warn in marineConditionsHandler.ts reads it); prefer code, then causeCode.
  const e = error as { code?: unknown; causeCode?: unknown } | null | undefined;
  const code = typeof e?.code === 'string' ? e.code : e?.causeCode;
  logger.warn('Modelled water section unavailable; omitting it', {
    errorType: errorTypeOf(error),
    ...(typeof code === 'string' ? { code } : {}),
    securityEvent: false,
  });
}

/**
 * GD6: the modelled tide list is suppressed only when the observed tide part is `shown` and its
 * official list actually renders (at least one prediction inside the window at the observed
 * data's own instant). Every other outcome, and no observed fetch at all, keeps the list.
 */
function officialTideListRenders(observed: ObservedWaterData | undefined): boolean {
  if (observed === undefined || observed.tide.kind !== 'shown') return false;
  return tidePredictionsInWindow(observed.tide.predictions, observed.nowMs).length > 0;
}

/**
 * Append the section to a finished report (GD7). No pending fetch (the source was not supplied),
 * a failure, or an empty section leaves the report byte-identical.
 */
export async function appendModelledSection(
  report: string,
  pending: Promise<ModelledWaterData> | undefined,
  observedPending: Promise<ObservedWaterData> | undefined,
  timezone: string,
  temperatureUnit?: TemperatureUnit
): Promise<string> {
  if (pending === undefined) return report;
  const data = await pending;
  if (data.kind === 'failed') {
    logFailure(data.error);
    return report;
  }
  // The section is garnish and must never fail the tool: a render that throws leaves the report as
  // it was, with one warn.
  let section: string;
  try {
    // Never rejects (`fetchObservedWaterData`).
    const observed = observedPending === undefined ? undefined : await observedPending;
    const { sstC, series } = data.parsed;
    section = formatModelledSection(
      {
        ...(sstC !== undefined ? { sstC } : {}),
        ...(series !== undefined ? { tide: series } : {}),
        suppressTideList: officialTideListRenders(observed),
      },
      data.nowMs,
      timezone,
      temperatureUnit
    );
  } catch (error) {
    logger.warn('Modelled water section render failed; omitting it', {
      errorType: errorTypeOf(error),
      securityEvent: false,
    });
    return report;
  }
  if (section === '') return report;
  // One blank line before the heading. The observed section ends without a newline; a bare report
  // ends with one.
  return report.endsWith('\n') ? `${report}\n${section}` : `${report}\n\n${section}`;
}
