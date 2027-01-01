/**
 * Handler for get_current_conditions tool
 */

import { NOAAService } from '../services/noaa.js';
import { OpenMeteoService } from '../services/openmeteo.js';
import { NCEIService } from '../services/ncei.js';
import { AcisService } from '../services/acis.js';
import { AviationWeatherService } from '../services/aviationWeather.js';
import type { UsdmService } from '../services/usdm.js';
import type { DroughtOutlookSource } from '../services/cpcDroughtOutlook.js';
import type { NominatimService } from '../services/nominatim.js';
import { LocationStore } from '../services/locationStore.js';
import { GeocodingService } from '../services/geocoding.js';
import {
  resolveCountryCode,
  resolveLocationAsync,
  formatLocationLine,
  prependLocationLine,
  prependCriticalAlertBanner,
  type CountryLookup
} from '../utils/locationResolver.js';
import { resolveCriticalAlertBanner, carryCriticalAlertBannerOnError } from './criticalAlertBanner.js';
import { resolveDroughtLine } from './droughtMonitorLine.js';
import { resolveDroughtOutlookLine } from './droughtOutlookLine.js';
import { fetchSnowpackSection, type SnowpackSource } from './snowpackSection.js';
import { buildSingaporeSection, type SingaporeReadingsSource } from './singaporeSection.js';
import { buildSwobSection, type SwobReadingsSource } from './swobSection.js';
import { startWis2Nearby, wis2NearbyText, type Wis2ReadingsSource } from './wis2NearbySection.js';
import { measuredNearbyText, startMeasuredNearby, type MeasuredSources } from './measuredNearbySection.js';
import { validateOptionalBoolean, validateSource, CURRENT_CONDITIONS_SOURCES } from '../utils/validation.js';
import { convertToFahrenheit } from '../utils/temperatureConversion.js';
import { resolveUnitPreferences, UnitArgs } from '../utils/unitPreferences.js';
import {
  formatTemperatureQV,
  formatWindSpeedQV,
  formatPressureQV,
  formatVisibilityQV,
  visibilityDisplayValue,
  formatHeightFromFt,
  formatPrecipFromMm,
  precipitationDisplayValue,
  formatPressureFromPa,
  formatTemperatureFromC,
  convertTemperatureFromC,
  formatDistanceFromKm,
  formatElevationFromM,
  convertWindFromMps,
  convertDistanceFromKm,
  temperatureLabel,
  windSpeedLabel,
  precipitationLabel,
  distanceLabel,
  withLabel,
  formatSnowfallDepth,
  snowfallToPrecipUnit,
} from '../utils/unitFormat.js';
import { isInUS } from '../utils/geography.js';
import {
  FAR_MAX_KM,
  FRESH_MAX_AGE_MINUTES,
  SEARCH_TIERS,
  isSearchDone,
  pickNearestStation,
  METAR_MAX_ROWS,
  STALE_MAX_AGE_MINUTES,
  parseVisibilityMiles,
  parseWindDirection,
  type StationPick
} from '../utils/metarStation.js';
import { KM_PER_ARC_DEGREE, sphericalCapBoxes } from '../utils/tafForecast.js';
import type { MetarObservation } from '../types/aviationWeather.js';
import {
  windDirectionFromDegrees,
  relativeHumidityFromDewpoint,
  celsiusToFahrenheit,
  fahrenheitToCelsius,
  kphToMph,
  mpsToMph,
  knotsToMph,
  metersToMiles,
  metersToFeet,
  extractValue
} from '../utils/units.js';
import { finiteOrNull, finiteSampleAt } from '../utils/finiteSample.js';
import {
  calculateWindChillF,
  getFrostbiteRisk,
  calculateSimplifiedWbgtF,
  getWbgtCategory,
  wbgtSunExposure,
  type SunExposure
} from '../utils/thermalStress.js';
import { isSunUp } from '../utils/astronomy.js';
import { coldRainNowLine } from '../utils/precipType.js';
import { milesToKm } from '../utils/distance.js';
import {
  OFFICE_STATION_BUDGET_MS,
  OFFICE_STATION_RESERVE_MS,
  isReportOfStation,
  otherStationOf,
  isUsableOfficeTemperature,
  officeReportAge,
  officeStationNote,
  stationDistanceKm,
  stationElevationM
} from '../utils/officeStations.js';
import { DataNotFoundError, InvalidLocationError, ServiceUnavailableError } from '../errors/ApiError.js';
import { logger, redactCoordinatesForLogging, describeErrorForLogging } from '../utils/logger.js';
import {
  isObservationCoreEmpty,
  isUsableObservationMember,
  pickUsableObservation,
  readableObservation
} from '../utils/observationCore.js';
import { cloudsFromRawReport, gustFromRawReport, observationFromRawReport, withRawValues } from '../utils/rawObservation.js';
import {
  isNoaaProductFailure,
  noNearbyStationError,
  noOfficeReadingError,
  officeStationsUnreadableError
} from '../utils/noaaProductFailure.js';
import {
  HOURLY_PRECIPITATION_BUDGET_MS,
  HOURLY_PRECIPITATION_RESERVE_MS,
  HOURLY_PRECIPITATION_ROWS,
  isHourlyReport,
  isSilentOnPrecipitation,
  needsHourlyPrecipitation,
  observedPrecipitationMm,
  pickHourlyPrecipitation
} from '../utils/hourlyPrecipitation.js';
import { hasText } from '../utils/noaaForecastPeriod.js';
import { singleLineText } from '../utils/upstreamText.js';
import { remainingToolBudgetMs, runWithToolBudget } from '../utils/toolBudget.js';
import { UnitPreferences } from '../config/units.js';
import { DisplayThresholds } from '../config/displayThresholds.js';
import { displayValue } from '../utils/displayBanding.js';
import { isSignificantGust } from '../utils/gustRule.js';
import { gridpointToDisplayUnit } from '../utils/gridpointSeries.js';
import {
  getHainesCategory,
  getGrasslandFireDangerCategory,
  getRedFlagCategory,
  getCurrentFireWeatherValue,
  formatMixingHeight,
  interpretTransportWind,
  NO_NWS_FIRE_INDEX_LINE,
  calculateFosbergIndex,
  getFosbergCategory,
  describeVpd,
  describeTopsoilMoisture,
  isWaterCellSoil,
  TOPSOIL_WATER_CELL_TEXT
} from '../utils/fireWeather.js';
import { extractSnowDepth, formatSnowData, hasWinterWeather } from '../utils/snow.js';
import {
  clockZoneOfAnswer,
  formatInTimezone,
  formatInTimezoneWithZone,
  guessTimezoneFromCoords,
  getTimezoneAbbreviation,
  isValidTimezone,
  formatObservationAge
} from '../utils/timezone.js';
import { presentZone } from '../utils/zoneRules.js';
import { renderNormalsSection, composeClimateSection, getDateComponents } from '../utils/normals.js';
import { getRecordsLine } from '../utils/records.js';
import type { ListedStation, ObservationResponse, QuantitativeValue } from '../types/noaa.js';
import { toolText } from '../utils/toolMention.js';

interface CurrentConditionsArgs extends UnitArgs {
  latitude?: number;
  longitude?: number;
  location_name?: string;
  city_name?: string;
  include_fire_weather?: boolean;
  include_normals?: boolean;
  source?: 'auto' | 'noaa' | 'openmeteo' | 'metar';
}

/** METAR reports wind in knots; every project converter takes m/s. */
const KNOTS_TO_MPS = 0.514444;

/** Printed under the header when the NOAA observation shown has an empty core. */
const noCoreReadingsNote = (): string =>
  'ℹ️ **This station observation has no readable temperature, dew point, wind speed or barometric pressure.**' +
  toolText(' For an airport report, call get_current_conditions with source "metar".');

/**
 * Stands for the temperature when the report has other readings but not this one. It names no tool, because
 * `get_weather_summary` shows it too and takes the same `source`.
 */
const NO_TEMPERATURE_LINE =
  '**Temperature:** NWS gives no readable value for this report. For a model value at your place, use `source: "openmeteo"`.';

/** Stands for the wind in the same way. NWS can leave out a wind that the raw text has, so it says whose gap it is. */
const NO_WIND_LINE = '**Wind:** NWS gives no readable wind speed for this report';

/** Printed under the header when the report holds nothing at all on rain or snow (`isSilentOnPrecipitation`). */
const SILENT_ON_PRECIPITATION_NOTE =
  '**Rain or snow:** not in the report of this station. This does not mean that it is dry.';

/** Printed under the header when the values shown were read from the raw text of the station's report. */
const rawReportNote = (withDewpoint: boolean): string =>
  '*NWS gives no decoded values for this station report. The temperature' +
  (withDewpoint ? ', dew point, humidity' : '') +
  ', wind and pressure below are read from the raw text of the same report; NWS may not have checked them.*';

/** Printed under the header when the report shown is dated later than the clock (`aheadOfClockText`). */
const AHEAD_OF_CLOCK_WARNING =
  "\n⚠️ **This observation is dated later than this computer's clock**, so its age is unknown. " +
  "The report's time or the clock is wrong. The observation may be old.\n";

/**
 * What stands in place of the age of a report that is dated later than the clock, or `null` when the
 * report is within the allowed clock skew. Past that, the report's time or this computer's clock is
 * wrong, and the server cannot tell which. So only the words change, never the station or its values.
 */
function aheadOfClockText(timestamp: string, nowMs: number): string | null {
  if (officeReportAge(timestamp, nowMs) !== 'future') {
    return null;
  }
  const aheadMinutes = Math.round((Date.parse(timestamp) - nowMs) / 60000);
  return `${formatObservationAge(aheadMinutes).replace(/ ago$/, '')} ahead of this computer's clock`;
}

/** Note shown when an auto-routed NOAA request falls back to Open-Meteo. */
const NOAA_FALLBACK_NOTE =
  '*NOAA does not cover this location; showing Open-Meteo model data instead.*';

/**
 * Note shown when an auto-routed point resolved at NOAA (`/points` answered)
 * but the station list then failed with a 404 or other 4xx, and Open-Meteo
 * answered instead.
 *
 * The point resolved, so NOAA covers it: the coverage note would be a false
 * claim here (G53). Chosen only when `NOAAService` marked the error as a
 * product failure (`src/utils/noaaProductFailure.ts`).
 */
const NOAA_CURRENT_FAILURE_NOTE =
  '*NOAA could not provide its current observations for this location; showing Open-Meteo model data instead.*';

/**
 * Insert a note line directly under the output's top heading (first line),
 * keeping the heading itself as the first thing the client renders.
 */
function insertNoteAfterHeading(text: string, note: string): string {
  const newline = text.indexOf('\n');
  if (newline === -1) {
    return `${text}\n\n${note}\n`;
  }
  // The remainder starts with the original newline(s), so no trailing \n here.
  return `${text.slice(0, newline)}\n\n${note}${text.slice(newline)}`;
}

/**
 * The county's drought line and, with an outlook source, NOAA's drought outlook at the point: those
 * that are not empty, with an empty line between them. Never rejects. Both start in this one
 * synchronous run, so they share the county lookup.
 */
function startDroughtLines(
  usdmService: UsdmService,
  droughtOutlook: DroughtOutlookSource | undefined,
  latitude: number,
  longitude: number,
  countryCode: string | undefined
): Promise<string> {
  const countyLine = resolveDroughtLine(usdmService, latitude, longitude, countryCode);
  if (!droughtOutlook) return countyLine;
  const outlookLine = resolveDroughtOutlookLine(droughtOutlook, usdmService, latitude, longitude, countryCode);
  return Promise.all([countyLine, outlookLine]).then((lines) => lines.filter((line) => line !== '').join('\n\n'));
}

/**
 * The drought line's one suffix, written once for every fire-weather section:
 * `\n<line>\n` when the line resolved, nothing otherwise. Removing that exact
 * suffix restores the output without it (GD8).
 */
async function droughtLineSuffix(droughtLine?: Promise<string>): Promise<string> {
  const line = droughtLine ? await droughtLine : '';
  return line ? `\n${line}\n` : '';
}

/**
 * Can a gust with no wind speed beside it have a line of its own? Only in a unit that NWS uses, because the formatter
 * reads any other as m/s, and only when the figure as printed is a number above 0.
 */
function isGustToShow(gust: QuantitativeValue | undefined, prefs: UnitPreferences): gust is QuantitativeValue {
  if (gust?.value == null || !/:(?:km_h|m_s)-1$/.test(gust.unitCode)) {
    return false;
  }
  const printed = parseFloat(formatWindSpeedQV(gust, prefs));
  return Number.isFinite(printed) && printed > 0;
}

