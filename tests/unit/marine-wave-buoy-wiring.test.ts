/**
 * The Australian wave buoy part through `get_marine_conditions` (plan-pacific-marine-observations
 * T4): the handler's tenth argument, and the dispatch that supplies it.
 *
 * The part itself is pinned in `marine-observed-wave-buoy.test.ts`. This file pins the wiring: the
 * report outside the observed section does not change, a point outside the request box asks nothing,
 * and the factory's own `ImosService` reaches the handler through a real MCP client.
 *
 * Assertions about the section read the section parsed out of the report first (G96). No helper
 * defaults the wave-buoy source (G95). The system time is pinned to the fixture's capture.
 */

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';

// Pinned before the static imports below evaluate (G61). The caches are off because
// clearServiceCaches() reaches only NOAA and Open-Meteo (G158).
vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all';
  process.env.CACHE_ENABLED = 'false';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'marine-wave-buoy-wiring-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
});

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { handleGetMarineConditions } from '../../src/handlers/marineConditionsHandler.js';
import type { ModelledWaterSource } from '../../src/handlers/modelledWaterSection.js';
import type { ObservedWaterTempSource, ObservedWaveBuoySource } from '../../src/handlers/observedWaterSection.js';
import { createWeatherServer } from '../../src/server/weatherServer.js';
import { CoopsService } from '../../src/services/coops.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import { ImosService } from '../../src/services/imos.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { NdbcService } from '../../src/services/ndbc.js';
import { NOAAService } from '../../src/services/noaa.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { GridpointResponse } from '../../src/types/noaa.js';
import type { OpenMeteoMarineResponse, OpenMeteoSeaLevelResponse } from '../../src/types/openmeteo.js';
import { parseImosWaves, type ImosWaveRow } from '../../src/utils/imosBuoys.js';

// ---------------------------------------------------------------------------
// Clock, points and bodies
// ---------------------------------------------------------------------------

const HOUR = 3_600_000;
/** The fixture's capture time; the buoys' newest rows are 18:00Z and 18:30Z. */
const NOW = Date.UTC(2026, 11, 12, 20, 14);

const ROWS: ImosWaveRow[] = parseImosWaves(
  JSON.parse(readFileSync(new URL('../fixtures/imos/recent-waves.json', import.meta.url), 'utf8'))
);

interface Point {
  latitude: number;
  longitude: number;
}
const SYDNEY: Point = { latitude: -33.87, longitude: 151.21 };
/** The NOAA gridpoint path when a gridpoint is supplied. */
const LAKE_MICHIGAN: Point = { latitude: 41.9, longitude: -87.5 };
const SAN_FRANCISCO: Point = { latitude: 37.8, longitude: -122.45 };
/** Near the Mooloolaba buoy. The dispatch case only. */
const MOOLOOLABA: Point = { latitude: -26.6, longitude: 153.15 };

const OBSERVED_HEADING = '## 🌊 Observed Water Levels, Tides and Buoys';
const MODELLED_HEADING = '## 🌊 Modelled Tide and Sea Temperature';
const OLD_INTRO = '*Observed and preliminary data from NOAA CO-OPS and NDBC — not for navigation.*';
const NEW_INTRO =
  '*Observed and preliminary data from NOAA CO-OPS, NOAA NDBC and Australian wave buoys (IMOS/AODN) — not for navigation.*';
const BUOY_HEADING = '### Wave buoy (Australia)';
const FAILURE_LINE = 'Australian wave buoy readings could not be retrieved.';

function marineBody(latitude: number, longitude: number): OpenMeteoMarineResponse {
  return {
    latitude,
    longitude,
    generationtime_ms: 0.5,
    utc_offset_seconds: 39600,
    timezone: 'Australia/Sydney',
    timezone_abbreviation: 'X',
    elevation: 0,
    current: { time: '2026-12-13T07:00', interval: 3600, wave_height: 1.4, wave_direction: 160, wave_period: 9 }
  } as OpenMeteoMarineResponse;
}

/** Sea temperature only, so a modelled section follows the observed one. */
const SEA_BODY: OpenMeteoSeaLevelResponse = {
  current: { time: '2026-12-12T20:00', sea_surface_temperature: 21.2 }
};

function gridpointWithWaves(): GridpointResponse {
  const interval = `${new Date(NOW - HOUR).toISOString()}/P1D`;
  return {
    properties: {
      updateTime: '2026-12-12T19:00:00Z',
      waveHeight: { uom: 'wmoUnit:m', values: [{ validTime: interval, value: 0.6 }] },
      wavePeriod: { uom: 'nwsUnit:s', values: [{ validTime: interval, value: 4 }] }
    }
  } as unknown as GridpointResponse;
}

