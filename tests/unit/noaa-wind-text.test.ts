/**
 * The NWS wind text in the caller's unit (T2 of .devdocs/plan-noaa-forecast-gaps-impl.md; D4).
 *
 * Every expected number was printed by running the arithmetic, not worked out by hand (G36).
 */
import { describe, it, expect } from 'vitest';
import { IMPERIAL_PREFERENCES, type UnitPreferences, type WindSpeedUnit } from '../../src/config/units.js';
import { noaaWindText } from '../../src/utils/noaaWindText.js';

const wind = (windSpeed: WindSpeedUnit): UnitPreferences => ({ ...IMPERIAL_PREFERENCES, windSpeed });

describe('noaaWindText — converted', () => {
  it.each<[string, WindSpeedUnit, string, 'mph' | 'km/h']>([
    // The design's table.
    ['7 to 16 mph', 'kn', '6 to 14 kn', 'mph'],
    ['7 to 16 mph', 'ms', '3.1 to 7.2 m/s', 'mph'],
    ['7 to 16 mph', 'kmh', '11 to 26 km/h', 'mph'],
    ['5 mph', 'kn', '4 kn', 'mph'],
    ['5 mph', 'ms', '2.2 m/s', 'mph'],
    ['5 mph', 'kmh', '8 km/h', 'mph'],
    // From the SI answer.
    ['11 to 26 km/h', 'mph', '7 to 16 mph', 'km/h'],
    ['11 to 26 km/h', 'kn', '6 to 14 kn', 'km/h'],
    ['11 to 26 km/h', 'ms', '3.1 to 7.2 m/s', 'km/h'],
    ['0 mph', 'kn', '0 kn', 'mph'],
    // Three digits: a hurricane.
    ['110 to 130 mph', 'kn', '96 to 113 kn', 'mph'],
    // Two ends that print the same become one number: equal as sent, then equal only as printed.
    ['2 to 2 mph', 'kn', '2 kn', 'mph'],
    ['3 to 4 mph', 'kn', '3 kn', 'mph'],
    ['6 to 7 km/h', 'mph', '4 mph', 'km/h'],
    // The same two ends stay apart where their decimals do.
    ['3 to 4 mph', 'ms', '1.3 to 1.8 m/s', 'mph'],
  ])('%s in %s reads %s', (sent, unit, text, convertedFrom) => {
    expect(noaaWindText(sent, wind(unit))).toEqual({ text, convertedFrom });
  });
});

describe('noaaWindText — as sent', () => {
  it.each<[string, WindSpeedUnit]>([
    ['7 to 16 mph', 'mph'],
    ['5 mph', 'mph'],
    ['2 to 2 mph', 'mph'],
    ['11 to 26 km/h', 'kmh'],
    ['8 km/h', 'kmh'],
  ])('%s is already in %s', (sent, unit) => {
    expect(noaaWindText(sent, wind(unit))).toEqual({ text: sent, convertedFrom: null });
  });

  it.each([
    'Calm',
    '10 to 5 to 3 mph',
    '',
    '7.5 mph',
    '10 kt',
    ' 10 mph',
    '10 mph ',
    '10 mph\n',
    '10 mph gusts',
    '10  mph',
    '-5 mph',
    '9'.repeat(400) + ' mph',
  ])('%j cannot be read, so it stays as NWS wrote it', sent => {
    expect(noaaWindText(sent, wind('kn'))).toEqual({ text: sent, convertedFrom: null });
  });
});
