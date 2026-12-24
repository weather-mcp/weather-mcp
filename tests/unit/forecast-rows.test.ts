/** Which values keep a row of an Open-Meteo forecast, and the lines about the rows that are left out. */
import { describe, it, expect } from 'vitest';
import {
  NO_FORECAST_VALUES_LINE,
  dailyRowHasValue,
  hourlyRowHasValue,
  missingRowsLine,
  rowsThroughLastValue
} from '../../src/utils/forecastRows.js';

const time = ['x'];
const hourly = (more: Record<string, unknown>): never => ({ time, ...more }) as never;
const daily = hourly;

describe('hourlyRowHasValue', () => {
  it.each([
    'temperature_2m', 'precipitation', 'wind_speed_10m', 'relative_humidity_2m', 'visibility', 'weather_code'
  ])('%s alone keeps the row, also at 0', field => {
    expect(hourlyRowHasValue(hourly({ [field]: [0] }), 0, false)).toBe(true);
    expect(hourlyRowHasValue(hourly({ [field]: [null] }), 0, false)).toBe(false);
    expect(hourlyRowHasValue(hourly({ [field]: { 0: 5 } }), 0, false)).toBe(false);
  });

  it.each([
    'apparent_temperature', 'wind_direction_10m', 'wind_gusts_10m', 'pressure_msl', 'snow_depth', 'uv_index', 'is_day'
  ])('%s alone does not', field => {
    expect(hourlyRowHasValue(hourly({ [field]: [5] }), 0, true)).toBe(false);
  });

  it('the rain chance counts only when it is asked for', () => {
    const row = hourly({ precipitation_probability: [0] });
    expect(hourlyRowHasValue(row, 0, true)).toBe(true);
    expect(hourlyRowHasValue(row, 0, false)).toBe(false);
  });

  it('reads the row it is asked about, and a series that is too short has no value there', () => {
    const rows = hourly({ temperature_2m: [null, 7] });
    expect([0, 1, 2].map(i => hourlyRowHasValue(rows, i, true))).toEqual([false, true, false]);
    expect(hourlyRowHasValue(hourly({}), 0, true)).toBe(false);
  });
});

describe('dailyRowHasValue', () => {
  it.each([
    'temperature_2m_max', 'temperature_2m_min', 'apparent_temperature_max', 'apparent_temperature_min',
    'precipitation_sum', 'snowfall_sum', 'wind_speed_10m_max', 'weather_code'
  ])('%s alone keeps the day, also at 0', field => {
    expect(dailyRowHasValue(daily({ [field]: [0] }), 0, false)).toBe(true);
    expect(dailyRowHasValue(daily({ [field]: [null] }), 0, false)).toBe(false);
    expect(dailyRowHasValue(daily({ [field]: { 0: 5 } }), 0, false)).toBe(false);
  });

  it.each([
    'daylight_duration', 'sunshine_duration', 'shortwave_radiation_sum', 'wind_gusts_10m_max',
    'wind_direction_10m_dominant', 'precipitation_hours', 'rain_sum', 'showers_sum'
  ])('%s alone does not', field => {
    expect(dailyRowHasValue(daily({ [field]: [5] }), 0, true)).toBe(false);
  });

  it('sun times alone do not', () => {
    expect(dailyRowHasValue(daily({ sunrise: ['2026-07-01T04:51'], sunset: ['2026-07-01T21:13'] }), 0, true)).toBe(false);
  });

  it('the rain chance counts only when it is asked for', () => {
    const row = daily({ precipitation_probability_max: [0] });
    expect(dailyRowHasValue(row, 0, true)).toBe(true);
    expect(dailyRowHasValue(row, 0, false)).toBe(false);
  });

  it.each([[0, false], [0.04, false], [0.06, true], [0.5, true], [null, false]])('a UV index of %j keeps the day: %s', (uv, kept) => {
    expect(dailyRowHasValue(daily({ uv_index_max: [uv] }), 0, true)).toBe(kept);
  });
});

describe('rowsThroughLastValue', () => {
  it.each<[string, number[], number]>([
    ['every row has a value', [1, 1, 1], 3],
    ['the last two have none', [1, 0, 1, 0, 0], 3],
    ['only the first has one', [1, 0, 0], 1],
    ['none has one', [0, 0], 0],
    ['no rows', [], 0]
  ])('%s', (_title, rows, expected) => {
    expect(rowsThroughLastValue(rows.length, i => rows[i] === 1)).toBe(expected);
  });
});

describe('the lines', () => {
  it('singular, plural and none', () => {
    expect(missingRowsLine(22, 'hour')).toBe(
      '*The forecast model has no values that this list shows for the last 22 hours, so they are left out.*\n\n');
    expect(missingRowsLine(1, 'hour')).toBe(
      '*The forecast model has no values that this list shows for the last hour, so it is left out.*\n\n');
    expect(missingRowsLine(2, 'day')).toBe(
      '*The forecast model has no values that this list shows for the last 2 days, so they are left out.*\n\n');
    expect(missingRowsLine(1, 'day')).toBe(
      '*The forecast model has no values that this list shows for the last day, so it is left out.*\n\n');
    expect(missingRowsLine(0, 'day')).toBe('');
    expect(missingRowsLine(-1, 'hour')).toBe('');
    expect(NO_FORECAST_VALUES_LINE).toBe('*The forecast model has no values that this list shows for this place and range.*\n\n');
  });
});
