/**
 * ARSO's station values (Slovenia): the list, the file of one station, the choice and the reads.
 *
 * Fixtures recorded 2026-12-28 UTC and cut to the fields that matter, with some that must not be read: the whole
 * list (102 stations), the part that was served at 00:58Z while the file was being rewritten (25 stations), and the
 * files of single stations. Ljubljana's file is its own; the others are cut from the national file, whose entries
 * have the same fields.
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

import { ARSO_STATIONS } from '../../src/data/arsoStations.js';
import { ArsoObservationsService } from '../../src/services/arsoObservations.js';
import type { StationInfo, StationReading } from '../../src/types/measuredStation.js';
import {
  arsoReading,
  arsoStationParser,
  isArsoStationId,
  parseArsoStations,
  type ArsoValues
} from '../../src/utils/arsoObservations.js';
import { logger } from '../../src/utils/logger.js';
import { describeGarnishRead } from '../helpers/garnishReadContract.js';

const MINUTE = 60_000;
const TEN_PAST_ONE = Date.parse('2026-12-28T01:10:00Z');
const NOW = Date.parse('2026-12-28T01:22:00Z');

const load = (name: string): string =>
  readFileSync(new URL(`../fixtures/arso-observations/${name}.xml`, import.meta.url), 'utf8');
const LIST = load('list');
/** The list of 28 December with the two committed stations that it does not have. */
const WHOLE = LIST.replace('</data>', ARSO_STATIONS.filter(({ stationId }) => !LIST.includes(`>${stationId}<`)).map((s) =>
  `<metData><domain_meteosiId>${s.stationId}</domain_meteosiId><domain_longTitle>${s.name}</domain_longTitle><domain_lat>${s.latitude}</domain_lat>` +
  `<domain_lon>${s.longitude}</domain_lon><domain_altitude>${s.elevationM}</domain_altitude></metData>\n`).join('') + '</data>');
const PART = load('list-part');
const LJUBLJANA = load('ljubljana');
const STATIONS = parseArsoStations(LIST);
const byId = (id: string): StationInfo => STATIONS.find((station) => station.stationId === id) as StationInfo;
const BEZIGRAD = byId('LJUBL-ANA_BEZIGRAD_');
const KOPER = byId('KOPER_KAPET-IJA_');

/** One change that must hit. */
const swap = (text: string, from: string, to: string): string => {
  expect(text).toContain(from);
  return text.replace(from, to);
};
const parse = (body: unknown, station = BEZIGRAD): ArsoValues => arsoStationParser(station)(body);

const EXPECTED: StationReading = {
  stationId: 'LJUBL-ANA_BEZIGRAD_',
  name: 'Ljubljana',
  latitude: 46.0655,
  longitude: 14.5124,
  elevationM: 299,
  observedAtMs: TEN_PAST_ONE,
  temperatureC: 3.8,
  humidityPct: 93,
  windKmh: 0.53 * 3.6,
  windDirectionDeg: 95,
  gustKmh: 0.98 * 3.6,
  precipitation: { mm: 0, periodMinutes: 10, endMs: TEN_PAST_ONE }
};

