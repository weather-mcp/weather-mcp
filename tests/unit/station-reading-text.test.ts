import { describe, expect, it } from 'vitest';
import { CacheConfig } from '../../src/config/cache.js';
import type { UnitPreferences } from '../../src/config/units.js';
import {
  distanceText,
  elevationText,
  fixed,
  observedText,
  precipitationText,
  temperatureText,
  windLine
} from '../../src/utils/stationReadingText.js';

// The lock of the move out of `swobReadings.ts` is that module's own tests, unedited. These rows pin
// each helper alone, because a second section now depends on it.

const METRIC: UnitPreferences = {
  temperature: 'C',
  windSpeed: 'kmh',
  precipitation: 'mm',
  pressure: 'hPa',
  distance: 'km',
  timeFormat: '24h'
};
const IMPERIAL: UnitPreferences = {
  temperature: 'F',
  windSpeed: 'mph',
  precipitation: 'inch',
  pressure: 'inHg',
  distance: 'mi',
  timeFormat: '12h'
};

describe('station reading text', () => {
  it('prints a rounded-away negative without its sign, and a real one with it', () => {
    expect(fixed(-0.04, 1)).toBe('0.0');
    expect(fixed(-0.4, 0)).toBe('0');
    expect(fixed(-0.06, 1)).toBe('-0.1');
    expect(fixed(-10, 0)).toBe('-10');
  });

  it('prints the temperature in the preferred unit first', () => {
    expect(temperatureText(-1.6, METRIC)).toBe('-1.6°C (29.1°F)');
    expect(temperatureText(-1.6, IMPERIAL)).toBe('29.1°F (-1.6°C)');
    expect(temperatureText(-0.04, METRIC)).toBe('0.0°C (31.9°F)');
  });

  it('prints precipitation, zero included', () => {
    expect(precipitationText(0, METRIC)).toBe('0.0 mm');
    expect(precipitationText(2.54, METRIC)).toBe('2.5 mm');
    expect(precipitationText(2.54, IMPERIAL)).toBe('0.10 in (2.5 mm)');
  });

  it('prints distance and elevation in both units', () => {
    expect(distanceText(15.2, METRIC)).toBe('15.2 km (9.4 mi) away');
    expect(distanceText(15.2, IMPERIAL)).toBe('9.4 mi (15.2 km) away');
    expect(elevationText(1352, METRIC)).toBe('1,352 m (4,436 ft)');
    expect(elevationText(1352, IMPERIAL)).toBe('4,436 ft (1,352 m)');
  });

  it.each([
    ['kmh', '18 km/h from the NW (10-minute average), gusting to 36 km/h'],
    ['ms', '5.0 m/s from the NW (10-minute average), gusting to 10.0 m/s'],
    ['mph', '11 mph from the NW (10-minute average), gusting to 22 mph'],
    ['kn', '10 kn from the NW (10-minute average), gusting to 19 kn']
  ] as const)('prints the wind in %s', (windSpeed, expected) => {
    const prefs = { ...METRIC, windSpeed };
    expect(windLine({ windKmh: 18, windDirectionDeg: 315, gustKmh: 36 }, prefs)).toBe(expected);
  });

  it('says calm only when the mean displays as 0, and drops a gust that displays the same', () => {
    expect(windLine({ windKmh: 0.4, windDirectionDeg: 315 }, METRIC)).toBe('calm (10-minute average)');
    expect(windLine({ windKmh: 0.4 }, { ...METRIC, windSpeed: 'ms' })).toBe('0.1 m/s (10-minute average)');
    expect(windLine({ windKmh: 17.6, gustKmh: 18.4 }, METRIC)).toBe('18 km/h (10-minute average)');
    expect(windLine({ windKmh: 17.4, gustKmh: 17.6 }, METRIC)).toBe('17 km/h (10-minute average), gusting to 18 km/h');
    expect(windLine({ windDirectionDeg: 315, gustKmh: 36 }, METRIC)).toBeUndefined();
  });

  it('prints the time in the zone, on both clocks, and falls back to UTC', () => {
    const clock = { observedAtMs: Date.UTC(2026, 11, 27, 23, 0), ageMinutes: 7 };
    expect(observedText(clock, METRIC, 'Europe/Vienna')).toBe('Dec 28, 2026, 00:00 GMT+1 (7 minutes ago)');
    expect(observedText(clock, IMPERIAL, 'Europe/Vienna')).toBe('Dec 28, 2026, 12:00 AM GMT+1 (7 minutes ago)');
    expect(observedText({ ...clock, ageMinutes: 0 }, METRIC, 'No/Zone')).toBe('Dec 27, 2026, 23:00 UTC (just now)');
  });

  it('pins the two cache times of the measured station sources', () => {
    expect(CacheConfig.ttl.measuredReadings).toBe(600_000);
    expect(CacheConfig.ttl.measuredStations).toBe(43_200_000);
  });
});
