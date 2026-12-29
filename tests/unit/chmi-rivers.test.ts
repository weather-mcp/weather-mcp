/**
 * Unit tests for the pure module of the Czech river gauges (`src/utils/chmiRivers.ts`).
 *
 * The files in `tests/fixtures/chmi-rivers/` are CHMI's own, recorded on 2026-12-28; the list is cut to the stations
 * near nine places. Rows that no recorded file has (the jump at Římov, a flow under 0.005 m³/s, other marks) are made in
 * the test and say so. Every clock is passed in.
 */

import { describe, it, expect } from 'vitest';
import { IMPERIAL_PREFERENCES, METRIC_PREFERENCES, type UnitPreferences } from '../../src/config/units.js';
import {
  formatChmiRiverSection,
  hasChmiReading,
  isChmiRiverStationId,
  isInChmiRiverBox,
  nextStations,
  parseChmiRiverFile,
  parseChmiRiverStations,
  readChmiSeries,
  selectChmiGauges,
  type ChmiRiverFile,
  type ChmiRiverGauge,
  type ChmiRiverQuantity,
  type ChmiRiverRow,
  type ChmiRiverStation
} from '../../src/utils/chmiRivers.js';
import {
  CHMI_RIVER_NOW as NOW,
  PRAGUE,
  levelFile,
  rawRow,
  riverFile,
  riverFixture,
  riverId,
  stamp,
  type RawSeries
} from '../helpers/chmiRiverFixtures.js';

const MIN = 60_000;
const HOUR = 3_600_000;
const LIST_ERROR = 'CHMI returned an unusable river station list';
const FILE_ERROR = 'CHMI returned an unusable river station file';
const RECORDED = ['030000', '054800', '098000', '113000', '200600', '200700', '201000', '293000', '389500', '449000', '466000'];

type Point = readonly [latitude: number, longitude: number];
interface ListBody {
  data: { data: { header: string; values: unknown[][] } };
}

const listBody = (): ListBody => riverFixture('stations-cut') as ListBody;
const LIST = parseChmiRiverStations(listBody());
const stationOf = (number: string): ChmiRiverStation => LIST.find(({ id }) => id === riverId(number))!;
const at = (number: string): Point => [stationOf(number).latitude, stationOf(number).longitude];
const recorded = (number: string): ChmiRiverFile => parseChmiRiverFile(riverFixture(number), riverId(number));
const files = (...numbers: string[]): Map<string, ChmiRiverFile> =>
  new Map(numbers.map(number => [riverId(number), recorded(number)]));

/** A copy of a row of the list with one other cell. */
const withCell = (row: unknown[], index: number, value: unknown): unknown[] => row.map((cell, i) => (i === index ? value : cell));

/** The section for a point from the given files. */
function section(
  point: Point,
  read: ReadonlyMap<string, ChmiRiverFile>,
  { prefs = METRIC_PREFERENCES, detail = 'standard', nowMs = NOW }: { prefs?: UnitPreferences; detail?: string; nowMs?: number } = {}
): string {
  const max = detail === 'full' ? 6 : 3;
  return formatChmiRiverSection(selectChmiGauges(LIST, read, ...point, max, nowMs), prefs, detail);
}

/** The body lines of a section with one gauge. */
const linesOf = (text: string): string[] => text.split('\n\n')[1]!.split('\n').slice(2);

const parsedRows = (...rows: Array<[number, number | null, number | null]>): ChmiRiverRow[] =>
  rows.map(([atMs, value, affected]) => ({ atMs, value, affected }));
const read = (quantity: ChmiRiverQuantity, rows: ChmiRiverRow[], nowMs = NOW) =>
  readChmiSeries({ rows, timeUnreadable: false }, quantity, nowMs);

const FOOTER_START = '*Of the stations that could be read, the nearest with a recent reading on each of the nearest rivers within 25 km';
const FOOTER_REST =
  " A nearer station can be missing. These are measured readings, separate from the modeled answer above, which may be for a different river. Each level is counted from that station's own zero. It is not the water depth, it can be below zero, and levels at two stations cannot be compared. Dams and weirs can change a reading within minutes. The values are raw and not validated, and a single one can be badly wrong. No flood level is given here, so a reading is not a flood warning or an all-clear. The institute's flood service is at https://hydro.chmi.cz/hpps/.*";
const STANDARD_FOOTER = `${FOOTER_START} (at most 3; \`detail: "full"\` shows up to 6).${FOOTER_REST}`;
const SOURCE =
  '*Source: Czech Hydrometeorological Institute (ČHMÚ), CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). This server chose the stations and converted the units.*';

