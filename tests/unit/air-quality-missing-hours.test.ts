/**
 * A 6-hour period of the air quality forecast says when hours are missing. One known hour of six
 * read like a complete period, and a period with none was left out without a word.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetAirQuality } from '../../src/handlers/airQualityHandler.js';

/** The day's lines: the periods and the coverage line. `aqi` by hour from midnight. */
async function lines(aqi: Array<number | null>): Promise<string[]> {
  const time = aqi.map((_, i) => `2026-12-${22 + Math.floor(i / 24)}T${String(i % 24).padStart(2, '0')}:00`);
  const service = {
    getAirQuality: vi.fn().mockResolvedValue({
      latitude: 43.8195,
      longitude: -84.7686,
      generationtime_ms: 0.5,
      utc_offset_seconds: -18000,
      timezone: 'America/Detroit',
      timezone_abbreviation: 'EST',
      elevation: 258,
      current: { time: '2026-12-22T00:00', interval: 3600, us_aqi: 40 },
      hourly: { time, us_aqi: aqi }
    })
  };
  const result = await handleGetAirQuality(
    { latitude: 43.8195, longitude: -84.7686, forecast: true },
    service as never,
    {} as never,
    {} as never
  );
  return result.content[0].text.split('\n').filter(line => /^- \*\*\d|^\*Forecast covers|^\*The air quality model/.test(line));
}

const day = (over: Record<number, number | null> = {}, hours = 24): Array<number | null> =>
  Array.from({ length: hours }, (_, h) => (h in over ? over[h] : 40));
const none = (from: number, to: number): Record<number, null> =>
  Object.fromEntries(Array.from({ length: to - from + 1 }, (_, i) => [from + i, null]));
const covers = (hours: number, days = 1): string =>
  `*Forecast covers ${hours} hours across ${days} day(s). Each period's category reflects its peak AQI.*`;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-22T05:00:00Z'));
});
afterEach(() => vi.useRealTimers());

describe('get_air_quality: missing hours in a forecast period', () => {
  it('names an empty period, counts the gap of a part-known one, and counts only known hours', async () => {
    expect(await lines(day({ ...none(6, 11), ...none(13, 17) }))).toEqual([
      '- **12 AM – 5 AM:** US AQI 40 (Good)',
      '- **6 AM – 11 AM:** not known (hours missing)',
      '- **12 PM – 5 PM:** US AQI 40 (Good); 5 of 6 hours missing',
      '- **6 PM – 11 PM:** US AQI 40 (Good)',
      covers(13)
    ]);
  });

  it('keeps a high value beside missing hours', async () => {
    expect((await lines(day({ 14: 320, 15: null })))[2]).toBe(
      '- **12 PM – 5 PM:** US AQI 40-320 (Hazardous); 1 of 6 hours missing'
    );
  });

  it('a complete day is as before', async () => {
    expect(await lines(day())).toEqual([
      '- **12 AM – 5 AM:** US AQI 40 (Good)',
      '- **6 AM – 11 AM:** US AQI 40 (Good)',
      '- **12 PM – 5 PM:** US AQI 40 (Good)',
      '- **6 PM – 11 PM:** US AQI 40 (Good)',
      covers(24)
    ]);
  });

  it('hours after the last known one are not counted as a gap: the closing note has them', async () => {
    expect(await lines(day(none(27, 47), 48))).toEqual([
      ...(await lines(day())).slice(0, 4),
      '- **12 AM – 2 AM:** US AQI 40 (Good)',
      covers(27, 2),
      '*The air quality model provided no data for the final 21 requested hour(s).*'
    ]);
  });
});
