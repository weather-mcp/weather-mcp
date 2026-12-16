import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import {
  SMHI_BOX,
  SMHI_FIRST_DAY,
  SMHI_HOUR_UNKNOWN,
  SMHI_MARK_GOOD,
  SMHI_MARK_WITHHELD,
  SMHI_MARK_YELLOW,
  SMHI_MAX_CANDIDATES,
  SMHI_MAX_FILES,
  SMHI_MAX_POSITIONS,
  SMHI_MAX_RESPONSE_BYTES,
  SMHI_MAX_ROWS,
  SMHI_MAX_ROWS_SHOWN,
  SMHI_MAX_STATIONS,
  SMHI_MIN_COVERAGE,
  SMHI_MOVED_KM,
  SMHI_PARAMETERS,
  SMHI_PRECIP_READY_UTC_HOUR,
  SMHI_RADIUS_KM,
  SMHI_RECENT_ONLY_DAYS,
  SMHI_SECTION_WAIT_MS,
  SMHI_UNUSABLE_MESSAGE,
  chooseSmhiCandidates,
  isInSmhiBox,
  parseSmhiFile,
  parseSmhiStationList,
  selectSmhiDays,
  smhiCoverageNeeded,
  smhiFirstPeriod,
  smhiHasCoverage,
  smhiLastUsableDate,
  smhiPlace,
  smhiRecentNeeded,
  smhiTableDates,
  smhiUsableDates,
  type SmhiDay,
  type SmhiElement,
  type SmhiFile,
  type SmhiStation
} from '../../src/utils/smhiObserved.js';

const fixture = (name: string): string => readFileSync(new URL(`../fixtures/smhi/${name}`, import.meta.url), 'utf8');
const fixtureJson = (name: string): unknown => JSON.parse(fixture(name));

const dn = (date: string): number => Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))) / 86_400_000;
const at = (iso: string): number => Date.parse(iso);

// ---------------------------------------------------------------------------
// A synthetic file, for shapes the fixtures do not hold
// ---------------------------------------------------------------------------

interface Row {
  date: string;
  /** The value cell. */
  value: string;
  quality?: string;
  /** The start time cell. Defaults to the element's usual window. */
  from?: string;
}

interface Pos {
  from: string;
  to: string;
  height?: string;
  lat: string;
  lon: string;
}

interface Build {
  element?: SmhiElement;
  station?: number;
  rows: Row[];
  positions?: Pos[];
  bom?: boolean;
  eol?: string;
  reorder?: boolean;
  unit?: string;
  stationCell?: string;
}

const DEFAULT_POS: Pos = { from: '1996-10-01 00:00:00', to: '2026-12-14 08:20:22', height: '43.133', lat: '59.3417', lon: '18.0549' };

function build(spec: Build): string {
  const element = spec.element ?? 'high';
  const param =
    element === 'precip'
      ? ['Nederbördsmängd', 'summa 1 dygn, 1 gång/dygn, kl 06', spec.unit ?? 'millimeter']
      : ['Lufttemperatur', element === 'high' ? 'max, 1 gång per dygn' : 'min, 1 gång per dygn', spec.unit ?? 'celsius'];
  const startHour = element === 'precip' ? '06' : '18';
  const columns = ['Från Datum Tid (UTC)', 'Till Datum Tid (UTC)', 'Representativt dygn', param[0] as string, 'Kvalitet'];
  const lines: string[] = [
    'Stationsnamn;Stationsnummer;Stationsnät;Mäthöjd (meter över marken)',
    `Teststation;${spec.stationCell ?? String(spec.station ?? 98230)};SMHIs stationsnät;2.0`,
    '',
    'Parameternamn;Beskrivning;Enhet',
    param.join(';'),
    '',
    'Tidsperiod (fr.o.m);Tidsperiod (t.o.m);Höjd (meter över havet);Latitud (decimalgrader);Longitud (decimalgrader)',
    ...(spec.positions ?? [DEFAULT_POS]).map(p => [p.from, p.to, p.height ?? '', p.lat, p.lon].join(';')),
    '',
    spec.reorder ? ['Kvalitet', columns[3], columns[2], columns[1], columns[0]].join(';') + ';;Tidsutsnitt:' : columns.join(';') + ';;Tidsutsnitt:'
  ];
  for (const row of spec.rows) {
    const from = row.from ?? `${row.date} ${startHour}:00:01`;
    const cells = [from, `${row.date} ${startHour}:00:00`, row.date, row.value, row.quality ?? 'G'];
    lines.push(spec.reorder ? [cells[4], cells[3], cells[2], cells[1], cells[0]].join(';') : cells.join(';'));
  }
  return (spec.bom === false ? '' : '﻿') + lines.join(spec.eol ?? '\n') + (spec.eol ?? '\n');
}

const row = (date: string, value: string, quality = 'G', from?: string): Row => (from === undefined ? { date, value, quality } : { date, value, quality, from });

function days(file: SmhiFile): string[] {
  return Array.from(file.days, d => new Date(d * 86_400_000).toISOString().slice(0, 10));
}

const fixtures: Array<{ name: string; element: SmhiElement; station: number }> = [
  { name: 'archive-high-53430.csv', element: 'high', station: 53430 },
  { name: 'archive-high-97520.csv', element: 'high', station: 97520 },
  { name: 'archive-high-98230.csv', element: 'high', station: 98230 },
  { name: 'archive-low-98230.csv', element: 'low', station: 98230 },
  { name: 'archive-precip-97520.csv', element: 'precip', station: 97520 },
  { name: 'archive-precip-98230.csv', element: 'precip', station: 98230 },
  { name: 'recent-high-98230.csv', element: 'high', station: 98230 },
  { name: 'recent-low-98230.csv', element: 'low', station: 98230 },
  { name: 'recent-precip-98230.csv', element: 'precip', station: 98230 }
];

const load = (name: string): SmhiFile => {
  const f = fixtures.find(x => x.name === name);
  if (!f) {
    throw new Error(`no fixture ${name}`);
  }
  return parseSmhiFile(fixture(name), f.element, f.station);
};

// ---------------------------------------------------------------------------

describe('constants (literals, never the imported value)', () => {
  it('pins every settled number', () => {
    expect(SMHI_RADIUS_KM).toBe(25);
    expect(SMHI_MIN_COVERAGE).toBe(0.8);
    expect(SMHI_MAX_CANDIDATES).toBe(2);
    expect(SMHI_MAX_ROWS_SHOWN).toBe(31);
    expect(SMHI_RECENT_ONLY_DAYS).toBe(115);
    expect(SMHI_SECTION_WAIT_MS).toBe(12000);
    expect(SMHI_MAX_RESPONSE_BYTES).toBe(33554432);
    expect(SMHI_MAX_FILES).toBe(32);
    expect(SMHI_MAX_STATIONS).toBe(10000);
    expect(SMHI_MAX_ROWS).toBe(100000);
    expect(SMHI_MAX_POSITIONS).toBe(100);
    expect(SMHI_FIRST_DAY).toBe('1940-01-01');
    expect(SMHI_MOVED_KM).toBe(0.5);
    expect(SMHI_PRECIP_READY_UTC_HOUR).toBe(8);
    expect(SMHI_BOX).toEqual({ minLat: 55.0, maxLat: 69.2, minLon: 10.5, maxLon: 24.5 });
    expect(SMHI_PARAMETERS).toEqual({ high: 20, low: 19, precip: 5 });
    expect([SMHI_MARK_GOOD, SMHI_MARK_YELLOW, SMHI_MARK_WITHHELD]).toEqual([0, 1, 2]);
    expect(SMHI_HOUR_UNKNOWN).toBe(255);
  });
});

