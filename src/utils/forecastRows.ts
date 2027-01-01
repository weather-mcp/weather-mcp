/**
 * Where an Open-Meteo forecast list ends. The model runs out of values before the last hour or day asked for,
 * and the answer then holds rows of `null` that would print a heading and nothing else. Only the end of a list
 * is cut: a row with no value between two good ones stays, because a hole must be seen. Pure, zero I/O.
 */

import type { OpenMeteoForecastDailyData, OpenMeteoForecastHourlyData } from '../types/openmeteo.js';
import { finiteSampleAt } from './finiteSample.js';

/** The line for a list in which no row has a value. */
export const NO_FORECAST_VALUES_LINE = '*The forecast model has no values that this list shows for this place and range.*\n\n';

/**
 * True when the hour holds weather that the list can print by itself; 0 mm and good visibility count.
 * "Feels like", wind direction and gusts print only beside another value, and pressure prints above the list.
 * The chance of precipitation does not count: it can go on after the model has ended, and alone it reads dry.
 */
export function hourlyRowHasValue(hourly: OpenMeteoForecastHourlyData, index: number): boolean {
  return [
    hourly.temperature_2m,
    hourly.precipitation,
    hourly.wind_speed_10m,
    hourly.relative_humidity_2m,
    hourly.visibility,
    hourly.weather_code
  ].some(series => finiteSampleAt(series, index) !== undefined);
}

/**
 * True when the day holds weather that the list can print by itself. Sun times and day length are no forecast, so
 * they do not count. Nor do the UV index and the chance of precipitation: they can go on for a day after the
 * model has ended, and a day with nothing else reads dry.
 */
export function dailyRowHasValue(daily: OpenMeteoForecastDailyData, index: number): boolean {
  return [
    daily.temperature_2m_max,
    daily.temperature_2m_min,
    daily.apparent_temperature_max,
    daily.apparent_temperature_min,
    daily.precipitation_sum,
    daily.snowfall_sum,
    daily.wind_speed_10m_max,
    daily.weather_code
  ].some(series => finiteSampleAt(series, index) !== undefined);
}

/** The number of rows up to and with the last one that has a value; 0 when none has. */
export function rowsThroughLastValue(count: number, hasValue: (index: number) => boolean): number {
  let rows = count;
  while (rows > 0 && !hasValue(rows - 1)) rows--;
  return rows;
}

/**
 * The paragraph below the last row that says how many rows were left out, or `''` when none was. It says
 * "that this list shows" because a row can still hold a value that does not keep it, such as a gust or a UV index.
 */
export function missingRowsLine(count: number, unit: 'hour' | 'day'): string {
  if (count <= 0) return '';
  return count === 1
    ? `*The forecast model has no values that this list shows for the last ${unit}, so it is left out.*\n\n`
    : `*The forecast model has no values that this list shows for the last ${count} ${unit}s, so they are left out.*\n\n`;
}
