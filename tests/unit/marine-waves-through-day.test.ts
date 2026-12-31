/**
 * The waves through the day in the get_marine_conditions forecast: which days get the list,
 * where it stands, and the one caveat after the last list. The ranges themselves are tested in
 * waves-through-day.test.ts. Expected text is written as literals, except the day heading,
 * which Luxon builds here as in the handler, in US English on every computer.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { DateTime } from 'luxon';
import { handleGetMarineConditions } from '../../src/handlers/marineConditionsHandler.js';
import type { OpenMeteoMarineResponse } from '../../src/types/openmeteo.js';
import type { GridpointResponse } from '../../src/types/noaa.js';

const getMarineMock = vi.fn();
const getStationsMock = vi.fn();
const getGridpointDataMock = vi.fn();
const noaaService = {
  getStations: getStationsMock,
  getGridpointDataByCoordinates: getGridpointDataMock
} as never;

const OCEAN = { latitude: 30.0, longitude: -60.0 };
const LAKE_MICHIGAN = { latitude: 43.0, longitude: -86.0 };
const ZONE = 'Atlantic/Bermuda';
const DATES = ['2026-07-16', '2026-07-17', '2026-07-18', '2026-07-19', '2026-07-20'];

const CAVEAT =
  '*These ranges are modelled wave height only. They leave out wind, currents, tide and weather, and single waves can be about twice the height shown. The lowest range is the lowest modelled waves, not a statement that the sea is safe.*';
const TITLE = '  \u2022 Wave height through the day:\n';

type Height = number | null;

/** Day d, block k holds d+1 metres and k tenths, and its second hour 0.1 m more: no two blocks are alike. */
const heightAt = (day: number, hour: number): number =>
  day + 1 + Math.floor(hour / 6) / 10 + (hour % 6 === 1 ? 0.1 : 0);

/** The lists of the first four days of that sea. */
const LISTS = [
  TITLE +
    '   - 12 AM \u2013 5 AM: 1.0\u20131.1m (3.3\u20133.6ft)\n' +
    '   - 6 AM \u2013 11 AM: 1.1\u20131.2m (3.6\u20133.9ft)\n' +
    '   - 12 PM \u2013 5 PM: 1.2\u20131.3m (3.9\u20134.3ft)\n' +
    '   - 6 PM \u2013 11 PM: 1.3\u20131.4m (4.3\u20134.6ft)\n',
  TITLE +
    '   - 12 AM \u2013 5 AM: 2.0\u20132.1m (6.6\u20136.9ft)\n' +
    '   - 6 AM \u2013 11 AM: 2.1\u20132.2m (6.9\u20137.2ft)\n' +
    '   - 12 PM \u2013 5 PM: 2.2\u20132.3m (7.2\u20137.5ft)\n' +
    '   - 6 PM \u2013 11 PM: 2.3\u20132.4m (7.5\u20137.9ft)\n',
  TITLE +
    '   - 12 AM \u2013 5 AM: 3.0\u20133.1m (9.8\u201310.2ft)\n' +
    '   - 6 AM \u2013 11 AM: 3.1\u20133.2m (10.2\u201310.5ft)\n' +
    '   - 12 PM \u2013 5 PM: 3.2\u20133.3m (10.5\u201310.8ft)\n' +
    '   - 6 PM \u2013 11 PM: 3.3\u20133.4m (10.8\u201311.2ft)\n',
  TITLE +
    '   - 12 AM \u2013 5 AM: 4.0\u20134.1m (13.1\u201313.5ft)\n' +
    '   - 6 AM \u2013 11 AM: 4.1\u20134.2m (13.5\u201313.8ft)\n' +
    '   - 12 PM \u2013 5 PM: 4.2\u20134.3m (13.8\u201314.1ft)\n' +
    '   - 6 PM \u2013 11 PM: 4.3\u20134.4m (14.1\u201314.4ft)\n'
];

