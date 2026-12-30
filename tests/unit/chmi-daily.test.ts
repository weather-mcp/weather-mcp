/**
 * CHMI's daily station values (`src/utils/chmiDaily.ts`): the parsers of the places, pages and value files, the choice of
 * stations and files, and the text. Bodies are the recordings of 2026-12-28 and 29 or say that they are made.
 */

import { describe, expect, it } from 'vitest';
import { METRIC_PREFERENCES as METRIC } from '../../src/config/units.js';
import {
  CHMI_DAILY_MAX_CSV_ROWS,
  CHMI_DAILY_MAX_FILES,
  CHMI_DAILY_MAX_TRIES,
  CHMI_DAILY_OWN_PRECIP_MONTHS,
  chmiCsvParser,
  chmiFirstPlanSize,
  chmiMonthFolder,
  chmiMonthParser,
  chmiMonths,
  chmiProduct,
  formatChmiHistory,
  isChmiMonthOpen,
  limitChmiCandidates,
  listChmiStations,
  needsChmiCsv,
  needsChmiMonthPage,
  parseChmiMonthPage,
  parseChmiPlaces,
  parseChmiPrecipitationPage,
  parseChmiTemperaturePage,
  type ChmiDailyFile,
  type ChmiDailyStation,
  type ChmiElement,
  type ChmiStationFiles
} from '../../src/utils/chmiDaily.js';
import { expectedDates } from '../../src/utils/acisObserved.js';
import { dayText, isoDayNumber } from '../../src/utils/stationHistoryTable.js';
import {
  CHEB,
  CSV_HEADER,
  KARLOVY_VARY,
  KLEMENTINUM,
  KOBYLI,
  LIBUS,
  PETROVICE,
  RADEJOV,
  chmiPlaces,
  csvOf,
  libusCsv,
  libusMonth,
  monthOf,
  monthPage,
  placeRow,
  precipitationPage,
  tableOf,
  temperaturePage,
  type DayCell,
  type PlaceRow
} from '../helpers/chmiDailyFixture.js';

const NOW = Date.parse('2026-12-28T23:24:00Z');

const places = parseChmiPlaces(chmiPlaces());
const placesOf = (id: string) => places.stations.get(id) ?? [];
const listed = (latitude: number, longitude: number, from: string, to: string, extra: readonly PlaceRow[] = []) =>
  listChmiStations(parseChmiPlaces(chmiPlaces(5_200, extra)), latitude, longitude, from, to);
const stationOf = (id: string, latitude: number, longitude: number, from: string, to: string): ChmiDailyStation => {
  const found = listed(latitude, longitude, from, to).find(({ station }) => station.stationId === id);
  if (found === undefined) throw new Error('not listed');
  return found.station;
};
/** The days of a file's element as `[date, value]`, `null` for none. */
const valuesOf = (file: ChmiDailyFile, element: ChmiElement): Array<[string, number | null]> => {
  const series = file.series[element];
  return series === undefined ? [] : Array.from(series.days, (day, i) => [dayText(day), Number.isNaN(series.values[i]) ? null : series.values[i]!]);
};

describe('the table of places', () => {
  it('reads longitude and latitude by name, and the days of a place', () => {
    expect(placesOf(LIBUS).at(-1)).toEqual({
      firstDay: isoDayNumber('2018-05-17'), lastDay: isoDayNumber('3999-12-31'),
      latitude: 50.007778, longitude: 14.446944, elevationM: 302.04, name: 'Praha, Libuš'
    });
    expect(places.readable).toBe(5_200);
  });

  it('a row with no height, or 0, counts as readable and gives no place', () => {
    expect(placesOf('0-203-0-10601159001')).toEqual([]);
    const zero = parseChmiPlaces(chmiPlaces(2_800, [placeRow('0-203-0-80001', 50, 14, 0)]));
    expect(zero.readable).toBe(2_800);
    expect(zero.stations.has('0-203-0-80001')).toBe(false);
  });

  it('is refused under 2,800 readable rows, over 20,000 rows, or without a column', () => {
    expect(parseChmiPlaces(chmiPlaces(2_800)).readable).toBe(2_800);
    const refused = 'Czech daily station places returned an unusable response';
    expect(() => parseChmiPlaces(chmiPlaces(2_799))).toThrow(refused);
    expect(() => parseChmiPlaces(chmiPlaces(2_800, [['x', '', '', '', '', 14, 50, 1]]))).toThrow(refused);
    expect(parseChmiPlaces(chmiPlaces(20_000)).readable).toBe(20_000);
    expect(() => parseChmiPlaces(chmiPlaces(20_001))).toThrow(refused);
    const renamed = chmiPlaces();
    renamed.data.data.header = renamed.data.data.header.replace('GEOGR1', 'LON');
    expect(() => parseChmiPlaces(renamed)).toThrow(refused);
    expect(() => parseChmiPlaces('')).toThrow(refused);
  });
});