describe('parseArsoStations', () => {
  it('reads all 102 stations: number, name, place and height, and never a reading', () => {
    expect(STATIONS).toHaveLength(102);
    expect(BEZIGRAD).toEqual({
      stationId: 'LJUBL-ANA_BEZIGRAD_', name: 'Ljubljana', latitude: 46.0655, longitude: 14.5124, elevationM: 299
    });
    expect(byId('KOPER_LUKA_').elevationM).toBe(-2);
  });

  it('refuses the recorded part of 25 stations, which is well-formed', () => {
    expect(PART.match(/<metData>/g)).toHaveLength(25);
    expect(() => parseArsoStations(PART)).toThrow(/^Slovenian station list returned an unusable response$/);
  });

  it('reads a list over the 2 MB of the parser of the alert feeds', () => {
    expect(parseArsoStations(LIST.replace('</data>', `${' '.repeat(3 * 1024 * 1024)}</data>`))).toHaveLength(102);
  });

  it('takes 80 stations and not 79, and at most 1,000', () => {
    const entries = LIST.match(/<metData>.*<\/metData>\r?\n/g) as string[];
    const head = LIST.slice(0, LIST.indexOf('<metData>'));
    const of = (list: string[]): string => `${head}${list.join('')}</data>`;
    expect(parseArsoStations(of(entries.slice(0, 80)))).toHaveLength(80);
    expect(() => parseArsoStations(of(entries.slice(0, 79)))).toThrow('unusable');
    // The count is of stations that can be used.
    const noPlace = entries.slice(0, 80).map((entry, i) => (i === 0 ? entry.replace(/<domain_lat>[^<]*/, '<domain_lat>') : entry));
    expect(() => parseArsoStations(of(noPlace))).toThrow('unusable');
    const many = Array.from({ length: 1_001 }, (_x, i) => entries[0].replace('BABNO-POL_', `X${i}_`));
    expect(parseArsoStations(of(many.slice(1)))).toHaveLength(1_000);
    expect(() => parseArsoStations(of(many))).toThrow('unusable');
  });

  it('counts entries with nothing in them too, before anything is left out', () => {
    const empty = (count: number, entry = '<metData/>'): string => LIST.replace('</data>', `${entry.repeat(count)}</data>`);
    expect(parseArsoStations(empty(898))).toHaveLength(102);
    expect(() => parseArsoStations(empty(899))).toThrow('unusable');
    expect(() => parseArsoStations(empty(899, '<metData>x</metData>'))).toThrow('unusable');
  });

  it('keeps a height of 0, which can be true at the coast, and gives none when it is missing', () => {
    const height = (value: string): number | undefined =>
      parseArsoStations(swap(LIST, '<domain_altitude>299<', `<domain_altitude>${value}<`)).find(
        (station) => station.stationId === BEZIGRAD.stationId
      )?.elevationM;
    expect(height('0')).toBe(0);
    expect(height('')).toBeUndefined();
    expect(height('9000')).toBeUndefined();
  });

  it('leaves out an entry whose number cannot be asked for, or that contradicts another', () => {
    const ids = (body: string): string[] => parseArsoStations(body).map((station) => station.stationId);
    for (const bad of ['LJUBL-ANA_BEZIGRAD', '../X_', 'ljubljana_', 'LJUBL ANA_', '_', '']) {
      expect(ids(swap(LIST, 'LJUBL-ANA_BEZIGRAD_', bad))).toHaveLength(101);
    }
    expect(ids(swap(LIST, 'LJUBL-ANA_BEZIGRAD_', 'LJUBL-ANA_VIC_'))).toHaveLength(100);
    expect(isArsoStationId('X_')).toBe(false);
    expect(isArsoStationId('XY_')).toBe(true);
    expect(isArsoStationId(`${'X'.repeat(39)}_`)).toBe(true);
    expect(isArsoStationId(`${'X'.repeat(40)}_`)).toBe(false);
    expect(isArsoStationId(null)).toBe(false);
  });

  it.each<[string, unknown]>([
    ['nothing', ''],
    ['an object', {}],
    ['a page', '<html></html>'],
    ['another root', LIST.replace('<data ', '<date ').replace('</data>', '</date>')],
    ['a cut file', LIST.slice(0, 20_000)],
    ['a value that CDATA splits', LIST.replace('>46.0655<', '>46<![CDATA[.0655]]><')],
    ['more than 8 MiB', LIST.replace('</data>', `${' '.repeat(8 * 1024 * 1024)}</data>`)]
  ])('refuses %s', (_name, body) => {
    expect(() => parseArsoStations(body)).toThrow(/^Slovenian station list returned an unusable response$/);
  });
});

