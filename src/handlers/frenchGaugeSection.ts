/**
 * The `## Measured River Gauges (France)` section of `get_river_conditions`: routing, the two requests and
 * the bounded wait, then the text.
 *
 * **Garnish, and its failure posture lives here and nowhere else.** No function here rejects or throws; no
 * section is `''`. Its absence asserts nothing, so no schema, description or doc may say the tool "checks"
 * French gauges. No retry.
 *
 * **Two steps, because the model answer can come later (G385).** `fetchFrenchGaugeSection` runs beside the
 * model request and gives the parsed stations and readings, with no age in them. `frenchGaugeSectionText`
 * classifies, selects and renders against the one clock that the handler reads after its last wait, so a
 * reading that grew stale or too old while the model was slow is judged at the moment the answer leaves.
 *
 * **Routing, in this order** (Pattern 8; each step ends with no section when it fails):
 * 1. `isInHubeauDomain`: a request filter only, never rendered (G53). Outside it: no timer, no request, no
 *    country lookup, no log.
 * 2. A known country outside France and its five overseas departments: the same.
 * 3. No known country: the reverse lookup, before anything goes to Hub'Eau. Almost every French place has a
 *    station, so the lookup saves nothing there, and a place across the border sends nothing. The country
 *    is a positive test: a failed lookup, no country or another one is no section (G99). The resolver logs a
 *    failed lookup itself. A caller with more sections hands in its one lookup, so that a failure is asked for and
 *    logged once (G401).
 * 4. The stations near the 2 dp point, then the readings of the nearest ones.
 *
 * **The wait.** Steps 3 and 4 run under `runBoundedSection` with `HUBEAU_SECTION_WAIT_MS`. After the limit
 * nothing is shown (G293) and no work begins: a country answer that comes later asks Hub'Eau for nothing.
 * **One exception, on purpose:** work that has asked for its stations goes on to the one readings request,
 * also after the limit. Hub'Eau can need 5 to 20 s for each request, and the two follow each other, so without
 * this a place would need three calls before a section shows. Both answers go into the cache, and the next call has
 * the section. Its ages are computed then. Failed or empty stations end the work.
 *
 * **Logs.** The service logs and marks each request failure (`loggedFailure.ts`); this module warns only for
 * a failure nobody logged, with class and code only. No coordinate, station code or name in any log line.
 */

import type { UnitPreferences } from '../config/units.js';
import type { HubeauService } from '../services/hubeau.js';
import type { NominatimService } from '../services/nominatim.js';
import {
  HUBEAU_RIVERS_SHOWN,
  HUBEAU_RIVERS_SHOWN_FULL,
  HUBEAU_SECTION_WAIT_MS,
  formatHubeauSection,
  hubeauPoint,
  isHubeauCountry,
  isInHubeauDomain,
  nearestStationCodes,
  selectHubeauGauges,
  type HubeauReadings,
  type HubeauStation
} from '../utils/hubeauGauges.js';
import { runBoundedSection, type WaitState } from '../utils/boundedSection.js';
import { resolveCountryCode, type CountryLookup } from '../utils/locationResolver.js';
import { logger, describeErrorForLogging } from '../utils/logger.js';
import { wasLogged } from '../utils/loggedFailure.js';

/** What the two requests gave, before any clock is applied. */
export interface FrenchGaugeParts {
  stations: HubeauStation[];
  readings: HubeauReadings;
}

function warnOmitted(error: unknown): void {
  if (wasLogged(error)) return;
  const described = describeErrorForLogging(error);
  logger.warn('French river gauge section omitted', {
    service: 'HubEau',
    reason: 'section',
    errorClass: described.name,
    ...(described.code !== undefined ? { code: described.code } : {})
  });
}

