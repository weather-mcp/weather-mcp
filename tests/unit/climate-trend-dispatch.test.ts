/**
 * get_climate_trend through the real MCP dispatch over `InMemoryTransport` (T5 of
 * .devdocs/plan-observed-climate-trend-impl.md; G19, G21, G67, G70, G158).
 *
 * The tool is in the `full` and `all` presets only. `toolConfig` parses ENABLED_TOOLS once,
 * at import (src/config/tools.ts), so each row builds its own module epoch: `setup()` sets
 * the variable, calls `vi.resetModules()`, then imports the factory, every service class it
 * spies and the error module in that same epoch, so the spies sit on the prototypes the fresh
 * factory uses and the RateLimitError is the class the fresh dispatch recognises (G21).
 *
 * `OpenMeteoService.prototype.getClimateTrendTable` is spied at the factory's prototype (G70);
 * its call count is the positive control. `CACHE_ENABLED='false'` (G158). The summary row keeps
 * the real factory and sub-handlers, with the NOAA calls of its three default sections answered
 * offline, and proves those sections ran before it asserts zero climate-trend calls (G19).
 *
 * Clock (G67): Date is frozen at 2026-12-07T18:00Z, so the last complete year is 2025, the last
 * row of tests/fixtures/climate-trend/nyc-era5-annual.json, and the start_year maximum is 1996.
 */

import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, beforeAll, afterEach, vi, type MockInstance } from 'vitest';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { AnnualClimateTable } from '../../src/utils/climateTrend.js';
import type { ObservationResponse, StationCollectionResponse } from '../../src/types/noaa.js';

vi.hoisted(() => {
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'climate-trend-dispatch-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
  process.env.CACHE_ENABLED = 'false';
});

interface FixtureRow { year: number; temp_mean_c: number; precip_total_mm: number }
const FIXTURE = JSON.parse(
  readFileSync(fileURLToPath(new URL('../fixtures/climate-trend/nyc-era5-annual.json', import.meta.url)), 'utf8')
) as { rows: FixtureRow[] };

function nycTable(): AnnualClimateTable {
  return {
    lastYear: 2025,
    rows: FIXTURE.rows.map((r) => ({ year: r.year, tempMeanC: r.temp_mean_c, precipTotalMm: r.precip_total_mm })),
    incompleteYears: { temperature: [], precipitation: [] }
  };
}

const NOW = Date.UTC(2026, 11, 7, 18, 0, 0);
const NYC = { latitude: 40.7128, longitude: -74.006 };

const HEADINGS = ['## Temperature (annual mean)', '## Precipitation (annual total)'];

const PROPERTY_NAMES = [
  'city_name',
  'latitude',
  'location_name',
  'longitude',
  'precipitation_unit',
  'start_year',
  'temperature_unit',
  'units'
];

function observation(): ObservationResponse {
  return {
    properties: {
      '@id': 'https://api.weather.gov/stations/KNYC/observations/x',
      '@type': 'wx:ObservationStation',
      elevation: { unitCode: 'wmoUnit:m', value: 40 },
      station: 'https://api.weather.gov/stations/KNYC',
      timestamp: new Date(NOW - 20 * 60 * 1000).toISOString(),
      textDescription: 'Cloudy',
      temperature: { unitCode: 'wmoUnit:degC', value: 4 },
      dewpoint: { unitCode: 'wmoUnit:degC', value: -2 },
      windDirection: { unitCode: 'wmoUnit:degree_(angle)', value: 0 },
      windSpeed: { unitCode: 'wmoUnit:km_h-1', value: 0 },
      relativeHumidity: { unitCode: 'wmoUnit:percent', value: 65 }
    }
  } as unknown as ObservationResponse;
}

function noaaStations(): StationCollectionResponse {
  return {
    type: 'FeatureCollection',
    features: [
      {
        properties: {
          '@id': 'https://api.weather.gov/stations/KNYC',
          '@type': 'wx:ObservationStation',
          elevation: { unitCode: 'wmoUnit:m', value: 40 },
          stationIdentifier: 'KNYC',
          name: 'New York City, Central Park',
          timeZone: 'America/New_York'
        }
      }
    ]
  } as unknown as StationCollectionResponse;
}