describe('arsoStationParser', () => {
  it('reads the recorded file of Ljubljana by hand: 01:10Z, 3.8 °C, 93 %, 0.53 m/s from 95°, gust 0.98 m/s, 0 mm', () => {
    expect(arsoReading(BEZIGRAD, parse(LJUBLJANA), NOW)).toEqual(EXPECTED);
  });

  it('reads the UTC time in summer too, where the local one is two hours ahead', () => {
    const july = LJUBLJANA.replaceAll('28.12.2026', '4.7.2026')
      .replace('<valid>4.7.2026 2:10 CET', '<valid>4.7.2026 3:10 CEST');
    expect(july).toContain('<valid>4.7.2026 3:10 CEST</valid>');
    expect(parse(july).observedAtMs).toBe(Date.parse('2026-07-04T01:10:00Z'));
  });

  it('reads an hour without a leading zero, and refuses a time that does not exist (G272)', () => {
    const at = (text: string): ArsoValues => parse(swap(LJUBLJANA, '<valid_UTC>28.12.2026 1:10 UTC', `<valid_UTC>${text}`));
    expect(at('28.12.2026 0:20 UTC').observedAtMs).toBe(Date.parse('2026-12-28T00:20:00Z'));
    expect(at('1.1.2027 10:00 UTC').observedAtMs).toBe(Date.parse('2027-01-01T10:00:00Z'));
    for (const bad of ['31.11.2026 1:10 UTC', '28.12.2026 24:00 UTC', '28.12.2026 1:60 UTC', '28.12.2026 1:10 CET', '28.12.2026 1:10', '']) {
      expect(() => at(bad)).toThrow(/^Slovenian station readings returned an unusable response$/);
    }
  });

  it.each([
    ['temperature', '<t>3.8</t><t_state>', 'temperatureC'],
    ['humidity', '<rh>93</rh><rh_state>', 'humidityPct'],
    ['wind', '<ffavg_state>', 'windKmh'],
    ['direction', '<ddavg_state>', 'windDirectionDeg'],
    ['gust', '<ffmax_state>', 'gustKmh'],
    ['precipitation', '<rr_state>', 'precipitation']
  ] as const)('a value of %s counts only with the state 0', (_name, before, key) => {
    expect(parse(LJUBLJANA)).toHaveProperty(key);
    for (const state of ['1', '2', '2048', '', '00']) {
      expect(parse(swap(LJUBLJANA, `${before}0<`, `${before}${state}<`))).not.toHaveProperty(key);
    }
  });

  it.each([
    ['<t>3.8<', '<t><', 'temperatureC'],
    ['<rh>93<', '<rh><', 'humidityPct'],
    ['<rr_val>0<', '<rr_val><', 'precipitation'],
    ['<t>3.8<', '<t>3,8<', 'temperatureC'],
    ['<t>3.8<', '<t>99<', 'temperatureC'],
    ['<rr_val>0<', '<rr_val>151<', 'precipitation'],
    ['<ddavg_val>95<', '<ddavg_val>361<', 'windDirectionDeg']
  ])('%s as %s is no value, never 0', (from, to, key) => {
    expect(parse(swap(LJUBLJANA, from, to))).not.toHaveProperty(key);
  });

  it('gives no direction and no gust without a speed', () => {
    const values = parse(swap(LJUBLJANA, '<ffavg_val>0.53<', '<ffavg_val><'));
    for (const key of ['windKmh', 'windDirectionDeg', 'gustKmh']) expect(values).not.toHaveProperty(key);
    expect(values.temperatureC).toBe(3.8);
  });

  it.each([
    ['koper', 'KOPER_KAPET-IJA_', { temperatureC: 11.3, humidityPct: 47 }],
    ['bovec', 'BOVEC_', { temperatureC: 3.8, humidityPct: 89 }],
    ['ratece', 'RATECE_', { temperatureC: -0.3, humidityPct: 95 }]
  ])('%s reports for 30 minutes: temperature and humidity, no wind and no precipitation', (file, id, values) => {
    const body = load(file);
    expect(body).toContain('<validStart>27.12.2026 23:30 UTC</validStart>');
    expect(parse(body, byId(id))).toEqual({ observedAtMs: Date.parse('2026-12-28T00:00:00Z'), ...values });
  });

  it('gives no wind and no precipitation when the interval is not the 10 minutes before the reading', () => {
    for (const [from, to] of [
      ['<validStart>28.12.2026 1:00 UTC', '<validStart>28.12.2026 1:01 UTC'],
      ['<validStart>28.12.2026 1:00 UTC', '<validStart>'],
      ['<validEnd>28.12.2026 1:10 UTC', '<validEnd>'],
      ['<valid_UTC>28.12.2026 1:10 UTC', '<valid_UTC>28.12.2026 1:20 UTC']
    ]) {
      const values = parse(swap(LJUBLJANA, from, to));
      expect(Object.keys(values).sort()).toEqual(['humidityPct', 'observedAtMs', 'temperatureC']);
    }
  });

  it.each<[string, () => unknown]>([
    ['nothing', () => ''],
    ['no station', () => LJUBLJANA.replace(/<metData>.*<\/metData>/, '')],
    ['two stations', () => LJUBLJANA.replace(/<metData>.*<\/metData>/, (entry) => entry + entry)],
    ['another station', () => load('vic')],
    ['another number at the same place', () => swap(LJUBLJANA, 'LJUBL-ANA_BEZIGRAD_', 'LJUBL-ANA_VIC_')],
    ['a station that is more than 1 km from its listed place', () => swap(LJUBLJANA, '46.0655', '46.0765')],
    ['a station with no place', () => swap(LJUBLJANA, '46.0655', '')],
    ['no time', () => swap(LJUBLJANA, '<valid_UTC>28.12.2026 1:10 UTC</valid_UTC>', '')],
    // The parser joins the pieces of a split value: these would read 38 °C and 1:10 (G345).
    ['a decimal that CDATA splits', () => swap(LJUBLJANA, '<t>3.8<', '<t>3 <![CDATA[8]]><')],
    ['a minute that CDATA splits', () => swap(LJUBLJANA, '<valid_UTC>28.12.2026 1:10 UTC<', '<valid_UTC>28.12.2026 1:1 <![CDATA[0 UTC]]><')],
    ['a value that an instruction splits', () => swap(LJUBLJANA, '<t>3.8<', '<t>3<?x?>8<')],
    ['more than 128 KiB', () => LJUBLJANA.replace('</data>', `${' '.repeat(131_072)}</data>`)]
  ])('refuses %s', (_name, body) => {
    expect(() => parse(body())).toThrow(/^Slovenian station readings returned an unusable response$/);
  });
});

