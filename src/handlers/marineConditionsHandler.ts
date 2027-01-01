/**
 * Handler for get_marine_conditions tool
 * Supports dual data sources: NOAA (Great Lakes/coastal) and Open-Meteo (oceans)
 */

import { DateTime } from 'luxon';
import { pastMidnightLine } from '../utils/pastDays.js';
import { NOAAService } from '../services/noaa.js';
import { OpenMeteoService } from '../services/openmeteo.js';
import { LocationStore } from '../services/locationStore.js';
import { GeocodingService } from '../services/geocoding.js';
import type { CoopsService } from '../services/coops.js';
import type { NdbcService } from '../services/ndbc.js';
import type { NominatimService } from '../services/nominatim.js';
import {
  appendObservedSection,
  fetchObservedWaterData,
  type ObservedTideGaugeSource,
  type ObservedWaterTempSource,
  type ObservedWaveBuoySource
} from './observedWaterSection.js';
import { appendModelledSection, fetchModelledWaterData, type ModelledWaterSource } from './modelledWaterSection.js';
import { buildRipCurrentBlock, type RipCurrentSource } from './ripCurrentSection.js';
import { resolveCountryCode, resolveLocationAsync, prependLocationLine } from '../utils/locationResolver.js';
import type { ResolvedLocation } from '../utils/locationResolver.js';
import { validateOptionalBoolean, validatePositiveInteger } from '../utils/validation.js';
import {
  formatWaveHeight,
  formatWavePeriod,
  formatDirection,
  formatCurrentVelocity,
  formatWindSpeed,
  getWaveHeightCategory,
  getSafetyAssessment,
  formatSeaStateBlock,
  formatNoMarineCellNote,
  formatSeaStateLegend,
  NO_DATA_LEVEL,
  wavesThroughDay,
  WAVES_THROUGH_DAY_CAVEAT,
  WAVES_THROUGH_DAY_DAYS,
  extractNOAAMarineConditions,
  type NOAAMarineConditions
} from '../utils/marine.js';
import { shouldUseNOAAMarine } from '../utils/geography.js';
import { finiteSampleAt } from '../utils/finiteSample.js';
import type { OpenMeteoMarineResponse } from '../types/openmeteo.js';
import { resolveUnitPreferences, type UnitArgs } from '../utils/unitPreferences.js';
import { defaultUnitPreferences, type TemperatureUnit } from '../config/units.js';
import { logger, redactCoordinatesForLogging, describeErrorForLogging } from '../utils/logger.js';
import { isSignificantGust } from '../utils/gustRule.js';
import { hasText } from '../utils/noaaForecastPeriod.js';
import { clockZoneOfAnswer, formatInTimezone, guessTimezoneFromCoords, isValidTimezone, zoneNameFromCoords } from '../utils/timezone.js';

interface MarineConditionsArgs {
  latitude?: number;
  longitude?: number;
  location_name?: string;
  city_name?: string;
  forecast?: boolean;
  forecast_days?: number;
}

/**
 * The unit that stands first in a water or air temperature, which is always given in both. The tool has no unit
 * parameter, but a caller can send `units` and `temperature_unit` as to the other tools. Each is read for itself, so
 * one that cannot be read costs neither the answer nor the other.
 */
function temperatureUnitOf(args: unknown): TemperatureUnit {
  const { units, temperature_unit } = (args ?? {}) as UnitArgs;
  return [{ units }, { temperature_unit }].reduce((prefs, one) => {
    try {
      return resolveUnitPreferences(one, prefs);
    } catch {
      return prefs;
    }
  }, defaultUnitPreferences).temperature;
}

const DEFAULT_FORECAST_DAYS = 5;
// Open-Meteo Marine API accepts up to 16 days (verified live 2026-07-16);
// the model horizon is typically ~10 days, with trailing days null-padded.
const MAX_FORECAST_DAYS = 16;

