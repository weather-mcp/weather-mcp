/**
 * French tide gauges (Shom, REFMAR): the pure module `src/utils/shomTideGauges.ts` and `ShomService`.
 *
 * The fixtures are the answers of 2027-01-01 07:32 UTC. `vi.mock('axios')` exposes only `default.create`; no socket.
 */

import { readFileSync } from 'node:fs';
import { describe, it, expect, beforeEach, afterEach, vi, type MockInstance } from 'vitest';

const { mockGet, mockCreate } = vi.hoisted(() => {
  const mockGet = vi.fn();
  return {
    mockGet,
    mockCreate: vi.fn((config: unknown) => ({ config, get: (...args: unknown[]) => mockGet(...args) })),
  };
});
vi.mock('axios', () => ({ default: { create: mockCreate } }));

import { CacheConfig } from '../../src/config/cache.js';
import { ShomService } from '../../src/services/shom.js';
import { Cache } from '../../src/utils/cache.js';
import { logger } from '../../src/utils/logger.js';
import { wasLogged } from '../../src/utils/loggedFailure.js';
import {
  formatShomBlock,
  isInShomDomain,
  isShomCountry,
  parseShomGauges,
  parseShomReadings,
  shomGaugesNear,
  shomLevelNow,
  shomReadingParams,
  type ShomGauge,
  type ShomReadings,
} from '../../src/utils/shomTideGauges.js';

const NOW = Date.parse('2027-01-01T07:33:00Z');
const MINUTE = 60_000;
const text = (name: string): string => readFileSync(new URL(`../fixtures/shom/${name}.txt`, import.meta.url), 'utf8');
const LIST = JSON.parse(readFileSync(new URL('../fixtures/shom/tidegauges.json', import.meta.url), 'utf8')) as unknown[];
const GAUGES = parseShomGauges(LIST).gauges;
const gauge = (id: string): ShomGauge => {
  const found = GAUGES.find((g) => g.id === id);
  if (found === undefined) throw new Error(`no gauge ${id}`);
  return found;
};
const BREST = gauge('3');

const HEADER = '# Station : BREST\n# Fuseau horaire : UTC\n# Référence verticale : zero_hydrographique\n# Unité : m\n# Date;Valeur;Source\n';
/** A file that arrives at `NOW`. */
const read = (body: unknown): ShomReadings => parseShomReadings(body, NOW);
/** Rows `[minutes before NOW, height text]`, oldest first. The file arrived 10 minutes later, so only the reader judges a future row. */
function answer(rows: Array<[number, string]>, header = HEADER): ShomReadings {
  const line = ([ago, height]: [number, string]): string => {
    const iso = new Date(NOW - ago * MINUTE).toISOString();
    return `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)} ${iso.slice(11, 19)};${height};1`;
  };
  return parseShomReadings(header + rows.map(line).join('\n'), NOW + 10 * MINUTE);
}

