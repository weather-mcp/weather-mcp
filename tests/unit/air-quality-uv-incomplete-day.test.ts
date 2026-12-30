/**
 * The UV clause of an air-quality forecast day whose data does not hold the whole day's sun.
 * The series often ends in the night of the last day, and that day read `UV 0 (Low)`.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetAirQuality } from '../../src/handlers/airQualityHandler.js';

type Sample = number | null;

/** 24 hours: `noon` at 12, less beside it, 0 at night. */
const sun = (noon: number): Sample[] =>
  Array.from({ length: 24 }, (_, h) => (h < 6 || h > 18 ? 0 : Number((noon * (1 - Math.abs(h - 12) / 7)).toFixed(2))));

/** The heading of the second day, which has these UV values; `aqiHours` cuts its AQI. */
async function heading(uv: Sample[], aqiHours = 24, start = '2026-12-22T00:00'): Promise<string> {
  const days: Array<[string, Sample[], number]> = [
    ['2026-12-22', sun(12), 24],
    ['2026-12-23', uv, aqiHours]
  ];
  const hourly = { time: [] as string[], us_aqi: [] as Sample[], uv_index: [] as Sample[] };
  for (const [date, values, known] of days) {
    values.forEach((value, h) => {
      hourly.time.push(`${date}T${String(h).padStart(2, '0')}:00`);
      hourly.us_aqi.push(h < known ? 40 : null);
      hourly.uv_index.push(value);
    });
  }
  const service = {
    getAirQuality: vi.fn().mockResolvedValue({
      latitude: -33.87,
      longitude: 151.21,
      generationtime_ms: 0.5,
      utc_offset_seconds: 39600,
      timezone: 'Australia/Sydney',
      timezone_abbreviation: 'AEDT',
      elevation: 20,
      current: { time: start, interval: 3600, us_aqi: 40 },
      hourly
    })
  };
  const result = await handleGetAirQuality(
    { latitude: -33.87, longitude: 151.21, forecast: true },
    service as never,
    {} as never,
    {} as never
  );
  return /### Wednesday, Dec 23 — (.*)\n/.exec(result.content[0].text)?.[1] ?? 'no such day';
}

const NOT_KNOWN = 'peak US AQI 40 (Good) · UV not known (data incomplete)';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-21T12:00:00Z'));
});
afterEach(() => vi.useRealTimers());

describe('get_air_quality: the UV of a day with missing hours', () => {
  it.each([1, 6, 7])('is not known when the data ends after %i hours, before the sun is strong', async hours => {
    expect(await heading(sun(12).slice(0, hours))).toBe(NOT_KNOWN);
  });

  it('is not known when only the AQI ends before sunrise', async () => {
    expect(await heading(sun(12), 6)).toBe(NOT_KNOWN);
  });

  it('is not known when a low peak has a hole in the day', async () => {
    const uv = sun(2);
    uv[12] = null;
    expect(await heading(uv)).toBe(NOT_KNOWN);
  });

  it('is not known when the values go on after a hole that follows a 0', async () => {
    const uv: Sample[] = [...Array<Sample>(14).fill(0), null, ...Array<Sample>(9).fill(2)];
    expect(await heading(uv)).toBe(NOT_KNOWN);
  });

  it('keeps a strong known peak and says that it can be higher', async () => {
    expect(await heading(sun(12).slice(0, 11))).toBe(
      'peak US AQI 40 (Good) · UV 9 (Very High) or higher (data incomplete)'
    );
  });

  it('keeps a peak of 3, and not one of 2', async () => {
    const at = (value: number): Sample[] => [...Array<Sample>(8).fill(0), value];
    expect(await heading(at(2.5))).toContain('· UV 3 (Moderate) or higher (data incomplete)');
    expect(await heading(at(2.49))).toBe(NOT_KNOWN);
  });

  it.each([
    ['the whole day', sun(2)],
    ['the day to its first 0 after sunset', sun(2).slice(0, 20)],
    ['a dark day to noon', Array<Sample>(13).fill(0)]
  ])('stays a number with %s', async (_name, uv) => {
    expect(await heading(uv)).toMatch(/ · UV [02] \(Low\)$/);
  });

  it('stays a strong number with the day to its first 0 after sunset', async () => {
    expect(await heading(sun(12).slice(0, 20))).toBe('peak US AQI 40 (Good) · UV 12 (Extreme)');
  });

  it('a dark morning to 11 AM is not enough', async () => {
    expect(await heading(Array<Sample>(12).fill(0))).toBe(NOT_KNOWN);
  });

  it('has no UV clause when the day has no UV value at all, as before', async () => {
    expect(await heading(Array<Sample>(24).fill(null))).toBe('peak US AQI 40 (Good)');
  });
});
