import { readFileSync } from 'node:fs';
import { describe, it, expect, vi } from 'vitest';
import {
  METEOSWISS_BOX,
  METEOSWISS_DUE_UTC_HOUR,
  METEOSWISS_ELEVATION_LIMIT_M,
  METEOSWISS_FIRST_DAY,
  METEOSWISS_MAX_CANDIDATES,
  METEOSWISS_MAX_DAY_ROWS,
  METEOSWISS_MAX_FILES,
  METEOSWISS_MAX_INVENTORY_ROWS,
  METEOSWISS_MAX_RESPONSE_BYTES,
  METEOSWISS_MAX_ROWS_SHOWN,
  METEOSWISS_MAX_STATIONS,
  METEOSWISS_MIN_COVERAGE,
  METEOSWISS_OWNER,
  METEOSWISS_PARAMETERS,
  METEOSWISS_RADIUS_KM,
  METEOSWISS_SECTION_WAIT_MS,
  METEOSWISS_UNCHECKED_DAYS,
  METEOSWISS_UNUSABLE_MESSAGE,
  decodeMeteoSwissBytes,
  isInMeteoSwissBox,
  limitMeteoSwissCandidates,
  listMeteoSwissCandidates,
  meteoSwissCoverageNeeded,
  meteoSwissDueDates,
  meteoSwissFirstPeriod,
  meteoSwissHasCoverage,
  meteoSwissLastDueDate,
  meteoSwissRecentNeed,
  meteoSwissTableDates,
  parseMeteoSwissFile,
  parseMeteoSwissInventory,
  parseMeteoSwissStations,
  selectMeteoSwissDays,
  type MeteoSwissDay,
  type MeteoSwissFile,
  type MeteoSwissInventory,
  type MeteoSwissProduct,
  type MeteoSwissSpan,
  type MeteoSwissStation
} from '../../src/utils/meteoSwissObserved.js';

/** Real bytes, Windows-1252 and CRLF. Never read as UTF-8. */
const fx = (name: string): Buffer => readFileSync(new URL(`../fixtures/meteoswiss/${name}`, import.meta.url));

const dn = (date: string): number => Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))) / 86_400_000;
const iso = (day: number): string => new Date(day * 86_400_000).toISOString().slice(0, 10);
const at = (stamp: string): number => Date.parse(stamp);
/** `2026-06-01` as MeteoSwiss writes it. */
const swiss = (date: string): string => `${date.slice(8, 10)}.${date.slice(5, 7)}.${date.slice(0, 4)} 00:00`;

const UNUSABLE = 'MeteoSwiss returned an unusable response';

// ---------------------------------------------------------------------------
// Synthetic files, for shapes the fixtures do not hold
// ---------------------------------------------------------------------------

const DAY_HEADER = (
  'station_abbr;reference_timestamp;tre200d0;tre200dx;tre200dn;tre005d0;tre005dx;tre005dn;ure200d0;pva200d0;prestad0;pp0qffd0;' +
  'ppz850d0;ppz700d0;pp0qnhd0;fkl010d0;fkl010d1;fu3010d0;fu3010d1;fkl010d3;fu3010d3;wcc006d0;rre150d0;rka150d0;htoautd0;gre000d0;' +
  'oli000d0;olo000d0;osr000d0;ods000d0;sre000d0;sremaxdv;erefaod0;xcd000d0;dkl010d0;xno000d0;xno012d0;rreetsd0;tso005d0;tso010d0;tso020d0'
).split(';');
const HIGH_COL = 3;
const LOW_COL = 4;
const PRECIP_COL = 22;

const STATION_HEADER = (
  'station_abbr;station_name;station_canton;station_wigos_id;station_type_de;station_type_fr;station_type_it;station_type_en;' +
  'station_dataowner;station_data_since;station_height_masl;station_height_barometer_masl;station_coordinates_lv95_east;' +
  'station_coordinates_lv95_north;station_coordinates_wgs84_lat;station_coordinates_wgs84_lon;station_exposition_de;' +
  'station_exposition_fr;station_exposition_it;station_exposition_en;station_url_de;station_url_fr;station_url_it;station_url_en'
).split(';');

const INVENTORY_HEADER = 'station_abbr;parameter_shortname;meas_cat_nr;data_since;data_till;owner'.split(';');

interface CsvOptions {
  eol?: string;
  finalNewline?: boolean;
  reorder?: boolean;
  drop?: string;
  extraBlankLines?: number;
}

function csv(header: string[], rows: string[][], options: CsvOptions = {}): Buffer {
  let head = header;
  let body = rows;
  if (options.drop !== undefined) {
    const at = header.indexOf(options.drop);
    head = header.filter((_, i) => i !== at);
    body = rows.map(row => row.filter((_, i) => i !== at));
  }
  if (options.reorder) {
    const order = head.map((_, i) => head.length - 1 - i);
    const base = body;
    head = order.map(i => (head[i] as string));
    body = base.map(row => order.map(i => row[i] as string));
  }
  const eol = options.eol ?? '\r\n';
  let text = [head, ...body].map(cells => cells.join(';')).join(eol);
  if (options.finalNewline !== false) {
    text += eol;
  }
  text += eol.repeat(options.extraBlankLines ?? 0);
  return Buffer.from(text, 'latin1');
}

interface DayRow {
  station?: string;
  /** The date cell as written. */
  date: string;
  high?: string;
  low?: string;
  precip?: string;
  /** Replace the whole cell count (a row that was cut short or run on). */
  cellCount?: number;
}

function dayCells(row: DayRow): string[] {
  const cells = DAY_HEADER.map(() => '');
  cells[0] = row.station ?? 'BER';
  cells[1] = row.date;
  cells[HIGH_COL] = row.high ?? '';
  cells[LOW_COL] = row.low ?? '';
  cells[PRECIP_COL] = row.precip ?? '';
  if (row.cellCount !== undefined) {
    return row.cellCount < cells.length ? cells.slice(0, row.cellCount) : [...cells, ...Array<string>(row.cellCount - cells.length).fill('')];
  }
  return cells;
}

function dayCsv(rows: DayRow[], options: CsvOptions = {}): Buffer {
  return csv(DAY_HEADER, rows.map(dayCells), options);
}

/** One row per ISO date, values given as `[high, low, precip]` text. */
function dayRowsFor(values: Record<string, [string, string, string]>): DayRow[] {
  return Object.entries(values).map(([date, [high, low, precip]]) => ({ date: swiss(date), high, low, precip }));
}

interface StationRow {
  code: string;
  name?: string;
  height?: string;
  lat?: string;
  lon?: string;
  owner?: string;
}

function stationCsv(rows: StationRow[], options: CsvOptions = {}): Buffer {
  const cells = rows.map(row => {
    const out = STATION_HEADER.map(() => '');
    out[0] = row.code;
    out[1] = row.name ?? 'Name';
    out[8] = row.owner ?? 'MeteoSchweiz';
    out[10] = row.height ?? '500.0';
    out[14] = row.lat ?? '47.0';
    out[15] = row.lon ?? '8.0';
    return out;
  });
  return csv(STATION_HEADER, cells, options);
}

interface InventoryRow {
  code: string;
  param: string;
  since?: string;
  till?: string;
  owner?: string;
}

function inventoryCsv(rows: InventoryRow[], options: CsvOptions = {}): Buffer {
  return csv(
    INVENTORY_HEADER,
    rows.map(row => [row.code, row.param, '1', row.since ?? '01.01.1901 00:00', row.till ?? '', row.owner ?? 'MeteoSchweiz']),
    options
  );
}

/** The three series of one station, all open from `since`. */
function fullInventory(code: string, since = '01.01.1901 00:00'): InventoryRow[] {
  return [
    { code, param: 'tre200dx', since },
    { code, param: 'tre200dn', since },
    { code, param: 'rre150d0', since }
  ];
}

function station(code: string, latitude: number, longitude: number, elevationM: number): MeteoSwissStation {
  return { code, name: code, latitude, longitude, elevationM };
}

function inventoryOf(rows: InventoryRow[]): MeteoSwissInventory {
  return parseMeteoSwissInventory(inventoryCsv(rows));
}

function column(file: MeteoSwissFile, name: 'high' | 'low' | 'precip'): number[] {
  return Array.from(file[name]);
}

function dayAt(file: MeteoSwissFile, date: string): { high: number; low: number; precip: number } {
  const index = Array.from(file.days).indexOf(dn(date));
  expect(index).toBeGreaterThanOrEqual(0);
  return { high: file.high[index] as number, low: file.low[index] as number, precip: file.precip[index] as number };
}

// ---------------------------------------------------------------------------
// Constants (literals, never the imported value in a fixture: G160)
// ---------------------------------------------------------------------------

describe('constants', () => {
  it('holds the settled values as literals', () => {
    expect(METEOSWISS_RADIUS_KM).toBe(25);
    expect(METEOSWISS_ELEVATION_LIMIT_M).toBe(200);
    expect(METEOSWISS_MIN_COVERAGE).toBe(0.8);
    expect(METEOSWISS_MAX_CANDIDATES).toBe(2);
    expect(METEOSWISS_MAX_ROWS_SHOWN).toBe(31);
    expect(METEOSWISS_SECTION_WAIT_MS).toBe(12_000);
    expect(METEOSWISS_MAX_RESPONSE_BYTES).toBe(67_108_864);
    expect(METEOSWISS_MAX_FILES).toBe(32);
    expect(METEOSWISS_MAX_STATIONS).toBe(10_000);
    expect(METEOSWISS_MAX_INVENTORY_ROWS).toBe(200_000);
    expect(METEOSWISS_MAX_DAY_ROWS).toBe(100_000);
    expect(METEOSWISS_FIRST_DAY).toBe('1940-01-01');
    expect(METEOSWISS_DUE_UTC_HOUR).toBe(12);
    expect(METEOSWISS_UNCHECKED_DAYS).toBe(62);
    expect(METEOSWISS_OWNER).toBe('MeteoSchweiz');
    expect(METEOSWISS_BOX).toEqual({ minLat: 45.8, maxLat: 47.9, minLon: 5.9, maxLon: 10.6 });
    expect(METEOSWISS_PARAMETERS).toEqual({ high: 'tre200dx', low: 'tre200dn', precip: 'rre150d0' });
    expect(METEOSWISS_UNUSABLE_MESSAGE).toBe('MeteoSwiss returned an unusable response');
  });
});

// ---------------------------------------------------------------------------
// Bytes
// ---------------------------------------------------------------------------