describe('the committed files', () => {
  const expected: Record<string, { count: number; first: [string, number, number, number]; last: [string, number, number, number]; positions: number }> = {
    // [date, value, mark, hour]
    'archive-high-53430.csv': { count: 51, first: ['1941-01-01', -8.0, 0, 18], last: ['1992-12-20', 4.6, 0, 18], positions: 4 },
    'archive-high-97520.csv': { count: 51, first: ['1961-01-01', 4.4, 0, 18], last: ['1985-05-31', 18.0, 0, 18], positions: 1 },
    'archive-high-98230.csv': { count: 51, first: ['1996-10-01', 13.0, 0, 18], last: ['2026-08-31', 21.1, 1, 18], positions: 1 },
    'archive-low-98230.csv': { count: 51, first: ['1996-10-01', 9.5, 0, 18], last: ['2026-08-31', 16.2, 1, 18], positions: 1 },
    // The first 20 rows are from 1836: read, counted, and cut at 1940.
    'archive-precip-97520.csv': { count: 43, first: ['1946-12-25', 0.7, 0, 7], last: ['1997-12-31', 10.3, 0, 6], positions: 2 },
    'archive-precip-98230.csv': { count: 74, first: ['1996-10-01', 0.1, 0, 6], last: ['2026-08-31', 0.0, 0, 6], positions: 1 },
    'recent-high-98230.csv': { count: 130, first: ['2026-08-08', 23.2, 1, 18], last: ['2026-12-15', 1.6, 1, 18], positions: 1 },
    'recent-low-98230.csv': { count: 130, first: ['2026-08-08', 15.0, 1, 18], last: ['2026-12-15', -2.3, 1, 18], positions: 1 },
    'recent-precip-98230.csv': { count: 130, first: ['2026-08-07', 0.0, 0, 6], last: ['2026-12-14', 0.0, 0, 6], positions: 1 }
  };

  it.each(fixtures.map(f => f.name))('%s parses to its exact first and last day', name => {
    const file = load(name);
    const want = expected[name] as (typeof expected)[string];
    const list = days(file);
    expect(file.days.length).toBe(want.count);
    expect(list[0]).toBe(want.first[0]);
    expect(file.values[0]).toBe(want.first[1]);
    expect(file.marks[0]).toBe(want.first[2]);
    expect(file.hours[0]).toBe(want.first[3]);
    const n = file.days.length - 1;
    expect(list[n]).toBe(want.last[0]);
    expect(file.values[n]).toBe(want.last[1]);
    expect(file.marks[n]).toBe(want.last[2]);
    expect(file.hours[n]).toBe(want.last[3]);
    expect(file.positions.length).toBe(want.positions);
  });

  it('takes the date from the representative day, not from either time column', () => {
    // High: the start time is the evening before. Precipitation: the end time is the next morning.
    const high = fixture('archive-high-53430.csv').split('\n').find(l => l.includes(';1941-01-01;')) as string;
    expect(high.startsWith('1940-12-31 18:00:01;1941-01-01 18:00:00;1941-01-01;')).toBe(true);
    expect(days(load('archive-high-53430.csv'))[0]).toBe('1941-01-01');
    const precip = fixture('archive-precip-97520.csv').split('\n').find(l => l.includes(';1946-12-25;')) as string;
    expect(precip.startsWith('1946-12-25 07:00:01;1946-12-26 07:00:00;1946-12-25;')).toBe(true);
    expect(days(load('archive-precip-97520.csv'))[0]).toBe('1946-12-25');
  });

  it('reads the precipitation window hour from the rows: 07 through 1946, 06 after', () => {
    const file = load('archive-precip-97520.csv');
    const picked = selectSmhiDays(file, null, '1946-12-29', '1947-01-02');
    expect(picked.map(d => [d.date, d.hour])).toEqual([
      ['1946-12-29', 7],
      ['1946-12-30', 7],
      ['1946-12-31', 7],
      ['1947-01-01', 6],
      ['1947-01-02', 6]
    ]);
  });

  it('keeps the position table of a moved station whole', () => {
    const file = load('archive-high-53430.csv');
    expect(file.positions.map(p => [p.latitude, p.longitude, p.elevationM])).toEqual([
      [55.7089, 13.2026, 73],
      [55.7089, 13.2026, 50],
      [55.693, 13.229, 25],
      [55.6932, 13.2251, 26.451]
    ]);
  });
});

