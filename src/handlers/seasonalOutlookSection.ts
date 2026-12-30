/**
 * `get_forecast` `granularity: "seasonal"`: the ECMWF SEAS5 monthly anomalies (contract) with
 * the NOAA CPC ENSO line (garnish).
 *
 * The anomalies are the answer. A failed `getSeasonalAnomalies` propagates with Open-Meteo's
 * fixed sanitized message, and the dispatch renders it as an error result. A `null` answer
 * (not covered) renders the not-covered text, which is a disclosure, not an error.
 *
 * The ENSO line never fails the tool. `resolveEnsoLine` never rejects: a fetch rejection or a
 * page the parser refuses omits the line, with one warn (the error class or the parse reason,
 * never a coordinate, URL or page text), skipped when the service already logged the failure
 * (`loggedFailure.ts`). There is no retry. The line is not a coverage claim, so its absence
 * asserts nothing about the point.
 */

import type { OpenMeteoService } from '../services/openmeteo.js';
import type { CpcService } from '../services/cpc.js';
import type { UnitPreferences } from '../config/units.js';
import { formatSeasonalSection, SEASONAL_MAX_MONTHS } from '../utils/seasonalOutlook.js';
import { parseEnsoStatus, formatEnsoLine } from '../utils/ensoStatus.js';
import { isInNordicNowcastBox, nordicNowcastZone } from '../utils/metnoNowcast.js';
import { guessTimezoneFromCoords, localDateOf } from '../utils/timezone.js';
import { logger } from '../utils/logger.js';
import { wasLogged } from '../utils/loggedFailure.js';

/**
 * The ENSO line, or `undefined`. Never rejects. With no service (the summary, and any caller
 * that predates the line) it returns `undefined` and logs nothing.
 */
export async function resolveEnsoLine(cpcService: CpcService | undefined): Promise<string | undefined> {
  if (!cpcService) {
    return undefined;
  }
  let page: string;
  try {
    page = await cpcService.getEnsoDiscussionPage();
  } catch (error) {
    if (!wasLogged(error)) {
      logger.warn('ENSO status unavailable; line omitted', {
        service: 'CPC',
        errorClass: error instanceof Error ? error.name : typeof error,
      });
    }
    return undefined;
  }
  const parsed = parseEnsoStatus(page);
  if ('reason' in parsed) {
    logger.warn('ENSO status not recognised; line omitted', { service: 'CPC', reason: parsed.reason });
    return undefined;
  }
  return formatEnsoLine(parsed);
}

/**
 * The zone of the place: that of its country where one is known and has a single clock, else that of the
 * coordinates, which near a border can be the neighbour's (G400).
 */
function zoneOf(latitude: number, longitude: number, countryCode: string | undefined): string {
  const ofCountry = isInNordicNowcastBox(latitude, longitude) ? nordicNowcastZone(countryCode) : undefined;
  return ofCountry ?? guessTimezoneFromCoords(latitude, longitude);
}

/**
 * Render the seasonal section. The ENSO fetch and the anomaly fetch start together; the
 * anomaly rejection propagates, and the ENSO promise cannot reject. On the not-covered path
 * the ENSO line is discarded by `formatSeasonalSection`.
 *
 * `lastWait` is what the caller waits for after this section (the alert banner, which never rejects). It is
 * waited for here, so the month is chosen by the clock at which the answer leaves (G385).
 */
export async function renderSeasonalOutlook(
  openMeteoService: OpenMeteoService,
  cpcService: CpcService | undefined,
  latitude: number,
  longitude: number,
  prefs: UnitPreferences,
  countryCode?: string,
  lastWait?: Promise<unknown>
): Promise<{ content: Array<{ type: string; text: string }> }> {
  const ensoPromise = resolveEnsoLine(cpcService);
  const response = await openMeteoService.getSeasonalAnomalies(latitude, longitude);
  // Not covered: the ENSO result is discarded without waiting for it, because an ENSO line
  // alone would read as a seasonal forecast for the point.
  let section = formatSeasonalSection({}, prefs);
  if (response !== null) {
    const ensoLine = await ensoPromise;
    await lastWait;
    const month = localDateOf(new Date(), zoneOf(latitude, longitude, countryCode)).slice(0, 7);
    section = formatSeasonalSection(response, prefs, ensoLine, month);
  }
  if (section.trimmed) {
    logger.warn('Seasonal months exceed the render bound; trimmed', {
      length: section.length,
      max: SEASONAL_MAX_MONTHS,
      securityEvent: true,
    });
  }
  return { content: [{ type: 'text', text: section.text }] };
}