/** The day lines that stood before this feature. Day 2 onward has swell over 0.5 m. */
const OLD_LINES = [
  '  \u2022 Max Wave Height: 1.4m (4.6ft) (Moderate)\n  \u2022 Wave Direction: S (180\u00b0)\n  \u2022 Max Wave Period: 8.0s\n',
  '  \u2022 Max Wave Height: 2.4m (7.9ft) (Moderate)\n  \u2022 Wave Direction: S (180\u00b0)\n  \u2022 Max Wave Period: 8.0s\n  \u2022 Swell Height: 1.0m (3.3ft)\n  \u2022 Swell Direction: W (270\u00b0)\n',
  '  \u2022 Max Wave Height: 3.4m (11.2ft) (Rough)\n  \u2022 Wave Direction: S (180\u00b0)\n  \u2022 Max Wave Period: 8.0s\n  \u2022 Swell Height: 1.0m (3.3ft)\n  \u2022 Swell Direction: W (270\u00b0)\n',
  '  \u2022 Max Wave Height: 4.4m (14.4ft) (Very rough)\n  \u2022 Wave Direction: S (180\u00b0)\n  \u2022 Max Wave Period: 8.0s\n  \u2022 Swell Height: 1.0m (3.3ft)\n  \u2022 Swell Direction: W (270\u00b0)\n',
  '  \u2022 Max Wave Height: 5.4m (17.7ft) (Very rough)\n  \u2022 Wave Direction: S (180\u00b0)\n  \u2022 Max Wave Period: 8.0s\n  \u2022 Swell Height: 1.0m (3.3ft)\n  \u2022 Swell Direction: W (270\u00b0)\n'
];
const NO_DATA_DAY = '  \u2022 No marine data available for this day\n';

interface BodyOptions {
  /** Index of the first date of the daily block (the hourly block always starts at day 0). */
  firstDaily?: number;
  dailyMax?: (day: number) => Height;
  hour?: (day: number, hour: number) => Height;
  withHourly?: boolean;
  pastDaysDropped?: number;
}

function body(days: number, opts: BodyOptions = {}): OpenMeteoMarineResponse {
  const { firstDaily = 0, dailyMax = (d) => heightAt(d, 19), hour = heightAt, withHourly = true } = opts;
  const all = Array.from({ length: days }, (_, i) => i);
  const shown = all.slice(firstDaily);
  const hours = all.flatMap((d) => Array.from({ length: 24 }, (_, h) => ({ d, h })));
  return {
    latitude: 30.0,
    longitude: -60.0,
    generationtime_ms: 0.5,
    utc_offset_seconds: -10800,
    timezone: ZONE,
    timezone_abbreviation: 'ADT',
    elevation: 0,
    current_units: { time: 'iso8601', wave_height: 'm' },
    current: { time: '2026-07-16T11:00', interval: 3600, wave_height: 1.2, wave_direction: 200, wave_period: 9.0 },
    daily_units: { time: 'iso8601', wave_height_max: 'm' },
    daily: {
      time: shown.map((d) => DATES[d]),
      wave_height_max: shown.map(dailyMax),
      wave_direction_dominant: shown.map(() => 180),
      wave_period_max: shown.map(() => 8),
      swell_wave_height_max: shown.map((d) => (d === 0 ? 0.3 : 1)),
      swell_wave_direction_dominant: shown.map(() => 270)
    },
    ...(withHourly
      ? {
          hourly: {
            time: hours.map(({ d, h }) => `${DATES[d]}T${String(h).padStart(2, '0')}:00`),
            wave_height: hours.map(({ d, h }) => hour(d, h))
          }
        }
      : {}),
    ...(opts.pastDaysDropped === undefined ? {} : { pastDaysDropped: opts.pastDaysDropped })
  };
}

