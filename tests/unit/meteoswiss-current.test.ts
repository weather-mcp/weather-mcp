/**
 * The current values of MeteoSwiss's stations: the parser, the join with the two lists and the service. `axios`
 * is mocked at `create`, so no socket is opened. `vqha80.csv` is the whole file of 2026-12-27, 17:30Z; the two
 * lists were recorded on 2026-12-16 and are cut to 20 stations near five towns, and Matro.
 */

import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGet, mockCreate } = vi.hoisted(() => {
  const mockGet = vi.fn();
  return { mockGet, mockCreate: vi.fn((config: unknown) => ({ config, get: (...args: unknown[]): unknown => mockGet(...args) })) };
});
vi.mock('axios', () => ({ default: { create: mockCreate } }));

import { METRIC_PREFERENCES } from '../../src/config/units.js';
import { MeteoSwissCurrentService } from '../../src/services/meteoSwissCurrent.js';
import type { StationReading } from '../../src/types/measuredStation.js';
import { logger } from '../../src/utils/logger.js';
import { decimalOf, selectMeasuredReading, utcMinuteStampMs } from '../../src/utils/measuredNearby.js';
import { parseMeteoSwissInventory, parseMeteoSwissStations } from '../../src/utils/meteoSwissObserved.js';
import {
  METEOSWISS_CURRENT_UNUSABLE_MESSAGE,
  joinMeteoSwissCurrent,
  parseMeteoSwissCurrent,
  type MeteoSwissCurrentRow
} from '../../src/utils/meteoSwissCurrent.js';
import { windLine } from '../../src/utils/stationReadingText.js';
import { describeGarnishRead } from '../helpers/garnishReadContract.js';

const HALF_PAST = Date.parse('2026-12-27T17:30:00Z');
const NOW = Date.parse('2026-12-27T17:44:00Z');

const load = (name: string): Buffer => readFileSync(new URL(`../fixtures/meteoswiss-current/${name}.csv`, import.meta.url));
const FILE = load('vqha80').toString('latin1');
const STATIONS = parseMeteoSwissStations(load('stations'));
const INVENTORY = parseMeteoSwissInventory(load('inventory'));
const bytes = (text: string): Buffer => Buffer.from(text, 'latin1');
const row = (code: string, text = FILE): MeteoSwissCurrentRow | undefined =>
  parseMeteoSwissCurrent(bytes(text)).find((entry) => entry.stationId === code);
const lineOf = (code: string): string => FILE.split('\n').find((line) => line.startsWith(`${code};`)) as string;
const joined = (stations = STATIONS, inventory = INVENTORY): StationReading[] =>
  joinMeteoSwissCurrent(parseMeteoSwissCurrent(bytes(FILE)), stations, inventory);

describe('what the two text parsers share', () => {
  it.each([['4.50', 4.5], ['-0.0', -0], ['0', 0], ['-', undefined], ['', undefined], [' 1', undefined], ['1e3', undefined], ['+1', undefined], ['1.', undefined], [4, undefined], [null, undefined]])(
    'decimalOf(%s) is %s', (text, expected) => {
      expect(decimalOf(text)).toBe(expected);
    });

  it('reads a stamp in UTC, and no date that does not exist (G272)', () => {
    expect(utcMinuteStampMs('202612271730')).toBe(HALF_PAST);
    for (const bad of ['202602301200', '202612272400', '202612271760', '20261227173', '2026122717300', '', '-', 202612271730, null]) {
      expect(utcMinuteStampMs(bad)).toBeUndefined();
    }
  });
});

