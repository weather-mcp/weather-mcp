/**
 * The pure half of the Estonian station history (`src/utils/estonianDaily.ts`): the queries, the two parsers, which of two
 * published values counts, and the place of a station. Recordings of 2026-12-30, and rows that say that they are made.
 */
import { describe, expect, it } from 'vitest';
import {
  ESTONIAN_DAILY_LIST_UNUSABLE_MESSAGE,
  ESTONIAN_DAILY_UNUSABLE_MESSAGE,
  estonianDailyParams,
  estonianDaysParser,
  isEstonianStationId,
  limitEstonianCandidates,
  listEstonianCandidates,
  parseEstonianDailyStations,
  type EstonianDailyRequest
} from '../../src/utils/estonianDaily.js';
import { estonianFixture, estonianRow, type EstonianRow } from '../helpers/estonianDailyFixture.js';

const NOVEMBER = { stationId: 'AJVORU01', startDate: '2026-11-01', endDate: '2026-11-30' } as const;
const PRECIP: EstonianDailyRequest = { ...NOVEMBER, product: 'precip' };
const TEMPERATURE: EstonianDailyRequest = { ...NOVEMBER, product: 'temperature' };
/** The recorded list, repeated up to a number of rows. */
const stationRows = (length: number): EstonianRow[] => {
  const rows = estonianFixture('stations');
  return Array.from({ length }, (_, index) => rows[index % rows.length]!);
};

/** The recording has the rows of December too. */
const november = (name: 'voru-precip-2026-11-to-12' | 'voru-temperature-2026-11-to-12'): EstonianRow[] => estonianFixture(name).filter(({ kuu }) => kuu === 11);

describe('the query for the values', () => {
  it('names one station, its elements and whole months', () => {
    expect(estonianDailyParams({ ...PRECIP, startDate: '2026-10-20' })).toEqual({
      select: 'jaam_kood,aasta,kuu,paev,element_kood,vaartus,avaandmed_ts',
      jaam_kood: 'eq.AJVORU01', element_kood: 'in.(DPREC)', and: '(aasta.eq.2026,kuu.gte.10,kuu.lte.11)',
      order: 'avaandmed_ts.desc.nullslast', limit: 20_000
    });
    expect(estonianDailyParams({ ...TEMPERATURE, startDate: '2025-12-31', endDate: '2026-01-02' })).toMatchObject({
      element_kood: 'in.(DTAX,DTAN)',
      or: '(and(aasta.eq.2025,kuu.gte.12),and(aasta.gt.2025,aasta.lt.2026),and(aasta.eq.2026,kuu.lte.1))'
    });
  });

  it('takes a station code and nothing that could change the filter', () => {
    expect(['AJVORU01', 'AJV-MA01'].every(isEstonianStationId)).toBe(true);
    expect(['', 'ajvoru01', 'AJ,X01', 'AJ)01', 'AJ 01', 'AJ&A=1', 7, null].some(isEstonianStationId)).toBe(false);
  });
});

