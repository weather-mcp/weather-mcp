/**
 * The Austrian station readings: request parameters, both parsers, the join and the service. `axios` is
 * mocked at `create`, so no socket is opened. The bodies were recorded on 2026-12-27 about 02:07Z and are
 * cut to 16 stations and the six values that are read; every kept station is whole.
 */

import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGet, mockCreate } = vi.hoisted(() => {
  const mockGet = vi.fn();
  return { mockGet, mockCreate: vi.fn((config: unknown) => ({ config, get: (...args: unknown[]): unknown => mockGet(...args) })) };
});
vi.mock('axios', () => ({ default: { create: mockCreate } }));

import { measuredNearbyText, startMeasuredNearby } from '../../src/handlers/measuredNearbySection.js';
import { METRIC_PREFERENCES } from '../../src/config/units.js';
import { GeosphereObservationsService } from '../../src/services/geosphereObservations.js';
import type { StationReading } from '../../src/types/measuredStation.js';
import {
  GEOSPHERE_STATIONS_UNUSABLE_MESSAGE,
  GEOSPHERE_UNUSABLE_MESSAGE,
  geosphereRequestParams,
  parseGeosphereRows,
  parseGeosphereStations
} from '../../src/utils/geosphereObservations.js';
import { joinStations, selectMeasuredReading } from '../../src/utils/measuredNearby.js';
import { logger } from '../../src/utils/logger.js';
import { nominatimWithMock } from '../helpers/nominatimFakes.js';
import { describeGarnishRead } from '../helpers/garnishReadContract.js';

const NOW = Date.parse('2026-12-27T02:07:00Z');
const TWO = Date.parse('2026-12-27T02:00:00Z');

interface Slot {
  unit: unknown;
  data: unknown[];
}
interface Feature {
  type: string;
  geometry: { type: string; coordinates: unknown[] } | null;
  properties: { station: unknown; parameters: Record<string, Slot> };
}
interface Readings {
  type: string;
  timestamps: unknown[];
  features: Feature[];
}
interface List {
  stations: Array<Record<string, unknown>>;
}