describe('the folder pages', () => {
  it('a temperature station has a file of highs and one of lows, by the whole name', () => {
    const page = parseChmiTemperaturePage(temperaturePage());
    expect(page.size).toBe(520);
    expect([LIBUS, KLEMENTINUM, PETROVICE, RADEJOV].map((id) => page.has(id))).toEqual([true, true, false, false]);
    const highOnly = temperaturePage().replace(`<a href="dly-${LIBUS}-TMI.csv">`, `<a href="dly-${LIBUS}-TMIx.csv">`);
    expect(highOnly).toContain(`dly-${LIBUS}-TMInoc.csv`);
    expect(parseChmiTemperaturePage(highOnly).has(LIBUS)).toBe(false);
  });

  it('a precipitation station has a file of amounts', () => {
    const page = parseChmiPrecipitationPage(precipitationPage());
    expect(page.size).toBe(1_440);
    expect(page.has(PETROVICE)).toBe(true);
  });

  it('the month page gives stations with months, and can be empty', () => {
    const page = parseChmiMonthPage(monthPage([`${LIBUS}-202611`]));
    expect([...page].filter((name) => name.startsWith(LIBUS))).toEqual([`${LIBUS}-202612`, `${LIBUS}-202611`]);
    expect(parseChmiMonthPage('<pre></pre>').size).toBe(0);
  });

  it('refuses a page with too few names or without its end', () => {
    expect(parseChmiTemperaturePage(temperaturePage(300)).size).toBe(300);
    expect(() => parseChmiTemperaturePage(temperaturePage(299))).toThrow('Czech daily temperature file list returned an unusable response');
    expect(parseChmiPrecipitationPage(precipitationPage(765)).size).toBe(765);
    expect(() => parseChmiPrecipitationPage(precipitationPage(764))).toThrow('Czech daily precipitation file list returned an unusable response');
    const cut = (page: string): string => page.slice(0, page.indexOf('</pre>'));
    expect(() => parseChmiTemperaturePage(cut(temperaturePage()))).toThrow('unusable');
    expect(() => parseChmiPrecipitationPage(cut(precipitationPage()))).toThrow('unusable');
    expect(() => parseChmiMonthPage(cut(monthPage()))).toThrow('Czech daily month file list returned an unusable response');
    expect(() => parseChmiMonthPage({})).toThrow('unusable');
  });
});

