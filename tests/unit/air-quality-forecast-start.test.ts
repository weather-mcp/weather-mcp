/**
 * The first hour of the get_air_quality forecast: the running local hour, never the hour of an old
 * reading. The service is stubbed and only `Date` is faked. Zones have fixed rules, apart from the
 * clock-change rows.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetAirQuality } from '../../src/handlers/airQualityHandler.js';

const getAirQuality = vi.fn();
const REGINA = 'America/Regina'; // UTC-6 all year
const SASK = { latitude: 50.45, longitude: -104.6 };
/** After every series here: the clock's hour is not in the series, so the reading's hour rules. */
const PAST_THE_SERIES = '2025-03-01T00:00:00Z';

interface Series {
  time: (string | null)[];
  us_aqi: (number | null)[];
  european_aqi?: (number | null)[];
  uv_index?: (number | null)[];
}

const hoursOf = (date: string): string[] =>
  Array.from({ length: 24 }, (_, h) => `${date}T${String(h).padStart(2, '0')}:00`);

/** Two days of AQI 50, then the given hours of the first day. */
function series(over: Record<number, number> = {}, uv?: Record<number, number>): Series {
  const time = [...hoursOf('2025-01-10'), ...hoursOf('2025-01-11')];
  return {
    time,
    us_aqi: time.map((_, i) => over[i] ?? 50),
    ...(uv ? { uv_index: time.map((_, i) => uv[i] ?? 0) } : {})
  };
}

async function render(
  hourly: Series,
  reading: string,
  clock: string,
  { timezone = REGINA as unknown, coords = SASK, current = {}, extra = {}, pollen = undefined as unknown } = {}
): Promise<string> {
  vi.setSystemTime(new Date(clock));
  getAirQuality.mockResolvedValue({
    ...coords,
    timezone,
    elevation: 20,
    current: { time: reading, interval: 3600, us_aqi: 55, european_aqi: 40, ...current },
    hourly,
    ...extra
  });
  const result = await handleGetAirQuality(
    { ...coords, forecast: true },
    { getAirQuality } as never,
    {} as never,
    {} as never,
    pollen as never
  );
  return result.content[0].text;
}

/** The lines of one day, from its heading to the next blank-line heading. */
function day(text: string, label: string): string[] {
  const from = text.indexOf(`### ${label}`);
  if (from === -1) throw new Error(`no day ${label}`);
  const next = text.indexOf('\n### ', from + 1);
  return text.slice(from, next === -1 ? undefined : next).split('\n');
}
const firstPeriod = (text: string): string => /^- \*\*\d.*$/m.exec(text)?.[0] ?? '';
const hours = (text: string): number => Number(/Forecast covers (\d+) hours/.exec(text)?.[1]);

