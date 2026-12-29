/**
 * DWD's daily station files, pure half (`src/utils/dwdDaily.ts`): the two lists, one station file, which files and
 * stations are read, and the section's notes. Recorded on 2026-12-28 (`tests/fixtures/dwd-daily/README.md`); every
 * file made for a test says so.
 */

import { describe, expect, it } from 'vitest';
import { METRIC_PREFERENCES } from '../../src/config/units.js';
import {
  DWD_DAILY_INDEX_UNUSABLE_MESSAGE,
  DWD_DAILY_LIST_UNUSABLE_MESSAGE,
  compactDayText,
  dwdDailyFileUnusableMessage,
  dwdProduct,
  formatDwdHistory,
  limitDwdCandidates,
  listDwdStations,
  needsDwdIndex,
  parseDwdDailyFile,
  parseDwdDailyIndex,
  parseDwdDailyStations,
  withDwdFiles,
  type DwdDailyFile,
  type DwdDailyIndex,
  type DwdDailyStation,
  type DwdHistoryRange,
  type DwdStationFiles
} from '../../src/utils/dwdDaily.js';
import { expectedDates } from '../../src/utils/acisObserved.js';
import { isoDayNumber } from '../../src/utils/stationHistoryTable.js';
import {
  CET_DAY,
  CET_RAIN,
  UTC_DAY,
  UTC_RAIN,
  dwdIndexPage,
  dwdStationList,
  dwdZip,
  eachDay,
  indexRow,
  listRow,
  madeParts,
  madeZip,
  recordedParts,
  recordedZip,
  windOnlyZip,
  type MadeFile
} from '../helpers/dwdDailyFixture.js';
import { zipOf } from '../helpers/zip.js';

const NOW = Date.parse('2026-12-28T20:00:00Z');
const day = (date: string): number => isoDayNumber(date) ?? NaN;
const LIST = parseDwdDailyStations(dwdStationList());
const INDEX = parseDwdDailyIndex(dwdIndexPage());
const TEMPELHOF_RECENT = parseDwdDailyFile(recordedZip('recent-00433'), '00433', 'recent');
const TEMPELHOF_HISTORICAL = parseDwdDailyFile(recordedZip('historical-00433'), '00433', 'historical');
const TEMPELHOF = { latitude: 52.4676, longitude: 13.402 };

const at = (file: DwdDailyFile, date: string): unknown => {
  const index = file.days.indexOf(day(date));
  return index < 0 ? undefined : [file.high[index], file.low[index], file.precip[index], file.trace[index]];
};

describe('parseDwdDailyStations', () => {
  it('reads each row with its period, and a height of 0', () => {
    expect(LIST.readable).toBe(1_386);
    expect(LIST.stations.find((station) => station.stationId === '02290')).toEqual({
      stationId: '02290',
      name: 'Hohenpeißenberg',
      latitude: 47.8009,
      longitude: 11.0108,
      elevationM: 977,
      firstDay: day('1781-01-01'),
      lastDay: day('2026-12-27')
    });
    const coast = parseDwdDailyStations(dwdStationList(800, [listRow('00001', { height: '-0' })])).stations;
    expect(coast.find((station) => station.stationId === '00001')?.elevationM).toBe(0);
  });

  it('leaves out a row that cannot be read, and both rows of a number that stands twice', () => {
    for (const over of [{ from: '20250230' }, { to: '20261301' }, { lat: '95.0000' }, { height: '9999' }, { lon: 'x' }]) {
      const { readable, stations } = parseDwdDailyStations(dwdStationList(800, [listRow('00001', over)]));
      expect([readable, stations.length]).toEqual([799, 799]);
    }
    const twice = parseDwdDailyStations(dwdStationList(800, [listRow('00001'), listRow('00001', { height: '5' })]));
    expect([twice.readable, twice.stations.length]).toEqual([798, 798]);
  });

  it('takes 700 readable rows and refuses 699', () => {
    expect(parseDwdDailyStations(dwdStationList(700)).readable).toBe(700);
    expect(() => parseDwdDailyStations(dwdStationList(699))).toThrow(new Error(DWD_DAILY_LIST_UNUSABLE_MESSAGE));
  });

  it.each<[string, unknown]>([
    ['a text', dwdStationList().toString('latin1')],
    ['nothing', undefined],
    ['a web page', Buffer.from('<html></html>')],
    ['10,001 rows', dwdStationList(10_001)]
  ])('refuses %s', (_name, body) => {
    expect(() => parseDwdDailyStations(body)).toThrow(new Error(DWD_DAILY_LIST_UNUSABLE_MESSAGE));
  });
});

