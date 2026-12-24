/**
 * The header of get_historical_weather, and the length of range that still gets hourly rows.
 *
 * Driven through handleGetHistoricalWeather with fake services and only `Date` faked. Every date and
 * every limit is a literal, never read from the constant that it tests (G160).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import { textOf } from '../helpers/toolResult.js';

const LONDON = { latitude: 51.5074, longitude: -0.1278 };

type Body = Record<string, unknown>;

const PLACE = { latitude: 51.5, longitude: -0.13, elevation: 11, timezone: 'Europe/London' };

/** `count` dates from `start`, as the archive names them. */
function datesFrom(start: string, count: number): string[] {
  const first = Date.parse(`${start}T00:00:00Z`);
  return Array.from({ length: count }, (_, d) => new Date(first + d * 86_400_000).toISOString().slice(0, 10));
}

function hourlyBody(start: string, count: number, extra: (time: string[]) => Body = () => ({})): Body {
  const time = datesFrom(start, count).flatMap(date =>
    Array.from({ length: 24 }, (_, h) => `${date}T${String(h).padStart(2, '0')}:00`)
  );
  return { ...PLACE, hourly_units: { snow_depth: 'm' }, hourly: { time, wind_speed_10m: time.map(() => 10), ...extra(time) } };
}

function dailyBody(start: string, count: number, extra: (time: string[]) => Body = () => ({})): Body {
  const time = datesFrom(start, count);
  return { ...PLACE, daily_units: { snow_depth_max: 'm' }, daily: { time, wind_speed_10m_max: time.map(() => 10), ...extra(time) } };
}

/** An archive that answers by hour or by day, as it is asked. */
function archive(hourly: Body, daily: Body) {
  return {
    getHistoricalWeather: vi.fn(async (...asked: unknown[]) => (asked[4] === true ? hourly : daily)),
    getWeatherDescription: () => 'Clear sky',
  };
}

interface Services {
  noaa?: unknown;
  openMeteo?: unknown;
  store?: unknown;
}

/** Spaces normalised: ICU can put U+202F before AM and PM (G75). */
async function ask(args: Body, { noaa = {}, openMeteo = {}, store = {} }: Services): Promise<string> {
  const result = await handleGetHistoricalWeather(args, noaa as never, openMeteo as never, store as never, {} as never);
  return textOf(result).replace(/[\u202F\u00A0]/g, ' ');
}

const headings = (text: string): string[] => text.split('\n').filter(line => line.startsWith('## '));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-04-05T12:00:00Z') });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('hourly rows for up to 31 dates, both included', () => {
  it.each([
    ['31 dates to the end of a year', '2025-12-01', '2025-12-31', true],
    ['32 dates into the next year', '2025-12-01', '2026-01-01', false],
    ['31 dates across a leap day', '2024-02-01', '2024-03-02', true],
    ['32 dates across a leap day', '2024-02-01', '2024-03-03', false],
    ['one date', '2025-01-05', '2025-01-05', true],
  ])('%s', async (_name, start_date, end_date, hourly) => {
    const openMeteo = archive(hourlyBody(start_date, 1), dailyBody(start_date, 1));
    await ask({ ...LONDON, start_date, end_date }, { openMeteo });
    expect(openMeteo.getHistoricalWeather.mock.calls.map(call => call.slice(2, 5))).toEqual([[start_date, end_date, hourly]]);
  });

  it('32 dates give a summary for each day, whatever `limit` is', async () => {
    const openMeteo = archive(hourlyBody('2025-12-01', 32), dailyBody('2025-12-01', 32));
    const text = await ask({ ...LONDON, start_date: '2025-12-01', end_date: '2026-01-01', limit: 10 }, { openMeteo });
    expect(text.split('\n')[0]).toBe('# Historical Weather Data (Daily Summaries)');
    expect(headings(text)).toHaveLength(32);
    expect(headings(text).at(-1)).toBe('## Jan 1, 2026');
  });
});
