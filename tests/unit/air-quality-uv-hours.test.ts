/**
 * The `- **UV 3 or higher:**` line under each air-quality forecast day.
 * The OpenMeteoService is stubbed; coordinates skip the location store.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetAirQuality } from '../../src/handlers/airQualityHandler.js';
import type { OpenMeteoAirQualityResponse } from '../../src/types/openmeteo.js';

const getAirQualityMock = vi.fn();
const openMeteoService = { getAirQuality: getAirQualityMock } as never;
const locationStore = {} as never;
const geocodingService = {} as never;
const COORDS = { latitude: -33.87, longitude: 151.21 };

const LINE = '- **UV 3 or higher:** ';
const NOT_KNOWN = `${LINE}hours not known (the UV data for this day is incomplete)`;
const FOOTNOTE =
  '*UV hours are hourly CAMS model values, rounded as in the day heading. The UV in get_forecast comes from another model and can differ. A day without a UV line has no hour at 3 or higher in the data shown.*';

type Uv = number | null;

/** One local day: `uv` by hour of day; a shorter array ends the data early, a null is a hole. */
interface Day {
  date: string;
  uv: Uv[];
  /** hours (of this day) whose AQI is null; default none */
  aqiNullFrom?: number;
  skipHours?: number[];
  aqiAllNull?: boolean;
}

function build(days: Day[], currentTime: string): OpenMeteoAirQualityResponse {
  const time: string[] = [];
  const us_aqi: (number | null)[] = [];
  const uv_index: Uv[] = [];
  for (const day of days) {
    day.uv.forEach((value, h) => {
      if (day.skipHours?.includes(h)) return;
      time.push(`${day.date}T${String(h).padStart(2, '0')}:00`);
      uv_index.push(value);
      const aqiNull = day.aqiAllNull === true || (day.aqiNullFrom !== undefined && h >= day.aqiNullFrom);
      us_aqi.push(aqiNull ? null : 50 + h);
    });
  }
  return {
    latitude: -33.87,
    longitude: 151.21,
    generationtime_ms: 0.5,
    utc_offset_seconds: 39600,
    timezone: 'Australia/Sydney',
    timezone_abbreviation: 'AEDT',
    elevation: 20,
    current_units: { time: 'iso8601', interval: 'seconds', us_aqi: '' },
    current: { time: currentTime, interval: 3600, us_aqi: 55 },
    hourly_units: { time: 'iso8601', us_aqi: '', uv_index: '' },
    hourly: { time, us_aqi, uv_index }
  } as unknown as OpenMeteoAirQualityResponse;
}

/** 24 hours, `strong` in [from, to] inclusive, else `low`. */
function dayUv(from: number, to: number, strong: number, low = 0): Uv[] {
  return Array.from({ length: 24 }, (_, h) => (h >= from && h <= to ? strong : low));
}

async function render(days: Day[], currentTime = '2026-12-22T00:00', args: Record<string, unknown> = {}): Promise<string> {
  getAirQualityMock.mockResolvedValue(build(days, currentTime));
  const result = await handleGetAirQuality({ ...COORDS, forecast: true, ...args }, openMeteoService, locationStore, geocodingService);
  return result.content[0].text;
}

/** The text of one day's block: from its `###` heading to the next heading or the end. */
function dayBlock(text: string, label: string): string {
  const match = new RegExp(`### ${label}[^\\n]*\\n[\\s\\S]*?(?=\\n### |$)`).exec(text);
  if (!match) throw new Error(`no block for ${label}`);
  return match[0];
}

/** Build a day with explicit values for the hours that vary. */
function withHours(base: Uv[], over: Record<number, Uv>): Uv[] {
  const copy = [...base];
  for (const [h, v] of Object.entries(over)) copy[Number(h)] = v;
  return copy;
}