describe('the gauge list', () => {
  it('keeps the gauges of both networks and leaves out hidden, old and unlisted ones', () => {
    expect(LIST).toHaveLength(176);
    // 3 hidden, 16 old, and SENETOSA, which is in no network.
    expect(GAUGES).toHaveLength(156);
    for (const id of ['6283', '35', '792']) expect(GAUGES.some((g) => g.id === id)).toBe(false);
    expect(BREST).toEqual({ id: '3', name: 'BREST', latitude: 48.38290024, longitude: -4.49503994, network: 'RONIM', working: true });
    expect(gauge('749')).toMatchObject({ network: 'RONIM', working: false });
  });

  it.each<[string, unknown]>([
    ['text', ''],
    ['an object', { data: [] }],
    ['an empty list', []],
    ['no readable row', [{ shom_id: '3', name: 'BREST' }, null]],
    ['over the cap', Array.from({ length: 2_001 }, () => LIST[0])],
  ])('refuses %s', (_name, body) => {
    expect(() => parseShomGauges(body)).toThrow('Shom tide gauge service returned an unusable response');
  });

  it('uses a gauge that comes twice only when both rows name one place, in any order of the rows', () => {
    const [first, other] = LIST as Array<Record<string, unknown>>;
    const moved = { ...first, latitude: 10 };
    for (const change of [{ name: 'X' }, { longitude: 10 }, { reseau: 'REFMAR' }]) {
      expect(parseShomGauges([first, { ...first, ...change }, other]).gauges.map((g) => g.id)).toEqual(['6118']);
    }
    for (const rows of [[first, moved, other], [moved, first, other], [first, moved, first, other]]) {
      const { gauges, damagedRows } = parseShomGauges(rows);
      expect(gauges.some((g) => g.id === '300')).toBe(false);
      expect(damagedRows).toBe(rows.length - 2);
    }
    for (const rows of [[first, { ...first, state: 'KO' }], [{ ...first, state: 'KO' }, first]]) {
      expect(parseShomGauges(rows)).toMatchObject({ damagedRows: 1, gauges: [{ id: '300', working: false }] });
    }
  });

  it('never lets anything but digits into a request path', () => {
    const row = LIST[0] as Record<string, unknown>;
    expect(parseShomGauges([row, { ...row, shom_id: '3/../4' }, { ...row, shom_id: 4 }]).gauges).toHaveLength(1);
  });

  it('counts damaged rows apart from gauges that are left out on purpose', () => {
    expect(parseShomGauges(LIST).damagedRows).toBe(0);
    const [good] = LIST as Array<Record<string, unknown>>;
    const without = (key: string): Record<string, unknown> => ({ ...good, [key]: undefined });
    for (const row of [{ ...good, latitude: null }, { ...good, longitude: 181 }, without('shom_id'), without('name'), without('reseau'), null, 'x']) {
      expect(parseShomGauges([good, row])).toMatchObject({ damagedRows: 1, gauges: [{ id: '300' }] });
    }
    // Still used: its state is only an order of trying.
    expect(parseShomGauges([without('state')])).toMatchObject({ damagedRows: 1, gauges: [{ id: '300', working: false }] });
    for (const blank of ['', '  ']) {
      expect(parseShomGauges([good, { ...good, shom_id: '9', reseau: blank }])).toMatchObject({ damagedRows: 1, gauges: [{ id: '300' }] });
      expect(parseShomGauges([{ ...good, state: blank }])).toMatchObject({ damagedRows: 1, gauges: [{ id: '300', working: false }] });
    }
    for (const row of [{ ...good, state: 'OLD', latitude: null }, { ...good, state: 'HIDDEN' }, { ...good, reseau: null }, { ...good, reseau: 'OTHER' }]) {
      expect(parseShomGauges([good, row]).damagedRows).toBe(0);
    }
  });
});

describe('the gauges near a point', () => {
  it('asks the working gauges first, then the others, nearest first, four at most and within 25 km', () => {
    const near = shomGaugesNear(GAUGES, 43.1, 5.93);
    expect(near).toHaveLength(4);
    expect(near[0]?.gauge.name).toBe('TOULON');
    expect(near.slice(1).every((n) => !n.gauge.working)).toBe(true);
    expect(near.slice(1).map((n) => n.distanceKm)).toEqual(near.slice(1).map((n) => n.distanceKm).sort((a, b) => a - b));
    expect(shomGaugesNear(GAUGES, 48.8566, 2.3522)).toEqual([]);
  });

  it.each<[number, number]>([[24.999, 1], [25.001, 0], [25.9, 0]])('a gauge %d km away: %d', (km, count) => {
    // On the equator a distance is an arc of longitude, here with the mean radius of 6371 km.
    const one: ShomGauge = { id: '1', name: 'ONE', latitude: 0, longitude: (km / 6371) * (180 / Math.PI), network: 'RONIM', working: true };
    const near = shomGaugesNear([one], 0, 0);
    expect(near).toHaveLength(count);
    if (count === 1) expect(near[0]?.distanceKm).toBeCloseTo(km, 6);
  });
});

