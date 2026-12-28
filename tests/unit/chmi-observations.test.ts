/**
 * CHMI's 10-minute station values (Czechia): the two lists, the day in the file name, the file of one station and
 * the reads.
 *
 * Fixtures recorded 2026-12-28 UTC: both lists cut to stations near six places, and three station files cut to ten
 * quantities and, for 27 December, to a few hours. `liberec` is Liberec (398 m), not a mountain station.
 */

import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGet, mockCreate } = vi.hoisted(() => {
  const get = vi.fn();
  return { mockGet: get, mockCreate: vi.fn(() => ({ get })) };
});
vi.mock('axios', async (importOriginal) => {
  const actual = await importOriginal<typeof import('axios')>();
  return { ...actual, default: { ...actual.default, create: mockCreate } };
});

import { ChmiObservationsService } from '../../src/services/chmiObservations.js';
import type { StationInfo, StationReading } from '../../src/types/measuredStation.js';
import {
  chmiFileDay,
  chmiReading,
  chmiStationParser,
  isChmiStationId,
  parseChmiQuantities,
  parseChmiStations,
  type ChmiValues
} from '../../src/utils/chmiObservations.js';
import { logger } from '../../src/utils/logger.js';
import { describeGarnishRead } from '../helpers/garnishReadContract.js';

const MINUTE = 60_000;
const at = (text: string): number => Date.parse(`2026-12-${text}Z`);
const LAST_OF_27 = at('27T23:50:00');
const NOW = at('28T00:34:00');

interface Table { data: { data: { header: unknown; values: unknown[][] } } }
const load = (name: string): Table =>
  JSON.parse(readFileSync(new URL(`../fixtures/chmi-observations/${name}.json`, import.meta.url), 'utf8')) as Table;
/** A recorded body with other rows. */
const rows = (name: string, change: (values: unknown[][]) => unknown[][]): Table => {
  const body = load(name);
  body.data.data.values = change(body.data.data.values);
  return body;
};
const withCell = (row: unknown[], column: number, value: unknown): unknown[] => row.map((old, i) => (i === column ? value : old));
const LIBUS_27 = 'libus-20261227';
const LIBUS_28 = 'libus-20261228';
const STATIONS = parseChmiStations(load('stations'));
const byId = (id: string): StationInfo => STATIONS.find((station) => station.stationId === id) as StationInfo;
const LIBUS = byId('0-20000-0-11520');
const parse = (body: unknown, id = LIBUS.stationId): ChmiValues => chmiStationParser(id)(body);

/** The file of 27 December with one cell changed in the row of a quantity and time. */
const cell = (element: string, time: string, column: 'VAL' | 'QUALITY' | 'DT', value: unknown): Table =>
  rows(LIBUS_27, (values) => {
    const row = values.find((entry) => entry[1] === element && entry[2] === `2026-12-${time}Z`) as unknown[];
    expect(row).toBeDefined();
    row[{ DT: 2, VAL: 3, QUALITY: 5 }[column]] = value;
    return values;
  });
const LAST = '27T23:50:00';

const EXPECTED: StationReading = {
  stationId: '0-20000-0-11520',
  name: 'Praha, Libuš',
  latitude: 50.007778,
  longitude: 14.446944,
  elevationM: 302.04,
  observedAtMs: LAST_OF_27,
  temperatureC: 3.5,
  humidityPct: 83,
  windKmh: 1.9 * 3.6,
  windDirectionDeg: 231,
  gustKmh: 4.3 * 3.6,
  precipitation: { mm: 0, periodMinutes: 10, endMs: LAST_OF_27 }
};