describe('file shape', () => {
  const rows = [row('2026-08-01', '14.6', 'Y'), row('2026-08-02', '13.8', 'Y'), row('2026-08-03', '-0.3', 'G')];

  function expectSame(a: SmhiFile, b: SmhiFile): void {
    expect(days(a)).toEqual(days(b));
    expect(Array.from(a.values)).toEqual(Array.from(b.values));
    expect(Array.from(a.marks)).toEqual(Array.from(b.marks));
    expect(Array.from(a.hours)).toEqual(Array.from(b.hours));
  }

  const base = parseSmhiFile(build({ rows }), 'high', 98230);

  it('parses the plain build', () => {
    expect(days(base)).toEqual(['2026-08-01', '2026-08-02', '2026-08-03']);
    expect(Array.from(base.values)).toEqual([14.6, 13.8, -0.3]);
    expect(Array.from(base.marks)).toEqual([1, 1, 0]);
    expect(Array.from(base.hours)).toEqual([18, 18, 18]);
  });

  it('reads a preamble with 1 and with 8 positions', () => {
    const eight: Pos[] = Array.from({ length: 8 }, (_, i) => ({
      from: `${1990 + i}-01-01 00:00:00`,
      to: `${1990 + i}-12-31 23:59:59`,
      height: '10.0',
      lat: '59.3417',
      lon: '18.0549'
    }));
    const one = parseSmhiFile(build({ rows, positions: [DEFAULT_POS] }), 'high', 98230);
    const many = parseSmhiFile(build({ rows, positions: eight }), 'high', 98230);
    expect(one.positions.length).toBe(1);
    expect(many.positions.length).toBe(8);
    expectSame(one, base);
    expectSame(many, base);
  });

  it('reads a file with no byte-order mark, with CRLF, and with reordered data columns', () => {
    expectSame(parseSmhiFile(build({ rows, bom: false }), 'high', 98230), base);
    expectSame(parseSmhiFile(build({ rows, eol: '\r\n' }), 'high', 98230), base);
    expectSame(parseSmhiFile(build({ rows, reorder: true }), 'high', 98230), base);
    expectSame(parseSmhiFile(build({ rows, reorder: true, eol: '\r\n', bom: false }), 'high', 98230), base);
  });

  it('keeps note text in the extra columns out of the data', () => {
    const text = build({ rows }).replace('2026-08-01 18:00:01;2026-08-01 18:00:00;2026-08-01;14.6;Y', '2026-08-01 18:00:01;2026-08-01 18:00:00;2026-08-01;14.6;Y;;Kvalitetskoderna:');
    expectSame(parseSmhiFile(text, 'high', 98230), base);
  });

  it('reads an unreadable start time as an unknown hour and keeps the day', () => {
    const file = parseSmhiFile(build({ rows: [row('2026-08-01', '1.0', 'G', 'garbage'), row('2026-08-02', '2.0', 'G', '2026-08-01 25:00:01')] }), 'high', 98230);
    expect(Array.from(file.hours)).toEqual([255, 255]);
    expect(selectSmhiDays(file, null, '2026-08-01', '2026-08-02').map(d => d.hour)).toEqual([null, null]);
  });

  it('keeps rows in day order and the first of a repeated date', () => {
    const file = parseSmhiFile(build({ rows: [row('2026-08-03', '3.0'), row('2026-08-01', '1.0'), row('2026-08-03', '9.0'), row('2026-08-02', '2.0')] }), 'high', 98230);
    expect(days(file)).toEqual(['2026-08-01', '2026-08-02', '2026-08-03']);
    expect(Array.from(file.values)).toEqual([1, 2, 3]);
  });

  it('is valid and empty when every row ends before 1940', () => {
    const file = parseSmhiFile(build({ rows: [row('1939-12-30', '1.0'), row('1939-12-31', '2.0')] }), 'high', 98230);
    expect(file.days.length).toBe(0);
    expect(smhiRecentNeeded(file, '2026-08-01', '2026-12-16')).toBe(true);
    expect(selectSmhiDays(file, null, '2026-08-01', '2026-08-02')).toEqual([]);
  });

  it('keeps the first day of 1940 and cuts the day before', () => {
    const file = parseSmhiFile(build({ rows: [row('1939-12-31', '1.0'), row('1940-01-01', '2.0')] }), 'high', 98230);
    expect(days(file)).toEqual(['1940-01-01']);
  });
});

describe('refusals', () => {
  const good = [row('2026-08-01', '14.6')];
  const text = build({ rows: good });

  function refuses(input: unknown, element: SmhiElement = 'high', station = 98230): void {
    expect(() => parseSmhiFile(input, element, station)).toThrow(SMHI_UNUSABLE_MESSAGE);
  }

  it('parses the control', () => {
    expect(parseSmhiFile(text, 'high', 98230).days.length).toBe(1);
  });

  it('refuses the 404 page, an empty string, null, an object and a number', () => {
    refuses(fixture('not-found.html'));
    refuses('');
    refuses(null);
    refuses({});
    refuses(42);
    refuses(undefined);
  });

  it('refuses a file with no data header', () => {
    refuses(text.replace('Representativt dygn', 'Dygn'));
  });

  it('refuses a data header with no value column of the expected name', () => {
    const lines = text.split('\n');
    const header = lines.findIndex(l => l.includes('Representativt dygn'));
    lines[header] = (lines[header] as string).replace('Lufttemperatur', 'Temperatur');
    refuses(lines.join('\n'));
  });

  it('refuses a data header with no quality column', () => {
    refuses(text.replace('Kvalitet;;', 'Kval;;'));
  });

  it('refuses the wrong description and the wrong unit', () => {
    refuses(text.replace('max, 1 gång per dygn', 'min, 1 gång per dygn'));
    refuses(text.replace('celsius', 'fahrenheit'));
    refuses(build({ rows: good, element: 'precip', unit: 'inch' }), 'precip');
  });

  it('refuses a file read as the wrong element', () => {
    refuses(fixture('recent-low-98230.csv'), 'high');
    refuses(fixture('recent-high-98230.csv'), 'low');
    refuses(fixture('recent-high-98230.csv'), 'precip');
    refuses(fixture('recent-precip-98230.csv'), 'high');
  });

  it("refuses another station's file", () => {
    refuses(fixture('archive-high-53430.csv'), 'high', 98230);
    refuses(build({ rows: good, stationCell: '98231' }), 'high', 98230);
    refuses(build({ rows: good, stationCell: '' }), 'high', 98230);
  });

  it('refuses a station that is not a positive safe integer', () => {
    refuses(text, 'high', 0);
    refuses(text, 'high', 1.5);
    refuses(text, 'high', Number.NaN);
  });

  it('refuses a file with no usable position', () => {
    refuses(build({ rows: good, positions: [] }));
    refuses(build({ rows: good, positions: [{ from: 'x', to: 'y', lat: '1', lon: '2' }] }));
    refuses(build({ rows: good, positions: [{ ...DEFAULT_POS, lat: '91.0' }] }));
    refuses(build({ rows: good, positions: [{ ...DEFAULT_POS, lon: '-180.5' }] }));
    refuses(build({ rows: good, positions: [{ ...DEFAULT_POS, from: '2027-01-01 00:00:00' }] }));
  });

  it('skips a bad position among good ones', () => {
    const file = parseSmhiFile(build({ rows: good, positions: [{ ...DEFAULT_POS, lat: 'x' }, DEFAULT_POS] }), 'high', 98230);
    expect(file.positions.length).toBe(1);
  });

  it('refuses a file with no readable row', () => {
    refuses(build({ rows: [] }));
    refuses(build({ rows: [row('2026-08-01', 'x'), row('2026-08-02', ''), row('2026-02-30', '1.0')] }));
  });

  it('refuses more positions than the cap, and accepts the cap', () => {
    const many = (n: number): Pos[] => Array.from({ length: n }, () => DEFAULT_POS);
    expect(parseSmhiFile(build({ rows: good, positions: many(100) }), 'high', 98230).positions.length).toBe(100);
    refuses(build({ rows: good, positions: many(101) }));
  });

  it('refuses more data rows than the cap, and accepts the cap', () => {
    const many = (n: number): Row[] => Array.from({ length: n }, (_, i) => row(new Date((dn('1940-01-01') + i) * 86_400_000).toISOString().slice(0, 10), '1.0'));
    expect(parseSmhiFile(build({ rows: many(100000) }), 'high', 98230).days.length).toBe(100000);
    refuses(build({ rows: many(100001) }));
  });
});