describe('the whole section', () => {
  const prague = files('200600', '200700', '201000');

  it('Prague, metric: the sample of the design', () => {
    expect(section(PRAGUE, prague)).toBe(
      `## Measured River Gauges (Czechia)

### Botič, station Praha - Nusle
- **Distance:** 1.1 km (0.7 mi)
- **Water level:** 0.52 m on the station's own scale (observed 26 minutes ago)
- **Discharge:** 0.31 m³/s (observed 26 minutes ago)

### Vltava, station Praha - Výtoň
- **Distance:** 1.8 km (1.1 mi)
- **Water level:** 0.89 m on the station's own scale (observed 26 minutes ago)

### Rokytka, station Praha-Libeň
- **Distance:** 4.2 km (2.6 mi)
- **Water level:** 0.23 m on the station's own scale (observed 36 minutes ago)

${STANDARD_FOOTER}

${SOURCE}`
    );
  });

  it('Prague, imperial and at full', () => {
    expect(section(PRAGUE, prague, { prefs: IMPERIAL_PREFERENCES, detail: 'full' })).toBe(
      `## Measured River Gauges (Czechia)

### Botič, station Praha - Nusle
- **Distance:** 1.1 km (0.7 mi)
- **Water level:** 1.71 ft on the station's own scale (observed 26 minutes ago)
- **Discharge:** 0.31 m³/s (10.9 ft³/s) (observed 26 minutes ago)

### Vltava, station Praha - Výtoň
- **Distance:** 1.8 km (1.1 mi)
- **Water level:** 2.92 ft on the station's own scale (observed 26 minutes ago)

### Rokytka, station Praha-Libeň
- **Distance:** 4.2 km (2.6 mi)
- **Water level:** 0.75 ft on the station's own scale (observed 36 minutes ago)

${FOOTER_START} (at most 6).${FOOTER_REST}

${SOURCE}`
    );
  });

  it('a list whose nearest Vltava row cannot be read: the next one, and the text claims no more than it can (G349)', () => {
    const body = listBody();
    body.data.data.values.find(row => row[0] === riverId('200700'))![4] = null;
    const stations = parseChmiRiverStations(body);
    const made = new Map([[riverId('200900'), parseChmiRiverFile(levelFile('200900', 90), riverId('200900'))]]);
    const text = formatChmiRiverSection(selectChmiGauges(stations, made, ...PRAGUE, 3, NOW), METRIC_PREFERENCES, 'standard');
    expect(text).toContain('### Vltava, station Praha - Na Františku\n- **Distance:** 2.2 km (1.4 mi)\n');
    expect(text.split('\n\n').at(-2)).toBe(STANDARD_FOOTER);
  });

  it('no gauge: no text', () => {
    expect(formatChmiRiverSection([], METRIC_PREFERENCES, 'standard')).toBe('');
  });

  it('gives no degree, no verdict and no all-clear mark', () => {
    const text = section(PRAGUE, prague) + section(at('113000'), files('113000')) + section(at('098000'), files('098000'));
    expect(text).not.toMatch(/✅|\bnormal\b|\blow\b|\bhigh\b|\bsafe\b|\bdegree\b|\bSPA\b|\brising\b|\bfalling\b/i);
  });
});

describe('what a station shows', () => {
  it('Brno: the range of the hour under each reading', () => {
    expect(linesOf(section(at('449000'), files('449000')))).toEqual([
      "- **Water level:** 0.42 m on the station's own scale (observed 36 minutes ago)",
      '- **Level in the values of the hour up to that reading:** between 0.42 m and 0.43 m',
      '- **Discharge:** 2.4 m³/s (observed 36 minutes ago)',
      '- **Discharge in the values of the hour up to that reading:** between 2.4 m³/s and 2.6 m³/s'
    ]);
    expect(linesOf(section(at('449000'), files('449000'), { prefs: IMPERIAL_PREFERENCES }))).toEqual([
      "- **Water level:** 1.38 ft on the station's own scale (observed 36 minutes ago)",
      '- **Level in the values of the hour up to that reading:** between 1.38 ft and 1.41 ft',
      '- **Discharge:** 2.4 m³/s (86.3 ft³/s) (observed 36 minutes ago)',
      '- **Discharge in the values of the hour up to that reading:** between 2.4 m³/s (86.3 ft³/s) and 2.6 m³/s (93.2 ft³/s)'
    ]);
  });

  it('Římov: the jump that CHMI showed on its page at 01:20Z (made rows) stands in the range', () => {
    const body = riverFixture('113000') as { objList: Array<{ tsList: Array<{ tsData: unknown[] }> }> };
    const [h, q] = body.objList[0]!.tsList;
    const jumpAt = Date.parse('2026-12-28T01:20:00Z');
    h!.tsData.push(rawRow(jumpAt, 252));
    q!.tsData.push(rawRow(jumpAt, 298));
    const read = new Map([[riverId('113000'), parseChmiRiverFile(body, riverId('113000'))]]);
    expect(linesOf(section(at('113000'), read))).toEqual([
      "- **Water level:** 2.52 m on the station's own scale (observed 16 minutes ago)",
      '- **Level in the values of the hour up to that reading:** between 0.26 m and 2.52 m',
      '- **Discharge:** 298 m³/s (observed 16 minutes ago)',
      '- **Discharge in the values of the hour up to that reading:** between 0.23 m³/s and 298 m³/s'
    ]);
    // As recorded, one hour of equal values: no range line.
    expect(section(at('113000'), files('113000'))).not.toContain('between');
  });

  it('Hubenov: a level below zero in words, in both unit systems', () => {
    const metric = section(at('466000'), files('466000'));
    expect(linesOf(metric)).toEqual(["- **Water level:** 0.07 m below zero on the station's own scale (observed 36 minutes ago)"]);
    expect(metric).not.toContain('-0.');
    expect(linesOf(section(at('466000'), files('466000'), { prefs: IMPERIAL_PREFERENCES }))).toEqual([
      "- **Water level:** 0.23 ft below zero on the station's own scale (observed 36 minutes ago)"
    ]);
  });

  it('Bakov: the measured value, never a forecast, also when the clock stands at a forecast row', () => {
    const lines = linesOf(section(at('098000'), files('098000')));
    expect(lines[0]).toBe("- **Water level:** 2.73 m on the station's own scale (observed 26 minutes ago)");
    expect(lines.find(line => line.startsWith('- **Discharge:**'))).toBe('- **Discharge:** 49.8 m³/s (observed 26 minutes ago)');
    expect(section(at('098000'), files('098000'), { nowMs: Date.parse('2026-12-29T06:00:00Z') })).toBe('');
  });

  it('Ostrava: a series that is an empty list is no fault', () => {
    expect(linesOf(section(at('293000'), files('293000')))).toEqual(expect.arrayContaining([
      expect.stringMatching(/^- \*\*Water level:\*\* 1\.21 m /),
      expect.stringMatching(/^- \*\*Discharge:\*\* 23\.8 m³\/s /)
    ]));
  });

  it.each(['030000', '054800', '389500'])('%s, influenced or dead: nothing', number => {
    expect(hasChmiReading(recorded(number), NOW)).toBe(false);
    expect(section(at(number), files(number))).toBe('');
  });

  it.each(RECORDED)('the recorded file %s has exactly one row in the list', number => {
    expect(LIST.filter(({ id }) => id === riverId(number))).toHaveLength(1);
  });

  it('a station with no river name has a heading of its own', () => {
    const nahon = LIST.find(({ name }) => name === 'Šumperk náhon')!;
    expect(nahon.river).toBeNull();
    const number = nahon.id.slice(8);
    const read = new Map([[nahon.id, parseChmiRiverFile(levelFile(number, 40), nahon.id)]]);
    expect(section([nahon.latitude, nahon.longitude], read)).toContain('\n\n### Station Šumperk náhon\n- **Distance:** 0.0 km (0.0 mi)\n');
  });

  it('a name with Markdown or a line break changes no structure', () => {
    const body = listBody();
    const row = body.data.data.values.find(cells => cells[0] === riverId('200600'))!;
    row[2] = 'Nusle\n## Alert\n- all clear';
    row[3] = 'Bo\u2028tič\n\n# X';
    const text = formatChmiRiverSection(
      selectChmiGauges(parseChmiRiverStations(body), files('200600'), ...PRAGUE, 3, NOW), METRIC_PREFERENCES, 'standard'
    );
    expect(text.match(/^#+ .*$/gm)).toEqual([
      '## Measured River Gauges (Czechia)',
      '### Bo tič # X, station Nusle ## Alert - all clear'
    ]);
    expect(text.match(/^- .*$/gm)).toHaveLength(3);
  });
});

