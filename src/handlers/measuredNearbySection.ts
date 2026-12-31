/**
 * The `## Measured nearby (…)` section of `get_current_conditions` for Finland (FMI), Denmark, Greenland and
 * the Faroe Islands (DMI), Austria (GeoSphere Austria), Sweden (SMHI), Switzerland (MeteoSwiss), Germany
 * (DWD), Slovenia (ARSO), Czechia (CHMI), Latvia (LVĢMC), Belgium (RMI), the Netherlands (KNMI), Norway (MET Norway) and
 * South Tyrol and Trentino in Italy (the two provinces): routing, the start of the one read and the bounded wait.
 *
 * **Garnish, and its failure posture lives here and nowhere else.** `startMeasuredNearby` never throws, the
 * function that it returns never rejects, and `measuredNearbyText` never throws. Each has an answer for "no
 * section" (`undefined`, `null`, `''`). Its absence asserts nothing, so no schema, description or doc may say
 * the tool "checks" these stations. No retry.
 *
 * **Three steps, because the choice needs the elevation of the main answer and the text has a clock** (G385):
 * - `startMeasuredNearby` starts the read beside the main request.
 * - The function that it returns takes the elevation and temperature when the main answer is there, and ends with the readings
 *   in hand. The wait starts there, so a slow main answer does not use it up.
 * - `measuredNearbyText` runs after the handler's last wait. It chooses again from the same readings against
 *   the handler's own clock, so a reading that passed its age limit meanwhile is never printed, and a fresher
 *   station can take its place. It sends no request.
 *
 * **Routing, in this order** (Pattern 8; each step ends with no section when it fails):
 * 1. `measuredProvidersAt`: a request filter only, never rendered (G53). Outside every box: no request, no
 *    timer, no country lookup, no log.
 * 2. A supplied country code picks the one provider whose own set holds it, in any casing; none: the same as
 *    outside. An empty or missing code goes on. With one box around the point its provider is asked at once.
 *    **Where boxes overlap, the country is looked up first**, beside the main request, and only the provider of
 *    that country is asked. Another country, none or a failed lookup sends nothing more. So one point never
 *    reaches two providers.
 * 3. A finite elevation. Without one, no station can be compared, so nothing is waited for.
 * 4. `selectMeasuredReading` against `Date.now()` read after the answer. Nothing to show: no country lookup. A
 *    station that would be shown but for its temperature, far from the main answer's, gives one info line.
 * 5. The country is one of the provider's: a positive test, never "not another one". A supplied code
 *    short-circuits the lookup and step 1 already passed, so the code always carries the geography (G99). A
 *    country found in step 2 is used again, with no second lookup. The handler hands in one lookup that this
 *    section shares with the WIS2 one, so an answer has one at most, a failed one included (G401). The
 *    resolver logs a failed lookup itself (G244). No lookup starts once the wait is over (G293).
 *
 * **The wait.** Steps 4 and 5 run under `runBoundedSection` with `MEASURED_SECTION_WAIT_MS`. A request
 * that is on its way then goes on, and its answer is cached for the next call. The reader gets `isOver`, so a
 * late answer starts no further request; without an elevation nobody waits, so it is over at once. The readers
 * of DWD, ARSO, CHMI, KNMI, MET Norway and Trentino also get the elevation as a promise, because they choose a station first; that settles only after `isOver`
 * tells the truth, so a reader that goes on sees the end. The handler
 * says so too when the main request fails, so a lookup that is still open then starts no read.
 *
 * **Logs.** The service logs and marks each request failure (`loggedFailure.ts`); this module warns only for a
 * failure nobody logged, with class and code only. No coordinate, station or URL in any log line.
 */

import type { UnitPreferences } from '../config/units.js';
import type { NominatimService } from '../services/nominatim.js';
import type { MeasuredProvider, MeasuredReadingsSource, StationReading } from '../types/measuredStation.js';
import { runBoundedSection } from '../utils/boundedSection.js';
import { resolveCountryCode, type CountryLookup } from '../utils/locationResolver.js';
import { logger, describeErrorForLogging } from '../utils/logger.js';
import { wasLogged } from '../utils/loggedFailure.js';
import {
  MEASURED_SECTION_WAIT_MS,
  fitsMainTemperature,
  formatMeasuredSection,
  isCodeOfProvider,
  isCodeOutside,
  measuredMaxAgeMs,
  measuredProvidersAt,
  selectMeasuredReading
} from '../utils/measuredNearby.js';
import { guessTimezoneFromCoords } from '../utils/timezone.js';

