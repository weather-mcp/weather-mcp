/**
 * The per-day thermal-stress lines reach `get_forecast` and never `get_weather_summary`
 * (T4 of .devdocs/plan-forecast-thermal-stress-impl.md; G19, G93, G126, G158).
 *
 * Only the `get_forecast` arm of the dispatch passes `thermalStress: true` to
 * `handleGetForecast`; the summary calls the same handler without it. Both halves are driven
 * through the real MCP dispatch over `InMemoryTransport`, with the factory's own Open-Meteo
 * instance stubbed at the prototype. Assertions are on the hourly call and the rendered text,
 * never on argument positions (G93). `CACHE_ENABLED=false` (G158).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'thermal-stress-summary-absent-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
  process.env.CACHE_ENABLED = 'false';
});

import { createWeatherServer, clearServiceCaches } from '../../src/server/weatherServer.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { NOAAService } from '../../src/services/noaa.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { NominatimService } from '../../src/services/nominatim.js';
import { SpcService } from '../../src/services/spc.js';
import type { OpenMeteoForecastResponse } from '../../src/types/openmeteo.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';

const PHOENIX = { latitude: 33.45, longitude: -112.07 };
const HEAT_PREFIX = '🥵 **Heat stress (';

function hotForecast(): OpenMeteoForecastResponse {
  return {
    latitude: 33.45,
    longitude: -112.07,
    generationtime_ms: 0.1,
    utc_offset_seconds: -25200,
    timezone: 'America/Phoenix',
    timezone_abbreviation: 'MST',
    elevation: 330,
    daily: {
      time: ['2026-07-01'],
      temperature_2m_max: [95],
      temperature_2m_min: [75],
    },
  } as OpenMeteoForecastResponse;
}

function hotHours(): OpenMeteoForecastResponse {
  return {
    latitude: 33.45,
    longitude: -112.07,
    generationtime_ms: 0.1,
    utc_offset_seconds: -25200,
    timezone: 'America/Phoenix',
    timezone_abbreviation: 'MST',
    elevation: 330,
    hourly: {
      time: ['2026-07-01T15:00'],
      temperature_2m: [95],
      relative_humidity_2m: [60],
      wind_speed_10m: [5],
      is_day: [1],
      cloud_cover: [10],
    },
  } as unknown as OpenMeteoForecastResponse;
}

describe('thermal-stress lines: get_forecast only, never the summary (dispatch)', () => {
  let tempDir: string;
  let client: Client;
  let hoursSpy: ReturnType<typeof vi.spyOn>;
  let spcSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    clearServiceCaches();
    tempDir = mkdtempSync(join(tmpdir(), 'weather-mcp-thermal-summary-'));
    vi.spyOn(NominatimService.prototype, 'reverseCountry').mockResolvedValue('us');
    vi.spyOn(NOAAService.prototype, 'getAlerts').mockResolvedValue({ features: [] } as never);
    vi.spyOn(OpenMeteoService.prototype, 'getForecast').mockResolvedValue(hotForecast());
    hoursSpy = vi.spyOn(OpenMeteoService.prototype, 'getThermalStressHours').mockResolvedValue(hotHours());
    // get_forecast also resolves the SPC line; stub its seam so no request is attempted (G70).
    spcSpy = vi.spyOn(SpcService.prototype, 'getDayOutlook').mockResolvedValue({ features: [] } as never);

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createWeatherServer({
      locationStore: new LocationStore(join(tempDir, 'locations.json')),
    });
    await server.connect(serverTransport);
    client = new Client({ name: 'thermal-stress-summary-absent-test', version: '0.0.0' });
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
    return content.map(block => block.text).join('\n');
  }

  it('get_forecast renders the heat line and makes one hourly call (positive control)', async () => {
    const text = await call('get_forecast', { ...PHOENIX, source: 'openmeteo', days: 1 });

    expect(hoursSpy).toHaveBeenCalledTimes(1);
    expect(spcSpy).toHaveBeenCalledTimes(3);
    expect(text.split('\n').filter(l => l.startsWith(`- ${HEAT_PREFIX}`))).toHaveLength(1);
  });

  it('get_weather_summary renders no line and makes no hourly call', async () => {
    const forecastText = await call('get_forecast', { ...PHOENIX, source: 'openmeteo', days: 1 });
    expect(forecastText).toContain(HEAT_PREFIX);
    const callsBefore = hoursSpy.mock.calls.length;
    expect(callsBefore).toBe(1);

    const summary = await call('get_weather_summary', {
      ...PHOENIX,
      source: 'openmeteo',
      days: 1,
      include: ['forecast'],
    });

    expect(summary).toContain('# Weather Summary');
    expect(summary).toContain('High 95°F / Low 75°F');
    expect(summary).not.toContain('## forecast (unavailable)');
    expect(summary).not.toContain(HEAT_PREFIX);
    expect(summary).not.toContain('🥶');
    expect(hoursSpy.mock.calls.length).toBe(callsBefore);
  });
});
