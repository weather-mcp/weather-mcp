/**
 * FMI's daily station values: the queries, the two parsers and the choice of stations (`src/utils/fmiDaily.ts`), over the
 * recordings of 2026-12-29 and over made answers. The section's text is in `historical-finland.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import {
  FMI_DAILY_LIST_UNUSABLE_MESSAGE,
  FMI_DAILY_UNUSABLE_MESSAGE,
  fmiDailyParams,
  fmiDaysParser,
  fmiNationalDate,
  fmiNationalParams,
  fmiNationalParser,
  isFmiStationId,
  isWholeFmiNationalDay,
  limitFmiCandidates,
  listFmiCandidates,
  type FmiDay,
  type FmiNationalDay
} from '../../src/utils/fmiDaily.js';
import {
  NO_STATION,
  exceptionReport,
  fmiAnswerOf,
  helsinkiDecember,
  helsinkiJune1995,
  kaisaniemi1944,
  nationalDay,
  secondsOf,
  type MadePoint,
  type MadeRow
} from '../helpers/fmiDailyFixture.js';

const DECEMBER = ['100968', '100971', '100996', '101004', '105392', '852678', '874863'];
const A = '60.5 24.5';
const B = '61.5 23.5';
const DAY = '2026-12-20';

const daysOf = (body: string, stationIds: string[], startDate: string, endDate: string): Map<string, FmiDay[]> =>
  fmiDaysParser({ stationIds, startDate, endDate })(body);
const tupleOf = (days: readonly FmiDay[] | undefined): unknown[] =>
  (days ?? []).map(({ high, low, precipMm, trace }) => [high, low, trace ? 'trace' : precipMm]);

describe('the recorded values', () => {
  it('gives Vantaa airport from 19 to 28 December 2026: no amount for the last day yet', () => {
    const days = daysOf(helsinkiDecember(), DECEMBER, '2026-12-19', '2026-12-28').get('100968');
    expect(days?.[0]).toEqual({
      date: '2026-12-19', high: 2.6, low: 0.2, precipMm: 7.2, trace: false,
      name: 'Helsinki-Vantaa lentoasema', latitude: 60.32937, longitude: 24.97274, elevationM: 52
    });
    expect(tupleOf(days)).toEqual([
      [2.6, 0.2, 7.2], [3.4, 1.5, 2.3], [4.5, 2.2, 3], [5.5, 1.6, 0.1], [3.5, 1.5, 3.9],
      [3.9, -0.9, 0.8], [4.1, 2.8, 3.8], [5.6, 3.4, 3.2], [6.5, 2.7, 8.9], [5.2, 1.5, null]
    ]);
  });

  it('gives Vantaa airport from 1 to 10 June 1995 at the place of that year: five dry days and a trace on the 7th', () => {
    const found = daysOf(helsinkiJune1995(), ['100968', '100971', '100976', '101004'], '1995-06-01', '1995-06-10');
    // The fourth station that was asked for has no data, so it is not there.
    expect([...found.keys()]).toEqual(['100968', '100971', '100976']);
    const days = found.get('100968');
    expect(tupleOf(days)).toEqual([
      [25.5, 15, 0], [26, 14.6, 0], [28.5, 16.3, 0], [24.8, 16.5, 0.2], [20.8, 13.3, 2.7],
      [19.8, 12.5, 0], [19.4, 11.7, 'trace'], [22, 7.5, 1], [22, 12.4, 0], [22.1, 7.3, 0.6]
    ]);
    expect(days?.[0]).toMatchObject({ latitude: 60.32536, longitude: 24.96208 });
  });

  it('gives Helsinki Kaisaniemi over New Year 1945: 17 days, two dry ones and five with a trace', () => {
    const days = daysOf(kaisaniemi1944(), ['100971'], '1944-12-25', '1945-01-10').get('100971') ?? [];
    expect(days).toHaveLength(17);
    expect([days[0].date, days[16].date]).toEqual(['1944-12-25', '1945-01-10']);
    expect(days.filter(({ precipMm, trace }) => precipMm === 0 && !trace).map(({ date }) => date)).toEqual(['1944-12-31', '1945-01-06']);
    expect(days.filter(({ trace }) => trace).map(({ date }) => date)).toEqual([
      '1944-12-26', '1944-12-27', '1944-12-28', '1944-12-29', '1945-01-07'
    ]);
    expect(days[0]).toMatchObject({ latitude: 60.17325, longitude: 24.94703, elevationM: 9 });
  });
});

describe('fmiDaysParser', () => {
  const made = (rows: Array<[at: string, date: string, ...values: string[]]>, points: MadePoint[] = [{ id: '1001', at: A }]): string =>
    fmiAnswerOf({ points, rows: rows.map(([at, date, ...values]) => ({ at, time: secondsOf(date), values })) });
  const oneOf = (...values: string[]): unknown[] =>
    tupleOf(daysOf(made([[A, DAY, ...values]]), ['1001'], DAY, DAY).get('1001'));

  it.each([
    ['-1.0', 0],
    ['0.0', 'trace'],
    ['NaN', null],
    ['-2.0', null],
    ['-0.5', null],
    ['0.1', 0.1],
    ['500.0', 500],
    ['500.1', null]
  ])('reads an amount of %s as %s', (text, amount) => {
    expect(oneOf('3.0', '1.0', text, '9.0')).toEqual([[3, 1, amount]]);
  });

  it('gives no amount for a -1 beside temperatures that are refused', () => {
    // [tmax, tmin]: the high under the low, too high, and a fill value
    for (const [tmax, tmin] of [['1.0', '2.0'], ['80.0', 'NaN'], ['-999.0', '-999.0']]) {
      expect(oneOf(tmax, tmin, '-1.0', '9.0')).toEqual([[null, null, null]]);
    }
  });

  it('gives no amount for a -1 on a day with no temperature: such a mark also stands on wet days', () => {
    expect(oneOf('NaN', 'NaN', '-1.0', '9.0')).toEqual([[null, null, null]]);
    expect(oneOf('NaN', '1.0', '-1.0', '9.0')).toEqual([[null, 1, 0]]);
    expect(oneOf('NaN', 'NaN', '0.0', '9.0')).toEqual([[null, null, 'trace']]);
    expect(oneOf('NaN', 'NaN', '1.3', '9.0')).toEqual([[null, null, 1.3]]);
  });

  it('drops both temperatures when the high is under the low, and one that is impossible', () => {
    expect(oneOf('1.0', '2.0', '1.0', '9.0')).toEqual([[null, null, 1]]);
    expect(oneOf('50.1', '2.0', '1.0', '9.0')).toEqual([[null, 2, 1]]);
  });

  it('takes one of two equal rows for a day, and gives no value for two that differ', () => {
    const same = made([[A, DAY, '3.0', '1.0', '2.0', '9.0'], [A, DAY, '3.0', '1.0', '2.0', '9.0']]);
    expect(tupleOf(daysOf(same, ['1001'], DAY, DAY).get('1001'))).toEqual([[3, 1, 2]]);
    const differ = made([[A, DAY, '3.0', '1.0', '2.0', '9.0'], [A, DAY, '3.0', '1.0', '2.5', '9.0'], [A, DAY, '3.0', '1.0', '2.0', '9.0']]);
    expect(tupleOf(daysOf(differ, ['1001'], DAY, DAY).get('1001'))).toEqual([[null, null, null]]);
  });

  it('reads the fields in any order and sorts the days', () => {
    const body = fmiAnswerOf({
      points: [{ id: '1001', at: A }],
      fields: ['rrday', 'elevation', 'tmin', 'tmax'],
      rows: [
        { at: A, time: secondsOf('2026-12-21'), values: ['1.0', '9.0', '2.0', '4.0'] },
        { at: A, time: secondsOf(DAY), values: ['-1.0', '9.0', '1.0', '3.0'] }
      ]
    });
    const days = daysOf(body, ['1001'], DAY, '2026-12-21').get('1001') ?? [];
    expect(days.map(({ date }) => date)).toEqual([DAY, '2026-12-21']);
    expect(tupleOf(days)).toEqual([[3, 1, 0], [4, 2, 1]]);
  });

  it('gives no days for the honest empty answer', () => {
    expect(daysOf(NO_STATION, ['1001'], DAY, DAY).size).toBe(0);
  });

  const good: [string, string, string, string, string, string] = [A, DAY, '3.0', '1.0', '2.0', '9.0'];
  const withTime = (time: string): string =>
    fmiAnswerOf({ points: [{ id: '1001', at: A }], rows: [{ at: A, time: secondsOf(DAY), values: good.slice(2) }, { at: A, time, values: good.slice(2) }] });
  it.each<[string, string]>([
    ['a row at a place that is not listed', made([good, [B, DAY, '3.0', '1.0', '2.0', '9.0']])],
    ['two stations at one place', made([good, [B, DAY, '3.0', '1.0', '2.0', '9.0']], [{ id: '1001', at: A }, { id: '1002', at: B }, { id: '1003', at: B }])],
    ['a place that is none', made([good, ['95.0 24.0', DAY, '3.0', '1.0', '2.0', '9.0']], [{ id: '1001', at: A }, { id: '1002', at: '95.0 24.0' }])],
    ['a station that was not asked for', made([good, [B, DAY, '3.0', '1.0', '2.0', '9.0']], [{ id: '1001', at: A }, { id: '1009', at: B }])],
    ['a time of 06:00Z', withTime(String(Number(secondsOf(DAY)) + 6 * 3600))],
    ['a time that is no number', withTime('noon')],
    ['the day before the range', withTime(secondsOf('2026-12-19'))],
    ['the day after the range', withTime(secondsOf('2026-12-21'))],
    ['a value list that is one short', made([good]).replace('3.0 1.0 2.0 9.0', '3.0 1.0 2.0')],
    ['a web page', '<!DOCTYPE html><html></html>'],
    ['an exception report', exceptionReport()],
    ['a cut body', helsinkiJune1995().slice(0, 9_000)]
  ])('refuses %s', (_name, body) => {
    expect(() => daysOf(body, ['1001', '1002', '1003'], DAY, DAY)).toThrow(FMI_DAILY_UNUSABLE_MESSAGE);
  });

  it('takes 4,000 rows and refuses 4,001', () => {
    const rowsOf = (count: number): string => made(Array.from({ length: count }, () => good));
    expect(daysOf(rowsOf(4_000), ['1001'], DAY, DAY).get('1001')).toHaveLength(1);
    expect(() => daysOf(rowsOf(4_001), ['1001'], DAY, DAY)).toThrow(FMI_DAILY_UNUSABLE_MESSAGE);
  });
});

/** MADE stations with a temperature and an amount, one hundredth of a degree apart. */
function madeDay(count: number, date: string, change: (index: number) => Partial<MadeRow> = () => ({}), points?: (index: number) => Partial<MadePoint>): string {
  const at = (index: number): string => `${(60 + index / 100).toFixed(2)} 25.0`;
  const indexes = Array.from({ length: count }, (_, index) => index);
  return fmiAnswerOf({
    points: indexes.map((index) => ({ id: String(1000 + index), at: at(index), ...points?.(index) })),
    rows: indexes.map((index) => ({ at: at(index), time: secondsOf(date), values: ['3.0', '1.0', '2.0', '9.0'], ...change(index) }))
  });
}