describe('the CSV files', () => {
  it('reads the recorded files: 8 cells, stamps without seconds, quality as a text', () => {
    const low = chmiCsvParser(LIBUS, 'TMI')(libusCsv('TMI'));
    expect(valuesOf(low, 'TMI').slice(3, 13).map(([, value]) => value)).toEqual([14.8, 12.5, 14.4, 15.4, 15.3, 13, 14.5, 10.8, 8.5, 8.6]);
    expect(valuesOf(low, 'TMI')[0]).toEqual(['1971-01-01', -14.7]);
    expect(dayText(low.lastDay ?? 0)).toBe('2025-12-31');
    const rain = chmiCsvParser(LIBUS, 'SRA')(libusCsv('SRA')).series.SRA;
    expect([rain?.trace[2], rain?.trace[1]]).toEqual([1, 0]);
    expect(chmiCsvParser(LIBUS, 'TMA')(libusCsv('TMA')).series.TMA?.estimated[9]).toBe(1);
  });

  it('reads it without the comma at the end too, and with CRLF', () => {
    const plain = libusCsv('TMA').replaceAll(',\n', '\n');
    expect(plain).not.toBe(libusCsv('TMA'));
    const expected = chmiCsvParser(LIBUS, 'TMA')(libusCsv('TMA'));
    expect(chmiCsvParser(LIBUS, 'TMA')(plain)).toEqual(expected);
    expect(chmiCsvParser(LIBUS, 'TMA')(libusCsv('TMA').replaceAll('\n', '\r\n'))).toEqual(expected);
  });

  it('reads columns by name in another order', () => {
    const body = `QUALITY,DT,VALUE,STATION,FLAG,TIMEFUNC,ELEMENT,\n0.0,2025-06-01T20:00Z,25.7,${LIBUS},,20:00,TMA,\n`;
    expect(valuesOf(chmiCsvParser(LIBUS, 'TMA')(body), 'TMA')).toEqual([['2025-06-01', 25.7]]);
  });

  it.each<[string, string]>([
    ['another clock time in both cells', `${LIBUS},TMA,06:00,2025-06-02T06:00Z,9,,0.0,`],
    ['another clock time in the column', `${LIBUS},TMA,06:00,2025-06-02T20:00Z,9,,0.0,`],
    ['another clock time in the stamp', `${LIBUS},TMA,20:00,2025-06-02T06:00Z,9,,0.0,`],
    ['another station', `${CHEB},TMA,20:00,2025-06-02T20:00Z,9,,0.0,`],
    ['another element', `${LIBUS},TMI,20:00,2025-06-02T20:00Z,9,,0.0,`],
    ['a date that does not exist', `${LIBUS},TMA,20:00,2025-06-31T20:00Z,9,,0.0,`],
    ['a row that is cut', `${LIBUS},TMA,20:00,2025-06`]
  ])('leaves out a row with %s', (_name, row) => {
    const body = `${csvOf(LIBUS, 'TMA', [['2025-06-01', 25.7]])}${row}\n`;
    expect(valuesOf(chmiCsvParser(LIBUS, 'TMA')(body), 'TMA')).toEqual([['2025-06-01', 25.7]]);
  });

  it.each<[string, unknown]>([
    ['no needed column', csvOf(LIBUS, 'TMA', [['2025-06-01', 1]]).replace('VALUE', 'VAL')],
    ['a needed column twice', csvOf(LIBUS, 'TMA', [['2025-06-01', 1]]).replace('FLAG,', 'VALUE,FLAG,')],
    ['no row of the station', csvOf(CHEB, 'TMA', [['2025-06-01', 1]])],
    ['no row of the element', csvOf(LIBUS, 'TMI', [['2025-06-01', 1]])],
    ['the header alone', `${CSV_HEADER}\n`],
    ['a web page', '<html></html>'],
    ['an empty body', ''],
    ['no text', { data: 1 }]
  ])('is refused with %s', (_name, body) => {
    expect(() => chmiCsvParser(LIBUS, 'TMA')(body)).toThrow('Czech daily history file returned an unusable response');
  });

  it('reads the oldest station from 1940 on, and up to 120,000 rows', () => {
    const file = (rows: number): string => {
      const start = isoDayNumber('1775-01-01') ?? 0;
      return csvOf(KLEMENTINUM, 'TMA', Array.from({ length: rows }, (_, i): DayCell => [dayText(start + i), 5]));
    };
    const oldest = chmiCsvParser(KLEMENTINUM, 'TMA')(file(91_700));
    expect(valuesOf(oldest, 'TMA')[0]).toEqual(['1940-01-01', 5]);
    expect(dayText(oldest.lastDay ?? 0)).toBe('2026-01-24');
    expect(CHMI_DAILY_MAX_CSV_ROWS).toBe(120_000);
    expect(chmiCsvParser(KLEMENTINUM, 'TMA')(file(120_000)).series.TMA?.days.length).toBeGreaterThan(50_000);
    expect(() => chmiCsvParser(KLEMENTINUM, 'TMA')(file(120_001))).toThrow('unusable');
  }, 20_000);
});

describe('values, flags and quality', () => {
  const day = (value: number | string, flag = '', quality = 0): Array<number | null | boolean> => {
    const file = chmiMonthParser(LIBUS, '202612')(monthOf(LIBUS, { SRA: [['2026-12-01', value, flag, quality]] }));
    const series = file.series.SRA;
    return [valuesOf(file, 'SRA')[0]?.[1] ?? null, series?.trace[0] === 1, series?.estimated[0] === 1];
  };

  it.each<[string, Array<number | null | boolean>, Array<number | null | boolean>]>([
    ['0 is good', day(2.5), [2.5, false, false]],
    ['5 is not known and counts', day(2.5, '', 5), [2.5, false, false]],
    ['3 is estimated', day(2.5, '', 3), [2.5, false, true]],
    ['T with 0 is a trace', day(0, 'T'), [0, true, false]],
    ['T with 0, estimated', day(0, 'T', 3), [0, true, true]],
    ['T with an amount is that amount', day(0.4, 'T'), [0.4, false, false]],
    ['another flag says nothing', day(0, 'X'), [0, false, false]],
    ['500 mm', day(500), [500, false, false]]
  ])('%s', (_name, found, expected) => {
    expect(found).toEqual(expected);
  });

  it.each<[string, number | string, number]>([
    ['quality 1', 2.5, 1], ['quality 2', 2.5, 2], ['quality 4', 2.5, 4], ['quality 6', 2.5, 6], ['no quality', 2.5, NaN],
    ['a value as a text', '2.5', 0], ['no value', '', 0], ['500.1 mm', 500.1, 0], ['a negative amount', -0.1, 0]
  ])('%s is no value', (_name, value, quality) => {
    expect(day(value, '', quality)[0]).toBeNull();
  });

  it('two different rows of a day are no value, also when a third agrees with the first', () => {
    const of = (...cells: DayCell[]) => valuesOf(chmiMonthParser(LIBUS, '202612')(monthOf(LIBUS, { TMA: cells })), 'TMA');
    expect(of(['2026-12-01', 1], ['2026-12-01', 1])).toEqual([['2026-12-01', 1]]);
    expect(of(['2026-12-01', 1], ['2026-12-01', 2], ['2026-12-01', 1])).toEqual([['2026-12-01', null]]);
    expect(of(['2026-12-01', 1], ['2026-12-01', 1, '', 3])).toEqual([['2026-12-01', null]]);
  });
});

