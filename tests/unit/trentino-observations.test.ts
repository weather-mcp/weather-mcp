/**
 * The station values of Trentino (Meteotrentino): the list, the series of one station, the choice and the reads.
 *
 * Fixtures recorded 2026-12-31, 19:55 to 19:57 UTC: the whole list with its closed stations, cut to the fields that are
 * read, and the answers for four stations with the last four rows of each series. `empty.xml` is whole: it is what a
 * station that sends nothing gives, and an unknown number too.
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

import { TrentinoObservationsService } from '../../src/services/trentinoObservations.js';
import type { StationReading } from '../../src/types/measuredStation.js';
import { logger } from '../../src/utils/logger.js';
import {
  parseTrentinoStations,
  parseTrentinoValues,
  trentinoReading,
  trentinoStampMs
} from '../../src/utils/trentinoObservations.js';
import { describeGarnishRead } from '../helpers/garnishReadContract.js';

const MINUTE = 60_000;
const NOW = Date.parse('2026-12-31T19:56:40Z');
const QUARTER_TO = Date.parse('2026-12-31T19:45:00Z');

const load = (name: string): string =>
  readFileSync(new URL(`../fixtures/trentino-observations/${name}.xml`, import.meta.url), 'utf8');
const LIST = load('stations');
const LASTE = load('trento-laste');
const RONCAFORT = load('trento-roncafort');
const EMPTY = load('empty');
const STATIONS = parseTrentinoStations(LIST);
const LASTE_STATION = { stationId: 'T0129', name: 'Trento (Laste)', latitude: 46.071801, longitude: 11.135703, elevationM: 312 };

/** One change that must hit. */
const swap = (text: string, from: string | RegExp, to: string): string => {
  const changed = text.replace(from, to);
  expect(changed).not.toBe(text);
  return changed;
};
/** The first `count` entries of the list with no `enddate`, in a document of their own. */
const openOnly = (count: number): string => {
  const open = LIST.split('\n').filter((line) => line.includes('<enddate />')).slice(0, count);
  expect(open).toHaveLength(count);
  return `<ArrayOfPointOfMeasureInfo>${open.join('')}</ArrayOfPointOfMeasureInfo>`;
};
const NEWEST_TEMPERATURE = /<date>2026-12-31T20:45:00\+01<\/date>\s*<value>2\.9<\/value>/;

describe('parseTrentinoStations', () => {
  it('reads the 112 open stations of 207: number, name, place and height', () => {
    expect(LIST.match(/<code>/g)).toHaveLength(207);
    expect(STATIONS).toHaveLength(112);
    expect(STATIONS.find(({ stationId }) => stationId === 'T0129')).toEqual(LASTE_STATION);
  });

  it('leaves a closed station out, and one whose end is not there', () => {
    expect(STATIONS.some(({ stationId }) => stationId === 'T0154')).toBe(false);
    const without = swap(LIST, /(<code>T0129<.*?)<enddate \/>/, '$1');
    expect(parseTrentinoStations(without)).toHaveLength(111);
  });

  it('takes 60 stations and not 59', () => {
    expect(parseTrentinoStations(openOnly(60))).toHaveLength(60);
    expect(() => parseTrentinoStations(openOnly(59))).toThrow('Trentino station list returned an unusable response');
  });

  it.each([
    ['a number for a path', '<code>T0129<', '<code>../T0129<'],
    ['no latitude', '<latitude>46.071801<', '<latitude><'],
    ['a latitude that cannot be', '<latitude>46.071801<', '<latitude>146.071801<']
  ])('leaves out an entry with %s', (_name, from, to) => {
    expect(parseTrentinoStations(swap(LIST, from, to))).toHaveLength(111);
  });

  it('gives no height when there is none', () => {
    const list = parseTrentinoStations(swap(LIST, '<elevation>312<', '<elevation><'));
    expect(list.find(({ stationId }) => stationId === 'T0129')).not.toHaveProperty('elevationM');
  });
});

describe('trentinoStampMs', () => {
  it.each([
    ['2026-12-31T20:45:00+01', '2026-12-31T19:45:00Z'],
    ['2026-07-15T20:45:00+02', '2026-07-15T18:45:00Z'],
    ['2026-07-15T20:45:00+01', '2026-07-15T19:45:00Z'],
    ['2027-01-01T00:00:00+01', '2026-12-31T23:00:00Z']
  ])('%s is %s', (text, iso) => {
    expect(trentinoStampMs(text)).toBe(Date.parse(iso));
  });

  it.each(['2026-12-31T20:45:00', '2026-12-31T20:45:00Z', '2026-12-31T20:45:00+03', '2026-02-30T20:45:00+01', '', undefined])(
    '%s is no time', (text) => {
      expect(trentinoStampMs(text)).toBeUndefined();
    });
});

