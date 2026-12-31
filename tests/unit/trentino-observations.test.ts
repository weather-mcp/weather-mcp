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

import { METRIC_PREFERENCES } from '../../src/config/units.js';
import { measuredNearbyText, startMeasuredNearby, type MeasuredSources } from '../../src/handlers/measuredNearbySection.js';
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
    // The night in October: the hour from 02:00 stands twice, and the offset tells the two apart.
    ['2026-10-25T02:45:00+02', '2026-10-25T00:45:00Z'],
    ['2026-10-25T02:45:00+01', '2026-10-25T01:45:00Z'],
    // The night in March.
    ['2026-03-29T01:45:00+01', '2026-03-29T00:45:00Z'],
    ['2026-03-29T03:00:00+02', '2026-03-29T01:00:00Z'],
    ['2027-01-01T00:00:00+01', '2026-12-31T23:00:00Z']
  ])('%s is %s', (text, iso) => {
    expect(trentinoStampMs(text)).toBe(Date.parse(iso));
  });

  it.each([
    ['the winter offset in summer', '2026-07-15T20:45:00+01'],
    ['the summer offset in winter', '2026-12-31T20:45:00+02'],
    ['the hour that March leaves out, with +01', '2026-03-29T02:45:00+01'],
    ['the hour that March leaves out, with +02', '2026-03-29T02:45:00+02']
  ])('refuses %s', (_name, text) => {
    expect(trentinoStampMs(text)).toBeUndefined();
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

  const NEWEST_ROW = /    <air_temperature UM="°C">\s*<date>2026-12-31T20:45:00\+01<\/date>\s*<value>2\.9<\/value>\s*<\/air_temperature>\n/;
  /** The newest row as `row`, at its own place or before all the others. */
  const withNewest = (row: string, first: boolean): string => {
    const without = swap(LASTE, NEWEST_ROW, first ? '' : row);
    return first ? swap(without, '<temperature_list>', `<temperature_list>${row}`) : without;
  };

  it.each([
    ['another unit', '<air_temperature UM="°F"><date>2026-12-31T20:45:00+01</date><value>2.9</value></air_temperature>'],
    ['no unit', '<air_temperature><date>2026-12-31T20:45:00+01</date><value>2.9</value></air_temperature>'],
    ['nothing in it', '<air_temperature/>'],
    ['text only', '<air_temperature>fault</air_temperature>']
  ])('only the newest row has %s: no older one stands in, in either order', (_name, row) => {
    expect(parseTrentinoValues(withNewest(row, false))).toEqual({});
    expect(parseTrentinoValues(withNewest(row, true))).toEqual({});
  });

  const HUMIDITY = /<relative_humidity_list>[\s\S]*<\/relative_humidity_list>/;
  const NOW_AND_BEFORE = [
    '<relative_humidity UM="%"><date>2026-12-31T20:30:00+01</date><value>99</value></relative_humidity>',
    '<relative_humidity UM="%"><date>2026-12-31T20:45:00+01</date><value>100</value></relative_humidity>'
  ];
  it.each([
    ['a row with nothing in it', `${NOW_AND_BEFORE.join('')}<relative_humidity/>`],
    ['a row of text, first', `<relative_humidity>fault</relative_humidity>${NOW_AND_BEFORE.join('')}`],
    ['the newest row in another unit', `${NOW_AND_BEFORE[0]}${NOW_AND_BEFORE[1].replace('"%"', '"g"')}`],
    ['the newest row in another unit, first', `${NOW_AND_BEFORE[1].replace('"%"', '"g"')}${NOW_AND_BEFORE[0]}`],
    ['an error in place of the rows', '<error>fault</error>'],
    ['text beside the rows', `${NOW_AND_BEFORE.join('')}fault`],
    ['text in place of the rows', 'fault']
  ])('a humidity list with %s drops the humidity only', (_name, rows) => {
    const list = (inner: string): string => swap(LASTE, HUMIDITY, `<relative_humidity_list>${inner}</relative_humidity_list>`);
    expect(parseTrentinoValues(list(NOW_AND_BEFORE.join('')))).toHaveProperty('humidityPct', 100);
    expect(parseTrentinoValues(list(rows))).toEqual({ observedAtMs: QUARTER_TO, temperatureC: 2.9 });
  });

  it('a humidity list that comes twice drops the humidity only', () => {
    const twice = swap(LASTE, '<relative_humidity_list>', '<relative_humidity_list /><relative_humidity_list>');
    expect(parseTrentinoValues(twice)).toEqual({ observedAtMs: QUARTER_TO, temperatureC: 2.9 });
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

  it('a service that kept +01 beside summer time gives no value at all', () => {
    expect(parseTrentinoValues(LASTE.replaceAll('2026-12-31T20', '2026-07-15T20'))).toEqual({});
  });
});

const FAULT = '<lastData><temperature_list><error>fault</error></temperature_list></lastData>';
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
    ['an error in the list of temperatures', () => FAULT],
    ['text in the list of temperatures', () => '<lastData><temperature_list>temporarily unavailable</temperature_list></lastData>'],
    ['text beside the temperatures', () => LASTE.replace('<temperature_list>', '<temperature_list>fault')],
    ['an error beside the temperatures', () => LASTE.replace('<temperature_list>', '<temperature_list><error>fault</error>')],
    ['two lists of temperatures', () => LASTE.replace('<temperature_list>', '<temperature_list /><temperature_list>')],
    ['two empty lists of temperatures', () => EMPTY.replace('<temperature_list />', '<temperature_list /><temperature_list />')],
    ['CDATA', () => LASTE.replace('<value>2.9<', '<value><![CDATA[2.9]]><')]
  ],
  secrets: SECRETS
});