export async function handleGetMarineConditions(
  args: unknown,
  noaaService: NOAAService,
  openMeteoService: OpenMeteoService,
  locationStore: LocationStore,
  geocodingService: GeocodingService,
  coopsService?: CoopsService,
  ndbcService?: NdbcService,
  seaLevelSource?: ModelledWaterSource,
  waterTempSource?: ObservedWaterTempSource,
  waveBuoySource?: ObservedWaveBuoySource,
  ripCurrentSource?: RipCurrentSource,
  tideGaugeSource?: ObservedTideGaugeSource,
  nominatimService?: NominatimService
): Promise<{ content: Array<{ type: string; text: string }> }> {
  // Resolve location from coordinates, a saved location name, or a geocoded city name
  const resolved = await resolveLocationAsync(args as MarineConditionsArgs, locationStore, geocodingService);
  const { latitude, longitude } = resolved;
  const forecast = validateOptionalBoolean(
    (args as MarineConditionsArgs)?.forecast,
    'forecast',
    false
  );
  const rawForecastDays = (args as MarineConditionsArgs)?.forecast_days;
  const forecastDays = rawForecastDays === undefined
    ? DEFAULT_FORECAST_DAYS
    : validatePositiveInteger(rawForecastDays, 'forecast_days', 1, MAX_FORECAST_DAYS);

  const temperatureUnit = temperatureUnitOf(args);

  // Observed tides, water level and buoy (stated garnish). Started now so it runs beside the report;
  // the promise never rejects, so abandoning it when the report throws leaves no unhandled rejection.
  // No section at all unless both services are supplied (every pre-existing caller passes neither).
  const observedPromise = coopsService !== undefined && ndbcService !== undefined
    ? fetchObservedWaterData(latitude, longitude, coopsService, ndbcService, Date.now(), waterTempSource, waveBuoySource,
        tideGaugeSource === undefined ? undefined : {
          source: tideGaugeSource,
          knownCountry: resolved.country_code,
          lookupCountry: () => resolveCountryCode(undefined, latitude, longitude, nominatimService)
        })
    : undefined;

  // Modelled sea level and sea surface temperature (garnish), started beside the report with no
  // await. The promise never rejects. No request and no section unless the source is supplied
  // (only the dispatch supplies it).
  const modelledPromise = seaLevelSource !== undefined
    ? fetchModelledWaterData(latitude, longitude, seaLevelSource, Date.now())
    : undefined;

  // Get timezone for proper time formatting
  let timezone = guessTimezoneFromCoords(latitude, longitude); // fallback
  // The tide list reaches 48 hours ahead, so it takes the name and finds the offset of each time.
  let zoneName = zoneNameFromCoords(latitude, longitude);
  try {
    // Try to get timezone from station (preferred)
    const stations = await noaaService.getStations(latitude, longitude, 0);
    if (stations.features && stations.features.length > 0) {
      const stationTimezone = stations.features[0].properties.timeZone;
      // A zone that is not a valid IANA name would make every rendered time throw (diff-review
      // codex-B2); keep the coordinate guess instead.
      if (stationTimezone && isValidTimezone(stationTimezone)) {
        timezone = stationTimezone;
        zoneName = stationTimezone;
      }
    }
  } catch {
    // Use fallback timezone
  }

  // Daily rip current risk at a US beach (garnish), started beside the report with no await. After the
  // station read on purpose: `/points` then comes from its cache, not from a second request (G185). The
  // promise never rejects. No request and no block unless the source is supplied (only the dispatch does).
  const ripCurrentPromise = ripCurrentSource !== undefined
    ? buildRipCurrentBlock(ripCurrentSource, latitude, longitude, resolved.country_code, timezone)
    : undefined;

  // Check if we should try NOAA first (Great Lakes or major coastal bays)
  const regionDetection = shouldUseNOAAMarine(latitude, longitude);

  if (regionDetection.useNOAA) {
    // Try NOAA first for Great Lakes and coastal bays
    try {
      // Redact coordinates for logging to protect user privacy
      const redacted = redactCoordinatesForLogging(latitude, longitude);
      logger.info('Attempting NOAA marine data', {
        latitude: redacted.lat,
        longitude: redacted.lon,
        region: regionDetection.region,
        source: regionDetection.source
      });

      const gridpointData = await noaaService.getGridpointDataByCoordinates(latitude, longitude);
      // Read at the request time, not the grid's update time: a cached grid
      // must still advance to the interval that contains now.
      const noaaMarineData = extractNOAAMarineConditions(gridpointData, Date.now());

      if (noaaMarineData) {
        const isOwnWater = await isMarinePoint(noaaService, latitude, longitude);

        // Format NOAA marine data
        const output = formatNOAAMarineConditions(
          noaaMarineData,
          latitude,
          longitude,
          regionDetection.region || 'Unknown Region',
          timezone,
          forecast,
          isOwnWater,
          await ripCurrentPromise
        );

        // The last wait, so that the clock of the observed section is the clock of the answer. It never rejects.
        await modelledPromise;
        return prependLocationLine({
          content: [
            {
              type: 'text',
              text: await appendModelledSection(
                await appendObservedSection(output, observedPromise, timezone, temperatureUnit),
                modelledPromise,
                observedPromise,
                zoneName,
                temperatureUnit
              )
            }
          ]
        }, resolved);
      } else {
        const redacted2 = redactCoordinatesForLogging(latitude, longitude);
        logger.info('NOAA gridpoint has no marine data, falling back to Open-Meteo', {
          latitude: redacted2.lat,
          longitude: redacted2.lon
        });
      }
    } catch (error) {
      // NOAA failed, fall back to Open-Meteo
      const redacted3 = redactCoordinatesForLogging(latitude, longitude);
      logger.warn('NOAA marine data failed, falling back to Open-Meteo', {
        latitude: redacted3.lat,
        longitude: redacted3.lon,
        ...describeErrorForLogging(error),
        // NOAA's mapper wraps a transport failure as ServiceUnavailableError and keeps the
        // axios code as causeCode; keep it here so a timeout is not just a generic class.
        ...(typeof (error as { code?: unknown }).code !== 'string' &&
        typeof (error as { causeCode?: unknown }).causeCode === 'string'
          ? { code: (error as { causeCode: string }).causeCode }
          : {})
      });
    }
  }

  // Use Open-Meteo (default for oceans, or fallback for NOAA regions)
  const marineData = await openMeteoService.getMarine(
    latitude,
    longitude,
    forecast,
    forecastDays
  );

  // Format the marine data for display
  const output = formatOpenMeteoMarineConditions(
    marineData, latitude, longitude, forecast, resolved, await ripCurrentPromise
  );

  // The last wait, as above.
  await modelledPromise;
  // The same zone as in the report: near a border the coordinates can give a neighbour's.
  const reportZone = clockZoneOfAnswer(
    marineData.timezone, marineData.utc_offset_seconds, latitude, longitude, Date.now()
  );

  return prependLocationLine({
    content: [
      {
        type: 'text',
        text: await appendModelledSection(
          await appendObservedSection(output, observedPromise, timezone, temperatureUnit, reportZone),
          modelledPromise,
          observedPromise,
          zoneName,
          temperatureUnit
        )
      }
    ]
  }, resolved);
}

