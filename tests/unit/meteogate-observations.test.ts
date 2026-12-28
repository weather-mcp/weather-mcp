/**
 * The station values of KNMI (Netherlands) and MET Norway through the MeteoGate hub: the lists, the terrain heights,
 * the answer for one station, the choice and the reads.
 *
 * Fixtures recorded 2026-12-28 UTC. The Dutch list is whole, with the German and Belgian stations near the border
 * from a list for all of Europe; the Norwegian one is cut to 520 stations, all near the places used here, and 20
 * foreign ones. `schiphol` and `blindern` are the answers for one station as this server asks for them;
 * the two `-all` files hold every series the hub had, the temperature above the grass among them. The heights are
 * those the elevation service gave for these places.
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

import { MeteoGateObservationsService } from '../../src/services/meteoGateObservations.js';
import type { StationInfo, StationReading } from '../../src/types/measuredStation.js';
import { calculateDistance } from '../../src/utils/distance.js';
import { logger } from '../../src/utils/logger.js';
import {
  HUB_NETHERLANDS,
  HUB_NORWAY,
  hubHeightsParser,
  hubListParser,
  hubReading,
  hubShortlist,
  hubStationParser,
  isHubStationId,
  type HubValues
} from '../../src/utils/meteoGateObservations.js';
import { describeGarnishRead } from '../helpers/garnishReadContract.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const at = (time: string): number => Date.parse(`2026-12-28T${time}:00Z`);
const NOW = at('19:01');

type Node = Record<string, unknown>;
interface Feature { id: unknown; geometry: unknown; properties: Node }
interface List { type: unknown; features: Feature[] }
interface Range { values: unknown[] }
interface Coverage extends Node {
  domain: { axes: { x: Range; y: Range; t: Range } };
  ranges: Record<string, Range>;
}
interface Collection { type: unknown; coverages: Coverage[] }
const text = (name: string): string =>
  readFileSync(new URL(`../fixtures/meteogate-observations/${name}.json`, import.meta.url), 'utf8');
const list = (name: 'netherlands' | 'norway'): List => JSON.parse(text(name)) as List;
const all = (name: 'schiphol-all' | 'blindern-all' | 'blindern'): Collection => JSON.parse(text(name)) as Collection;
const single = (): Coverage => JSON.parse(text('schiphol')) as Coverage;

const DUTCH = hubListParser(HUB_NETHERLANDS)(list('netherlands'));
const NORWEGIAN = hubListParser(HUB_NORWAY)(list('norway'));
const SCHIPHOL = DUTCH.find((s) => s.stationId === '0-20000-0-06240') as StationInfo;
const BLINDERN = NORWEGIAN.find((s) => s.stationId === '0-20000-0-01492') as StationInfo;

const T = 'air_temperature:2.0:point:PT0S';
const RH = 'relative_humidity:2.0:point:PT0S';
const RR = 'precipitation_amount:0.0:sum:PT10M';
const T_NL = 'air_temperature:2.0:point:PT1M';

/** A coverage with the place of Blindern. */
const coverage = (times: string[], ranges: Record<string, unknown[]>, change: Node = {}): Coverage => ({
  type: 'Coverage',
  domain: { axes: { x: { values: [10.72] }, y: { values: [59.9423] }, t: { values: times.map((t) => `2026-12-28T${t}:00Z`) } } },
  ranges: Object.fromEntries(Object.entries(ranges).map(([name, values]) => [name, { values }])),
  'metocean:wigosId': '0-20000-0-01492',
  ...change
});
const norway = (...coverages: unknown[]): HubValues | null =>
  hubStationParser(HUB_NORWAY, BLINDERN)({ type: 'CoverageCollection', coverages });

