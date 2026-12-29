/**
 * The shared table of the measured station history (`src/utils/stationHistoryTable.ts`): days, coverage, limits and
 * the text. The country's own notes are made here; their real texts are tested with their country.
 */

import { describe, it, expect } from 'vitest';
import { IMPERIAL_PREFERENCES, METRIC_PREFERENCES } from '../../src/config/units.js';
import {
  STATION_HISTORY_ELEVATION_LIMIT_M,
  STATION_HISTORY_MAX_ROWS_SHOWN,
  STATION_HISTORY_MIN_COVERAGE,
  STATION_HISTORY_MOVED_KM,
  STATION_HISTORY_RADIUS_KM,
  formatStationHistory,
  hasStationHistoryCoverage,
  isNearElevation,
  isoDayNumber,
  lastDueDate,
  plausibleAmount,
  plausibleHighLow,
  stationHistoryTableDates,
  stationsInReach,
  type StationHistoryDay,
  type StationHistoryInput,
  type StationHistoryProduct,
  type StationHistoryShown
} from '../../src/utils/stationHistoryTable.js';

const TRACE = 'trace';
const day = (date: string, high: number | null, low: number | null, precip: number | null | typeof TRACE): StationHistoryDay => ({
  date,
  high,
  low,
  precipMm: precip === TRACE ? 0 : precip,
  trace: precip === TRACE
});

const TEMPELHOF: StationHistoryProduct = {
  stationId: '00433',
  name: 'Berlin-Tempelhof',
  distanceKm: 5.8,
  elevationM: 48,
  days: [day('2025-12-21', 6.8, 4.3, 0.5), day('2025-12-22', 4.6, 0.6, TRACE)]
};
const at = (over: Partial<StationHistoryProduct>): StationHistoryProduct => ({ ...TEMPELHOF, ...over });

const TRACE_NOTE = 'trace: the station noted precipitation, but its amount is 0.0 mm.';
const input = (over: Partial<StationHistoryInput> = {}): StationHistoryInput => ({
  heading: 'Measured by DWD stations (Germany)',
  temperature: TEMPELHOF,
  precip: TEMPELHOF,
  tableDates: ['2025-12-21', '2025-12-22'],
  requestedDays: 2,
  notes: () => ({
    hours: [
      'High and low cover 00:00 to 24:00 UTC of the date. Precipitation covers 06:00 UTC on the date to 06:00 UTC on the next day. These are not local calendar days.'
    ],
    later: ["Values from Dec 21 on come from DWD's recent file. Its quality check is not completed, so they can still change."]
  }),
  traceNote: TRACE_NOTE,
  credit:
    'Source: Deutscher Wetterdienst (DWD), CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). This server chose the stations and days and converted the units.',
  ...over
});
const metric = (over: Partial<StationHistoryInput> = {}): string => formatStationHistory(input(over), METRIC_PREFERENCES);
const paragraph = (text: string, needle: string): string | undefined => text.split('\n\n').find((part) => part.includes(needle));

describe('formatStationHistory: the whole text', () => {
  const tail = [
    '*High and low cover 00:00 to 24:00 UTC of the date. Precipitation covers 06:00 UTC on the date to 06:00 UTC on the next day. These are not local calendar days.*',
    '',
    '*trace: the station noted precipitation, but its amount is 0.0 mm.*',
    '',
    "*Values from Dec 21 on come from DWD's recent file. Its quality check is not completed, so they can still change.*",
    '',
    '*The figures above this section come from a model for a grid cell, so the two can differ.*',
    '',
    '*Source: Deutscher Wetterdienst (DWD), CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). This server chose the stations and days and converted the units.*'
  ];

  it('prints the example of the design', () => {
    expect(metric()).toBe(
      [
        '## Measured by DWD stations (Germany)',
        '',
        '*High, low and precipitation: Berlin-Tempelhof, 5.8 km from the point, elevation 48m.*',
        '',
        '| Date | High | Low | Precip |',
        '|---|---|---|---|',
        '| 2025-12-21 | 7°C | 4°C | 0.5 mm |',
        '| 2025-12-22 | 5°C | 1°C | trace |',
        '',
        '**Totals:** precipitation 0.5 mm · warmest high 7°C (Dec 21) · coldest low 1°C (Dec 22)',
        '',
        ...tail
      ].join('\n')
    );
  });

  it('prints it in imperial', () => {
    expect(formatStationHistory(input(), IMPERIAL_PREFERENCES)).toBe(
      [
        '## Measured by DWD stations (Germany)',
        '',
        '*High, low and precipitation: Berlin-Tempelhof, 3.6 mi from the point, elevation 157ft.*',
        '',
        '| Date | High | Low | Precip |',
        '|---|---|---|---|',
        '| 2025-12-21 | 44°F | 40°F | 0.02 in |',
        '| 2025-12-22 | 40°F | 33°F | trace |',
        '',
        '**Totals:** precipitation 0.02 in · warmest high 44°F (Dec 21) · coldest low 33°F (Dec 22)',
        '',
        ...tail
      ].join('\n')
    );
  });
});

