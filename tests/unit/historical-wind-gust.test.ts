/**
 * Strongest-gust header line and gust row lines on both Open-Meteo branches of
 * get_historical_weather. Driven through handleGetHistoricalWeather with fake
 * services at the seam historical-degree-days.test.ts uses (G70). The header
 * block (text before the first `## `) and the rows are read separately (G96),
 * fixtures carry differing values and a deliberate tie (G13), and the "no line"
 * cases assert the construct, not a word (G62). Wind and gust arguments of the
 * builders have no default (G95): `null` is spelled out at the call site.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import { formatWallClockDate, formatWallClockDateTime } from '../../src/utils/timezone.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { OpenMeteoHistoricalResponse } from '../../src/types/openmeteo.js';

const LONDON = { latitude: 51.5074, longitude: -0.1278 };
// In winter, as the dates asked for.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-01-15T18:00:00Z') });
});
afterEach(() => {
  vi.useRealTimers();
});

const DAILY_RANGE = { start_date: '2020-01-01', end_date: '2020-03-01' }; // > 31 days: daily branch
const HOURLY_RANGE = { start_date: '2020-01-01', end_date: '2020-01-03' }; // hourly branch

const HEADER_LABEL = '- **Strongest gust:**';
const DISCLOSURE = '(model value for the grid cell, not a measured peak)';

type Series = (number | null)[] | undefined;

function hourTimes(hours: number): string[] {
  const time: string[] = [];
  for (let h = 0; h < hours; h++) {
    const day = 1 + Math.floor(h / 24);
    time.push(`2020-01-${String(day).padStart(2, '0')}T${String(h % 24).padStart(2, '0')}:00`);
  }
  return time;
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

function hourlyResponse(wind: Series, gust: Series, hours: number): OpenMeteoHistoricalResponse {
  const hourly: Record<string, unknown> = {
    time: hourTimes(hours),
    temperature_2m: hourTimes(hours).map(() => 5),
  };
  if (wind !== undefined) hourly.wind_speed_10m = wind;
  if (gust !== undefined) hourly.wind_gusts_10m = gust;
  return { ...baseResponse(), hourly } as unknown as OpenMeteoHistoricalResponse;
}

function dailyResponse(dates: string[], wind: Series, gust: Series): OpenMeteoHistoricalResponse {
  const daily: Record<string, unknown> = {
    time: dates,
    temperature_2m_max: dates.map(() => 10),
    temperature_2m_min: dates.map(() => 2),
  };
  if (wind !== undefined) daily.wind_speed_10m_max = wind;
  if (gust !== undefined) daily.wind_gusts_10m_max = gust;
  return { ...baseResponse(), daily } as unknown as OpenMeteoHistoricalResponse;
}

function fakes(openMeteoResponse: OpenMeteoHistoricalResponse) {
  return {
    noaa: { getHistoricalObservations: vi.fn().mockResolvedValue({ features: [] }) },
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

function gustHeaderLine(text: string): string | undefined {
  return header(text).split('\n').find(l => l.startsWith(HEADER_LABEL));
}

/** The rows, one string per `## ` section, keyed by their heading text. */
function rows(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const section of text.slice(header(text).length).split(/^## /m)) {
    if (section.trim() === '') continue;
    const nl = section.indexOf('\n');
    out.set(section.slice(0, nl), section.slice(nl + 1));
  }
  return out;
}

function row(text: string, heading: string): string {
  const r = rows(text).get(heading);
  expect(r, `row ${heading}`).toBeDefined();
  return r as string;
}

function allRowGustLines(text: string): string[] {
  return text.slice(header(text).length).split('\n').filter(l => /Wind Gusts?:/.test(l));
}

function filled(hours: number, fill: number | null, set: Record<number, number | null>): (number | null)[] {
  return Array.from({ length: hours }, (_, h) => (h in set ? set[h] : fill));
}

const H = (hourIndex: number, clock: '12h' | '24h' = '12h'): string => formatWallClockDateTime(hourTimes(72)[hourIndex], clock);