describe('hubListParser', () => {
  it('reads the 40 Dutch stations and leaves the German and Belgian ones out', () => {
    expect(list('netherlands').features).toHaveLength(55);
    expect(DUTCH).toHaveLength(40);
    expect(SCHIPHOL).toEqual({ stationId: '0-20000-0-06240', name: 'Schiphol Airport', latitude: 52.3172, longitude: 4.7897 });
  });

  it('reads the Norwegian stations of both kinds of number, Svalbard among them, and no Swedish one', () => {
    expect(list('norway').features).toHaveLength(540);
    expect(NORWEGIAN).toHaveLength(520);
    const names = NORWEGIAN.map((s) => s.name);
    for (const name of ['OSLO - BLINDERN', 'E18 HJORTNES', 'SVALBARD LUFTHAVN']) expect(names).toContain(name);
    expect(NORWEGIAN.every((s) => /^0-(20000-0-01|578-0-)/.test(s.stationId))).toBe(true);
  });

  it('a foreign or ownerless number is left out even with the right temperature name', () => {
    const body = list('netherlands');
    for (const f of body.features) f.properties['parameter-name'] = [T_NL];
    expect(hubListParser(HUB_NETHERLANDS)(body)).toHaveLength(40);
  });

  it('a station that has another temperature only is left out', () => {
    const body = list('netherlands');
    body.features[0].properties['parameter-name'] = [T];
    body.features[1].properties['parameter-name'] = ['air_temperature:1.5:point:PT1M'];
    delete body.features[2].properties['parameter-name'];
    expect(hubListParser(HUB_NETHERLANDS)(body)).toHaveLength(37);
  });

  it('knows a number of each country by its whole text (G5)', () => {
    for (const id of ['0-20000-0-06240', '0-20000-0-06392', '0-528-0-06213']) expect(isHubStationId(HUB_NETHERLANDS, id)).toBe(true);
    for (const id of ['0-20000-0-01492', '0-578-0-18690', '0-578-0-1']) expect(isHubStationId(HUB_NORWAY, id)).toBe(true);
    for (const id of ['0-20000-0-06410', '0-20000-0-10400', '0-20000-0-062400', '../0-20000-0-06240', '0-20000-0-06240/x', '0-20000-0-06240\n', 6240, null]) {
      expect(isHubStationId(HUB_NETHERLANDS, id)).toBe(false);
    }
    for (const id of ['0-20000-0-02464', '0-578-0-1234567', '0-752-0-1', '0-578-0-']) expect(isHubStationId(HUB_NORWAY, id)).toBe(false);
  });

  it('leaves out a bad entry, and a number with two places', () => {
    const changed = (change: (f: Feature) => unknown): number => {
      const body = list('netherlands');
      body.features[0] = change(body.features[0]) as Feature;
      return hubListParser(HUB_NETHERLANDS)(body).length;
    };
    expect(changed((f) => f)).toBe(40);
    expect(changed(() => null)).toBe(39);
    expect(changed((f) => ({ ...f, id: 7 }))).toBe(39);
    expect(changed((f) => ({ ...f, properties: { ...f.properties, name: '' } }))).toBe(39);
    for (const coordinates of [undefined, [], ['4.7', 52], [200, 52]]) {
      expect(changed((f) => ({ ...f, geometry: { coordinates } }))).toBe(39);
    }
    const twice = list('netherlands');
    twice.features.push({ ...twice.features[0], geometry: { coordinates: [5, 52] } });
    expect(hubListParser(HUB_NETHERLANDS)(twice)).toHaveLength(39);
  });

  it('holds the least size, by usable stations, and the largest', () => {
    const cut = (name: 'netherlands' | 'norway', count: number): List => {
      const body = list(name);
      const country = name === 'norway' ? HUB_NORWAY : HUB_NETHERLANDS;
      return { ...body, features: body.features.filter((f) => isHubStationId(country, f.id)).slice(0, count) };
    };
    expect(hubListParser(HUB_NORWAY)(cut('norway', 500))).toHaveLength(500);
    expect(() => hubListParser(HUB_NORWAY)(cut('norway', 499))).toThrow(/^Norwegian station list returned an unusable response$/);
    expect(() => hubListParser(HUB_NORWAY)(cut('norway', 100))).toThrow('unusable');
    expect(hubListParser(HUB_NETHERLANDS)(cut('netherlands', 20))).toHaveLength(20);
    expect(() => hubListParser(HUB_NETHERLANDS)(cut('netherlands', 19))).toThrow(/^Dutch station list returned an unusable response$/);
    const many = (count: number): List => {
      const body = list('netherlands');
      return { ...body, features: [...body.features, ...Array.from({ length: count - 55 }, () => ({}) as Feature)] };
    };
    expect(hubListParser(HUB_NETHERLANDS)(many(5_000))).toHaveLength(40);
    expect(() => hubListParser(HUB_NETHERLANDS)(many(5_001))).toThrow('unusable');
  });

  it.each([['nothing', ''], ['a list', []], ['another type', { ...list('netherlands'), type: 'Feature' }], ['no features', { type: 'FeatureCollection' }]])(
    'refuses %s',
    (_name, body) => {
      expect(() => hubListParser(HUB_NETHERLANDS)(body)).toThrow('Dutch station list returned an unusable response');
    }
  );
});

/** What an answer can say of itself when it is only a part; `count` is the number of entries it holds. */
const PARTS: Array<[string, (count: number) => Node]> = [
  ['a next page', () => ({ links: [{ rel: 'self' }, { rel: 'next', href: 'https://example.invalid/next' }] })],
  ['a next page with counts that agree', (count) => ({ numberMatched: count, numberReturned: count, links: [{ rel: 'next' }] })],
  ['more matched than came', (count) => ({ numberMatched: count + 1, numberReturned: count })],
  ['more returned than came', (count) => ({ numberReturned: count + 1 })],
  ['fewer matched than came', (count) => ({ numberMatched: count - 1 })]
];
/** What a whole answer can say of itself. */
const WHOLE: Array<[string, (count: number) => Node]> = [
  ['nothing', () => ({})],
  ['counts that agree and no next page', (count) => ({ numberMatched: count, numberReturned: count, links: [{ rel: 'self' }, null] })],
  ['counts that are not known', () => ({ numberMatched: null, numberReturned: 'unknown', links: null })]
];

