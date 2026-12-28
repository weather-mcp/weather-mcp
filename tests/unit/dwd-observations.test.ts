/**
 * DWD's 10-minute station values: the list, the files, the choice of stations, the join and the reads.
 *
 * Fixtures recorded 2026-12-27, about 17:50Z: the three files of Berlin-Tempelhof (00433) whole, and a cut of the
 * station list with lines cut to 140 characters (the rest is spaces).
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

import { DwdObservationsService } from '../../src/services/dwdObservations.js';
import type { StationInfo, StationReading } from '../../src/types/measuredStation.js';
import {
  chooseDwdStations,
  dwdFileParser,
  isDwdStationId,
  joinDwdReading,
  parseDwdStations,
  type DwdQuantity
} from '../../src/utils/dwdObservations.js';
import { calculateDistance } from '../../src/utils/distance.js';
import { readFirstZipEntry } from '../../src/utils/kmz.js';
import { logger } from '../../src/utils/logger.js';
import { describeGarnishRead } from '../helpers/garnishReadContract.js';
import { zipOf } from '../helpers/zip.js';

const NOW = Date.parse('2026-12-27T17:50:00Z');
const TEN_TO_FIVE = Date.parse('2026-12-27T16:50:00Z');
const MINUTE = 60_000;

const load = (name: string): Buffer => readFileSync(new URL(`../fixtures/dwd-observations/${name}`, import.meta.url));
const LIST = load('stations.txt');
const RECORDED: Record<DwdQuantity, Buffer> = {
  temperature: load('tu_00433.zip'),
  wind: load('ff_00433.zip'),
  precipitation: load('rr_00433.zip')
};
const QUANTITIES = ['temperature', 'wind', 'precipitation'] as const;
const textOf = (quantity: DwdQuantity): string => readFirstZipEntry(RECORDED[quantity], '.txt');
/** The recorded file with one change to its text, for a station of our choice. */
const changed = (quantity: DwdQuantity, change: (text: string) => string, id = '433'): Buffer =>
  zipOf(['f.txt', change(textOf(quantity)).replaceAll('        433;', `${id.padStart(11)};`)]);

const STATIONS = parseDwdStations(LIST, NOW);
const byId = (id: string): StationInfo | undefined => STATIONS.find((station) => station.stationId === id);
const TEMPELHOF = byId('00433') as StationInfo;

const BERLIN = [52.52, 13.405] as const;
const GARMISCH = [47.4917, 11.0955] as const;
const FLENSBURG = [54.7937, 9.4469] as const;

const EXPECTED: StationReading = {
  stationId: '00433',
  name: 'Berlin-Tempelhof',
  latitude: 52.4676,
  longitude: 13.402,
  elevationM: 48,
  observedAtMs: TEN_TO_FIVE,
  temperatureC: 5.5,
  humidityPct: 77.8,
  // The wind of 16:50Z, by hand from the file.
  windKmh: 3.2 * 3.6,
  windDirectionDeg: 230,
  precipitation: { mm: 0, periodMinutes: 10, endMs: TEN_TO_FIVE }
};

