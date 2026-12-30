/**
 * The Open-Meteo hourly forecast starts at the running local hour, and its row limit counts from there. The
 * temperature of a row is its index, so a row that reads another row's value is red. `Date` only is faked.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { CacheConfig } from '../../src/config/cache.js';
import { textOf } from '../helpers/toolResult.js';

const NONE = {} as never;
const POINT = { latitude: 50.4452, longitude: -104.6189 };
type Series = (string | number | null)[];
interface Body {
  elevation: number;
  timezone: string;
  daily: Record<string, Series>;
  hourly: Record<string, Series>;
}

/** Wall-clock hours of `days` days from 10 January 2026. */
const hours = (days: number): string[] =>
  Array.from({ length: days * 24 }, (_, i) => new Date(Date.UTC(2026, 0, 10, i)).toISOString().slice(0, 16));

const body = (timezone: string, time: string[], more: Record<string, Series> = {}): Body => ({
  elevation: 577,
  timezone,
  daily: { time: [...new Set(time.map(t => t.slice(0, 10)))] },
  hourly: { time, temperature_2m: time.map((_, i) => i), ...more }
});

const fake = (answer: unknown): unknown => ({
  getForecast: vi.fn().mockResolvedValue(answer),
  getWeatherDescription: (code: number) => `WX-${code}`
});

async function forecast(service: unknown, args: Record<string, unknown> = {}, thermal?: boolean): Promise<string> {
  const text = textOf(await handleGetForecast(
    { ...POINT, granularity: 'hourly', source: 'openmeteo', ...args },
    NONE, service as OpenMeteoService, NONE, NONE,
    undefined, undefined, undefined, undefined, undefined, thermal
  ));
  // `toLocaleString` can put a special space before AM and PM (G188).
  return text.replace(/[\u202F\u00A0]/g, ' ');
}

