/**
 * The French gauge section (`src/handlers/frenchGaugeSection.ts`).
 *
 * Plain fakes stand in for `HubeauService` and `NominatimService`. The answers in `tests/fixtures/hubeau/` were
 * recorded shortly before NOW, so the clock is pinned to it (G67). Ordinary rows fake `Date` only; deadline
 * rows fake every timer, after the services are built (G133).
 */

import { readFileSync } from 'node:fs';
import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import axios from 'axios';

import { IMPERIAL_PREFERENCES, METRIC_PREFERENCES, type UnitPreferences } from '../../src/config/units.js';
import { buildFrenchGaugeSection, fetchFrenchGaugeSection, frenchGaugeSectionText } from '../../src/handlers/frenchGaugeSection.js';
import { HubeauService } from '../../src/services/hubeau.js';
import { parseHubeauReadings, parseHubeauStations, type HubeauReadings, type HubeauStation } from '../../src/utils/hubeauGauges.js';
import { markLogged } from '../../src/utils/loggedFailure.js';
import { logger } from '../../src/utils/logger.js';
import { nominatimWithMock, type ReverseCountry } from '../helpers/nominatimFakes.js';

const NOW = Date.parse('2026-12-27T02:10:00Z');
const MIN = 60_000;
const HOUR = 3_600_000;

type Point = readonly [latitude: number, longitude: number];
const PARIS: Point = [48.8566, 2.3522];
const GENEVA: Point = [46.2044, 6.1432];
const BASEL: Point = [47.5596, 7.5886];
const KEHL: Point = [48.57, 7.81];
const POINTE_A_PITRE: Point = [16.24, -61.53];
const SAINT_DENIS: Point = [-20.88, 55.45];

const capture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../fixtures/hubeau/${name}.json`, import.meta.url), 'utf8'));
const PARIS_STATIONS = parseHubeauStations(capture('stations-paris'));
const PARIS_READINGS = parseHubeauReadings(capture('readings-paris-radius'));
const NO_READINGS: HubeauReadings = new Map();

type Stations = () => Promise<HubeauStation[]>;
type Readings = () => Promise<HubeauReadings>;

function fakeGauges(stations: Stations = async () => PARIS_STATIONS, readings: Readings = async () => PARIS_READINGS) {
  const getStationsNear = vi.fn<(latitude: number, longitude: number) => Promise<HubeauStation[]>>(stations);
  const getLatestReadings =
    vi.fn<(latitude: number, longitude: number, codes: readonly string[]) => Promise<HubeauReadings>>(readings);
  return { service: { getStationsNear, getLatestReadings } as unknown as HubeauService, getStationsNear, getLatestReadings };
}

/** One station at the point, on a made-up river, read ten minutes ago. */
function gaugesAt([latitude, longitude]: Point) {
  const station: HubeauStation = { code: 'A000000001', name: 'Le Pont', river: 'La Rivière', latitude, longitude };
  const row = { observedAtMs: NOW - 10 * MIN, value: 1, quality: 16, method: 0 };
  return fakeGauges(async () => [station], async () => new Map([['A000000001', { H: row }]]));
}

function never<T>(): Promise<T> {
  return new Promise<T>(() => undefined);
}

let warn: MockInstance;
let info: MockInstance;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const EXPIRED = ['French river gauge section omitted: wait expired', { service: 'HubEau' }];

const PARIS_SECTION = `## Measured River Gauges (France)

### La Seine à Paris - Austerlitz [>2006] - Station débitmétrique
- **Distance:** 1.6 km (1.0 mi)
- **Water level:** 1.02 m on the station's own scale (observed 30 minutes ago)
- **Discharge:** 233 m³/s (observed 30 minutes ago)

### La Marne à Saint-Maurice - Barrage (aval) [VNF]
- **Distance:** 6.8 km (4.2 mi)
- **Water level:** 27.04 m on the station's own scale (observed 40 minutes ago)