describe('arsoReading', () => {
  const values = parse(LJUBLJANA);

  it('holds the age to 60 minutes and the future to 5', () => {
    const at = (ms: number): StationReading | undefined => arsoReading(BEZIGRAD, values, TEN_PAST_ONE + ms);
    expect(at(60 * MINUTE)).toBeDefined();
    expect(at(60 * MINUTE + 1)).toBeUndefined();
    expect(at(-5 * MINUTE)).toBeDefined();
    expect(at(-5 * MINUTE - 1)).toBeUndefined();
    expect(at(Number.NaN)).toBeUndefined();
  });

  it('gives nothing without a temperature', () => {
    expect(arsoReading(BEZIGRAD, { observedAtMs: TEN_PAST_ONE, humidityPct: 93 }, NOW)).toBeUndefined();
  });
});

const CONTACT = 'the Slovenian station readings service';
const SECRETS = ['meteo.arso', 'observationAms', 'BEZIGRAD', 'Ljubljana', '46.0', '14.5'];

describeGarnishRead(mockGet, mockCreate, {
  operation: 'getStations',
  service: 'ARSO',
  label: 'Slovenian station list',
  contact: CONTACT,
  make: () => new ArsoObservationsService(),
  call: (service) => service.getStations(),
  body: () => LIST,
  client: 0,
  maxBytes: 8_388_608,
  accept: 'application/xml',
  unusable: [['a page', () => '<html></html>'], ['the part-written file', () => PART]],
  secrets: SECRETS
});

