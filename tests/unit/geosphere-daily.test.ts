/**
 * The daily station values of GeoSphere Austria, pure half (`src/utils/geosphereDaily.ts`): the list, the choice of
 * stations and the values. The bodies were recorded on 2026-12-28 (`tests/fixtures/geosphere-daily/README.md`).
 */

import { describe, expect, it } from 'vitest';
import {
  GEOSPHERE_DAILY_LIST_UNUSABLE_MESSAGE,
  GEOSPHERE_DAILY_UNUSABLE_MESSAGE,
  geosphereDailyParams,
  geosphereDaysParser,
  isGeosphereStationId,
  limitGeosphereCandidates,
  listGeosphereCandidates,
  parseGeosphereDailyStations,
  type GeosphereDay
} from '../../src/utils/geosphereDaily.js';
import {
  geosphereAnswer,
  madeAnswer,
  madeEntry,
  recordedEntries,
  stationListOf,
  type GeosphereAnswer,
  type GeosphereEntry
} from '../helpers/geosphereDailyFixture.js';

const LIST = parseGeosphereDailyStations(stationListOf(recordedEntries()));
const JANUARY = { stationIds: ['105', '5904', '5925', '5963'], startDate: '2025-01-01', endDate: '2025-01-10' };
const DECEMBER = { stationIds: ['5901', '5904', '5925', '4115'], startDate: '2026-11-19', endDate: '2026-12-28' };
const january = (body: unknown = geosphereAnswer('vienna-2025-01')): Map<string, GeosphereDay[]> => geosphereDaysParser(JANUARY)(body);

describe('parseGeosphereDailyStations', () => {
  it('keeps the individual stations with a height, and counts every readable entry', () => {
    expect(LIST.readable).toBe(1_116);
    const byId = new Map(LIST.stations.map((station) => [station.stationId, station]));
    expect(byId.get('5904')).toEqual({
      stationId: '5904',
      name: 'Wien Hohe Warte',
      latitude: 48.24861,
      longitude: 16.35639,
      elevationM: 198,
      fromDay: Date.UTC(1934, 6, 1) / 86_400_000,
      toDay: Date.UTC(2100, 11, 31) / 86_400_000
    });
    // The combined series of the same place, and a station with no height.
    expect(byId.has('105')).toBe(false);
    expect(byId.has('11808')).toBe(false);
    expect(byId.has('11807')).toBe(true);
  });

  it('leaves out an entry that cannot be read', () => {
    const broken: Array<Partial<GeosphereEntry>> = [
      { type: 'OTHER' }, { id: '7' }, { id: -1 }, { id: 1.5 }, { id: 1_000_000_000 }, { lat: null }, { lon: 181 },
      { valid_from: null }, { valid_to: '2025-02-30T00:00:00+00:00' }, { valid_to: '2025-02-20' }, { valid_to: '2025-02-20T24:00:00+00:00' }
    ];
    for (const over of broken) {
      const { readable, stations } = parseGeosphereDailyStations(stationListOf([madeEntry(7, over)], 600));
      expect([readable, stations.length]).toEqual([599, 599]);
    }
    for (const over of [{ altitude: null }, { altitude: '400' }, { altitude: 99_999 }]) {
      const { readable, stations } = parseGeosphereDailyStations(stationListOf([madeEntry(7, over)], 600));
      expect([readable, stations.length]).toEqual([600, 599]);
    }
    const twice = parseGeosphereDailyStations(stationListOf([madeEntry(7), madeEntry(7, { type: 'COMBINED' }), madeEntry(8)], 600));
    expect([twice.readable, twice.stations.some((station) => station.stationId === '7')]).toEqual([598, false]);
    expect(parseGeosphereDailyStations(stationListOf([madeEntry(0), madeEntry(999_999_999)], 600)).stations.slice(0, 2).map((s) => s.stationId))
      .toEqual(['0', '999999999']);
  });

  it('takes 500 readable entries of both types and refuses 499', () => {
    const combined = Array.from({ length: 300 }, (_, i) => madeEntry(i + 1, { type: 'COMBINED' }));
    expect(parseGeosphereDailyStations(stationListOf(combined, 500))).toMatchObject({ readable: 500 });
    expect(() => parseGeosphereDailyStations(stationListOf(combined, 499))).toThrow(new Error(GEOSPHERE_DAILY_LIST_UNUSABLE_MESSAGE));
  });

  it.each<[string, unknown]>([
    ['nothing', undefined],
    ['a text', '<html></html>'],
    ['no list', {}],
    ['a list with 10,001 entries', stationListOf([], 10_001)],
    ['an array', [madeEntry(1)]]
  ])('refuses %s', (_name, body) => {
    expect(() => parseGeosphereDailyStations(body)).toThrow(new Error(GEOSPHERE_DAILY_LIST_UNUSABLE_MESSAGE));
  });
});

