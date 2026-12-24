/**
 * Derived-finiteness guards on aggregates: degree-day means and totals, and the
 * seasonal temperature anomaly. Each guard maps a non-finite result onto the
 * module's existing "no value" path (G45: the handler case drives the real
 * renderer, not a hand-built fixture).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { computeDegreeDays, formatDegreeDaysLine } from '../../src/utils/degreeDays.js';
import { formatSeasonalAnomalyRow } from '../../src/utils/seasonalOutlook.js';
import { IMPERIAL_PREFERENCES, METRIC_PREFERENCES } from '../../src/config/units.js';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { OpenMeteoHistoricalResponse } from '../../src/types/openmeteo.js';

const M = Number.MAX_VALUE;

describe('computeDegreeDays: a mean that overflows', () => {
  it('excludes the day from usedDays but keeps it in totalDays', () => {
    const result = computeDegreeDays([{ max: M, min: M }, { max: 70, min: 60 }], 65);
    expect(result.usedDays).toBe(1);
    expect(result.totalDays).toBe(2);
    const line = formatDegreeDaysLine(result, 'F');
    expect(line).toContain('1 of 2 days');
    expect(line).not.toMatch(/Infinity|NaN/);
  });
});

describe('formatDegreeDaysLine: totals that overflow', () => {
  it('returns null when each mean is finite and the heating total overflows', () => {
    const day = { max: -5e307, min: -1e308 };
    const result = computeDegreeDays([day, day, day], 65);
    expect(result.usedDays).toBe(3);
    expect(Number.isFinite(result.heating)).toBe(false);
    expect(formatDegreeDaysLine(result, 'F')).toBeNull();
  });

  it('returns null when each mean is finite and only the cooling total overflows', () => {
    const days = [{ max: M, min: M }, ...Array.from({ length: 3 }, () => ({ max: 1e308, min: 5e307 }))];
    const result = computeDegreeDays(days, 65);
    expect(result.usedDays).toBe(3);
    expect(Number.isFinite(result.heating)).toBe(true);
    expect(Number.isFinite(result.cooling)).toBe(false);
    expect(formatDegreeDaysLine(result, 'F')).toBeNull();
  });

  it('is unchanged for finite totals', () => {
    const line = formatDegreeDaysLine(computeDegreeDays([{ max: 80, min: 60 }], 65), 'F');
    expect(line).toContain('5 cooling');
  });
});

describe('get_historical_weather degree-day line through the handler', () => {
  // In winter, as the dates asked for: London has the offset of those days.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-01-15T18:00:00Z') });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('renders no degree-day line and no Infinity when the totals overflow', async () => {
    const response = {
      latitude: 51.5,
      longitude: -0.13,
      generationtime_ms: 0.1,
      utc_offset_seconds: 0,
      timezone: 'Etc/UTC',
      timezone_abbreviation: 'UTC',
      elevation: 11,
      daily: {
        time: ['2020-01-01', '2020-01-02', '2020-01-03'],
        temperature_2m_max: [-5e307, -5e307, -5e307],
        temperature_2m_min: [-1e308, -1e308, -1e308],
      },
    } as unknown as OpenMeteoHistoricalResponse;
    const noaa = { getHistoricalObservations: vi.fn().mockResolvedValue({ features: [] }) };
    const openMeteo = {
      getHistoricalWeather: vi.fn().mockResolvedValue(response),
      getWeatherDescription: vi.fn((code: number) => `TESTWX-${code}`),
    };
    const result = await handleGetHistoricalWeather(
      { latitude: 51.5074, longitude: -0.1278, start_date: '2020-01-01', end_date: '2020-03-01', units: 'metric' },
      noaa as unknown as NOAAService,
      openMeteo as unknown as OpenMeteoService,
      {} as unknown as LocationStore,
      {} as unknown as GeocodingService
    );
    const text = result.content.map(b => b.text).join('\n');
    expect(text).toContain('**Number of days:** 3');
    expect(text).not.toContain('**Degree days');
    expect(text).not.toContain('Infinity');
  });
});

describe('formatSeasonalAnomalyRow: temperature overflow', () => {
  it('names the temperature unavailable on the Fahrenheit multiply, keeps precipitation', () => {
    const row = formatSeasonalAnomalyRow('2027-01-01', M, 10, IMPERIAL_PREFERENCES);
    expect(row).toContain('temperature unavailable');
    expect(row).toContain('precipitation');
    expect(row).not.toContain('precipitation unavailable');
    expect(row).not.toContain('Infinity');
  });

  it('is the identity on the Celsius path', () => {
    const row = formatSeasonalAnomalyRow('2027-01-01', M, 10, METRIC_PREFERENCES);
    expect(row).not.toContain('Infinity');
    expect(row).not.toContain('unavailable');
  });
});