describeGarnishRead(mockGet, mockCreate, {
  operation: 'getValues',
  service: 'ARSO',
  label: 'Slovenian station readings',
  contact: CONTACT,
  make: () => new ArsoObservationsService(),
  call: (service) => service.getValues(BEZIGRAD),
  body: () => LJUBLJANA,
  client: 1,
  maxBytes: 131_072,
  accept: 'application/xml',
  unusable: [['a page', () => '<html></html>'], ['another station', () => load('vic')]],
  secrets: SECRETS
});

describe('ArsoObservationsService', () => {
  const BASE = 'https://meteo.arso.gov.si/uploads/probase/www/observ/surface/text/sl';
  const LIST_URL = `${BASE}/observationAms_si_latest.xml`;
  // All ids end with the underscore of the file name: one, never two.
  const BEZIGRAD_URL = `${BASE}/observationAms_LJUBL-ANA_BEZIGRAD_latest.xml`;
  const VIC_URL = `${BASE}/observationAms_LJUBL-ANA_VIC_latest.xml`;
  const urls = (): string[] => mockGet.mock.calls.map(([url]) => url as string);
  let bodies: Record<string, string | Error>;

  const near = (
    latitude: number, longitude: number, elevation?: Promise<unknown>, isOver?: () => boolean, service = new ArsoObservationsService()
  ): Promise<StationReading[]> => service.getReadingsNear(latitude, longitude, isOver, elevation);
  const ljubljana = (elevation: Promise<unknown> = Promise.resolve(299), isOver?: () => boolean, service?: ArsoObservationsService) =>
    near(46.05, 14.51, elevation, isOver, service);

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    mockGet.mockReset();
    bodies = {
      [LIST_URL]: WHOLE,
      [BEZIGRAD_URL]: LJUBLJANA,
      [VIC_URL]: load('vic'),
      [`${BASE}/observationAms_KOPER_KAPET-IJA_latest.xml`]: load('koper'),
      [`${BASE}/observationAms_TOLMIN_VOLCE_latest.xml`]: load('tolmin')
    };
    mockGet.mockImplementation(async (url: string) => {
      const data = bodies[url];
      if (data === undefined) throw Object.assign(new Error('x'), { response: { status: 404 } });
      if (data instanceof Error) throw data;
      return { status: 200, data };
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('reads Ljubljana with the list and one file, no coordinate, and then from the cache', async () => {
    const service = new ArsoObservationsService();
    expect(await ljubljana(undefined, undefined, service)).toEqual([EXPECTED]);
    expect(urls()).toEqual([LIST_URL, BEZIGRAD_URL]);
    for (const [, config] of mockGet.mock.calls) expect(config).toEqual({ params: {} });
    await ljubljana(undefined, undefined, service);
    expect(mockGet).toHaveBeenCalledTimes(2);
    vi.setSystemTime(NOW + 10 * MINUTE + 1);
    await ljubljana(undefined, undefined, service);
    expect(urls().slice(2)).toEqual([BEZIGRAD_URL]);
    vi.setSystemTime(NOW + 12 * 60 * MINUTE + 1);
    await ljubljana(undefined, undefined, service);
    expect(urls().slice(3)).toContain(LIST_URL);
  });

  it('holds a list that lacks a committed station for 10 minutes only, also one of 102, and a whole one for 12 hours', async () => {
    // At 02:07Z the list had 83 of 102 stations: those of 02:00Z, without the half-hourly ones, Koper among them.
    const entries = LIST.match(/<metData>.*<\/metData>\r?\n/g) as string[];
    const of = (count: number): string => `${LIST.slice(0, LIST.indexOf('<metData>'))}${entries.slice(0, count).join('')}</data>`;
    const service = new ArsoObservationsService();
    bodies[LIST_URL] = of(99);
    expect(await service.getStations()).toHaveLength(99);
    vi.setSystemTime(NOW + 10 * MINUTE - 1);
    expect(await service.getStations()).toHaveLength(99);
    bodies[LIST_URL] = LIST;
    vi.setSystemTime(NOW + 10 * MINUTE + 1);
    expect(await service.getStations()).toHaveLength(102);
    bodies[LIST_URL] = WHOLE;
    vi.setSystemTime(NOW + 20 * MINUTE + 2);
    expect(await service.getStations()).toHaveLength(104);
    vi.setSystemTime(NOW + 12 * 60 * MINUTE);
    await service.getStations();
    expect(urls()).toEqual([LIST_URL, LIST_URL, LIST_URL]);
  });

  it('does not give the values of the old place when the list has moved a number', async () => {
    const service = new ArsoObservationsService();
    const moved = { ...BEZIGRAD, latitude: BEZIGRAD.latitude + 0.3 };
    // At the same time, and then from the cache.
    const [first, second] = await Promise.allSettled([service.getValues(BEZIGRAD), service.getValues(moved)]);
    expect(first.status).toBe('fulfilled');
    expect(second).toMatchObject({ status: 'rejected', reason: { message: 'Slovenian station readings returned an unusable response' } });
    await expect(service.getValues(moved)).rejects.toThrow('unusable');
    await service.getValues(BEZIGRAD);
    expect(urls()).toEqual([BEZIGRAD_URL, BEZIGRAD_URL, BEZIGRAD_URL]);
  });

  it.each(['<metData/>', '<metData>x</metData>'])('a station file with %s beside the good entry is refused, and the next call asks again', async (extra) => {
    const service = new ArsoObservationsService();
    bodies[BEZIGRAD_URL] = LJUBLJANA.replace('</data>', `${extra}</data>`);
    await expect(service.getValues(BEZIGRAD)).rejects.toThrow('unusable');
    bodies[BEZIGRAD_URL] = LJUBLJANA;
    expect(await service.getValues(BEZIGRAD)).toMatchObject({ temperatureC: 3.8 });
  });

  it('Koper has temperature and humidity only', async () => {
    vi.setSystemTime(Date.parse('2026-12-28T00:33:00Z'));
    expect(await near(45.548, 13.73, Promise.resolve(5))).toEqual([
      { ...KOPER, observedAtMs: Date.parse('2026-12-28T00:00:00Z'), temperatureC: 11.3, humidityPct: 47 }
    ]);
  });

  it('Kobarid takes Tolmin in the valley and not the nearer Krn at 918 m; Triglav asks for no file', async () => {
    vi.setSystemTime(Date.parse('2026-12-28T00:33:00Z'));
    expect((await near(46.2483, 13.5786, Promise.resolve(234)))[0]).toMatchObject({ name: 'Tolmin - Volče', temperatureC: 6.5 });
    expect(urls()).toEqual([LIST_URL, `${BASE}/observationAms_TOLMIN_VOLCE_latest.xml`]);
    mockGet.mockClear();
    expect(await near(46.378, 13.837, Promise.resolve(2800))).toEqual([]);
    expect(urls()).toEqual([LIST_URL]);
  });

  it.each<[string, () => string | Error]>([
    ['fails', () => new Error('x')],
    ['cannot be used', () => load('koper')],
    ['has no temperature', () => swap(LJUBLJANA, '<t>3.8<', '<t><')],
    ['is over an hour old', () => LJUBLJANA.replaceAll(' 1:10 UTC', ' 0:20 UTC')]
  ])('a first file that %s brings in the second station', async (_name, body) => {
    bodies[BEZIGRAD_URL] = body();
    vi.setSystemTime(Date.parse('2026-12-28T01:20:00.001Z'));
    bodies[VIC_URL] = load('vic').replaceAll(' 0:20 UTC', ' 1:10 UTC');
    expect(await ljubljana()).toMatchObject([{ stationId: 'LJUBL-ANA_VIC_', temperatureC: 3.9 }]);
    expect(urls()).toEqual([LIST_URL, BEZIGRAD_URL, VIC_URL]);
  });

  it('a first temperature that does not fit brings in the second station and stays before it', async () => {
    vi.setSystemTime(Date.parse('2026-12-28T01:20:00Z'));
    bodies[VIC_URL] = load('vic').replaceAll(' 0:20 UTC', ' 1:10 UTC');
    const read = new ArsoObservationsService().getReadingsNear(46.05, 14.51, undefined, Promise.resolve(299), () => false);
    expect(await read).toMatchObject([{ temperatureC: 3.8 }, { temperatureC: 3.9 }]);
    expect(urls()).toEqual([LIST_URL, BEZIGRAD_URL, VIC_URL]);
  });

  it('never asks for a third file, and a file that failed is an error when none gives a reading', async () => {
    bodies[VIC_URL] = load('vic').replace(/<t>[^<]*/, '<t>');
    bodies[BEZIGRAD_URL] = LJUBLJANA.replace(/<t>[^<]*/, '<t>');
    expect(await ljubljana()).toEqual([]);
    expect(mockGet).toHaveBeenCalledTimes(3);
    bodies[BEZIGRAD_URL] = new Error('x');
    await expect(ljubljana()).rejects.toThrow('Unknown error occurred while contacting the Slovenian station readings service');
    expect(mockGet).toHaveBeenCalledTimes(6);
  });

  it('chooses from the committed stations while the list is a part, and asks for the list again', async () => {
    const service = new ArsoObservationsService();
    bodies[LIST_URL] = PART;
    expect(await ljubljana(undefined, undefined, service)).toEqual([EXPECTED]);
    bodies[LIST_URL] = LIST;
    expect(await ljubljana(undefined, undefined, service)).toEqual([EXPECTED]);
    expect(urls()).toEqual([LIST_URL, BEZIGRAD_URL, LIST_URL]);
  });

  it.each<[string, string | Error]>([['is a page', '<html></html>'], ['fails', new Error('x')]])(
    'chooses from the committed stations when the list %s', async (_name, body) => {
      bodies[LIST_URL] = body;
      expect(await ljubljana()).toEqual([EXPECTED]);
      expect(urls()).toEqual([LIST_URL, BEZIGRAD_URL]);
    }
  );

  it('a large part lacks Koper: the nearest station is Koper all the same, and not the next one of the part', async () => {
    vi.setSystemTime(Date.parse('2026-12-28T00:33:00Z'));
    const entries = (LIST.match(/<metData>.*<\/metData>\r?\n/g) as string[]).filter((entry) => !entry.includes('KOPER_KAPET-IJA_'));
    bodies[LIST_URL] = `${LIST.slice(0, LIST.indexOf('<metData>'))}${entries.slice(0, 99).join('')}</data>`;
    expect(await near(45.548, 13.73, Promise.resolve(5))).toMatchObject([{ stationId: 'KOPER_KAPET-IJA_', temperatureC: 11.3 }]);
  });

  it('a list of over 100 stations that lacks only the nearest one is filled in too', async () => {
    const entry = (WHOLE.match(/<metData>.*<\/metData>\r?\n/g) as string[]).find((text) => text.includes('LJUBL-ANA_BEZIGRAD_')) as string;
    bodies[LIST_URL] = swap(WHOLE, entry, '');
    expect(parseArsoStations(bodies[LIST_URL])).toHaveLength(103);
    expect(await ljubljana()).toEqual([EXPECTED]);
  });

  it.each<[string, () => string | Error | undefined]>([
    ['is gone', () => undefined],
    ['has stopped at an old reading', () => LJUBLJANA.replaceAll(' 1:10 UTC', ' 0:10 UTC')]
  ])('a station that ARSO has closed, whose file %s, is asked for once an hour and not on each call', async (_name, body) => {
    const service = new ArsoObservationsService();
    bodies[LIST_URL] = swap(WHOLE, 'LJUBL-ANA_BEZIGRAD_', 'LJUBL-ANA_NEW_');
    bodies[BEZIGRAD_URL] = body() as string;
    bodies[VIC_URL] = load('vic').replaceAll(' 0:20 UTC', ' 1:10 UTC');
    const asks = async (minutes: number): Promise<number> => {
      vi.setSystemTime(NOW + minutes * MINUTE);
      await ljubljana(undefined, undefined, service).catch(() => undefined);
      return urls().filter((url) => url === BEZIGRAD_URL).length;
    };
    expect(await asks(0)).toBe(1);
    expect(await ljubljana(undefined, undefined, service)).toMatchObject([{ stationId: 'LJUBL-ANA_VIC_' }]);
    expect(await asks(11)).toBe(1);
    expect(await asks(59)).toBe(1);
    expect(await asks(61)).toBe(2);
  });

  it('a station set aside is used again as soon as the list has it', async () => {
    const service = new ArsoObservationsService();
    bodies[LIST_URL] = PART;
    bodies[BEZIGRAD_URL] = new Error('x');
    await ljubljana(undefined, undefined, service).catch(() => undefined);
    bodies[LIST_URL] = WHOLE;
    bodies[BEZIGRAD_URL] = LJUBLJANA;
    expect(await ljubljana(undefined, undefined, service)).toEqual([EXPECTED]);
  });

  it('a committed station that has moved gives no reading, and the second one answers', async () => {
    bodies[LIST_URL] = PART;
    bodies[BEZIGRAD_URL] = swap(LJUBLJANA, '<domain_lat>46.0655<', '<domain_lat>46.1655<');
    bodies[VIC_URL] = load('vic').replaceAll(' 0:20 UTC', ' 1:10 UTC');
    expect(await ljubljana()).toMatchObject([{ stationId: 'LJUBL-ANA_VIC_' }]);
  });

  it('the committed list is whole, sorted, with numbers that can be asked for and no number twice', () => {
    const ids = ARSO_STATIONS.map(({ stationId }) => stationId);
    expect(ids.length).toBeGreaterThanOrEqual(100);
    expect([...new Set(ids)].sort()).toEqual(ids);
    expect(ids.every(isArsoStationId)).toBe(true);
    for (const { latitude, longitude, elevationM } of ARSO_STATIONS) {
      expect(latitude > 45.3 && latitude < 47 && longitude > 13.2 && longitude < 16.8 && (elevationM ?? -9) >= -5).toBe(true);
    }
  });

  it('asks for no file without an elevation, or while it is not there', async () => {
    expect(await near(46.05, 14.51)).toEqual([]);
    expect(await ljubljana(Promise.resolve(undefined))).toEqual([]);
    void ljubljana(new Promise(() => undefined));
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
    expect(urls()).toEqual([LIST_URL, LIST_URL, LIST_URL]);
  });

  it('asks for nothing more once the section is over', async () => {
    expect(await ljubljana(undefined, () => true)).toEqual([]);
    expect(urls()).toEqual([LIST_URL]);
    mockGet.mockClear();
    bodies[BEZIGRAD_URL] = new Error('x');
    let asked = 0;
    expect(await ljubljana(undefined, () => asked++ > 0)).toEqual([]);
    expect(urls()).toEqual([LIST_URL, BEZIGRAD_URL]);
  });

  it('a number that is not one never reaches a URL', async () => {
    await expect(new ArsoObservationsService().getValues({ ...BEZIGRAD, stationId: '../X_' })).rejects.toThrow(
      'Slovenian station number is not usable'
    );
    expect(mockGet).not.toHaveBeenCalled();
  });
});