describe('the choice of stations', () => {
  const choose = (latitude: number, longitude: number, elevationM: number, startDate: string, endDate = startDate): string[] =>
    limitGeosphereCandidates(listGeosphereCandidates(LIST.stations, latitude, longitude, startDate, endDate), elevationM).map(
      ({ station }) => station.stationId
    );

  it('Hohe Warte: the four nearest with a period in the range, never the combined one at the same place', () => {
    expect(choose(48.2486, 16.3564, 198, '2025-01-01', '2025-01-10')).toEqual(['5904', '5935', '5925', '4115']);
    // Both had begun in 1955, and nothing in the list says that 5904 has no value then.
    expect(choose(48.2486, 16.3564, 198, '1955-06-08').slice(0, 2)).toEqual(['5901', '5904']);
  });

  it('Innsbruck: no station without a height and no summit, and neither uses up a place', () => {
    const december = choose(47.2692, 11.4041, 574, '2026-12-10');
    expect(december).toEqual(['11807', '11805', '11803', '11804']);
  });

  it('Sonnblick: the station of the summit, and no valley one', () => {
    expect(choose(47.0541, 12.9583, 3_105, '2025-01-01')).toEqual(['15411']);
    expect(choose(47.0541, 12.9583, 1_700, '2025-01-01')).toEqual(['15430']);
  });

  it('counts the first and the last listed day', () => {
    const list = parseGeosphereDailyStations(
      stationListOf([madeEntry(7, { lat: 47, lon: 15, valid_from: '1950-03-01T00:00:00+00:00', valid_to: '1960-03-31T23:59:59+00:00' })], 500)
    ).stations;
    const ids = (from: string, to: string): number => listGeosphereCandidates(list, 47, 15, from, to).length;
    expect([ids('1950-02-01', '1950-02-28'), ids('1950-02-01', '1950-03-01'), ids('1960-03-31', '1960-04-30'), ids('1960-04-01', '1960-04-30')])
      .toEqual([0, 1, 1, 0]);
    expect(listGeosphereCandidates(list, 47, 15, 'soon', '1950-04-01')).toEqual([]);
  });
});

describe('geosphereDailyParams', () => {
  it('names the six lists, the sorted numbers and the dates, and nothing else', () => {
    expect(geosphereDailyParams({ stationIds: ['5925', '105'], startDate: '2025-01-01', endDate: '2025-01-10' })).toEqual({
      parameters: 'tlmax,tlmin,rr,tlmax_flag,tlmin_flag,rr_flag',
      station_ids: '105,5925',
      start: '2025-01-01',
      end: '2025-01-10'
    });
  });

  it('takes digits only as a number', () => {
    expect(['5904', '123456789', '1234567890', '', '59 04', '../1', 5904].map(isGeosphereStationId)).toEqual([true, true, false, false, false, false, false]);
  });
});

