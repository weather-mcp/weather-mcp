/**
 * The 10-minute station values of RMI (Belgium): the station list, the values, the join and the reads.
 *
 * Fixtures recorded 2026-12-28 UTC: the whole station list (14), the values from 18:00Z to 18:50Z as asked with the
 * time filter (84 rows, `qc_flags` cut to the values that are read), and the answer of a request without the filter.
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

import { METRIC_PREFERENCES } from '../../src/config/units.js';
import { RmiObservationsService } from '../../src/services/rmiObservations.js';
import type { StationInfo, StationReading } from '../../src/types/measuredStation.js';
import { logger } from '../../src/utils/logger.js';
import { selectMeasuredReading } from '../../src/utils/measuredNearby.js';
import {
  joinRmiReadings,
  parseRmiReadings,
  parseRmiStations,
  rmiReadingsParams,
  type RmiRow
} from '../../src/utils/rmiObservations.js';
import { windLine } from '../../src/utils/stationReadingText.js';
import { describeGarnishRead } from '../helpers/garnishReadContract.js';

const MINUTE = 60_000;
const NEWEST = Date.parse('2026-12-28T18:50:00Z');
const NOW = Date.parse('2026-12-28T19:03:40Z');
const STABROEK_ID = '6438';

type Fields = Record<string, unknown>;
interface Feature { properties: Fields; geometry: unknown }
interface Body { features: Feature[]; numberMatched: unknown; numberReturned: unknown; links?: unknown }
const load = (name: string): Body =>
  JSON.parse(readFileSync(new URL(`../fixtures/rmi-observations/${name}.json`, import.meta.url), 'utf8')) as Body;
/** The recorded body with other features, and counts that agree with them. */
const withFeatures = (name: string, change: (features: Feature[]) => unknown[]): Body => {
  const body = load(name);
  const features = change(body.features) as Feature[];
  return { ...body, features, numberMatched: features.length, numberReturned: features.length };
};
const change = (feature: Feature, fields: Fields): Feature => ({ ...feature, properties: { ...feature.properties, ...fields } });
/** The station list with fields of Stabroek changed. */
const station = (fields: Fields): Body =>
  withFeatures('stations', (all) => all.map((f) => (f.properties.code === 6438 ? change(f, fields) : f)));
const isRow = (f: Feature, time = '18:50', code = 6438): boolean =>
  f.properties.code === code && f.properties.timestamp === `2026-12-28T${time}:00Z`;
/** The values with Stabroek's row of one time changed. */
const reading = (fields: Fields, time = '18:50'): Body =>
  withFeatures('readings', (all) => {
    expect(all.filter((f) => isRow(f, time))).toHaveLength(1);
    return all.map((f) => (isRow(f, time) ? change(f, fields) : f));
  });

const infoOf = (body: Body, now = NOW): StationInfo | undefined =>
  parseRmiStations(body, now).find((entry) => entry.stationId === STABROEK_ID);
const rowOf = (body: Body, id = STABROEK_ID): RmiRow | undefined => parseRmiReadings(body).find((row) => row.stationId === id);

const STABROEK: StationReading = {
  stationId: STABROEK_ID,
  name: 'STABROEK',
  latitude: 51.325,
  longitude: 4.364,
  elevationM: 4,
  observedAtMs: NEWEST,
  temperatureC: 8.757064,
  humidityPct: 85.000522,
  windKmh: 4.49432 * 3.6,
  windDirectionDeg: 262.755953,
  gustKmh: 7.217867 * 3.6,
  precipitation: { mm: 0, periodMinutes: 10, endMs: NEWEST }
};