describe('parseDwdDailyIndex', () => {
  it('reads each file once, with the days of its name', () => {
    expect(INDEX.readable).toBe(1_285);
    expect(INDEX.files.get('00433')).toEqual({ stationId: '00433', firstDay: day('1948-01-01'), lastDay: day('2025-12-31') });
    expect(compactDayText(day('1948-01-01'))).toBe('19480101');
  });

  it('leaves out a name whose dates do not exist or stand the wrong way round', () => {
    for (const [from, to] of [['20250230', '20251231'], ['20251231', '20250101'], ['19480101', '20259999']]) {
      const { readable, files } = parseDwdDailyIndex(dwdIndexPage(800, [indexRow('00001', from, to)]));
      expect([readable, files.has('00001')]).toEqual([799, false]);
    }
  });

  it('of two files of one station the one that goes on longer holds, in either order', () => {
    const rows = [indexRow('00001', '19480101', '20241231'), indexRow('00001', '19480101', '20251231')];
    for (const extra of [rows, [...rows].reverse()]) {
      expect(parseDwdDailyIndex(dwdIndexPage(800, extra)).files.get('00001')?.lastDay).toBe(day('2025-12-31'));
    }
  });

  it('takes 600 files and refuses 599, and a page that is cut before the end of its list', () => {
    expect(parseDwdDailyIndex(dwdIndexPage(600)).readable).toBe(600);
    const page = dwdIndexPage();
    for (const body of [dwdIndexPage(599), page.subarray(0, page.indexOf('</pre>')), dwdIndexPage(10_001), page.toString('latin1'), undefined]) {
      expect(() => parseDwdDailyIndex(body)).toThrow(new Error(DWD_DAILY_INDEX_UNUSABLE_MESSAGE));
    }
  });
});

