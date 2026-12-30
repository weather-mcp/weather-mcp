/** The pure half of ARSO's daily station values: the queries, the two parsers and the choice of stations. */

import { describe, expect, it } from 'vitest';
import {
  ARSO_DAILY_LIST_UNUSABLE_MESSAGE,
  ARSO_DAILY_UNUSABLE_MESSAGE,
  arsoDailyParams,
  arsoDailyStationParams,
  arsoDaysParser,
  arsoProduct,
  isArsoArchiveId,
  limitArsoCandidates,
  listArsoCandidates,
  parseArsoDailyStations,
  type ArsoDailyStation
} from '../../src/utils/arsoDaily.js';
import type { StationHistoryDay } from '../../src/utils/stationHistoryTable.js';
import { arsoAnswer, arsoFixture, wrapped } from '../helpers/arsoDailyFixture.js';

const LJUBLJANA = { latitude: 46.05, longitude: 14.51 };
const rows = (days: readonly StationHistoryDay[] | undefined): unknown[] => (days ?? []).map(({ date, high, low, precipMm }) => [date, high, low, precipMm]);
const parse = (body: unknown, startDate = '2026-12-20', endDate = '2026-12-29', stationIds = ['1828', '1895']) =>
  arsoDaysParser({ stationIds, startDate, endDate })(body);

describe('the queries', () => {
  it('asks from the day before the range on, and names no place', () => {
    expect(arsoDailyParams({ stationIds: ['1828', '1895'], startDate: '2026-01-01', endDate: '2026-01-01' })).toEqual({
      lang: 'si', vars: '36,38,85', group: 'dailyData0', type: 'daily', id: '1828,1895', d1: '2025-12-31', d2: '2026-01-01'
    });
    expect(arsoDailyParams({ stationIds: ['1895'], startDate: '2024-03-01', endDate: '2024-03-02' }).d1).toBe('2024-02-29');
    expect(arsoDailyStationParams('2026-12-20', '2026-12-29')).toEqual({ lang: 'si', d1: '2026-12-20', d2: '2026-12-29', type: '1,2,3,4' });
  });

  it('knows a station number', () => {
    expect(['1', '999999'].every(isArsoArchiveId)).toBe(true);
    expect(['', '1234567', '1,2', '1&x', 1895, null].some(isArsoArchiveId)).toBe(false);
  });
});