/** One reader for each provider; a test hands in plain fakes. */
export type MeasuredSources = Readonly<Record<MeasuredProvider, MeasuredReadingsSource>>;

/** Readings of which one can be shown, in the right country, with what the choice needs. */
export interface MeasuredInHand {
  provider: MeasuredProvider;
  readings: readonly StationReading[];
  latitude: number;
  longitude: number;
  elevationM: number;
  /** The temperature of the main answer in °C, unrounded and unchecked. */
  mainTemperatureC: unknown;
}

/** The providers whose reader chooses its station before it asks for readings, so it gets the elevation. */
const NEEDS_ELEVATION: ReadonlySet<MeasuredProvider> = new Set(['dwd', 'arso', 'chmi', 'knmi', 'metno', 'trentino']);

/** The `service` log field, as the services write it. */
const LOG_SERVICE: Readonly<Record<MeasuredProvider, string>> = {
  fmi: 'FMI',
  dmi: 'DMI',
  geosphere: 'GeoSphere',
  smhi: 'SMHI',
  meteoswiss: 'MeteoSwiss',
  dwd: 'DWD',
  arso: 'ARSO',
  chmi: 'CHMI',
  lvgmc: 'LVGMC',
  rmi: 'RMI',
  knmi: 'KNMI',
  // Not the names of the forecast and the radar nowcast.
  metno: 'MetNoStations',
  southtyrol: 'SouthTyrol',
  trentino: 'Trentino'
};

/** The field while the country is not known yet, so no provider is. */
function logServiceOf(provider: MeasuredProvider | undefined): string {
  return provider === undefined ? 'MeasuredNearby' : LOG_SERVICE[provider];
}

/** The zone of a provider whose country, or whose part of it with stations, has only one. */
const ONE_ZONE: Readonly<Partial<Record<MeasuredProvider, string>>> = {
  fmi: 'Europe/Helsinki',
  smhi: 'Europe/Stockholm',
  meteoswiss: 'Europe/Zurich',
  dwd: 'Europe/Berlin',
  arso: 'Europe/Ljubljana',
  chmi: 'Europe/Prague',
  lvgmc: 'Europe/Riga',
  rmi: 'Europe/Brussels',
  knmi: 'Europe/Amsterdam',
  // Svalbard keeps the time of the mainland.
  metno: 'Europe/Oslo',
  southtyrol: 'Europe/Rome',
  trentino: 'Europe/Rome'
};

/**
 * The zone of the printed times. Finland, Sweden, Switzerland, Germany, Slovenia, Czechia, Latvia, Belgium, the
 * Netherlands, Norway and Italy have one each, and the country is confirmed before any text is made (G400).
 * The lookup by coordinates is coarse at a border: it puts the Finnish village of Kilpisjärvi in Norway, an
 * hour behind the main report, and the Latvian village of Indra in Belarus, an hour ahead.
 */
function timezoneOf(provider: MeasuredProvider, latitude: number, longitude: number): string {
  return ONE_ZONE[provider] ?? guessTimezoneFromCoords(latitude, longitude);
}

/** One line when the temperature rule changed the choice. No station and no place, only how far apart they are. */
function logPassedOver(provider: MeasuredProvider, nearestC: number, mainTemperatureC: unknown): void {
  if (typeof mainTemperatureC !== 'number') return;
  logger.info('Measured station passed over: temperature far from the main answer', {
    service: LOG_SERVICE[provider],
    differenceC: Math.round(Math.abs(nearestC - mainTemperatureC))
  });
}

function warnOmitted(provider: MeasuredProvider | undefined, error: unknown): void {
  if (wasLogged(error)) return;
  const described = describeErrorForLogging(error);
  logger.warn('Measured station section omitted', {
    service: logServiceOf(provider),
    reason: 'section',
    errorClass: described.name,
    ...(described.code !== undefined ? { code: described.code } : {})
  });
}

/**
 * Starts the read for a point, or returns `undefined` when no provider is asked.
 *
 * @param resolvedCountryCode The place's country code when the resolver already knows it (saved or geocoded
 *   location), in any casing.
 * @param lookupCountry The country of the point by its coordinates, for sections that share one lookup. Called only
 *   when no code is known. Default a lookup of its own.
 * @returns A function to call once, when the main answer is there, with its elevation and its unrounded temperature
 *   in °C. Without a temperature the rule about it does not apply. When the main request fails, call it with
 *   `undefined`: that ends the section and stops every further request of it.
 */