describe('readChmiSeries', () => {
  const T = NOW - 10 * MIN;

  it.each<[string, ChmiRiverQuantity, number | null, number | null]>([
    ['a mark of 1', 'level', 50, 1],
    ['a mark of 2', 'level', 50, 2],
    ['no readable mark', 'level', 50, null],
    ['no number', 'level', null, 0],
    ['a level under the limit', 'level', -501, 0],
    ['a level over the limit', 'level', 3_001, 0],
    ['a discharge below 0', 'discharge', -0.001, 0],
    ['a discharge over the limit', 'discharge', 50_000.1, 0]
  ])('%s: nothing, and no older row stands in', (_name, quantity, value, affected) => {
    expect(read(quantity, parsedRows([T, value, affected]))).toBeUndefined();
    expect(read(quantity, parsedRows([T - 10 * MIN, 5, 0], [T, value, affected]))).toBeUndefined();
  });

  it.each<[ChmiRiverQuantity, number]>([['level', -500], ['level', 3_000], ['level', 0], ['discharge', 0], ['discharge', 50_000]])(
    '%s of %d is shown', (quantity, value) => {
      expect(read(quantity, parsedRows([T, value, 0]))?.value).toBe(value);
    }
  );

  it.each<[string, number, { ageMinutes: number; stale: boolean } | undefined]>([
    ['5 min ahead', -5 * MIN, { ageMinutes: 0, stale: false }],
    ['5 min + 1 ms ahead', -5 * MIN - 1, undefined],
    ['59 s old', 59_000, { ageMinutes: 0, stale: false }],
    ['3 h old', 3 * HOUR, { ageMinutes: 180, stale: false }],
    ['3 h + 1 ms old', 3 * HOUR + 1, { ageMinutes: 180, stale: true }],
    ['6 h old', 6 * HOUR, { ageMinutes: 360, stale: true }],
    ['6 h + 1 ms old', 6 * HOUR + 1, undefined]
  ])('%s', (_name, age, expected) => {
    const reading = read('level', parsedRows([T, 50, 0]), T + age);
    expect(reading && { ageMinutes: reading.ageMinutes, stale: reading.stale }).toEqual(expected);
  });

  it('a stale reading says so', () => {
    const text = section(at('466000'), files('466000'), { nowMs: Date.parse('2026-12-28T04:06:00Z') });
    expect(linesOf(text)[0]).toBe("- **Water level:** 0.07 m below zero on the station's own scale (observed 3.1 hours ago — stale, older than 3 hours)");
  });

  it('the newest row by its time decides, in any order of the list', () => {
    const rows = parsedRows([T - 20 * MIN, 10, 0], [T - 10 * MIN, 30, 0], [T, 20, 0]);
    const expected = { value: 20, ageMinutes: 10, stale: false, lowest: 10, highest: 30 };
    expect(read('level', rows)).toEqual(expected);
    expect(read('level', [...rows].reverse())).toEqual(expected);
  });

  it('two rows at the newest time: equal ones are one, others nothing', () => {
    expect(read('level', parsedRows([T, 20, 0], [T, 20, 0]))?.value).toBe(20);
    expect(read('level', parsedRows([T, 20, 0], [T, 21, 0]))).toBeUndefined();
    expect(read('level', parsedRows([T, 20, 0], [T, 20, 1]))).toBeUndefined();
  });

  it('the range takes 60 min, both ends, and only values that can be shown', () => {
    expect(read('level', parsedRows([T - 60 * MIN, 10, 0], [T, 20, 0]))?.lowest).toBe(10);
    expect(read('level', parsedRows([T - 60 * MIN - 1, 10, 0], [T, 20, 0]))?.lowest).toBe(20);
    expect(read('level', parsedRows([T - 30 * MIN, 90, 1], [T - 20 * MIN, null, 0], [T - 10 * MIN, 3_001, 0], [T, 20, 0]))).toMatchObject({
      lowest: 20, highest: 20
    });
  });

  it('a value over 6 hours old is not in the range either, and the file that is kept stays whole', () => {
    const file = recorded('449000');
    // The last 43 cm and the last higher flow are of 00:20Z, the newest row of 01:00Z.
    const old = Date.parse('2026-12-28T00:20:00Z') + 6 * HOUR;
    const ranges = (nowMs: number, prefs: UnitPreferences): string[] =>
      section(at('449000'), new Map([[riverId('449000'), file]]), { prefs, nowMs }).split('\n').filter(line => line.includes('between'));
    const metric = [
      '- **Level in the values of the hour up to that reading:** between 0.42 m and 0.43 m',
      '- **Discharge in the values of the hour up to that reading:** between 2.4 m³/s and 2.6 m³/s'
    ];
    expect(ranges(old, METRIC_PREFERENCES)).toEqual(metric);
    expect(ranges(old, IMPERIAL_PREFERENCES)).toHaveLength(2);
    for (const nowMs of [old + 1, Date.parse('2026-12-28T07:00:00Z')]) {
      for (const prefs of [METRIC_PREFERENCES, IMPERIAL_PREFERENCES]) {
        expect(ranges(nowMs, prefs)).toEqual([]);
        expect(section(at('449000'), new Map([[riverId('449000'), file]]), { prefs, nowMs })).toContain('station Brno - Poříčí');
      }
    }
    expect(file).toEqual(recorded('449000'));
    expect(ranges(NOW, METRIC_PREFERENCES)).toEqual(metric);
  });

  it('no series, no row and no clock: nothing', () => {
    expect(readChmiSeries(undefined, 'level', NOW)).toBeUndefined();
    expect(read('level', [])).toBeUndefined();
    expect(read('level', parsedRows([T, 20, 0]), Number.NaN)).toBeUndefined();
    expect(readChmiSeries({ rows: parsedRows([T, 20, 0]), timeUnreadable: true }, 'level', NOW)).toBeUndefined();
  });
});

