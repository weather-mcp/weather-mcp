/**
 * The Swiss and the Latvian gauge section inside `get_river_conditions` and through the MCP dispatch. The section on its
 * own is in `national-gauge-section.test.ts`.
 *
 * Plain fakes stand in for the services. Their numbers were recorded at NOW, so the clock is pinned to it (G67, G408).
 * Ordinary rows fake `Date` only; deadline rows fake every timer (G133).
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';

// Pinned before the static imports below evaluate (G61). The cache stays on: the services of the dispatch are faked
// above their caches, and its rows have points of their own (G158).
vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all';
  process.env.CACHE_ENABLED = 'true';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'river-swiss-latvian-section-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
});

// A section can start without calling its service, so its entry is seen too, with the real one behind it (G325).
const { entered } = vi.hoisted(() => ({ entered: vi.fn() }));
vi.mock('../../src/handlers/nationalGaugeSection.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/handlers/nationalGaugeSection.js')>();
  return {
    ...actual,
    fetchNationalGaugeSection: (...args: Parameters<typeof actual.fetchNationalGaugeSection>) => {
      entered();
      return actual.fetchNationalGaugeSection(...args);
    }
  };
});

import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { METRIC_PREFERENCES } from '../../src/config/units.js';
import { fetchFrenchGaugeSection } from '../../src/handlers/frenchGaugeSection.js';
import { handleGetRiverConditions } from '../../src/handlers/riverConditionsHandler.js';
import { createWeatherServer } from '../../src/server/weatherServer.js';
import type { EcccHydrometricService } from '../../src/services/ecccHydrometric.js';
import type { EnvironmentAgencyService } from '../../src/services/environmentAgency.js';
import { FoenRiversService } from '../../src/services/foenRivers.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { HubeauService } from '../../src/services/hubeau.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { LvgmcRiversService } from '../../src/services/lvgmcRivers.js';
import type { NOAAService } from '../../src/services/noaa.js';
import { NominatimService } from '../../src/services/nominatim.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { PegelonlineService } from '../../src/services/pegelonline.js';
import type { OpenMeteoFloodResponse } from '../../src/types/openmeteo.js';
import { separateLines } from '../../src/utils/answerLines.js';
import { logger } from '../../src/utils/logger.js';
import {
  NATIONAL_GAUGES,
  formatNationalGaugeSection,
  selectNationalGauges,
  type NationalGaugeCountry,
  type NationalGaugeSource,
  type NationalReadings,
  type NationalStation
} from '../../src/utils/nationalGauges.js';
import {
  ANNEMASSE, BERN, DAUGAVPILS, GENEVA, KONSTANZ, LATVIAN_GAUGES, RIGA, SWISS_GAUGES, SWISS_NOW as NOW, TUKUMS, ZERMATT, ZURICH, splitGauges
} from '../helpers/nationalGaugeFixtures.js';
import { nominatimAnswering, nominatimWithMock } from '../helpers/nominatimFakes.js';

const MIN = 60_000;
const HOUR = 3_600_000;
type Point = readonly [latitude: number, longitude: number];

const { ch: { heading: SWISS }, lv: { heading: LATVIAN } } = NATIONAL_GAUGES;
const GERMAN = '## Measured River Gauges (Germany)';
const FRENCH = '## Measured River Gauges (France)';

const CH = splitGauges(SWISS_GAUGES);
const LV = splitGauges(LATVIAN_GAUGES);
const sectionAt = (country: NationalGaugeCountry, point: Point, max = 3): string =>
  formatNationalGaugeSection(
    selectNationalGauges(country === 'ch' ? SWISS_GAUGES : LATVIAN_GAUGES, country, ...point, max, NOW),
    country, METRIC_PREFERENCES, max === 3 ? 'standard' : 'full'
  );

/** Both services as they are: Switzerland by station number, Latvia whole. */
function fakeGauges(over: { list?: () => Promise<NationalStation[]>; values?: () => Promise<NationalReadings> } = {}) {
  const swissList = vi.fn(over.list ?? (async () => CH.stations));
  const swissValues = vi.fn(over.values
    ?? (async (ids: readonly string[]) => new Map([...CH.readings].filter(([id]) => ids.includes(id)))));
  const latvianList = vi.fn(over.list ?? (async () => LV.stations));
  const latvianValues = vi.fn(over.values ?? (async () => LV.readings));
  const sources: NationalGaugeSource[] = [
    { country: 'ch', byStation: true, getStations: swissList, getReadings: swissValues },
    { country: 'lv', getStations: latvianList, getReadings: latvianValues }
  ];
  const reads = [swissList, swissValues, latvianList, latvianValues];
  return { sources, swissList, swissValues, latvianList, latvianValues, asked: () => reads.map(read => read.mock.calls.length) };
}

