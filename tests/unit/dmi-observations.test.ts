/**
 * The Danish, Greenlandic and Faroese station readings: request parameters, both parsers, the join and
 * the service. `axios` is mocked at `create`, so no socket is opened. The bodies were recorded on
 * 2026-12-27 about 02:05Z. Nuuk and Tórshavn are whole; Copenhagen is cut to the values that are read,
 * and the station list to 11 numbers with all their history. Their counts are those of the cut.
 */

import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGet, mockCreate } = vi.hoisted(() => {
  const mockGet = vi.fn();
  return { mockGet, mockCreate: vi.fn((config: unknown) => ({ config, get: (...args: unknown[]): unknown => mockGet(...args) })) };
});
vi.mock('axios', () => ({ default: { create: mockCreate } }));

import { DmiObservationsService } from '../../src/services/dmiObservations.js';
import {
  DMI_STATIONS_UNUSABLE_MESSAGE,
  DMI_UNUSABLE_MESSAGE,
  dmiRequestParams,
  dmiStationParams,
  parseDmiRows,
  parseDmiStations
} from '../../src/utils/dmiObservations.js';
import { joinStations, measuredBox, selectMeasuredReading } from '../../src/utils/measuredNearby.js';
import { logger } from '../../src/utils/logger.js';
import { describeGarnishRead } from '../helpers/garnishReadContract.js';

const NOW = Date.parse('2026-12-27T02:06:00Z');
const TWO = Date.parse('2026-12-27T02:00:00Z');
const NUUK = { latitude: 64.1814, longitude: -51.6941 };

interface Feature {
  geometry: { type: string; coordinates: unknown[] } | null;
  properties: Record<string, unknown>;
}
interface Page {
  type: string;
  numberReturned?: unknown;
  features: Feature[];
}

const load = (name: string): Page =>
  JSON.parse(readFileSync(new URL(`../fixtures/dmi-observations/${name}.json`, import.meta.url), 'utf8')) as Page;

/** A page whose own count follows its rows. */
function page(features: Feature[], name = 'nuuk'): Page {
  return { ...load(name), features, numberReturned: features.length };
}

function observation(parameterId: string, value: unknown, observed = '2026-12-27T02:00:00Z'): Feature {
  return {
    geometry: { type: 'Point', coordinates: [-51.7308, 64.1833] },
    properties: { parameterId, value, observed, stationId: '04250' }
  };
}

const STATIONS = parseDmiStations(load('stations'));
const readingsOf = (name: string): ReturnType<typeof joinStations> =>
  joinStations(parseDmiRows(load(name)), STATIONS, NOW);

describe('request parameters', () => {
  it('asks for one hour in the box around the 2 dp point, and for the list without a place', () => {
    expect(dmiRequestParams(NUUK.latitude, NUUK.longitude)).toEqual({
      bbox: measuredBox(64.18, -51.69),
      period: 'latest-hour',
      limit: 2000
    });
    expect(dmiStationParams()).toEqual({ status: 'Active', limit: 10_000 });
  });
});

