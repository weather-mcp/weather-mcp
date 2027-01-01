/**
 * Handler for get_air_quality tool
 */

import { AsyncResource } from 'node:async_hooks';
import { OpenMeteoService } from '../services/openmeteo.js';
import { LocationStore } from '../services/locationStore.js';
import { GeocodingService } from '../services/geocoding.js';
import { resolveLocationAsync, prependLocationLine } from '../utils/locationResolver.js';
import { validateOptionalBoolean, validatePositiveInteger } from '../utils/validation.js';
import {
  getUSAQICategory,
  getEuropeanAQICategory,
  getUVIndexCategory,
  getPollutantInfo,
  formatPollutantConcentration,
  shouldUseUSAQI,
  aqiScaleNeedsCountry,
  primaryAqiIsUsForCountry,
  AQI_SCALE_LOOKUP_WAIT_MS
} from '../utils/airQuality.js';
import type { AQICategory, UVIndexCategory } from '../utils/airQuality.js';
import { localHourOf, pastMidnightLine } from '../utils/pastDays.js';
import { displayValue } from '../utils/displayBanding.js';
import type {
  OpenMeteoAirQualityResponse,
  OpenMeteoAirQualityHourlyData,
  OpenMeteoAirQualityCurrentData
} from '../types/openmeteo.js';
import type { GooglePollenService, PollenDay } from '../services/googlePollen.js';
import { GooglePollenKeyRejectedError, isPollenDayOver } from '../services/googlePollen.js';
import type { GooglePollenDailyInfo } from '../types/googlePollen.js';
import type { EcccAqhiService } from '../services/ecccAqhi.js';
import type { NominatimService } from '../services/nominatim.js';
import { aqhiSectionText, fetchAqhiSection } from './aqhiSection.js';
import { buildSingaporeAirSection, type SingaporeAirSource } from './singaporeAirSection.js';
import { fetchSmokeForecast, smokeSectionText, type SmokeForecastSource } from './smokeSection.js';
import { logger, describeErrorForLogging } from '../utils/logger.js';
import { wasLogged } from '../utils/loggedFailure.js';
import {
  endsBeforeLocalMidnight,
  hoursAfterLastRow,
  endsWithItsDate,
  hoursOnPlaceClock,
  hoursOfRequest,
  isWholeHourlyAxis,
  runningHourRow,
  type RequestedHours
} from '../utils/answerClock.js';
import { hasText } from '../utils/noaaForecastPeriod.js';
import { singleLineText } from '../utils/upstreamText.js';
import { clockZoneOfAnswer, formatWallClockDateTime, zoneNameFromCoords } from '../utils/timezone.js';
import { isReadable } from '../utils/unfinishedDay.js';
import type { UnitPreferences } from '../config/units.js';
import { formatElevationFromM } from '../utils/unitFormat.js';
import { resolveUnitPreferences } from '../utils/unitPreferences.js';

interface AirQualityArgs {
  latitude?: number;
  longitude?: number;
  location_name?: string;
  city_name?: string;
  forecast?: boolean;
  forecast_days?: number;
}

const DEFAULT_FORECAST_DAYS = 5;
const MAX_FORECAST_DAYS = 7; // Open-Meteo air quality API limit (168 hours)

/** Round an AQI the way every render site prints it (Math.round) and band that figure. */
function bandAqi(raw: number, useUSAQI: boolean): { shown: number; category: AQICategory } {
  const shown = Math.round(raw);
  return { shown, category: useUSAQI ? getUSAQICategory(shown) : getEuropeanAQICategory(shown) };
}

/**
 * The pollutants whose sub-index sets the index on the shown scale, in the scale's own order.
 * Empty unless every part of that scale is a finite number (a missing part could be the one that
 * sets it), and unless at least one part's rounded value equals the displayed index.
 */
function mainPollutantNames(
  current: OpenMeteoAirQualityCurrentData,
  shownIsUs: boolean,
  shownIndex: number
): string[] {
  const parts: Array<{ name: string; value: number | null | undefined }> = shownIsUs
    ? [
        { name: 'PM2.5', value: current.us_aqi_pm2_5 },
        { name: 'PM10', value: current.us_aqi_pm10 },
        { name: 'nitrogen dioxide', value: current.us_aqi_nitrogen_dioxide },
        { name: 'ozone', value: current.us_aqi_ozone },
        { name: 'sulphur dioxide', value: current.us_aqi_sulphur_dioxide },
        { name: 'carbon monoxide', value: current.us_aqi_carbon_monoxide }
      ]
    : [
        { name: 'PM2.5', value: current.european_aqi_pm2_5 },
        { name: 'PM10', value: current.european_aqi_pm10 },
        { name: 'nitrogen dioxide', value: current.european_aqi_nitrogen_dioxide },
        { name: 'ozone', value: current.european_aqi_ozone },
        { name: 'sulphur dioxide', value: current.european_aqi_sulphur_dioxide }
      ];
  const allFinite = parts.every(part => part.value != null && Number.isFinite(part.value));
  if (!allFinite) return [];
  return parts
    .filter(part => Math.round(part.value as number) === shownIndex)
    .map(part => part.name);
}

/** The `**Main pollutant:**` line, or '' when the parts do not prove one. */
function mainPollutantLine(
  current: OpenMeteoAirQualityCurrentData,
  shownIsUs: boolean,
  shownIndex: number
): string {
  const names = mainPollutantNames(current, shownIsUs, shownIndex);
  return names.length > 0 ? `**Main pollutant:** ${names.join(' and ')}\n` : '';
}

/**
 * The US AQI's particle part is a 24-hour mean, and the PM2.5 printed below it is the hour's, so fresh smoke can
 * stand under a mild category. The European index follows the hour. `isSecond` is for the US AQI on the line for
 * reference, which stands below the pollutants.
 */
function particleMeanLine(current: OpenMeteoAirQualityCurrentData, isSecond = false): string {
  if (!Number.isFinite(current.us_aqi_pm2_5 ?? NaN)) return '';
  const hour = current.pm2_5 == null ? '' : ` The PM2.5 ${isSecond ? 'above' : 'below'} is for this hour.`;
  return `*The particle part of ${isSecond ? 'the US' : 'this'} index is a 24-hour mean, so it lags when smoke arrives or clears.${hour}*\n\n`;
}