async function render(response: OpenMeteoMarineResponse, args: Record<string, unknown> = { forecast: true }): Promise<string> {
  getMarineMock.mockResolvedValue(response);
  const result = await handleGetMarineConditions(
    { ...OCEAN, ...args },
    noaaService,
    { getMarine: getMarineMock } as never,
    {} as never,
    {} as never
  );
  return result.content[0].text;
}

/** From the forecast heading to the footer rule. Throws when the section is absent. */
function forecastSection(text: string): string {
  const match = /## 📅 Marine Forecast\n\n[\s\S]*?(?=---\n\n### Interpreting)/.exec(text);
  if (match === null) throw new Error('no forecast section');
  return match[0];
}

/** The heading as the handler makes it: US English, whatever the language of the computer. */
function heading(day: number): string {
  const name = DateTime.fromISO(DATES[day], { zone: ZONE }).toLocaleString({ weekday: 'short', month: 'short', day: 'numeric' });
  return `**${name}:**\n`;
}

const intro = (days: number): string => `## 📅 Marine Forecast\n\n**Next ${days} ${days === 1 ? 'day' : 'days'}:**\n\n`;
const count = (text: string, part: string): number => text.split(part).length - 1;
const listsIn = (text: string): string[] =>
  text.match(/ {2}• Wave height through the day:\n(?: {3}- .*\n)+/g) ?? [];

beforeEach(() => {
  vi.clearAllMocks();
  getStationsMock.mockRejectedValue(new Error('no station coverage'));
});