export async function handleGetCurrentConditions(
  args: unknown,
  noaaService: NOAAService,
  openMeteoService: OpenMeteoService,
  nceiService: NCEIService,
  locationStore: LocationStore,
  geocodingService: GeocodingService,
  acisService?: AcisService,
  aviationWeatherService?: AviationWeatherService,
  criticalAlertBanner?: boolean,
  usdmService?: UsdmService,
  snotelService?: SnowpackSource,
  neaService?: SingaporeReadingsSource,
  nominatimService?: NominatimService,
  swobService?: SwobReadingsSource,
  measuredSources?: MeasuredSources,
  droughtOutlook?: DroughtOutlookSource,
  wis2Service?: Wis2ReadingsSource
): Promise<{ content: Array<{ type: string; text: string }> }> {
  // An unknown `source` is refused first, before the location lookup and before
  // the drought promise, so a refused request makes no request at all.
  const validatedSource = validateSource(
    (args as CurrentConditionsArgs | undefined)?.source,
    CURRENT_CONDITIONS_SOURCES,
    'get_current_conditions'
  );

  // Resolve location from coordinates, a saved location name, or a geocoded city name
  const resolved = await resolveLocationAsync(args as CurrentConditionsArgs, locationStore, geocodingService);
  const { latitude, longitude } = resolved;
  const includeFireWeather = validateOptionalBoolean(
    (args as CurrentConditionsArgs)?.include_fire_weather,
    'include_fire_weather',
    false
  );
  const includeNormals = validateOptionalBoolean(
    (args as CurrentConditionsArgs)?.include_normals,
    'include_normals',
    false
  );
  const prefs = resolveUnitPreferences(args as CurrentConditionsArgs);

  // The drought lines (the county's figures, and NOAA's outlook at the point)
  // depend only on the place, so they are started once here, after validation
  // and before the source arms, and overlap the observation fetch. They are not
  // awaited here: each fire-weather section awaits the one text at its append
  // site. `startDroughtLines` never rejects, so a failed observation that
  // abandons this promise cannot leave an unhandled rejection.
  const droughtPromise = includeFireWeather && usdmService
    ? startDroughtLines(usdmService, droughtOutlook, latitude, longitude, resolved.country_code)
    : undefined;

  // Get source preference or auto-detect (US = NOAA station observations,
  // elsewhere = Open-Meteo model data)
  const requestedSource = validatedSource ?? 'auto';
  const useNOAA = requestedSource === 'auto'
    ? isInUS(latitude, longitude)
    : requestedSource === 'noaa';

  // BLOCKER-1 (diff review): a life-threatening warning must not be suppressed
  // by a weather failure. Started here rather than awaited — every validation
  // above has already run, and the alert fetch now overlaps the observation
  // fetch instead of serialising ahead of it. `resolveCriticalAlertBanner`
  // never rejects (it is silent-omit by construction), so this promise is safe
  // to leave in flight across the observation's own error paths.
  const bannerPromise = criticalAlertBanner
    ? resolveCriticalAlertBanner(
        noaaService,
        resolved,
        guessTimezoneFromCoords(latitude, longitude),
        prefs.timeFormat
      )
    : undefined;

  // The SNOTEL snowpack section depends only on the place, so it starts here,
  // beside the banner, and overlaps the observation fetch. It is appended once,
  // below the path's footer, at the single return. `fetchSnowpackSection`
  // never rejects, so the error path below can abandon it safely. With no
  // service (the summary, every older caller) nothing is computed.
  const snowpackPromise = snotelService
    ? fetchSnowpackSection(snotelService, latitude, longitude, prefs, Date.now())
    : undefined;

  // The measured Singapore readings start here for the same reasons, on the same
  // terms: outside its box `buildSingaporeSection` requests nothing, it never
  // rejects, its own wait bounds it, and no service means nothing is computed.
  const singaporePromise = neaService
    ? buildSingaporeSection(neaService, nominatimService, latitude, longitude, resolved.country_code, prefs)
    : undefined;

  // The measured Canadian station reading starts here on the same terms: outside its
  // request box, or for a known country that is not Canada, `buildSwobSection` requests
  // nothing, it never rejects, and its own wait bounds it. The error path below
  // abandons it and does not wait for it.
  const swobPromise = swobService
    ? buildSwobSection(swobService, nominatimService, latitude, longitude, resolved.country_code, prefs)
    : undefined;

  // The country of the point, looked up at most once for the two sections below (G401): a place can be in the boxes
  // of both. Asked for only when one of them needs it, and remembered whatever it gave.
  let country: ReturnType<CountryLookup> | undefined;
  const lookupCountry: CountryLookup = () =>
    (country ??= resolveCountryCode(undefined, latitude, longitude, nominatimService));
  // The measured readings of the Nordic countries, Austria, Switzerland, Germany, Slovenia, Czechia,
  // Latvia, Belgium, the Netherlands and Norway start here on the same terms, but only where
  // Open-Meteo can answer: the choice of a station needs the elevation in its answer, and
  // compares the station's temperature with the one there. A METAR
  // report has none, and `noaa` has no coverage there, so neither sends a request.
  const finishMeasured = measuredSources && requestedSource !== 'metar' && requestedSource !== 'noaa'
    ? startMeasuredNearby(measuredSources, nominatimService, latitude, longitude, resolved.country_code, lookupCountry)
    : undefined;
  // The station reports of many other countries, through WIS2, on the same terms and with the same needs.
  const finishWis2 = wis2Service && requestedSource !== 'metar' && requestedSource !== 'noaa'
    ? startWis2Nearby(wis2Service, nominatimService, latitude, longitude, resolved.country_code, lookupCountry)
    : undefined;
  let elevationM: unknown;
  let mainTemperatureC: number | undefined;
  const onMainAnswer: OnMainAnswer = (elevation, temperatureC) => {
    elevationM = elevation;
    mainTemperatureC = temperatureC;
  };

  let output: string;
  try {
    if (requestedSource === 'metar') {
      // METAR is never auto-routed (D1): `auto` keeps its exact US-NOAA /
      // elsewhere-Open-Meteo semantics, and this arm is reached only on an
      // explicit request. A model estimate at the caller's coordinates and a
      // measurement at an airport 40 km away answer different questions.
      if (!aviationWeatherService) {
        throw new ServiceUnavailableError(
          'AviationWeather',
          'METAR station observations are not available in this server configuration.'
        );
      }
      output = await formatMetarCurrentConditions(
        aviationWeatherService,
        openMeteoService,
        nceiService,
        latitude,
        longitude,
        includeFireWeather,
        includeNormals,
        prefs,
        acisService,
        droughtPromise,
        resolved.country_code
      );
    } else if (useNOAA) {
      try {
        output = await formatNOAACurrentConditions(
          noaaService,
          openMeteoService,
          nceiService,
          latitude,
          longitude,
          includeFireWeather,
          includeNormals,
          prefs,
          acisService,
          droughtPromise,
          resolved.country_code,
          // A forced source has no fallback to leave time for
          requestedSource === 'noaa' ? 0 : undefined
        );
      } catch (error) {
        // The US bounding boxes overrun the border (Toronto, Vancouver, Windsor
        // all sit inside them), so auto-routed points NOAA rejects fall back to
        // Open-Meteo instead of erroring. NOAA maps the coverage 404 ("Unable to
        // provide data for requested point") to DataNotFoundError and other 4xx
        // to InvalidLocationError — both are non-retryable "NOAA can't serve
        // this request" failures, so both fall back. Transient failures
        // (RateLimitError, ServiceUnavailableError, network) still propagate,
        // and explicit source="noaa" keeps its error contract.
        //
        // An error NOAAService marked (`isNoaaProductFailure`) is a product
        // failure, not a coverage rejection: the point resolved and the station
        // list then failed, was damaged or named no station. It falls back the same way, but its note says NOAA
        // could not provide its current observations (G53), and the log line
        // gains `noaaStage: 'product'`; an unmarked error logs exactly what it did.
        if (
          requestedSource !== 'auto' ||
          !(error instanceof DataNotFoundError || error instanceof InvalidLocationError)
        ) {
          throw error;
        }
        const productFailure = isNoaaProductFailure(error);
        logger.warn('NOAA rejected auto-routed location; falling back to Open-Meteo', {
          ...redactCoordinatesForLogging(latitude, longitude),
          fallback: true,
          ...(productFailure ? { noaaStage: 'product' } : {})
        });
        output = insertNoteAfterHeading(
          await formatOpenMeteoCurrentConditions(
            openMeteoService,
            nceiService,
            latitude,
            longitude,
            includeFireWeather,
            includeNormals,
            prefs,
            acisService,
            droughtPromise,
            resolved.country_code,
            onMainAnswer
          ),
          productFailure ? NOAA_CURRENT_FAILURE_NOTE : NOAA_FALLBACK_NOTE
        );
      }
    } else {
      output = await formatOpenMeteoCurrentConditions(
        openMeteoService,
        nceiService,
        latitude,
        longitude,
        includeFireWeather,
        includeNormals,
        prefs,
        acisService,
        droughtPromise,
        resolved.country_code,
        onMainAnswer
      );
    }
  } catch (error) {
    // No main answer, so no measured section either: a read of it that has not started yet never does.
    void finishMeasured?.(undefined);
    void finishWis2?.(undefined);
    // The observation failed, but the banner may still have resolved. Carry it
    // on the error so the dispatch's single error-rendering site can show the
    // warning above the failure message, with the place that a name was matched
    // to below it. With no banner the original error is rethrown untouched: the
    // place alone is never added.
    const errorBanner = bannerPromise ? await bannerPromise : '';
    throw carryCriticalAlertBannerOnError(error, errorBanner ? errorBanner + formatLocationLine(resolved) : '');
  }

  // The wait for the measured reading starts with the main answer, and not after the
  // sections below, which have waits of their own. It never rejects.
  const measuredPromise = finishMeasured?.(elevationM, mainTemperatureC);
  const wis2Promise = finishWis2?.(elevationM, mainTemperatureC);

  // The flag check gated the fetch at the start (before any await), so an
  // absent flag adds no latency to the no-op path. The banner is prepended
  // last — outermost, above the `**Location:**` line this wraps — because a
  // life-threatening warning outranks knowing which place it is about. This
  // single return is shared by every source arm (NOAA, Open-Meteo, and the
  // METAR arm which falls through to it), so wrapping it here covers all three
  // by construction.
  const banner = bannerPromise ? await bannerPromise : '';

  // Below the footer, and inside the location line and the banner, which stay on top.
  const snowpack = snowpackPromise ? await snowpackPromise : '';
  if (snowpack) {
    output += `${snowpack}\n`;
  }

  // The estimates above stay as they are; the measured readings follow them.
  const singapore = singaporePromise ? await singaporePromise : '';
  if (singapore) {
    output += `\n${singapore}\n`;
  }

  const swob = swobPromise ? await swobPromise : '';
  if (swob) {
    output += `\n${swob}\n`;
  }

  // Last, so that the age is tested against the clock after every wait (G385).
  const measuredInHand = measuredPromise ? await measuredPromise : null;
  const wis2InHand = wis2Promise ? await wis2Promise : null;
  const measured = measuredNearbyText(measuredInHand, prefs, Date.now());
  if (measured) {
    output += `\n${measured}\n`;
  }
  // Never beside the section above: no country has both.
  const wis2 = wis2NearbyText(wis2InHand, prefs, Date.now());
  if (wis2) {
    output += `\n${wis2}\n`;
  }

  return prependCriticalAlertBanner(prependLocationLine({
    content: [
      {
        type: 'text',
        text: output
      }
    ]
  }, resolved), banner);
}

/**
 * What the frostbite line names as the value it was computed from (D4/D5).
 *
 * - `'shown'` — a `Feels Like (Wind Chill)` line above already displays it
 * - `'windChill'` — a real wind chill the line must echo itself
 * - `'airTempCalm'` — measured wind below the formula's 3 mph floor, so the
 *   carve-out substituted the air temperature; named as an air temperature
 *   rather than dressed up as a wind chill it is not
 * - `'airTempNoWind'` — wind was never reported. Distinct from `'airTempCalm'`
 *   because claiming "calm air" from a missing measurement asserts a fact
 *   nobody observed, and the substituted air temperature understates the risk
 *   whenever it is in fact windy — so the line says wind is unknown and that
 *   the time could be shorter.
 */
type FrostbiteBasis = 'shown' | 'windChill' | 'airTempCalm' | 'airTempNoWind';

/**
 * The cold value the frostbite line reads when no wind chill was published.
 * A computed chill wins. With no computed chill, the air temperature stands in
 * only where it is honest: wind below the formula's 3 mph floor (calm air), or
 * wind never reported (the line then says so). Wind at or above the floor with
 * a refused chill (an overflow) is neither, so the cold side gets `null`.
 */
function coldValueWhenUncomputed(
  computed: number | null,
  tempF: number,
  windMph: number | null
): number | null {
  if (computed !== null) return computed;
  if (windMph === null || windMph < 3) return tempF;
  return null;
}

/**
 * Render a fixed-°F value in the caller's preferred temperature unit.
 *
 * The thermal-stress indices are computed on fixed °F (so the band is
 * identical regardless of unit preferences), but any value echoed into the
 * output has to be shown in the caller's unit like every other temperature.
 */
function formatFahrenheitInPrefs(valueF: number, prefs: UnitPreferences): string | null {
  // A value finite in °F can overflow on the way to °C, (f − 32) × 5 past
  // Number.MAX_VALUE; `null` tells the caller to omit the line.
  const shown = finiteOrNull(prefs.temperature === 'C' ? fahrenheitToCelsius(valueF) : valueF);
  if (shown === null) return null;
  return `${Math.round(shown)}${temperatureLabel(prefs)}`;
}

/**
 * The QuantitativeValue to hand `formatTemperatureQV`, or `undefined` when the
 * value it would print is not finite, so the formatter takes its own absent
 * path (`N/A`) and the caller can omit an optional line. Mirrors the
 * formatter's arithmetic (a `degF` value goes through °C, then to the caller's
 * unit), because a published °F value can overflow on that round trip.
 */
function displayableTemperatureQV(
  qv: QuantitativeValue | undefined,
  prefs: UnitPreferences
): QuantitativeValue | undefined {
  const value = extractValue(qv);
  if (value === null) return qv;
  const celsius = qv?.unitCode?.includes('degF') ? ((value - 32) * 5) / 9 : value;
  return finiteOrNull(convertTemperatureFromC(celsius, prefs)) === null ? undefined : qv;
}

/**
 * A Celsius value as display text in the caller's unit (`formatTemperatureFromC`'s
 * form), or `null` when the converted value is not finite.
 */
function temperatureFromCText(celsius: number, prefs: UnitPreferences): string | null {
  const shown = finiteOrNull(convertTemperatureFromC(celsius, prefs));
  return shown === null ? null : formatTemperatureFromC(celsius, prefs);
}

/** The WBGT line's caveat when nothing says the full-sun assumption fails. */
const WBGT_FULL_SUN_CAVEAT =
  '*Estimated from temperature and humidity assuming full sun; thresholds vary with acclimatization.*';

/**
 * The WBGT line's caveat when the source reports the sun down or the sky
 * overcast at observation time. "At observation time", not "now": a NOAA
 * observation can be hours old and the Open-Meteo value is a model step.
 */
const WBGT_SUN_CAVEATS: Record<'night' | 'overcast', string> = {
  night:
    '*Estimated from temperature and humidity assuming full sun, but the sun was down at observation time, so actual heat stress is likely lower than estimated. Thresholds vary with acclimatization.*',
  overcast:
    '*Estimated from temperature and humidity assuming full sun, but the sky was overcast at observation time, so actual heat stress is likely lower than estimated. Thresholds vary with acclimatization.*'
};

/**
 * Render the thermal-stress safety lines shared by all three current-conditions
 * paths (NOAA, Open-Meteo, METAR) (design D4/D5): frostbite time-to-onset on the cold side, an
 * estimated WBGT exertion band on the hot side.
 *
 * Both bands are computed from the **rounded** display value, so the number
 * shown and the band naming it can never disagree at an edge (the v1.20.0
 * fire-weather lesson). The two gates are mutually exclusive by construction
 * — the cold line needs an effective wind chill at or below -18 °F, the hot
 * line an air temperature at or above 80 °F.
 *
 * These lines are garnish, not contract: a missing input, an out-of-domain
 * value, or a `null` from any pure helper omits the line silently. There is
 * never a `⚠️ unavailable` note, and NaN never reaches the output.
 *
 * @param effectiveWindChillF Wind chill driving the frostbite band — the
 *   station-published value where there is one, otherwise the computed NA
 *   Wind Chill Index, otherwise (calm air, D4 carve-out) the air temperature
 * @param tempF Air temperature in °F, gating the WBGT computation
 * @param relativeHumidity Relative humidity in percent, or `null`
 * @param basis How the frostbite line states what it was computed from:
 *   `'shown'` when a `Feels Like (Wind Chill)` line above already displays it,
 *   `'windChill'` when the line must echo a real wind chill, `'airTempCalm'`
 *   when the calm-air carve-out substituted the air temperature — which is
 *   named as such rather than as a "wind chill", because it is not one
 * @param sunExposure Why the full-sun WBGT estimate probably overstates the
 *   stress at observation time (`'night'` / `'overcast'`), or `null`/absent
 *   when that is not known — which renders the unchanged caveat. It only
 *   selects the caveat; the band, number and action clause never change.
 */