describe('chmiFileDay', () => {
  it.each([
    ['28T00:00:00', '20261227'],
    ['28T00:30:00', '20261227'],
    ['28T01:05:00', '20261227'],
    ['28T01:09:59.999', '20261227'],
    ['28T01:10:00', '20261228'],
    ['28T01:15:00', '20261228'],
    // 00:30 on the 29th in Prague.
    ['28T23:30:00', '20261228']
  ])('at %sZ the file is that of %s', (clock, day) => {
    expect(chmiFileDay(at(clock))).toBe(day);
  });

  it('is the UTC day on a computer in any zone', () => {
    const saved = process.env.TZ;
    const instants: Array<[string, string]> = [['28T01:05:00', '20261227'], ['28T01:15:00', '20261228'], ['29T00:30:00', '20261228']];
    const differs: string[] = [];
    try {
      for (const zone of ['America/Denver', 'Europe/Prague', 'UTC']) {
        process.env.TZ = zone;
        for (const [clock, day] of instants) {
          const then = new Date(at(clock) - 70 * 60_000);
          if (then.getDate() !== then.getUTCDate()) differs.push(zone);
          expect(chmiFileDay(at(clock))).toBe(day);
        }
      }
    } finally {
      if (saved === undefined) delete process.env.TZ;
      else process.env.TZ = saved;
    }
    // The zone did change, and the local day was another one.
    expect(new Set(differs)).toEqual(new Set(['America/Denver', 'Europe/Prague']));
  });

  it('goes over the end of the year', () => {
    expect(chmiFileDay(Date.parse('2027-01-01T00:40:00Z'))).toBe('20261231');
  });
});

describe('parseChmiStations', () => {
  it('reads latitude and longitude the right way round, and names with commas', () => {
    expect(LIBUS).toEqual({ stationId: '0-20000-0-11520', name: 'Praha, Libuš', latitude: 50.007778, longitude: 14.446944, elevationM: 302.04 });
  });

  it('keeps a number that is there twice with the same content, and drops one with two places', () => {
    const count = (name: string): number => load('stations').data.data.values.filter((row) => row[2] === name).length;
    expect([count('Petrovice, Krásný Les'), count('Radějov')]).toEqual([2, 2]);
    expect(byId('0-203-0-11502020001').name).toBe('Petrovice, Krásný Les');
    expect(byId('0-203-0-41302058001')).toBeUndefined();
  });

  it('a height of 0 is no height, and one below or above it is', () => {
    const height = (value: unknown): number | undefined =>
      parseChmiStations(rows('stations', (v) => v.map((row) => (row[0] === LIBUS.stationId ? withCell(row, 5, value) : row)))).find(
        (station) => station.stationId === LIBUS.stationId
      )?.elevationM;
    expect(height(0)).toBeUndefined();
    expect(height(null)).toBeUndefined();
    expect(height('302')).toBeUndefined();
    expect(height(1)).toBe(1);
  });

  it('leaves out a bad row only', () => {
    const all = STATIONS.length;
    const without = (column: number, value: unknown): number =>
      parseChmiStations(rows('stations', (v) => v.map((row) => (row[0] === LIBUS.stationId ? withCell(row, column, value) : row)))).length;
    for (const [column, value] of [[0, '../x'], [0, 11520], [2, ''], [2, null], [3, '14.4'], [4, 91], [4, null]] as const) {
      expect(without(column, value)).toBe(all - 1);
    }
    expect(parseChmiStations(rows('stations', (v) => [...v, 'x' as never, [], [1]]))).toHaveLength(all);
  });

  it('takes the number of a file name only', () => {
    expect(isChmiStationId('0-203-0-41302058001')).toBe(true);
    for (const bad of ['0-20000-0-1152', '0-20000-0-11520/', '0-20000-11520', '11520', '../0-20000-0-11520', '', 11520, null]) {
      expect(isChmiStationId(bad)).toBe(false);
    }
  });

  it.each<[string, () => unknown]>([
    ['nothing', () => ''],
    ['text', () => JSON.stringify(load('stations'))],
    ['no table', () => ({ data: {} })],
    ['no rows', () => rows('stations', () => [])],
    ['a missing column', () => { const b = load('stations'); b.data.data.header = 'WSI,GH_ID,FULL_NAME,GEOGR1,GEOGRX,ELEVATION,BEGIN_DATE'; return b; }],
    ['a column twice', () => { const b = load('stations'); b.data.data.header = 'WSI,GEOGR2,FULL_NAME,GEOGR1,GEOGR2,ELEVATION,BEGIN_DATE'; return b; }],
    ['a header that is no text', () => { const b = load('stations'); b.data.data.header = ['WSI']; return b; }],
    ['over 5,000 rows', () => rows('stations', (v) => Array.from({ length: 5_001 }, () => v[0]))],
    ['the other list', () => load('quantities')]
  ])('refuses %s', (_name, body) => {
    expect(() => parseChmiStations(body())).toThrow(/^Czech station list returned an unusable response$/);
  });
});