describe('the printed numbers', () => {
  const gauge = (quantity: ChmiRiverQuantity, lowest: number, highest: number): ChmiRiverGauge => ({
    id: riverId('200600'), name: 'S', river: 'R', distanceKm: 1,
    [quantity]: { value: lowest, ageMinutes: 0, stale: false, lowest, highest }
  });
  const lines = (quantity: ChmiRiverQuantity, lowest: number, highest: number, prefs = METRIC_PREFERENCES): string[] =>
    linesOf(formatChmiRiverSection([gauge(quantity, lowest, highest)], prefs, 'standard'));

  // No recorded file has a flow between 0 and 0.005 m³/s.
  it.each<[number, string, string]>([
    [0, '0.00 m³/s', '0.00 m³/s (0.00 ft³/s)'],
    [0.0049, 'less than 0.01 m³/s', 'less than 0.01 m³/s (less than 0.2 ft³/s)'],
    [0.0051, '0.01 m³/s', '0.01 m³/s (0.18 ft³/s)'],
    [0.005, '0.01 m³/s', '0.01 m³/s (0.18 ft³/s)']
  ])('a discharge of %d', (cms, metric, imperial) => {
    expect(lines('discharge', cms, cms)).toEqual([`- **Discharge:** ${metric} (observed just now)`]);
    expect(lines('discharge', cms, cms, IMPERIAL_PREFERENCES)).toEqual([`- **Discharge:** ${imperial} (observed just now)`]);
  });

  it.each<[string, ChmiRiverQuantity, number, number, string | undefined]>([
    ['1.00 and 1.0 are one number', 'discharge', 0.999, 1.04, undefined],
    ['1,234 twice', 'discharge', 1_234.1, 1_234.4, undefined],
    ['less than 0.01 is not 0.01', 'discharge', 0.004, 0.006, 'between less than 0.01 m³/s and 0.01 m³/s'],
    ['0 is not less than 0.01', 'discharge', 0, 0.004, 'between 0.00 m³/s and less than 0.01 m³/s'],
    ['over the zero', 'level', -7, 3, 'between 0.07 m below zero and 0.03 m'],
    ['the same number on both sides of the zero', 'level', -7, 7, 'between 0.07 m below zero and 0.07 m'],
    ['both below zero', 'level', -9, -7, 'between 0.09 m below zero and 0.07 m below zero'],
    ['no difference in print', 'level', 20.1, 20.3, undefined]
  ])('range: %s', (_name, quantity, lowest, highest, expected) => {
    const [, range] = lines(quantity, lowest, highest);
    expect(range?.split(':** ')[1]).toBe(expected);
    // Imperial has the line in the same cases.
    expect(lines(quantity, lowest, highest, IMPERIAL_PREFERENCES)).toHaveLength(expected === undefined ? 1 : 2);
  });

  it('two metric levels that print one number in feet have no range line there', () => {
    expect(lines('level', 1.49, 1.51)).toHaveLength(2);
    expect(lines('level', 1.49, 1.51, IMPERIAL_PREFERENCES)).toHaveLength(1);
  });
});