describe('get_historical_weather strongest-gust header, hourly', () => {
  it('names the highest gust over the whole series, also when limit cuts its hour out of the rows', async () => {
    const gust = filled(72, 20, { 5: 40, 30: 70, 50: 55 });
    const f = fakes(hourlyResponse(filled(72, 10, {}), gust, 72));
    const text = await call({ ...LONDON, ...HOURLY_RANGE, units: 'imperial', limit: 10 }, f);
    expect(gustHeaderLine(text)).toBe(`${HEADER_LABEL} 70 mph, in the hour to ${H(30)} ${DISCLOSURE}`);
    expect(rows(text).size).toBe(10);
    expect(rows(text).has(H(30))).toBe(false);
  });

  it('equal highest gusts name the first (strictly greater replaces)', async () => {
    const gust = filled(72, 20, { 3: 60, 20: 60, 10: 45 });
    const f = fakes(hourlyResponse(filled(72, 10, {}), gust, 72));
    const text = await call({ ...LONDON, ...HOURLY_RANGE, units: 'imperial' }, f);
    expect(gustHeaderLine(text)).toBe(`${HEADER_LABEL} 60 mph, in the hour to ${H(3)} ${DISCLOSURE}`);
  });

  it('rounds the value for display but compares as published', async () => {
    const gust = filled(72, 20, { 4: 59.6, 9: 59.8, 12: 59.8, 15: 59.4 });
    const f = fakes(hourlyResponse(filled(72, 10, {}), gust, 72));
    const text = await call({ ...LONDON, ...HOURLY_RANGE, units: 'imperial' }, f);
    expect(gustHeaderLine(text)).toBe(`${HEADER_LABEL} 60 mph, in the hour to ${H(9)} ${DISCLOSURE}`);
  });

  it('a partly null series skips the null hours and prints no row line for them', async () => {
    const gust = filled(72, null, { 7: 30, 8: 33 });
    const f = fakes(hourlyResponse(filled(72, 10, {}), gust, 72));
    const text = await call({ ...LONDON, ...HOURLY_RANGE, units: 'imperial' }, f);
    expect(gustHeaderLine(text)).toBe(`${HEADER_LABEL} 33 mph, in the hour to ${H(8)} ${DISCLOSURE}`);
    expect(row(text, H(0))).not.toMatch(/Wind Gusts?:/);
    expect(row(text, H(8))).toContain('- **Wind Gusts:** 33 mph\n');
  });

  it('an all-null series prints no header line and no row line', async () => {
    const f = fakes(hourlyResponse(filled(72, 10, {}), filled(72, null, {}), 72));
    const text = await call({ ...LONDON, ...HOURLY_RANGE, units: 'imperial' }, f);
    expect(gustHeaderLine(text)).toBeUndefined();
    expect(header(text)).not.toContain('gust');
    expect(allRowGustLines(text)).toEqual([]);
  });

  it('a missing series prints no header line and no row line', async () => {
    const f = fakes(hourlyResponse(filled(72, 10, {}), undefined, 72));
    const text = await call({ ...LONDON, ...HOURLY_RANGE, units: 'imperial' }, f);
    expect(gustHeaderLine(text)).toBeUndefined();
    expect(allRowGustLines(text)).toEqual([]);
  });

  it('a non-finite sample is not a gust', async () => {
    const gust = filled(72, 20, { 2: Number.NaN, 4: Number.POSITIVE_INFINITY, 6: 31 });
    const f = fakes(hourlyResponse(filled(72, 10, {}), gust, 72));
    const text = await call({ ...LONDON, ...HOURLY_RANGE, units: 'imperial' }, f);
    expect(gustHeaderLine(text)).toBe(`${HEADER_LABEL} 31 mph, in the hour to ${H(6)} ${DISCLOSURE}`);
    expect(row(text, H(2))).not.toMatch(/Wind Gusts?:/);
    expect(row(text, H(4))).not.toMatch(/Wind Gusts?:/);
  });

  it('a gust of 0 is a value', async () => {
    const f = fakes(hourlyResponse(filled(72, 0, {}), filled(72, null, { 5: 0 }), 72));
    const text = await call({ ...LONDON, ...HOURLY_RANGE, units: 'imperial' }, f);
    expect(gustHeaderLine(text)).toBe(`${HEADER_LABEL} 0 mph, in the hour to ${H(5)} ${DISCLOSURE}`);
  });

  it('sits after the degree-day line and before Data source', async () => {
    const gust = filled(72, 20, { 30: 70 });
    const f = fakes(hourlyResponse(filled(72, 10, {}), gust, 72));
    const h = header(await call({ ...LONDON, ...HOURLY_RANGE, units: 'imperial' }, f));
    const degree = h.indexOf('**Degree days');
    const strongest = h.indexOf(HEADER_LABEL);
    const source = h.indexOf('**Data source:**');
    expect(degree).toBeGreaterThan(-1);
    expect(strongest).toBeGreaterThan(degree);
    expect(source).toBeGreaterThan(strongest);
    expect(h).toContain(`${DISCLOSURE}\n- **Data source:**`);
  });

  it('metric prints km/h in the header and the rows', async () => {
    const gust = filled(72, 20, { 30: 70 });
    const f = fakes(hourlyResponse(filled(72, 10, {}), gust, 72));
    const text = await call({ ...LONDON, ...HOURLY_RANGE, units: 'metric' }, f);
    expect(gustHeaderLine(text)).toBe(`${HEADER_LABEL} 70 km/h, in the hour to ${H(30, '24h')} ${DISCLOSURE}`);
    expect(row(text, H(30, '24h'))).toContain('- **Wind Gusts:** 70 km/h\n');
  });
});

