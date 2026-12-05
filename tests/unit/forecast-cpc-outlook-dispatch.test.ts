/**
 * The CPC 6-10 / 8-14 day outlook section through the real MCP dispatch (diff review codex-M2;
 * G19, G85, G93, G126).
 *
 * The section is wired by injection: only the `get_forecast` arm of the dispatch passes the
 * factory's `cpcOutlookService` as `handleGetForecast`'s 14th argument. The summary calls the
 * same handler with nine positionals, so the slot is `undefined` there by construction. This
 * file proves both halves over `InMemoryTransport`, with the factory's own service instances
 * stubbed at the prototype (the harness of spc-summary-absent.test.ts, G70). The CPC stub sits
 * on the service's one request method, so each stub call is one send to CPC, and the parse,
 * the point pull and the render all run for real:
 *   - `get_forecast` at Kansas City makes four CPC sends and renders the section;
 *   - `get_weather_summary` at the same point makes zero CPC sends and renders no section, while
 *     its forecast section renders (so absence is not a failed section).
 *
 * `CACHE_ENABLED='false'` (G158): the factory's CpcOutlookService is a module singleton, so its
 * cache would otherwise carry the point between tests.
 *
 * Clock (G67): 2026-12-05 12:00 UTC, the day after the captured answers' issue (2026-12-04).
 */

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// Pinned before the static imports below evaluate (G61, G26, G158).
vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'cpc-outlook-dispatch-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
  process.env.CACHE_ENABLED = 'false';
});

import { createWeatherServer, clearServiceCaches } from '../../src/server/weatherServer.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { NOAAService } from '../../src/services/noaa.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { NominatimService } from '../../src/services/nominatim.js';
import { SpcService } from '../../src/services/spc.js';
import { CpcOutlookService } from '../../src/services/cpcOutlook.js';
import type { OpenMeteoForecastResponse } from '../../src/types/openmeteo.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';

const NOW = Date.UTC(2026, 11, 5, 12, 0);
const KANSAS_CITY = { latitude: 39.1, longitude: -94.58 };

const HEADING = '## NOAA 6-10 and 8-14 Day Outlooks (CPC)';
const WINDOW_6_10 = '- **Dec 10-14 (6-10 day):** temperature 50% chance above normal · precipitation 36% chance near normal';
const WINDOW_8_14 = '- **Dec 12-18 (8-14 day):** temperature 40% chance above normal · precipitation 33% chance above normal';

function captured(window: string, variable: string): unknown {
  const file = new URL(`../fixtures/cpc-outlook/${window}-${variable}-39N95W.json`, import.meta.url);
  return JSON.parse(readFileSync(file, 'utf8'));
}

function openMeteoForecast(): OpenMeteoForecastResponse {
  return {
    latitude: 39.1,
    longitude: -94.58,
    generationtime_ms: 0.1,
    utc_offset_seconds: -21600,
    timezone: 'America/Chicago',
    timezone_abbreviation: 'CST',
    elevation: 250,
    daily: {
      time: ['2026-12-05', '2026-12-06', '2026-12-07'],
      temperature_2m_max: [45, 47, 49],
      temperature_2m_min: [30, 31, 32],
    },
  };
}

type RequestFn = (window: string, variable: string, latitude: number, longitude: number) => Promise<unknown>;

describe('CPC outlook: get_forecast only, never the summary (dispatch, codex-M2)', () => {
  let tempDir: string;
  let client: Client;
  let cpcSends: ReturnType<typeof vi.fn<RequestFn>>;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    clearServiceCaches();
    tempDir = mkdtempSync(join(tmpdir(), 'weather-mcp-cpc-dispatch-'));

    vi.spyOn(NominatimService.prototype, 'reverseCountry').mockResolvedValue('us');
    // The critical-alert banner's one fetch: no alerts, so no banner.
    vi.spyOn(NOAAService.prototype, 'getAlerts').mockResolvedValue({ features: [] } as never);
    vi.spyOn(OpenMeteoService.prototype, 'getForecast').mockResolvedValue(openMeteoForecast());
    vi.spyOn(SpcService.prototype, 'getDayOutlook').mockResolvedValue({ features: [] } as never);

    cpcSends = vi.fn<RequestFn>((window, variable) => Promise.resolve(captured(window, variable)));
    vi.spyOn(CpcOutlookService.prototype as unknown as { request: RequestFn }, 'request').mockImplementation(cpcSends);

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createWeatherServer({
      locationStore: new LocationStore(join(tempDir, 'locations.json')),
    });
    await server.connect(serverTransport);
    client = new Client({ name: 'cpc-outlook-dispatch-test', version: '0.0.0' });
    await client.connect(clientTransport);
  });

  afterEach(async () => {
    await client.close();
    vi.useRealTimers();
    vi.restoreAllMocks();
    clearServiceCaches();
    rmSync(tempDir, { recursive: true, force: true });
  });

  async function call(name: string, args: Record<string, unknown>): Promise<string> {
    const result = await client.callTool({ name, arguments: args });
    const content = result.content as Array<{ type: string; text: string }>;
    return content.map(block => block.text).join('\n');
  }

  it('get_forecast makes four CPC sends and renders the section', async () => {
    const text = await call('get_forecast', { ...KANSAS_CITY, source: 'openmeteo', days: 7 });

    expect(cpcSends.mock.calls).toEqual([
      ['6-10', 'temperature', 39.1, -94.58],
      ['6-10', 'precipitation', 39.1, -94.58],
      ['8-14', 'temperature', 39.1, -94.58],
      ['8-14', 'precipitation', 39.1, -94.58],
    ]);
    expect(text).toContain('High 45°F / Low 30°F');
    const lines = text.split('\n');
    expect(lines).toContain(HEADING);
    expect(lines).toContain(WINDOW_6_10);
    expect(lines).toContain(WINDOW_8_14);
  });

  it('get_weather_summary makes zero CPC sends and renders no section', async () => {
    // Positive control on the same server: the stub is live.
    const forecastText = await call('get_forecast', { ...KANSAS_CITY, source: 'openmeteo', days: 7 });
    expect(forecastText).toContain(WINDOW_6_10);
    expect(cpcSends).toHaveBeenCalledTimes(4);
    cpcSends.mockClear();

    const summary = await call('get_weather_summary', {
      ...KANSAS_CITY,
      source: 'openmeteo',
      days: 7,
      include: ['forecast'],
    });

    // The forecast section did render (so absence is not a failed section).
    expect(summary).toContain('# Weather Summary');
    expect(summary).toContain('High 45°F / Low 30°F');
    expect(summary).not.toContain('## forecast (unavailable)');

    expect(cpcSends).not.toHaveBeenCalled();
    expect(summary).not.toContain(HEADING);
    expect(summary).not.toContain('(6-10 day)');
  });
});
