/**
 * The German gauge section inside `get_river_conditions`.
 *
 * It is a supplement below the modeled answer, on `auto` only. These rows compare the 9-argument call
 * with the 8-argument call, so the model text is locked as an exact prefix and the remainder is
 * compared on its own (G96), and they pin when no gauge request starts. The last row goes through the
 * real MCP dispatch. The section's own rules are in german-gauge-section.test.ts.
 *
 * The captures in `tests/fixtures/pegelonline/` carry their capture moment, so the clock is pinned to
 * it (G67): 2026-12-12T18:16:00Z, one minute after the newest stamp. Ordinary rows fake `Date` only;
 * deadline rows fake every timer, after the fakes are built.
 */

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// Pinned before the static imports below evaluate (GOTCHAS G61). The cache is off because
// clearServiceCaches() clears only NOAA and Open-Meteo (G158).
vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all';
  process.env.CACHE_ENABLED = 'false';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'river-german-gauges-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
});

import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { createWeatherServer, clearServiceCaches } from '../../src/server/weatherServer.js';
import { handleGetRiverConditions } from '../../src/handlers/riverConditionsHandler.js';
import type { EcccHydrometricService } from '../../src/services/ecccHydrometric.js';
import type { EnvironmentAgencyService } from '../../src/services/environmentAgency.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { NOAAService } from '../../src/services/noaa.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { NominatimService } from '../../src/services/nominatim.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { PegelonlineService } from '../../src/services/pegelonline.js';
import type { OpenMeteoFloodResponse } from '../../src/types/openmeteo.js';
import type { SavedLocation } from '../../src/types/savedLocations.js';
import { separateLines } from '../../src/utils/answerLines.js';
import { logger } from '../../src/utils/logger.js';
import { formatPegelSection, parsePegelStations, selectPegelGauges, type PegelStation } from '../../src/utils/pegelGauges.js';
import { resolveUnitPreferences } from '../../src/utils/unitPreferences.js';
import { nominatimAnswering, nominatimFailing, nominatimWithMock } from '../helpers/nominatimFakes.js';

const NOW = Date.parse('2026-12-12T18:16:00Z');

type Point = { latitude: number; longitude: number };
const DUISBURG: Point = { latitude: 51.43, longitude: 6.76 };
const BERLIN: Point = { latitude: 52.52, longitude: 13.405 };
const STRASBOURG: Point = { latitude: 48.58, longitude: 7.75 };
const MUNICH: Point = { latitude: 48.14, longitude: 11.58 };
const LONDON: Point = { latitude: 51.5074, longitude: -0.1278 };
const DENVER: Point = { latitude: 39.7392, longitude: -104.9903 };
const TORONTO: Point = { latitude: 43.65, longitude: -79.38 };
const TOKYO: Point = { latitude: 35.6762, longitude: 139.6503 };
/** Used by the dispatch row only. */
const FRANKFURT: Point = { latitude: 50.11, longitude: 8.68 };

const fixture = (name: string): PegelStation[] =>
  parsePegelStations(
    JSON.parse(readFileSync(new URL(`../fixtures/pegelonline/${name}.json`, import.meta.url), 'utf8')) as unknown
  );
const DUISBURG_STATIONS = fixture('duisburg');
const BERLIN_STATIONS = fixture('berlin');
const STRASBOURG_STATIONS = fixture('strasbourg');
const FRANKFURT_STATIONS = fixture('frankfurt');

// ---------------------------------------------------------------------------
// Model fakes
// ---------------------------------------------------------------------------

/** 31 past days, today, then 6 more days, in UTC, from the frozen clock. */
function modelDays(): string[] {
  return Array.from({ length: 38 }, (_unused, i) => new Date(NOW + (i - 31) * 86_400_000).toISOString().slice(0, 10));
}