describe('parseMeteoSwissCurrent', () => {
  it('reads Zurich with every value: the wind is km/h as sent, the amount is of ten minutes', () => {
    expect(row('SMA')).toEqual({
      stationId: 'SMA',
      observedAtMs: HALF_PAST,
      temperatureC: 4.5,
      humidityPct: 82.1,
      windKmh: 8.6,
      windDirectionDeg: 228,
      gustKmh: 14.4,
      precipitation: { mm: 0, periodMinutes: 10, endMs: HALF_PAST }
    });
  });

  it('a dash is no value, and never 0', () => {
    // The Jungfraujoch sends no precipitation, Martigny (MRP) nothing at all.
    expect(row('JUN')).toMatchObject({ temperatureC: -13.4, windKmh: 35.6 });
    expect(row('JUN')).not.toHaveProperty('precipitation');
    expect(row('MRP')).toBeUndefined();
    expect(parseMeteoSwissCurrent(bytes(FILE))).toHaveLength(149);
  });

  it('finds the columns by name', () => {
    const swapped = FILE.split('\n').map((line) => {
      const cells = line.split(';');
      if (cells.length < 10) return line;
      [cells[2], cells[6], cells[9], cells[10]] = [cells[6], cells[2], cells[10], cells[9]];
      return cells.join(';');
    }).join('\n');
    expect(row('SMA', swapped)).toEqual(row('SMA'));
  });

  it('skips a bad row and keeps the others', () => {
    const line = lineOf('SMA');
    for (const bad of [line.replace('202612271730', '202602301730'), line.replace('SMA', 'sma'), `${line};1`, line.replace('4.50', '99.0'), line.replace('4.50', '4,5')]) {
      const text = FILE.replace(line, bad);
      expect(row('SMA', text)).toBeUndefined();
      expect(row('KLO', text)).toBeDefined();
    }
  });

  it('a code that is there twice counts once when both rows agree, and not at all when they differ', () => {
    const line = lineOf('SMA');
    expect(row('SMA', `${FILE}${line}\n`)).toEqual(row('SMA'));
    expect(parseMeteoSwissCurrent(bytes(`${FILE}${line}\n`))).toHaveLength(149);
    expect(row('SMA', `${FILE}${line.replace('4.50', '5.50')}\n`)).toBeUndefined();
  });

  const header = FILE.split('\n')[0];
  it.each([
    ['text and not bytes', FILE],
    ['an empty body', Buffer.alloc(0)],
    ['a page', bytes('<html></html>')],
    ['the header alone', bytes(`${header}\n`)],
    ['no temperature column', bytes(FILE.replace('tre200s0', 'tre200s1'))],
    ['the temperature column twice', bytes(FILE.replace('tde200s0', 'tre200s0'))],
    ['no row with a readable time', bytes(FILE.replaceAll('202612271730', '27.12.2026'))],
    ['over 1,000 rows', bytes(`${header}\n${`${lineOf('SMA')}\n`.repeat(1_001)}`)]
  ])('refuses %s', (_name, body) => {
    expect(() => parseMeteoSwissCurrent(body)).toThrow();
  });

  it('stations that all give no temperature are an honest empty list', () => {
    expect(parseMeteoSwissCurrent(bytes(`${header}\n${lineOf('MRP')}\n`))).toEqual([]);
  });
});

describe('the join', () => {
  const codes = (readings: StationReading[]): string[] => readings.map((reading) => reading.stationId);

  it('gives name, place and height from the list', () => {
    expect(joined().find((reading) => reading.stationId === 'SMA')).toMatchObject({
      name: 'Zürich / Fluntern', latitude: 47.381003, longitude: 8.567194, elevationM: 604, temperatureC: 4.5
    });
  });

  it('drops a station that the list lacks', () => {
    expect(codes(joined())).toContain('SMA');
    expect(codes(joined(STATIONS.filter((station) => station.code !== 'SMA')))).not.toContain('SMA');
  });

  it('drops Matro, whose series MeteoSwiss has closed, although it sends a temperature', () => {
    expect(row('MTR')).toMatchObject({ temperatureC: -4.2 });
    expect(STATIONS.map((station) => station.code)).toContain('MTR');
    expect(codes(joined())).not.toContain('MTR');
    const without = new Map(INVENTORY);
    without.delete('SMA');
    expect(codes(joined(STATIONS, without))).not.toContain('SMA');
  });
});