const never = <T>(): Promise<T> => new Promise<T>(() => undefined);
/** One whole turn of the event loop, twice, so that every late handler has run. */
const settled = async (): Promise<void> => {
  for (let i = 0; i < 2; i++) await new Promise(resolve => setImmediate(resolve));
};

let warn: MockInstance;
let info: MockInstance;

beforeEach(() => {
  entered.mockClear();
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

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
  hubeau?: HubeauService;
  store?: LocationStore;
}

async function river(
  [latitude, longitude]: Point,
  sources: readonly NationalGaugeSource[] | undefined,
  setup: Setup = {},
  args: Record<string, unknown> = {}
): Promise<string> {
  const result = await handleGetRiverConditions(
    { latitude, longitude, units: 'metric', ...args }, noaa, setup.store ?? ({} as LocationStore), {} as GeocodingService,
    setup.model ?? fakeModel().service, setup.nominatim, environmentAgency, eccc, setup.pegel, setup.hubeau, undefined, undefined, sources
  );
  expect(result).not.toHaveProperty('isError');
  return result.content[0]!.text;
}

const at = (country: string) => ({ nominatim: nominatimAnswering(country) });

describe('get_river_conditions with the national gauges', () => {
  it.each<[string, Point, NationalGaugeCountry]>([['Bern', BERN, 'ch'], ['Zurich', ZURICH, 'ch'], ['Daugavpils', DAUGAVPILS, 'lv'], ['Riga', RIGA, 'lv']])(
    '%s: the answer without them is an exact prefix, and the rest is the section',
    async (_name, point, country) => {
      const base = await river(point, undefined, at(country));
      expect(base).toContain('GloFAS');
      const text = await river(point, fakeGauges().sources, at(country));
      expect(text.slice(0, base.length)).toBe(base);
      expect(text.slice(base.length)).toBe(`\n${sectionAt(country, point)}\n`);
    }
  );

  it('a saved place with country_code CH, at full: no lookup, six waters, one request for the values', async () => {
    const saved = { name: 'Bern', latitude: BERN[0], longitude: BERN[1], country_code: 'CH', saved_at: '', updated_at: '' };
    const store = { get: () => saved, getAll: () => ({ b: saved }) } as unknown as LocationStore;
    const lookup = nominatimWithMock(async () => 'de');
    const gauges = fakeGauges();
    const text = await river(BERN, gauges.sources, { store, nominatim: lookup.service },
      { latitude: undefined, longitude: undefined, location_name: 'b', detail: 'full' });
    expect(text.endsWith(`\n${sectionAt('ch', BERN, 6)}\n`)).toBe(true);
    expect(gauges.asked()).toEqual([1, 1, 0, 0]);
    expect(lookup.reverseCountry).not.toHaveBeenCalled();
  });

  it.each(['openmeteo', 'noaa', 'ea', 'eccc'])('a forced %s: the same answer, and the section does not start', async source => {
    const run = async (sources?: NationalGaugeSource[]): Promise<[string, number]> => {
      const lookup = nominatimWithMock(async () => 'ch');
      return [await river(BERN, sources, { nominatim: lookup.service }, { source }), lookup.reverseCountry.mock.calls.length];
    };
    const gauges = fakeGauges();
    expect(await run(gauges.sources)).toEqual(await run());
    expect(entered).not.toHaveBeenCalled();
    // The control: the same call on auto starts it.
    await river(BERN, gauges.sources, at('ch'));
    expect(entered).toHaveBeenCalledTimes(1);
  });

  it.each<[string, Point, string]>([
    ['London', [51.5074, -0.1278], 'gb'], ['Paris', [48.8566, 2.3522], 'fr'], ['Cologne', [50.94, 6.96], 'de'],
    ['Prague', [50.0755, 14.4378], 'cz'], ['Kristianstad', [56.0294, 14.1567], 'se'], ['Denver', [39.7392, -104.9903], 'us']
  ])('%s: the same answer, no request', async (_name, point, country) => {
    const gauges = fakeGauges();
    expect(await river(point, gauges.sources, at(country))).toBe(await river(point, undefined, at(country)));
    expect(gauges.asked()).toEqual([0, 0, 0, 0]);
  });

  it.each<[string, Point, string]>([['Zermatt', ZERMATT, 'ch'], ['Tukums', TUKUMS, 'lv'], ['Konstanz', KONSTANZ, 'de'], ['Annemasse', ANNEMASSE, 'fr']])(
    '%s: the same answer', async (_name, point, country) => {
      const gauges = fakeGauges();
      expect(await river(point, gauges.sources, at(country))).toBe(await river(point, undefined, at(country)));
      // No number is sent for a place with no station in reach or in another country.
      expect(gauges.swissValues).not.toHaveBeenCalled();
    });

  it.each<[string, Point, string]>([['Bern', BERN, 'ch'], ['Riga', RIGA, 'lv']])('%s, a failed list and failed values: the same answer', async (_name, point, country) => {
    const down = async (): Promise<never> => { throw new Error('down'); };
    const base = await river(point, undefined, at(country));
    expect(await river(point, fakeGauges({ list: down }).sources, at(country))).toBe(base);
    expect(await river(point, fakeGauges({ values: down }).sources, at(country))).toBe(base);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it.each<[string, () => Promise<never>]>([['fail', async () => { throw new Error('down'); }], ['never answer', () => never()]])(
    'a model failure still fails the call at once, when the lists %s', async (_name, list) => {
      const failure = new Error('Open-Meteo is currently unavailable');
      const model = fakeModel(async () => { throw failure; });
      const gauges = fakeGauges({ list });
      vi.useFakeTimers({ now: NOW });
      let outcome: unknown = 'pending';
      const pending = river(BERN, gauges.sources, { model: model.service, ...at('ch') }).catch((error: unknown) => { outcome = error; });
      await vi.advanceTimersByTimeAsync(0);
      expect(outcome).toBe(failure);
      expect(gauges.swissList).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(6_000);
      await pending;
      expect(vi.getTimerCount()).toBe(0);
    });

  it('the model request starts while both Latvian reads are open, and a late read is the same answer', async () => {
    const model = fakeModel();
    const gauges = fakeGauges({ list: () => never(), values: () => never() });
    vi.useFakeTimers({ now: NOW });
    const pending = river(RIGA, gauges.sources, { model: model.service, ...at('lv') });
    await vi.advanceTimersByTimeAsync(0);
    expect(model.getRiverDischarge).toHaveBeenCalledTimes(1);
    expect(gauges.asked()).toEqual([0, 0, 1, 1]);
    await vi.advanceTimersByTimeAsync(6_000);
    const text = await pending;
    vi.setSystemTime(NOW);
    expect(text).toBe(await river(RIGA, undefined, at('lv')));
  });

  it.each<[string, number, string | null]>([
    ['at once', 0, 'observed 1.4 hours ago)'],
    ['as the reading passes 3 hours', 3 * HOUR - 86 * MIN + 1, 'observed 3 hours ago — stale, older than 3 hours)'],
    ['as the readings pass 6 hours', 6 * HOUR - 86 * MIN + 1, null]
  ])('the gauges answer first and the model %s: the age is that of the answer (G385)', async (_name, held, expected) => {
    let release!: () => void;
    const model = fakeModel((lats, lons) => new Promise(resolve => { release = () => resolve(modelAnswer(lats, lons)); }));
    const gauges = fakeGauges();
    const pending = river(BERN, gauges.sources, { model: model.service, ...at('ch') });
    await vi.waitFor(() => expect(gauges.swissValues).toHaveBeenCalledTimes(1));
    await settled();
    vi.setSystemTime(NOW + held);
    release();
    const text = await pending;
    expect(text).toContain('GloFAS');
    if (expected === null) expect(text).not.toContain(SWISS);
    else expect(text).toContain(expected);
  });

  it('forecast_days 0, with no other section service: the same error, and the section does not start', async () => {
    const gauges = fakeGauges();
    const reason = (call: Promise<string>): Promise<string> => call.catch((error: Error) => error.message);
    const before = await reason(river(BERN, undefined, at('ch'), { forecast_days: 0 }));
    expect(before).toContain('forecast_days');
    expect(await reason(river(BERN, gauges.sources, at('ch'), { forecast_days: 0 }))).toBe(before);
    expect(entered).not.toHaveBeenCalled();
    expect(gauges.asked()).toEqual([0, 0, 0, 0]);
  });

  it('no log line of a whole call names a station, a water, a number or a coordinate', async () => {
    const values = async (): Promise<never> => { throw new Error('2135 Aare 46.948 7.4474 HD073141 Daugavpils'); };
    await river(BERN, fakeGauges({ values }).sources, at('ch'));
    await river(DAUGAVPILS, fakeGauges({ values }).sources, at('lv'));
    const said = JSON.stringify([warn.mock.calls, info.mock.calls, vi.mocked(logger.debug).mock.calls]);
    expect(said).toContain('Swiss river gauge section omitted');
    expect(said).toContain('Latvian river gauge section omitted');
    for (const secret of ['2135', 'Aare', '46.948', '7.4474', 'HD073141', 'Daugavpils']) expect(said).not.toContain(secret);
  });
});

/** One German gauge at the point. */
const pegelAt = ([latitude, longitude]: Point): PegelonlineService => ({
  getStationsNear: async () => [{
    name: 'KONSTANZ', waterShort: 'BODENSEE', waterLong: 'BODENSEE', latitude, longitude,
    series: { W: { unit: 'cm', value: 200, observedAtMs: NOW - 10 * MIN } }
  }]
}) as unknown as PegelonlineService;

/** One French station at the point. */
function hubeauAt([latitude, longitude]: Point) {
  const getStationsNear = vi.fn(async () => [{ code: 'A000000001', name: 'Le Pont', river: 'La Rivière', latitude, longitude }]);
  const row = { observedAtMs: NOW - 10 * MIN, value: 1, quality: 16, method: 0 };
  const getLatestReadings = async () => new Map([['A000000001', { H: row }]]);
  return { service: { getStationsNear, getLatestReadings } as unknown as HubeauService, getStationsNear };
}

describe('a bare point in two boxes', () => {
  it.each<[string, Point, string, string, string]>([['Zurich', ZURICH, 'ch', SWISS, GERMAN], ['Konstanz', KONSTANZ, 'de', GERMAN, SWISS]])(
    '%s, German and Swiss box: its own section only, one lookup', async (_name, point, country, own, other) => {
      const lookup = nominatimWithMock(async () => country);
      const text = await river(point, fakeGauges().sources, { nominatim: lookup.service, pegel: pegelAt(point) });
      expect(text).toContain(own);
      expect(text).not.toContain(other);
      expect(lookup.reverseCountry).toHaveBeenCalledTimes(1);
    });

  it('Zurich, a failed lookup: one lookup, one warning, the old answer (G401)', async () => {
    const lookup = nominatimWithMock(async () => { throw new Error('down'); });
    const gauges = fakeGauges();
    expect(await river(ZURICH, gauges.sources, { nominatim: lookup.service, pegel: pegelAt(ZURICH) })).toBe(await river(ZURICH, undefined));
    expect(lookup.reverseCountry).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls.map(([line]) => line)).toEqual([expect.stringContaining('Reverse country lookup failed')]);
    expect(gauges.swissValues).not.toHaveBeenCalled();
  });

  it.each<[string, Point]>([['Bern', BERN], ['Geneva', GENEVA]])(
    '%s, French and Swiss box, a failed lookup: one lookup, one warning, no number and nothing for France (G401)', async (_name, point) => {
      const lookup = nominatimWithMock(async () => { throw new Error('down'); });
      const gauges = fakeGauges();
      const hubeau = hubeauAt(point);
      expect(await river(point, gauges.sources, { nominatim: lookup.service, hubeau: hubeau.service })).toBe(await river(point, undefined));
      expect(lookup.reverseCountry).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls.map(([line]) => line)).toEqual([expect.stringContaining('Reverse country lookup failed')]);
      expect(gauges.asked()).toEqual([1, 0, 0, 0]);
      expect(hubeau.getStationsNear).not.toHaveBeenCalled();
    });

  it('a known country never goes through the shared lookup of the French section', async () => {
    const shared = vi.fn(async () => ({ countryCode: 'ch', lookupFailed: false }));
    const { service } = hubeauAt(ANNEMASSE);
    expect(await fetchFrenchGaugeSection(service, undefined, ...ANNEMASSE, 'FR', shared)).not.toBeNull();
    expect(shared).not.toHaveBeenCalled();
    expect(await fetchFrenchGaugeSection(service, undefined, ...ANNEMASSE, undefined, shared)).toBeNull();
    expect(shared).toHaveBeenCalledTimes(1);
  });

  it('Bern, French and Swiss box: the Swiss section alone, and nothing sent to France', async () => {
    const hubeau = hubeauAt(BERN);
    const text = await river(BERN, fakeGauges().sources, { ...at('ch'), hubeau: hubeau.service });
    expect(text).toContain(SWISS);
    expect(text).not.toContain(FRENCH);
    expect(hubeau.getStationsNear).not.toHaveBeenCalled();
  });

  it.each<[string, Point, string, string]>([['Annemasse', ANNEMASSE, 'fr', FRENCH], ['Konstanz', KONSTANZ, 'de', GERMAN]])(
    '%s has its own measured section, so a Swiss read that stays open is not waited for', async (_name, point, country, own) => {
      const gauges = fakeGauges({ list: () => never() });
      const setup = { ...at(country), ...(country === 'fr' ? { hubeau: hubeauAt(point).service } : { pegel: pegelAt(point) }) };
      vi.useFakeTimers({ now: NOW });
      let text = '';
      void river(point, gauges.sources, setup).then(answer => { text = answer; });
      await vi.advanceTimersByTimeAsync(0);
      expect(gauges.swissList).toHaveBeenCalledTimes(1);
      expect(text).toContain(own);
      expect(text).not.toContain(SWISS);
      await vi.advanceTimersByTimeAsync(6_000);
      expect(vi.getTimerCount()).toBe(0);
    });
});

describe('get_river_conditions through the MCP dispatch', () => {
  let folder: string;
  let client: Client;

  beforeEach(async () => {
    folder = mkdtempSync(join(tmpdir(), 'weather-mcp-river-national-'));
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await createWeatherServer({ locationStore: new LocationStore(join(folder, 'locations.json')) }).connect(serverTransport);
    client = new Client({ name: 'river-swiss-latvian-section-test', version: '0.0.0' });
    await client.connect(clientTransport);
  });
  afterEach(async () => {
    await client.close();
    rmSync(folder, { recursive: true, force: true });
  });

  it.each<[string, Point, NationalGaugeCountry, string]>([['Bern', BERN, 'ch', SWISS], ['Riga', RIGA, 'lv', LATVIAN]])(
    '%s: the dispatch passes its service, and the section ends the answer after an empty line', async (_name, point, country, heading) => {
      vi.spyOn(NominatimService.prototype, 'reverseCountry').mockResolvedValue(country);
      vi.spyOn(OpenMeteoService.prototype, 'getRiverDischarge').mockImplementation(modelAnswer);
      const swiss = vi.spyOn(FoenRiversService.prototype, 'getStations').mockResolvedValue(CH.stations);
      vi.spyOn(FoenRiversService.prototype, 'getReadings').mockResolvedValue(CH.readings);
      const latvian = vi.spyOn(LvgmcRiversService.prototype, 'getStations').mockResolvedValue(LV.stations);
      vi.spyOn(LvgmcRiversService.prototype, 'getReadings').mockResolvedValue(LV.readings);

      const result = await client.callTool({
        name: 'get_river_conditions', arguments: { latitude: point[0], longitude: point[1], units: 'metric' }
      });
      const { text } = (result.content as Array<{ text: string }>)[0]!;
      const base = separateLines(await river(point, undefined));
      expect(text.slice(0, base.length)).toBe(base);
      expect(text.slice(base.length)).toBe(`\n${separateLines(sectionAt(country, point))}\n`);
      expect(text).toContain(`\n\n${heading}\n\n### `);
      expect(text.endsWith(`${NATIONAL_GAUGES[country].credit}\n`)).toBe(true);
      expect([swiss.mock.calls.length, latvian.mock.calls.length]).toEqual(country === 'ch' ? [1, 0] : [0, 1]);
      expect(result).not.toHaveProperty('isError');
    });
});