### L'Yerres à Crosne - Yerres aval - DRIEAT
- **Distance:** 16.7 km (10.4 mi)
- **Water level:** 0.00 m on the station's own scale (observed 1.2 hours ago)

*Nearest station with a recent reading on each of the nearest rivers within 25 km (at most 3; \`detail: "full"\` shows up to 6). At most the 40 nearest stations are read. These are measured readings, separate from the modeled answer above, which may be for a different river. Each level is counted from that station's own zero. At some stations, mostly at locks and dams, that zero is sea level. A level is not the water depth, it can be below zero, and levels at two stations cannot be compared. Near the coast a level can move with the tide. Discharge is mostly calculated from the level. No flood level is given here, so a reading is not a flood warning or an all-clear.*

*Source: Hub'Eau, Hydrométrie (hubeau.eaufrance.fr): PHyC, Service central Vigicrues and the station operators, Licence Ouverte. Raw data, not validated.*`;

describe('buildFrenchGaugeSection', () => {
  const build = (
    gauges: { service: HubeauService },
    point: Point,
    country?: string,
    lookup?: ReturnType<typeof nominatimWithMock>,
    prefs: UnitPreferences = METRIC_PREFERENCES,
    detail = 'standard'
  ): Promise<string> =>
    buildFrenchGaugeSection(gauges.service, lookup?.service, point[0], point[1], country, prefs, detail);
  const lookupGiving = (impl: ReverseCountry) => nominatimWithMock(impl);

  it('the whole Paris section, metric, then imperial', async () => {
    const gauges = fakeGauges();
    expect(await build(gauges, PARIS, 'fr')).toBe(PARIS_SECTION);
    expect(gauges.getStationsNear.mock.calls).toEqual([[...PARIS]]);
    const [lat, lon, codes] = gauges.getLatestReadings.mock.calls[0]!;
    expect([lat, lon]).toEqual([...PARIS]);
    expect(codes).toHaveLength(40);
    expect(codes.slice(0, 2)).toEqual(['F700000102', 'F700000103']);

    const imperial = PARIS_SECTION
      .replace('1.02 m on', '3.36 ft on')
      .replace('233 m³/s', '233 m³/s (8,228 ft³/s)')
      .replace('27.04 m on', '88.72 ft on')
      .replace('0.00 m on', '0.00 ft on');
    expect(await build(fakeGauges(), PARIS, 'fr', undefined, IMPERIAL_PREFERENCES)).toBe(imperial);
    expect(warn).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
  });

  it('at full: the higher limit in the footer', async () => {
    const text = await build(fakeGauges(), PARIS, 'fr', undefined, METRIC_PREFERENCES, 'full');
    expect(text).toContain('within 25 km (at most 6).');
    expect(text.match(/^### /gm)!.length).toBeGreaterThan(3);
  });

  it.each<[string, Point, string]>([
    ['Paris, FR in capitals', PARIS, 'FR'],
    ['Guadeloupe, gp', POINTE_A_PITRE, 'gp'],
    ['Réunion, re', SAINT_DENIS, 're'],
    ['Réunion, fr', SAINT_DENIS, 'fr']
  ])('%s: a section with no lookup', async (_name, point, country) => {
    const lookup = lookupGiving(async () => 'de');
    expect(await build(gaugesAt(point), point, country, lookup)).toContain('### Le Pont\n');
    expect(lookup.reverseCountry).not.toHaveBeenCalled();
  });

  it.each<[string, unknown]>([['no code', undefined], ['an empty code', ''], ['a code that is no text', 5]])(
    '%s in a saved place: one lookup, then the section',
    async (_name, country) => {
      const lookup = lookupGiving(async () => 'fr');
      expect(await build(fakeGauges(), PARIS, country as string | undefined, lookup)).toBe(PARIS_SECTION);
      expect(lookup.reverseCountry.mock.calls).toEqual([[...PARIS]]);
    }
  );

  it.each<[string, Point, string]>([
    ['Geneva, ch', GENEVA, 'ch'],
    ['Kehl, DE', KEHL, 'DE'],
    ['Brussels, be', [50.85, 4.35], 'be'],
    // A saved code and a far coordinate: the box decides first (G99).
    ['Frankfurt, fr', [50.11, 8.68], 'fr'],
    ['Saint-Martin, fr', [18.07, -63.08], 'fr']
  ])('%s: no timer, no lookup, no request, no log', async (_name, point, country) => {
    const gauges = gaugesAt(point);
    const lookup = lookupGiving(async () => 'fr');
    const timer = vi.spyOn(globalThis, 'setTimeout');
    expect(await build(gauges, point, country, lookup)).toBe('');
    expect(timer).not.toHaveBeenCalled();
    expect(lookup.reverseCountry).not.toHaveBeenCalled();
    expect(gauges.getStationsNear).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
  });

  it.each<[string, Point, string | null]>([
    ['Geneva', GENEVA, 'ch'],
    ['Basel', BASEL, 'ch'],
    ['Kehl', KEHL, 'de'],
    ['the sea', [43, 5], null]
  ])('%s as raw coordinates: one lookup and no request', async (_name, point, answer) => {
    const gauges = gaugesAt(point);
    const lookup = lookupGiving(async () => answer);
    expect(await build(gauges, point, undefined, lookup)).toBe('');
    expect(lookup.reverseCountry).toHaveBeenCalledTimes(1);
    expect(gauges.getStationsNear).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it('a failed lookup, or no lookup service, is not France', async () => {
    const gauges = fakeGauges();
    const lookup = lookupGiving(async () => {
      throw new Error('down');
    });
    expect(await build(gauges, PARIS, undefined, lookup)).toBe('');
    // The resolver's own line, and none of this section (G244).
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toContain('Reverse country lookup failed');
    expect(await build(gauges, PARIS)).toBe('');
    expect(gauges.getStationsNear).not.toHaveBeenCalled();
  });

  it.each<[string, Stations, Readings, number]>([
    ['no station', async () => [], async () => PARIS_READINGS, 0],
    ['no reading', async () => PARIS_STATIONS, async () => NO_READINGS, 1]
  ])('%s: silent', async (_name, stations, readings, asked) => {
    const gauges = fakeGauges(stations, readings);
    expect(await build(gauges, PARIS, 'fr')).toBe('');
    expect(gauges.getLatestReadings).toHaveBeenCalledTimes(asked);
    expect(warn).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
  });

  it('every reading over 6 hours old: silent', async () => {
    vi.setSystemTime(NOW + 6 * HOUR);
    expect(await build(fakeGauges(), PARIS, 'fr')).toBe('');
    expect(warn).not.toHaveBeenCalled();
  });

  describe.each<[string, (fail: () => Promise<never>) => { service: HubeauService }]>([
    ['station', fail => fakeGauges(fail)],
    ['reading', fail => fakeGauges(undefined, fail)]
  ])('a failed %s request', (_name, gaugesWith) => {
    it('one warn with class and code only, when nobody logged it', async () => {
      const fail = async (): Promise<never> => {
        throw Object.assign(new Error('F700000103 at 48.86, 2.35'), { code: 'EBOOM' });
      };
      expect(await build(gaugesWith(fail), PARIS, 'fr')).toBe('');
      expect(warn.mock.calls).toEqual([
        ['French river gauge section omitted', { service: 'HubEau', reason: 'section', errorClass: 'Error', code: 'EBOOM' }]
      ]);
      expect(info).not.toHaveBeenCalled();
    });

    it('no second warn, when the service logged it', async () => {
      const fail = async (): Promise<never> => {
        const error = new Error('logged');
        markLogged(error);
        throw error;
      };
      expect(await build(gaugesWith(fail), PARIS, 'fr')).toBe('');
      expect(warn).not.toHaveBeenCalled();
    });
  });

  it('the text never throws: a fault in it is one warn and no section', () => {
    const broken = { stations: null, readings: PARIS_READINGS } as never;
    expect(frenchGaugeSectionText(broken, ...PARIS, METRIC_PREFERENCES, 'standard', NOW)).toBe('');
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('the wait of the French section', () => {
  it.each(['country', 'stations', 'readings'])('parked at the %s: no section at 8,000 ms, not before', async parked => {
    const gauges = fakeGauges(
      parked === 'stations' ? () => never() : undefined,
      parked === 'readings' ? () => never() : undefined
    );
    const lookup = nominatimWithMock(parked === 'country' ? () => never() : async () => 'fr');
    vi.useFakeTimers({ now: NOW });
    let answer: unknown = 'pending';
    void fetchFrenchGaugeSection(gauges.service, lookup.service, ...PARIS, undefined).then(parts => { answer = parts; });
    await vi.advanceTimersByTimeAsync(7_999);
    expect(answer).toBe('pending');
    await vi.advanceTimersByTimeAsync(1);
    expect(answer).toBeNull();
    expect(info.mock.calls).toEqual([EXPIRED]);
    expect(vi.getTimerCount()).toBe(0);
  });

  // No timer fires here: each fake moves the clock, as synchronous work does (G293).
  it.each<[string, number, number]>([
    ['country', 0, 0],
    ['stations', 1, 0],
    ['readings', 1, 1]
  ])('time runs out in the %s step: no later request, no section', async (step, stationCalls, readingCalls) => {
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const slow = <T>(name: string, value: T) => async (): Promise<T> => {
      if (name === step) now += 8_000;
      return value;
    };
    const gauges = fakeGauges(slow('stations', PARIS_STATIONS), slow('readings', PARIS_READINGS));
    const lookup = nominatimWithMock(slow('country', 'fr'));
    expect(await fetchFrenchGaugeSection(gauges.service, lookup.service, ...PARIS, undefined)).toBeNull();
    expect(gauges.getStationsNear).toHaveBeenCalledTimes(stationCalls);
    expect(gauges.getLatestReadings).toHaveBeenCalledTimes(readingCalls);
    expect(info.mock.calls).toEqual([EXPIRED]);
  });

  it('a failure after the wait is handled and adds no line', async () => {
    let fail!: (error: Error) => void;
    const gauges = fakeGauges(() => new Promise((_resolve, reject) => { fail = reject; }));
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'performance'], now: NOW });
      const pending = fetchFrenchGaugeSection(gauges.service, undefined, ...PARIS, 'fr');
      await vi.advanceTimersByTimeAsync(8_000);
      expect(await pending).toBeNull();
      fail(new Error('late'));
      await new Promise(resolve => setImmediate(resolve));
      await new Promise(resolve => setImmediate(resolve));
      expect(unhandled).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
      expect(info.mock.calls).toEqual([EXPIRED]);
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('a request that still runs fills its cache: the next call asks only for the readings', async () => {
    let release!: (answer: unknown) => void;
    const get = vi.fn<(url: string, config: unknown) => Promise<unknown>>()
      .mockImplementationOnce(() => new Promise(resolve => { release = resolve; }))
      .mockImplementation(async () => ({ data: capture('readings-paris-radius'), status: 200 }));
    vi.spyOn(axios, 'create').mockReturnValue({ get } as never);
    const service = new HubeauService();
    vi.useFakeTimers({ now: NOW });

    const first = fetchFrenchGaugeSection(service, undefined, ...PARIS, 'fr');
    await vi.advanceTimersByTimeAsync(8_000);
    expect(await first).toBeNull();
    release({ data: capture('stations-paris'), status: 200 });
    await vi.advanceTimersByTimeAsync(0);
    expect(get).toHaveBeenCalledTimes(1);

    expect(await buildFrenchGaugeSection(service, undefined, ...PARIS, 'fr', METRIC_PREFERENCES, 'standard'))
      .toBe(PARIS_SECTION);
    expect(get.mock.calls.map(call => call[0].split('/').at(-1))).toEqual(['stations', 'observations_tr']);
  });
});
