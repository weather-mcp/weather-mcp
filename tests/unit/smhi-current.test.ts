/**
 * The hourly values of SMHI's stations: the parser of the five lists, their join and the service. `axios` is
 * mocked at `create`, so no socket is opened. The lists are those of 2026-12-27, 17:00Z, cut to the stations
 * nearest to six towns, Alskog and Abisko; every kept entry is whole. The file name is SMHI's parameter number.
 */

import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGet, mockCreate } = vi.hoisted(() => {
  const mockGet = vi.fn();
  return { mockGet, mockCreate: vi.fn((config: unknown) => ({ config, get: (...args: unknown[]): unknown => mockGet(...args) })) };
});
vi.mock('axios', () => ({ default: { create: mockCreate } }));

import { SmhiCurrentService } from '../../src/services/smhiCurrent.js';
import type { StationReading } from '../../src/types/measuredStation.js';
import { logger } from '../../src/utils/logger.js';
import { calculateDistance } from '../../src/utils/distance.js';
import { selectMeasuredReading } from '../../src/utils/measuredNearby.js';
import { joinSmhiCurrent, smhiCurrentParser, type SmhiQuantity, type SmhiValue } from '../../src/utils/smhiCurrent.js';
import { describeGarnishRead } from '../helpers/garnishReadContract.js';

const FIVE = Date.parse('2026-12-27T17:00:00Z');
const NOW = Date.parse('2026-12-27T17:23:00Z');
const HOUR = 3_600_000;

interface Entry {
  key: unknown;
  name: unknown;
  owner: unknown;
  height: unknown;
  latitude: unknown;
  longitude: unknown;
  value: unknown;
}
interface List {
  parameter: { key: unknown; unit: unknown };
  station: Entry[];
}

const NUMBER: Record<SmhiQuantity, number> = { temperature: 1, direction: 3, wind: 4, humidity: 6, precipitation: 7 };
const QUANTITIES = Object.keys(NUMBER) as SmhiQuantity[];
const list = (quantity: SmhiQuantity): List =>
  JSON.parse(readFileSync(new URL(`../fixtures/smhi-current/${NUMBER[quantity]}.json`, import.meta.url), 'utf8')) as List;
const parse = (quantity: SmhiQuantity, body: unknown = list(quantity)): SmhiValue[] => smhiCurrentParser(quantity)(body);

/** One recorded list with one station changed. */
function changed(quantity: SmhiQuantity, key: string, change: Partial<Entry>): List {
  const body = list(quantity);
  const entry = body.station.find((station) => station.key === key);
  if (entry === undefined) throw new Error('no such station in the fixture');
  Object.assign(entry, change);
  return body;
}
const one = (value: unknown, quality: unknown = 'G', date: unknown = FIVE): unknown[] => [{ date, value, quality }];
const find = (values: SmhiValue[], key: string): SmhiValue | undefined => values.find((value) => value.stationId === key);
const OBSERVATORY = '98230';
const KIRUNA = '25080';
const MALMO = '52350';