describe('parseTrentinoValues', () => {
  it('reads the newest temperature and humidity, and neither wind nor precipitation', () => {
    expect(LASTE).toContain('<wind10m ');
    expect(LASTE).toContain('<precipitation ');
    expect(parseTrentinoValues(LASTE)).toEqual({ observedAtMs: QUARTER_TO, temperatureC: 2.9, humidityPct: 100 });
    expect(parseTrentinoValues(RONCAFORT)).toEqual({ observedAtMs: QUARTER_TO, temperatureC: 3.8, humidityPct: 95 });
  });

  it('a station with no hygrometer has a temperature only', () => {
    expect(parseTrentinoValues(load('loppio'))).toEqual({ observedAtMs: QUARTER_TO, temperatureC: 3.6 });
  });

  it('a station that sends nothing has no reading, and that is no fault', () => {
    expect(parseTrentinoValues(EMPTY)).toEqual({});
  });

  it.each([
    ['no value', '<date>2026-12-31T20:45:00+01</date><value />'],
    ['a value out of range', '<date>2026-12-31T20:45:00+01</date><value>-999</value>'],
    ['a time with no offset', '<date>2026-12-31T20:45:00</date><value>2.9</value>']
  ])('a newest temperature with %s: no older one stands in', (_name, entry) => {
    expect(parseTrentinoValues(swap(LASTE, NEWEST_TEMPERATURE, entry))).toEqual({});
  });

  it('a temperature in another unit is none', () => {
    expect(parseTrentinoValues(LASTE.replaceAll('UM="°C"', 'UM="°F"'))).toEqual({});
  });

  it('a humidity of another time gives no line', () => {
    const late = swap(LASTE, /(<relative_humidity_list>[\s\S]*)T20:45:00\+01/, '$1T20:46:00+01');
    expect(parseTrentinoValues(late)).toEqual({ observedAtMs: QUARTER_TO, temperatureC: 2.9 });
  });
});

describe('trentinoReading', () => {
  const values = parseTrentinoValues(LASTE);
  it('holds the age to 60 minutes and the future to 5', () => {
    const at = (offset: number): boolean => trentinoReading(LASTE_STATION, values, QUARTER_TO + offset) !== undefined;
    expect([at(60 * MINUTE), at(60 * MINUTE + 1), at(-5 * MINUTE), at(-5 * MINUTE - 1)]).toEqual([true, false, true, false]);
  });

  it('a service that kept +01 beside summer time gives no reading, never a wrong age', () => {
    const summer = parseTrentinoValues(LASTE.replaceAll('2026-12-31T20', '2026-07-15T20'));
    // 20:45 of the local clock is 18:45 UTC, and the stamp says 19:45.
    expect(trentinoReading(LASTE_STATION, summer, Date.parse('2026-07-15T18:56:40Z'))).toBeUndefined();
  });
});

const CONTACT = 'the Trentino station readings service';
const SECRETS = ['meteotrentino.it', 'T0129', '46.07', 'codice'];

describeGarnishRead(mockGet, mockCreate, {
  operation: 'getStations',
  service: 'Trentino',
  label: 'Trentino station list',
  contact: CONTACT,
  make: () => new TrentinoObservationsService(),
  call: (service) => service.getStations(),
  body: () => LIST,
  client: 0,
  maxBytes: 1_048_576,
  accept: 'text/xml',
  unusable: [['a page', () => '<html></html>'], ['a cut document', () => LIST.slice(0, 30_000)], ['the values', () => LASTE]],
  secrets: SECRETS
});

describeGarnishRead(mockGet, mockCreate, {
  operation: 'getValues',
  service: 'Trentino',
  label: 'Trentino station readings',
  contact: CONTACT,
  make: () => new TrentinoObservationsService(),
  call: (service) => service.getValues('T0129'),
  body: () => LASTE,
  client: 1,
  maxBytes: 2_097_152,
  accept: 'text/xml',
  unusable: [
    ['a page', () => '<html></html>'],
    ['a cut document', () => LASTE.slice(0, 900)],
    ['the list', () => LIST],
    ['no list of temperatures', () => '<lastData><wind_list /></lastData>'],
    ['CDATA', () => LASTE.replace('<value>2.9<', '<value><![CDATA[2.9]]><')]
  ],
  secrets: SECRETS
});

