/**
 * get_space_weather through the real MCP dispatch over `InMemoryTransport` (T4 of
 * .devdocs/plan-space-weather-impl.md; G19, G21, G45, G70, G158).
 *
 * The tool is in the `full` and `all` presets only. `toolConfig` parses ENABLED_TOOLS once,
 * at import (src/config/tools.ts), so each row builds its own module epoch: `setup()` sets
 * the variable, calls `vi.resetModules()`, then imports the factory and every service class
 * it spies in that same epoch, so the spies sit on the prototypes the fresh factory uses
 * (codex-R7, G21).
 *
 * The SWPC methods are spied at the factory's prototype (G70); their call counts are the
 * positive control. `CACHE_ENABLED='false'` (G158): `clearServiceCaches()` does not reach
 * this service. The summary row keeps the real factory and sub-handlers, with the NOAA and
 * Open-Meteo calls of its three default sections answered offline, and proves those
 * sections ran before it asserts zero SWPC calls (codex-R6, G19).
 *
 * Clock (G67): Date is frozen at the fixtures' capture instant, 2026-11-30T20:47Z.
 */

import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, beforeAll, afterEach, vi, type MockInstance } from 'vitest';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { parseOvation, parseKpRows, parseScales } from '../../src/utils/spaceWeather.js';
import { parseSwpcAlerts } from '../../src/utils/swpcAlerts.js';
import type { ObservationResponse, StationCollectionResponse } from '../../src/types/noaa.js';

vi.hoisted(() => {
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'space-weather-dispatch-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
  process.env.CACHE_ENABLED = 'false';
});

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url)), 'utf8'));
}

const GRID = parseOvation(fixture('swpc-ovation-20261130-trimmed.json'));
const KP = parseKpRows(fixture('swpc-kp-20261130.json'));
const SCALES = parseScales(fixture('swpc-scales-20261130.json'));
// The captured message log postdates the frozen clock, so the log here is one old, readable
// alert: usable, nothing in effect, nothing recent.
const ALERTS = parseSwpcAlerts([
  {
    product_id: 'K04A',
    issue_datetime: '2026-11-01 00:00:00.000',
    message:
      'Space Weather Message Code: ALTK04\r\nSerial Number: 1\r\nIssue Time: 2026 Nov 01 0000 UTC\r\n\r\n' +
      'ALERT: Geomagnetic K-index of 4\nThreshold Reached: 2026 Nov 01 0000 UTC'
  }
]);

const NOW = Date.UTC(2026, 10, 30, 20, 47, 0);
const FAIRBANKS = { latitude: 64.84, longitude: -147.72 };

const HEADINGS = [
  '## Geomagnetic Activity Now',
  '## SWPC Watches and Warnings',
  '## 3-Day Kp Outlook (UTC days)',
  '## Aurora at 64.84, -147.72'
];

function observation(): ObservationResponse {
  return {
    properties: {
      '@id': 'https://api.weather.gov/stations/PAFA/observations/x',
      '@type': 'wx:ObservationStation',
      elevation: { unitCode: 'wmoUnit:m', value: 132 },
      station: 'https://api.weather.gov/stations/PAFA',
      timestamp: new Date(NOW - 20 * 60 * 1000).toISOString(),
      textDescription: 'Cloudy',
      temperature: { unitCode: 'wmoUnit:degC', value: -18 },
      dewpoint: { unitCode: 'wmoUnit:degC', value: -21 },
      windDirection: { unitCode: 'wmoUnit:degree_(angle)', value: 0 },
      windSpeed: { unitCode: 'wmoUnit:km_h-1', value: 0 },
      relativeHumidity: { unitCode: 'wmoUnit:percent', value: 75 }
    }
  } as unknown as ObservationResponse;
}

function noaaStations(): StationCollectionResponse {
  return {
    type: 'FeatureCollection',
    features: [
      {
        properties: {
          '@id': 'https://api.weather.gov/stations/PAFA',
          '@type': 'wx:ObservationStation',
          elevation: { unitCode: 'wmoUnit:m', value: 132 },
          stationIdentifier: 'PAFA',
          name: 'Fairbanks International Airport',
          timeZone: 'America/Anchorage'
        }
      }
    ]
  } as unknown as StationCollectionResponse;
}