describe('formatStationHistory: stations', () => {
  const place = (over: Partial<StationHistoryInput>): string | undefined => paragraph(metric(over), 'from the point');

  it.each<[string, Partial<StationHistoryProduct>]>([
    ['station', { stationId: '00399', name: 'Berlin-Alexanderplatz' }],
    ['place of one station', { distanceKm: 5.9 }],
    ['height of one station', { elevationM: 49 }]
  ])('gives each product its sentence when the %s differs', (_name, over) => {
    const precip = at(over);
    expect(place({ precip })).toBe(
      `*High and low: Berlin-Tempelhof, 5.8 km from the point, elevation 48m. Precipitation: ${precip.name}, ${precip.distanceKm} km from the point, elevation ${precip.elevationM}m.*`
    );
  });

  it('prints one product alone, with its columns and totals only', () => {
    const rain = metric({ temperature: undefined });
    expect(rain).toContain('*Precipitation: Berlin-Tempelhof, 5.8 km');
    expect(rain).toContain('| Date | Precip |\n|---|---|\n| 2025-12-21 | 0.5 mm |');
    expect(paragraph(rain, 'Totals')).toBe('**Totals:** precipitation 0.5 mm');
    const warm = metric({ precip: undefined });
    expect(warm).toContain('| Date | High | Low |\n|---|---|---|\n| 2025-12-21 | 7°C | 4°C |');
    expect(warm).not.toContain('trace:');
  });

  it('names one column of the temperature alone', () => {
    const highs = metric({ temperature: at({ days: [day('2025-12-21', 6.8, null, null)] }) });
    expect(highs).toContain('*High and precipitation: Berlin-Tempelhof');
    expect(highs).toContain('| Date | High | Precip |');
    const lows = metric({ temperature: at({ days: [day('2025-12-21', null, 1, null)] }), precip: undefined });
    expect(lows).toContain('*Low: Berlin-Tempelhof');
    expect(lows).toContain('| Date | Low |');
  });

  it('says once that one station moved, and names two', () => {
    const line = (over: Partial<StationHistoryInput>): string | undefined => paragraph(metric(over), 'Moved');
    const moved = at({ moved: true });
    expect(line({})).toBeUndefined();
    for (const products of [{ temperature: moved, precip: moved }, { precip: moved }, { temperature: moved, precip: at({ moved: true, distanceKm: 6 }) }]) {
      expect(line(products)).toBe('*Moved during this range: Berlin-Tempelhof. The distance is for its last place.*');
    }
    expect(line({ temperature: moved, precip: at({ moved: true, stationId: '1', name: 'Dahlem' }) })).toBe(
      '*Moved during this range: Berlin-Tempelhof and Dahlem. The distance is for its last place.*'
    );
  });

  it('lets a hostile name open no block, and reads an empty one as the number', () => {
    const hostile = metric({ temperature: at({ name: 'A\n\n# Alarm\n| x |' }), precip: undefined });
    expect(hostile.split('\n').filter((line) => line.startsWith('#'))).toHaveLength(1);
    expect(hostile).not.toMatch(/^\| x/m);
    expect(place({ temperature: at({ name: ' ' }), precip: undefined })).toContain('station 00433, 5.8 km');
  });
});