describe('geosphereDaysParser: the values', () => {
  it('Hohe Warte, 1 to 10 January 2025: highs, lows, amounts, traces and dry days', () => {
    const days = january().get('5904') ?? [];
    expect(days.map((day) => day.date)).toEqual(Array.from({ length: 10 }, (_, i) => `2025-01-${String(i + 1).padStart(2, '0')}`));
    expect(days.map((day) => day.high)).toEqual([-2.3, -0.5, 4.2, 3.2, 0.6, 2.8, 6.3, 10.0, 7.7, 8.7]);
    expect(Math.min(...days.map((day) => day.low as number))).toBe(-4.0);
    expect(days[1]?.low).toBe(-4.0);
    expect(days.filter((day) => (day.precipMm ?? 0) > 0).map((day) => day.precipMm)).toEqual([3.3, 0.1, 3.7, 0.1, 0.2]);
    expect(days.filter((day) => day.trace).map((day) => day.date.slice(8))).toEqual(['01', '08', '10']);
    expect(days.filter((day) => day.precipMm === 0 && !day.trace).map((day) => day.date.slice(8))).toEqual(['04', '06']);
    // Recorded with no lists of marks: no mark, not a refusal.
    expect(days.some((day) => day.uncheckedTemperature || day.uncheckedPrecip)).toBe(false);
  });

  it('gives null for the days of a station that has none, and nothing for one that is not in the answer', () => {
    const body = geosphereAnswer('vienna-2025-01');
    expect(january(body).get('5963')?.every((day) => day.high === null && day.low === null && day.precipMm === null && !day.trace)).toBe(true);
    body.features = body.features.filter((feature) => feature.properties.station !== 5925);
    expect(january(body).has('5925')).toBe(false);
  });

  it('reads the marks: 0 and 10 are not checked by a person, 20 is, and none says nothing', () => {
    const days = geosphereDaysParser(DECEMBER)(geosphereAnswer('vienna-2026-12')).get('5904') ?? [];
    expect(days).toHaveLength(40);
    const at = (date: string): GeosphereDay | undefined => days.find((day) => day.date === date);
    expect(at('2026-11-30')).toMatchObject({ uncheckedTemperature: false, uncheckedPrecip: false });
    expect(at('2026-12-01')).toMatchObject({ uncheckedTemperature: true, uncheckedPrecip: true }); // 0
    expect(at('2026-12-02')).toMatchObject({ uncheckedTemperature: true, uncheckedPrecip: true }); // 10
    expect(at('2026-12-28')).toMatchObject({ precipMm: null, trace: false, uncheckedPrecip: false });
    const mark = (value: unknown): boolean | undefined =>
      geosphereDaysParser({ stationIds: ['1'], startDate: '2025-01-01', endDate: '2025-01-01' })(
        madeAnswer('2025-01-01', 1, { 1: { tlmax: 1, tlmin: null, rr: 1, mark: value } })
      ).get('1')?.[0]?.uncheckedTemperature;
    expect([0, 12, 13, 20, 22, null, '10', -1].map(mark)).toEqual([true, true, false, false, false, false, false, false]);
  });

  it('reads -1 as none, 0 as a trace, and every other negative number as no value', () => {
    const rain = (rr: unknown): unknown => {
      const day = geosphereDaysParser({ stationIds: ['1'], startDate: '2025-01-01', endDate: '2025-01-01' })(
        madeAnswer('2025-01-01', 1, { 1: { tlmax: 5, tlmin: 1, rr } })
      ).get('1')?.[0];
      return [day?.precipMm, day?.trace];
    };
    expect([-1, 0, 0.1, 500, 500.1, -0.5, -2, -999, null, '3'].map(rain)).toEqual([
      [0, false], [0, true], [0.1, false], [500, false], [null, false], [null, false], [null, false], [null, false], [null, false], [null, false]
    ]);
  });

  it('drops an impossible temperature, and both of a high under its low', () => {
    const pair = (tlmax: unknown, tlmin: unknown): unknown => {
      const day = geosphereDaysParser({ stationIds: ['1'], startDate: '2025-01-01', endDate: '2025-01-01' })(
        madeAnswer('2025-01-01', 1, { 1: { tlmax, tlmin, rr: -1 } })
      ).get('1')?.[0];
      return [day?.high, day?.low];
    };
    expect([pair(50.1, 20), pair(1, 2), pair('5', 2), pair(-70, -70)]).toEqual([[null, 20], [null, null], [null, 2], [-70, -70]]);
  });

  it('puts days that come in another order in order, with their own values', () => {
    const body = geosphereAnswer('vienna-2025-01');
    body.timestamps.reverse();
    for (const feature of body.features) for (const slot of Object.values(feature.properties.parameters)) slot.data.reverse();
    expect(january(body)).toEqual(january());
  });

  it('never reads the coordinates, whose latitude stands first', () => {
    const body = geosphereAnswer('vienna-2025-01');
    let reads = 0;
    for (const feature of body.features) {
      Object.defineProperty(feature.geometry, 'coordinates', { enumerable: true, get: () => ((reads += 1), null) });
    }
    expect(january(body)).toEqual(january());
    expect(reads).toBe(0);
  });
});

