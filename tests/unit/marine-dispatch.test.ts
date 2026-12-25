/**
 * Each service that `get_marine_conditions` needs arrives at its handler (T6 of
 * .devdocs/plan-untested-paths-impl.md; D6 of the design). The real server is called through an
 * in-memory client, with spies on the service prototypes. No assertion names the position of an
 * argument or reads source text (G93).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Pinned before the static imports below evaluate, which read them at load.
vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all';
  process.env.CACHE_ENABLED = 'false';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'marine-dispatch-test';
  process.env.WEATHER_LIGHTNING_PREWARM = 'false';
  process.env.WEATHER_DEFAULT_LOCATION = '';
});

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createWeatherServer } from '../../src/server/weatherServer.js';
import { CoopsService } from '../../src/services/coops.js';
import { GeocodingService } from '../../src/services/geocoding.js';
import { ImosService } from '../../src/services/imos.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { NdbcService } from '../../src/services/ndbc.js';
import { NOAAService, NWS_PRODUCT_NOT_PUBLISHED } from '../../src/services/noaa.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { GridpointResponse, PointsResponse, StationCollectionResponse } from '../../src/types/noaa.js';
import type { OpenMeteoMarineResponse } from '../../src/types/openmeteo.js';

const BOSTON = { latitude: 42.36, longitude: -71.05 };
const LAKE_MICHIGAN = { latitude: 41.9, longitude: -87.5 };
const OFF_SYDNEY = { latitude: -33.9, longitude: 151.4 };
const STATION = { id: '8443970', name: 'Boston', lat: BOSTON.latitude, lng: BOSTON.longitude, greatlakes: false };

let tempDir: string;
let client: Client;
let store: LocationStore;

function spyOnServices() {
  vi.spyOn(NOAAService.prototype, 'getStations').mockResolvedValue({
    features: [{ properties: { timeZone: 'America/New_York' } }]
  } as unknown as StationCollectionResponse);
  vi.spyOn(NOAAService.prototype, 'getPointData').mockResolvedValue({
    properties: { cwa: 'BOX', type: 'land', forecastZone: 'https://api.weather.gov/zones/forecast/MAZ015' }
  } as unknown as PointsResponse);
  const index = { stations: [STATION], trimmed: false };
  vi.spyOn(CoopsService.prototype, 'getTideStations').mockResolvedValue(index);
  vi.spyOn(CoopsService.prototype, 'getWaterLevelStations').mockResolvedValue(index);
  vi.spyOn(CoopsService.prototype, 'getWaterTempStations').mockResolvedValue({
    stations: [{ ...STATION, waterTempSensor: 'active' as const }],
    trimmed: false
  });
  vi.spyOn(CoopsService.prototype, 'getLatestWaterLevel').mockResolvedValue({ kind: 'no-data' });
  return {
    productText: vi.spyOn(NOAAService.prototype, 'getLatestTextProduct').mockResolvedValue(NWS_PRODUCT_NOT_PUBLISHED),
    marine: vi.spyOn(OpenMeteoService.prototype, 'getMarine').mockImplementation(
      async (latitude, longitude) =>
        ({
          latitude,
          longitude,
          utc_offset_seconds: 0,
          timezone: 'UTC',
          current: { time: '2026-12-21T04:00', interval: 3600, wave_height: 1.4, wave_direction: 160, wave_period: 9 }
        }) as OpenMeteoMarineResponse
    ),
    seaLevel: vi.spyOn(OpenMeteoService.prototype, 'getSeaLevelAndTemperature').mockResolvedValue({
      current: { time: '2026-12-21T09:00', sea_surface_temperature: 21.2 }
    }),
    tides: vi.spyOn(CoopsService.prototype, 'getTidePredictions').mockResolvedValue({ kind: 'no-data' }),
    waterTemperature: vi.spyOn(CoopsService.prototype, 'getLatestWaterTemperature').mockResolvedValue({ kind: 'no-data' }),
    buoys: vi.spyOn(NdbcService.prototype, 'getLatestObservations').mockResolvedValue({ rows: [], trimmed: false }),
    waveBuoys: vi.spyOn(ImosService.prototype, 'getRecentWaves').mockResolvedValue([])
  };
}

beforeEach(async () => {
  tempDir = mkdtempSync(join(tmpdir(), 'weather-mcp-marine-dispatch-'));
  store = new LocationStore(join(tempDir, 'locations.json'));
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await createWeatherServer({ locationStore: store }).connect(serverTransport);
  client = new Client({ name: 'marine-dispatch-test', version: '0.0.0' });
  await client.connect(clientTransport);
});
afterEach(async () => {
  await client.close();
  vi.restoreAllMocks();
  rmSync(tempDir, { recursive: true, force: true });
});

type Place = { latitude: number; longitude: number } | { location_name: string } | { city_name: string };

async function marineAt(place: Place): Promise<void> {
  const result = await client.callTool({ name: 'get_marine_conditions', arguments: { ...place } });
  expect(result.isError).toBeUndefined();
}

describe('get_marine_conditions receives each of its services', () => {
  it('asks CO-OPS, NDBC, Open-Meteo and the NWS for a point at Boston', async () => {
    const spies = spyOnServices();

    await marineAt(BOSTON);

    expect(spies.tides.mock.calls.map(call => call[0])).toEqual([STATION.id]);
    expect(spies.waterTemperature.mock.calls.map(call => call[0])).toEqual([STATION.id]);
    expect(spies.buoys).toHaveBeenCalledTimes(1);
    expect(spies.marine.mock.calls.map(call => call.slice(0, 2))).toEqual([[BOSTON.latitude, BOSTON.longitude]]);
    expect(spies.seaLevel.mock.calls.map(call => call.slice(0, 2))).toEqual([[BOSTON.latitude, BOSTON.longitude]]);
    expect(spies.productText.mock.calls.map(call => call.slice(0, 2))).toEqual([['SRF', 'BOX']]);
    expect(spies.waveBuoys).not.toHaveBeenCalled();
  });

  it('asks IMOS, and no NWS text product, for a point off Sydney', async () => {
    const spies = spyOnServices();

    await marineAt(OFF_SYDNEY);

    expect(spies.waveBuoys).toHaveBeenCalledTimes(1);
    expect(spies.productText).not.toHaveBeenCalled();
  });

  it('answers a Lake Michigan point from the NWS gridpoint, not from Open-Meteo', async () => {
    const spies = spyOnServices();
    const validTime = `${new Date(Date.now() - 3_600_000).toISOString()}/P1D`;
    const gridpoint = vi.spyOn(NOAAService.prototype, 'getGridpointDataByCoordinates').mockResolvedValue({
      properties: {
        updateTime: new Date().toISOString(),
        waveHeight: { uom: 'wmoUnit:m', values: [{ validTime, value: 0.6 }] },
        wavePeriod: { uom: 'nwsUnit:s', values: [{ validTime, value: 4 }] }
      }
    } as unknown as GridpointResponse);

    await marineAt(LAKE_MICHIGAN);

    expect(gridpoint.mock.calls.map(call => call.slice(0, 2))).toEqual([
      [LAKE_MICHIGAN.latitude, LAKE_MICHIGAN.longitude]
    ]);
    expect(spies.marine).not.toHaveBeenCalled();
  });

  it('reads a saved name from the store, and asks the geocoder for a city', async () => {
    const spies = spyOnServices();
    const geocode = vi.spyOn(GeocodingService.prototype, 'geocode').mockResolvedValue([
      { name: 'Sydney', ...OFF_SYDNEY, display_name: 'Sydney, Australia' }
    ] as unknown as Awaited<ReturnType<GeocodingService['geocode']>>);
    store.set('harbour', { name: 'Boston Harbor', ...BOSTON });

    await marineAt({ location_name: 'harbour' });
    expect(spies.marine.mock.calls.map(call => call.slice(0, 2))).toEqual([[BOSTON.latitude, BOSTON.longitude]]);
    expect(geocode).not.toHaveBeenCalled();

    spies.marine.mockClear();
    await marineAt({ city_name: 'Sydney' });
    expect(geocode.mock.calls.map(call => call[0])).toEqual(['Sydney']);
    expect(spies.marine.mock.calls.map(call => call.slice(0, 2))).toEqual([[OFF_SYDNEY.latitude, OFF_SYDNEY.longitude]]);
  });
});