describe('formatStationHistory: values', () => {
  it('tells no value from 0.0, and enters it in no total', () => {
    const days = [day('2025-12-21', 0, -0.4, 0), day('2025-12-22', null, null, null)];
    const text = metric({ temperature: at({ days }), precip: at({ days }), tableDates: ['2025-12-20', '2025-12-21', '2025-12-22'], requestedDays: 3 });
    expect(text).toContain('| 2025-12-20 | no value | no value | no value |\n| 2025-12-21 | 0°C | 0°C | 0.0 mm |\n| 2025-12-22 | no value | no value | no value |');
    expect(paragraph(text, 'Totals')).toBe(
      '**Totals:** precipitation 0.0 mm over 1 of 3 days · warmest high 0°C (Dec 21) over 1 of 3 days · coldest low 0°C (Dec 21) over 1 of 3 days'
    );
    expect(text).not.toContain('trace');
  });

  it('counts a trace as a value and reads traces alone as a trace', () => {
    const days = [day('2025-12-21', null, null, TRACE), day('2025-12-22', null, null, 0)];
    const text = metric({ temperature: undefined, precip: at({ days }) });
    expect(text).toContain('| 2025-12-21 | trace |\n| 2025-12-22 | 0.0 mm |');
    expect(paragraph(text, 'Totals')).toBe('**Totals:** precipitation trace');
    expect(text).toContain(`*${TRACE_NOTE}*`);
  });

  it('takes every day into the totals, also the 32nd', () => {
    const tableDates = Array.from({ length: 32 }, (_, i) => new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10));
    const days = tableDates.map((date, i) => (i === 31 ? day(date, 13, -7, 25.4) : day(date, 5, 1, 0)));
    const over = { requestedDays: 32, tableDates, temperature: at({ days }), precip: at({ days }) };
    expect(paragraph(metric(over), 'Totals')).toBe('**Totals:** precipitation 25.4 mm · warmest high 13°C (Feb 1) · coldest low -7°C (Feb 1)');
    expect(paragraph(formatStationHistory(input(over), IMPERIAL_PREFERENCES), 'Totals')).toBe(
      '**Totals:** precipitation 1.00 in · warmest high 55°F (Feb 1) · coldest low 19°F (Feb 1)'
    );
    expect(metric(over)).not.toMatch(/^\|/m);
  });

  it('names the year of an extreme when the range has its month and day twice', () => {
    const tableDates = Array.from({ length: 366 }, (_, i) => new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10));
    const totals = (warmest: number): string => {
      const days = tableDates.map((date, i) => day(date, i === warmest ? 13 : 5, i === 40 ? -7 : -1, 0));
      return paragraph(metric({ requestedDays: 366, tableDates, precip: undefined, temperature: at({ days }) }), 'Totals') ?? '';
    };
    expect(totals(0)).toBe('**Totals:** warmest high 13°C (Jan 1, 2025) · coldest low -7°C (Feb 10)');
    expect(totals(365)).toBe('**Totals:** warmest high 13°C (Jan 1, 2026) · coldest low -7°C (Feb 10)');
  });

  it('above 31 requested days prints no row, and explains a trace only when the word stands there', () => {
    const long = { requestedDays: 32, temperature: undefined };
    const some = metric(long);
    expect(some).toContain('Daily rows are shown for ranges up to 31 days.');
    expect(some).not.toMatch(/^\|/m);
    expect(some).not.toContain('trace');
    const alone = metric({ ...long, precip: at({ days: [day('2025-12-21', null, null, TRACE)] }) });
    expect(paragraph(alone, 'Totals')).toBe('**Totals:** precipitation trace over 1 of 2 days');
    expect(alone).toContain(`*${TRACE_NOTE}*`);
    expect(metric({ requestedDays: 31 })).toMatch(/^\| 2025-12-21/m);
  });

  it('takes the earlier day of a tie and adds raw millimetres', () => {
    const days = [day('2025-12-21', 5, 1, 0.04), day('2025-12-22', 5, 1, 0.04)];
    expect(paragraph(metric({ temperature: at({ days }), precip: at({ days }) }), 'Totals')).toBe(
      '**Totals:** precipitation 0.1 mm · warmest high 5°C (Dec 21) · coldest low 1°C (Dec 21)'
    );
  });

  it('is empty when no product has a value on a table date', () => {
    const none = at({ days: [day('2025-12-19', 5, 1, 1), day('2025-12-21', null, null, null)] });
    expect(metric({ temperature: none, precip: none })).toBe('');
    expect(metric({ temperature: undefined, precip: undefined })).toBe('');
  });

  it('tells the country what is printed', () => {
    const seen: StationHistoryShown[] = [];
    const notes = (shown: StationHistoryShown): { hours: string[]; later: string[] } => {
      seen.push(shown);
      return { hours: [], later: [] };
    };
    metric({ notes, temperature: at({ days: [day('2025-12-21', null, 1, null), day('2025-12-30', 1, 1, 1)] }) });
    metric({ notes, temperature: undefined });
    expect(seen).toEqual([
      { temperatureLabel: 'Low', temperatureDates: ['2025-12-21'], precipDates: ['2025-12-21', '2025-12-22'] },
      { temperatureDates: [], precipDates: ['2025-12-21', '2025-12-22'] }
    ]);
  });
});

