/**
 * An Open-Meteo forecast list ends at the last hour or day that has a value, and says so (D1 of
 * .devdocs/plan-forecast-labels-and-empty-rows.md). The temperature of a row is its index.
 */
import { createHash } from 'node:crypto';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import { textOf } from '../helpers/toolResult.js';

const NONE = {} as never;
const NCEI = { isAvailable: () => false } as unknown as NCEIService;
/** Fixed offset all year (G259). */
const REGINA = { latitude: 50.4452, longitude: -104.6189 };
type Series = (number | string | null)[];
type Block = Record<string, Series>;

const wallClock = (hour: number): string => new Date(Date.UTC(2026, 0, 10, hour)).toISOString().slice(0, 16);
const seriesOf = (rows: number, value: (i: number) => number | null): Series => Array.from({ length: rows }, (_, i) => value(i));

/** `rows` hours from 10 January 2026, with values in the first `withValues`. */
function hourly(rows: number, withValues: number, more: Block = {}): Block {
  const upTo = (value: (i: number) => number): Series => seriesOf(rows, i => (i < withValues ? value(i) : null));
  return {
    time: Array.from({ length: rows }, (_, i) => wallClock(i)),
    temperature_2m: upTo(i => i), relative_humidity_2m: upTo(() => 40), precipitation: upTo(() => 0),
    precipitation_probability: upTo(() => 5), wind_speed_10m: upTo(() => 9), weather_code: upTo(() => 1),
    apparent_temperature: upTo(i => i - 3), visibility: upTo(() => 20000),
    ...more
  };
}

/** `rows` days, with values in the first `withValues`; sun times and day length in every one. */
function daily(rows: number, withValues: number, more: Block = {}): Block {
  const upTo = (value: (i: number) => number): Series => seriesOf(rows, i => (i < withValues ? value(i) : null));
  const dates = Array.from({ length: rows }, (_, i) => wallClock(i * 24).slice(0, 10));
  return {
    time: dates,
    temperature_2m_max: upTo(i => 20 + i), temperature_2m_min: upTo(i => i), precipitation_sum: upTo(() => 0),
    precipitation_probability_max: upTo(() => 5), wind_speed_10m_max: upTo(() => 9), weather_code: upTo(() => 1),
    uv_index_max: seriesOf(rows, i => (i < withValues ? 1.5 : 0)),
    sunrise: dates.map(d => `${d}T08:55`), sunset: dates.map(d => `${d}T17:15`), daylight_duration: seriesOf(rows, () => 30000),
    ...more
  };
}

const service = (blocks: { hourly?: Block; daily?: Block }): OpenMeteoService => ({
  getForecast: vi.fn().mockResolvedValue({
    latitude: 50.45, longitude: -104.62, utc_offset_seconds: -21600, timezone: 'America/Regina', elevation: 577,
    hourly_units: { visibility: 'm' }, ...blocks
  }),
  getClimateNormals: vi.fn().mockResolvedValue({ tempHigh: 15, tempLow: -2, precipitation: 0.1, source: 'Open-Meteo', month: 1, day: 10 }),
  getWeatherDescription: (code: number) => `WX-${code}`
}) as unknown as OpenMeteoService;

const plain = (text: string): string => text.replace(/[\u202F\u00A0]/g, ' ');

async function render(blocks: { hourly?: Block; daily?: Block }, args: Record<string, unknown>): Promise<string> {
  return plain(textOf(await handleGetForecast(
    { ...REGINA, source: 'openmeteo', ...args }, NONE, service(blocks), NONE, NONE, NCEI
  )));
}
const list = (block: Block, args: Record<string, unknown> = {}): Promise<string> =>
  render({ hourly: block }, { granularity: 'hourly', days: 16, detail: 'full', ...args });
const range = (block: Block, args: Record<string, unknown> = {}): Promise<string> => render({ daily: block }, { days: 16, ...args });

