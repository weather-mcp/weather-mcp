/**
 * Handler for get_agricultural_weather: growing degree days, reference evapotranspiration,
 * precipitation and soil temperature and moisture by depth for the next 7 days (DWD ICON via
 * Open-Meteo, modelled for the grid cell).
 *
 * Units and the crop, base and start-date parameters are checked before the location is
 * resolved, so a refused value makes no geocode and no request. The forecast is contract: a
 * failure propagates. With a start_date before the point's local today (the forecast's first
 * date), the season total is read from the Open-Meteo archive after the forecast resolves; any
 * failure there is one fixed line, never error text, and never `isError` (G45). The one warn
 * carries the error class and code only: no coordinate, no place, no message.
 */

import type { OpenMeteoService } from '../services/openmeteo.js';
import type { LocationStore } from '../services/locationStore.js';
import type { GeocodingService } from '../services/geocoding.js';
import { resolveLocationAsync, prependLocationLine, type LocationInput } from '../utils/locationResolver.js';
import { resolveUnitPreferences, type UnitArgs } from '../utils/unitPreferences.js';
import { validateAgriculturalWeatherParams } from '../utils/validation.js';
import { describeErrorForLogging, logger } from '../utils/logger.js';
import { wasLogged } from '../utils/loggedFailure.js';
import {
  formatAgriculturalReport,
  gddDays,
  previousDate,
  resolveGddRule,
  type GddRule,
  type SeasonOutcome
} from '../utils/agriculture.js';

export type AgricultureSource = Pick<OpenMeteoService, 'getAgriculturalForecast' | 'getAgriculturalSeasonDays'>;

/** The archive season total; a rejection or a throw becomes the `failed` outcome. */
async function seasonTotal(
  openMeteo: AgricultureSource,
  latitude: number,
  longitude: number,
  startDate: string,
  endDate: string,
  rule: GddRule
): Promise<SeasonOutcome> {
  try {
    const days = await openMeteo.getAgriculturalSeasonDays(latitude, longitude, startDate, endDate);
    return { kind: 'ok', startDate, endDate, result: gddDays(days, rule) };
  } catch (error) {
    if (!wasLogged(error)) {
      const { name, code } = describeErrorForLogging(error);
      logger.warn('Agricultural season total unavailable', {
        service: 'OpenMeteo',
        errorClass: name,
        ...(code !== undefined ? { code } : {})
      });
    }
    return { kind: 'failed', startDate };
  }
}

export async function handleGetAgriculturalWeather(
  args: unknown,
  openMeteo: AgricultureSource,
  locationStore: LocationStore,
  geocodingService: GeocodingService,
  now: Date = new Date()
): Promise<{ content: Array<{ type: 'text'; text: string }> }> {
  // Only the units that this answer prints. Another one, which the schema had until 2026-12-30, is not read.
  const { units, temperature_unit, precipitation_unit } = (args ?? {}) as UnitArgs;
  const prefs = resolveUnitPreferences({ units, temperature_unit, precipitation_unit });
  const { crop, baseTemperatureC, startDate } = validateAgriculturalWeatherParams(args, prefs, now);

  const resolved = await resolveLocationAsync((args ?? {}) as LocationInput, locationStore, geocodingService);
  const { latitude, longitude } = resolved;

  const forecast = await openMeteo.getAgriculturalForecast(latitude, longitude);
  const rule = resolveGddRule(crop, baseTemperatureC);

  let season: SeasonOutcome = { kind: 'none' };
  if (startDate !== undefined) {
    const localToday = forecast.dates[0];
    season = startDate < localToday
      ? await seasonTotal(openMeteo, latitude, longitude, startDate, previousDate(localToday), rule)
      : { kind: 'forecast-days-only', startDate };
  }

  // The custom base renders as the caller sent it, in the call's temperature unit.
  const customBase = baseTemperatureC !== undefined
    ? (args as { base_temperature: number }).base_temperature
    : undefined;

  const text = formatAgriculturalReport({ forecast, rule, prefs, customBase, season });
  return prependLocationLine({ content: [{ type: 'text' as const, text }] }, resolved);
}
