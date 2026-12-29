/**
 * RMI's daily station values (`src/utils/rmiDaily.ts`): the query, the station list, the days that are over, the runs of
 * zeros and what is refused. Bodies are the recordings of 2026-12-28 or say that they are made.
 */

import { describe, expect, it } from 'vitest';
import {
  RMI_DAILY_MAX_ROWS,
  RMI_ZERO_RUN_DAYS,
  RMI_ZERO_RUN_WET_DAYS,
  RMI_ZERO_RUN_WET_STATIONS,
  parseRmiDailyStations,
  parseRmiDailyValues,
  rmiDailyParams,
  rmiDailyRequest,
  type RmiDay
} from '../../src/utils/rmiDaily.js';
import {
  addDays,
  flagsOf,
  rmiAnswerOf,
  rmiCutAnswer,
  rmiDecember,
  rmiListOf,
  rmiRains,
  rmiRow,
  rmiStationList,
  type RmiFeature
} from '../helpers/rmiDailyFixture.js';

const RECORDED = Date.parse('2026-12-28T23:24:15Z');
const LATER = Date.parse('2027-06-01T12:00:00Z');
const REFUSED = 'Belgian daily station values returned an unusable response';

const daysOf = (features: RmiFeature[], code: number, at = LATER): RmiDay[] =>
  parseRmiDailyValues(rmiAnswerOf(features), at).get(String(code)) ?? [];
const amounts = (days: readonly RmiDay[]): Array<number | null> => days.map(({ precipMm }) => precipMm);
const within = (days: readonly RmiDay[], from: string, to: string): RmiDay[] => days.filter(({ date }) => date >= from && date <= to);

describe('the query', () => {
  it('has both dates always, 14 days on each side, and no station', () => {
    const request = rmiDailyRequest('2026-12-22', '2026-12-27');
    expect(request).toEqual({ firstDate: '2026-12-08', lastDate: '2027-01-10' });
    expect(rmiDailyParams(request ?? { firstDate: '', lastDate: '' })).toEqual({
      service: 'WFS',
      version: '2.0.0',
      request: 'GetFeature',
      outputFormat: 'application/json',
      typeNames: 'aws:aws_1day',
      count: 7000,
      propertyName: 'code,timestamp,temp_max,temp_min,precip_quantity,qc_flags',
      cql_filter: "timestamp >= '2026-12-08T00:00:00Z' AND timestamp < '2027-01-11T00:00:00Z'"
    });
  });

  it.each([
    ['2026-02-30', '2026-03-01'],
    ['2026-03-01', "2026-03-02' OR 1=1"],
    ['2026-03-02', '2026-03-01'],
    ['', '']
  ])('is not built for %j to %j', (from, to) => {
    expect(rmiDailyRequest(from, to)).toBeUndefined();
  });
});

describe('the station list', () => {
  it('keeps the 14 open stations with a height', () => {
    const stations = parseRmiDailyStations(rmiStationList(), RECORDED);
    expect(stations).toHaveLength(14);
    expect(stations.find(({ stationId }) => stationId === '6447')).toEqual({
      stationId: '6447', name: 'UCCLE', latitude: 50.797, longitude: 4.358, elevationM: 100.6
    });
  });

  it('is refused with fewer than 10 stations that are open and have a height', () => {
    expect(parseRmiDailyStations(rmiListOf(10), RECORDED)).toHaveLength(10);
    expect(() => parseRmiDailyStations(rmiListOf(9), RECORDED)).toThrow('Belgian daily station list returned an unusable response');
    const noHeight = rmiListOf(10);
    noHeight.features[3]!.properties.altitude = null;
    expect(() => parseRmiDailyStations(noHeight, RECORDED)).toThrow('unusable');
    const closed = rmiListOf(10);
    closed.features[3]!.properties.date_end = '2026-12-01T00:00:00Z';
    expect(() => parseRmiDailyStations(closed, RECORDED)).toThrow('unusable');
  });
});