describe('parseRmiStations', () => {
  it('reads all 14 stations, with longitude first and a number of eight digits', () => {
    const all = parseRmiStations(load('stations'), NOW);
    expect(all).toHaveLength(14);
    expect(infoOf(load('stations'))).toEqual({
      stationId: STABROEK_ID, name: 'STABROEK', latitude: 51.325, longitude: 4.364, elevationM: 4
    });
    expect(all.find((entry) => entry.name === 'DE HAAN')).toMatchObject({ stationId: '10101002', elevationM: 3.66 });
  });

  it('keeps a station only between its two dates, and null is no end', () => {
    expect(infoOf(station({ date_end: '2026-12-28T19:03:00Z' }))).toBeUndefined();
    expect(infoOf(station({ date_end: '2026-12-28T19:04:00Z' }))).toBeDefined();
    expect(infoOf(station({ date_begin: '2026-12-28T19:04:00Z' }))).toBeUndefined();
    expect(infoOf(station({ date_begin: '2026-12-28T19:03:00Z' }))).toBeDefined();
    for (const bad of [undefined, '', 5, '2027-02-30T00:00:00Z']) {
      expect(infoOf(station({ date_end: bad }))).toBeUndefined();
      expect(infoOf(station({ date_begin: bad }))).toBeUndefined();
    }
  });

  it('a height of 0 or none is no height', () => {
    for (const none of [0, null, '4', 9_000]) expect(infoOf(station({ altitude: none }))).not.toHaveProperty('elevationM');
  });

  it('needs one open station with a height', () => {
    const heights = (of: (f: Feature) => unknown): Body =>
      withFeatures('stations', (all) => all.map((f) => change(f, { altitude: of(f) })));
    expect(parseRmiStations(heights((f) => (f.properties.code === 6438 ? 4 : 0)), NOW)).toHaveLength(14);
    for (const altitude of [0, null, '4']) expect(() => parseRmiStations(heights(() => altitude), NOW)).toThrow('unusable');
    // The only one with a height is closed.
    const closed = heights((f) => (f.properties.code === 6438 ? 4 : 0));
    for (const f of closed.features) if (f.properties.code === 6438) f.properties.date_end = '2020-01-01T00:00:00Z';
    expect(() => parseRmiStations(closed, NOW)).toThrow('unusable');
  });

  it('leaves out a bad entry, and a number with two places', () => {
    for (const bad of [{ code: '6438' }, { code: 6438.5 }, { code: -1 }, { code: null }, { name: '' }, { name: null }]) {
      expect(parseRmiStations(station(bad), NOW)).toHaveLength(13);
    }
    for (const geometry of [null, {}, { coordinates: [] }, { coordinates: ['4.364', 51.325] }, { coordinates: [4.364, 91] }]) {
      const body = withFeatures('stations', (all) => all.map((f) => (f.properties.code === 6438 ? { ...f, geometry } : f)));
      expect(parseRmiStations(body, NOW)).toHaveLength(13);
    }
    const twice = withFeatures('stations', (all) => [
      ...all, ...all.filter((f) => f.properties.code === 6438).map((f) => change(f, { altitude: 40 }))
    ]);
    expect(infoOf(twice)).toBeUndefined();
    expect(parseRmiStations(withFeatures('stations', (all) => [null, 'x', {}, ...all]), NOW)).toHaveLength(14);
  });
});

