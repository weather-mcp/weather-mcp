/**
 * The two queries and the two parsers of the Swiss river and lake gauges (`src/utils/foenRivers.ts`). The bodies were
 * recorded on 2026-12-28 at 23:16Z and on 2026-12-29 at 01:51Z.
 */

import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { METRIC_PREFERENCES } from '../../src/config/units.js';
import {
  FOEN_LIST_UNUSABLE_MESSAGE,
  FOEN_READINGS_UNUSABLE_MESSAGE,
  FOEN_STATIONS_QUERY,
  foenReadingsQuery,
  parseFoenReadings,
  parseFoenStations
} from '../../src/utils/foenRivers.js';
import {
  formatNationalGaugeSection,
  joinNationalGauges,
  nationalStationsToAsk,
  selectNationalGauges
} from '../../src/utils/nationalGauges.js';
import { foenList, foenListRows, foenReadings, foenRows, foenZurichRows, type FoenRow } from '../helpers/foenRiverFixtures.js';
import { BERN, BUERGLEN, GENEVA, SWISS_GAUGES, SWISS_NOW as NOW, ZURICH } from '../helpers/nationalGaugeFixtures.js';

const idsOf = (rows: readonly FoenRow[]): string[] => [...new Set(rows.map(row => (row.station as { no: string }).no))];
const read = (rows: readonly unknown[], ids = idsOf(foenRows())) => parseFoenReadings(foenReadings(rows), ids);
const at = (time: string): number => Date.parse(`2026-12-28T${time}:00Z`);

const POINTS: Array<readonly [number, number]> = [BERN, GENEVA, BUERGLEN];

describe('the station list', () => {
  it('has the stations in service only, with number, name, water and place', () => {
    const rows = foenListRows();
    const stations = parseFoenStations(foenList(rows));
    expect(rows).toHaveLength(120);
    expect(stations).toHaveLength(105);
    expect(stations.find(({ id }) => id === '2135')).toEqual({
      id: '2135', name: 'Bern, Schönau', water: 'Aare', latitude: expect.closeTo(46.93306, 5), longitude: expect.closeTo(7.44815, 5)
    });
  });

  const inService = () => foenListRows().filter(({ status }) => status === 'Aufgebaut');
  it.each<[string, () => unknown]>([
    ['an empty body', () => ''],
    ['no fields', () => ({})],
    ['a null table', () => foenList(null as never)],
    ['an error beside the rows', () => ({ ...(foenList() as object), errors: [{ message: 'x' }] })],
    ['an error alone', () => ({ data: null, errors: [{ message: 'x' }] })],
    ['the values', () => foenReadings(foenRows())],
    ['99 stations in service', () => foenList(inService().slice(0, 99))],
    ['5,001 rows', () => foenList([...inService(), ...Array.from({ length: 4_896 }, () => ({}))])],
    ['exchanged columns', () => foenList(foenListRows().map(row => ({ ...row, latitude: row.longitude, longitude: row.latitude })))]
  ])('refuses %s', (_name, body) => {
    expect(() => parseFoenStations(body())).toThrow(new Error(FOEN_LIST_UNUSABLE_MESSAGE));
  });

  it('100 stations, 5,000 rows and an empty error list pass', () => {
    expect(parseFoenStations(foenList(inService().slice(0, 100)))).toHaveLength(100);
    expect(parseFoenStations(foenList([...inService(), ...Array.from({ length: 4_895 }, () => null)]))).toHaveLength(105);
    expect(parseFoenStations({ ...(foenList() as object), errors: [] })).toHaveLength(105);
  });

  it.each<[string, Record<string, unknown>]>([
    ['another status', { status: 'Aufgehoben' }],
    ['a number of three digits', { no: '213' }],
    ['a number that is no text', { no: 2135 }],
    ['no name', { name: null }],
    ['a place in text', { latitude: '46.9' }],
    ['a place far outside', { longitude: 11.2 }]
  ])('skips a row with %s, and keeps the others', (_name, change) => {
    const rows = inService();
    Object.assign(rows[3]!, change);
    expect(parseFoenStations(foenList(rows))).toHaveLength(104);
  });

  it('a number with two contents is dropped, an equal copy counts once, and an empty water is none', () => {
    const rows = inService();
    expect(parseFoenStations(foenList([...rows, { ...rows[0] }]))).toHaveLength(105);
    expect(parseFoenStations(foenList([...rows, { ...rows[0], riverName: 'Other' }]))).toHaveLength(104);
    rows[0]!.riverName = '';
    expect(parseFoenStations(foenList(rows))[0]!.water).toBeNull();
  });
});

