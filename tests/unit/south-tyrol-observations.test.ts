/**
 * The station values of the Province of Bolzano (South Tyrol, Italy): the stamp with its zone word, the two parsers,
 * the join, the choice and the reads.
 *
 * Fixtures recorded 2026-12-31 00:53 UTC. Eleven stations are whole; of the others only the temperature, the humidity
 * and the fields that are read, so that the lists have their real length. The summer stamps are those of the time series of
 * the same service (July and the two nights of the clock change of 2026).
 */

import { readFileSync } from 'node:fs';
import { DateTime, Settings } from 'luxon';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGet, mockCreate } = vi.hoisted(() => {
  const get = vi.fn();
  return { mockGet: get, mockCreate: vi.fn(() => ({ get })) };
});
vi.mock('axios', async (importOriginal) => {
  const actual = await importOriginal<typeof import('axios')>();
  return { ...actual, default: { ...actual.default, create: mockCreate } };
});

import { SouthTyrolObservationsService } from '../../src/services/southTyrolObservations.js';
import type { StationInfo } from '../../src/types/measuredStation.js';
import { selectMeasuredReading } from '../../src/utils/measuredNearby.js';
import {
  joinSouthTyrolReadings,
  parseSouthTyrolReadings,
  parseSouthTyrolStations,
  southTyrolStampMs,
  type SouthTyrolRow
} from '../../src/utils/southTyrolObservations.js';
import { logger } from '../../src/utils/logger.js';
import { describeGarnishRead } from '../helpers/garnishReadContract.js';

const NOW = Date.parse('2026-12-31T00:53:46Z');
const HALF_PAST = Date.parse('2026-12-31T00:30:00Z');
const MIN = 60_000;

