/**
 * The Swedish river flow section (`src/handlers/swedishFlowSection.ts`): first on its own, then inside
 * `get_river_conditions` and through the MCP dispatch.
 *
 * Plain fakes stand in for `SmhiHydroService` and `NominatimService`. The file in `tests/fixtures/smhi-flow/` is cut
 * from the one recorded at NOW, so the clock is pinned to it (G67). Ordinary rows fake `Date` only; deadline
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
  process.env.ANALYTICS_SALT = 'river-sweden-section-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
});

import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { METRIC_PREFERENCES } from '../../src/config/units.js';
import { handleGetRiverConditions } from '../../src/handlers/riverConditionsHandler.js';
import { buildSwedishFlowSection, fetchSwedishFlowSection, swedishFlowSectionText } from '../../src/handlers/swedishFlowSection.js';
import { createWeatherServer } from '../../src/server/weatherServer.js';
import type { EcccHydrometricService } from '../../src/services/ecccHydrometric.js';
import type { EnvironmentAgencyService } from '../../src/services/environmentAgency.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import { LocationStore } from '../../src/services/locationStore.js';
import type { NOAAService } from '../../src/services/noaa.js';
import { NominatimService } from '../../src/services/nominatim.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { PegelonlineService } from '../../src/services/pegelonline.js';
import { SmhiHydroService } from '../../src/services/smhiHydro.js';
import type { OpenMeteoFloodResponse } from '../../src/types/openmeteo.js';
import { separateLines } from '../../src/utils/answerLines.js';
import { markLogged } from '../../src/utils/loggedFailure.js';
import { logger } from '../../src/utils/logger.js';
import { formatSmhiFlowSection, parseSmhiFlow, selectSmhiFlowStations, type SmhiFlowStation } from '../../src/utils/smhiFlow.js';
import { nominatimAnswering, nominatimWithMock } from '../helpers/nominatimFakes.js';

const NOW = Date.parse('2026-12-27T17:45:00Z');
const MIN = 60_000;
const HOUR = 3_600_000;

type Point = readonly [latitude: number, longitude: number];
const KRISTIANSTAD: Point = [56.0294, 14.1567];
/** No station of the file within 25 km. */
const UMEA: Point = [63.8258, 20.263];
/** In Denmark, 12.3 km from the Swedish station Bröddebacken. */
const HELSINGOR: Point = [56.0361, 12.6136];
/** In Germany, inside both the German and the Swedish box. */
const RUGEN: Point = [55.05, 13.4];

const BODY: unknown = JSON.parse(readFileSync(new URL('../fixtures/smhi-flow/latest-hour-cut.json', import.meta.url), 'utf8'));
const FLOW = parseSmhiFlow(BODY);
/** Whole texts are pinned in smhi-flow.test.ts. */
const KRISTIANSTAD_SECTION = formatSmhiFlowSection(
  selectSmhiFlowStations(FLOW, ...KRISTIANSTAD, 3, NOW), METRIC_PREFERENCES, 'standard'
);
const SWEDISH = '## Measured River Flow (Sweden)';
const EXPIRED = ['Swedish river flow section omitted: wait expired', { service: 'SmhiHydro' }];

function fakeFlow(impl: () => Promise<SmhiFlowStation[]> = async () => FLOW) {
  const getLatestFlow = vi.fn(impl);
  return { service: { getLatestFlow } as unknown as SmhiHydroService, getLatestFlow };
}

