/**
 * The highest level on record in the block of an English river gauge (`readHighestOnRecord`, `highestOnRecordLine`).
 *
 * Raw bodies go through the real `EnvironmentAgencyService` and the real handler; only the HTTP client's `get` is
 * replaced (G286). Limits, names and texts are literals (G160). The clock is fixed.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleGetRiverConditions } from '../../src/handlers/riverConditionsHandler.js';
import { EnvironmentAgencyService } from '../../src/services/environmentAgency.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { EAStation } from '../../src/types/environmentAgency.js';
import { readHighestOnRecord } from '../../src/utils/eaGauges.js';
import { Cache } from '../../src/utils/cache.js';
import { logger } from '../../src/utils/logger.js';
import { textOf } from '../helpers/toolResult.js';

const NOW = Date.parse('2026-12-27T12:00:00Z');
const CORE = 'http://environment.data.gov.uk/flood-monitoring/def/core';

interface Gauge {
  /** Level now, metres. */
  level?: number;
  qualifier?: string;
  dateTime?: string;
  /** Another measure of the same station, with its reading. */
  second?: { qualifier: string; unitName: string; value: number; dateTime?: string };
  scale?: Record<string, unknown> | string;
  detail?: Record<string, unknown>;
  detailFails?: boolean;
}

/** A gauge like the one at York: range 0.4 to 2.25 m, scale to 5 m. */
const SCALE = {
  typicalRangeLow: 0.4,
  typicalRangeHigh: 2.25,
  scaleMax: 5,
  highestRecent: { value: 3.1, dateTime: '2024-01-04T09:00:00' },
  maxOnRecord: { value: 3.58, dateTime: '2015-12-27T23:45:00' }
};
const scale = (fields: Record<string, unknown>): Record<string, unknown> => ({ ...SCALE, ...fields });

function serviceFor(gauge: Gauge): EnvironmentAgencyService {
  const { level = 1.2, qualifier = 'Stage', dateTime = '2026-12-27T11:45:00Z', second, detailFails = false } = gauge;
  const measures = [{ '@id': 'm-0', qualifier, unitName: 'm', parameter: 'level' }];
  const readings: Array<{ measure: string; dateTime: string; value: number }> = [{ measure: 'm-0', dateTime, value: level }];
  if (second) {
    measures.push({ '@id': 'm-1', qualifier: second.qualifier, unitName: second.unitName, parameter: 'level' });
    readings.push({ measure: 'm-1', dateTime: second.dateTime ?? dateTime, value: second.value });
  }
  const station = { notation: 'L2407', riverName: 'River Ouse', label: 'York', lat: 52.5, long: -1.45, measures };
  const service = new EnvironmentAgencyService();
  const get = vi.fn(async (url: string) => {
    if (url.endsWith('/id/stations')) return { data: { items: [station] } };
    if (url.endsWith('/data/readings')) return { data: { items: readings } };
    if (detailFails) throw Object.assign(new Error('down'), { isAxiosError: true, code: 'ECONNABORTED' });
    return { data: { items: { ...station, dateOpened: '1987-04-01', stageScale: gauge.scale ?? SCALE, ...gauge.detail } } };
  });
  (service as unknown as { client: { get: typeof get } }).client.get = get;
  return service;
}

async function report(gauge: Gauge, units: 'metric' | 'imperial' = 'metric'): Promise<string> {
  const result = await handleGetRiverConditions(
    { latitude: 52.5, longitude: -1.5, source: 'ea', units },
    {} as NOAAService,
    {} as LocationStore,
    {} as GeocodingService,
    {} as OpenMeteoService,
    undefined,
    serviceFor(gauge)
  );
  expect(result.isError).toBeUndefined();
  return textOf(result);
}
const recordLine = (text: string): string | undefined => text.split('\n').find((line) => line.includes('Highest on record'));

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const PAST = 'A past high and not a flood level: flooding can start well below it';
const REACHED = 'The level above is at or above this record, which may not be up to date';