describe('smhiCurrentParser', () => {
  it('reads the text as a number, with place, height and time', () => {
    expect(find(parse('temperature'), OBSERVATORY)).toEqual({
      stationId: OBSERVATORY,
      name: 'Stockholm-Observatoriekullen A',
      latitude: 59.3417,
      longitude: 18.0549,
      elevationM: 43.133,
      observedAtMs: FIVE,
      value: 5.2
    });
  });

  it('keeps only the stations that SMHI owns', () => {
    const names = parse('temperature').map((value) => value.name);
    expect(names).toContain('Malmö A');
    // Swedavia, the armed forces, Uppsala University and the polar research secretariat.
    for (const other of ['Stockholm-Bromma Flygplats', 'Berga', 'Uppsala Aut', 'Abisko Aut', 'Kiruna Flygplats']) {
      expect(names).not.toContain(other);
    }
    expect(find(parse('temperature', changed('temperature', MALMO, { owner: 'SMHI ' })), MALMO)).toBeUndefined();
  });

  it('Kiruna: the quality Y alone drops it, and with G the height 0 is no height', () => {
    const recorded = list('temperature').station.find((station) => station.key === KIRUNA);
    expect(recorded).toMatchObject({ height: 0, value: [{ value: '-5.7', quality: 'Y' }] });
    expect(find(parse('temperature', changed('temperature', KIRUNA, { height: 500 })), KIRUNA)).toBeUndefined();
    const good = find(parse('temperature', changed('temperature', KIRUNA, { value: one('-5.7') })), KIRUNA);
    expect(good).toMatchObject({ value: -5.7 });
    expect(good).not.toHaveProperty('elevationM');
  });

  it.each([
    ['no report', []],
    ['no list', undefined],
    ['an empty text', one('')],
    ['a number and not a text', one(5.8)],
    ['a decimal comma', one('5,8')],
    ['a time that is a text', one('5.8', 'G', '2026-12-27')],
    ['the quality in lower case', one('5.8', 'g')],
    ['no quality', one('5.8', null)],
    ['an entry that is null', [null]]
  ])('%s is no value, and never 0', (_name, value) => {
    expect(find(parse('temperature', changed('temperature', MALMO, { value })), MALMO)).toBeUndefined();
  });

  it('the newest value decides alone, whatever the order: an older one never stands in for it', () => {
    const older = { date: FIVE - HOUR, value: '9.9', quality: 'G' };
    const read = (newest: object): number | undefined => {
      const [a, b] = [[older, newest], [newest, older]].map((value) =>
        find(parse('temperature', changed('temperature', MALMO, { value })), MALMO)?.value);
      expect(a).toBe(b);
      return a;
    };
    expect(read({ date: FIVE, value: '5.8', quality: 'G' })).toBe(5.8);
    expect(read({ date: FIVE, value: '5.8', quality: 'Y' })).toBeUndefined();
    expect(read({ date: FIVE, value: '', quality: 'G' })).toBeUndefined();
    expect(read({ date: null, value: '5.8', quality: 'G' })).toBeUndefined();
  });

  it('two different entries of the same newest time are no value, whatever the order', () => {
    const at = (date: number, value: string, quality = 'G') => ({ date, value, quality });
    const read = (...value: object[]): number | undefined =>
      find(parse('temperature', changed('temperature', MALMO, { value })), MALMO)?.value;
    expect(read(at(FIVE, '5.8'), at(FIVE, '-9.9'))).toBeUndefined();
    expect(read(at(FIVE, '-9.9'), at(FIVE, '5.8'))).toBeUndefined();
    expect(read(at(FIVE, '5.8'), at(FIVE, '5.8', 'Y'))).toBeUndefined();
    expect(read(at(FIVE, '5.8', 'Y'), at(FIVE, '5.8'))).toBeUndefined();
    expect(read(at(FIVE, '5.8'), at(FIVE, '-9.9'), at(FIVE, '5.8'))).toBeUndefined();
    // The same entry again is one entry, and a conflict at an older time has no say.
    expect(read(at(FIVE, '5.8'), at(FIVE, '5.8'))).toBe(5.8);
    expect(read(at(FIVE - HOUR, '1.0'), at(FIVE - HOUR, '2.0'), at(FIVE, '5.8'))).toBe(5.8);
    expect(read(at(FIVE, '5.8'), at(FIVE - HOUR, '1.0'), at(FIVE - HOUR, '2.0'))).toBe(5.8);
  });

  it('leaves out a station with a bad number or place, or one that is there twice', () => {
    for (const bad of [{ latitude: '55.6' }, { longitude: null }, { latitude: 91 }]) {
      expect(find(parse('temperature', changed('temperature', MALMO, bad)), MALMO)).toBeUndefined();
    }
    const body = list('temperature');
    body.station.push({ ...body.station.find((station) => station.key === MALMO) as Entry, value: one('6.8') });
    expect(find(parse('temperature', body), MALMO)).toBeUndefined();
    expect(find(parse('temperature', body), OBSERVATORY)).toBeDefined();
  });

  it.each<[string, (body: List) => unknown]>([
    ['no list of stations', (body) => ({ ...body, station: undefined })],
    ['another parameter', (body) => ({ ...body, parameter: { ...body.parameter, key: '2' } })],
    ['another unit', (body) => ({ ...body, parameter: { ...body.parameter, unit: 'fahrenheit' } })],
    ['no parameter', (body) => ({ ...body, parameter: null })],
    ['no station of SMHI', (body) => ({ ...body, station: body.station.filter((entry) => entry.owner !== 'SMHI') })],
    ['no station at all', (body) => ({ ...body, station: [] })],
    ['over 10,000 stations', (body) => ({ ...body, station: Array.from({ length: 10_001 }, () => body.station[0]) })],
    ['a text', () => 'maintenance'],
    ['null', () => null]
  ])('refuses %s', (_name, change) => {
    expect(() => parse('temperature', change(list('temperature')))).toThrow(
      new Error('Swedish station temperatures returned an unusable response')
    );
  });

  it('stations that all have no value are an honest empty list', () => {
    const body = list('temperature');
    for (const entry of body.station) entry.value = [];
    expect(parse('temperature', body)).toEqual([]);
  });

  it('each list has its own number and unit', () => {
    for (const quantity of QUANTITIES) {
      expect(parse(quantity).length).toBeGreaterThan(0);
      for (const other of QUANTITIES) if (other !== quantity) expect(() => parse(quantity, list(other))).toThrow();
    }
  });
});