describe('which water is a lake', () => {
  const lakeOf = (riverName: unknown): boolean | undefined =>
    parseFoenStations(foenList(foenListRows().map(row => (row.no === '2135' ? { ...row, riverName } : row)))).find(({ id }) => id === '2135')!.isLake;

  it.each(['Zürichsee', 'Bodensee (Untersee)', 'St. Moritzersee', 'Lac Léman', 'Lac des Brenets', 'Lago di Lugano'])('%s is one', name => {
    expect(lakeOf(name)).toBe(true);
  });

  // Most are names in FOEN's list.
  it.each(['Aare', 'Seez', 'Seezableitung', 'Flueseelibach', 'Lej Nair', 'Allaine', 'Seeweren', 'Rhein (Oberwasser)', 'Seebach (Abfluss)', '', null])('%s is not known to be one', name => {
    expect(lakeOf(name)).toBeUndefined();
  });

  it('the recorded list: every lake, and no station with a discharge', () => {
    const lakes = parseFoenStations(foenList()).filter(({ isLake }) => isLake);
    expect(lakes.length).toBeGreaterThan(2);
    const withFlow = new Set([...foenRows(), ...foenZurichRows()].filter(row => row.parameterName === 'Q').map(row => (row.station as { no: string }).no));
    expect(lakes.filter(({ id }) => withFlow.has(id))).toEqual([]);
  });
});

describe('the values', () => {
  it('level and discharge of a station as raw rows', () => {
    const bern = read(foenRows()).get('2135')!;
    expect(bern.level!.rows.find(({ atMs }) => atMs === at('21:50'))).toEqual({ atMs: at('21:50'), value: 501.967 });
    expect(bern.flow!.rows.find(({ atMs }) => atMs === at('21:50'))).toEqual({ atMs: at('21:50'), value: 74.806 });
    expect(bern.flow!.timeUnreadable).toBe(false);
  });

  it('joined with the list they give the gauges of the design, at Bern, Geneva and Bürglen', () => {
    const gauges = joinNationalGauges(parseFoenStations(foenList()), read(foenRows()));
    for (const point of POINTS) {
      const text = (from: typeof gauges): string =>
        formatNationalGaugeSection(selectNationalGauges(from, 'ch', ...point, 3, NOW), 'ch', METRIC_PREFERENCES, 'standard');
      expect(text(gauges)).toBe(text([...SWISS_GAUGES]));
      expect(text(gauges)).not.toBe('');
    }
  });

  it('the canal at Bürglen is 0.75 m³/s, never 752', () => {
    const canal = read(foenRows()).get('2492')!;
    expect(canal).not.toHaveProperty('level');
    expect(canal.flow!.rows.find(({ atMs }) => atMs === at('21:50'))!.value).toBeCloseTo(0.752, 3);
  });

  it('an answer to the query of the service, as recorded', () => {
    const rows = foenZurichRows();
    const readings = read(rows, idsOf(rows));
    const gauges = joinNationalGauges(parseFoenStations(foenList()), readings);
    expect(selectNationalGauges(gauges, 'ch', ...ZURICH, 3, Date.parse('2026-12-29T01:51:26Z')).map(({ water, level, flow }) => [water, level?.value, flow?.value]))
      .toEqual([['Sihl', undefined, expect.any(Number)], ['Limmat', undefined, expect.any(Number)], ['Zürichsee', expect.any(Number), undefined]]);
  });

  it.each<[string, () => unknown]>([
    ['an empty body', () => ''],
    ['no fields', () => ({})],
    ['an error beside the rows', () => ({ ...(foenReadings(foenRows()) as object), errors: [{ message: 'x' }] })],
    ['an error that is no list', () => ({ ...(foenReadings(foenRows()) as object), errors: 'x' })],
    ['the list', () => foenList()],
    ['10,000 rows', () => foenReadings(new Array(10_000).fill(foenRows()[0]))],
    ['rows of which none can be read', () => foenReadings([{ bad: true }, null])],
    ['rows of another quantity only', () => foenReadings(foenRows().map(row => ({ ...row, parameterName: 'Level' })))],
    ['rows with no readable time', () => foenReadings(foenRows().map(row => ({ ...row, timestamp: 1_766_958_600 })))],
    ['a station that was not asked for', () => foenReadings([...foenRows(), { ...foenRows()[0], station: { no: '9999' } }])]
  ])('refuses %s', (_name, body) => {
    expect(() => parseFoenReadings(body(), idsOf(foenRows()))).toThrow(new Error(FOEN_READINGS_UNUSABLE_MESSAGE));
  });

  it('9,999 rows pass, and no rows is an honest answer', () => {
    const row = foenRows()[0];
    expect(read(Array.from({ length: 9_999 }, () => row)).size).toBe(1);
    expect(read([]).size).toBe(0);
    // Null values, and one bad row beside good ones, are no changed format.
    expect(read(foenRows().map(row => ({ ...row, value: null }))).get('2135')!.flow!.rows.every(({ value }) => value === null)).toBe(true);
    expect(read([{ bad: true } as never, foenRows()[0]!]).size).toBe(1);
  });

  it.each<[string, Partial<FoenRow>]>([
    ['litres', { unitSymbol: 'l/s' }], ['no unit', { unitSymbol: undefined }], ['m³/S', { unitSymbol: 'm³/S' }], ['the unit of a level', { unitSymbol: 'm ü.M.' }],
    ['a daily mean', { tsName: 'TagMittel' }], ['null', { value: null }], ['a text', { value: '0.752' }], ['an unreadable time', { timestamp: '2026-12-28T25:00:00Z' }],
    ['a local time', { timestamp: '2026-12-28T22:50:00+01:00' }]
  ])('a newest row with %s withholds the series: no older value takes its place', (_name, change) => {
    const rows = foenRows().filter(row => (row.station as { no: string }).no === '2492');
    const showsAt = (from: FoenRow[]): number =>
      selectNationalGauges(joinNationalGauges(parseFoenStations(foenList()), read(from)), 'ch', ...BUERGLEN, 6, NOW).length;
    expect(showsAt(rows)).toBe(1);
    Object.assign(rows.find(({ timestamp }) => timestamp === '2026-12-28T21:50:00Z')!, change);
    expect(showsAt(rows)).toBe(0);
  });

  it('both spellings of m³/s count, and the unit of the level is matched by code point', () => {
    const units = new Set(foenRows().filter(({ parameterName }) => parameterName !== 'WT').map(({ unitSymbol }) => unitSymbol));
    expect(units).toEqual(new Set(['m \u00fc.M.', 'm3/s', 'm\u00b3/s']));
    // 2282 is sent with the superscript, 2492 without.
    const flowAt = (id: string): number | null => read(foenRows()).get(id)!.flow!.rows.find(({ atMs }) => atMs === at('21:50'))!.value;
    expect(foenRows().find(row => row.parameterName === 'Q' && (row.station as { no: string }).no === '2282')!.unitSymbol).toBe('m\u00b3/s');
    expect(foenRows().find(row => row.parameterName === 'Q' && (row.station as { no: string }).no === '2492')!.unitSymbol).toBe('m3/s');
    expect([flowAt('2282'), flowAt('2492')]).toEqual([0.0066630000000000005, expect.closeTo(0.752, 3)]);
    const decomposed = foenRows().map(row => ({ ...row, unitSymbol: row.unitSymbol === 'm \u00fc.M.' ? 'm u\u0308.M.' : row.unitSymbol }));
    expect(read(decomposed).get('2135')!.level!.rows.every(({ value }) => value === null)).toBe(true);
  });

  it.each<[string, unknown]>([['no station', { station: null }], ['another quantity', { parameterName: 'WT' }], ['no row', null]])(
    'a row with %s is skipped', (_name, change) => {
      const extra = change === null ? null : { ...foenRows()[0], timestamp: '2026-12-28T23:00:00Z', ...(change as object) };
      expect(read([...foenRows(), extra])).toEqual(read(foenRows()));
    });
});