describe('the first hour of the air-quality forecast', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ['Date'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('is the running hour: ended hours give no period, no peak and no hour of strong sun', async () => {
    const data = series({ 12: 160, 13: 150, 15: 90 }, { 10: 4, 11: 6, 12: 9, 13: 8, 14: 5, 15: 4, 16: 3 });
    const text = await render(data, '2025-01-10T12:00', '2025-01-10T20:05:00Z');
    const lines = day(text, 'Friday, Jan 10');
    // The European scale rules in Canada; this body has only US hourly values, so the forecast says so.
    expect(lines[0]).toBe('### Friday, Jan 10 — peak US AQI 90 (Moderate) · UV 5 (Moderate)');
    expect(lines.find((l) => l.includes('UV 3 or higher'))).toBe('- **UV 3 or higher:** 2 PM through 4 PM');
    expect(firstPeriod(text)).toBe('- **2 PM – 5 PM:** US AQI 50-90 (Moderate)');
    expect(hours(text)).toBe(34);
    // The reading keeps its own time.
    expect(text.replace(/[\u202F\u00A0]/g, ' ')).toContain('**Modelled Values For:** Jan 10, 2025, 12:00 PM\n');
  });

  it('is the reading hour when the clock is in it, behind it or past the series', async () => {
    const data = series({ 12: 160 });
    const today = await render(data, '2025-01-10T12:00', PAST_THE_SERIES);
    expect(firstPeriod(today)).toBe('- **12 PM – 5 PM:** US AQI 50-160 (Unhealthy)');
    expect(hours(today)).toBe(36);
    expect(await render(data, '2025-01-10T12:00', '2025-01-10T18:59:00Z')).toBe(today);
    expect(await render(data, '2025-01-10T12:00', '2025-01-10T17:10:00Z')).toBe(today);
  });

  it('is the hour of the clock also when the zone name cannot be read', async () => {
    const data = series({ 12: 160 });
    const named = await render(data, '2025-01-10T12:00', '2025-01-11T14:00:00Z');
    expect(hours(named)).toBe(16);
    for (const timezone of ['Not/AZone', 'local', null]) {
      const text = await render(data, '2025-01-10T12:00', '2025-01-11T14:00:00Z', { timezone });
      expect(text.slice(text.indexOf('### '))).toBe(named.slice(named.indexOf('### ')));
    }
  });

  it('is the next hour that came when the series does not hold the hour of the clock', async () => {
    const data = series();
    for (const values of Object.values(data) as unknown[][]) values.splice(14, 1);
    const text = await render(data, '2025-01-10T12:00', '2025-01-10T20:05:00Z');
    expect(firstPeriod(text)).toBe('- **3 PM – 5 PM:** US AQI 50 (Good) or higher');
    expect(hours(text)).toBe(33);
  });

  it('is not moved by a slow clock when the series ends before the reading', async () => {
    for (const last of [70, null]) {
      const time = hoursOf('2025-01-10').slice(0, 13);
      const data = { time, us_aqi: time.map((_, i) => (i === 12 ? last : 50)) };
      const today = await render(data, '2025-01-10T13:00', PAST_THE_SERIES);
      expect(await render(data, '2025-01-10T13:00', '2025-01-10T18:05:00Z')).toBe(today);
    }
  });

  it('is read after the last wait of the call', async () => {
    const pollen = {
      isKeyAvailable: () => true,
      getCurrentPollen: () => {
        vi.setSystemTime(new Date('2025-01-10T20:00:01Z'));
        return Promise.reject(new Error('no pollen'));
      }
    };
    const text = await render(series({ 13: 150, 15: 90 }), '2025-01-10T13:00', '2025-01-10T19:59:59Z', { pollen });
    expect(firstPeriod(text)).toBe('- **2 PM – 5 PM:** US AQI 50-90 (Moderate)');
    expect(text.replace(/[\u202F\u00A0]/g, ' ')).toContain('**Modelled Values For:** Jan 10, 2025, 1:00 PM\n');
  });

  it('passes over an entry that is not a string', async () => {
    const data = series();
    data.time.push(null);
    data.us_aqi.push(null);
    expect(hours(await render(data, '2025-01-10T12:00', PAST_THE_SERIES))).toBe(36);
  });

  it('leaves the last hour of a day as one period', async () => {
    const text = await render(series(), '2025-01-10T22:00', '2025-01-11T05:30:00Z');
    expect(day(text, 'Friday, Jan 10').filter((l) => l.startsWith('- **'))).toEqual([
      '- **11 PM – 11 PM:** US AQI 50 (Good)'
    ]);
  });

  it('reads the zone of the answer, half-hour offsets and another UTC date included', async () => {
    // 14:40 in Kolkata; the reading is stamped at the half hour.
    const kolkata = await render(series(), '2025-01-10T13:30', '2025-01-10T09:10:00Z', { timezone: 'Asia/Kolkata' });
    expect(firstPeriod(kolkata)).toContain('2 PM – 5 PM');
    // 20:05 in Regina, when the UTC date is already the 11th.
    const regina = await render(series(), '2025-01-10T19:00', '2025-01-11T02:05:00Z');
    expect(firstPeriod(regina)).toContain('8 PM – 11 PM');
  });

  it('never moves back in the hour that repeats when the clocks change', async () => {
    const once = hoursOf('2025-11-02');
    const twice = [...once.slice(0, 2), once[1], ...once.slice(2)];
    const clock = '2025-11-02T06:30:00Z'; // the second 01:30 in New York
    const ny = { timezone: 'America/New_York' };
    for (const [time, fromOne] of [[once, 23], [twice, 24]] as const) {
      const data = { time: [...time], us_aqi: time.map(() => 50) };
      expect(hours(await render(data, '2025-11-02T01:00', clock, ny))).toBe(fromOne);
      expect(hours(await render(data, '2025-11-02T02:00', clock, ny))).toBe(22);
    }
  });

  it('chooses the scale from the hours that are left', async () => {
    const data: Series = { ...series(), european_aqi: series().time.map((_, i) => (i < 14 ? 30 : null)) };
    const text = await render(data, '2025-01-10T12:00', '2025-01-10T20:05:00Z');
    expect(text).toContain('The European AQI forecast was not available for this point; the forecast is on the US AQI.');
    expect(firstPeriod(text)).toBe('- **2 PM – 5 PM:** US AQI 50 (Good)');
  });

  it('says there is no data when only ended hours had some', async () => {
    const data = series();
    data.us_aqi = data.us_aqi.map((v, i) => (i < 14 ? v : null));
    const text = await render(data, '2025-01-10T12:00', '2025-01-10T20:05:00Z');
    expect(text).toContain('*No AQI forecast data available for this location.*');
  });

  it('starts today after midnight, below the shipped line about the ended day', async () => {
    const time = hoursOf('2025-01-11');
    const text = await render({ time, us_aqi: time.map(() => 50) }, '2025-01-10T23:00', '2025-01-11T06:05:00Z', {
      extra: { pastDaysDropped: 1 }
    });
    expect(text).toContain('*This forecast was loaded before midnight local time, so it covers 1 of the 2 days requested.*');
    expect(firstPeriod(text)).toBe('- **12 AM – 5 AM:** US AQI 50 (Good)');
    expect(hours(text)).toBe(24);
  });
});