describe('the choice, on the recorded file', () => {
  const pick = (latitude: number, longitude: number, elevation: number): [string, number] | undefined => {
    const chosen = selectMeasuredReading(joined(), latitude, longitude, elevation, NOW);
    return chosen === null ? undefined : [chosen.name, Math.round(chosen.distanceKm * 10) / 10];
  };

  it.each([
    ['Zurich', 47.3769, 8.5417, 408, ['Zürich / Fluntern', 2]],
    ['Bern', 46.948, 7.4474, 540, ['Bern / Zollikofen', 4.9]],
    ['Zermatt, not the Gornergrat', 46.0207, 7.7491, 1_608, ['Zermatt', 1]],
    ['Geneva', 46.2044, 6.1432, 375, ['Genève / Cointrin', 4.9]],
    ['Grindelwald: the Jungfraujoch is too high, the valley too low', 46.6242, 8.0414, 1_034, undefined]
  ])('%s', (_name, latitude, longitude, elevation, expected) => {
    expect(pick(latitude, longitude, elevation)).toEqual(expected);
  });

  it('prints the wind as sent, with the gust, and no gust that is not above the mean', () => {
    const wind = (text: string): string | undefined => windLine(row('SMA', text) as MeteoSwissCurrentRow, METRIC_PREFERENCES);
    expect(wind(FILE)).toBe('9 km/h from the SW (10-minute average), gusting to 14 km/h');
    expect(wind(FILE.replace('8.60;14.40;952.10', '8.60;8.60;952.10'))).toBe('9 km/h from the SW (10-minute average)');
  });
});

const lists = (): { getStations: () => Promise<typeof STATIONS>; getInventory: () => Promise<typeof INVENTORY> } => ({
  getStations: vi.fn(async () => STATIONS),
  getInventory: vi.fn(async () => INVENTORY)
});

describeGarnishRead(mockGet, mockCreate, {
  operation: 'getRows',
  service: 'MeteoSwiss',
  label: 'Swiss station readings',
  contact: 'the Swiss station readings service',
  make: () => new MeteoSwissCurrentService(lists()),
  call: (service) => service.getRows(),
  body: () => bytes(FILE),
  client: 0,
  maxBytes: 262_144,
  accept: 'text/csv, text/plain;q=0.9',
  unusable: [['a page', () => bytes('<html></html>')], ['zero bytes', () => Buffer.alloc(0)]],
  secrets: ['data.geo', 'VQHA80', 'SMA', 'Fluntern', '47.3']
});

describe('MeteoSwissCurrentService', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    mockCreate.mockClear();
    mockGet.mockReset();
    mockGet.mockImplementation(async () => ({ status: 200, data: bytes(FILE) }));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('asks for one file with no coordinate, and again after 10 minutes', async () => {
    const service = new MeteoSwissCurrentService(lists());
    const source: { getReadingsNear(latitude: number, longitude: number): Promise<StationReading[]> } = service;
    const first = await source.getReadingsNear(47.1234, 8.5678);
    expect(first.map((reading) => reading.stationId)).toContain('SMA');
    expect(await source.getReadingsNear(46.1, 7.7)).toEqual(first);
    expect(mockGet.mock.calls).toEqual([
      ['https://data.geo.admin.ch/ch.meteoschweiz.messwerte-aktuell/VQHA80.csv', { params: {}, responseType: 'arraybuffer' }]
    ]);
    vi.setSystemTime(NOW + 10 * 60_000 + 1);
    await source.getReadingsNear(47.1234, 8.5678);
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it.each(['getStations', 'getInventory'] as const)('starts the three reads together, and a failed %s ends it', async (name) => {
    const failure = new Error('MeteoSwiss request timed out');
    let fail!: (error: Error) => void;
    const parked = (): Promise<never> => new Promise(() => undefined);
    const source = { getStations: vi.fn(parked), getInventory: vi.fn(parked) };
    source[name] = vi.fn(() => new Promise<never>((_resolve, reject) => { fail = reject; }));
    mockGet.mockImplementation(parked);

    const pending = new MeteoSwissCurrentService(source).getReadingsNear();
    const rejected = expect(pending).rejects.toBe(failure);
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
    // None of the three has settled, and each was asked once.
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(source.getStations).toHaveBeenCalledTimes(1);
    expect(source.getInventory).toHaveBeenCalledTimes(1);
    fail(failure);
    await rejected;
  });

  it('refuses an unusable file with its fixed text', async () => {
    mockGet.mockImplementation(async () => ({ status: 200, data: bytes('x') }));
    await expect(new MeteoSwissCurrentService(lists()).getReadingsNear()).rejects.toThrow(new Error(METEOSWISS_CURRENT_UNUSABLE_MESSAGE));
  });
});