describe('the values', () => {
  it('reads December 2026, where the last day has an amount only', () => {
    const stations = parse(arsoFixture('december-2026').replace(/_119386080:\{[^}]*\}/g, (day) => day), '2026-12-20', '2026-12-30');
    expect([...stations.keys()]).toEqual(['1828', '1895']);
    expect(rows(stations.get('1828')).slice(-4)).toEqual([
      ['2026-12-27', 5, 3, 0], ['2026-12-28', 7.6, 0.8, 0.3], ['2026-12-29', null, null, 0], ['2026-12-30', null, null, null]
    ]);
    expect(rows(stations.get('1895'))[0]).toEqual(['2026-12-20', 14.1, 7.4, 19.7]);
  });

  it('reads New Year and a leap day, and leaves out the day before the range', () => {
    expect(rows(parse(arsoFixture('new-year-2026'), '2025-12-30', '2026-01-03', ['1895']).get('1895'))).toEqual([
      ['2025-12-30', 3.8, -4.3, 0], ['2025-12-31', 2, -5.3, 0], ['2026-01-01', 5.1, -6.6, 0], ['2026-01-02', 5.2, 2.5, 0.5], ['2026-01-03', 3.8, 1.5, 3.2]
    ]);
    expect(rows(parse(arsoFixture('leap-day-2024'), '2024-02-28', '2024-03-02', ['1895']).get('1895'))).toEqual([
      ['2024-02-28', 13.2, 6.6, 4.3], ['2024-02-29', 12.1, 6, 0.1], ['2024-03-01', 10.6, 7.6, 0.3], ['2024-03-02', 13.9, 7.6, 6.5]
    ]);
  });

  it('finds the columns by the number of the quantity, not by their place', () => {
    const params = 'p0:{ pid:"85", unit:"mm"},p1:{ pid:"38", unit:"°C"},p2:{ pid:"36", unit:"°C"}';
    const body = arsoAnswer({ 1895: { '2026-12-20': 'p0:"1.5", p1:"9", p2:"-2"' } }, params);
    expect(rows(parse(body).get('1895'))).toEqual([['2026-12-20', 9, -2, 1.5]]);
  });

  it('reads no text as a number, and a missing name never as 0', () => {
    const one = (row: string): unknown => rows(parse(arsoAnswer({ 1895: { '2026-12-20': row } })).get('1895'))[0];
    expect(one('')).toEqual(['2026-12-20', null, null, null]);
    expect(one('p0:"", p1:"-", p2:" "')).toEqual(['2026-12-20', null, null, null]);
    expect(one('p0:"3", p1:"5", p2:"-1"')).toEqual(['2026-12-20', null, null, null]);
    expect(one('p2:"501"')).toEqual(['2026-12-20', null, null, null]);
    expect(one('p2:"0"')).toEqual(['2026-12-20', null, null, 0]);
  });

  it('reads the made answer that the refusals below are changes of', () => {
    expect(rows(parse(arsoAnswer({ 1895: { '2026-12-20': '' } })).get('1895'))).toHaveLength(1);
  });

  it.each<[string, () => unknown]>([
    ['the form for one day', () => arsoFixture('one-day-form')],
    ['a cut body', () => arsoAnswer({ 1895: { '2026-12-20': '' } }).slice(0, -20)],
    ['a web page', () => '<!DOCTYPE html><html></html>'],
    ['no text', () => null],
    ['code after the object', () => arsoAnswer({ 1895: { '2026-12-20': '' } }).replace('})]]>', '}); alert(1)]]>')],
    ['a station that was not asked for', () => arsoAnswer({ 1801: { '2026-12-20': '' } })],
    ['a day after the range', () => arsoAnswer({ 1895: { '2026-12-30': '' } })],
    ['a day two days before the range', () => arsoAnswer({ 1895: { '2026-12-18': '' } })],
    ['a time that is no whole day', () => arsoAnswer({ 1895: { '2026-12-20': '' } }).replace(/_(\d+)0:\{\}/, '_$11:{}')],
    ['a day that stands twice', () => arsoAnswer({ 1895: { '2026-12-20': 'p2:"1"' } }).replace(/(_\d+:\{p2:"1"\})/, '$1, $1')],
    ['a name in quotes that repeats a value', () => arsoAnswer({ 1895: { '2026-12-20': 'p2:"19.7", "p2":"0"' } })],
    ['a name in quotes, with a space before the colon', () => arsoAnswer({ 1895: { '2026-12-20': '"p2" :"0"' } })],
    ['a day under a second name', () => arsoAnswer({ 1895: { '2026-12-20': 'p2:"1"' } }).replace(/_(\d+:\{p2:"1"\})/, '_$1, _0$1')],
    ['a day whose name has a leading zero', () => arsoAnswer({ 1895: { '2026-12-20': 'p2:"1"' } }).replace(/_(\d+:\{p2:"1"\})/, '_0$1')],
    ['monthly values', () => arsoAnswer({ 1895: { '2026-12-20': 'p2:"1"' } }).replace('datatype:"daily"', 'datatype:"monthly"')],
    ['values that do not say of which period they are', () => arsoAnswer({ 1895: { '2026-12-20': 'p2:"1"' } }).replace('datatype:"daily", ', '')],
    ['a value that stands twice', () => arsoAnswer({ 1895: { '2026-12-20': 'p2:"1", p2:"0"' } })],
    ['a missing quantity', () => arsoAnswer({}, 'p0:{ pid:"38", unit:"°C"},p1:{ pid:"36", unit:"°C"}')],
    ['a quantity in another unit', () => arsoAnswer({ 1895: { '2026-12-20': '' } }).replace('unit:"mm"', 'unit:"cm"')]
  ])('refuses %s', (_name, body) => {
    expect(() => parse(body(), '2026-12-20', '2026-12-29')).toThrow(ARSO_DAILY_UNUSABLE_MESSAGE);
  });
});