const rows = (text: string): string[] => text.match(/^## .*$/gm) ?? [];
/** The index that each row's temperature carries. */
const indexes = (text: string): number[] => [...text.matchAll(/^\*\*Temperature:\*\* (-?\d+)/gm)].map(m => Number(m[1]));
const CAP = /^\*Hourly output capped at (\d+) hours/m;

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('the first row', () => {
  it.each<[string, string, string, string, number]>([
    ['14:20 in Regina', '2026-01-10T20:20:00Z', 'America/Regina', '## Jan 10, 2026, 2:00 PM', 14],
    ['23:40 in Regina', '2026-01-11T05:40:00Z', 'America/Regina', '## Jan 10, 2026, 11:00 PM', 23],
    // 05:20 UTC is 10:50 there: the UTC minute and the local minute fall in different hours.
    ['a half-hour zone', '2026-01-10T05:20:00Z', 'Asia/Kolkata', '## Jan 10, 2026, 10:00 AM', 10],
    ['a half-hour zone, after its hour', '2026-01-10T05:40:00Z', 'Asia/Kolkata', '## Jan 10, 2026, 11:00 AM', 11]
  ])('%s', async (_name, now, zone, first, index) => {
    vi.setSystemTime(new Date(now));
    const text = await forecast(fake(body(zone, hours(2))), { days: 2, detail: 'full' });
    expect(rows(text)[0]).toBe(first);
    expect(rows(text)).toHaveLength(48 - index);
    expect(indexes(text)).toEqual(Array.from({ length: 48 - index }, (_, i) => index + i));
  });

  it.each(['2025-11-02T05:30:00Z', '2025-11-02T06:30:00Z'])('the repeated autumn hour starts at its first row (%s)', async now => {
    vi.setSystemTime(new Date(now));
    const time = ['00', '01', '01', '02', '03'].map(h => `2025-11-02T${h}:00`);
    expect(indexes(await forecast(fake(body('America/New_York', time)), { days: 1 }))).toEqual([1, 2, 3, 4]);
  });

  it.each(['Not/AZone', 'local'])('a zone that is no IANA name (%s) starts at the running hour of the place', async zone => {
    vi.setSystemTime(new Date('2026-01-10T20:20:00Z'));
    const text = await forecast(fake(body(zone, hours(1))), { days: 1 });
    expect(rows(text)).toHaveLength(10);
    expect(rows(text)[0]).toBe('## Jan 10, 2026, 2:00 PM');
  });

  it('a body that has wholly ended starts at its first row', async () => {
    vi.setSystemTime(new Date('2026-02-10T20:20:00Z'));
    expect(indexes(await forecast(fake(body('America/Regina', hours(1))), { days: 1 }))[0]).toBe(0);
  });
});

describe('the row limit counts from the first row', () => {
  // 14:20 in Regina: 10 rows of the first day are left, so 58 of 72.
  it.each<[string, number, number, string | undefined]>([
    ['summary', 3, 24, '24'],
    ['standard', 3, 48, '48'],
    ['full', 3, 58, undefined],
    ['standard', 1, 10, undefined],
    ['summary', 1, 10, undefined]
  ])('%s, %i days', async (detail, days, shown, cap) => {
    vi.setSystemTime(new Date('2026-01-10T20:20:00Z'));
    const text = await forecast(fake(body('America/Regina', hours(days))), { days, detail });
    expect(indexes(text)).toEqual(Array.from({ length: shown }, (_, i) => 14 + i));
    expect(text.match(CAP)?.[1]).toBe(cap);
  });

  it.each([[24, undefined], [25, '24']])('%i rows left at summary', async (left, cap) => {
    vi.setSystemTime(new Date('2026-01-10T20:20:00Z'));
    const text = await forecast(fake(body('America/Regina', hours(3).slice(0, 14 + left))), { days: 3, detail: 'summary' });
    expect(rows(text)).toHaveLength(24);
    expect(text.match(CAP)?.[1]).toBe(cap);
  });
});

it.each(['America/Regina', 'Not/AZone'])('the heat and cold block keeps a day whose hot hours are before the first row (%s)', async zone => {
  vi.setSystemTime(new Date('2026-01-11T01:20:00Z')); // 19:20 in Regina
  const time = hours(1);
  const hot = (value: number, other: number): number[] => time.map((_, h) => (h === 13 ? value : other));
  const answer = body(zone, time);
  answer.daily = { ...answer.daily, temperature_2m_max: [98], temperature_2m_min: [70] };
  const service = {
    ...(fake(answer) as object),
    getThermalStressHours: vi.fn().mockResolvedValue({
      timezone: zone,
      hourly: {
        time, temperature_2m: hot(98, 70), relative_humidity_2m: hot(60, 50),
        wind_speed_10m: hot(4, 4), is_day: hot(1, 0), cloud_cover: hot(10, 10)
      }
    })
  };
  const text = await forecast(service, { days: 1 }, true);
  expect(indexes(text)[0]).toBe(19);
  expect(text).toMatch(/Heat and cold stress by day[^\n]*\n- \*\*Saturday, January 10:\*\* 🥵/);
});

it('one stored body gives a new first row as the hour moves', async () => {
  const enabled = CacheConfig.enabled;
  (CacheConfig as { enabled: boolean }).enabled = true;
  try {
    vi.setSystemTime(new Date('2026-01-10T20:20:00Z'));
    const service = new OpenMeteoService();
    const get = vi.fn().mockResolvedValue({ data: body('America/Regina', hours(2)) });
    (service as unknown as { forecastClient: { get: unknown } }).forecastClient.get = get;
    expect(indexes(await forecast(service, { days: 2 }))[0]).toBe(14);
    vi.setSystemTime(new Date('2026-01-10T21:20:00Z'));
    expect(indexes(await forecast(service, { days: 2 }))[0]).toBe(15);
    expect(get).toHaveBeenCalledTimes(1);
  } finally {
    (CacheConfig as { enabled: boolean }).enabled = enabled;
  }
});

describe('a gust from 1.2 times the wind on gets a line, an exact tie included', () => {
  const GUSTS: Array<[number, number, boolean]> = [[12, 14.3, false], [12, 14.4, true], [12, 14.5, true], [10, 11.9, false], [10, 12, true], [0, 0, false]];
  const daily = (wind: number, gust: number): Body => ({
    ...body('America/Regina', hours(1)),
    daily: { time: ['2026-01-10'], wind_speed_10m_max: [wind], wind_gusts_10m_max: [gust] }
  });

  it.each(GUSTS)('wind %d, gust %d', async (wind, gust, line) => {
    vi.setSystemTime(new Date('2026-01-10T20:20:00Z'));
    const time = hours(1);
    const series = { wind_speed_10m: time.map(() => wind), wind_gusts_10m: time.map(() => gust) };
    expect((await forecast(fake(body('America/Regina', time, series)), { days: 1 })).includes('**Wind Gusts:**')).toBe(line);
    expect((await forecast(fake(daily(wind, gust)), { days: 1, granularity: 'daily' })).includes('**Wind Gusts:**')).toBe(line);
    const summary = await handleGetWeatherSummary(
      { ...POINT, days: 1, source: 'openmeteo', include: ['forecast'] },
      NONE, fake(daily(wind, gust)) as OpenMeteoService, { isAvailable: () => false } as never, NONE, NONE
    );
    expect(textOf(summary)).toContain('**Wind:**');
    expect(textOf(summary).includes('**Wind Gusts:**')).toBe(line);
  });
});