describe('parseChmiQuantities', () => {
  it('gives the stations with a 10-minute temperature', () => {
    const numbers = parseChmiQuantities(load('quantities'));
    expect(numbers).toContain(LIBUS.stationId);
    // Brno, Židenice is the nearest station to the middle of Brno, and has none.
    expect(byId('0-203-0-41502109601').name).toBe('Brno, Židenice');
    expect(numbers).not.toContain('0-203-0-41502109601');
    expect(numbers).toHaveLength(50);
  });

  it.each<[string, () => unknown]>([
    ['a list with no temperature', () => rows('quantities', (v) => v.filter((row) => row[2] !== 'T'))],
    ['a list with hourly temperatures only', () => rows('quantities', (v) => v.map((row) => withCell(row, 0, '1H')))],
    ['the other list', () => load('stations')],
    ['over 50,000 rows', () => rows('quantities', (v) => Array.from({ length: 50_001 }, () => v[0]))]
  ])('refuses %s', (_name, body) => {
    expect(() => parseChmiQuantities(body())).toThrow(/^Czech station quantities returned an unusable response$/);
  });
});

describe('chmiStationParser', () => {
  it('reads the last row of 27 December by hand: 3.5 °C, 83 %, 1.9 m/s from 231°, gust 4.3 m/s, 0 mm', () => {
    expect(chmiReading(LIBUS, parse(load(LIBUS_27)), NOW)).toEqual(EXPECTED);
  });

  it('reads rain with its own row: 0.5 mm at 10:10Z in Liberec', () => {
    const until = rows('liberec-20261227', (v) => v.filter((row) => String(row[2]) <= '2026-12-27T10:10:00Z'));
    expect(parse(until, '0-20000-0-11603').precipitation).toEqual({ mm: 0.5, periodMinutes: 10, endMs: at('27T10:10:00') });
  });

  it('the order of the rows and of the columns changes nothing', () => {
    expect(parse(rows(LIBUS_27, (v) => [...v].reverse()))).toEqual(parse(load(LIBUS_27)));
    const turned = rows(LIBUS_27, (v) => v.map((row) => [...row].reverse()));
    turned.data.data.header = 'QUALITY,FLAG,VAL,DT,ELEMENT,STATION';
    expect(parse(turned)).toEqual(parse(load(LIBUS_27)));
  });

  it('takes quality 0 and 5, and no other, each value on its own', () => {
    for (const good of [0, 5]) expect(parse(cell('H', LAST, 'QUALITY', good)).humidityPct).toBe(83);
    for (const bad of [1, 2, 3, 4, 6, null, '5']) {
      const values = parse(cell('H', LAST, 'QUALITY', bad));
      expect(values).not.toHaveProperty('humidityPct');
      expect(values.temperatureC).toBe(3.5);
    }
  });

  it('the recorded suspect temperature of 13:30Z as the newest gives none, and the row before never stands in', () => {
    const until = rows(LIBUS_27, (v) => v.filter((row) => String(row[2]) <= '2026-12-27T13:30:00Z'));
    const values = parse(until);
    expect(values).toMatchObject({ observedAtMs: at('27T13:30:00'), humidityPct: 63 });
    expect(values).not.toHaveProperty('temperatureC');
    expect(chmiReading(LIBUS, values, at('27T13:40:00'))).toBeUndefined();
  });

  it.each(['', null, 99, '3.5'])('a newest temperature of %s gives none', (value) => {
    expect(parse(cell('T', LAST, 'VAL', value))).not.toHaveProperty('temperatureC');
  });

  it('takes the wind of the same time only, and no direction or gust without a speed', () => {
    const later = parse(cell('Fprum', LAST, 'DT', '2026-12-27T23:59:00Z'));
    for (const key of ['windKmh', 'windDirectionDeg', 'gustKmh']) expect(later).not.toHaveProperty(key);
    expect(later.observedAtMs).toBe(LAST_OF_27);
  });

  it('two different values of one quantity and time are none, and the same one twice is one', () => {
    const twice = (value: number): ChmiValues =>
      parse(rows(LIBUS_27, (v) => [...v, [LIBUS.stationId, 'H', `2026-12-${LAST}Z`, value, '', 5], [LIBUS.stationId, 'H', `2026-12-${LAST}Z`, 83, '', 5]]));
    expect(twice(83).humidityPct).toBe(83);
    expect(twice(84)).not.toHaveProperty('humidityPct');
  });

  it('skips a bad row and the rows of another station', () => {
    const other = ['0-20000-0-11603', 'T', '2026-12-27T23:55:00Z', 9, '', 5];
    const badTime = [LIBUS.stationId, 'T', '2026-12-32T00:00:00Z', 9, '', 5];
    const localTime = [LIBUS.stationId, 'T', '2026-12-28T00:50:00', 9, '', 5];
    expect(parse(rows(LIBUS_27, (v) => [other, badTime, localTime, [], null as never, ...v]))).toEqual(parse(load(LIBUS_27)));
  });

  it('a file with rows and no temperature is read, and gives no reading', () => {
    expect(parse(rows(LIBUS_27, (v) => v.filter((row) => row[1] !== 'T')))).toEqual({});
    expect(chmiReading(LIBUS, {}, NOW)).toBeUndefined();
  });

  it.each<[string, () => unknown]>([
    ['nothing', () => ''],
    ['the file of another station', () => load('liberec-20261227')],
    ['no row', () => rows(LIBUS_27, () => [])],
    ['no row with a time', () => rows(LIBUS_27, (v) => v.map((row) => withCell(row, 2, 'x')))],
    ['a list', () => load('stations')],
    ['over 10,000 rows', () => rows(LIBUS_27, (v) => Array.from({ length: 10_001 }, () => v[0]))]
  ])('refuses %s', (_name, body) => {
    expect(() => parse(body())).toThrow(/^Czech station readings returned an unusable response$/);
  });

  it('holds the age to 90 minutes and the future to 5', () => {
    const values = parse(load(LIBUS_27));
    const shown = (ms: number): boolean => chmiReading(LIBUS, values, LAST_OF_27 + ms) !== undefined;
    expect([shown(75 * MINUTE), shown(90 * MINUTE), shown(90 * MINUTE + 1)]).toEqual([true, true, false]);
    expect([shown(-5 * MINUTE), shown(-5 * MINUTE - 1)]).toEqual([true, false]);
  });
});