describe('the recorded days', () => {
  const recorded = parseRmiDailyValues(rmiDecember(), RECORDED);
  const of = (code: number, from: string, to = '2026-12-31'): RmiDay[] => within(recorded.get(String(code)) ?? [], from, to);

  it('Uccle, 22 to 27 December 2026: the values that were read by hand, its 0 included', () => {
    const days = of(6447, '2026-12-22');
    expect(days.map(({ date }) => date)).toEqual(['2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25', '2026-12-26', '2026-12-27']);
    expect(days.map(({ high }) => high)).toEqual([7.36, 9.72, 12.56, 11.32, 10.29, 9.12]);
    expect(days.map(({ low }) => low)).toEqual([5.89, 4.8, 8.99, 9.4, 6.62, 4.34]);
    expect(amounts(days)).toEqual([4.29, 0.47, 1.67, 0.93, 1.36, 0]);
    expect(days.every((day) => day.unvalidatedTemperature && day.unvalidatedPrecip && !day.trace)).toBe(true);
  });

  it('Buzenol: its zeros from the 18th on are no value, validated or not, and the earlier ones stay', () => {
    expect(of(6484, '2026-12-14').map(({ date, precipMm }) => [date.slice(8), precipMm])).toEqual([
      ['14', 0], ['15', 0.12], ['16', 0], ['17', 0.14], ['18', null], ['19', null], ['20', null], ['21', null],
      ['22', null], ['23', null], ['24', null], ['25', null], ['26', null], ['27', null]
    ]);
    // RMI marks some of the dropped zeros as validated.
    const flags = rmiDecember().features
      .filter(({ properties }) => properties.code === 6484 && String(properties.timestamp) >= '2026-12-18')
      .map(({ properties }) => (JSON.parse(String(properties.qc_flags)) as { validated: { PRECIP_QUANTITY: boolean } }).validated.PRECIP_QUANTITY);
    expect(flags).toContain(true);
    // Its temperatures are not touched.
    expect(of(6484, '2026-12-18').every(({ high, low }) => high !== null && low !== null)).toBe(true);
  });

  it('reads validated values as validated', () => {
    const [first] = of(6447, '2026-12-01', '2026-12-01');
    expect(first).toMatchObject({ unvalidatedTemperature: false, unvalidatedPrecip: false });
  });
});

describe('days that are not over', () => {
  const at = (time: string): string[] =>
    (parseRmiDailyValues(
      rmiAnswerOf(['2026-12-26', '2026-12-27', '2026-12-28', '2026-12-29'].map((date) => rmiRow({ code: 6447, date }))),
      Date.parse(time)
    ).get('6447') ?? []).map(({ date }) => date);

  it.each([
    ['2026-12-28T23:24:00Z', '2026-12-27'],
    ['2026-12-29T00:30:00Z', '2026-12-27'],
    ['2026-12-29T00:59:59.999Z', '2026-12-27'],
    ['2026-12-29T01:00:00Z', '2026-12-28'],
    ['2026-12-29T23:59:59Z', '2026-12-28']
  ])('received at %s: the last day is %s', (time, last) => {
    expect(at(time).at(-1)).toBe(last);
    expect(at(time)[0]).toBe('2026-12-26');
  });

  it('an answer with unfinished days only is an answer with no day, not a refusal', () => {
    expect(parseRmiDailyValues(rmiAnswerOf([rmiRow({ code: 1, date: '2026-12-28' })]), RECORDED).size).toBe(0);
  });

  it('a zero of today does not make a run longer', () => {
    // Six zeros to the 27th and one on the unfinished 28th, rain at all others.
    const rows = [6447, ...Array.from({ length: 13 }, (_, i) => i + 1)].flatMap((code) =>
      rmiRains(code, '2026-12-22', Array.from({ length: 7 }, () => (code === 6447 ? 0 : 3)))
    );
    expect(amounts(daysOf(rows, 6447, RECORDED))).toEqual([0, 0, 0, 0, 0, 0]);
    expect(amounts(daysOf(rows, 6447, RECORDED + 86_400_000))).toEqual(Array(7).fill(null));
  });
});