describe('the box and the country', () => {
  it.each<[string, number, number, boolean]>([
    ['Brest', 48.39, -4.49, true],
    ['Nouméa', -22.27, 166.44, true],
    ['Papeete', -17.53, -149.57, true],
    ['Mata-Utu', -13.28, -176.17, true],
    ['Saint-Pierre', 46.78, -56.17, true],
    ['Boston', 42.36, -71.06, false],
    ['Sydney', -33.87, 151.21, false],
  ])('%s', (_name, lat, lon, inside) => expect(isInShomDomain(lat, lon)).toBe(inside));

  it('is a positive test in any casing', () => {
    for (const code of ['fr', 'NC', 'pf', 'WF', 're', 'mc']) expect(isShomCountry(code)).toBe(true);
    for (const code of ['gb', 'vu', '', null, undefined, 5]) expect(isShomCountry(code)).toBe(false);
  });
});

describe('the readings', () => {
  it('reads Brest: height, change in the hour, operators and zero', () => {
    const readings = read(text('brest'));
    expect(readings).toMatchObject({ station: 'BREST', operators: 'Shom, Marine nationale', chartZero: true });
    expect(shomLevelNow(BREST, readings, NOW)).toEqual({
      timeMs: Date.parse('2027-01-01T07:29:00Z'),
      metres: 4.6199,
      changeMetres: expect.closeTo(BREST_CHANGE, 6) as number,
    });
  });

  it('takes the zero as the help document writes it', () => {
    expect(answer([], HEADER.replace('zero_hydrographique', 'Zéro hydrographique')).chartZero).toBe(true);
  });

  it('shows nothing for a gauge with an unknown zero, however good its values are', () => {
    const readings = read(text('hiva-oa-unknown-zero'));
    expect(readings.rows.length).toBeGreaterThan(100);
    expect(shomLevelNow(gauge('495'), readings, NOW)).toBeNull();
    expect(shomLevelNow(gauge('495'), { ...readings, chartZero: true }, NOW)).not.toBeNull();
  });

  it('shows nothing for a dry sensor that repeats one value', () => {
    const readings = read(text('cancale-stuck'));
    expect(readings.rows[readings.rows.length - 1]?.metres).toBe(5.825);
    expect(shomLevelNow(gauge('6438'), readings, NOW)).toBeNull();
  });

  it('still shows a slack tide of less than 30 minutes, and five equal rows far apart', () => {
    const flat = (n: number): Array<[number, string]> => Array.from({ length: n }, (_v, i) => [n - i, '1.00']);
    expect(shomLevelNow(BREST, answer(flat(30)), NOW)?.metres).toBe(1);
    expect(shomLevelNow(BREST, answer(flat(31)), NOW)).toBeNull();
    const apart = (...ago: number[]): Array<[number, string]> => ago.map((minutes) => [minutes, '1.00']);
    expect(shomLevelNow(BREST, answer(apart(37, 29, 21, 13, 5)), NOW)?.metres).toBe(1);
    expect(shomLevelNow(BREST, answer(apart(35, 29, 23, 17, 11, 5)), NOW)).toBeNull();
  });

  it('reads a header with no rows as a gauge that is silent', () => {
    const readings = read(text('no-rows'));
    expect(readings.rows).toEqual([]);
    expect(shomLevelNow({ ...BREST, name: 'SAINT-SERVAN' }, readings, NOW)).toBeNull();
  });

  it.each<[string, Array<[number, string]>, number | null]>([
    ['exactly 3 hours old', [[181, '1.20'], [180, '1.20']], 1.2],
    ['older than 3 hours', [[182, '1.20'], [181, '1.20']], null],
    ['5 minutes ahead', [[-4, '1.20'], [-5, '1.20']], 1.2],
    ['6 minutes ahead', [[-4, '1.20'], [-6, '1.20']], null],
    ['an empty newest value: no older one stands in', [[10, '1.20'], [9, '']], null],
    ['a newest value out of range', [[10, '1.20'], [9, '99.99']], null],
    ['two heights for the newest minute', [[10, '1.20'], [9, '1.20'], [9, '1.50']], null],
    ['a height below the zero', [[10, '-0.10'], [9, '-0.12']], -0.12],
  ])('%s', (_name, rows, expected) => {
    expect(shomLevelNow(BREST, answer(rows), NOW)?.metres ?? null).toBe(expected);
  });

  it('shows nothing when the answer is about another gauge', () => {
    expect(shomLevelNow(gauge('152'), read(text('brest')), NOW)).toBeNull();
  });

  it.each<[string, string, string, boolean]>([
    ['5 minutes after the receipt', '07:38:00', '1.2', true],
    ['a second more', '07:38:01', '1.2', false],
    ['a second more, with no height', '07:38:01', '', false],
  ])('a newest row %s', (_name, time, height, kept) => {
    // The newest row stands first: the order of the file says nothing.
    const body = `${HEADER}01/01/2027 ${time};${height};1\n01/01/2027 07:30:00;1.1;1`;
    if (kept) expect(read(body).rows).toHaveLength(2);
    else expect(() => read(body)).toThrow('Shom tide gauge service returned an unusable response');
  });

  it('has no change without a row about an hour before', () => {
    expect(shomLevelNow(BREST, answer([[85, '1.00'], [80, '1.00'], [75, '1.00'], [10, '1.20'], [9, '1.20']]), NOW)).toEqual({ timeMs: NOW - 9 * MINUTE, metres: 1.2 });
  });

  /** Good rows before the hour before and before the newest one, so that only the row under test decides. */
  const STEADY: Array<[number, string]> = [[78, '3.20'], [77, '3.30'], [76, '3.40'], [5, '4.00'], [4, '4.00']];
  it('has a change when the hour before is good', () => {
    expect(shomLevelNow(BREST, answer([...STEADY, [63, '3.50'], [3, '4.00']]), NOW)?.changeMetres).toBe(0.5);
  });

  it.each<[string, Array<[number, string]>]>([
    ['a height 1.51 m from the median before it', [[63, '4.81'], [3, '4.00']]],
    ['two heights, one order', [[63, '3.00'], [63, '6.00'], [3, '4.00']]],
    ['two heights, the other order', [[63, '6.00'], [63, '3.00'], [3, '4.00']]],
    ['two heights, and a good neighbour', [[64, '3.50'], [63, '3.00'], [63, '6.00'], [3, '4.00']]],
    ['one of two rows at the same distance', [[64, '3.00'], [62, ''], [3, '4.00']]],
    ['no height', [[64, '3.50'], [63, ''], [3, '4.00']]],
    ['a sensor that stood still around it', [...Array.from({ length: 31 }, (_v, i): [number, string] => [75 - i, '2.00']), [3, '4.00']]],
    ['a still sensor with one hole', [...Array.from({ length: 31 }, (_v, i): [number, string] => [75 - i, i === 15 ? '' : '2.00']), [3, '4.00']]],
  ])('keeps the level and leaves out the change when the hour before has %s', (_name, rows) => {
    expect(shomLevelNow(BREST, answer([...STEADY, ...rows]), NOW)).toEqual({ timeMs: NOW - 3 * MINUTE, metres: 4 });
  });

  it('shows Cancale again at its second value after the dry hours, with no change', () => {
    const back = `${text('cancale-stuck')}\n01/01/2027 06:30:00;5.95;1`;
    expect(shomLevelNow(gauge('6438'), read(back), NOW)).toBeNull();
    expect(shomLevelNow(gauge('6438'), read(`${back}\n01/01/2027 06:35:00;6.01;1`), NOW)).toEqual({ timeMs: Date.parse('2027-01-01T06:35:00Z'), metres: 6.01 });
  });

  describe.each([['before', 18], ['after', 19]] as const)('a second height %s the one of Cancale at 04:55', (_name, at) => {
    // 04:50 to 05:25: one height at seven other instants, 35 minutes long.
    const lines = text('cancale-stuck').split('\n').slice(0, 25);
    lines.splice(at, 0, '01/01/2027 04:55:00;6.000;1');

    it('does not hide that the sensor stands still', () => {
      expect(shomLevelNow(gauge('6438'), read(lines.join('\n')), NOW)).toBeNull();
    });

    it('gives the next value no change', () => {
      const readings = read([...lines, '01/01/2027 06:20:00;5.90;1', '01/01/2027 06:25:00;5.95;1'].join('\n'));
      expect(shomLevelNow(gauge('6438'), readings, NOW)).toEqual({ timeMs: Date.parse('2027-01-01T06:25:00Z'), metres: 5.95 });
    });
  });

  it('gives no change from a run of one height that the start of the answer cuts off', () => {
    const rows = (flat: number): Array<[number, string]> =>
      Array.from({ length: 76 }, (_v, i) => [240 - i, i >= flat && i < 20 ? '5.825' : (4 + i / 100).toFixed(3)]);
    expect(shomLevelNow(BREST, answer(rows(0)), NOW)).toEqual({ timeMs: NOW - 165 * MINUTE, metres: 4.75 });
    // The same height for 19 minutes, and another one before it: a slack tide, which has a change.
    expect(shomLevelNow(BREST, answer(rows(1)), NOW)?.changeMetres).toBeCloseTo(-1.075, 6);
  });

  it('gives no change from such a run of 30 minutes in four rows', () => {
    const rows = Array.from({ length: 10 }, (_v, i): [number, string] => [240 - 10 * i, i < 4 ? '5.0' : (4 + i / 100).toFixed(2)]);
    expect(shomLevelNow(BREST, answer(rows), NOW)).toEqual({ timeMs: NOW - 150 * MINUTE, metres: 4.09 });
  });

  describe('a height that jumps', () => {
    const at = (time: string, height: string): string => text('brest').replace(new RegExp(`(01/01/2027 ${time}:00);[\\d.]+;`), `$1;${height};`);

    it.each(['9.85', '0.000', '-0.5', '16.999'])('shows no level for a last value of %s at Brest', (height) => {
      expect(shomLevelNow(BREST, read(at('07:29', height)), NOW)).toBeNull();
    });

    it('leaves out the change for one in the hour before, and shows the level right after one', () => {
      expect(shomLevelNow(BREST, read(at('06:29', '9.85')), NOW)).toEqual({ timeMs: Date.parse('2027-01-01T07:29:00Z'), metres: 4.6199 });
      expect(shomLevelNow(BREST, read(at('07:28', '9.85')), NOW)?.changeMetres).toBeCloseTo(BREST_CHANGE, 6);
    });

    it.each<[string, Array<[number, string]>, number | null]>([
      ['1.49 m from the median', [[6, '2.00'], [5, '2.10'], [4, '9.00'], [3, '3.59']], 3.59],
      ['1.51 m from the median', [[6, '2.00'], [5, '2.10'], [4, '9.00'], [3, '3.61']], null],
      ['1.51 m below it', [[5, '2.10'], [3, '0.59']], null],
      ['between two heights, the mean of which counts', [[5, '2.00'], [4, '3.00'], [3, '3.99']], 3.99],
      ['the last height 15 minutes before', [[18, '2.00'], [3, '2.10']], 2.1],
      ['the last height 16 minutes before: nothing to judge it by', [[19, '2.00'], [3, '2.10']], null],
    ])('%s', (_name, rows, expected) => {
      expect(shomLevelNow(BREST, answer(rows), NOW)?.metres ?? null).toBe(expected);
    });

    it.each(['brest', 'noumea-numbo', 'hiva-oa-unknown-zero'])('refuses no row of %s but the first', (name) => {
      const all = read(text(name));
      const one: ShomGauge = { ...BREST, name: all.station };
      const levels = all.rows.map(({ timeMs }, i) => shomLevelNow(one, { ...all, chartZero: true, rows: all.rows.slice(0, i + 1) }, timeMs));
      expect(levels.flatMap((level, i) => (level === null ? [i] : []))).toEqual([0]);
    });

    it.each([1, 5, 10])('refuses no row of a tide of 14 m range with a row every %d minutes', (step) => {
      const tide = (minute: number): number => 7 + 7 * Math.sin((2 * Math.PI * minute) / 745);
      const steepest = 745;
      for (let end = steepest - 30; end <= steepest + 30; end++) {
        for (const spike of [null, -3, 17]) {
          const rows = Array.from({ length: 25 }, (_v, i) => {
            const minute = end - step * (24 - i);
            return { timeMs: NOW + (minute - end) * MINUTE, metres: spike !== null && i === 23 ? spike : tide(minute) };
          });
          const level = shomLevelNow(BREST, { station: 'BREST', chartZero: true, rows }, NOW);
          // At 10 minutes the false value is the only one to judge the next by: that one row is not shown.
          if (spike !== null && step === 10) expect(level).toBeNull();
          else expect(level?.metres).toBe(tide(end));
        }
      }
    });
  });

  it('gives one result for any order of the rows, also with three rows of one minute', () => {
    const times: Array<[number, string]> = [...STEADY, [63, '3.00'], [63, '6.00'], [63, '3.00'], [20, '4.10'], [3, '4.00'], [3, '4.00']];
    for (const rows of [times, [...times].reverse(), [...times.slice(1), ...times.slice(0, 1)]]) {
      expect(shomLevelNow(BREST, answer(rows), NOW)).toEqual({ timeMs: NOW - 3 * MINUTE, metres: 4 });
    }
  });

  it.each<[string, unknown]>([
    ['the error page', '<!DOCTYPE html>\n<html></html>'],
    ['an empty body', ''],
    ['parsed JSON', { data: [] }],
    ['another time zone', HEADER.replace('UTC', '+1')],
    ['another unit', HEADER.replace(': m', ': cm')],
    ['a day that does not exist', `${HEADER}31/02/2027 07:00:00;1.0;1`],
    ['a row of another source', `${HEADER}01/01/2027 07:00:00;1.0;6`],
    ['the header of Brest after the rows of Hiva Oa', `${text('hiva-oa-unknown-zero')}\n${text('brest').split('\n').slice(0, 14).join('\n')}\n`],
    ['two headers before the rows', `${HEADER.replace('BREST', 'HIVA_OA_UHSLC')}${HEADER}01/01/2027 07:00:00;1.0;1`],
    ['a second zero in the header', HEADER.replace('# Unité', '# Référence verticale : zero_instrumental_inconnu\n# Unité')],
  ])('refuses %s', (_name, body) => {
    expect(() => read(body)).toThrow('Shom tide gauge service returned an unusable response');
  });
});