describe('get_marine_conditions waves through the day', () => {
  it('prints the lists under days 1 to 3 of 5, last under each day, and the caveat after day 3', async () => {
    expect(forecastSection(await render(body(5)))).toBe(
      intro(5) +
        `${heading(0)}${OLD_LINES[0]}${LISTS[0]}\n` +
        `${heading(1)}${OLD_LINES[1]}${LISTS[1]}\n` +
        `${heading(2)}${OLD_LINES[2]}${LISTS[2]}\n` +
        `${CAVEAT}\n\n` +
        `${heading(3)}${OLD_LINES[3]}\n` +
        `${heading(4)}${OLD_LINES[4]}\n`
    );
  });

  it('only adds lines: without them the report is the one with no hourly block', async () => {
    const withLists = await render(body(5));
    const without = await render(body(5, { withHourly: false }));
    expect(listsIn(withLists)).toEqual(LISTS.slice(0, 3));
    let stripped = withLists.replace(`${CAVEAT}\n\n`, '');
    for (const list of LISTS.slice(0, 3)) stripped = stripped.replace(list, '');
    expect(stripped).toBe(without);
    expect(forecastSection(without)).toBe(intro(5) + DATES.map((_, d) => `${heading(d)}${OLD_LINES[d]}\n`).join(''));
  });

  it('names the blocks by the 24-hour clock when the server setting asks for it, and changes nothing else', async () => {
    const twelve = await render(body(5));
    vi.stubEnv('WEATHER_TIME_FORMAT', '24h');
    vi.resetModules();
    try {
      const { handleGetMarineConditions: handle } = await import('../../src/handlers/marineConditionsHandler.js');
      const text = (await handle({ ...OCEAN, forecast: true }, noaaService, { getMarine: getMarineMock } as never, {} as never, {} as never)).content[0].text;
      const names = (value: string): string[] => value.match(/^ {3}- .*?(?=: )/gm) ?? [];
      expect(names(text)).toEqual([1, 2, 3].flatMap(() => ['   - 00:00 \u2013 05:00', '   - 06:00 \u2013 11:00', '   - 12:00 \u2013 17:00', '   - 18:00 \u2013 23:00']));
      const plain = (value: string): string => forecastSection(value).replace(/^ {3}- .*?: /gm, '   - ');
      expect(plain(text)).toBe(plain(twelve));
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  describe('the caveat', () => {
    it('stands after day 1 of 1', async () => {
      expect(forecastSection(await render(body(1)))).toBe(
        `${intro(1)}${heading(0)}${OLD_LINES[0]}${LISTS[0]}\n${CAVEAT}\n\n`
      );
    });

    it('stands after day 2 when every hour of day 3 is null', async () => {
      const text = await render(body(5, { hour: (d, h) => (d === 2 ? null : heightAt(d, h)) }));
      expect(forecastSection(text)).toBe(
        intro(5) +
          `${heading(0)}${OLD_LINES[0]}${LISTS[0]}\n` +
          `${heading(1)}${OLD_LINES[1]}${LISTS[1]}\n` +
          `${CAVEAT}\n\n` +
          `${heading(2)}${OLD_LINES[2]}\n` +
          `${heading(3)}${OLD_LINES[3]}\n` +
          `${heading(4)}${OLD_LINES[4]}\n`
      );
    });

    it('stands after day 3 when only day 2 has no list', async () => {
      const section = forecastSection(await render(body(5, { hour: (d, h) => (d === 1 ? null : heightAt(d, h)) })));
      expect(listsIn(section)).toEqual([LISTS[0], LISTS[2]]);
      expect(count(section, CAVEAT)).toBe(1);
      expect(section).toContain(`${LISTS[2]}\n${CAVEAT}\n\n${heading(3)}`);
    });

    it('is absent with the lists when no hour of the first three days is known', async () => {
      const text = await render(body(5, { hour: (d, h) => (d < 3 ? null : heightAt(d, h)) }));
      expect(forecastSection(text)).toBe(intro(5) + DATES.map((_, d) => `${heading(d)}${OLD_LINES[d]}\n`).join(''));
      expect(text).not.toContain('modelled wave height only');
    });

    it('is absent with the lists when the body has no hourly block', async () => {
      const text = await render(body(5, { withHourly: false }));
      expect(forecastSection(text)).not.toContain('through the day');
      expect(text).not.toContain('modelled wave height only');
    });

    it('is absent with the lists when no daily maximum exists, although the hours do', async () => {
      const text = await render(body(5, { dailyMax: () => null }));
      expect(forecastSection(text)).toBe(
        '## 📅 Marine Forecast\n\n*No marine forecast data available for this location.*\n\n'
      );
      expect(text).not.toContain('modelled wave height only');
    });

    it('is absent with the lists when forecast is not asked for, although the body has the hours', async () => {
      const text = await render(body(5), {});
      expect(text).toContain('Current Conditions');
      expect(text).not.toContain('through the day');
      expect(text).not.toContain('modelled wave height only');
    });
  });

  it('names a block with a missing hour and keeps the other ranges and the caveat', async () => {
    const section = forecastSection(await render(body(1, { hour: (d, h) => (h === 14 ? null : heightAt(d, h)) })));
    expect(section).toBe(
      `${intro(1)}${heading(0)}${OLD_LINES[0]}` +
        TITLE +
        '   - 12 AM \u2013 5 AM: 1.0\u20131.1m (3.3\u20133.6ft)\n' +
        '   - 6 AM \u2013 11 AM: 1.1\u20131.2m (3.6\u20133.9ft)\n' +
        '   - 12 PM \u2013 5 PM: not known (hours missing)\n' +
        '   - 6 PM \u2013 11 PM: 1.3\u20131.4m (4.3\u20134.6ft)\n' +
        `\n${CAVEAT}\n\n`
    );
  });

  it('gives a day with no daily maximum its old line alone, and no list to day 4 in its place', async () => {
    const section = forecastSection(await render(body(5, { dailyMax: (d) => (d === 1 ? null : heightAt(d, 19)) })));
    expect(section).toBe(
      intro(5) +
        `${heading(0)}${OLD_LINES[0]}${LISTS[0]}\n` +
        `${heading(1)}${NO_DATA_DAY}\n` +
        `${heading(2)}${OLD_LINES[2]}${LISTS[2]}\n` +
        `${CAVEAT}\n\n` +
        `${heading(3)}${OLD_LINES[3]}\n` +
        `${heading(4)}${OLD_LINES[4]}\n`
    );
  });

  it('puts the caveat after day 2 when day 3 has no daily maximum', async () => {
    const section = forecastSection(await render(body(5, { dailyMax: (d) => (d === 2 ? null : heightAt(d, 19)) })));
    expect(section).toContain(`${LISTS[1]}\n${CAVEAT}\n\n${heading(2)}${NO_DATA_DAY}\n${heading(3)}`);
    expect(count(section, CAVEAT)).toBe(1);
  });

  it('prints a highest end equal to the Max Wave Height of the day', async () => {
    const section = forecastSection(await render(body(3)));
    const days = section.split(/(?=^\*\*[^*]+:\*\*\n {2}•)/m).slice(1);
    expect(days).toHaveLength(3);
    for (const day of days) {
      const max = /Max Wave Height: ([\d.]+)m \(([\d.]+)ft\)/.exec(day);
      const ends = [...listsIn(day)[0].matchAll(/([\d.]+)m \((?:[\d.]+\u2013)?([\d.]+)ft\)/g)];
      expect(ends).toHaveLength(4);
      expect(Math.max(...ends.map((m) => Number(m[1])))).toBe(Number(max?.[1]));
      expect(Math.max(...ends.map((m) => Number(m[2])))).toBe(Number(max?.[2]));
    }
  });

  it('gives the lists to the first three days left after a midnight, by date', async () => {
    // The hourly block still starts with the ended day, so a read by position would shift a day.
    const section = forecastSection(await render(body(5, { firstDaily: 1, pastDaysDropped: 1 })));
    const from = section.indexOf(heading(1));
    expect(from).toBeGreaterThan(0);
    expect(section.slice(from)).toBe(
      `${heading(1)}${OLD_LINES[1]}${LISTS[1]}\n` +
        `${heading(2)}${OLD_LINES[2]}${LISTS[2]}\n` +
        `${heading(3)}${OLD_LINES[3]}${LISTS[3]}\n` +
        `${CAVEAT}\n\n` +
        `${heading(4)}${OLD_LINES[4]}\n`
    );
  });

  it('carries no verdict and no sea-state word on a list line, from a flat sea to a phenomenal one', async () => {
    const heights = [0, 0.3, 1, 2, 3, 5, 7, 12, 15];
    let seen = 0;
    for (let start = 0; start < heights.length; start += 3) {
      const text = await render(
        body(3, { hour: (d) => heights[start + d], dailyMax: (d) => heights[start + d] })
      );
      const lists = listsIn(text);
      expect(lists).toHaveLength(3);
      for (const list of lists) {
        seen++;
        // Whole words: `through` holds `rough`.
        expect(list).not.toMatch(
          /\b(?:calm\w*|best|safe\w*|smooth|slight|moderate|rough|high|phenomenal|wavelets|ideal|good|excellent|danger\w*|hazard\w*|caution)\b/i
        );
      }
    }
    expect(seen).toBe(9);
  });

  it('adds nothing to the NOAA gridpoint report', async () => {
    const validTime = `${new Date(Date.now() - 3_600_000).toISOString()}/P1D`;
    getStationsMock.mockResolvedValue({ features: [] });
    getGridpointDataMock.mockResolvedValue({
      properties: {
        updateTime: '2026-07-16T10:00:00Z',
        waveHeight: { uom: 'wmoUnit:m', values: [{ validTime, value: 1.5 }] }
      }
    } as unknown as GridpointResponse);
    const text = await render(body(5), { ...LAKE_MICHIGAN, forecast: true });
    expect(getMarineMock).not.toHaveBeenCalled();
    expect(text).toContain('# Marine Conditions Report - Lake Michigan');
    expect(text).toContain('NOAA gridpoint data provides current conditions');
    expect(text).not.toContain('through the day');
    expect(text).not.toContain('modelled wave height only');
  });
});
