/**
 * get_agricultural_weather through the real MCP dispatch over `InMemoryTransport` (T5 of
 * .devdocs/plan-agriculture-tool-impl.md; G19, G67, G70, G158).
 *
 * The tool is in the `full` and `all` presets only. `toolConfig` parses ENABLED_TOOLS once,
 * at import (src/config/tools.ts), so each row builds its own module epoch: `setup()` sets
 * the variable, calls `vi.resetModules()`, then imports the factory and every service class
 * it spies in that same epoch, so the spies sit on the prototypes the fresh factory uses.
 *
 * `OpenMeteoService.prototype.getAgriculturalForecast` and `getAgriculturalSeasonDays` are
 * spied at the factory's prototype (G70); their call counts are the positive control.
 * `CACHE_ENABLED='false'` (G158). The summary row keeps the real factory and sub-handlers,
 * with the NOAA calls of its three default sections answered offline, and proves those
 * sections ran before it asserts zero agricultural calls (G19).
 *
 * Clock (G67): Date is frozen at 2026-12-07T18:00Z, the day of the Iowa capture's first
 * `daily.time` entry, so a start_date check never drifts.
 */

import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, beforeAll, afterEach, vi, type MockInstance } from 'vitest';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { parseAgriculturalForecast } from '../../src/utils/agriculture.js';
import type { DegreeDayInput } from '../../src/utils/degreeDays.js';
import type { ObservationResponse, StationCollectionResponse } from '../../src/types/noaa.js';

vi.hoisted(() => {
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'agricultural-weather-dispatch-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
  process.env.CACHE_ENABLED = 'false';
});

const IOWA_FORECAST = parseAgriculturalForecast(
  JSON.parse(
    readFileSync(fileURLToPath(new URL('../fixtures/open-meteo-agriculture/iowa.json', import.meta.url)), 'utf8')
  ) as unknown
);

const NOW = Date.UTC(2026, 11, 7, 18, 0, 0);
const IOWA = { latitude: 41.6, longitude: -93.6 };

const HEADINGS = [
  '# Agricultural Weather',
  '## Daily',
  '## Growing Degree Days',
  '## Soil Temperature (daily mean)',
  '## Soil Moisture (daily mean, % water by volume)'
];

const SEASON_FAILED_LINE =
  '- **Since Dec 1:** could not be retrieved from the Open-Meteo archive; the 7-day total above still stands.';

function observation(): ObservationResponse {
  return {
    properties: {
      '@id': 'https://api.weather.gov/stations/KDSM/observations/x',
      '@type': 'wx:ObservationStation',
      elevation: { unitCode: 'wmoUnit:m', value: 292 },
      station: 'https://api.weather.gov/stations/KDSM',
      timestamp: new Date(NOW - 20 * 60 * 1000).toISOString(),
      textDescription: 'Cloudy',
      temperature: { unitCode: 'wmoUnit:degC', value: 2 },
      dewpoint: { unitCode: 'wmoUnit:degC', value: -3 },
      windDirection: { unitCode: 'wmoUnit:degree_(angle)', value: 0 },
      windSpeed: { unitCode: 'wmoUnit:km_h-1', value: 0 },
      relativeHumidity: { unitCode: 'wmoUnit:percent', value: 70 }
    }
  } as unknown as ObservationResponse;
}

function noaaStations(): StationCollectionResponse {
  return {
    type: 'FeatureCollection',
    features: [
      {
        properties: {
          '@id': 'https://api.weather.gov/stations/KDSM',
          '@type': 'wx:ObservationStation',
          elevation: { unitCode: 'wmoUnit:m', value: 292 },
          stationIdentifier: 'KDSM',
          name: 'Des Moines International Airport',
          timeZone: 'America/Chicago'
        }
      }
    ]
  } as unknown as StationCollectionResponse;
}

function noaaForecast(): unknown {
  return {
    properties: {
      updateTime: '2026-12-07T10:00:00-06:00',
      generatedAt: '2026-12-07T10:00:00-06:00',
      elevation: { unitCode: 'wmoUnit:m', value: 292 },
      periods: [
        {
          number: 1,
          name: 'This Afternoon',
          startTime: '2026-12-07T12:00:00-06:00',
          endTime: '2026-12-07T18:00:00-06:00',
          isDaytime: true,
          temperature: 38,
          temperatureUnit: 'F',
          temperatureTrend: null,
          probabilityOfPrecipitation: { unitCode: 'wmoUnit:percent', value: null },
          windSpeed: '5 mph',
          windDirection: 'N',
          icon: '',
          shortForecast: 'Cloudy',
          detailedForecast: 'Cloudy, with a high near 38.'
        }
      ]
    }
  };
}

