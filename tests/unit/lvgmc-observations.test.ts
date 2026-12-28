/**
 * The hourly station values of LVĢMC (Latvia) through the API of the national open data portal: the station list,
 * the readings, the join and the reads.
 *
 * Fixtures recorded 2026-12-28 UTC: the whole station list (34) and the readings of 00:00Z and 01:00Z.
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
import { LvgmcObservationsService } from '../../src/services/lvgmcObservations.js';
import type { StationInfo, StationReading } from '../../src/types/measuredStation.js';
import { joinLvgmcReadings, parseLvgmcReadings, parseLvgmcStations, type LvgmcRow } from '../../src/utils/lvgmcObservations.js';
import { logger } from '../../src/utils/logger.js';
import { MEASURED_SLOW_MAX_AGE_MS, selectMeasuredReading } from '../../src/utils/measuredNearby.js';
import { windLine } from '../../src/utils/stationReadingText.js';
import { describeGarnishRead } from '../helpers/garnishReadContract.js';

const ONE = Date.parse('2026-12-28T01:00:00Z');
const HOUR = 60 * 60_000;
const NOW = Date.parse('2026-12-28T01:19:00Z');

type Row = Record<string, unknown>;
interface Body { success: unknown; result: { resource_id: string; records: Row[] } }
const load = (name: string): Body =>
  JSON.parse(readFileSync(new URL(`../fixtures/lvgmc-observations/${name}.json`, import.meta.url), 'utf8')) as Body;
/** The recorded body with other records. */
const records = (name: string, change: (rows: Row[]) => unknown[]): Body => {
  const body = load(name);
  body.result.records = change(body.result.records) as Row[];
  return body;
};
/** The station list with fields of one station changed. */
const station = (id: string, fields: Row): Body =>
  records('stations', (rows) => rows.map((row) => (row.STATION_ID === id ? { ...row, ...fields } : row)));
/** The readings with the value of one station at 01:00Z changed. */
const reading = (id: string, quantity: string, fields: Row): Body =>
  records('readings', (rows) => {
    const row = rows.find((r) => r.STATION_ID === id && r.ABBREVIATION === quantity && r.DATETIME === '2026-12-28T01:00:00');
    expect(row).toBeDefined();
    return rows.map((r) => (r === row ? { ...r, ...fields } : r));
  });

const STATIONS = parseLvgmcStations(load('stations'), NOW);
const RIGA_ID = 'RIGASLU';
const infoOf = (body: Body, id = RIGA_ID, now = NOW): StationInfo | undefined =>
  parseLvgmcStations(body, now).find((entry) => entry.stationId === id);
const rowOf = (body: Body, id = RIGA_ID): LvgmcRow | undefined => parseLvgmcReadings(body).find((row) => row.stationId === id);

const RIGA: StationReading = {
  stationId: RIGA_ID,
  name: 'Rīga Universitāte',
  latitude: 56.954797,
  longitude: 24.104686,
  elevationM: 2.75,
  observedAtMs: ONE,
  temperatureC: 4.1,
  humidityPct: 88,
  windKmh: 3 * 3.6,
  windPeriodMinutes: 60,
  windDirectionDeg: 203,
  precipitation: { mm: 0, periodMinutes: 60, endMs: ONE }
};

describe('parseLvgmcStations', () => {
  it('reads all 34 stations, with the latitude from GEOGR2 and not from LATITUDE', () => {
    expect(STATIONS).toHaveLength(34);
    expect(infoOf(load('stations'))).toEqual({
      stationId: RIGA_ID, name: 'Rīga Universitāte', latitude: 56.954797, longitude: 24.104686, elevationM: 2.75
    });
  });

  it('keeps a station only between its two dates', () => {
    expect(infoOf(station(RIGA_ID, { END_DATE: '2026-12-28T01:18:00' }))).toBeUndefined();
    expect(infoOf(station(RIGA_ID, { END_DATE: '2026-12-28T01:20:00' }))).toBeDefined();
    expect(infoOf(station(RIGA_ID, { BEGIN_DATE: '2026-12-28T01:20:00' }))).toBeUndefined();
    expect(infoOf(station(RIGA_ID, { BEGIN_DATE: '2026-12-28T01:19:00' }))).toBeDefined();
    for (const bad of [null, '', ' ']) {
      expect(infoOf(station(RIGA_ID, { END_DATE: bad }))).toBeUndefined();
      expect(infoOf(station(RIGA_ID, { BEGIN_DATE: bad }))).toBeUndefined();
    }
  });

  it('a height of 0 or none is no height', () => {
    for (const none of [0, null, '2.75', 9_000]) {
      expect(infoOf(station(RIGA_ID, { ELEVATION: none }))).not.toHaveProperty('elevationM');
    }
  });

  it('leaves out a bad record, and a number with two places', () => {
    for (const bad of [{ STATION_ID: 'rīga' }, { STATION_ID: 7 }, { NAME: '' }, { NAME: null }, { GEOGR1: null }, { GEOGR2: '56.9' }, { GEOGR2: 564756 }]) {
      expect(parseLvgmcStations(station(RIGA_ID, bad), NOW)).toHaveLength(33);
    }
    expect(infoOf(records('stations', (rows) => [...rows, { ...rows.find((r) => r.STATION_ID === RIGA_ID), GEOGR1: 25 }]))).toBeUndefined();
    expect(parseLvgmcStations(records('stations', (rows) => [null, 'x', ...rows]), NOW)).toHaveLength(34);
  });
});