describe('parseDmiRows', () => {
  it('reads Nuuk as one reading with its current name, place and height', () => {
    expect(readingsOf('nuuk')).toEqual([
      {
        stationId: '04250',
        name: 'Nuuk',
        latitude: 64.1833,
        longitude: -51.7308,
        elevationM: 79.65,
        observedAtMs: TWO,
        temperatureC: -6.48,
        humidityPct: 61.52,
        windKmh: 8.11 * 3.6,
        windDirectionDeg: 276.1,
        gustKmh: 10.88 * 3.6,
        precipitation: { mm: 0, periodMinutes: 60, endMs: TWO }
      }
    ]);
  });

  it('reads Tórshavn, which gives no gust', () => {
    const [reading, ...rest] = readingsOf('torshavn');
    expect(rest).toEqual([]);
    expect(reading).toMatchObject({ stationId: '06011', temperatureC: 3.2, elevationM: 54, humidityPct: 83 });
    expect(reading).not.toHaveProperty('gustKmh');
  });

  it('gives one reading for each Copenhagen station with a temperature, and none for the others', () => {
    const readings = readingsOf('copenhagen');
    expect(readings.map((r) => r.stationId).sort()).toEqual(['06174', '06180', '06181', '06183', '06186', '06188']);
    expect(readings.find((r) => r.stationId === '06186')).not.toHaveProperty('windKmh');
    const chosen = selectMeasuredReading(readings, 55.6761, 12.5683, 7, NOW);
    expect(chosen?.stationId).toBe('06186');
  });

  it('takes the other values at the time of the temperature only', () => {
    const [row] = parseDmiRows(
      page([
        observation('temp_dry', -5, '2026-12-27T01:50:00Z'),
        observation('humidity', 60, '2026-12-27T02:00:00Z'),
        observation('humidity', 61, '2026-12-27T01:50:00Z'),
        observation('wind_speed', 8, '2026-12-27T02:00:00Z'),
        observation('precip_past1h', 0.4, '2026-12-27T01:00:00Z')
      ])
    );
    expect(row).toEqual({
      stationId: '04250',
      latitude: 64.1833,
      longitude: -51.7308,
      observedAtMs: Date.parse('2026-12-27T01:50:00Z'),
      temperatureC: -5,
      humidityPct: 61,
      precipitation: { mm: 0.4, periodMinutes: 60, endMs: Date.parse('2026-12-27T01:00:00Z') }
    });
  });

  it('leaves out a value that the station gave only at an older time', () => {
    const older = '2026-12-27T01:50:00Z';
    const names = ['humidity', 'wind_speed', 'wind_dir', 'wind_max'];
    const [row] = parseDmiRows(page([observation('temp_dry', -5), ...names.map((name) => observation(name, 50, older))]));
    expect(Object.keys(row).sort()).toEqual(['latitude', 'longitude', 'observedAtMs', 'stationId', 'temperatureC']);
  });

  it('uses no value that the same number sent from another place', () => {
    // Nuuk's own older place in the list, 2.1 km away.
    const elsewhere = (feature: Feature): Feature => ({
      ...feature,
      geometry: { type: 'Point', coordinates: [-51.75, 64.1667] }
    });
    const moved = load('nuuk').features.map((f) =>
      ['humidity', 'precip_past1h'].includes(String(f.properties.parameterId)) ? elsewhere(f) : f
    );
    const [reading] = joinStations(parseDmiRows(page(moved)), STATIONS, NOW);
    expect(reading).toMatchObject({ stationId: '04250', temperatureC: -6.48, windKmh: 8.11 * 3.6 });
    expect(reading).not.toHaveProperty('humidityPct');
    expect(reading).not.toHaveProperty('precipitation');

    // One from elsewhere hides none from here, although it is first or newer.
    const older = '2026-12-27T01:00:00Z';
    const [row] = parseDmiRows(
      page([
        observation('temp_dry', -5),
        elsewhere(observation('humidity', 99)),
        observation('humidity', 60),
        elsewhere(observation('precip_past1h', 9)),
        observation('precip_past1h', 0.4, older)
      ])
    );
    expect(row).toMatchObject({ humidityPct: 60, precipitation: { mm: 0.4, periodMinutes: 60, endMs: Date.parse(older) } });
  });

  it('gives no row for a newest temperature that is out of range', () => {
    const older = observation('temp_dry', -5, '2026-12-27T01:50:00Z');
    expect(parseDmiRows(page([observation('temp_dry', -99.9), older]))).toEqual([]);
    expect(parseDmiRows(page([observation('temp_dry', null), older]))[0]?.temperatureC).toBe(-5);
  });

  it('never prints a trace of -0.1 as a reading, and reads a 0', () => {
    const with_ = (mm: unknown): unknown =>
      parseDmiRows(page([observation('temp_dry', -5), observation('precip_past1h', mm)]))[0]?.precipitation;
    expect(with_(-0.1)).toBeUndefined();
    expect(with_(null)).toBeUndefined();
    expect(with_('0')).toBeUndefined();
    expect(with_(0)).toEqual({ mm: 0, periodMinutes: 60, endMs: TWO });
  });

  it('leaves out values out of range', () => {
    const [row] = parseDmiRows(
      page([
        observation('temp_dry', -5),
        observation('humidity', 100.4),
        observation('wind_speed', -1),
        observation('wind_dir', 361),
        observation('wind_max', 90)
      ])
    );
    expect(Object.keys(row).sort()).toEqual(['latitude', 'longitude', 'observedAtMs', 'stationId', 'temperatureC']);
  });

  it('gives [] for a box with no observation, and for stations with no temperature', () => {
    expect(parseDmiRows(page([]))).toEqual([]);
    expect(parseDmiRows(page([observation('precip_past1h', 0), observation('temp_dry', null)]))).toEqual([]);
  });

  it('takes a page with a next link, because DMI sends one on every page', () => {
    const body = load('nuuk') as Page & { links: Array<{ rel: string }> };
    expect(body.links.some((link) => link.rel === 'next')).toBe(true);
    expect(parseDmiRows(body)).toHaveLength(1);
  });

  const many = (n: number): Page => page(Array.from({ length: n }, () => observation('temp_dry', -5)));

  it('takes 1,999 rows, and refuses 2,000: some may be missing', () => {
    expect(parseDmiRows(many(1_999))).toHaveLength(1);
    expect(() => parseDmiRows(many(2_000))).toThrow(new Error(DMI_UNUSABLE_MESSAGE));
  });

  it.each<[string, () => unknown]>([
    ['another type', () => ({ ...load('nuuk'), type: 'Error' })],
    ['no list', () => ({ type: 'FeatureCollection' })],
    ['a count above the rows', () => ({ ...load('nuuk'), numberReturned: 102 })],
    ['rows with no station', () => page([{ ...observation('temp_dry', 1), properties: { value: 1 } }])],
    ['rows with no offset in the time', () => page([observation('temp_dry', 1, '2026-12-27T02:00:00')])],
    ['rows of a day that does not exist', () => page([observation('temp_dry', 1, '2026-11-31T02:00:00Z')])],
    ['rows with no place', () => page([{ ...observation('temp_dry', 1), geometry: null }])],
    ['junk', () => page([null, 1, 'x'] as unknown as Feature[])]
  ])('refuses %s', (_name, body) => {
    expect(() => parseDmiRows(body())).toThrow(new Error(DMI_UNUSABLE_MESSAGE));
  });
});