describe('the values', () => {
  const precip = (rows: EstonianRow[], request = PRECIP): Array<[string, number | null]> =>
    estonianDaysParser(request)(rows).map(({ date, precipMm }) => [date, precipMm]);

  it('November 2026 in Võru: the amounts published last, as the hourly gauge has them', () => {
    const days = precip(november('voru-precip-2026-11-to-12'));
    expect(days).toHaveLength(30);
    // First published as 1.1, 0.4, 1.2, 0.4, 0.3, 1.1 and 0.6 mm.
    expect(days.slice(2, 9).map(([, value]) => value)).toEqual([0.9, 0.3, 0.2, 0, 0, 0, 0]);
    expect(days.reduce((sum, [, value]) => sum + (value ?? 0), 0)).toBeCloseTo(20.8, 5);
  });

  it('November 2026 in Võru: high and low', () => {
    const days = estonianDaysParser(TEMPERATURE)(november('voru-temperature-2026-11-to-12'));
    expect(days).toHaveLength(30);
    expect(days.every(({ high, low, precipMm, trace }) => high !== null && low !== null && high >= low && precipMm === null && !trace)).toBe(true);
  });

  it('the later publication counts in any order, also when it takes the value away', () => {
    const early = estonianRow('AJVORU01', '2026-11-03', 'DPREC', 1.1, '2026-12-07T06:00:04+00:00');
    const late = estonianRow('AJVORU01', '2026-11-03', 'DPREC', 0.9, '2026-12-07T08:00:04+00:00');
    expect(precip([early, late])).toEqual([['2026-11-03', 0.9]]);
    expect(precip([late, early])).toEqual([['2026-11-03', 0.9]]);
    expect(precip([early, { ...late, vaartus: null }])).toEqual([['2026-11-03', null]]);
  });

  it('an answer cut at any row never shows a value beside a missing correction', () => {
    const whole = november('voru-precip-2026-11-to-12');
    const corrected = new Map(precip(whole));
    // The order of the query.
    const sent = [...whole].sort((a, b) => Date.parse(b.avaandmed_ts as string) - Date.parse(a.avaandmed_ts as string));
    for (let length = 0; length <= sent.length; length++) {
      for (const [date, value] of precip(sent.slice(0, length))) expect(value).toBe(corrected.get(date));
    }
  });

  it.each<[string, Array<[number, string]>, number | null]>([
    ['a stamp with no offset', [[1.1, '2026-12-07T06:00:04'], [0.9, '2026-12-07T08:00:04+00:00']], null],
    ['a day that does not exist', [[1.1, '2026-11-31T00:00:00Z'], [0.9, '2026-11-30T23:00:00Z']], null],
    ['two values within a millisecond', [[1.1, '2026-12-07T08:00:04.000001Z'], [0.9, '2026-12-07T08:00:04.000002Z']], null],
    ['one instant in two offsets', [[1.1, '2026-12-07T08:00:04Z'], [0.9, '2026-12-07T10:00:04+02:00']], null],
    ['a later instant with an earlier clock time', [[0.9, '2026-12-07T08:00:04Z'], [1.1, '2026-12-07T09:00:04+02:00']], 0.9],
    ['three rows, one with no stamp', [[1.1, '2026-12-07T06:00:04Z'], [0.9, '2026-12-07T08:00:04Z'], [0.5, '']], null],
    ['three rows, the last two in conflict', [[0.9, '2026-12-07T06:00:04Z'], [0.9, '2026-12-07T08:00:04Z'], [0.5, '2026-12-07T08:00:04Z']], null],
    ['three rows, the first two in conflict', [[1.1, '2026-12-07T06:00:04Z'], [0.5, '2026-12-07T06:00:04Z'], [0.9, '2026-12-07T08:00:04Z']], 0.9],
    ['equal values with unreadable stamps', [[0.9, ''], [0.9, 'soon'], [0.9, '2026-12-07T08:00:04Z']], 0.9]
  ])('%s, in every order of the rows', (_name, published, expected) => {
    const rows = published.map(([value, stamp]) => estonianRow('AJVORU01', '2026-11-03', 'DPREC', value, stamp));
    const [a, b, c] = rows;
    const orders = c ? [[a, b, c], [a, c, b], [b, a, c], [b, c, a], [c, a, b], [c, b, a]] : [[a, b], [b, a]];
    for (const order of orders) expect(precip(order as EstonianRow[])).toEqual([['2026-11-03', expected]]);
  });

  it('two different values with one stamp, or with none, are no value, and equal ones stand', () => {
    for (const stamp of ['2026-12-07T06:00:04+00:00', null, 'soon']) {
      const one = estonianRow('AJVORU01', '2026-11-03', 'DPREC', 1.1, stamp);
      expect(precip([one, one])).toEqual([['2026-11-03', 1.1]]);
      expect(precip([one, { ...one, vaartus: 0.9 }])).toEqual([['2026-11-03', null]]);
    }
  });

  it('null, a negative amount and a low above the high are no value', () => {
    expect(precip([estonianRow('AJVORU01', '2026-11-03', 'DPREC', null)])).toEqual([['2026-11-03', null]]);
    expect(precip([estonianRow('AJVORU01', '2026-11-03', 'DPREC', -1)])).toEqual([['2026-11-03', null]]);
    const [day] = estonianDaysParser(TEMPERATURE)([
      estonianRow('AJVORU01', '2026-11-03', 'DTAX', 2), estonianRow('AJVORU01', '2026-11-03', 'DTAN', 4)
    ]);
    expect(day).toMatchObject({ high: null, low: null });
  });

  it('leaves the other days of the months out, and an empty list is an answer', () => {
    const rows = ['2026-11-01', '2026-11-05', '2026-11-30'].map((date) => estonianRow('AJVORU01', date, 'DPREC', 1));
    expect(precip(rows, { ...PRECIP, startDate: '2026-11-02', endDate: '2026-11-29' })).toEqual([['2026-11-05', 1]]);
    expect(precip([])).toEqual([]);
  });

  it.each<[string, unknown]>([
    ['another station', [estonianRow('AJTART01', '2026-11-03', 'DPREC', 1)]],
    ['another element', [estonianRow('AJVORU01', '2026-11-03', 'DTAX', 1)]],
    ['another month', [estonianRow('AJVORU01', '2026-10-31', 'DPREC', 1)]],
    ['a date that does not exist', [estonianRow('AJVORU01', '2026-11-31', 'DPREC', 1)]],
    ['a text for a number', [estonianRow('AJVORU01', '2026-11-03', 'DPREC', '1.0')]],
    ['a row with no value', [{ ...estonianRow('AJVORU01', '2026-11-03', 'DPREC', 1), vaartus: undefined }]],
    ['no list', { message: 'no' }],
    ['a list that can be cut', Array.from({ length: 20_000 }, () => estonianRow('AJVORU01', '2026-11-03', 'DPREC', 1))]
  ])('refuses %s', (_name, body) => {
    expect(() => estonianDaysParser(PRECIP)(body)).toThrow(ESTONIAN_DAILY_UNUSABLE_MESSAGE);
  });
});