describe('the queries', () => {
  it('the list names no place', () => {
    expect(FOEN_STATIONS_QUERY).toBe('{water{observations{stations(limit:10000){no name riverName latitude longitude status}}}}');
  });

  it('the values: the 10-minute table alone, 7 hours back, by number', () => {
    expect(foenReadingsQuery(['2135', '2500'], NOW)).toBe(
      '{water{observations{data_10min_mean(where:{timestamp:{_gte:"2026-12-28T16:16:00Z"},parameterName:{_in:["W","Q"]},station:{no:{_in:["2135","2500"]}}},limit:10000){parameterName tsName unitSymbol timestamp value station{no}}}}}'
    );
  });

  it('the live table, which names no unit, is in no code', () => {
    for (const file of ['utils/foenRivers', 'services/foenRivers']) {
      const code = readFileSync(new URL(`../../src/${file}.ts`, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
      expect(code).toContain('foen');
      expect(code).not.toContain('data_live');
    }
  });
});

describe('the stations to ask for', () => {
  const stations = parseFoenStations(foenList());

  it('Bern: the nearest on each of six waters first, then the nearest others, 12 in all', () => {
    const asked = nationalStationsToAsk(stations, ...BERN);
    expect(asked).toHaveLength(12);
    expect(new Set(asked).size).toBe(12);
    // 0070 stands beside 2070 and measures nothing, so 2070 must be among the others.
    expect(asked.slice(0, 6)).toEqual(['2135', '2500', '2159', '2179', '2467', '0070']);
    expect(asked).toEqual(expect.arrayContaining(['2215', '2070']));
  });

  it('what is shown at full is what a national read would show', () => {
    const all = read(foenRows());
    for (const point of POINTS) {
      const ids = nationalStationsToAsk(stations, ...point);
      const asked = new Map([...all].filter(([id]) => ids.includes(id)));
      const shown = (readings: typeof all) => selectNationalGauges(joinNationalGauges(stations, readings as never), 'ch', ...point, 6, NOW);
      expect(shown(asked as typeof all)).toEqual(shown(all));
    }
  });

  it('none in reach: none', () => {
    expect(nationalStationsToAsk(stations, 46.0207, 7.7491)).toEqual([]);
  });
});
