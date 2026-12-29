/**
 * The shared reader core of FMI's coverage answers. `fmi-observations.test.ts` holds the refusals that the
 * present readings met first; here are the other fields, the caller's own test of the time, the counts and the limits.
 */
import { describe, expect, it } from 'vitest';
import { parseFmiCoverage, type FmiCoverageSpec } from '../../src/utils/fmiCoverage.js';
import { parseFmiReadings } from '../../src/utils/fmiObservations.js';
import { DAILY_FIELDS, NO_STATION, fmiAnswerOf, kaisaniemi1944, type MadeRow } from '../helpers/fmiDailyFixture.js';

type Field = (typeof DAILY_FIELDS)[number];
const SPEC: FmiCoverageSpec<Field> = {
  fields: DAILY_FIELDS,
  maxRows: 10,
  maxBytes: 100_000,
  message: 'fixed text',
  isTimeText: (text) => /^-?\d{1,11}$/.test(text)
};
const PRESENT_TIME = (text: string): boolean => /^\d{9,11}$/.test(text);

const A = '60.17325 24.94703';
const B = '61.5 23.5';
const point = (id: string, at: string): { id: string; at: string } => ({ id, at });
const row = (at: string, time: string, ...values: string[]): MadeRow => ({ at, time, values: values.length > 0 ? values : ['2.0', '1.0', '-1.0', '9.0'] });

describe('parseFmiCoverage', () => {
  it('reads the recorded days of 1944: every time is negative', () => {
    const { rows, ...counts } = parseFmiCoverage(kaisaniemi1944(), { ...SPEC, maxRows: 17 });
    expect(counts).toEqual({ badTimeRows: 0, unlistedRows: 0, badPlaceRows: 0 });
    expect(rows).toHaveLength(17);
    expect(rows[0]).toEqual({
      stationId: '100971',
      name: 'Helsinki Kaisaniemi',
      latitude: 60.17325,
      longitude: 24.94703,
      timeMs: Date.parse('1944-12-25T00:00:00Z'),
      values: { tmax: 2.9, tmin: -0.8, rrday: 1.2, elevation: 9 }
    });
    expect(new Date(rows[16].timeMs).toISOString()).toBe('1945-01-10T00:00:00.000Z');
  });

  it('takes the fields in the order of the answer, and leaves a NaN out', () => {
    const body = fmiAnswerOf({
      points: [point('1', A)],
      rows: [row(A, '0', '9.0', 'NaN', '3.0', '-2.0')],
      fields: ['elevation', 'rrday', 'tmax', 'tmin']
    });
    expect(parseFmiCoverage(body, SPEC).rows[0].values).toEqual({ elevation: 9, tmax: 3, tmin: -2 });
  });

  it("asks the caller's own test of the time: a negative one, 0 and a short one", () => {
    const body = fmiAnswerOf({ points: [point('1', A)], rows: [row(A, '-86400'), row(A, '0'), row(A, '86400'), row(A, '1798243200')] });
    expect(parseFmiCoverage(body, SPEC).rows.map(({ timeMs }) => timeMs)).toEqual([-86_400_000, 0, 86_400_000, 1_798_243_200_000]);
    const present = parseFmiCoverage(body, { ...SPEC, isTimeText: PRESENT_TIME });
    expect(present.rows).toHaveLength(1);
    expect(present.badTimeRows).toBe(3);
  });

  it('counts each row that it leaves out, once, by its reason', () => {
    const good = row(A, '0');
    const read = (...rows: MadeRow[]): unknown => {
      const shared = '62.0 22.0';
      const points = [point('1', A), point('2', shared), point('3', shared), point('4', '95.0 24.0')];
      const { rows: kept, ...counts } = parseFmiCoverage(fmiAnswerOf({ points, rows: [good, ...rows] }), SPEC);
      expect(kept).toHaveLength(1);
      return counts;
    };
    expect(read(row(A, '12:00'))).toEqual({ badTimeRows: 1, unlistedRows: 0, badPlaceRows: 0 });
    expect(read(row(B, '0'))).toEqual({ badTimeRows: 0, unlistedRows: 1, badPlaceRows: 0 });
    expect(read(row('62.0 22.0', '0'))).toEqual({ badTimeRows: 0, unlistedRows: 1, badPlaceRows: 0 });
    expect(read(row('95.0 24.0', '0'))).toEqual({ badTimeRows: 0, unlistedRows: 0, badPlaceRows: 1 });
    // The time goes first.
    expect(read(row(B, 'x'), row('95.0 24.0', '1.5'))).toEqual({ badTimeRows: 2, unlistedRows: 0, badPlaceRows: 0 });
  });

  it('gives no row for the honest empty answer, and refuses one in which no row can be read', () => {
    expect(parseFmiCoverage(NO_STATION, SPEC)).toEqual({ rows: [], badTimeRows: 0, unlistedRows: 0, badPlaceRows: 0 });
    expect(() => parseFmiCoverage(fmiAnswerOf({ points: [point('1', A)], rows: [row(B, '0')] }), SPEC)).toThrow('fixed text');
  });

  it('takes the row limit and the byte limit, and refuses one more', () => {
    const rowsOf = (count: number): string =>
      fmiAnswerOf({ points: [point('1', A)], rows: Array.from({ length: count }, (_, i) => row(A, String(i))) });
    expect(parseFmiCoverage(rowsOf(10), SPEC).rows).toHaveLength(10);
    expect(() => parseFmiCoverage(rowsOf(11), SPEC)).toThrow('fixed text');
    const body = rowsOf(1);
    const bytes = Buffer.byteLength(body);
    expect(parseFmiCoverage(body, { ...SPEC, maxBytes: bytes }).rows).toHaveLength(1);
    expect(() => parseFmiCoverage(body, { ...SPEC, maxBytes: bytes - 1 })).toThrow('fixed text');
  });

  it('refuses other fields than the ones asked for', () => {
    for (const fields of [['tmax', 'tmin', 'rrday', 'snow'], ['tmax', 'tmin', 'rrday', 'rrday'], ['tmax', 'tmin', 'rrday']]) {
      const body = fmiAnswerOf({ points: [point('1', A)], rows: [row(A, '0', ...fields.map(() => '1.0'))], fields });
      expect(() => parseFmiCoverage(body, SPEC)).toThrow('fixed text');
    }
  });

  it('leaves the present readings on their own test: a row before 1973 is passed over there', () => {
    const fields = ['t2m', 'rh', 'ws_10min', 'wg_10min', 'wd_10min', 'r_1h', 'elevation'];
    const values = (t: string): string[] => [t, 'NaN', 'NaN', 'NaN', 'NaN', 'NaN', '9.0'];
    const body = fmiAnswerOf({
      points: [point('1', A), point('2', B)],
      rows: [row(A, '1798243200', ...values('1.5')), row(B, '-789523200', ...values('2.5'))],
      fields
    });
    expect(parseFmiReadings(body).map(({ stationId }) => stationId)).toEqual(['1']);
  });
});