describe('an answer that says it is only a part', () => {
  const dutchList = (extra: (count: number) => Node): unknown => ({ ...list('netherlands'), ...extra(55) });
  const blindern = (extra: (count: number) => Node): unknown => {
    const body = all('blindern');
    return { ...body, ...extra(body.coverages.length) };
  };
  it.each(PARTS)('is refused: %s', (_name, extra) => {
    expect(() => hubListParser(HUB_NETHERLANDS)(dutchList(extra))).toThrow(/^Dutch station list returned an unusable response$/);
    expect(() => hubStationParser(HUB_NORWAY, BLINDERN)(blindern(extra))).toThrow(/^Norwegian station readings returned an unusable response$/);
  });
  it.each(WHOLE)('is read when it says %s', (_name, extra) => {
    expect(hubListParser(HUB_NETHERLANDS)(dutchList(extra))).toHaveLength(40);
    expect(hubStationParser(HUB_NORWAY, BLINDERN)(blindern(extra))).toEqual(hubStationParser(HUB_NORWAY, BLINDERN)(all('blindern')));
  });
});

describe('hubStationParser', () => {
  it('reads Schiphol by hand: 18:50Z, 8.6 °C and 76 %, not the 7.7 °C above the grass, and nothing else', () => {
    const body = all('schiphol-all');
    const newest = body.coverages[0].ranges[T].values.at(-1);
    expect(newest).toBe(7.7);
    expect(hubStationParser(HUB_NETHERLANDS, SCHIPHOL)(body)).toEqual({ observedAtMs: at('18:50'), temperatureC: 8.6, humidityPct: 76 });
  });

  it('reads the answer to its own request, which is one coverage and no collection', () => {
    expect(single().type).toBe('Coverage');
    expect(hubStationParser(HUB_NETHERLANDS, SCHIPHOL)(single())).toEqual({ observedAtMs: at('19:40'), temperatureC: 8.2, humidityPct: 77 });
  });

  it('reads Blindern from five coverages: 19:00Z, 1.5 °C, 89 %, 0 mm in 10 minutes, and no wind', () => {
    expect(all('blindern-all').coverages).toHaveLength(5);
    expect(hubStationParser(HUB_NORWAY, BLINDERN)(all('blindern-all'))).toEqual({
      observedAtMs: at('19:00'),
      temperatureC: 1.5,
      humidityPct: 89,
      precipitation: { mm: 0, periodMinutes: 10, endMs: at('19:00') }
    });
  });

  it('gives no amount when the newest temperature is of another minute, as in the answer of 19:49Z', () => {
    expect(hubStationParser(HUB_NORWAY, BLINDERN)(all('blindern'))).toEqual({ observedAtMs: at('19:48'), temperatureC: 3.1, humidityPct: 71 });
  });

  it('the order of the coverages and of the times changes nothing', () => {
    const body = all('blindern-all');
    const expected = hubStationParser(HUB_NORWAY, BLINDERN)(body);
    body.coverages.reverse();
    for (const c of body.coverages) {
      c.domain.axes.t.values.reverse();
      for (const range of Object.values(c.ranges)) range.values.reverse();
    }
    expect(hubStationParser(HUB_NORWAY, BLINDERN)(body)).toEqual(expected);
  });

  it('takes the newest temperature of all coverages, and only values of its own time', () => {
    expect(norway(coverage(['18:40'], { [T]: [1] }), coverage(['18:50', '19:00'], { [T]: [2, null], [RH]: [null, 80], [RR]: [null, 3] }))).toEqual({
      observedAtMs: at('18:50'),
      temperatureC: 2
    });
  });

  it('a missing amount of -32766 or -32767 is none, and never printed', () => {
    for (const missing of [-32766, -32767, -0.1, null, '0', 151]) {
      expect(norway(coverage(['19:00'], { [T]: [1], [RR]: [missing] }))).toEqual({ observedAtMs: at('19:00'), temperatureC: 1 });
    }
    expect(norway(coverage(['18:50', '19:00'], { [T]: [1, -32767] }))).toEqual({ observedAtMs: at('18:50'), temperatureC: 1 });
  });

  it('two different values of one name and time are none, and the same one twice is one', () => {
    const one = coverage(['18:50', '19:00'], { [T]: [1, 2], [RH]: [70, 80] });
    expect(norway(one, coverage(['19:00'], { [T]: [2], [RH]: [80] }))).toEqual({ observedAtMs: at('19:00'), temperatureC: 2, humidityPct: 80 });
    expect(norway(one, coverage(['19:00'], { [RH]: [81] }))).toEqual({ observedAtMs: at('19:00'), temperatureC: 2 });
    expect(norway(one, coverage(['19:00'], { [T]: [3] }))).toEqual({ observedAtMs: at('18:50'), temperatureC: 1, humidityPct: 70 });
    // A third one that agrees with the first settles nothing.
    expect(norway(one, coverage(['19:00'], { [T]: [3] }), one)?.observedAtMs).toBe(at('18:50'));
  });

  it('gives nothing without a temperature, and skips a time that cannot be read', () => {
    expect(norway(coverage(['19:00'], { [T]: [null], [RH]: [80] }))).toBeNull();
    expect(norway(coverage(['19:00'], { [RH]: [80] }))).toBeNull();
    const odd = coverage(['18:50', '19:00', '19:01', '19:02'], { [T]: [1, 2, 3, 4] });
    odd.domain.axes.t.values = ['2026-12-28T18:50:00Z', '2026-12-28T19:00:00', '2026-12-28T25:00:00Z', 5];
    expect(norway(odd)).toEqual({ observedAtMs: at('18:50'), temperatureC: 1 });
  });

  it('reads the times as UTC in every zone of the server', () => {
    const saved = process.env.TZ;
    try {
      for (const zone of ['America/Denver', 'Europe/Oslo', 'UTC']) {
        process.env.TZ = zone;
        expect(hubStationParser(HUB_NORWAY, BLINDERN)(all('blindern-all'))?.observedAtMs).toBe(at('19:00'));
      }
    } finally {
      if (saved === undefined) delete process.env.TZ;
      else process.env.TZ = saved;
    }
  });

  const good = (): Coverage => coverage(['18:50', '19:00'], { [T]: [1, 2] });
  const axes = (change: Node): Coverage => {
    const body = good();
    body.domain.axes = { ...body.domain.axes, ...change } as Coverage['domain']['axes'];
    return body;
  };
  it.each<[string, () => unknown]>([
    ['nothing', () => ''],
    ['the error text of the hub', () => ({ detail: 'Requested data not found.' })],
    ['another type', () => ({ type: 'Feature' })],
    ['a collection with nothing in it', () => ({ type: 'CoverageCollection', coverages: [] })],
    ['a coverage that is no object', () => ({ type: 'CoverageCollection', coverages: [good(), null] })],
    ['another station', () => ({ ...good(), 'metocean:wigosId': '0-20000-0-01490' })],
    ['a second coverage of another station', () => ({ type: 'CoverageCollection', coverages: [good(), { ...good(), 'metocean:wigosId': '0-20000-0-01490' }] })],
    ['no station number', () => ({ ...good(), 'metocean:wigosId': undefined })],
    ['a list of values shorter than its times', () => coverage(['18:50', '19:00'], { [T]: [1] })],
    ['a list of values longer than its times', () => coverage(['18:50'], { [T]: [1, 2] })],
    ['another quantity whose list is too short', () => coverage(['18:50', '19:00'], { [T]: [1, 2], other: [1] })],
    ['values that are no list', () => ({ ...good(), ranges: { [T]: { values: 2 } } })],
    ['no ranges', () => ({ ...good(), ranges: undefined })],
    ['no times', () => axes({ t: undefined })],
    ['no place', () => axes({ x: undefined })],
    ['two places', () => axes({ y: { values: [59.9423, 59.9423] } })],
    ['a place that is over 1 km from the listed one', () => axes({ y: { values: [59.9423 + 1.05 / 111.195] } })]
  ])('refuses %s', (_name, body) => {
    expect(hubStationParser(HUB_NORWAY, BLINDERN)(good())?.temperatureC).toBe(2);
    expect(() => hubStationParser(HUB_NORWAY, BLINDERN)(body())).toThrow(/^Norwegian station readings returned an unusable response$/);
  });
});