function noaaForecast(): unknown {
  return {
    properties: {
      updateTime: '2026-11-30T10:00:00-09:00',
      generatedAt: '2026-11-30T10:00:00-09:00',
      elevation: { unitCode: 'wmoUnit:m', value: 132 },
      periods: [
        {
          number: 1,
          name: 'This Afternoon',
          startTime: '2026-11-30T11:00:00-09:00',
          endTime: '2026-11-30T18:00:00-09:00',
          isDaytime: true,
          temperature: -2,
          temperatureUnit: 'F',
          temperatureTrend: null,
          probabilityOfPrecipitation: { unitCode: 'wmoUnit:percent', value: null },
          windSpeed: '0 mph',
          windDirection: 'N',
          icon: '',
          shortForecast: 'Cloudy',
          detailedForecast: 'Cloudy, with a high near -2.'
        }
      ]
    }
  };
}

interface Harness {
  client: Client;
  swpc: {
    grid: MockInstance;
    kp: MockInstance;
    scales: MockInstance;
    alerts: MockInstance;
  };
  sections: { observation: MockInstance; forecast: MockInstance; alerts: MockInstance };
}

const ORIGINAL_ENABLED_TOOLS = process.env.ENABLED_TOOLS;
let tempDir: string | undefined;
let harness: Harness | undefined;

/**
 * One module epoch per ENABLED_TOOLS value: the env first, then `vi.resetModules()`, then
 * the factory and every spied class imported together, then the spies, then the client.
 */