describe('fmiNationalParser', () => {
  it('reads the recorded day: 241 stations, 187 with a high, 171 with an amount', () => {
    const national = fmiNationalParser('2026-12-26')(nationalDay());
    expect(national).toMatchObject({ withTemperature: 187, withAmount: 171 });
    expect(new Date(national.day * 86_400_000).toISOString()).toBe('2026-12-26T00:00:00.000Z');
    expect(national.stations).toHaveLength(241);
    const byId = new Map(national.stations.map((station) => [station.stationId, station]));
    expect(byId.get('100968')).toEqual({
      stationId: '100968', name: 'Helsinki-Vantaa lentoasema', latitude: 60.32937, longitude: 24.97274, elevationM: 52,
      hasTemperature: true, hasAmount: true
    });
    // No value leaves the parser.
    expect(new Set(national.stations.flatMap((station) => Object.keys(station)))).toEqual(
      new Set(['stationId', 'name', 'latitude', 'longitude', 'elevationM', 'hasTemperature', 'hasAmount'])
    );
    // A lighthouse at sea level is a station: its height of 0 is real.
    expect(national.stations.filter(({ elevationM }) => elevationM === 0)).toHaveLength(4);
  });

  it('keeps a station that measures only rain, says so, and gives it no amount for a -1', () => {
    const rainOnly = (rain: string) => (index: number): Partial<MadeRow> => (index === 0 ? { values: ['NaN', 'NaN', rain, '9.0'] } : {});
    const first = (rain: string): FmiNationalDay => fmiNationalParser(DAY)(madeDay(100, DAY, rainOnly(rain)));
    expect(first('1.0').stations[0]).toMatchObject({ hasTemperature: false, hasAmount: true });
    expect(first('-1.0').stations[0]).toMatchObject({ hasTemperature: false, hasAmount: false });
    // It has a row for the day all the same, so the day is as whole as with an amount.
    expect(first('-1.0')).toMatchObject({ withTemperature: 99, withAmount: 100 });
    expect(first('NaN')).toMatchObject({ withTemperature: 99, withAmount: 99 });
  });

  it('leaves a station with no height out, and one with two different rows, and one with a short number', () => {
    const noHeight = fmiNationalParser(DAY)(madeDay(100, DAY, (index) => (index === 0 ? { values: ['3.0', '1.0', '2.0', 'NaN'] } : {})));
    expect(noHeight.stations).toHaveLength(99);
    const twice = fmiNationalParser(DAY)(
      madeDay(101, DAY, (index) => (index === 1 ? { values: ['4.0', '1.0', '2.0', '9.0'] } : {}), (index) => (index === 1 ? { id: '1000' } : {}))
    );
    expect(twice.stations).toHaveLength(99);
    const short = fmiNationalParser(DAY)(madeDay(100, DAY, undefined, (index) => (index === 0 ? { id: '12' } : {})));
    expect(short.stations).toHaveLength(99);
  });

  it('leaves two stations at one place out, and a row at no listed place', () => {
    const at = '60.00 25.0';
    const shared = fmiNationalParser(DAY)(madeDay(103, DAY, (index) => (index === 1 ? { at } : {}), (index) => (index === 1 ? { at } : {})));
    expect(shared.stations).toHaveLength(101);
    const unlisted = fmiNationalParser(DAY)(madeDay(101, DAY, (index) => (index === 1 ? { at: B } : {})));
    expect(unlisted.stations).toHaveLength(100);
  });

  it.each([
    ['1959-01-01', 100],
    ['2026-12-26', 100],
    ['1958-12-31', 79],
    ['1940-01-01', 79]
  ])('on %s takes %i stations and refuses one less', (date, least) => {
    expect(fmiNationalParser(date)(madeDay(least, date)).stations).toHaveLength(least);
    expect(() => fmiNationalParser(date)(madeDay(least - 1, date))).toThrow(FMI_DAILY_LIST_UNUSABLE_MESSAGE);
  });

  it('leaves out stations at an impossible place, which do not count as stations, and marks the list as damaged', () => {
    const at = '95.0 25.0';
    const withBad = (count: number, bad: number): string =>
      madeDay(count, DAY, (index) => (index < bad ? { at } : {}), (index) => (index < bad ? { at } : {}));
    expect(fmiNationalParser(DAY)(withBad(101, 1))).toMatchObject({ stations: { length: 100 }, isDamaged: true });
    for (const body of [withBad(100, 1), withBad(100, 99)]) {
      expect(() => fmiNationalParser(DAY)(body)).toThrow(FMI_DAILY_LIST_UNUSABLE_MESSAGE);
    }
  });

  it('a list with a station number that cannot be read is damaged, and is kept for a short time whatever its day', () => {
    const [whole, broken] = [nationalDay(), nationalDay().replaceAll('point-102033', 'point-10x033')].map(fmiNationalParser('2026-12-26'));
    expect(broken.stations).toHaveLength(whole.stations.length - 1);
    for (const now of ['2026-12-27T12:00:00Z', '2027-03-01T12:00:00Z']) {
      expect([whole, broken].map((national) => isWholeFmiNationalDay(national, Date.parse(now)))).toEqual([true, false]);
    }
    expect(whole).not.toHaveProperty('isDamaged');
  });

  it.each<[string, string]>([
    ['the honest empty answer', NO_STATION],
    ['another day', madeDay(100, '2026-12-19')],
    ['one row of another day', madeDay(101, DAY, (index) => (index === 5 ? { time: secondsOf('2026-12-19') } : {}))],
    ['one row at 06:00Z', madeDay(101, DAY, (index) => (index === 5 ? { time: String(Number(secondsOf(DAY)) + 21_600) } : {}))],
    ['one time that is no number', madeDay(101, DAY, (index) => (index === 5 ? { time: '1.5e9' } : {}))],
    ['a web page', '<!DOCTYPE html><html></html>'],
    ['a cut body', nationalDay().slice(0, 60_000)]
  ])('refuses %s', (_name, body) => {
    expect(() => fmiNationalParser(DAY)(body)).toThrow(FMI_DAILY_LIST_UNUSABLE_MESSAGE);
  });
});