/** One station at the point, read ten minutes ago. */
function flowAt([latitude, longitude]: Point) {
  return fakeFlow(async () => [{
    id: 1, name: 'BRON', basin: null, basinKm2: null, latitude, longitude, timeUnreadable: false,
    rows: [{ atMs: NOW - 10 * MIN, value: 1, letter: 'O' }]
  }]);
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

describe('buildSwedishFlowSection', () => {
  const build = (
    flow: { service: SmhiHydroService },
    point: Point,
    country?: string,
    lookup?: ReturnType<typeof nominatimWithMock>,
    detail = 'standard'
  ): Promise<string> =>
    buildSwedishFlowSection(flow.service, lookup?.service, point[0], point[1], country, METRIC_PREFERENCES, detail);

  it.each(['se', 'SE'])('Kristianstad, %s: the section, one file and no lookup', async country => {
    const flow = fakeFlow();
    const lookup = nominatimWithMock(async () => 'dk');
    const text = await build(flow, KRISTIANSTAD, country, lookup);
    expect(text).toBe(KRISTIANSTAD_SECTION);
    expect(text.match(/^### .*$/gm)).toEqual(['### Station Torsebro Övre', '### Station Köpinge', '### Station Nymölla']);
    // Nothing about the place goes to the service.
    expect(flow.getLatestFlow.mock.calls).toEqual([[]]);
    expect(lookup.reverseCountry).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
  });

  it('at full: up to six stations', async () => {
    const text = await build(fakeFlow(), KRISTIANSTAD, 'se', undefined, 'full');
    expect(text.match(/^### /gm)).toHaveLength(5);
    expect(text).toContain('within 25 km (at most 6).');
  });

  it.each<[string, unknown]>([['no code', undefined], ['null', null], ['an empty code', ''], ['a code that is no text', 5]])(
    '%s in a saved place: one lookup, then the section',
    async (_name, country) => {
      const lookup = nominatimWithMock(async () => 'se');
      expect(await build(fakeFlow(), KRISTIANSTAD, country as string | undefined, lookup)).toBe(KRISTIANSTAD_SECTION);
      expect(lookup.reverseCountry.mock.calls).toEqual([[...KRISTIANSTAD]]);
    }
  );

  it.each<[string, Point, string]>([
    ['Helsingør, dk', HELSINGOR, 'dk'],
    ['Halden, NO', [59.12, 11.39], 'NO'],
    // A saved code and a far coordinate: the box decides first (G99).
    ['Oslo west of the box, se', [59.91, 10.4], 'se'],
    ['Berlin, se', [52.52, 13.4], 'se']
  ])('%s: no timer, no lookup, no request, no log', async (_name, point, country) => {
    const flow = flowAt(point);
    const lookup = nominatimWithMock(async () => 'se');
    const timer = vi.spyOn(globalThis, 'setTimeout');
    expect(await build(flow, point, country, lookup)).toBe('');
    expect(timer).not.toHaveBeenCalled();
    expect(lookup.reverseCountry).not.toHaveBeenCalled();
    expect(flow.getLatestFlow).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
  });

  it('Helsingør has a Swedish station in reach, and only the country keeps the section away', async () => {
    expect(await build(fakeFlow(), HELSINGOR, 'se')).toContain('### Station Bröddebacken\n- **Distance:** 12.3 km');
    for (const answer of ['dk', null]) {
      const flow = fakeFlow();
      const lookup = nominatimWithMock(async () => answer);
      expect(await build(flow, HELSINGOR, undefined, lookup)).toBe('');
      expect(flow.getLatestFlow).toHaveBeenCalledTimes(1);
      expect(lookup.reverseCountry).toHaveBeenCalledTimes(1);
    }
    expect(warn).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
  });

  it('Umeå, no station in reach: the file is read, the country is not asked for, and nothing is said', async () => {
    const flow = fakeFlow();
    const lookup = nominatimWithMock(async () => 'se');
    expect(await build(flow, UMEA, undefined, lookup)).toBe('');
    expect(flow.getLatestFlow).toHaveBeenCalledTimes(1);
    expect(lookup.reverseCountry).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
  });

  it('every reading over 6 hours old: silent, and no lookup', async () => {
    vi.setSystemTime(NOW + 6 * HOUR);
    const lookup = nominatimWithMock(async () => 'se');
    expect(await build(fakeFlow(), KRISTIANSTAD, undefined, lookup)).toBe('');
    expect(lookup.reverseCountry).not.toHaveBeenCalled();
  });

  it('a failed lookup, or no lookup service, is not Sweden', async () => {
    const lookup = nominatimWithMock(async () => {
      throw new Error('down');
    });
    expect(await build(fakeFlow(), KRISTIANSTAD, undefined, lookup)).toBe('');
    // The resolver's own line, and none of this section (G244).
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toContain('Reverse country lookup failed');
    expect(await build(fakeFlow(), KRISTIANSTAD)).toBe('');
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('a failed file: one warn with class and code only, and none when the service logged it', async () => {
    const failing = fakeFlow(async () => {
      throw Object.assign(new Error('TORSEBRO at 56.02, 14.15'), { code: 'EBOOM' });
    });
    expect(await build(failing, KRISTIANSTAD, 'se')).toBe('');
    expect(warn.mock.calls).toEqual([
      ['Swedish river flow section omitted', { service: 'SmhiHydro', reason: 'section', errorClass: 'Error', code: 'EBOOM' }]
    ]);
    warn.mockClear();
    const logged = fakeFlow(async () => {
      const error = new Error('logged');
      markLogged(error);
      throw error;
    });
    expect(await build(logged, KRISTIANSTAD, 'se')).toBe('');
    expect(warn).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
  });

  it('the text never throws: a fault in it is one warn and no section', () => {
    expect(swedishFlowSectionText([null] as never, ...KRISTIANSTAD, METRIC_PREFERENCES, 'standard', NOW)).toBe('');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(swedishFlowSectionText(null, ...KRISTIANSTAD, METRIC_PREFERENCES, 'standard', NOW)).toBe('');
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('the wait of the Swedish section', () => {
  it.each(['file', 'country'])('parked at the %s: no section at 6,000 ms, not before', async parked => {
    const flow = fakeFlow(parked === 'file' ? () => never() : undefined);
    const lookup = nominatimWithMock(parked === 'country' ? () => never() : async () => 'se');
    vi.useFakeTimers({ now: NOW });
    let answer: unknown = 'pending';
    void fetchSwedishFlowSection(flow.service, lookup.service, ...KRISTIANSTAD, undefined).then(parts => { answer = parts; });
    await vi.advanceTimersByTimeAsync(5_999);
    expect(answer).toBe('pending');
    await vi.advanceTimersByTimeAsync(1);
    expect(answer).toBeNull();
    expect(info.mock.calls).toEqual([EXPIRED]);
    expect(vi.getTimerCount()).toBe(0);
  });

  // No timer fires here: each fake moves the clock, as synchronous work does (G293).
  it.each<[string, number, number, boolean]>([
    ['file', 5_999, 1, true],
    ['file', 6_000, 0, false],
    ['country', 5_999, 1, true],
    ['country', 6_000, 1, false]
  ])('the %s step takes %i ms: %i lookups, section %s', async (step, takes, lookups, shown) => {
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const slow = <T>(name: string, value: T) => async (): Promise<T> => {
      if (name === step) now += takes;
      return value;
    };
    const lookup = nominatimWithMock(slow('country', 'se'));
    const parts = await fetchSwedishFlowSection(fakeFlow(slow('file', FLOW)).service, lookup.service, ...KRISTIANSTAD, undefined);
    expect(parts).toEqual(shown ? FLOW : null);
    expect(lookup.reverseCountry).toHaveBeenCalledTimes(lookups);
    expect(info.mock.calls).toEqual(shown ? [] : [EXPIRED]);
  });

  it('a failure after the wait is handled and adds no line', async () => {
    let fail!: (error: Error) => void;
    const flow = fakeFlow(() => new Promise((_resolve, reject) => { fail = reject; }));
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'performance'], now: NOW });
      const pending = fetchSwedishFlowSection(flow.service, undefined, ...KRISTIANSTAD, 'se');
      await vi.advanceTimersByTimeAsync(6_000);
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

  it('a country lookup that fails after the wait: the resolver warns, and this section adds no line', async () => {
    let fail!: (error: Error) => void;
    const lookup = nominatimWithMock(() => new Promise((_resolve, reject) => { fail = reject; }));
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'performance'], now: NOW });
      const pending = fetchSwedishFlowSection(fakeFlow().service, lookup.service, ...KRISTIANSTAD, undefined);
      await vi.advanceTimersByTimeAsync(6_000);
      expect(await pending).toBeNull();
      expect(info.mock.calls).toEqual([EXPIRED]);
      expect(warn).not.toHaveBeenCalled();
      fail(new Error('late'));
      await new Promise(resolve => setImmediate(resolve));
      await new Promise(resolve => setImmediate(resolve));
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]![0])).toContain('Reverse country lookup failed');
      expect(info.mock.calls).toEqual([EXPIRED]);
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('a late file: no section, and the next call has it with no request, with ages of its own', async () => {
    let answer!: (response: unknown) => void;
    const get = vi.fn(() => new Promise(resolve => { answer = resolve; }));
    vi.spyOn(axios, 'create').mockReturnValue({ get } as never);
    const service = new SmhiHydroService();
    vi.useFakeTimers({ now: NOW - 7_000 });
    const first = fetchSwedishFlowSection(service, undefined, ...KRISTIANSTAD, 'se');
    await vi.advanceTimersByTimeAsync(6_000);
    expect(await first).toBeNull();
    await vi.advanceTimersByTimeAsync(1_000);
    answer({ data: BODY, status: 200 });
    await vi.advanceTimersByTimeAsync(0);

    const again = () => buildSwedishFlowSection(service, undefined, ...KRISTIANSTAD, 'se', METRIC_PREFERENCES, 'standard');
    expect(await again()).toBe(KRISTIANSTAD_SECTION);
    vi.setSystemTime(NOW + 5 * MIN);
    expect(await again()).toContain('(observed 50 minutes ago)');
    expect(get).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// Inside get_river_conditions
// ---------------------------------------------------------------------------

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

/** `flow` is the only section service unless the setup has a German one. */
async function river(
  [latitude, longitude]: Point,
  flow: SmhiHydroService | undefined,
  setup: Setup = {},
  args: Record<string, unknown> = {}
): Promise<string> {
  const result = await handleGetRiverConditions(
    { latitude, longitude, units: 'metric', ...args }, noaa, setup.store ?? ({} as LocationStore), {} as GeocodingService,
    setup.model ?? fakeModel().service, setup.nominatim, environmentAgency, eccc, setup.pegel, undefined, flow
  );
  expect(result).not.toHaveProperty('isError');
  return result.content[0]!.text;
}

describe('get_river_conditions with the Swedish section', () => {
  it('Kristianstad: the answer without the service is an exact prefix, and the rest is the section', async () => {
    const base = await river(KRISTIANSTAD, undefined, { nominatim: nominatimAnswering('se') });
    expect(base).toContain('GloFAS');
    const text = await river(KRISTIANSTAD, fakeFlow().service, { nominatim: nominatimAnswering('se') });
    expect(text.slice(0, base.length)).toBe(base);
    expect(text.slice(base.length)).toBe(`\n${KRISTIANSTAD_SECTION}\n`);
  });

  it('a saved place with country_code SE: no lookup', async () => {
    const saved = { name: 'Kristianstad', latitude: KRISTIANSTAD[0], longitude: KRISTIANSTAD[1], country_code: 'SE', saved_at: '', updated_at: '' };
    const store = { get: () => saved, getAll: () => ({ k: saved }) } as unknown as LocationStore;
    const lookup = nominatimWithMock(async () => 'dk');
    const text = await river(KRISTIANSTAD, fakeFlow().service, { store, nominatim: lookup.service },
      { latitude: undefined, longitude: undefined, location_name: 'k' });
    expect(text.endsWith(`\n${KRISTIANSTAD_SECTION}\n`)).toBe(true);
    expect(lookup.reverseCountry).not.toHaveBeenCalled();
  });

  it.each(['openmeteo', 'noaa', 'ea', 'eccc'])('a forced %s: the same answer, no lookup for a section, no request', async source => {
    const run = async (flow?: SmhiHydroService): Promise<[string, number]> => {
      const lookup = nominatimWithMock(async () => 'se');
      return [await river(KRISTIANSTAD, flow, { nominatim: lookup.service }, { source }), lookup.reverseCountry.mock.calls.length];
    };
    const flow = fakeFlow();
    expect(await run(flow.service)).toEqual(await run());
    expect(flow.getLatestFlow).not.toHaveBeenCalled();
  });

  it.each<[string, Point, string]>([
    ['London', [51.5074, -0.1278], 'gb'],
    ['Paris', [48.8566, 2.3522], 'fr'],
    ['Cologne', [50.94, 6.96], 'de'],
    ['Tokyo', [35.6762, 139.6503], 'jp'],
    ['Denver', [39.7392, -104.9903], 'us']
  ])('%s: the same answer, no request to SMHI', async (_name, point, country) => {
    const flow = flowAt(point);
    const setup = { nominatim: nominatimAnswering(country) };
    expect(await river(point, flow.service, setup)).toBe(await river(point, undefined, setup));
    expect(flow.getLatestFlow).not.toHaveBeenCalled();
  });

  it('a failed file, and Helsingør: the same answer', async () => {
    const failing = fakeFlow(async () => {
      throw new Error('down');
    });
    const swedish = { nominatim: nominatimAnswering('se') };
    expect(await river(KRISTIANSTAD, failing.service, swedish)).toBe(await river(KRISTIANSTAD, undefined, swedish));
    const danish = { nominatim: nominatimAnswering('dk') };
    expect(await river(HELSINGOR, fakeFlow().service, danish)).toBe(await river(HELSINGOR, undefined, danish));
  });

  it.each<[string, () => Promise<SmhiFlowStation[]>]>([['has values', async () => FLOW], ['never answers', () => never()]])(
    'a model failure still fails the call at once, when the file %s',
    async (_name, impl) => {
      const failure = new Error('Open-Meteo is currently unavailable');
      const model = fakeModel(async () => {
        throw failure;
      });
      const flow = fakeFlow(impl);
      vi.useFakeTimers({ now: NOW });
      let outcome: unknown = 'pending';
      const pending = river(KRISTIANSTAD, flow.service, { model: model.service, nominatim: nominatimAnswering('se') })
        .catch((error: unknown) => { outcome = error; });
      await vi.advanceTimersByTimeAsync(0);
      expect(outcome).toBe(failure);
      expect(flow.getLatestFlow).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(6_000);
      await pending;
      expect(vi.getTimerCount()).toBe(0);
    }
  );

  it('the model request starts while the file is still open', async () => {
    const model = fakeModel();
    vi.useFakeTimers({ now: NOW });
    const pending = river(KRISTIANSTAD, fakeFlow(() => never()).service, { model: model.service, nominatim: nominatimAnswering('se') });
    await vi.advanceTimersByTimeAsync(0);
    expect(model.getRiverDischarge).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(await pending).not.toContain(SWEDISH);
  });

  it.each<[string, number, string | null]>([
    ['at once', 0, 'observed 10 minutes ago)'],
    ['as the reading passes 3 hours', 3 * HOUR - 10 * MIN + 1, 'observed 3 hours ago — stale, older than 3 hours)'],
    ['as the reading passes 6 hours', 6 * HOUR - 10 * MIN + 1, null]
  ])('the file answers first and the model %s: the age is that of the answer', async (_name, held, expected) => {
    let release!: () => void;
    const model = fakeModel((lats, lons) => new Promise(resolve => {
      release = () => resolve(modelAnswer(lats, lons));
    }));
    const lookup = nominatimWithMock(async () => 'se');
    const pending = river(KRISTIANSTAD, flowAt(KRISTIANSTAD).service, { model: model.service, nominatim: lookup.service });
    await vi.waitFor(() => expect(lookup.reverseCountry).toHaveBeenCalledTimes(1));
    await new Promise(resolve => setImmediate(resolve));
    vi.setSystemTime(NOW + held);
    release();
    const text = await pending;
    expect(text).toContain('GloFAS');
    if (expected === null) expect(text).not.toContain(SWEDISH);
    else expect(text).toContain(expected);
  });

  it.each<[string, Record<string, unknown>, string]>([
    ['forecast_days 0', { forecast_days: 0 }, 'forecast_days'],
    ['an unknown unit', { temperature_unit: 'kelvin' }, 'temperature_unit']
  ])('%s, with no other section service: the same error, nothing sent', async (_name, args, named) => {
    const model = fakeModel();
    const flow = fakeFlow();
    const lookup = nominatimWithMock(async () => 'se');
    const setup = { model: model.service, nominatim: lookup.service };
    const reason = (call: Promise<string>): Promise<string> => call.catch((error: Error) => error.message);
    const before = await reason(river(KRISTIANSTAD, undefined, setup, args));
    expect(before).toContain(named);
    expect(await reason(river(KRISTIANSTAD, flow.service, setup, args))).toBe(before);
    expect(lookup.reverseCountry).not.toHaveBeenCalled();
    expect(flow.getLatestFlow).not.toHaveBeenCalled();
    expect(model.getRiverDischarge).not.toHaveBeenCalled();
  });

  it.each<[string, string, string]>([
    ['de', '## Measured River Gauges (Germany)', SWEDISH],
    ['se', SWEDISH, '## Measured River Gauges (Germany)']
  ])('a point in both boxes, %s: its own section only, and one request to a real lookup service', async (country, own, other) => {
    const get = vi.fn(async () => ({ data: { address: { country_code: country } }, status: 200 }));
    vi.spyOn(axios, 'create').mockReturnValue({ get, interceptors: { response: { use: vi.fn() } } } as never);
    const [latitude, longitude] = RUGEN;
    const pegel = {
      getStationsNear: async () => [{
        name: 'KEHL', waterShort: 'RHEIN', waterLong: 'RHEIN', latitude, longitude,
        series: { W: { unit: 'cm', value: 200, observedAtMs: NOW - 10 * MIN } }
      }]
    } as unknown as PegelonlineService;
    const text = await river(RUGEN, flowAt(RUGEN).service, { nominatim: new NominatimService(), pegel });
    expect(text).toContain(own);
    expect(text).not.toContain(other);
    expect(get).toHaveBeenCalledTimes(1);
  });
});

describe('get_river_conditions through the MCP dispatch, at Örebro', () => {
  const OREBRO: Point = [59.2741, 15.2066];
  let folder: string;
  let client: Client;

  beforeEach(async () => {
    folder = mkdtempSync(join(tmpdir(), 'weather-mcp-river-sweden-'));
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await createWeatherServer({ locationStore: new LocationStore(join(folder, 'locations.json')) }).connect(serverTransport);
    client = new Client({ name: 'river-sweden-section-test', version: '0.0.0' });
    await client.connect(clientTransport);
  });

  afterEach(async () => {
    await client.close();
    rmSync(folder, { recursive: true, force: true });
  });

  it('the dispatch passes the service, and the section ends the answer after an empty line', async () => {
    vi.spyOn(NominatimService.prototype, 'reverseCountry').mockResolvedValue('se');
    vi.spyOn(OpenMeteoService.prototype, 'getRiverDischarge').mockImplementation(modelAnswer);
    const flow = vi.spyOn(SmhiHydroService.prototype, 'getLatestFlow').mockResolvedValue(FLOW);

    const result = await client.callTool({
      name: 'get_river_conditions', arguments: { latitude: OREBRO[0], longitude: OREBRO[1], units: 'metric' }
    });
    const { text } = (result.content as Array<{ text: string }>)[0]!;
    const base = separateLines(await river(OREBRO, undefined));
    expect(text.slice(0, base.length)).toBe(base);
    const rest = text.slice(base.length);
    expect(rest.startsWith(`\n${SWEDISH}\n\n### Station Karlslund 2\n- **Distance:** 3.2 km (2.0 mi)\n- **Basin:** Norrström; 1,293 km² drain to this station\n`)).toBe(true);
    expect(rest).toContain('- **In the hour up to that reading:** between 10.1 m³/s and 10.4 m³/s\n\n### Station Klinggården\n');
    expect(rest.endsWith('This server chose the stations and converted the units.*\n')).toBe(true);
    expect(flow).toHaveBeenCalledTimes(1);
    expect(result).not.toHaveProperty('isError');
  });
});