// ---------------------------------------------------------------------------
// Handler stubs: the NOAA lists are read and empty, so the four NOAA parts give the coverage line
// ---------------------------------------------------------------------------

const getStations = vi.fn<NOAAService['getStations']>();
const getGridpoint = vi.fn<NOAAService['getGridpointDataByCoordinates']>();
const getMarine = vi.fn<OpenMeteoService['getMarine']>();
const noaa = { getStations, getGridpointDataByCoordinates: getGridpoint } as unknown as NOAAService;
const openMeteo = { getMarine } as unknown as OpenMeteoService;
const store = {} as LocationStore;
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

interface WaveStub {
  getRecentWaves: Mock<ObservedWaveBuoySource['getRecentWaves']>;
}
function waves(impl: ObservedWaveBuoySource['getRecentWaves']): WaveStub {
  return { getRecentWaves: vi.fn<ObservedWaveBuoySource['getRecentWaves']>(impl) };
}

/** The call as it was before the part: nine arguments. */
function run9(at: Point): ReturnType<typeof handleGetMarineConditions> {
  return handleGetMarineConditions(at, noaa, openMeteo, store, geocoding, coops, ndbc, seaLevel, waterTemp);
}
function run10(at: Point, source: ObservedWaveBuoySource): ReturnType<typeof handleGetMarineConditions> {
  return handleGetMarineConditions(at, noaa, openMeteo, store, geocoding, coops, ndbc, seaLevel, waterTemp, source);
}

/** Split a report at its one observed and its one modelled heading. Throws on any other shape (G96). */
function split(text: string): { above: string; observed: string; below: string } {
  const [above, rest, ...more] = text.split(`${OBSERVED_HEADING}\n`);
  const tail = rest?.split(`${MODELLED_HEADING}\n`);
  if (above === undefined || more.length > 0 || tail?.length !== 2) {
    throw new Error(`expected one observed section, then one modelled section, in:\n${text}`);
  }
  return { above, observed: tail[0] as string, below: tail[1] as string };
}