function formatThermalStress(
  effectiveWindChillF: number | null,
  tempF: number,
  relativeHumidity: number | null,
  prefs: UnitPreferences,
  basis: FrostbiteBasis,
  sunExposure?: SunExposure
): string {
  let output = '';

  // Cold side: frostbite time-to-onset for exposed skin.
  if (effectiveWindChillF !== null) {
    const roundedWindChillF = Math.round(effectiveWindChillF);
    if (roundedWindChillF <= DisplayThresholds.thermalStress.showFrostbiteAtWindChillF) {
      const risk = getFrostbiteRisk(roundedWindChillF);
      // Every basis omits the line when the value cannot be displayed (plan fact 4).
      const shown = risk ? formatFahrenheitInPrefs(roundedWindChillF, prefs) : null;
      if (risk && shown !== null) {
        let lead = '';
        let trail = '';
        switch (basis) {
          case 'shown':
            trail = ' at this wind chill';
            break;
          case 'windChill':
            lead = `wind chill ${shown} — `;
            break;
          case 'airTempCalm':
            lead = `air temperature ${shown} in calm air — `;
            break;
          case 'airTempNoWind':
            lead = `air temperature ${shown}, wind not reported — `;
            trail = ', sooner if it is windy';
            break;
        }
        output += `🥶 **Frostbite risk (${risk.level}):** ${lead}exposed skin can freeze in ${risk.timeToFrostbite}${trail}. Cover all skin and limit time outdoors.\n`;
      }
    }
  }

  // Heat side: estimated WBGT exertion band. Gated on air temperature first
  // so no work happens on the cold side of the year (D6).
  if (tempF >= DisplayThresholds.temperature.showHeatIndex && relativeHumidity !== null) {
    const wbgtF = calculateSimplifiedWbgtF(tempF, relativeHumidity);
    if (wbgtF !== null) {
      const roundedWbgtF = Math.round(wbgtF);
      if (roundedWbgtF >= DisplayThresholds.thermalStress.showWbgtF) {
        const category = getWbgtCategory(roundedWbgtF);
        const shownWbgt = formatFahrenheitInPrefs(roundedWbgtF, prefs);
        if (category && shownWbgt !== null) {
          // The band descriptions are written as standalone sentences; here
          // the clause follows a dash mid-sentence.
          const action = category.description.charAt(0).toLowerCase() + category.description.slice(1);
          const caveat = (sunExposure ? WBGT_SUN_CAVEATS[sunExposure] : undefined) ?? WBGT_FULL_SUN_CAVEAT;
          output += `🥵 **Heat stress (${category.level}):** estimated WBGT ${shownWbgt} — ${action} ${caveat}\n`;
        }
      }
    }
  }

  return output;
}

/** Does this 200 body have a `properties` object to render? The type says yes; the body may not (G197). */
function hasPropertiesObject(observation: ObservationResponse): boolean {
  const properties: unknown = observation?.properties;
  return properties !== null && typeof properties === 'object' && !Array.isArray(properties);
}

/** Weather that hides the view and is no fog, mist or haze: any precipitation, smoke, dust, sand, ash or spray. */
const OTHER_OBSCURING_WEATHER = /DZ|RA|SN|SG|IC|PL|GR|GS|UP|FU|VA|DU|SA|PY|PO|SQ|SS|DS/;

/**
 * The word beside a visibility, or `''`. Low visibility alone does not tell the cause, so fog, mist or haze is not
 * named when the weather of the same report gives another cause and not that one. With no weather in the report the
 * number alone decides.
 */
function visibilityWord(miles: number, presentWeather: unknown): string {
  const { denseFog, fog, hazeMist, clear } = DisplayThresholds.visibility;
  if (miles >= clear) return 'clear';
  if (!(miles < hazeMist)) return '';
  const codes = (Array.isArray(presentWeather) ? (presentWeather as unknown[]) : [])
    .map(entry => (entry as { rawString?: unknown } | null)?.rawString)
    // `VC` is weather near the station, not at it
    .filter((code): code is string => typeof code === 'string' && !code.includes('VC'));
  const isFog = codes.some(code => /FG|BR/.test(code));
  const isHaze = codes.some(code => code.includes('HZ'));
  const isOther = codes.some(code => OTHER_OBSCURING_WEATHER.test(code));
  if (miles < fog) {
    if (!isFog && (isHaze || isOther)) return '';
    return miles < denseFog ? 'dense fog' : 'fog';
  }
  return isOther && !isFog && !isHaze ? '' : 'haze/mist';
}

/** Half of 0.01 in, the smallest amount a US station can report. NWS sometimes sends a trace as 0.1 mm. */
const TRACE_BELOW_MM = 0.127;

/**
 * One line of the NOAA path's Recent Precipitation section, or an empty string
 * when the report holds no usable amount for the period.
 *
 * An amount that would print as 0 reads `trace`. A US station sends no value
 * when it was dry; for a trace it sends `P0000` (last hour) or `60000` (3 and
 * 6 hours), and the NWS API turns both into 0. The test is on the number as it
 * prints in the caller's unit, so an amount too small to show is a trace too,
 * and so is one under TRACE_BELOW_MM, which no station can measure.
 */
function formatObservedPrecipitation(
  label: string,
  quantity: QuantitativeValue | undefined,
  prefs: UnitPreferences
): string {
  const mm = observedPrecipitationMm(quantity);
  if (mm === null) return '';
  const amount = mm < TRACE_BELOW_MM || precipitationDisplayValue(mm, prefs) === 0 ? 'trace' : formatPrecipFromMm(mm, prefs);
  return `**${label}:** ${amount}\n`;
}

/**
 * The amount lines of the station's last hourly report with its age, or `null`. Garnish:
 * one request with no retry and a short limit, only while the tool call has ample time for what comes
 * after it, and every failure leaves the answer as it was. Each line names the time its period ended,
 * so none can be read as "now".
 * `null` says nothing about whether it was dry.
 *
 * `beforeMs` is given when the report shown has an amount of its own, which counts from the last hourly
 * report. The report and the list are cached apart, so either can be the older one: an hourly report that is
 * not earlier, or more than an hour earlier, is not the one its amount counts from.
 */
async function hourlyPrecipitation(
  noaaService: NOAAService,
  stationId: string,
  timezone: string,
  prefs: UnitPreferences,
  beforeMs?: number
): Promise<{ lines: string; age: string } | null> {
  const leftMs = remainingToolBudgetMs() ?? Infinity;
  if (leftMs <= HOURLY_PRECIPITATION_BUDGET_MS + HOURLY_PRECIPITATION_RESERVE_MS) return null;
  try {
    const list = await runWithToolBudget(HOURLY_PRECIPITATION_BUDGET_MS, () =>
      noaaService.getObservations(stationId, undefined, undefined, HOURLY_PRECIPITATION_ROWS, 0)
    );
    const features: unknown = list?.features;
    if (!Array.isArray(features)) {
      throw new TypeError('The observation list has no features array');
    }
    // Read now, not before the requests: the age limit is on the time of the answer
    const nowMs = Date.now();
    const hourly = pickHourlyPrecipitation(features, nowMs, stationId);
    if (hourly === null) return null;
    const hourlyMs = Date.parse(hourly.timestamp);
    if (beforeMs !== undefined && (hourlyMs >= beforeMs || beforeMs - hourlyMs > 3_600_000)) return null;
    const end = formatInTimezoneWithZone(hourly.timestamp, timezone, 'medium', prefs.timeFormat);
    const age = formatObservationAge(Math.round((nowMs - hourlyMs) / 60000));
    const lines =
      formatObservedPrecipitation(`Hour to ${end}`, hourly.lastHour, prefs) +
      formatObservedPrecipitation(`3 hours to ${end}`, hourly.last3Hours, prefs) +
      formatObservedPrecipitation(`6 hours to ${end}`, hourly.last6Hours, prefs);
    return { lines, age };
  } catch (error) {
    logger.info('NOAA hourly precipitation lookup failed', {
      station: stationId,
      ...describeErrorForLogging(error)
    });
    return null;
  }
}

/**
 * Format current conditions from NOAA station observations (US locations).
 */