describe('parseDmiStations', () => {
  const list = load('stations');
  const nuuk = list.features.filter((f) => f.properties.stationId === '04250');
  const current = nuuk[nuuk.length - 1];
  const withCurrent = (properties: Record<string, unknown>): Feature => ({
    ...current,
    properties: { ...current.properties, ...properties }
  });

  it('keeps the current entry of each number and no history', () => {
    expect(nuuk).toHaveLength(4);
    expect(nuuk[0].geometry?.coordinates).toEqual([-51.75, 64.1667]);
    expect(STATIONS.filter((s) => s.stationId === '04250')).toEqual([
      {
        stationId: '04250',
        name: 'Nuuk',
        latitude: 64.1833,
        longitude: -51.7308,
        elevationM: 79.65,
        validFromMs: Date.parse('2025-09-04T07:58:51Z')
      }
    ]);
    expect(new Set(STATIONS.map((s) => s.stationId)).size).toBe(STATIONS.length);
    // Every entry of 06018 in the cut has ended, so the number is not there at all.
    expect(list.features.some((f) => f.properties.stationId === '06018')).toBe(true);
    expect(STATIONS.some((s) => s.stationId === '06018')).toBe(false);
  });

  it('leaves out a station whose operation has ended', () => {
    const ended = withCurrent({ operationTo: '2026-12-01T00:00:00Z' });
    const other = withCurrent({ stationId: '04251' });
    expect(parseDmiStations(page([ended, other])).map((s) => s.stationId)).toEqual(['04251']);
  });

  it.each([null, 999, -999, 6_001, '79.65'])('reads a height of %s as not known', (stationHeight) => {
    expect(parseDmiStations(page([withCurrent({ stationHeight })]))[0]).not.toHaveProperty('elevationM');
  });

  it('drops a number that is current twice with different content', () => {
    const other = withCurrent({ stationId: '04251' });
    expect(parseDmiStations(page([current, other, withCurrent({ stationHeight: 12 })])).map((s) => s.stationId)).toEqual([
      '04251'
    ]);
  });

  it.each<[string, () => unknown]>([
    ['a list without its one current entry', () => page(nuuk.slice(0, 3))],
    ['a cut list that still gives its count', () => ({ ...list, features: list.features.filter((f) => f !== current) })],
    ['an empty list', () => page([])],
    ['a renamed end of validity', () => page([{ ...current, properties: { ...current.properties, validTo: undefined } }])],
    ['a list at its limit', () => page(Array.from({ length: 10_000 }, () => current))],
    ['no list', () => ({ type: 'FeatureCollection' })],
    ['another type', () => ({ ...list, type: 'x' })]
  ])('refuses %s', (_name, body) => {
    expect(() => parseDmiStations(body())).toThrow(new Error(DMI_STATIONS_UNUSABLE_MESSAGE));
  });
});

const CONTACT = 'the Danish station readings service';
const SECRETS = ['opendataapi.dmi.dk', '64.1', '51.69', '51.73', 'Nuuk', '04250'];

describeGarnishRead(mockGet, mockCreate, {
  operation: 'getRowsNear',
  service: 'DMI',
  label: 'Danish station readings',
  contact: CONTACT,
  make: () => new DmiObservationsService(),
  call: (service) => service.getRowsNear(NUUK.latitude, NUUK.longitude),
  body: () => load('nuuk'),
  client: 0,
  maxBytes: 1_572_864,
  accept: 'application/json',
  unusable: [['a page that is no collection', () => ({ status: 400 })]],
  secrets: SECRETS
});