describe('a flag that is no text', () => {
  const GOOD = [LIBUS, 'SRA', '06:00', '2026-12-01T06:00:00Z', 0, 'T', 0];
  const other = (flag: unknown, date = '2026-12-01'): unknown[] => [LIBUS, 'SRA', '06:00', `${date}T06:00:00Z`, 0, flag, 0];
  const highRow = [LIBUS, 'TMA', '20:00', '2026-12-01T20:00:00Z', 7, null, 0];
  const read = (...rows: unknown[][]): ChmiDailyFile => chmiMonthParser(LIBUS, '202612')(tableOf(rows));

  it.each<[string, unknown]>([
    ['a list with the letter', ['T']], ['a number', 5], ['false', false], ['an object without a text form', { toString: null, valueOf: null }]
  ])('%s drops its row alone', (_name, flag) => {
    const good = read(GOOD, highRow);
    expect(good.series.SRA?.trace[0]).toBe(1);
    expect(valuesOf(good, 'TMA')).toEqual([['2026-12-01', 7]]);
    expect(read(other(flag), GOOD, highRow)).toEqual(good);
    expect(read(GOOD, other(flag), highRow)).toEqual(good);
    expect(read(other(flag), highRow)).toEqual(read(highRow));
    // Nor does it move the end of the file.
    expect(read(GOOD, highRow, other(flag, '2026-12-02'))).toEqual(good);
  });

  it('no flag at all is a good row', () => {
    expect([null, undefined].map((flag) => valuesOf(read(other(flag)), 'SRA'))).toEqual(Array(2).fill([['2026-12-01', 0]]));
  });
});

describe('the month files', () => {
  it('a row of another month is dropped, and a file with none of its own month is refused', () => {
    const november = monthOf(LIBUS, { SRA: [['2026-10-31', 9], ['2026-11-30', 1], ['2026-12-01', 100], ['2025-11-30', 9]] });
    const file = chmiMonthParser(LIBUS, '202611')(november);
    expect(valuesOf(file, 'SRA')).toEqual([['2026-11-30', 1]]);
    expect(dayText(file.lastDay ?? 0)).toBe('2026-11-30');
    expect(() => chmiMonthParser(LIBUS, '202609')(november)).toThrow('Czech daily month file returned an unusable response');
  });

  it('reads the recorded one: TMInoc is never read as the low', () => {
    const file = chmiMonthParser(LIBUS, '202612')(libusMonth());
    expect(Object.keys(file.series)).toEqual(['TMA', 'TMI', 'SRA']);
    expect(valuesOf(file, 'TMI').slice(14).map(([, value]) => value)).toEqual([4.3, 2.6, 0.6, 0.1, 0.2, -0.5, 1, 0.6, 2, 3.6, 4.3, 5.4]);
    expect(dayText(file.lastDay ?? 0)).toBe('2026-12-26');
    const noLow = chmiMonthParser(LIBUS, '202612')(monthOf(LIBUS, { TMInoc: [['2026-12-01', 1]], TMA: [['2026-12-01', 1]] }));
    expect(Object.keys(noLow.series)).toEqual(['TMA']);
  });

  it('a station that measures none of the three gives no days, and one that is not in the file is refused', () => {
    expect(chmiMonthParser(LIBUS, '202612')(tableOf([[LIBUS, 'P', '06:00', '2026-12-01T06:00:00Z', 990, '', 0]]))).toEqual({ series: {} });
    const refused = 'Czech daily month file returned an unusable response';
    expect(() => chmiMonthParser(CHEB, '202612')(libusMonth())).toThrow(refused);
    expect(() => chmiMonthParser(LIBUS, '202612')(tableOf([]))).toThrow(refused);
    expect(() => chmiMonthParser(LIBUS, '202612')('')).toThrow(refused);
    const rows = (count: number): unknown => tableOf(Array.from({ length: count }, () => [LIBUS, 'P', '', '2026-12-01T06:00:00Z', 1, '', 0]));
    expect(chmiMonthParser(LIBUS, '202612')(rows(10_000))).toEqual({ series: {} });
    expect(() => chmiMonthParser(LIBUS, '202612')(rows(10_001))).toThrow(refused);
  });
});