/** Collect unhandled rejections while `body` runs, and for a short time after it. */
async function unhandledDuring(body: () => Promise<void>): Promise<unknown[]> {
  const seen: unknown[] = [];
  const listener = (reason: unknown): void => {
    seen.push(reason);
  };
  process.on('unhandledRejection', listener);
  try {
    await body();
    await new Promise((resolve) => setTimeout(resolve, 30));
  } finally {
    process.off('unhandledRejection', listener);
  }
  return seen;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.setSystemTime(NOW);
  getStations.mockRejectedValue(new Error('no station coverage'));
  getGridpoint.mockRejectedValue(new Error('no gridpoint'));
  getMarine.mockImplementation(async (lat, lon) => marineBody(lat, lon));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('handler: the tenth argument', () => {
  it('Sydney: only the observed section differs from the nine-argument report', async () => {
    const source = waves(async () => ROWS);
    const before = split((await run9(SYDNEY)).content[0].text);
    const after = split((await run10(SYDNEY, source)).content[0].text);

    // Both reports rendered: an equality of two blanks would prove nothing (G10).
    expect(before.above).toContain('# Marine Conditions Report');
    expect(before.above).toContain('**Significant Wave Height:** 1.4m');
    expect(before.below).toContain('21.2°C');
    expect(after.above).toBe(before.above);
    expect(after.below).toBe(before.below);

    expect(before.observed.startsWith(`${OLD_INTRO}\n`)).toBe(true);
    expect(before.observed).not.toContain(BUOY_HEADING);
    expect(after.observed.startsWith(`${NEW_INTRO}\n`)).toBe(true);
    expect(after.observed.split('\n').filter((l) => l.startsWith('### '))).toEqual([BUOY_HEADING]);
    expect(after.observed).toContain('- **Station:** Sydney, 20.6 km (12.8 mi) NE of this point\n');
    expect(after.observed).toContain('- **Waves:** height 1.1m (3.6ft), peak period 12.1s, from SSE (168°)\n');

    expect(source.getRecentWaves).toHaveBeenCalledTimes(1);
    expect(source.getRecentWaves).toHaveBeenCalledWith(NOW);
  });

  it('a buoy failure is one stated line, and the result carries no isError', async () => {
    const source = waves(async () => {
      throw new Error('down');
    });
    const result = await run10(SYDNEY, source);
    expect(split(result.content[0].text).observed).toContain(`${BUOY_HEADING}\n${FAILURE_LINE}\n`);
    expect(result).not.toHaveProperty('isError');
  });

  it('a model failure rejects without waiting for a buoy request that never settles', async () => {
    getMarine.mockRejectedValue(new Error('Open-Meteo down'));
    const source = waves(() => new Promise<ImosWaveRow[]>(() => {}));
    const waited = new Promise<string>((resolve) => setTimeout(() => resolve('still waiting'), 1000));
    await expect(Promise.race([run10(SYDNEY, source), waited])).rejects.toThrow('Open-Meteo down');
    expect(source.getRecentWaves).toHaveBeenCalledTimes(1);
  });

  it('a buoy request that fails after a model failure leaves no unhandled rejection', async () => {
    getMarine.mockRejectedValue(new Error('Open-Meteo down'));
    const source = waves(
      () => new Promise<ImosWaveRow[]>((_, reject) => setTimeout(() => reject(new Error('late')), 5))
    );
    const unhandled = await unhandledDuring(async () => {
      await expect(run10(SYDNEY, source)).rejects.toThrow('Open-Meteo down');
    });
    expect(source.getRecentWaves).toHaveBeenCalledTimes(1);
    expect(unhandled).toEqual([]);
  });

  it('Lake Michigan on the NOAA path: no buoy request, and the nine-argument text', async () => {
    getGridpoint.mockResolvedValue(gridpointWithWaves());
    const source = waves(async () => ROWS);
    const text = (await run10(LAKE_MICHIGAN, source)).content[0].text;
    expect(text).toMatch(/^# Marine Conditions Report - Lake Michigan/m);
    expect(getMarine).not.toHaveBeenCalled();
    expect(split(text).observed.startsWith(`${OLD_INTRO}\n`)).toBe(true);
    expect(text).toBe((await run9(LAKE_MICHIGAN)).content[0].text);
    expect(source.getRecentWaves).not.toHaveBeenCalled();
  });

  it('San Francisco on the Open-Meteo path: no buoy request, and the nine-argument text', async () => {
    const source = waves(async () => ROWS);
    const text = (await run10(SAN_FRANCISCO, source)).content[0].text;
    expect(getMarine).toHaveBeenCalledTimes(1);
    expect(split(text).observed.startsWith(`${OLD_INTRO}\n`)).toBe(true);
    expect(text).toBe((await run9(SAN_FRANCISCO)).content[0].text);
    expect(source.getRecentWaves).not.toHaveBeenCalled();
  });
});

describe('dispatch', () => {
  it("get_marine_conditions shows the buoy from the factory's own ImosService", async () => {
    vi.spyOn(NOAAService.prototype, 'getStations').mockRejectedValue(new Error('no station coverage'));
    vi.spyOn(OpenMeteoService.prototype, 'getMarine').mockImplementation(async (lat, lon) => marineBody(lat, lon));
    vi.spyOn(OpenMeteoService.prototype, 'getSeaLevelAndTemperature').mockResolvedValue(SEA_BODY);
    vi.spyOn(CoopsService.prototype, 'getTideStations').mockResolvedValue({ stations: [], trimmed: false });
    vi.spyOn(CoopsService.prototype, 'getWaterLevelStations').mockResolvedValue({ stations: [], trimmed: false });
    vi.spyOn(CoopsService.prototype, 'getWaterTempStations').mockResolvedValue({ stations: [], trimmed: false });
    vi.spyOn(NdbcService.prototype, 'getLatestObservations').mockResolvedValue({ rows: [], trimmed: false });
    const imos = vi.spyOn(ImosService.prototype, 'getRecentWaves').mockResolvedValue(ROWS);

    const dir = mkdtempSync(join(tmpdir(), 'weather-mcp-wave-buoy-'));
    const client = new Client({ name: 'marine-wave-buoy-wiring-test', version: '0.0.0' });
    try {
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const server = createWeatherServer({ locationStore: new LocationStore(join(dir, 'locations.json')) });
      await server.connect(serverTransport);
      await client.connect(clientTransport);

      const result = await client.callTool({ name: 'get_marine_conditions', arguments: { ...MOOLOOLABA } });
      const content = result.content as Array<{ type: string; text: string }>;
      const { observed } = split(content[0].text);

      expect(imos).toHaveBeenCalledTimes(1);
      expect(result).not.toHaveProperty('isError');
      expect(observed.startsWith(`${NEW_INTRO}\n`)).toBe(true);
      expect(observed).toContain(`${BUOY_HEADING}\n- **Station:** Mooloolaba, `);
      expect(observed).toContain('- **Waves:** height 0.7m (2.3ft), peak period 14.3s, from SE (136°)\n');
    } finally {
      await client.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