describe('geosphereDaysParser: refusals', () => {
  const changed = (change: (body: GeosphereAnswer) => void): GeosphereAnswer => {
    const body = geosphereAnswer('vienna-2025-01');
    change(body);
    return body;
  };
  const first = (body: GeosphereAnswer): GeosphereAnswer['features'][number]['properties'] => {
    const [feature] = body.features;
    if (feature === undefined) throw new Error('no feature in the fixture');
    return feature.properties;
  };

  it.each<[string, () => unknown]>([
    ['nothing', () => null],
    ['a text', () => '<html></html>'],
    ['another type', () => changed((b) => { b.type = 'x'; })],
    ['no stamps', () => changed((b) => { (b as { timestamps: unknown }).timestamps = undefined; })],
    ['a stamp with no offset', () => changed((b) => { b.timestamps[0] = '2025-01-01T00:00'; })],
    ['a stamp at another hour', () => changed((b) => { b.timestamps[0] = '2025-01-01T06:00+00:00'; })],
    ['a stamp of a day that does not exist', () => changed((b) => { b.timestamps[0] = '2025-02-30T00:00+00:00'; })],
    ['a repeated stamp', () => changed((b) => { b.timestamps[1] = b.timestamps[0]; })],
    ['a day before the range', () => changed((b) => { b.timestamps[0] = '2024-12-31T00:00+00:00'; })],
    ['a day after the range', () => changed((b) => { b.timestamps[0] = '2025-01-11T00:00+00:00'; })],
    ['a shorter value list', () => changed((b) => { first(b).parameters.rr?.data.pop(); })],
    ['a temperature in K', () => changed((b) => { (first(b).parameters.tlmax as { unit: string }).unit = 'K'; })],
    ['precipitation in cm', () => changed((b) => { (first(b).parameters.rr as { unit: string }).unit = 'cm'; })],
    ['no list of lows', () => changed((b) => { delete first(b).parameters.tlmin; })],
    ['marks with another unit', () => changed((b) => { first(b).parameters.rr_flag = { unit: 'mm', data: Array(10).fill(20) }; })],
    ['fewer marks than days', () => changed((b) => { first(b).parameters.rr_flag = { unit: 'code', data: [20] }; })],
    ['a station that was not asked for', () => changed((b) => { first(b).station = 5935; })],
    ['a station twice', () => changed((b) => { first(b).station = 5904; })],
    ['a station number as text', () => changed((b) => { first(b).station = '105'; })],
    ['a feature with no values', () => changed((b) => { (b.features as unknown[]).push(null); })]
  ])('refuses %s', (_name, body) => {
    expect(() => january(body())).toThrow(new Error(GEOSPHERE_DAILY_UNUSABLE_MESSAGE));
  });
});