const load = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../fixtures/geosphere-observations/${name}.json`, import.meta.url), 'utf8'));
const readingsBody = (): Readings => load('readings') as Readings;
const listBody = (): List => load('stations') as List;

const STATIONS = parseGeosphereStations(listBody());
const joined = (body: unknown = readingsBody()): Map<string, StationReading> =>
  new Map(joinStations(parseGeosphereRows(body), STATIONS, NOW).map((reading) => [reading.stationId, reading]));

/** The recorded answer with one station changed. */
function withStation(id: string, change: (feature: Feature) => void): Readings {
  const body = readingsBody();
  const feature = body.features.find((f) => f.properties.station === id);
  if (feature === undefined) throw new Error('no such station in the fixture');
  change(feature);
  return body;
}

describe('geosphereRequestParams', () => {
  it('names the six values and the sorted numbers, and nothing else', () => {
    expect(geosphereRequestParams(['8989035', '11200', '11034'])).toEqual({
      parameters: 'TL,RF,FF,DD,FFX,RR',
      station_ids: '11034,11200,8989035'
    });
  });
});

describe('parseGeosphereRows', () => {
  it('reads Kals with every value, the wind in km/h and the amount of ten minutes', () => {
    expect(joined().get('11200')).toEqual({
      stationId: '11200',
      name: 'KALS',
      latitude: 47.00472222222222,
      longitude: 12.646388888888888,
      elevationM: 1352,
      observedAtMs: TWO,
      temperatureC: -1.6,
      humidityPct: 74,
      windKmh: 1.8,
      windDirectionDeg: 67,
      gustKmh: 3.2 * 3.6,
      precipitation: { mm: 0, periodMinutes: 10, endMs: TWO }
    });
  });

  it('reads a late station at its own time, and not at the last one', () => {
    // Stolzalpe reported last at 01:50; the last element of its arrays is null.
    expect(joined().get('11363')).toMatchObject({
      temperatureC: -0.5,
      humidityPct: 97,
      observedAtMs: Date.parse('2026-12-27T01:50:00Z'),
      precipitation: { mm: 0, periodMinutes: 10, endMs: Date.parse('2026-12-27T01:50:00Z') }
    });
    // A seven-digit number, and a station that gives no wind.
    const rastlboden = joined().get('8989034');
    expect(rastlboden).toMatchObject({ temperatureC: 1.9, observedAtMs: Date.parse('2026-12-27T01:10:00Z') });
    expect(rastlboden).not.toHaveProperty('windKmh');
  });

  it('gives the reading of 16 December its own time, so the choice refuses it', () => {
    const hoheWand = joined().get('11385');
    expect(hoheWand).toMatchObject({ temperatureC: 5.5, observedAtMs: Date.parse('2026-12-16T05:10:00Z') });
    if (hoheWand === undefined) return;
    const at = (nowMs: number): unknown =>
      selectMeasuredReading([hoheWand], hoheWand.latitude, hoheWand.longitude, hoheWand.elevationM, nowMs);
    expect(at(NOW)).toBeNull();
    expect(at(Date.parse('2026-12-16T05:20:00Z'))).not.toBeNull();
  });

  it('takes the newest temperature by its time when the stamps are in another order', () => {
    const body = readingsBody();
    body.timestamps.reverse();
    for (const f of body.features) for (const slot of Object.values(f.properties.parameters)) slot.data.reverse();
    expect(joined(body)).toEqual(joined());
    const kals = body.features.find((f) => f.properties.station === '11200');
    kals?.properties.parameters.TL.data.splice(4, 1, 9.9);
    expect(joined(body).get('11200')).toMatchObject({ temperatureC: -1.6, observedAtMs: TWO });
  });

  it('takes the other values from the index of the temperature only', () => {
    const body = withStation('11200', (f) => {
      f.properties.parameters.TL.data = [null, null, null, -2.2, null];
    });
    expect(joined(body).get('11200')).toEqual({
      stationId: '11200',
      name: 'KALS',
      latitude: 47.00472222222222,
      longitude: 12.646388888888888,
      elevationM: 1352,
      observedAtMs: Date.parse('2026-12-27T01:50:00Z'),
      temperatureC: -2.2
    });
  });

  it('gives no row for a station with no temperature, or with a newest one out of range', () => {
    expect(joined().has('11194')).toBe(false);
    const body = withStation('11200', (f) => {
      f.properties.parameters.TL.data = [null, null, null, -2.2, -99];
    });
    expect(joined(body).has('11200')).toBe(false);
  });

  it.each([
    ['RF', 'humidityPct'],
    ['FF', 'windKmh'],
    ['DD', 'windDirectionDeg'],
    ['FFX', 'gustKmh'],
    ['RR', 'precipitation']
  ])('drops a %s with another unit, or one that is missing or out of range, and nothing else', (parameter, field) => {
    const other = withStation('11200', (f) => {
      f.properties.parameters[parameter].unit = 'x';
    });
    const missing = withStation('11200', (f) => {
      delete f.properties.parameters[parameter];
    });
    const negative = withStation('11200', (f) => {
      f.properties.parameters[parameter].data[4] = -1;
    });
    for (const body of [other, missing, negative]) {
      const reading = joined(body).get('11200');
      expect(reading).not.toHaveProperty(field);
      expect(Object.keys(reading ?? {})).toHaveLength(11);
    }
  });

  it('does not read a temperature with another unit as °C', () => {
    const body = withStation('11200', (f) => {
      f.properties.parameters.TL.unit = 'K';
    });
    expect(joined(body).has('11200')).toBe(false);
  });

  it('leaves out a number with two features, in either order, and keeps the others', () => {
    const body = readingsBody();
    const others = joined().size - 1;
    const kals = body.features.find((f) => f.properties.station === '11200') as Feature;
    const second = (change: (feature: Feature) => void): Feature => {
      const copy = structuredClone(kals);
      change(copy);
      return copy;
    };
    const twins = [
      second((f) => { f.properties.parameters.TL.data[4] = 12; }),
      second((f) => { f.properties.parameters.TL.data.fill(null); }),
      second((f) => { f.geometry = null; })
    ];
    for (const twin of twins) {
      for (const features of [[twin, ...body.features], [...body.features, twin]]) {
        const readings = joined({ ...body, features });
        expect(readings.has('11200')).toBe(false);
        expect(readings.size).toBe(others);
      }
    }
    // An honest answer still: nothing left is no reason to refuse it.
    expect(parseGeosphereRows({ ...body, features: [kals, twins[0]] })).toEqual([]);
  });

  it('gives [] when no station has a temperature', () => {
    const body = readingsBody();
    for (const f of body.features) f.properties.parameters.TL.data.fill(null);
    expect(parseGeosphereRows(body)).toEqual([]);
  });

  const stampsOf = (n: number): Readings => {
    const body = readingsBody();
    const extra = Array.from({ length: n - 5 }, () => '2026-12-15T00:00+00:00');
    body.timestamps = [...extra, ...body.timestamps];
    for (const f of body.features) {
      for (const slot of Object.values(f.properties.parameters)) slot.data = [...extra.map(() => null), ...slot.data];
    }
    return body;
  };
  const stationsOf = (n: number): Readings => {
    const body = readingsBody();
    const [first] = body.features;
    const numbered = (i: number): Feature => ({ ...first, properties: { ...first.properties, station: String(i) } });
    return { ...body, features: Array.from({ length: n }, (_, i) => numbered(i)) };
  };

  it('takes 48 stamps and 500 stations', () => {
    expect(joined(stampsOf(48))).toEqual(joined());
    expect(parseGeosphereRows(stationsOf(500))).toHaveLength(500);
  });

  it.each<[string, () => unknown]>([
    ['another type', () => ({ ...readingsBody(), type: 'x' })],
    ['no stamps', () => ({ ...readingsBody(), timestamps: undefined })],
    ['49 stamps', () => stampsOf(49)],
    ['501 stations', () => stationsOf(501)],
    ['no station, although all were asked for', () => ({ ...readingsBody(), features: [] })],
    ['an array that is shorter than the stamps', () => withStation('11200', (f) => f.properties.parameters.RR.data.pop())],
    ['stamps with one more time', () => ({ ...readingsBody(), timestamps: [...readingsBody().timestamps, '2026-12-27T02:10+00:00'] })],
    ['a stamp with no offset', () => ({ ...readingsBody(), timestamps: [...readingsBody().timestamps.slice(1), '2026-12-27T02:00'] })],
    ['a stamp of a day that does not exist', () => ({ ...readingsBody(), timestamps: [...readingsBody().timestamps.slice(1), '2026-11-31T02:00+00:00'] })],
    ['a renamed temperature', () => {
      const body = readingsBody();
      for (const f of body.features) {
        f.properties.parameters.T = f.properties.parameters.TL;
        delete (f.properties.parameters as Record<string, unknown>).TL;
      }
      return body;
    }],
    ['stations with no number', () => {
      const body = readingsBody();
      for (const f of body.features) f.properties.station = 11200;
      return body;
    }],
    ['stations with no place', () => {
      const body = readingsBody();
      for (const f of body.features) f.geometry = null;
      return body;
    }]
  ])('refuses %s', (_name, body) => {
    expect(() => parseGeosphereRows(body())).toThrow(new Error(GEOSPHERE_UNUSABLE_MESSAGE));
  });
});

describe('parseGeosphereStations', () => {
  it('keeps the active stations, seven-digit numbers included', () => {
    const ids = STATIONS.map((station) => station.stationId);
    expect(listBody().stations).toHaveLength(16);
    expect(ids).toHaveLength(15);
    expect(ids).toContain('8989035');
    expect(ids).not.toContain('11384'); // Hirschenkogel, `is_active` false
    expect(STATIONS.find((station) => station.stationId === '11343')).toEqual({
      stationId: '11343',
      name: 'SONNBLICK - AUTOM.',
      latitude: 47.05416666666667,
      longitude: 12.9575,
      elevationM: 3109
    });
  });

  it('leaves out an entry that cannot be read, and a height that cannot be', () => {
    const [first] = listBody().stations;
    const list = (over: Record<string, unknown>): unknown => ({ stations: [{ ...first, id: '1' }, { ...first, id: '2', ...over }] });
    for (const over of [{ id: 7 }, { id: '1234567890' }, { id: '12a' }, { name: '' }, { lat: null }, { is_active: 'true' }]) {
      expect(parseGeosphereStations(list(over)).map((station) => station.stationId)).toEqual(['1']);
    }
    for (const altitude of [null, 9_999, '931']) {
      expect(parseGeosphereStations(list({ altitude }))[1]).not.toHaveProperty('elevationM');
    }
  });

  it.each<[string, () => unknown]>([
    ['no list', () => ({})],
    ['an empty list', () => ({ stations: [] })],
    ['a list with no active station', () => ({ stations: listBody().stations.map((s) => ({ ...s, is_active: false })) })],
    ['501 stations', () => ({ stations: Array.from({ length: 501 }, () => listBody().stations[0]) })]
  ])('refuses %s', (_name, body) => {
    expect(() => parseGeosphereStations(body())).toThrow(new Error(GEOSPHERE_STATIONS_UNUSABLE_MESSAGE));
  });
});

describe('the choice, on the recorded answer', () => {
  const pick = (latitude: number, longitude: number, elevation: number): string | undefined =>
    selectMeasuredReading([...joined().values()], latitude, longitude, elevation, NOW)?.name;

  it.each([
    ['Heiligenblut, not the summit of Sonnblick', 47.04, 12.84, 1_288, 'KALS'],
    ['Igls, not the floor of the valley', 47.23, 11.41, 870, 'INNSBRUCK/HUNGERBURG'],
    ['the Grossglockner, no station at its height', 47.0742, 12.6939, 3_700, undefined],
    ['Vienna', 48.2085, 16.3721, 171, 'WIEN-INNERE STADT']
  ])('%s', (_name, latitude, longitude, elevation, expected) => {
    expect(pick(latitude, longitude, elevation)).toBe(expected);
  });
});

const CONTACT = 'the Austrian station readings service';
const SECRETS = ['dataset.api.hub', '47.0', '12.6', 'KALS', '11200'];

describeGarnishRead(mockGet, mockCreate, {
  operation: 'getRows',
  service: 'GeoSphere',
  label: 'Austrian station readings',
  contact: CONTACT,
  make: () => new GeosphereObservationsService(),
  call: (service) => service.getRows(['11200', '8989035']),
  body: readingsBody,
  client: 0,
  maxBytes: 2_097_152,
  timeoutMs: 30_000,
  accept: 'application/json',
  unusable: [['an answer with no station', () => ({ ...readingsBody(), features: [] })]],
  secrets: SECRETS
});

describeGarnishRead(mockGet, mockCreate, {
  operation: 'getStations',
  service: 'GeoSphere',
  label: 'Austrian station list',
  contact: CONTACT,
  make: () => new GeosphereObservationsService(),
  call: (service) => service.getStations(),
  body: listBody,
  client: 1,
  maxBytes: 1_048_576,
  timeoutMs: 30_000,
  accept: 'application/json',
  unusable: [
    ['a list with no station', () => ({ stations: [] })],
    ['a list whose one station contradicts itself', () => {
      const [first] = listBody().stations;
      return { stations: [{ ...first, is_active: true }, { ...first, is_active: true, altitude: 12 }] };
    }]
  ],
  secrets: SECRETS
});

describe('GeosphereObservationsService', () => {
  let readings: () => unknown;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    readings = readingsBody;
    mockCreate.mockClear();
    mockGet.mockReset();
    mockGet.mockImplementation(async (url: string) => ({
      status: 200,
      data: url.endsWith('/metadata') ? listBody() : readings()
    }));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('asks for the list and then for every active number, in two requests for ten places', async () => {
    const service = new GeosphereObservationsService();
    const source: { getReadingsNear(latitude: number, longitude: number): Promise<StationReading[]> } = service;
    for (let i = 0; i < 10; i++) expect(await source.getReadingsNear(47.1234 + i / 10, 13.5678)).toHaveLength(13);
    expect(mockGet.mock.calls).toEqual([
      ['https://dataset.api.hub.geosphere.at/v1/station/current/tawes-v1-10min/metadata', { params: {} }],
      [
        'https://dataset.api.hub.geosphere.at/v1/station/current/tawes-v1-10min',
        { params: geosphereRequestParams(STATIONS.map((station) => station.stationId)) }
      ]
    ]);
    const sent = JSON.stringify(mockGet.mock.calls);
    expect(sent).toContain('8989035');
    expect(sent).not.toMatch(/1234|5678|47\.|13\.5/);
  });

  it('asks for the readings again after 10 minutes, and for the list after 12 hours', async () => {
    const service = new GeosphereObservationsService();
    await service.getReadingsNear();
    vi.setSystemTime(NOW + 10 * 60_000 + 1);
    await service.getReadingsNear();
    expect(mockGet).toHaveBeenCalledTimes(3);
    vi.setSystemTime(NOW + 12 * 3_600_000 + 1);
    await service.getReadingsNear();
    expect(mockGet).toHaveBeenCalledTimes(5);
  });

  it('never lets the transport send a request twice', () => {
    new GeosphereObservationsService();
    expect(mockCreate).toHaveBeenCalledTimes(2);
    for (const [config] of mockCreate.mock.calls) expect(config).toMatchObject({ repeatOnReset: false });
  });

  it('a list that is held does not clear the failures of the readings (C6)', async () => {
    readings = () => 'down';
    const service = new GeosphereObservationsService();
    for (let i = 0; i < 4; i++) await expect(service.getReadingsNear()).rejects.toThrow('Austrian station readings');
    expect(mockGet).toHaveBeenCalledTimes(4);
    expect(await service.getStations()).toHaveLength(15);
  });
});

describe('a slow answer, through the section', () => {
  const LIST = '/metadata';
  let listMs: number;
  let rowsMs: number;
  /** Both paths in the order in which they were asked for. */
  const asked = (): string[] => mockGet.mock.calls.map(([url]) => (String(url).endsWith(LIST) ? 'list' : 'rows'));

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    listMs = 0;
    rowsMs = 0;
    mockCreate.mockClear();
    mockGet.mockReset();
    // The answer after its delay, or the seam's timeout at the cap that the client was built with.
    mockGet.mockImplementation((url: string) => {
      const isList = url.endsWith(LIST);
      const { timeout } = mockCreate.mock.calls[isList ? 1 : 0]?.[0] as { timeout: number };
      const delay = isList ? listMs : rowsMs;
      return new Promise((resolve, reject) => {
        if (delay > timeout) setTimeout(() => reject(Object.assign(new Error('late'), { code: 'ECONNABORTED' })), timeout);
        else setTimeout(() => resolve({ status: 200, data: isList ? listBody() : readingsBody() }), delay);
      });
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** One call at Heiligenblut: its text, the time it took and the lookups of the country. */
  function caller(service: GeosphereObservationsService): () => Promise<{ text: string; tookMs: number; lookups: number }> {
    return async () => {
      const nominatim = nominatimWithMock(async () => 'at');
      const startedAt = Date.now();
      const sources = { fmi: service, dmi: service, geosphere: service, smhi: service, meteoswiss: service, dwd: service, arso: service, chmi: service, lvgmc: service, rmi: service, knmi: service, metno: service, southtyrol: service, trentino: service };
      const inHand = await startMeasuredNearby(sources, nominatim.service, 47.04, 12.84, undefined)?.(1_288);
      const tookMs = Date.now() - startedAt;
      const text = measuredNearbyText(inHand ?? null, METRIC_PREFERENCES, Date.now());
      return { text, tookMs, lookups: nominatim.reverseCountry.mock.calls.length };
    };
  }

  it('readings after 22 s: the first call ends at 6 s without them, the second has them and sends nothing', async () => {
    rowsMs = 22_000;
    const call = caller(new GeosphereObservationsService());
    const first = call();
    await vi.advanceTimersByTimeAsync(6_000);
    expect(await first).toEqual({ text: '', tookMs: 6_000, lookups: 0 });
    await vi.advanceTimersByTimeAsync(16_000);
    expect(asked()).toEqual(['list', 'rows']);

    const second = call();
    await vi.advanceTimersByTimeAsync(0);
    const { text, tookMs, lookups } = await second;
    expect(text).toContain('**Station:** KALS');
    // The age is that of the second call.
    expect(text).toContain('(7 minutes ago)');
    expect({ tookMs, lookups }).toEqual({ tookMs: 0, lookups: 1 });
    expect(asked()).toEqual(['list', 'rows']);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('a call that comes while the request is on its way joins it', async () => {
    rowsMs = 10_000;
    const call = caller(new GeosphereObservationsService());
    const calls = Promise.all([call(), call()]);
    await vi.advanceTimersByTimeAsync(6_000);
    expect((await calls).map(({ text }) => text)).toEqual(['', '']);
    const third = call();
    await vi.advanceTimersByTimeAsync(4_000);
    expect(await third).toMatchObject({ tookMs: 4_000, lookups: 1, text: expect.stringContaining('KALS') as string });
    expect(asked()).toEqual(['list', 'rows']);
  });

  it('a station list after the wait starts no request for readings; the next call does', async () => {
    listMs = 8_000;
    const call = caller(new GeosphereObservationsService());
    const first = call();
    await vi.advanceTimersByTimeAsync(6_000);
    expect((await first).text).toBe('');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(asked()).toEqual(['list']);
    const second = call();
    await vi.advanceTimersByTimeAsync(0);
    expect((await second).text).toContain('KALS');
    expect(asked()).toEqual(['list', 'rows']);
  });

  it('a request ends at 30 s, with one warn', async () => {
    rowsMs = 31_000;
    const first = caller(new GeosphereObservationsService())();
    await vi.advanceTimersByTimeAsync(29_999);
    expect((await first).text).toBe('');
    expect(logger.warn).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });
});