describe('formatStationHistory: estimated values and small amounts', () => {
  const ESTIMATED_NOTE = '† estimated, not measured.';
  const DATES = ['2025-12-21', '2025-12-22', '2025-12-23'];
  const table = (days: StationHistoryDay[], over: Partial<StationHistoryInput> = {}, prefs = METRIC_PREFERENCES): string =>
    formatStationHistory(
      input({ temperature: at({ days }), precip: at({ days }), tableDates: DATES, requestedDays: 3, estimatedNote: ESTIMATED_NOTE, ...over }),
      prefs
    );
  const plain = (): StationHistoryDay[] => [day('2025-12-21', 5, 1, 2), day('2025-12-22', 9, 4, 0), day('2025-12-23', 7, 3, 1)];
  /** The three ordinary days with some fields changed on one of them. */
  const with1 = (index: number, over: Partial<StationHistoryDay>): string =>
    table(plain().map((entry, i) => (i === index ? { ...entry, ...over } : entry)));
  const rows = (text: string): string[] => text.match(/^\| 20.*/gm) ?? [];

  it.each<[string, number, Partial<StationHistoryDay>, string, string]>([
    ['a high alone', 0, { estimatedHigh: true }, '| 2025-12-21 | 5°C† | 1°C | 2.0 mm |',
      '**Totals:** precipitation 3.0 mm · warmest high 9°C (Dec 22) · coldest low 1°C (Dec 21)'],
    ['the warmest high', 1, { estimatedHigh: true }, '| 2025-12-22 | 9°C† | 4°C | 0.0 mm |',
      '**Totals:** precipitation 3.0 mm · warmest high 9°C† (Dec 22) · coldest low 1°C (Dec 21)'],
    ['the coldest low', 0, { estimatedLow: true }, '| 2025-12-21 | 5°C | 1°C† | 2.0 mm |',
      '**Totals:** precipitation 3.0 mm · warmest high 9°C (Dec 22) · coldest low 1°C† (Dec 21)'],
    ['an amount', 2, { estimatedPrecip: true }, '| 2025-12-23 | 7°C | 3°C | 1.0 mm† |',
      '**Totals:** precipitation 3.0 mm† · warmest high 9°C (Dec 22) · coldest low 1°C (Dec 21)'],
    ['an amount of 0', 1, { estimatedPrecip: true }, '| 2025-12-22 | 9°C | 4°C | 0.0 mm† |',
      '**Totals:** precipitation 3.0 mm† · warmest high 9°C (Dec 22) · coldest low 1°C (Dec 21)'],
    ['a trace', 1, { trace: true, estimatedPrecip: true }, '| 2025-12-22 | 9°C | 4°C | trace† |',
      '**Totals:** precipitation 3.0 mm† · warmest high 9°C (Dec 22) · coldest low 1°C (Dec 21)']
  ])('marks %s, and the total or extreme that uses it', (_name, index, over, row, totals) => {
    const text = with1(index, over);
    expect(rows(text)[index]).toBe(row);
    expect(paragraph(text, 'Totals')).toBe(totals);
    expect(text.split('†').length - 1).toBe(row.split('†').length + totals.split('†').length - 1);
    expect(text).toContain(`\n\n*${ESTIMATED_NOTE}*\n\n`);
  });

  it('puts the note after the trace note and before the later ones', () => {
    const parts = with1(1, { trace: true, estimatedPrecip: true }).split('\n\n');
    const place = (needle: string): number => parts.findIndex((part) => part.includes(needle));
    expect(place(ESTIMATED_NOTE)).toBe(place(TRACE_NOTE) + 1);
    expect(place('Values from Dec 21')).toBe(place(ESTIMATED_NOTE) + 1);
  });

  it('has no note without a mark, and none for a mark that is not shown', () => {
    expect(table(plain())).not.toContain('†');
    // No value to mark, and a day outside the table.
    const hidden = [...plain(), { ...day('2025-12-24', 20, -20, 9), estimatedHigh: true, estimatedLow: true, estimatedPrecip: true }];
    hidden[1] = { ...day('2025-12-22', null, 4, null), estimatedHigh: true, estimatedPrecip: true };
    expect(table(hidden)).not.toContain('†');
  });

  it('gives a tie the mark of its earlier day', () => {
    const tie = (marked: number): string => {
      const days = plain().map((entry, i) => ({ ...entry, high: 6, low: 2, estimatedHigh: i === marked, estimatedLow: i === marked }));
      return paragraph(table(days, { precip: undefined }), 'Totals') ?? '';
    };
    expect(tie(0)).toBe('**Totals:** warmest high 6°C† (Dec 21) · coldest low 2°C† (Dec 21)');
    expect(tie(1)).toBe('**Totals:** warmest high 6°C (Dec 21) · coldest low 2°C (Dec 21)');
  });

  it('marks the totals of a long range, before the date and before the day count', () => {
    const tableDates = Array.from({ length: 40 }, (_, i) => new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10));
    const days = tableDates.slice(0, 39).map((date, i): StationHistoryDay => ({
      ...day(date, i === 35 ? 13 : 5, i === 36 ? -7 : 1, i === 37 ? 4 : 0),
      estimatedHigh: i === 35,
      estimatedLow: i === 36,
      estimatedPrecip: i === 37
    }));
    const text = table(days, { tableDates, requestedDays: 40 });
    expect(rows(text)).toEqual([]);
    expect(paragraph(text, 'Totals')).toBe(
      '**Totals:** precipitation 4.0 mm† over 39 of 40 days · warmest high 13°C† (Feb 5) over 39 of 40 days · coldest low -7°C† (Feb 6) over 39 of 40 days'
    );
    expect(text).toContain(`*${ESTIMATED_NOTE}*`);
    const unused = days.map((entry, i) => ({ ...entry, estimatedHigh: i === 3, estimatedLow: i === 3, estimatedPrecip: false }));
    expect(table(unused, { tableDates, requestedDays: 40 })).not.toContain('†');
  });

  it.each<[string, number[], number[], string, string]>([
    ['two traces of 0.02 mm', [0.02, 0.02], [], 'trace', 'trace'],
    ['three of 0.02 mm', [0.02, 0.02, 0.02], [], '0.1 mm', 'trace'],
    ['two of 0.03 mm', [0.03, 0.03], [], '0.1 mm', 'trace'],
    ['a trace and a dry day', [0.03], [0], 'trace', 'trace'],
    ['a trace beside a real amount: the raw sum', [0.03], [0.93], '1.0 mm', '0.04 in'],
    ['a trace of 0 beside a real amount', [0], [0.93], '0.9 mm', '0.04 in'],
    // No other test may print as the word: this one has an amount that is no trace.
    ['a trace beside a small amount that is none', [0], [0.02], '<0.1 mm', '<0.01 in']
  ])('totals %s', (_name, traces, amounts, metricTotal, imperialTotal) => {
    const days = [...traces, ...amounts].map((mm, i): StationHistoryDay => ({ ...day(DATES[i] ?? '', null, null, mm), trace: i < traces.length }));
    const count = days.length < 3 ? ` over ${days.length} of 3 days` : '';
    const total = (prefs: typeof METRIC_PREFERENCES): string | undefined => paragraph(table(days, { temperature: undefined }, prefs), 'Totals');
    expect(total(METRIC_PREFERENCES)).toBe(`**Totals:** precipitation ${metricTotal}${count}`);
    expect(total(IMPERIAL_PREFERENCES)).toBe(`**Totals:** precipitation ${imperialTotal}${count}`);
  });
});