describe('the stations', () => {
  it('Cheb in 1995 has its place and height of that year', () => {
    const at = (from: string, to: string) => listed(50.0739, 12.36, from, to)[0];
    expect(at('1995-01-01', '1995-01-10')).toMatchObject({ station: { stationId: CHEB, latitude: 50.0739, longitude: 12.3889, elevationM: 471 } });
    expect(at('1995-01-01', '1995-01-10')?.distanceKm).toBeCloseTo(2.06, 1);
    expect(at('2005-01-01', '2005-01-10')).toMatchObject({ station: { latitude: 50.068333, elevationM: 483 } });
    // No place between 1938 and 1943, and the last one of a range that goes past its end.
    expect(at('1940-01-01', '1940-02-01')).toBeUndefined();
    expect(at('1945-01-20', '1945-03-01')).toMatchObject({ station: { stationId: CHEB, elevationM: 471 } });
  });

  it('two places at once: Petrovice has twice the same and is used, Radějov never', () => {
    expect(listed(50.76, 13.93, '2026-12-01', '2026-12-10').map(({ station }) => station.stationId)).toContain(PETROVICE);
    expect(listed(48.86, 17.34, '2026-12-01', '2026-12-10').map(({ station }) => station.stationId)).not.toContain(RADEJOV);
    expect(listed(48.86, 17.34, '2026-08-01', '2026-08-10').map(({ station }) => station.stationId)).toContain(RADEJOV);
  });

  it('25 km from west to east, by literal degrees', () => {
    // One degree of longitude is 71.47 km at 50 degrees north.
    const east = (longitude: number) => listed(50, 14, '2026-12-01', '2026-12-10', [placeRow('0-203-0-80001', 50, longitude)])
      .filter(({ station }) => station.stationId === '0-203-0-80001');
    expect(east(14.3494)[0]?.distanceKm).toBeCloseTo(24.97, 1);
    expect(east(14.3512)).toEqual([]);
  });

  it('takes the first two after the page and the height, 200 m included', () => {
    const point = [50, 14, '2026-12-01', '2026-12-10'] as const;
    const extra = ['0-203-0-80001', '0-203-0-80002', '0-203-0-80003', '0-203-0-80004', '0-203-0-80005'].map((id, i) =>
      placeRow(id, 50, 14 + 0.01 * i, i === 1 ? 501 : i === 2 ? 500 : 300));
    const found = listed(...point, extra);
    const page = new Set(['0-203-0-80002', '0-203-0-80003', '0-203-0-80004', '0-203-0-80005']);
    expect(CHMI_DAILY_MAX_TRIES).toBe(2);
    expect(limitChmiCandidates(found, page, 300).map(({ station }) => station.stationId)).toEqual(['0-203-0-80003', '0-203-0-80004']);
  });
});