async function setup(enabledTools: string, swpcFails = false): Promise<Harness> {
  process.env.ENABLED_TOOLS = enabledTools;
  vi.resetModules();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);

  const { createWeatherServer } = await import('../../src/server/weatherServer.js');
  const { LocationStore } = await import('../../src/services/locationStore.js');
  const { SwpcService } = await import('../../src/services/swpc.js');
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
    properties: { gridId: 'AFG', gridX: 230, gridY: 110, cwa: 'AFG', timeZone: 'America/Anchorage' }
  } as never);
  const forecastSpy = vi.spyOn(NOAAService.prototype, 'getForecast').mockResolvedValue(noaaForecast() as never);

  const fail = (what: string) => () => Promise.reject(new Error(`SWPC ${what} unreachable`));
  const grid = vi.spyOn(SwpcService.prototype, 'getAuroraGrid');
  const kp = vi.spyOn(SwpcService.prototype, 'getKpRows');
  const scales = vi.spyOn(SwpcService.prototype, 'getScales');
  const swpcAlerts = vi.spyOn(SwpcService.prototype, 'getAlerts');
  if (swpcFails) {
    grid.mockImplementation(fail('aurora grid'));
    kp.mockImplementation(fail('Kp index'));
    scales.mockImplementation(fail('space weather scales'));
    swpcAlerts.mockImplementation(fail('watches and warnings'));
  } else {
    grid.mockResolvedValue(GRID);
    kp.mockResolvedValue(KP);
    scales.mockResolvedValue(SCALES);
    swpcAlerts.mockResolvedValue(ALERTS);
  }

  tempDir = mkdtempSync(join(tmpdir(), 'weather-mcp-space-weather-'));
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createWeatherServer({ locationStore: new LocationStore(join(tempDir, 'locations.json')) });
  await server.connect(serverTransport);
  const client = new Client({ name: 'space-weather-dispatch-test', version: '0.0.0' });
  await client.connect(clientTransport);

  harness = {
    client,
    swpc: { grid, kp, scales, alerts: swpcAlerts },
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

function swpcCalls(h: Harness): number[] {
  return [
    h.swpc.grid.mock.calls.length,
    h.swpc.kp.mock.calls.length,
    h.swpc.scales.mock.calls.length,
    h.swpc.alerts.mock.calls.length
  ];
}

// The first `setup()` paid the cold transform of the whole server graph inside
// the first row's 5 s budget, which timed out under full-suite load. Import it
// once here, under the hook's own timeout; `setup()` still resets modules and
// re-imports per row, now from the warm transform cache.
beforeAll(async () => {
  await import('../../src/server/weatherServer.js');
}, 30_000);

describe('get_space_weather — dispatch under ENABLED_TOOLS=all', () => {
  it('tools/list carries the tool with its title, annotations and location-only schema', async () => {
    const h = await setup('all');
    const { tools } = await h.client.listTools();
    const tool = tools.find((t) => t.name === 'get_space_weather');
    expect(tool).toBeDefined();
    expect(tool?.title).toBe('Space Weather');
    expect(tool?.annotations).toEqual({ readOnlyHint: true, openWorldHint: true });
    expect(Object.keys(tool?.inputSchema.properties ?? {}).sort()).toEqual([
      'city_name',
      'latitude',
      'location_name',
      'longitude'
    ]);
    expect(tool?.inputSchema.required).toEqual([]);
  });

  it('a Fairbanks call returns the four sections from one call per file, with no isError', async () => {
    const h = await setup('all');
    const { result, text } = await call(h, 'get_space_weather', FAIRBANKS);
    for (const heading of HEADINGS) {
      expect(text).toContain(heading);
    }
    expect(text).toContain('**Planetary Kp:** 1.33 (estimated, 3-hour period from 2026-11-30 18:00Z)');
    expect(text).toContain("No SWPC watch or warning is in effect in NOAA's feed (newest message 2026-11-01 00:00Z).");
    expect(result.isError).toBeUndefined();
    expect(swpcCalls(h)).toEqual([1, 1, 1, 1]);
  });

  it('all four SWPC files failing gives isError: true with each section failed', async () => {
    const h = await setup('all', true);
    const { result, text } = await call(h, 'get_space_weather', FAIRBANKS);
    expect(result.isError).toBe(true);
    expect(text).toContain('## Aurora at 64.84, -147.72\n\nCould not be retrieved (SWPC aurora grid unreachable) — not an all-clear.');
    expect(text).toContain('## 3-Day Kp Outlook (UTC days)\n\nCould not be retrieved (SWPC Kp index unreachable) — not an all-clear.');
    expect(text).toContain(
      '## SWPC Watches and Warnings\n\nCould not be retrieved (SWPC watches and warnings unreachable) — not an all-clear.'
    );
    expect(swpcCalls(h)).toEqual([1, 1, 1, 1]);
  });

  it('a call with no location returns the resolver error and makes no SWPC call', async () => {
    const h = await setup('all');
    const { result, text } = await call(h, 'get_space_weather');
    expect(result.isError).toBe(true);
    expect(text).toContain('Provide one of: coordinates (latitude + longitude), a saved location_name, or a city_name.');
    expect(swpcCalls(h)).toEqual([0, 0, 0, 0]);
  });

  it('get_weather_summary at Fairbanks with its default sections runs them and makes no SWPC call (G19)', async () => {
    const h = await setup('all');
    const { text } = await call(h, 'get_weather_summary', FAIRBANKS);

    // The three default sections ran and answered, so zero SWPC calls is not a broken summary.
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
    expect(swpcCalls(h)).toEqual([0, 0, 0, 0]);
  });
});

describe('get_space_weather — preset membership on the wire', () => {
  it('ENABLED_TOOLS=basic: absent from tools/list, and a call is refused as for any disabled tool', async () => {
    const h = await setup('basic');
    const { tools } = await h.client.listTools();
    expect(tools.map((t) => t.name)).not.toContain('get_space_weather');
    expect(tools.map((t) => t.name)).toContain('get_forecast');

    const { result, text } = await call(h, 'get_space_weather', FAIRBANKS);
    expect(result.isError).toBe(true);
    expect(text).toContain("Tool 'get_space_weather' is not enabled.");
    expect(swpcCalls(h)).toEqual([0, 0, 0, 0]);
  });

  it('ENABLED_TOOLS=basic,+aurora: the alias enables it on the wire', async () => {
    const h = await setup('basic,+aurora');
    const { tools } = await h.client.listTools();
    expect(tools.map((t) => t.name)).toContain('get_space_weather');

    const { result, text } = await call(h, 'get_space_weather', FAIRBANKS);
    expect(result.isError).toBeUndefined();
    expect(text).toContain(HEADINGS[0]);
    expect(swpcCalls(h)).toEqual([1, 1, 1, 1]);
  });
});