describe('the line', () => {
  it.each([
    ['metric', '- **Highest on record:** 3.58 m on 27 December 2015 (gauge opened in 1987). ' + PAST],
    ['imperial', '- **Highest on record:** 11.75 ft on 27 December 2015 (gauge opened in 1987). ' + PAST]
  ] as const)('stands directly after the range, and every other line stays: %s', async (units, expected) => {
    const text = await report({}, units);
    const lines = text.split('\n');
    const at = lines.indexOf(expected);
    expect(at).toBeGreaterThan(0);
    expect(lines[at - 1]).toBe('- **Against typical range:** within the published typical range');
    expect(lines[at + 1]).toBe('');
    // Without a record the answer is the same, less this one line.
    const without = await report({ scale: scale({ maxOnRecord: undefined }) }, units);
    expect(without).not.toContain('on record');
    expect(text.replace(`${expected}\n`, '')).toBe(without);
  });

  it('is there with only the top of the range', async () => {
    expect(recordLine(await report({ scale: scale({ typicalRangeLow: undefined }) }))).toContain('3.58 m on 27 December 2015');
  });

  it.each([
    ['above the record', 3.6],
    ['equal to it', 3.58],
    ['equal to it as displayed only', 3.576]
  ])('has the other ending when the level is %s', async (_name, level) => {
    expect(recordLine(await report({ level }))).toBe(
      `- **Highest on record:** 3.58 m on 27 December 2015 (gauge opened in 1987). ${REACHED}`
    );
  });

  it('keeps the normal ending just below the record as displayed', async () => {
    expect(recordLine(await report({ level: 3.574 }))).toContain(PAST);
  });

  it.each([
    ['opened after the record', { dateOpened: '2022-05-01' }, '2007-06-25T10:00:00', '25 June 2007'],
    ['opened later in the year of the record', { dateOpened: '2007-06-26' }, '2007-06-25T10:00:00', '25 June 2007'],
    ['no opening date', { dateOpened: undefined }, '2007-06-25', '25 June 2007'],
    ['an opening date that does not exist', { dateOpened: '1987-02-30' }, '2007-06-25', '25 June 2007'],
    ['an opening date that is no string', { dateOpened: 1987 }, '2007-06-25', '25 June 2007']
  ])('does not state a start: %s', async (_name, detail, dateTime, day) => {
    const text = await report({ detail, scale: scale({ maxOnRecord: { value: 3.58, dateTime } }) });
    expect(recordLine(text)).toBe(`- **Highest on record:** 3.58 m on ${day} (start of the record not stated). ${PAST}`);
  });

  it('gives the year for a gauge that opened on the day of the record', async () => {
    const text = await report({ detail: { dateOpened: '2015-12-27' } });
    expect(recordLine(text)).toContain('(gauge opened in 2015)');
  });

  it('gives the date as published, with no time zone', async () => {
    const text = await report({ scale: scale({ maxOnRecord: { value: 3.58, dateTime: '2016-01-01T00:15:00+01:00' } }) });
    expect(recordLine(text)).toContain('on 1 January 2016 ');
  });
});

describe('a recent high that is above the record and later', () => {
  const later = (fields: Record<string, unknown> = {}) => scale({ highestRecent: { value: 3.7, dateTime: '2026-12-26T09:00:00', ...fields } });
  const START = '- **Highest on record:** 3.58 m on 27 December 2015 (gauge opened in 1987).';
  const LATER = ' The Agency also has a later and higher level: 3.70 m on 26 December 2026.';

  it.each([
    ['metric', 1.2, START + LATER + ' ' + PAST],
    ['metric', 3.6, START + LATER + ' The level above is at or above the record of 3.58 m, which may not be up to date'],
    ['metric', 3.8, START + LATER + ' The level above is at or above the record of 3.58 m, which may not be up to date'],
    ['imperial', 1.2, '- **Highest on record:** 11.75 ft on 27 December 2015 (gauge opened in 1987). The Agency also has a later and higher level: 12.14 ft on 26 December 2026. ' + PAST]
  ] as const)('is named beside the record: %s, level %d m', async (units, level, line) => {
    expect(recordLine(await report({ level, scale: later() }, units))).toBe(line);
  });

  it('is named when it is of a year ago', async () => {
    expect(recordLine(await report({ scale: later({ dateTime: '2025-12-27T09:00:00' }) }))).toContain('3.70 m on 27 December 2025');
  });

  it('is not named when both are displayed the same', async () => {
    expect(recordLine(await report({ scale: later({ value: 3.582 }) }))).toBe(`${START} ${PAST}`);
    expect(recordLine(await report({ level: 3.8, scale: later({ value: 3.582 }) }))).toBe(`${START} ${REACHED}`);
  });

  it.each<[string, Record<string, unknown>]>([
    ['of the same date', { dateTime: '2015-12-27T23:59:00' }],
    ['older', { dateTime: '2012-06-23T09:30:00' }],
    ['without a date', { dateTime: undefined }],
    ['with a date that does not exist', { dateTime: '2026-11-31T09:00:00' }],
    ['dated tomorrow', { dateTime: '2026-12-28T00:00:00' }],
    ['of a year and a day ago', { dateTime: '2025-12-26T09:00:00' }],
    ['over 1.5 times the scale', { value: 7.51 }]
  ])('takes the line away when it is %s', async (_name, fields) => {
    expect(recordLine(await report({ scale: later(fields) }))).toBeUndefined();
  });
});

