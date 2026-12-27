/**
 * The `## Measured rain nearby (Environment Agency, England)` section of `get_historical_weather`: routing, the
 * national gauge list, the readings of up to three gauges and the bounded wait.
 *
 * **Garnish, and its failure posture lives here and nowhere else.** `buildEaRainSection` never rejects and returns
 * `''` for no section. Its absence asserts nothing: it does not mean that it was dry. No retry.
 *
 * **Routing, in this order** (each step ends with `''` when it fails):
 * 1. `isInEaRainBox`: a request filter only, never rendered (G53). The box also holds Wales and parts of Scotland,
 *    France and Belgium.
 * 2. The range includes today or yesterday at the place: the section is about the last 24 hours only.
 * 3. A supplied country code that is not `gb`. So far: no timer, no request, no country lookup, no log.
 * 4. The national list, which sends no coordinate. No gauge within 10 km: no country lookup.
 * 5. The country is `gb`, a positive test (G99). No code and no lookup service, a failed lookup or any other code: no
 *    section. The resolver logs a failed lookup itself (G244). A place in Wales or Scotland within 10 km of an English
 *    gauge can have the section; the text gives the distance.
 * 6. The readings, one gauge after another, nearest first, until one can be used. A silent, faulty or failed gauge
 *    uses up its try. `rainInLastDay` decides, against `Date.now()` read after the answer.
 *
 * **The wait.** Steps 4 to 6 run under `runBoundedSection`. After it nothing is shown (G293), no country is looked up
 * and no next gauge is asked. An answer that is on its way then is still cached for the next call. **One exception, on
 * purpose:** when the list comes late and the country is already known, the readings of the nearest gauge are still
 * asked, for the cache. The Agency can need 16 s for one request, and without this a place would need a call for each.
 *
 * **Logs.** The service logs and marks each request failure; this module warns only for a failure nobody logged, with
 * class and code only. No coordinate, gauge number or URL in any log line.
 */

import type { UnitPreferences } from '../config/units.js';
import type { EaRainfallService } from '../services/eaRainfall.js';
import type { NominatimService } from '../services/nominatim.js';
import { runBoundedSection, type WaitState } from '../utils/boundedSection.js';
import {
  formatEaRainSection,
  isInEaRainBox,
  nearestRainGauges,
  rainInLastDay,
  rangeReachesYesterday,
  type EaRainReading,
  type NearRainGauge
} from '../utils/eaRainfall.js';
import { isKnownOtherCountry, resolveCountryCode } from '../utils/locationResolver.js';
import { describeErrorForLogging, logger } from '../utils/logger.js';
import { wasLogged } from '../utils/loggedFailure.js';
import { guessTimezoneFromCoords, localDateOf } from '../utils/timezone.js';

/** How long the answer waits for the section. */
export const EA_RAIN_SECTION_WAIT_MS = 6_000;

/** The two readers the section uses; a test hands in a plain fake. */
export type EaRainSource = Pick<EaRainfallService, 'getStations' | 'getReadings'>;

function warnOmitted(error: unknown): void {
  const described = describeErrorForLogging(error);
  logger.warn('English rain section omitted', {
    service: 'EnvironmentAgencyRain',
    reason: 'section',
    errorClass: described.name,
    ...(described.code !== undefined ? { code: described.code } : {})
  });
}

/** One gauge's rows, or `null` after a failure (warned here only when nobody logged it). */
async function readGauge(service: EaRainSource, gauge: NearRainGauge, state: WaitState): Promise<EaRainReading[] | null> {
  try {
    return await service.getReadings(gauge);
  } catch (error) {
    // Not `omit`: the next gauge can still run past the wait, and that is a second fault.
    if (!state.isOver() && !wasLogged(error)) warnOmitted(error);
    return null;
  }
}

async function rainWork(
  service: EaRainSource,
  nominatimService: NominatimService | undefined,
  latitude: number,
  longitude: number,
  resolvedCountryCode: string | undefined,
  prefs: UnitPreferences,
  state: WaitState
): Promise<string> {
  const gauges = nearestRainGauges(await service.getStations(), latitude, longitude);
  if (gauges.length === 0) return '';

  if (!resolvedCountryCode) {
    if (state.isOver()) return '';
    const { countryCode } = await resolveCountryCode(undefined, latitude, longitude, nominatimService);
    if (countryCode !== 'gb' || state.isOver()) return '';
  } else if (resolvedCountryCode.toLowerCase() !== 'gb') {
    return '';
  }

  for (const gauge of gauges) {
    // No clock test before the first gauge: its readings fill the cache for the next call, also after the wait.
    const rows = await readGauge(service, gauge, state);
    if (state.isOver()) return '';
    const day = rows === null ? null : rainInLastDay(rows, Date.now());
    if (day !== null) return formatEaRainSection(day, gauge, prefs);
  }
  return '';
}

/**
 * The rain section for a place and a range of dates, without a leading or trailing line break, or `''` when there is
 * none, anything fails or the wait expires. Never rejects.
 *
 * @param resolvedCountryCode The place's country code when the resolver already knows it, in any casing.
 * @param startDate The first date of the range, `YYYY-MM-DD`; `endDate` is the last.
 */
export async function buildEaRainSection(
  service: EaRainSource,
  nominatimService: NominatimService | undefined,
  latitude: number,
  longitude: number,
  resolvedCountryCode: string | undefined,
  startDate: string,
  endDate: string,
  prefs: UnitPreferences
): Promise<string> {
  // The box first: it needs no time zone lookup. Neither test sends anything.
  if (!isInEaRainBox(latitude, longitude)) return '';
  const today = localDateOf(new Date(), guessTimezoneFromCoords(latitude, longitude));
  if (!rangeReachesYesterday(startDate, endDate, today)) return '';
  if (isKnownOtherCountry(resolvedCountryCode, 'gb')) return '';

  return runBoundedSection(
    EA_RAIN_SECTION_WAIT_MS,
    (state) => rainWork(service, nominatimService, latitude, longitude, resolvedCountryCode, prefs, state),
    (error) => {
      if (!wasLogged(error)) warnOmitted(error);
    },
    () => logger.info('English rain section omitted: wait expired', { service: 'EnvironmentAgencyRain' })
  );
}