describe('parseDwdDailyFile', () => {
  it('Berlin-Tempelhof, 20 to 31 December 2025: the same values from both files', () => {
    const dates = expectedDates('2025-12-20', '2025-12-31');
    const expected = [
      [9.9, 3.6], [6.8, 4.3], [4.6, 0.6], [3.4, 0.2], [0.4, -7.7], [-4.0, -9.2],
      [-0.1, -9.3], [4.5, -0.7], [3.1, -2.6], [4.7, -0.9], [2.3, -2.4], [3.8, -3.2]
    ];
    const rain: Record<string, number> = { '2025-12-21': 0.5, '2025-12-29': 0.6, '2025-12-31': 2.2 };
    const traces = ['2025-12-22', '2025-12-26', '2025-12-27', '2025-12-28', '2025-12-30'];
    for (const file of [TEMPELHOF_RECENT, TEMPELHOF_HISTORICAL]) {
      expect(dates.map((date) => at(file, date))).toEqual(
        dates.map((date, i) => [...(expected[i] ?? []), rain[date] ?? 0, traces.includes(date) ? 1 : 0])
      );
    }
  });

  it('the two files have their columns in another order and equal values on their 25 common summer days', () => {
    expect(recordedParts('recent-00433').values.split('\n')[0]).not.toBe(recordedParts('historical-00433').values.split('\n')[0]);
    const dates = expectedDates('2025-06-26', '2025-07-20');
    const values = dates.map((date) => at(TEMPELHOF_RECENT, date));
    expect(values).toHaveLength(25);
    expect(values).toEqual(dates.map((date) => at(TEMPELHOF_HISTORICAL, date)));
    expect(values[0]).toEqual([33.2, 13.9, 5.5, 0]);
  });

  it('reads the table of places, whose last row has no end', () => {
    expect(TEMPELHOF_RECENT.places).toHaveLength(8);
    expect(TEMPELHOF_RECENT.places.at(-1)).toEqual({
      firstDay: day('2025-09-23'),
      lastDay: Infinity,
      latitude: 52.4676,
      longitude: 13.402,
      elevationM: 47.74,
      name: 'Berlin-Tempelhof'
    });
  });

  it('reads the table of hours, and passes over the legend', () => {
    const periods = [
      { firstDay: day('1948-01-01'), lastDay: day('2001-03-31'), hours: 'cet' },
      { firstDay: day('2001-04-01'), lastDay: day('2026-04-18'), hours: 'utc' }
    ];
    expect(TEMPELHOF_HISTORICAL.hours).toEqual({ TXK: periods, TNK: periods, RSK: periods });
  });

  it('Donaueschingen, a real zip: every day, and no value in any of the three columns', () => {
    const file = parseDwdDailyFile(windOnlyZip(), '00011', 'recent');
    expect(file.days).toHaveLength(550);
    expect([...file.high, ...file.low, ...file.precip].every(Number.isNaN)).toBe(true);
  });

  const made = (days: MadeFile['days'], over: Partial<MadeFile> = {}): MadeFile => ({
    id: '00007',
    period: 'recent',
    days,
    places: [{ lat: 50, lon: 10, height: 100 }],
    ...over
  });
  const one = (value: MadeFile['days'][string]): unknown =>
    at(parseDwdDailyFile(madeZip(made({ 20250101: value })), '00007', 'recent'), '2025-01-01');

  it('drops an impossible value, and both of a high under its low', () => {
    expect(one({ high: 5, low: 1, rain: 2, form: 6 })).toEqual([5, 1, 2, 0]);
    expect(one({ high: 50.1, low: 1, rain: 500.1 })).toEqual([NaN, 1, NaN, 0]);
    expect(one({ high: 1, low: 2, rain: -0.1 })).toEqual([NaN, NaN, NaN, 0]);
  });

  it.each([[0, 0], [1, 1], [6, 1], [8, 1], [9, 0], [-999, 0], [1.5, 0]])(
    'an amount of 0 with the form code %d has the trace mark %i, and an amount above 0 never has one',
    (form, trace) => {
      expect(one({ rain: 0, form })).toEqual([NaN, NaN, 0, trace]);
      expect(one({ rain: 0.1, form })).toEqual([NaN, NaN, 0.1, 0]);
    }
  );

  it('passes over a row of another station, with an impossible date, or cut short; the first of a repeated day holds', () => {
    const parts = madeParts(made({ 20250103: { high: 3 }, 20250101: { high: 1 }, 20250230: { high: 9 }, 19391231: { high: 9 } }));
    const rows = parts.values.trimEnd().split('\r\n');
    const values = [
      ...rows,
      '          8;20250102;-999;-999;7;-40;9;-999;eor',
      '          7;20250104;-999;-999;7;-40;9',
      '          7;20250101;-999;-999;7;-40;9;-999;eor'
    ].join('\r\n');
    const file = parseDwdDailyFile(dwdZip('00007', { ...parts, values }), '00007', 'recent');
    expect([...file.days]).toEqual([day('2025-01-01'), day('2025-01-03')]);
    expect([...file.high]).toEqual([1, 3]);
  });

  it('is read without its tables of places and hours, and with unreadable ones', () => {
    const parts = madeParts(made({ 20250101: { high: 1 } }));
    for (const broken of [{ places: '', hours: '' }, { places: parts.places.replace('von_datum', 'von'), hours: 'x;y' }]) {
      const file = parseDwdDailyFile(dwdZip('00007', { ...parts, ...broken }), '00007', 'recent');
      expect([file.places, file.hours]).toEqual([[], { TXK: [], TNK: [], RSK: [] }]);
    }
  });

  it('refuses each file that could be read wrongly', () => {
    const parts = madeParts(made({ 20250101: { high: 1 } }));
    const withValues = (values: string): Buffer => dwdZip('00007', { ...parts, values });
    const row = parts.values.split('\r\n')[1] ?? '';
    const cases: Record<string, unknown> = {
      'a column missing': withValues(parts.values.replace('RSKF', 'RSKX')),
      'a column twice': withValues(parts.values.replace('TMK', 'TXK')),
      'the header alone': withValues(`${parts.values.split('\r\n')[0]}\r\n`),
      'no line end': withValues('STATIONS_ID'),
      '120,001 rows': withValues([parts.values.split('\r\n')[0], ...Array.from({ length: 120_001 }, () => row)].join('\r\n')),
      'a second value table': dwdZip('00007', parts, [['produkt_klima_tag_x.txt', parts.values]]),
      'no value table': zipOf(['Metadaten_Geographie_00007.txt', parts.places]),
      'a file of another station': madeZip(made({ 20250101: { high: 1 } }, { id: '00008' })),
      'a cut zip': recordedZip('recent-00433').subarray(0, 9_000),
      'a web page': Buffer.from('<html></html>'),
      'a text': 'x',
      'nothing': undefined
    };
    for (const [name, body] of Object.entries(cases)) {
      expect(() => parseDwdDailyFile(body, '00007', 'recent'), name).toThrow(new Error(dwdDailyFileUnusableMessage('recent')));
    }
    expect(parseDwdDailyFile(withValues([parts.values.split('\r\n')[0], ...Array.from({ length: 120_000 }, () => row)].join('\r\n')), '00007', 'recent').days)
      .toHaveLength(1);
  });
});