it('19,999 rows are read by both parsers', () => {
  expect(estonianDaysParser(PRECIP)(Array.from({ length: 19_999 }, () => estonianRow('AJVORU01', '2026-11-03', 'DPREC', 1)))).toHaveLength(1);
  expect(parseEstonianDailyStations(stationRows(19_999)).stations).toHaveLength(25);
});

describe('the stations', () => {
  const list = parseEstonianDailyStations(estonianFixture('stations'));
  const at = (latitude: number, longitude: number, from: string, to: string): string[] =>
    listEstonianCandidates(list.stations, latitude, longitude, from, to).map(({ station }) => station.stationId);

  it('25 of them, with every place', () => {
    expect(list.isWhole).toBe(true);
    expect(list.stations).toHaveLength(25);
    expect(list.stations.find(({ stationId }) => stationId === 'AJPARN01')?.places).toHaveLength(3);
  });

  it('a station has the place of the range, and none when it moved within it or did not measure', () => {
    const parnu = (from: string, to: string): number | undefined =>
      listEstonianCandidates(list.stations, 58.386, 24.497, from, to)[0]?.station.elevationM;
    expect(parnu('2018-03-01', '2018-03-31')).toBe(11.89);
    expect(parnu('2018-04-01', '2018-04-30')).toBe(1.5);
    expect(parnu('2018-03-15', '2018-04-15')).toBeUndefined();
    // Kunda moved 0.46 km, which is under the limit.
    expect(at(59.52, 26.54, '2013-10-15', '2013-11-15')).toEqual(['AJKUND01']);
    expect(at(59.377, 28.19, '2012-01-01', '2012-01-31')).toEqual([]);
    expect(at(59.377, 28.19, '2014-01-01', '2014-01-31')).toEqual(['AJNARV01']);
  });

  it('a list cut at any row leaves a station out rather than give it a wrong place', () => {
    const sent = estonianFixture('stations').sort((a, b) => ((a.jaam_periood_algus as string) < (b.jaam_periood_algus as string) ? -1 : 1));
    const placesFor = (rows: EstonianRow[], from: string, to: string): Map<string, string> =>
      new Map(listEstonianCandidates(parseEstonianDailyStations(rows).stations, 58.386, 24.497, from, to).map(({ station }) => [station.stationId, JSON.stringify(station)]));
    for (const [from, to] of [['2018-03-01', '2018-03-31'], ['2018-03-15', '2018-04-15'], ['2018-04-01', '2018-04-30']] as const) {
      const whole = placesFor(sent, from, to);
      for (let length = 20; length < sent.length; length++) {
        for (const [id, place] of placesFor(sent.slice(0, length), from, to)) expect(place).toBe(whole.get(id));
      }
    }
  });

  it('leaves out stations far above or below the point', () => {
    const candidates = listEstonianCandidates(list.stations, 57.834, 27.019, '2026-11-01', '2026-11-30');
    expect(limitEstonianCandidates(candidates, 82)).toHaveLength(1);
    expect(limitEstonianCandidates(candidates, 300)).toEqual([]);
  });

  it('a station with a damaged row is left out whole, and the list is then not whole', () => {
    for (const damage of [{ laiuskraad: null }, { korgus_merepinnast_m: '1.5' }, { jaam_periood_lopp: null }, { jaam_nimi: '' }]) {
      const rows = estonianFixture('stations');
      const index = rows.findIndex((row) => row.jaam_kood === 'AJPARN01');
      rows[index] = { ...rows[index], ...damage };
      const damaged = parseEstonianDailyStations(rows);
      expect(damaged.isWhole).toBe(false);
      expect(damaged.stations.map(({ stationId }) => stationId)).not.toContain('AJPARN01');
      expect(damaged.stations).toHaveLength(24);
    }
  });

  it.each<[string, unknown]>([
    ['no list', {}],
    ['an empty list', []],
    ['a list that can be cut', stationRows(20_000)],
    ['a short list', estonianFixture('stations').slice(0, 12)],
    ['a row with no station code', [...estonianFixture('stations'), { ...estonianFixture('stations')[0], jaam_kood: 'AJ,X' }]]
  ])('refuses %s', (_name, body) => {
    expect(() => parseEstonianDailyStations(body)).toThrow(ESTONIAN_DAILY_LIST_UNUSABLE_MESSAGE);
  });
});