describe('parseLvgmcReadings', () => {
  it('reads Riga by hand: 01:00Z, 4.1 °C, 88 %, 3 m/s from 203°, 0 mm, and no gust', () => {
    const { name, latitude, longitude, elevationM, ...row } = RIGA;
    expect([name, latitude, longitude, elevationM]).toEqual(['Rīga Universitāte', 56.954797, 24.104686, 2.75]);
    expect(rowOf(load('readings'))).toEqual(row);
    expect(parseLvgmcReadings(load('readings'))).toHaveLength(27);
  });

  it('the order of the records changes nothing', () => {
    const sorted = (rows: LvgmcRow[]): LvgmcRow[] => [...rows].sort((a, b) => (a.stationId < b.stationId ? -1 : 1));
    expect(sorted(parseLvgmcReadings(records('readings', (rows) => [...rows].reverse())))).toEqual(sorted(parseLvgmcReadings(load('readings'))));
  });

  it('the newest temperature decides, and an older one never stands in', () => {
    expect(rowOf(reading(RIGA_ID, 'TDRY', { VALUE: 60 }))).toBeUndefined();
    expect(rowOf(reading(RIGA_ID, 'TDRY', { VALUE: null }))).toBeUndefined();
    expect(rowOf(reading(RIGA_ID, 'TDRY', { VALUE: '4.1' }))).toBeUndefined();
  });

  it('the other values must have the time of the temperature', () => {
    // Without its newest temperature the station falls back to 00:00Z, and takes the values of that hour.
    const older = rowOf(records('readings', (rows) => rows.filter((r) => !(r.STATION_ID === RIGA_ID && r.ABBREVIATION === 'TDRY' && r.DATETIME === '2026-12-28T01:00:00'))));
    expect(older).toMatchObject({ observedAtMs: ONE - HOUR, precipitation: { endMs: ONE - HOUR } });
    const late = rowOf(records('readings', (rows) => rows.filter((r) => !(r.STATION_ID === RIGA_ID && r.ABBREVIATION !== 'TDRY' && r.DATETIME === '2026-12-28T01:00:00'))));
    expect(late).toEqual({ stationId: RIGA_ID, observedAtMs: ONE, temperatureC: 4.1 });
  });

  it('two different values of one quantity and time are none, and the same one twice is one', () => {
    const twice = (quantity: string, value: number): LvgmcRow | undefined =>
      rowOf(records('readings', (rows) => [...rows, { STATION_ID: RIGA_ID, ABBREVIATION: quantity, DATETIME: '2026-12-28T01:00:00', VALUE: value }]));
    expect(twice('RLH', 88)?.humidityPct).toBe(88);
    expect(twice('RLH', 89)).not.toHaveProperty('humidityPct');
    expect(twice('TDRY', 5)).toBeUndefined();
  });

  it('gives no direction without a speed, and none above 360°', () => {
    const noSpeed = rowOf(reading(RIGA_ID, 'HWNDS', { VALUE: null }));
    for (const key of ['windKmh', 'windDirectionDeg', 'windPeriodMinutes']) expect(noSpeed).not.toHaveProperty(key);
    expect(rowOf(reading(RIGA_ID, 'HWDAV', { VALUE: 361 }))).not.toHaveProperty('windDirectionDeg');
  });

  it('never uses the wind whose period is not stated, nor a gust', () => {
    const more = rowOf(records('readings', (rows) => [
      ...rows.filter((r) => !(r.STATION_ID === RIGA_ID && r.ABBREVIATION === 'HWNDS')),
      ...['WNS10', 'HWSMX'].map((quantity) => ({ STATION_ID: RIGA_ID, ABBREVIATION: quantity, DATETIME: '2026-12-28T01:00:00', VALUE: 9 }))
    ]));
    for (const key of ['windKmh', 'gustKmh']) expect(more).not.toHaveProperty(key);
  });

  it('reads the stamp as UTC in every zone of the server', () => {
    const saved = process.env.TZ;
    try {
      for (const zone of ['America/Denver', 'Europe/Riga', 'UTC']) {
        process.env.TZ = zone;
        expect(rowOf(load('readings'))?.observedAtMs).toBe(ONE);
      }
    } finally {
      if (saved === undefined) delete process.env.TZ;
      else process.env.TZ = saved;
    }
  });

  it('skips a record with a bad time or number', () => {
    const bad = (fields: Row): Row => ({ STATION_ID: RIGA_ID, ABBREVIATION: 'TDRY', DATETIME: '2026-12-28T01:10:00', VALUE: 9, ...fields });
    const extra = [null, {}, bad({ DATETIME: '2026-12-32T01:00:00' }), bad({ DATETIME: '2026-12-28T01:10:00Z' }), bad({ DATETIME: 5 }), bad({ STATION_ID: '../x' })];
    expect(rowOf(records('readings', (rows) => [...extra, ...rows]))).toEqual(rowOf(load('readings')));
  });
});