interface Harness {
  client: Client;
  agri: { forecast: MockInstance; season: MockInstance };
  sections: { observation: MockInstance; forecast: MockInstance; alerts: MockInstance };
}

interface SetupOptions {
  forecastFails?: boolean;
  seasonFails?: boolean;
}

const ORIGINAL_ENABLED_TOOLS = process.env.ENABLED_TOOLS;
let tempDir: string | undefined;
let harness: Harness | undefined;

/**
 * One module epoch per ENABLED_TOOLS value: the env first, then `vi.resetModules()`, then
 * the factory and every spied class imported together, then the spies, then the client.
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
    properties: { gridId: 'DMX', gridX: 73, gridY: 49, cwa: 'DMX', timeZone: 'America/Chicago' }
  } as never);
  const forecastSpy = vi.spyOn(NOAAService.prototype, 'getForecast').mockResolvedValue(noaaForecast() as never);

  const agriForecast = vi.spyOn(OpenMeteoService.prototype, 'getAgriculturalForecast');
  const agriSeason = vi.spyOn(OpenMeteoService.prototype, 'getAgriculturalSeasonDays');
  if (options.forecastFails === true) {
    agriForecast.mockRejectedValue(new Error('Open-Meteo agricultural forecast unreachable'));
  } else {
    agriForecast.mockResolvedValue(IOWA_FORECAST);
  }
  if (options.seasonFails === true) {
    agriSeason.mockRejectedValue(new Error('Open-Meteo archive unreachable'));
  } else {
    agriSeason.mockResolvedValue([{ max: 20, min: 10 }, { max: 15, min: 5 }] satisfies DegreeDayInput[]);
  }

  tempDir = mkdtempSync(join(tmpdir(), 'weather-mcp-agricultural-weather-'));
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createWeatherServer({ locationStore: new LocationStore(join(tempDir, 'locations.json')) });
  await server.connect(serverTransport);
  const client = new Client({ name: 'agricultural-weather-dispatch-test', version: '0.0.0' });
  await client.connect(clientTransport);

  harness = {
    client,
    agri: { forecast: agriForecast, season: agriSeason },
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

function agriCalls(h: Harness): number[] {
  return [h.agri.forecast.mock.calls.length, h.agri.season.mock.calls.length];
}

// Import the server graph once under the hook's own timeout, so the first row's setup()
// re-imports from the warm transform cache.
beforeAll(async () => {
  await import('../../src/server/weatherServer.js');
}, 30_000);

describe('get_agricultural_weather — dispatch under ENABLED_TOOLS=all', () => {
  it('tools/list carries the tool with its title, annotations and three parameters', async () => {
    const h = await setup('all');
    const { tools } = await h.client.listTools();
    const tool = tools.find((t) => t.name === 'get_agricultural_weather');
    expect(tool).toBeDefined();
    expect(tool?.title).toBe('Agricultural Weather');
    expect(tool?.annotations).toEqual({ readOnlyHint: true, openWorldHint: true });
    const properties = (tool?.inputSchema.properties ?? {}) as Record<string, { type?: string; enum?: string[] }>;
    expect(properties.crop?.type).toBe('string');
    expect(properties.crop?.enum).toEqual(['corn', 'soybean', 'wheat', 'cotton']);
    expect(properties.base_temperature?.type).toBe('number');
    expect(properties.start_date?.type).toBe('string');
    for (const key of ['latitude', 'longitude', 'location_name', 'city_name', 'units', 'temperature_unit']) {
      expect(Object.keys(properties)).toContain(key);
    }
    expect(tool?.inputSchema.required).toEqual([]);
  });

  it('an Iowa call returns the headings from one forecast call, with no isError', async () => {
    const h = await setup('all');
    const { result, text } = await call(h, 'get_agricultural_weather', { ...IOWA, crop: 'corn' });
    for (const heading of HEADINGS) {
      expect(text).toContain(heading);
    }
    expect(text).toContain('- **Next 7 days:** 0 °F-days (7 of 7 days).');
    expect(result.isError).toBeUndefined();
    expect(agriCalls(h)).toEqual([1, 0]);
    expect(h.agri.forecast).toHaveBeenCalledWith(41.6, -93.6);
  });

  it('a caller that still sends one of the four removed unit options gets the same answer', async () => {
    const h = await setup('all');
    const { text: plain } = await call(h, 'get_agricultural_weather', { ...IOWA, units: 'metric' });
    const sent = { wind_speed_unit: 'kn', pressure_unit: 'hPa', distance_unit: 'km', time_format: '24h' };
    for (const options of [sent, { wind_speed_unit: 'knots?', pressure_unit: 1, distance_unit: {}, time_format: 'x' }]) {
      const { result, text } = await call(h, 'get_agricultural_weather', { ...IOWA, units: 'metric', ...options });
      expect(result.isError).toBeUndefined();
      expect(text).toBe(plain);
    }
    const { text: refused } = await call(h, 'get_agricultural_weather', { ...IOWA, precipitation_unit: 'x' });
    expect(refused).toContain('Invalid precipitation_unit');
  });

  it('the forecast rejecting gives isError: true and no archive call', async () => {
    const h = await setup('all', { forecastFails: true });
    const { result, text } = await call(h, 'get_agricultural_weather', { ...IOWA, crop: 'corn', start_date: '2026-12-01' });
    expect(result.isError).toBe(true);
    expect(text).not.toContain('## Daily');
    expect(agriCalls(h)).toEqual([1, 0]);
  });

  it('the archive rejecting gives the season failure line, the rest intact, and no isError', async () => {
    const h = await setup('all', { seasonFails: true });
    const { result, text } = await call(h, 'get_agricultural_weather', { ...IOWA, crop: 'corn', start_date: '2026-12-01' });
    expect(text).toContain(SEASON_FAILED_LINE);
    for (const heading of HEADINGS) {
      expect(text).toContain(heading);
    }
    expect(result.isError).toBeUndefined();
    expect(agriCalls(h)).toEqual([1, 1]);
    expect(h.agri.season).toHaveBeenCalledWith(41.6, -93.6, '2026-12-01', '2026-12-06');
  });

  it('a refused start_date gives an error result and makes no Open-Meteo call', async () => {
    const h = await setup('all');
    const { result, text } = await call(h, 'get_agricultural_weather', { ...IOWA, start_date: '2025-12-01' });
    expect(result.isError).toBe(true);
    expect(text).toContain('Invalid start_date');
    expect(agriCalls(h)).toEqual([0, 0]);
  });

  it('get_weather_summary at Iowa with its default sections runs them and makes no agricultural call (G19)', async () => {
    const h = await setup('all');
    const { text } = await call(h, 'get_weather_summary', IOWA);

    // The three default sections ran and answered, so zero agricultural calls is not a broken summary.
    expect(text).toContain('# Weather Summary');
    expect(text).toContain('**Includes:** current, forecast, alerts');
    for (const section of ['current', 'forecast', 'alerts']) {
      expect(text).not.toContain(`## ${section} (unavailable)`);
    }
    expect(h.sections.observation).toHaveBeenCalled();
    expect(h.sections.forecast).toHaveBeenCalled();
    expect(h.sections.alerts).toHaveBeenCalled();

    expect(text).not.toContain('# Agricultural Weather');
    expect(agriCalls(h)).toEqual([0, 0]);
  });
});

describe('get_agricultural_weather — preset membership on the wire', () => {
  it('ENABLED_TOOLS=basic: absent from tools/list, and a call is refused as for any disabled tool', async () => {
    const h = await setup('basic');
    const { tools } = await h.client.listTools();
    expect(tools.map((t) => t.name)).not.toContain('get_agricultural_weather');
    expect(tools.map((t) => t.name)).toContain('get_forecast');

    const { result, text } = await call(h, 'get_agricultural_weather', IOWA);
    expect(result.isError).toBe(true);
    expect(text).toContain("Tool 'get_agricultural_weather' is not enabled.");
    expect(agriCalls(h)).toEqual([0, 0]);
  });

  it('ENABLED_TOOLS=basic,+gdd: the alias enables it on the wire', async () => {
    const h = await setup('basic,+gdd');
    const { tools } = await h.client.listTools();
    expect(tools.map((t) => t.name)).toContain('get_agricultural_weather');

    const { result, text } = await call(h, 'get_agricultural_weather', IOWA);
    expect(result.isError).toBeUndefined();
    expect(text).toContain(HEADINGS[0]);
    expect(agriCalls(h)).toEqual([1, 0]);
  });
});