describe('parseRmiReadings', () => {
  it('reads Stabroek by hand: 18:50Z, 8.8 °C, 85 %, 4.49 m/s from 263°, gust 7.22 m/s, 0 mm', () => {
    const { name, latitude, longitude, elevationM, ...row } = STABROEK;
    expect([name, latitude, longitude, elevationM]).toEqual(['STABROEK', 51.325, 4.364, 4]);
    expect(rowOf(load('readings'))).toEqual(row);
    expect(parseRmiReadings(load('readings'))).toHaveLength(14);
    expect(windLine(STABROEK, METRIC_PREFERENCES)).toBe('16 km/h from the W (10-minute average), gusting to 26 km/h');
  });

  it('De Haan has a temperature and an amount only; Uccle has no mean wind, so no gust and no direction', () => {
    const keys = (id: string): string[] => Object.keys(rowOf(load('readings'), id) ?? {}).sort();
    expect(keys('10101002')).toEqual(['observedAtMs', 'precipitation', 'stationId', 'temperatureC']);
    expect(keys('6447')).toEqual(['humidityPct', 'observedAtMs', 'precipitation', 'stationId', 'temperatureC']);
  });

  it('the order of the rows changes nothing', () => {
    const sorted = (rows: RmiRow[]): RmiRow[] => [...rows].sort((a, b) => Number(a.stationId) - Number(b.stationId));
    expect(sorted(parseRmiReadings(withFeatures('readings', (all) => [...all].reverse())))).toEqual(
      sorted(parseRmiReadings(load('readings')))
    );
  });

  it('takes every value from the newest row with a temperature, and none from another row', () => {
    expect(rowOf(reading({ temp_dry_shelter_avg: null }))).toMatchObject({
      observedAtMs: NEWEST - 10 * MINUTE, temperatureC: 8.650067, humidityPct: 86.119904,
      precipitation: { endMs: NEWEST - 10 * MINUTE }
    });
    const dry = rowOf(reading({ humidity_rel_shelter_avg: null, precip_quantity: null }));
    expect(dry).toMatchObject({ observedAtMs: NEWEST, temperatureC: 8.757064 });
    for (const key of ['humidityPct', 'precipitation']) expect(dry).not.toHaveProperty(key);
  });

  it.each([
    ['temp_dry_shelter_avg', 61, 'observedAtMs', NEWEST - 10 * MINUTE],
    ['humidity_rel_shelter_avg', 180, 'humidityPct', undefined],
    ['precip_quantity', -1, 'precipitation', undefined],
    ['precip_quantity', '0', 'precipitation', undefined],
    ['wind_direction', 361, 'windDirectionDeg', undefined],
    ['wind_gusts_speed', 200, 'gustKmh', undefined],
    ['wind_speed_10m', null, 'gustKmh', undefined],
    ['wind_speed_10m', null, 'windDirectionDeg', undefined]
  ] as const)('%s of %s is no value', (field, value, key, expected) => {
    expect(rowOf(reading({ [field]: value }))?.[key]).toBe(expected);
  });

  it('shows a value whatever qc_flags says, or when it cannot be read', () => {
    for (const flags of [null, undefined, '{', '{"validated":{"TEMP_DRY_SHELTER_AVG":true}}', 7]) {
      expect(rowOf(reading({ qc_flags: flags }))).toEqual(rowOf(load('readings')));
    }
  });

  it('two rows of one station and time that differ are no value, and the same one twice is one', () => {
    const twice = (...fields: Fields[]): RmiRow | undefined =>
      rowOf(withFeatures('readings', (all) => [
        ...all, ...fields.map((entry) => change(all.find((f) => isRow(f)) as Feature, entry))
      ]));
    expect(twice({})).toEqual(rowOf(load('readings')));
    expect(twice({ humidity_rel_shelter_avg: 20 })?.observedAtMs).toBe(NEWEST - 10 * MINUTE);
    // A third row that agrees with one of the two settles nothing.
    expect(twice({ humidity_rel_shelter_avg: 20 }, {})?.observedAtMs).toBe(NEWEST - 10 * MINUTE);
  });

  it('skips a row with a bad number or time', () => {
    const extra = [{ code: '6438' }, { timestamp: '2026-12-28T18:60:00Z' }, { timestamp: '2026-12-28T19:00:00' }, { timestamp: 5 }];
    const body = withFeatures('readings', (all) => [
      null, {}, ...extra.map((fields) => change(all.find((f) => isRow(f)) as Feature, { temp_dry_shelter_avg: 20, ...fields })), ...all
    ]);
    expect(rowOf(body)).toEqual(rowOf(load('readings')));
  });

  it('stations that all have no temperature are none, and not an unusable answer', () => {
    expect(parseRmiReadings(withFeatures('readings', (all) => all.map((f) => change(f, { temp_dry_shelter_avg: null }))))).toEqual([]);
  });

  it('one row whose temperature is a number or null makes an answer usable, and no other kind does', () => {
    const only = (value: unknown): Body =>
      withFeatures('readings', (all) => all.map((f, i) => change(f, { temp_dry_shelter_avg: i === 0 ? value : 'none' })));
    expect(parseRmiReadings(only(null))).toEqual([]);
    expect(parseRmiReadings(only(999))).toEqual([]);
    expect(parseRmiReadings(only(5))).toHaveLength(1);
    for (const value of [undefined, '5', '', true, {}, [5], Number.NaN]) {
      expect(() => parseRmiReadings(only(value))).toThrow('Belgian station readings returned an unusable response');
    }
  });

  it('reads the stamp as UTC in every zone of the server', () => {
    const saved = process.env.TZ;
    try {
      for (const zone of ['America/Denver', 'Europe/Brussels', 'UTC']) {
        process.env.TZ = zone;
        expect(rowOf(load('readings'))?.observedAtMs).toBe(NEWEST);
        expect(rmiReadingsParams(NOW).cql_filter).toBe('timestamp >= 2026-12-28T17:53:00Z');
      }
    } finally {
      if (saved === undefined) delete process.env.TZ;
      else process.env.TZ = saved;
    }
  });
});

