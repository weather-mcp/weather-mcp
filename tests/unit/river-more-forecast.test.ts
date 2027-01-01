/** Below `detail: "full"`, a US gauge says that NOAA's forecast has more times, and only when `full` lists one. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleGetRiverConditions } from '../../src/handlers/riverConditionsHandler.js';

const LINE = '*NOAA\'s forecast for more times: use detail="full".*';
type Point = [validTime: unknown, primary: unknown, secondary: unknown];

async function answer(points: Point[] | null | 'damaged', detail?: string, { units = 'ft' as unknown, forecastTime = '2027-01-01T06:00:00Z' as string | null } = {}): Promise<string> {
  const status = (validTime: string) => ({ primary: 3, primaryUnit: 'ft', secondary: 128, secondaryUnit: 'kcfs', floodCategory: 'no_flooding', validTime });
  const gauge = {
    lid: 'EADM7', name: 'Mississippi River at St. Louis', latitude: 38.6289, longitude: -90.1797, state: { abbreviation: 'MO' },
    status: { observed: status('2027-01-01T05:30:00Z'), ...(forecastTime === null ? {} : { forecast: status(forecastTime) }) }
  };
  const list = points === 'damaged' ? 'x' : points?.map(([validTime, primary, secondary]) => ({ validTime, primary, secondary }));
  const noaa = {
    getNWPSGaugesInBoundingBox: async () => [gauge],
    getNWPSGauge: async () => gauge,
    getNWPSStageFlow: async () => {
      if (list === undefined) throw new Error('no series in this test');
      return { forecast: { primaryUnits: units, secondaryUnits: 'kcfs', data: list } };
    }
  };
  const result = await handleGetRiverConditions(
    { latitude: 38.627, longitude: -90.1994, radius: 5, source: 'noaa', ...(detail ? { detail } : {}) }, noaa as never, {} as never, {} as never
  );
  return result.content[0].text;
}

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }).setSystemTime(new Date('2027-01-01T06:09:00Z')); });
afterEach(() => { vi.useRealTimers(); });

describe('the line on the forecast that detail "full" has', () => {
  const ahead: Point[] = [['2027-01-01T06:00:00Z', 3, 128], ['2027-01-01T12:00:00Z', 2.9, 127]];

  it.each([undefined, 'summary', 'standard'])('stands once, at detail %s, and full has the list in its place', async detail => {
    const text = await answer(ahead, detail);
    expect(text.split(LINE)).toHaveLength(2);
    expect(text).not.toContain('### Forecast Series');
    const full = await answer(ahead, 'full');
    expect(full).not.toContain(LINE);
    expect(full).toContain('### Forecast Series\n- **Jan 1, 2027');
  });

  it('stands without a forecast section too', async () => {
    const text = await answer(ahead, undefined, { forecastTime: null });
    expect(text).not.toContain('### Forecast');
    expect(text).toContain(LINE);
  });

  it.each<[string, Point[] | null | 'damaged', { units?: unknown; forecastTime?: string }?]>([
    ['no series', null],
    ['an empty series', []],
    ['a series that cannot be read', 'damaged'],
    ['only passed times', [['2027-01-01T00:00:00Z', 3, 128], ['2027-01-01T06:08:59Z', 3, 128]]],
    ['only the time that is shown already', [['2027-01-01T12:00:00Z', 3, 128]], { forecastTime: '2027-01-01T12:00:00Z' }],
    ['a unit that cannot be read', ahead, { units: 7 }],
    ['only placeholders', [['0001-01-01T00:00:00Z', 3, 128], ['2027-01-01T12:00:00Z', -999, -999]]],
    ['a point with no stage, which full counts and does not list', [['2027-01-01T12:00:00Z', null, 128]]]
  ])('is not there with %s', async (_, points, more) => {
    expect(await answer(points, undefined, more)).not.toContain('use detail="full"');
  });

  it('goes by the times that full lists, not by those that it cuts', async () => {
    const shown = '2027-01-01T12:00:00Z';
    const later: Point = ['2027-01-01T18:00:00Z', 3, 128];
    const same = (count: number): Point[] => Array.from({ length: count }, () => [shown, 3, 128]);
    const status = { forecastTime: shown };
    expect(await answer([...same(80), later], 'full', status)).toContain('1 more forecast point');
    expect(await answer([...same(80), later], 'full', status)).not.toContain('12:00 PM');
    expect(await answer([...same(80), later], undefined, status)).not.toContain(LINE);
    expect(await answer([...same(79), later], undefined, status)).toContain(LINE);
  });

  it.each([
    ['the hour that comes twice when the clock goes back', '2027-11-07T06:30:00Z', '2027-11-07T07:30:00Z', 'Nov 7, 2027, 1:30 AM', false],
    ['the same minute', '2027-01-01T12:00:00Z', '2027-01-01T12:00:30Z', 'Jan 1, 2027, 6:00 AM', false],
    ['the next minute', '2027-01-01T12:00:00Z', '2027-01-01T12:01:00Z', 'Jan 1, 2027, 6:01 AM', true]
  ])('goes by the time as it is printed: %s', async (_, forecastTime, listed, label, isThere) => {
    const points: Point[] = [[listed, 3, 128]];
    const full = await answer(points, 'full', { forecastTime });
    expect(full).toContain(`### Forecast Series\n- **${label}:** 3.00 ft`);
    expect(full.includes(`**Valid Time:** ${label}\n`)).toBe(!isThere);
    expect((await answer(points, undefined, { forecastTime })).includes(LINE)).toBe(isThere);
  });
});