describe.each([
  ['Latvian station list', 'stations', (body: unknown) => parseLvgmcStations(body, NOW)],
  ['Latvian station readings', 'readings', (body: unknown) => parseLvgmcReadings(body)]
] as const)('the envelope of the %s', (label, name, parse) => {
  it.each<[string, () => unknown]>([
    ['nothing', () => ''],
    ['success that is not true', () => ({ ...load(name), success: 'true' })],
    ['another table', () => load(name === 'stations' ? 'readings' : 'stations')],
    ['no records', () => records(name, () => [])],
    ['records that are no list', () => ({ ...load(name), result: { ...load(name).result, records: {} } })],
    ['no readable record', () => records(name, (rows) => rows.map(() => ({ STATION_ID: '-' })))],
    ['over 500 records', () => records(name, (rows) => Array.from({ length: 501 }, () => rows[0]))]
  ])('refuses %s', (_name, body) => {
    expect(() => parse(body())).toThrow(new Error(`${label} returned an unusable response`));
  });
});

describe('the join and the choice', () => {
  const readings = joinLvgmcReadings(parseLvgmcReadings(load('readings')), STATIONS);
  const nearest = (latitude: number, longitude: number, elevation: number, now = NOW): string | undefined =>
    selectMeasuredReading(readings, latitude, longitude, elevation, now, undefined, MEASURED_SLOW_MAX_AGE_MS)?.name;

  it('gives each row the place of its number', () => {
    expect(readings).toHaveLength(27);
    expect(readings.find((entry) => entry.stationId === RIGA_ID)).toEqual(RIGA);
    expect(joinLvgmcReadings(parseLvgmcReadings(load('readings')), [])).toEqual([]);
  });

  it('Riga, Daugavpils, Liepāja and Jūrmala have a station; Valmiera and Tukums have none', () => {
    expect(nearest(56.9496, 24.1052, 7)).toBe('Rīga Universitāte');
    expect(nearest(55.8747, 26.5362, 95)).toBe('Daugavpils');
    expect(nearest(56.5047, 21.0108, 5)).toBe('Liepāja piekraste');
    expect(nearest(56.968, 23.77, 5)).toBe('Daugavgrīva');
    expect(nearest(57.5411, 25.4275, 50)).toBeUndefined();
    expect(nearest(56.967, 23.155, 60)).toBeUndefined();
  });

  it('is shown at 79 minutes, and not at 91', () => {
    expect(nearest(56.9496, 24.1052, 7, ONE + 79 * 60_000)).toBe('Rīga Universitāte');
    expect(nearest(56.9496, 24.1052, 7, ONE + 91 * 60_000)).toBeUndefined();
  });

  it('says that the wind is the mean of an hour', () => {
    expect(windLine(RIGA, METRIC_PREFERENCES)).toBe('11 km/h from the SSW (1-hour average)');
  });
});

const CONTACT = 'the Latvian station readings service';
const SECRETS = ['data.gov', 'datastore', '17460efb', 'c32c7afd', RIGA_ID, 'Universit', '56.9', '24.1'];

describeGarnishRead(mockGet, mockCreate, {
  operation: 'getRows',
  service: 'LVGMC',
  label: 'Latvian station readings',
  contact: CONTACT,
  make: () => new LvgmcObservationsService(),
  call: (service) => service.getRows(),
  body: () => load('readings'),
  client: 0,
  maxBytes: 524_288,
  accept: 'application/json',
  unusable: [['a page', () => '<html></html>'], ['the other table', () => load('stations')]],
  secrets: SECRETS
});

