/**
 * The French gauge section (`src/handlers/frenchGaugeSection.ts`): first on its own, then inside
 * `get_river_conditions` and through the MCP dispatch.
 *
 * Plain fakes stand in for `HubeauService` and `NominatimService`. The answers in `tests/fixtures/hubeau/` were
 * recorded shortly before NOW, so the clock is pinned to it (G67). Ordinary rows fake `Date` only; deadline
 * rows fake every timer, after the services are built (G133).
 */

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import axios from 'axios';

// Pinned before the static imports below evaluate (G61). The cache stays on: the services of the dispatch are
// faked above their caches, and the dispatch row has a point of its own (G158).
vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all';
  process.env.CACHE_ENABLED = 'true';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'river-france-section-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
});

import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { IMPERIAL_PREFERENCES, METRIC_PREFERENCES, type UnitPreferences } from '../../src/config/units.js';
import { buildFrenchGaugeSection, fetchFrenchGaugeSection, frenchGaugeSectionText } from '../../src/handlers/frenchGaugeSection.js';
import { handleGetRiverConditions } from '../../src/handlers/riverConditionsHandler.js';
import { createWeatherServer } from '../../src/server/weatherServer.js';
import type { EcccHydrometricService } from '../../src/services/ecccHydrometric.js';
import type { EnvironmentAgencyService } from '../../src/services/environmentAgency.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import { HubeauService } from '../../src/services/hubeau.js';
import { LocationStore } from '../../src/services/locationStore.js';
import type { NOAAService } from '../../src/services/noaa.js';
import { NominatimService } from '../../src/services/nominatim.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { PegelonlineService } from '../../src/services/pegelonline.js';
import type { OpenMeteoFloodResponse } from '../../src/types/openmeteo.js';
import { separateLines } from '../../src/utils/answerLines.js';
import { parseHubeauReadings, parseHubeauStations, hubeauPoint, nearestStationCodes, type HubeauReadings, type HubeauStation } from '../../src/utils/hubeauGauges.js';
import { markLogged } from '../../src/utils/loggedFailure.js';
import { logger } from '../../src/utils/logger.js';
import type { PegelStation } from '../../src/utils/pegelGauges.js';
import { nominatimAnswering, nominatimFailing, nominatimWithMock, type ReverseCountry } from '../helpers/nominatimFakes.js';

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
    expect(codes).toEqual(nearestStationCodes(PARIS_STATIONS, hubeauPoint(...PARIS)));
    expect(new Set(codes).size).toBe(40);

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

  it('a reading of a station that was not asked for is not shown', async () => {
    const [far] = PARIS_STATIONS.filter(({ code }) => !nearestStationCodes(PARIS_STATIONS, hubeauPoint(...PARIS)).includes(code));
    const good = { H: { observedAtMs: NOW - 10 * MIN, value: 1, quality: 16, method: 0 } };
    expect(await build(fakeGauges(undefined, async () => new Map([[far!.code, good]])), PARIS, 'fr')).toBe('');
    const both = await build(fakeGauges(undefined, async () => new Map([[far!.code, good], ['F700000103', good]])), PARIS, 'fr');
    expect(both.match(/^### .*$/gm)).toEqual(['### La Seine à Paris - Austerlitz [>2006] - Station débitmétrique']);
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
  it.each(['country', 'stations', 'readings'])('parked at the %s: no section at 6,000 ms, not before', async parked => {
    const gauges = fakeGauges(
      parked === 'stations' ? () => never() : undefined,
      parked === 'readings' ? () => never() : undefined
    );
    const lookup = nominatimWithMock(parked === 'country' ? () => never() : async () => 'fr');
    vi.useFakeTimers({ now: NOW });
    let answer: unknown = 'pending';
    void fetchFrenchGaugeSection(gauges.service, lookup.service, ...PARIS, undefined).then(parts => { answer = parts; });
    await vi.advanceTimersByTimeAsync(5_999);
    expect(answer).toBe('pending');
    await vi.advanceTimersByTimeAsync(1);
    expect(answer).toBeNull();
    expect(info.mock.calls).toEqual([EXPIRED]);
    expect(vi.getTimerCount()).toBe(0);
  });

  // No timer fires here: each fake moves the clock, as synchronous work does (G293).
  it.each<[string, number, number]>([
    ['country', 0, 0],
    // Work that has its stations goes on to the readings, for the cache of the next call.
    ['stations', 1, 1],
    ['readings', 1, 1]
  ])('time runs out in the %s step: no section, and only the readings may still be asked', async (step, stationCalls, readingCalls) => {
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const slow = <T>(name: string, value: T) => async (): Promise<T> => {
      if (name === step) now += 6_000;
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
      await vi.advanceTimersByTimeAsync(6_000);
      expect(await pending).toBeNull();
      fail(new Error('late'));
      await new Promise(resolve => setImmediate(resolve));
      await new Promise(resolve => setImmediate(resolve));
      expect(unhandled).not.toHaveBeenCalled();
      expect(gauges.getLatestReadings).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
      expect(info.mock.calls).toEqual([EXPIRED]);
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  /** A real service whose requests are answered by hand, by their place in the order sent. */
  function heldService() {
    const answers: Array<(answer: unknown) => void> = [];
    const get = vi.fn<(url: string) => Promise<unknown>>(() => new Promise(resolve => { answers.push(resolve); }));
    vi.spyOn(axios, 'create').mockReturnValue({ get } as never);
    const service = new HubeauService();
    const asked = () => get.mock.calls.map(([url]) => url.split('/').at(-1));
    const answer = async (index: number, name: string): Promise<void> => {
      answers[index]!({ data: capture(name), status: 200 });
      await vi.advanceTimersByTimeAsync(0);
    };
    return { service, asked, answer };
  }

  it('a slow source: no section, the work goes on to the readings, and the next call has the section with no request', async () => {
    const { service, asked, answer } = heldService();
    vi.useFakeTimers({ now: NOW - 20_000 });
    const first = fetchFrenchGaugeSection(service, undefined, ...PARIS, 'fr');
    await vi.advanceTimersByTimeAsync(6_000);
    expect(await first).toBeNull();
    expect(asked()).toEqual(['stations']);

    await vi.advanceTimersByTimeAsync(9_000);
    await answer(0, 'stations-paris');
    expect(asked()).toEqual(['stations', 'observations_tr']);
    await vi.advanceTimersByTimeAsync(5_000);
    await answer(1, 'readings-paris-radius');

    // Ages are those of the answer that shows them, not of the requests.
    const again = () => buildFrenchGaugeSection(service, undefined, ...PARIS, 'fr', METRIC_PREFERENCES, 'standard');
    expect(await again()).toBe(PARIS_SECTION);
    vi.setSystemTime(NOW + 5 * MIN);
    expect(await again()).toContain('(observed 35 minutes ago)');
    expect(asked()).toEqual(['stations', 'observations_tr']);
    expect(info.mock.calls).toEqual([EXPIRED]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('two calls at one slow place share both requests', async () => {
    const { service, asked, answer } = heldService();
    vi.useFakeTimers({ now: NOW });
    const call = () => fetchFrenchGaugeSection(service, undefined, ...PARIS, 'fr');
    const both = Promise.all([call(), call()]);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(await both).toEqual([null, null]);
    await answer(0, 'stations-paris');
    await answer(1, 'readings-paris-radius');
    expect(asked()).toEqual(['stations', 'observations_tr']);
  });

  it.each<[string, string]>([['another country', 'de'], ['France', 'fr']])(
    'a country answer that comes after the wait, %s: nothing is asked',
    async (_name, country) => {
      const { service, asked } = heldService();
      let release!: (code: string) => void;
      const lookup = nominatimWithMock(() => new Promise(resolve => { release = resolve; }));
      vi.useFakeTimers({ now: NOW });
      const first = fetchFrenchGaugeSection(service, lookup.service, ...PARIS, undefined);
      await vi.advanceTimersByTimeAsync(6_000);
      expect(await first).toBeNull();
      release(country);
      await vi.advanceTimersByTimeAsync(0);
      expect(asked()).toEqual([]);
    }
  );
});

// ---------------------------------------------------------------------------
// Inside get_river_conditions
// ---------------------------------------------------------------------------

const STRASBOURG: Point = [48.57, 7.75];
const DIEPPE: Point = [49.92, 1.08];
/** Used by the dispatch row only. */
const LYON: Point = [45.764, 4.8357];

type ModelCall = (lats: number[], lons: number[]) => Promise<OpenMeteoFloodResponse[]>;

/** One flat series for each probed point: 31 past days, today and 6 more. */
const modelAnswer: ModelCall = async (lats, lons) => {
  const time = Array.from({ length: 38 }, (_unused, i) => new Date(NOW + (i - 31) * 24 * HOUR).toISOString().slice(0, 10));
  const series = time.map(() => 200);
  return lats.map((latitude, i) => ({
    latitude,
    longitude: lons[i] as number,
    generationtime_ms: 0.1,
    utc_offset_seconds: 0,
    timezone: 'UTC',
    timezone_abbreviation: 'UTC',
    daily_units: { time: 'iso8601', river_discharge: 'm³/s', river_discharge_median: 'm³/s' },
    daily: { time, river_discharge: series, river_discharge_median: series }
  }));
};

function fakeModel(impl: ModelCall = modelAnswer) {
  const getRiverDischarge = vi.fn(impl);
  return { service: { getRiverDischarge } as unknown as OpenMeteoService, getRiverDischarge };
}

const noaa = { getNWPSGaugesInBoundingBox: async () => [] } as unknown as NOAAService;
const environmentAgency = {
  getStationsNear: async () => ({ stations: [], truncated: false }),
  getLatestLevelReadings: async () => ({ readings: new Map(), truncated: false })
} as unknown as EnvironmentAgencyService;
const eccc = { getStations: async () => ({ stations: [], truncated: false }) } as unknown as EcccHydrometricService;

interface Setup {
  nominatim?: NominatimService;
  model?: OpenMeteoService;
  pegel?: PegelonlineService;
  store?: LocationStore;
}

async function river(
  [latitude, longitude]: Point,
  gauges: HubeauService | undefined,
  setup: Setup = {},
  args: Record<string, unknown> = {}
): Promise<string> {
  const result = await handleGetRiverConditions(
    { latitude, longitude, units: 'metric', ...args }, noaa, setup.store ?? ({} as LocationStore), {} as GeocodingService,
    setup.model ?? fakeModel().service, setup.nominatim, environmentAgency, eccc, setup.pegel, gauges
  );
  expect(result).not.toHaveProperty('isError');
  return result.content[0]!.text;
}

const FRENCH = '## Measured River Gauges (France)';
const GERMAN = '## Measured River Gauges (Germany)';

/** One German gauge at the point, read ten minutes ago. */
function pegelAt([latitude, longitude]: Point) {
  const station: PegelStation = {
    name: 'KEHL', waterShort: 'RHEIN', waterLong: 'RHEIN', latitude, longitude,
    series: { W: { unit: 'cm', value: 200, observedAtMs: NOW - 10 * MIN } }
  };
  const getStationsNear = vi.fn(async () => [station]);
  return { service: { getStationsNear } as unknown as PegelonlineService, getStationsNear };
}

describe('get_river_conditions with the French section', () => {
  it('Paris: the answer without the service is an exact prefix, and the rest is the section', async () => {
    const base = await river(PARIS, undefined, { nominatim: nominatimAnswering('fr') });
    expect(base).toContain('GloFAS');
    const text = await river(PARIS, fakeGauges().service, { nominatim: nominatimAnswering('fr') });
    expect(text.slice(0, base.length)).toBe(base);
    expect(text.slice(base.length)).toBe(`\n${PARIS_SECTION}\n`);
  });

  it('a saved place with country_code FR: no lookup', async () => {
    const saved = { name: 'Paris', latitude: PARIS[0], longitude: PARIS[1], country_code: 'FR', saved_at: '', updated_at: '' };
    const store = { get: () => saved, getAll: () => ({ paris: saved }) } as unknown as LocationStore;
    const lookup = nominatimWithMock(async () => 'de');
    const text = await river(PARIS, fakeGauges().service, { store, nominatim: lookup.service },
      { latitude: undefined, longitude: undefined, location_name: 'paris' });
    expect(text.endsWith(`\n${PARIS_SECTION}\n`)).toBe(true);
    expect(lookup.reverseCountry).not.toHaveBeenCalled();
  });

  it.each(['openmeteo', 'noaa', 'ea', 'eccc'])('a forced %s: the same answer, no lookup for a section, no gauge request', async source => {
    const run = async (gauges?: HubeauService): Promise<[string, number]> => {
      const lookup = nominatimWithMock(async () => 'fr');
      return [await river(PARIS, gauges, { nominatim: lookup.service }, { source }), lookup.reverseCountry.mock.calls.length];
    };
    const gauges = fakeGauges();
    expect(await run(gauges.service)).toEqual(await run());
    expect(gauges.getStationsNear).not.toHaveBeenCalled();
  });

  it.each<[string, Point, string]>([
    ['London', [51.5074, -0.1278], 'gb'],
    ['Geneva', GENEVA, 'ch'],
    ['Tokyo', [35.6762, 139.6503], 'jp'],
    ['Denver', [39.7392, -104.9903], 'us']
  ])('%s: the same answer, no gauge request', async (_name, point, country) => {
    const gauges = gaugesAt(point);
    const setup = { nominatim: nominatimAnswering(country) };
    expect(await river(point, gauges.service, setup)).toBe(await river(point, undefined, setup));
    expect(gauges.getStationsNear).not.toHaveBeenCalled();
  });

  it('a failed gauge request: the same answer', async () => {
    const setup = { nominatim: nominatimAnswering('fr') };
    const failing = fakeGauges(async () => {
      throw new Error('down');
    });
    expect(await river(PARIS, failing.service, setup)).toBe(await river(PARIS, undefined, setup));
  });

  it.each<[string, Readings]>([['have values', async () => PARIS_READINGS], ['never answer', () => never()]])(
    'a model failure still fails the call at once, when the gauges %s',
    async (_name, readings) => {
      const failure = new Error('Open-Meteo is currently unavailable');
      const model = fakeModel(async () => {
        throw failure;
      });
      const gauges = fakeGauges(undefined, readings);
      vi.useFakeTimers({ now: NOW });
      let outcome: unknown = 'pending';
      const pending = river(PARIS, gauges.service, { model: model.service, nominatim: nominatimAnswering('fr') })
        .catch((error: unknown) => { outcome = error; });
      await vi.advanceTimersByTimeAsync(0);
      expect(outcome).toBe(failure);
      expect(gauges.getStationsNear).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(6_000);
      await pending;
      expect(vi.getTimerCount()).toBe(0);
    }
  );

  it('the model request starts while the country lookup is still open', async () => {
    const model = fakeModel();
    const lookup = nominatimWithMock(() => never());
    vi.useFakeTimers({ now: NOW });
    const pending = river(PARIS, fakeGauges().service, { model: model.service, nominatim: lookup.service });
    await vi.advanceTimersByTimeAsync(0);
    expect(lookup.reverseCountry).toHaveBeenCalledTimes(1);
    expect(model.getRiverDischarge).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(await pending).not.toContain(FRENCH);
  });

  it.each<[string, number, string | null]>([
    ['at once', 0, 'observed 10 minutes ago)'],
    ['as the reading passes 3 hours', 3 * HOUR - 10 * MIN + 1, 'observed 3 hours ago — stale, older than 3 hours)'],
    ['as the reading passes 6 hours', 6 * HOUR - 10 * MIN + 1, null]
  ])('the gauges answer first and the model %s: the age is that of the answer', async (_name, held, expected) => {
    let release!: () => void;
    const model = fakeModel((lats, lons) => new Promise(resolve => {
      release = () => resolve(modelAnswer(lats, lons));
    }));
    const gauges = gaugesAt(PARIS);
    const pending = river(PARIS, gauges.service, { model: model.service, nominatim: nominatimAnswering('fr') });
    await vi.waitFor(() => expect(gauges.getLatestReadings).toHaveBeenCalledTimes(1));
    await new Promise(resolve => setImmediate(resolve));
    vi.setSystemTime(NOW + held);
    release();
    const text = await pending;
    expect(text).toContain('GloFAS');
    if (expected === null) expect(text).not.toContain(FRENCH);
    else expect(text).toContain(expected);
  });

  it.each<[string, Record<string, unknown>, string]>([
    ['forecast_days 0', { forecast_days: 0 }, 'forecast_days'],
    ['an unknown unit', { temperature_unit: 'kelvin' }, 'temperature_unit']
  ])('%s: the same error, nothing sent', async (_name, args, named) => {
    const model = fakeModel();
    const gauges = fakeGauges();
    const lookup = nominatimWithMock(async () => 'fr');
    const setup = { model: model.service, nominatim: lookup.service };
    const reason = (call: Promise<string>): Promise<string> => call.catch((error: Error) => error.message);
    const before = await reason(river(PARIS, undefined, setup, args));
    expect(before).toContain(named);
    expect(await reason(river(PARIS, gauges.service, setup, args))).toBe(before);
    expect(lookup.reverseCountry).not.toHaveBeenCalled();
    expect(gauges.getStationsNear).not.toHaveBeenCalled();
    expect(model.getRiverDischarge).not.toHaveBeenCalled();
  });
});

describe('get_river_conditions: Dieppe, inside the Great Britain box', () => {
  it('a country found there is handed on: one lookup and a section', async () => {
    const lookup = nominatimWithMock(async () => 'fr');
    expect(await river(DIEPPE, gaugesAt(DIEPPE).service, { nominatim: lookup.service })).toContain(FRENCH);
    expect(lookup.reverseCountry).toHaveBeenCalledTimes(1);
  });

  it('after a failed lookup: the note stands, and the section does not start', async () => {
    const gauges = gaugesAt(DIEPPE);
    let calls = 0;
    // A second lookup would answer, so a section that started would show.
    const lookup = nominatimWithMock(async (lat, lon) => (++calls === 1 ? nominatimFailing().reverseCountry(lat, lon) : 'fr'));
    const text = await river(DIEPPE, gauges.service, { nominatim: lookup.service });
    expect(text).toBe(await river(DIEPPE, undefined, { nominatim: nominatimFailing() }));
    expect(text).not.toContain(FRENCH);
    expect(calls).toBe(1);
    expect(gauges.getStationsNear).not.toHaveBeenCalled();
  });

  it('a point in no country is not asked for again', async () => {
    const lookup = nominatimWithMock(async () => null);
    expect(await river(DIEPPE, gaugesAt(DIEPPE).service, { nominatim: lookup.service })).not.toContain(FRENCH);
    expect(lookup.reverseCountry).toHaveBeenCalledTimes(1);
  });
});

describe('get_river_conditions on the Rhine border', () => {
  it.each<[string, Point, string, string, string]>([
    ['Strasbourg', STRASBOURG, 'fr', FRENCH, GERMAN],
    ['Kehl', KEHL, 'de', GERMAN, FRENCH]
  ])('%s: its own section only, and one request to a real lookup service', async (_name, point, country, own, other) => {
    const get = vi.fn(async () => ({ data: { address: { country_code: country } }, status: 200 }));
    vi.spyOn(axios, 'create').mockReturnValue({ get, interceptors: { response: { use: vi.fn() } } } as never);
    const text = await river(point, gaugesAt(point).service, { nominatim: new NominatimService(), pegel: pegelAt(point).service });
    expect(text).toContain(own);
    expect(text).not.toContain(other);
    expect(get).toHaveBeenCalledTimes(1);
  });
});

describe('get_river_conditions through the MCP dispatch, at Lyon', () => {
  let folder: string;
  let client: Client;

  beforeEach(async () => {
    folder = mkdtempSync(join(tmpdir(), 'weather-mcp-river-france-'));
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await createWeatherServer({ locationStore: new LocationStore(join(folder, 'locations.json')) }).connect(serverTransport);
    client = new Client({ name: 'river-france-section-test', version: '0.0.0' });
    await client.connect(clientTransport);
  });

  afterEach(async () => {
    await client.close();
    rmSync(folder, { recursive: true, force: true });
  });

  it('the dispatch passes the service, and the section ends the answer after an empty line', async () => {
    vi.spyOn(NominatimService.prototype, 'reverseCountry').mockResolvedValue('fr');
    vi.spyOn(OpenMeteoService.prototype, 'getRiverDischarge').mockImplementation(modelAnswer);
    const stations = vi.spyOn(HubeauService.prototype, 'getStationsNear')
      .mockResolvedValue(parseHubeauStations(capture('stations-lyon')));
    vi.spyOn(HubeauService.prototype, 'getLatestReadings').mockResolvedValue(parseHubeauReadings(capture('readings-lyon')));

    const args = { latitude: LYON[0], longitude: LYON[1], units: 'metric' };
    const result = await client.callTool({ name: 'get_river_conditions', arguments: args });
    const { text } = (result.content as Array<{ text: string }>)[0]!;
    const base = separateLines(await river(LYON, undefined));

    expect(text.slice(0, base.length)).toBe(base);
    const rest = text.slice(base.length);
    expect(rest.startsWith(`\n${FRENCH}\n\n### La Saône à Lyon [Pont La Feuillée]\n`)).toBe(true);
    expect(rest.endsWith('Licence Ouverte. Raw data, not validated.*\n')).toBe(true);
    expect(rest.match(/^### .*$/gm)).toEqual([
      '### La Saône à Lyon [Pont La Feuillée]', '### Le Rhône à Lyon - Pont Morand', "### L'Yzeron à Francheville - Pont"
    ]);
    expect(stations.mock.calls).toEqual([[...LYON]]);
    expect(result).not.toHaveProperty('isError');

    const full = await client.callTool({ name: 'get_river_conditions', arguments: { ...args, units: 'imperial', detail: 'full' } });
    const all = (full.content as Array<{ text: string }>)[0]!.text;
    const section = all.slice(all.indexOf(FRENCH));
    expect(section.match(/^### .*$/gm)).toEqual([
      '### La Saône à Lyon [Pont La Feuillée]', '### Le Rhône à Lyon - Pont Morand', "### L'Yzeron à Francheville - Pont",
      "### L'Ozon à Sérézin-du-Rhône [La Sarrazinière]", "### L'Azergues à Lozanne", '### La Brévenne à Sain-Bel'
    ]);
    expect(section).toMatch(/\*\*Water level:\*\* -?[\d.]+ ft on/);
    expect(section).toMatch(/\*\*Discharge:\*\* [\d.,]+ m³\/s \([\d.,]+ ft³\/s\)/);
    expect(section).toContain('within 25 km (at most 6).');
  });
});