type Row = Record<string, unknown>;
interface Feature { properties: Row }
const file = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../fixtures/south-tyrol-observations/${name}.json`, import.meta.url), 'utf8'));
const sensors = (): Row[] => file('sensors') as Row[];
const list = (change: (features: Feature[]) => unknown = (features) => features): Row => {
  const body = file('stations') as { features: Feature[] };
  return { ...body, features: change(body.features) };
};

const BOLZANO = '83200MS';
/** The sensors with fields of one of them changed. */
const sensor = (id: string, type: string, fields: Row): Row[] =>
  sensors().map((row) => (row.SCODE === id && row.TYPE === type ? { ...row, ...fields } : row));
/** The list with fields of one station changed. */
const station = (fields: Row, id = BOLZANO): Row =>
  list((features) => features.map((f) => (f.properties.SCODE === id ? { ...f, properties: { ...f.properties, ...fields } } : f)));
const rowOf = (body: unknown, id = BOLZANO): SouthTyrolRow | undefined => parseSouthTyrolReadings(body).find((row) => row.stationId === id);
const infoOf = (body: unknown, id = BOLZANO): StationInfo | undefined => parseSouthTyrolStations(body).find((entry) => entry.stationId === id);

describe('southTyrolStampMs', () => {
  it.each([
    ['2026-12-31T01:30:00CET', '2026-12-31T00:30:00Z'],
    ['2026-07-15T23:50:00CEST', '2026-07-15T21:50:00Z'],
    // The night in October: the hour from 02:00 stands twice, and the word tells the two apart.
    ['2026-10-25T02:50:00CEST', '2026-10-25T00:50:00Z'],
    ['2026-10-25T02:00:00CET', '2026-10-25T01:00:00Z'],
    ['2026-10-25T03:00:00CET', '2026-10-25T02:00:00Z'],
    // The night in March.
    ['2026-03-29T01:50:00CET', '2026-03-29T00:50:00Z'],
    ['2026-03-29T03:00:00CEST', '2026-03-29T01:00:00Z']
  ])('%s is %s', (stamp, utc) => {
    expect(southTyrolStampMs(stamp)).toBe(Date.parse(utc));
  });

  it.each([
    ['the winter word in summer', '2026-07-15T23:50:00CET'],
    ['the summer word in winter', '2026-12-31T01:30:00CEST'],
    ['the hour that March leaves out', '2026-03-29T02:30:00CET'],
    ['no word', '2026-12-31T01:30:00'],
    ['another word', '2026-12-31T01:30:00UTC'],
    ['an offset', '2026-12-31T01:30:00+01:00'],
    ['a day that does not exist', '2026-02-30T01:30:00CET'],
    ['no text', 1_798_000_000_000],
    ['nothing', undefined]
  ])('refuses %s', (_name, stamp) => {
    expect(southTyrolStampMs(stamp)).toBeUndefined();
  });

  it('is the same in every zone of the server', () => {
    const saved = process.env.TZ;
    try {
      for (const [zone, local] of [['America/Denver', '17:30'], ['Europe/Rome', '01:30'], ['UTC', '00:30']]) {
        process.env.TZ = zone;
        // Luxon keeps its formatters: without the reset each turn has the zone of the first (G303).
        Settings.resetCaches();
        expect(DateTime.fromMillis(HALF_PAST).toLocaleString(DateTime.TIME_24_SIMPLE)).toBe(local);
        expect(southTyrolStampMs('2026-12-31T01:30:00CET')).toBe(HALF_PAST);
      }
    } finally {
      if (saved === undefined) delete process.env.TZ;
      else process.env.TZ = saved;
      Settings.resetCaches();
    }
  });
});

describe('parseSouthTyrolStations', () => {
  it('reads the place in degrees, not the metres of the geometry, with both names', () => {
    expect(parseSouthTyrolStations(list())).toHaveLength(231);
    expect(infoOf(list())).toEqual({
      stationId: BOLZANO, name: 'Bozen / Bolzano', latitude: 46.4977, longitude: 11.3128, elevationM: 245
    });
  });

  it('gives one name when both are the same, or one is missing', () => {
    expect(infoOf(list(), '31810SF')?.name).toBe('Ladurns');
    expect(infoOf(station({ NAME_I: null }))?.name).toBe('Bozen');
    expect(infoOf(station({ NAME_D: ' ' }))?.name).toBe('Bolzano');
    expect(infoOf(station({ NAME_D: null, NAME_I: '' }))).toBeUndefined();
  });

  it('a height of 0 is no height, as at the river gauge of Staben', () => {
    expect(infoOf(list(), '14750PG')).not.toHaveProperty('elevationM');
    for (const none of [null, '245', 9_000]) expect(infoOf(station({ ALT: none }))).not.toHaveProperty('elevationM');
  });

  it('leaves out a bad entry, and a number with two places', () => {
    for (const bad of [{ SCODE: '../x' }, { SCODE: 7 }, { LAT: null }, { LONG: '11.3' }, { LAT: 5151214 }]) {
      expect(parseSouthTyrolStations(station(bad))).toHaveLength(230);
    }
    expect(infoOf(list((features) => [...features, { properties: { ...features.find((f) => f.properties.SCODE === BOLZANO)?.properties, LAT: 46.9 } }]))).toBeUndefined();
    expect(parseSouthTyrolStations(list((features) => [null, 'x', {}, ...features]))).toHaveLength(231);
  });
});

describe('parseSouthTyrolReadings', () => {
  it('reads Bolzano by hand: 00:30Z, 1.4 °C, 100 %, and neither wind nor precipitation', () => {
    expect(sensors().filter((row) => row.SCODE === BOLZANO).map((row) => row.TYPE)).toEqual(expect.arrayContaining(['WG', 'WR', 'WG.BOE', 'N']));
    expect(rowOf(sensors())).toEqual({ stationId: BOLZANO, observedAtMs: HALF_PAST, temperatureC: 1.4, humidityPct: 100 });
  });

  it('gives one row for each station with a temperature, and a water station none', () => {
    const ids = parseSouthTyrolReadings(sensors()).map((row) => row.stationId);
    expect(ids).toHaveLength(98);
    expect(ids).toEqual(expect.arrayContaining([
      '23200MS', '31810SF', '45100WS', '59700MS', '61300MS', '79300MS', '83200MS', '85700MS', '88820MS'
    ]));
    expect(ids).not.toContain('14750PG');
  });

  it('Corvara lists its temperature twice: the same value is one, two different ones are none', () => {
    expect(rowOf(sensors(), '61300MS')?.temperatureC).toBe(-0.7);
    const rows = sensors();
    rows.push({ ...rows.find((row) => row.SCODE === '61300MS' && row.TYPE === 'LT'), VALUE: 4 });
    expect(rowOf(rows, '61300MS')).toBeUndefined();
  });

  it('the newest temperature decides, and an older one never stands in', () => {
    const older = { ...sensors().find((row) => row.SCODE === BOLZANO && row.TYPE === 'LT'), DATE: '2026-12-31T01:20:00CET', VALUE: 3 };
    for (const bad of [{ VALUE: 60 }, { VALUE: null }, { VALUE: '1.4' }]) {
      expect(rowOf([...sensor(BOLZANO, 'LT', bad), older])).toBeUndefined();
    }
    expect(rowOf([...sensors(), older])?.temperatureC).toBe(1.4);
  });

  it('a temperature with a value and an unreadable time drops the station, and no older one stands in', () => {
    const base = sensors().find((row) => row.SCODE === BOLZANO && row.TYPE === 'LT');
    const older = { ...base, DATE: '2026-12-31T01:20:00CET', VALUE: 3 };
    for (const DATE of ['2026-12-31T01:30:00', '2026-12-31T01:30:00CEST', '', null, undefined]) {
      const rows = sensor(BOLZANO, 'LT', { DATE, VALUE: 9 });
      expect(rowOf([...rows, older])).toBeUndefined();
      expect(rowOf([older, ...rows])).toBeUndefined();
      expect(parseSouthTyrolReadings([...rows, older])).toHaveLength(97);
    }
    // Neither a time nor a value: a sensor that sent nothing.
    expect(rowOf([...sensor(BOLZANO, 'LT', { DATE: undefined, VALUE: undefined }), older])?.temperatureC).toBe(3);
  });

  const LATER = '2026-12-31T01:40:00CET';
  const SAME = '2026-12-31T01:30:00CET';
  const USABLE = '°C';
  it.each<[string, Row, 'none' | 'kept']>([
    ['newer, in another unit', { DATE: LATER, UNIT: 'K', VALUE: 281 }, 'none'],
    ['newer, with no unit', { DATE: LATER, UNIT: null, VALUE: 2 }, 'none'],
    ['newer, with no value', { DATE: LATER, UNIT: USABLE, VALUE: null }, 'none'],
    ['newer, with a value that is a text', { DATE: LATER, UNIT: USABLE, VALUE: '2' }, 'none'],
    ['newer, out of range', { DATE: LATER, UNIT: USABLE, VALUE: 60 }, 'none'],
    ['at the same time, in another unit', { DATE: SAME, UNIT: 'K', VALUE: 1.4 }, 'none'],
    ['at the same time, with no value', { DATE: SAME, UNIT: USABLE, VALUE: undefined }, 'none'],
    ['at the same time, another value', { DATE: SAME, UNIT: USABLE, VALUE: 1.5 }, 'none'],
    ['at the same time, the same value', { DATE: SAME, UNIT: USABLE, VALUE: 1.4 }, 'kept'],
    ['with an unreadable time, in another unit', { DATE: 'bad', UNIT: 'K', VALUE: 281 }, 'none'],
    ['with a value, no time and no unit', { DATE: undefined, UNIT: undefined, VALUE: 2 }, 'none'],
    ['with neither a value nor a time, in another unit', { DATE: undefined, UNIT: 'K', VALUE: undefined }, 'kept'],
    ['older, in another unit', { DATE: '2026-12-31T01:20:00CET', UNIT: 'K', VALUE: 281 }, 'kept']
  ])('a second temperature %s: %s, in both orders', (_name, fields, expected) => {
    const base = sensors().find((row) => row.SCODE === BOLZANO && row.TYPE === 'LT');
    for (const rows of [[...sensors(), { ...base, ...fields }], [{ ...base, ...fields }, ...sensors()]]) {
      expect(rowOf(rows)?.temperatureC).toBe(expected === 'kept' ? 1.4 : undefined);
      expect(parseSouthTyrolReadings(rows)).toHaveLength(expected === 'kept' ? 98 : 97);
    }
  });

  it.each<[string, Row, 'none' | 'kept']>([
    ['newer, in another unit', { DATE: LATER, UNIT: '1', VALUE: 0.9 }, 'none'],
    ['newer, with no value', { DATE: LATER, VALUE: null }, 'none'],
    ['at the same time, in another unit', { DATE: SAME, UNIT: '1', VALUE: 100 }, 'none'],
    ['at the same time, another value', { DATE: SAME, VALUE: 90 }, 'none'],
    ['with an unreadable time', { DATE: 'bad', VALUE: 90 }, 'none'],
    ['with neither a value nor a time', { DATE: undefined, VALUE: undefined }, 'kept'],
    ['older', { DATE: '2026-12-31T01:20:00CET', VALUE: 90 }, 'kept']
  ])('a second humidity %s: %s, in both orders, and the temperature stays', (_name, fields, expected) => {
    const base = sensors().find((row) => row.SCODE === BOLZANO && row.TYPE === 'LF');
    for (const rows of [[...sensors(), { ...base, ...fields }], [{ ...base, ...fields }, ...sensors()]]) {
      expect(rowOf(rows)).toEqual({
        stationId: BOLZANO, observedAtMs: HALF_PAST, temperatureC: 1.4, ...(expected === 'kept' ? { humidityPct: 100 } : {})
      });
    }
  });

  it('the humidity needs the time of the temperature and 100 % at most', () => {
    expect(rowOf(sensor(BOLZANO, 'LF', { DATE: '2026-12-31T01:20:00CET' }))).not.toHaveProperty('humidityPct');
    // Branzoll sent 100.5 %.
    expect(rowOf(sensors(), '85700MS')).toEqual({ stationId: '85700MS', observedAtMs: HALF_PAST, temperatureC: 1.6 });
  });

  it('a value in another unit is not read', () => {
    expect(rowOf(sensor(BOLZANO, 'LT', { UNIT: 'K' }))).toBeUndefined();
    expect(rowOf(sensor(BOLZANO, 'LF', { UNIT: '1' }))).not.toHaveProperty('humidityPct');
  });

  it('skips a sensor with no value and no time', () => {
    expect(sensors().some((row) => !('DATE' in row))).toBe(true);
    const bare = { SCODE: '39050SE', TYPE: 'LT', UNIT: '°C' };
    expect(parseSouthTyrolReadings([null, 'x', bare, ...sensors()])).toHaveLength(98);
  });

  it('refuses the whole list when every temperature has the winter word in summer', () => {
    const summer = sensors().map((row) => ({ ...row, DATE: '2026-07-15T14:30:00CET' }));
    expect(() => parseSouthTyrolReadings(summer)).toThrow(new Error('South Tyrolean station readings returned an unusable response'));
    expect(rowOf(summer.map((row) => ({ ...row, DATE: '2026-07-15T14:30:00CEST' })))?.observedAtMs).toBe(Date.parse('2026-07-15T12:30:00Z'));
  });
});

describe.each<[string, (body: unknown) => unknown, () => unknown]>([
  ['South Tyrolean station list', parseSouthTyrolStations, () => list((features) => Array.from({ length: 10_001 }, () => features[0]))],
  ['South Tyrolean station readings', parseSouthTyrolReadings, () => Array.from({ length: 10_001 }, () => sensors()[0])]
])('the envelope of the %s', (label, parse, tooMany) => {
  it.each<[string, () => unknown]>([
    ['a page', () => '<html></html>'],
    ['nothing', () => null],
    ['an empty list', () => []],
    ['no features', () => list(() => [])],
    ['features that are no list', () => list(() => ({}))],
    ['too many entries', tooMany]
  ])('refuses %s', (_name, body) => {
    expect(() => parse(body())).toThrow(new Error(`${label} returned an unusable response`));
  });
});

describe('a short list', () => {
  /** The rows of the first `count` stations with a temperature. */
  const rowsOf = (count: number): Row[] => {
    const ids = new Set([...new Set(sensors().filter((row) => row.TYPE === 'LT').map((row) => row.SCODE))].slice(0, count));
    return sensors().filter((row) => ids.has(row.SCODE));
  };
  it('of 100 stations is read, and of 99 refused', () => {
    expect(parseSouthTyrolStations(list((features) => features.slice(0, 100)))).toHaveLength(100);
    expect(() => parseSouthTyrolStations(list((features) => features.slice(0, 99)))).toThrow('South Tyrolean station list returned an unusable response');
  });

  it('of 50 temperatures is read, and of 49 refused, with a value that cannot be used not counted', () => {
    expect(parseSouthTyrolReadings(rowsOf(50))).toHaveLength(50);
    expect(() => parseSouthTyrolReadings(rowsOf(49))).toThrow('South Tyrolean station readings returned an unusable response');
    const oneBad = rowsOf(50).map((row) => (row.SCODE === rowsOf(1)[0].SCODE ? { ...row, UNIT: 'K' } : row));
    expect(() => parseSouthTyrolReadings(oneBad)).toThrow('South Tyrolean station readings returned an unusable response');
  });
});

describe('the join and the choice', () => {
  const readings = joinSouthTyrolReadings(parseSouthTyrolReadings(sensors()), parseSouthTyrolStations(list()));
  const nearest = (latitude: number, longitude: number, elevation: number, now = NOW): string | undefined =>
    selectMeasuredReading(readings, latitude, longitude, elevation, now)?.name;

  it('gives each row the place of its number', () => {
    expect(readings).toHaveLength(98);
    expect(joinSouthTyrolReadings(parseSouthTyrolReadings(sensors()), [])).toEqual([]);
  });

  it('Trento is served by Salorno, 19 km away, and the Dolomites south of the province by a station inside it', () => {
    expect(nearest(46.0679, 11.1211, 194)).toBe('Salurn / Salorno');
    expect(nearest(46.2905, 11.4578, 1000)).toBe('Welschnofen / Nova Levante');
  });

  it('a station that stopped five hours earlier is not shown', () => {
    expect(nearest(46.8561, 12.2005, 2747)).toBe('Toblach Hochebenkofel / Dobbiaco Cima Piatta Alta');
    expect(nearest(46.8561, 12.2005, 2747, Date.parse('2026-12-30T19:00:00Z'))).toBe('Gsies Regelspitze / Casies Cima Regola');
  });

  it('is shown at 60 minutes and not a millisecond later', () => {
    expect(nearest(46.4983, 11.3548, 262, HALF_PAST + 60 * MIN)).toBe('Bozen / Bolzano');
    expect(nearest(46.4983, 11.3548, 262, HALF_PAST + 60 * MIN + 1)).toBeUndefined();
  });
});

const CONTACT = 'the South Tyrolean station readings service';
const SECRETS = ['buergernetz', 'services/meteo', '/sensors', '/stations', BOLZANO, 'Bozen', '46.4977', '11.3128'];

describeGarnishRead(mockGet, mockCreate, {
  operation: 'getRows',
  service: 'SouthTyrol',
  label: 'South Tyrolean station readings',
  contact: CONTACT,
  make: () => new SouthTyrolObservationsService(),
  call: (service) => service.getRows(),
  body: () => sensors(),
  client: 0,
  maxBytes: 2_097_152,
  accept: 'application/json',
  unusable: [['a page', () => '<html></html>'], ['the station list', () => list()]],
  secrets: SECRETS
});

describeGarnishRead(mockGet, mockCreate, {
  operation: 'getStations',
  service: 'SouthTyrol',
  label: 'South Tyrolean station list',
  contact: CONTACT,
  make: () => new SouthTyrolObservationsService(),
  call: (service) => service.getStations(),
  body: () => list(),
  client: 1,
  maxBytes: 1_048_576,
  accept: 'application/json',
  unusable: [['a page', () => '<html></html>'], ['the readings', () => sensors()]],
  secrets: SECRETS
});

describe('SouthTyrolObservationsService', () => {
  const BASE = 'https://geoservices.buergernetz.bz.it/services/meteo/v1';

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    mockGet.mockReset();
    mockGet.mockImplementation(async (url: string) => ({ status: 200, data: url.endsWith('/sensors') ? sensors() : list() }));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('asks for the two lists with no parameter at all, then holds them 10 minutes and 12 hours', async () => {
    const service = new SouthTyrolObservationsService();
    expect((await service.getReadingsNear()).find((entry) => entry.stationId === BOLZANO)).toEqual({
      stationId: BOLZANO, name: 'Bozen / Bolzano', latitude: 46.4977, longitude: 11.3128, elevationM: 245,
      observedAtMs: HALF_PAST, temperatureC: 1.4, humidityPct: 100
    });
    expect(mockGet.mock.calls).toEqual([[`${BASE}/sensors`, { params: {} }], [`${BASE}/stations`, { params: {} }]]);
    await service.getReadingsNear();
    expect(mockGet).toHaveBeenCalledTimes(2);
    vi.setSystemTime(NOW + 10 * MIN + 1);
    await service.getReadingsNear();
    expect(mockGet.mock.calls.slice(2).map(([url]) => url)).toEqual([`${BASE}/sensors`]);
    vi.setSystemTime(NOW + 12 * 60 * MIN + 1);
    await service.getReadingsNear();
    expect(mockGet).toHaveBeenCalledTimes(5);
  });

  it.each(['/sensors', '/stations'])('starts both reads at once: a failure of the other one ends it while %s is still open', async (open) => {
    let release!: (answer: unknown) => void;
    mockGet.mockImplementation((url: string) =>
      url.endsWith(open)
        ? new Promise((resolve) => { release = resolve; })
        : Promise.reject(Object.assign(new Error('x'), { response: { status: 503 } })));
    let ended: unknown;
    const pending = new SouthTyrolObservationsService().getReadingsNear().catch((error: unknown) => { ended = error; });
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(mockGet.mock.calls.map(([url]) => url)).toEqual([`${BASE}/sensors`, `${BASE}/stations`]);
    expect((ended as Error | undefined)?.message).toMatch(/^South Tyrolean station (?:list|readings) server error \(status 503\)$/);
    release({ status: 200, data: open === '/sensors' ? sensors() : list() });
    await pending;
  });

  describe('a list that is not whole', () => {
    const shown = async (service: SouthTyrolObservationsService): Promise<string | undefined> =>
      selectMeasuredReading(await service.getReadingsNear(), 46.4983, 11.3548, 262, Date.now(), 3)?.name;
    const withoutBolzano = (count: number): Row =>
      list((features) => features.filter((f) => f.properties.SCODE !== BOLZANO).slice(0, count));
    const answer = (stations: unknown, status = 200, rows: unknown = sensors()): void => {
      mockGet.mockImplementation(async (url: string) =>
        url.endsWith('/stations') ? { status, data: stations } : { status: 200, data: rows });
    };

    it.each(['/sensors', '/stations'])('a part (status 206) of %s is refused and not held', async (path) => {
      mockGet.mockImplementation(async (url: string) =>
        ({ status: url.endsWith(path) ? 206 : 200, data: url.endsWith('/sensors') ? sensors() : list() }));
      const service = new SouthTyrolObservationsService();
      await expect(service.getReadingsNear()).rejects.toThrow('returned an unusable response');
      answer(list());
      expect(await shown(service)).toBe('Bozen / Bolzano');
    });

    it('of 219 stations is held for 10 minutes, and the same service then finds the nearest again', async () => {
      const service = new SouthTyrolObservationsService();
      answer(withoutBolzano(219));
      expect(await shown(service)).not.toBe('Bozen / Bolzano');
      answer(list());
      vi.setSystemTime(NOW + 10 * MIN - 1);
      expect(await shown(service)).not.toBe('Bozen / Bolzano');
      vi.setSystemTime(NOW + 10 * MIN + 1);
      expect(await shown(service)).toBe('Bozen / Bolzano');
    });

    it('of 220 is whole, and held for 12 hours', async () => {
      const service = new SouthTyrolObservationsService();
      answer(withoutBolzano(220));
      await service.getStations();
      vi.setSystemTime(NOW + 12 * 60 * MIN - 1);
      await service.getStations();
      expect(mockGet).toHaveBeenCalledTimes(1);
    });

    it('of readings is held for 10 minutes too', async () => {
      const service = new SouthTyrolObservationsService();
      answer(list(), 200, sensors().filter((row) => row.SCODE !== BOLZANO));
      expect(await shown(service)).not.toBe('Bozen / Bolzano');
      answer(list());
      vi.setSystemTime(NOW + 10 * MIN + 1);
      expect(await shown(service)).toBe('Bozen / Bolzano');
    });
  });

  it('one failed read ends both', async () => {
    mockGet.mockImplementation(async (url: string) => {
      if (url.endsWith('/stations')) throw Object.assign(new Error('x'), { response: { status: 503 } });
      return { status: 200, data: sensors() };
    });
    await expect(new SouthTyrolObservationsService().getReadingsNear()).rejects.toThrow('South Tyrolean station list server error (status 503)');
  });
});