/** Same for UV: `decimals` is what the render site passes to toFixed (0 => Math.round). */
function bandUv(raw: number, decimals: 0 | 1): { shown: number; category: UVIndexCategory } {
  const shown = decimals === 0 ? Math.round(raw) : displayValue(raw, decimals);
  return { shown, category: getUVIndexCategory(shown) };
}

/** The heading's displayed UV from which an hour counts as strong (the WHO protection level). */
const STRONG_UV_SHOWN = 3;

/** The UV of a day whose known peak is low and whose hours are not all there. */
const UV_NOT_KNOWN = ' · UV not known (data incomplete)';

/** One-line footnote for the UV hours line, printed once per response. */
const UV_HOURS_FOOTNOTE =
  '*UV hours are hourly CAMS model values, rounded as in the day heading. The UV in get_forecast comes from another model and can differ. A day without a UV line has no hour at 3 or higher in the data shown.*';

/** How much of a day's sun the data holds: the known hours from its start, and whether they are all of it. */
interface UvDaylight {
  count: number;
  known: boolean;
}

/**
 * `entries` are the day's hours (first shown index to the last of that date in the whole array);
 * `present(i)` says whether the hour has a UV value that the AQI trim has not dropped. The sun is
 * known when the list is whole, there is no hole before the end, and the end is the day's last hour or a 0 from
 * noon on (before noon a 0 is the night before sunrise).
 */
function uvDaylight(
  times: string[],
  entries: number[],
  uvOf: (i: number) => number | undefined,
  present: (i: number) => boolean,
  isWhole: boolean
): UvDaylight {
  let n = 0;
  while (n < entries.length && present(entries[n])) {
    n++;
  }
  const noneAfter = entries.slice(n).every((i) => !present(i));
  const lastValue = n > 0 ? uvOf(entries[n - 1]) : undefined;
  const lastHour = n > 0 ? times[entries[n - 1]].slice(11, 13) : '';
  const reachesEnd = n === entries.length && lastHour === '23';
  return { count: n, known: isWhole && noneAfter && (reachesEnd || (lastValue === 0 && lastHour >= '12')) };
}

/**
 * The `- **UV 3 or higher:**` line for one day, or '' when it has none. A range is given only when
 * the day's sun is known, because it could bridge a missing hour.
 * Runs are by entry position, so a 23- or 25-hour day needs no hour arithmetic.
 */
function uvStrongHoursLine(
  times: string[],
  entries: number[],
  uvOf: (i: number) => number | undefined,
  { count: n, known }: UvDaylight,
  dayPeakShown: number | undefined,
  timeFormat: '12h' | '24h'
): string {
  if (!known) {
    return dayPeakShown !== undefined && dayPeakShown >= STRONG_UV_SHOWN
      ? '- **UV 3 or higher:** hours not known (the UV data for this day is incomplete)\n'
      : '';
  }

  const runs: string[] = [];
  let k = 0;
  while (k < n) {
    if (bandUv(uvOf(entries[k])!, 0).shown < STRONG_UV_SHOWN) {
      k++;
      continue;
    }
    let end = k;
    while (end + 1 < n && bandUv(uvOf(entries[end + 1])!, 0).shown >= STRONG_UV_SHOWN) {
      end++;
    }
    const first = formatHour(times[entries[k]], timeFormat);
    const last = formatHour(times[entries[end]], timeFormat);
    runs.push(end === k ? first : `${first} through ${last}`);
    k = end + 1;
  }
  if (runs.length === 0) {
    return '';
  }
  const joined = runs.length === 1
    ? runs[0]
    : runs.length === 2
      ? `${runs[0]}, and ${runs[1]}`
      : `${runs.slice(0, -1).join(', ')}, and ${runs[runs.length - 1]}`;
  return `- **UV 3 or higher:** ${joined}\n`;
}

/**
 * The six CAMS European-model pollen species, filtered to those carrying a
 * real number. Non-European points return HTTP 200 with every species null,
 * so an empty result is the "no CAMS coverage here" signal — shared by the
 * render block and the Google-fallback trigger so the two can never drift
 * (design plan D1).
 */
function finiteCamsPollen(
  current: OpenMeteoAirQualityCurrentData
): Array<{ label: string; value: number }> {
  return [
    { label: 'Alder', value: current.alder_pollen },
    { label: 'Birch', value: current.birch_pollen },
    { label: 'Grass', value: current.grass_pollen },
    { label: 'Mugwort', value: current.mugwort_pollen },
    { label: 'Olive', value: current.olive_pollen },
    { label: 'Ragweed', value: current.ragweed_pollen }
  ].filter(
    (species): species is { label: string; value: number } =>
      typeof species.value === 'number' && Number.isFinite(species.value)
  );
}

/**
 * The line for the part of PM10 that comes from wildfires, or '' when the CAMS model for Europe gives none to show:
 * no value, no unit or another one than the PM10 above it, more than that PM10, or an amount that prints as 0. No line says nothing about smoke,
 * and no text may say that this tool checks for it.
 */
function wildfireSmokeLine(data: OpenMeteoAirQualityResponse): string {
  // Read as unknown: the wire type is a declaration, not a check.
  const smoke: unknown = data.current?.pm10_wildfires;
  const pm10: unknown = data.current?.pm10;
  const units = singleLineText(data.current_units?.pm10_wildfires);
  if (typeof smoke !== 'number' || !Number.isFinite(smoke) || typeof pm10 !== 'number' || !Number.isFinite(pm10)) return '';
  // Two amounts can be compared only in one unit.
  if (units === undefined || units !== singleLineText(data.current_units?.pm10) || smoke > pm10) return '';
  // The printed number decides, so that the line can never read 0.00.
  if (!(parseFloat(formatPollutantConcentration(smoke, undefined)) > 0)) return '';
  return `**Wildfire smoke in this PM10:** ${formatPollutantConcentration(smoke, units)} (CAMS model for Europe, not a measurement)\n`;
}