describe.each([
  ['Belgian station list', 'stations', (body: unknown) => parseRmiStations(body, NOW)],
  ['Belgian station readings', 'readings', (body: unknown) => parseRmiReadings(body)]
] as const)('the envelope of the %s', (label, name, parse) => {
  /** A whole answer with `count` features, each of a station of its own. */
  const full = (count: number): Body =>
    withFeatures(name, (all) => Array.from({ length: count }, (_, i) => change(all[i % all.length], { code: 10_000 + i })));

  it('reads a whole answer of exactly 200 features', () => {
    expect(full(200)).toMatchObject({ numberMatched: 200, numberReturned: 200 });
    expect(parse(full(200))).toHaveLength(200);
  });

  it.each<[string, () => unknown]>([
    ['nothing', () => ''],
    ['a list', () => [load(name)]],
    ['no features', () => ({ ...load(name), features: undefined })],
    ['an empty list', () => withFeatures(name, () => [])],
    ['the other table', () => load(name === 'stations' ? 'readings' : 'stations')],
    ['no readable feature', () => withFeatures(name, (all) => all.map(() => ({})))],
    ['a cut list', () => ({ ...load(name), numberMatched: 300 })],
    ['a feature that is missing while both counts agree', () => ({ ...load(name), features: load(name).features.slice(1) })],
    ['counts below the features that came', () => ({ ...load(name), numberMatched: 1, numberReturned: 1 })],
    ['a count of returned features that is another one', () => ({ ...load(name), numberReturned: 15 })],
    ['counts that are no numbers', () => ({ ...load(name), numberMatched: 'unknown', numberReturned: 'unknown' })],
    ['a list that is cut at the 200 features asked for, with no next page', () => ({ ...full(200), numberMatched: 300 })],
    ['a next page', () => ({ ...load(name), links: [{ rel: 'self' }, { rel: 'next' }] })],
    ['over 200 features', () => withFeatures(name, (all) => Array.from({ length: 201 }, () => all[0]))]
  ])('refuses %s', (_name, body) => {
    expect(() => parse(body())).toThrow(new Error(`${label} returned an unusable response`));
  });

  it('reads a page that names no other page', () => {
    expect(parse({ ...load(name), links: [{ rel: 'self' }, null] })).toHaveLength(14);
  });
});

it('refuses the answer to a request without the time filter: 60 of 15,866,650 rows', () => {
  expect(load('no-filter')).toMatchObject({ numberMatched: 15_866_650, numberReturned: 60 });
  expect(() => parseRmiReadings(load('no-filter'))).toThrow('unusable');
});