describe('parseDwdStations', () => {
  it('reads a line by its columns, with spaces and umlauts in the name', () => {
    expect(TEMPELHOF).toEqual({ stationId: '00433', name: 'Berlin-Tempelhof', latitude: 52.4676, longitude: 13.402, elevationM: 48 });
    expect(byId('00427')?.name).toBe('Berlin Brandenburg');
    expect(byId('03379')?.name).toBe('München-Stadt');
    expect(byId('02708')?.name).toBe('Kohlgrub, Bad (Rosshof)');
  });

  it('keeps a height of 0, which is a true one at the coast, and never prints -0', () => {
    expect(byId('00102')?.elevationM).toBe(0);
    expect(Object.is(byId('05839')?.elevationM, 0)).toBe(true);
  });

  it('keeps stations listed until the day of receipt or the day before, and no older one', () => {
    expect(byId('00445')).toBeDefined();
    for (const old of ['00091', '00850', '02961', '03086', '05347']) expect(byId(old)).toBeUndefined();
    const nextDay = parseDwdStations(LIST, Date.parse('2026-12-28T00:05:00Z')).map((station) => station.stationId);
    expect(nextDay).toContain('00433');
    expect(nextDay).not.toContain('00445');
  });

  it('leaves out one bad line, and a number that stands there twice with different content', () => {
    const text = LIST.toString('latin1');
    const line = text.split('\n').find((l) => l.startsWith('00433')) as string;
    const ids = (body: string): string[] => parseDwdStations(Buffer.from(body, 'latin1'), NOW).map((s) => s.stationId);
    expect(ids(text.replace(line, line.replace('20261227', '20261327')))).not.toContain('00433');
    expect(ids(text.replace(line, line.replace('52.4676', '92.4676')))).not.toContain('00433');
    expect(ids(`${text}${line}\n`)).toContain('00433');
    expect(ids(`${text}${line.replace('Tempelhof', 'Tempelhog')}\n`)).not.toContain('00433');
  });

  it.each<[string, unknown]>([
    ['text', LIST.toString('latin1')],
    ['a page', Buffer.from('<html></html>')],
    ['no bytes', Buffer.alloc(0)],
    ['the heading only', LIST.subarray(0, 230)],
    ['too many lines', Buffer.concat([LIST, Buffer.alloc(5_000, 10)])]
  ])('refuses %s', (_name, body) => {
    expect(() => parseDwdStations(body, NOW)).toThrow('German station list returned an unusable response');
  });

  it('refuses a list with no current station', () => {
    expect(() => parseDwdStations(LIST, Date.parse('2027-03-01T00:00:00Z'))).toThrow('unusable');
  });
});

describe('dwdFileParser', () => {
  it('reads the recorded files by column name', () => {
    expect(dwdFileParser('temperature', '00433')(RECORDED.temperature).at(-1)).toEqual({ observedAtMs: TEN_TO_FIVE, values: [5.5, 77.8] });
    expect(dwdFileParser('wind', '00433')(RECORDED.wind).at(-1)).toEqual({ observedAtMs: TEN_TO_FIVE + 30 * MINUTE, values: [2.9, 230] });
    expect(dwdFileParser('precipitation', '00433')(RECORDED.precipitation).at(-1)?.values).toEqual([0]);
  });

  it('follows the columns when their order changes', () => {
    const body = zipOf(['f.txt', 'RF_10; TT_10 ;MESS_DATUM;STATIONS_ID;eor\n  80.0;  -3.5;202612271650;   433;eor\n']);
    expect(dwdFileParser('temperature', '00433')(body)).toEqual([{ observedAtMs: TEN_TO_FIVE, values: [-3.5, 80] }]);
  });

  it('leaves out a row that cannot be read', () => {
    const count = (body: Buffer): number => dwdFileParser('temperature', '00433')(body).length;
    const all = count(RECORDED.temperature);
    expect(all).toBe(102);
    expect(count(changed('temperature', (t) => t.replace('202612271650', '202612272560')))).toBe(all - 1);
    expect(count(changed('temperature', (t) => t.replace('202612271650;', '')))).toBe(all - 1);
  });

  it.each<[string, () => unknown]>([
    ['text', () => textOf('temperature')],
    ['a page', () => Buffer.from('<html></html>')],
    ['an archive cut short', () => RECORDED.temperature.subarray(0, 900)],
    ['an archive with no text entry', () => zipOf(['f.csv', textOf('temperature')])],
    ['another station', () => changed('temperature', (t) => t, '4330')],
    ['a missing column', () => changed('temperature', (t) => t.replace('TT_10', 'TX_10'))],
    ['a column that is there twice', () => changed('temperature', (t) => t.replace('TD_10', 'TT_10'))],
    ['times that do not rise', () => changed('temperature', (t) => t.replace('202612271650', '202612271640'))],
    ['no row', () => zipOf(['f.txt', `${textOf('temperature').split('\n')[0]}\n`])],
    ['too many rows', () => changed('temperature', (t) => t + 'x\n'.repeat(1_000))],
    ['more than 64 KiB', () => zipOf(['f.txt', textOf('temperature') + '\n'.repeat(70_000)])]
  ])('refuses %s, with a text of its own', (_name, body) => {
    expect(() => dwdFileParser('temperature', '00433')(body())).toThrow(/^German station temperatures returned an unusable response$/);
  });

  it('takes a station number of five digits only', () => {
    expect(isDwdStationId('00433')).toBe(true);
    for (const bad of ['433', '000433', '0043a', '00433/', '../00', '', 433, null]) expect(isDwdStationId(bad)).toBe(false);
  });
});