/** One cell: a flat past and a rising forecast, or every value null (no modeled channel). */
function modelCell(point: Point, discharge: number | null): OpenMeteoFloodResponse {
  const time = modelDays();
  const series = time.map((_day, i) => (discharge === null ? null : discharge + Math.max(0, i - 31) * 10));
  return {
    ...point,
    generationtime_ms: 0.1,
    utc_offset_seconds: 0,
    timezone: 'UTC',
    timezone_abbreviation: 'UTC',
    daily_units: { time: 'iso8601', river_discharge: 'm³/s', river_discharge_median: 'm³/s' },
    daily: { time, river_discharge: series, river_discharge_median: series }
  };
}

type ModelCall = (lats: number[], lons: number[]) => Promise<OpenMeteoFloodResponse[]>;

/** Answers one cell per probed point. */
const modelAnswering = (discharge: number | null): ModelCall => async (lats, lons) =>
  lats.map((latitude, i) => modelCell({ latitude, longitude: lons[i] as number }, discharge));

function makeModel(impl: ModelCall = modelAnswering(1500)) {
  const getRiverDischarge = vi.fn(impl);
  return { service: { getRiverDischarge } as unknown as OpenMeteoService, getRiverDischarge };
}

// ---------------------------------------------------------------------------
// Other fakes
// ---------------------------------------------------------------------------

type GaugeCall = (latitude: number, longitude: number) => Promise<PegelStation[]>;

function makeGauges(impl: GaugeCall = async () => DUISBURG_STATIONS) {
  const getStationsNear = vi.fn(impl);
  return { service: { getStationsNear } as unknown as PegelonlineService, getStationsNear };
}

const noStore = {} as unknown as LocationStore;
const noGeocoding = {} as unknown as GeocodingService;

const noaa = {
  getNWPSGaugesInBoundingBox: async () => [],
} as unknown as NOAAService;
const environmentAgency = {
  getStationsNear: async () => ({ stations: [], truncated: false }),
  getLatestLevelReadings: async () => ({ readings: new Map(), truncated: false }),
} as unknown as EnvironmentAgencyService;
const eccc = {
  getStations: async () => ({ stations: [], truncated: false }),
} as unknown as EcccHydrometricService;

interface Setup {
  model?: OpenMeteoService;
  nominatim?: NominatimService;
  store?: LocationStore;
}

/** The call as it was before the section: eight arguments. */
function callBase(args: Record<string, unknown>, setup: Setup = {}) {
  return handleGetRiverConditions(
    args, noaa, setup.store ?? noStore, noGeocoding, setup.model ?? makeModel().service, setup.nominatim,
    environmentAgency, eccc
  );
}

/** The same call with the gauge service as the ninth argument. */
function callWithGauges(args: Record<string, unknown>, gauges: PegelonlineService, setup: Setup = {}) {
  return handleGetRiverConditions(
    args, noaa, setup.store ?? noStore, noGeocoding, setup.model ?? makeModel().service, setup.nominatim,
    environmentAgency, eccc, gauges
  );
}

async function both(args: Record<string, unknown>, gauges: PegelonlineService, setup: Setup = {}) {
  const without = await callBase(args, setup);
  const withGauges = await callWithGauges(args, gauges, setup);
  return { without, withGauges, base: without.content[0].text, text: withGauges.content[0].text };
}

/** The whole section the pure module renders, which must not be empty. */
function sectionFor(stations: PegelStation[], point: Point, args: Record<string, unknown> = {}): string {
  const detail = args.detail === 'full' ? 'full' : 'standard';
  const gauges = selectPegelGauges(stations, point.latitude, point.longitude, detail === 'full' ? 6 : 3, NOW);
  const section = formatPegelSection(gauges, resolveUnitPreferences(args), detail);
  if (section === null) throw new Error('the fixture renders no section');
  return section;
}

/** The base is a complete model answer, so an equality below is not between two failures (G10). */
function expectModelAnswer(base: string): void {
  expect(base).toContain('# River Conditions Report\n');
  expect(base).toContain('**Discharge:**');
  expect(base.endsWith('*Always consult official sources for flood-critical decisions.*\n')).toBe(true);
  expect(base).not.toContain('Measured River Gauges');
}

/** The model text is an exact prefix, and the remainder is the section and its two newlines. */
function expectAppended(base: string, text: string, section: string): void {
  expect(text.slice(0, base.length)).toBe(base);
  expect(text.slice(base.length)).toBe(`\n${section}\n`);
}

