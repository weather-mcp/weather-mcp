/**
 * The `## Smoke Forecast Near the Ground (NOAA model)` section of `get_air_quality`: routing, the request with its
 * bounded wait, and the text.
 *
 * **Garnish, and its failure posture lives here and nowhere else.** Neither function rejects or throws, and both
 * have an answer for "no section". Its absence asserts nothing: a low value, a point outside the grid, an old run
 * and a failure all look alike, so no schema, description or doc may say that the tool checks for smoke, or that no
 * section means no smoke. No retry.
 *
 * **Two steps, because the text has a clock.** `fetchSmokeForecast` starts beside the main request and ends with the
 * parsed run. `smokeSectionText` runs after the handler's last wait, with the handler's own clock and the zone of
 * the main answer: a text made earlier could call an hour "now" that ended while another request ran.
 *
 * **Routing, in this order**, before any timer, request or log line:
 * 1. `smokeSector`: the contiguous US, Alaska and Hawaii boxes. A request filter only, never rendered (G53).
 * 2. A supplied country code that is not `us`. `isKnownOtherCountry` takes any type (G261).
 * There is no country lookup: the text claims a model value at a point, which is true in Toronto too, and makes no
 * claim about a jurisdiction.
 *
 * **Logs.** The service logs and marks each request failure (`loggedFailure.ts`); this module warns only for a
 * failure nobody logged, with class and code only, and writes one line for an expired wait. No coordinate or URL.
 */

import type { SmokeForecastService } from '../services/smokeForecast.js';
import { SMOKE_SECTION_WAIT_MS, formatSmokeSection, smokeSector, type SmokeForecast } from '../utils/smokeForecast.js';
import { runBoundedSection } from '../utils/boundedSection.js';
import { isKnownOtherCountry } from '../utils/locationResolver.js';
import { logger, describeErrorForLogging } from '../utils/logger.js';
import { wasLogged } from '../utils/loggedFailure.js';
import { isValidTimezone, zoneNameFromCoords } from '../utils/timezone.js';

/** The one reader the section uses; a test hands in a plain fake. */
export type SmokeForecastSource = Pick<SmokeForecastService, 'getForecast'>;

function warnOmitted(error: unknown): void {
  if (wasLogged(error)) return;
  const described = describeErrorForLogging(error);
  logger.warn('Smoke forecast section omitted', {
    service: 'NwsSmoke',
    errorClass: described.name,
    ...(described.code !== undefined ? { code: described.code } : {})
  });
}

/**
 * The parsed run for a point, or `null` when the point is not asked for, the request fails or the wait expires.
 * Never rejects. A run that arrives after the wait is kept by the service for the next call and not shown in this one.
 *
 * @param resolvedCountryCode The place's country code when the resolver already knows it, in any casing.
 */
export async function fetchSmokeForecast(
  service: SmokeForecastSource,
  latitude: number,
  longitude: number,
  resolvedCountryCode: string | undefined
): Promise<SmokeForecast | null> {
  const sector = smokeSector(latitude, longitude);
  if (sector === null || isKnownOtherCountry(resolvedCountryCode, 'us')) return null;

  let forecast: SmokeForecast | null = null;
  // The helper races texts, so a run in hand is a word that is never shown.
  const outcome = await runBoundedSection(
    SMOKE_SECTION_WAIT_MS,
    async ({ isOver }) => {
      forecast = await service.getForecast(latitude, longitude, sector);
      // The timer cannot fire while other work holds the thread, so the clock is asked too (G293).
      return isOver() ? '' : 'in hand';
    },
    warnOmitted,
    () => logger.info('Smoke forecast section omitted: wait expired', { service: 'NwsSmoke' })
  );
  return outcome === '' ? null : forecast;
}

/**
 * The section's text, without a leading or trailing newline, or `''` for none. Never throws.
 *
 * @param nowMs The clock after the handler's last wait.
 * @param answerZone The zone that the main answer names. When it is no real name, the zone name of the coordinates,
 *   never a fixed offset: that would hide a clock change.
 */
export function smokeSectionText(
  forecast: SmokeForecast | null,
  latitude: number,
  longitude: number,
  answerZone: unknown,
  nowMs: number,
  timeFormat: '12h' | '24h'
): string {
  if (forecast === null) return '';
  try {
    const zone = isValidTimezone(answerZone) ? (answerZone as string) : zoneNameFromCoords(latitude, longitude);
    return formatSmokeSection(forecast, nowMs, zone, timeFormat) ?? '';
  } catch (error) {
    warnOmitted(error);
    return '';
  }
}
