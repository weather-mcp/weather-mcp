/**
 * The stations of an NWS office, read from its two answers (plan-empty-station-list, T3). Pure.
 *
 * The fixtures are the answers of api.weather.gov on 2026-12-24 for the Anchorage office, with only
 * the fields that the module reads (and the `next` link that NWS sends on a whole answer).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  OFFICE_STATION_BUDGET_MS,
  OFFICE_STATION_MAX_CODES,
  OFFICE_STATION_RADIUS_KM,
  OFFICE_STATION_RESERVE_MS,
  isReportOfStation,
  isUsableOfficeTemperature,
  nearestOfficeStations,
  officeReportAge,
  officeStationNote,
  parseOfficeStationCodes,
  parseOfficeStations,
  stationDistanceKm,
  stationElevationM,
} from '../../src/utils/officeStations.js';
import { CacheConfig } from '../../src/config/cache.js';
import { MIN_RETRY_ATTEMPT_MS } from '../../src/utils/toolBudget.js';
import type { ListedStation } from '../../src/types/noaa.js';

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../fixtures/nws-office/${name}`, import.meta.url), 'utf8'));
const OFFICE = fixture('afc-office.json');
const STATIONS = fixture('afc-stations.json');

const KM_PER_DEGREE = (6371 * Math.PI) / 180;
const POINT = { latitude: 61, longitude: -150 };

function station(id: string, longitude: unknown, latitude: unknown, extra: Record<string, unknown> = {}): ListedStation {
  return {
    geometry: { type: 'Point', coordinates: [longitude, latitude] },
    properties: { stationIdentifier: id, name: `${id} Field`, timeZone: 'America/Anchorage', ...extra },
  } as unknown as ListedStation;
}
const north = (id: string, km: number): ListedStation =>
  station(id, POINT.longitude, POINT.latitude + km / KM_PER_DEGREE);
const ids = (stations: readonly ListedStation[]): string[] => stations.map(s => s.properties.stationIdentifier);
const url = (code: string): string => `https://api.weather.gov/stations/${code}`;
const codesOf = (n: number): string[] => Array.from({ length: n }, (_, i) => `K${String(i).padStart(4, '0')}`);

describe('the constants', () => {
  it('hold the settled limits', () => {
    expect(OFFICE_STATION_RADIUS_KM).toBe(25);
    expect(OFFICE_STATION_MAX_CODES).toBe(200);
    expect(OFFICE_STATION_BUDGET_MS).toBe(6_000);
    expect(OFFICE_STATION_RESERVE_MS).toBe(CacheConfig.apiTimeoutMs + MIN_RETRY_ATTEMPT_MS);
  });
});

describe('the answers of the Anchorage office', () => {
  const codes = parseOfficeStationCodes(OFFICE);
  const stations = parseOfficeStations(STATIONS, codes?.items ?? []);

  it('are read whole: 99 codes and 99 stations', () => {
    expect(codes?.items).toHaveLength(99);
    expect(codes?.complete).toBe(true);
    expect(stations?.items).toHaveLength(99);
    expect(stations?.complete).toBe(true);
  });

  it.each([
    ['Anchorage', 61.2181, -149.9003, ['PAMR', 'PALH', 'PANC']],
    ['Kodiak', 57.79, -152.4072, ['PADQ']],
    ['Unalaska', 53.8741, -166.5272, ['PADU']],
    ['Girdwood, 25.3 km from the nearest', 60.9425, -149.1663, []],
    ['McCarthy', 61.4327, -142.9217, []],
  ])('%s', (_name, latitude, longitude, expected) => {
    expect(ids(nearestOfficeStations(stations?.items ?? [], latitude, longitude))).toEqual(expected);
  });
});

describe('parseOfficeStationCodes', () => {
  it.each([
    ['null', null],
    ["''", ''],
    ['a page', '<html></html>'],
    ['an array', [url('PAMR')]],
    ['no list', { id: 'AFC' }],
    ['a list that is an object', { approvedObservationStations: {} }],
    ['an empty list', { approvedObservationStations: [] }],
    ['no usable code', { approvedObservationStations: [null, 7, '', url('pamr'), url('A'), url('PA MR'), url('PAMR?x=1')] }],
  ])('%s gives null', (_name, body) => {
    expect(parseOfficeStationCodes(body)).toBeNull();
  });

  it('counts a repeated code once, before the limit', () => {
    const codes = codesOf(200);
    expect(parseOfficeStationCodes({ approvedObservationStations: [...codes, ...codes].map(url) }))
      .toEqual({ items: codes, complete: true });
  });

  it('refuses 201 codes and never cuts them', () => {
    expect(parseOfficeStationCodes({ approvedObservationStations: codesOf(201).map(url) })).toBeNull();
  });

  it('keeps the good codes beside a bad one, and says that the list was not read whole', () => {
    expect(parseOfficeStationCodes({ approvedObservationStations: [null, url('PAMR')] }))
      .toEqual({ items: ['PAMR'], complete: false });
  });
});

describe('parseOfficeStations', () => {
  it.each([
    ['null', null],
    ["''", ''],
    ['no features', {}],
    ['features that are an object', { features: {} }],
    ['no member', { features: [] }],
    ['no usable member', { features: [null, 'PAMR', {}, { properties: null }, { properties: { stationIdentifier: 7 } }] }],
    ['only a station that was not asked for', { features: [north('PAFA', 1)] }],
  ])('%s gives null', (_name, body) => {
    expect(parseOfficeStations(body, ['PAMR'])).toBeNull();
  });

  it.each([
    ['no geometry', { properties: { stationIdentifier: 'PALH' } }],
    ['geometry null', { geometry: null, properties: { stationIdentifier: 'PALH' } }],
    ['a position of text', station('PALH', '-150', '61')],
    ['latitude and longitude swapped', station('PALH', 61, -150)],
    ['longitude out of range', station('PALH', -190, 61)],
    ['an empty position', { geometry: { type: 'Point', coordinates: [] }, properties: { stationIdentifier: 'PALH' } }],
  ])('a station with %s is left out, and the answer was not read whole', (_name, bad) => {
    const read = parseOfficeStations({ features: [bad, north('PAMR', 3)] }, ['PALH', 'PAMR']);
    expect(ids(read?.items ?? [])).toEqual(['PAMR']);
    expect(read?.complete).toBe(false);
  });

  it('a code with no station in the answer means that it was not read whole', () => {
    expect(parseOfficeStations({ features: [north('PAMR', 3)] }, ['PALH', 'PAMR'])?.complete).toBe(false);
  });

  it('leaves out a station that was not asked for, and that is no fault', () => {
    const read = parseOfficeStations({ features: [north('PAFA', 1), north('PAMR', 3)] }, ['PAMR']);
    expect(ids(read?.items ?? [])).toEqual(['PAMR']);
    expect(read?.complete).toBe(true);
  });

  it.each([[7, 7], [null, 'Bad/Zone'], [undefined, undefined]])(
    'a name %s and a zone %s are read as empty text', (name, timeZone) => {
      const read = parseOfficeStations({ features: [station('PAMR', -150, 61, { name, timeZone })] }, ['PAMR']);
      expect(read?.items[0].properties).toEqual({ stationIdentifier: 'PAMR', name: '', timeZone: '' });
      expect(read?.complete).toBe(true);
    }
  );
});

describe('nearestOfficeStations', () => {
  it('takes 24.9 km and not 25.1 km, nearest first, and does not change the list it got', () => {
    const list = [north('KFAR', 25.1), north('KEDG', 24.9), north('KNEA', 2), north('KMID', 12)];
    const before = ids(list);
    expect(ids(nearestOfficeStations(list, POINT.latitude, POINT.longitude))).toEqual(['KNEA', 'KMID', 'KEDG']);
    expect(ids(list)).toEqual(before);
  });

  it('measures a station due east by its longitude (G269)', () => {
    const east = station('KEAS', -149.8, 61);
    expect(stationDistanceKm(east, 61, -150)).toBeCloseTo(10.78, 1);
    expect(ids(nearestOfficeStations([east], 61, -150))).toEqual(['KEAS']);
  });

  it('measures across 180°', () => {
    const west = station('PAAA', 179.95, 52);
    expect(stationDistanceKm(west, 52, -179.95)).toBeCloseTo(6.85, 1);
    expect(ids(nearestOfficeStations([west], 52, -179.95))).toEqual(['PAAA']);
  });
});

describe('officeStationNote', () => {
  it('names the station and its distance', () => {
    expect(officeStationNote({ name: 'Anchorage, Merrill Field Airport', stationIdentifier: 'PAMR' }, '1.7 mi from the requested point')).toBe(
      '*NWS gives no station list for this point. Showing Anchorage, Merrill Field Airport (PAMR), 1.7 mi from the requested point.*'
    );
  });

  it('gives the code alone when there is no name, and keeps a name on one line', () => {
    expect(officeStationNote({ name: ' ', stationIdentifier: 'PAMR' }, '2.7 km from the requested point')).toBe(
      '*NWS gives no station list for this point. Showing PAMR, 2.7 km from the requested point.*'
    );
    expect(officeStationNote({ name: 'Merrill\n# Field', stationIdentifier: 'PAMR' }, '2.7 km')).toContain(
      'Showing Merrill # Field (PAMR), 2.7 km'
    );
  });
});

describe('officeReportAge', () => {
  const NOW = Date.parse('2026-12-24T18:00:00Z');
  const SIX_HOURS = 6 * 3_600_000;
  it.each([
    ['fresh', 0], ['fresh', SIX_HOURS], ['old', SIX_HOURS + 1], ['fresh', -300_000], ['future', -300_001], ['future', -86_400_000],
  ])('%s at an age of %i ms', (expected, ageMs) => {
    expect(officeReportAge(new Date(NOW - ageMs).toISOString(), NOW)).toBe(expected);
  });
});

describe('isReportOfStation', () => {
  it.each([
    [true, { station: url('PAMR'), stationId: 'PAMR' }], [true, { station: `${url('PAMR')}/` }], [true, { station: 'PAMR' }],
    [true, {}], [true, { station: null, stationId: ' ' }],
    [false, { station: url('PADQ') }], [false, { station: 'PADQ' }], [false, { stationId: 'PADQ' }],
    [false, { station: url('PAMR'), stationId: 'PADQ' }],
  ])('%s for %j', (expected, properties) => {
    expect(isReportOfStation(properties, 'PAMR')).toBe(expected);
  });
});

describe('isUsableOfficeTemperature', () => {
  it.each([
    [true, { value: 0, unitCode: 'wmoUnit:degC' }], [true, { value: -4, unitCode: 'unit:degC' }],
    [true, { value: 0, unitCode: 'wmoUnit:degF' }],
    [false, { value: 50, unitCode: '' }], [false, { value: 50 }], [false, { value: 300, unitCode: 'wmoUnit:K' }],
    [false, { value: 5, unitCode: 'wmoUnit:degC_or_so' }], [false, { value: null, unitCode: 'wmoUnit:degC' }],
    [false, { value: '5', unitCode: 'wmoUnit:degC' }], [false, null], [false, undefined], [false, 5],
  ])('%s for %j', (expected, temperature) => {
    expect(isUsableOfficeTemperature(temperature)).toBe(expected);
  });
  it.each([1e308, -1e308, Infinity, NaN])('false for %d °C, which has no value in °F', value => {
    expect(isUsableOfficeTemperature({ value, unitCode: 'wmoUnit:degC' })).toBe(false);
  });
});

describe('stationElevationM', () => {
  it.each([
    [42.0624, { value: 42.0624, unitCode: 'wmoUnit:m' }], [0, { value: 0, unitCode: 'wmoUnit:m' }], [-2, { value: -2, unitCode: 'unit:m' }],
    [null, { value: 42, unitCode: '' }], [null, { value: 42, unitCode: 'wmoUnit:ft' }], [null, { value: null, unitCode: 'wmoUnit:m' }],
    [null, { value: '42', unitCode: 'wmoUnit:m' }], [null, 42], [null, null], [null, undefined],
  ])('gives %s for %j', (expected, elevation) => {
    const read = parseOfficeStations({ features: [station('PAMR', -150, 61, { elevation })] }, ['PAMR']);
    expect(stationElevationM(read?.items[0] as ListedStation)).toBe(expected);
  });
});
