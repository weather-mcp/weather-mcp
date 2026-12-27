/** The box in which `get_air_quality` asks Open-Meteo for the names that only the CAMS model for Europe has. */
import { describe, it, expect } from 'vitest';
import { isInCamsEuropeBox } from '../../src/utils/airQuality.js';

describe('isInCamsEuropeBox', () => {
  it.each<[string, number, number]>([
    ['south edge', 29.5, 10], ['north edge', 72.5, 10], ['west edge', 50, -25.5], ['east edge', 50, 45.5],
    ['Berlin', 52.52, 13.405], ['Athens', 37.98, 23.73], ['Tromsø', 69.65, 18.96], ['Beirut', 33.89, 35.5]
  ])('inside: %s', (_name, latitude, longitude) => {
    expect(isInCamsEuropeBox(latitude, longitude)).toBe(true);
  });

  it.each<[string, number, number]>([
    ['south of it', 29.49, 10], ['north of it', 72.51, 10], ['west of it', 50, -25.51], ['east of it', 50, 45.51],
    ['Las Palmas', 28.12, -15.43], ['Detroit', 42.33, -83.05], ['New York', 40.71, -74.01], ['Tokyo', 35.68, 139.69]
  ])('outside: %s', (_name, latitude, longitude) => {
    expect(isInCamsEuropeBox(latitude, longitude)).toBe(false);
  });
});