describe('no line', () => {
  it('for a record dated after today, by the date in Great Britain', async () => {
    const dated = (dateTime: string) => ({ dateTime: '2026-07-10T23:15:00Z', scale: scale({ highestRecent: undefined, maxOnRecord: { value: 3.58, dateTime } }) });
    // 00:20 on 11 July in London.
    vi.setSystemTime(Date.parse('2026-07-10T23:20:00Z'));
    expect(recordLine(await report(dated('2026-07-11T00:10:00')))).toContain('on 11 July 2026');
    expect(recordLine(await report(dated('2026-07-12T00:10:00')))).toBeUndefined();
  });

  it.each<[string, Gauge]>([
    ['a downstream level', { qualifier: 'Downstream Stage' }],
    ['a station that also measures the tide', { second: { qualifier: 'Tidal Level', unitName: 'mAOD', value: 2.1 } }],
    ['a station that the Agency classes as coastal', { detail: { type: [`${CORE}/Coastal`, `${CORE}/Station`] } }],
    ['a reading ahead of the clock', { dateTime: '2026-12-27T12:30:00Z' }],
    ['a reading passed over', { level: 4000, second: { qualifier: 'Stage', unitName: 'mASD', value: 1.3 } }]
  ])('beside a level that is not compared with the range: %s', async (_name, gauge) => {
    const text = await report(gauge);
    expect(text).toContain('### River Ouse');
    expect(text).toContain('- **Level:** ');
    expect(text).not.toContain('Against typical range');
    expect(text).not.toContain('on record');
  });

  it.each<[string, Record<string, unknown>]>([
    ['below the top of the range', { typicalRangeHigh: 3.2, highestRecent: { value: 1.2 }, maxOnRecord: { value: 1.491, dateTime: '2012-07-07T10:00:00' } }],
    ['older than a higher recent level', { scaleMax: 12, highestRecent: { value: 11.511 }, maxOnRecord: { value: 11.038, dateTime: '2013-01-01' } }],
    ['far above the scale', { scaleMax: 6, typicalRangeHigh: 3.57, maxOnRecord: { value: 11.5, dateTime: '2013-01-01' } }],
    ['a little over 1.5 times the scale', { scaleMax: 3, maxOnRecord: { value: 4.51, dateTime: '2013-01-01' } }],
    ['no top of the range', { typicalRangeHigh: undefined }],
    ['a date that does not exist', { maxOnRecord: { value: 3.58, dateTime: '2015-11-31T10:00:00' } }],
    ['no date', { maxOnRecord: { value: 3.58 } }],
    ['a value that is a string', { maxOnRecord: { value: '3.58', dateTime: '2015-12-27' } }],
    ['a value that is null', { maxOnRecord: { value: null, dateTime: '2015-12-27' } }],
    ['a record that is a URL', { maxOnRecord: 'http://environment.data.gov.uk/x' }]
  ])('for a record that is %s', async (_name, fields) => {
    const text = await report({ scale: scale(fields) });
    expect(text).toContain('- **Against typical range:** ');
    expect(text).not.toContain('on record');
  });

  it('when the record is displayed equal to the top of the range: in feet here, not in metres', async () => {
    // 2.2545 m and 2.2555 m: 2.25 m and 2.26 m, but 7.40 ft both.
    const near = { scale: scale({ typicalRangeHigh: 2.2545, highestRecent: undefined, maxOnRecord: { value: 2.2555, dateTime: '2015-12-27' } }) };
    const metric = await report(near);
    expect(metric).toContain('to 2.25 m\n');
    expect(recordLine(metric)).toContain('2.26 m on 27 December 2015');
    const imperial = await report(near, 'imperial');
    expect(imperial).toContain('to 7.40 ft\n');
    expect(recordLine(imperial)).toBeUndefined();
  });

  it('when the detail could not be read, and the present line stands', async () => {
    const text = await report({ detailFails: true });
    expect(text).toContain(
      "- **Against typical range:** not checked — the Environment Agency's typical range for this gauge could not be retrieved"
    );
    expect(text).not.toContain('on record');
  });
});