const others = (change: Partial<Record<SmhiQuantity, unknown>> = {}) => ({
  wind: parse('wind', change.wind),
  direction: parse('direction', change.direction),
  humidity: parse('humidity', change.humidity),
  precipitation: parse('precipitation', change.precipitation)
});
const malmo = (change: Partial<Record<SmhiQuantity, unknown>> = {}): StationReading | undefined =>
  joinSmhiCurrent(parse('temperature'), others(change)).find((reading) => reading.stationId === MALMO);

describe('the join', () => {
  it('Malmö has every value: the wind in km/h, an amount of an hour, and no gust', () => {
    expect(malmo()).toEqual({
      stationId: MALMO,
      name: 'Malmö A',
      latitude: 55.5715,
      longitude: 13.0708,
      elevationM: 19.757,
      observedAtMs: FIVE,
      temperatureC: 5.8,
      humidityPct: 88,
      windKmh: 2.6 * 3.6,
      windDirectionDeg: 236,
      precipitation: { mm: 0, periodMinutes: 60, endMs: FIVE }
    });
  });

  it('takes no value of another time', () => {
    const late = (quantity: SmhiQuantity): List => changed(quantity, MALMO, { value: one('9', 'G', FIVE - HOUR) });
    expect(malmo({ wind: late('wind') })).not.toHaveProperty('windKmh');
    expect(malmo({ wind: late('wind') })).not.toHaveProperty('windDirectionDeg');
    expect(malmo({ direction: late('direction') })).toHaveProperty('windKmh');
    expect(malmo({ direction: late('direction') })).not.toHaveProperty('windDirectionDeg');
    expect(malmo({ humidity: late('humidity') })).not.toHaveProperty('humidityPct');
    expect(malmo({ precipitation: late('precipitation') })).not.toHaveProperty('precipitation');
  });

  it('drops a value outside its range, and a station whose temperature is', () => {
    expect(malmo({ humidity: changed('humidity', MALMO, { value: one('-999') }) })).not.toHaveProperty('humidityPct');
    expect(malmo({ precipitation: changed('precipitation', MALMO, { value: one('-1') }) })).not.toHaveProperty('precipitation');
    const hot = parse('temperature', changed('temperature', MALMO, { value: one('-999') }));
    expect(joinSmhiCurrent(hot, {}).some((reading) => reading.stationId === MALMO)).toBe(false);
  });
});