function never<T>(): Promise<T> {
  return new Promise<T>(() => undefined);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('get_river_conditions: the German section below the model answer', () => {
  it.each(['imperial', 'metric'])('Duisburg on auto, %s: the model text is an exact prefix', async units => {
    const args = { ...DUISBURG, units };
    const gauges = makeGauges();
    const { base, text, withGauges } = await both(args, gauges.service, { nominatim: nominatimAnswering('de') });

    expectModelAnswer(base);
    const section = sectionFor(DUISBURG_STATIONS, DUISBURG, args);
    expect(section).toContain(units === 'metric' ? '2.91 m above gauge zero' : ' ft above gauge zero');
    expectAppended(base, text, section);
    expect(withGauges).not.toHaveProperty('isError');
    expect(gauges.getStationsNear.mock.calls).toEqual([[DUISBURG.latitude, DUISBURG.longitude]]);
  });

  it('an explicit source "auto" is the same as none', async () => {
    const { base, text } = await both(
      { ...DUISBURG, source: 'auto' }, makeGauges().service, { nominatim: nominatimAnswering('de') }
    );
    expectAppended(base, text, sectionFor(DUISBURG_STATIONS, DUISBURG));
  });

  it('GloFAS has no channel: the section still follows the complete no-data text', async () => {
    const { base, text } = await both(DUISBURG, makeGauges().service, {
      model: makeModel(modelAnswering(null)).service,
      nominatim: nominatimAnswering('de')
    });

    expect(base).toContain('ℹ️ **No river data for this location**');
    expectAppended(base, text, sectionFor(DUISBURG_STATIONS, DUISBURG));
  });

  it('a saved place with country_code "DE": the location line is first and no lookup runs', async () => {
    const saved: SavedLocation = {
      name: 'Duisburg, Deutschland',
      ...DUISBURG,
      country_code: 'DE',
      saved_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z'
    };
    const store = { get: () => saved, getAll: () => ({ ruhr: saved }) } as unknown as LocationStore;
    // `fr`, so a lookup that did run would also remove the section.
    const nominatim = nominatimWithMock(async () => 'fr');
    const { base, text } = await both(
      { location_name: 'ruhr' }, makeGauges().service, { store, nominatim: nominatim.service }
    );

    expect(text.startsWith('**Location:** ruhr (51.4300, 6.7600)\n\n# River Conditions Report')).toBe(true);
    expectAppended(base, text, sectionFor(DUISBURG_STATIONS, DUISBURG));
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
  });

  it.each([
    ['standard', 3],
    ['full', 6]
  ])('Berlin at detail "%s" shows %i waterways', async (detail, count) => {
    const args = { ...BERLIN, detail };
    const { base, text } = await both(
      args, makeGauges(async () => BERLIN_STATIONS).service, { nominatim: nominatimAnswering('de') }
    );

    expectAppended(base, text, sectionFor(BERLIN_STATIONS, BERLIN, args));
    expect(text.slice(base.length).match(/^### /gm)).toHaveLength(count);
  });

  it('the model and the gauges both start before either settles', async () => {
    let answerModel!: () => void;
    let answerGauges!: () => void;
    const started: string[] = [];
    const model = makeModel((lats, lons) => {
      started.push('model');
      return new Promise(resolve => {
        answerModel = () => resolve(modelAnswering(1500)(lats, lons));
      });
    });
    const gauges = makeGauges(() => {
      started.push('gauges');
      return new Promise(resolve => {
        answerGauges = () => resolve(DUISBURG_STATIONS);
      });
    });
    vi.useFakeTimers({ now: NOW });

    const pending = callWithGauges(DUISBURG, gauges.service, {
      model: model.service, nominatim: nominatimAnswering('de')
    });
    await vi.advanceTimersByTimeAsync(0);
    expect([...started].sort()).toEqual(['gauges', 'model']);

    answerGauges();
    answerModel();
    const text = (await pending).content[0].text;
    const base = (await callBase(DUISBURG)).content[0].text;
    expectAppended(base, text, sectionFor(DUISBURG_STATIONS, DUISBURG));
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('get_river_conditions: no gauge request', () => {
  it('a forced source "openmeteo" in Germany gets the model alone', async () => {
    const gauges = makeGauges();
    const { base, text } = await both(
      { ...DUISBURG, source: 'openmeteo' }, gauges.service, { nominatim: nominatimAnswering('de') }
    );

    expectModelAnswer(base);
    expect(text).toBe(base);
    expect(gauges.getStationsNear).not.toHaveBeenCalled();
  });

  it.each([
    ['London, gb (Environment Agency)', LONDON, 'gb', 'Environment Agency'],
    ['London, no country (model)', LONDON, null, 'GloFAS'],
    ['Denver (NWPS)', DENVER, 'us', 'National Water Prediction Service'],
    ['Toronto, ca (ECCC)', TORONTO, 'ca', 'ECCC'],
    ['Tokyo (model)', TOKYO, 'jp', 'GloFAS']
  ])('%s: identical output', async (_name, point, country, construct) => {
    const gauges = makeGauges();
    const { base, text } = await both(point, gauges.service, { nominatim: nominatimAnswering(country) });

    expect(base).toContain(construct);
    expect(text).toBe(base);
    expect(gauges.getStationsNear).not.toHaveBeenCalled();
  });

  it.each([
    ['forecast_days 0', { forecast_days: 0 }, 'forecast_days'],
    ['an invalid unit', { temperature_unit: 'kelvin' }, 'temperature_unit'],
    // Both bad: the first check in the renderer's order still names the error.
    ['both', { forecast_days: 0, temperature_unit: 'kelvin' }, 'forecast_days']
  ])('%s: the same error as without the gauges', async (_name, extra, named) => {
    const args = { ...DUISBURG, ...extra };
    const model = makeModel();
    const gauges = makeGauges();
    const reason = async (call: Promise<unknown>): Promise<unknown> =>
      call.then(() => 'resolved', (error: unknown) => error);

    const before = await reason(callBase(args, { model: model.service }));
    const after = await reason(
      callWithGauges(args, gauges.service, { model: model.service, nominatim: nominatimAnswering('de') })
    );

    expect(before).toBeInstanceOf(Error);
    expect((before as Error).message).toContain(named);
    expect(after).toBeInstanceOf(Error);
    expect((after as Error).constructor).toBe((before as Error).constructor);
    expect((after as Error).message).toBe((before as Error).message);
    expect(gauges.getStationsNear).not.toHaveBeenCalled();
    expect(model.getRiverDischarge).not.toHaveBeenCalled();
  });

  it('no Open-Meteo service: the same refusal, and no gauge request', async () => {
    const gauges = makeGauges();
    await expect(
      handleGetRiverConditions(
        DUISBURG, noaa, noStore, noGeocoding, undefined, nominatimAnswering('de'), environmentAgency, eccc,
        gauges.service
      )
    ).rejects.toThrow('Open-Meteo service is required for river conditions outside the US');
    expect(gauges.getStationsNear).not.toHaveBeenCalled();
  });
});

describe('get_river_conditions: no section, model answer unchanged', () => {
  it.each<[string, Point, GaugeCall, () => NominatimService]>([
    ['the gauge request fails', DUISBURG, async () => {
      throw new Error('PEGELONLINE request timed out');
    }, () => nominatimAnswering('de')],
    ['the gauge list is empty', MUNICH, async () => [], () => nominatimAnswering('de')],
    ['the country is fr', STRASBOURG, async () => STRASBOURG_STATIONS, () => nominatimAnswering('fr')],
    ['the country lookup fails', DUISBURG, async () => DUISBURG_STATIONS, nominatimFailing]
  ])('%s', async (_name, point, impl, nominatim) => {
    const gauges = makeGauges(impl);
    const { base, text, withGauges } = await both(point, gauges.service, { nominatim: nominatim() });

    expectModelAnswer(base);
    expect(text).toBe(base);
    expect(withGauges).not.toHaveProperty('isError');
    expect(gauges.getStationsNear).toHaveBeenCalledTimes(1);
  });

  it.each(['gauges', 'country lookup'])('a parked %s: the model answer alone at 6,000 ms', async parkedPart => {
    const gauges = makeGauges(parkedPart === 'gauges' ? () => never() : async () => DUISBURG_STATIONS);
    const nominatim = nominatimWithMock(() => never());
    const base = (await callBase(DUISBURG)).content[0].text;
    vi.useFakeTimers({ now: NOW });

    let text: string | undefined;
    const pending = callWithGauges(DUISBURG, gauges.service, { nominatim: nominatim.service }).then(result => {
      text = result.content[0].text;
    });
    await vi.advanceTimersByTimeAsync(5_999);
    expect(gauges.getStationsNear).toHaveBeenCalledTimes(1);
    expect(nominatim.reverseCountry).toHaveBeenCalledTimes(parkedPart === 'gauges' ? 0 : 1);
    expect(text).toBeUndefined();

    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expectModelAnswer(base);
    expect(text).toBe(base);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('get_river_conditions: the model fails in Germany', () => {
  it.each<[string, GaugeCall]>([
    ['the gauges have values', async () => DUISBURG_STATIONS],
    ['the gauges never settle', () => never()]
  ])('%s: the model rejection propagates at once', async (_name, impl) => {
    const failure = new Error('Open-Meteo is currently unavailable');
    const model = makeModel(async () => {
      throw failure;
    });
    const gauges = makeGauges(impl);
    await expect(callBase(DUISBURG, { model: model.service })).rejects.toBe(failure);
    vi.useFakeTimers({ now: NOW });

    let outcome: unknown = 'pending';
    const pending = callWithGauges(DUISBURG, gauges.service, {
      model: model.service, nominatim: nominatimAnswering('de')
    }).then(
      () => { outcome = 'resolved'; },
      (error: unknown) => { outcome = error; }
    );
    // No time passes: the call must not wait for the section.
    await vi.advanceTimersByTimeAsync(0);
    expect(gauges.getStationsNear).toHaveBeenCalledTimes(1);
    expect(outcome).toBe(failure);

    // The section left behind ends inside its own wait and holds no timer.
    await vi.advanceTimersByTimeAsync(6_000);
    await pending;
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('get_river_conditions through the MCP dispatch', () => {
  let tempDir: string;
  let client: Client;

  beforeEach(async () => {
    clearServiceCaches();
    tempDir = mkdtempSync(join(tmpdir(), 'weather-mcp-river-german-'));
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createWeatherServer({
      locationStore: new LocationStore(join(tempDir, 'locations.json'))
    });
    await server.connect(serverTransport);
    client = new Client({ name: 'river-german-gauges-test', version: '0.0.0' });
    await client.connect(clientTransport);
  });

  afterEach(async () => {
    await client.close();
    clearServiceCaches();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('the dispatch passes the gauge service, and the section ends the answer', async () => {
    const country = vi.spyOn(NominatimService.prototype, 'reverseCountry').mockResolvedValue('de');
    const model = vi.spyOn(OpenMeteoService.prototype, 'getRiverDischarge').mockImplementation(modelAnswering(200));
    const gauges = vi.spyOn(PegelonlineService.prototype, 'getStationsNear').mockResolvedValue(FRANKFURT_STATIONS);

    const result = await client.callTool({ name: 'get_river_conditions', arguments: FRANKFURT });
    const { text } = (result.content as Array<{ type: string; text: string }>)[0];
    const base = (await callBase(FRANKFURT, { model: makeModel(modelAnswering(200)).service })).content[0].text;

    expectModelAnswer(base);
    expectAppended(separateLines(base), text, separateLines(sectionFor(FRANKFURT_STATIONS, FRANKFURT)));
    expect(model).toHaveBeenCalledTimes(1);
    expect(gauges.mock.calls).toEqual([[FRANKFURT.latitude, FRANKFURT.longitude]]);
    expect(country).toHaveBeenCalledTimes(1);
    expect(result).not.toHaveProperty('isError');
  });
});