async function formatNOAACurrentConditions(
  noaaService: NOAAService,
  openMeteoService: OpenMeteoService,
  nceiService: NCEIService,
  latitude: number,
  longitude: number,
  includeFireWeather: boolean,
  includeNormals: boolean,
  prefs: UnitPreferences,
  acisService?: AcisService,
  droughtLine?: Promise<string>,
  countryCode?: string,
  fallbackReserveMs: number = OFFICE_STATION_RESERVE_MS
): Promise<string> {
  // One station-list fetch drives the freshness loop, the substitution note,
  // and the timezone — replacing the old getCurrentConditions wrapper call
  // plus a separate stations re-fetch for the clock (F2/D2).
  const stations = await noaaService.getStations(latitude, longitude);

  // An empty list is a fault at NWS (a list that failed or was damaged has thrown above). The forecast
  // office's own stations near the point stand in for it. These stations must earn their place: only a fresh report with a temperature is
  // shown, never the last resorts that a normal list allows. With `source: "auto"` a fallback can follow,
  // so their reads leave it its time; with `source: "noaa"` none can, and the caller passes a reserve of 0.
  const fromOffice = stations.features.length === 0;
  let listed: readonly ListedStation[] = stations.features;
  if (fromOffice) {
    const office = await noaaService.getOfficeStations(latitude, longitude, fallbackReserveMs);
    if (office.stations.length === 0) {
      throw office.failed ? officeStationsUnreadableError() : noNearbyStationError();
    }
    listed = office.stations;
  }

  const {
    staleWarningMinutes,
    staleAcceptanceMinutes,
    maxStationAttempts,
    emptyCoreSearchKm,
    emptyCoreSearchMs
  } = DisplayThresholds.currentConditions;
  const now = Date.now();

  interface ObservationCandidate {
    observation: ObservationResponse;
    station: ListedStation;
    /** `null` only on the undated candidate: its report has no readable time. */
    ageMinutes: number | null;
    /** Names of the fields `readableObservation` removed from this report. */
    unreadable: string[];
    /** See `StationReport.raw`. */
    raw: RawReport | null;
    /** The values of `observation` were read from its raw text. */
    fromRaw?: true;
  }

  interface RawReport {
    observation: ObservationResponse;
    unreadable: string[];
  }

  interface StationReport {
    observation: ObservationResponse;
    unreadable: string[];
    /**
     * The station's newest report with its values read from the raw text, when NWS decoded none of the
     * recent ones. It never takes part in the walk: it only fills an answer that has no reading.
     */
    raw: RawReport | null;
    /** The latest report had content but no readable time, before any list entry replaced it. */
    latestUndated: boolean;
  }

  // Our own field names, over every body the walk reads. Logged once, below.
  const unreadableFields = new Set<string>();

  // An office station's report must be its own and not from the future.
  const isOfficeReport = (obs: ObservationResponse, stationId: string): boolean =>
    isReportOfStation(obs?.properties, stationId) &&
    (!isUsableObservationMember(obs) || officeReportAge(obs.properties.timestamp, now) !== 'future');

  // Read one station's report. `null` means its latest observation could not be
  // fetched.
  const readReport = async (stationId: string): Promise<StationReport | null> => {
    let latest: ObservationResponse;
    try {
      latest = await noaaService.getLatestObservation(stationId);
    } catch {
      return null;
    }
    // A field with a wrong type is removed first, so a body whose core fields
    // are all unreadable counts as nulled below. The result is a copy when
    // anything was removed: the body is the cached one (G7).
    let { observation: obs, unreadable } = readableObservation(latest);
    unreadable.forEach(field => unreadableFields.add(field));
    // NWS can answer `observations/latest` 200 with every core field null
    // (G4), and a 200 body can have no readable time. Read the station's recent
    // list once and take its newest usable, dated entry; on any failure keep
    // the body. The list call is not a station attempt, and the substitute
    // keeps its own timestamp, so the age is the reading's true age.
    // The body itself may be null, whatever its type says (G197).
    // When no entry has decoded values, the raw text of those same entries is
    // read too, for an answer that finds no decoded reading anywhere.
    const nulled = isObservationCoreEmpty(obs?.properties);
    const latestDated: boolean = isUsableObservationMember(obs);
    const latestUndated = !latestDated && hasPropertiesObject(obs);
    let raw: RawReport | null = null;
    if (nulled || !latestDated) {
      try {
        const list = await noaaService.getObservations(stationId, undefined, undefined, 3);
        const members: unknown = list?.features;
        const entries = (Array.isArray(members) ? (members as unknown[]) : [])
          .filter(isUsableObservationMember)
          .filter(entry => !fromOffice || isOfficeReport(entry, stationId))
          .map(readableObservation);
        entries.forEach(entry => entry.unreadable.forEach(field => unreadableFields.add(field)));
        const usable = pickUsableObservation(entries.map(entry => entry.observation));
        const substitute = entries.find(entry => entry.observation === usable);
        if (substitute) {
          ({ observation: obs, unreadable } = substitute);
          logger.info(
            nulled
              ? 'NOAA latest observation nulled; using observation list'
              : 'NOAA latest observation has no readable time; using observation list',
            { station: stationId }
          );
        } else if (nulled && !fromOffice) {
          // A field that this server removed is not one that NWS left empty, so such an entry is left out,
          // and so is one that names another station
          const read = observationFromRawReport(
            entries
              .filter(entry => entry.unreadable.length === 0 && isReportOfStation(entry.observation.properties, stationId))
              .map(entry => entry.observation),
            stationId, now, staleAcceptanceMinutes
          );
          // `latest` and the list can come from different NWS servers, with other fields for one report (words,
          // clouds, amounts). For the same report the values go into `latest`, the body that is shown without
          // them, so nothing of it is lost. Bodies of different times are never mixed.
          const isLatest = read !== null && latestDated && isReportOfStation(obs.properties, stationId) &&
            Date.parse(obs.properties.timestamp) === Date.parse(read.properties.timestamp);
          raw = read && (isLatest
            ? { observation: withRawValues(obs, read), unreadable }
            : { observation: read, unreadable: [] });
        }
      } catch (error) {
        logger.info(
          nulled
            ? 'NOAA observation list failed after nulled latest'
            : 'NOAA observation list failed after undated latest',
          {
            station: stationId,
            ...describeErrorForLogging(error)
          }
        );
      }
    }
    return { observation: obs, unreadable, latestUndated, raw };
  };

  // Office stations share one time limit over all their reads, fixed here: 6 s, so that the answer
  // is not held long when the fallback is slow too, and never the reserve of the fallback.
  // A nested budget replaces the outer one, so each read takes the smaller of the two.
  const officeReadsEndAt = fromOffice
    ? performance.now() +
      Math.min(OFFICE_STATION_BUDGET_MS, (remainingToolBudgetMs() ?? Infinity) - fallbackReserveMs)
    : undefined;
  const readInTime = async (stationId: string): Promise<StationReport | null> => {
    if (officeReadsEndAt === undefined) {
      return readReport(stationId);
    }
    const left = Math.min(officeReadsEndAt - performance.now(), remainingToolBudgetMs() ?? Infinity);
    return left <= 0 ? null : runWithToolBudget(left, () => readReport(stationId));
  };
  const readStation = async (stationId: string): Promise<StationReport | null> => {
    const report = await readInTime(stationId);
    return report !== null && fromOffice && !isOfficeReport(report.observation, stationId) ? null : report;
  };

  // Does a fresh report answer the question? With a normal list any core reading does.
  const lacksReading = (obs: ObservationResponse): boolean =>
    isObservationCoreEmpty(obs.properties) || (fromOffice && !isUsableOfficeTemperature(obs.properties.temperature));

  // Age of a dated report. One dated ahead of the clock is chosen as a current
  // one; past the allowed skew the text says that it is ahead (`aheadOfClockText`).
  const ageInMinutes = (obs: ObservationResponse): number =>
    Math.max(0, Math.round((now - Date.parse(obs.properties.timestamp)) / 60000));

  // Is a dated report recent enough? An office station is judged by its exact age.
  const isRecent = (obs: ObservationResponse, ageMinutes: number): boolean =>
    fromOffice
      ? officeReportAge(obs.properties.timestamp, now) === 'fresh'
      : ageMinutes <= staleAcceptanceMinutes;

  // Walk the gridpoint's stations (nearest first). A fetch error skips to the
  // next station without consuming a retry attempt — the pre-existing error
  // tolerance covered the whole list, and capping it would let this path error
  // where it used to succeed. Only successfully fetched observations count
  // toward maxStationAttempts. The first stale report is kept as the fallback
  // when nothing fresh turns up. An observation with no readable time is never
  // the fallback: the first one with a core reading (else the first one) is
  // kept apart, as `undated`, and renders only when no station gave a dated
  // report. A fresh report with an empty core ends this walk and is `held`: it
  // is the answer unless the search below finds a near station with readings.
  let chosen: ObservationCandidate | null = null;
  let held: ObservationCandidate | null = null;
  let fallback: ObservationCandidate | null = null;
  let undated: ObservationCandidate | null = null;
  // The nearest station's latest report had no readable time. Its list can
  // replace that report, so the note below needs the reason kept.
  let nearestLatestUndated = false;
  // The nearest station gave nothing to show: its request failed, or neither
  // its latest report nor its list held an observation. When its list entry was
  // unusable, the service left it out, and no station in the list is the nearest.
  const nearestListed = stations.nearestUnusable !== true;
  let nearestUnreadable = !nearestListed;
  let fetched = 0;
  // Stations after the one that ended the walk, for the search below.
  let laterStations: readonly ListedStation[] = [];
  for (const [index, station] of listed.entries()) {
    if (fetched >= maxStationAttempts) {
      break;
    }
    const stationId = station.properties.stationIdentifier;
    const report = await readStation(stationId);
    if (index === 0 && nearestListed) {
      nearestUnreadable = report === null || !hasPropertiesObject(report.observation);
    }
    if (report === null) {
      continue; // A dead station is skipped; the note below names the nearest one.
    }
    const { observation: obs, unreadable } = report;
    if (index === 0 && nearestListed) {
      nearestLatestUndated = report.latestUndated;
    }
    fetched++;
    // The annotation stops the type guard from narrowing `obs` to `never` below.
    const dated: boolean = isUsableObservationMember(obs);
    if (!dated) {
      // Keep the first undated report as the last resort, but let one with a
      // core reading replace one without: an empty report must not hide a later
      // station's heat line. A body with no `properties` object has nothing to
      // render, so it only counts.
      if (
        hasPropertiesObject(obs) &&
        (undated === null ||
          (isObservationCoreEmpty(undated.observation.properties) && !isObservationCoreEmpty(obs.properties)))
      ) {
        undated = { observation: obs, station, ageMinutes: null, unreadable, raw: report.raw };
      }
      logger.warn('NOAA observation has no readable time; trying next station', {
        station: stationId
      });
      continue;
    }
    const ageMinutes = ageInMinutes(obs);
    const candidate: ObservationCandidate = { observation: obs, station, ageMinutes, unreadable, raw: report.raw };
    if (isRecent(obs, ageMinutes)) {
      if (lacksReading(obs)) {
        held = candidate;
        laterStations = listed.slice(index + 1);
      } else {
        chosen = candidate;
      }
      break;
    }
    if (fallback === null) {
      fallback = candidate;
    }
    logger.warn('Stale NOAA observation; trying next station', {
      station: stationId,
      ageMinutes
    });
  }

  // A raw reading as an answer. Its own age limit is stricter than `isRecent`, so it is always recent.
  const rawCandidate = (station: ListedStation, raw: RawReport): ObservationCandidate =>
    ({ ...raw, station, ageMinutes: ageInMinutes(raw.observation), raw: null, fromRaw: true });

  // Look for a fresh report with readings near the requested point. An answer
  // is already held, so this is garnish: here a failed station does use an
  // attempt, and a bad station entry is skipped. A station that is far away, or
  // whose position is not known, could be another island, so it is skipped with
  // no request. The first raw reading it meets is kept, for when it finds nothing decoded.
  let nearbyRaw: ObservationCandidate | null = null;
  const findNearbyReading = async (): Promise<ObservationCandidate | null> => {
    let attempts = fetched;
    for (const station of laterStations) {
      if (attempts >= maxStationAttempts || remainingToolBudgetMs() === 0) {
        return null;
      }
      try {
        const distanceKm = stationDistanceKm(station, latitude, longitude);
        const stationId: unknown = station.properties.stationIdentifier;
        if (
          distanceKm === null || distanceKm > emptyCoreSearchKm ||
          typeof stationId !== 'string' || stationId === ''
        ) {
          continue;
        }
        attempts++;
        const report = await readStation(stationId);
        if (report?.raw) {
          nearbyRaw ??= rawCandidate(station, report.raw);
        }
        if (
          report === null ||
          !isUsableObservationMember(report.observation) ||
          lacksReading(report.observation)
        ) {
          continue;
        }
        const { observation, unreadable } = report;
        const ageMinutes = ageInMinutes(observation);
        if (isRecent(observation, ageMinutes)) {
          return { observation, station, ageMinutes, unreadable, raw: null };
        }
      } catch {
        // A malformed station entry is skipped (G197); the next one can still answer.
      }
    }
    return null;
  };

  // One budget over the whole search, never one per station, and never longer
  // than what the tool call has left: a nested budget replaces the outer one.
  const nearbyDecoded = held
    ? await runWithToolBudget(
        Math.min(emptyCoreSearchMs, remainingToolBudgetMs() ?? emptyCoreSearchMs),
        findNearbyReading
      )
    : null;
  // A decoded reading always wins (it can carry a heat or frostbite line), then the raw text of the held
  // station (`picked`, below), then that of a searched one.
  const nearby = nearbyDecoded ?? (held?.raw ? null : nearbyRaw);
  if (nearby) {
    chosen = nearby;
  }

  // One line for the whole walk: field names only, no place and no upstream text.
  if (unreadableFields.size > 0) {
    logger.warn('NOAA observation fields could not be read; treated as absent', {
      service: 'NOAA',
      fields: [...unreadableFields]
    });
  }

  if (fromOffice && !chosen) {
    throw noOfficeReadingError();
  }

  // A fresh report without readings still wins over a stale one with them: an
  // old reading shown as current is the worse error.
  const fresh = chosen ?? held;
  const found = fresh ?? fallback ?? undated;
  if (!found) {
    // Every station fetch failed, or no answer had a report in it — exactly
    // today's terminal error.
    throw new Error('Unable to retrieve current conditions from nearby stations.');
  }

  // An answer without readings takes those in the raw text of the same station's report, if it has any.
  // `raw` is there only when the report has none itself.
  const picked = found.raw ? rawCandidate(found.station, found.raw) : found;
  if (picked.fromRaw) {
    logger.info('NOAA observations have no decoded values; using the raw report', {
      station: picked.station.properties.stationIdentifier
    });
  }

  const props = picked.observation.properties;
  // Every reader of the observation's time below asks this, never whether its
  // own parse works: a zone-free string parses, but it is not an instant (G162).
  const isUndated = picked.ageMinutes === null;

  // Timezone from the chosen station (preferred), else a coordinate guess. A
  // zone that is not a valid IANA name would make every rendered time throw.
  const stationTimezone = picked.station.properties.timeZone;
  const timezone = stationTimezone && isValidTimezone(stationTimezone)
    ? stationTimezone
    : guessTimezoneFromCoords(latitude, longitude);

  // D2c: a fresh observation beside a fallback means a nearer station answered
  // with stale data — disclose the substitution. When the literal nearest
  // station's fetch errored instead, there is no timestamp to show, so degrade
  // to "recently". A nearest station whose report had no readable time is checked
  // first: it did report, so neither "has not reported" sentence is true of it.
  // A station shown in place of a held report names the held station, which is
  // not always the nearest. Last, when no other note applies, a nearest station
  // that gave nothing to show is named, with no reason: the walk does not tell a
  // 404 from a timeout. When both are undated, no note is printed.
  //
  // Every note gives the distance of the station shown, because the walk has no
  // distance limit. With no usable position the phrase is left out. Names and
  // identifiers are upstream text, so each is cleaned to one line for display.
  let substitutionNote = '';
  const nearest = nearestListed ? listed[0] : undefined;
  const displayId = (station: ListedStation): string =>
    singleLineText(station.properties.stationIdentifier) ?? 'no identifier';
  const nearestId = nearest ? displayId(nearest) : 'no identifier';
  const pickedName = singleLineText(picked.station.properties.name);
  const pickedId = displayId(picked.station);
  const chosenName = pickedName === undefined ? pickedId : `${pickedName} (${pickedId})`;
  const pickedKm = stationDistanceKm(picked.station, latitude, longitude);
  // An office station can lie in a valley below the point, so its height is given too
  const pickedElevationM = fromOffice ? stationElevationM(picked.station) : null;
  const elevationText = pickedElevationM === null ? '' : `, elevation ${formatElevationFromM(pickedElevationM, prefs)}`;
  const distancePhrase = pickedKm === null || !Number.isFinite(pickedKm)
    ? ''
    : `, ${formatDistanceFromKm(pickedKm, prefs)} from the requested point${elevationText},`;
  // The name, distance and height of the list are those of the station asked, so only its own report gets them.
  const isOwnReport = isReportOfStation(props, picked.station.properties.stationIdentifier);
  const showing = isOwnReport
    ? `showing ${chosenName}${distancePhrase} instead.*`
    : `showing a report of another station instead (${otherStationOf(props)}).*`;
  if (!isUndated && nearestLatestUndated && picked.station !== nearest) {
    substitutionNote = `*Nearest station (${nearestId}) gave no readable observation time; ${showing}`;
  } else if (fresh && fallback && fresh !== fallback) {
    if (fallback.station === nearest && isReportOfStation(fallback.observation.properties, nearest.properties.stationIdentifier)) {
      const lastReport = formatInTimezoneWithZone(
        fallback.observation.properties.timestamp, timezone, 'medium', prefs.timeFormat
      );
      substitutionNote = `*Nearest station (${nearestId}) has not reported since ${lastReport}; ${showing}`;
    } else {
      substitutionNote = `*Nearest station (${nearestId}) has not reported recently; ${showing}`;
    }
  } else if (nearby && held) {
    // An office station is also held when only its temperature is missing
    const missing = isObservationCoreEmpty(held.observation.properties)
      ? 'temperature, dew point, wind speed or pressure'
      : 'temperature';
    const heldLabel = held.station === nearest ? 'Nearest station' : 'A nearer station';
    substitutionNote = `*${heldLabel} (${displayId(held.station)}) gave no ${missing}; ${showing}`;
  } else if (nearestUnreadable && picked.station !== nearest) {
    substitutionNote = fromOffice
      ? `*Nearest station (${nearestId}) gave no usable report; ${showing}`
      : `*No report could be read from the nearest station (${nearestId}); ${showing}`;
  }
  // Every office station has a usable position, so the distance is always there
  if (substitutionNote === '' && fromOffice && pickedKm !== null) {
    substitutionNote = officeStationNote(
      picked.station.properties,
      `${formatDistanceFromKm(pickedKm, prefs)} from the requested point${elevationText}`
    );
  }

  // Format current conditions
  let output = `# Current Weather Conditions\n\n`;
  // Whose reading it is, from the station list: its name, code, distance and height, each only where the list gives it.
  // A report that names another station than the one asked never gets them, and shows what it names itself.
  const heightM = stationElevationM(picked.station);
  const stationShown = isOwnReport
    ? chosenName +
      (pickedKm === null || !Number.isFinite(pickedKm) ? '' : `, ${formatDistanceFromKm(pickedKm, prefs)} away`) +
      (heightM === null ? '' : `, elevation ${formatElevationFromM(heightM, prefs)}`)
    : otherStationOf(props);
  output += `**Station:** ${stationShown}\n`;
  const aheadText = isUndated ? null : aheadOfClockText(props.timestamp, now);
  // D2a: always show the observation's age beside its timestamp, or say that
  // the report gave no readable time.
  output += picked.ageMinutes === null
    ? `**Time:** not readable in the station's report\n`
    : `**Time:** ${formatInTimezoneWithZone(props.timestamp, timezone, 'medium', prefs.timeFormat)} (${aheadText ?? formatObservationAge(picked.ageMinutes)})\n`;
  if (substitutionNote) {
    output += `\n${substitutionNote}\n`;
  }
  // D2b: warn when even the best available observation is stale, or when its
  // age is not known (no time, or one ahead of the clock).
  if (picked.ageMinutes === null) {
    output += `\n⚠️ **This observation has no readable time**, so its age is unknown. It may be old.\n`;
  } else if (aheadText !== null) {
    output += AHEAD_OF_CLOCK_WARNING;
  } else if (picked.ageMinutes > staleWarningMinutes) {
    const duration = formatObservationAge(picked.ageMinutes).replace(/ ago$/, '');
    output += `\n⚠️ **This observation is ${duration} old** — the station may have stopped reporting. Conditions may have changed substantially.\n`;
  }
  // Judge the observation shown, never the walk's flags: a list entry can
  // replace a nulled body.
  const coreEmpty = isObservationCoreEmpty(props);
  if (coreEmpty) {
    output += `\n${noCoreReadingsNote()}\n`;
  } else if (picked.fromRaw) {
    output += `\n${rawReportNote(props.dewpoint?.value != null)}\n`;
  }
  output += `\n`;

  // Main conditions
  if (hasText(props.textDescription)) {
    output += `**Conditions:** ${props.textDescription}\n`;
  } else if (isSilentOnPrecipitation(picked.observation, picked.unreadable)) {
    // Apart from the readings, so that the dispatch makes no list of it and the line below.
    output += `${SILENT_ON_PRECIPITATION_NOTE}\n\n`;
  }

  // Temperature section.
  // Canonical Fahrenheit values drive the display-threshold comparisons; the
  // strings shown to the user are formatted in the caller's preferred unit.
  const tempF = props.temperature ? convertToFahrenheit(props.temperature.value, props.temperature.unitCode) : null;
  if (tempF !== null) {
    // A value whose display conversion overflows prints the formatter's own N/A.
    output += `**Temperature:** ${formatTemperatureQV(displayableTemperatureQV(props.temperature, prefs), prefs)}\n`;

    // Show heat index when temperature is high and heat index is available
    if (props.heatIndex) {
      const heatIndexF = convertToFahrenheit(props.heatIndex.value, props.heatIndex.unitCode);
      const heatIndexShown = displayableTemperatureQV(props.heatIndex, prefs);
      if (
        heatIndexF !== null &&
        heatIndexShown !== undefined &&
        tempF > DisplayThresholds.temperature.showHeatIndex &&
        heatIndexF > tempF
      ) {
        output += `**Feels Like (Heat Index):** ${formatTemperatureQV(heatIndexShown, prefs)}\n`;
      }
    }

    // Show wind chill when temperature is low and wind chill is available.
    // The station-published value, when there is one, is also what drives the
    // frostbite band below (D4) — the risk statement and the displayed
    // "feels like" number must never be computed from different inputs.
    let effectiveWindChillF: number | null = null;
    let windChillLineShown = false;
    if (props.windChill) {
      const windChillF = convertToFahrenheit(props.windChill.value, props.windChill.unitCode);
      if (windChillF !== null) {
        effectiveWindChillF = windChillF;
        // The band input stays the published value; only the line needs a displayable one.
        const windChillShown = displayableTemperatureQV(props.windChill, prefs);
        if (
          windChillShown !== undefined &&
          tempF < DisplayThresholds.temperature.showWindChill &&
          windChillF < tempF
        ) {
          output += `**Feels Like (Wind Chill):** ${formatTemperatureQV(windChillShown, prefs)}\n`;
          windChillLineShown = true;
        }
      }
    }

    // No published wind chill: compute the NA Wind Chill Index from the
    // station's temperature and sustained wind, converted inline the same way
    // the wind section below converts it. Below the formula's 3 mph floor (or
    // with no wind reported at all) the air temperature itself is the
    // effective value — calm -50 °F air freezes exposed skin regardless of
    // wind, so suppressing the warning there would fail exactly when it
    // matters (D4 carve-out; the pure helper stays faithful to the published
    // domain and returns null).
    let basis: FrostbiteBasis = windChillLineShown ? 'shown' : 'windChill';
    if (effectiveWindChillF === null) {
      const windMph = props.windSpeed && props.windSpeed.value !== null
        ? (props.windSpeed.unitCode.includes('km_h')
            ? props.windSpeed.value * 0.621371
            : props.windSpeed.value * 2.23694)
        : null;
      const computed = windMph !== null ? calculateWindChillF(tempF, windMph) : null;
      effectiveWindChillF = coldValueWhenUncomputed(computed, tempF, windMph);
      basis =
        computed !== null ? 'windChill' : windMph !== null ? 'airTempCalm' : 'airTempNoWind';
    }

    // Safety context sits adjacent to the number it qualifies (D5). The band's
    // basis is echoed unless the Feels Like (Wind Chill) line above shows it.
    // Is the WBGT line's full-sun assumption known to fail? Decided at the
    // observation's own timestamp (it can be hours old), for the requested
    // point. Overcast is an OVC layer (8 oktas); no layers is unknown, not
    // clear — a station without a ceilometer reports none. With no readable
    // time, or one ahead of the clock, the sun is unknown too.
    const noaaSunUp = isUndated || aheadText !== null
      ? null
      : isSunUp(latitude, longitude, new Date(props.timestamp));
    const reportedLayers = (props.cloudLayers ?? []).filter(
      layer => typeof layer.amount === 'string' && layer.amount !== ''
    );
    const noaaOvercast =
      reportedLayers.length === 0 ? null : reportedLayers.some(layer => layer.amount === 'OVC');

    output += formatThermalStress(
      effectiveWindChillF,
      tempF,
      props.relativeHumidity?.value ?? null,
      prefs,
      basis,
      wbgtSunExposure({ sunUp: noaaSunUp, overcast: noaaOvercast })
    );
  } else if (!coreEmpty) {
    output += `${NO_TEMPERATURE_LINE}\n`;
  }

  // 24-hour temperature range. A side whose display value overflows is
  // omitted like an absent one; the line goes when neither side survives.
  const max24F = props.maxTemperatureLast24Hours ? convertToFahrenheit(props.maxTemperatureLast24Hours.value, props.maxTemperatureLast24Hours.unitCode) : null;
  const min24F = props.minTemperatureLast24Hours ? convertToFahrenheit(props.minTemperatureLast24Hours.value, props.minTemperatureLast24Hours.unitCode) : null;
  const max24Shown =
    max24F !== null ? displayableTemperatureQV(props.maxTemperatureLast24Hours, prefs) : undefined;
  const min24Shown =
    min24F !== null ? displayableTemperatureQV(props.minTemperatureLast24Hours, prefs) : undefined;
  if (max24Shown !== undefined || min24Shown !== undefined) {
    let range = `**24-Hour Range:**`;
    if (max24Shown !== undefined) range += ` High ${formatTemperatureQV(max24Shown, prefs)}`;
    if (max24Shown !== undefined && min24Shown !== undefined) range += ` /`;
    if (min24Shown !== undefined) range += ` Low ${formatTemperatureQV(min24Shown, prefs)}`;
    output += `${range}\n`;
  }

  // A dew point whose display value overflows takes the null form: no line.
  const dewpointShown =
    props.dewpoint?.value != null ? displayableTemperatureQV(props.dewpoint, prefs) : undefined;
  if (dewpointShown !== undefined) {
    output += `**Dewpoint:** ${formatTemperatureQV(dewpointShown, prefs)}\n`;
  }

  const relativeHumidityValue = props.relativeHumidity?.value;
  if (relativeHumidityValue != null) {
    output += `**Humidity:** ${Math.round(relativeHumidityValue)}%\n`;
  }

  // Wind section (canonical mph drives the gust-significance comparison)
  if (props.windSpeed && props.windSpeed.value !== null) {
    const windMph = props.windSpeed.unitCode.includes('km_h')
      ? props.windSpeed.value * 0.621371
      : props.windSpeed.value * 2.23694; // m/s to mph
    const windDir = props.windDirection?.value ?? null;
    let wind = formatWindSpeedQV(props.windSpeed, prefs);
    if (windDir !== null) {
      wind += ` from ${Math.round(windDir)}°`;
    }

    // NWS often drops the gust of a report whose text has it. Used on this line only: nothing is computed from it.
    const stationId = picked.station.properties.stationIdentifier;
    const rawGust = !picked.fromRaw && isReportOfStation(props, stationId)
      ? gustFromRawReport(picked.observation, stationId)
      : null;
    const gust = rawGust ?? props.windGust;
    if (isCalmReport(windDir, props.windSpeed.value, gust?.value)) wind = 'calm';
    output += `**Wind:** ${wind}`;

    // Add wind gust if available and significant
    if (gust && gust.value !== null) {
      const gustMph = gust.unitCode.includes('km_h')
        ? gust.value * 0.621371
        : gust.value * 2.23694;
      if (isSignificantGust(gustMph, windMph)) {
        output += `, gusting to ${formatWindSpeedQV(gust, prefs)}`;
        if (rawGust !== null) {
          output += ' (gust read from the raw text of the same report)';
        }
      }
    }
    output += `\n`;
  } else if (isGustToShow(props.windGust, prefs)) {
    // A gust alone is still a reading. Only this line uses it: the cold and fire lines go on without a wind.
    const windDir = props.windDirection?.value ?? null;
    const from = windDir === null ? '' : ` from ${Math.round(windDir)}°`;
    output += `**Wind:** gusting to ${formatWindSpeedQV(props.windGust, prefs)}${from} (wind speed not reported)\n`;
  } else if (!coreEmpty) {
    output += `${NO_WIND_LINE}\n`;
  }

  // NWS decodes the altimeter setting of the report (`A3012`) into this field, not its sea-level pressure.
  if (props.barometricPressure && props.barometricPressure.value !== null) {
    output += `**Pressure:** ${formatPressureQV(props.barometricPressure, prefs)} (altimeter setting)\n`;
  }

  // Enhanced visibility and cloud cover. Band the descriptor on the figure the
  // line prints, in the unit it prints (miles or km at one decimal); the
  // thresholds are in miles, so a km figure is converted back with the same
  // constant the ladder has always used.
  if (props.visibility && props.visibility.value !== null) {
    const shownVisibility = visibilityDisplayValue(props.visibility.value, prefs);
    const visibilityMiles = prefs.distance === 'km'
      ? metersToMiles(shownVisibility * 1000)
      : shownVisibility;
    output += `**Visibility:** ${formatVisibilityQV(props.visibility, prefs)}`;

    const word = visibilityWord(visibilityMiles, props.presentWeather);
    output += word ? ` (${word})\n` : `\n`;
  }

  // Cloud cover details. NWS often drops the layers of a report whose text has them. Those are used on this
  // line only: `props` stays as it is, so the heat line above and every other line know nothing of them.
  // An empty list from which this server removed a damaged member is not one that NWS sent empty.
  const cloudStationId = picked.station.properties.stationIdentifier;
  const rawClouds = isReportOfStation(props, cloudStationId) && !picked.unreadable.includes('cloudLayers')
    ? cloudsFromRawReport(picked.observation, cloudStationId)
    : null;
  const cloudLayers = rawClouds ?? props.cloudLayers;
  if (cloudLayers && cloudLayers.length > 0) {
    const cloudDescriptions: { [key: string]: string } = {
      'FEW': 'Few clouds',
      'SCT': 'Scattered clouds',
      'BKN': 'Broken clouds',
      'OVC': 'Overcast',
      'CLR': 'Clear',
      'SKC': 'Sky clear',
      'VV': 'Sky hidden'
    };

    const clouds = cloudLayers
      .filter(layer => layer.amount)
      .map(layer => {
        const desc = cloudDescriptions[layer.amount] || layer.amount;
        if (layer.base?.value !== null && layer.base?.value !== undefined) {
          const heightFt = layer.base.unitCode.includes('m')
            ? layer.base.value * 3.28084
            : layer.base.value;
          // The height beside VV is how far up one can see.
          if (layer.amount === 'VV') return `${desc}, vertical visibility ${formatHeightFromFt(heightFt, prefs)}`;
          // The height beside CLR is how far up the sensor looks, not a layer.
          return `${desc} ${layer.amount === 'CLR' ? 'below' : 'at'} ${formatHeightFromFt(heightFt, prefs)}`;
        }
        return desc;
      });

    if (clouds.length > 0) {
      output += `**Cloud Cover:** ${clouds.join(', ')}${rawClouds === null ? '' : ' (read from the raw text of the same report)'}\n`;
    }
  }

  // Precipitation section: the heading prints only with a line under it. Only an hourly report's amount
  // covers the last hour; a special report's counts from the last hourly one, whose amounts then follow.
  const lastHourLabel = isHourlyReport(picked.observation, picked.unreadable)
    ? 'Last Hour'
    : 'Since the last hourly report (an hour at most)';
  const precipitationLines =
    formatObservedPrecipitation(lastHourLabel, props.precipitationLastHour, prefs) +
    formatObservedPrecipitation('Last 3 Hours', props.precipitationLast3Hours, prefs) +
    formatObservedPrecipitation('Last 6 Hours', props.precipitationLast6Hours, prefs);
  const hourly = needsHourlyPrecipitation(picked.observation, picked.unreadable, Date.now())
    ? await hourlyPrecipitation(
        noaaService, picked.station.properties.stationIdentifier, timezone, prefs,
        precipitationLines ? Date.parse(props.timestamp) : undefined
      )
    : null;
  if (precipitationLines || hourly) {
    output += `\n## Recent Precipitation\n${precipitationLines}${hourly?.lines ?? ''}`;
  }
  if (hourly) {
    output += precipitationLines
      ? `\n*The amounts with a time are from the station's last hourly report (${hourly.age}).*\n`
      : `\n*From the station's last hourly report (${hourly.age}), because the report above gives no amounts. Rain or snow after that time is not counted.*\n`;
  }

  // Winter Weather section (snow depth if available)
  const snowDepth = extractSnowDepth(props);
  if (snowDepth) {
    const snowData = { snowDepth };
    if (hasWinterWeather(snowData)) {
      output += formatSnowData(snowData, prefs);
    }
  }

  // Fire Weather section (optional)
  if (includeFireWeather) {
    try {
      const gridpointData = await noaaService.getGridpointDataByCoordinates(latitude, longitude, 0);
      const fireProps = gridpointData.properties;

      // Each series is a list of start/duration intervals; read the one that
      // contains the request time (not the observation time: a cached grid
      // must still select by the wall clock).
      const nowMs = Date.now();
      const hainesValue = getCurrentFireWeatherValue(fireProps.hainesIndex, nowMs);
      const grasslandValue = getCurrentFireWeatherValue(fireProps.grasslandFireDangerIndex, nowMs);
      const redFlagValue = getCurrentFireWeatherValue(fireProps.redFlagThreatIndex, nowMs);
      // NWS publishes mixing height in metres and transport wind in km/h. The
      // display stays feet and mph for every caller, by policy (docs/TOOLS.md).
      const mixingHeightFt = gridpointToDisplayUnit(
        'mixingHeight',
        fireProps.mixingHeight?.uom,
        getCurrentFireWeatherValue(fireProps.mixingHeight, nowMs),
        'wmoUnit:m',
        metersToFeet
      );
      const transportWindMph = gridpointToDisplayUnit(
        'transportWindSpeed',
        fireProps.transportWindSpeed?.uom,
        getCurrentFireWeatherValue(fireProps.transportWindSpeed, nowMs),
        'wmoUnit:km_h-1',
        kphToMph
      );

      const hasIndices = hainesValue !== null || grasslandValue !== null || redFlagValue !== null;

      output += `\n## Fire Weather\n\n`;

      if (!hasIndices) {
        output += `${NO_NWS_FIRE_INDEX_LINE}\n\n`;
      }

      // Display fire danger indices if available
      // Haines Index
      if (hainesValue !== null) {
        const hainesCategory = getHainesCategory(hainesValue);
        const emoji = hainesCategory.level === 'Low' ? '🟢' :
                      hainesCategory.level === 'Moderate' ? '🟡' :
                      hainesCategory.level === 'High' ? '🟠' : '🔴';

        output += `**${emoji} Haines Index:** ${hainesValue} (${hainesCategory.level})\n`;
        output += `${hainesCategory.fireGrowthPotential}\n\n`;
      }

      // Grassland Fire Danger Index
      if (grasslandValue !== null) {
        const grasslandCategory = getGrasslandFireDangerCategory(grasslandValue);
        const emoji = grasslandCategory.level === 'Low' ? '🟢' :
                      grasslandCategory.level === 'Moderate' ? '🟡' :
                      grasslandCategory.level === 'High' ? '🟠' : '🔴';

        output += `**${emoji} Grassland Fire Danger:** ${grasslandValue} (${grasslandCategory.level})\n`;
        output += `${grasslandCategory.description}\n\n`;
      }

      // Red Flag Threat Index
      if (redFlagValue !== null) {
        const redFlagShown = Math.round(redFlagValue);
        const redFlagCategory = getRedFlagCategory(redFlagShown);
        const emoji = redFlagCategory.level === 'Low' ? '🟢' :
                      redFlagCategory.level === 'Moderate' ? '🟡' :
                      redFlagCategory.level === 'High' ? '🟠' : '🔴';

        output += `**${emoji} Red Flag Threat:** ${redFlagShown} (${redFlagCategory.level})\n`;
        output += `${redFlagCategory.description}\n\n`;
      }

      // Atmospheric monitoring (always show if available)
      if (mixingHeightFt !== null || transportWindMph !== null) {
        if (!hasIndices) {
          output += `**Atmospheric Monitoring:**\n`;
        }

        // Mixing Height (important for smoke dispersion)
        if (mixingHeightFt !== null) {
          output += `**Mixing Height:** ${formatMixingHeight(mixingHeightFt)}\n`;
        }

        // Transport Wind Speed (smoke transport)
        if (transportWindMph !== null) {
          output += `**Transport Wind:** ${interpretTransportWind(transportWindMph)}\n`;
        }
      } else if (!hasIndices) {
        // No data at all available
        output += `No atmospheric monitoring data available for this location.\n`;
      }
    } catch {
      // If fire weather data fetch fails, just skip it (don't error the whole request)
      output += `\n## Fire Weather\n\n`;
      output += `⚠️ Fire weather data could not be retrieved right now; try again later.\n`;
    }
    // After the indices and after the failure line alike: the drought line
    // depends only on the place, so a gridpoint failure does not hide it.
    output += await droughtLineSuffix(droughtLine);
  }

  // Climate Normals section (optional)
  // The observation's calendar day in the station's zone, not the server's.
  // With no readable time there is no day, so no section.
  const normalsDay = includeNormals && !isUndated ? getDateComponents(props.timestamp, timezone) : null;
  if (normalsDay) {
    const { month, day } = normalsDay;

    // currentTemps must be in the caller's units to match the rendered normals.
    const toPref = (f: number): number =>
      prefs.temperature === 'C' ? Math.round(((f - 32) * 5) / 9) : Math.round(f);
    const currentTemps = {
      high: max24F !== null ? toPref(max24F) : undefined,
      low: min24F !== null ? toPref(min24F) : undefined
    };

    const normalsSection = await renderNormalsSection(
      openMeteoService,
      nceiService,
      latitude,
      longitude,
      month,
      day,
      currentTemps,
      prefs,
      acisService,
      countryCode
    );

    // US temperature records: independent of the normals fetch above (D4/A5)
    // — a records line can render even if normals failed, and vice versa.
    let recordsLine: string | undefined;
    if (isInUS(latitude, longitude) && acisService) {
      try {
        recordsLine = await getRecordsLine(acisService, latitude, longitude, month, day, prefs, countryCode);
      } catch {
        // getRecordsLine never throws, but stay defensive per D4 — records
        // must never fail the primary current-conditions response.
      }
    }
    output += composeClimateSection(normalsSection, recordsLine);
  }

  output += `\n---\n`;
  output += `*Data source: NOAA National Weather Service*\n`;

  // Every block after the header opens with its own newline, so a note with no
  // reading under it would end in two blank lines. Keep one.
  return [noCoreReadingsNote(), SILENT_ON_PRECIPITATION_NOTE].reduce(
    (text, note) => text.replace(`${note}\n\n\n`, `${note}\n\n`), output
  );
}

