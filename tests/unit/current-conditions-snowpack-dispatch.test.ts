/**
 * The SNOTEL snowpack section reaches `get_current_conditions` and never
 * `get_weather_summary` (T4 of .devdocs/plan-snotel-snowpack-impl.md; G19, G93,
 * G126, G158).
 *
 * The service is wired by injection: only the `get_current_conditions` arm
 * passes `snotelService`, as the handler's 11th argument. The summary calls the
 * same handler with fewer positionals, so the slot is `undefined` there by
 * construction. This file proves both halves through the real MCP dispatch over
 * `InMemoryTransport`, with the factory's own SnotelService stubbed at the
 * prototype.
 *
 * `CACHE_ENABLED='false'` (G158): `clearServiceCaches()` clears only NOAA and
 * Open-Meteo, so the factory's other caches would otherwise carry answers
 * between tests.
 */

import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'snowpack-dispatch-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
  process.env.CACHE_ENABLED = 'false';
});

import { createWeatherServer, clearServiceCaches } from '../../src/server/weatherServer.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { NOAAService } from '../../src/services/noaa.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { NominatimService } from '../../src/services/nominatim.js';
import { SnotelService } from '../../src/services/snotel.js';
import { parseSnotelData, parseSnotelStations } from '../../src/utils/snowpack.js';
import type { OpenMeteoForecastResponse } from '../../src/types/openmeteo.js';
import type { ObservationResponse, StationCollectionResponse } from '../../src/types/noaa.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url)), 'utf8'));
}

const STATIONS = parseSnotelStations(fixture('snotel-stations-20261129.json'));
const COPPER = parseSnotelData(fixture('snotel-data-415-CO-20261129.json'), '415:CO:SNTL')!;

const BRECK = { latitude: 39.4817, longitude: -106.0384 };
const CHICAGO = { latitude: 41.8781, longitude: -87.6298 };

const HEADING = '## Mountain Snowpack (SNOTEL)';

function observation(): ObservationResponse {
  return {
    properties: {
      '@id': 'https://api.weather.gov/stations/KLXV/observations/x',
      '@type': 'wx:ObservationStation',
      elevation: { unitCode: 'wmoUnit:m', value: 3026 },
      station: 'https://api.weather.gov/stations/KLXV',
      timestamp: new Date().toISOString(),
      textDescription: 'Clear',
      temperature: { unitCode: 'wmoUnit:degC', value: -2 },
      dewpoint: { unitCode: 'wmoUnit:degC', value: -10 },
      windDirection: { unitCode: 'wmoUnit:degree_(angle)', value: 270 },
      windSpeed: { unitCode: 'wmoUnit:km_h-1', value: 10 },
      relativeHumidity: { unitCode: 'wmoUnit:percent', value: 50 },
    },
  } as unknown as ObservationResponse;
}

function noaaStations(): StationCollectionResponse {
  return {
    type: 'FeatureCollection',
    features: [
      {
        properties: {
          '@id': 'https://api.weather.gov/stations/KLXV',
          '@type': 'wx:ObservationStation',
          elevation: { unitCode: 'wmoUnit:m', value: 3026 },
          stationIdentifier: 'KLXV',
          name: 'Leadville Lake County',
          timeZone: 'America/Denver',
        },
      },
    ],
  } as unknown as StationCollectionResponse;
}

function openMeteoForecast(): OpenMeteoForecastResponse {
  return {
    latitude: 39.48,
    longitude: -106.04,
    generationtime_ms: 0.1,
    utc_offset_seconds: -25200,
    timezone: 'America/Denver',
    timezone_abbreviation: 'MST',
    elevation: 2926,
    daily: {
      time: ['2026-11-30', '2026-12-01'],
      temperature_2m_max: [32, 30],
      temperature_2m_min: [10, 8],
    },
  } as unknown as OpenMeteoForecastResponse;
}