function noaaForecast(): unknown {
  return {
    properties: {
      updateTime: '2026-12-07T10:00:00-05:00',
      generatedAt: '2026-12-07T10:00:00-05:00',
      elevation: { unitCode: 'wmoUnit:m', value: 40 },
      periods: [
        {
          number: 1,
          name: 'This Afternoon',
          startTime: '2026-12-07T13:00:00-05:00',
          endTime: '2026-12-07T18:00:00-05:00',
          isDaytime: true,
          temperature: 40,
          temperatureUnit: 'F',
          temperatureTrend: null,
          probabilityOfPrecipitation: { unitCode: 'wmoUnit:percent', value: null },
          windSpeed: '5 mph',
          windDirection: 'N',
          icon: '',
          shortForecast: 'Cloudy',
          detailedForecast: 'Cloudy, with a high near 40.'
        }
      ]
    }
  };
}

interface Harness {
  client: Client;
  trend: MockInstance;
  sections: { observation: MockInstance; forecast: MockInstance; alerts: MockInstance };
}

interface SetupOptions {
  rateLimited?: boolean;
}

const ORIGINAL_ENABLED_TOOLS = process.env.ENABLED_TOOLS;
let tempDir: string | undefined;
let harness: Harness | undefined;

/**
 * One module epoch per ENABLED_TOOLS value: the env first, then `vi.resetModules()`, then
 * the factory, every spied class and the error module imported together, then the spies,
 * then the client.
 */
async function setup(enabledTools: string, options: SetupOptions = {}): Promise<Harness> {
  process.env.ENABLED_TOOLS = enabledTools;
  vi.resetModules();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);

  const { createWeatherServer } = await import('../../src/server/weatherServer.js');
  const { LocationStore } = await import('../../src/services/locationStore.js');
  const { NOAAService } = await import('../../src/services/noaa.js');
  const { OpenMeteoService } = await import('../../src/services/openmeteo.js');
  const { NominatimService } = await import('../../src/services/nominatim.js');
  const { RateLimitError } = await import('../../src/errors/ApiError.js');
  const { CLIMATE_TREND_RATE_LIMIT_MESSAGE } = await import('../../src/utils/climateTrend.js');

  // Every NOAA and Open-Meteo method fails fast unless a stub below answers it, so no
  // summary section waits on a retry against the offline guard.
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
  const observationSpy = vi.spyOn(NOAAService.prototype, 'getLatestObservation').mockResolvedValue(observation());
  const alertsSpy = vi.spyOn(NOAAService.prototype, 'getAlerts').mockResolvedValue({ features: [] } as never);
  vi.spyOn(NOAAService.prototype, 'getPointData').mockResolvedValue({
    properties: { gridId: 'OKX', gridX: 33, gridY: 35, cwa: 'OKX', timeZone: 'America/New_York' }
  } as never);
  const forecastSpy = vi.spyOn(NOAAService.prototype, 'getForecast').mockResolvedValue(noaaForecast() as never);

  const trend = vi.spyOn(OpenMeteoService.prototype, 'getClimateTrendTable');
  if (options.rateLimited === true) {
    trend.mockRejectedValue(new RateLimitError('OpenMeteo', CLIMATE_TREND_RATE_LIMIT_MESSAGE));
  } else {
    trend.mockResolvedValue(nycTable());
  }

  tempDir = mkdtempSync(join(tmpdir(), 'weather-mcp-climate-trend-'));
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createWeatherServer({ locationStore: new LocationStore(join(tempDir, 'locations.json')) });
  await server.connect(serverTransport);
  const client = new Client({ name: 'climate-trend-dispatch-test', version: '0.0.0' });
  await client.connect(clientTransport);

  harness = {
    client,
    trend,
    sections: { observation: observationSpy, forecast: forecastSpy, alerts: alertsSpy }
  };
  return harness;
}

afterEach(async () => {
  await harness?.client.close();
  harness = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
  if (tempDir !== undefined) {
    rmSync(tempDir, { recursive: true, force: true });
    tempDir = undefined;
  }
  if (ORIGINAL_ENABLED_TOOLS === undefined) {
    delete process.env.ENABLED_TOOLS;
  } else {
    process.env.ENABLED_TOOLS = ORIGINAL_ENABLED_TOOLS;
  }
});

async function call(h: Harness, name: string, args?: Record<string, unknown>) {
  const result = await h.client.callTool(args === undefined ? { name } : { name, arguments: args });
  const content = result.content as Array<{ type: string; text: string }>;
  return { result, text: content.map((block) => block.text).join('\n') };
}