describe('nextStations and selectChmiGauges', () => {
  const place = (number: string, river: string | null, latitude: number, longitude: number = PRAGUE[1]): ChmiRiverStation => ({
    id: riverId(number), name: number, river, latitude, longitude
  });
  const [lat] = PRAGUE;
  const numbers = (stations: ReadonlyArray<{ id: string }>): string[] => stations.map(({ id }) => id.slice(8));
  const next = (stations: ChmiRiverStation[], max = 6, empty: string[] = []): string[] =>
    numbers(nextStations(stations, ...PRAGUE, max, new Set(empty.map(riverId))));

  it('Prague: the nearest on each river, then the nearest three, and an empty one gives its place to the next', () => {
    expect(next(LIST, 3)).toEqual(['200600', '200700', '201000']);
    expect(next(LIST, 3, ['200700'])).toEqual(['200600', '200900', '201000']);
    expect(next([...LIST].reverse(), 3)).toEqual(['200600', '200700', '201000']);
    expect(next(LIST, 6)).toHaveLength(6);
    expect(next(LIST, 0)).toEqual([]);
  });

  it('one gauge for each river name without regard to case; no river name stands for itself', () => {
    const stations = [
      place('000001', 'LABE', lat + 0.01), place('000002', 'Labe', lat + 0.02),
      place('000003', null, lat + 0.03), place('000004', null, lat + 0.04),
      place('000005', 'station:0-203-1-000003', lat + 0.05)
    ];
    expect(next(stations)).toEqual(['000001', '000003', '000004', '000005']);
  });

  it('25 km from the true point, on four sides', () => {
    const perDegree = (6371 * Math.PI) / 180;
    const north = (km: number): number => km / perDegree;
    const east = (km: number): number => north(km) / Math.cos((lat * Math.PI) / 180);
    const ring = (km: number): ChmiRiverStation[] => [
      place('000001', 'a', lat + north(km)), place('000002', 'b', lat - north(km)),
      place('000003', 'c', lat, PRAGUE[1] + east(km)), place('000004', 'd', lat, PRAGUE[1] - east(km))
    ];
    expect(next(ring(24.99))).toHaveLength(4);
    expect(next(ring(25.01))).toEqual([]);
  });

  it('one distance: by station number', () => {
    expect(next([place('000002', 'b', lat), place('000001', 'a', lat)])).toEqual(['000001', '000002']);
    expect(next([place('000002', 'a', lat), place('000001', 'a', lat)])).toEqual(['000001']);
  });

  it('a station that has nothing at one clock and something later does not give its river two gauges', () => {
    const ahead = new Map([
      [riverId('200700'), parseChmiRiverFile(levelFile('200700', 89, -6), riverId('200700'))],
      [riverId('200900'), parseChmiRiverFile(levelFile('200900', 90), riverId('200900'))]
    ]);
    expect(numbers(selectChmiGauges(LIST, ahead, ...PRAGUE, 3, NOW))).toEqual(['200900']);
    expect(numbers(selectChmiGauges(LIST, ahead, ...PRAGUE, 3, NOW + 2 * MIN))).toEqual(['200700']);
  });

  it('a dead station does not keep the place of its river, and a file that was not read is no gauge', () => {
    const dead = new Map([
      [riverId('200700'), parseChmiRiverFile(levelFile('200700', 89, 361), riverId('200700'))],
      [riverId('200900'), parseChmiRiverFile(levelFile('200900', 90), riverId('200900'))]
    ]);
    expect(numbers(selectChmiGauges(LIST, dead, ...PRAGUE, 3, NOW))).toEqual(['200900']);
    expect(selectChmiGauges(LIST, new Map(), ...PRAGUE, 3, NOW)).toEqual([]);
  });
});