/**
 * Whether the primary AQI block uses the US AQI (true) or the European AQI (false).
 * Never rejects. Decided once per call, so one call cannot show two scales.
 *
 * Outside the US AQI boxes → EAQI; inside them but outside the US–Canada overlap → US AQI;
 * both with no lookup. Inside the overlap, a known country decides (only `ca` gives EAQI).
 * With no known country, one Nominatim reverse lookup decides, bounded by
 * `AQI_SCALE_LOOKUP_WAIT_MS`. With no Nominatim service, a failed lookup or an expired wait,
 * the coordinate box answers (US AQI). A presentation choice: no failure here is an error.
 */
async function resolvePrimaryScaleIsUs(
  latitude: number,
  longitude: number,
  countryCode: string | undefined,
  nominatimService: NominatimService | undefined
): Promise<boolean> {
  if (!shouldUseUSAQI(latitude, longitude)) return false;
  // The country decides only inside the overlap band (G99): routing only, never rendered (G53).
  if (!aqiScaleNeedsCountry(latitude, longitude)) return true;
  if (countryCode) return primaryAqiIsUsForCountry(countryCode);
  if (!nominatimService) return true;

  const state = { expired: false };
  const EXPIRED = Symbol('expired');
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Ref'd on purpose (G114): it is the bound on this wait, and it is cleared below.
  const expiry = new Promise<typeof EXPIRED>(resolve => {
    timer = setTimeout(AsyncResource.bind(() => resolve(EXPIRED)), AQI_SCALE_LOOKUP_WAIT_MS);
  });

  // The rejection handler is attached before the race, so a late failure is never unhandled.
  // Two arguments exactly; the lookup shares reverseCountry's cache and single flight (G185).
  const lookup = nominatimService.reverseCountry(latitude, longitude).then(
    code => primaryAqiIsUsForCountry(code),
    (error: unknown) => {
      // One line per call: a rejection after the wait expired logs nothing.
      if (!state.expired && !wasLogged(error)) {
        logger.warn('AQI scale country lookup failed; using the coordinate box', {
          service: 'Nominatim',
          ...describeErrorForLogging(error)
        });
      }
      return true;
    }
  );

  try {
    const result = await Promise.race([lookup, expiry]);
    if (result === EXPIRED) {
      state.expired = true;
      logger.info('AQI scale country lookup wait expired; using the coordinate box', { service: 'Nominatim' });
      return true;
    }
    return result;
  } finally {
    clearTimeout(timer);
  }
}

export async function handleGetAirQuality(
  args: unknown,
  openMeteoService: OpenMeteoService,
  locationStore: LocationStore,
  geocodingService: GeocodingService,
  googlePollenService?: GooglePollenService,
  ecccAqhiService?: EcccAqhiService,
  nominatimService?: NominatimService,
  knownCountryCode?: string,
  neaService?: SingaporeAirSource,
  timeFormat?: '12h' | '24h',
  smokeService?: SmokeForecastSource,
  distanceUnit?: UnitPreferences['distance']
): Promise<{ content: Array<{ type: string; text: string }> }> {
  // Resolve location from coordinates, a saved location name, or a geocoded city name
  const resolved = await resolveLocationAsync(args as AirQualityArgs, locationStore, geocodingService);
  const { latitude, longitude } = resolved;
  const forecast = validateOptionalBoolean(
    (args as AirQualityArgs)?.forecast,
    'forecast',
    false
  );
  const rawForecastDays = (args as AirQualityArgs)?.forecast_days;
  const forecastDays = rawForecastDays === undefined
    ? DEFAULT_FORECAST_DAYS
    : validatePositiveInteger(rawForecastDays, 'forecast_days', 1, MAX_FORECAST_DAYS);

  // ECCC AQHI section (garnish, never rejects, null = no section). Started after
  // location validation so a bad input makes no ECCC request, and before the
  // Open-Meteo await so the two run concurrently. If Open-Meteo throws, the
  // promise is left running: it never rejects and its wait is bounded. Its text is made
  // after the last wait.
  const aqhiPromise = ecccAqhiService
    ? fetchAqhiSection(ecccAqhiService, nominatimService, latitude, longitude, resolved.country_code)
    : undefined;

  // NEA Singapore PSI and PM2.5 section (garnish, never rejects, '' = no section). Started here
  // for the same reasons as the AQHI section. The tool has no unit parameters, so the server's
  // own clock format applies.
  const singaporePromise = neaService
    ? buildSingaporeAirSection(
        neaService,
        nominatimService,
        latitude,
        longitude,
        resolved.country_code,
        resolveUnitPreferences(undefined)
      )
    : undefined;

  // NOAA smoke forecast (garnish, never rejects, null = no section). Started here for the same
  // reasons as the AQHI section; its text is made after the last wait.
  const smokePromise = smokeService
    ? fetchSmokeForecast(smokeService, latitude, longitude, resolved.country_code)
    : undefined;

  // The primary AQI scale (never rejects), started beside the AQHI section and before the
  // Open-Meteo await. No await between reading the country and starting the lookup (G20).
  // If Open-Meteo throws, it is left running: its rejection is handled and its wait bounded.
  const scalePromise = resolvePrimaryScaleIsUs(
    latitude,
    longitude,
    knownCountryCode ?? resolved.country_code,
    nominatimService
  );

  // Get air quality data. As in the hourly forecast: in a zone with a part hour the last hour of the last day can be in
  // the source's next day, so that day is asked for too. The model has 7 days at most.
  const askedMs = Date.now();
  const asksDayMore = forecast && forecastDays < 7 &&
    endsBeforeLocalMidnight(zoneNameFromCoords(latitude, longitude), askedMs, forecastDays, process.versions.tz);
  const daysAsked = asksDayMore ? forecastDays + 1 : forecastDays;
  const airQualityData = await openMeteoService.getAirQuality(
    latitude,
    longitude,
    forecast,
    daysAsked
  );

  // Optional keyed global pollen fallback (design plan D1/D6). Fires only
  // when a key is configured AND the CAMS European model returned nothing
  // for this point — Europe keeps the richer keyless grains/m³ data and
  // never contacts Google. Sequential by necessity: the trigger needs the
  // CAMS answer first.
  //
  // The Google data is garnish, not contract: the whole fetch sits in one
  // try/catch and the air-quality call never fails because of it.
  let googlePollen: PollenDay | undefined;
  let googleKeyRejected = false;

  if (
    googlePollenService &&
    googlePollenService.isKeyAvailable() &&
    airQualityData.current &&
    finiteCamsPollen(airQualityData.current).length === 0
  ) {
    try {
      googlePollen = await googlePollenService.getCurrentPollen(latitude, longitude, airQualityData.timezone);
      if (!googlePollen) {
        // Expected outside Google's 65+ covered countries — not a fault.
        logger.info('Google Pollen returned no data for this location');
      }
    } catch (error) {
      if (error instanceof GooglePollenKeyRejectedError) {
        googleKeyRejected = true;
        logger.warn('Google Pollen API key was rejected', {
          service: 'GooglePollen',
          securityEvent: true
        });
      } else {
        logger.warn('Google Pollen fallback failed; rendering no pollen section', {
          service: 'GooglePollen'
        });
      }
    }
  }

  const aqhiParts = aqhiPromise ? await aqhiPromise : null;
  const singaporeSection = singaporePromise ? await singaporePromise : undefined;
  const smokeForecast = smokePromise ? await smokePromise : null;
  const useUSAQI = await scalePromise;
  // Read here, after the last wait, so a slow section cannot make it stale.
  const nowMs = Date.now();
  // The section says "for today", so a day that ended during the waits is left out. No second request.
  const pollenToday = googlePollen && !isPollenDayOver(googlePollen.askedAt, nowMs, latitude, longitude, airQualityData.timezone)
    ? googlePollen.daily
    : undefined;

  // Format the air quality data for display
  const output = formatAirQuality(
    airQualityData,
    latitude,
    longitude,
    forecast,
    useUSAQI,
    nowMs,
    { askedMs, days: forecastDays, daysAsked },
    pollenToday,
    googleKeyRejected,
    aqhiSectionText(aqhiParts, latitude, longitude, nowMs),
    singaporeSection,
    timeFormat,
    // The tool has no unit parameters, so the server's own clock format applies.
    smokeSectionText(
      smokeForecast,
      latitude,
      longitude,
      airQualityData.timezone,
      nowMs,
      timeFormat ?? resolveUnitPreferences(undefined).timeFormat
    ),
    distanceUnit
  );

  return prependLocationLine({
    content: [
      {
        type: 'text',
        text: output
      }
    ]
  }, resolved);
}

