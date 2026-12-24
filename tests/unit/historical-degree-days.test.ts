/**
 * Degree-day header line on both Open-Meteo branches of get_historical_weather.
 * Driven through handleGetHistoricalWeather with fake services at the seam
 * historical-routing.test.ts uses (G70). Assertions read the header block (the
 * text before the first `## `), never the whole report (G96), and the
 * "no line" cases assert the construct, not a word (G62).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { OpenMeteoHistoricalResponse } from '../../src/types/openmeteo.js';
import { DataNotFoundError } from '../../src/errors/ApiError.js';

const LONDON = { latitude: 51.5074, longitude: -0.1278 };
const SEATTLE = { latitude: 47.6062, longitude: -122.3321 };
const TORONTO = { latitude: 43.6532, longitude: -79.3832 };

const FALLBACK_NOTE =
  '*NOAA does not cover this location; showing Open-Meteo model data instead.*';
const LINE_PREFIX = '**Degree days';

function recentDate(daysAgo: number): string {
  return new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
}

function baseResponse(): Omit<OpenMeteoHistoricalResponse, 'hourly' | 'daily'> {
  return {
    latitude: 51.5,
    longitude: -0.13,
    generationtime_ms: 0.1,
    utc_offset_seconds: 0,
    timezone: 'Etc/UTC',
    timezone_abbreviation: 'UTC',
    elevation: 11,
  };
}

function hourlyOf(date: string, hours: number, temp: (h: number) => number): { time: string[]; temps: number[] } {
  const time: string[] = [];
  const temps: number[] = [];
  for (let h = 0; h < hours; h++) {
    time.push(`${date}T${String(h).padStart(2, '0')}:00`);
    temps.push(temp(h));
  }
  return { time, temps };
}

/** A complete date whose samples span exactly [min, max]. */
function completeDay(date: string, max: number, min: number) {
  return hourlyOf(date, 24, h => (h === 0 ? max : h === 1 ? min : (max + min) / 2));
}

function hourlyResponse(parts: Array<{ time: string[]; temps: number[] }>): OpenMeteoHistoricalResponse {
  return {
    ...baseResponse(),
    hourly: {
      time: parts.flatMap(p => p.time),
      temperature_2m: parts.flatMap(p => p.temps),
    },
  };
}

function dailyResponse(
  days: Array<{ date: string; max: number | null; min: number | null }>
): OpenMeteoHistoricalResponse {
  return {
    ...baseResponse(),
    daily: {
      time: days.map(d => d.date),
      temperature_2m_max: days.map(d => d.max),
      temperature_2m_min: days.map(d => d.min),
    },
  } as OpenMeteoHistoricalResponse;
}

function fakes(openMeteoResponse: OpenMeteoHistoricalResponse, noaa?: { reject?: Error; features?: unknown[] }) {
  return {
    noaa: {
      getHistoricalObservations: noaa?.reject
        ? vi.fn().mockRejectedValue(noaa.reject)
        : vi.fn().mockResolvedValue({ features: noaa?.features ?? [] }),
    },
    openMeteo: {
      getHistoricalWeather: vi.fn().mockResolvedValue(openMeteoResponse),
      getWeatherDescription: vi.fn((code: number) => `TESTWX-${code}`),
    },
  };
}

async function call(args: Record<string, unknown>, f: ReturnType<typeof fakes>): Promise<string> {
  const result = await handleGetHistoricalWeather(
    args,
    f.noaa as unknown as NOAAService,
    f.openMeteo as unknown as OpenMeteoService,
    {} as unknown as LocationStore,
    {} as unknown as GeocodingService
  );
  return result.content.map(b => b.text).join('\n');
}

/** The header block: everything before the first `## ` row. */
function header(text: string): string {
  const at = text.indexOf('\n## ');
  expect(at).toBeGreaterThan(-1);
  return text.slice(0, at + 1);
}

function degreeLine(text: string): string | undefined {
  return header(text).split('\n').find(l => l.startsWith(`- ${LINE_PREFIX}`));
}

// In winter, as the dates asked for, and far from a clock change for "two days ago".
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-01-15T18:00:00Z') });
});
afterEach(() => {
  vi.useRealTimers();
});

const DAILY_RANGE = { start_date: '2020-01-01', end_date: '2020-03-01' }; // > 31 days: daily branch
const HOURLY_RANGE = { start_date: '2020-01-01', end_date: '2020-01-03' }; // hourly branch