describe('the join and the choice', () => {
  const readings = joinRmiReadings(parseRmiReadings(load('readings')), parseRmiStations(load('stations'), NOW));
  const nearest = (latitude: number, longitude: number, elevation: number, now = NOW): string | undefined =>
    selectMeasuredReading(readings, latitude, longitude, elevation, now)?.name;

  it('joins by number, whatever the order of the two lists', () => {
    expect(readings).toHaveLength(14);
    expect(readings.find((entry) => entry.stationId === STABROEK_ID)).toEqual(STABROEK);
    expect(joinRmiReadings(parseRmiReadings(load('readings')), [])).toEqual([]);
  });

  it('Antwerp, Brussels, Ghent, Bruges and Namur have a station; Liège and Charleroi have none', () => {
    expect(nearest(51.22, 4.4, 8)).toBe('STABROEK');
    expect(nearest(50.85, 4.35, 30)).toBe('UCCLE');
    expect(nearest(51.05, 3.73, 8)).toBe('MELLE');
    expect(nearest(51.21, 3.22, 8)).toBe('DE HAAN');
    expect(nearest(50.47, 4.87, 90)).toBe('ERNAGE');
    expect(nearest(50.63, 5.57, 65)).toBeUndefined();
    expect(nearest(50.41, 4.44, 110)).toBeUndefined();
  });

  it('holds 25 km on both sides (G269)', () => {
    // North of Zeebrugge along its meridian: 1 km is 1 / 111.195 of a degree.
    expect(nearest(51.348 + 24.95 / 111.195, 3.202, 0)).toBe('ZEEBRUGGE');
    expect(nearest(51.348 + 25.05 / 111.195, 3.202, 0)).toBeUndefined();
    // East of it on its latitude, 24.863 and 25.211 km. The other stations are nearer there, so it stands alone.
    const alone = readings.filter((entry) => entry.name === 'ZEEBRUGGE');
    expect(selectMeasuredReading(alone, 51.348, 3.56, 0, NOW)?.name).toBe('ZEEBRUGGE');
    expect(selectMeasuredReading(alone, 51.348, 3.565, 0, NOW)).toBeNull();
  });

  it('is shown at 60 minutes, and not 1 ms later', () => {
    expect(nearest(51.22, 4.4, 8, NEWEST + 60 * MINUTE)).toBe('STABROEK');
    expect(nearest(51.22, 4.4, 8, NEWEST + 60 * MINUTE + 1)).toBeUndefined();
  });
});

const CONTACT = 'the Belgian station readings service';
const SECRETS = ['meteo.be', 'aws_10min', 'aws_station', 'STABROEK', '6438', '51.3', '4.36', 'cql_filter'];

describeGarnishRead(mockGet, mockCreate, {
  operation: 'getRows',
  service: 'RMI',
  label: 'Belgian station readings',
  contact: CONTACT,
  make: () => new RmiObservationsService(),
  call: (service) => service.getRows(),
  body: () => load('readings'),
  client: 0,
  maxBytes: 1_048_576,
  accept: 'application/json',
  nowMs: NOW,
  unusable: [['a page', () => '<html></html>'], ['the other table', () => load('stations')], ['the table without the filter', () => load('no-filter')]],
  secrets: SECRETS
});

describeGarnishRead(mockGet, mockCreate, {
  operation: 'getStations',
  service: 'RMI',
  label: 'Belgian station list',
  contact: CONTACT,
  make: () => new RmiObservationsService(),
  call: (service) => service.getStations(),
  body: () => load('stations'),
  client: 1,
  maxBytes: 131_072,
  accept: 'application/json',
  nowMs: NOW,
  unusable: [
    ['a page', () => '<html></html>'],
    ['the other table', () => load('readings')],
    ['the list without Stabroek and with both counts left at 14', () => {
      const body = load('stations');
      return { ...body, features: body.features.filter((f) => f.properties.code !== 6438) };
    }]
  ],
  secrets: SECRETS
});