/**
 * The source of every value of Open-Meteo's answer. The sections of ECCC, NEA, NOAA and Google name their own, and ECCC's
 * and NEA's are measured, so the line speaks only for the values that name none. Open-Meteo asks its users to credit CAMS.
 */
const CAMS_SOURCE_LINE =
  '*Values with no other source named are modelled by the Copernicus Atmosphere Monitoring Service (CAMS) and come from Open-Meteo. They are not measurements.*';

/**
 * Format air quality data as markdown
 */
function formatAirQuality(
  data: OpenMeteoAirQualityResponse,
  latitude: number,
  longitude: number,
  includeForecast: boolean,
  useUSAQI: boolean,
  nowMs: number,
  // When the forecast was asked for, the days of the call, and the days that the source was asked for.
  request: { askedMs: number; days: number; daysAsked: number },
  googlePollen?: GooglePollenDailyInfo,
  googleKeyRejected?: boolean,
  aqhiSection?: string,
  singaporeSection?: string,
  timeFormat: '12h' | '24h' = resolveUnitPreferences(undefined).timeFormat,
  smokeSection = '',
  distanceUnit?: UnitPreferences['distance']
): string {
  let output = `# Air Quality Report\n\n`;
  output += `**Location:** ${latitude.toFixed(4)}, ${longitude.toFixed(4)}\n`;
  // One clock for this line and for the hours of the list: the name, else the offset and the coordinates. The offset of
  // a stored answer is the one of its arrival.
  const zone = clockZoneOfAnswer(data.timezone, data.utc_offset_seconds, latitude, longitude, data.receivedAt ?? nowMs);
  output += `**Timezone:** ${hasText(data.timezone) ? data.timezone : zone}\n`;
  const serverPrefs = resolveUnitPreferences(undefined);
  output += `**Elevation:** ${formatElevationFromM(data.elevation, { ...serverPrefs, distance: distanceUnit ?? serverPrefs.distance })}\n`;
  output += `\n`;

  if (!data.current) {
    output += `⚠️ **No current air quality data available for this location.**\n`;
    return output;
  }

  const current = data.current;
  // The tool has no unit parameters, so the server's own clock format applies; the summary has them and passes its own.
  output += `**Modelled Values For:** ${formatWallClockDateTime(current.time, timeFormat)}\n`;
  output += `${CAMS_SOURCE_LINE}\n\n`;

  // The scale actually shown: the point's own scale when it has a value,
  // else the other scale when that one does. With neither, no block renders.
  const primaryIsUs = useUSAQI
    ? current.us_aqi != null || current.european_aqi == null
    : current.european_aqi == null && current.us_aqi != null;

  // Display primary AQI with health information
  if (primaryIsUs && current.us_aqi != null) {
    const { shown, category } = bandAqi(current.us_aqi, true);
    const emoji = category.level === 'Good' ? '🟢' :
                  category.level === 'Moderate' ? '🟡' :
                  category.level === 'Unhealthy for Sensitive Groups' ? '🟠' :
                  category.level === 'Unhealthy' ? '🔴' :
                  category.level === 'Very Unhealthy' ? '🟣' : '🟤';

    output += `## ${emoji} US Air Quality Index: ${shown}\n\n`;
    output += `**Category:** ${category.level} (${category.color})\n`;
    output += mainPollutantLine(current, true, shown);
    output += `**Description:** ${category.description}\n\n`;
    output += particleMeanLine(current);
    output += `**Health Implications:**\n${category.healthImplications}\n\n`;
    if (category.cautionaryStatement !== 'None') {
      output += `⚠️ **Caution:** ${category.cautionaryStatement}\n\n`;
    }
  } else if (!primaryIsUs && current.european_aqi != null) {
    const { shown, category } = bandAqi(current.european_aqi, false);
    const emoji = category.level === 'Good' ? '🟢' :
                  category.level === 'Fair' ? '🟢' :
                  category.level === 'Moderate' ? '🟡' :
                  category.level === 'Poor' ? '🟠' :
                  category.level === 'Very Poor' ? '🔴' : '🟣';

    output += `## ${emoji} European Air Quality Index: ${shown}\n\n`;
    output += `**Category:** ${category.level} (${category.color})\n`;
    output += mainPollutantLine(current, false, shown);
    output += `**Description:** ${category.description}\n\n`;
    output += `**Health Implications:**\n${category.healthImplications}\n\n`;
    if (category.cautionaryStatement !== 'None') {
      output += `⚠️ **Caution:** ${category.cautionaryStatement}\n\n`;
    }
  }

  if (current.us_aqi == null && current.european_aqi == null) {
    output += `*No US or European air quality index is available for this point and hour. This says nothing about the air.*\n\n`;
  }

  // primaryIsUs differs from useUSAQI only when a block rendered on the other scale
  if (primaryIsUs !== useUSAQI) {
    const ownScale = useUSAQI ? 'US AQI' : 'European AQI';
    const shownScale = primaryIsUs ? 'US AQI' : 'European AQI';
    output += `*The ${ownScale} was not available for this point; the ${shownScale} is shown.*\n\n`;
  }

  // ECCC AQHI (Canada), between the primary index and UV; absent when empty
  if (aqhiSection) {
    output += `${aqhiSection}\n\n`;
  }

  // NEA PSI and PM2.5 (Singapore), in the same place; the two request boxes never overlap
  if (singaporeSection) {
    output += `${singaporeSection}\n\n`;
  }

  // NOAA smoke forecast (US), after both; absent when empty, which says nothing about the air
  if (smokeSection) {
    output += `${smokeSection}\n\n`;
  }

  // UV Index
  if (current.uv_index != null) {
    const { shown: uvShown, category: uvCategory } = bandUv(current.uv_index, 1);
    const uvEmoji = uvCategory.level === 'Low' ? '🟢' :
                    uvCategory.level === 'Moderate' ? '🟡' :
                    uvCategory.level === 'High' ? '🟠' :
                    uvCategory.level === 'Very High' ? '🔴' : '🟣';

    output += `## ${uvEmoji} UV Index: ${uvShown.toFixed(1)}\n\n`;
    output += `**Level:** ${uvCategory.level}\n`;
    output += `**Description:** ${uvCategory.description}\n`;
    output += `**Recommendation:** ${uvCategory.recommendation}\n\n`;

    if (current.uv_index_clear_sky != null && Math.abs(current.uv_index_clear_sky - current.uv_index) > 1) {
      output += `*Note: UV index under clear sky would be ${current.uv_index_clear_sky.toFixed(1)}*\n\n`;
    }
  }

  // Pollutant Concentrations
  output += `## Pollutant Concentrations\n\n`;

  const pollutants = [
    { key: 'pm2_5', value: current.pm2_5, units: data.current_units?.pm2_5 },
    { key: 'pm10', value: current.pm10, units: data.current_units?.pm10 },
    { key: 'ozone', value: current.ozone, units: data.current_units?.ozone },
    { key: 'nitrogen_dioxide', value: current.nitrogen_dioxide, units: data.current_units?.nitrogen_dioxide },
    { key: 'sulphur_dioxide', value: current.sulphur_dioxide, units: data.current_units?.sulphur_dioxide },
    { key: 'carbon_monoxide', value: current.carbon_monoxide, units: data.current_units?.carbon_monoxide }
  ];

  for (const pollutant of pollutants) {
    if (pollutant.value != null) {
      const info = getPollutantInfo(pollutant.key);
      const concentration = formatPollutantConcentration(pollutant.value, pollutant.units);

      output += `**${info.name}:** ${concentration}\n`;
      if (pollutant.key === 'pm10') {
        output += wildfireSmokeLine(data);
      }
    }
  }

  if (current.ammonia != null && data.current_units?.ammonia) {
    const info = getPollutantInfo('ammonia');
    const concentration = formatPollutantConcentration(current.ammonia, data.current_units.ammonia);
    output += `**${info.name}:** ${concentration}\n`;
  }

  if (current.aerosol_optical_depth != null) {
    output += `**Aerosol Optical Depth:** ${current.aerosol_optical_depth.toFixed(3)} (atmospheric haze indicator)\n`;
  }

  output += `\n`;

  // Pollen (CAMS European model). Non-European points return HTTP 200 with
  // every species null, so the section renders only when at least one species
  // carries a real value — never trust the 200 alone. In-season zeros are
  // meaningful ("none detected") and do render.
  const pollenSpecies = finiteCamsPollen(current);

  if (pollenSpecies.length > 0) {
    output += `## 🌾 Pollen\n\n`;
    for (const species of pollenSpecies) {
      const rounded = Math.round(species.value * 10) / 10;
      output += `**${species.label}:** ${rounded} grains/m³\n`;
    }
    output += `\n*Pollen from the CAMS European forecast — available for European locations only.*\n\n`;
  } else {
    // No CAMS coverage here. Fall back to the optional keyed Google Pollen
    // section, or — if the configured key was rejected — a single
    // misconfiguration note (design plan D5/D6). Otherwise nothing renders,
    // exactly as before.
    const googleSection = formatGooglePollen(googlePollen);
    if (googleSection) {
      output += googleSection;
    } else if (googleKeyRejected) {
      output += `*Note: GOOGLE_POLLEN_API_KEY was rejected; global pollen data is unavailable.*\n\n`;
    }
  }

  // Show the other scale from the one shown above, for reference
  if (primaryIsUs && current.european_aqi != null) {
    const { shown, category } = bandAqi(current.european_aqi, false);
    output += `*European AQI: ${shown} (${category.level})*\n\n`;
  } else if (!primaryIsUs && current.us_aqi != null) {
    const { shown, category } = bandAqi(current.us_aqi, true);
    output += `*US AQI: ${shown} (${category.level})*\n\n`;
    output += particleMeanLine(current, true);
  }

  // Add forecast summary if requested
  if (includeForecast && data.hourly && data.hourly.time && data.hourly.time.length > 0) {
    output += `---\n\n`;
    output += `## Air Quality Forecast\n\n`;
    const sourceHours = isWholeHourlyAxis(data.hourly.time) ? data.hourly : readableHours(data.hourly);
    const requested = hoursOfRequest(
      hoursOnPlaceClock(sourceHours, data.utc_offset_seconds, zone, process.versions.tz),
      { zone, nowMs, ...request }
    );
    // A list that begins after today has lost its first days. Today is the latest that the zone, the offset of the
    // answer and the reading say, because near midnight they can differ by a day with nothing missing.
    const offsetMs = typeof data.utc_offset_seconds === 'number' ? data.utc_offset_seconds * 1000 : NaN;
    const todays = [localHourOf(nowMs, zone), localHourOf(nowMs + offsetMs, 'UTC'), current.time]
      .filter(time => isReadable(String(time).slice(0, 10), 'YYYY-MM-DD'));
    const begins = sourceHours.time[0]?.slice(0, 10) ?? '';
    const isWhole = sourceHours === data.hourly && !(todays.length === 3 && todays.every(time => begins > String(time).slice(0, 10)));
    if (!isWhole) output += '*Hours are missing from this forecast, so a peak below can be too low.*\n\n';
    output += formatHourlyForecast(
      requested,
      useUSAQI,
      current.time,
      nowMs,
      data.utc_offset_seconds,
      zone,
      primaryIsUs,
      isWhole,
      timeFormat,
      // A day that ended since the answer came is made good by the day more.
      Math.max(0, (data.pastDaysDropped ?? 0) + requested.endedDays - (request.daysAsked - request.days))
    );
  }

  return output;
}