const ok = (data: unknown): Promise<unknown> => Promise.resolve({ status: 200, data });
const quantityOf = (url: unknown): SmhiQuantity => {
  const number = Number(/parameter\/(\d+)\//.exec(String(url))?.[1]);
  return QUANTITIES.find((quantity) => NUMBER[quantity] === number) as SmhiQuantity;
};

const LABELS: Array<[SmhiQuantity, string, number]> = [
  ['temperature', 'Swedish station temperatures', 0],
  ['wind', 'Swedish station winds', 1],
  ['direction', 'Swedish station wind directions', 2],
  ['humidity', 'Swedish station humidities', 3],
  ['precipitation', 'Swedish station precipitation', 4]
];
for (const [quantity, label, client] of LABELS) {
  describeGarnishRead(mockGet, mockCreate, {
    operation: 'getValues',
    service: 'SMHI',
    label,
    contact: 'the Swedish station readings service',
    make: () => new SmhiCurrentService(),
    call: (service) => service.getValues(quantity),
    body: () => list(quantity),
    client,
    maxBytes: 1_048_576,
    accept: 'application/json',
    unusable: [['another list', () => list(quantity === 'wind' ? 'humidity' : 'wind')]],
    secrets: ['smhi.se', 'latest-hour', 'Malmö A', MALMO, '55.5']
  });
}

describe('SmhiCurrentService', () => {
  let answers: Partial<Record<SmhiQuantity, () => Promise<unknown>>>;
  const asked = (): SmhiQuantity[] => mockGet.mock.calls.map(([url]) => quantityOf(url));

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    answers = {};
    mockCreate.mockClear();
    mockGet.mockReset();
    mockGet.mockImplementation((url: string) => {
      const quantity = quantityOf(url);
      return (answers[quantity] ?? (() => ok(list(quantity))))();
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const pick = async (latitude: number, longitude: number, elevation: number): Promise<[string, number] | undefined> => {
    const readings = await new SmhiCurrentService().getReadingsNear(latitude, longitude);
    const chosen = selectMeasuredReading(readings, latitude, longitude, elevation, NOW);
    return chosen === null ? undefined : [chosen.name, Math.round(chosen.distanceKm * 10) / 10];
  };

  it.each([
    ['Stockholm', 59.3293, 18.0686, 17, ['Stockholm-Observatoriekullen A', 1.6]],
    ['Göteborg', 57.7089, 11.9746, 10, ['Göteborg A', 1.3]],
    ['Malmö', 55.605, 13.0038, 10, ['Malmö A', 5.6]]
  ])('%s has its station', async (_name, latitude, longitude, elevation, expected) => {
    expect(await pick(latitude, longitude, elevation)).toEqual(expected);
    expect(mockGet).toHaveBeenCalledTimes(5);
  });

  it.each([
    ['Kiruna', 67.8558, 20.2253, 0],
    ['Umeå', 63.8258, 20.263, 0],
    ['Uppsala', 59.8586, 17.6389, 15]
  ])('%s has none, after one request', async (_name, latitude, longitude, elevation) => {
    expect(await pick(latitude, longitude, elevation)).toBeUndefined();
    expect(asked()).toEqual(['temperature']);
  });

  it('Kiruna with the quality G has none either, at sea level: a height of 0 is none', async () => {
    answers.temperature = () => ok(changed('temperature', KIRUNA, { value: one('-5.7') }));
    expect(await pick(67.8558, 20.2253, 0)).toBeUndefined();
    expect(asked()).toEqual(['temperature']);
  });

  it('asks five lists with no coordinate, and again after 10 minutes', async () => {
    const service = new SmhiCurrentService();
    await service.getReadingsNear(59.3293, 18.0686);
    await service.getReadingsNear(55.605, 13.0038);
    expect(mockGet.mock.calls).toEqual([1, 4, 3, 6, 7].map((number) => [
      `https://opendata-download-metobs.smhi.se/api/version/latest/parameter/${number}/station-set/all/period/latest-hour/data.json`,
      { params: {} }
    ]));
    vi.setSystemTime(NOW + 10 * 60_000 + 1);
    await service.getReadingsNear(59.3293, 18.0686);
    expect(mockGet).toHaveBeenCalledTimes(10);
  });

  it('a list that fails drops its line, and the station stays', async () => {
    answers.wind = () => Promise.reject(Object.assign(new Error('x'), { code: 'ECONNABORTED' }));
    answers.humidity = () => ok('down');
    const readings = await new SmhiCurrentService().getReadingsNear(55.605, 13.0038);
    const reading = readings.find((entry) => entry.stationId === MALMO);
    expect(reading).toMatchObject({ temperatureC: 5.8, precipitation: { mm: 0 } });
    for (const key of ['windKmh', 'windDirectionDeg', 'humidityPct']) expect(reading).not.toHaveProperty(key);
    expect(logger.warn).toHaveBeenCalledTimes(2);
  });

  it('a failed temperature list ends it, after one request', async () => {
    answers.temperature = () => Promise.reject(Object.assign(new Error('x'), { code: 'ECONNABORTED' }));
    await expect(new SmhiCurrentService().getReadingsNear(55.605, 13.0038)).rejects.toThrow(
      'Swedish station temperatures request timed out'
    );
    expect(asked()).toEqual(['temperature']);
  });

  /** The recorded temperatures with these stations of SMHI only, each with its changes. */
  const only = (...entries: Array<[key: string, change: Partial<Entry>]>): List => {
    const body = list('temperature');
    const station = entries.map(([key, change]) => ({ ...body.station.find((entry) => entry.key === key) as Entry, ...change }));
    return { ...body, station };
  };

  it('asks for nothing more when every temperature near the point is too old, or too far ahead', async () => {
    const limit = 90 * 60_000;
    const requests = async (...dates: number[]): Promise<number> => {
      mockGet.mockClear();
      const entries = dates.map((date, i): [string, Partial<Entry>] => [MALMO, { key: `${1000 + i}`, value: one('5.8', 'G', date) }]);
      answers.temperature = () => ok(only(...entries));
      await new SmhiCurrentService().getReadingsNear(55.605, 13.0038);
      return mockGet.mock.calls.length;
    };
    expect(await requests(NOW - limit)).toBe(5);
    expect(await requests(NOW - limit - 1)).toBe(1);
    expect(await requests(NOW + 5 * 60_000)).toBe(5);
    expect(await requests(NOW + 5 * 60_000 + 1)).toBe(1);
    expect(await requests(NOW - limit - 1, FIVE)).toBe(5);
  });

  it.each([
    [13.39, 24.5, 5],
    [13.4, 25.1, 1]
  ])('counts a station at the same latitude and %s° E, %s km away, with %i requests in all', async (longitude, km, requests) => {
    expect(calculateDistance(55.605, 13, 55.605, longitude)).toBeCloseTo(km, 1);
    answers.temperature = () => ok(only([MALMO, { latitude: 55.605, longitude }]));
    await new SmhiCurrentService().getReadingsNear(55.605, 13);
    expect(mockGet).toHaveBeenCalledTimes(requests);
  });

  it('sends nothing more when the wait ended while the stations were compared', async () => {
    const service = new SmhiCurrentService();
    let over = false;
    // The cache hands out the parsed values themselves.
    const near = find(await service.getValues('temperature'), MALMO) as SmhiValue;
    const { latitude } = near;
    Object.defineProperty(near, 'latitude', { get: () => { over = true; return latitude; } });
    expect(await service.getReadingsNear(55.605, 13.0038, () => over)).toEqual([]);
    expect(over).toBe(true);
    expect(asked()).toEqual(['temperature']);
  });

  it('sends nothing more when the wait ended while the first list was on its way', async () => {
    let give!: (answer: unknown) => void;
    answers.temperature = () => new Promise((resolve) => { give = resolve; });
    let over = false;
    const pending = new SmhiCurrentService().getReadingsNear(55.605, 13.0038, () => over);
    await Promise.resolve();
    over = true;
    give({ status: 200, data: list('temperature') });
    expect(await pending).toEqual([]);
    expect(asked()).toEqual(['temperature']);
  });
});