describe('chooseDwdStations', () => {
  const choose = (point: readonly [number, number], elevation: unknown): string[] =>
    chooseDwdStations(STATIONS, point[0], point[1], elevation).map((station) => station.stationId);

  it('takes the two nearest, the nearest first', () => {
    expect(choose(BERLIN, 38)).toEqual(['00433', '00420']);
  });

  it('takes the valley of Garmisch, and never the Zugspitze or the high ground', () => {
    expect(choose(GARMISCH, 708)).toEqual(['01550', '02708']);
    const without = STATIONS.filter((station) => station.stationId !== '01550' && station.stationId !== '02708');
    expect(chooseDwdStations(without, ...GARMISCH, 708)).toEqual([]);
    // The height limit comes before the cut to two.
    expect(choose(GARMISCH, 2900)).toEqual(['05792']);
  });

  it('takes none near Flensburg, where the nearest one is 30 km away', () => {
    expect(choose(FLENSBURG, 20)).toEqual([]);
  });

  it.each([
    [13.39, 24.5, 1],
    [13.4, 25.1, 0]
  ])('a station at the same latitude and %s° E, %s km away: %i chosen', (longitude, km, count) => {
    expect(calculateDistance(55.605, 13, 55.605, longitude)).toBeCloseTo(km, 1);
    expect(chooseDwdStations([{ ...TEMPELHOF, latitude: 55.605, longitude }], 55.605, 13, 48)).toHaveLength(count);
  });

  it('has no choice without a finite elevation', () => {
    for (const bad of [undefined, null, Number.NaN, '38', Number.POSITIVE_INFINITY]) expect(choose(BERLIN, bad)).toEqual([]);
  });

  it('holds the height limit to the metre, and breaks a tie by number', () => {
    const only = [{ ...TEMPELHOF }, { ...TEMPELHOF, stationId: '00100' }];
    expect(chooseDwdStations(only, ...BERLIN, 248).map((s) => s.stationId)).toEqual(['00100', '00433']);
    expect(chooseDwdStations(only, ...BERLIN, 248.1)).toEqual([]);
    expect(chooseDwdStations([{ ...TEMPELHOF, elevationM: undefined }], ...BERLIN, 38)).toEqual([]);
  });
});