describe('values', () => {
  function one(element: SmhiElement, value: string, quality = 'G'): SmhiFile {
    return parseSmhiFile(build({ element, rows: [row('2026-08-01', value, quality), row('2026-08-02', '1.0')] }), element, 98230);
  }

  it('reads 0.0 as 0, a mark of G, and keeps the day', () => {
    const file = one('precip', '0.0');
    expect(days(file)).toEqual(['2026-08-01', '2026-08-02']);
    expect(file.values[0]).toBe(0);
    expect(file.marks[0]).toBe(SMHI_MARK_GOOD);
  });

  it('reads -0.0 as positive zero', () => {
    expect(Object.is(one('high', '-0.0').values[0], 0)).toBe(true);
  });

  it('reads a negative temperature', () => {
    expect(one('low', '-0.3').values[0]).toBe(-0.3);
  });

  it('drops a blank value and an x', () => {
    expect(days(one('high', ''))).toEqual(['2026-08-02']);
    expect(days(one('high', 'x'))).toEqual(['2026-08-02']);
    expect(days(one('high', '1,5'))).toEqual(['2026-08-02']);
    expect(days(one('high', 'NaN'))).toEqual(['2026-08-02']);
  });

  it('checks a temperature range of -70 to 50 inclusive', () => {
    expect(days(one('high', '50.0'))).toEqual(['2026-08-01', '2026-08-02']);
    expect(days(one('high', '50.1'))).toEqual(['2026-08-02']);
    expect(days(one('low', '-70.0'))).toEqual(['2026-08-01', '2026-08-02']);
    expect(days(one('low', '-70.1'))).toEqual(['2026-08-02']);
  });

  it('checks a precipitation range of 0 to 500 inclusive', () => {
    expect(days(one('precip', '500.0'))).toEqual(['2026-08-01', '2026-08-02']);
    expect(days(one('precip', '500.1'))).toEqual(['2026-08-02']);
    expect(days(one('precip', '-0.1'))).toEqual(['2026-08-02']);
  });

  it('reads the quality letters: G good, Y yellow, anything else withheld', () => {
    expect(one('high', '1.0', 'G').marks[0]).toBe(SMHI_MARK_GOOD);
    expect(one('high', '1.0', 'Y').marks[0]).toBe(SMHI_MARK_YELLOW);
    expect(one('high', '1.0', 'R').marks[0]).toBe(SMHI_MARK_WITHHELD);
    expect(one('high', '1.0', '').marks[0]).toBe(SMHI_MARK_WITHHELD);
    expect(one('high', '1.0', 'g').marks[0]).toBe(SMHI_MARK_WITHHELD);
  });

  it('keeps a withheld day even with no readable value, so no other file can fill it', () => {
    const file = one('high', '', 'R');
    expect(days(file)).toEqual(['2026-08-01', '2026-08-02']);
    expect(file.marks[0]).toBe(SMHI_MARK_WITHHELD);
  });

  it('drops a date that does not exist or is not written in full', () => {
    const file = parseSmhiFile(
      build({ rows: [row('2026-02-30', '1.0'), row('2026-2-3', '1.0'), row('2026-13-01', '1.0'), row('2026-04-31', '1.0'), row('2026-02-28', '2.0')] }),
      'high',
      98230
    );
    expect(days(file)).toEqual(['2026-02-28']);
  });

  it('reads 29 February of a leap year only', () => {
    const file = parseSmhiFile(build({ rows: [row('2024-02-29', '1.0'), row('2026-02-29', '2.0')] }), 'high', 98230);
    expect(days(file)).toEqual(['2024-02-29']);
  });
});

describe('station list', () => {
  const entry = (over: Record<string, unknown>): Record<string, unknown> => ({
    id: 5,
    name: 'Test',
    owner: 'SMHI',
    latitude: 59,
    longitude: 18,
    from: 0,
    to: 1_000_000,
    ...over
  });
  const parse = (...list: unknown[]): SmhiStation[] => parseSmhiStationList({ station: list });

  it('reads the committed lists and keeps SMHI-owned stations only', () => {
    const high = parseSmhiStationList(fixtureJson('stations-high.json'));
    const precip = parseSmhiStationList(fixtureJson('stations-precip.json'));
    expect(high.length).toBe(73);
    expect(precip.length).toBe(135);
    const ids = high.map(s => s.id);
    expect(ids).toContain(53430);
    expect(ids).toContain(97520);
    // Uppsala Aut (Uppsala universitet) and Uppsala Flygplats (Försvarsmakten) are not SMHI's.
    expect(ids).not.toContain(97510);
    expect(ids).not.toContain(97530);
    expect(precip.map(s => s.id)).not.toContain(97510);
    const lund = high.find(s => s.id === 53430) as SmhiStation;
    expect(lund).toEqual({ id: 53430, name: 'Lund', latitude: 55.6932, longitude: 13.2251, fromMs: -2792880000000, toMs: 1797386400000 });
  });

  it('skips a mixed list of bad members and keeps the good ones', () => {
    const out = parse(
      null,
      'text',
      7,
      [],
      entry({ id: 1 }),
      entry({ id: 2, owner: 'smhi' }),
      entry({ id: 3, owner: 'SMHI ' }),
      entry({ id: 4, owner: 'Uppsala universitet' }),
      entry({ id: 0 }),
      entry({ id: -6 }),
      entry({ id: 1.5 }),
      entry({ id: '8' }),
      entry({ id: 2 ** 60 }),
      entry({ id: 9, latitude: 91 }),
      entry({ id: 10, latitude: 'x' }),
      entry({ id: 11, longitude: 181 }),
      entry({ id: 12, longitude: null }),
      entry({ id: 13, from: '0' }),
      entry({ id: 14, to: null }),
      entry({ id: 15, from: 10, to: 5 }),
      entry({ id: 16, from: Number.POSITIVE_INFINITY })
    );
    expect(out.map(s => s.id)).toEqual([1]);
  });

  it('keeps an entry with no name, a negative time and a zero coordinate', () => {
    const out = parse(entry({ id: 1, name: undefined, from: -4102444800000, latitude: 0, longitude: 0 }), entry({ id: 2, name: 5 }));
    expect(out.map(s => [s.id, s.name, s.fromMs, s.latitude, s.longitude])).toEqual([
      [1, '', -4102444800000, 0, 0],
      [2, '', 0, 59, 18]
    ]);
  });

  it('keeps the first of a repeated number', () => {
    const out = parse(entry({ id: 1, name: 'first' }), entry({ id: 1, name: 'second' }));
    expect(out.map(s => s.name)).toEqual(['first']);
  });

  it('refuses a list with no usable entry, so a renamed owner is not "no station near"', () => {
    expect(() => parse(entry({ owner: 'SMHI AB' }), entry({ id: 2, owner: 'Trafikverket' }))).toThrow(SMHI_UNUSABLE_MESSAGE);
    expect(() => parse(null, 'x', entry({ id: -1 }))).toThrow(SMHI_UNUSABLE_MESSAGE);
    expect(() => parse()).toThrow(SMHI_UNUSABLE_MESSAGE);
  });

  it('refuses a body that is not the envelope', () => {
    for (const body of [null, undefined, '', 'text', 3, [], {}, { station: null }, { station: {} }, { station: 'x' }]) {
      expect(() => parseSmhiStationList(body)).toThrow(SMHI_UNUSABLE_MESSAGE);
    }
  });

  it('refuses a list over the cap, and accepts one at the cap', () => {
    const list = (n: number): unknown[] => Array.from({ length: n }, (_, i) => entry({ id: i + 1 }));
    expect(parse(...list(10000)).length).toBe(10000);
    expect(() => parse(...list(10001))).toThrow(SMHI_UNUSABLE_MESSAGE);
  });
});