describe('days and coverage', () => {
  const at0 = (time: string): number => Date.parse(`2026-12-28T${time}Z`);

  it('ends the table at yesterday, and reads only real dates', () => {
    expect(stationHistoryTableDates('2026-12-26', '2026-12-28', at0('00:00:00'))).toEqual(['2026-12-26', '2026-12-27']);
    expect(stationHistoryTableDates('2026-12-28', '2026-12-28', at0('23:59:59'))).toEqual([]);
    expect(isoDayNumber('1970-01-02')).toBe(1);
    expect(isoDayNumber('2026-02-29')).toBeUndefined();
    expect(isoDayNumber('2026-2-2')).toBeUndefined();
  });

  it('makes yesterday due from the hour on', () => {
    expect(lastDueDate(at0('15:59:59'), 16)).toBe('2026-12-26');
    expect(lastDueDate(at0('16:00:00'), 16)).toBe('2026-12-27');
  });

  it('asks for 80 % of the due days, the high for temperature', () => {
    const dates = ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25'];
    const some = (n: number): StationHistoryDay[] => dates.slice(0, n).map((date) => day(date, 1, null, 0));
    const covered = (days: StationHistoryDay[], product: 'temperature' | 'precip', due: string): boolean =>
      hasStationHistoryCoverage(days, product, dates, due);
    expect(STATION_HISTORY_MIN_COVERAGE).toBe(0.8);
    expect(covered(some(4), 'temperature', '2026-12-25')).toBe(true);
    expect(covered(some(3), 'temperature', '2026-12-25')).toBe(false);
    expect(covered(some(4), 'precip', '2026-12-25')).toBe(true);
    // A day that is not due yet does not count, either way.
    expect(covered(some(4), 'precip', '2026-12-24')).toBe(true);
    expect(covered([day('2026-12-25', 1, 1, 1)], 'precip', '2026-12-21')).toBe(false);
    // No day due: one value is enough, and none is not.
    expect(covered([day('2026-12-25', 1, 1, null)], 'temperature', '2026-12-20')).toBe(true);
    expect(covered([day('2026-12-25', 1, 1, null)], 'precip', '2026-12-20')).toBe(false);
    // Lows alone are no temperature.
    expect(covered(dates.map((date) => day(date, null, 1, null)), 'temperature', '2026-12-25')).toBe(false);
  });
});

