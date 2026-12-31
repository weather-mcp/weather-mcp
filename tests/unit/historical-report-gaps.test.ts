/** Recent US past weather: hours without a report are named, so that they do not read as quiet ones. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import { REPORT_GAP_RULE, findReportGaps } from '../../src/utils/reportGaps.js';
import { textOf } from '../helpers/toolResult.js';

const HOUR = 3_600_000;
const NONE = {} as never;
const UNKNOWN = '. *The weather of these hours is not known.*\n';

/** The reports of a run of days in Phoenix (UTC-7) or Denver, given in hours after local midnight of `start`. */
async function ask(hours: number[], { place = [33.4484, -112.074], start = '2026-12-20', end = '2026-12-20', midnight = '2026-12-20T07:00:00Z', limit = 168, extra = [] as unknown[] } = {}): Promise<string> {
  const features = [...hours].reverse().map(hour => ({
    properties: { timestamp: new Date(Date.parse(midnight) + hour * HOUR).toISOString(), temperature: { unitCode: 'wmoUnit:degC', value: 20 } }
  }));
  const noaa = { getHistoricalObservations: () => Promise.resolve({ features: [...features, ...extra] }) };
  return textOf(await handleGetHistoricalWeather(
    { latitude: place[0], longitude: place[1], start_date: start, end_date: end, limit, time_format: '12h' }, noaa as never, NONE, NONE, NONE
  )).replace(/[\u202F\u00A0]/g, ' ');
}
/** Every hour at :53 from `from` to `to`, both included. */
const hourly = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, i) => from + i + 53 / 60);
const line = (text: string): string | undefined => /\*\*Hours without .*\n/.exec(text)?.[0];

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-23T16:15:00Z') }); });
afterEach(() => { vi.useRealTimers(); });