const BASE = 'https://opendata.chmi.cz/meteorology/climate/now';
const listUrl = (day: string): string => `${BASE}/metadata/meta1-${day}.json`;
const quantitiesUrl = (day: string): string => `${BASE}/metadata/meta2-${day}.json`;
const fileUrl = (id: string, day: string): string => `${BASE}/data/10m-${id}-${day}.json`;
const CONTACT = 'the Czech station readings service';
const SECRETS = ['opendata', 'metadata', '11520', 'Libuš', '50.0', '14.4', '20261'];

describeGarnishRead(mockGet, mockCreate, {
  operation: 'getStations',
  service: 'CHMI',
  label: 'Czech station list',
  contact: CONTACT,
  make: () => new ChmiObservationsService(),
  call: (service) => service.getStations(),
  body: () => load('stations'),
  client: 0,
  maxBytes: 1_048_576,
  accept: 'application/json',
  unusable: [['a page', () => '<html></html>']],
  secrets: SECRETS
});

describeGarnishRead(mockGet, mockCreate, {
  operation: 'getQuantities',
  service: 'CHMI',
  label: 'Czech station quantities',
  contact: CONTACT,
  make: () => new ChmiObservationsService(),
  call: (service) => service.getQuantities(),
  body: () => load('quantities'),
  client: 1,
  maxBytes: 4_194_304,
  accept: 'application/json',
  unusable: [['a page', () => '<html></html>']],
  secrets: SECRETS
});