describe('isWholeFmiNationalDay', () => {
  const NOW = Date.parse('2026-12-29T12:00:00Z');
  const dayOf = (date: string, withTemperature: number, withAmount: number): FmiNationalDay => ({
    day: Date.parse(date) / 86_400_000, stations: [], withTemperature, withAmount
  });

  it('wants 150 stations with a high and 135 with an amount for a day of the last three', () => {
    expect(isWholeFmiNationalDay(dayOf('2026-12-28', 150, 135), NOW)).toBe(true);
    expect(isWholeFmiNationalDay(dayOf('2026-12-28', 149, 171), NOW)).toBe(false);
    expect(isWholeFmiNationalDay(dayOf('2026-12-28', 187, 134), NOW)).toBe(false);
  });

  it('takes any numbers for a day before that', () => {
    expect(isWholeFmiNationalDay(dayOf('2026-12-26', 149, 134), NOW)).toBe(false);
    expect(isWholeFmiNationalDay(dayOf('2026-12-25', 149, 134), NOW)).toBe(true);
    expect(isWholeFmiNationalDay(dayOf('1961-02-10', 122, 420), NOW)).toBe(true);
  });
});

describe('the choice of stations', () => {
  const station = (stationId: string, latitude: number, more: object = {}): FmiNationalDay['stations'][number] => ({
    stationId, name: stationId, latitude, longitude: 25, elevationM: 50, hasTemperature: true, hasAmount: true, ...more
  });

  it('takes the four nearest for each product, after both limits', () => {
    const list = [
      station('1008', 60.21),
      station('1001', 60.01, { hasAmount: false }),
      station('1002', 60.02, { elevationM: 251 }),
      station('1003', 60.03, { elevationM: 250 }),
      station('1004', 60.04),
      station('1005', 60.05),
      station('1006', 60.06),
      station('1007', 60.2),
      station('1009', 60.3)
    ];
    const candidates = listFmiCandidates(list, 60, 25);
    expect(candidates.map(({ station: { stationId } }) => stationId)).toEqual(['1001', '1002', '1003', '1004', '1005', '1006', '1007', '1008']);
    expect(limitFmiCandidates(candidates, 50)).toEqual({
      temperature: ['1001', '1003', '1004', '1005'],
      precip: ['1003', '1004', '1005', '1006']
    });
  });

  it('never takes a station that measures only rain, not even as the only one', () => {
    const list = [station('1001', 60.01, { hasTemperature: false }), station('1002', 60.1)];
    expect(limitFmiCandidates(listFmiCandidates(list, 60, 25), 50)).toEqual({ temperature: ['1002'], precip: ['1002'] });
    expect(listFmiCandidates(list.slice(0, 1), 60, 25)).toEqual([]);
  });

  it('asks for the last day of the range, or the last due one when that is earlier', () => {
    const at = (time: string): number => Date.parse(`2026-12-29T${time}Z`);
    expect(fmiNationalDate('2026-12-28', at('11:59:59'))).toBe('2026-12-27');
    expect(fmiNationalDate('2026-12-28', at('12:00:00'))).toBe('2026-12-28');
    expect(fmiNationalDate('2026-12-20', at('07:00:00'))).toBe('2026-12-20');
    expect(fmiNationalDate('1961-02-28', at('07:00:00'))).toBe('1961-02-28');
  });
});

describe('the queries', () => {
  it('hold the days, and a box for the whole country only', () => {
    const common = {
      service: 'WFS', version: '2.0.0', request: 'getFeature',
      storedquery_id: 'fmi::observations::weather::daily::multipointcoverage',
      parameters: 'tmax,tmin,rrday,elevation'
    };
    expect(fmiNationalParams('1961-02-28')).toEqual({
      ...common, starttime: '1961-02-28T00:00:00Z', endtime: '1961-02-28T00:00:00Z', bbox: '19,59,32,71'
    });
    expect(fmiDailyParams({ stationIds: ['100968'], startDate: '1961-02-01', endDate: '1961-02-28' })).toEqual({
      ...common, starttime: '1961-02-01T00:00:00Z', endtime: '1961-02-28T00:00:00Z'
    });
  });

  it('take a number of four to eight digits as a station', () => {
    expect(['1234', '12345678'].every(isFmiStationId)).toBe(true);
    for (const id of ['123', '123456789', '12a4', '1234 ', '', 100968, undefined]) expect(isFmiStationId(id)).toBe(false);
  });
});
