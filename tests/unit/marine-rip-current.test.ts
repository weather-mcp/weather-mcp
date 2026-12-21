/**
 * The daily rip current risk through `get_marine_conditions` (plan-us-rip-current-risk T4): the
 * handler's eleventh argument, where the block stands on both render paths, and the dispatch that
 * supplies the source.
 *
 * The block itself is pinned in `surf-zone-forecast.test.ts`, its routing and its wait in
 * `rip-current-section.test.ts`. This file pins the seam: the rest of the answer does not change by
 * one byte, and a cold call asks `/points` once.
 *
 * Whole NWS texts from `tests/fixtures/nws-surf-zone/`; the clock stands beside their issue times
 * (G67). No helper defaults the source (G95).
 */

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Pinned before the static imports below evaluate (G61).
vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all';
  process.env.CACHE_ENABLED = 'true';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'marine-rip-current-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
});

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { AxiosAdapter } from 'axios';
import { handleGetMarineConditions } from '../../src/handlers/marineConditionsHandler.js';
import type { ModelledWaterSource } from '../../src/handlers/modelledWaterSection.js';
import type { ObservedWaterTempSource, ObservedWaveBuoySource } from '../../src/handlers/observedWaterSection.js';
import type { RipCurrentSource } from '../../src/handlers/ripCurrentSection.js';
import { createWeatherServer } from '../../src/server/weatherServer.js';
import { CoopsService } from '../../src/services/coops.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import { ImosService } from '../../src/services/imos.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { NdbcService } from '../../src/services/ndbc.js';
import { NOAAService, NWS_PRODUCT_NOT_PUBLISHED } from '../../src/services/noaa.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { GridpointResponse, NwsTextProduct, PointsResponse, StationCollectionResponse } from '../../src/types/noaa.js';
import type { OpenMeteoMarineResponse, OpenMeteoSeaLevelResponse } from '../../src/types/openmeteo.js';
import { formatRipCurrentBlock, selectRipCurrentRisk } from '../../src/utils/surfZoneForecast.js';

// ---------------------------------------------------------------------------
// Clock, points and bodies
// ---------------------------------------------------------------------------

/** After the MFL (08:11Z) and the TBW (08:55Z) text, before both expire (22:00Z). */
const NOW = Date.parse('2026-12-21T09:05:00Z');
const OBSERVED_HEADING = '## 🌊 Observed Water Levels, Tides and Buoys';
const MODELLED_HEADING = '## 🌊 Modelled Tide and Sea Temperature';

interface Point {
  latitude: number;
  longitude: number;
}

interface Beach {
  at: Point;
  office: string;
  zone: string;
  text: NwsTextProduct;
  /** Typed by hand from the text of the zone. */
  words: string[];
}

function product(name: string): NwsTextProduct {
  const body = JSON.parse(
    readFileSync(new URL(`../fixtures/nws-surf-zone/${name}.json`, import.meta.url), 'utf8')
  ) as { issuanceTime: string; productText: string };
  return { id: name, ...body };
}

/** The Open-Meteo path. */
const MIAMI: Beach = {
  at: { latitude: 25.7907, longitude: -80.13 },
  office: 'MFL',
  zone: 'FLZ173',
  text: product('mfl'),
  words: [
    '**NWS headline when issued:** HIGH RIP CURRENT RISK IN EFFECT FROM THIS EVENING THROUGH WEDNESDAY EVENING',
    '**Rip current risk (NWS Miami, FLZ173):** Monday: High. Tuesday: High.'
  ]
};
/** The NOAA gridpoint path: inside the Tampa Bay box. */
const TAMPA_BAY: Beach = {
  at: { latitude: 27.7, longitude: -82.74 },
  office: 'TBW',
  zone: 'FLZ050',
  text: product('tbw'),
  words: ['**Rip current risk (NWS Tampa Bay Ruskin, FLZ050):** Monday: Low. Monday night: Low. Tuesday: Low.']
};

function pointsOf(beach: Beach, timeZone?: string): PointsResponse {
  return {
    properties: {
      cwa: beach.office,
      type: 'land',
      gridId: beach.office,
      gridX: 1,
      gridY: 2,
      forecastZone: `https://api.weather.gov/zones/forecast/${beach.zone}`,
      timeZone
    }
  } as unknown as PointsResponse;
}

function stationsIn(timeZone: string): StationCollectionResponse {
  return { features: [{ properties: { timeZone } }] } as unknown as StationCollectionResponse;
}