describeGarnishRead(mockGet, mockCreate, {
  operation: 'getStations',
  service: 'LVGMC',
  label: 'Latvian station list',
  contact: CONTACT,
  make: () => new LvgmcObservationsService(),
  call: (service) => service.getStations(),
  body: () => load('stations'),
  client: 1,
  maxBytes: 524_288,
  accept: 'application/json',
  unusable: [['a page', () => '<html></html>'], ['the other table', () => load('readings')]],
  secrets: SECRETS
});

describe('LvgmcObservationsService', () => {
  const URL_OF_BOTH = 'https://data.gov.lv/dati/api/3/action/datastore_search';
  const READINGS = '17460efb-ae99-4d1d-8144-1068f184b05f';
  const LIST = 'c32c7afd-0d05-44fd-8b24-1de85b4bf11d';
  const resourceOf = (config: unknown): unknown => (config as { params: { resource_id: string } }).params.resource_id;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    mockGet.mockReset();
    mockGet.mockImplementation(async (_url: string, config: unknown) => ({
      status: 200,
      data: load(resourceOf(config) === READINGS ? 'readings' : 'stations')
    }));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('asks for the two tables with the exact query and no coordinate, then holds them 10 minutes and 12 hours', async () => {
    const service = new LvgmcObservationsService();
    const readings = await service.getReadingsNear();
    expect(readings.find((entry) => entry.stationId === RIGA_ID)).toEqual(RIGA);
    expect(mockGet.mock.calls).toEqual([
      [URL_OF_BOTH, {
        params: {
          resource_id: READINGS,
          limit: 500,
          sort: 'DATETIME desc',
          fields: 'STATION_ID,ABBREVIATION,DATETIME,VALUE',
          filters: '{"ABBREVIATION":["TDRY","RLH","HWNDS","HWDAV","HPRAB"]}'
        }
      }],
      [URL_OF_BOTH, { params: { resource_id: LIST, limit: 500 } }]
    ]);
    await service.getReadingsNear();
    expect(mockGet).toHaveBeenCalledTimes(2);
    vi.setSystemTime(NOW + 10 * 60_000 + 1);
    await service.getReadingsNear();
    expect(mockGet.mock.calls.slice(2).map(([, config]) => resourceOf(config))).toEqual([READINGS]);
    vi.setSystemTime(NOW + 12 * HOUR + 1);
    await service.getReadingsNear();
    expect(mockGet.mock.calls.slice(3).map(([, config]) => resourceOf(config))).toEqual([READINGS, LIST]);
  });

  it('a 404 while the portal reloads the table is one log line and an error, never none, and does not rest the source', async () => {
    const service = new LvgmcObservationsService();
    const gone = Object.assign(new Error('x'), { response: { status: 404, data: { success: false } } });
    const answer = mockGet.getMockImplementation() as (url: string, config: unknown) => Promise<unknown>;
    mockGet.mockImplementation(async (url: string, config: unknown) => {
      if (resourceOf(config) === READINGS) throw gone;
      return answer(url, config);
    });
    for (let i = 0; i < 5; i++) await expect(service.getReadingsNear()).rejects.toThrow('Latvian station readings returned status 404');
    // Five requests for the readings and one for the list: the breaker never opened.
    expect(mockGet).toHaveBeenCalledTimes(6);
    expect(logger.warn).toHaveBeenCalledTimes(5);
    mockGet.mockImplementation(answer);
    expect(await service.getReadingsNear()).toHaveLength(27);
  });

  it.each([
    ['quantity', (row: Row): Row => ({ ...row, ABBREVIATION: undefined })],
    ['value', (row: Row): Row => ({ ...row, VALUE: undefined })]
  ])('refuses readings that all have no %s, and asks again', async (_name, without) => {
    const service = new LvgmcObservationsService();
    mockGet.mockImplementationOnce(async () => ({ status: 200, data: records('readings', (rows) => rows.map(without)) }));
    await expect(service.getRows()).rejects.toThrow('Latvian station readings returned an unusable response');
    expect(await service.getRows()).toHaveLength(27);
  });

  it('tests the dates when the list arrives, not at each call', async () => {
    const service = new LvgmcObservationsService();
    mockGet.mockImplementation(async () => ({ status: 200, data: station(RIGA_ID, { END_DATE: '2026-12-28T02:00:00' }) }));
    const before = await service.getStations();
    vi.setSystemTime(NOW + 2 * HOUR);
    expect(await service.getStations()).toEqual(before);
    expect(before).toHaveLength(34);
  });
});