describe('hubReading', () => {
  const seen = (country: typeof HUB_NORWAY, ageMs: number): boolean =>
    hubReading(country, BLINDERN, { observedAtMs: NOW, temperatureC: 1 }, NOW + ageMs) !== undefined;

  it('holds Norway to 90 minutes, because many stations report once an hour, and the Netherlands to 60', () => {
    expect(seen(HUB_NORWAY, 61 * MINUTE)).toBe(true);
    expect(seen(HUB_NORWAY, 90 * MINUTE)).toBe(true);
    expect(seen(HUB_NORWAY, 90 * MINUTE + 1)).toBe(false);
    expect(seen(HUB_NETHERLANDS, 60 * MINUTE)).toBe(true);
    expect(seen(HUB_NETHERLANDS, 60 * MINUTE + 1)).toBe(false);
    expect(seen(HUB_NORWAY, -5 * MINUTE)).toBe(true);
    expect(seen(HUB_NORWAY, -5 * MINUTE - 1)).toBe(false);
    expect(hubReading(HUB_NORWAY, BLINDERN, null, NOW)).toBeUndefined();
  });
});

describe('hubShortlist', () => {
  it('has the ten nearest at most, the nearest first', () => {
    const near = hubShortlist(NORWEGIAN, 59.91, 10.75);
    expect(near).toHaveLength(10);
    expect(near.slice(0, 4).map((s) => s.name)).toEqual(['E18 HJORTNES', 'OSLO - HOVIN', 'OSLO - BYGDØY II', 'OSLO - BLINDERN']);
  });

  it('holds 25 km on both sides (G269), and breaks a tie by number', () => {
    const place = (km: number, stationId = 'a'): StationInfo => ({ stationId, name: 'x', latitude: 60 + km / 111.195, longitude: 10 });
    expect(calculateDistance(60, 10, place(24.95).latitude, 10)).toBeLessThan(25);
    expect(hubShortlist([place(24.95)], 60, 10)).toHaveLength(1);
    expect(hubShortlist([place(25.05)], 60, 10)).toEqual([]);
    expect(hubShortlist([place(1, 'b'), place(1, 'a')], 60, 10).map((s) => s.stationId)).toEqual(['a', 'b']);
  });

  it('holds 25 km to the east and the west too (G269)', () => {
    // On one latitude: 0.449 of a degree at 60° N is 24.963 km, and 0.451 is 25.074 km.
    const eastOf = (longitude: number): StationInfo[] =>
      hubShortlist([{ stationId: 'a', name: 'x', latitude: 60, longitude }], 60, 10);
    for (const longitude of [10.449, 9.551]) expect(eastOf(longitude)).toHaveLength(1);
    for (const longitude of [10.451, 9.549]) expect(eastOf(longitude)).toEqual([]);
  });
});