describe('joinDwdReading', () => {
  const files = (over: Partial<Record<DwdQuantity, Buffer>> = {}) =>
    QUANTITIES.map((quantity) => dwdFileParser(quantity, '00433')(over[quantity] ?? RECORDED[quantity]));
  const join = (over: Partial<Record<DwdQuantity, Buffer>> = {}, nowMs = NOW): StationReading | undefined => {
    const [temperature, wind, precipitation] = files(over);
    return joinDwdReading(TEMPELHOF, temperature, wind, precipitation, nowMs);
  };
  /** The recorded file with another value in the row of 16:50Z. */
  const at1650 = (quantity: DwdQuantity, from: string, to: string): Buffer =>
    changed(quantity, (t) => t.replace(/^.*202612271650.*$/m, (line) => {
      expect(line).toContain(from);
      return line.replace(from, to);
    }));

  it('joins the three files at the time of the temperature, not at their own newest', () => {
    expect(join()).toEqual(EXPECTED);
  });

  it.each(['  99.0', '-999', '      '])('gives nothing when the newest temperature is "%s", although the row before has 5.6 °C', (value) => {
    expect(join({ temperature: at1650('temperature', '   5.5', value) })).toBeUndefined();
  });

  it('holds the age to 90 minutes and the future to 5', () => {
    expect(join({}, TEN_TO_FIVE + 90 * MINUTE)).toBeDefined();
    expect(join({}, TEN_TO_FIVE + 90 * MINUTE + 1)).toBeUndefined();
    expect(join({}, TEN_TO_FIVE - 5 * MINUTE)).toBeDefined();
    expect(join({}, TEN_TO_FIVE - 5 * MINUTE - 1)).toBeUndefined();
    expect(join({}, Number.NaN)).toBeUndefined();
  });

  it('reads -999 as no value for each quantity, and no direction without a speed', () => {
    expect(join({ temperature: at1650('temperature', '77.8', '-999') })).not.toHaveProperty('humidityPct');
    expect(join({ precipitation: at1650('precipitation', '   0.00', '-999') })).not.toHaveProperty('precipitation');
    const noDirection = join({ wind: at1650('wind', ' 230', '-999') });
    expect(noDirection).toHaveProperty('windKmh');
    expect(noDirection).not.toHaveProperty('windDirectionDeg');
    const noSpeed = join({ wind: at1650('wind', '3.2', '-999') });
    expect(noSpeed).not.toHaveProperty('windKmh');
    expect(noSpeed).not.toHaveProperty('windDirectionDeg');
  });

  describe("the precipitation indicator, DWD's own word for the 10 minutes", () => {
    const ZERO = { mm: 0, periodMinutes: 10, endMs: TEN_TO_FIVE };
    const row = (cells: string): Buffer => at1650('precipitation', '   0;   0.00;   0;', cells);

    it('1 is precipitation, whatever the amount', () => {
      expect(join({ precipitation: row('   8;   0.00;   1;') })?.precipitation).toEqual({ ...ZERO, detected: true });
      expect(join({ precipitation: row('   8;   0.30;   1;') })?.precipitation).toEqual({ ...ZERO, mm: 0.3, detected: true });
    });

    it.each(['   0', '-999', '    ', '   2', '   3', '   x'])('"%s" says nothing', (indicator) => {
      expect(join({ precipitation: row(`   0;   0.00;${indicator};`) })?.precipitation).toStrictEqual(ZERO);
    });

    it('is found by its name, and a file without it, or with it twice, is still used', () => {
      const file = (header: string, cells: string): Buffer =>
        zipOf(['f.txt', `RWS_10;${header};MESS_DATUM;STATIONS_ID;eor\n  0.00;${cells};202612271650;   433;eor\n`]);
      expect(join({ precipitation: file(' RWS_IND_10 ;RWS_DAU_10', '  1;  0') })?.precipitation).toEqual({ ...ZERO, detected: true });
      expect(join({ precipitation: file('RWS_DAU_10;OTHER', '  1;  1') })?.precipitation).toStrictEqual(ZERO);
      expect(join({ precipitation: file('RWS_IND_10;RWS_IND_10', '  1;  1') })?.precipitation).toStrictEqual(ZERO);
    });

    it('without an amount there is still no line', () => {
      expect(join({ precipitation: row('   8;   -999;   1;') })).not.toHaveProperty('precipitation');
    });
  });

  it('leaves out the wind of a file that has no row of that time', () => {
    const reading = join({ wind: changed('wind', (t) => t.replace(/^[^\n]*202612271650[^\n]*\n/m, '')) });
    expect(reading).toEqual({ ...EXPECTED, windKmh: undefined, windDirectionDeg: undefined });
  });
});

describeGarnishRead(mockGet, mockCreate, {
  operation: 'getStations',
  service: 'DWD',
  label: 'German station list',
  contact: 'the German station readings service',
  make: () => new DwdObservationsService(),
  call: (service) => {
    vi.setSystemTime(NOW);
    return service.getStations();
  },
  body: () => LIST,
  client: 0,
  maxBytes: 4_194_304,
  accept: 'text/plain',
  unusable: [['a page', () => Buffer.from('<html></html>')]],
  secrets: ['opendata', 'zehn_now', '00433', 'Tempelhof', '52.4']
});

describe.each([
  ['temperature', 1, 'German station temperatures'],
  ['wind', 2, 'German station winds'],
  ['precipitation', 3, 'German station precipitation']
] as const)('the file of %s', (quantity, client, label) => {
  describeGarnishRead(mockGet, mockCreate, {
    operation: 'getFile',
    service: 'DWD',
    label,
    contact: 'the German station readings service',
    make: () => new DwdObservationsService(),
    call: (service) => service.getFile(quantity, '00433'),
    body: () => RECORDED[quantity],
    client,
    maxBytes: 65_536,
    accept: 'application/zip',
    unusable: [['a page', () => Buffer.from('<html></html>')], ['another quantity', () => RECORDED[quantity === 'wind' ? 'temperature' : 'wind']]],
    secrets: ['opendata', '10minutenwerte', '00433', 'Tempelhof', '52.4']
  });
});

