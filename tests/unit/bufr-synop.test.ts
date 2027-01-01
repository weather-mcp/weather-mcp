/**
 * The reader of BUFR station reports, against the values that ECMWF's ecCodes 2.50.2 read from the same bytes:
 * 193 recorded reports of 2026-12-30, about four from each country served, with every layout seen there, plain and compressed.
 */

import { describe, expect, it } from 'vitest';
import { decodeSynop, type SynopReport } from '../../src/utils/bufrSynop.js';
import { loadReports } from '../helpers/wis2Messages.js';

const ROWS = loadReports();
const bytes = (row: (typeof ROWS)[number]): Buffer => Buffer.from(row[1], 'base64');
const valuesOf = (r: SynopReport): (number | undefined)[] => [
  r.latitude, r.longitude, r.groundHeightM, r.temperatureK, r.dewPointK, r.humidityPct, r.windMps, r.windDirectionDeg
];
const all = (r: SynopReport | null): string => JSON.stringify(r && [r.observedAtMs, ...valuesOf(r), r.windPeriodMinutes]);
const of = (centre: string): Buffer => {
  const row = ROWS.find(([c]) => c === centre);
  if (row === undefined) throw new Error(`no report of ${centre}`);
  return bytes(row);
};
const isCompressed = (b: Buffer): boolean => (b[8 + b.readUIntBE(8, 3) + 6] & 64) !== 0;
/** A small generator with a fixed seed: the damage is the same in every run. */
function random(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor((state / 2_147_483_648) * below);
  };
}

describe('recorded reports', () => {
  it('holds reports of 50 services, with and without a temperature, in both forms', () => {
    expect(ROWS).toHaveLength(193);
    expect(new Set(ROWS.map(([centre]) => centre)).size).toBe(50);
    expect(ROWS.some((row) => row[6] === null)).toBe(true);
    expect(new Set(ROWS.map((row) => isCompressed(bytes(row))))).toEqual(new Set([false, true]));
  });

  it.each(ROWS.map((row, i) => [i, row[0], row] as const))('%i %s: the values are those of ecCodes', (_i, _centre, row) => {
    const report = decodeSynop(bytes(row));
    if (report === null) throw new Error('refused');
    expect(new Date(report.observedAtMs).toISOString()).toBe(row[2]);
    valuesOf(report).forEach((value, i) => {
      const expected = row[3 + i] as number | null;
      if (expected === null) expect(value).toBeUndefined();
      else expect(value).toBeCloseTo(expected, 4);
    });
  });

  it('the wind period is the one before the wind', () => {
    expect(decodeSynop(of('za-weathersa'))?.windPeriodMinutes).toBe(-10);
    expect(decodeSynop(of('co-ideam'))?.windPeriodMinutes).not.toBe(-10);
  });
});