describe('the station list', () => {
  const stations = (): ArsoDailyStation[] => parseArsoDailyStations(arsoFixture('stations-2026-12')).stations;

  it('has no test station and no buoy', () => {
    expect(stations()).toHaveLength(292);
    expect(stations().some(({ name, elevationM }) => /test|boja/i.test(name) || elevationM === 0)).toBe(false);
    expect(stations().find(({ stationId }) => stationId === '1895')).toEqual({
      stationId: '1895', name: 'Ljubljana Bežigrad', latitude: 46.0655, longitude: 14.51235, elevationM: 299, hasTemperature: true, isAutomatic: false
    });
  });

  it('keeps a colon inside a name, and is refused when it is short or damaged', () => {
    const body = arsoFixture('stations-2026-12');
    expect(parseArsoDailyStations(body.replace('name:"Trojane - Limovce"', 'name:"Trojane, lat:1 {x}"')).stations[0]!.name).toBe('Trojane, lat:1 {x}');
    for (const bad of [body.slice(0, -40), wrapped('{ points:{}}'), wrapped('[]'), null, body.replace('alt:673', 'alt:673, alt:674')]) {
      expect(() => parseArsoDailyStations(bad)).toThrow(ARSO_DAILY_LIST_UNUSABLE_MESSAGE);
    }
  });

  it('says when an entry cannot be read, and leaves only that one out', () => {
    const body = arsoFixture('stations-2026-12');
    expect(parseArsoDailyStations(body).isWhole).toBe(true);
    const entry = /_1895:\{[^}]*\}/.exec(body)![0];
    const changed = (now: string): unknown => {
      const list = parseArsoDailyStations(body.replace(entry, now));
      return [list.isWhole, list.stations.length, list.stations.some(({ stationId }) => stationId === '1895')];
    };
    for (const damaged of [
      '_1895:{ name:"bad", lat:null}', '_1895:null', entry.replace('alt:299', 'alt:"299"'), ...['""', '"1"', '0', '5', '99', '1.5', '-1', 'null'].map((type) => entry.replace(/type:\d/, `type:${type}`)),
      entry.replace(/name:"[^"]*"/, 'name:""'), entry.replace(/lon:[\d.]+/, 'lon:500'), entry.replace('_1895', '_01895')
    ]) {
      expect(changed(damaged)).toEqual([false, 291, false]);
    }
    // Left out on purpose: no damage.
    expect(changed(entry.replace('alt:299', 'alt:0'))).toEqual([true, 291, false]);
    expect(changed(entry.replace(/name:"[^"]*"/, 'name:"TEST7"'))).toEqual([true, 291, false]);
  });

  it('puts the observer before the automatic station at one place, and gives four at most', () => {
    const candidates = listArsoCandidates(stations(), LJUBLJANA.latitude, LJUBLJANA.longitude);
    const ids = (product: 'temperature' | 'precip', elevationM = 300): string[] => limitArsoCandidates(candidates, product, elevationM).map(({ station }) => station.stationId);
    expect(ids('temperature').slice(0, 2)).toEqual(['1895', '1828']);
    expect(ids('precip')).toHaveLength(4);
    expect(ids('temperature', 2_000)).toEqual([]);
    const onlyRain = candidates.filter(({ station }) => !station.hasTemperature);
    expect(limitArsoCandidates(onlyRain, 'temperature', 300)).toEqual([]);
    expect(limitArsoCandidates(onlyRain, 'precip', 300).length).toBeGreaterThan(0);
  });

  it('does not count yesterday against a station, at any hour of the day', () => {
    const [candidate] = listArsoCandidates(stations(), LJUBLJANA.latitude, LJUBLJANA.longitude);
    const tableDates = ['2026-12-27', '2026-12-28', '2026-12-29'];
    const day = (date: string): StationHistoryDay => ({ date, high: 5, low: 1, precipMm: null, trace: false });
    const has = (dates: string[], now: string): boolean =>
      arsoProduct('temperature', candidate!, dates.map(day), { tableDates, requestedDays: 3, nowMs: Date.parse(now) }) !== undefined;
    expect(has(['2026-12-27', '2026-12-28'], '2026-12-30T23:59:00Z')).toBe(true);
    expect(has(['2026-12-27'], '2026-12-30T00:01:00Z')).toBe(false);
  });
});