describe('DwdObservationsService', () => {
  const BASE = 'https://opendata.dwd.de/climate_environment/CDC/observations_germany/climate/10_minutes';
  const LIST_URL = `${BASE}/air_temperature/now/zehn_now_tu_Beschreibung_Stationen.txt`;
  const urlsOf = (id: string): string[] => [
    `${BASE}/air_temperature/now/10minutenwerte_TU_${id}_now.zip`,
    `${BASE}/wind/now/10minutenwerte_wind_${id}_now.zip`,
    `${BASE}/precipitation/now/10minutenwerte_nieder_${id}_now.zip`
  ];
  const urls = (): string[] => mockGet.mock.calls.map(([url]) => url as string);
  type Answer = Buffer | Error;
  /** The answer for each file: by default the recorded one, with the number of the station asked for. */
  let answers: (quantity: DwdQuantity, id: string) => Answer;
  const recordedFor = (quantity: DwdQuantity, id: string): Buffer => changed(quantity, (t) => t, id);
  const badNewest = (id: string, value: string): Buffer =>
    changed('temperature', (t) => t.replace(/^(.*202612271650.*)   5\.5;/m, `$1${value};`), id);
  const near = (point: readonly [number, number], elevation?: Promise<unknown>, isOver?: () => boolean, service = new DwdObservationsService()) =>
    service.getReadingsNear(point[0], point[1], isOver, elevation);
  const hops = async (): Promise<void> => {
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    mockGet.mockReset();
    answers = recordedFor;
    mockGet.mockImplementation(async (url: string) => {
      if (url === LIST_URL) return { status: 200, data: LIST };
      const [, name, id] = /10minutenwerte_(TU|wind|nieder)_(\d{5})_now\.zip$/.exec(url) as RegExpExecArray;
      const answer = answers(name === 'TU' ? 'temperature' : name === 'wind' ? 'wind' : 'precipitation', id);
      if (answer instanceof Error) throw answer;
      return { status: 200, data: answer };
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('reads Berlin with the list and three files, no coordinate, and then from the cache', async () => {
    const service = new DwdObservationsService();
    expect(await near(BERLIN, Promise.resolve(38), undefined, service)).toEqual([EXPECTED]);
    expect(urls()).toEqual([LIST_URL, ...urlsOf('00433')]);
    for (const [, config] of mockGet.mock.calls) expect(config).toEqual({ params: {}, responseType: 'arraybuffer' });
    await near(BERLIN, Promise.resolve(38), undefined, service);
    expect(mockGet).toHaveBeenCalledTimes(4);
    vi.setSystemTime(NOW + 10 * MINUTE + 1);
    await near(BERLIN, Promise.resolve(38), undefined, service);
    expect(urls().slice(4)).toEqual(urlsOf('00433'));
  });

  it.each(['  99.0', '  -999'])('a newest temperature of %s brings in Marzahn, and never the row before (codex-R1)', async (value) => {
    answers = (quantity, id) => (quantity === 'temperature' && id === '00433' ? badNewest(id, value) : recordedFor(quantity, id));
    const [reading, ...more] = await near(BERLIN, Promise.resolve(38));
    expect(more).toEqual([]);
    expect(reading).toMatchObject({ stationId: '00420', name: 'Berlin-Marzahn', temperatureC: 5.5 });
    expect(urls()).toEqual([LIST_URL, ...urlsOf('00433'), ...urlsOf('00420')]);
  });

  it('gives [] when neither station can be used, with no third one', async () => {
    answers = (quantity, id) => (quantity === 'temperature' ? badNewest(id, '  -999') : recordedFor(quantity, id));
    expect(await near(BERLIN, Promise.resolve(38))).toEqual([]);
    expect(mockGet).toHaveBeenCalledTimes(7);
  });

  it('a temperature file that fails brings in the second station, and is an error when that has none either', async () => {
    const gone = Object.assign(new Error('x'), { response: { status: 404 } });
    answers = (quantity, id) => (quantity === 'temperature' && id === '00433' ? gone : recordedFor(quantity, id));
    expect((await near(BERLIN, Promise.resolve(38)))[0].stationId).toBe('00420');
    answers = (quantity, id) =>
      quantity !== 'temperature' ? recordedFor(quantity, id) : id === '00433' ? gone : badNewest(id, '  -999');
    await expect(near(BERLIN, Promise.resolve(38))).rejects.toThrow('German station temperatures returned status 404');
  });

  it('a first temperature that does not fit brings in the second station and stays before it', async () => {
    const get = (fits: (temperatureC: number) => boolean): Promise<StationReading[]> =>
      new DwdObservationsService().getReadingsNear(BERLIN[0], BERLIN[1], undefined, Promise.resolve(38), fits);
    let asked = 0;
    expect((await get(() => ++asked > 1)).map(({ stationId }) => stationId)).toEqual(['00433', '00420']);
    expect((await get(() => false)).map(({ stationId }) => stationId)).toEqual(['00433', '00420']);
    expect((await get(() => true)).map(({ stationId }) => stationId)).toEqual(['00433']);
    const gone = Object.assign(new Error('x'), { response: { status: 404 } });
    answers = (quantity, id) => (quantity === 'temperature' && id === '00420' ? gone : recordedFor(quantity, id));
    expect((await get(() => false)).map(({ stationId }) => stationId)).toEqual(['00433']);
  });

  it('a wind and a precipitation file that fail cost their lines only', async () => {
    answers = (quantity, id) => (quantity === 'temperature' ? recordedFor(quantity, id) : new Error('x'));
    const [reading] = await near(BERLIN, Promise.resolve(38));
    expect(reading).toEqual({ ...EXPECTED, windKmh: undefined, windDirectionDeg: undefined, precipitation: undefined });
    expect(mockGet).toHaveBeenCalledTimes(4);
  });

  it('Garmisch asks for the valley station; Flensburg asks for no file', async () => {
    expect((await near(GARMISCH, Promise.resolve(708)))[0].stationId).toBe('01550');
    expect(urls()).toEqual([LIST_URL, ...urlsOf('01550')]);
    mockGet.mockClear();
    expect(await near(FLENSBURG, Promise.resolve(20))).toEqual([]);
    expect(urls()).toEqual([LIST_URL]);
  });

  it('asks for no file without an elevation, or while it is not there', async () => {
    expect(await near(BERLIN)).toEqual([]);
    expect(await near(BERLIN, Promise.resolve(undefined))).toEqual([]);
    void near(BERLIN, new Promise(() => undefined));
    await hops();
    expect(urls()).toEqual([LIST_URL, LIST_URL, LIST_URL]);
  });

  it('asks for nothing more once the section is over', async () => {
    expect(await near(BERLIN, Promise.resolve(38), () => true)).toEqual([]);
    expect(urls()).toEqual([LIST_URL]);
    mockGet.mockClear();
    let over = false;
    answers = (quantity, id) => {
      over = true;
      return quantity === 'temperature' ? badNewest(id, '  -999') : recordedFor(quantity, id);
    };
    expect(await near(BERLIN, Promise.resolve(38), () => over)).toEqual([]);
    expect(urls()).toEqual([LIST_URL, ...urlsOf('00433')]);
  });

  it('tests the end dates at receipt: a list of 23:00Z keeps its stations after midnight', async () => {
    const service = new DwdObservationsService();
    const old = Buffer.from(LIST.toString('latin1').replaceAll(' 20261227 ', ' 20261226 '), 'latin1');
    mockGet.mockImplementation(async () => ({ status: 200, data: old }));
    vi.setSystemTime(Date.parse('2026-12-27T23:00:00Z'));
    const before = await service.getStations();
    vi.setSystemTime(Date.parse('2026-12-28T01:00:00Z'));
    expect(await service.getStations()).toEqual(before);
    expect(before.map((station) => station.stationId)).toContain('00433');
    expect(mockGet).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.parse('2026-12-28T11:00:00.001Z'));
    mockGet.mockImplementation(async () => ({ status: 200, data: LIST }));
    await service.getStations();
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('a number that is not five digits never reaches a URL', async () => {
    await expect(new DwdObservationsService().getFile('wind', '../00')).rejects.toThrow('German station number is not usable');
    expect(mockGet).not.toHaveBeenCalled();
  });
});