describe('candidates', () => {
  const st = (id: number, latitude: number, longitude: number, fromMs = 0, toMs = at('2030-01-01T00:00:00Z')): SmhiStation => ({
    id,
    name: `S${id}`,
    latitude,
    longitude,
    fromMs,
    toMs
  });
  const ids = (list: ReturnType<typeof chooseSmhiCandidates>): number[] => list.map(c => c.station.id);

  it('orders by distance: a station due east is farther than one due north', () => {
    // Same latitude as the point, different longitude (G269). Literal distances.
    const list = chooseSmhiCandidates([st(1, 59, 15.2), st(2, 59.1, 15)], 59, 15, '2026-06-01', '2026-06-05');
    expect(ids(list)).toEqual([2, 1]);
    expect(list[0]?.distanceKm).toBeCloseTo(11.12, 2);
    expect(list[1]?.distanceKm).toBeCloseTo(11.45, 2);
  });

  it('uses the station longitude, not the point longitude', () => {
    const list = chooseSmhiCandidates([st(1, 59, 15.2)], 59, 15, '2026-06-01', '2026-06-05');
    expect(list[0]?.distanceKm).toBeCloseTo(11.45, 2);
  });

  it('takes a station at 24.99 km and refuses one at 25.11 km', () => {
    expect(ids(chooseSmhiCandidates([st(1, 59.2247, 15)], 59, 15, '2026-06-01', '2026-06-05'))).toEqual([1]);
    expect(ids(chooseSmhiCandidates([st(1, 59.2258, 15)], 59, 15, '2026-06-01', '2026-06-05'))).toEqual([]);
  });

  it('returns at most two, nearest first', () => {
    const list = chooseSmhiCandidates([st(3, 59.15, 15), st(1, 59.05, 15), st(2, 59.1, 15)], 59, 15, '2026-06-01', '2026-06-05');
    expect(ids(list)).toEqual([1, 2]);
  });

  it('breaks a tie by the lower number, whatever the list order', () => {
    expect(ids(chooseSmhiCandidates([st(98230, 59.3417, 18.0549), st(98210, 59.3417, 18.0549)], 59.33, 18.07, '2026-06-01', '2026-06-05'))).toEqual([98210, 98230]);
  });

  it('needs the listed period to overlap the range', () => {
    const june = (iso: string): number => at(iso);
    const list = [
      st(1, 59.01, 15, 0, june('2026-05-31T23:59:59Z')),
      st(2, 59.02, 15, 0, june('2026-06-01T00:00:00Z')),
      st(3, 59.03, 15, june('2026-06-05T23:59:59Z'), june('2030-01-01T00:00:00Z')),
      st(4, 59.04, 15, june('2026-06-06T00:00:00Z'), june('2030-01-01T00:00:00Z'))
    ];
    // 1 ends the day before; 4 starts the day after; 2 ends on the first instant; 3 starts in the last second.
    expect(ids(chooseSmhiCandidates(list, 59, 15, '2026-06-01', '2026-06-05'))).toEqual([2, 3]);
  });

  it('refuses a bad range with no candidate', () => {
    expect(chooseSmhiCandidates([st(1, 59, 15)], 59, 15, '2026-06-05', '2026-06-01')).toEqual([]);
    expect(chooseSmhiCandidates([st(1, 59, 15)], 59, 15, '2026-02-30', '2026-06-01')).toEqual([]);
  });

  describe('on the committed lists', () => {
    const high = parseSmhiStationList(fixtureJson('stations-high.json'));
    const precip = parseSmhiStationList(fixtureJson('stations-precip.json'));

    it('tries the closed Stockholm station before the open one at the same place, in 1998', () => {
      const list = chooseSmhiCandidates(high, 59.33, 18.07, '1998-01-01', '1998-01-31');
      expect(ids(list)).toEqual([98210, 98230]);
      expect(list[0]?.distanceKm).toBeCloseTo(1.56, 2);
    });

    it('offers only the open station for Stockholm in December 2026', () => {
      expect(ids(chooseSmhiCandidates(high, 59.33, 18.07, '2026-12-01', '2026-12-05'))[0]).toBe(98230);
      expect(ids(chooseSmhiCandidates(high, 59.33, 18.07, '2026-12-01', '2026-12-05'))).not.toContain(98210);
    });

    it('lists Uppsala 97520 for 1945 (its file starts in 1961), then Ultuna at 5 km', () => {
      const list = chooseSmhiCandidates(high, 59.8585, 17.6219, '1945-07-01', '1945-07-31');
      expect(ids(list)).toEqual([97520, 97490]);
      expect(list[1]?.distanceKm).toBeCloseTo(5.2, 1);
    });

    it('never offers a station of another owner even when it is nearest', () => {
      // 97510 (Uppsala universitet) stands 1.4 km from this point; 97530 is Försvarsmakten's.
      const list = chooseSmhiCandidates(high, 59.8471, 17.632, '1990-01-01', '1990-01-10');
      expect(ids(list)).toEqual([97490]);
      const precipIds = ids(chooseSmhiCandidates(precip, 59.8471, 17.632, '2026-12-01', '2026-12-05'));
      expect(precipIds[0]).toBe(97520);
      expect(precipIds).not.toContain(97510);
      expect(precipIds).not.toContain(97530);
    });

    it('has no high within 25 km of Uppsala in 2026', () => {
      expect(chooseSmhiCandidates(high, 59.8585, 17.6219, '2026-12-01', '2026-12-05')).toEqual([]);
    });

    it('finds a station across the border for Helsingør and Tornio', () => {
      expect(ids(chooseSmhiCandidates(high, 56.0361, 12.6136, '2026-12-01', '2026-12-05'))).toEqual([62040]);
      expect(ids(chooseSmhiCandidates(high, 65.85, 24.14, '2026-12-01', '2026-12-05'))).toEqual([163960]);
    });

    it('finds none for Oslo and Copenhagen', () => {
      expect(chooseSmhiCandidates(high, 59.91, 10.75, '2026-12-01', '2026-12-05')).toEqual([]);
      expect(chooseSmhiCandidates(precip, 55.68, 12.57, '2026-12-01', '2026-12-05')).toEqual([]);
    });
  });
});