/** 4.6199 at 07:29 minus the value at 06:29 in the fixture. */
const BREST_CHANGE = 4.6199 - Number(/01\/01\/2027 06:29:00;([\d.]+);1/.exec(text('brest'))?.[1]);

describe('the text', () => {
  it('prints the whole part, with the credit of the gauge\'s own network', () => {
    const near = { gauge: gauge('383'), distanceKm: 1.24, bearing: 45 };
    const level = { timeMs: NOW - 40 * MINUTE, metres: 0.558, changeMetres: -0.004 };
    expect(formatShomBlock(near, level, 'Shom', NOW, 'UTC').replace(/\u202f/g, ' ')).toBe(
      [
        '### Sea level now (French tide gauge)',
        '- **Gauge:** PAPEETE, 1.2 km (0.8 mi) NE of this point',
        '- **Operator:** Shom',
        '- **Sea level:** 0.56 m (1.8 ft) above chart zero',
        '- **Change in the hour before:** 0.00 m (0.0 ft)',
        '- **Observed:** Jan 1, 2027, 6:53 AM UTC (40 minutes ago)',
        '',
        "*Raw value that nobody has checked. It is a height above this gauge's chart zero (zéro hydrographique), not a water depth, and cannot be compared with heights from another zero, such as other tide heights in this answer. It is no tide prediction and no flood warning.*",
        '',
        '*Source: REFMAR. http://dx.doi.org/10.17183/REFMAR#PARTENAIRES (Shom; Licence Ouverte 2.0)*',
      ].join('\n')
    );
    const ronim = formatShomBlock({ ...near, gauge: gauge('659') }, { ...level, changeMetres: 0.5 }, undefined, NOW, 'UTC');
    expect(ronim).toContain('- **Gauge:** NOUMEA NUMBO, ');
    expect(ronim).toContain('- **Change in the hour before:** +0.50 m (+1.6 ft)');
    expect(ronim).toContain('*Source: REFMAR. http://dx.doi.org/10.17183/REFMAR#RONIM (Shom; Licence Ouverte 2.0)*');
    expect(ronim).not.toContain('Operator');
  });
});