describe('a run of zeros', () => {
  const FIRST = '2026-05-10';
  /** Station 1 with its amounts, and `others` more stations with `wet` mm on the first `wetDays` days, else 0.09 mm. */
  const run = (own: readonly unknown[], { others = 9, wetDays = 5, wet = 0.1 }: { others?: number; wetDays?: number; wet?: number } = {}): Array<number | null> => {
    const rest = Array.from({ length: others }, (_, i) =>
      rmiRains(i + 2, FIRST, own.map((_value, day) => (day < wetDays ? wet : 0.09)))
    ).flat();
    return amounts(daysOf([...rmiRains(1, FIRST, own), ...rest], 1));
  };
  const zeros = (count: number): number[] => Array.from({ length: count }, () => 0);
  const none = (count: number): null[] => Array.from({ length: count }, () => null);

  it('has the settled limits', () => {
    expect([RMI_ZERO_RUN_DAYS, RMI_ZERO_RUN_WET_DAYS, RMI_ZERO_RUN_WET_STATIONS]).toEqual([7, 5, 9]);
  });

  it.each<[string, Array<number | null>, Array<number | null>]>([
    ['7 days: none of them is a value', run(zeros(7)), none(7)],
    ['6 days stay', run(zeros(6), { wetDays: 6 }), zeros(6)],
    ['8 other stations with rain: they stay', run(zeros(10), { others: 8, wetDays: 10 }), zeros(10)],
    ['rain on 4 days only: they stay', run(zeros(10), { wetDays: 4 }), zeros(10)],
    ['0.09 mm at the others is not rain', run(zeros(10), { wetDays: 10, wet: 0.09 }), zeros(10)],
    ['ten dry days in the whole country stay', run(zeros(10), { wetDays: 0 }), zeros(10)],
    ['a missing value inside ends the run', run([0, 0, 0, 0, null, 0, 0, 0, 0], { wetDays: 9 }), [0, 0, 0, 0, null, 0, 0, 0, 0]],
    ['a small amount ends it too, and only the long part goes', run([0, 0, 0.03, ...zeros(7)], { wetDays: 10 }), [0, 0, 0.03, ...none(7)]]
  ])('%s', (_name, found, expected) => {
    expect(found).toEqual(expected);
  });

  it('a missing day ends it', () => {
    const rest = Array.from({ length: 9 }, (_, i) => rmiRains(i + 2, FIRST, Array(9).fill(2))).flat();
    const own = [...rmiRains(1, FIRST, zeros(4)), ...rmiRains(1, addDays(FIRST, 5), zeros(4))];
    expect(amounts(daysOf([...own, ...rest], 1))).toEqual(zeros(8));
  });

  it('is judged by the values as received, in whatever order the stations come', () => {
    // Two blocked gauges and eight with rain: each of the two lacks the ninth.
    const rows = [1, 2].flatMap((code) => rmiRains(code, FIRST, zeros(8)))
      .concat(Array.from({ length: 9 }, (_, i) => rmiRains(i + 3, FIRST, Array(8).fill(2))).flat());
    for (const order of [rows, [...rows].reverse()]) {
      expect([amounts(daysOf(order, 1)), amounts(daysOf(order, 2)), amounts(daysOf(order, 3))]).toEqual([none(8), none(8), Array(8).fill(2)]);
    }
  });
});