/** The expected block. Its words are checked by hand beside it, so the formatter is not its own proof. */
function blockOf(beach: Beach, timeZone: string): string {
  const risk = selectRipCurrentRisk(beach.text, beach.zone, timeZone, NOW);
  if (risk === null) throw new Error(`${beach.zone}: the fixture gives no risk`);
  const block = formatRipCurrentBlock(risk, beach.office);
  for (const line of beach.words) {
    if (!block.split('\n').includes(line)) throw new Error(`${beach.zone}: expected the line\n${line}\nin\n${block}`);
  }
  return block;
}

function marineBody(latitude: number, longitude: number): OpenMeteoMarineResponse {
  return {
    latitude,
    longitude,
    generationtime_ms: 0.5,
    utc_offset_seconds: -18000,
    timezone: 'America/New_York',
    timezone_abbreviation: 'EST',
    elevation: 0,
    current: { time: '2026-12-21T04:00', interval: 3600, wave_height: 1.4, wave_direction: 160, wave_period: 9 }
  } as OpenMeteoMarineResponse;
}

const SEA_BODY: OpenMeteoSeaLevelResponse = {
  current: { time: '2026-12-21T09:00', sea_surface_temperature: 21.2 }
};

function gridpointWithWaves(): GridpointResponse {
  const interval = `${new Date(NOW - 3_600_000).toISOString()}/P1D`;
  return {
    properties: {
      updateTime: '2026-12-21T08:00:00Z',
      waveHeight: { uom: 'wmoUnit:m', values: [{ validTime: interval, value: 0.6 }] },
      wavePeriod: { uom: 'nwsUnit:s', values: [{ validTime: interval, value: 4 }] }
    }
  } as unknown as GridpointResponse;
}

// ---------------------------------------------------------------------------
// Stubs
// ---------------------------------------------------------------------------

const getStations = vi.fn<NOAAService['getStations']>();
const getGridpoint = vi.fn<NOAAService['getGridpointDataByCoordinates']>();
const getMarine = vi.fn<OpenMeteoService['getMarine']>();
const noaa = { getStations, getGridpointDataByCoordinates: getGridpoint } as unknown as NOAAService;
const openMeteo = { getMarine } as unknown as OpenMeteoService;
const geocoding = {} as GeocodingService;
const coops = {
  getTideStations: async () => ({ stations: [], trimmed: false }),
  getWaterLevelStations: async () => ({ stations: [], trimmed: false })
} as unknown as CoopsService;
const ndbc = { getLatestObservations: async () => ({ rows: [], trimmed: false }) } as unknown as NdbcService;
const seaLevel: ModelledWaterSource = { getSeaLevelAndTemperature: async () => SEA_BODY };
const waterTemp = {
  getWaterTempStations: async () => ({ stations: [], trimmed: false })
} as unknown as ObservedWaterTempSource;
const waveBuoys: ObservedWaveBuoySource = { getRecentWaves: async () => [] };

type Args = Point | { location_name: string };
type Answer = ReturnType<typeof handleGetMarineConditions>;

function sourceOf(points: () => Promise<PointsResponse>, text: () => Promise<Awaited<ReturnType<RipCurrentSource['getLatestTextProduct']>>>) {
  return {
    getPointData: vi.fn<RipCurrentSource['getPointData']>(points),
    getLatestTextProduct: vi.fn<RipCurrentSource['getLatestTextProduct']>(text)
  };
}
function answering(beach: Beach, timeZone = 'America/New_York') {
  return sourceOf(async () => pointsOf(beach, timeZone), async () => beach.text);
}

/** The call as it was before the block: ten arguments. */
function run10(args: Args, store = {} as LocationStore): Answer {
  return handleGetMarineConditions(args, noaa, openMeteo, store, geocoding, coops, ndbc, seaLevel, waterTemp, waveBuoys);
}
function run11(args: Args, source: RipCurrentSource, store = {} as LocationStore): Answer {
  return handleGetMarineConditions(
    args, noaa, openMeteo, store, geocoding, coops, ndbc, seaLevel, waterTemp, waveBuoys, source
  );
}
async function textOf(answer: Answer): Promise<string> {
  return (await answer).content[0].text;
}

/** The paragraph that the block stands straight after: the disclaimer, or the NOAA path's update time. */
const PARAGRAPH_ABOVE = /^(?:⚠️ \*\*DISCLAIMER:\*\*|\*\*Last Updated:\*\*) [^\n]*\n\n/gm;

