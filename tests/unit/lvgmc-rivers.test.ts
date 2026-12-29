/**
 * The two parsers and the two queries of the Latvian river levels (`src/utils/lvgmcRivers.ts`). The bodies are the
 * portal's, recorded on 2026-12-28 at 23:14Z; the readings are cut to the 700 newest levels, as the query asks.
 */

import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { LVGMC_READINGS_UNUSABLE_MESSAGE, recordsOf } from '../../src/utils/lvgmcObservations.js';
import {
  LVGMC_RIVER_LIST_UNUSABLE_MESSAGE,
  LVGMC_RIVER_READINGS_PARAMS,
  LVGMC_RIVER_READINGS_UNUSABLE_MESSAGE,
  LVGMC_RIVER_STATIONS_PARAMS,
  parseLvgmcRiverReadings,
  parseLvgmcRiverStations
} from '../../src/utils/lvgmcRivers.js';
import { joinNationalGauges, selectNationalGauges } from '../../src/utils/nationalGauges.js';
import { DAUGAVPILS, LATVIAN_GAUGES, LATVIAN_NOW as NOW, RIGA } from '../helpers/nationalGaugeFixtures.js';

interface Body {
  success: unknown;
  result: { resource_id: string; total: unknown; total_was_estimated: unknown; records: Array<Record<string, unknown>> };
}
const fixture = (name: string): Body =>
  JSON.parse(readFileSync(new URL(`../fixtures/lvgmc-rivers/${name}.json`, import.meta.url), 'utf8')) as Body;
/** The list with its first `count` rows, and the count that the portal would give for them. */
const listOf = (count: number, total: unknown = count): Body => {
  const body = fixture('stations');
  body.result.records = body.result.records.slice(0, count);
  body.result.total = total;
  return body;
};
const list = (body: unknown) => parseLvgmcRiverStations(body, NOW);
const at = (hour: string): number => Date.parse(`2026-12-28T${hour}:00:00Z`);

describe('the station list', () => {
  it('has the 84 recorded stations, with latitude from GEOGR2 and no water', () => {
    const stations = list(fixture('stations'));
    expect(stations).toHaveLength(84);
    expect(stations.find(({ id }) => id === 'HD073141')).toEqual({
      id: 'HD073141', name: 'Daugavpils', water: null, latitude: 55.8614, longitude: 26.5211
    });
  });

  it('never reads the degrees, minutes and seconds (G246)', () => {
    const body = fixture('stations');
    let reads = 0;
    for (const record of body.result.records) {
      for (const field of ['LATITUDE', 'LONGITUDE', 'ELEVATION']) {
        Object.defineProperty(record, field, { get() { reads += 1; return 1; } });
      }
    }
    expect(list(body)).toHaveLength(84);
    expect(reads).toBe(0);
  });

  it.each<[string, () => unknown]>([
    ['an empty body', () => ''],
    ['no fields', () => ({})],
    ['success false', () => ({ ...fixture('stations'), success: false })],
    ['another table', () => { const body = fixture('stations'); body.result.resource_id = 'c32c7afd-0d05-44fd-8b24-1de85b4bf11d'; return body; }],
    ['the readings', () => fixture('readings')],
    ['19 stations', () => listOf(19)],
    ['a part: 79 rows of 84', () => listOf(79, 84)],
    ['a part: 79 rows and no count', () => listOf(79, null)],
    ['exchanged columns', () => {
      const body = fixture('stations');
      for (const record of body.result.records) [record.GEOGR1, record.GEOGR2] = [record.GEOGR2, record.GEOGR1];
      return body;
    }],
    ['501 rows', () => { const body = listOf(1, 501); body.result.records = Array.from({ length: 501 }, () => body.result.records[0]!); return body; }]
  ])('refuses %s', (_name, body) => {
    expect(() => list(body())).toThrow(new Error(LVGMC_RIVER_LIST_UNUSABLE_MESSAGE));
  });

  it('20 stations are enough, and an estimated count does not refuse', () => {
    expect(list(listOf(20))).toHaveLength(20);
    const estimated = listOf(79, 84);
    estimated.result.total_was_estimated = true;
    expect(list(estimated)).toHaveLength(79);
  });

  it.each<[string, Record<string, unknown>]>([
    ['no number', { STATION_ID: null }],
    ['a number that is no code', { STATION_ID: 'HD/1' }],
    ['an empty name', { NAME: ' ' }],
    ['a place in text', { GEOGR2: '55.86' }],
    ['a place outside Latvia', { GEOGR2: 54.9 }],
    ['an unreadable date', { BEGIN_DATE: '2026-02-30T00:00:00' }],
    ['a station that opens later', { BEGIN_DATE: '2026-12-28T23:15:00' }],
    ['a station that closed', { END_DATE: '2026-12-28T23:14:00' }]
  ])('skips a row with %s, and keeps the others', (_name, change) => {
    const body = fixture('stations');
    Object.assign(body.result.records[3]!, change);
    expect(list(body)).toHaveLength(83);
  });

  it('a number with two contents is dropped; an equal copy counts once', () => {
    const copy = (change: Record<string, unknown>): number => {
      const body = fixture('stations');
      body.result.records.push({ ...body.result.records[0], ...change });
      body.result.total = 85;
      return list(body).length;
    };
    expect(copy({})).toBe(84);
    expect(copy({ GEOGR1: 21.1 })).toBe(83);
  });

  it('a name is one clean line', () => {
    const body = fixture('stations');
    body.result.records[0]!.NAME = 'Liepājas\n## ezers';
    expect(list(body)[0]!.name).not.toContain('\n');
  });
});