describe('which stations and files', () => {
  const choose = (
    [latitude, longitude, elevationM]: [number, number, number],
    startDate: string,
    lastDate = startDate,
    { nowMs = NOW, index = INDEX as DwdDailyIndex | undefined, stations = LIST.stations } = {}
  ): string[] =>
    limitDwdCandidates(
      withDwdFiles(
        listDwdStations(stations, latitude, longitude, startDate, lastDate, nowMs),
        needsDwdIndex(startDate, nowMs) ? index : undefined,
        startDate,
        lastDate,
        nowMs
      ),
      elevationM
    ).map(({ station, files }) => `${station.stationId}${files.historical ? ' historical' : ''}${files.recent ? ' recent' : ''}`);

  const BERLIN: [number, number, number] = [52.4676, 13.402, 48];

  it('asks for the index from a start 491 days ago on', () => {
    expect(needsDwdIndex('2025-08-25', NOW)).toBe(false); // 490
    expect(needsDwdIndex('2025-08-24', NOW)).toBe(true); // 491
    expect(choose(BERLIN, '2025-12-20', '2025-12-31')).toEqual(['00433 recent', '00403 recent', '00427 recent']);
  });

  it('reads historical, recent or both by the days of the range', () => {
    expect(choose(BERLIN, '1955-06-08')[0]).toBe('00433 historical');
    expect(choose(BERLIN, '2025-08-01', '2025-12-31')[0]).toBe('00433 historical');
    expect(choose(BERLIN, '2025-08-01', '2026-01-01')[0]).toBe('00433 historical recent');
    // Zehlendorf closed in 2006, and nothing of it is in `recent`.
    const zehlendorf = LIST.stations.filter((station) => station.stationId === '00435');
    expect(choose(BERLIN, '2006-12-01', '2007-01-31', { stations: zehlendorf })).toEqual(['00435 historical']);
  });

  it('does not ask for recent when the range ends before its longest span', () => {
    const short: DwdDailyIndex = { readable: 1, files: new Map([['00433', { stationId: '00433', firstDay: 0, lastDay: day('2025-01-31') }]]) };
    const tempelhof = { stations: LIST.stations.filter((station) => station.stationId === '00433'), index: short };
    expect(choose(BERLIN, '2025-01-01', '2025-06-25', tempelhof)).toEqual(['00433 historical']); // 551 days ago
    expect(choose(BERLIN, '2025-01-01', '2025-06-26', tempelhof)).toEqual(['00433 historical recent']);
    expect(choose(BERLIN, '2025-02-01', '2025-06-25', tempelhof)).toEqual([]);
  });

  it('a station with no file is no candidate, before the cut to three', () => {
    const files = new Map(INDEX.files);
    const before = choose(BERLIN, '1955-06-08');
    expect(before).toHaveLength(3);
    for (const entry of before.slice(0, 2)) files.delete(entry.slice(0, 5));
    const after = choose(BERLIN, '1955-06-08', '1955-06-08', { index: { ...INDEX, files } });
    expect(after).toHaveLength(3);
    expect(after[0]).toBe(before[2]);
  });

  it('a station whose last listed day is 10 days ago is open, and one of 11 days ago is not', () => {
    const station = (lastDay: string): DwdDailyStation => ({
      stationId: '00001', name: 'Made', latitude: 50, longitude: 10, elevationM: 100, firstDay: 0, lastDay: day(lastDay)
    });
    const reach = (lastDay: string): number =>
      listDwdStations([station(lastDay)], 50, 10, '2026-12-27', '2026-12-27', Date.parse('2026-12-28T08:00:00Z')).length;
    expect([reach('2026-12-26'), reach('2026-12-18'), reach('2026-12-17')]).toEqual([1, 1, 0]);
    expect(listDwdStations([station('2026-12-26')], 50, 10, 'x', '2026-12-27', NOW)).toEqual([]);
  });

  it('Donaueschingen: the wind-only station first, then Villingen; Garmisch: never the Zugspitze', () => {
    expect(choose([47.9533, 8.4972, 680], '2026-12-01').slice(0, 2)).toEqual(['00011 recent', '05229 recent']);
    const garmisch = choose([47.4917, 11.0955, 708], '2026-12-01');
    expect(garmisch[0]).toBe('01550 recent');
    expect(garmisch.some((entry) => /^(05792|20278|07325)/.test(entry))).toBe(false);
  });
});