describe('get_historical_weather hourly gust row line', () => {
  it('prints only from 1.2 x wind on, never beside a null wind, and the header still counts it', async () => {
    const wind = filled(72, 10, { 3: null });
    const gust = filled(72, 10, {
      0: 10 * 1.2, // exactly at the gate: line
      1: 11, // below it: no line
      2: 12.5, // just above it: line
      3: 90, // null wind: no line, but the highest gust
      4: 8, // below the wind: no line
    });
    const f = fakes(hourlyResponse(wind, gust, 72));
    const text = await call({ ...LONDON, ...HOURLY_RANGE, units: 'imperial' }, f);
    expect(row(text, H(0))).toContain('- **Wind Gusts:** 12 mph\n');
    expect(row(text, H(1))).not.toMatch(/Wind Gusts?:/);
    expect(row(text, H(2))).toContain('- **Wind:** 10 mph\n- **Wind Gusts:** 13 mph\n');
    expect(row(text, H(3))).not.toMatch(/Wind Gusts?:/);
    expect(row(text, H(3))).not.toContain('**Wind:**');
    expect(row(text, H(4))).not.toMatch(/Wind Gusts?:/);
    expect(gustHeaderLine(text)).toBe(`${HEADER_LABEL} 90 mph, in the hour to ${H(3)} ${DISCLOSURE}`);
  });

  it('the gate reads the published values, exactly: a tie prints a line', async () => {
    // Literals, not `wind * 1.2`: 12 * 1.2 is 14.399999999999999 in floating point.
    const wind = filled(72, 10, { 0: 12, 1: 12, 2: 12, 3: 10, 4: 11.4 });
    const gust = filled(72, 10, { 0: 14.3, 1: 14.4, 2: 14.5, 3: 12.1, 4: 13.6 });
    const f = fakes(hourlyResponse(wind, gust, 72));
    const text = await call({ ...LONDON, ...HOURLY_RANGE, units: 'imperial' }, f);
    const shown = [0, 1, 2, 3, 4].map(h => /Wind Gusts:/.test(row(text, H(h))));
    // Rounding before the gate would flip the last two.
    expect(shown).toEqual([false, true, true, true, false]);
  });

  it('the gust line follows the wind line, wind direction included', async () => {
    const wind = filled(72, 10, {});
    const gust = filled(72, 10, { 2: 30 });
    const response = hourlyResponse(wind, gust, 72);
    (response.hourly as unknown as Record<string, unknown>).wind_direction_10m = filled(72, 270, {});
    const f = fakes(response);
    const text = await call({ ...LONDON, ...HOURLY_RANGE, units: 'imperial' }, f);
    expect(row(text, H(2))).toContain('- **Wind:** 10 mph from 270°\n- **Wind Gusts:** 30 mph\n');
  });
});