describe('ShomService', () => {
  let warn: MockInstance;
  let set: MockInstance;
  const ok = (data: unknown) => Promise.resolve({ data, status: 200 });
  const service = (): ShomService => new ShomService({ minIntervalMs: 0 });

  beforeEach(() => {
    mockGet.mockReset();
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    set = vi.spyOn(Cache.prototype, 'set');
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('builds two bounded clients that never repeat a request', () => {
    mockCreate.mockClear();
    new ShomService();
    expect(
      mockCreate.mock.calls.map(([c]) => {
        const config = c as Record<string, unknown>;
        return [config.maxContentLength, config.maxRedirects, config.timeout, config.repeatOnReset];
      })
    ).toEqual([
      [262_144, 0, 10_000, false],
      [131_072, 0, 10_000, false],
    ]);
  });

  it('refuses a file with a future row when it arrives, so that the row is not the level of now a minute later', async () => {
    const ahead = `${text('brest')}\n01/01/2027 07:39:00;16.5;1`;
    mockGet.mockImplementationOnce(() => ok(ahead)).mockImplementation(() => ok(text('brest')));
    const shom = service();
    await expect(shom.getReadings('3')).rejects.toThrow('Shom tide gauge service returned an unusable response');
    expect(set).not.toHaveBeenCalled();
    expect(warn.mock.calls.map(([, fields]) => (fields as { code: string }).code)).toEqual(['UNUSABLE_BODY']);
    vi.setSystemTime(NOW + 60_000);
    expect(shomLevelNow(BREST, await shom.getReadings('3'), NOW + 60_000)?.metres).toBe(4.6199);
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('takes the clock of the answer, not that of the request', async () => {
    mockGet.mockImplementation(() => {
      vi.setSystemTime(NOW + 60_000);
      return ok(`${text('brest')}\n01/01/2027 07:39:00;4.7;1`);
    });
    expect((await service().getReadings('3')).rows).toHaveLength(read(text('brest')).rows.length + 1);
  });

  it('asks for the list with no place, and for 4 hours of one gauge, each once', async () => {
    const shom = service();
    mockGet.mockImplementation((url: string) => ok(url.endsWith('tidegauges') ? LIST : text('brest')));
    await shom.getGauges();
    await shom.getGauges();
    await shom.getReadings('3');
    await shom.getReadings('3');
    expect(mockGet.mock.calls).toEqual([
      ['https://services.data.shom.fr/maregraphie/service/tidegauges', { params: {} }],
      [
        'https://services.data.shom.fr/maregraphie/observation/txt/3',
        { params: { sources: 1, dtStart: '2027-01-01T03:33:00Z', dtEnd: '2027-01-01T07:33:00Z' } },
      ],
    ]);
    expect(set.mock.calls.map((call) => [call[0], call[2]])).toEqual([
      ['shom:gauges', CacheConfig.ttl.shomGauges],
      ['shom:readings:3', CacheConfig.ttl.shomReadings],
    ]);
    expect([CacheConfig.ttl.shomGauges, CacheConfig.ttl.shomReadings, CacheConfig.ttl.shomShortList]).toEqual([86_400_000, 300_000, 600_000]);
  });

  it('holds a short list for minutes only', async () => {
    mockGet.mockImplementation(() => ok(LIST.slice(0, 40)));
    await service().getGauges();
    expect(set.mock.calls[0]?.[2]).toBe(CacheConfig.ttl.shomShortList);
  });

  it('holds a list with a damaged row for minutes only, uses its good rows, and then reads the whole one', async () => {
    const damaged = (LIST as Array<Record<string, unknown>>).map((row) => (row.shom_id === '3' ? { ...row, latitude: null } : row));
    mockGet.mockImplementationOnce(() => ok(damaged)).mockImplementation(() => ok(LIST));
    const shom = service();
    expect(await shom.getGauges()).toHaveLength(155);
    expect(set.mock.calls[0]?.[2]).toBe(600_000);
    expect(warn.mock.calls).toEqual([
      ['Shom tide gauge list has damaged rows; held for a short time', { service: 'Shom', operation: 'getGauges', damagedRows: 1, securityEvent: false }],
    ]);
    vi.setSystemTime(NOW + 600_001);
    expect((await shom.getGauges()).some((g) => g.id === '3')).toBe(true);
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('starts its requests a second apart', async () => {
    vi.useRealTimers();
    const starts: number[] = [];
    mockGet.mockImplementation(() => {
      starts.push(performance.now());
      return ok(text('brest'));
    });
    const shom = new ShomService();
    await Promise.all([shom.getReadings('3'), shom.getReadings('4')]);
    expect((starts[1] ?? 0) - (starts[0] ?? 0)).toBeGreaterThanOrEqual(999);
  });

  describe('a caller whose wait ends', () => {
    let asked: string[];
    /** What is left of a wait that ends `ms` from now. */
    const waitOf = (ms: number): (() => number) => {
      const end = performance.now() + ms;
      return () => Math.max(0, end - performance.now());
    };
    beforeEach(() => {
      vi.useFakeTimers({ now: NOW });
      asked = [];
      mockGet.mockImplementation((path: string) => {
        asked.push(path.split('/').pop() ?? '');
        return ok(text('brest'));
      });
    });

    it('is refused at once when its turn comes too late, and takes no turn from the others', async () => {
      const shom = new ShomService();
      const wait = waitOf(12_000);
      const ids = Array.from({ length: 16 }, (_v, i) => String(100 + i));
      const failedAt: number[] = [];
      const start = performance.now();
      const all = ids.map((id) => shom.getReadings(id, wait).catch(() => void failedAt.push(performance.now() - start)));
      const patient = shom.getReadings('900');
      await vi.advanceTimersByTimeAsync(0);
      expect(failedAt).toEqual([0, 0, 0, 0]);
      await vi.advanceTimersByTimeAsync(11_999);
      expect(asked).toEqual(ids.slice(0, 12));
      await vi.advanceTimersByTimeAsync(1);
      expect(asked).toEqual([...ids.slice(0, 12), '900']);
      await Promise.all([...all, patient]);
    });

    it('starts no request after it, unless another caller still waits for the same gauge', async () => {
      const shom = new ShomService();
      let left = 12_000;
      await shom.getReadings('100');
      const gone = shom.getReadings('101', () => left).then(() => 'read', () => 'refused');
      const first = shom.getReadings('102', () => left);
      const second = shom.getReadings('102', waitOf(12_000));
      left = 0;
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await gone).toBe('refused');
      expect(asked).toEqual(['100', '102']);
      expect((await second).station).toBe('BREST');
      expect((await first).station).toBe('BREST');
    });

    it('holds for the list as well', async () => {
      const shom = new ShomService();
      await shom.getReadings('100');
      await expect(shom.getGauges(() => 1_000)).rejects.toThrow();
      expect(asked).toEqual(['100']);
    });
  });

  it.each<[string, () => Promise<unknown>, string]>([
    ['403', () => Promise.reject(Object.assign(new Error('x https://services.data.shom.fr/3'), { response: { status: 403 } })), 'Shom tide gauge service returned status 403'],
    ['500', () => Promise.reject(Object.assign(new Error('x'), { response: { status: 500 } })), 'Shom tide gauge server error (status 500)'],
    ['a timeout', () => Promise.reject(Object.assign(new Error('x'), { code: 'ECONNABORTED' })), 'Shom tide gauge request timed out'],
    ['the error page as a 200', () => ok('<html></html>'), 'Shom tide gauge service returned an unusable response'],
  ])('%s: fixed text, one warn, nothing cached', async (_name, reply, message) => {
    mockGet.mockImplementation(reply);
    const error = await service().getReadings('3').then(() => undefined, (e: unknown) => e as Error);
    expect(error?.message).toBe(message);
    expect(wasLogged(error)).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/https?:|BREST/);
    expect(set).not.toHaveBeenCalled();
  });
});

describe('the request window', () => {
  it('is 4 hours in whole minutes of UTC', () => {
    expect(shomReadingParams(NOW - 30_500)).toEqual({ sources: 1, dtStart: '2027-01-01T03:33:00Z', dtEnd: '2027-01-01T07:33:00Z' });
  });
});