/**
 * Whether NWS says that the point itself is on the water (`type` of `/points`, `marine` or `land`). The values are
 * those of the grid cell that holds the point, so they are then for that very place. `false` for a point on land and
 * when it is not known. The answer of `/points` is in the service's cache, because the grid was found through it.
 */
async function isMarinePoint(noaaService: NOAAService, latitude: number, longitude: number): Promise<boolean> {
  try {
    const point = await noaaService.getPointData(latitude, longitude, 0);
    return point.properties.type === 'marine';
  } catch {
    return false;
  }
}

/**
 * Format NOAA marine conditions data as markdown
 */
function formatNOAAMarineConditions(
  data: NOAAMarineConditions,
  latitude: number,
  longitude: number,
  region: string,
  timezone: string,
  includeForecast: boolean,
  isOwnWater: boolean,
  ripCurrentBlock = ''
): string {
  let output = `# Marine Conditions Report - ${region}\n\n`;
  output += isOwnWater ? '' : `*Conditions describe ${region} — the nearest covered water body, which may be distant from the requested point.*\n\n`;
  output += `**Location:** ${latitude.toFixed(4)}, ${longitude.toFixed(4)}\n`;
  output += `**Region:** ${region}\n`;
  output += `**Last Updated:** ${formatInTimezone(data.timestamp, timezone, 'medium', resolveUnitPreferences(undefined).timeFormat)}\n\n`;

  // Above the sea state on purpose: that block judges the waves alone, and small waves can stand on a High day.
  output += ripCurrentBlock === '' ? '' : `${ripCurrentBlock}\n\n`;

  // The shared sea-state block, identical to the Open-Meteo path's. Gridpoint data carries no
  // wind-wave/swell split, so those two arguments are undefined by construction and the context
  // sentence is empty here; the period modifiers still apply.
  const safety = getSafetyAssessment(data.waveHeight, undefined, undefined, data.wavePeriod);
  output += formatSeaStateBlock(safety);

  // Wave Conditions
  output += `## 🌊 Wave Conditions\n\n`;

  // A published 0 in a varying series is a reading and bands as the lowest rung in the block
  // above. An all-zero series never reaches here: extractNOAAMarineConditions returns null.
  const waveCategory = getWaveHeightCategory(data.waveHeight);
  output += `**Significant Wave Height:** ${formatWaveHeight(data.waveHeight)}`;
  output += ` (${waveCategory.description})\n`;

  if (data.waveDirection !== undefined) {
    output += `**Wave Direction:** ${formatDirection(data.waveDirection)}\n`;
  }

  if (data.wavePeriod !== undefined) {
    // NWS's own name for this grid. It is the period of the main waves (the swell off the coast), not the mean of all
    // waves, although the height above is that of all waves together.
    output += `**Primary Wave Period:** ${formatWavePeriod(data.wavePeriod)}\n`;
  }

  output += `\n`;

  // Wind Conditions
  if (data.windSpeed !== undefined || data.windDirection !== undefined) {
    output += `## 💨 Wind Conditions\n\n`;

    if (data.windSpeed !== undefined) {
      output += `**Wind Speed:** ${formatWindSpeed(data.windSpeed)}\n`;
    }

    if (data.windDirection !== undefined) {
      output += `**Wind Direction:** ${formatDirection(data.windDirection)}\n`;
    }

    if (data.windGust !== undefined && data.windSpeed !== undefined && isSignificantGust(data.windGust, data.windSpeed)) {
      output += `**Wind Gusts:** ${formatWindSpeed(data.windGust)}\n`;
    }

    output += `\n`;
  }

  // Forecast note
  if (includeForecast) {
    output += `---\n\n`;
    output += `*Note: NOAA gridpoint data provides current conditions. `;
    output += `For detailed multi-day marine forecasts, NOAA offers zone-based marine forecasts `;
    output += `available through their website.*\n\n`;
  }

  // Footer
  output += `---\n\n`;
  output += `*Data source: NOAA National Weather Service*\n`;
  output += `*Great Lakes and coastal marine conditions from NOAA gridpoint data*\n`;
  output += '\n' + formatSeaStateLegend();

  return output;
}

