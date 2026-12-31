/**
 * The `## Measured nearby (…)` section of `get_current_conditions` for the countries whose station reports come
 * through the WMO Information System (`src/utils/wis2Observations.ts` has the table): routing, the start of the one read
 * and the bounded wait. The countries with a source of their own are in `measuredNearbySection.ts`. No country is
 * in both, so one answer never has two of these sections.
 *
 * **Garnish, and its failure posture lives here and nowhere else.** `startWis2Nearby` never throws, the function
 * that it returns never rejects, and `wis2NearbyText` never throws. Its absence asserts nothing, so no schema,
 * description or doc may say that the tool "checks" these stations. No retry.
 *
 * **Three steps, as in `measuredNearbySection.ts`** (G385): the read starts beside the main request; the wait
 * starts with the main answer, its elevation and temperature; the text is made after the handler's last wait, with
 * the choice made again at that clock.
 *
 * **Routing, in this order** (Pattern 8; each step ends with no section when it fails):
 * 1. `wis2Route`: nothing, the request at once, or the country first. See there.
 * 2. A finite elevation.
 * 3. The choice, among the reports of the country's own centre. While the country is not known, each centre counts,
 *    and only a station **in the point's own time zone**: a station across a border of zones is most likely in
 *    another country, and a lookup would only say so. That keeps an answer outside these countries at one request.
 * 4. The country, by a positive test, then the choice again among its own centre's reports. A supplied code
 *    short-circuits the lookup, and the handler hands in one lookup that this section shares with the measured one,
 *    so an answer has one at most, a failed one included (G401). No lookup starts once the wait is over (G293).
 *
 * **Logs.** The service logs and marks each request failure (`loggedFailure.ts`); this module warns only for a
 * failure nobody logged, with class and code only. No coordinate, station or URL in any log line.
 */

import type { UnitPreferences } from '../config/units.js';
import type { NominatimService } from '../services/nominatim.js';
import type { Wis2ObservationsService } from '../services/wis2Observations.js';
import { runBoundedSection } from '../utils/boundedSection.js';
import { resolveCountryCode, type CountryLookup } from '../utils/locationResolver.js';
import { logger, describeErrorForLogging } from '../utils/logger.js';
import { wasLogged } from '../utils/loggedFailure.js';
import { MEASURED_SECTION_WAIT_MS, selectMeasuredReading, type MeasuredReading } from '../utils/measuredNearby.js';
import { guessTimezoneFromCoords, zoneNameFromCoords } from '../utils/timezone.js';
import { WIS2_MAX_AGE_MS, formatWis2Section, wis2CentreOf, wis2Route, type Wis2Reading } from '../utils/wis2Observations.js';

/** The one method the section asks for; a test hands in a plain fake. */
export type Wis2ReadingsSource = Pick<Wis2ObservationsService, 'getReadingsNear'>;

/** Reports of the confirmed country of which one can be shown, with what the choice needs. */
export interface Wis2InHand {
  countryCode: string;
  readings: readonly Wis2Reading[];
  latitude: number;
  longitude: number;
  elevationM: number;
  /** The temperature of the main answer in °C, unrounded and unchecked. */
  mainTemperatureC: unknown;
}

const LOG_SERVICE = 'WIS2';

function warnOmitted(error: unknown): void {
  if (wasLogged(error)) return;
  const described = describeErrorForLogging(error);
  logger.warn('WIS2 station section omitted', {
    service: LOG_SERVICE,
    reason: 'section',
    errorClass: described.name,
    ...(described.code !== undefined ? { code: described.code } : {})
  });
}

function choose(hand: Omit<Wis2InHand, 'countryCode'>, nowMs: number): MeasuredReading | null {
  const { readings, latitude, longitude, elevationM, mainTemperatureC } = hand;
  return selectMeasuredReading(readings, latitude, longitude, elevationM, nowMs, mainTemperatureC, WIS2_MAX_AGE_MS);
}