describe('which files', () => {
  it('reads the latest months alone for a range that starts 114 days ago, the archive first at 115', () => {
    expect(smhiFirstPeriod('2026-08-24', '2026-12-16')).toBe('latest-months');
    expect(smhiFirstPeriod('2026-08-23', '2026-12-16')).toBe('corrected-archive');
    expect(smhiFirstPeriod('2026-12-15', '2026-12-16')).toBe('latest-months');
    expect(smhiFirstPeriod('1998-01-01', '2026-12-16')).toBe('corrected-archive');
  });

  it('refuses a bad date', () => {
    expect(() => smhiFirstPeriod('2026-02-30', '2026-12-16')).toThrow('Invalid observed date range');
    expect(() => smhiFirstPeriod('2026-08-23', 'today')).toThrow('Invalid observed date range');
  });

  it('needs the recent file when the archive ends before the range does', () => {
    const archive = load('archive-high-98230.csv');
    expect(smhiRecentNeeded(archive, '2026-08-30', '2026-12-16')).toBe(false);
    expect(smhiRecentNeeded(archive, '2026-08-31', '2026-12-16')).toBe(false);
    expect(smhiRecentNeeded(archive, '2026-09-01', '2026-12-16')).toBe(true);
    expect(smhiRecentNeeded(archive, '2026-12-15', '2026-12-16')).toBe(true);
  });

  it('needs the recent file when there is no archive', () => {
    expect(smhiRecentNeeded(null, '2026-08-30', '2026-12-16')).toBe(true);
  });

  it('never needs the recent file for a range that ended 200 days ago or more', () => {
    expect(smhiRecentNeeded(null, '2026-05-31', '2026-12-16')).toBe(true);
    expect(smhiRecentNeeded(null, '2026-05-30', '2026-12-16')).toBe(false);
    expect(smhiRecentNeeded(null, '1985-06-30', '2026-12-16')).toBe(false);
  });

  it('refuses a bad date for the recent test', () => {
    expect(() => smhiRecentNeeded(null, '2026-08-30', 'x')).toThrow('Invalid observed date range');
    expect(() => smhiRecentNeeded(null, 'x', '2026-12-16')).toThrow('Invalid observed date range');
  });
});

describe('usable days', () => {
  it('ends high and low at yesterday, UTC, at any hour', () => {
    expect(smhiLastUsableDate('high', at('2026-12-16T00:00:00Z'))).toBe('2026-12-15');
    expect(smhiLastUsableDate('low', at('2026-12-16T23:59:59Z'))).toBe('2026-12-15');
    expect(smhiLastUsableDate('high', at('2026-12-15T23:59:59Z'))).toBe('2026-12-14');
  });

  it('ends precipitation at yesterday from 08:00 UTC, and at the day before until then', () => {
    expect(smhiLastUsableDate('precip', at('2026-12-16T07:59:59Z'))).toBe('2026-12-14');
    expect(smhiLastUsableDate('precip', at('2026-12-16T08:00:00Z'))).toBe('2026-12-15');
    expect(smhiLastUsableDate('precip', at('2026-12-16T23:59:59Z'))).toBe('2026-12-15');
    expect(smhiLastUsableDate('precip', at('2026-12-16T00:00:00Z'))).toBe('2026-12-14');
  });

  it('counts a four-day range that ends yesterday as 4 usable days for rain after 08:00, 3 before', () => {
    expect(smhiUsableDates('precip', '2026-12-12', '2026-12-15', at('2026-12-16T07:59:59Z'))).toEqual(['2026-12-12', '2026-12-13', '2026-12-14']);
    expect(smhiUsableDates('precip', '2026-12-12', '2026-12-15', at('2026-12-16T08:00:00Z'))).toEqual(['2026-12-12', '2026-12-13', '2026-12-14', '2026-12-15']);
    expect(smhiUsableDates('high', '2026-12-12', '2026-12-15', at('2026-12-16T07:59:59Z'))).toHaveLength(4);
  });

  it('has no usable day for a range of today only, nor one in the future', () => {
    expect(smhiUsableDates('high', '2026-12-16', '2026-12-16', at('2026-12-16T09:00:00Z'))).toEqual([]);
    expect(smhiUsableDates('precip', '2026-12-16', '2026-12-16', at('2026-12-16T23:00:00Z'))).toEqual([]);
    expect(smhiUsableDates('high', '2026-12-20', '2026-12-25', at('2026-12-16T09:00:00Z'))).toEqual([]);
  });

  it('runs table rows through the earlier of the last day and yesterday, rain included', () => {
    expect(smhiTableDates('2026-12-14', '2026-12-20', at('2026-12-16T07:00:00Z'))).toEqual(['2026-12-14', '2026-12-15']);
    expect(smhiTableDates('2026-12-10', '2026-12-12', at('2026-12-16T07:00:00Z'))).toEqual(['2026-12-10', '2026-12-11', '2026-12-12']);
  });

  it('refuses a clock that is not a number', () => {
    expect(() => smhiLastUsableDate('high', Number.NaN)).toThrow('Invalid observed date range');
  });
});

describe('coverage', () => {
  const dates = (n: number): string[] => Array.from({ length: n }, (_, i) => `2026-12-${String(i + 1).padStart(2, '0')}`);
  const have = (list: string[]): SmhiDay[] => list.map(date => ({ date, value: 1, marked: false, hour: 18, source: 'recent' }));

  it('needs ceil(0.8 x usable) days', () => {
    expect(smhiCoverageNeeded(5)).toBe(4);
    expect(smhiCoverageNeeded(4)).toBe(4);
    expect(smhiCoverageNeeded(10)).toBe(8);
    expect(smhiCoverageNeeded(31)).toBe(25);
    expect(smhiCoverageNeeded(1)).toBe(1);
  });

  it('passes 4 of 5 and fails 3 of 5', () => {
    expect(smhiHasCoverage(have(dates(5).slice(0, 4)), dates(5))).toBe(true);
    expect(smhiHasCoverage(have(dates(5).slice(0, 3)), dates(5))).toBe(false);
  });

  it('fails 3 of 4, because ceil(3.2) is 4', () => {
    expect(smhiHasCoverage(have(dates(4).slice(0, 3)), dates(4))).toBe(false);
    expect(smhiHasCoverage(have(dates(4)), dates(4))).toBe(true);
  });

  it('counts only days on usable dates', () => {
    const usable = dates(4);
    expect(smhiHasCoverage(have(['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-30']), usable)).toBe(false);
  });

  it('is never met with no usable date', () => {
    expect(smhiHasCoverage([], [])).toBe(false);
    expect(smhiHasCoverage(have(['2026-12-01']), [])).toBe(false);
  });

  it('judges a station by its file, not by its listed period', () => {
    // Uppsala 97520 is listed for the high from 1840; its file starts in 1961.
    const file = load('archive-high-97520.csv');
    const picked = selectSmhiDays(file, null, '1945-07-01', '1945-07-31');
    expect(picked).toEqual([]);
    expect(smhiHasCoverage(picked, smhiUsableDates('high', '1945-07-01', '1945-07-31', at('2026-12-16T09:00:00Z')))).toBe(false);
  });
});