describe('hubHeightsParser', () => {
  const three = NORWEGIAN.slice(0, 3);
  const parse = hubHeightsParser(HUB_NORWAY, three);

  it('ties each height to its station, before one that cannot be true is left out', () => {
    expect(parse({ elevation: [null, -3, 0] })).toEqual([
      { stationId: three[1].stationId, elevationM: -3 },
      { stationId: three[2].stationId, elevationM: 0 }
    ]);
    expect(parse({ elevation: [9_000, '5', Number.NaN] })).toEqual([]);
  });

  it.each([['nothing', ''], ['no list', { elevation: 5 }], ['a short list', { elevation: [1, 2] }], ['a long list', { elevation: [1, 2, 3, 4] }]])(
    'refuses %s',
    (_name, body) => {
      expect(() => parse(body)).toThrow(/^Norwegian station heights returned an unusable response$/);
    }
  );
});

const HUB = 'https://api.meteogate.eu/eu-eumetnet-surface-observations/collections/observations/locations';
const ELEVATION = 'https://api.open-meteo.com/v1/elevation';
const HOSTS = ['meteogate', 'open-meteo', 'elevation?'];

describeGarnishRead(mockGet, mockCreate, {
  operation: 'getStations',
  service: 'KNMI',
  label: 'Dutch station list',
  contact: 'the Dutch station readings service',
  make: () => new MeteoGateObservationsService(HUB_NETHERLANDS),
  call: (service) => service.getStations(),
  body: () => list('netherlands'),
  client: 0,
  maxBytes: 6_291_456,
  accept: 'application/json',
  unusable: [['a page', () => '<html></html>'], ['the list of the other country', () => list('norway')]],
  secrets: [...HOSTS, 'Schiphol', '06240', '52.3', 'air_temperature']
});

describeGarnishRead(mockGet, mockCreate, {
  operation: 'getHeights',
  service: 'MetNoStations',
  label: 'Norwegian station heights',
  contact: 'the Norwegian station readings service',
  make: () => new MeteoGateObservationsService(HUB_NORWAY),
  call: (service) => service.getHeights([BLINDERN]),
  body: () => ({ elevation: [90] }),
  client: 1,
  maxBytes: 16_384,
  accept: 'application/json',
  unusable: [['a page', () => '<html></html>'], ['heights of two places', () => ({ elevation: [90, 91] })]],
  secrets: [...HOSTS, 'BLINDERN', '01492', '59.9', '10.72']
});

describeGarnishRead(mockGet, mockCreate, {
  operation: 'getValues',
  service: 'MetNoStations',
  label: 'Norwegian station readings',
  contact: 'the Norwegian station readings service',
  make: () => new MeteoGateObservationsService(HUB_NORWAY),
  call: (service) => service.getValues(BLINDERN),
  body: () => all('blindern-all'),
  client: 2,
  maxBytes: 524_288,
  accept: 'application/json',
  unusable: [['a page', () => '<html></html>'], ['another station', () => single()]],
  secrets: [...HOSTS, 'BLINDERN', '01492', '59.9', '10.72', 'air_temperature']
});