/**
 * Starts the read for a point, or returns `undefined` when nothing is sent for it.
 *
 * @param resolvedCountryCode The place's country code when the resolver already knows it, in any casing.
 * @param lookupCountry The country of the point by its coordinates, for sections that share one lookup. Called only
 *   when no code is known. Default a lookup of its own.
 * @returns A function to call once, when the main answer is there, with its elevation and its unrounded temperature
 *   in °C. When the main request fails, call it with `undefined`: that ends the section and stops every further
 *   request of it.
 */
export function startWis2Nearby(
  source: Wis2ReadingsSource,
  nominatimService: NominatimService | undefined,
  latitude: number,
  longitude: number,
  resolvedCountryCode: string | undefined,
  lookupCountry: CountryLookup = () =>
    resolveCountryCode(undefined, latitude, longitude, nominatimService)
): ((elevationM: unknown, mainTemperatureC?: unknown) => Promise<Wis2InHand | null>) | undefined {
  const zone = zoneNameFromCoords(latitude, longitude);
  const route = wis2Route(latitude, longitude, resolvedCountryCode, zone);
  if (route === 'none') return undefined;
  let knownCode = resolvedCountryCode;

  // Not over before the wait has started: a slow main answer does not stop the read.
  let isOver = (): boolean => false;
  // The async frame turns a synchronous throw into a rejection.
  const pending = (async (): Promise<Wis2Reading[]> => {
    if (route === 'country-first') {
      const { countryCode } = await lookupCountry();
      if (countryCode === null || wis2CentreOf(countryCode) === undefined || isOver()) return [];
      knownCode = countryCode;
    }
    return source.getReadingsNear(latitude, longitude);
  })();
  // A main request that fails abandons this one, so its rejection is handled from the start.
  pending.catch(() => undefined);

  return async (elevationM, mainTemperatureC) => {
    if (typeof elevationM !== 'number' || !Number.isFinite(elevationM)) {
      isOver = () => true;
      return null;
    }

    let inHand: Wis2InHand | null = null;
    // The helper races texts, so reports in hand are a word that is never shown.
    const outcome = await runBoundedSection(
      MEASURED_SECTION_WAIT_MS,
      async (state) => {
        isOver = () => state.isOver();
        const all = await pending;
        const base = { latitude, longitude, elevationM, mainTemperatureC };
        const near = wis2CentreOf(knownCode) === undefined
          ? all.filter((reading) => zoneNameFromCoords(reading.latitude, reading.longitude) === zone)
          : all;
        // Nothing to show: no country lookup.
        if (choose({ ...base, readings: near }, Date.now()) === null || state.isOver()) return '';
        // The country, a positive test. The resolver warns on a failed lookup itself.
        const { countryCode } = await (knownCode
          ? resolveCountryCode(knownCode, latitude, longitude, nominatimService)
          : lookupCountry());
        // The lookup can end past the limit, before the timer has run (G293).
        if (state.isOver() || countryCode === null) return '';
        // `undefined` for a country that is not served here: no report has that centre.
        const centre = wis2CentreOf(countryCode);
        const readings = all.filter((reading) => reading.centre === centre);
        if (choose({ ...base, readings }, Date.now()) === null) return '';
        inHand = { ...base, countryCode, readings };
        return 'in hand';
      },
      warnOmitted,
      () => logger.info('WIS2 station section omitted: wait expired', { service: LOG_SERVICE })
    );
    return outcome === '' ? null : inHand;
  };
}

/**
 * The section's text in the point's own time zone, without a leading or trailing newline, or `''` for none.
 * Never throws.
 *
 * @param nowMs The clock after the handler's last wait.
 */
export function wis2NearbyText(inHand: Wis2InHand | null, prefs: UnitPreferences, nowMs: number): string {
  if (inHand === null) return '';
  try {
    const reading = choose(inHand, nowMs);
    if (reading === null) return '';
    return formatWis2Section(inHand.countryCode, reading, prefs, guessTimezoneFromCoords(inHand.latitude, inHand.longitude));
  } catch (error) {
    warnOmitted(error);
    return '';
  }
}