/**
 * Normalize a temperature that arrived in the caller's preferred unit back to
 * the fixed °F the Fosberg index requires.
 *
 * Open-Meteo converts server-side (`openMeteoUnitParams`), so the response
 * carries the caller's units. Normalizing here rather than issuing a second
 * fixed-unit fetch is design decision D4.
 */
function prefsTempToFahrenheit(value: number, prefs: UnitPreferences): number {
  return prefs.temperature === 'C' ? celsiusToFahrenheit(value) : value;
}

/** A temperature in the caller's preferred unit as °C, unrounded. */
function prefsTempToCelsius(value: number, prefs: UnitPreferences): number {
  return prefs.temperature === 'C' ? value : fahrenheitToCelsius(value);
}

/** Normalize a wind speed from the caller's preferred unit to fixed mph (D4). */
function prefsWindToMph(value: number, prefs: UnitPreferences): number {
  switch (prefs.windSpeed) {
    case 'kmh':
      return kphToMph(value);
    case 'ms':
      return mpsToMph(value);
    case 'kn':
      return knotsToMph(value);
    default:
      return value;
  }
}

/**
 * The Fosberg index line and its explanation, ending in a blank line. Shared
 * by the Open-Meteo and METAR fire-weather sections so the round-then-band
 * rule and the emoji ladder exist once; the dryness block and the derivation
 * disclosure stay per-path. The caller guarantees `ffwi` is finite.
 */