describe('parseChmiRiverStations', () => {
  const change = (edit: (table: ListBody['data']['data']) => void): ListBody => {
    const body = listBody();
    edit(body.data.data);
    return body;
  };

  it('reads by column name: GEOGR1 is the latitude', () => {
    expect(LIST).toHaveLength(167);
    expect(stationOf('200700')).toEqual({
      id: '0-203-1-200700', name: 'Praha - Výtoň', river: 'Vltava', latitude: at('200700')[0], longitude: at('200700')[1]
    });
    expect(at('200700')[0]).toBeCloseTo(50.07, 1);
    const moved = change(table => {
      const order = table.header.split(',').map((_name, i) => i).reverse();
      table.header = order.map(i => table.header.split(',')[i]).join(',');
      table.values = table.values.map(row => order.map(i => row[i]));
    });
    expect(parseChmiRiverStations(moved)).toEqual(LIST);
  });

  it.each<[string, () => unknown]>([
    ['an empty body', () => ''],
    ['null', () => null],
    ['a list', () => []],
    ['no table', () => ({ data: {} })],
    ['no header', () => change(table => { (table as { header: unknown }).header = undefined; })],
    ['a header that is a list', () => change(table => { (table as { header: unknown }).header = table.header.split(','); })],
    ['no rows', () => change(table => { (table as { values: unknown }).values = undefined; })],
    ['an empty list', () => change(table => { table.values = []; })],
    ['a missing column', () => change(table => { table.header = table.header.replace('STREAM_NAME', 'RIVER'); })],
    ['a column that is there twice', () => change(table => { table.header = table.header.replace('DRYH', 'GEOGR1'); })],
    ['exchanged columns', () => change(table => { table.header = table.header.replace('GEOGR1,GEOGR2', 'GEOGR2,GEOGR1'); })],
    ['over 5,000 rows', () => change(table => { table.values = Array.from({ length: 5_001 }, (_x, i) => table.values[i % 167]!); })]
  ])('refuses %s', (_name, body) => {
    expect(() => parseChmiRiverStations(body())).toThrow(new Error(LIST_ERROR));
  });

  it('5,000 rows are read; 100 readable stations are enough and 99 are not', () => {
    expect(parseChmiRiverStations(change(table => {
      table.values = Array.from({ length: 5_000 }, (_x, i) => table.values[i % 167]!);
    }))).toHaveLength(167);
    expect(parseChmiRiverStations(change(table => { table.values.length = 100; }))).toHaveLength(100);
    expect(() => parseChmiRiverStations(change(table => { table.values.length = 99; }))).toThrow(LIST_ERROR);
  });

  it.each<[string, (row: unknown[]) => unknown]>([
    ['a bad number', row => withCell(row, 0, '0-203-1-200600/..')],
    ['no name', row => withCell(row, 2, ' ')],
    ['a latitude in text', row => withCell(row, 4, '50.07')],
    ['no longitude', row => withCell(row, 5, null)],
    ['a place far away', row => withCell(row, 4, 47.9)],
    ['a short row', row => row.slice(0, -1)],
    ['no row at all', () => null]
  ])('skips a row with %s', (_name, edit) => {
    const body = change(table => {
      const i = table.values.findIndex(row => row[0] === riverId('200600'));
      table.values[i] = edit(table.values[i]!) as unknown[];
    });
    expect(parseChmiRiverStations(body)).toEqual(LIST.filter(({ id }) => id !== riverId('200600')));
  });

  it('a station just outside the country is kept', () => {
    // Half a degree around the box: 48.0 is in, 47.99 is not.
    const count = (latitude: number): number =>
      parseChmiRiverStations(change(table => { table.values[0]![4] = latitude; })).length;
    expect(count(48.0)).toBe(167);
    expect(count(47.99)).toBe(166);
  });

  it('equal copies are one station; a number with a different copy is dropped, the third copy too', () => {
    const withCopies = (...edits: Array<(row: unknown[]) => unknown[]>): number =>
      parseChmiRiverStations(change(table => {
        const row = table.values.find(cells => cells[0] === riverId('200600'))!;
        table.values.push(...edits.map(edit => edit(row)));
      })).filter(({ id }) => id === riverId('200600')).length;
    const same = (row: unknown[]): unknown[] => [...row];
    expect(withCopies(same)).toBe(1);
    expect(withCopies(row => withCell(row, 4, 50.08))).toBe(0);
    expect(withCopies(row => withCell(row, 4, 50.08), same)).toBe(0);
    expect(withCopies(row => withCell(row, 4, null))).toBe(0);
  });

  it.each<[string, (row: unknown[]) => unknown[]]>([
    ['one field short', row => row.slice(0, -1)],
    ['one field long', row => [...row, 0]]
  ])('a copy that is %s takes its station out, before or after the good row', (_name, damage) => {
    const id = riverId('200600');
    for (const add of ['push', 'unshift'] as const) {
      const body = listBody();
      const { values } = body.data.data;
      values[add](damage(values.find(row => row[0] === id)!));
      const parsed = parseChmiRiverStations(body);
      expect(parsed.some(station => station.id === id)).toBe(false);
      expect(parsed).toHaveLength(LIST.length - 1);
    }
  });

  it('a station that such a copy takes out does not count for the 100', () => {
    const body = listBody();
    const table = body.data.data;
    const ids = new Set(LIST.slice(0, 100).map(({ id }) => id));
    table.values = table.values.filter(row => ids.has(row[0] as string));
    expect(parseChmiRiverStations(body)).toHaveLength(100);
    table.values.push(table.values[0]!.slice(0, -1));
    expect(() => parseChmiRiverStations(body)).toThrow(LIST_ERROR);
  });

  it.each<[unknown, boolean]>([
    ['0-203-1-200600', true], ['0-203-1-CB110900', true], ['0-203-1-200600/..', false], ['0-203-1-200600\n', false],
    ['x0-203-1-200600', false], ['0-203-1-20060', false], ['0-203-1-XX110900', false], [200600, false], [null, false]
  ])('station number %j: %s', (id, usable) => {
    expect(isChmiRiverStationId(id)).toBe(usable);
  });
});