describe('the levels', () => {
  it('74 stations have a value, below zero too', () => {
    const readings = parseLvgmcRiverReadings(fixture('readings'));
    expect(readings.size).toBe(74);
    expect([...readings.values()].every(({ level, flow }) => level!.rows.length > 0 && !level!.timeUnreadable && flow === undefined)).toBe(true);
    expect(readings.get('HD073141')!.level!.rows.find(({ atMs }) => atMs === at('22'))).toEqual({ atMs: at('22'), value: 240 });
    expect(Math.min(...readings.get('HD073418')!.level!.rows.map(({ value }) => value!))).toBeLessThan(0);
  });

  it('joined with the list they give the gauges of the design', () => {
    const gauges = joinNationalGauges(list(fixture('stations')), parseLvgmcRiverReadings(fixture('readings')));
    const points: Array<readonly [number, number]> = [DAUGAVPILS, RIGA];
    for (const point of points) {
      const shown = selectNationalGauges(gauges, 'lv', ...point, 6, NOW);
      expect(shown.length).toBeGreaterThan(3);
      expect(shown.slice(0, 3)).toEqual(selectNationalGauges(LATVIAN_GAUGES, 'lv', ...point, 3, NOW));
    }
  });

  it('the level of the sea and the temperature of the water are never read, also where they stand alone (G180, G410)', () => {
    const body = fixture('readings');
    const others = fixture('other-quantities').result.records;
    expect(new Set(others.map(row => row.ABBREVIATION))).toEqual(new Set(['SEHL', 'WTEMD']));
    let reads = 0;
    const counted = others.map(row => Object.defineProperty({ ...row }, 'VALUE', { get() { reads += 1; return 500; } }));
    const alone = { ...body, result: { ...body.result, records: [...body.result.records.slice(0, 600), ...counted] } };
    const expected = { ...body, result: { ...body.result, records: body.result.records.slice(0, 600) } };
    expect(parseLvgmcRiverReadings(alone)).toEqual(parseLvgmcRiverReadings(expected));
    expect(() => parseLvgmcRiverReadings({ ...body, result: { ...body.result, records: counted } })).toThrow(LVGMC_RIVER_READINGS_UNUSABLE_MESSAGE);
    expect(reads).toBe(0);
  });

  it.each<[string, () => unknown]>([
    ['an empty body', () => ''],
    ['no fields', () => ({})],
    ['success false', () => ({ ...fixture('readings'), success: false })],
    ['rows of which none can be read', () => ({ ...fixture('readings'), result: { ...fixture('readings').result, records: fixture('readings').result.records.map(() => ({ bad: true })) } })],
    ['the list', () => fixture('stations')],
    ['701 rows', () => { const body = fixture('readings'); body.result.records.push(body.result.records[0]!); return body; }],
    ['19 stations', () => {
      const body = fixture('readings');
      const kept = new Set([...new Set(body.result.records.map(row => row.STATION_ID))].slice(0, 19));
      body.result.records = body.result.records.filter(row => kept.has(row.STATION_ID));
      return body;
    }],
    ['a table with no values', () => {
      const body = fixture('readings');
      for (const row of body.result.records) delete row.VALUE;
      return body;
    }]
  ])('refuses %s', (_name, body) => {
    expect(() => parseLvgmcRiverReadings(body())).toThrow(new Error(LVGMC_RIVER_READINGS_UNUSABLE_MESSAGE));
  });

  it.each<[string, Record<string, unknown>]>([
    ['null', { VALUE: null }], ['no value', { VALUE: undefined }], ['a text', { VALUE: '240' }], ['an unreadable time', { DATETIME: '2026-12-28T24:00:00' }]
  ])('a newest row with %s withholds the series: no older value takes its place', (_name, change) => {
    const body = fixture('readings');
    Object.assign(body.result.records.find(row => row.STATION_ID === 'HD073141' && row.DATETIME === '2026-12-28T22:00:00')!, change);
    const gauges = joinNationalGauges(list(fixture('stations')), parseLvgmcRiverReadings(body));
    expect(selectNationalGauges(gauges, 'lv', ...DAUGAVPILS, 1, NOW).map(({ name }) => name)).toEqual(['Lenderņa']);
  });
});

describe('the queries', () => {
  it('name the table, the quantity and the size, and no place or station', () => {
    expect(LVGMC_RIVER_STATIONS_PARAMS).toEqual({ resource_id: '93fd5e2c-20c4-496e-a920-ff29bda20383', limit: 500 });
    expect(LVGMC_RIVER_READINGS_PARAMS).toEqual({
      resource_id: 'de5f06e9-6f44-497d-8ec2-72a2483608e8',
      limit: 700,
      sort: 'DATETIME desc',
      fields: 'STATION_ID,ABBREVIATION,DATETIME,VALUE',
      filters: '{"ABBREVIATION":"LIMEN"}'
    });
  });

  it('the weather reader still accepts 500 rows and no more', () => {
    const table = '17460efb-ae99-4d1d-8144-1068f184b05f';
    const body = (count: number) => ({ success: true, result: { resource_id: table, records: Array.from({ length: count }, () => ({})) } });
    expect(recordsOf(body(500), table, LVGMC_READINGS_UNUSABLE_MESSAGE)).toHaveLength(500);
    expect(() => recordsOf(body(501), table, LVGMC_READINGS_UNUSABLE_MESSAGE)).toThrow(LVGMC_READINGS_UNUSABLE_MESSAGE);
  });
});