function formatFosbergIndexLines(ffwi: number): string {
  // Categorize the displayed (rounded) value so the number and the label
  // never disagree at a band edge.
  const index = Math.round(ffwi);
  const category = getFosbergCategory(index);
  const emoji =
    category.level === 'Low' ? '🟢' :
    category.level === 'Moderate' ? '🟡' :
    category.level === 'High' ? '🟠' : '🔴';

  return (
    `**${emoji} Fosberg Fire Weather Index:** ${index} (${category.level})\n` +
    `Computed from current temperature, humidity, and sustained wind. Higher values mean faster potential fire spread in fine fuels.\n\n`
  );
}

/**
 * Render the Fire Weather section for the Open-Meteo (model) path: a Fosberg
 * Fire Weather Index computed by this server from current values, plus dryness
 * context (D5), carrying the derivation disclosure (D6).
 *
 * No season and no region enters it; the index reflects actual current
 * conditions and is hemisphere-proof by construction.
 *
 * Sustained wind feeds the index; gusts are display context only and are
 * already rendered above, so inputs are not repeated in this section.
 *
 * The index and the dryness lines stand on their own inputs: with no usable index
 * the section states that and still shows any dryness lines; with neither, it
 * is the one unavailable line.
 *
 * Where both top soil layers read exactly 0 (Open-Meteo's water-or-ice grid
 * cell, `isWaterCellSoil`), the topsoil line states that in place of a value.
 */
function formatOpenMeteoFireWeather(
  temperature: number | null | undefined,
  relativeHumidity: number | null | undefined,
  windSpeed: number | null | undefined,
  vpdKPa: number | null | undefined,
  topsoilMoisture: number | null | undefined,
  prefs: UnitPreferences,
  secondLayerMoisture?: number | null
): string {
  let output = `\n## Fire Weather\n\n`;

  const ffwi =
    temperature != null && relativeHumidity != null && windSpeed != null
      ? calculateFosbergIndex(
          prefsTempToFahrenheit(temperature, prefs),
          relativeHumidity,
          prefsWindToMph(windSpeed, prefs)
        )
      : NaN;

  // Open ocean returns HTTP 200 with null dryness fields (Flood-API
  // precedent): omit the line, or the whole block when both are missing.
  const hasVpd = vpdKPa !== undefined && vpdKPa !== null && Number.isFinite(vpdKPa);
  const hasSoil =
    topsoilMoisture !== undefined && topsoilMoisture !== null && Number.isFinite(topsoilMoisture);

  if (Number.isFinite(ffwi)) {
    output += formatFosbergIndexLines(ffwi);
  } else if (!hasVpd && !hasSoil) {
    output += `⚠️ Fire weather inputs unavailable for this location.\n`;
    return output;
  } else {
    output += `⚠️ Fosberg fire weather index unavailable — the model's current temperature, humidity or wind is missing or unusable at this location.\n\n`;
  }

  if (hasVpd || hasSoil) {
    output += `**Dryness context:**\n`;
    if (hasVpd) {
      const vpdShown = displayValue(vpdKPa!, 1);
      output += `- **Vapour-pressure deficit:** ${vpdShown.toFixed(1)} kPa (${describeVpd(vpdShown)})\n`;
    }
    if (hasSoil) {
      if (isWaterCellSoil(topsoilMoisture, secondLayerMoisture)) {
        output += `- **Topsoil moisture (top 1 cm):** ${TOPSOIL_WATER_CELL_TEXT}\n`;
      } else {
        const soilShown = displayValue(topsoilMoisture!, 2);
        output += `- **Topsoil moisture (top 1 cm):** ${soilShown.toFixed(2)} m³/m³ (${describeTopsoilMoisture(soilShown)})\n`;
      }
    }
    output += `\n`;
  }

  output += `*Derived by this server from Open-Meteo model data — not an official fire-danger rating. Heed warnings from your national fire authority.*\n`;

  return output;
}


/**
 * Pin Open-Meteo's naive `current.time` (a location wall clock, no offset) to the response's
 * `utc_offset_seconds`, so the zone label names the offset the reading was taken in. A naive clock
 * inside the repeated fall-back hour (01:30 on a US DST end) is otherwise read as standard time and
 * labelled CST for a CDT reading. The wall clock printed is unchanged. A string that already carries
 * an offset, or a missing or non-finite offset, is returned as it came, which is the naive read.
 */
function withUtcOffset(time: string, offsetSeconds: number | null | undefined): string {
  if (typeof offsetSeconds !== 'number' || !Number.isFinite(offsetSeconds)) {
    return time;
  }
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(time)) {
    return time;
  }
  const sign = offsetSeconds < 0 ? '-' : '+';
  const minutes = Math.round(Math.abs(offsetSeconds) / 60);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${time}${sign}${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

/**
 * Open-Meteo's `**Time:**` text: the naive wall clock, labelled with the zone of the offset the reading
 * was taken in (`withUtcOffset`). The offset-pinned label is used only when the pinned instant shows the
 * same wall clock as the naive read, so the printed clock can never move; an offset that disagrees with
 * the zone falls back to the naive read and its label. Both read the zone's present rules at that instant, so
 * on an old Node a reading in Vancouver says `GMT-7` and not `PST` (`zoneRules.ts`).
 */
function formatOpenMeteoTime(
  time: string,
  offsetSeconds: number | null | undefined,
  timezone: string,
  timeFormat: '12h' | '24h'
): string {
  const pinned = withUtcOffset(time, offsetSeconds);
  if (pinned === time) {
    return formatInTimezoneWithZone(time, timezone, 'medium', timeFormat);
  }
  const zone = presentZone(timezone, Date.parse(pinned), process.versions.tz);
  const sameClock =
    formatInTimezone(pinned, zone, 'medium', timeFormat) === formatInTimezone(time, zone, 'medium', timeFormat);
  return formatInTimezoneWithZone(sameClock ? pinned : time, zone, 'medium', timeFormat);
}

/**
 * The label of Open-Meteo's "current" amount, which is a total of the `interval` seconds that end at the reading.
 * Without a readable whole number of minutes, up to a day, no period is named.
 */
function precipitationPeriodLabel(interval: unknown, unit: unknown): string {
  const minutes = typeof interval === 'number' && (unit === undefined || unit === 'seconds') ? interval / 60 : NaN;
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 24 * 60) return 'Amount (period not stated)';
  if (minutes % 60 !== 0) return minutes === 1 ? 'Last minute' : `Last ${minutes} minutes`;
  return minutes === 60 ? 'Last hour' : `Last ${minutes / 60} hours`;
}

/** Called once with the elevation of the answer, unchecked, and its unrounded temperature in °C. */
type OnMainAnswer = (elevationM: unknown, temperatureC: number | undefined) => void;

/**
 * Format current conditions from Open-Meteo model data (non-US locations).
 *
 * Values arrive already in the caller's preferred units (Open-Meteo converts
 * server-side), so they are formatted with the plain-number helpers rather than
 * the NOAA QuantitativeValue helpers. There is no station: the data-source
 * footer carries the model-interpolated caveat instead.
 */
async function formatOpenMeteoCurrentConditions(
  openMeteoService: OpenMeteoService,
  nceiService: NCEIService,
  latitude: number,
  longitude: number,
  includeFireWeather: boolean,
  includeNormals: boolean,
  prefs: UnitPreferences,
  acisService?: AcisService,
  droughtLine?: Promise<string>,
  countryCode?: string,
  onMainAnswer?: OnMainAnswer
): Promise<string> {
  const tempU = temperatureLabel(prefs);
  const windU = windSpeedLabel(prefs);
  const precipU = precipitationLabel(prefs);

  const response = await openMeteoService.getCurrentConditions(
    latitude,
    longitude,
    prefs,
    includeFireWeather
  );
  // getCurrentConditions rejects responses without a `current` block.
  const current = response.current!;
  // Open-Meteo answers in the caller's unit, so the temperature goes back to °C, unrounded.
  onMainAnswer?.(
    response.elevation,
    current.temperature_2m == null ? undefined : prefsTempToCelsius(current.temperature_2m, prefs)
  );
  // The clock of the place, also when this Node does not know the zone name.
  const timezone = clockZoneOfAnswer(response.timezone, response.utc_offset_seconds, latitude, longitude, Date.now());

  let output = `# Current Weather Conditions\n\n`;
  output += `**Time:** ${formatOpenMeteoTime(current.time, response.utc_offset_seconds, timezone, prefs.timeFormat)}\n\n`;

  if (current.weather_code != null) {
    output += `**Conditions:** ${openMeteoService.getWeatherDescription(current.weather_code)}\n`;
    output += coldRainNowLine(current.weather_code, current.temperature_2m, prefs);
  }

  if (current.temperature_2m != null) {
    output += `**Temperature:** ${Math.round(current.temperature_2m)}${tempU}\n`;

    // Feels-like only earns a line when it diverges meaningfully from actual.
    // The gap is unit-keyed: these values are already in the caller's unit.
    if (current.apparent_temperature != null) {
      const gap = DisplayThresholds.temperature.feelsLikeGap[prefs.temperature];
      if (Math.abs(current.apparent_temperature - current.temperature_2m) > gap) {
        output += `**Feels Like:** ${Math.round(current.apparent_temperature)}${tempU}\n`;
      }
    }

    // Thermal-stress safety context (D4/D5). The frostbite band is computed
    // from a real wind chill, never from `apparent_temperature` — that is a
    // Steadman apparent temperature, a different model making a different
    // claim. Because the Feels Like line above therefore does not show this
    // band's basis, the frostbite line always echoes its own value.
    const thermalTempF = prefsTempToFahrenheit(current.temperature_2m, prefs);
    const thermalWindMph = current.wind_speed_10m != null
      ? prefsWindToMph(current.wind_speed_10m, prefs)
      : null;
    const computedWindChillF =
      thermalWindMph !== null ? calculateWindChillF(thermalTempF, thermalWindMph) : null;
    output += formatThermalStress(
      coldValueWhenUncomputed(computedWindChillF, thermalTempF, thermalWindMph),
      thermalTempF,
      current.relative_humidity_2m ?? null,
      prefs,
      computedWindChillF !== null
        ? 'windChill'
        : thermalWindMph !== null
          ? 'airTempCalm'
          : 'airTempNoWind',
      wbgtSunExposure({
        sunUp: current.is_day === 0 ? false : current.is_day === 1 ? true : null,
        // Overcast = 8 oktas: percent rounded to the nearest eighth (7.5/8 = 93.75 %).
        overcast:
          typeof current.cloud_cover === 'number' && Number.isFinite(current.cloud_cover)
            ? current.cloud_cover >= 94
            : null
      })
    );
  }

  // Today's range from the single-day daily block
  const high = response.daily?.temperature_2m_max?.[0];
  const low = response.daily?.temperature_2m_min?.[0];
  if (high != null || low != null) {
    let range = `**Today's Range:**`;
    if (high != null) range += ` High ${Math.round(high)}${tempU}`;
    if (high != null && low != null) range += ` /`;
    if (low != null) range += ` Low ${Math.round(low)}${tempU}`;
    output += `${range}\n`;
  }

  if (current.dew_point_2m != null) {
    output += `**Dewpoint:** ${Math.round(current.dew_point_2m)}${tempU}\n`;
  }

  if (current.relative_humidity_2m != null) {
    output += `**Humidity:** ${Math.round(current.relative_humidity_2m)}%\n`;
  }

  if (current.wind_speed_10m != null) {
    output += `**Wind:** ${Math.round(current.wind_speed_10m)} ${windU}`;
    if (current.wind_direction_10m != null) {
      output += ` from ${Math.round(current.wind_direction_10m)}°`;
    }
    if (
      current.wind_gusts_10m != null &&
      isSignificantGust(current.wind_gusts_10m, current.wind_speed_10m)
    ) {
      output += `, gusting to ${Math.round(current.wind_gusts_10m)} ${windU}`;
    }
    output += `\n`;
  }

  if (current.pressure_msl != null) {
    // Pressure is the one field Open-Meteo does NOT convert: openMeteoUnitParams
    // only carries temperature/wind/precipitation, so pressure_msl always comes
    // back in hPa regardless of preference. Convert it here (hPa -> Pa -> prefs).
    output += `**Pressure:** ${formatPressureFromPa(current.pressure_msl * 100, prefs)} (sea level)\n`;
  }

  if (current.cloud_cover != null) {
    output += `**Cloud Cover:** ${Math.round(current.cloud_cover)}%\n`;
  }

  // Precipitation section (only when there is something worth reporting).
  // Gated on a trace floor rather than `> 0`: raw drizzle otherwise renders
  // an all-zero section at display precision (e.g. "**Last 15 minutes:** 0.00 in").
  const precipDecimals = prefs.precipitation === 'mm' ? 1 : 2;
  const traceFloor = DisplayThresholds.precipitation.traceFloor[prefs.precipitation];
  // Snowfall is the other field (besides pressure_msl) that Open-Meteo does
  // not convert to the caller's precipitation unit — it reports cm unless
  // precipitation_unit=inch was requested. The trace floor is in that unit, so
  // the check needs the converted value. It prints as a depth: cm, as in the
  // forecast, or inches with the two decimals of the amounts beside it.
  const snowfall = finiteSampleAt([current.snowfall ?? null], 0);
  if (current.precipitation != null && current.precipitation >= traceFloor) {
    output += `\n## Recent Precipitation\n`;
    output += `**${precipitationPeriodLabel(current.interval, response.current_units?.interval)}:** ${withLabel(current.precipitation, precipU, precipDecimals)}\n`;

    if (current.rain != null && current.rain >= traceFloor) {
      output += `**Rain:** ${withLabel(current.rain, precipU, precipDecimals)}\n`;
    }
    if (current.showers != null && current.showers >= traceFloor) {
      output += `**Showers:** ${withLabel(current.showers, precipU, precipDecimals)}\n`;
    }
    if (snowfall !== undefined && snowfallToPrecipUnit(snowfall, prefs) >= traceFloor) {
      const depth = prefs.precipitation === 'mm' ? formatSnowfallDepth(snowfall, prefs) : withLabel(snowfall, precipU, precipDecimals);
      output += `**Snowfall:** ${depth}\n`;
    }
  }

  // Fire Weather section (optional) — a server-computed Fosberg index off the
  // model values already in hand; this path never makes a NOAA call.
  if (includeFireWeather) {
    output += formatOpenMeteoFireWeather(
      current.temperature_2m,
      current.relative_humidity_2m,
      current.wind_speed_10m,
      current.vapour_pressure_deficit,
      current.soil_moisture_0_to_1cm,
      prefs,
      current.soil_moisture_1_to_3cm
    );
    output += await droughtLineSuffix(droughtLine);
  }

  // Climate Normals section (optional)
  const normalsDay = includeNormals ? getDateComponents(current.time, timezone) : null;
  if (normalsDay) {
    const { month, day } = normalsDay;

    // Daily values are already in the caller's units — no conversion needed.
    const currentTemps = {
      high: high != null ? Math.round(high) : undefined,
      low: low != null ? Math.round(low) : undefined
    };

    const normalsSection = await renderNormalsSection(
      openMeteoService,
      nceiService,
      latitude,
      longitude,
      month,
      day,
      currentTemps,
      prefs,
      acisService,
      countryCode
    );

    // US temperature records: independent of the normals fetch above (D4/A5)
    // — a records line can render even if normals failed, and vice versa.
    // This site is reachable for a US point via explicit source="openmeteo".
    let recordsLine: string | undefined;
    if (isInUS(latitude, longitude) && acisService) {
      try {
        recordsLine = await getRecordsLine(acisService, latitude, longitude, month, day, prefs, countryCode);
      } catch {
        // getRecordsLine never throws, but stay defensive per D4 — records
        // must never fail the primary current-conditions response.
      }
    }
    output += composeClimateSection(normalsSection, recordsLine);
  }

  output += `\n---\n`;
  output += `*Data source: Open-Meteo (Global) — model-interpolated values, not station observations*\n`;

  return output;
}