describe('decodeMeteoSwissBytes', () => {
  it('reads Windows-1252 bytes, not UTF-8', () => {
    // 0xFC is u-umlaut and 0xE8 is e-grave in Windows-1252.
    expect(decodeMeteoSwissBytes(Buffer.from([0x5a, 0xfc, 0x72, 0x69, 0x63, 0x68]))).toBe('Zürich');
    expect(decodeMeteoSwissBytes(Buffer.from([0x47, 0x65, 0x6e, 0xe8, 0x76, 0x65]))).toBe('Genève');
  });

  it('takes a Uint8Array and an ArrayBuffer as well as a Buffer', () => {
    expect(decodeMeteoSwissBytes(new Uint8Array([0x61, 0x62]))).toBe('ab');
    expect(decodeMeteoSwissBytes(new Uint8Array([0x61, 0x62]).buffer)).toBe('ab');
  });

  it.each([
    ['a string', 'station_abbr;x'],
    ['null', null],
    ['undefined', undefined],
    ['a number', 7],
    ['an array', [97, 98]],
    ['a plain object', { data: 'x' }],
    ['an empty Buffer', Buffer.alloc(0)],
    ['an empty ArrayBuffer', new ArrayBuffer(0)]
  ])('refuses %s', (_name, body) => {
    expect(() => decodeMeteoSwissBytes(body)).toThrow(UNUSABLE);
  });

  it('refuses a body one byte over 64 MiB and takes one at the limit', () => {
    expect(() => decodeMeteoSwissBytes(Buffer.alloc(67_108_865, 0x61))).toThrow(UNUSABLE);
    expect(decodeMeteoSwissBytes(Buffer.alloc(67_108_864, 0x61)).length).toBe(67_108_864);
  });
});

// ---------------------------------------------------------------------------
// The two lists, from the real captures
// ---------------------------------------------------------------------------

describe('parseMeteoSwissStations on the fixture', () => {
  const list = parseMeteoSwissStations(fx('stations.csv'));
  const byCode = (code: string): MeteoSwissStation => list.find(s => s.code === code) as MeteoSwissStation;

  it('reads all 29 stations, in file order', () => {
    expect(list).toHaveLength(29);
    expect(list[0]?.code).toBe('ABO');
    expect(list[28]?.code).toBe('VEV');
  });

  it('reads name, place and elevation by header name', () => {
    expect(byCode('BER')).toEqual({ code: 'BER', name: 'Bern / Zollikofen', latitude: 46.990744, longitude: 7.464061, elevationM: 553 });
    expect(byCode('DAV')).toEqual({ code: 'DAV', name: 'Davos', latitude: 46.812969, longitude: 9.843558, elevationM: 1594 });
  });

  it('decodes umlauts and accents from the bytes', () => {
    expect(byCode('SMA').name).toBe('Zürich / Fluntern');
    expect(byCode('GVE').name).toBe('Genève / Cointrin');
    expect(byCode('GUT').name).toBe('Güttingen');
    expect(byCode('AEG').name).toBe('Oberägeri');
    expect(byCode('MUB').name).toBe('Mühleberg');
    expect(byCode('MAR').name).toBe('Les Marécottes');
  });

  it('keeps Davos although its owner cell says "MeteoSchweiz, SLF"', () => {
    expect(byCode('DAV')).toBeDefined();
    expect(byCode('GRH')).toBeDefined();
    expect(byCode('ABO')).toBeDefined();
  });
});

describe('parseMeteoSwissInventory on the fixture', () => {
  const inventory = parseMeteoSwissInventory(fx('inventory.csv'));

  it('has an entry for each of 28 stations that has one of the three series', () => {
    expect(inventory.size).toBe(28);
    // AEG has only a wind-direction series in the fixture.
    expect(inventory.has('AEG')).toBe(false);
  });

  it('reads the three series of Davos, open', () => {
    expect(inventory.get('DAV')).toEqual({
      high: { fromDay: dn('1876-05-01'), toDay: null },
      low: { fromDay: dn('1876-05-01'), toDay: null },
      precip: { fromDay: dn('1867-01-01'), toDay: null }
    });
  });

  it('reads a closing day, and a high and a low that start on different days', () => {
    expect(inventory.get('MTR')?.high).toEqual({ fromDay: dn('1992-12-12'), toDay: dn('2026-11-25') });
    expect(inventory.get('MTR')?.precip).toBeUndefined();
    expect(inventory.get('STC')?.high).toEqual({ fromDay: dn('1992-01-17'), toDay: dn('2010-12-05') });
    expect(inventory.get('BOU')?.precip).toEqual({ fromDay: dn('1994-06-09'), toDay: dn('2008-02-14') });
    expect(inventory.get('THU')?.high).toEqual({ fromDay: dn('2012-12-20'), toDay: null });
    expect(inventory.get('THU')?.low).toEqual({ fromDay: dn('1971-01-01'), toDay: null });
  });

  it('has no entry for a series that is not one of the three', () => {
    expect(inventory.get('BER')).toEqual({
      high: { fromDay: dn('1864-01-01'), toDay: null },
      low: { fromDay: dn('1864-01-01'), toDay: null },
      precip: { fromDay: dn('1864-01-01'), toDay: null }
    });
  });
});

// ---------------------------------------------------------------------------
// The two lists, synthetic
// ---------------------------------------------------------------------------

describe('parseMeteoSwissStations', () => {
  it('skips a code that is not three capital letters or digits (G5)', () => {
    const list = parseMeteoSwissStations(
      stationCsv([{ code: 'be' }, { code: 'B:R' }, { code: '../x' }, { code: 'abc' }, { code: 'BERN' }, { code: '' }, { code: 'B1R' }, { code: 'ZZZ' }])
    );
    expect(list.map(s => s.code)).toEqual(['B1R', 'ZZZ']);
  });

  it('skips a coordinate that is not a finite in-range decimal, and an elevation that is not a decimal', () => {
    const list = parseMeteoSwissStations(
      stationCsv([
        { code: 'AAA', lat: '90.1' },
        { code: 'BBB', lat: 'x' },
        { code: 'CCC', lon: '180.5' },
        { code: 'DDD', lon: '' },
        { code: 'EEE', height: 'x' },
        { code: 'FFF', height: '' },
        { code: 'GGG', lat: '1e1' },
        { code: 'HHH', lat: '-90', lon: '-180', height: '-5.5' }
      ])
    );
    expect(list).toEqual([{ code: 'HHH', name: 'Name', latitude: -90, longitude: -180, elevationM: -5.5 }]);
  });

  it('keeps a station with no name, and the first of a repeated code', () => {
    const list = parseMeteoSwissStations(
      stationCsv([
        { code: 'AAA', name: '', lat: '47.1' },
        { code: 'BBB', name: 'First', lat: '47.2' },
        { code: 'BBB', name: 'Second', lat: '47.3' }
      ])
    );
    expect(list.map(s => [s.code, s.name, s.latitude])).toEqual([
      ['AAA', '', 47.1],
      ['BBB', 'First', 47.2]
    ]);
  });

  it('never reads the list owner column', () => {
    const list = parseMeteoSwissStations(stationCsv([{ code: 'AAA', owner: 'SLF' }, { code: 'BBB', owner: 'MeteoSchweiz, SLF' }, { code: 'CCC', owner: '' }]));
    expect(list.map(s => s.code)).toEqual(['AAA', 'BBB', 'CCC']);
  });

  it('skips a row whose cell count is not the header', () => {
    const text = stationCsv([{ code: 'AAA' }, { code: 'BBB' }]).toString('latin1').replace('BBB;Name;', 'BBB;Name;extra;');
    expect(parseMeteoSwissStations(Buffer.from(text, 'latin1')).map(s => s.code)).toEqual(['AAA']);
  });

  it('parses the same from LF endings, reordered columns and no last newline', () => {
    const rows = [{ code: 'AAA', name: 'Alpha', lat: '46.5', lon: '7.5', height: '600.0' }];
    const base = parseMeteoSwissStations(stationCsv(rows));
    expect(parseMeteoSwissStations(stationCsv(rows, { eol: '\n' }))).toEqual(base);
    expect(parseMeteoSwissStations(stationCsv(rows, { reorder: true }))).toEqual(base);
    expect(parseMeteoSwissStations(stationCsv(rows, { finalNewline: false }))).toEqual(base);
    expect(base).toEqual([{ code: 'AAA', name: 'Alpha', latitude: 46.5, longitude: 7.5, elevationM: 600 }]);
  });

  it.each(['station_abbr', 'station_name', 'station_height_masl', 'station_coordinates_wgs84_lat', 'station_coordinates_wgs84_lon'])(
    'refuses a list that lacks %s',
    name => {
      expect(() => parseMeteoSwissStations(stationCsv([{ code: 'AAA' }], { drop: name }))).toThrow(UNUSABLE);
    }
  );

  it('refuses a list with no usable station, a header only, and a list over 10,000 rows', () => {
    expect(() => parseMeteoSwissStations(stationCsv([{ code: 'be' }, { code: 'A:B' }]))).toThrow(UNUSABLE);
    expect(() => parseMeteoSwissStations(stationCsv([]))).toThrow(UNUSABLE);
    const many = Array.from({ length: 10_001 }, () => ({ code: 'AAA' }));
    expect(() => parseMeteoSwissStations(stationCsv(many))).toThrow(UNUSABLE);
    expect(parseMeteoSwissStations(stationCsv(many.slice(0, 10_000)))).toHaveLength(1);
  });
});