const headings = (text: string): string[] => (text.match(/^## .*$/gm) ?? []).filter(line => !line.includes('Climate Context'));
/** The index that each hour's temperature carries. */
const indexes = (text: string): number[] => [...text.matchAll(/^\*\*Temperature:\*\* (-?\d+)/gm)].map(m => Number(m[1]));
const NO_VALUES = 'The forecast model has no values that this list shows';
const HOURS_22 = '*The forecast model has no values that this list shows for the last 22 hours, so they are left out.*\n\n';
const EMPTY = '*The forecast model has no values that this list shows for this place and range.*\n\n';

beforeEach(() => {
  // Midnight in Regina: the list starts at row 0
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-01-10T06:10:00Z') });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('the hourly list', () => {
  it('384 rows with values to row 361: ends there, with the count directly below the last row', async () => {
    const text = await list(hourly(384, 362));
    expect(indexes(text)).toEqual(Array.from({ length: 362 }, (_, i) => i));
    expect(headings(text)).toHaveLength(362);
    expect(headings(text).at(-1)).toBe('## Jan 25, 2026, 1:00 AM');
    expect(text).toContain(`**Conditions:** WX-1\n\n${HOURS_22}---\n`);
    expect(text).toContain('**Forecast Days:** 16\n');
  });

  it('the count is the same when the list starts at a later hour', async () => {
    vi.setSystemTime(new Date('2026-01-10T20:20:00Z'));
    const text = await list(hourly(384, 362));
    expect(indexes(text)[0]).toBe(14);
    expect(indexes(text).at(-1)).toBe(361);
    expect(text).toContain(HOURS_22);
  });

  it.each([['summary', 24], ['standard', 48]])('%s ends before the cut: the cap note, and no such line', async (detail, cap) => {
    const text = await list(hourly(384, 362), { detail });
    expect(headings(text)).toHaveLength(cap);
    expect(text).toContain(`*Hourly output capped at ${cap} hours (detail="${detail}"). Use detail="full" for the full 16-day hourly forecast.*`);
    expect(text).not.toContain(NO_VALUES);
  });

  it('values that end exactly at the cap: the line, and no cap note', async () => {
    const text = await list(hourly(72, 48), { days: 3, detail: 'standard' });
    expect(headings(text)).toHaveLength(48);
    expect(text).toContain('the last 24 hours, so they are left out.*');
    expect(text).not.toContain('Hourly output capped at');
  });

  it('one trailing row: the singular', async () => {
    const text = await list(hourly(24, 23), { days: 1 });
    expect(headings(text)).toHaveLength(23);
    expect(text).toContain('*The forecast model has no values that this list shows for the last hour, so it is left out.*\n');
  });

  it('a hole in the middle keeps its heading', async () => {
    const block = hourly(24, 24);
    for (const [name, series] of Object.entries(block)) if (name !== 'time') series[10] = null;
    const text = await list(block, { days: 1 });
    expect(headings(text)).toHaveLength(24);
    expect(text).toContain('## Jan 10, 2026, 10:00 AM\n\n## Jan 10, 2026, 11:00 AM\n');
    expect(text).not.toContain(NO_VALUES);
  });

  it('a last row whose only value is 0 mm stays', async () => {
    const text = await list(hourly(24, 22, { precipitation: seriesOf(24, () => 0) }), { days: 1 });
    expect(headings(text)).toHaveLength(24);
    expect(text).not.toContain(NO_VALUES);
  });

  it.each([true, false])('last rows with only a rain chance are cut and counted, include_precipitation_probability %s', async include => {
    const block = hourly(24, 22, { precipitation_probability: seriesOf(24, () => 69) });
    const text = await list(block, { days: 1, include_precipitation_probability: include });
    expect(headings(text)).toHaveLength(22);
    expect(text).toContain('*The forecast model has no values that this list shows for the last 2 hours, so they are left out.*\n');
  });

  it.each([
    ['no value at all', '2026-01-10T06:10:00Z', 0],
    ['values that end before the first shown hour', '2026-01-10T20:20:00Z', 10]
  ])('%s: one sentence and no heading', async (_title, now, withValues) => {
    vi.setSystemTime(new Date(now));
    const text = await list(hourly(24, withValues), { days: 1 });
    expect(headings(text)).toEqual([]);
    expect(text).toContain(`**Forecast Days:** 1\n\n${EMPTY}---\n`);
    expect(text.split(NO_VALUES)).toHaveLength(2);
    expect(text).not.toContain('capped at');
  });

  it.each(['standard', 'full'])('a value only past the range asked for keeps no empty row, detail %s', async detail => {
    // 24 empty hours of the day asked for, then a 25th hour with a value
    const empty = hourly(25, 0);
    empty.temperature_2m[24] = 24;
    const none = await list(empty, { days: 1, detail });
    expect(headings(none)).toEqual([]);
    expect(none).toContain(EMPTY);

    const block = hourly(25, 23);
    block.temperature_2m[24] = 24;
    const one = await list(block, { days: 1, detail });
    expect(indexes(one)).toEqual(Array.from({ length: 23 }, (_, i) => i));
    expect(headings(one)).toHaveLength(23);
    expect(one).toContain('for the last hour');
    expect(one).not.toContain('capped at');
  });

  it('a gust with no wind speed prints nothing, so it keeps no row, and the line claims no more than that', async () => {
    const text = await list(hourly(24, 21, { wind_gusts_10m: seriesOf(24, () => 30) }), { days: 1 });
    expect(headings(text)).toHaveLength(21);
    expect(text).toContain('*The forecast model has no values that this list shows for the last 3 hours, so they are left out.*\n');
  });

  it('the line stands before the snow block', async () => {
    const text = plain(textOf(await handleGetForecast(
      { ...REGINA, source: 'openmeteo', granularity: 'hourly', days: 2, detail: 'full' }, NONE,
      {
        getForecast: vi.fn().mockResolvedValue({
          latitude: 50.45, longitude: -104.62, timezone: 'America/Regina', elevation: 577,
          hourly_units: { snow_depth: 'm' }, hourly: hourly(48, 47, { snow_depth: seriesOf(48, () => 0.3) })
        }),
        getWeatherDescription: (code: number) => `WX-${code}`
      } as unknown as OpenMeteoService, NONE, NONE, NCEI
    )));
    const line = text.indexOf(NO_VALUES);
    const snow = text.indexOf('**Snow and freezing level by day:**');
    expect(line).toBeGreaterThan(text.lastIndexOf('\n## '));
    expect(snow).toBeGreaterThan(line);
  });
});

describe('the daily list', () => {
  const DAYS_2 = '*The forecast model has no values that this list shows for the last 2 days, so they are left out.*\n\n';

  it.each([false, true])('16 days with values in 14, include_astronomy %s', async include_astronomy => {
    const text = await range(daily(16, 14), { include_astronomy });
    expect(headings(text)).toHaveLength(14);
    expect(headings(text).at(-1)).toBe('## Friday, January 23');
    expect(text).toContain('**Forecast Days:** 16\n');
    // Directly after the last day, and before the next-moon line
    expect(text).toContain(`**UV Index:** 1.5\n\n${DAYS_2}${include_astronomy ? '**Next full moon:**' : '---\n'}`);
    expect(text.split('**Moon:**')).toHaveLength(include_astronomy ? 15 : 1);
  });

  it('a last day with only a UV index of 0.0, sun times and day length is cut', async () => {
    const text = await range(daily(7, 6), { days: 7 });
    expect(headings(text)).toHaveLength(6);
    expect(text).toContain('*The forecast model has no values that this list shows for the last day, so it is left out.*\n');
    expect(text).not.toContain('**UV Index:** 0.0');
  });

  it.each<[string, Block]>([
    ['UV index', { uv_index_max: seriesOf(7, () => 1.5) }],
    ['rain chance', { precipitation_probability_max: seriesOf(7, () => 69) }],
    ['UV index and rain chance', { uv_index_max: seriesOf(7, () => 1.5), precipitation_probability_max: seriesOf(7, () => 69) }]
  ])('last days with only a %s are cut and counted, in get_weather_summary too', async (_title, more) => {
    const text = await range(daily(7, 5, more), { days: 7 });
    expect(headings(text)).toHaveLength(5);
    expect(text).toContain(DAYS_2);
    const summary = plain(textOf(await handleGetWeatherSummary(
      { ...REGINA, include: ['forecast'], forecast_days: 7, days: 7 },
      NONE, service({ daily: daily(7, 5, more) }), NCEI, NONE, NONE
    )));
    expect(summary).toContain(DAYS_2.trimEnd());
    expect(summary).not.toContain('Friday, January 16');
  });

  it('a last day with one other value stays, with its UV index and rain chance', async () => {
    const both = { uv_index_max: seriesOf(7, i => (i === 6 ? 1.5 : 3)), precipitation_probability_max: seriesOf(7, i => (i === 6 ? 69 : 10)) };
    const text = await range(daily(7, 6, { ...both, precipitation_sum: seriesOf(7, () => 0) }), { days: 7 });
    expect(headings(text)).toHaveLength(7);
    const last = text.split('\n## ').at(-1);
    expect(last).toContain('**UV Index:** 1.5\n');
    expect(last).toContain('**Precipitation Chance:** 69%\n');
    expect(text).not.toContain(NO_VALUES);
  });

  it('a hole in the middle keeps its heading', async () => {
    const block = daily(7, 7);
    for (const name of ['temperature_2m_max', 'temperature_2m_min', 'precipitation_sum', 'precipitation_probability_max', 'wind_speed_10m_max', 'weather_code', 'uv_index_max']) {
      block[name][3] = null;
    }
    const text = await range(block, { days: 7 });
    expect(headings(text)).toHaveLength(7);
    expect(text).not.toContain(NO_VALUES);
  });

  it('no value at all: one sentence, no heading and no moon line', async () => {
    const text = await range(daily(3, 0), { days: 3, include_astronomy: true, include_normals: true });
    expect(headings(text)).toEqual([]);
    expect(text).toContain(`**Forecast Days:** 3\n\n${EMPTY}---\n`);
    expect(text).not.toContain('moon');
    expect(text).toContain('**Normal High:**'); // the normals keep their own rule
    expect(text).not.toContain('Departure:**');
  });

  it('get_weather_summary shows the same end', async () => {
    const text = plain(textOf(await handleGetWeatherSummary(
      { ...REGINA, include: ['forecast'], forecast_days: 7, days: 7 },
      NONE, service({ daily: daily(7, 5) }), NCEI, NONE, NONE
    )));
    expect(text).toContain(DAYS_2.trimEnd());
    expect(text).not.toContain('Friday, January 16');
  });
});

describe('control: an answer with values to its last row, as the code before this change wrote it', () => {
  it('7 days', async () => {
    expect(await range(daily(7, 7), { days: 7, include_astronomy: true })).toMatchInlineSnapshot(`
      "# Weather Forecast (Daily)

      **Location:** 50.4452, -104.6189
      **Elevation:** 1893ft
      **Timezone:** America/Regina
      **Forecast Days:** 7

      ## Saturday, January 10
      **Temperature:** High 20°F / Low 0°F
      **Sunrise:** 8:55 AM
      **Sunset:** 5:15 PM
      **Moon:** Third Quarter (49% illuminated) · Rise 1:19 AM · Set 11:53 AM
      **Twilight:** Civil 8:18 AM / 5:54 PM · Nautical 7:37 AM / 6:35 PM · Astronomical 6:57 AM / 7:14 PM
      **Daylight Duration:** 8h 20m
      **Precipitation Chance:** 5%
      **Wind:** 9 mph
      **Conditions:** WX-1
      **UV Index:** 1.5

      ## Sunday, January 11
      **Temperature:** High 21°F / Low 1°F
      **Sunrise:** 8:55 AM
      **Sunset:** 5:15 PM
      **Moon:** Third Quarter (40% illuminated) · Rise 2:30 AM · Set 12:07 PM
      **Twilight:** Civil 8:17 AM / 5:55 PM · Nautical 7:36 AM / 6:36 PM · Astronomical 6:57 AM / 7:16 PM
      **Daylight Duration:** 8h 20m
      **Precipitation Chance:** 5%
      **Wind:** 9 mph
      **Conditions:** WX-1
      **UV Index:** 1.5

      ## Monday, January 12
      **Temperature:** High 22°F / Low 2°F
      **Sunrise:** 8:55 AM
      **Sunset:** 5:15 PM
      **Moon:** Waning Crescent (31% illuminated) · Rise 3:42 AM · Set 12:24 PM
      **Twilight:** Civil 8:17 AM / 5:56 PM · Nautical 7:36 AM / 6:37 PM · Astronomical 6:56 AM / 7:17 PM
      **Daylight Duration:** 8h 20m
      **Precipitation Chance:** 5%
      **Wind:** 9 mph
      **Conditions:** WX-1
      **UV Index:** 1.5

      ## Tuesday, January 13
      **Temperature:** High 23°F / Low 3°F
      **Sunrise:** 8:55 AM
      **Sunset:** 5:15 PM
      **Moon:** Waning Crescent (22% illuminated) · Rise 4:54 AM · Set 12:47 PM
      **Twilight:** Civil 8:16 AM / 5:58 PM · Nautical 7:35 AM / 6:39 PM · Astronomical 6:56 AM / 7:18 PM
      **Daylight Duration:** 8h 20m
      **Precipitation Chance:** 5%
      **Wind:** 9 mph
      **Conditions:** WX-1
      **UV Index:** 1.5

      ## Wednesday, January 14
      **Temperature:** High 24°F / Low 4°F
      **Sunrise:** 8:55 AM
      **Sunset:** 5:15 PM
      **Moon:** Waning Crescent (15% illuminated) · Rise 6:04 AM · Set 1:17 PM
      **Twilight:** Civil 8:16 AM / 5:59 PM · Nautical 7:35 AM / 6:40 PM · Astronomical 6:56 AM / 7:19 PM
      **Daylight Duration:** 8h 20m
      **Precipitation Chance:** 5%
      **Wind:** 9 mph
      **Conditions:** WX-1
      **UV Index:** 1.5

      ## Thursday, January 15
      **Temperature:** High 25°F / Low 5°F
      **Sunrise:** 8:55 AM
      **Sunset:** 5:15 PM
      **Moon:** Waning Crescent (9% illuminated) · Rise 7:08 AM · Set 1:58 PM
      **Twilight:** Civil 8:15 AM / 6:00 PM · Nautical 7:34 AM / 6:41 PM · Astronomical 6:55 AM / 7:20 PM
      **Daylight Duration:** 8h 20m
      **Precipitation Chance:** 5%
      **Wind:** 9 mph
      **Conditions:** WX-1
      **UV Index:** 1.5

      ## Friday, January 16
      **Temperature:** High 26°F / Low 6°F
      **Sunrise:** 8:55 AM
      **Sunset:** 5:15 PM
      **Moon:** Waning Crescent (4% illuminated) · Rise 8:02 AM · Set 2:52 PM
      **Twilight:** Civil 8:14 AM / 6:02 PM · Nautical 7:34 AM / 6:43 PM · Astronomical 6:55 AM / 7:22 PM
      **Daylight Duration:** 8h 20m
      **Precipitation Chance:** 5%
      **Wind:** 9 mph
      **Conditions:** WX-1
      **UV Index:** 1.5

      **Next full moon:** Feb 1 · **Next new moon:** Jan 18

      ---
      *Data source: Open-Meteo (Global)*
      "
    `);
  });

  it('168 hours', async () => {
    const text = await list(hourly(168, 168), { days: 7 });
    expect(headings(text)).toHaveLength(168);
    // The line on the hour before is the one difference.
    const note = '*For the hour that ends at the time shown: precipitation chance.*\n\n';
    expect(text).toContain(note);
    expect(createHash('md5').update(text.replace(note, '')).digest('hex')).toMatchInlineSnapshot(`"e5788530507bc301d84c77a1f89c0187"`);
  });
});