describe('SNOTEL snowpack: get_current_conditions only, never the summary (dispatch)', () => {
  let tempDir: string;
  let client: Client;
  let stationsSpy: ReturnType<typeof vi.spyOn>;
  let dataSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    clearServiceCaches();
    tempDir = mkdtempSync(join(tmpdir(), 'weather-mcp-snowpack-'));

    // Every NOAA and Open-Meteo method fails fast unless a stub below answers it, so
    // the summary's forecast section never waits on a retry against the offline guard.
    for (const proto of [NOAAService.prototype, OpenMeteoService.prototype] as object[]) {
      for (const name of Object.getOwnPropertyNames(proto)) {
        const member = (proto as Record<string, unknown>)[name];
        if (name !== 'constructor' && typeof member === 'function') {
          const spy = vi.spyOn(proto as Record<string, () => unknown>, name) as unknown as {
            mockRejectedValue: (error: Error) => unknown;
          };
          spy.mockRejectedValue(new Error('offline'));
        }
      }
    }
    vi.spyOn(NominatimService.prototype, 'reverseCountry').mockResolvedValue('us');
    vi.spyOn(NOAAService.prototype, 'getStations').mockResolvedValue(noaaStations());
    vi.spyOn(NOAAService.prototype, 'getLatestObservation').mockResolvedValue(observation());
    vi.spyOn(NOAAService.prototype, 'getAlerts').mockResolvedValue({ features: [] } as never);
    vi.spyOn(NOAAService.prototype, 'getGridpointDataByCoordinates').mockRejectedValue(new Error('not needed'));
    vi.spyOn(OpenMeteoService.prototype, 'getForecast').mockResolvedValue(openMeteoForecast());
    stationsSpy = vi.spyOn(SnotelService.prototype, 'getStations').mockResolvedValue(STATIONS);
    dataSpy = vi.spyOn(SnotelService.prototype, 'getSiteData').mockResolvedValue(COPPER);

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createWeatherServer({
      locationStore: new LocationStore(join(tempDir, 'locations.json')),
    });
    await server.connect(serverTransport);
    client = new Client({ name: 'snowpack-dispatch-test', version: '0.0.0' });
    await client.connect(clientTransport);
  });

  afterEach(async () => {
    await client.close();
    vi.restoreAllMocks();
    clearServiceCaches();
    rmSync(tempDir, { recursive: true, force: true });
  });

  async function call(name: string, args: Record<string, unknown>): Promise<string> {
    const result = await client.callTool({ name, arguments: args });
    const content = result.content as Array<{ type: string; text: string }>;
    return content.map((block) => block.text).join('\n');
  }

  it('get_current_conditions at Breckenridge renders the section', async () => {
    const text = await call('get_current_conditions', { ...BRECK, source: 'noaa' });

    expect(text).toContain(HEADING);
    expect(text).toContain('**Copper Mountain SNOTEL**');
    expect(stationsSpy).toHaveBeenCalledTimes(1);
    expect(dataSpy).toHaveBeenCalledTimes(1);
  });

  it('get_current_conditions at Chicago makes no SNOTEL call', async () => {
    const text = await call('get_current_conditions', { ...CHICAGO, source: 'noaa' });

    expect(text).not.toContain(HEADING);
    expect(stationsSpy).not.toHaveBeenCalled();
    expect(dataSpy).not.toHaveBeenCalled();
  });

  it('get_weather_summary at Breckenridge with default sections makes no SNOTEL call', async () => {
    const summary = await call('get_weather_summary', { ...BRECK });

    expect(summary).toContain('# Weather Summary');
    expect(summary).not.toContain(HEADING);
    expect(stationsSpy).not.toHaveBeenCalled();
    expect(dataSpy).not.toHaveBeenCalled();
  });

  it('get_weather_summary with include naming current makes no SNOTEL call', async () => {
    const summary = await call('get_weather_summary', { ...BRECK, include: ['current'] });

    expect(summary).toContain('# Weather Summary');
    expect(summary).not.toContain('## current (unavailable)');
    expect(summary).not.toContain(HEADING);
    expect(stationsSpy).not.toHaveBeenCalled();
    expect(dataSpy).not.toHaveBeenCalled();
  });
});