describe('dwdProduct', () => {
  const range = (startDate: string, endDate: string, nowMs = NOW, point = TEMPELHOF): DwdHistoryRange => {
    const tableDates = expectedDates(startDate, endDate);
    return { ...point, tableDates, requestedDays: tableDates.length, nowMs };
  };
  const both: DwdStationFiles = { historical: TEMPELHOF_HISTORICAL, recent: TEMPELHOF_RECENT };

  it('the historical day holds, with or without a value, and recent gives the days after it', () => {
    const place = [{ lat: 52.4676, lon: 13.402, height: 48 }];
    const files: DwdStationFiles = {
      historical: parseDwdDailyFile(madeZip({
        id: '00433', period: 'historical', places: place,
        days: { 20251228: { high: 1, low: 0 }, 20251229: { high: 2, low: 0 }, 20251230: { high: 3, low: 0 }, 20251231: {} }
      }), '00433', 'historical'),
      recent: parseDwdDailyFile(madeZip({
        id: '00433', period: 'recent', places: place, days: eachDay('2025-12-28', '2026-01-02', { high: 9, low: 0 })
      }), '00433', 'recent')
    };
    const product = dwdProduct('temperature', files, range('2025-12-28', '2026-01-02'), 48);
    expect(product?.days.map(({ high, period }) => [high, period])).toEqual([
      [1, 'historical'], [2, 'historical'], [3, 'historical'], [null, 'historical'], [9, 'recent'], [9, 'recent']
    ]);
  });

  it('a hole between the two files counts against the coverage', () => {
    const nowMs = Date.parse('2027-06-10T20:00:00Z');
    // 500 days before that day, so 1 to 25 January 2026 are in neither file.
    const place = [{ lat: 52.4676, lon: 13.402, height: 48 }];
    const files: DwdStationFiles = {
      historical: TEMPELHOF_HISTORICAL,
      recent: parseDwdDailyFile(madeZip({
        id: '00433', period: 'recent', places: place, days: eachDay('2026-01-26', '2027-06-09', { high: 5, low: 1, rain: 0, form: 0 })
      }), '00433', 'recent')
    };
    expect(dwdProduct('temperature', files, range('2025-12-20', '2026-02-10', nowMs), 48)).toBeUndefined();
    const long = dwdProduct('temperature', files, range('2025-12-20', '2026-06-30', nowMs), 48);
    expect(long?.days).toHaveLength(12 + 156);
  });

  it('yesterday counts from 16:00 UTC on', () => {
    const files: DwdStationFiles = {
      recent: parseDwdDailyFile(madeZip({
        id: '00433', period: 'recent', places: [{ lat: 52.4676, lon: 13.402, height: 48 }],
        days: eachDay('2026-12-24', '2026-12-26', { high: 5, low: 1 })
      }), '00433', 'recent')
    };
    const of = (now: string): boolean =>
      dwdProduct('temperature', files, range('2026-12-24', '2026-12-27', Date.parse(now)), 48) !== undefined;
    expect([of('2026-12-28T15:59:00Z'), of('2026-12-28T16:00:00Z')]).toEqual([true, false]);
  });

  it('Tempelhof, 20 to 31 December 2025: five traces, and 3.3 mm', () => {
    const days = dwdProduct('precip', both, range('2025-12-20', '2025-12-31'), 48)?.days ?? [];
    expect(days.filter(({ trace }) => trace).map(({ date }) => date.slice(-2))).toEqual(['22', '26', '27', '28', '30']);
    expect(days.reduce((sum, { precipMm }) => sum + (precipMm ?? NaN), 0)).toBeCloseTo(3.3, 9);
  });

  it('Tempelhof in 1955 has the place of that year', () => {
    const product = dwdProduct('temperature', both, range('1955-06-01', '1955-06-10'), 48);
    expect(product).toMatchObject({ stationId: '00433', name: 'Berlin-Tempelhof', elevationM: 48, moved: false });
    expect(product?.distanceKm.toFixed(1)).toBe('1.9');
  });

  /** A made station with other places, for a point at 50, 10 and 100 m. */
  const atPlaces = (places: MadeFile['places'], days: MadeFile['days'] = eachDay('2026-12-01', '2026-12-10', { high: 5, low: 1, rain: 1 })) =>
    dwdProduct(
      'temperature',
      { recent: parseDwdDailyFile(madeZip({ id: '00007', period: 'recent', days, places }), '00007', 'recent') },
      range('2026-12-01', '2026-12-10', NOW, { latitude: 50, longitude: 10 }),
      100
    );

  it('tests the place of the last day with a value again: 25 km and 200 m', () => {
    // One degree of latitude is 111.19 km here.
    const north = (km: number): number => 50 + km / 111.195;
    expect(atPlaces([{ lat: north(25), lon: 10, height: 100 }])?.distanceKm).toBeCloseTo(25, 2);
    expect(atPlaces([{ lat: north(25.1), lon: 10, height: 100 }])).toBeUndefined();
    // One degree of longitude is 71.47 km at 50 degrees north.
    expect(atPlaces([{ lat: 50, lon: 10.3, height: 100 }])?.distanceKm).toBeCloseTo(21.44, 1);
    expect(atPlaces([{ lat: 50, lon: 10.4, height: 100 }])).toBeUndefined();
    expect(atPlaces([{ lat: 50, lon: 10, height: 300 }])?.elevationM).toBe(300);
    expect(atPlaces([{ lat: 50, lon: 10, height: 301 }])).toBeUndefined();
    expect(atPlaces([])).toBeUndefined();
    expect(atPlaces([{ lat: 50, lon: 10, height: 100, to: '20261209' }])).toBeUndefined();
  });

  it('says that it moved for two places 0.5 km apart on days with a value, and takes the last one', () => {
    const north = (km: number): number => 50 + km / 111.195;
    const moved = (km: number) =>
      atPlaces([{ lat: 50, lon: 10, height: 100, to: '20261205' }, { lat: north(km), lon: 10, height: 120, from: '20261206' }]);
    expect(moved(0.51)).toMatchObject({ moved: true, elevationM: 120 });
    expect(moved(0.49)).toMatchObject({ moved: false, elevationM: 120 });
    // Days without a value have no part in it.
    const late = { ...eachDay('2026-12-01', '2026-12-02', {}), ...eachDay('2026-12-03', '2026-12-10', { high: 5, low: 1 }) };
    expect(atPlaces([{ lat: 50, lon: 10, height: 100, to: '20261202' }, { lat: north(5), lon: 10, height: 120, from: '20261203' }], late))
      .toMatchObject({ moved: false });
  });
});