describe('limits', () => {
  it('has the settled values', () => {
    expect([STATION_HISTORY_RADIUS_KM, STATION_HISTORY_ELEVATION_LIMIT_M, STATION_HISTORY_MAX_ROWS_SHOWN]).toEqual([25, 200, 31]);
  });

  it('calls half a kilometre a move', () => {
    expect(STATION_HISTORY_MOVED_KM).toBe(0.5);
  });

  it('keeps the stations in reach, nearest first, then by number', () => {
    // One degree of latitude is 111.19 km on the sphere the distance is computed on.
    const north = (stationId: string, km: number): { stationId: string; latitude: number; longitude: number } => ({
      stationId,
      latitude: 50 + km / 111.195,
      longitude: 10
    });
    const found = stationsInReach([north('4', 25.1), north('3', 24.9), north('2', 5), north('1', 5), { stationId: '9', latitude: NaN, longitude: 10 }], 50, 10);
    expect(found.map(({ station }) => station.stationId)).toEqual(['1', '2', '3']);
    expect(found[0]?.distanceKm).toBeCloseTo(5, 1);
  });

  it('measures the distance from west to east too', () => {
    const east = (stationId: string, longitude: number): { stationId: string; latitude: number; longitude: number } => ({ stationId, latitude: 50, longitude });
    const found = stationsInReach([east('1', 10.3), east('2', 10.4)], 50, 10);
    expect(found.map(({ station }) => station.stationId)).toEqual(['1']);
    expect(found[0]?.distanceKm).toBeCloseTo(21.44, 1);
  });

  it('lets 200 m pass, either way, and 201 m not', () => {
    expect([300, 700, 299, 701].map((station) => isNearElevation(station, 500))).toEqual([true, true, false, false]);
  });

  it('drops what cannot be', () => {
    expect(plausibleHighLow(50, -70)).toEqual({ high: 50, low: -70 });
    expect(plausibleHighLow(50.1, -70.1)).toEqual({ high: null, low: null });
    expect(plausibleHighLow(1, 2)).toEqual({ high: null, low: null });
    expect(plausibleHighLow(2, 2)).toEqual({ high: 2, low: 2 });
    expect(plausibleHighLow(-999, 2)).toEqual({ high: null, low: 2 });
    expect(plausibleHighLow(undefined, null)).toEqual({ high: null, low: null });
    expect([0, 500, 500.1, -0.1, undefined, null, NaN].map(plausibleAmount)).toEqual([0, 500, null, null, null, null, null]);
    expect(Object.is(plausibleAmount(-0), 0)).toBe(true);
  });
});
