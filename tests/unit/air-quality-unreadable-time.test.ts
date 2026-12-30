/**
 * The air quality forecast when hours of the answer have no readable time. Such an hour is left out with its values
 * and counted in one line. The list never goes back to a past hour because the running one is missing.
 * The AQI of a row is its row number, or the UTC hour in the Denver rows, so a moved value shows. Only `Date` is faked.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetAirQuality } from '../../src/handlers/airQualityHandler.js';
import { hourlyBlock, hourlyLabels, fullOffsetLabel, type OneOffset } from '../helpers/oneOffsetAnswer.js';
import { textOf } from '../helpers/toolResult.js';

const NONE = {} as never;
/** A US point, so that the US index is the scale. The answer names its own zone. */
const POINT = { latitude: 39.74, longitude: -104.99 };
const ONE_LEFT_OUT = '*1 hour of this forecast has no readable time and is left out, so a peak below can be too low.*';
const NO_FORECAST = '*No AQI forecast data available for this location.*';
const HEADING = '## Air Quality Forecast\n\n';
const BAD: unknown[] = [null, 1799999, 'soon', '2027-02-30T00:00', undefined, ''];

interface Row { from: string; days: number; zone: string; offsetSeconds: number; reading: string; uv?: number[] }
const UTC: Row = { from: '2027-01-10', days: 2, zone: 'UTC', offsetSeconds: 0, reading: '2027-01-10T08:00' };

/** The answer with `bad` in place of the times of `rows`. */
function body({ from, days, zone, offsetSeconds, reading, uv }: Row, rows: Record<number, unknown> = {}) {
  const time: unknown[] = hourlyLabels({ from, days });
  for (const [row, bad] of Object.entries(rows)) time[Number(row)] = bad;
  return {
    ...POINT,
    elevation: 20,
    timezone: zone as unknown,
    utc_offset_seconds: offsetSeconds,
    current: { time: reading, interval: 3600, us_aqi: 55, european_aqi: 40 },
    hourly: { time, us_aqi: time.map((_, i) => i), ...(uv ? { uv_index: time.map((_, i) => uv[i % 24]) } : {}) }
  };
}