/**
 * Render the Google Pollen day-1 section that fills the CAMS slot outside
 * Europe (design plan D5). Returns an empty string when there is nothing
 * worth showing, so the caller can fall through to the key-rejected note.
 *
 * Only types whose `indexInfo.value` is a finite number render: Google omits
 * `indexInfo` entirely for out-of-season types (upstream (c)), while a zero
 * UPI that *does* carry `indexInfo` is meaningful ("none detected") and
 * renders — mirroring the CAMS olive-0 rule.
 *
 * The attribution sentence is **mandatory and exact** — the Google Pollen
 * API policies require the string "Source: Includes pollen data from Google"
 * on or next to the data (upstream (d)). Do not reword it.
 */
function formatGooglePollen(daily: GooglePollenDailyInfo | undefined): string {
  if (!daily) {
    return '';
  }

  const types = (daily.pollenTypeInfo ?? []).filter(
    type => typeof type.indexInfo?.value === 'number' && Number.isFinite(type.indexInfo.value)
  );

  if (types.length === 0) {
    return '';
  }

  let section = `## 🌾 Pollen\n\n`;

  for (const type of types) {
    // Google sends "Grass"/"Tree"/"Weed" as displayName; fall back to the
    // enum code (GRASS) title-cased if a response ever omits it.
    const label = type.displayName ?? titleCase(type.code ?? 'Pollen');
    const category = type.indexInfo?.category;
    const seasonSuffix = type.inSeason === true ? ' — in season' : '';

    section += `**${label}:** ${type.indexInfo?.value}`;
    section += category ? ` (${category})` : '';
    section += `${seasonSuffix}\n`;
  }

  const inSeasonPlants = (daily.plantInfo ?? [])
    .filter(plant => plant.inSeason === true && plant.displayName)
    .map(plant => {
      const category = plant.indexInfo?.category;
      return category ? `${plant.displayName} (${category})` : `${plant.displayName}`;
    });

  if (inSeasonPlants.length > 0) {
    section += `\nIn season: ${inSeasonPlants.join(', ')}\n`;
  }

  section += `\n*Universal Pollen Index (0–5) for today. Source: Includes pollen data from Google.*\n\n`;

  return section;
}