describe('selecting days', () => {
  it('reads the Lund range from the archive alone, with every value', () => {
    const file = load('archive-high-53430.csv');
    const picked = selectSmhiDays(file, null, '1992-11-25', '1992-12-20');
    expect(picked).toHaveLength(26);
    expect(picked[0]).toEqual({ date: '1992-11-25', value: 8.5, marked: false, hour: 18, source: 'archive' });
    expect(picked[25]).toEqual({ date: '1992-12-20', value: 4.6, marked: false, hour: 18, source: 'archive' });
    expect(picked.every(d => d.source === 'archive')).toBe(true);
  });

  it('returns days ascending and cuts to the range', () => {
    const file = load('archive-high-53430.csv');
    const picked = selectSmhiDays(file, null, '1992-12-01', '1992-12-03');
    expect(picked.map(d => d.date)).toEqual(['1992-12-01', '1992-12-02', '1992-12-03']);
  });

  it('leaves out a day the file does not have', () => {
    const file = load('archive-precip-98230.csv');
    // The station has nothing from 1997-11-01 on in this fixture.
    const picked = selectSmhiDays(file, null, '1997-10-25', '1997-11-10');
    expect(picked.map(d => d.date)).toEqual(['1997-10-25', '1997-10-26', '1997-10-27', '1997-10-28', '1997-10-29', '1997-10-30', '1997-10-31']);
    expect(smhiHasCoverage(picked, smhiUsableDates('precip', '1997-10-25', '1997-11-10', at('2026-12-16T09:00:00Z')))).toBe(false);
  });

  it('merges August 2026 from both files with one changed value: the archive wins, no day lost or doubled', () => {
    const archive = load('archive-high-98230.csv');
    const recentText = fixture('recent-high-98230.csv');
    const line = (recentText.split('\n').find(l => l.includes(';2026-08-15;')) as string).split(';');
    const edited = recentText.replace(line.join(';'), [line[0], line[1], line[2], '41.0', line[4]].join(';'));
    expect(edited).not.toBe(recentText);
    const recent = parseSmhiFile(edited, 'high', 98230);
    expect(recent.values[recent.days.findIndex(d => d === dn('2026-08-15'))]).toBe(41.0);
    const picked = selectSmhiDays(archive, recent, '2026-08-01', '2026-09-05');
    expect(picked).toHaveLength(36);
    expect(new Set(picked.map(d => d.date)).size).toBe(36);
    const archiveValue = archive.values[archive.days.findIndex(d => d === dn('2026-08-15'))];
    const day15 = picked.find(d => d.date === '2026-08-15') as SmhiDay;
    expect(day15.value).toBe(archiveValue);
    expect(day15.value).not.toBe(41.0);
    expect(day15.source).toBe('archive');
    // August 1-7 only the archive has; September 1-5 only the recent file has.
    expect(picked[0]?.source).toBe('archive');
    expect(picked[30]).toMatchObject({ date: '2026-08-31', source: 'archive' });
    expect(picked[31]).toMatchObject({ date: '2026-09-01', source: 'recent' });
    expect(picked[35]).toMatchObject({ date: '2026-09-05', source: 'recent' });
  });

  it('fills a day from the recent file only when the archive has no row for it', () => {
    const archive = parseSmhiFile(build({ rows: [row('2026-08-01', '10.0'), row('2026-08-02', '11.0')] }), 'high', 98230);
    const recent = parseSmhiFile(build({ rows: [row('2026-08-02', '99.0'), row('2026-08-03', '12.0')] }), 'high', 98230);
    expect(selectSmhiDays(archive, recent, '2026-08-01', '2026-08-03').map(d => [d.date, d.value, d.source])).toEqual([
      ['2026-08-01', 10, 'archive'],
      ['2026-08-02', 11, 'archive'],
      ['2026-08-03', 12, 'recent']
    ]);
  });

  it('counts a withheld archive day as no value, and does not fill it from the recent file', () => {
    const archive = parseSmhiFile(build({ rows: [row('2026-08-01', '10.0'), row('2026-08-02', '11.0', 'R'), row('2026-08-03', '12.0')] }), 'high', 98230);
    const recent = parseSmhiFile(build({ rows: [row('2026-08-02', '30.0', 'Y')] }), 'high', 98230);
    const picked = selectSmhiDays(archive, recent, '2026-08-01', '2026-08-03');
    expect(picked.map(d => d.date)).toEqual(['2026-08-01', '2026-08-03']);
    expect(smhiHasCoverage(picked, ['2026-08-01', '2026-08-02', '2026-08-03'])).toBe(false);
  });

  it('marks a yellow day and not a good one', () => {
    const picked = selectSmhiDays(load('archive-high-98230.csv'), null, '2026-08-30', '2026-08-31');
    expect(picked.map(d => d.marked)).toEqual([true, true]);
    expect(selectSmhiDays(load('archive-high-53430.csv'), null, '1992-12-01', '1992-12-01')[0]?.marked).toBe(false);
  });

  it('reads one file alone when the other is null', () => {
    const recent = load('recent-low-98230.csv');
    expect(selectSmhiDays(null, recent, '2026-12-10', '2026-12-12')).toHaveLength(3);
    expect(selectSmhiDays(null, null, '2026-12-10', '2026-12-12')).toEqual([]);
  });

  it('refuses a bad range', () => {
    expect(() => selectSmhiDays(null, null, '2026-02-30', '2026-03-01')).toThrow('Invalid observed date range');
  });
});