describe('RmiObservationsService', () => {
  const URL_OF_BOTH = 'https://opendata.meteo.be/service/aws/ows';
  const READINGS = 'aws:aws_10min';
  const LIST = 'aws:aws_station';
  const tableOf = (config: unknown): unknown => (config as { params: { typeNames: string } }).params.typeNames;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    mockGet.mockReset();
    mockGet.mockImplementation(async (_url: string, config: unknown) => ({
      status: 200,
      data: load(tableOf(config) === READINGS ? 'readings' : 'stations')
    }));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('asks for the two tables with the exact query and no coordinate, then holds them 10 minutes and 12 hours', async () => {
    const service = new RmiObservationsService();
    const readings = await service.getReadingsNear();
    expect(readings.find((entry) => entry.stationId === STABROEK_ID)).toEqual(STABROEK);
    expect(mockGet.mock.calls).toEqual([
      [URL_OF_BOTH, {
        params: {
          service: 'WFS',
          version: '2.0.0',
          request: 'GetFeature',
          outputFormat: 'application/json',
          typeNames: READINGS,
          count: 200,
          propertyName:
            'code,timestamp,precip_quantity,temp_dry_shelter_avg,wind_speed_10m,wind_direction,wind_gusts_speed,humidity_rel_shelter_avg,qc_flags',
          cql_filter: 'timestamp >= 2026-12-28T17:53:00Z'
        }
      }],
      [URL_OF_BOTH, {
        params: { service: 'WFS', version: '2.0.0', request: 'GetFeature', outputFormat: 'application/json', typeNames: LIST }
      }]
    ]);
    await service.getReadingsNear();
    expect(mockGet).toHaveBeenCalledTimes(2);
    vi.setSystemTime(NOW + 10 * MINUTE + 1);
    await service.getReadingsNear();
    expect(mockGet.mock.calls.slice(2).map(([, config]) => tableOf(config))).toEqual([READINGS]);
    // The window moves with the clock.
    expect(mockGet.mock.calls[2][1]).toMatchObject({ params: { cql_filter: 'timestamp >= 2026-12-28T18:03:00Z' } });
    vi.setSystemTime(NOW + 12 * 60 * MINUTE + 1);
    await service.getReadingsNear();
    expect(mockGet.mock.calls.slice(3).map(([, config]) => tableOf(config))).toEqual([READINGS, LIST]);
  });

  it('starts both reads together, and one that fails ends the reading', async () => {
    mockGet.mockImplementation(() => new Promise(() => undefined));
    void new RmiObservationsService().getReadingsNear();
    expect(mockGet).toHaveBeenCalledTimes(2);
    mockGet.mockImplementation(async (_url: string, config: unknown) => {
      if (tableOf(config) === LIST) throw Object.assign(new Error('x'), { response: { status: 503 } });
      return { status: 200, data: load('readings') };
    });
    await expect(new RmiObservationsService().getReadingsNear()).rejects.toThrow('Belgian station list server error (status 503)');
  });

  it.each<[string, string, () => Body]>([
    ['temperatures that are no values', READINGS, () =>
      withFeatures('readings', (all) => all.map((f) => change(f, { temp_dry_shelter_avg: { bad: true } })))],
    ['a list with no height', LIST, () => withFeatures('stations', (all) => all.map((f) => change(f, { altitude: 0 })))]
  ])('%s are not kept: the next call of the same service has its station', async (_name, table, damaged) => {
    let broken = true;
    mockGet.mockImplementation(async (_url: string, config: unknown) => {
      if (broken && tableOf(config) === table) return { status: 200, data: damaged() };
      return { status: 200, data: load(tableOf(config) === READINGS ? 'readings' : 'stations') };
    });
    const service = new RmiObservationsService();
    await expect(service.getReadingsNear()).rejects.toThrow('returned an unusable response');
    broken = false;
    expect((await service.getReadingsNear()).find((entry) => entry.stationId === STABROEK_ID)).toEqual(STABROEK);
    expect(mockGet.mock.calls.filter(([, config]) => tableOf(config) === table)).toHaveLength(2);
  });

  it('stations that all have no temperature are an empty answer, and it is kept', async () => {
    mockGet.mockImplementation(async (_url: string, config: unknown) => ({
      status: 200,
      data: tableOf(config) === LIST
        ? load('stations')
        : withFeatures('readings', (all) => all.map((f) => change(f, { temp_dry_shelter_avg: null })))
    }));
    const service = new RmiObservationsService();
    expect(await service.getReadingsNear()).toEqual([]);
    expect(await service.getReadingsNear()).toEqual([]);
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('tests the dates when the list arrives, not at each call', async () => {
    const service = new RmiObservationsService();
    mockGet.mockImplementation(async () => ({ status: 200, data: station({ date_end: '2026-12-28T20:00:00Z' }) }));
    const before = await service.getStations();
    vi.setSystemTime(NOW + 120 * MINUTE);
    expect(await service.getStations()).toEqual(before);
    expect(before).toHaveLength(14);
  });
});