describeGarnishRead(mockGet, mockCreate, {
  operation: 'getStations',
  service: 'DMI',
  label: 'Danish station list',
  contact: CONTACT,
  make: () => new DmiObservationsService(),
  call: (service) => service.getStations(),
  body: () => load('stations'),
  client: 1,
  maxBytes: 8_388_608,
  accept: 'application/json',
  unusable: [
    ['a cut list', () => ({ ...load('stations'), numberReturned: 1_220 })],
    ['a list whose one station contradicts itself', () => {
      const current = load('stations').features.filter((f) => f.properties.stationId === '04250').slice(-1)[0];
      return page([current, { ...current, properties: { ...current.properties, stationHeight: 12 } }]);
    }]
  ],
  secrets: SECRETS
});

describe('DmiObservationsService', () => {
  let rows: () => unknown;
  let stations: () => unknown;
  const urls = (): string[] => mockGet.mock.calls.map((call) => String(call[0]));

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
    rows = () => load('nuuk');
    stations = () => load('stations');
    mockGet.mockReset();
    mockGet.mockImplementation(async (url: string) => ({
      status: 200,
      data: url.includes('/station/') ? stations() : rows()
    }));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const ask = (service: DmiObservationsService, latitude = NUUK.latitude): ReturnType<DmiObservationsService['getReadingsNear']> =>
    service.getReadingsNear(latitude, NUUK.longitude);

  it('sends both requests, the rows with the rounded box only', async () => {
    expect(await ask(new DmiObservationsService())).toHaveLength(1);
    expect(mockGet.mock.calls).toEqual([
      ['https://opendataapi.dmi.dk/v2/metObs/collections/observation/items', { params: dmiRequestParams(64.18, -51.69) }],
      ['https://opendataapi.dmi.dk/v2/metObs/collections/station/items', { params: dmiStationParams() }]
    ]);
    expect(JSON.stringify(mockGet.mock.calls)).not.toMatch(/64\.1814|51\.6941/);
  });

  it('asks for the rows alone while the list is held, and for both after 12 hours', async () => {
    const service = new DmiObservationsService();
    await ask(service);
    vi.setSystemTime(NOW + 11 * 60_000);
    await ask(service);
    expect(urls().filter((url) => url.includes('/station/'))).toHaveLength(1);
    expect(mockGet).toHaveBeenCalledTimes(3);
    vi.setSystemTime(NOW + 12 * 3_600_000 + 1);
    await ask(service);
    expect(mockGet).toHaveBeenCalledTimes(5);
  });

  it('refuses a cut list, does not keep it, and asks for the list alone the next time', async () => {
    const whole = load('stations');
    const cut = whole.features.filter((f) => !(f.properties.stationId === '04250' && f.properties.validTo === null));
    expect(cut).toHaveLength(whole.features.length - 1);
    stations = () => ({ ...whole, features: cut });
    const service = new DmiObservationsService();
    await expect(ask(service)).rejects.toThrow(DMI_STATIONS_UNUSABLE_MESSAGE);
    stations = () => whole;
    mockGet.mockClear();
    expect(await ask(service)).toHaveLength(1);
    expect(urls()).toEqual(['https://opendataapi.dmi.dk/v2/metObs/collections/station/items']);
  });

  it('sees an entry that starts later once the clock has passed it, with the list still held', async () => {
    const whole = load('stations');
    stations = () => ({
      ...whole,
      features: whole.features.map((f) =>
        f.properties.stationId === '04250' && f.properties.validTo === null
          ? { ...f, properties: { ...f.properties, validFrom: '2026-12-27T02:10:00Z' } }
          : f
      )
    });
    const service = new DmiObservationsService();
    expect(await ask(service)).toEqual([]);
    vi.setSystemTime(Date.parse('2026-12-27T02:10:00Z'));
    expect(await ask(service)).toHaveLength(1);
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('gives [] when no station is in the box, and drops a station that has moved', async () => {
    rows = () => page([]);
    expect(await ask(new DmiObservationsService())).toEqual([]);
    rows = () => {
      const moved = load('nuuk');
      for (const f of moved.features) f.geometry = { type: 'Point', coordinates: [-51.7308, 64.1833 + 1.1 / 111.195] };
      return moved;
    };
    expect(await ask(new DmiObservationsService())).toEqual([]);
  });

  it('a list that answers does not clear the failures of the rows (C6)', async () => {
    rows = () => 'down';
    const service = new DmiObservationsService();
    for (let i = 0; i < 4; i++) await expect(ask(service, 60 + i)).rejects.toThrow('Danish station readings');
    expect(urls().filter((url) => url.includes('/observation/'))).toHaveLength(3);
    expect(await service.getStations()).toEqual(STATIONS);
  });

  it('two failures at once leave no unhandled rejection', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    rows = () => 'down';
    stations = () => 'down';
    await expect(ask(new DmiObservationsService())).rejects.toThrow('returned an unusable response');
    await new Promise((resolve) => setImmediate(resolve));
    process.off('unhandledRejection', unhandled);
    expect(unhandled).not.toHaveBeenCalled();
  });
});