describe('the notes', () => {
  const START = '2001-03-28';
  const END = '2001-04-04';
  const NOT_LOCAL = 'These are not local calendar days.';
  const OLD = 'Central European Time (local mean time until 1986)';

  /** The paragraphs on hours of a section over made files, or over `files`. */
  const hoursOf = (files: DwdStationFiles, startDate: string, endDate: string): string[] => {
    const tableDates = expectedDates(startDate, endDate);
    const range = { ...TEMPELHOF, tableDates, requestedDays: tableDates.length, nowMs: NOW };
    const text = formatDwdHistory(
      dwdProduct('temperature', files, range, 48), dwdProduct('precip', files, range, 48), range, METRIC_PREFERENCES
    );
    return text.split('\n\n').filter((line) => /cover/.test(line)).map((line) => line.replaceAll('*', ''));
  };
  const madeHours = (hours: MadeFile['hours'], value: MadeFile['days'][string] = { high: 9, low: 1, rain: 2 }): string[] => {
    const file: MadeFile = {
      id: '00433', period: 'historical', days: eachDay(START, END, value), places: [{ lat: 52.4676, lon: 13.402, height: 48 }], hours
    };
    return hoursOf({ historical: parseDwdDailyFile(madeZip(file), '00433', 'historical') }, START, END);
  };
  const row = (element: string, text: string, from = '19000101', to = '20261227'): [string, string, string, string] => [element, from, to, text];

  it('Tempelhof in December 2025: UTC', () => {
    expect(hoursOf({ recent: TEMPELHOF_RECENT }, '2025-12-20', '2025-12-31')).toEqual([
      `High and low cover 00:00 to 24:00 UTC of the date. Precipitation covers 06:00 UTC on the date to 06:00 UTC on the next day. ${NOT_LOCAL}`
    ]);
  });

  it('Zehlendorf in 2005: the old hours, four years after the others had changed', () => {
    const file = parseDwdDailyFile(recordedZip('historical-00435'), '00435', 'historical');
    expect(hoursOf({ historical: file }, '2005-06-01', '2005-06-10')).toEqual([
      `High and low cover 21:30 on the day before to 21:30 on the date, ${OLD}. Precipitation covers 07:30 on the date to 07:30 on the next day, in the same time. ${NOT_LOCAL}`
    ]);
  });

  it('Tempelhof across 1 April 2001: both, with the dates', () => {
    expect(hoursOf({ historical: TEMPELHOF_HISTORICAL }, '2001-03-25', '2001-04-07')).toEqual([
      `Until 31 March 2001: High and low cover 21:30 on the day before to 21:30 on the date, ${OLD}. Precipitation covers 07:30 on the date to 07:30 on the next day, in the same time.`,
      `From 1 April 2001: High and low cover 00:00 to 24:00 UTC of the date. Precipitation covers 06:00 UTC on the date to 06:00 UTC on the next day. ${NOT_LOCAL}`
    ]);
  });

  /** Tempelhof's recorded file with the lines of one or more days changed. */
  const changed = (change: (line: string, day: string) => string | undefined): string[] => {
    const parts = recordedParts('historical-00433');
    const values = parts.values.split('\n').flatMap((line) => change(line, line.split(';')[1]?.trim() ?? '') ?? []).join('\n');
    const file = parseDwdDailyFile(dwdZip('00433', { ...parts, values }), '00433', 'historical');
    return hoursOf({ historical: file }, '2001-03-25', '2001-04-07');
  };
  const noRain = (line: string): string => line.split(';').map((cell, column) => (column === 6 ? '-999' : cell)).join(';');

  it.each<[string, (line: string, day: string) => string | undefined]>([
    ['the row of 1 April is missing', (line, day) => (day === '20010401' ? undefined : line)],
    ['the rows of 30 and 31 March are missing', (line, day) => (['20010330', '20010331'].includes(day) ? undefined : line)],
    ['only the precipitation of 1 April is missing', (line, day) => (day === '20010401' ? noRain(line) : line)],
    ['only the precipitation of 31 March is missing', (line, day) => (day === '20010331' ? noRain(line) : line)]
  ])('the change keeps its date when %s', (_name, change) => {
    const whole = changed((line) => line);
    expect(whole[0]).toMatch(/^Until 31 March 2001: /);
    expect(whole[1]).toMatch(/^From 1 April 2001: /);
    expect(changed(change)).toEqual(whole);
  });

  it('days that the table does not cover stay out of both halves', () => {
    const days = { ...eachDay('2001-03-30', '2001-04-10', { high: 5, low: 1, rain: 1 }) };
    delete days['20010401'];
    delete days['20010402'];
    const pair = (element: string, cet: string, utc: string): Array<[string, string, string, string]> =>
      [row(element, cet, '19000101', '20010331'), row(element, utc, '20010402')];
    const file: MadeFile = {
      id: '00433', period: 'historical', days, places: [{ lat: 52.4676, lon: 13.402, height: 48 }],
      hours: [...pair('TXK', CET_DAY, UTC_DAY), ...pair('TNK', CET_DAY, UTC_DAY), ...pair('RSK', CET_RAIN, UTC_RAIN)]
    };
    const text = hoursOf({ historical: parseDwdDailyFile(madeZip(file), '00433', 'historical') }, '2001-03-30', '2001-04-10');
    expect(text.map((line) => line.slice(0, line.indexOf(':')))).toEqual(['Until 31 March 2001', 'From 2 April 2001']);
  });

  it('a change on different days gives each product its own pair', () => {
    expect(madeHours([
      row('TXK', CET_DAY, '19000101', '20010331'), row('TXK', UTC_DAY, '20010401'),
      row('TNK', CET_DAY, '19000101', '20010331'), row('TNK', UTC_DAY, '20010401'),
      row('RSK', CET_RAIN, '19000101', '20010401'), row('RSK', UTC_RAIN, '20010402')
    ])).toEqual([
      `Until 31 March 2001: High and low cover 21:30 on the day before to 21:30 on the date, ${OLD}.`,
      'From 1 April 2001: High and low cover 00:00 to 24:00 UTC of the date.',
      `Until 1 April 2001: Precipitation covers 07:30 on the date to 07:30 on the next day, ${OLD}.`,
      `From 2 April 2001: Precipitation covers 06:00 UTC on the date to 06:00 UTC on the next day. ${NOT_LOCAL}`
    ]);
  });

  it('one kind for each product stands in one paragraph', () => {
    expect(madeHours([row('TXK', UTC_DAY), row('TNK', UTC_DAY), row('RSK', CET_RAIN)])).toEqual([
      `High and low cover 00:00 to 24:00 UTC of the date. Precipitation covers 07:30 on the date to 07:30 on the next day, ${OLD}. ${NOT_LOCAL}`
    ]);
  });

  it.each<[string, MadeFile['hours'], string[]]>([
    ['an unknown text for both', [row('TXK', 'x'), row('TNK', 'x'), row('RSK', 'x')],
      ["DWD's file does not say in a known form which hours high, low and precipitation cover."]],
    ['no table', [], ["DWD's file does not say in a known form which hours high, low and precipitation cover."]],
    ['a high and a low that differ', [row('TXK', UTC_DAY), row('TNK', CET_DAY), row('RSK', UTC_RAIN)], [
      `Precipitation covers 06:00 UTC on the date to 06:00 UTC on the next day. ${NOT_LOCAL}`,
      "DWD's file does not say in a known form which hours high and low cover."
    ]],
    ['a gap of one day for precipitation', [
      row('TXK', UTC_DAY), row('TNK', UTC_DAY), row('RSK', UTC_RAIN, '19000101', '20010330'), row('RSK', UTC_RAIN, '20010401')
    ], [
      `High and low cover 00:00 to 24:00 UTC of the date. ${NOT_LOCAL}`,
      "DWD's file does not say in a known form which hours precipitation covers."
    ]],
    ['two rows for one day that differ', [row('TXK', UTC_DAY), row('TNK', UTC_DAY), row('RSK', UTC_RAIN), row('RSK', CET_RAIN, '20010404')], [
      `High and low cover 00:00 to 24:00 UTC of the date. ${NOT_LOCAL}`,
      "DWD's file does not say in a known form which hours precipitation covers."
    ]]
  ])('%s: it says so, and never guesses', (_name, hours, expected) => {
    expect(madeHours(hours)).toEqual(expected);
  });

  it('a high alone has the hours of the high', () => {
    expect(madeHours([row('TXK', UTC_DAY), row('TNK', 'x')], { high: 9 })).toEqual([
      `High covers 00:00 to 24:00 UTC of the date. ${NOT_LOCAL}`
    ]);
  });

  const recentLine = (files: DwdStationFiles, startDate: string, endDate: string): string | undefined => {
    const tableDates = expectedDates(startDate, endDate);
    const range = { ...TEMPELHOF, tableDates, requestedDays: tableDates.length, nowMs: NOW };
    return formatDwdHistory(dwdProduct('temperature', files, range, 48), undefined, range, METRIC_PREFERENCES)
      .split('\n').find((line) => line.includes('recent file'));
  };

  it('names the first day from the recent file, and only days that are shown', () => {
    const files: DwdStationFiles = { historical: TEMPELHOF_HISTORICAL, recent: TEMPELHOF_RECENT };
    expect(recentLine({ recent: TEMPELHOF_RECENT }, '2025-12-21', '2025-12-22')).toBe(
      "*Values from Dec 21 on come from DWD's recent file. Its quality check is not completed, so they can still change.*"
    );
    expect(recentLine(files, '2025-12-20', '2025-12-31')).toBeUndefined();
  });

  it('a recent day before a later historical one: it says "some"', () => {
    const place = [{ lat: 52.4676, lon: 13.402, height: 48 }];
    const files: DwdStationFiles = {
      historical: parseDwdDailyFile(madeZip({ id: '00433', period: 'historical', places: place, days: { 20251220: { high: 1 }, 20251222: { high: 1 } } }), '00433', 'historical'),
      recent: TEMPELHOF_RECENT
    };
    expect(recentLine(files, '2025-12-20', '2025-12-22')).toBe(
      "*Some of these values come from DWD's recent file. Its quality check is not completed, so they can still change.*"
    );
  });
});