describe('MeteoGateObservationsService', () => {
  /** Terrain heights by latitude, as the elevation service gave them; every other place is at 10 m. */
  let ground: Record<string, number>;
  let bodies: Record<string, unknown>;
  const urls = (): string[] => mockGet.mock.calls.map(([url]) => url as string);
  const stationUrls = (): string[] => urls().filter((url) => url.startsWith(`${HUB}/`)).map((url) => url.slice(HUB.length + 1));
  const paramsOf = (index: number): Record<string, string> => (mockGet.mock.calls[index][1] as { params: Record<string, string> }).params;

  const dutch = (): MeteoGateObservationsService => new MeteoGateObservationsService(HUB_NETHERLANDS);
  const norwegian = (): MeteoGateObservationsService => new MeteoGateObservationsService(HUB_NORWAY);
  const amsterdam = (elevation: Promise<unknown> = Promise.resolve(12), isOver?: () => boolean, service = dutch()): Promise<StationReading[]> =>
    service.getReadingsNear(52.37, 4.9, isOver, elevation);
  /** One coverage at the listed place of a station, with one temperature of 18:50Z or another time. */
  const answerOf = (stationId: string, temperature: unknown, time = '18:50'): unknown => {
    const { latitude, longitude } = NORWEGIAN.find((s) => s.stationId === stationId) as StationInfo;
    const body = coverage([time], { [T]: [temperature] }, { 'metocean:wigosId': stationId });
    body.domain.axes.x.values = [longitude];
    body.domain.axes.y.values = [latitude];
    return body;
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    mockGet.mockReset();
    ground = { '52.3172': -3 };
    bodies = { '0-20000-0-06240': all('schiphol-all'), '0-20000-0-01492': all('blindern-all') };
    mockGet.mockImplementation(async (url: string, config: { params: Record<string, string> }) => {
      if (url === HUB) return { status: 200, data: list(config.params.bbox.startsWith('4,') ? 'norway' : 'netherlands') };
      if (url === ELEVATION) return { status: 200, data: { elevation: config.params.latitude.split(',').map((lat) => ground[lat] ?? 10) } };
      const data = bodies[url.slice(HUB.length + 1)];
      if (data === undefined) throw Object.assign(new Error('x'), { response: { status: 404 } });
      if (data instanceof Error) throw data;
      return { status: 200, data };
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('Amsterdam takes Schiphol with three requests, none with its coordinate, and then from the cache', async () => {
    const service = dutch();
    const expected = [{ ...SCHIPHOL, elevationM: -3, elevationSource: 'terrain', observedAtMs: at('18:50'), temperatureC: 8.6, humidityPct: 76 }];
    expect(await amsterdam(undefined, undefined, service)).toEqual(expected);
    expect(mockGet.mock.calls).toEqual([
      [HUB, { params: { bbox: '3.3,50.7,7.3,53.7', 'parameter-name': 'air_temperature:2.0:point:PT1M', datetime: '2026-12-28T16:01:00Z/..' } }],
      [ELEVATION, { params: { latitude: '52.3172', longitude: '4.7897' } }],
      [`${HUB}/0-20000-0-06240`, {
        params: { 'parameter-name': 'air_temperature:2.0:point:PT1M,relative_humidity:2.0:point:PT1M', datetime: '2026-12-28T17:51:00Z/..' }
      }]
    ]);
    expect(await amsterdam(undefined, undefined, service)).toEqual(expected);
    expect(mockGet).toHaveBeenCalledTimes(3);
    vi.setSystemTime(NOW + 10 * MINUTE + 1);
    await amsterdam(undefined, undefined, service);
    expect(urls().slice(3)).toEqual([`${HUB}/0-20000-0-06240`]);
    vi.setSystemTime(NOW + 12 * HOUR + 1);
    await amsterdam(undefined, undefined, service);
    expect(urls().slice(4)).toEqual([HUB, ELEVATION, `${HUB}/0-20000-0-06240`]);
  });

  it('a list without Schiphol that names a next page is not kept: the next call has the station', async () => {
    const whole = list('netherlands');
    const features = whole.features.filter((f) => f.id !== '0-20000-0-06240');
    const links = [{ rel: 'next', href: 'https://example.invalid/next' }];
    const service = dutch();
    mockGet.mockImplementationOnce(async () => ({ status: 200, data: { ...whole, features, numberMatched: 55, numberReturned: 54, links } }));
    await expect(amsterdam(undefined, undefined, service)).rejects.toThrow('Dutch station list returned an unusable response');
    // The link is not followed.
    expect(urls()).toEqual([HUB]);
    expect(await amsterdam(undefined, undefined, service)).toMatchObject([{ stationId: '0-20000-0-06240', temperatureC: 8.6 }]);
    expect(urls()).toEqual([HUB, HUB, ELEVATION, `${HUB}/0-20000-0-06240`]);
  });

  it('Oslo asks for ten heights and one station with the exact queries, and has no wind', async () => {
    // The three nearer ones stand on ground that is too high here, so Blindern is the first choice.
    for (const near of hubShortlist(NORWEGIAN, 59.91, 10.75).slice(0, 3)) ground[String(near.latitude)] = 400;
    const [reading] = await norwegian().getReadingsNear(59.91, 10.75, undefined, Promise.resolve(26));
    expect(reading).toEqual({
      ...BLINDERN, elevationM: 10, elevationSource: 'terrain', observedAtMs: at('19:00'), temperatureC: 1.5, humidityPct: 89,
      precipitation: { mm: 0, periodMinutes: 10, endMs: at('19:00') }
    });
    expect(paramsOf(0)).toEqual({ bbox: '4,57.9,34,81', 'parameter-name': T, datetime: '2026-12-28T16:01:00Z/..' });
    expect(paramsOf(1).latitude.split(',')).toHaveLength(10);
    expect(paramsOf(2)).toEqual({ 'parameter-name': `${T},${RH},${RR}`, datetime: '2026-12-28T17:21:00Z/..' });
    expect(stationUrls()).toEqual(['0-20000-0-01492']);
    const sent = JSON.stringify(mockGet.mock.calls);
    expect(sent).not.toContain('59.91,');
    expect(sent).not.toContain('10.75');
  });

  describe('the heights belong to their stations, whatever the order (plan review codex-R1)', () => {
    // Recorded: the two stations stand on 7 m and on 245 m, and change places in the distance order of the two points.
    const LOW = '0-578-0-43895';
    const HIGH = '0-578-0-44230';
    const both = (service: MeteoGateObservationsService): Array<() => Promise<HubValues[] | StationReading[]>> =>
      [58.5414, 58.5444].map((latitude) => () => service.getReadingsNear(latitude, 5.876, undefined, Promise.resolve(10)));
    beforeEach(() => {
      ground['58.5505'] = 7;
      ground['58.64035'] = 245;
      // Every other station here has no usable height, so the choice is between the two.
      const listed = hubShortlist(NORWEGIAN, 58.5414, 5.876);
      const other = hubShortlist(NORWEGIAN, 58.5444, 5.876);
      expect(new Set(listed.map((s) => s.stationId))).toEqual(new Set(other.map((s) => s.stationId)));
      const place = (all_: StationInfo[], id: string): number => all_.findIndex((s) => s.stationId === id);
      expect(place(listed, LOW) < place(listed, HIGH)).not.toBe(place(other, LOW) < place(other, HIGH));
      for (const s of listed) if (s.stationId !== LOW && s.stationId !== HIGH) ground[String(s.latitude)] = 1_000;
      bodies[LOW] = answerOf(LOW, 4);
      bodies[HIGH] = answerOf(HIGH, 2);
    });
    const heightRequests = (): number => urls().filter((url) => url === ELEVATION).length;

    it('at the same time', async () => {
      const [first, second] = both(norwegian());
      for (const answer of await Promise.all([first(), second()])) {
        expect(answer).toMatchObject([{ stationId: LOW, elevationM: 7, temperatureC: 4 }]);
      }
      expect(heightRequests()).toBe(1);
    });

    it('from the cache', async () => {
      const [first, second] = both(norwegian());
      expect(await first()).toMatchObject([{ stationId: LOW, elevationM: 7 }]);
      expect(await second()).toMatchObject([{ stationId: LOW, elevationM: 7 }]);
      expect(heightRequests()).toBe(1);
    });
  });

  it('a listed place that moved is another entry of the heights and of the values (plan review codex-R3)', async () => {
    const service = norwegian();
    const moved = { ...BLINDERN, latitude: BLINDERN.latitude + 0.3 };
    await service.getHeights([BLINDERN]);
    await service.getHeights([moved]);
    expect(urls()).toEqual([ELEVATION, ELEVATION]);
    // At the same time, and then from the cache.
    const [first, second] = await Promise.allSettled([service.getValues(BLINDERN), service.getValues(moved)]);
    expect(first.status).toBe('fulfilled');
    expect(second).toMatchObject({ status: 'rejected', reason: { message: 'Norwegian station readings returned an unusable response' } });
    await expect(service.getValues(moved)).rejects.toThrow('unusable');
  });

  it('a nearer station outside 200 m of height does not use up one of the two tries', async () => {
    const near = hubShortlist(NORWEGIAN, 59.91, 10.75);
    for (const s of near) ground[String(s.latitude)] = 10;
    ground[String(near[0].latitude)] = 226.1;
    bodies[near[1].stationId] = answerOf(near[1].stationId, null);
    bodies[near[2].stationId] = answerOf(near[2].stationId, 3);
    expect(await norwegian().getReadingsNear(59.91, 10.75, undefined, Promise.resolve(26))).toMatchObject([{ stationId: near[2].stationId, temperatureC: 3 }]);
    expect(stationUrls()).toEqual([near[1].stationId, near[2].stationId]);
  });

  it.each<[string, () => unknown]>([
    ['has nothing in the time asked for, which is a 404', () => undefined],
    ['fails', () => new Error('x')],
    ['cannot be used', () => ({})],
    ['has no temperature', () => answerOf('0-578-0-18690', null)],
    ['is over 90 minutes old', () => answerOf('0-578-0-18690', 9, '17:30')]
  ])('a first station that %s brings in the second, and never a third', async (_name, body) => {
    const [first, second, third] = hubShortlist(NORWEGIAN, 59.91, 10.75);
    expect(first.stationId).toBe('0-578-0-18690');
    bodies[first.stationId] = body();
    bodies[second.stationId] = answerOf(second.stationId, 5);
    bodies[third.stationId] = answerOf(third.stationId, 6);
    const oslo = (): Promise<StationReading[]> => norwegian().getReadingsNear(59.91, 10.75, undefined, Promise.resolve(26));
    expect(await oslo()).toMatchObject([{ stationId: second.stationId, temperatureC: 5 }]);
    expect(stationUrls()).toEqual([first.stationId, second.stationId]);
    mockGet.mockClear();
    bodies[second.stationId] = answerOf(second.stationId, null);
    await oslo().catch(() => undefined);
    expect(stationUrls()).toEqual([first.stationId, second.stationId]);
  });

  it('a first temperature that does not fit brings in the second, stays before it, and is asked for once', async () => {
    const [first, second, third] = hubShortlist(NORWEGIAN, 59.91, 10.75);
    bodies[first.stationId] = answerOf(first.stationId, 29);
    bodies[second.stationId] = answerOf(second.stationId, 5);
    bodies[third.stationId] = answerOf(third.stationId, 6);
    const service = norwegian();
    const oslo = (fits?: (temperatureC: number) => boolean): Promise<StationReading[]> =>
      service.getReadingsNear(59.91, 10.75, undefined, Promise.resolve(26), fits);
    expect(await oslo((temperatureC) => temperatureC < 28)).toMatchObject([{ temperatureC: 29 }, { temperatureC: 5 }]);
    expect(stationUrls()).toEqual([first.stationId, second.stationId]);
    // The kept values belong to no caller: another main temperature takes the first station from the cache.
    expect(await oslo()).toMatchObject([{ temperatureC: 29 }]);
    expect(await oslo(() => false)).toMatchObject([{ temperatureC: 29 }, { temperatureC: 5 }]);
    expect(stationUrls()).toEqual([first.stationId, second.stationId]);
  });

  it('a first temperature that does not fit and a second station that fails: no error', async () => {
    const [first, second] = hubShortlist(NORWEGIAN, 59.91, 10.75);
    bodies[first.stationId] = answerOf(first.stationId, 29);
    bodies[second.stationId] = answerOf(second.stationId, null);
    const oslo = norwegian().getReadingsNear(59.91, 10.75, undefined, Promise.resolve(26), () => false);
    expect(await oslo).toMatchObject([{ temperatureC: 29 }]);
  });

  it('an hourly value of 61 minutes is shown in Norway, and one of 91 is not', async () => {
    const [first, second] = hubShortlist(NORWEGIAN, 59.91, 10.75);
    bodies[second.stationId] = answerOf(second.stationId, null);
    const oslo = (): Promise<StationReading[]> => norwegian().getReadingsNear(59.91, 10.75, undefined, Promise.resolve(26));
    bodies[first.stationId] = answerOf(first.stationId, 4, '18:00');
    expect(await oslo()).toMatchObject([{ temperatureC: 4 }]);
    bodies[first.stationId] = answerOf(first.stationId, 4, '17:30');
    expect(await oslo()).toEqual([]);
  });

  it('asks for no height and no station where none is within 25 km', async () => {
    expect(await dutch().getReadingsNear(51.2, 7.1, undefined, Promise.resolve(200))).toEqual([]);
    expect(urls()).toEqual([HUB]);
  });

  it('a summit with every station 200 m lower asks for no station', async () => {
    expect(await norwegian().getReadingsNear(59.91, 10.75, undefined, Promise.resolve(1_800))).toEqual([]);
    expect(urls()).toEqual([HUB, ELEVATION]);
  });

  it('gives no reading when the heights fail or are of another length', async () => {
    const answer = mockGet.getMockImplementation() as (url: string, config: unknown) => Promise<unknown>;
    let heights: () => unknown = () => ({ elevation: [1, 2] });
    mockGet.mockImplementation(async (url: string, config: unknown) => (url === ELEVATION ? { status: 200, data: heights() } : answer(url, config)));
    await expect(amsterdam()).rejects.toThrow('Dutch station heights returned an unusable response');
    heights = () => {
      throw Object.assign(new Error('x'), { response: { status: 429 } });
    };
    await expect(amsterdam()).rejects.toThrow('Dutch station heights rate limit exceeded');
    expect(stationUrls()).toEqual([]);
  });

  it('asks for no station without an elevation, or while it is not there', async () => {
    expect(await dutch().getReadingsNear(52.37, 4.9)).toEqual([]);
    expect(await amsterdam(Promise.resolve(undefined))).toEqual([]);
    void amsterdam(new Promise(() => undefined));
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
    expect(urls()).toEqual([HUB, ELEVATION, HUB, ELEVATION, HUB, ELEVATION]);
  });

  it('asks for nothing more once the section is over', async () => {
    expect(await amsterdam(undefined, () => true)).toEqual([]);
    expect(urls()).toEqual([HUB]);
    mockGet.mockClear();
    let asked = 0;
    expect(await amsterdam(undefined, () => asked++ > 0)).toEqual([]);
    expect(urls()).toEqual([HUB, ELEVATION]);
    mockGet.mockClear();
    const [first] = hubShortlist(NORWEGIAN, 59.91, 10.75);
    bodies[first.stationId] = new Error('x');
    asked = 0;
    expect(await norwegian().getReadingsNear(59.91, 10.75, () => asked++ > 1, Promise.resolve(26))).toEqual([]);
    expect(stationUrls()).toEqual([first.stationId]);
  });

  it('a number that is not one of the country never reaches a URL', async () => {
    for (const stationId of ['0-20000-0-06240', '../x']) {
      await expect(norwegian().getValues({ ...BLINDERN, stationId })).rejects.toThrow('Norwegian station number is not usable');
    }
    expect(mockGet).not.toHaveBeenCalled();
  });

  it('five 404s of a station do not rest the source', async () => {
    const service = norwegian();
    const [first] = hubShortlist(NORWEGIAN, 59.91, 10.75);
    for (let i = 0; i < 5; i++) await expect(service.getValues(first)).rejects.toThrow('Norwegian station readings returned status 404');
    expect(mockGet).toHaveBeenCalledTimes(5);
  });
});