describe('place', () => {
  const lund = { lat: 55.6932, lon: 13.2251 };
  const high = load('archive-high-53430.csv');
  const where = (start: string, end: string) => {
    const picked = selectSmhiDays(high, null, start, end);
    return smhiPlace(picked, high, null, lund.lat, lund.lon);
  };

  it('stands Lund on 1992-12-20 at the 1992 place, not at the one in the list', () => {
    const result = where('1992-12-20', '1992-12-20');
    expect(result?.place).toMatchObject({ latitude: 55.693, longitude: 13.229, elevationM: 25 });
    expect(result?.place.distanceKm).toBeCloseTo(0.25, 2);
    expect(result?.moved).toBe(false);
  });

  it('stands Lund on 1992-11-25 at the older place', () => {
    const result = where('1992-11-25', '1992-11-25');
    expect(result?.place).toMatchObject({ latitude: 55.7089, longitude: 13.2026, elevationM: 50 });
    expect(result?.place.distanceKm).toBeCloseTo(2.24, 2);
    expect(result?.moved).toBe(false);
  });

  it('says moved for a range over both, and measures the last place', () => {
    const result = where('1992-11-25', '1992-12-20');
    expect(result?.moved).toBe(true);
    expect(result?.place).toMatchObject({ latitude: 55.693, longitude: 13.229 });
    expect(result?.place.distanceKm).toBeCloseTo(0.25, 2);
  });

  it('takes the later period where two cover a day', () => {
    // 1992-12-01 to 12-06 sit in both the second and third periods.
    expect(where('1992-12-03', '1992-12-03')?.place).toMatchObject({ latitude: 55.693, longitude: 13.229 });
    expect(where('1992-11-30', '1992-11-30')?.place).toMatchObject({ latitude: 55.7089, longitude: 13.2026 });
  });

  it('takes the later of two overlapping periods at Uppsala on 1997-12-10', () => {
    const file = load('archive-precip-97520.csv');
    const picked = selectSmhiDays(file, null, '1997-12-10', '1997-12-10');
    const result = smhiPlace(picked, file, null, 59.8585, 17.6219);
    expect(result?.place).toMatchObject({ latitude: 59.8471, longitude: 17.632, elevationM: 23.453 });
    expect(result?.place.distanceKm).toBeCloseTo(1.39, 2);
    expect(result?.moved).toBe(false);
  });

  it('does not call a 45 metre correction a move', () => {
    const positions: Pos[] = [
      { from: '1990-01-01 00:00:00', to: '1995-09-30 23:59:59', height: '10.0', lat: '57.7156', lon: '11.9924' },
      { from: '1995-10-01 00:00:00', to: '2026-12-14 08:20:22', height: '10.0', lat: '57.7160', lon: '11.9924' }
    ];
    const file = parseSmhiFile(build({ rows: [row('1995-09-20', '1.0'), row('1995-10-10', '2.0')], positions }), 'high', 98230);
    const picked = selectSmhiDays(file, null, '1995-09-20', '1995-10-10');
    expect(picked).toHaveLength(2);
    const result = smhiPlace(picked, file, null, 57.7156, 11.9924);
    expect(result?.moved).toBe(false);
    expect(result?.place.latitude).toBe(57.716);
  });

  it('refuses a last day in a gap with no period', () => {
    const positions: Pos[] = [
      { from: '1990-01-01 00:00:00', to: '1995-12-31 23:59:59', lat: '57.7156', lon: '11.9924' },
      { from: '1996-03-01 00:00:00', to: '2026-12-14 08:20:22', lat: '57.7156', lon: '11.9924' }
    ];
    const file = parseSmhiFile(build({ rows: [row('1995-12-20', '1.0'), row('1996-01-15', '2.0')], positions }), 'high', 98230);
    const picked = selectSmhiDays(file, null, '1995-12-20', '1996-01-15');
    expect(picked).toHaveLength(2);
    expect(smhiPlace(picked, file, null, 57.7156, 11.9924)).toBeNull();
    // The same gap day earlier in the range does not stop the place.
    const early = selectSmhiDays(file, null, '1995-12-20', '1995-12-20');
    expect(smhiPlace(early, file, null, 57.7156, 11.9924)).not.toBeNull();
  });

  it('leaves a gap day out of the move test', () => {
    const positions: Pos[] = [
      { from: '1990-01-01 00:00:00', to: '1995-12-31 23:59:59', lat: '57.7156', lon: '11.9924' },
      { from: '1996-03-01 00:00:00', to: '2026-12-14 08:20:22', lat: '57.9000', lon: '11.9924' }
    ];
    const file = parseSmhiFile(build({ rows: [row('1995-12-20', '1.0'), row('1996-01-15', '2.0'), row('1996-03-10', '3.0')], positions }), 'high', 98230);
    const picked = selectSmhiDays(file, null, '1995-12-20', '1996-03-10');
    const result = smhiPlace(picked, file, null, 57.9, 11.9924);
    expect(picked).toHaveLength(3);
    expect(result?.moved).toBe(true);
  });

  it('refuses a place more than 25 km away', () => {
    const file = parseSmhiFile(build({ rows: [row('2026-08-01', '1.0')], positions: [{ ...DEFAULT_POS, lat: '59.2338', lon: '15' }] }), 'high', 98230);
    const picked = selectSmhiDays(file, null, '2026-08-01', '2026-08-01');
    expect(smhiPlace(picked, file, null, 59, 15)).toBeNull();
    const near = parseSmhiFile(build({ rows: [row('2026-08-01', '1.0')], positions: [{ ...DEFAULT_POS, lat: '59.2247', lon: '15' }] }), 'high', 98230);
    expect(smhiPlace(selectSmhiDays(near, null, '2026-08-01', '2026-08-01'), near, null, 59, 15)).not.toBeNull();
  });

  it('measures a day from the recent file against the recent file position', () => {
    const archive = parseSmhiFile(build({ rows: [row('2026-08-01', '1.0')], positions: [{ ...DEFAULT_POS, lat: '59.0', lon: '15' }] }), 'high', 98230);
    const recent = parseSmhiFile(build({ rows: [row('2026-08-02', '2.0')], positions: [{ ...DEFAULT_POS, lat: '59.1', lon: '15' }] }), 'high', 98230);
    const picked = selectSmhiDays(archive, recent, '2026-08-01', '2026-08-02');
    const result = smhiPlace(picked, archive, recent, 59.1, 15);
    expect(result?.place.latitude).toBe(59.1);
    expect(result?.place.distanceKm).toBe(0);
    expect(result?.moved).toBe(true);
  });

  it('leaves out an elevation that cannot be read', () => {
    const file = parseSmhiFile(build({ rows: [row('2026-08-01', '1.0')], positions: [{ ...DEFAULT_POS, height: 'x' }] }), 'high', 98230);
    const result = smhiPlace(selectSmhiDays(file, null, '2026-08-01', '2026-08-01'), file, null, 59.3417, 18.0549);
    expect(result).not.toBeNull();
    expect('elevationM' in (result as { place: object }).place).toBe(false);
    const wild = parseSmhiFile(build({ rows: [row('2026-08-01', '1.0')], positions: [{ ...DEFAULT_POS, height: '9000.0' }] }), 'high', 98230);
    expect(smhiPlace(selectSmhiDays(wild, null, '2026-08-01', '2026-08-01'), wild, null, 59.3417, 18.0549)?.place.elevationM).toBeUndefined();
  });

  it('has no place without a day', () => {
    expect(smhiPlace([], high, null, lund.lat, lund.lon)).toBeNull();
  });
});

describe('the box', () => {
  it('holds Stockholm, Kiruna, Copenhagen and Helsingør', () => {
    expect(isInSmhiBox(59.33, 18.07)).toBe(true);
    expect(isInSmhiBox(67.86, 20.23)).toBe(true);
    expect(isInSmhiBox(55.68, 12.57)).toBe(true);
    expect(isInSmhiBox(56.0361, 12.6136)).toBe(true);
  });

  it('refuses Berlin, Denver and a point north of the box', () => {
    expect(isInSmhiBox(52.52, 13.4)).toBe(false);
    expect(isInSmhiBox(39.74, -104.99)).toBe(false);
    expect(isInSmhiBox(69.65, 18.96)).toBe(false);
  });

  it('includes each edge and refuses a point just past it', () => {
    expect(isInSmhiBox(55.0, 15)).toBe(true);
    expect(isInSmhiBox(54.99, 15)).toBe(false);
    expect(isInSmhiBox(69.2, 20)).toBe(true);
    expect(isInSmhiBox(69.21, 20)).toBe(false);
    expect(isInSmhiBox(60, 10.5)).toBe(true);
    expect(isInSmhiBox(60, 10.49)).toBe(false);
    expect(isInSmhiBox(60, 24.5)).toBe(true);
    expect(isInSmhiBox(60, 24.51)).toBe(false);
  });

  it('refuses a coordinate that is not finite', () => {
    expect(isInSmhiBox(Number.NaN, 15)).toBe(false);
    expect(isInSmhiBox(60, Number.POSITIVE_INFINITY)).toBe(false);
  });
});
