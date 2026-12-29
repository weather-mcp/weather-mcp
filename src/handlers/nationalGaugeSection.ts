/**
 * The measured river and lake gauges of one national service in `get_river_conditions`, Switzerland (FOEN) or Latvia
 * (LVĢMC): routing, the requests and the bounded wait, then the text. What differs between the countries is a row of
 * `NATIONAL_GAUGES` (`src/utils/nationalGauges.ts`).
 *
 * **Garnish, and its failure posture lives here and nowhere else.** No function here rejects or throws; no section is
 * `''`. Its absence asserts nothing, so no schema, description or doc may say the tool "checks" these gauges. No retry.
 *
 * **Two steps, because the model answer can come later (G385).** `fetchNationalGaugeSection` runs beside the model
 * request and gives the joined gauges, with no age in them. `nationalGaugeSectionText` chooses and renders against the
 * one clock that the handler reads after its last wait.
 *
 * **Routing, in this order** (Pattern 8; each step ends with no section when it fails):
 * 1. The source whose box holds the point: a request filter only, never rendered (G53). The boxes do not touch, so
 *    there is at most one. Outside them: no timer, no request, no country lookup, no log.
 * 2. A known country that is not the source's: the same.
 * 3. The station list and the values, both national and started together (Latvia). They tell the service nothing about
 *    the place, so they come before the country: with no station to show in reach there is no lookup.
 * 4. The country, a positive test: a failed lookup, no country or another one is no section (G99). The handler can hand
 *    in one lookup that other sections share, so that one failure is one request and one warning, the resolver's own
 *    (G401).
 *
 * A source with `byStation` (Switzerland) has another order, because its national read took 6 to 10 seconds: the national
 * list, a station in reach, the country, then one request for the values of at most 12 stations. Their numbers show the
 * service the area, so nothing is asked for a place that is not in the country. No second round.
 *
 * **The wait.** All steps after the second run under `runBoundedSection` with `NATIONAL_GAUGE_SECTION_WAIT_MS`. After
 * the limit no lookup and no request for values begins and nothing is shown, also when the last step ended just past it
 * (G293). No request is cancelled, so a late answer still fills the cache. FOEN is often that slow, so a first call can
 * have no section and the next one has it.
 *
 * **Logs.** The service logs and marks each request failure (`loggedFailure.ts`); this module warns only for a failure
 * nobody logged, with class and code only. No coordinate, station, water or country in any log line.
 */

import type { UnitPreferences } from '../config/units.js';
import type { NominatimService } from '../services/nominatim.js';
import { runBoundedSection, type WaitState } from '../utils/boundedSection.js';
import { isKnownOtherCountry, resolveCountryCode, type CountryLookup } from '../utils/locationResolver.js';
import { logger, describeErrorForLogging } from '../utils/logger.js';
import { wasLogged } from '../utils/loggedFailure.js';
import {
  NATIONAL_GAUGES,
  NATIONAL_GAUGE_SECTION_WAIT_MS,
  formatNationalGaugeSection,
  isInNationalBox,
  joinNationalGauges,
  nationalGaugesShown,
  nationalStationsToAsk,
  selectNationalGauges,
  type NationalGauge,
  type NationalGaugeCountry,
  type NationalGaugeSource
} from '../utils/nationalGauges.js';

/** What the requests gave, before any clock is applied. */
export interface NationalGaugeParts {
  country: NationalGaugeCountry;
  gauges: readonly NationalGauge[];
}

function warnOmitted(country: NationalGaugeCountry, error: unknown): void {
  if (wasLogged(error)) return;
  const { service, label } = NATIONAL_GAUGES[country];
  const described = describeErrorForLogging(error);
  logger.warn(`${label} omitted`, {
    service,
    reason: 'section',
    errorClass: described.name,
    ...(described.code !== undefined ? { code: described.code } : {})
  });
}