describe('which files', () => {
  const at = (now: string, startDate: string, lastDate: string) => ({ startDate, lastDate, nowMs: Date.parse(now) });
  const open = placesOf(LIBUS);
  const day = (date: string): number => isoDayNumber(date) ?? NaN;

  it('needs the CSV files for a range that begins before this year', () => {
    expect(needsChmiCsv(at('2026-12-28T12:00:00Z', '2025-12-31', '2026-01-02'))).toBe(true);
    expect(needsChmiCsv(at('2026-12-28T12:00:00Z', '2026-01-01', '2026-01-02'))).toBe(false);
    expect(needsChmiCsv(at('2027-01-01T00:00:00Z', '2026-12-31', '2026-12-31'))).toBe(true);
  });

  it.each<[string, string, string, string, string | undefined, string[]]>([
    ['the last week', '2026-12-28T23:00:00Z', '2026-12-20', '2026-12-27', undefined, ['202612']],
    ['across New Year, a year later', '2026-12-28T23:00:00Z', '2025-12-31', '2026-01-02', undefined, ['202601']],
    ['the same with whole CSV files', '2026-12-28T23:00:00Z', '2025-12-31', '2026-01-02', '2025-12-31', ['202601']],
    ['January 2027, before a CSV file is read', '2027-01-20T12:00:00Z', '2026-11-20', '2027-01-10', undefined, ['202701']],
    ['the same, and the CSV files end in 2025', '2027-01-20T12:00:00Z', '2026-11-20', '2027-01-10', '2025-12-31', ['202611', '202612', '202701']],
    ['a CSV file that ended years ago', '2026-12-28T12:00:00Z', '2024-01-01', '2024-01-10', '2015-05-01', []],
    ['on 1 January no file of January', '2027-01-01T23:00:00Z', '2026-12-30', '2026-12-31', '2025-12-31', ['202612']],
    ['on 2 January neither', '2027-01-02T23:00:00Z', '2026-12-30', '2027-01-01', '2025-12-31', ['202612']],
    ['on 3 January the first one', '2027-01-03T00:00:00Z', '2026-12-30', '2027-01-02', '2025-12-31', ['202612', '202701']],
    ['yesterday alone', '2026-12-28T12:00:00Z', '2026-12-27', '2026-12-27', undefined, []]
  ])('%s', (_name, now, from, to, csvLast, months) => {
    expect(chmiMonths(at(now, from, to), open, csvLast === undefined ? undefined : day(csvLast))).toEqual(months);
  });

  it('asks for no month in which the station had no place', () => {
    const closed = parseChmiPlaces(chmiPlaces(2_800, [placeRow('0-203-0-80001', 50, 14, 300, '1961-01-01', '2026-03-31')])).stations.get('0-203-0-80001') ?? [];
    expect(chmiMonths(at('2026-12-28T12:00:00Z', '2026-02-10', '2026-05-10'), closed)).toEqual(['202602', '202603']);
  });

  it('finds the file of a month in its folder', () => {
    const page = new Set([`${LIBUS}-202611`]);
    const folder = (now: string, month: string, ...[known]: [known?: ReadonlySet<string> | null]): string =>
      chmiMonthFolder(LIBUS, month, Date.parse(now), known);
    expect(folder('2026-12-28T12:00:00Z', '202612')).toBe('');
    expect(folder('2026-12-28T12:00:00Z', '202603', page)).toBe('03');
    // The ended month: as the page says, and its own folder when the page could not be read.
    expect(folder('2026-12-02T12:00:00Z', '202611', page)).toBe('');
    expect(folder('2026-12-02T12:00:00Z', '202611', new Set([`${CHEB}-202611`]))).toBe('11');
    expect(folder('2026-12-02T12:00:00Z', '202611', null)).toBe('11');
    expect(folder('2026-12-04T12:00:00Z', '202611')).toBe('11');
    expect(folder('2027-01-02T12:00:00Z', '202612', new Set([`${LIBUS}-202612`]))).toBe('');
  });

  it('reads the page on days 1 to 7 only, for the month before', () => {
    const needs = (now: string, ...months: string[]): boolean => needsChmiMonthPage(months, Date.parse(now));
    expect(needs('2026-12-01T00:00:00Z', '202611')).toBe(true);
    expect(needs('2026-12-03T23:59:59Z', '202611', '202612')).toBe(true);
    expect(needs('2026-12-07T23:59:59Z', '202611')).toBe(true);
    expect(needs('2026-12-08T00:00:00Z', '202611')).toBe(false);
    expect(needs('2026-12-02T00:00:00Z', '202610', '202612')).toBe(false);
    expect(needs('2027-01-04T02:00:00Z', '202612')).toBe(true);
  });

  it('knows which months are still written', () => {
    const now = Date.parse('2027-01-31T23:59:59Z');
    expect(['202701', '202612', '202611'].map((month) => isChmiMonthOpen(month, now))).toEqual([true, true, false]);
    expect(isChmiMonthOpen('202612', now + 1_000)).toBe(false);
  });

  it('counts the files of the first plan', () => {
    const station = stationOf(LIBUS, 50, 14.4, '2026-12-01', '2026-12-10');
    const both = { temperature: true, precip: true };
    const size = (from: string, to: string, has = both): number => chmiFirstPlanSize(at('2026-12-28T12:00:00Z', from, to), station, has);
    expect([CHMI_DAILY_MAX_FILES, CHMI_DAILY_OWN_PRECIP_MONTHS]).toEqual([8, 3]);
    expect(size('2026-12-20', '2026-12-27')).toBe(1);
    expect(size('2010-06-01', '2010-06-07')).toBe(3);
    expect(size('2026-01-01', '2026-08-31')).toBe(8);
    expect(size('2026-01-01', '2026-09-01')).toBe(9);
    expect(size('2025-12-01', '2026-03-31')).toBe(6);
    expect(size('2025-12-01', '2026-05-31')).toBe(8);
    expect(size('2025-12-01', '2026-06-01')).toBe(9);
    // A file that is not asked for does not count.
    expect(size('2025-12-01', '2026-06-01', { temperature: true, precip: false })).toBe(8);
    expect(size('2010-06-01', '2010-06-07', { temperature: false, precip: true })).toBe(1);
  });
});