// Import the server graph once under the hook's own timeout, so the first row's setup()
// re-imports from the warm transform cache.
beforeAll(async () => {
  await import('../../src/server/weatherServer.js');
}, 30_000);

describe('get_climate_trend — dispatch under ENABLED_TOOLS=all', () => {
  it('tools/list carries the tool with its title, annotations and exactly eight parameters', async () => {
    const h = await setup('all');
    const { tools } = await h.client.listTools();
    const tool = tools.find((t) => t.name === 'get_climate_trend');
    expect(tool).toBeDefined();
    expect(tool?.title).toBe('Climate Trend');
    expect(tool?.annotations).toEqual({ readOnlyHint: true, openWorldHint: true });
    const properties = (tool?.inputSchema.properties ?? {}) as Record<
      string,
      { type?: string; minimum?: number; default?: unknown }
    >;
    expect(Object.keys(properties).sort()).toEqual(PROPERTY_NAMES);
    expect(properties.start_year?.type).toBe('integer');
    expect(properties.start_year?.minimum).toBe(1950);
    expect(properties.start_year?.default).toBe(1950);
    expect(tool?.inputSchema.required).toEqual([]);
  });

  it('an NYC call returns both sections from one table call, with no isError', async () => {
    const h = await setup('all');
    const { result, text } = await call(h, 'get_climate_trend', NYC);
    for (const heading of HEADINGS) {
      expect(text).toContain(heading);
    }
    expect(result.isError).toBeUndefined();
    expect(h.trend).toHaveBeenCalledTimes(1);
    expect(h.trend).toHaveBeenCalledWith(40.7128, -74.006, 2025);
  });

  it('the table rejecting with RateLimitError gives isError: true and no section', async () => {
    const h = await setup('all', { rateLimited: true });
    const { result, text } = await call(h, 'get_climate_trend', NYC);
    expect(result.isError).toBe(true);
    for (const heading of HEADINGS) {
      expect(text).not.toContain(heading);
    }
    expect(h.trend).toHaveBeenCalledTimes(1);
  });

  it('start_year 1997 gives an error result and makes no table call', async () => {
    const h = await setup('all');
    const { result, text } = await call(h, 'get_climate_trend', { ...NYC, start_year: 1997 });
    expect(result.isError).toBe(true);
    expect(text).toContain('start_year');
    expect(h.trend).not.toHaveBeenCalled();
  });

  it('get_weather_summary at NYC with its default sections runs them and makes no climate-trend call (G19)', async () => {
    const h = await setup('all');
    const { text } = await call(h, 'get_weather_summary', NYC);

    // The three default sections ran and answered, so zero table calls is not a broken summary.
    expect(text).toContain('# Weather Summary');
    expect(text).toContain('**Includes:** current, forecast, alerts');
    for (const section of ['current', 'forecast', 'alerts']) {
      expect(text).not.toContain(`## ${section} (unavailable)`);
    }
    expect(h.sections.observation).toHaveBeenCalled();
    expect(h.sections.forecast).toHaveBeenCalled();
    expect(h.sections.alerts).toHaveBeenCalled();

    for (const heading of HEADINGS) {
      expect(text).not.toContain(heading);
    }
    expect(h.trend).not.toHaveBeenCalled();
  });
});

describe('get_climate_trend — preset membership on the wire', () => {
  it('ENABLED_TOOLS=standard: absent from tools/list, and a call is refused as for any disabled tool', async () => {
    const h = await setup('standard');
    const { tools } = await h.client.listTools();
    expect(tools.map((t) => t.name)).not.toContain('get_climate_trend');
    expect(tools.map((t) => t.name)).toContain('get_historical_weather');

    const { result, text } = await call(h, 'get_climate_trend', NYC);
    expect(result.isError).toBe(true);
    expect(text).toContain("Tool 'get_climate_trend' is not enabled.");
    expect(h.trend).not.toHaveBeenCalled();
  });

  it('ENABLED_TOOLS=basic,+climate: the alias enables it on the wire', async () => {
    const h = await setup('basic,+climate');
    const { tools } = await h.client.listTools();
    expect(tools.map((t) => t.name)).toContain('get_climate_trend');

    const { result, text } = await call(h, 'get_climate_trend', NYC);
    expect(result.isError).toBeUndefined();
    expect(text).toContain(HEADINGS[0]);
    expect(h.trend).toHaveBeenCalledTimes(1);
  });
});