async function nationalGaugeWork(
  source: NationalGaugeSource,
  latitude: number,
  longitude: number,
  lookupCountry: CountryLookup,
  state: WaitState
): Promise<NationalGaugeParts | null> {
  const { country } = source;
  if (source.byStation === true) {
    const stations = await source.getStations();
    const ids = nationalStationsToAsk(stations, latitude, longitude);
    if (ids.length === 0 || state.isOver()) return null;
    const { countryCode } = await lookupCountry();
    if (countryCode?.toLowerCase() !== country || state.isOver()) return null;
    const gauges = joinNationalGauges(stations, await source.getReadings(ids));
    return state.isOver() ? null : { country, gauges };
  }

  // 3. Both reads, then at least one station to show at the present clock. A second failure is handled here too.
  const [stations, readings] = await Promise.all([source.getStations(), source.getReadings()]);
  const gauges = joinNationalGauges(stations, readings);
  if (selectNationalGauges(gauges, country, latitude, longitude, 1, Date.now()).length === 0) return null;
  // Also after the synchronous search.
  if (state.isOver()) return null;

  // 4. The country, a positive test. A known code short-circuits the lookup.
  const { countryCode } = await lookupCountry();
  return countryCode?.toLowerCase() !== country || state.isOver() ? null : { country, gauges };
}

/**
 * The gauges for a point in one of the countries with a station to show in reach, or `null` when there is no section,
 * anything fails or the wait expires. Never rejects.
 *
 * @param resolvedCountryCode The place's country code when the caller already knows it, in any casing.
 * @param lookupCountry The handler's one lookup for this answer. Without it the section asks for itself.
 */
export async function fetchNationalGaugeSection(
  sources: readonly NationalGaugeSource[],
  nominatimService: NominatimService | undefined,
  latitude: number,
  longitude: number,
  resolvedCountryCode: string | undefined,
  lookupCountry?: CountryLookup
): Promise<NationalGaugeParts | null> {
  // 1. Box pre-gate: routing only, never a rendered claim (G53). Before the timer.
  const source = sources.find(({ country }) => isInNationalBox(country, latitude, longitude));
  if (source === undefined) return null;
  const { country } = source;
  // 2. A known other country sends nothing.
  if (isKnownOtherCountry(resolvedCountryCode, country)) return null;
  // A saved file can hold an empty code or no text: both are no code.
  const known = typeof resolvedCountryCode === 'string' && resolvedCountryCode !== '' ? resolvedCountryCode : undefined;
  const lookup = lookupCountry ?? (() => resolveCountryCode(known, latitude, longitude, nominatimService));

  const { service, label } = NATIONAL_GAUGES[country];
  let parts: NationalGaugeParts | null = null;
  // The helper races texts, so parts in hand are a word that is never shown.
  const outcome = await runBoundedSection(
    NATIONAL_GAUGE_SECTION_WAIT_MS,
    async (state) => {
      parts = await nationalGaugeWork(source, latitude, longitude, lookup, state);
      return parts === null ? '' : 'in hand';
    },
    (error) => warnOmitted(country, error),
    () => logger.info(`${label} omitted: wait expired`, { service })
  );
  return outcome === '' ? null : parts;
}

/**
 * The section's text, without a leading or trailing newline, or `''` for none. Never throws and asks for nothing.
 *
 * @param nowMs The clock after the handler's last wait.
 */
export function nationalGaugeSectionText(
  parts: NationalGaugeParts | null,
  latitude: number,
  longitude: number,
  prefs: UnitPreferences,
  detail: string,
  nowMs: number
): string {
  if (parts === null) return '';
  const { country, gauges } = parts;
  try {
    const shown = selectNationalGauges(gauges, country, latitude, longitude, nationalGaugesShown(detail), nowMs);
    return formatNationalGaugeSection(shown, country, prefs, detail);
  } catch (error) {
    warnOmitted(country, error);
    return '';
  }
}

/** Both steps in a row, for a caller that waits for nothing else. Never rejects; `''` for no section. */
export async function buildNationalGaugeSection(
  sources: readonly NationalGaugeSource[],
  nominatimService: NominatimService | undefined,
  latitude: number,
  longitude: number,
  resolvedCountryCode: string | undefined,
  prefs: UnitPreferences,
  detail: string
): Promise<string> {
  const parts = await fetchNationalGaugeSection(sources, nominatimService, latitude, longitude, resolvedCountryCode);
  return nationalGaugeSectionText(parts, latitude, longitude, prefs, detail, Date.now());
}