describe('rows', () => {
  const one = (over: Partial<Parameters<typeof rmiRow>[0]>): RmiDay[] => daysOf([rmiRow({ code: 6447, date: '2026-05-01', ...over })], 6447);

  it('drops what cannot be, and turns no missing value into 0', () => {
    expect(one({ high: null, low: null, rain: null })).toEqual([
      { date: '2026-05-01', high: null, low: null, precipMm: null, trace: false, unvalidatedTemperature: false, unvalidatedPrecip: false }
    ]);
    expect(one({ high: 1, low: 2, rain: 501 })[0]).toMatchObject({ high: null, low: null, precipMm: null });
  });

  it.each<[string, unknown, boolean, boolean]>([
    ['validated', flagsOf(true), false, false],
    ['not validated', flagsOf(false), true, true],
    ['the low alone is not', JSON.stringify({ validated: { TEMP_MAX: true, TEMP_MIN: false, PRECIP_QUANTITY: true } }), true, false],
    ['a word in place of true', JSON.stringify({ validated: { TEMP_MAX: 'true', TEMP_MIN: true, PRECIP_QUANTITY: 1 } }), true, true],
    ['a text that is no JSON', '{"validated":', true, true],
    ['null as JSON', 'null', true, true],
    ['no flags', null, true, true],
    ['an object, not a text', { validated: { TEMP_MAX: true, TEMP_MIN: true, PRECIP_QUANTITY: true } }, true, true]
  ])('flags: %s', (_name, flags, temperature, precip) => {
    expect(one({ flags })[0]).toMatchObject({ high: 7, unvalidatedTemperature: temperature, unvalidatedPrecip: precip });
  });

  it('two different rows of one day are no value, two equal ones are one', () => {
    const row = rmiRow({ code: 6447, date: '2026-05-01' });
    const other = rmiRow({ code: 6447, date: '2026-05-01', rain: 2 });
    expect(daysOf([row, row], 6447)).toHaveLength(1);
    expect(daysOf([row, row], 6447)[0]).toMatchObject({ high: 7, precipMm: 1 });
    for (const rows of [[row, other], [row, other, row], [row, row, other]]) {
      expect(daysOf(rows, 6447)).toEqual([
        { date: '2026-05-01', high: null, low: null, precipMm: null, trace: false, unvalidatedTemperature: false, unvalidatedPrecip: false }
      ]);
    }
  });

  it('leaves out rows that cannot be read, and sorts the days', () => {
    const bad = [
      { ...rmiRow({ code: 6447, date: '2026-02-30' }) },
      rmiRow({ code: 6447.5, date: '2026-05-01' }),
      rmiRow({ code: 6447, date: '2026-05-04', high: '7' }),
      { geometry: null, properties: { ...rmiRow({ code: 6447, date: '2026-05-05' }).properties, timestamp: '2026-05-05T06:00:00Z' } },
      { geometry: null, properties: { code: 6447, timestamp: '2026-05-06T00:00:00Z', temp_max: 1, temp_min: 0 } }
    ];
    const good = [rmiRow({ code: 6447, date: '2026-05-03' }), rmiRow({ code: 6447, date: '2026-05-02' })];
    expect(daysOf([...bad, ...good], 6447).map(({ date }) => date)).toEqual(['2026-05-02', '2026-05-03']);
    expect(() => parseRmiDailyValues(rmiAnswerOf(bad), LATER)).toThrow(REFUSED);
  });
});

describe('an answer that is refused', () => {
  const rows = (count: number): RmiFeature[] =>
    Array.from({ length: count }, (_, i) => rmiRow({ code: 1 + (i % 14), date: addDays('2025-01-01', Math.floor(i / 14)) }));

  it.each<[string, () => unknown]>([
    ['the recorded cut answer', rmiCutAnswer],
    ['fewer rows than it says', () => ({ ...rmiAnswerOf(rows(20)), numberMatched: 21 })],
    ['another count of returned rows', () => ({ ...rmiAnswerOf(rows(20)), numberReturned: 21 })],
    ['7,001 rows', () => rmiAnswerOf(rows(7_001))],
    ['no row', () => rmiAnswerOf([])],
    ['no list', () => ({ type: 'FeatureCollection' })],
    ['a web page', () => '<html></html>'],
    ['an empty body', () => '']
  ])('%s', (_name, body) => {
    expect(() => parseRmiDailyValues(body(), LATER)).toThrow(REFUSED);
  });

  it('7,000 rows pass', () => {
    expect(RMI_DAILY_MAX_ROWS).toBe(7_000);
    expect(parseRmiDailyValues(rmiAnswerOf(rows(7_000)), LATER).size).toBe(14);
  });
});