/** Sky cover abbreviations as they appear in the decoded `clouds[].cover` field. */
const METAR_CLOUD_COVER: Record<string, string> = {
  SKC: 'Sky clear',
  CLR: 'Clear',
  NCD: 'No cloud detected',
  NSC: 'No significant cloud',
  FEW: 'Few clouds',
  SCT: 'Scattered clouds',
  BKN: 'Broken clouds',
  OVC: 'Overcast',
  OVX: 'Obscured'
};

/**
 * Covers that mean no direct sun for the WBGT sun qualifier: `OVC` is 8 oktas;
 * `OVX` is how this feed spells a `VV` group (an obscured sky, no sky visible),
 * verified at `tests/live/metar.test.ts:162`. A literal `VV` never arrives (G48).
 */
const METAR_OVERCAST_COVERS = new Set(['OVC', 'OVX']);

/**
 * Present-weather abbreviations from the `wxString` field. Only the codes
 * that actually appear with any frequency are decoded; anything else falls
 * through as the raw token, which is still meaningful to a pilot and honest
 * to everyone else.
 */
const METAR_WEATHER_CODES: Record<string, string> = {
  BR: 'mist', FG: 'fog', FU: 'smoke', HZ: 'haze', DU: 'dust', SA: 'sand',
  VA: 'volcanic ash', PY: 'spray', PO: 'dust whirls', SQ: 'squalls',
  FC: 'funnel cloud', SS: 'sandstorm', DS: 'duststorm',
  DZ: 'drizzle', RA: 'rain', SN: 'snow', SG: 'snow grains', IC: 'ice crystals',
  PL: 'ice pellets', GR: 'hail', GS: 'small hail', UP: 'unknown precipitation',
  TS: 'thunderstorm', SH: 'showers', FZ: 'freezing', BL: 'blowing',
  DR: 'drifting', MI: 'shallow', BC: 'patches', PR: 'partial'
};

/**
 * Decode a `wxString` such as `-RA BR` or `+TSRA` into readable text.
 * Intensity prefixes and the `VC` (vicinity) qualifier are handled; the
 * two-letter codes are then decoded in order and joined.
 */
function describeMetarWeather(wxString: string): string {
  const groups = wxString.trim().split(/\s+/).filter(Boolean);

  const described = groups.map(group => {
    // No sign is an intensity before `FC`: `+FC` is the code for a tornado or a waterspout, and
    // no code means a light funnel cloud.
    const funnelFirst = /^[+-](?:VC)?FC/.test(group);
    const tornado = funnelFirst && group.startsWith('+');

    let rest = group;
    const qualifiers: string[] = [];

    if (rest.startsWith('-')) {
      if (!funnelFirst) qualifiers.push('light');
      rest = rest.slice(1);
    } else if (rest.startsWith('+')) {
      if (!funnelFirst) qualifiers.push('heavy');
      rest = rest.slice(1);
    }
    if (rest.startsWith('VC')) {
      qualifiers.push('in the vicinity');
      rest = rest.slice(2);
    }

    const parts: string[] = [];
    for (let i = 0; i + 1 < rest.length + 1; i += 2) {
      const code = rest.slice(i, i + 2);
      if (code.length < 2) break;
      parts.push(METAR_WEATHER_CODES[code] ?? code);
    }
    if (tornado) {
      parts.splice(0, 1, parts.length > 1 ? 'tornado or waterspout with' : 'tornado or waterspout');
    }

    if (parts.length === 0) return group;

    // "in the vicinity" reads as a suffix; intensity reads as a prefix.
    const vicinity = qualifiers.includes('in the vicinity');
    const intensity = qualifiers.filter(q => q !== 'in the vicinity');
    const body = [...intensity, ...parts].join(' ');
    return vicinity ? `${body} in the vicinity` : body;
  });

  const joined = described.join(', ');
  return joined.charAt(0).toUpperCase() + joined.slice(1);
}

/** ICAO prefixes of US stations, where `CLR` is the code of an automatic station for no cloud up to 12,000 ft. */
const US_STATION = /^(?:K|P[AFGHMOP]|T[IJ])/;
/** A cloud that the remarks name, as a kind or a layer. An observer can write `SKC` and add `RMK ISOL CI`. */
const CLOUD_IN_REMARKS = /^(?:(?:FEW|SCT|BKN|OVC|VV)(?:[\d/].*)?|CIG|(?:(?:CI|CC|CS|AC|AS|NS|SC|ST|CU|CB|CF|SF|TCU|ACC)\d?)+|(?:AC|CC|SC)SL|CBMAM|CLDS?)$/;

/** The header of a report, with its station. */
const REPORT_HEADER = /^(?:(?:METAR|SPECI) )?(?:COR )?([A-Z][A-Z0-9]{3}) \d{6}Z /;
/** The header of another report further on, also with a space missing. `NEXT 010600Z` is a remark on the next report. */
const SECOND_HEADER = /(?!NEXT|LAST)[A-Z][A-Z0-9]{3} ?\d{6}Z/;

/**
 * What a report with no cloud layer says of the sky, or `undefined` when it says nothing. Read from the code in the raw
 * text, because the feed's own `cover` is `CLR` for `NCD` and `NSC` too. Each code promises no more than it means.
 * Only the one report of the station shown counts.
 */
function clearSkyText(station: string, rawOb: unknown, prefs: UnitPreferences): string | undefined {
  if (!hasText(rawOb)) return undefined;
  // `=` ends a report, and can touch its last group
  const text = rawOb.replace(/[\s=]+/g, ' ').trim();
  const header = REPORT_HEADER.exec(text);
  if (header?.[1] !== station || SECOND_HEADER.test(text.slice(header[0].length))) return undefined;
  if (text.split(/\sRMK\b/).slice(1).join(' ').split(/\s+/).some(group => CLOUD_IN_REMARKS.test(group))) return undefined;
  // Up to the remarks or the trend, which speaks of a later sky
  const groups = text.slice(header[0].length).split(/\s(?:RMK|NOSIG|TEMPO|BECMG|INTER)\b/)[0].split(' ');
  const codes = groups.filter(group => /^(?:SKC|CLR|NSC|NCD|CAVOK)$/.test(group));
  // A layer, a hidden sky or a cloud group that could not be measured contradicts the code.
  if (codes.length !== 1 || groups.some(group => /^(?:FEW|SCT|BKN|OVC|VV|\/{6})/.test(group))) return undefined;

  const ofSensor = '(automatic station, which sees only up to a limit)';
  switch (codes[0]) {
    case 'CAVOK':
      return `No cloud reported below ${formatHeightFromFt(5000, prefs)}; higher cloud is possible`;
    case 'NSC':
      return 'No significant cloud reported; higher cloud is possible';
    case 'NCD':
      return `No cloud detected ${ofSensor}`;
    case 'CLR':
      return US_STATION.test(station)
        ? `No cloud reported below ${formatHeightFromFt(12000, prefs)} (automatic station)`
        : `No cloud reported ${ofSensor}`;
    default:
      return groups.includes('AUTO') ? `No cloud reported ${ofSensor}` : 'No cloud reported';
  }
}

/** Render the sky-condition layers, low to high, with bases in the caller's unit. */
function formatMetarSky(pick: StationPick, prefs: UnitPreferences): string | undefined {
  const clouds = pick.observation.clouds;
  if (!clouds) return undefined;
  if (clouds.length === 0) return clearSkyText(pick.observation.icaoId, pick.observation.rawOb, prefs);

  const layers = clouds.flatMap(layer => {
    if (!hasText(layer?.cover)) {
      return layer?.base != null && Number.isFinite(layer.base)
        ? [`Cloud at ${formatHeightFromFt(layer.base, prefs)} (cover not given)`]
        : [];
    }
    const description = METAR_CLOUD_COVER[layer.cover] ?? layer.cover;
    // `base` is feet AGL — verified against the raw text (SCT110 -> 11000).
    return layer.base != null && Number.isFinite(layer.base)
      ? `${description} at ${formatHeightFromFt(layer.base, prefs)}`
      : description;
  });

  return layers.join(', ');
}

/**
 * Direction 0 with speed 0 is the code of a report for calm (`00000KT`); north is 360. A light wind that rounds to 0
 * keeps its direction, and a report with a gust is shown as it came.
 */
function isCalmReport(direction: unknown, speed: number, gust: number | null | undefined): boolean {
  return direction === 0 && speed === 0 && !(gust != null && gust > 0);
}

/**
 * Message shown when no station within any search tier can answer for this point. `complete` is whether the reports of
 * the last 6 hours were all read: only then does the text speak for that time. With `cut`, a list of the source had its
 * most rows, so a station can be missing from it, and the text speaks only for what was received.
 */
function noStationMessage(prefs: UnitPreferences, { complete, cut }: { complete: boolean; cut: boolean }, droughtSuffix = ''): string {
  const far = withLabel(convertDistanceFromKm(250, prefs), distanceLabel(prefs), 0);

  let output = `# Current Conditions — ${cut ? 'No Usable Station Report Found' : 'No Recent Station Report Nearby'}\n\n`;
  if (cut) {
    output += `ℹ️ **No usable METAR report within ${far} was in the reports received**\n\n`;
    output += `The source sends ${METAR_MAX_ROWS} reports at most and sent that many, so a station nearby can be missing. `;
  } else if (complete) {
    output += `ℹ️ **No METAR station within ${far} has reported in the last 6 hours**\n\n`;
    output += `There may be no station there, or one that has stopped reporting: the source lists no report. `;
  } else {
    output += `ℹ️ **No METAR station within ${far} has a recent report**\n\n`;
    output += `The reports of the last 6 hours could not all be read, so there may be an older one. `;
  }
  output += `METAR coverage follows airports, so `;
  output += `remote land and open ocean have real gaps.\n\n`;
  output += `**Tip:** use \`source: "openmeteo"\` for model-interpolated conditions `;
  output += `at these exact coordinates. Those are an estimate rather than a `;
  output += `measurement, which is why they are not substituted automatically here.\n`;
  // The drought line (`include_fire_weather`), in a section of its own before
  // the footer; nothing at all when there is no line.
  if (droughtSuffix) {
    output += `\n## Fire Weather\n${droughtSuffix}`;
  }
  output += `\n---\n`;
  output += `*Data source: NOAA Aviation Weather Center (aviationweather.gov) — METAR station observation*\n`;

  return output;
}