describe('the days of a station', () => {
  const PRAGUE = { latitude: 50.02, longitude: 14.4 };
  const range = (from: string, to: string, nowMs = NOW) => {
    const tableDates = expectedDates(from, to);
    return { ...PRAGUE, tableDates, requestedDays: tableDates.length, nowMs };
  };
  const recorded: ChmiStationFiles = {
    csv: [chmiCsvParser(LIBUS, 'TMA')(libusCsv('TMA')), chmiCsvParser(LIBUS, 'TMI')(libusCsv('TMI')), chmiCsvParser(LIBUS, 'SRA')(libusCsv('SRA'))],
    months: [chmiMonthParser(LIBUS, '202612')(libusMonth())]
  };
  const section = (files: ChmiStationFiles, from: string, to: string): string => {
    const station = stationOf(LIBUS, PRAGUE.latitude, PRAGUE.longitude, from, to);
    const about = range(from, to);
    return formatChmiHistory(chmiProduct('temperature', files, station, about, 250), chmiProduct('precip', files, station, about, 250), about, METRIC);
  };
  const cells = (text: string): string[][] => (text.match(/^\| 20.*/gm) ?? []).map((row) => row.slice(2, -2).split(' | '));

  it('Libuš, 15 to 26 December 2026: the rows that were read by hand', () => {
    const text = section(recorded, '2026-12-15', '2026-12-26');
    expect(cells(text).map(([date, high, low, rain]) => [date?.slice(8), high, low, rain])).toEqual([
      ['15', '8°C', '4°C', 'trace'], ['16', '9°C', '3°C', '0.0 mm'], ['17', '3°C', '1°C', '0.0 mm'],
      ['18', '3°C†', '0°C†', '0.0 mm'], ['19', '2°C', '0°C', '0.0 mm'], ['20', '3°C', '0°C', '10.1 mm'],
      ['21', '4°C', '1°C', '0.0 mm'], ['22', '3°C', '1°C', '0.0 mm'], ['23', '6°C', '2°C', '2.5 mm'],
      ['24', '8°C', '4°C', '2.8 mm'], ['25', '8°C', '4°C', '0.3 mm'], ['26', '10°C†', '5°C†', '0.0 mm']
    ]);
    expect(text).toContain('**Totals:** precipitation 15.7 mm · warmest high 10°C† (Dec 26) · coldest low 0°C (Dec 20)\n');
  });

  it('Libuš, 1 to 10 June 2025: the same from the CSV files', () => {
    const text = section(recorded, '2025-06-01', '2025-06-10');
    expect(cells(text).map((row) => row.slice(1))).toEqual([
      ['26°C', '15°C', '11.1 mm'], ['23°C', '13°C', '0.7 mm'], ['25°C', '14°C', '0.0 mm'], ['30°C', '15°C', '8.3 mm'], ['24°C', '15°C', '1.5 mm'],
      ['26°C', '13°C', '2.4 mm'], ['19°C†', '15°C', '6.3 mm'], ['20°C', '11°C', '1.3 mm'], ['19°C', '9°C', '0.0 mm'], ['24°C', '9°C', 'trace']
    ]);
    expect(text).toContain('**Totals:** precipitation 31.6 mm · warmest high 30°C (Jun 4) · coldest low 9°C (Jun 9)');
  });

  it('the CSV holds on a day that both have, a day with no usable value included', () => {
    const dates = ['2025-12-29', '2025-12-30', '2025-12-31', '2026-01-01', '2026-01-02'];
    const files: ChmiStationFiles = {
      csv: [chmiCsvParser(LIBUS, 'TMA')(csvOf(LIBUS, 'TMA', [['2025-12-29', 1], ['2025-12-30', 2, '', 2], ['2025-12-31', 3]]))],
      months: [chmiMonthParser(LIBUS, '202601')(monthOf(LIBUS, { TMA: dates.map((date): DayCell => [date, 9]) }))]
    };
    const days = chmiProduct('temperature', files, stationOf(LIBUS, 50.02, 14.4, dates[0]!, dates[4]!), range(dates[0]!, dates[4]!), 250)?.days;
    expect(days?.map((entry) => entry.high)).toEqual([1, null, 3, 9, 9]);
  });

  it('a high under its low drops both, from two files too', () => {
    const files: ChmiStationFiles = {
      csv: [
        chmiCsvParser(LIBUS, 'TMA')(csvOf(LIBUS, 'TMA', expectedDates('2025-06-01', '2025-06-05').map((date, i): DayCell => [date, i === 2 ? 1 : 20]))),
        chmiCsvParser(LIBUS, 'TMI')(csvOf(LIBUS, 'TMI', expectedDates('2025-06-01', '2025-06-05').map((date): DayCell => [date, 5])))
      ],
      months: []
    };
    const days = chmiProduct('temperature', files, stationOf(LIBUS, 50.02, 14.4, '2025-06-01', '2025-06-05'), range('2025-06-01', '2025-06-05'), 250)?.days;
    expect(days?.map(({ high, low }) => [high, low])).toEqual([[20, 5], [20, 5], [null, null], [20, 5], [20, 5]]);
  });

  it('the day before yesterday is due from 13:00 UTC, and a value of yesterday is shown', () => {
    const until = (last: string): ChmiStationFiles => ({
      csv: [], months: [chmiMonthParser(LIBUS, '202612')(monthOf(LIBUS, { SRA: expectedDates('2026-12-23', last).map((date): DayCell => [date, 1]) }))]
    });
    const product = (last: string, now: string) =>
      chmiProduct('precip', until(last), stationOf(LIBUS, 50.02, 14.4, '2026-12-23', '2026-12-27'), range('2026-12-23', '2026-12-27', Date.parse(now)), 250);
    // 23 and 24 December: two of three due days, and from 13:00Z on two of four.
    expect(product('2026-12-25', '2026-12-28T12:59:59Z')).toBeDefined();
    expect(product('2026-12-25', '2026-12-28T13:00:00Z')).toBeUndefined();
    expect(product('2026-12-26', '2026-12-28T13:00:00Z')).toBeDefined();
    expect(product('2026-12-27', '2026-12-28T13:00:00Z')?.days.at(-1)).toMatchObject({ date: '2026-12-27', precipMm: 1 });
  });

  describe('its place', () => {
    const rainOn = (id: string, dates: readonly string[]): ChmiStationFiles =>
      ({ csv: [chmiCsvParser(id, 'SRA')(csvOf(id, 'SRA', dates.map((date): DayCell => [date, 1])))], months: [] });
    const near = (from: string, to: string, valued = expectedDates(from, to), latitude = 48.92, longitude = 16.85) => {
      const tableDates = expectedDates(from, to);
      return chmiProduct('precip', rainOn(KOBYLI, valued), stationOf(KOBYLI, latitude, longitude, from, to),
        { latitude, longitude, tableDates, requestedDays: tableDates.length, nowMs: NOW }, 190);
    };

    it('two places on the day that decides: the station is not used', () => {
      expect(near('2008-11-20', '2008-11-26')).toBeUndefined();
      expect(near('2008-11-20', '2008-11-25')).toMatchObject({ name: 'Velké Pavlovice', elevationM: 196, moved: false });
      expect(near('2008-11-20', '2008-11-27')).toMatchObject({ name: 'Kobylí', elevationM: 175, moved: true });
      // The day that decides is the last one with a value.
      expect(near('2008-11-20', '2008-11-27', expectedDates('2008-11-20', '2008-11-26'))).toBeUndefined();
    });

    it('is tested again: the last day with a value stood elsewhere, out of reach', () => {
      const [from, to] = ['2008-11-10', '2008-11-28'];
      const early = expectedDates(from, '2008-11-25');
      // 25.1 km east of the place of the last day, and nearer than 25 km to the later one.
      expect(near(from, to, early, 48.9086, 17.1665)).toBeUndefined();
      expect(near(from, to, early, 48.9086, 17.16)).toMatchObject({ name: 'Velké Pavlovice' });
    });

    it('200 m above it is used, 201 m is not', () => {
      const dates = expectedDates('2020-01-01', '2020-01-05');
      const product = (elevationM: number) => chmiProduct('precip', rainOn(KARLOVY_VARY, dates),
        stationOf(KARLOVY_VARY, 50.2, 12.9, dates[0]!, dates[4]!), { latitude: 50.2, longitude: 12.9, tableDates: dates, requestedDays: 5, nowMs: NOW }, elevationM);
      expect([403, 402, 803, 804].map((height) => product(height) !== undefined)).toEqual([true, false, true, false]);
    });
  });

  it('the text: marks, notes and credit', () => {
    const text = section(recorded, '2026-12-15', '2026-12-26');
    expect(text.slice(text.indexOf('*High and low cover'))).toBe(`*High and low cover 20:00 UTC on the day before to 20:00 UTC on the date. Precipitation covers 06:00 UTC on the date to 06:00 UTC on the next day. These are not local calendar days. CHMI's files give only the two clock times; which day they belong to was checked against its 10-minute and hourly values of December 2026.*

*trace: precipitation too small to measure.*

*† estimated by CHMI, not measured. A total has the mark when at least one of its days was estimated.*

*Some of the stations belong to partners of the institute.*

*The figures above this section come from a model for a grid cell, so the two can differ.*

*Source: Czech Hydrometeorological Institute (ČHMÚ), CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). This server chose the stations and days and converted the units.*`);
    // 20 to 25 December: no estimate, no trace, and no line for either.
    expect(section(recorded, '2026-12-20', '2026-12-25')).not.toMatch(/†|trace/);
    expect(formatChmiHistory(undefined, undefined, range('2026-12-20', '2026-12-25'), METRIC)).toBe('');
  });
});