describe('TrentinoObservationsService', () => {
  const BASE = 'https://dati.meteotrentino.it/service.asmx';
  let bodies: Record<string, string | Error>;
  let listBody: string;
  let status: number;
  /** `list`, or the number that was asked for. */
  const asked = (): string[] =>
    mockGet.mock.calls.map(([url, config]) => {
      const params = (config as { params: Record<string, unknown> }).params;
      if (url === `${BASE}/getListOfMeteoStations`) {
        expect(params).toEqual({});
        return 'list';
      }
      expect(url).toBe(`${BASE}/getLastDataOfMeteoStation`);
      expect(Object.keys(params)).toEqual(['codice']);
      return params.codice as string;
    });
  const trento = (
    service = new TrentinoObservationsService(),
    elevation: Promise<unknown> | undefined = Promise.resolve(194),
    isOver?: () => boolean,
    fits?: (temperatureC: number) => boolean
  ): Promise<StationReading[]> => service.getReadingsNear(46.0679, 11.1211, isOver, elevation, fits);

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    mockGet.mockReset();
    listBody = LIST;
    status = 200;
    // From Trento: Laste, Liceo Galilei and Roncafort, in this order.
    bodies = { T0129: LASTE, T0454: EMPTY, T0135: RONCAFORT };
    mockGet.mockImplementation(async (url: string, config: { params: { codice?: string } }) => {
      const data = url.endsWith('/getListOfMeteoStations') ? listBody : bodies[config.params.codice as string];
      if (data instanceof Error) throw data;
      return { status, data };
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('reads Trento with the list and one station, no coordinate, and then from the cache', async () => {
    const service = new TrentinoObservationsService();
    expect(await trento(service)).toEqual([
      { ...LASTE_STATION, observedAtMs: QUARTER_TO, temperatureC: 2.9, humidityPct: 100 }
    ]);
    await trento(service);
    expect(asked()).toEqual(['list', 'T0129']);
    vi.setSystemTime(NOW + 10 * MINUTE + 1);
    await trento(service);
    expect(asked()).toEqual(['list', 'T0129', 'T0129']);
  });

  it.each([
    [105, 1],
    [104, 2]
  ])('a list of %i stations is asked for %i times in 11 minutes', async (count, times) => {
    listBody = openOnly(count);
    const service = new TrentinoObservationsService();
    await service.getStations();
    vi.setSystemTime(NOW + 11 * MINUTE);
    await service.getStations();
    expect(asked()).toHaveLength(times);
  });

  it('a station with no values brings in the second one, never a third, and is remembered as empty', async () => {
    const service = new TrentinoObservationsService();
    bodies.T0129 = EMPTY;
    expect(await trento(service)).toEqual([]);
    await trento(service);
    expect(asked()).toEqual(['list', 'T0129', 'T0454']);
  });

  it('a failed first station brings in the second, and is an error when none gives a reading', async () => {
    bodies.T0129 = new Error('x');
    bodies.T0454 = RONCAFORT;
    expect(await trento()).toMatchObject([{ stationId: 'T0454', temperatureC: 3.8 }]);
    bodies.T0454 = EMPTY;
    await expect(trento()).rejects.toThrow('Unknown error occurred while contacting the Trentino station readings service');
  });

  it('a first temperature that does not fit brings in the second station and stays before it', async () => {
    bodies.T0454 = RONCAFORT;
    const readings = await trento(undefined, undefined, undefined, (temperatureC) => temperatureC > 3);
    expect(readings.map(({ stationId }) => stationId)).toEqual(['T0129', 'T0454']);
  });

  it('a part of an answer (status 206) is refused', async () => {
    status = 206;
    await expect(trento()).rejects.toThrow('Trentino station list returned an unusable response');
  });

  it('asks for no station without an elevation, and for nothing more once the section is over', async () => {
    expect(await trento(undefined, Promise.resolve(undefined))).toEqual([]);
    expect(await trento(undefined, undefined, () => true)).toEqual([]);
    expect(asked()).toEqual(['list', 'list']);
  });

  it('a number that is not one never reaches a URL', async () => {
    await expect(new TrentinoObservationsService().getValues('T0129&x=1')).rejects.toThrow('Trentino station number is not usable');
    expect(mockGet).not.toHaveBeenCalled();
  });
});