async function render(answer: unknown, now: string): Promise<string> {
  vi.setSystemTime(new Date(now));
  const text = textOf(await handleGetAirQuality(
    { ...POINT, forecast: true }, { getAirQuality: vi.fn().mockResolvedValue(answer) } as never, NONE, NONE
  )).replace(/[\u202F\u00A0]/g, ' ');
  return text.slice(text.indexOf(HEADING));
}
/** The lines of the days: a heading or a range, without the category. */
const lines = (text: string): string[] =>
  [...text.matchAll(/^(?:### (.*?) — peak US AQI (\d+)|- \*\*(\d.*?):\*\* US AQI (\S+)) .*$/gm)]
    .map(m => (m[1] ? `${m[1]} ^${m[2]}` : `${m[3]} = ${m[4]}`));

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
afterEach(() => vi.useRealTimers());

describe('an hour with no readable time', () => {
  const at = '2027-01-10T08:10:00Z';
  const FIRST_DAY = ['Sunday, Jan 10 ^23', '8 AM – 11 AM = 8-11', '12 PM – 5 PM = 12-17', '6 PM – 11 PM = 18-23'];
  const SECOND_DAY = [
    'Monday, Jan 11 ^47', '12 AM – 5 AM = 24-29', '6 AM – 11 AM = 30-35', '12 PM – 5 PM = 36-41', '6 PM – 11 PM = 42-47'
  ];

  it.each(BAD)('%j in the first, a middle and the last row: counted, and no value moves', async bad => {
    for (const [row, days] of [
      [0, [...FIRST_DAY, ...SECOND_DAY]],
      [20, [...FIRST_DAY, ...SECOND_DAY]],
      [47, [...FIRST_DAY, 'Monday, Jan 11 ^46', ...SECOND_DAY.slice(1, 4), '6 PM – 10 PM = 42-46']]
    ] as const) {
      const text = await render(body(UTC, { [row]: bad }), at);
      expect(text.startsWith(`${HEADING}${ONE_LEFT_OUT}\n\n### Sunday, Jan 10`)).toBe(true);
      expect(lines(text)).toEqual(days);
      expect(text).toContain(`Forecast covers ${row === 0 ? 40 : 39} hours across 2 day(s).`);
      expect(text).not.toMatch(/Invalid|NaN|Mar 2/);
    }
  });

  it('the peak goes with its hour, and the hour after a hole keeps its own value', async () => {
    const answer = body(UTC, { 20: null });
    (answer.hourly.us_aqi as number[])[20] = 160;
    expect(lines(await render(answer, at))).toEqual([...FIRST_DAY, ...SECOND_DAY]);
  });

  it('two hours: the plural line', async () => {
    const text = await render(body(UTC, { 20: null, 30: 'soon' }), at);
    expect(text).toContain(
      `${HEADING}*2 hours of this forecast have no readable time and are left out, so a peak below can be too low.*\n\n### `
    );
  });

  it('every hour: the line, then the present no-data line', async () => {
    const all = Object.fromEntries(Array.from({ length: 48 }, (_, i) => [i, null]));
    expect(await render(body(UTC, all), at)).toContain(
      `${HEADING}*48 hours of this forecast have no readable time and are left out, so a peak below can be too low.*\n\n${NO_FORECAST}\n`
    );
  });

  it('no such hour: no line, and the answer is not written to', async () => {
    const good = body(UTC);
    expect((await render(good, at)).startsWith(`${HEADING}### Sunday, Jan 10`)).toBe(true);
    const damaged = body(UTC, { 20: null });
    const copy = structuredClone(damaged);
    await render(damaged, at);
    expect(damaged).toEqual(copy);
  });
});

describe('the start of the list when the running hour is missing', () => {
  const ONE_DAY: Row = { ...UTC, days: 1, reading: '2027-01-10T23:00' };

  it('the last hour of the only day: no data, and no past hour', async () => {
    const text = await render(body(ONE_DAY, { 23: null }), '2027-01-10T23:05:00Z');
    expect(text).toContain(`${HEADING}${ONE_LEFT_OUT}\n\n${NO_FORECAST}\n`);
    expect(text).not.toContain('###');
  });

  it('a reading of the hour before, and the running last hour is missing: no data', async () => {
    const text = await render(body({ ...ONE_DAY, reading: '2027-01-10T22:00' }, { 23: null }), '2027-01-10T23:05:00Z');
    expect(text).toContain(`${ONE_LEFT_OUT}\n\n${NO_FORECAST}\n`);
  });

  it('a running hour in the middle: the next hour that is left', async () => {
    const text = await render(body({ ...ONE_DAY, reading: '2027-01-10T09:00' }, { 14: null }), '2027-01-10T14:05:00Z');
    expect(lines(text)).toEqual(['Sunday, Jan 10 ^23', '3 PM – 5 PM = 15-17', '6 PM – 11 PM = 18-23']);
  });

  it('a whole missing day after the one that ended: no data', async () => {
    const second = Object.fromEntries(Array.from({ length: 24 }, (_, i) => [24 + i, null]));
    const text = await render(body({ ...UTC, reading: '2027-01-10T23:00' }, second), '2027-01-11T00:05:00Z');
    expect(text).toContain(NO_FORECAST);
    expect(text).not.toContain('###');
  });

  it('a clock that is weeks off does not empty the list: the reading decides', async () => {
    const text = await render(body(UTC, { 47: null }), '2027-03-01T00:00:00Z');
    expect(lines(text)[1]).toBe('8 AM – 11 AM = 8-11');
  });

  it('two hours past the last row, with one left out, is no longer its hour: the reading decides', async () => {
    // One hour more than was left out still counts, because the clock can go forward in between.
    const answer = body({ ...ONE_DAY, reading: '2027-01-10T22:00' }, { 23: null });
    expect(await render(answer, '2027-01-11T00:05:00Z')).toContain(NO_FORECAST);
    expect(lines(await render(answer, '2027-01-11T01:05:00Z'))).toEqual(['Sunday, Jan 10 ^22', '10 PM – 10 PM = 22']);
  });

  it('with an unreadable zone the reading alone decides, and still never goes back', async () => {
    const text = await render(body({ ...ONE_DAY, zone: 'Not/AZone' }, { 23: null }), '2027-01-10T23:05:00Z');
    expect(text).toContain(NO_FORECAST);
    expect(text).not.toContain('###');
  });

  it('nothing missing: a reading that the list does not hold starts at the first row, as before', async () => {
    const text = await render(body({ ...ONE_DAY, reading: '2027-01-11T05:00' }), '2027-01-10T08:05:00Z');
    expect(lines(text)[1]).toBe('12 AM – 5 AM = 0-5');
  });
});

describe('the clock of the place with a missing hour', () => {
  const DENVER: OneOffset = { zone: 'America/Denver', offsetSeconds: -25200, from: '2027-03-13', days: 3 };

  function denver(rows: number[]) {
    const { time, us_aqi } = hourlyBlock(DENVER, ['us_aqi']);
    const damaged: unknown[] = [...time];
    for (const row of rows) damaged[row] = null;
    return {
      ...POINT,
      elevation: 20,
      timezone: DENVER.zone,
      utc_offset_seconds: DENVER.offsetSeconds,
      current: { time: fullOffsetLabel('2027-03-13T07:00Z', DENVER.offsetSeconds), interval: 3600, us_aqi: 55, european_aqi: 40 },
      hourly: { time: damaged, us_aqi }
    };
  }

  it('the day after the clock change keeps its corrected hours', async () => {
    const text = await render(denver([5]), '2027-03-13T07:10:00Z');
    expect(lines(text).slice(5, 8)).toEqual(['Sunday, Mar 14 ^23', '12 AM – 5 AM = 7-11', '6 AM – 11 AM = 12-17']);
  });

  it('the running hour after the change is missing: the next one, not the first row', async () => {
    // 23:05 MDT on Monday, the last hour of the list: row 70 is 23:00 after the correction.
    const text = await render(denver([70]), '2027-03-16T05:05:00Z');
    expect(text).toContain(NO_FORECAST);
    expect(text).not.toContain('###');
  });
});

describe('the hours of strong sun', () => {
  const uv = Array.from({ length: 24 }, (_, h) => (h >= 10 && h <= 14 ? 5 : 0));

  it('are not known when an hour of the forecast is missing', async () => {
    const row: Row = { ...UTC, uv };
    const good = await render(body(row), '2027-01-10T08:10:00Z');
    expect(good.match(/- \*\*UV 3 or higher:\*\* 10 AM through 2 PM/g)).toHaveLength(2);
    const text = await render(body(row, { 12: null }), '2027-01-10T08:10:00Z');
    expect(text.match(/- \*\*UV 3 or higher:\*\* hours not known/g)).toHaveLength(2);
    expect(text).not.toContain('through');
  });

  it('the UV of a missing hour goes with it, and the hour after it keeps its own', async () => {
    const peakAt = (hour: number): Row => ({ ...UTC, uv: uv.map((_, h) => (h === hour ? 11 : 1)) });
    const days = async (hour: number): Promise<string[]> =>
      (await render(body(peakAt(hour), { 12: null }), '2027-01-10T08:10:00Z')).split('### ').slice(1);
    const [gone] = await days(12);
    expect(gone).toContain('· UV not known (data incomplete)');
    expect(gone).not.toContain('UV 3 or higher');
    const [kept] = await days(13);
    expect(kept).toContain('· UV 11 (Extreme)');
    expect(kept).toContain('- **UV 3 or higher:** hours not known');
  });

  it('a day with no strong sun gets no line', async () => {
    const text = await render(body({ ...UTC, uv: uv.map(() => 1) }, { 12: null }), '2027-01-10T08:10:00Z');
    expect(text).not.toContain('UV 3 or higher');
  });
});
