import { describe, it, expect } from 'vitest';
import {
  aqiScaleNeedsCountry,
  primaryAqiIsUsForCountry,
  AQI_SCALE_LOOKUP_WAIT_MS,
} from '../../src/utils/airQuality.js';

describe('aqiScaleNeedsCountry', () => {
  it.each([
    ['Toronto', 43.65, -79.38, true],
    ['Seattle', 47.61, -122.33, true],
    ['Victoria', 48.43, -123.37, true],
    ['Denver', 39.74, -104.99, false],
    ['Miami', 25.76, -80.19, false],
    ['Anchorage', 61.22, -149.9, false],
    ['Honolulu', 21.31, -157.86, false],
    ['Calgary', 51.05, -114.07, false],
    ['London', 51.51, -0.13, false],
  ])('%s', (_name, lat, lon, expected) => {
    expect(aqiScaleNeedsCountry(lat, lon)).toBe(expected);
  });

  it.each([
    ['south edge in', 41.6, -80, true],
    ['south edge out', 41.59, -80, false],
    ['north edge in', 49, -100, true],
    ['north edge out', 49.01, -100, false],
    ['east edge in', 45, -66, true],
    ['east edge out', 45, -65.99, false],
    ['west edge in', 45, -125, true],
  ])('edge: %s', (_name, lat, lon, expected) => {
    expect(aqiScaleNeedsCountry(lat, lon)).toBe(expected);
  });
});

describe('primaryAqiIsUsForCountry', () => {
  it.each([['ca'], ['CA']])('%s gives the EAQI', (code) => {
    expect(primaryAqiIsUsForCountry(code)).toBe(false);
  });

  it.each([['us'], ['US'], ['mx'], [null], [undefined], ['']])('%s keeps the US AQI', (code) => {
    expect(primaryAqiIsUsForCountry(code)).toBe(true);
  });
});

describe('AQI_SCALE_LOOKUP_WAIT_MS', () => {
  it('is 6 seconds', () => {
    expect(AQI_SCALE_LOOKUP_WAIT_MS).toBe(6000);
  });
});