describe('the record that is read', () => {
  const read = (fields: Record<string, unknown>) =>
    readHighestOnRecord({ dateOpened: '1987-04-01', stageScale: scale(fields) } as unknown as EAStation);
  const FOUND = { value: 3.58, date: '2015-12-27', openedYear: 1987 };

  it.each([
    ['a record of exactly 1.5 times the scale', { scaleMax: 2.5, maxOnRecord: { value: 3.75, dateTime: '2015-12-27' } }, { ...FOUND, value: 3.75 }],
    ['a scale of 0', { scaleMax: 0 }, FOUND],
    ['no scale', { scaleMax: undefined }, FOUND],
    ['a scale that is text', { scaleMax: '2' }, FOUND],
    ['a recent level equal to the record', { highestRecent: { value: 3.58 } }, FOUND],
    ['a recent level that is a URL', { highestRecent: 'http://environment.data.gov.uk/x' }, FOUND],
    ['a recent level that is text', { highestRecent: { value: '9.9' } }, FOUND]
  ])('stands with %s', (_name, fields, expected) => {
    expect(read(fields)).toEqual(expected);
  });

  it.each([['a URL', 'http://environment.data.gov.uk/x'], ['null', null], ['nothing', undefined]])('is none for a scale that is %s', (_name, stageScale) => {
    expect(readHighestOnRecord({ stageScale } as unknown as EAStation)).toBeUndefined();
  });

  it('is none without a top of the range, so none is kept', () => {
    expect(read({ typicalRangeHigh: undefined })).toBeUndefined();
    expect(read({ typicalRangeHigh: '2.25' })).toBeUndefined();
  });

  it('is never read from the downstream scale', () => {
    expect(readHighestOnRecord({ downstageScale: SCALE, stageScale: scale({ maxOnRecord: undefined }) } as unknown as EAStation)).toBeUndefined();
  });
});

describe('what is kept for 24 hours', () => {
  const kept = async (gauge: Gauge) => {
    const service = serviceFor(gauge);
    const returned = await service.getStationDetail('L2407');
    const cached = (service as unknown as { cache: Cache }).cache.get(Cache.generateKey('ea', 'station', 'L2407'));
    expect(cached).toEqual(returned);
    return returned;
  };

  it('is the record, and neither a current reading nor the recent high', async () => {
    const stored = await kept({ detail: { measures: [{ '@id': 'm-0', latestReading: { value: 1.234, dateTime: '2026-12-27T11:45:00Z' } }] } });
    expect(stored).toEqual({
      typicalRangeLow: 0.4,
      typicalRangeHigh: 2.25,
      scaleMax: 5,
      highestOnRecord: { value: 3.58, date: '2015-12-27', openedYear: 1987 }
    });
    expect(JSON.stringify(stored)).not.toMatch(/1\.234|3\.1|2024/);
  });

  it('has no key for a record when there is none', async () => {
    expect(Object.keys((await kept({ scale: scale({ maxOnRecord: undefined }) }))!)).not.toContain('highestOnRecord');
  });

  it('is what it was for a station with no typical range', async () => {
    const none = { typicalRangeLow: undefined, typicalRangeHigh: undefined };
    expect(await kept({ scale: scale(none) })).toBeNull();
    expect(await kept({ scale: scale(none), detail: { type: `${CORE}/Coastal` } })).toEqual({ coastal: true });
  });
});