/**
 * Format Open-Meteo marine conditions data as markdown
 */
function formatOpenMeteoMarineConditions(
  data: OpenMeteoMarineResponse,
  latitude: number,
  longitude: number,
  includeForecast: boolean,
  resolved: ResolvedLocation,
  ripCurrentBlock = ''
): string {
  let output = `# Marine Conditions Report\n\n`;
  output += `**Location:** ${latitude.toFixed(4)}, ${longitude.toFixed(4)}\n`;
  // The clock of the place. A name that this Node does not know still prints as it came.
  const zone = clockZoneOfAnswer(data.timezone, data.utc_offset_seconds, latitude, longitude, Date.now());
  output += `**Timezone:** ${hasText(data.timezone) ? data.timezone : zone}\n`;
  output += `\n`;

  // Important disclaimer at the top
  output += `⚠️ **DISCLAIMER:** This data is modeled and may have limited accuracy in coastal areas. `;
  output += `**NOT suitable for coastal navigation.** Always consult official marine forecasts for safety-critical decisions.\n\n`;

  // Above the sea state on purpose (as on the NOAA path), and with no current data too.
  output += ripCurrentBlock === '' ? '' : `${ripCurrentBlock}\n\n`;

  if (!data.current) {
    output += `⚠️ **No current marine conditions data available for this location.**\n`;
    return output;
  }

  const current = data.current;
  output += `**Modelled Values For:** ${formatInTimezone(current.time, zone, 'medium', resolveUnitPreferences(undefined).timeFormat)}\n\n`;

  // Overall safety assessment
  const safety = getSafetyAssessment(
    current.wave_height ?? undefined,
    current.wind_wave_height ?? undefined,
    current.swell_wave_height ?? undefined,
    current.wave_period ?? undefined,
    current.swell_wave_period ?? undefined
  );

  output += formatSeaStateBlock(safety);

  // The upstream answers HTTP 200 with a null scalar where the marine model has no cell, so a
  // coastal place name that geocodes to an inland centroid returns a blank report with nothing
  // saying why. The note claims only what is known: the upstream returned no cell, and the point
  // came from a place name. `'geocoded'` alone is the whole guard — `resolveDefaultLocation`
  // spreads `source: 'default'` over a saved alias and over a geocoded place alike
  // (locationResolver.ts:422,428,436), so `'default'` carries no information about how the point
  // was obtained, and admitting it would invent provenance for a coordinate the user saved by
  // hand (G53). A genuinely geocoded default therefore gets the short variant too; the short
  // variant claims nothing false, which is the right way to be wrong.
  //
  // The flag carries provenance only. The note names neither the place nor the coordinates:
  // `prependLocationLine` has already printed both in the `**Location:**` header above, and the
  // report's own location line prints the coordinates again, so restating them was redundant
  // (test-drive Observation 1).
  if (safety.level === NO_DATA_LEVEL) {
    output += formatNoMarineCellNote({ fromPlaceName: resolved.source === 'geocoded' });
  }

  // Wave Height Summary
  let waves = '';

  if (current.wave_height != null) {
    const waveCategory = getWaveHeightCategory(current.wave_height);
    waves += `**Significant Wave Height:** ${formatWaveHeight(current.wave_height)}`;
    waves += ` (${waveCategory.description})\n`;
  }

  if (current.wave_direction != null) {
    waves += `**Wave Direction:** ${formatDirection(current.wave_direction)}\n`;
  }

  if (current.wave_period != null) {
    waves += `**Wave Period:** ${formatWavePeriod(current.wave_period)}\n`;
  }

  if (waves !== '') waves += `\n`;

  // Wind Waves (locally generated)
  if (current.wind_wave_height != null && current.wind_wave_height > 0) {
    waves += `### Wind Waves\n\n`;
    waves += `**Height:** ${formatWaveHeight(current.wind_wave_height)}\n`;

    if (current.wind_wave_direction != null) {
      waves += `**Direction:** ${formatDirection(current.wind_wave_direction)}\n`;
    }

    if (current.wind_wave_period != null) {
      waves += `**Period:** ${formatWavePeriod(current.wind_wave_period)}\n`;
    }

    if (current.wind_wave_peak_period != null) {
      waves += `**Peak Period:** ${formatWavePeriod(current.wind_wave_peak_period)}\n`;
    }

    waves += `\n`;
  }

  // Swell Waves (propagated from distant storms)
  if (current.swell_wave_height != null && current.swell_wave_height > 0) {
    waves += `### Swell\n\n`;
    waves += `**Height:** ${formatWaveHeight(current.swell_wave_height)}\n`;

    if (current.swell_wave_direction != null) {
      waves += `**Direction:** ${formatDirection(current.swell_wave_direction)}\n`;
    }

    if (current.swell_wave_period != null) {
      waves += `**Period:** ${formatWavePeriod(current.swell_wave_period)}\n`;
    }

    if (current.swell_wave_peak_period != null) {
      waves += `**Peak Period:** ${formatWavePeriod(current.swell_wave_peak_period)}\n`;
    }

    waves += `\n`;
  }

  // No heading with nothing below it, where the model has no cell.
  output += waves === '' ? '' : `## 🌊 Wave Conditions\n\n${waves}`;

  // Ocean Currents. The request sets no unit, so the speed is read by the unit in the answer.
  const currentVelocity = formatCurrentVelocity(
    current.ocean_current_velocity,
    data.current_units?.ocean_current_velocity
  );
  // Slack water flows nowhere, but the model still sends a direction with a speed of 0.
  const currentDirection = current.ocean_current_velocity === 0 ? undefined : current.ocean_current_direction;
  const hasCurrent = currentVelocity !== undefined || currentDirection != null;
  let hasModelValue = waves !== '' || hasCurrent;
  if (hasCurrent) {
    output += `## 🌀 Ocean Currents\n\n`;

    if (currentVelocity !== undefined) {
      output += `**Velocity:** ${currentVelocity}\n`;
    }

    if (currentDirection != null) {
      // Waves and wind are named by where they come from. A current is named by where it goes, so the line says it.
      output += `**Direction:** ${formatDirection(currentDirection)}, the way the water flows\n`;
    }

    output += `\n`;
  }

  // Add forecast summary if requested
  if (includeForecast && data.daily && data.daily.time && data.daily.time.length > 0) {
    output += `---\n\n`;
    output += `## 📅 Marine Forecast\n\n`;

    const daily = data.daily;
    const requestedDays = daily.time.length;

    // The series are declared (number | null)[], because past the marine
    // model's real horizon (~10 days) the API pads the arrays with nulls —
    // which would render as "0 m (Calm)" days. finiteSampleAt turns a
    // published null into "no sample"; a day with no finite wave_height_max
    // is a no-data day.

    // Trim trailing no-data days (nulls past the model horizon)
    let lastIdx = requestedDays - 1;
    while (lastIdx >= 0 && finiteSampleAt(daily.wave_height_max, lastIdx) === undefined) {
      lastIdx--;
    }

    if (lastIdx < 0) {
      output += `*No marine forecast data available for this location.*\n\n`;
    } else {
      hasModelValue = true;
      output += pastMidnightLine(data.pastDaysDropped, requestedDays, requestedDays + (data.pastDaysDropped ?? 0));
      output += `**Next ${lastIdx + 1} ${lastIdx === 0 ? 'day' : 'days'}:**\n\n`;

      // The waves through the day, for the first days only. Built before the loop so that the
      // lists and their one caveat come from the same decision. A no-data day gets no list and
      // still counts as one of the days.
      const waveLists: (string | undefined)[] = [];
      const { timeFormat } = resolveUnitPreferences(undefined);
      let lastListIdx = -1;
      for (let i = 0; i <= lastIdx && i < WAVES_THROUGH_DAY_DAYS; i++) {
        const list = finiteSampleAt(daily.wave_height_max, i) === undefined
          ? undefined
          : wavesThroughDay(data.hourly, daily.time[i], timeFormat);
        waveLists.push(list);
        if (list !== undefined) {
          lastListIdx = i;
        }
      }

      for (let i = 0; i <= lastIdx; i++) {
        // Open-Meteo daily dates are location-local; parse in the location timezone
        const dt = DateTime.fromISO(daily.time[i], { zone });
        const dayName = dt.toLocaleString({ weekday: 'short', month: 'short', day: 'numeric' });

        output += `**${dayName}:**\n`;

        const maxWaveHeight = finiteSampleAt(daily.wave_height_max, i);
        if (maxWaveHeight === undefined) {
          // Interior gap in the model data
          output += `  • No marine data available for this day\n\n`;
          continue;
        }

        const category = getWaveHeightCategory(maxWaveHeight);
        output += `  • Max Wave Height: ${formatWaveHeight(maxWaveHeight)} (${category.description})\n`;

        const waveDirection = finiteSampleAt(daily.wave_direction_dominant, i);
        if (waveDirection !== undefined) {
          output += `  • Wave Direction: ${formatDirection(waveDirection)}\n`;
        }

        const wavePeriod = finiteSampleAt(daily.wave_period_max, i);
        if (wavePeriod !== undefined) {
          output += `  • Max Wave Period: ${formatWavePeriod(wavePeriod)}\n`;
        }

        // Show swell info if significant
        const swellHeight = finiteSampleAt(daily.swell_wave_height_max, i);
        if (swellHeight !== undefined && swellHeight > 0.5) {
          output += `  • Swell Height: ${formatWaveHeight(swellHeight)}\n`;

          const swellDirection = finiteSampleAt(daily.swell_wave_direction_dominant, i);
          if (swellDirection !== undefined) {
            output += `  • Swell Direction: ${formatDirection(swellDirection)}\n`;
          }
        }

        output += waveLists[i] ?? '';
        output += `\n`;

        // Once, straight after the last list; never left out when a list was printed.
        if (i === lastListIdx) {
          output += `${WAVES_THROUGH_DAY_CAVEAT}\n\n`;
        }
      }

      if (lastIdx < requestedDays - 1) {
        const missing = requestedDays - 1 - lastIdx;
        output += `*The marine model provided no data for the final ${missing} requested day(s).*\n\n`;
      }
    }
  }

  // The guidance and the source are those of the model's values, so without one there is nothing to explain or credit.
  // One line end, as the full footer has: the sections below bring their own blank line.
  if (!hasModelValue) return output.replace(/\n+$/, '\n');

  // Footer with interpretation guidance
  output += `---\n\n`;
  output += `### Interpreting Marine Conditions\n\n`;
  output += `**Significant Wave Height:** The average height of the highest 1/3 of waves\n`;
  output += `**Wind Waves:** Waves generated by local winds (shorter period)\n`;
  output += `**Swell:** Long-period waves from distant weather systems (longer period)\n`;
  output += `**Wave Period:** Time between successive wave crests (longer = more powerful)\n\n`;
  output += `*Data source: Open-Meteo Marine — model values, not observations*\n\n`;
  output += formatSeaStateLegend();

  return output;
}