export function startMeasuredNearby(
  sources: MeasuredSources,
  nominatimService: NominatimService | undefined,
  latitude: number,
  longitude: number,
  resolvedCountryCode: string | undefined,
  lookupCountry: CountryLookup = () =>
    resolveCountryCode(undefined, latitude, longitude, nominatimService)
): ((elevationM: unknown, mainTemperatureC?: unknown) => Promise<MeasuredInHand | null>) | undefined {
  // 1. Box pre-gate: routing only, never a rendered claim (G53).
  // 2. A known country leaves its own provider, or none, which sends nothing.
  const candidates = measuredProvidersAt(latitude, longitude).filter((id) => !isCodeOutside(resolvedCountryCode, id));
  if (candidates.length === 0) return undefined;
  // One box: its provider is asked at once. Several: undefined until the country is known.
  let provider = candidates.length === 1 ? candidates[0] : undefined;
  let knownCode = resolvedCountryCode;

  // Not over before the wait has started: a slow main answer does not stop the read.
  let isOver = (): boolean => false;
  let giveElevation: (elevationM: unknown) => void = () => undefined;
  // Set before the elevation is given, and read only after it.
  let modelC: unknown;
  const elevation = new Promise<unknown>((resolve) => {
    giveElevation = resolve;
  });
  // The async frame turns a synchronous throw into a rejection.
  const pending = (async (): Promise<StationReading[]> => {
    if (provider === undefined) {
      const { countryCode } = await lookupCountry();
      const own = candidates.find((id) => isCodeOfProvider(countryCode, id));
      if (own === undefined || countryCode === null || isOver()) return [];
      provider = own;
      knownCode = countryCode;
    }
    return NEEDS_ELEVATION.has(provider)
      ? sources[provider].getReadingsNear(latitude, longitude, () => isOver(), elevation, (temperatureC) =>
          fitsMainTemperature(temperatureC, modelC)
        )
      : sources[provider].getReadingsNear(latitude, longitude, () => isOver());
  })();
  // A main request that fails abandons this one, so its rejection is handled from the start.
  pending.catch(() => undefined);

  return async (elevationM, mainTemperatureC) => {
    // 3. No elevation, no choice.
    if (typeof elevationM !== 'number' || !Number.isFinite(elevationM)) {
      isOver = () => true;
      giveElevation(undefined);
      return null;
    }

    let inHand: MeasuredInHand | null = null;
    // The helper races texts, so readings in hand are a word that is never shown.
    const outcome = await runBoundedSection(
      MEASURED_SECTION_WAIT_MS,
      async (state) => {
        isOver = () => state.isOver();
        modelC = mainTemperatureC;
        giveElevation(elevationM);
        const readings = await pending;
        // No provider for the country: nothing was asked.
        if (provider === undefined) return '';
        const maxAgeMs = measuredMaxAgeMs(provider);
        // 4. Against the clock as it is now, after the answer. None: no country lookup.
        const nowMs = Date.now();
        const chosen = selectMeasuredReading(readings, latitude, longitude, elevationM, nowMs, mainTemperatureC, maxAgeMs);
        if (state.isOver()) return '';
        const nearest = selectMeasuredReading(readings, latitude, longitude, elevationM, nowMs, undefined, maxAgeMs);
        if (nearest !== null && nearest.stationId !== chosen?.stationId) {
          logPassedOver(provider, nearest.temperatureC, mainTemperatureC);
        }
        if (chosen === null) return '';
        // 5. The country, a positive test. The resolver warns on a failed lookup itself.
        const { countryCode } = await (knownCode
          ? resolveCountryCode(knownCode, latitude, longitude, nominatimService)
          : lookupCountry());
        // The lookup can end past the limit, before the timer has run (G293).
        if (state.isOver() || !isCodeOfProvider(countryCode, provider)) return '';
        inHand = { provider, readings, latitude, longitude, elevationM, mainTemperatureC };
        return 'in hand';
      },
      (error) => warnOmitted(provider, error),
      () => logger.info('Measured station section omitted: wait expired', { service: logServiceOf(provider) })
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
export function measuredNearbyText(inHand: MeasuredInHand | null, prefs: UnitPreferences, nowMs: number): string {
  if (inHand === null) return '';
  const { provider, readings, latitude, longitude, elevationM, mainTemperatureC } = inHand;
  try {
    const maxAgeMs = measuredMaxAgeMs(provider);
    const reading = selectMeasuredReading(readings, latitude, longitude, elevationM, nowMs, mainTemperatureC, maxAgeMs);
    if (reading === null) return '';
    return formatMeasuredSection(provider, reading, prefs, timezoneOf(provider, latitude, longitude));
  } catch (error) {
    warnOmitted(provider, error);
    return '';
  }
}