/**
 * "GRASS" -> "Grass". Only used as a defensive fallback when a pollen type
 * arrives without a displayName.
 */
function titleCase(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1).toLowerCase();
}

/**
 * The line for a forecast loaded before midnight. `shown` counts whole days
 * left after the end trim. When days were also trimmed from the end, midnight is
 * blamed for the first day only; the footer explains the rest.
 */
function midnightNote(times: string[], shown: number, pastDaysDropped: number | undefined): string {
  if (!pastDaysDropped) return '';
  const left = new Set(times.map((t) => t.slice(0, 10))).size;
  const days = left + pastDaysDropped;
  if (shown < left) {
    return `*This forecast was loaded before midnight local time, so the day that ended is left out; showing ${shown} of the ${days} days requested.*\n\n`;
  }
  return pastMidnightLine(pastDaysDropped, left, days);
}

const DAY_MS = 24 * 3_600_000;

/**
 * The rows of a damaged list whose time can be read, in the order of time. A time is never guessed from the position
 * of its row. The input is never written to.
 */
function readableHours(hourly: OpenMeteoAirQualityHourlyData): OpenMeteoAirQualityHourlyData {
  const rows = hourly.time.map((_, i) => i)
    .filter((i) => isReadable(hourly.time[i], 'YYYY-MM-DDTHH:MM'))
    .sort((a, b) => Date.parse(`${hourly.time[a]}Z`) - Date.parse(`${hourly.time[b]}Z`));
  const read = <V>(list: readonly V[]): V[] => rows.map((i) => list[i]);
  return {
    ...hourly,
    ...Object.fromEntries(Object.entries(hourly).map(([key, value]) => [key, Array.isArray(value) ? read(value) : value]))
  };
}

const NO_AQI_FORECAST = '*No AQI forecast data available for this location.*\n';

/**
 * Format the hourly AQI forecast grouped by local calendar day, with 6-hour
 * period ranges inside each day. The labels are on the clock of the place already (`hoursOnPlaceClock`). The first hour is the running local hour,
 * or the reading's hour when that is later or when the clock's
 * hour is not in the series. Open-Meteo returns location-local ISO timestamps
 * ("YYYY-MM-DDTHH:mm" with timezone=auto), so dates and hours are read
 * directly from the strings instead of being parsed through the server's
 * local timezone.
 *
 * The AQI scale is chosen once per response, never per hour: the point's own
 * series when it has a finite value from the start hour, else (EAQI points
 * only) the US series when that one has. A US point never falls back to the
 * European series.
 *
 * When that scale differs from the current block's (`primaryIsUs`), one italic
 * note line directly under the heading says which part fell back.
 *
 * `isWhole` is false for a damaged list (`isWholeHourlyAxis`). The running hour can be missing from it, so it starts at
 * the first row at or after that hour, and is empty with none left: a past hour is never shown as forecast. Every
 * peak of it can be too low and says so, and the hours of strong sun of a day are not known.
 */