describe('parseMeteoSwissInventory', () => {
  it('reads the owner from the inventory row: another owner is not a series', () => {
    const inventory = inventoryOf([
      { code: 'BER', param: 'tre200dx', owner: 'SLF' },
      { code: 'BER', param: 'tre200dn' },
      { code: 'BER', param: 'rre150d0', owner: 'MeteoSchweiz, SLF' }
    ]);
    expect(inventory.get('BER')).toEqual({ low: { fromDay: dn('1901-01-01'), toDay: null } });
  });

  it('skips a code that is not three capital letters or digits (G5)', () => {
    const inventory = inventoryOf([...fullInventory('be'), ...fullInventory('B:R'), ...fullInventory('../x'), ...fullInventory('B1R')]);
    expect([...inventory.keys()]).toEqual(['B1R']);
  });

  it('skips a row whose first day is unreadable, or whose closing day is neither blank nor a real date', () => {
    const inventory = inventoryOf([
      { code: 'AAA', param: 'tre200dx', since: '2.1.1864 00:00' },
      { code: 'AAA', param: 'tre200dn', since: '' },
      { code: 'AAA', param: 'rre150d0', since: '30.02.1990 00:00' },
      { code: 'BBB', param: 'tre200dx', till: '31.04.2026 00:00' },
      { code: 'BBB', param: 'tre200dn', till: 'x' },
      { code: 'BBB', param: 'rre150d0', till: '2026-05-01' },
      { code: 'CCC', param: 'rre150d0', since: '29.02.2024 00:00', till: '01.03.2025 12:30' }
    ]);
    expect([...inventory.keys()]).toEqual(['CCC']);
    expect(inventory.get('CCC')).toEqual({ precip: { fromDay: dn('2024-02-29'), toDay: dn('2025-03-01') } });
  });

  it('ignores a series that is not one of the three, and keeps the first of a repeated series', () => {
    const inventory = inventoryOf([
      { code: 'AAA', param: 'dkl010d0' },
      { code: 'AAA', param: 'tre200dx', since: '01.01.1950 00:00' },
      { code: 'AAA', param: 'tre200dx', since: '01.01.1960 00:00' }
    ]);
    expect(inventory.get('AAA')).toEqual({ high: { fromDay: dn('1950-01-01'), toDay: null } });
  });

  it('parses the same from LF endings, reordered columns and no last newline', () => {
    const rows = fullInventory('AAA', '05.03.1980 00:00');
    const base = parseMeteoSwissInventory(inventoryCsv(rows));
    expect(parseMeteoSwissInventory(inventoryCsv(rows, { eol: '\n' }))).toEqual(base);
    expect(parseMeteoSwissInventory(inventoryCsv(rows, { reorder: true }))).toEqual(base);
    expect(parseMeteoSwissInventory(inventoryCsv(rows, { finalNewline: false }))).toEqual(base);
    expect(base.get('AAA')?.high).toEqual({ fromDay: dn('1980-03-05'), toDay: null });
  });

  it.each(['station_abbr', 'parameter_shortname', 'data_since', 'data_till', 'owner'])('refuses an inventory that lacks %s', name => {
    expect(() => parseMeteoSwissInventory(inventoryCsv(fullInventory('AAA'), { drop: name }))).toThrow(UNUSABLE);
  });

  it('refuses an inventory with no row owned by MeteoSchweiz for the three series (a renamed owner is not "no station near")', () => {
    expect(() => parseMeteoSwissInventory(inventoryCsv(fullInventory('AAA').map(row => ({ ...row, owner: 'MeteoSwiss' }))))).toThrow(UNUSABLE);
    expect(() => parseMeteoSwissInventory(inventoryCsv([{ code: 'AAA', param: 'dkl010d0' }]))).toThrow(UNUSABLE);
    expect(() => parseMeteoSwissInventory(inventoryCsv([]))).toThrow(UNUSABLE);
  });

  it('refuses an inventory over 200,000 rows', () => {
    const row: InventoryRow = { code: 'AAA', param: 'dkl010d0' };
    expect(() => parseMeteoSwissInventory(inventoryCsv(Array.from({ length: 200_001 }, () => row)))).toThrow(UNUSABLE);
    const ok = [{ code: 'AAA', param: 'tre200dx' }, ...Array.from({ length: 199_999 }, () => row)];
    expect(parseMeteoSwissInventory(inventoryCsv(ok)).size).toBe(1);
    // The same usable input with one row more: only the row limit can refuse it.
    expect(() => parseMeteoSwissInventory(inventoryCsv([...ok, row]))).toThrow(UNUSABLE);
  });
});

describe('a malformed table', () => {
  it('refuses an inventory whose only series is named after an inherited property (G117)', () => {
    for (const param of ['constructor', 'toString', '__proto__']) {
      expect(() => parseMeteoSwissInventory(inventoryCsv([{ code: 'AAA', param }]))).toThrow(UNUSABLE);
    }
  });

  it('refuses a needed column that appears twice, and accepts an unused one that does', () => {
    const twice = (body: Buffer, name: string): Buffer => {
      const lines = body.toString('latin1').trimEnd().split('\r\n');
      return Buffer.from(lines.map((line, i) => `${line};${i === 0 ? name : '10'}`).join('\r\n') + '\r\n', 'latin1');
    };
    const day = dayCsv([{ date: swiss('2026-06-01'), high: '9' }]);
    const list = inventoryCsv(fullInventory('AAA'));
    const stations = fx('stations.csv');
    expect(() => parseMeteoSwissFile(twice(day, 'tre200dx'), 'BER')).toThrow(UNUSABLE);
    expect(() => parseMeteoSwissInventory(twice(list, 'data_since'))).toThrow(UNUSABLE);
    expect(() => parseMeteoSwissStations(twice(stations, 'station_height_masl'))).toThrow(UNUSABLE);
    expect(parseMeteoSwissFile(twice(day, 'unused'), 'BER').days).toHaveLength(1);
    expect(parseMeteoSwissInventory(twice(list, 'unused')).size).toBe(1);
    expect(parseMeteoSwissStations(twice(stations, 'unused')).length).toBeGreaterThan(0);
  });

  it('searches the text for a separator once, not once per row, when the rows have none', () => {
    const header = dayCsv([]).toString('latin1').trimEnd();
    const body = Buffer.from(`${header}\r\n${'x\r\n'.repeat(5_000)}`, 'latin1');
    const search = vi.spyOn(String.prototype, 'indexOf');
    let separatorSearches: number;
    try {
      expect(() => parseMeteoSwissFile(body, 'BER')).toThrow(UNUSABLE);
      separatorSearches = search.mock.calls.filter(([text]) => text === ';').length;
    } finally {
      search.mockRestore();
    }
    expect(separatorSearches).toBe(1);
  });
});

describe('both lists refuse what is not a table', () => {
  const parsers: Array<[string, (body: unknown) => unknown]> = [
    ['stations', parseMeteoSwissStations],
    ['inventory', parseMeteoSwissInventory],
    ['day file', body => parseMeteoSwissFile(body, 'BER')]
  ];
  const html = Buffer.from('<!DOCTYPE html><html><head><title>403 Forbidden</title></head><body>Access denied</body></html>');
  for (const [name, parse] of parsers) {
    it(`${name}: an empty buffer, a string, null and an HTML page`, () => {
      expect(() => parse(Buffer.alloc(0))).toThrow(UNUSABLE);
      expect(() => parse('station_abbr;x\r\nBER;y\r\n')).toThrow(UNUSABLE);
      expect(() => parse(null)).toThrow(UNUSABLE);
      expect(() => parse(undefined)).toThrow(UNUSABLE);
      expect(() => parse(html)).toThrow(UNUSABLE);
    });
  }
});

// ---------------------------------------------------------------------------
// Day files, from the real captures
// ---------------------------------------------------------------------------

describe('parseMeteoSwissFile on the fixtures', () => {
  it('ber-historical: the first rows of 1864 and 1939 are cut, 1940 on is kept', () => {
    const file = parseMeteoSwissFile(fx('ber-historical.csv'), 'BER');
    expect(file.station).toBe('BER');
    expect(file.days).toHaveLength(34);
    expect(iso(file.days[0] as number)).toBe('1940-01-01');
    expect(iso(file.days[33] as number)).toBe('2025-12-31');
    expect(dayAt(file, '1940-01-01')).toEqual({ high: 1, low: -6.7, precip: 0 });
    expect(dayAt(file, '1940-01-03')).toEqual({ high: -3, low: -8.9, precip: 8.5 });
    expect(dayAt(file, '2025-12-04')).toEqual({ high: 5.4, low: 0.2, precip: 1.7 });
    expect(dayAt(file, '2025-12-31')).toEqual({ high: 0.2, low: -7.6, precip: 0 });
  });

  it('ber-recent: the whole year to 15 December', () => {
    const file = parseMeteoSwissFile(fx('ber-recent.csv'), 'BER');
    expect(file.days).toHaveLength(349);
    expect(iso(file.days[0] as number)).toBe('2026-01-01');
    expect(iso(file.days[348] as number)).toBe('2026-12-15');
    expect(dayAt(file, '2026-01-01')).toEqual({ high: 2.2, low: -8.6, precip: 0 });
    expect(dayAt(file, '2026-06-02')).toEqual({ high: 24, low: 11.1, precip: 19.9 });
    expect(dayAt(file, '2026-12-15')).toEqual({ high: 10.2, low: 0.1, precip: 0 });
  });

  it('ber-historical-2024 and ber-recent-feb', () => {
    const history = parseMeteoSwissFile(fx('ber-historical-2024.csv'), 'BER');
    expect(history.days).toHaveLength(31);
    expect(iso(history.days[0] as number)).toBe('2024-12-01');
    expect(iso(history.days[30] as number)).toBe('2024-12-31');
    expect(dayAt(history, '2024-12-01')).toEqual({ high: 4.5, low: -1, precip: 0.1 });
    expect(dayAt(history, '2024-12-02')).toEqual({ high: 8.2, low: 1.7, precip: 12.9 });
    const recent = parseMeteoSwissFile(fx('ber-recent-feb.csv'), 'BER');
    expect(recent.days).toHaveLength(47);
    expect(iso(recent.days[0] as number)).toBe('2026-01-01');
    expect(iso(recent.days[46] as number)).toBe('2026-02-16');
    expect(dayAt(recent, '2026-02-10')).toEqual({ high: 7.5, low: -1.7, precip: 15.2 });
  });

  it('sma-historical: a day of 1945', () => {
    const file = parseMeteoSwissFile(fx('sma-historical.csv'), 'SMA');
    expect(file.days).toHaveLength(21);
    expect(iso(file.days[0] as number)).toBe('1945-06-25');
    expect(iso(file.days[20] as number)).toBe('1945-07-15');
    expect(dayAt(file, '1945-06-26')).toEqual({ high: 30.1, low: 15.7, precip: 15.5 });
    expect(dayAt(file, '1945-07-15')).toEqual({ high: 35.1, low: 16.8, precip: 0 });
  });

  it('lug-historical: a wet month', () => {
    const file = parseMeteoSwissFile(fx('lug-historical.csv'), 'LUG');
    expect(file.days).toHaveLength(30);
    expect(iso(file.days[0] as number)).toBe('2014-11-01');
    expect(iso(file.days[29] as number)).toBe('2014-11-30');
    expect(dayAt(file, '2014-11-04')).toEqual({ high: 17.2, low: 11.5, precip: 108.1 });
    expect(dayAt(file, '2014-11-15')).toEqual({ high: 12.8, low: 7.1, precip: 92.9 });
  });

  it('gve-historical: a high below its low drops both temperatures and keeps the rain (R1)', () => {
    const file = parseMeteoSwissFile(fx('gve-historical.csv'), 'GVE');
    expect(file.days).toHaveLength(6);
    expect(iso(file.days[0] as number)).toBe('1950-01-01');
    expect(iso(file.days[5] as number)).toBe('1955-01-11');
    // The file says high -2.8 and low 1.6 on 10 January 1955.
    expect(dayAt(file, '1955-01-10')).toEqual({ high: NaN, low: NaN, precip: 11.3 });
    expect(dayAt(file, '1955-01-09')).toEqual({ high: 1.4, low: -1.4, precip: 0 });
    expect(dayAt(file, '1955-01-11')).toEqual({ high: 10.2, low: -4.2, precip: 17.6 });
    // 1950: a station with no temperature yet and a precipitation series.
    expect(dayAt(file, '1950-01-03')).toEqual({ high: NaN, low: NaN, precip: 37 });
  });

  it('mtr-recent: a closed series leaves rows with blank cells', () => {
    const file = parseMeteoSwissFile(fx('mtr-recent.csv'), 'MTR');
    expect(file.days).toHaveLength(48);
    expect(iso(file.days[47] as number)).toBe('2026-12-15');
    expect(dayAt(file, '2026-11-25')).toEqual({ high: -1.7, low: -4.6, precip: NaN });
    expect(dayAt(file, '2026-11-26')).toEqual({ high: NaN, low: NaN, precip: NaN });
    expect(dayAt(file, '2026-12-15')).toEqual({ high: NaN, low: NaN, precip: NaN });
    // Matro has no precipitation at all.
    expect(column(file, 'precip').every(Number.isNaN)).toBe(true);
  });

  it('refuses a file read for another station', () => {
    expect(() => parseMeteoSwissFile(fx('ber-recent.csv'), 'SMA')).toThrow(UNUSABLE);
    expect(() => parseMeteoSwissFile(fx('sma-historical.csv'), 'BER')).toThrow(UNUSABLE);
  });

  it('takes an ArrayBuffer and a Uint8Array as well as a Buffer', () => {
    const buffer = fx('lug-historical.csv');
    const copy = new Uint8Array(buffer).buffer;
    expect(parseMeteoSwissFile(copy, 'LUG').days).toHaveLength(30);
    expect(parseMeteoSwissFile(new Uint8Array(buffer), 'LUG').days).toHaveLength(30);
  });
});