describe('get_historical_weather daily gust lines', () => {
  const dates = ['2020-01-01', '2020-01-02', '2020-01-03', '2020-01-04'];
  const D = (i: number): string => formatWallClockDate(dates[i]);

  it('prints a line for every day with a value, also beside a null wind, and none for a null day', async () => {
    const wind = [20, null, 18, 25];
    const gust = [31, 44, null, 30.4];
    const f = fakes(dailyResponse(dates, wind, gust));
    const text = await call({ ...LONDON, ...DAILY_RANGE, units: 'imperial' }, f);
    expect(row(text, D(0))).toContain('- **Max Wind Speed:** 20 mph\n- **Max Wind Gust:** 31 mph\n');
    expect(row(text, D(1))).toContain('- **Max Wind Gust:** 44 mph\n');
    expect(row(text, D(1))).not.toContain('Max Wind Speed');
    expect(row(text, D(2))).not.toContain('Max Wind Gust');
    // No 1.2 gate on the daily rows: a gust barely above the wind still prints.
    expect(row(text, D(3))).toContain('- **Max Wind Gust:** 30 mph\n');
  });

  it('has no gate: a gust at or just under 1.2 x the wind, and a gust of 0, all print', async () => {
    const f = fakes(dailyResponse(dates, [25, 25, 0, 20], [29.9, 30, 0, 31]));
    const text = await call({ ...LONDON, ...DAILY_RANGE, units: 'imperial' }, f);
    expect(row(text, D(0))).toContain('- **Max Wind Gust:** 30 mph\n');
    expect(row(text, D(1))).toContain('- **Max Wind Gust:** 30 mph\n');
    expect(row(text, D(2))).toContain('- **Max Wind Gust:** 0 mph\n');
  });

  it('the header names the day of the highest value, the first of equal ones', async () => {
    const f = fakes(dailyResponse(dates, [20, 20, 20, 20], [31, 44, 44, 30]));
    const text = await call({ ...LONDON, ...DAILY_RANGE, units: 'imperial' }, f);
    expect(gustHeaderLine(text)).toBe(`${HEADER_LABEL} 44 mph, ${D(1)} ${DISCLOSURE}`);
  });

  it('sits after the degree-day line and before Data source; metric prints km/h', async () => {
    const f = fakes(dailyResponse(dates, [20, 20, 20, 20], [31, 44, 40, 30]));
    const text = await call({ ...LONDON, ...DAILY_RANGE, units: 'metric' }, f);
    const h = header(text);
    expect(h.indexOf('**Degree days')).toBeGreaterThan(-1);
    expect(h).toContain(`${HEADER_LABEL} 44 km/h, ${D(1)} ${DISCLOSURE}\n- **Data source:**`);
    expect(h.indexOf(HEADER_LABEL)).toBeGreaterThan(h.indexOf('**Degree days'));
    expect(row(text, D(1))).toContain('- **Max Wind Gust:** 44 km/h\n');
  });

  it('a missing or all-null series prints no header line and no row line', async () => {
    for (const gust of [undefined, [null, null, null, null]] as Series[]) {
      const f = fakes(dailyResponse(dates, [20, 20, 20, 20], gust));
      const text = await call({ ...LONDON, ...DAILY_RANGE, units: 'imperial' }, f);
      expect(gustHeaderLine(text)).toBeUndefined();
      expect(allRowGustLines(text)).toEqual([]);
    }
  });
});