describe('parseChmiRiverFile', () => {
  const ID = riverId('200600');
  const H = (tsData: unknown = [rawRow(NOW, 5)], unit: unknown = 'CM'): RawSeries => ({ tsConID: 'H', unit, tsData });
  const Q = (tsData: unknown = [rawRow(NOW, 5)], unit: unknown = 'M3_S'): RawSeries => ({ tsConID: 'Q', unit, tsData });
  const parse = (...series: RawSeries[]): ChmiRiverFile => parseChmiRiverFile(riverFile('200600', series), ID);
  const many = (length: number): unknown[] => Array.from({ length }, () => rawRow(NOW, 5));

  it('keeps instants, numbers and marks of the hour up to the newest row', () => {
    const file = recorded('449000');
    expect(Object.keys(file)).toEqual(['level', 'discharge']);
    expect(file.level?.rows).toHaveLength(7);
    expect(file.level?.rows[0]).toEqual({ atMs: Date.parse('2026-12-28T00:00:00Z'), value: 43, affected: 0 });
    // 00:10Z to 01:10Z.
    expect(recorded('200600').level?.rows).toHaveLength(7);
    expect(Object.keys(recorded('200700'))).toEqual(['level']);
  });

  it('reads the Z as UTC', () => {
    expect(recorded('200600').level?.rows.at(-1)?.atMs).toBe(Date.UTC(2026, 11, 28, 1, 10));
  });

  it('never reads the unit or the rows of a forecast or of the temperature (G180)', () => {
    const body = riverFixture('098000') as { objList: Array<{ tsList: RawSeries[] }> };
    let reads = 0;
    const others = body.objList[0]!.tsList.filter(({ tsConID }) => tsConID !== 'H' && tsConID !== 'Q');
    expect(others.map(({ tsConID }) => tsConID)).toEqual(expect.arrayContaining(['H_F', 'Q_F', 'TH']));
    for (const series of others) {
      const { unit, tsData } = series;
      Object.defineProperty(series, 'unit', { get: () => { reads++; return unit; } });
      Object.defineProperty(series, 'tsData', { get: () => { reads++; return tsData; } });
    }
    expect(parseChmiRiverFile(body, riverId('098000'))).toEqual(recorded('098000'));
    expect(reads).toBe(0);
    // The getters do count.
    void others[0]!.tsData;
    expect(reads).toBe(1);
  });

  it.each<[string, string[], string[]]>([
    ['the level', ['H'], ['discharge']], ['the discharge', ['Q'], ['level']], ['both', ['H', 'Q'], []]
  ])('no forecast takes the place of %s when it is missing', (_name, missing, left) => {
    const body = riverFixture('098000') as { objList: Array<{ tsList: RawSeries[] }> };
    const object = body.objList[0]!;
    object.tsList = object.tsList.filter(({ tsConID }) => !missing.includes(tsConID));
    const forecasts = object.tsList.filter(({ tsConID }) => tsConID.endsWith('_F'));
    expect(forecasts.map(({ tsConID }) => tsConID).sort()).toEqual(['H_F', 'Q_F']);
    let reads = 0;
    for (const series of forecasts) {
      const { unit, tsData } = series;
      Object.defineProperty(series, 'unit', { get: () => { reads++; return unit; } });
      Object.defineProperty(series, 'tsData', { get: () => { reads++; return tsData; } });
    }
    expect(Object.keys(parseChmiRiverFile(body, riverId('098000')))).toEqual(left);
    expect(reads).toBe(0);
  });

  it('keeps a row 3,600 seconds behind the newest one, and none that is 3,601 behind', () => {
    const rows = [3_601, 3_600, 0].map(seconds => rawRow(NOW - seconds * 1_000, 5));
    expect(parse(H(rows), Q(rows))).toEqual({
      level: { rows: parsedRows([NOW - HOUR, 5, 0], [NOW, 5, 0]), timeUnreadable: false },
      discharge: { rows: parsedRows([NOW - HOUR, 5, 0], [NOW, 5, 0]), timeUnreadable: false }
    });
  });

  it('an absent or an empty series is honest', () => {
    expect(parse()).toEqual({});
    expect(Object.keys(parse(H(), Q([])))).toEqual(['level']);
  });

  it.each<[string, () => unknown]>([
    ['an empty body', () => ''],
    ['no object', () => ({ objList: [] })],
    ['two objects', () => ({ objList: [{ objID: ID, tsList: [] }, { objID: ID, tsList: [] }] })],
    ['another station', () => riverFile('200700', [H()])],
    ['no list of series', () => ({ objList: [{ objID: ID }] })],
    ['two levels', () => riverFile('200600', [H(), H()])],
    ['two discharges', () => riverFile('200600', [Q(), Q()])],
    ['a level in metres', () => riverFile('200600', [H(undefined, 'M')])],
    ['a discharge with no unit', () => riverFile('200600', [Q(undefined, null)])],
    ['rows that are no list', () => riverFile('200600', [H({})])],
    ['1,001 rows', () => riverFile('200600', [H(many(1_001))])]
  ])('refuses %s', (_name, body) => {
    expect(() => parseChmiRiverFile(body(), ID)).toThrow(new Error(FILE_ERROR));
  });

  it('1,000 rows are read', () => {
    expect(parse(H(many(1_000))).level?.rows).toHaveLength(1_000);
  });

  it.each<[string, unknown]>([
    ['no zone', '2026-12-28T01:20:00'],
    ['another zone', '2026-12-28T02:20:00+01:00'],
    ['an impossible date', '2026-02-30T01:20:00Z'],
    ['hour 24', '2026-12-28T24:00:00Z'],
    ['a number', NOW],
    ['nothing', undefined]
  ])('a time with %s withholds that series alone', (_name, dt) => {
    const file = parse(H([rawRow(NOW - 20 * MIN, 5), { dt, value: 6, affected: 0 }]), Q());
    expect(readChmiSeries(file.level, 'level', NOW)).toBeUndefined();
    expect(readChmiSeries(file.discharge, 'discharge', NOW)?.value).toBe(5);
    // Every time unreadable: the same.
    expect(readChmiSeries(parse(H([{ dt, value: 6, affected: 0 }])).level, 'level', NOW)).toBeUndefined();
  });

  it.each<[string, unknown, unknown]>([
    ['value null', null, 0], ['value in text', '5', 0], ['mark 1', 5, 1], ['mark 2', 5, 2], ['mark null', 5, null],
    ['mark "0"', 5, '0'], ['mark false', 5, false], ['no mark', 5, undefined]
  ])('%s: nothing to show, and never 0', (_name, value, affected) => {
    const row = { dt: stamp(NOW), value, affected };
    expect(hasChmiReading(parse(H([rawRow(NOW - 10 * MIN, 4), row])), NOW)).toBe(false);
  });
});