function formatHourlyForecast(
  { hours: placeHours, start: firstNotOver, endedDays }: RequestedHours<OpenMeteoAirQualityHourlyData>,
  useUSAQI: boolean,
  currentTime: string,
  nowMs: number,
  offsetSeconds: unknown,
  timezone: unknown,
  primaryIsUs: boolean,
  isWhole: boolean,
  timeFormat: '12h' | '24h',
  pastDaysDropped: number
): string {
  const hourly = placeHours.block;
  const times = hourly.time;
  let output = '';

  // Skip hours before the reading. ISO local timestamps compare lexicographically. Over a clock change the instants
  // decide: the reading stands in the offset of the answer, and one hour comes twice.
  const clockHour = localHourOf(nowMs, timezone);
  // A reading whose time does not exist (30 February) cuts nothing: the hour of the server decides alone.
  const readable = isReadable(currentTime, 'YYYY-MM-DDTHH:MM');
  const nowHour = readable ? currentTime.slice(0, 13) : clockHour ?? '';
  const readingMs = !readable ? nowMs : typeof offsetSeconds === 'number' ? Date.parse(`${currentTime}Z`) - offsetSeconds * 1000 : NaN;
  const firstAtOrAfter = (hour: string): number => {
    const index = times.findIndex((t) => t.slice(0, 13) >= hour);
    return index === -1 && !isWhole ? times.length : index;
  };
  let startIdx = runningHourRow(placeHours, readingMs, localHourOf(readingMs, timezone)) ?? firstAtOrAfter(nowHour);
  if (startIdx === -1) startIdx = 0;
  // The body can be an hour old, and so can its reading: skip the hours that ended since.
  // Never back: a slow clock, or an hour the series does not hold, leaves the reading's hour.
  const notOver = runningHourRow(placeHours, nowMs, clockHour);
  if (endedDays > 0) {
    // Midnight passed while the answer was on its way: no row of the day before is left.
    startIdx = Math.max(startIdx, firstNotOver);
  } else if (notOver !== undefined) {
    startIdx = Math.max(startIdx, notOver);
  } else if (clockHour !== undefined && clockHour > nowHour) {
    if (isWhole) startIdx = Math.max(startIdx, times.findIndex((t) => t.slice(0, 13) === clockHour));
    // A damaged list is never stored, so its reading is new: a clock over a day ahead of it is wrong.
    else if (Date.parse(`${clockHour}:00Z`) - Date.parse(`${nowHour}:00Z`) <= DAY_MS) startIdx = Math.max(startIdx, firstAtOrAfter(clockHour));
  }

  const scaleIsUs = resolveForecastScaleIsUs(hourly, useUSAQI, startIdx);

  // Built here, prepended only on the path that renders days: the early
  // "No AQI forecast data" return below must not carry a scale note.
  let scaleNote = '';
  if (scaleIsUs !== primaryIsUs) {
    if (scaleIsUs !== useUSAQI) {
      scaleNote = `*The European AQI forecast was not available for this point; the forecast is on the US AQI.*\n\n`;
    } else {
      const ownScale = useUSAQI ? 'US AQI' : 'European AQI';
      scaleNote = `*The forecast is on the ${ownScale}, this point's own scale.*\n\n`;
    }
  }

  // The series are declared (number | null)[], because past the model's real
  // horizon the API pads the arrays with nulls — which would coerce to 0
  // ("Good") in Math.min/max. Treat anything non-finite as missing.
  const aqiAt = (i: number): number | undefined => {
    const value = scaleIsUs ? hourly.us_aqi?.[i] : hourly.european_aqi?.[i];
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
  };

  const uvAt = (i: number): number | undefined => {
    const value = hourly.uv_index?.[i];
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
  };

  // Trim trailing hours with no AQI data (nulls past the model horizon)
  let lastIdx = times.length - 1;
  while (lastIdx >= startIdx && aqiAt(lastIdx) === undefined) {
    lastIdx--;
  }
  if (lastIdx < startIdx) {
    return endedDays > 0 && startIdx === times.length ? pastMidnightLine(endedDays, 0, endedDays).trimEnd() + '\n' : NO_AQI_FORECAST;
  }

  // Group remaining hourly indices by local calendar date
  const dayOrder: string[] = [];
  const dayIndices = new Map<string, number[]>();
  for (let i = startIdx; i <= lastIdx; i++) {
    const date = times[i].slice(0, 10);
    let indices = dayIndices.get(date);
    if (!indices) {
      indices = [];
      dayIndices.set(date, indices);
      dayOrder.push(date);
    }
    indices.push(i);
  }

  // First, before the scale note, once the shown days are known.
  output += midnightNote(endedDays > 0 ? times.slice(startIdx) : times, dayOrder.length, pastDaysDropped) + scaleNote;

  const aqiScale = scaleIsUs ? 'US' : 'EU';
  let uvLinePrinted = false;
  let hoursKnown = 0;

  for (const date of dayOrder) {
    const indices = dayIndices.get(date)!;

    let dayPeak = -Infinity;
    let dayPeakUV = -Infinity;
    for (const i of indices) {
      const value = aqiAt(i);
      if (value !== undefined) {
        dayPeak = Math.max(dayPeak, value);
      }
      const uv = uvAt(i);
      if (uv !== undefined) {
        dayPeakUV = Math.max(dayPeakUV, uv);
      }
    }

    if (dayPeak === -Infinity) {
      output += `### ${formatDayLabel(date)}\n\n*No AQI data available for this day*\n\n`;
      continue;
    }

    // The day's own hours run to its last entry in the whole array, so hours
    // the AQI trim dropped count as missing, as the heading's peak sees them.
    const dayEntries: number[] = [];
    for (let i = indices[0]; i < times.length && times[i]?.slice(0, 10) === date; i++) {
      dayEntries.push(i);
    }
    const daylight = uvDaylight(times, dayEntries, uvAt, (i) => i <= lastIdx && uvAt(i) !== undefined, isWhole);

    // A day with no real UV data omits the UV clause entirely — never "UV 0 (Low)".
    // With hours missing the peak is a lower bound: a low one would mislead, a strong one stays.
    let uvClause = '';
    let dayPeakUvShown: number | undefined;
    if (dayPeakUV !== -Infinity) {
      const { shown: uvShown, category: uvCategory } = bandUv(dayPeakUV, 0);
      const peak = ` · UV ${uvShown} (${uvCategory.level})`;
      if (daylight.known) uvClause = peak;
      else uvClause = uvShown < STRONG_UV_SHOWN ? UV_NOT_KNOWN : `${peak} or higher (data incomplete)`;
      dayPeakUvShown = uvShown;
    }

    // Hours that ended before the first one shown are not in `dayEntries`, so they are not missing.
    const isPeakKnown = isWhole && dayEntries.every((i) => aqiAt(i) !== undefined);
    // The last date can also end early, with no row for its last hours.
    const endsEarly = isPeakKnown && date === times[times.length - 1].slice(0, 10) && !endsWithItsDate(placeHours);
    // A heading that says "data incomplete" of its UV has the words on the AQI in a line of their own.
    const isSaidBelow = isWhole && !isPeakKnown && uvClause === UV_NOT_KNOWN;
    const { shown: peakShown, category: peakCategory } = bandAqi(dayPeak, scaleIsUs);
    output += `### ${formatDayLabel(date)} — peak ${aqiScale} AQI ${peakShown} (${peakCategory.level})${isPeakKnown || isSaidBelow ? '' : ' or higher (data incomplete)'}${uvClause}\n\n`;
    if (isSaidBelow) output += `*The AQI peak is ${peakShown} or higher (data incomplete).*\n\n`;
    if (endsEarly) output += `*The data end before this day does, so its AQI peak can be higher than ${peakShown}.*\n\n`;

    const uvLine = uvStrongHoursLine(times, dayEntries, uvAt, daylight, dayPeakUvShown, timeFormat);
    if (uvLine) {
      output += uvLine;
      uvLinePrinted = true;
    }

    // 6-hour periods aligned to the local clock (from 00:00, 06:00, 12:00 and 18:00)
    const periods = new Map<number, number[]>();
    for (const i of indices) {
      const hour = parseInt(times[i].slice(11, 13), 10);
      const period = Math.floor(hour / 6);
      let periodIndices = periods.get(period);
      if (!periodIndices) {
        periodIndices = [];
        periods.set(period, periodIndices);
      }
      periodIndices.push(i);
    }

    for (const [, periodIndices] of [...periods.entries()].sort((a, b) => a[0] - b[0])) {
      let minAQI = Infinity;
      let maxAQI = -Infinity;
      let missing = 0;
      for (const i of periodIndices) {
        const value = aqiAt(i);
        if (value === undefined) {
          missing++;
        } else {
          minAQI = Math.min(minAQI, value);
          maxAQI = Math.max(maxAQI, value);
        }
      }
      hoursKnown += periodIndices.length - missing;

      const start = times[periodIndices[0]];
      const end = times[periodIndices[periodIndices.length - 1]];
      const label = `- **${formatHour(start, timeFormat)} – ${formatHour(end, timeFormat)}:**`;
      if (maxAQI === -Infinity) {
        output += `${label} not known (hours missing)\n`;
        continue;
      }

      const { shown, category } = bandAqi(maxAQI, scaleIsUs);
      const range = Math.round(minAQI) === shown
        ? `${shown}`
        : `${Math.round(minAQI)}-${shown}`;

      const gap = missing === 0 ? '' : `; ${missing} of ${periodIndices.length} hours missing`;
      output += `${label} ${aqiScale} AQI ${range} (${category.level})${isWhole ? '' : ' or higher'}${gap}\n`;
    }

    output += `\n`;
  }

  output += `*Forecast covers ${hoursKnown} hours across ${dayOrder.length} day(s). `;
  output += `Each period's category reflects its peak AQI.*\n`;
  // With the hours that stand in no row: the source's day ends before that of the place.
  const missing = times.length - 1 - lastIdx + hoursAfterLastRow(placeHours);
  if (missing > 0) {
    output += `*The air quality model provided no data for the final ${missing} requested hour(s).*\n`;
  }
  if (uvLinePrinted) {
    output += `\n${UV_HOURS_FOOTNOTE}\n`;
  }

  return output;
}