/** `a`, `a and b`, or `a, b and c` — for naming the fields a report omits. */
function joinFieldNames(names: string[]): string {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/**
 * The station that answers for a point, searched only as widely as it has to be. `pickNearestStation` makes one
 * choice from every usable report seen so far, and `isSearchDone` says when a wider circle cannot change it; this
 * supplies the I/O (assumption A9). Each tier's boxes hold its whole circle (`sphericalCapBoxes`).
 *
 * A request that fails, a row that cannot be read, and a list as long as the source sends at most, leave the search
 * incomplete. The report at hand is then still the answer, and the text claims nothing about other stations. With no
 * report at hand a failure or a damaged row is an error, never "no station". A search over the date line is two
 * requests, and one that fails does not cost the report of the other. Once there is a report at hand, or one of the
 * two has failed, a request has no retry. The clock is read after each wait.
 *
 * These requests give reports of about the last hour only. When they give no station, one more search asks for the last
 * 6 hours within `FAR_MAX_KM`, because no station farther away counts, so that an airport that reports every 3 hours is
 * found. It is not tried again.
 */
async function findMetarStation(
  aviationWeatherService: AviationWeatherService,
  latitude: number,
  longitude: number
): Promise<{ pick: StationPick | null; complete: boolean; cut: boolean; now: Date }> {
  const seen = new Map<string, MetarObservation>();
  let pick: StationPick | null = null;
  let unread = false;
  let cut = false;
  /** One circle, as one box or two; keeps the newest report of each station. Returns the first failure. */
  const search = async (degrees: number, retry: boolean, hours?: number): Promise<unknown> => {
    let failure: unknown;
    for (const box of sphericalCapBoxes(latitude, longitude, degrees)) {
      try {
        const rows = await aviationWeatherService.getMetarsInBoundingBox(box, retry && failure === undefined, hours);
        cut ||= rows.length >= METAR_MAX_ROWS;
        for (const row of rows) {
          if (row === null) {
            unread = true;
          } else if (!(row.obsTime <= (seen.get(row.icaoId)?.obsTime ?? -Infinity))) {
            seen.set(row.icaoId, row);
          }
        }
      } catch (error) {
        failure ??= error ?? new Error('METAR search failed');
      }
    }
    return failure;
  };
  let now = new Date();
  for (const tier of SEARCH_TIERS) {
    const failure = await search(tier, pick === null);
    now = new Date();
    pick = pickNearestStation([...seen.values()], latitude, longitude, now, tier);
    if (failure !== undefined) {
      if (!pick) throw failure;
      logger.info('METAR search not complete; the station at hand answers', { ...describeErrorForLogging(failure) });
      return { pick, complete: false, cut, now };
    }
    if (pick && isSearchDone(pick, tier * KM_PER_ARC_DEGREE)) break;
  }
  if (!pick && unread) {
    throw new ServiceUnavailableError('AviationWeather', 'AviationWeather API returned station reports that could not be read');
  }
  if (!pick) {
    const reach = FAR_MAX_KM / KM_PER_ARC_DEGREE;
    const failure = await search(reach, false, STALE_MAX_AGE_MINUTES / 60);
    if (failure !== undefined) {
      unread = true;
      logger.info('METAR reports of the last 6 hours not available', { ...describeErrorForLogging(failure) });
    }
    now = new Date();
    pick = pickNearestStation([...seen.values()], latitude, longitude, now, reach);
  }
  return { pick, complete: !unread && !cut, cut, now };
}

/**
 * Format current conditions from a METAR station observation (worldwide).
 *
 * Station identity, distance, and observation age are not decoration on this
 * path — they are what makes the number interpretable. A METAR is a real
 * instrument reading, but it was taken at an airport that may be tens of
 * kilometres away, up to an hour ago. All three are always shown.
 *
 * See docs/metar-plan.md D5 (output) and D6 (units).
 */
async function formatMetarCurrentConditions(
  aviationWeatherService: AviationWeatherService,
  openMeteoService: OpenMeteoService,
  nceiService: NCEIService,
  latitude: number,
  longitude: number,
  includeFireWeather: boolean,
  includeNormals: boolean,
  prefs: UnitPreferences,
  acisService?: AcisService,
  droughtLine?: Promise<string>,
  countryCode?: string
): Promise<string> {
  const { pick, complete, cut, now } = await findMetarStation(aviationWeatherService, latitude, longitude);

  if (!pick) {
    logger.info('No usable METAR station within any search tier', {
      widestTierDegrees: SEARCH_TIERS[SEARCH_TIERS.length - 1]
    });
    // No station, but the drought line is a fact about the place, not about a
    // station: `source: "metar"` must not drop it. An empty suffix leaves the
    // no-station bytes unchanged.
    return noStationMessage(prefs, { complete, cut }, await droughtLineSuffix(droughtLine));
  }

  const obs = pick.observation;
  // The station's clock, not the caller's — matching how the NOAA path derives
  // its own. obsTime is epoch seconds, not milliseconds and not an ISO string.
  const timezone = guessTimezoneFromCoords(obs.lat, obs.lon);
  const observedIso = new Date(obs.obsTime * 1000).toISOString();

  let output = `# Current Conditions — ${obs.name} (${obs.icaoId})\n\n`;

  const distance = withLabel(convertDistanceFromKm(pick.distanceKm, prefs), distanceLabel(prefs), 0);
  output += `**Station:** ${obs.name} (${obs.icaoId}) — ${distance} ${pick.bearing} `;
  const elevation = obs.elev != null && Number.isFinite(obs.elev)
    ? `, elev ${formatElevationFromM(obs.elev, prefs)}`
    : '';
  output += `of the requested point${elevation}\n`;

  // The picker counts a report ahead of the clock as 0 minutes old, so its
  // words come from the report's own time, against the clock that chose it.
  const aheadText = aheadOfClockText(observedIso, now.getTime());
  const age = formatObservationAge(pick.ageMinutes);
  // The METAR path keeps getTimezoneAbbreviation rather than
  // formatInTimezoneWithZone. getTimezoneAbbreviation falls back to ZZZZ where
  // ICU has no short name, so this line's output stays as it was. The label
  // matters here because this clock is the *station's*, not the requested
  // point's, and the station may be distant.
  const zoneLabel = getTimezoneAbbreviation(timezone, new Date(obs.obsTime * 1000));
  output += `**Observed:** ${formatInTimezone(observedIso, timezone, 'medium', prefs.timeFormat)}`;
  output += `${zoneLabel ? ` ${zoneLabel}` : ''} (${aheadText ?? age})\n`;

  // Caveats, each only when it applies. These are the difference between a
  // number a reader can trust and one they cannot.
  if (pick.far) {
    const differ = 'conditions at your exact location may differ substantially';
    if (complete) {
      const nearest = pick.nearerOlder
        ? `Nearest station with a report of the last ${pick.stale ? '6 hours' : `${FRESH_MAX_AGE_MINUTES} minutes`}`
        : 'Nearest station with a recent report';
      output += `\n⚠️ **${nearest} is ${distance} away** — ${differ}.\n`;
    } else {
      output += `\n⚠️ **This station is ${distance} away** — the search for a nearer one was not complete, and ${differ}.\n`;
    }
  }
  if (aheadText !== null) {
    output += AHEAD_OF_CLOCK_WARNING;
  } else if (pick.stale) {
    const others = !complete
      ? 'the search for a more recent report nearby was not complete'
      : pick.newerNearby
        ? `no station nearby has reported in the last ${FRESH_MAX_AGE_MINUTES} minutes`
        : 'no station nearby has reported more recently';
    output += `\n⚠️ **Observation is ${age}** — ${others}.\n`;
  }
  if (obs.metarType === 'SPECI') {
    output += `\n**Special report (SPECI):** issued off the hourly cycle because `;
    output += `conditions changed significantly.\n`;
  }

  output += `\n`;

  // --- Measurements (D6 units). Absent fields are omitted, never blanked:
  // wgst appears in 14% of reports and wxString in 8%, so sparse is normal.
  // A value whose display conversion overflows is omitted like an absent one;
  // the thermal inputs below read the measurements, not the display text.
  const dewpText =
    obs.dewp != null && Number.isFinite(obs.dewp) ? temperatureFromCText(obs.dewp, prefs) : null;
  if (obs.temp != null && Number.isFinite(obs.temp)) {
    const tempText = temperatureFromCText(obs.temp, prefs);
    if (tempText !== null) {
      const extras: string[] = [];
      // Humidity only beside a shown dew point, and only when it is finite: two
      // huge operands make the Magnus formula Inf / Inf.
      if (obs.dewp != null && Number.isFinite(obs.dewp) && dewpText !== null) {
        extras.push(`dew point ${dewpText}`);
        const humidity = finiteOrNull(relativeHumidityFromDewpoint(obs.temp, obs.dewp));
        if (humidity !== null) extras.push(`humidity ${humidity}%`);
      }
      output += `**Temperature:** ${tempText}`;
      output += extras.length > 0 ? ` (${extras.join(', ')})\n` : `\n`;
    } else if (dewpText !== null) {
      output += `**Dew Point:** ${dewpText}\n`;
    }

    // Thermal stress, computed from the METAR itself in fixed native units (G69:
    // the shared renderer converts only for display): air temperature and dew
    // point in °C, sustained wind in knots. Sun and sky are the station's at the
    // observation's own time, because the station can be tens of km away and up
    // to an hour old, and the line must agree with the **Observed:** line above.
    // A report ahead of the clock gives no time that can be trusted, so the sun
    // is unknown then. The sky is of the same report, so it stays.
    const tempF = celsiusToFahrenheit(obs.temp);
    const windMph = obs.wspd != null && Number.isFinite(obs.wspd) ? knotsToMph(obs.wspd) : null;
    const computedWindChillF = windMph !== null ? calculateWindChillF(tempF, windMph) : null;
    const rh =
      obs.dewp != null && Number.isFinite(obs.dewp) ? relativeHumidityFromDewpoint(obs.temp, obs.dewp) : null;
    const observedAtMs = obs.obsTime * 1000;
    const metarSunUp =
      aheadText === null && Number.isFinite(observedAtMs) && Number.isFinite(obs.lat) && Number.isFinite(obs.lon)
        ? isSunUp(obs.lat, obs.lon, new Date(observedAtMs))
        : null;
    const reportedCovers = (obs.clouds ?? [])
      .map(layer => layer?.cover)
      .filter((cover): cover is string => typeof cover === 'string' && cover !== '');
    const metarOvercast =
      reportedCovers.length === 0 ? null : reportedCovers.some(cover => METAR_OVERCAST_COVERS.has(cover));
    output += formatThermalStress(
      coldValueWhenUncomputed(computedWindChillF, tempF, windMph),
      tempF,
      rh,
      prefs,
      computedWindChillF !== null ? 'windChill' : windMph !== null ? 'airTempCalm' : 'airTempNoWind',
      wbgtSunExposure({ sunUp: metarSunUp, overcast: metarOvercast })
    );
  } else if (dewpText !== null) {
    output += `**Dew Point:** ${dewpText}\n`;
  }

  // Wind: knots natively, so kt -> m/s -> the caller's unit.
  const windDirection = parseWindDirection(obs.wdir);
  if (obs.wspd != null && Number.isFinite(obs.wspd)) {
    const speed = withLabel(
      convertWindFromMps(obs.wspd * KNOTS_TO_MPS, prefs),
      windSpeedLabel(prefs),
      0
    );

    let wind: string;
    if (isCalmReport(windDirection, obs.wspd, obs.wgst)) {
      wind = 'calm';
    } else if (windDirection === 'variable') {
      // No compass point for a wind that has no direction.
      wind = `Variable at ${speed}`;
    } else if (windDirection !== undefined) {
      wind = `${windDirectionFromDegrees(windDirection)} (${Math.round(windDirection)}°) at ${speed}`;
    } else {
      wind = speed;
    }

    if (obs.wgst != null && Number.isFinite(obs.wgst)) {
      wind += `, gusting to ${withLabel(
        convertWindFromMps(obs.wgst * KNOTS_TO_MPS, prefs),
        windSpeedLabel(prefs),
        0
      )}`;
    }

    output += `**Wind:** ${wind}\n`;
  }

  // Visibility: statute miles natively. The "+" qualifier is a floor, not a
  // measurement, so it survives conversion as a leading "+".
  const visibility = parseVisibilityMiles(obs.visib);
  if (visibility) {
    const value = convertDistanceFromKm(milesToKm(visibility.miles), prefs);
    const decimals = value < 10 ? 1 : 0;
    const shown = withLabel(value, distanceLabel(prefs), decimals);
    output += `**Visibility:** ${visibility.qualifier === 'plus' ? '+' : ''}${shown}\n`;
  }

  const sky = formatMetarSky(pick, prefs);
  if (sky) {
    output += `**Sky:** ${sky}\n`;
  }

  if (hasText(obs.wxString)) {
    output += `**Weather:** ${describeMetarWeather(obs.wxString)}\n`;
  }

  // Pressure: hPa natively, so hPa -> Pa -> the caller's unit.
  if (obs.altim != null && Number.isFinite(obs.altim)) {
    output += `**Pressure:** ${formatPressureFromPa(obs.altim * 100, prefs)}`;
    output += obs.slp != null && Number.isFinite(obs.slp)
      ? ` (altimeter setting; sea level ${formatPressureFromPa(obs.slp * 100, prefs)})\n`
      : ` (altimeter setting)\n`;
  } else if (obs.slp != null && Number.isFinite(obs.slp)) {
    output += `**Pressure:** ${formatPressureFromPa(obs.slp * 100, prefs)} (sea level)\n`;
  }

  if (obs.fltCat) {
    output += `**Flight category:** ${obs.fltCat}\n`;
  }

  // The observation of record. This is the pilot-facing value, shipped without
  // a pilot-facing tool.
  output += `\n\`${obs.rawOb}\`\n`;

  // Fire weather (optional) — a Fosberg index computed from this station's own
  // temperature, dew point and sustained wind. A METAR arrives in fixed native
  // units (°C, knots), unlike Open-Meteo's caller-unit values (global-fire-
  // weather D4), so the inputs are converted directly and never through the
  // caller's preferences: the index cannot move with them. RH is the rounded
  // value the humidity line prints; temperature and wind are the station's
  // unrounded values, because rounding them to the display would make the index
  // depend on the unit system. A recomputation from the rounded temperature and
  // wind lines can therefore differ by 1 at a rounding seam. Gusts never enter;
  // missing inputs are named, not faked.
  if (includeFireWeather) {
    output += `\n## Fire Weather\n\n`;

    const temp = obs.temp;
    const dewp = obs.dewp;
    const wspd = obs.wspd;
    const hasTemp = temp != null && Number.isFinite(temp);
    const hasDewp = dewp != null && Number.isFinite(dewp);
    const hasWind = wspd != null && Number.isFinite(wspd);

    if (!hasTemp || !hasDewp || !hasWind) {
      const missing: string[] = [];
      if (!hasTemp) missing.push('temperature');
      if (!hasDewp) missing.push('dew point');
      if (!hasWind) missing.push('wind speed');
      output += `⚠️ Fire weather index unavailable — the ${obs.icaoId} report omits ${joinFieldNames(missing)}.\n`;
    } else {
      const ffwi = calculateFosbergIndex(
        celsiusToFahrenheit(temp),
        relativeHumidityFromDewpoint(temp, dewp),
        knotsToMph(wspd)
      );
      if (Number.isFinite(ffwi)) {
        output += formatFosbergIndexLines(ffwi);
        output += `*Derived by this server from the ${obs.icaoId} observation above — not an official fire-danger rating. Heed warnings from your national fire authority.*\n`;
      } else {
        output += `⚠️ Fire weather index unavailable for this observation.\n`;
      }
    }

    // isInUS is a coarse routing box that also covers Canadian border points
    // such as Toronto (G53), so the advice is worded to stay true there.
    if (isInUS(latitude, longitude)) {
      output += `\nFor a US location, NOAA publishes Haines, grassland and red-flag indices — use \`source: "noaa"\`.\n`;
    }
    output += await droughtLineSuffix(droughtLine);
  }

  // Climate normals (optional) — supported here exactly as on the other two
  // paths (D7): they need only the coordinates and the date.
  // The observation's calendar day at the station, not on the server.
  const normalsDay = includeNormals ? getDateComponents(observedIso, timezone) : null;
  if (normalsDay) {
    const { month, day } = normalsDay;

    // No comparable station high/low on this path — normals render on their own.
    const normalsSection = await renderNormalsSection(
      openMeteoService,
      nceiService,
      latitude,
      longitude,
      month,
      day,
      {},
      prefs,
      acisService,
      countryCode
    );

    // US temperature records, independent of the normals fetch above — either
    // can render without the other. Non-US makes no ACIS request at all.
    let recordsLine: string | undefined;
    if (isInUS(latitude, longitude) && acisService) {
      try {
        recordsLine = await getRecordsLine(acisService, latitude, longitude, month, day, prefs, countryCode);
      } catch {
        // getRecordsLine never throws, but records must never fail the
        // primary response.
      }
    }
    output += composeClimateSection(normalsSection, recordsLine);
  }

  output += `\n---\n`;
  output += `*Data source: NOAA Aviation Weather Center (aviationweather.gov) — METAR station observation*\n`;

  return output;
}