describe('get_historical_weather degree-day line', () => {
  it('daily, imperial: line sits between Number of days and Data source', async () => {
    const f = fakes(dailyResponse([
      { date: '2020-01-01', max: 80, min: 60 }, // mean 70: 5 cooling
      { date: '2020-01-02', max: 50, min: 30 }, // mean 40: 25 heating
      { date: '2020-01-03', max: 65, min: 65 }, // mean 65: neither
    ]));
    const h = header(await call({ ...LONDON, ...DAILY_RANGE, units: 'imperial' }, f));
    expect(h).toContain(
      '- **Number of days:** 3\n' +
      '- **Degree days (base 65°F, from daily high and low):** 25 heating · 5 cooling over 3 days\n' +
      '- **Data source:**'
    );
  });

  it('daily, metric: base 18 degC, totals rounded once (not per day)', async () => {
    const f = fakes(dailyResponse([
      { date: '2020-01-01', max: -3.1, min: -4 },
      { date: '2020-01-02', max: -3.1, min: -4 },
    ]));
    const h = header(await call({ ...LONDON, ...DAILY_RANGE, units: 'metric' }, f));
    expect(h).toContain(
      '- **Degree days (base 18°C, from daily high and low):** 43 heating · 0 cooling over 2 days\n'
    );
  });

  it('hourly: complete dates only, totals cover the full range, not the limit slice', async () => {
    const f = fakes(hourlyResponse([
      completeDay('2020-01-01', 80, 60),
      completeDay('2020-01-02', 50, 30),
      hourlyOf('2020-01-03', 5, () => 100),
    ]));
    const text = await call({ ...LONDON, ...HOURLY_RANGE, units: 'imperial', limit: 10 }, f);
    const h = header(text);
    expect(h).toContain(
      '- **Number of observations:** 10 (of 53 available)\n' +
      '- **Rows cover:** Jan 1, 2020, 12:00 AM to Jan 1, 2020, 9:00 AM\n' +
      '- **Degree days (base 65°F'
    );
    expect(degreeLine(text)).toBe(
      '- **Degree days (base 65°F, from daily high and low):** 25 heating · 5 cooling over 2 of 3 days'
    );
    expect(text.split('\n').filter(l => l.startsWith('## ')).length).toBe(10);
  });

  it('branch equivalence: the same two days give the same line daily and hourly', async () => {
    const daily = fakes(dailyResponse([
      { date: '2020-01-01', max: 80, min: 60 },
      { date: '2020-01-02', max: 50, min: 30 },
    ]));
    const hourly = fakes(hourlyResponse([completeDay('2020-01-01', 80, 60), completeDay('2020-01-02', 50, 30)]));
    const a = degreeLine(await call({ ...LONDON, ...DAILY_RANGE, units: 'imperial' }, daily));
    const b = degreeLine(await call({ ...LONDON, ...HOURLY_RANGE, units: 'imperial' }, hourly));
    expect(a).toBeDefined();
    expect(b).toBe(a);
  });

  it('daily with no usable day: no degree-day line in the header', async () => {
    const f = fakes(dailyResponse([
      { date: '2020-01-01', max: null, min: null },
      { date: '2020-01-02', max: null, min: null },
    ]));
    const text = await call({ ...LONDON, ...DAILY_RANGE }, f);
    expect(header(text)).toContain('**Number of days:** 2');
    expect(degreeLine(text)).toBeUndefined();
  });

  it('hourly with no usable day: no degree-day line in the header', async () => {
    const f = fakes(hourlyResponse([hourlyOf('2020-01-01', 5, () => 50)]));
    const text = await call({ ...LONDON, ...HOURLY_RANGE }, f);
    expect(header(text)).toContain('**Number of observations:** 5');
    expect(degreeLine(text)).toBeUndefined();
  });

  it('NOAA branch (recent US point): no degree-day line', async () => {
    const f = fakes(dailyResponse([]), {
      features: [{
        properties: {
          timestamp: new Date().toISOString(),
          temperature: { unitCode: 'wmoUnit:degC', value: 20 },
          windSpeed: { unitCode: 'wmoUnit:km_h-1', value: 10 },
          textDescription: 'Clear',
        },
      }],
    });
    const text = await call({ ...SEATTLE, start_date: recentDate(2), end_date: recentDate(1) }, f);
    expect(f.noaa.getHistoricalObservations).toHaveBeenCalledOnce();
    expect(f.openMeteo.getHistoricalWeather).not.toHaveBeenCalled();
    expect(text).not.toContain(LINE_PREFIX);
  });

  it('NOAA fallback: the note stays under the heading and the line is present', async () => {
    const f = fakes(hourlyResponse([completeDay(recentDate(2), 80, 60)]), {
      reject: new DataNotFoundError('NOAA', 'Unable to provide data for requested point'),
    });
    const text = await call({ ...TORONTO, start_date: recentDate(2), end_date: recentDate(1), units: 'imperial' }, f);
    expect(f.openMeteo.getHistoricalWeather).toHaveBeenCalledOnce();
    const h = header(text);
    expect(h).toContain(FALLBACK_NOTE);
    expect(h.indexOf('# Historical Weather Observations')).toBeLessThan(h.indexOf(FALLBACK_NOTE));
    expect(h.indexOf(FALLBACK_NOTE)).toBeLessThan(h.indexOf(LINE_PREFIX));
    expect(degreeLine(text)).toBe(
      '- **Degree days (base 65°F, from daily high and low):** 0 heating · 5 cooling over 1 day'
    );
  });
});