/**
 * The AQI scale for the whole hourly forecast: the point's own series when it
 * has a finite value at or after `startIdx`; else, at an EAQI point only, the
 * US series when that one has; else the own scale, so the no-data line prints.
 */
function resolveForecastScaleIsUs(
  hourly: OpenMeteoAirQualityHourlyData,
  useUSAQI: boolean,
  startIdx: number
): boolean {
  const hasFiniteFrom = (series: (number | null)[] | undefined): boolean =>
    (series ?? []).slice(startIdx).some(
      (value) => typeof value === 'number' && Number.isFinite(value)
    );

  const ownSeries = useUSAQI ? hourly.us_aqi : hourly.european_aqi;
  if (hasFiniteFrom(ownSeries)) {
    return useUSAQI;
  }
  if (!useUSAQI && hasFiniteFrom(hourly.us_aqi)) {
    return true;
  }
  return useUSAQI;
}

/**
 * The hour of a local stamp (`2026-12-22T18:45`) on the chosen clock: `6 PM`, or `18:45` with the minutes of the
 * stamp, which are not 00 where the offset has a part hour.
 */
function formatHour(stamp: string, timeFormat: '12h' | '24h'): string {
  if (timeFormat === '24h') return stamp.slice(11, 16);
  const hour = parseInt(stamp.slice(11, 13), 10);
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${h12} ${hour < 12 ? 'AM' : 'PM'}`;
}

/**
 * Format a "YYYY-MM-DD" date as a weekday + date label. Anchored to noon UTC
 * so the printed day never shifts with the server's timezone.
 */
function formatDayLabel(date: string): string {
  const d = new Date(`${date}T12:00:00Z`);
  return d.toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC'
  });
}