describe('get_historical_weather, recent US dates', () => {
  it('names a hole at the start and one in the middle, below the rows', async () => {
    const text = await ask([...hourly(5, 9), ...hourly(15, 23)]);
    expect(line(text)).toBe('**Hours without reports:** Dec 20, 2026, 12:00 AM to Dec 20, 2026, 5:53 AM; ' +
      `Dec 20, 2026, 9:53 AM to Dec 20, 2026, 3:53 PM${UNKNOWN}`);
    expect(text.indexOf('**Hours without')).toBeGreaterThan(text.lastIndexOf('\n## '));
    expect(text.match(/^## /gm)).toHaveLength(14);
  });

  it('leaves the end to the line that it has', async () => {
    const text = await ask(hourly(0, 12));
    expect(line(text)).toBeUndefined();
    expect(text).toContain('*Observations end Dec 20, 2026, 12:53 PM; ');
  });

  it('says nothing for a whole day, for one or two missed reports, or for the rest of today', async () => {
    expect(line(await ask(hourly(0, 23)))).toBeUndefined();
    expect(line(await ask([...hourly(0, 9), ...hourly(12, 23)]))).toBeUndefined();
    // 23 December, 9:15 AM in Phoenix
    const today = await ask(hourly(0, 8), { start: '2026-12-23', end: '2026-12-23', midnight: '2026-12-23T07:00:00Z' });
    expect(line(today)).toBeUndefined();
    expect(today).not.toContain('Observations end');
  });

  it('does not take rows that the limit cut for a hole, and still names one between the rows', async () => {
    const text = await ask([...hourly(12, 13), ...hourly(19, 23)], { limit: 7 });
    expect(text).toContain('*The limit of 7 observations was reached.');
    expect(line(text)).toBe(`**Hours without reports:** Dec 20, 2026, 1:53 PM to Dec 20, 2026, 7:53 PM${UNKNOWN}`);
  });

  it('says "readable" when a report could not be read', async () => {
    const text = await ask([...hourly(0, 9), ...hourly(15, 23)], { extra: [{ properties: { timestamp: 'x' } }] });
    expect(line(text)).toMatch(/^\*\*Hours without readable reports:\*\* Dec 20/);
  });

  it('names 8 at most and counts the rest', async () => {
    const text = await ask([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].flatMap(i => [i * 6, i * 6 + 0.5, i * 6 + 1]), { end: '2026-12-22' });
    expect(line(text)?.match(/ to Dec/g)).toHaveLength(8);
    expect(line(text)).toContain(`; and 3 more${UNKNOWN}`);
  });

  it('a row after now, or before the range, makes no hole and hides none', async () => {
    const today = { start: '2026-12-23', end: '2026-12-23', midnight: '2026-12-23T07:00:00Z' };
    // 9:15 AM in Phoenix; a row stamped 3 PM, and one of 7 PM the evening before.
    const stray = await ask([-5, ...hourly(0, 8), 15], today);
    expect(line(stray)).toBeUndefined();
    expect(stray).not.toContain('Observations end');
    expect(stray.match(/^## /gm)).toHaveLength(11);
    const stopped = await ask([...hourly(0, 3), 15], today);
    expect(line(stopped)).toBeUndefined();
    expect(stopped).toContain('*Observations end Dec 23, 2026, 3:53 AM; ');
    // The hole at the start is still named, from the start of the range.
    expect(line(await ask([-5, ...hourly(5, 8)], today))).toBe(`**Hours without reports:** Dec 23, 2026, 12:00 AM to Dec 23, 2026, 5:53 AM${UNKNOWN}`);
    // Rows outside the range alone: the older of them still tells where the reports end.
    expect(await ask([-5], today)).toContain('*Observations end Dec 22, 2026, 7:00 PM; ');
    expect(await ask([15], today)).not.toMatch(/Observations end|Hours without/);
  });

  it('rows outside the range do not change the usual step', async () => {
    // Four rows 5 minutes apart after the end would make a 3-hourly station an hourly one.
    const after = [30, 30.1, 30.2, 30.3, 30.4, 30.5, 30.6, 30.7, 30.8, 30.9];
    expect(line(await ask([0, 3, 6, 12, 15, 18, 21, ...after]))).toBeUndefined();
  });

  it.each([
    ['2026-03-08', '2026-03-08T07:00:00Z', '2026-03-10T16:00:00Z', 23],
    ['2026-11-01', '2026-11-01T06:00:00Z', '2026-11-03T16:00:00Z', 25],
  ])('reads the day of a clock change by its instants: %s', async (day, midnight, now, length) => {
    vi.setSystemTime(new Date(now));
    const text = await ask(hourly(0, length - 1), { place: [39.7392, -104.9903], start: day, end: day, midnight });
    expect(line(text)).toBeUndefined();
    expect(text).not.toContain('Observations end');
  });
});

describe('findReportGaps', () => {
  it('has the limits that the documents name', () => {
    expect(REPORT_GAP_RULE).toEqual({ steps: 3.5, minStepMinutes: 60, maxStepMinutes: 180 });
  });

  const MIN = 60_000;
  const every = (minutes: number, count: number): number[] => Array.from({ length: count }, (_, i) => i * minutes * MIN);
  /** The list, and one more report `hole` minutes after its last. */
  const withHole = (times: number[], hole: number): number[] => [...times, times[times.length - 1] + hole * MIN];

  it.each([[5, 210], [20, 210], [60, 210], [180, 630], [240, 630]])('a station that sends every %i minutes: longer than %i minutes', (step, limit) => {
    expect(findReportGaps(withHole(every(step, 12), limit), 0)).toEqual([]);
    expect(findReportGaps(withHole(every(step, 12), limit + 1), 0)).toHaveLength(1);
  });

  it('takes no step from one report, and not the hole itself from two or three', () => {
    expect(findReportGaps([630 * MIN], 0)).toEqual([]);
    expect(findReportGaps([631 * MIN], 0)).toEqual([{ fromMs: 0, toMs: 631 * MIN }]);
    expect(findReportGaps([0, 60 * MIN, 360 * MIN], 0)).toEqual([{ fromMs: 60 * MIN, toMs: 360 * MIN }]);
  });

  it('takes any order and repeated times, and no times', () => {
    expect(findReportGaps([400 * MIN, 60 * MIN, 60 * MIN, 0], undefined)).toEqual([{ fromMs: 60 * MIN, toMs: 400 * MIN }]);
    expect(findReportGaps([], 0)).toEqual([]);
    // Repeated times would make the usual step 0, and so 5 hours a hole; with 1 hour between them it is one.
    expect(findReportGaps([0, 0, 0, 180 * MIN, 480 * MIN], undefined)).toEqual([]);
    expect(findReportGaps([0, 60 * MIN, 120 * MIN, 180 * MIN, 480 * MIN], undefined)).toEqual([{ fromMs: 180 * MIN, toMs: 480 * MIN }]);
  });
});