describe('what is refused', () => {
  const good = of('za-weathersa');
  const changed = (change: (b: Buffer) => void): Buffer => {
    const copy = Buffer.from(good);
    change(copy);
    return copy;
  };
  const layoutAt = 8 + good.readUIntBE(8, 3);
  const dataAt = layoutAt + good.readUIntBE(layoutAt, 3);

  it('the untouched report is read', () => {
    expect(decodeSynop(good)).not.toBeNull();
  });

  it.each<[string, Buffer]>([
    ['nothing', Buffer.alloc(0)],
    ['no BUFR', changed((b) => b.write('GRIB'))],
    ['edition 3', changed((b) => { b[7] = 3; })],
    ['a stated length that is not the length', changed((b) => b.writeUIntBE(good.length + 1, 4, 3))],
    ['a byte too many at the end', Buffer.concat([good, Buffer.from([0])])],
    ['no end mark', changed((b) => { b[b.length - 1] = 0x36; })],
    ['two stations', changed((b) => b.writeUInt16BE(2, layoutAt + 4))],
    ['no station', changed((b) => b.writeUInt16BE(0, layoutAt + 4))],
    ['an unknown sequence', changed((b) => { b[layoutAt + 10] = 92; })],
    ['an unknown field', changed((b) => b.writeUInt16BE((12 << 8) | 250, layoutAt + 9))],
    ['a data length that does not fit', changed((b) => b.writeUIntBE(b.readUIntBE(dataAt, 3) - 1, dataAt, 3))]
  ])('%s', (_name, damaged) => {
    expect(decodeSynop(damaged)).toBeNull();
  });

  /** The report with `count` bytes put in or taken out just before the end mark, and lengths that fit. */
  const resized = (count: number): Buffer => {
    const end = good.length - 4;
    const body = count > 0 ? Buffer.concat([good.subarray(0, end), Buffer.alloc(count)]) : good.subarray(0, end + count);
    const copy = Buffer.concat([body, good.subarray(end)]);
    copy.writeUIntBE(copy.length, 4, 3);
    copy.writeUIntBE(good.readUIntBE(dataAt, 3) + count, dataAt, 3);
    return copy;
  };
  it('data that end early and data that are left over, with lengths that fit', () => {
    expect(decodeSynop(resized(0))).not.toBeNull();
    expect(decodeSynop(resized(-2))).toBeNull();
    expect(decodeSynop(resized(2))).toBeNull();
  });

  /** The report with more fields after its sequence and `count` zero bytes of data for them. */
  const withSuffix = (codes: number[], count: number): Buffer => {
    const at = layoutAt + 11;
    const list = Buffer.alloc(codes.length * 2);
    codes.forEach((code, i) => list.writeUInt16BE((Math.floor(code / 1000) << 8) | (code % 1000), i * 2));
    const end = good.length - 4;
    const copy = Buffer.concat([good.subarray(0, at), list, good.subarray(at, end), Buffer.alloc(count), good.subarray(end)]);
    copy.writeUIntBE(copy.length, 4, 3);
    copy.writeUIntBE(dataAt - layoutAt + list.length, layoutAt, 3);
    copy.writeUIntBE(good.readUIntBE(dataAt, 3) + count, dataAt + list.length, 3);
    return copy;
  };
  it('a second wind with another period does not change the period of the first', () => {
    const report = decodeSynop(withSuffix([4025, 11002], 3));
    expect(report).toEqual(decodeSynop(good));
    expect(report?.windPeriodMinutes).toBe(-10);
  });
  it('an unknown field at the end, whatever its width would be', () => {
    for (let count = 0; count < 5; count++) expect(decodeSynop(withSuffix([12250], count))).toBeNull();
  });

  it('a compressed report whose stations differ', () => {
    const report = ROWS.map(bytes).find(isCompressed);
    if (report === undefined) throw new Error('no compressed report');
    const at = 8 + report.readUIntBE(8, 3);
    const data = at + report.readUIntBE(at, 3) + 4;
    expect(decodeSynop(report)).not.toBeNull();
    // The six bits after the first field (4 bits) state a width.
    report[data] |= 0b0000_0100;
    expect(decodeSynop(report)).toBeNull();
  });

  it('a date that does not exist', () => {
    // Day 31 in the month 11: the fields stand 176 + 169 + 12 bits after the start of the data.
    const start = (dataAt + 4) * 8 + 164 + 179 + 12;
    const copy = changed((b) => {
      [1, 0, 1, 1, 0, 1, 1, 1, 1, 1].forEach((bit, i) => {
        const mask = 1 << (7 - ((start + i) & 7));
        b[(start + i) >> 3] = bit ? b[(start + i) >> 3] | mask : b[(start + i) >> 3] & ~mask;
      });
    });
    expect(decodeSynop(copy)).toBeNull();
  });
});

describe('damage', () => {
  it('60,000 damaged reports: never an exception, never long, and the hash is needed', () => {
    const next = random(1);
    let differ = 0;
    let slowestMs = 0;
    for (let i = 0; i < 60_000; i++) {
      const original = bytes(ROWS[next(ROWS.length)]);
      let copy = Buffer.from(original);
      const kind = next(3);
      if (kind === 0) copy[next(copy.length)] ^= 1 << next(8);
      else if (kind === 1) for (let n = next(8); n >= 0; n--) copy[next(copy.length)] = next(256);
      else copy = copy.subarray(0, next(copy.length));
      const start = performance.now();
      const report = decodeSynop(copy);
      slowestMs = Math.max(slowestMs, performance.now() - start);
      if (report !== null && all(report) !== all(decodeSynop(original))) differ++;
    }
    expect(slowestMs).toBeLessThan(500);
    // BUFR has no check of its own. This is why `wis2Observations.ts` compares the hash of the message first.
    expect(differ).toBeGreaterThan(0);
  });

  it('5,000 blocks of random bytes: nothing is read', () => {
    const next = random(2);
    for (let i = 0; i < 5_000; i++) {
      const block = Buffer.from(Array.from({ length: next(400) }, () => next(256)));
      expect(decodeSynop(block)).toBeNull();
    }
  });

  it('repeats that hold each other end', () => {
    // 1 repeat of 3 entries 255 times, which holds one of 1 entry 255 times: over the limit of fields.
    const layout = [0x43_00 + 255, 0x41_00 + 255, 0x0c65, 0x0c65];
    const section3 = Buffer.alloc(7 + layout.length * 2);
    section3.writeUIntBE(section3.length, 0, 3);
    section3.writeUInt16BE(1, 4);
    layout.forEach((code, i) => section3.writeUInt16BE(code, 7 + i * 2));
    const data = Buffer.alloc(200_000);
    data.writeUIntBE(data.length, 0, 3);
    const section1 = Buffer.alloc(22);
    section1.writeUIntBE(22, 0, 3);
    const head = Buffer.from('BUFR\0\0\0\x04', 'latin1');
    const report = Buffer.concat([head, section1, section3, data, Buffer.from('7777')]);
    report.writeUIntBE(report.length, 4, 3);
    const start = performance.now();
    expect(decodeSynop(report)).toBeNull();
    expect(performance.now() - start).toBeLessThan(500);
  });
});
