/**
 * The `## Measured River Flow (Sweden)` section of `get_river_conditions`: routing, the one request and the
 * bounded wait, then the text.
 *
 * **Garnish, and its failure posture lives here and nowhere else.** No function here rejects or throws; no
 * section is `''`. Its absence asserts nothing, so no schema, description or doc may say the tool "checks"
 * Swedish rivers. No retry.
 *
 * **Two steps, because the model answer can come later (G385).** `fetchSwedishFlowSection` runs beside the model
 * request and gives the parsed stations, with no age in them. `swedishFlowSectionText` chooses and renders
 * against the one clock that the handler reads after its last wait, so a reading that grew stale or too old while
 * the model was slow is judged at the moment the answer leaves.
 *
 * **Routing, in this order** (Pattern 8; each step ends with no section when it fails):
 * 1. `isInSmhiBox`: a request filter only, never rendered (G53). Outside it: no timer, no request, no country
 *    lookup, no log.
 * 2. A known country that is not Sweden: the same.
 * 3. The national file. No coordinate is sent, and it comes before the country because many Swedish places have
 *    no station in reach: with no station to show there is no lookup.
 * 4. The country, a positive test: a failed lookup, no country or another one is no section (G99). The resolver
 *    logs a failed lookup itself.
 *
 * **The wait.** Steps 3 and 4 run under `runBoundedSection` with `SMHI_FLOW_SECTION_WAIT_MS`. After the limit nothing
 * is shown (G293) and no lookup begins; a late file still fills the cache for the next call.
 *
 * **Logs.** The service logs and marks each request failure (`loggedFailure.ts`); this module warns only for a
 * failure nobody logged, with class and code only. No coordinate, station or basin in any log line.
 */

import type { UnitPreferences } from '../config/units.js';
import type { NominatimService } from '../services/nominatim.js';
import type { SmhiHydroService } from '../services/smhiHydro.js';
import { runBoundedSection, type WaitState } from '../utils/boundedSection.js';
import { isKnownOtherCountry, resolveCountryCode } from '../utils/locationResolver.js';
import { logger, describeErrorForLogging } from '../utils/logger.js';
import { wasLogged } from '../utils/loggedFailure.js';
import {
  SMHI_FLOW_SECTION_WAIT_MS,
  SMHI_FLOW_STATIONS_SHOWN,
  SMHI_FLOW_STATIONS_SHOWN_FULL,
  formatSmhiFlowSection,
  selectSmhiFlowStations,
  type SmhiFlowStation
} from '../utils/smhiFlow.js';
import { isInSmhiBox } from '../utils/smhiObserved.js';

const SWEDEN = 'se';

function warnOmitted(error: unknown): void {
  if (wasLogged(error)) return;
  const described = describeErrorForLogging(error);
  logger.warn('Swedish river flow section omitted', {
    service: 'SmhiHydro',
    reason: 'section',
    errorClass: described.name,
    ...(described.code !== undefined ? { code: described.code } : {})
  });
}

async function swedishFlowWork(
  service: SmhiHydroService,
  nominatimService: NominatimService | undefined,
  latitude: number,
  longitude: number,
  resolvedCountryCode: string | undefined,
  state: WaitState
): Promise<SmhiFlowStation[] | null> {
  // 3. The file, then at least one station to show at the present clock.
  const stations = await service.getLatestFlow();
  if (selectSmhiFlowStations(stations, latitude, longitude, 1, Date.now()).length === 0) return null;

  // 4. The country, a positive test. A known code short-circuits the lookup.
  if (state.isOver()) return null;
  const { countryCode } = await resolveCountryCode(resolvedCountryCode, latitude, longitude, nominatimService);
  return state.isOver() || countryCode !== SWEDEN ? null : stations;
}

/**
 * The stations of the national file for a point in Sweden with a station in reach, or `null` when there is no
 * section, anything fails or the wait expires. Never rejects.
 *
 * @param resolvedCountryCode The place's country code when the caller already knows it, in any casing.
 */
export async function fetchSwedishFlowSection(
  service: SmhiHydroService,
  nominatimService: NominatimService | undefined,
  latitude: number,
  longitude: number,
  resolvedCountryCode: string | undefined
): Promise<SmhiFlowStation[] | null> {
  // 1. Box pre-gate: routing only, never a rendered claim (G53). Before the timer.
  if (!isInSmhiBox(latitude, longitude)) return null;
  // 2. A known country that is not Sweden sends nothing.
  if (isKnownOtherCountry(resolvedCountryCode, SWEDEN)) return null;
  // A saved file can hold an empty code or no text: both are no code.
  const known = typeof resolvedCountryCode === 'string' && resolvedCountryCode !== '' ? resolvedCountryCode : undefined;

  let stations: SmhiFlowStation[] | null = null;
  // The helper races texts, so stations in hand are a word that is never shown.
  const outcome = await runBoundedSection(
    SMHI_FLOW_SECTION_WAIT_MS,
    async (state) => {
      stations = await swedishFlowWork(service, nominatimService, latitude, longitude, known, state);
      return stations === null ? '' : 'in hand';
    },
    warnOmitted,
    () => logger.info('Swedish river flow section omitted: wait expired', { service: 'SmhiHydro' })
  );
  return outcome === '' ? null : stations;
}

/**
 * The section's text, without a leading or trailing newline, or `''` for none. Never throws.
 *
 * @param nowMs The clock after the handler's last wait.
 */
export function swedishFlowSectionText(
  stations: SmhiFlowStation[] | null,
  latitude: number,
  longitude: number,
  prefs: UnitPreferences,
  detail: string,
  nowMs: number
): string {
  if (stations === null) return '';
  try {
    const max = detail === 'full' ? SMHI_FLOW_STATIONS_SHOWN_FULL : SMHI_FLOW_STATIONS_SHOWN;
    return formatSmhiFlowSection(selectSmhiFlowStations(stations, latitude, longitude, max, nowMs), prefs, detail);
  } catch (error) {
    warnOmitted(error);
    return '';
  }
}

/** Both steps in a row, for a caller that waits for nothing else. Never rejects; `''` for no section. */
export async function buildSwedishFlowSection(
  service: SmhiHydroService,
  nominatimService: NominatimService | undefined,
  latitude: number,
  longitude: number,
  resolvedCountryCode: string | undefined,
  prefs: UnitPreferences,
  detail: string
): Promise<string> {
  const stations = await fetchSwedishFlowSection(service, nominatimService, latitude, longitude, resolvedCountryCode);
  return swedishFlowSectionText(stations, latitude, longitude, prefs, detail, Date.now());
}