// ---------------------------------------------------------------------------
// Day files, synthetic
// ---------------------------------------------------------------------------

describe('parseMeteoSwissFile row rules', () => {
  const one = (row: Partial<DayRow>): { high: number; low: number; precip: number } => {
    const file = parseMeteoSwissFile(dayCsv([{ date: swiss('2026-06-01'), ...row }]), 'BER');
    expect(file.days).toHaveLength(1);
    return { high: file.high[0] as number, low: file.low[0] as number, precip: file.precip[0] as number };
  };

  it('reads 0 as 0, and -0 as plain zero', () => {
    const zero = one({ high: '0', low: '-0', precip: '0' });
    expect(Object.is(zero.high, 0)).toBe(true);
    expect(Object.is(zero.low, -0)).toBe(false);
    expect(Object.is(zero.low, 0)).toBe(true);
    expect(Object.is(zero.precip, 0)).toBe(true);
    expect(Object.is(one({ precip: '-0' }).precip, 0)).toBe(true);
  });

  it('reads a negative temperature, and the temperature range 50 and -70 inclusive', () => {
    expect(one({ high: '-0.3' }).high).toBe(-0.3);
    expect(one({ high: '50' }).high).toBe(50);
    expect(one({ low: '-70' }).low).toBe(-70);
    expect(one({ high: '50.0' }).high).toBe(50);
  });

  it('reads blank, x, 50.1 and -70.1 as no value for a temperature', () => {
    for (const text of ['', 'x', '50.1', '-70.1', '1e1', '1,5', ' 5', '5 ', '+5', '.5', '5.', '--5', 'NaN', 'Infinity']) {
      expect(one({ high: text }).high).toBeNaN();
      expect(one({ low: text }).low).toBeNaN();
    }
  });

  it('reads the precipitation range 0 to 500 inclusive, and -0.1, 500.1 and x as no value', () => {
    expect(one({ precip: '500' }).precip).toBe(500);
    expect(one({ precip: '0.1' }).precip).toBe(0.1);
    for (const text of ['', 'x', '500.1', '-0.1', '1e2', '1,5']) {
      expect(one({ precip: text }).precip).toBeNaN();
    }
  });

  it('keeps the day when every value is blank (historical wins by day)', () => {
    const file = parseMeteoSwissFile(dayCsv([{ date: swiss('2026-06-01') }]), 'BER');
    expect(file.days).toHaveLength(1);
    expect(column(file, 'high')).toEqual([NaN]);
  });

  it('turns a high below its low into no value for both, and keeps the rain (R1)', () => {
    expect(one({ high: '3', low: '5', precip: '2.5' })).toEqual({ high: NaN, low: NaN, precip: 2.5 });
    expect(one({ high: '-5', low: '-4.9', precip: '' })).toEqual({ high: NaN, low: NaN, precip: NaN });
  });

  it('keeps a high equal to its low, and an unpaired temperature', () => {
    expect(one({ high: '4', low: '4' })).toEqual({ high: 4, low: 4, precip: NaN });
    expect(one({ high: '3', low: '' })).toEqual({ high: 3, low: NaN, precip: NaN });
    expect(one({ high: '', low: '9' })).toEqual({ high: NaN, low: 9, precip: NaN });
  });

  it('judges the pair after the range check: an impossible high leaves the low alone', () => {
    // 51 is no value, so there is no pair to compare and the low stays.
    expect(one({ high: '51', low: '60' })).toEqual({ high: NaN, low: NaN, precip: NaN });
    expect(one({ high: '51', low: '5' })).toEqual({ high: NaN, low: 5, precip: NaN });
  });

  it('drops a row whose date does not exist or is not in the file form', () => {
    const rows = [
      '30.02.2026 00:00',
      '31.04.2026 00:00',
      '29.02.2026 00:00',
      '2026-06-01',
      '2026-06-01 00:00',
      '1.6.2026 00:00',
      '01.06.26 00:00',
      '01.06.2026',
      '00.06.2026 00:00',
      '01.13.2026 00:00',
      '01.00.2026 00:00',
      // Date.UTC reads the year 45 as 1945, so only the check of the year refuses it.
      '01.06.0045 00:00',
      ''
    ].map(date => ({ date, high: '9' }));
    const file = parseMeteoSwissFile(dayCsv([...rows, { date: swiss('2026-06-02'), high: '7' }]), 'BER');
    expect(Array.from(file.days, iso)).toEqual(['2026-06-02']);
  });

  it('reads a real leap day, and takes the date of the stamp with any time', () => {
    const file = parseMeteoSwissFile(
      dayCsv([
        { date: '29.02.2024 00:00', high: '1' },
        { date: '01.03.2024 23:59', high: '2' },
        { date: '02.03.2024 12:30', high: '3' }
      ]),
      'BER'
    );
    expect(Array.from(file.days, iso)).toEqual(['2024-02-29', '2024-03-01', '2024-03-02']);
  });

  it('drops a row that is cut short or runs on, and a row for another station', () => {
    const file = parseMeteoSwissFile(
      dayCsv([
        { date: swiss('2026-06-01'), high: '1', cellCount: 40 },
        { date: swiss('2026-06-02'), high: '2', cellCount: 42 },
        { date: swiss('2026-06-03'), high: '3', cellCount: 23 },
        { date: swiss('2026-06-04'), high: '4', station: 'SMA' },
        { date: swiss('2026-06-05'), high: '5', station: 'be' },
        { date: swiss('2026-06-06'), high: '6', station: 'BERN' },
        { date: swiss('2026-06-07'), high: '7' }
      ]),
      'BER'
    );
    expect(Array.from(file.days, iso)).toEqual(['2026-06-07']);
  });

  it('keeps the first row of a repeated date', () => {
    const file = parseMeteoSwissFile(
      dayCsv([
        { date: swiss('2026-06-01'), high: '5', low: '1', precip: '0.5' },
        { date: swiss('2026-06-01'), high: '9', low: '2', precip: '9.5' }
      ]),
      'BER'
    );
    expect(file.days).toHaveLength(1);
    expect(dayAt(file, '2026-06-01')).toEqual({ high: 5, low: 1, precip: 0.5 });
  });

  it('puts the days in ascending order', () => {
    const file = parseMeteoSwissFile(
      dayCsv([
        { date: swiss('2026-06-03'), high: '3' },
        { date: swiss('2026-06-01'), high: '1' },
        { date: swiss('2026-06-02'), high: '2' }
      ]),
      'BER'
    );
    expect(Array.from(file.days, iso)).toEqual(['2026-06-01', '2026-06-02', '2026-06-03']);
    expect(column(file, 'high')).toEqual([1, 2, 3]);
  });

  it('cuts at 1 January 1940: 31 December 1939 goes and 1 January 1940 stays', () => {
    const file = parseMeteoSwissFile(
      dayCsv([
        { date: swiss('1939-12-31'), high: '1' },
        { date: swiss('1940-01-01'), high: '2' },
        { date: swiss('1864-01-01'), high: '3' }
      ]),
      'BER'
    );
    expect(Array.from(file.days, iso)).toEqual(['1940-01-01']);
  });

  it('accepts a file that ended in 1939: valid and empty', () => {
    const file = parseMeteoSwissFile(dayCsv([{ date: swiss('1939-12-30'), high: '1' }, { date: swiss('1939-12-31'), high: '2' }]), 'BER');
    expect(file.days).toHaveLength(0);
    expect(file.high).toHaveLength(0);
  });

  it('parses the same from LF endings, reordered columns, no last newline and trailing blank lines', () => {
    const rows = dayRowsFor({ '2026-06-01': ['18', '7', '0'], '2026-06-02': ['21', '', '3.2'], '2026-06-03': ['', '', ''] });
    const base = parseMeteoSwissFile(dayCsv(rows), 'BER');
    const variants: CsvOptions[] = [{ eol: '\n' }, { reorder: true }, { finalNewline: false }, { extraBlankLines: 3 }, { eol: '\n', reorder: true, finalNewline: false }];
    for (const variant of variants) {
      const file = parseMeteoSwissFile(dayCsv(rows, variant), 'BER');
      expect(Array.from(file.days)).toEqual(Array.from(base.days));
      for (const name of ['high', 'low', 'precip'] as const) {
        expect(column(file, name)).toEqual(column(base, name));
      }
    }
    expect(column(base, 'high')).toEqual([18, 21, NaN]);
    expect(column(base, 'low')).toEqual([7, NaN, NaN]);
    expect(column(base, 'precip')).toEqual([0, 3.2, NaN]);
  });

  it('reads the date in the process zone of neither side (G162)', () => {
    const before = process.env.TZ;
    try {
      process.env.TZ = 'America/New_York';
      // A New York sentinel proves the switch took: UTC midnight reads as the day before there.
      expect(new Date('2024-03-05').getDate()).toBe(4);
      const file = parseMeteoSwissFile(dayCsv([{ date: swiss('2026-06-01'), high: '9' }]), 'BER');
      expect(iso(file.days[0] as number)).toBe('2026-06-01');
    } finally {
      if (before === undefined) {
        delete process.env.TZ;
      } else {
        process.env.TZ = before;
      }
    }
  });

  it.each(['station_abbr', 'reference_timestamp', 'tre200dx', 'tre200dn', 'rre150d0'])('refuses a file that lacks %s', name => {
    expect(() => parseMeteoSwissFile(dayCsv([{ date: swiss('2026-06-01'), high: '1' }], { drop: name }), 'BER')).toThrow(UNUSABLE);
  });

  it('refuses a header with no row, a file with no readable row and a code that is not a code', () => {
    expect(() => parseMeteoSwissFile(dayCsv([]), 'BER')).toThrow(UNUSABLE);
    expect(() => parseMeteoSwissFile(Buffer.from(DAY_HEADER.join(';')), 'BER')).toThrow(UNUSABLE);
    expect(() => parseMeteoSwissFile(dayCsv([{ date: '30.02.2026 00:00' }, { date: '' }]), 'BER')).toThrow(UNUSABLE);
    expect(() => parseMeteoSwissFile(dayCsv([{ date: swiss('2026-06-01'), cellCount: 40 }]), 'BER')).toThrow(UNUSABLE);
    expect(() => parseMeteoSwissFile(dayCsv([{ date: swiss('2026-06-01') }]), 'be')).toThrow(UNUSABLE);
    expect(() => parseMeteoSwissFile(dayCsv([{ date: swiss('2026-06-01') }]), '../x')).toThrow(UNUSABLE);
    expect(() => parseMeteoSwissFile(dayCsv([{ date: swiss('2026-06-01') }]), 7 as unknown as string)).toThrow(UNUSABLE);
  });

  it('refuses more than 100,000 data rows and takes 100,000', () => {
    const row: DayRow = { date: swiss('2026-06-01'), high: '1' };
    const text = (count: number): Buffer => dayCsv(Array.from({ length: count }, () => row));
    expect(() => parseMeteoSwissFile(text(100_001), 'BER')).toThrow(UNUSABLE);
    expect(parseMeteoSwissFile(text(100_000), 'BER').days).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// Candidates
// ---------------------------------------------------------------------------

describe('listMeteoSwissCandidates', () => {
  const range = ['2026-06-01', '2026-06-10'] as const;
  const list = (
    stations: MeteoSwissStation[],
    inventory: MeteoSwissInventory,
    product: MeteoSwissProduct = 'temperature',
    point: [number, number] = [47, 8]
  ) => listMeteoSwissCandidates(stations, inventory, product, point[0], point[1], range[0], range[1]);
  const everyone = (codes: string[]): MeteoSwissInventory => inventoryOf(codes.flatMap(code => fullInventory(code)));

  it('measures the distance by both coordinates, with stations at one latitude and different longitudes (G269)', () => {
    // At 47 N one degree of longitude is about 75.8 km, one degree of latitude 111.2 km.
    const found = list([station('EEE', 47, 8.1, 500), station('WWW', 47, 7.8, 500), station('NNN', 47.1, 8, 500)], everyone(['EEE', 'WWW', 'NNN']));
    expect(found.map(c => c.station.code)).toEqual(['EEE', 'NNN', 'WWW']);
    expect(found[0]?.distanceKm).toBeCloseTo(7.58, 1);
    expect(found[1]?.distanceKm).toBeCloseTo(11.12, 1);
    expect(found[2]?.distanceKm).toBeCloseTo(15.17, 1);
  });

  it('keeps a station at 24.95 km and drops one at 25.06 km, east and north', () => {
    const near = list([station('EEE', 47, 8.329, 500), station('NNN', 47.2243, 8, 500)], everyone(['EEE', 'NNN']));
    expect(near.map(c => c.station.code)).toEqual(['NNN', 'EEE']);
    expect(near[0]?.distanceKm).toBeCloseTo(24.94, 1);
    expect(near[1]?.distanceKm).toBeCloseTo(24.95, 1);
    expect(list([station('EEE', 47, 8.3305, 500), station('NNN', 47.2255, 8, 500)], everyone(['EEE', 'NNN']))).toEqual([]);
  });

  it('puts the nearer first, and equal distances by code whatever the list order', () => {
    const found = list(
      [station('ZZZ', 47.05, 8, 500), station('FAR', 47.2, 8, 500), station('AAA', 47.05, 8, 500), station('MID', 47.1, 8, 500)],
      everyone(['ZZZ', 'FAR', 'AAA', 'MID'])
    );
    expect(found.map(c => c.station.code)).toEqual(['AAA', 'ZZZ', 'MID', 'FAR']);
  });

  it('does not cut the list: the cut to two waits for the elevation', () => {
    const found = list(
      [station('AAA', 47.01, 8, 500), station('BBB', 47.02, 8, 500), station('CCC', 47.03, 8, 500), station('DDD', 47.04, 8, 500)],
      everyone(['AAA', 'BBB', 'CCC', 'DDD'])
    );
    expect(found).toHaveLength(4);
  });

  it('leaves out a station the inventory does not list, or lists under another owner', () => {
    const inventory = inventoryOf([
      ...fullInventory('AAA'),
      { code: 'BBB', param: 'tre200dx', owner: 'SLF' },
      { code: 'BBB', param: 'tre200dn', owner: 'SLF' },
      { code: 'BBB', param: 'rre150d0', owner: 'SLF' },
      ...fullInventory('DDD')
    ]);
    const found = list([station('AAA', 47.01, 8, 500), station('BBB', 47.02, 8, 500), station('CCC', 47.03, 8, 500), station('DDD', 47.04, 8, 500)], inventory);
    expect(found.map(c => c.station.code)).toEqual(['AAA', 'DDD']);
    expect(list([station('BBB', 47.02, 8, 500)], inventory, 'precip')).toEqual([]);
  });

  it('needs the high AND the low for temperature, and the rain alone for precipitation', () => {
    const inventory = inventoryOf([
      { code: 'HHH', param: 'tre200dx' },
      { code: 'LLL', param: 'tre200dn' },
      { code: 'PPP', param: 'rre150d0' },
      ...fullInventory('BBB')
    ]);
    const stations = [station('HHH', 47.01, 8, 500), station('LLL', 47.02, 8, 500), station('PPP', 47.03, 8, 500), station('BBB', 47.04, 8, 500)];
    expect(list(stations, inventory, 'temperature').map(c => c.station.code)).toEqual(['BBB']);
    expect(list(stations, inventory, 'precip').map(c => c.station.code)).toEqual(['PPP', 'BBB']);
  });

  it('returns nothing for a range that is reversed or not a date', () => {
    const inventory = everyone(['AAA']);
    const stations = [station('AAA', 47.01, 8, 500)];
    expect(listMeteoSwissCandidates(stations, inventory, 'temperature', 47, 8, '2026-06-10', '2026-06-01')).toEqual([]);
    expect(listMeteoSwissCandidates(stations, inventory, 'temperature', 47, 8, '2026-02-30', '2026-03-01')).toEqual([]);
    expect(listMeteoSwissCandidates(stations, inventory, 'temperature', 47, 8, '1.6.2026', '2026-06-10')).toEqual([]);
  });

  it('gives the union of the high and low periods as the span of a temperature candidate', () => {
    const inventory = inventoryOf([
      { code: 'AAA', param: 'tre200dx', since: '20.12.2012 00:00', till: '01.01.2030 00:00' },
      { code: 'AAA', param: 'tre200dn', since: '01.01.1971 00:00', till: '30.06.2031 00:00' }
    ]);
    const found = list([station('AAA', 47.01, 8, 500)], inventory);
    expect(found[0]?.span).toEqual({ fromDay: dn('1971-01-01'), toDay: dn('2031-06-30') });
  });

  describe('the periods of the series', () => {
    const stations = [station('AAA', 47.01, 8, 500)];
    const closing = (till: string) => inventoryOf(fullInventory('AAA').map(row => ({ ...row, till })));
    const ask = (inventory: MeteoSwissInventory, start: string, end: string, product: MeteoSwissProduct = 'temperature') =>
      listMeteoSwissCandidates(stations, inventory, product, 47, 8, start, end).length;

    it('treats a closing day before, on and after the first day of the range', () => {
      expect(ask(closing('31.05.2026 00:00'), '2026-06-01', '2026-06-10')).toBe(0);
      expect(ask(closing('01.06.2026 00:00'), '2026-06-01', '2026-06-10')).toBe(1);
      expect(ask(closing('02.06.2026 00:00'), '2026-06-01', '2026-06-10')).toBe(1);
      expect(ask(closing('31.05.2026 00:00'), '2026-06-01', '2026-06-10', 'precip')).toBe(0);
      expect(ask(closing('01.06.2026 00:00'), '2026-06-01', '2026-06-10', 'precip')).toBe(1);
    });

    it('treats a first day before, on and after the last day of the range', () => {
      const since = (day: string) => inventoryOf(fullInventory('AAA', day));
      expect(ask(since('10.06.2026 00:00'), '2026-06-01', '2026-06-10')).toBe(1);
      expect(ask(since('11.06.2026 00:00'), '2026-06-01', '2026-06-10')).toBe(0);
      expect(ask(since('11.06.2026 00:00'), '2026-06-01', '2026-06-10', 'precip')).toBe(0);
    });

    it('needs the high and the low to overlap each, not one of them (P5)', () => {
      const inventory = inventoryOf([
        { code: 'AAA', param: 'tre200dx', since: '20.12.2012 00:00' },
        { code: 'AAA', param: 'tre200dn', since: '01.01.1971 00:00' }
      ]);
      expect(ask(inventory, '2012-12-10', '2012-12-19')).toBe(0);
      expect(ask(inventory, '2012-12-10', '2012-12-20')).toBe(1);
      expect(ask(inventory, '1990-01-01', '1990-01-10')).toBe(0);
    });

    it('drops a station whose low closed before the range while its high is still open', () => {
      const inventory = inventoryOf([
        { code: 'AAA', param: 'tre200dx', since: '01.01.1990 00:00' },
        { code: 'AAA', param: 'tre200dn', since: '01.01.1990 00:00', till: '31.12.1999 00:00' }
      ]);
      expect(ask(inventory, '2010-01-01', '2010-01-10')).toBe(0);
      expect(ask(inventory, '1999-12-31', '2000-01-10')).toBe(1);
    });
  });

  describe('on the fixture lists', () => {
    const stations = parseMeteoSwissStations(fx('stations.csv'));
    const inventory = parseMeteoSwissInventory(fx('inventory.csv'));
    const codes = (found: { station: MeteoSwissStation }[]): string[] => found.map(c => c.station.code);
    const forPlace = (product: MeteoSwissProduct, lat: number, lon: number, start: string, end: string, elevationM: number): string[] =>
      codes(limitMeteoSwissCandidates(listMeteoSwissCandidates(stations, inventory, product, lat, lon, start, end), elevationM));

    it('Bern, 554 m: Zollikofen first, 4.9 km away', () => {
      const step = listMeteoSwissCandidates(stations, inventory, 'temperature', 46.948, 7.447, '2026-06-01', '2026-06-10');
      expect(codes(step)).toEqual(['BER', 'MUB', 'THU']);
      expect(step[0]?.distanceKm).toBeCloseTo(4.93, 1);
      expect(forPlace('temperature', 46.948, 7.447, '2026-06-01', '2026-06-10', 554)).toEqual(['BER', 'MUB']);
      expect(forPlace('precip', 46.948, 7.447, '2026-06-01', '2026-06-10', 554)).toEqual(['BER', 'MUB']);
    });

    it('Davos, 1,546 m: the station list calls its owner "MeteoSchweiz, SLF" and it is still a candidate (P4)', () => {
      expect(forPlace('temperature', 46.8, 9.836, '2026-06-01', '2026-06-10', 1546)).toEqual(['DAV', 'LAT']);
      expect(forPlace('precip', 46.8, 9.836, '2026-06-01', '2026-06-10', 1546)).toEqual(['DAV', 'LAT']);
    });

    it('Lugano, 287 m: Lugano first, 0.8 km away', () => {
      const step = listMeteoSwissCandidates(stations, inventory, 'precip', 46.005, 8.95, '2014-11-01', '2014-11-30');
      expect(step[0]?.station.code).toBe('LUG');
      expect(step[0]?.distanceKm).toBeCloseTo(0.8, 1);
    });

    it('Zürich in 1945, 417 m: Fluntern, 2.0 km away and 187 m higher, is under the limit', () => {
      const step = listMeteoSwissCandidates(stations, inventory, 'temperature', 47.377, 8.541, '1945-06-25', '1945-07-15');
      expect(codes(step)).toEqual(['SMA']);
      expect(step[0]?.distanceKm).toBeCloseTo(2.02, 1);
      expect(forPlace('temperature', 47.377, 8.541, '1945-06-25', '1945-07-15', 417)).toEqual(['SMA']);
    });

    it('Montreux, 395 m: two stations, Bouveret for the high and low and Vevey for the rain', () => {
      expect(forPlace('temperature', 46.433, 6.911, '2026-06-01', '2026-06-10', 395)).toEqual(['BOU', 'VEV']);
      expect(forPlace('precip', 46.433, 6.911, '2026-06-01', '2026-06-10', 395)).toEqual(['VEV', 'AIG']);
    });

    it('Buchs SG, 448 m: the Vaduz station serves a Swiss place', () => {
      expect(forPlace('temperature', 47.168, 9.478, '2026-06-01', '2026-06-10', 448)).toEqual(['VAD', 'RAG']);
    });

    it('Grindelwald, 1,053 m: Jungfraujoch and Grimsel are listed and neither is used', () => {
      const step = listMeteoSwissCandidates(stations, inventory, 'temperature', 46.624, 8.041, '2026-06-01', '2026-06-10');
      expect(codes(step)).toEqual(['JUN', 'GRH']);
      expect(forPlace('temperature', 46.624, 8.041, '2026-06-01', '2026-06-10', 1053)).toEqual([]);
      expect(forPlace('precip', 46.624, 8.041, '2026-06-01', '2026-06-10', 1053)).toEqual([]);
    });

    it('Annecy: no station within 25 km at any height', () => {
      expect(codes(listMeteoSwissCandidates(stations, inventory, 'precip', 45.899, 6.129, '2026-06-01', '2026-06-10'))).toEqual([]);
    });

    it('Thun in 1990 has no temperature candidate (the high starts in 2012) and has a rain one; in 2013 it has both (P5, R3)', () => {
      expect(forPlace('temperature', 46.758, 7.628, '1990-01-01', '1990-01-10', 560)).toEqual([]);
      expect(forPlace('precip', 46.758, 7.628, '1990-01-01', '1990-01-10', 560)).toEqual(['THU']);
      expect(forPlace('temperature', 46.758, 7.628, '2013-01-01', '2013-01-10', 560)).toEqual(['THU']);
    });

    it('Matro: a closing day on 25 November 2026', () => {
      const ask = (start: string, end: string): string[] => codes(listMeteoSwissCandidates(stations, inventory, 'temperature', 46.41, 8.92, start, end));
      expect(ask('2026-11-26', '2026-11-30')).toEqual([]);
      expect(ask('2026-11-25', '2026-11-30')).toEqual(['MTR']);
      expect(ask('2026-11-20', '2026-11-30')).toEqual(['MTR']);
    });
  });
});

describe('limitMeteoSwissCandidates', () => {
  const candidate = (code: string, elevationM: number, distanceKm: number) => ({
    station: station(code, 47, 8, elevationM),
    distanceKm,
    span: { fromDay: 0, toDay: null } satisfies MeteoSwissSpan
  });
  const codes = (list: { station: MeteoSwissStation }[]): string[] => list.map(c => c.station.code);

  it('keeps a station 200 m above or below the point, and drops one 201 m away', () => {
    const list = [candidate('A', 700, 1), candidate('B', 701, 2), candidate('C', 300, 3), candidate('D', 299, 4)];
    expect(codes(limitMeteoSwissCandidates(list, 500))).toEqual(['A', 'C']);
    // Alone, so that the cut to two cannot hide it.
    expect(limitMeteoSwissCandidates([candidate('D', 299, 1)], 500)).toEqual([]);
    expect(limitMeteoSwissCandidates([candidate('B', 701, 1)], 500)).toEqual([]);
  });

  it('passes over a nearer station 201 m higher, and two of them do not use up the two tries', () => {
    const list = [candidate('S1', 701, 1), candidate('S2', 701, 2), candidate('OK1', 700, 3), candidate('OK2', 600, 4), candidate('OK3', 500, 5)];
    expect(codes(limitMeteoSwissCandidates(list, 500))).toEqual(['OK1', 'OK2']);
  });

  it('takes the first two that pass, in the order given', () => {
    const list = [candidate('A', 500, 1), candidate('B', 500, 2), candidate('C', 500, 3)];
    expect(codes(limitMeteoSwissCandidates(list, 500))).toEqual(['A', 'B']);
    expect(codes(limitMeteoSwissCandidates(list.slice(0, 1), 500))).toEqual(['A']);
  });

  it('uses no station when the elevation is not a number (no elevation, no section)', () => {
    const list = [candidate('A', 500, 1)];
    expect(limitMeteoSwissCandidates(list, NaN)).toEqual([]);
    expect(limitMeteoSwissCandidates(list, Infinity)).toEqual([]);
    expect(limitMeteoSwissCandidates([], 500)).toEqual([]);
  });

  it('takes a point below sea level and a summit by the same difference', () => {
    expect(codes(limitMeteoSwissCandidates([candidate('A', 3571, 1)], 3400))).toEqual(['A']);
    expect(codes(limitMeteoSwissCandidates([candidate('A', 3571, 1)], 3370))).toEqual([]);
  });
});

describe('isInMeteoSwissBox', () => {
  it('includes the edges and corners', () => {
    expect(isInMeteoSwissBox(45.8, 5.9)).toBe(true);
    expect(isInMeteoSwissBox(47.9, 10.6)).toBe(true);
    expect(isInMeteoSwissBox(45.8, 10.6)).toBe(true);
    expect(isInMeteoSwissBox(47.9, 5.9)).toBe(true);
  });

  it('excludes a point just outside each edge', () => {
    expect(isInMeteoSwissBox(45.79, 8)).toBe(false);
    expect(isInMeteoSwissBox(47.91, 8)).toBe(false);
    expect(isInMeteoSwissBox(46.5, 5.89)).toBe(false);
    expect(isInMeteoSwissBox(46.5, 10.61)).toBe(false);
  });

  it('is a routing gate: Bern, Zurich, Konstanz, Vaduz and Annecy are in; Milan, Paris, Denver and Stockholm are out', () => {
    expect(isInMeteoSwissBox(46.948, 7.447)).toBe(true);
    expect(isInMeteoSwissBox(47.377, 8.541)).toBe(true);
    expect(isInMeteoSwissBox(47.6633, 9.1753)).toBe(true);
    expect(isInMeteoSwissBox(47.141, 9.5215)).toBe(true);
    expect(isInMeteoSwissBox(45.899, 6.129)).toBe(true);
    expect(isInMeteoSwissBox(45.4642, 9.19)).toBe(false);
    expect(isInMeteoSwissBox(48.8566, 2.3522)).toBe(false);
    expect(isInMeteoSwissBox(39.7392, -104.9903)).toBe(false);
    expect(isInMeteoSwissBox(59.3293, 18.0686)).toBe(false);
  });

  it('refuses a coordinate that is not a number', () => {
    expect(isInMeteoSwissBox(NaN, 8)).toBe(false);
    expect(isInMeteoSwissBox(46.5, NaN)).toBe(false);
    expect(isInMeteoSwissBox(Infinity, 8)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Which files
// ---------------------------------------------------------------------------

describe('which files', () => {
  const now = at('2026-12-16T13:00:00Z');
  const open = (from: string): MeteoSwissSpan => ({ fromDay: dn(from), toDay: null });
  const closed = (from: string, to: string): MeteoSwissSpan => ({ fromDay: dn(from), toDay: dn(to) });
  const first = (span: MeteoSwissSpan, start: string, end: string, clock = now) => meteoSwissFirstPeriod(span, start, end, clock);

  describe('meteoSwissFirstPeriod', () => {
    it('reads recent alone for a range that starts on 1 January of this year or later', () => {
      expect(first(open('1864-01-01'), '2026-01-01', '2026-01-10')).toBe('recent');
      expect(first(open('1864-01-01'), '2026-06-01', '2026-06-10')).toBe('recent');
      expect(first(open('1864-01-01'), '2026-12-15', '2026-12-16')).toBe('recent');
    });

    it('starts at the history for a range that starts on 31 December of last year or earlier', () => {
      expect(first(open('1864-01-01'), '2025-12-31', '2026-01-05')).toBe('historical');
      expect(first(open('1864-01-01'), '2025-12-30', '2026-01-20')).toBe('historical');
      expect(first(open('1864-01-01'), '1945-06-25', '1945-07-15')).toBe('historical');
    });

    it('reads the history for a range inside last year', () => {
      expect(first(open('1864-01-01'), '2025-03-01', '2025-03-10')).toBe('historical');
    });

    it('takes the year from the clock, in UTC', () => {
      // Until the last millisecond of 2025 a range that starts on 31 December 2025 is this year's.
      expect(first(open('1864-01-01'), '2025-12-31', '2025-12-31', at('2025-12-31T23:59:59.999Z'))).toBe('recent');
      expect(first(open('1864-01-01'), '2025-12-31', '2025-12-31', at('2026-01-01T00:00:00Z'))).toBe('historical');
    });

    it('never asks for a file that cannot exist: a closed series has no recent', () => {
      expect(first(closed('1992-01-17', '2010-12-05'), '2009-01-01', '2009-01-10')).toBe('historical');
      expect(first(closed('1992-01-17', '2010-12-05'), '2026-01-01', '2026-01-10')).toBeNull();
      expect(first(closed('1992-01-17', '2025-12-31'), '2026-01-01', '2026-01-10')).toBeNull();
    });

    it('has a recent file for a series that closes on or after 1 January of this year', () => {
      expect(first(closed('1992-12-12', '2026-11-25'), '2026-11-20', '2026-11-30')).toBe('recent');
      expect(first(closed('1992-12-12', '2026-01-01'), '2026-01-01', '2026-01-10')).toBe('recent');
      expect(first(closed('1992-12-12', '2025-12-31'), '2026-01-01', '2026-01-10')).toBeNull();
    });

    it('reads recent alone for a series that starts this year, and no history', () => {
      expect(first(open('2026-03-01'), '2026-04-01', '2026-04-10')).toBe('recent');
      expect(first(open('2026-03-01'), '2025-12-01', '2026-04-10')).toBe('recent');
      expect(first(open('2026-03-01'), '2025-01-01', '2025-12-31')).toBeNull();
    });

    it('has a history file for a series that started on 31 December of last year', () => {
      expect(first(open('2025-12-31'), '2025-12-31', '2026-01-05')).toBe('historical');
      expect(first(open('2026-01-01'), '2025-12-31', '2026-01-05')).toBe('recent');
    });

    it('throws for a range or a clock it cannot read', () => {
      expect(() => first(open('1864-01-01'), '2026-02-30', '2026-03-01')).toThrow('Invalid observed date range');
      expect(() => meteoSwissFirstPeriod(open('1864-01-01'), '2026-01-01', '2026-01-02', NaN)).toThrow('Invalid observed date range');
    });
  });

  describe('meteoSwissRecentNeed', () => {
    const history = (): MeteoSwissFile => parseMeteoSwissFile(fx('ber-historical.csv'), 'BER');

    it('needs recent when the range goes past the last day of the history and into this year', () => {
      expect(meteoSwissRecentNeed(history(), open('1864-01-01'), '2026-01-20', now)).toBe('needed');
      expect(meteoSwissRecentNeed(history(), open('1864-01-01'), '2026-01-01', now)).toBe('needed');
    });

    it('needs recent for a range that ended last year only when the history does not reach its end', () => {
      expect(meteoSwissRecentNeed(history(), open('1864-01-01'), '2025-12-31', now)).toBe('none');
      expect(meteoSwissRecentNeed(parseMeteoSwissFile(fx('ber-historical-2024.csv'), 'BER'), open('1864-01-01'), '2025-06-10', now)).toBe('try');
    });

    it('can need recent from 1 January of last year on, in UTC, and never for an older day', () => {
      const short = parseMeteoSwissFile(dayRowsToBuffer({ '2024-06-30': ['1', '0', '0'] }), 'BER');
      expect(meteoSwissRecentNeed(short, open('1864-01-01'), '2025-01-01', now)).toBe('try');
      expect(meteoSwissRecentNeed(short, open('1864-01-01'), '2024-12-31', now)).toBe('none');
      expect(meteoSwissRecentNeed(short, open('1864-01-01'), '2024-12-31', at('2025-12-31T23:59:59.999Z'))).toBe('try');
      expect(meteoSwissRecentNeed(short, open('1864-01-01'), '2024-12-31', at('2026-01-01T00:00:00Z'))).toBe('none');
    });

    it('asks a series that closed last year only for the days up to its closing', () => {
      const newYear = at('2027-01-01T13:00:00Z');
      const span = closed('1992-12-12', '2026-11-25');
      const rewritten = parseMeteoSwissFile(dayRowsToBuffer({ '2026-11-25': ['1', '0', '0'] }), 'BER');
      expect(meteoSwissRecentNeed(history(), span, '2026-11-30', newYear)).toBe('try');
      expect(meteoSwissRecentNeed(rewritten, span, '2026-11-30', newYear)).toBe('none');
      expect(meteoSwissRecentNeed(history(), closed('1992-12-12', '2025-12-31'), '2026-01-10', newYear)).toBe('none');
    });

    it('is a try up to 31 December of last year and needed from 1 January, by the earlier of the two ends', () => {
      const newYear = at('2027-01-02T08:12:00Z');
      expect(meteoSwissRecentNeed(history(), open('1864-01-01'), '2026-12-31', newYear)).toBe('try');
      expect(meteoSwissRecentNeed(history(), open('1864-01-01'), '2027-01-01', newYear)).toBe('needed');
      expect(meteoSwissRecentNeed(history(), closed('1864-01-01', '2026-12-31'), '2027-01-01', newYear)).toBe('try');
      expect(meteoSwissRecentNeed(history(), closed('1864-01-01', '2027-01-01'), '2027-01-05', newYear)).toBe('needed');
    });

    it('does not need recent when the history already has the last day of the range', () => {
      const long = parseMeteoSwissFile(dayRowsToBuffer({ '2025-12-31': ['1', '0', '0'], '2026-01-05': ['1', '0', '0'] }), 'BER');
      expect(meteoSwissRecentNeed(long, open('1864-01-01'), '2026-01-05', now)).toBe('none');
      expect(meteoSwissRecentNeed(long, open('1864-01-01'), '2026-01-06', now)).toBe('needed');
    });

    it('needs recent when there is no history file, or one with no kept day', () => {
      expect(meteoSwissRecentNeed(null, open('2026-03-01'), '2026-04-10', now)).toBe('needed');
      const empty = parseMeteoSwissFile(dayCsv([{ date: swiss('1939-12-31'), high: '1' }]), 'BER');
      expect(meteoSwissRecentNeed(empty, open('1864-01-01'), '2026-01-10', now)).toBe('needed');
    });

    it('never needs a file that cannot exist: a closed series', () => {
      expect(meteoSwissRecentNeed(null, closed('1992-01-17', '2010-12-05'), '2026-01-10', now)).toBe('none');
      expect(meteoSwissRecentNeed(null, closed('1992-12-12', '2026-11-25'), '2026-11-30', now)).toBe('needed');
    });

    it('throws for a range or a clock it cannot read', () => {
      expect(() => meteoSwissRecentNeed(null, open('1864-01-01'), '2026-02-30', now)).toThrow('Invalid observed date range');
      expect(() => meteoSwissRecentNeed(null, open('1864-01-01'), '2026-01-02', NaN)).toThrow('Invalid observed date range');
    });
  });
});

function dayRowsToBuffer(values: Record<string, [string, string, string]>): Buffer {
  return dayCsv(dayRowsFor(values));
}

// ---------------------------------------------------------------------------
// Due days, days and coverage
// ---------------------------------------------------------------------------

describe('due days', () => {
  it('makes yesterday due from 12:00 UTC, and not at 11:59', () => {
    expect(meteoSwissLastDueDate(at('2026-12-16T11:59:59.999Z'))).toBe('2026-12-14');
    expect(meteoSwissLastDueDate(at('2026-12-16T12:00:00.000Z'))).toBe('2026-12-15');
    expect(meteoSwissLastDueDate(at('2026-12-16T00:00:00Z'))).toBe('2026-12-14');
    expect(meteoSwissLastDueDate(at('2026-12-16T23:59:59Z'))).toBe('2026-12-15');
  });

  it('crosses a month and a year', () => {
    expect(meteoSwissLastDueDate(at('2026-01-01T11:00:00Z'))).toBe('2025-12-30');
    expect(meteoSwissLastDueDate(at('2026-01-01T12:00:00Z'))).toBe('2025-12-31');
    expect(meteoSwissLastDueDate(at('2024-03-01T13:00:00Z'))).toBe('2024-02-29');
  });

  it('counts the due dates of a range', () => {
    expect(meteoSwissDueDates('2026-12-10', '2026-12-16', at('2026-12-16T11:59:00Z'))).toEqual(['2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13', '2026-12-14']);
    expect(meteoSwissDueDates('2026-12-10', '2026-12-16', at('2026-12-16T12:00:00Z'))).toHaveLength(6);
    expect(meteoSwissDueDates('2026-12-16', '2026-12-16', at('2026-12-16T13:00:00Z'))).toEqual([]);
  });

  it('runs the table through yesterday, a morning row included', () => {
    expect(meteoSwissTableDates('2026-12-10', '2026-12-16', at('2026-12-16T11:59:00Z'))).toHaveLength(6);
    expect(meteoSwissTableDates('2026-12-10', '2026-12-16', at('2026-12-16T13:00:00Z'))).toHaveLength(6);
    expect(meteoSwissTableDates('2026-12-10', '2026-12-16', at('2026-12-16T13:00:00Z'))[5]).toBe('2026-12-15');
    expect(meteoSwissTableDates('2026-12-15', '2026-12-15', at('2026-12-16T11:59:00Z'))).toEqual(['2026-12-15']);
  });

  it('has no table date for a range of today only, or one that starts in the future', () => {
    expect(meteoSwissTableDates('2026-12-16', '2026-12-16', at('2026-12-16T23:00:00Z'))).toEqual([]);
    expect(meteoSwissTableDates('2026-12-17', '2026-12-20', at('2026-12-16T23:00:00Z'))).toEqual([]);
  });

  it('throws for a clock it cannot read', () => {
    expect(() => meteoSwissLastDueDate(NaN)).toThrow('Invalid observed date range');
    expect(() => meteoSwissTableDates('2026-12-10', '2026-12-16', Infinity)).toThrow('Invalid observed date range');
  });

  it('needs ceil(0.8 x due days) days', () => {
    expect(meteoSwissCoverageNeeded(5)).toBe(4);
    expect(meteoSwissCoverageNeeded(4)).toBe(4);
    expect(meteoSwissCoverageNeeded(10)).toBe(8);
    expect(meteoSwissCoverageNeeded(22)).toBe(18);
    expect(meteoSwissCoverageNeeded(1)).toBe(1);
  });
});

describe('selectMeteoSwissDays', () => {
  const sma = parseMeteoSwissFile(fx('sma-historical.csv'), 'SMA');

  it('gives the days of the range that a file holds, ascending, with values as numbers', () => {
    const days = selectMeteoSwissDays(sma, null, '1945-06-25', '1945-07-15');
    expect(days).toHaveLength(21);
    expect(days[1]).toEqual({ date: '1945-06-26', high: 30.1, low: 15.7, precip: 15.5, source: 'historical' });
    expect(days[20]?.date).toBe('1945-07-15');
  });

  it('cuts to the range and leaves out a day neither file has', () => {
    const days = selectMeteoSwissDays(sma, null, '1945-06-20', '1945-06-27');
    expect(days.map(d => d.date)).toEqual(['1945-06-25', '1945-06-26', '1945-06-27']);
    expect(selectMeteoSwissDays(null, null, '2026-06-01', '2026-06-10')).toEqual([]);
  });

  it('gives null for a blank or impossible cell, not 0', () => {
    const days = selectMeteoSwissDays(parseMeteoSwissFile(fx('gve-historical.csv'), 'GVE'), null, '1955-01-09', '1955-01-11');
    expect(days.map(d => [d.date, d.high, d.low, d.precip])).toEqual([
      ['1955-01-09', 1.4, -1.4, 0],
      ['1955-01-10', null, null, 11.3],
      ['1955-01-11', 10.2, -4.2, 17.6]
    ]);
  });

  it('lets historical win on a day both have, also when its cell is blank', () => {
    const history = parseMeteoSwissFile(
      dayCsv(dayRowsFor({ '2026-01-04': ['5', '1', '2.5'], '2026-01-05': ['', '', ''], '2026-01-06': ['', '2', ''] })),
      'BER'
    );
    const recent = parseMeteoSwissFile(
      dayCsv(dayRowsFor({ '2026-01-05': ['9', '8', '7'], '2026-01-06': ['9', '8', '7'], '2026-01-07': ['6', '3', '1'] })),
      'BER'
    );
    const days = selectMeteoSwissDays(history, recent, '2026-01-04', '2026-01-07');
    expect(days).toEqual([
      { date: '2026-01-04', high: 5, low: 1, precip: 2.5, source: 'historical' },
      { date: '2026-01-05', high: null, low: null, precip: null, source: 'historical' },
      { date: '2026-01-06', high: null, low: 2, precip: null, source: 'historical' },
      { date: '2026-01-07', high: 6, low: 3, precip: 1, source: 'recent' }
    ]);
  });

  it('loses no day from December 2025 to January 2026 when both files have their year', () => {
    const days = selectMeteoSwissDays(
      parseMeteoSwissFile(fx('ber-historical.csv'), 'BER'),
      parseMeteoSwissFile(fx('ber-recent.csv'), 'BER'),
      '2025-12-01',
      '2026-01-31'
    );
    expect(days).toHaveLength(62);
    expect(days.filter(d => d.source === 'historical')).toHaveLength(31);
    expect(days.filter(d => d.source === 'recent')).toHaveLength(31);
    expect(days.every(d => d.high !== null && d.low !== null && d.precip !== null)).toBe(true);
    expect(days[30]).toEqual({ date: '2025-12-31', high: 0.2, low: -7.6, precip: 0, source: 'historical' });
    expect(days[31]).toEqual({ date: '2026-01-01', high: 2.2, low: -8.6, precip: 0, source: 'recent' });
  });

  it('shows a value that is already published, whatever the due hour (G274)', () => {
    // The file already has yesterday; selecting does not know the clock.
    const recent = parseMeteoSwissFile(fx('ber-recent.csv'), 'BER');
    const days = selectMeteoSwissDays(null, recent, '2026-12-14', '2026-12-15');
    expect(days.map(d => d.date)).toEqual(['2026-12-14', '2026-12-15']);
    expect(days[1]?.precip).toBe(0);
  });
});

describe('meteoSwissHasCoverage', () => {
  const now = at('2026-12-16T13:00:00Z');
  const day = (date: string, high: number | null, precip: number | null = null, low: number | null = null): MeteoSwissDay => ({
    date,
    high,
    low,
    precip,
    source: 'recent'
  });
  const highs = (dates: string[]): MeteoSwissDay[] => dates.map(date => day(date, 10));

  it('takes 4 of 5 days and not 3 of 5', () => {
    const range = ['2026-12-01', '2026-12-05'] as const;
    expect(meteoSwissHasCoverage(highs(['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04']), 'temperature', range[0], range[1], now)).toBe(true);
    expect(meteoSwissHasCoverage(highs(['2026-12-01', '2026-12-02', '2026-12-03']), 'temperature', range[0], range[1], now)).toBe(false);
  });

  it('wants 4 of 4 days: 3 of 4 is short', () => {
    const range = ['2026-12-01', '2026-12-04'] as const;
    expect(meteoSwissHasCoverage(highs(['2026-12-01', '2026-12-02', '2026-12-03']), 'temperature', range[0], range[1], now)).toBe(false);
    expect(meteoSwissHasCoverage(highs(['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04']), 'temperature', range[0], range[1], now)).toBe(true);
  });

  it('wants 8 of 10 days', () => {
    const dates = Array.from({ length: 10 }, (_, i) => `2026-12-${String(i + 1).padStart(2, '0')}`);
    expect(meteoSwissHasCoverage(highs(dates.slice(0, 8)), 'temperature', '2026-12-01', '2026-12-10', now)).toBe(true);
    expect(meteoSwissHasCoverage(highs(dates.slice(0, 7)), 'temperature', '2026-12-01', '2026-12-10', now)).toBe(false);
  });

  it('counts values, not rows: a closed series with blank cells is not coverage', () => {
    const range = ['2026-12-01', '2026-12-05'] as const;
    const rows = ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05'].map((date, i) => day(date, i < 3 ? 10 : null));
    expect(rows).toHaveLength(5);
    expect(meteoSwissHasCoverage(rows, 'temperature', range[0], range[1], now)).toBe(false);
  });

  it('counts the high for temperature and the rain for precipitation', () => {
    const range = ['2026-12-01', '2026-12-04'] as const;
    const onlyLow = ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04'].map(date => day(date, null, null, 3));
    expect(meteoSwissHasCoverage(onlyLow, 'temperature', range[0], range[1], now)).toBe(false);
    const onlyRain = ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04'].map(date => day(date, null, 1.5));
    expect(meteoSwissHasCoverage(onlyRain, 'precip', range[0], range[1], now)).toBe(true);
    expect(meteoSwissHasCoverage(onlyRain, 'temperature', range[0], range[1], now)).toBe(false);
    expect(meteoSwissHasCoverage(highs(['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04']), 'precip', range[0], range[1], now)).toBe(false);
  });

  it('counts a rain value of 0 as a value', () => {
    const rows = ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04'].map(date => day(date, null, 0));
    expect(meteoSwissHasCoverage(rows, 'precip', '2026-12-01', '2026-12-04', now)).toBe(true);
  });

  it('counts only the due days against the coverage, and a value on a day that is not due does not help', () => {
    const early = at('2026-12-16T11:59:00Z');
    // Due: 12-12, 12-13 and 12-14. Three are needed. 12-15 is shown but not due.
    expect(meteoSwissHasCoverage(highs(['2026-12-12', '2026-12-13', '2026-12-15']), 'temperature', '2026-12-12', '2026-12-16', early)).toBe(false);
    expect(meteoSwissHasCoverage(highs(['2026-12-12', '2026-12-13', '2026-12-14']), 'temperature', '2026-12-12', '2026-12-16', early)).toBe(true);
  });

  it('ignores a day outside the range', () => {
    expect(meteoSwissHasCoverage(highs(['2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01']), 'temperature', '2026-12-01', '2026-12-04', now)).toBe(false);
  });

  it('takes one published value when no day of the range is due yet, and none is no coverage', () => {
    const early = at('2026-12-16T11:59:00Z');
    expect(meteoSwissHasCoverage(highs(['2026-12-15']), 'temperature', '2026-12-15', '2026-12-15', early)).toBe(true);
    expect(meteoSwissHasCoverage([day('2026-12-15', null)], 'temperature', '2026-12-15', '2026-12-15', early)).toBe(false);
    expect(meteoSwissHasCoverage([], 'temperature', '2026-12-15', '2026-12-15', early)).toBe(false);
    expect(meteoSwissHasCoverage([day('2026-12-15', null, 0.4)], 'precip', '2026-12-15', '2026-12-15', early)).toBe(true);
  });

  it('is no coverage for a range of today only, or one with no day', () => {
    expect(meteoSwissHasCoverage(highs(['2026-12-16']), 'temperature', '2026-12-16', '2026-12-16', now)).toBe(false);
    expect(meteoSwissHasCoverage([], 'temperature', '2026-12-01', '2026-12-05', now)).toBe(false);
  });

  it('Matro, 20 to 30 November 2026: 11 rows and too few values', () => {
    const mtr = parseMeteoSwissFile(fx('mtr-recent.csv'), 'MTR');
    const days = selectMeteoSwissDays(null, mtr, '2026-11-20', '2026-11-30');
    expect(days).toHaveLength(11);
    expect(days.filter(d => d.high !== null)).toHaveLength(6);
    expect(meteoSwissHasCoverage(days, 'temperature', '2026-11-20', '2026-11-30', now)).toBe(false);
    expect(meteoSwissHasCoverage(days, 'precip', '2026-11-20', '2026-11-30', now)).toBe(false);
    // 20 to 25 November alone is full.
    expect(meteoSwissHasCoverage(days.slice(0, 6), 'temperature', '2026-11-20', '2026-11-25', now)).toBe(true);
  });

  it('Geneva, 10 January 1955: a high below its low leaves a one-day range with no temperature coverage but its rain', () => {
    const days = selectMeteoSwissDays(parseMeteoSwissFile(fx('gve-historical.csv'), 'GVE'), null, '1955-01-10', '1955-01-10');
    expect(days).toHaveLength(1);
    expect(meteoSwissHasCoverage(days, 'temperature', '1955-01-10', '1955-01-10', now)).toBe(false);
    expect(meteoSwissHasCoverage(days, 'precip', '1955-01-10', '1955-01-10', now)).toBe(true);
  });

  it('Zürich in 1945, Lugano in November 2014: full coverage from the real days', () => {
    const sma = parseMeteoSwissFile(fx('sma-historical.csv'), 'SMA');
    const smaDays = selectMeteoSwissDays(sma, null, '1945-06-25', '1945-07-15');
    expect(meteoSwissHasCoverage(smaDays, 'temperature', '1945-06-25', '1945-07-15', now)).toBe(true);
    expect(meteoSwissHasCoverage(smaDays, 'precip', '1945-06-25', '1945-07-15', now)).toBe(true);
    const lug = parseMeteoSwissFile(fx('lug-historical.csv'), 'LUG');
    expect(meteoSwissHasCoverage(selectMeteoSwissDays(lug, null, '2014-11-01', '2014-11-30'), 'precip', '2014-11-01', '2014-11-30', now)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// The turn of the year
// ---------------------------------------------------------------------------

describe('the turn of the year, clock 2026-02-10', () => {
  // `historical` ends 2024-12-31 and `recent` starts 2026-01-01: all of 2025 is in neither file.
  const now = at('2026-02-10T13:00:00Z');
  const history = parseMeteoSwissFile(fx('ber-historical-2024.csv'), 'BER');
  const recent = parseMeteoSwissFile(fx('ber-recent-feb.csv'), 'BER');
  const span: MeteoSwissSpan = { fromDay: dn('1864-01-01'), toDay: null };

  it('has no coverage for a range inside the year that is in neither file', () => {
    expect(meteoSwissFirstPeriod(span, '2025-06-01', '2025-06-10', now)).toBe('historical');
    // `recent` can still hold last year, so it is read; this one has started again.
    expect(meteoSwissRecentNeed(history, span, '2025-06-10', now)).toBe('try');
    const days = selectMeteoSwissDays(history, recent, '2025-06-01', '2025-06-10');
    expect(days).toEqual([]);
    expect(meteoSwissHasCoverage(days, 'temperature', '2025-06-01', '2025-06-10', now)).toBe(false);
    expect(meteoSwissHasCoverage(days, 'precip', '2025-06-01', '2025-06-10', now)).toBe(false);
  });

  it('has 20 of 22 days for 30 December to 20 January, the two days of 2025 with no value', () => {
    expect(meteoSwissFirstPeriod(span, '2025-12-30', '2026-01-20', now)).toBe('historical');
    expect(meteoSwissRecentNeed(history, span, '2026-01-20', now)).toBe('needed');
    const days = selectMeteoSwissDays(history, recent, '2025-12-30', '2026-01-20');
    expect(days).toHaveLength(20);
    expect(days[0]?.date).toBe('2026-01-01');
    expect(days[19]?.date).toBe('2026-01-20');
    expect(days.every(d => d.high !== null && d.source === 'recent')).toBe(true);
    expect(meteoSwissCoverageNeeded(22)).toBe(18);
    expect(meteoSwissHasCoverage(days, 'temperature', '2025-12-30', '2026-01-20', now)).toBe(true);
    expect(meteoSwissHasCoverage(days, 'precip', '2025-12-30', '2026-01-20', now)).toBe(true);
  });

  it('shows no value for the two missing days and for a short range does not reach coverage', () => {
    // 30 December to 2 January is 4 days of which 2 have a value: 2 of 4 is short.
    const days = selectMeteoSwissDays(history, recent, '2025-12-30', '2026-01-02');
    expect(days.map(d => d.date)).toEqual(['2026-01-01', '2026-01-02']);
    expect(meteoSwissHasCoverage(days, 'temperature', '2025-12-30', '2026-01-02', now)).toBe(false);
  });
});