async function frenchGaugeWork(
  service: HubeauService,
  lookupCountry: CountryLookup,
  latitude: number,
  longitude: number,
  state: WaitState
): Promise<FrenchGaugeParts | null> {
  // 3. The country, a positive test, before any request to Hub'Eau. A known code short-circuits the lookup.
  const { countryCode } = await lookupCountry();
  if (!isHubeauCountry(countryCode)) return null;

  // 4. The stations, then the readings of the nearest ones, both by the 2 dp point (G284).
  if (state.isOver()) return null;
  const stations = await service.getStationsNear(latitude, longitude);
  // No clock test here: the readings request fills the cache for the next call, also after the wait.
  if (stations.length === 0) return null;
  const codes = nearestStationCodes(stations, hubeauPoint(latitude, longitude));
  const readings = await service.getLatestReadings(latitude, longitude, codes);
  if (state.isOver()) return null;
  // Only what was asked for: a row of another station would make the footer's "nearest stations" untrue (G208).
  const asked = new Set(codes);
  return { stations: stations.filter(({ code }) => asked.has(code)), readings };
}

/**
 * The stations and readings for a point, or `null` when there is no section, anything fails or the wait
 * expires. Never rejects.
 *
 * @param resolvedCountryCode The place's country code when the caller already knows it, in any casing.
 * @param lookupCountry The caller's one lookup for several sections. Not called when `resolvedCountryCode` is known.
 */
export async function fetchFrenchGaugeSection(
  service: HubeauService,
  nominatimService: NominatimService | undefined,
  latitude: number,
  longitude: number,
  resolvedCountryCode: string | undefined,
  lookupCountry?: CountryLookup
): Promise<FrenchGaugeParts | null> {
  // 1. Box pre-gate: routing only, never a rendered claim (G53). Before the timer.
  if (!isInHubeauDomain(latitude, longitude)) return null;
  // 2. A known country that is not France sends nothing. A saved file can hold an empty code or no text.
  const known = typeof resolvedCountryCode === 'string' && resolvedCountryCode !== '' ? resolvedCountryCode : undefined;
  if (known !== undefined && !isHubeauCountry(known)) return null;

  // The caller's lookup may not know a code that the caller has, so a known one never goes through it.
  const ownLookup: CountryLookup = () => resolveCountryCode(known, latitude, longitude, nominatimService);
  const lookup = known === undefined && lookupCountry !== undefined ? lookupCountry : ownLookup;

  let parts: FrenchGaugeParts | null = null;
  // The helper races texts, so parts in hand are a word that is never shown.
  const outcome = await runBoundedSection(
    HUBEAU_SECTION_WAIT_MS,
    async (state) => {
      parts = await frenchGaugeWork(service, lookup, latitude, longitude, state);
      return parts === null ? '' : 'in hand';
    },
    warnOmitted,
    () => logger.info('French river gauge section omitted: wait expired', { service: 'HubEau' })
  );
  return outcome === '' ? null : parts;
}

/**
 * The section's text, without a leading or trailing newline, or `''` for none. Never throws.
 *
 * @param nowMs The clock after the handler's last wait.
 */
export function frenchGaugeSectionText(
  parts: FrenchGaugeParts | null,
  latitude: number,
  longitude: number,
  prefs: UnitPreferences,
  detail: string,
  nowMs: number
): string {
  if (parts === null) return '';
  try {
    const max = detail === 'full' ? HUBEAU_RIVERS_SHOWN_FULL : HUBEAU_RIVERS_SHOWN;
    const gauges = selectHubeauGauges(parts.stations, parts.readings, latitude, longitude, max, nowMs);
    return formatHubeauSection(gauges, prefs, detail);
  } catch (error) {
    warnOmitted(error);
    return '';
  }
}

/** Both steps in a row, for a caller that waits for nothing else. Never rejects; `''` for no section. */
export async function buildFrenchGaugeSection(
  service: HubeauService,
  nominatimService: NominatimService | undefined,
  latitude: number,
  longitude: number,
  resolvedCountryCode: string | undefined,
  prefs: UnitPreferences,
  detail: string
): Promise<string> {
  const parts = await fetchFrenchGaugeSection(service, nominatimService, latitude, longitude, resolvedCountryCode);
  return frenchGaugeSectionText(parts, latitude, longitude, prefs, detail, Date.now());
}