describe('get_air_quality UV hours line', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // The forecast starts at the running hour. This is 23:00 in Sydney on the day before the fixtures.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-21T12:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('prints one run directly after the heading and before the first period line', async () => {
    const uv = withHours(dayUv(9, 17, 8), { 12: 12.9, 10: 5.5 });
    const text = await render([{ date: '2026-12-22', uv }]);
    const block = dayBlock(text, 'Tuesday, Dec 22');
    const lines = block.split('\n');
    expect(lines[0]).toBe('### Tuesday, Dec 22 — peak US AQI 73 (Moderate) · UV 13 (Extreme)');
    expect(lines[1]).toBe('');
    expect(lines[2]).toBe('- **UV 3 or higher:** 9 AM through 5 PM');
    expect(lines[3]).toMatch(/^- \*\*12 AM – 5 AM:\*\*/);
  });

  it('follows the 24-hour clock', async () => {
    getAirQualityMock.mockResolvedValue(build([{ date: '2026-12-22', uv: withHours(dayUv(9, 14, 8), { 17: 4.2 }) }], '2026-12-22T00:00'));
    const N = undefined;
    const result = await handleGetAirQuality(
      { ...COORDS, forecast: true }, openMeteoService, locationStore, geocodingService, N, N, N, N, N, '24h'
    );
    expect(dayBlock(result.content[0].text, 'Tuesday, Dec 22')).toContain('\n- **UV 3 or higher:** 09:00 through 14:00, and 17:00\n');
  });

  it('prints a one-hour run as the hour alone', async () => {
    const text = await render([{ date: '2026-12-22', uv: dayUv(17, 17, 4.2) }]);
    expect(dayBlock(text, 'Tuesday, Dec 22')).toContain('\n- **UV 3 or higher:** 5 PM\n');
  });

  it('joins two runs split by an hour that rounds below 3', async () => {
    const uv = withHours(dayUv(10, 15, 6), { 16: 2.4, 17: 3.6, 15: 3.1 });
    const text = await render([{ date: '2026-12-22', uv }]);
    expect(dayBlock(text, 'Tuesday, Dec 22')).toContain('\n- **UV 3 or higher:** 10 AM through 3 PM, and 5 PM\n');
  });

  it('joins three runs as A, B, and C', async () => {
    const uv = withHours(dayUv(0, 0, 0), { 8: 3, 9: 4, 10: 1, 12: 5, 13: 1, 15: 3.4, 16: 3.4, 17: 0.5 });
    const text = await render([{ date: '2026-12-22', uv }]);
    expect(dayBlock(text, 'Tuesday, Dec 22')).toContain(
      '\n- **UV 3 or higher:** 8 AM through 9 AM, 12 PM, and 3 PM through 4 PM\n'
    );
  });

  it('keeps one run through an hour whose raw value is below 3 but displays 3', async () => {
    const uv = withHours(dayUv(9, 17, 8), { 13: 2.6 });
    const text = await render([{ date: '2026-12-22', uv }]);
    expect(dayBlock(text, 'Tuesday, Dec 22')).toContain(`\n${LINE}9 AM through 5 PM\n`);
  });

  it('reads each day on its own line when two days have different hours', async () => {
    const text = await render([
      { date: '2026-12-22', uv: dayUv(9, 17, 7) },
      { date: '2026-12-23', uv: dayUv(11, 14, 5) }
    ]);
    expect(dayBlock(text, 'Tuesday, Dec 22')).toContain(`\n${LINE}9 AM through 5 PM\n`);
    expect(dayBlock(text, 'Tuesday, Dec 22')).not.toContain('11 AM through 2 PM');
    expect(dayBlock(text, 'Wednesday, Dec 23')).toContain(`\n${LINE}11 AM through 2 PM\n`);
    expect(dayBlock(text, 'Wednesday, Dec 23')).not.toContain('9 AM through 5 PM');
  });

  it('counts 2.5 as strong (UV 3 in the heading) and 2.49 as not', async () => {
    const strong = await render([{ date: '2026-12-22', uv: dayUv(12, 12, 2.5) }]);
    const block = dayBlock(strong, 'Tuesday, Dec 22');
    expect(block).toContain('· UV 3 (Moderate)');
    expect(block).toContain(`\n${LINE}12 PM\n`);

    const weak = await render([{ date: '2026-12-22', uv: dayUv(12, 12, 2.49) }]);
    const weakBlock = dayBlock(weak, 'Tuesday, Dec 22');
    expect(weakBlock).toContain('· UV 2 (Low)');
    expect(weakBlock).not.toContain('**UV 3 or higher:**');
    expect(weak).not.toContain(FOOTNOTE);
  });

  it('starts the first day at the current hour, mid-run', async () => {
    const text = await render([{ date: '2026-12-22', uv: dayUv(9, 17, 8) }], '2026-12-22T14:00');
    expect(dayBlock(text, 'Tuesday, Dec 22')).toContain(`\n${LINE}2 PM through 5 PM\n`);
  });

  it('says hours not known when the data is cut in full sun', async () => {
    const text = await render([{ date: '2026-12-22', uv: dayUv(9, 11, 9).slice(0, 12) }]);
    const block = dayBlock(text, 'Tuesday, Dec 22');
    expect(block).toContain(`\n${NOT_KNOWN}\n`);
    expect(block).not.toContain('9 AM through');
  });

  it('gives the range when the trailing nulls follow an exact 0', async () => {
    const uv = [...dayUv(9, 15, 7).slice(0, 17), ...Array<Uv>(7).fill(null)];
    expect(uv).toHaveLength(24);
    expect(uv[16]).toBe(0);
    const text = await render([{ date: '2026-12-22', uv }]);
    expect(dayBlock(text, 'Tuesday, Dec 22')).toContain(`\n${LINE}9 AM through 3 PM\n`);
  });

  it('says hours not known when the trailing nulls follow 0.05', async () => {
    const uv = [...dayUv(9, 15, 7).slice(0, 16), 0.05, ...Array<Uv>(7).fill(null)];
    expect(uv).toHaveLength(24);
    const text = await render([{ date: '2026-12-22', uv }]);
    expect(dayBlock(text, 'Tuesday, Dec 22')).toContain(`\n${NOT_KNOWN}\n`);
  });

  it('says hours not known for a hole in the middle, and for a hole at the first shown hour', async () => {
    const middle = await render([{ date: '2026-12-22', uv: withHours(dayUv(9, 17, 8), { 13: null }) }]);
    expect(dayBlock(middle, 'Tuesday, Dec 22')).toContain(`\n${NOT_KNOWN}\n`);

    const first = await render(
      [{ date: '2026-12-22', uv: withHours(dayUv(9, 17, 8), { 14: null }) }],
      '2026-12-22T14:00'
    );
    expect(dayBlock(first, 'Tuesday, Dec 22')).toContain(`\n${NOT_KNOWN}\n`);
  });

  it('says hours not known when UV resumes after a hole that follows an exact 0', async () => {
    const uv = withHours(dayUv(9, 17, 8), { 7: null });
    expect(uv[6]).toBe(0);
    const text = await render([{ date: '2026-12-22', uv }]);
    expect(dayBlock(text, 'Tuesday, Dec 22')).toContain(`\n${NOT_KNOWN}\n`);
    expect(text).toContain(FOOTNOTE);
  });

  it('survives a null last time entry past the AQI trim', async () => {
    const response = build([{ date: '2026-12-22', uv: withHours(dayUv(9, 17, 2), { 23: null }), aqiNullFrom: 23 }], '2026-12-22T00:00');
    (response.hourly as unknown as { time: (string | null)[] }).time[23] = null;
    getAirQualityMock.mockResolvedValue(response);
    const result = await handleGetAirQuality({ ...COORDS, forecast: true }, openMeteoService, locationStore, geocodingService);
    const block = dayBlock(result.content[0].text, 'Tuesday, Dec 22');
    expect(block).toContain('· UV not known (data incomplete)\n');
    expect(block).not.toContain('**UV 3 or higher:**');
  });

  it('prints no line for the same hole when the peak displays 2', async () => {
    const text = await render([{ date: '2026-12-22', uv: withHours(dayUv(9, 17, 2.4), { 13: null }) }]);
    const block = dayBlock(text, 'Tuesday, Dec 22');
    expect(block).toContain('· UV not known (data incomplete)\n');
    expect(block).not.toContain('**UV 3 or higher:**');
    expect(text).not.toContain(FOOTNOTE);
  });

  it('counts hours the AQI trim dropped as missing', async () => {
    const text = await render([{ date: '2026-12-22', uv: dayUv(9, 20, 8), aqiNullFrom: 15 }]);
    const block = dayBlock(text, 'Tuesday, Dec 22');
    expect(block).toContain(`\n${NOT_KNOWN}\n`);
    expect(block).not.toContain('9 AM through');
    expect(text).toContain('no data for the final 9 requested hour(s)');
  });

  it('says hours not known when the time array ends before hour 23 in full sun', async () => {
    const text = await render([{ date: '2026-12-22', uv: dayUv(9, 19, 8).slice(0, 20) }]);
    expect(dayBlock(text, 'Tuesday, Dec 22')).toContain(`\n${NOT_KNOWN}\n`);
  });

  it('says hours not known when a row is missing, even at night; a real 23-hour day has all its rows', async () => {
    const text = await render([{ date: '2026-12-22', uv: withHours(dayUv(9, 17, 8), { 23: 0.4 }), skipHours: [2] }]);
    const block = dayBlock(text, 'Tuesday, Dec 22');
    expect(block).toContain(`\n${NOT_KNOWN}\n`);
    expect(block).toContain('**12 AM – 5 AM:** US AQI 50-55 (Moderate) or higher');
  });

  it('says hours not known when an hour comes twice; the source gives a real 25-hour day in one offset', async () => {
    const uv = withHours(dayUv(9, 17, 8), { 23: 0.4 });
    const base = build([{ date: '2026-12-22', uv }], '2026-12-22T00:00');
    const hourly = base.hourly as unknown as { time: string[]; us_aqi: number[]; uv_index: number[] };
    hourly.time.splice(2, 0, '2026-12-22T01:00');
    hourly.us_aqi.splice(2, 0, 51);
    hourly.uv_index.splice(2, 0, 0);
    getAirQualityMock.mockResolvedValue(base);
    const result = await handleGetAirQuality({ ...COORDS, forecast: true }, openMeteoService, locationStore, geocodingService);
    expect(dayBlock(result.content[0].text, 'Tuesday, Dec 22')).toContain(`\n${NOT_KNOWN}\n`);
  });

  it('prints no line for a day whose AQI is all null, however strong the UV', async () => {
    const text = await render([
      { date: '2026-12-22', uv: dayUv(9, 17, 8), aqiAllNull: true },
      { date: '2026-12-23', uv: dayUv(9, 17, 8) }
    ]);
    expect(dayBlock(text, 'Wednesday, Dec 23')).toContain(`\n${LINE}9 AM through 5 PM\n`);
    const block = dayBlock(text, 'Tuesday, Dec 22');
    expect(block).toContain('*No AQI data available for this day*');
    expect(block).not.toContain('**UV 3 or higher:**');
  });

  describe('in a place with a part-hour offset', () => {
    // The source moves the hourly rows by whole hours, and the server puts them on the clock of the place.
    const at = async (offset: number, zone: string, timeFormat?: '12h' | '24h', handle = handleGetAirQuality): Promise<string> => {
      const uv = dayUv(9, 12, 8);
      uv[15] = 5;
      getAirQualityMock.mockResolvedValue({ ...build([{ date: '2026-12-22', uv }], '2026-12-22T00:00'), utc_offset_seconds: offset, timezone: zone });
      const N = undefined;
      return (await handle({ ...COORDS, forecast: true }, openMeteoService, locationStore, geocodingService, N, N, N, N, N, timeFormat)).content[0].text;
    };
    afterEach(() => {
      vi.unstubAllEnvs();
      vi.resetModules();
    });

    it.each([
      ['+05:45', 20700, 'Asia/Kathmandu', '09:45 through 12:45, and 15:45', ['00:45 – 05:45', '06:45 – 11:45', '12:45 – 17:45', '18:45 – 23:45'], '9 AM through 12 PM, and 3 PM', '6 AM – 11 AM'],
      // Cut toward zero, -03:30 is -3 in the rows: each stands 30 minutes late, and the first falls on the day before.
      ['-03:30', -12600, 'America/St_Johns', '08:30 through 11:30, and 14:30', ['00:30 – 05:30', '06:30 – 11:30', '12:30 – 17:30', '18:30 – 22:30'], '8 AM through 11 AM, and 2 PM', '6 AM – 11 AM']
    ])('prints the minutes of the stamps on the 24-hour clock (%s)', async (_label, offset, zone, uv24, periods, uv12, period12) => {
      const text = await at(offset, zone, '24h');
      expect(text).toContain(`${LINE}${uv24}\n`);
      for (const period of periods) expect(text).toContain(`- **${period}:**`);
      const twelve = await at(offset, zone, '12h');
      expect(twelve).toContain(`${LINE}${uv12}\n`);
      expect(twelve).toContain(`- **${period12}:**`);
    });

    it('does so when the server setting asks for it', async () => {
      vi.stubEnv('WEATHER_TIME_FORMAT', '24h');
      vi.resetModules();
      const { handleGetAirQuality: handle } = await import('../../src/handlers/airQualityHandler.js');
      expect(await at(20700, 'Asia/Kathmandu', undefined, handle)).toContain(`${LINE}09:45 through 12:45, and 15:45\n`);
    });
  });

  describe('footnote', () => {
    it('appears once, after the coverage note, as its own paragraph, with two qualifying days', async () => {
      const text = await render([
        { date: '2026-12-22', uv: dayUv(9, 17, 8) },
        { date: '2026-12-23', uv: dayUv(10, 16, 6) }
      ]);
      expect(text.split(FOOTNOTE).length - 1).toBe(1);
      expect(text).toMatch(/Each period's category reflects its peak AQI\.\*\n\n\*UV hours are hourly CAMS model values, rounded as in the day heading\. The UV in get_forecast comes from another model and can differ\. A day without a UV line has no hour at 3 or higher in the data shown\.\*\n$/);
    });

    it('follows the no-data-for-final-hours note', async () => {
      const text = await render([{ date: '2026-12-22', uv: dayUv(9, 20, 8), aqiNullFrom: 15 }]);
      expect(text).toMatch(/requested hour\(s\)\.\*\n\n\*UV hours are hourly/);
    });

    it('appears when the only line is "hours not known"', async () => {
      const text = await render([{ date: '2026-12-22', uv: dayUv(9, 11, 9).slice(0, 12) }]);
      expect(text).toContain(NOT_KNOWN);
      expect(text).toContain(FOOTNOTE);
    });

    it('is absent when no line is printed', async () => {
      const text = await render([{ date: '2026-12-22', uv: dayUv(9, 17, 1.2) }]);
      expect(text).not.toContain('**UV 3 or higher:**');
      expect(text).not.toContain('UV hours are hourly');
    });
  });

  it('renders neither line nor footnote without forecast', async () => {
    const text = await render([{ date: '2026-12-22', uv: dayUv(9, 17, 8) }], '2026-12-22T00:00', { forecast: false });
    expect(text).not.toContain('**UV 3 or higher:**');
    expect(text).not.toContain('UV hours are hourly');
  });
});