describeGarnishRead(mockGet, mockCreate, {
  operation: 'getValues',
  service: 'CHMI',
  label: 'Czech station readings',
  contact: CONTACT,
  make: () => new ChmiObservationsService(),
  call: (service) => service.getValues(LIBUS.stationId),
  body: () => load(LIBUS_27),
  client: 2,
  maxBytes: 2_097_152,
  accept: 'application/json',
  unusable: [['a page', () => '<html></html>'], ['another station', () => load('liberec-20261227')]],
  secrets: SECRETS
});

describe('ChmiObservationsService', () => {
  const urls = (): string[] => mockGet.mock.calls.map(([url]) => url as string);
  const files = (): string[] => urls().filter((url) => url.includes('/data/'));
  /** The body of a station file, by number and day. Default: Libuš's own rows under the number asked for. */
  let answer: (id: string, day: string) => unknown;
  const asStation = (id: string, day: string): Table =>
    rows(day === '20261228' ? LIBUS_28 : LIBUS_27, (v) => v.map((row) => withCell(row, 0, id)));

  const near = (
    point: readonly [number, number, number?], elevation: Promise<unknown> | undefined = Promise.resolve(point[2]),
    isOver?: () => boolean, service = new ChmiObservationsService()
  ): Promise<StationReading[]> => service.getReadingsNear(point[0], point[1], isOver, elevation);
  const AT_LIBUS = [50.007778, 14.446944, 302] as const;
  const PRAGUE = [50.08, 14.44, 200] as const;
  const BRNO = [49.195, 16.608, 230] as const;
  const SNEZKA = [50.736, 15.74, 1602] as const;
  const KARLOV = '0-20000-0-11519';
  const VINOHRADY = '0-203-0-11201020001';

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    mockGet.mockReset();
    answer = asStation;
    mockGet.mockImplementation(async (url: string) => {
      if (url.includes('/meta1-')) return { status: 200, data: load('stations') };
      if (url.includes('/meta2-')) return { status: 200, data: load('quantities') };
      const [, id, day] = /\/data\/10m-(.+)-(\d{8})\.json$/.exec(url) as RegExpExecArray;
      const data = answer(id, day);
      if (data instanceof Error) throw data;
      return { status: 200, data };
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("at 00:34Z it reads yesterday's lists and file, with no coordinate, and then the cache", async () => {
    const service = new ChmiObservationsService();
    expect(await near(AT_LIBUS, undefined, undefined, service)).toEqual([EXPECTED]);
    expect(urls()).toEqual([listUrl('20261227'), quantitiesUrl('20261227'), fileUrl(LIBUS.stationId, '20261227')]);
    for (const [, config] of mockGet.mock.calls) expect(config).toEqual({ params: {} });
    await near(AT_LIBUS, undefined, undefined, service);
    expect(mockGet).toHaveBeenCalledTimes(3);
  });

  it("at 01:15Z it reads today's file, and never the one it holds for yesterday; the lists stay", async () => {
    const service = new ChmiObservationsService();
    vi.setSystemTime(at('28T01:06:00'));
    expect((await near(AT_LIBUS, undefined, undefined, service))[0].observedAtMs).toBe(LAST_OF_27);
    vi.setSystemTime(at('28T01:15:00'));
    expect((await near(AT_LIBUS, undefined, undefined, service))[0]).toMatchObject({ observedAtMs: at('28T00:50:00'), temperatureC: 3.8, humidityPct: 81 });
    expect(urls()).toEqual([
      listUrl('20261227'), quantitiesUrl('20261227'), fileUrl(LIBUS.stationId, '20261227'), fileUrl(LIBUS.stationId, '20261228')
    ]);
  });

  it('Prague asks for Karlov, then for Vinohrady, and never for a third', async () => {
    expect((await near(PRAGUE))[0]).toMatchObject({ name: 'Praha, Karlov', elevationM: 260.5 });
    expect(files()).toEqual([fileUrl(KARLOV, '20261227')]);
    mockGet.mockClear();
    answer = (id, day) => rows(LIBUS_27, (v) => asStation(id, day).data.data.values.filter((_r, i) => v[i][1] !== 'T'));
    expect(await near(PRAGUE)).toEqual([]);
    expect(files()).toEqual([fileUrl(KARLOV, '20261227'), fileUrl(VINOHRADY, '20261227')]);
  });

  it('a file that fails brings in the second station, and is the error when that has no reading', async () => {
    answer = (id, day) => (id === KARLOV ? Object.assign(new Error('x'), { response: { status: 404 } }) : asStation(id, day));
    expect((await near(PRAGUE))[0].stationId).toBe(VINOHRADY);
    answer = (id) => (id === KARLOV ? Object.assign(new Error('x'), { response: { status: 404 } }) : load('liberec-20261227'));
    await expect(near(PRAGUE)).rejects.toThrow('Czech station readings returned status 404');
  });

  it('a first temperature that does not fit brings in the second station and stays before it', async () => {
    const read = new ChmiObservationsService().getReadingsNear(PRAGUE[0], PRAGUE[1], undefined, Promise.resolve(PRAGUE[2]), () => false);
    expect((await read).map(({ stationId }) => stationId)).toEqual([KARLOV, VINOHRADY]);
  });

  it('Brno passes over the two nearer stations with no temperature; on the summit of Sněžka its own station is read', async () => {
    expect((await near(BRNO))[0].name).toBe('Brno, Žabovřesky');
    expect((await near(SNEZKA))[0].name).toBe('Sněžka, Poštovna');
    expect(files()).toEqual([fileUrl('0-203-0-11721', '20261227'), fileUrl('0-20000-0-11653', '20261227')]);
  });

  it('starts the two lists together, and asks for no file without an elevation or while it is not there', async () => {
    expect(await near([50.08, 14.44], Promise.resolve(undefined))).toEqual([]);
    expect(await new ChmiObservationsService().getReadingsNear(50.08, 14.44)).toEqual([]);
    void near(PRAGUE, new Promise(() => undefined));
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
    expect(files()).toEqual([]);
    expect(mockGet).toHaveBeenCalledTimes(6);
  });

  it('asks for the second list while the first is still open', async () => {
    const answer = mockGet.getMockImplementation() as (url: string) => Promise<unknown>;
    let release!: () => void;
    const open = new Promise<void>((resolve) => { release = resolve; });
    mockGet.mockImplementation(async (url: string) => {
      if (url.includes('meta1')) await open;
      return answer(url);
    });
    const pending = near(PRAGUE);
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
    expect(mockGet.mock.calls.map(([url]) => /meta\d/.exec(url as string)?.[0])).toEqual(['meta1', 'meta2']);
    release();
    await pending;
  });

  it('one list that fails ends the reading, with no unhandled rejection', async () => {
    mockGet.mockImplementation(async () => {
      throw Object.assign(new Error('x'), { response: { status: 503 } });
    });
    await expect(near(PRAGUE)).rejects.toThrow('Czech station list server error (status 503)');
    expect(files()).toEqual([]);
  });

  it('asks for nothing more once the section is over', async () => {
    expect(await near(PRAGUE, undefined, () => true)).toEqual([]);
    expect(files()).toEqual([]);
    answer = () => new Error('x');
    let asked = 0;
    expect(await near(PRAGUE, undefined, () => asked++ > 0)).toEqual([]);
    expect(files()).toEqual([fileUrl(KARLOV, '20261227')]);
  });

  it('a number that is not one never reaches a URL', async () => {
    await expect(new ChmiObservationsService().getValues('../x')).rejects.toThrow('Czech station number is not usable');
    expect(mockGet).not.toHaveBeenCalled();
  });
});