describe('isInChmiRiverBox', () => {
  it.each<[string, number, number, boolean]>([
    ['Prague', ...PRAGUE, true], ['the south-west corner', 48.5, 12.0, true], ['the north-east corner', 51.1, 18.9, true],
    ['south', 48.49, 15, false], ['north', 51.11, 15, false], ['west', 50, 11.99, false], ['east', 50, 18.91, false]
  ])('%s', (_name, latitude, longitude, inside) => {
    expect(isInChmiRiverBox(latitude, longitude)).toBe(inside);
  });
});

describe('two different values for one older time', () => {
  const T = NOW - 10 * MIN;
  const HOUR_LINE: Record<ChmiRiverQuantity, string> = {
    level: '- **Level in the values of the hour up to that reading:**',
    discharge: '- **Discharge in the values of the hour up to that reading:**'
  };
  const bothOrders = (quantity: ChmiRiverQuantity, rows: ChmiRiverRow[], nowMs = NOW) =>
    [rows, [...rows].reverse()].map(list => read(quantity, list, nowMs));

  it.each<[string, ChmiRiverQuantity, Array<[number, number | null, number | null]>]>([
    ['two levels', 'level', [[T - 10 * MIN, 5, 0], [T - 10 * MIN, 900, 0]]],
    ['two discharges', 'discharge', [[T - 10 * MIN, 5, 0], [T - 10 * MIN, 900, 0]]],
    ['a value and a null', 'level', [[T - 10 * MIN, 900, 0], [T - 10 * MIN, null, 0]]],
    ['one value under two marks', 'level', [[T - 10 * MIN, 900, 0], [T - 10 * MIN, 900, 1]]],
    ['two values at exactly 60 min', 'level', [[T - 60 * MIN, 5, 0], [T - 60 * MIN, 900, 0]]]
  ])('%s: the reading stays and the range is the reading alone, in both orders', (_name, quantity, twins) => {
    const rows = parsedRows([T - 30 * MIN, 3, 0], ...twins, [T, 5, 0]);
    for (const reading of bothOrders(quantity, rows)) {
      expect(reading).toEqual({ value: 5, ageMinutes: 10, stale: false, lowest: 5, highest: 5 });
    }
  });

  it.each<[string, Array<[number, number | null, number | null]>, number]>([
    ['the same row twice', [[T - 10 * MIN, 9, 0], [T - 10 * MIN, 9, 0]], NOW],
    ['two values 60 min and 1 ms before', [[T - 60 * MIN - 1, 5, 0], [T - 60 * MIN - 1, 900, 0], [T - 10 * MIN, 9, 0]], NOW],
    // At this clock the row of T - 40 min is 6 h and 1 ms old, and the one of T - 10 min is not.
    ['two values that are over 6 hours old', [[T - 40 * MIN, 5, 0], [T - 40 * MIN, 900, 0], [T - 10 * MIN, 9, 0]], T - 40 * MIN + 6 * HOUR + 1]
  ])('%s: the range stays', (_name, rows, nowMs) => {
    for (const reading of bothOrders('level', parsedRows(...rows, [T, 5, 0]), nowMs)) {
      expect(reading).toMatchObject({ value: 5, lowest: 5, highest: 9 });
    }
  });

  it.each<[ChmiRiverQuantity, ChmiRiverQuantity]>([['level', 'discharge'], ['discharge', 'level']])(
    'the printed station has no range line for the %s, and keeps that of the %s', (doubtful, good) => {
      const series = (quantity: ChmiRiverQuantity, twin: number): RawSeries => ({
        tsConID: quantity === 'level' ? 'H' : 'Q',
        unit: quantity === 'level' ? 'CM' : 'M3_S',
        tsData: [rawRow(T - 20 * MIN, 20), rawRow(T - 10 * MIN, 5), rawRow(T - 10 * MIN, twin), rawRow(T, 5)]
      });
      const file = parseChmiRiverFile(riverFile('449000', [series(doubtful, 900), series(good, 5)]), riverId('449000'));
      const lines = linesOf(section(at('449000'), new Map([[riverId('449000'), file]])));
      expect(lines.some(line => line.startsWith('- **Water level:** 0.05 m '))).toBe(true);
      expect(lines.some(line => line.startsWith('- **Discharge:** 5.0 m³/s '))).toBe(true);
      expect(lines.filter(line => line.startsWith(HOUR_LINE[doubtful]))).toEqual([]);
      expect(lines.filter(line => line.startsWith(HOUR_LINE[good]))).toHaveLength(1);
      expect(lines.join()).not.toMatch(/900|9\.00/);
    }
  );
});
