/**
 * Snow showers are in Open-Meteo's `showers_sum` and again in `snowfall_sum`. The rain part of the line must not
 * count them. The metric rows are recorded answers of api.open-meteo.com (30 December 2026).
 */
import { describe, expect, it } from 'vitest';
import { IMPERIAL_PREFERENCES, METRIC_PREFERENCES } from '../../src/config/units.js';
import { precipitationTypeLine } from '../../src/utils/precipType.js';

const line = (total: number | null | undefined, snow: number, rain: number, showers: number, prefs = METRIC_PREFERENCES) =>
  precipitationTypeLine({
    weather_code: [85],
    ...(total === undefined ? {} : { precipitation_sum: [total] }),
    snowfall_sum: [snow],
    rain_sum: [rain],
    showers_sum: [showers],
  }, 0, prefs);

describe('showers that fall as snow', () => {
  it.each([
    ['Sapporo, 3 January, high -3 °C', 5.5, 3.92, 0, 2.2, 'snow 3.9 cm'],
    ['Sapporo, 4 January, high -4 °C', 2.2, 1.54, 0, 1.5, 'snow 1.5 cm'],
    ['McMurdo, 1 January', 0.8, 0.63, 0, 0.4, 'snow 0.6 cm'],
    ['Cologne, 2 January: rain and a little snow', 6.8, 0.28, 5.8, 1.0, 'snow 0.3 cm, rain 6.40 mm'],
  ])('%s: not in the rain', (_day, total, snow, rain, showers, text) => {
    expect(line(total, snow, rain, showers)).toBe(`**Precipitation Type:** ${text}\n`);
  });

  it('inches: 7 in of snow is 1 in of water', () => {
    expect(line(0.22, 1.54, 0, 0.09, IMPERIAL_PREFERENCES)).toBe('**Precipitation Type:** snow 1.5 in\n');
  });
});

describe('light snow showers, as small as the rounding', () => {
  it.each([
    ['0.07 cm is all of 0.1 mm', 0.1, 0.07, 0, 0.1, METRIC_PREFERENCES, 'snow 0.1 cm'],
    ['a rest of 0.1 mm after the subtraction', 5.5, 3.78, 0, 2.2, METRIC_PREFERENCES, 'snow 3.8 cm'],
    ['a rest of 0.1 mm beside steady rain: the steady rain stays', 6.8, 0.63, 5.8, 0.7, METRIC_PREFERENCES, 'snow 0.6 cm, rain 5.80 mm'],
    ['inches', 0.01, 0.07, 0, 0.01, IMPERIAL_PREFERENCES, 'snow 0.1 in'],
    ['snow that is all of 1 mm', 1.0, 0.7, 0, 0.1, METRIC_PREFERENCES, 'snow 0.7 cm'],
    ['the same in inches', 0.02, 0.14, 0, 0.01, IMPERIAL_PREFERENCES, 'snow 0.1 in'],
    ['a little more in inches', 0.03, 0.21, 0, 0.01, IMPERIAL_PREFERENCES, 'snow 0.2 in'],
  ])('%s', (_case, total, snow, rain, showers, prefs, text) => {
    expect(line(total, snow, rain, showers, prefs)).toBe(`**Precipitation Type:** ${text}\n`);
  });

  it.each([
    ['steady rain of 0.1 mm', 0.1, 0.07, 0.1, 0, METRIC_PREFERENCES, 'snow 0.1 cm, rain 0.10 mm'],
    ['steady rain of 0.01 in', 0.01, 0.07, 0.01, 0, IMPERIAL_PREFERENCES, 'snow 0.1 in, rain 0.01 in'],
    ['a rain shower that the total has beside the snow', 0.2, 0.07, 0, 0.1, METRIC_PREFERENCES, 'snow 0.1 cm, rain 0.10 mm'],
    ['the same in inches', 0.02, 0.07, 0, 0.01, IMPERIAL_PREFERENCES, 'snow 0.1 in, rain 0.01 in'],
    ['rain showers of 0.5 mm', 0.6, 0.07, 0, 0.5, METRIC_PREFERENCES, 'snow 0.1 cm, rain 0.50 mm'],
  ])('real rain stays: %s', (_case, total, snow, rain, showers, prefs, text) => {
    expect(line(total, snow, rain, showers, prefs)).toBe(`**Precipitation Type:** ${text}\n`);
  });

  it('freezing rain keeps its words and its amount', () => {
    const daily = { weather_code: [66], precipitation_sum: [0.1], snowfall_sum: [0.07], rain_sum: [0.1], showers_sum: [0] };
    expect(precipitationTypeLine(daily, 0, METRIC_PREFERENCES)).toBe('**Precipitation Type:** snow 0.1 cm, rain 0.10 mm — freezing rain possible\n');
  });
});

describe('what stays as it was', () => {
  it.each([
    ['rain showers beside snow, as the total says', 4.0, 1.4, 1.0, 1.0, 'snow 1.4 cm, rain 2.00 mm'],
    ['a rounding difference of 0.1 mm', 3.9, 1.4, 1.0, 1.0, 'snow 1.4 cm, rain 2.00 mm'],
    ['a total under the rain alone never lowers the rain', 0.5, 1.4, 1.0, 0, 'snow 1.4 cm, rain 1.00 mm'],
    ['no total', undefined, 3.92, 0, 2.2, 'snow 3.9 cm, rain 2.20 mm'],
    ['a total of null', null, 3.92, 0, 2.2, 'snow 3.9 cm, rain 2.20 mm'],
  ])('%s', (_case, total, snow, rain, showers, text) => {
    expect(line(total, snow, rain, showers)).toBe(`**Precipitation Type:** ${text}\n`);
  });
});