describe('TrentinoObservationsService', () => {
  const BASE = 'https://dati.meteotrentino.it/service.asmx';
  let bodies: Record<string, string | Error>;
  let listBody: string;
  let status: number;
  /** Station numbers whose answer has status 206. */
  let partial: string[];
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
    partial = [];
    // From Trento: Laste, Liceo Galilei and Roncafort, in this order.
    bodies = { T0129: LASTE, T0454: EMPTY, T0135: RONCAFORT };
    mockGet.mockImplementation(async (url: string, config: { params: { codice?: string } }) => {
      const data = url.endsWith('/getListOfMeteoStations') ? listBody : bodies[config.params.codice as string];
      if (data instanceof Error) throw data;
      return { status: partial.includes(config.params.codice as string) ? 206 : status, data };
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
    vi.setSystemTime(NOW + 9 * MINUTE);
    expect(await trento(service)).toHaveLength(1);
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
    vi.setSystemTime(NOW + 9 * MINUTE);
    await trento(service);
    expect(asked()).toEqual(['list', 'T0129', 'T0454']);
    vi.setSystemTime(NOW + 10 * MINUTE + 1);
    await trento(service);
    expect(asked().slice(3)).toEqual(['T0129', 'T0454']);
  });

  it.each<[string, () => string, string[]]>([
    ['a part of the document (status 206)', () => LASTE, ['T0129']],
    ['an error in the list', () => FAULT, []]
  ])('a station answer with %s is refused with one log line, the second station answers, and the next call asks again', async (_name, body, parts) => {
    const service = new TrentinoObservationsService();
    bodies.T0129 = body();
    bodies.T0454 = RONCAFORT;
    partial = parts;
    expect(await trento(service)).toMatchObject([{ stationId: 'T0454', temperatureC: 3.8 }]);
    expect(vi.mocked(logger.warn).mock.calls).toEqual([
      ['Trentino station readings request failed', expect.objectContaining({ service: 'Trentino', operation: 'getValues' })]
    ]);
    bodies.T0129 = LASTE;
    partial = [];
    vi.setSystemTime(NOW + MINUTE);
    expect(await trento(service)).toMatchObject([{ stationId: 'T0129', temperatureC: 2.9 }]);
    expect(asked()).toEqual(['list', 'T0129', 'T0454', 'T0129']);
  });

  it('a damaged newest row brings in the second station', async () => {
    bodies.T0129 = swap(LASTE, '</temperature_list>', '<air_temperature/></temperature_list>');
    bodies.T0454 = RONCAFORT;
    expect(await trento()).toMatchObject([{ stationId: 'T0454', observedAtMs: QUARTER_TO }]);
  });

  describe('the section', () => {
    const shown = async (): Promise<string> => {
      const sources = { trentino: new TrentinoObservationsService() } as unknown as MeasuredSources;
      const finish = startMeasuredNearby(sources, undefined, 46.0679, 11.1211, 'it');
      return measuredNearbyText((await finish?.(194, 3)) ?? null, METRIC_PREFERENCES, Date.now());
    };

    it.each([
      ['+02', '19:50', ''],
      ['+01', '19:50', ''],
      ['+01', '18:50', ''],
      ['+02', '18:50', '20:45 GMT+2 (5 minutes ago)']
    ])('in summer, 20:45 with %s, seen at %s UTC', async (offset, clock, observed) => {
      vi.setSystemTime(Date.parse(`2026-07-15T${clock}:00Z`));
      bodies.T0129 = LASTE.replace(/2026-12-31T(\d\d:\d\d:00)\+01/g, `2026-07-15T$1${offset}`);
      const section = await shown();
      if (observed === '') expect(section).toBe('');
      else expect(section).toContain(observed);
      expect(asked()).toEqual(observed === '' ? ['list', 'T0129', 'T0454'] : ['list', 'T0129']);
    });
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