/** `text` with the block put where it belongs, or a throw when the place is not there exactly once. */
function withBlock(text: string, block: string): string {
  const places = [...text.matchAll(PARAGRAPH_ABOVE)];
  if (places.length !== 1) throw new Error(`expected one paragraph to stand under in:\n${text}`);
  const at = places[0].index + places[0][0].length;
  return `${text.slice(0, at)}${block}\n\n${text.slice(at)}`;
}

/** Where `part` starts, or a throw: an index of -1 would pass an order check (G96). */
function indexIn(text: string, part: string): number {
  const at = text.indexOf(part);
  if (at === -1) throw new Error(`expected ${part} in:\n${text}`);
  return at;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  getStations.mockRejectedValue(new Error('no station coverage'));
  getGridpoint.mockRejectedValue(new Error('no gridpoint'));
  getMarine.mockImplementation(async (lat, lon) => marineBody(lat, lon));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------

describe.each([
  { path: 'the Open-Meteo path', beach: MIAMI, noaaPath: false, title: '# Marine Conditions Report\n' },
  { path: 'the NOAA gridpoint path', beach: TAMPA_BAY, noaaPath: true, title: '# Marine Conditions Report - Tampa Bay\n' }
])('$path', ({ beach, noaaPath, title }) => {
  beforeEach(() => {
    if (noaaPath) getGridpoint.mockResolvedValue(gridpointWithWaves());
  });

  it('adds the block above the sea state, and changes nothing else', async () => {
    const source = answering(beach);
    const before = await textOf(run10(beach.at));
    const after = await textOf(run11(beach.at, source));

    // Both really rendered on the path under test, with the parts that follow (G10).
    expect(before).toContain(title);
    expect(getMarine).toHaveBeenCalledTimes(noaaPath ? 0 : 2);
    expect(before.split('\n').filter((line) => line === MODELLED_HEADING)).toHaveLength(1);

    const block = blockOf(beach, 'America/New_York');
    expect(after).toBe(withBlock(before, block));
    // Said again without the helper: nothing about the sea stands above the risk.
    expect(indexIn(after, block)).toBeLessThan(indexIn(after, ' Current Conditions: '));
    expect(indexIn(after, block)).toBeLessThan(indexIn(after, '**Safety:**'));
    expect(indexIn(after, OBSERVED_HEADING)).toBeLessThan(indexIn(after, MODELLED_HEADING));
    expect(after).not.toContain('\n\n\n');
    expect(source.getPointData).toHaveBeenCalledTimes(1);
    expect(source.getPointData).toHaveBeenCalledWith(beach.at.latitude, beach.at.longitude, 0);
    expect(source.getLatestTextProduct).toHaveBeenCalledWith('SRF', beach.office);
  });

  it('gives the same bytes, and no isError, when the source has nothing or fails', async () => {
    const before = await run10(beach.at);
    const points = async (): Promise<PointsResponse> => pointsOf(beach, 'America/New_York');
    const failed = async (): Promise<never> => {
      throw new Error('down');
    };
    const silent = [
      sourceOf(failed, async () => beach.text),
      sourceOf(points, failed),
      sourceOf(points, async () => NWS_PRODUCT_NOT_PUBLISHED),
      sourceOf(points, async () => ({ ...beach.text, productText: '' })),
      sourceOf(
        () => {
          throw new Error('sync');
        },
        async () => beach.text
      )
    ];
    for (const source of silent) {
      const after = await run11(beach.at, source);
      expect(source.getPointData).toHaveBeenCalledTimes(1);
      expect(after).toEqual(before);
      expect(after).not.toHaveProperty('isError');
    }
    // The control for every row above.
    expect(await textOf(run11(beach.at, answering(beach)))).not.toBe(before.content[0].text);
  });

  it('a source that hangs costs its own wait and leaves the same bytes', async () => {
    const before = await textOf(run10(beach.at));
    vi.useRealTimers();
    vi.useFakeTimers({ now: NOW });
    const source = sourceOf(async () => pointsOf(beach), () => new Promise(() => {}));
    let after: string | undefined;
    const pending = textOf(run11(beach.at, source)).then((text) => {
      after = text;
    });
    await vi.advanceTimersByTimeAsync(5_999);
    expect(source.getLatestTextProduct).toHaveBeenCalledTimes(1);
    expect(after).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(after).toBe(before);
  });
});

describe('handler', () => {
  it('a report with no observed or modelled section gets the block', async () => {
    const plain = await textOf(handleGetMarineConditions(MIAMI.at, noaa, openMeteo, {} as LocationStore, geocoding));
    const text = await textOf(
      handleGetMarineConditions(
        MIAMI.at, noaa, openMeteo, {} as LocationStore, geocoding,
        undefined, undefined, undefined, undefined, undefined, answering(MIAMI)
      )
    );
    expect(text).toBe(withBlock(plain, blockOf(MIAMI, 'America/New_York')));
  });

  it('the no-current-data report gets the block too', async () => {
    getMarine.mockImplementation(async (lat, lon) => ({ ...marineBody(lat, lon), current: undefined }));
    const before = await textOf(run10(MIAMI.at));
    const noData = '⚠️ **No current marine conditions data available for this location.**';
    const block = blockOf(MIAMI, 'America/New_York');
    const after = await textOf(run11(MIAMI.at, answering(MIAMI)));
    expect(before).toContain(noData);
    expect(after).toBe(withBlock(before, block));
    expect(indexIn(after, block)).toBeLessThan(indexIn(after, noData));
  });

  it('asks nothing until the station read has settled, and counts days in its zone when the point names none', async () => {
    let settle!: (value: StationCollectionResponse) => void;
    getStations.mockReturnValue(new Promise((resolve) => {
      settle = resolve;
    }));
    const source = sourceOf(async () => pointsOf(MIAMI), async () => MIAMI.text);
    const pending = textOf(run11(MIAMI.at, source));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(getStations).toHaveBeenCalledTimes(1);
    expect(source.getPointData).not.toHaveBeenCalled();
    // Not the zone that the coordinates give, so the two can be told apart.
    settle(stationsIn('Pacific/Guam'));
    const text = await pending;
    expect(text).toContain(`\n${blockOf(MIAMI, 'Pacific/Guam')}\n`);
    expect(blockOf(MIAMI, 'Pacific/Guam')).not.toBe(blockOf(MIAMI, 'America/New_York'));
  });

  it('starts beside the report, not after it', async () => {
    let answer!: (value: OpenMeteoMarineResponse) => void;
    getMarine.mockReturnValue(new Promise((resolve) => {
      answer = resolve;
    }));
    const source = answering(MIAMI);
    const pending = textOf(run11(MIAMI.at, source));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(getMarine).toHaveBeenCalledTimes(1);
    expect(source.getLatestTextProduct).toHaveBeenCalledTimes(1);
    answer(marineBody(MIAMI.at.latitude, MIAMI.at.longitude));
    expect(await pending).toContain(MIAMI.words[1]);
  });

  it('a named location keeps its header above the block and hands on its known country', async () => {
    const savedIn = (country_code: string): LocationStore =>
      ({ get: () => ({ name: 'Beach', ...MIAMI.at, country_code }) }) as unknown as LocationStore;
    const args = { location_name: 'beach' };
    const abroad = answering(MIAMI);
    expect(await textOf(run11(args, abroad, savedIn('MX')))).toBe(await textOf(run10(args, savedIn('MX'))));
    expect(abroad.getPointData).not.toHaveBeenCalled();
    const named = await textOf(run11(args, answering(MIAMI), savedIn('US')));
    const block = blockOf(MIAMI, 'America/New_York');
    expect(named).toBe(withBlock(await textOf(run10(args, savedIn('US'))), block));
    // The place that the name gave stays first.
    expect(named.startsWith('**Location:** beach (25.7907, -80.1300)\n\n# Marine Conditions Report\n')).toBe(true);
  });

  it('London: no call, and the ten-argument text', async () => {
    const london = { latitude: 51.51, longitude: -0.13 };
    const source = answering(MIAMI);
    expect(await textOf(run11(london, source))).toBe(await textOf(run10(london)));
    expect(source.getPointData).not.toHaveBeenCalled();
  });

  it('a report that throws still throws, without waiting for the source', async () => {
    getMarine.mockRejectedValue(new Error('Open-Meteo down'));
    const source = sourceOf(async () => pointsOf(MIAMI), () => new Promise(() => {}));
    const waited = new Promise<string>((resolve) => setTimeout(() => resolve('still waiting'), 1000));
    await expect(Promise.race([run11(MIAMI.at, source), waited])).rejects.toThrow('Open-Meteo down');
    expect(source.getPointData).toHaveBeenCalledTimes(1);
  });
});

describe('a cold cache through the real NOAAService (G185)', () => {
  it.each([
    { path: 'Open-Meteo', beach: MIAMI, gridpointCalls: 0 },
    { path: 'NOAA gridpoint', beach: TAMPA_BAY, gridpointCalls: 1 }
  ])('$path: /points is asked once in the whole call', async ({ beach, gridpointCalls }) => {
    const service = new NOAAService();
    const urls: string[] = [];
    const adapter: AxiosAdapter = async (config) => {
      const url = config.url ?? '';
      urls.push(url);
      // Not in the same tick, so two callers at once would both miss the cache.
      await new Promise((resolve) => setImmediate(resolve));
      const body = (): unknown => {
        if (url.startsWith('/points/')) return pointsOf(beach, 'America/New_York');
        if (url.endsWith('/stations')) return stationsIn('America/New_York');
        if (url.startsWith('/gridpoints/')) return gridpointWithWaves();
        if (url === `/products/types/SRF/locations/${beach.office}`) {
          return { '@graph': [{ id: '22222222-2222-4222-8222-222222222222', issuanceTime: beach.text.issuanceTime }] };
        }
        if (url === '/products/22222222-2222-4222-8222-222222222222') return beach.text;
        throw new Error(`unexpected request: ${url}`);
      };
      return { data: body(), status: 200, statusText: 'OK', headers: {}, config };
    };
    (service as unknown as { client: { defaults: { adapter: AxiosAdapter } } }).client.defaults.adapter = adapter;

    const text = await textOf(
      handleGetMarineConditions(
        beach.at, service, openMeteo, {} as LocationStore, geocoding, coops, ndbc, seaLevel, waterTemp, waveBuoys, service
      )
    );
    expect(text).toContain(`\n\n${blockOf(beach, 'America/New_York')}\n\n`);
    expect(urls.filter((url) => url.startsWith('/points/'))).toHaveLength(1);
    expect(urls).toHaveLength(4 + gridpointCalls);
  });
});

describe('dispatch', () => {
  it("get_marine_conditions shows the block from the factory's own NOAAService", async () => {
    const stations = vi.spyOn(NOAAService.prototype, 'getStations').mockRejectedValue(new Error('no station coverage'));
    const points = vi.spyOn(NOAAService.prototype, 'getPointData').mockResolvedValue(pointsOf(MIAMI, 'America/New_York'));
    const text = vi.spyOn(NOAAService.prototype, 'getLatestTextProduct').mockResolvedValue(MIAMI.text);
    vi.spyOn(OpenMeteoService.prototype, 'getMarine').mockImplementation(async (lat, lon) => marineBody(lat, lon));
    vi.spyOn(OpenMeteoService.prototype, 'getSeaLevelAndTemperature').mockResolvedValue(SEA_BODY);
    vi.spyOn(CoopsService.prototype, 'getTideStations').mockResolvedValue({ stations: [], trimmed: false });
    vi.spyOn(CoopsService.prototype, 'getWaterLevelStations').mockResolvedValue({ stations: [], trimmed: false });
    vi.spyOn(CoopsService.prototype, 'getWaterTempStations').mockResolvedValue({ stations: [], trimmed: false });
    vi.spyOn(NdbcService.prototype, 'getLatestObservations').mockResolvedValue({ rows: [], trimmed: false });
    vi.spyOn(ImosService.prototype, 'getRecentWaves').mockResolvedValue([]);

    const dir = mkdtempSync(join(tmpdir(), 'weather-mcp-rip-current-'));
    const client = new Client({ name: 'marine-rip-current-test', version: '0.0.0' });
    try {
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const server = createWeatherServer({ locationStore: new LocationStore(join(dir, 'locations.json')) });
      await server.connect(serverTransport);
      await client.connect(clientTransport);

      const result = await client.callTool({ name: 'get_marine_conditions', arguments: { ...MIAMI.at } });
      const content = result.content as Array<{ type: string; text: string }>;
      expect(content[0].text).toContain(`\n\n${blockOf(MIAMI, 'America/New_York')}\n\n**Observation Time:**`);
      expect(result).not.toHaveProperty('isError');
      expect(points).toHaveBeenCalledTimes(1);
      expect(text).toHaveBeenCalledTimes(1);
      // The same instance as the station read, so its cache is shared.
      expect(points.mock.contexts[0]).toBe(stations.mock.contexts[0]);
    } finally {
      await client.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
