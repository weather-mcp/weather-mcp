/**
 * The tropical cyclone block reaches `get_forecast` and `get_alerts`, and never
 * `get_weather_summary` (T8 of .devdocs/plan-tropical-cyclones-impl.md; G19, G85,
 * G93, G126).
 *
 * The block is wired by injection: only the `get_forecast` and `get_alerts` arms
 * of the dispatch pass `nhcService` — as `handleGetForecast`'s 11th argument and
 * `handleGetAlerts`'s 12th. The summary calls those handlers with nine and eleven
 * positionals, so the slot is `undefined` there by construction. This file proves
 * both halves through the real MCP dispatch over `InMemoryTransport`, with the
 * factory's own service instances stubbed at the prototype (the harness of
 * spc-summary-absent.test.ts, G70):
 *   - `get_forecast` and `get_alerts` render the 🌀 line at Knoxville (the positive
 *     controls that the stub is live);
 *   - `get_weather_summary` with its forecast and alerts sections renders no 🌀
 *     line, and the NHC stub is not called during the summary call;
 *   - the `get_alerts` arm binds `nhcService` to the 12th slot, not to
 *     `fallbackCountryCode` (the 11th): a Jakarta call whose reverse lookup fails
 *     routes as before the block existed — the not-covered sentence with the
 *     lookup note, no national CAP request — and still asks the NHC feed once.
 *
 * `CACHE_ENABLED='false'` (G158): `clearServiceCaches()` clears only NOAA and
 * Open-Meteo, so the factory's NhcService cache would otherwise carry answers
 * between tests. The stubs sit on the prototype methods the cache wraps.
 * the Google Weather key unset: the Jakarta row must reach the not-covered branch,
 * never Google.
 *
 * Clock (G67): frozen at NOW = 2024-09-27T12:05:00Z, five minutes after the
 * capture's newest `lastUpdate` in `tests/fixtures/nhc-current-storms-20240927.json`.
 */

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, beforeEach, afterEach, vi, type MockInstance } from 'vitest';

// Pinned before the static imports below evaluate (G61, G26, G158).
vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'tropical-summary-absent-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
  process.env.CACHE_ENABLED = 'false';
  delete process.env.GOOGLE_WEATHER_API_KEY;
});

import { createWeatherServer, clearServiceCaches } from '../../src/server/weatherServer.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { NOAAService } from '../../src/services/noaa.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { NominatimService } from '../../src/services/nominatim.js';
import { NationalCapService } from '../../src/services/nationalCap.js';
import { SpcService } from '../../src/services/spc.js';
import { NhcService } from '../../src/services/nhc.js';
import { ServiceUnavailableError } from '../../src/errors/ApiError.js';
import type { OpenMeteoForecastResponse } from '../../src/types/openmeteo.js';
import type { PointsResponse } from '../../src/types/noaa.js';
import { readFirstKmlEntry } from '../../src/utils/kmz.js';
import { parseConeKml, parseCurrentStorms, type ParsedCurrentStorms } from '../../src/utils/tropicalCyclones.js';
import type { Ring } from '../../src/utils/pointInPolygon.js';
import { logger } from '../../src/utils/logger.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';

/** 2024-09-27T12:05:00Z: five minutes after the capture's newest lastUpdate. */
const NOW = Date.parse('2024-09-27T12:05:00.000Z');

/** Knoxville TN: Helene's centre 213 km away, and inside Helene's cone. */
const KNOXVILLE = { latitude: 35.96, longitude: -83.92 };
/** Jakarta: no 2024-09-27 storm within 1,000 km, so the block is empty there. */
const JAKARTA = { latitude: -6.2088, longitude: 106.8456 };
const ZONE = 'America/New_York';

const TROPICAL_PREFIX = '🌀 **Tropical cyclone:**';
const CONE_SENTENCE = 'This point is inside its 5-day forecast cone.';
const LOOKUP_NOTE = '*Note: the country lookup service was unavailable, so routing fell back to coordinate checks.*';

function fixture(name: string): Buffer {
  return readFileSync(fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url)));
}

function feed(): ParsedCurrentStorms {
  return parseCurrentStorms(JSON.parse(fixture('nhc-current-storms-20240927.json').toString('utf8')));
}

const CONE_FILES: Record<string, string> = {
  'https://www.nhc.noaa.gov/storm_graphics/api/AL092024_016Aadv_CONE.kmz': 'nhc-cone-al092024-016Aadv.kmz',
  'https://www.nhc.noaa.gov/storm_graphics/api/AL102024_006adv_CONE.kmz': 'nhc-cone-al102024-006adv.kmz',
  'https://www.nhc.noaa.gov/storm_graphics/api/EP102024_018Aadv_CONE.kmz': 'nhc-cone-ep102024-018Aadv.kmz',
};

function realCone(url: string): Ring[] {
  const file = CONE_FILES[url];
  if (file === undefined) throw new Error('unexpected cone URL in test');
  return parseConeKml(readFirstKmlEntry(new Uint8Array(fixture(file))));
}

function openMeteoForecast(): OpenMeteoForecastResponse {
  return {
    latitude: KNOXVILLE.latitude,
    longitude: KNOXVILLE.longitude,
    generationtime_ms: 0.1,
    utc_offset_seconds: -14400,
    timezone: ZONE,
    timezone_abbreviation: 'EDT',
    elevation: 270,
    daily: {
      time: ['2024-09-27', '2024-09-28', '2024-09-29'],
      temperature_2m_max: [72, 75, 78],
      temperature_2m_min: [64, 62, 60],
    },
  };
}

/**
 * The 🌀 lines parsed out of a report, each checked against the whole line shape
 * (G96) before anything else is asserted.
 */
function tropicalLines(text: string): string[] {
  const lines = text.split('\n').filter(line => line.startsWith(TROPICAL_PREFIX));
  for (const line of lines) {
    if (!/^🌀 \*\*Tropical cyclone:\*\* [^\n]+ NHC advisory [^\n]+\.$/.test(line)) {
      throw new Error(`tropical line did not parse: ${JSON.stringify(line)}`);
    }
  }
  return lines;
}

function expectHeleneLine(text: string): void {
  const lines = tropicalLines(text);
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatch(/^🌀 \*\*Tropical cyclone:\*\* Tropical Storm Helene \(TS\) — /);
  expect(lines[0]).toContain(CONE_SENTENCE);
}

describe('tropical cyclone block: get_forecast and get_alerts only, never the summary (dispatch)', () => {
  let tempDir: string;
  let client: Client;
  let reverseSpy: MockInstance<NominatimService['reverseCountry']>;
  let stormsSpy: MockInstance<NhcService['getActiveStorms']>;
  let coneSpy: MockInstance<NhcService['getCone']>;
  let alertsSpy: MockInstance<NOAAService['getAlerts']>;
  let nationalSpy: MockInstance<NationalCapService['getWarnings']>;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    clearServiceCaches();
    tempDir = mkdtempSync(join(tmpdir(), 'weather-mcp-tropical-summary-'));

    reverseSpy = vi.spyOn(NominatimService.prototype, 'reverseCountry').mockResolvedValue('us');
    // The alerts route and the critical-alert banner's one fetch: no alerts.
    alertsSpy = vi
      .spyOn(NOAAService.prototype, 'getAlerts')
      .mockResolvedValue({ updated: '2024-09-27T12:00:00Z', features: [] } as never);
    vi.spyOn(NOAAService.prototype, 'getStations').mockResolvedValue({ features: [] } as never);
    vi.spyOn(OpenMeteoService.prototype, 'getForecast').mockResolvedValue(openMeteoForecast());
    vi.spyOn(NOAAService.prototype, 'getPointData').mockResolvedValue({
      properties: { gridId: 'MRX', gridX: 50, gridY: 60, cwa: 'MRX', timeZone: ZONE },
    } as unknown as PointsResponse);
    vi.spyOn(SpcService.prototype, 'getDayOutlook').mockResolvedValue({ features: [] });
    nationalSpy = vi.spyOn(NationalCapService.prototype, 'getWarnings').mockResolvedValue({
      warnings: [],
      unavailableCount: 0,
      polygonUnavailableCount: 0,
      indexTrimmed: false,
    });
    stormsSpy = vi.spyOn(NhcService.prototype, 'getActiveStorms').mockResolvedValue(feed());
    coneSpy = vi.spyOn(NhcService.prototype, 'getCone').mockImplementation(async (url: string) => realCone(url));

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createWeatherServer({
      locationStore: new LocationStore(join(tempDir, 'locations.json')),
    });
    await server.connect(serverTransport);
    client = new Client({ name: 'tropical-summary-absent-test', version: '0.0.0' });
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

  it('get_forecast renders the line (positive control: the stub is live)', async () => {
    const text = await call('get_forecast', { ...KNOXVILLE, source: 'openmeteo', days: 1 });

    expect(stormsSpy).toHaveBeenCalledTimes(1);
    expectHeleneLine(text);
  });

  it('get_alerts renders the line at the end of the NOAA answer (positive control)', async () => {
    const text = await call('get_alerts', { ...KNOXVILLE });

    expect(stormsSpy).toHaveBeenCalledTimes(1);
    expect(alertsSpy).toHaveBeenCalledTimes(1);
    expect(text).toContain('*Data source: NOAA National Weather Service*');
    expectHeleneLine(text);
    expect(text.indexOf(TROPICAL_PREFIX)).toBeGreaterThan(text.indexOf('*Data source: NOAA National Weather Service*'));
    // The block is the last thing in the answer.
    expect(text.endsWith(tropicalLines(text)[0] + '\n')).toBe(true);
  });

  it('get_weather_summary renders no 🌀 line in its forecast or alerts section and makes no NHC call', async () => {
    expectHeleneLine(await call('get_forecast', { ...KNOXVILLE, source: 'openmeteo', days: 1 }));
    expectHeleneLine(await call('get_alerts', { ...KNOXVILLE }));
    const stormsBefore = stormsSpy.mock.calls.length;
    const conesBefore = coneSpy.mock.calls.length;
    const alertsBefore = alertsSpy.mock.calls.length;
    expect(stormsBefore).toBe(2);

    const summary = await call('get_weather_summary', {
      ...KNOXVILLE,
      source: 'openmeteo',
      days: 1,
      include: ['forecast', 'alerts'],
    });

    // Both sections did render (so absence is not a failed section).
    expect(summary).toContain('# Weather Summary');
    expect(summary).toContain('High 72°F / Low 64°F');
    expect(summary).not.toContain('(unavailable)');
    expect(alertsSpy.mock.calls.length).toBeGreaterThan(alertsBefore);

    expect(tropicalLines(summary)).toEqual([]);
    expect(summary).not.toContain('🌀');
    expect(stormsSpy.mock.calls.length).toBe(stormsBefore);
    expect(coneSpy.mock.calls.length).toBe(conesBefore);
  });

  it('get_alerts binds nhcService to the 12th slot: a Jakarta call with a failed lookup routes as before', async () => {
    reverseSpy.mockRejectedValue(new ServiceUnavailableError('Nominatim', 'Nominatim is currently unavailable'));

    const result = await client.callTool({ name: 'get_alerts', arguments: { ...JAKARTA } });
    const text = (result.content as Array<{ type: string; text: string }>).map(block => block.text).join('\n');

    // The not-covered branch with the lookup note, exactly as with no fallback
    // country: `fallbackCountryCode` stayed `undefined` from the dispatch.
    expect(result.isError).toBeUndefined();
    expect(text).toContain('# Weather Alerts\n');
    expect(text).toContain('Weather alerts are not yet available for');
    expect(text).toContain(LOOKUP_NOTE);
    expect(nationalSpy).not.toHaveBeenCalled();
    // And the service did arrive: the feed was asked once; nothing qualifies there.
    expect(stormsSpy).toHaveBeenCalledTimes(1);
    expect(tropicalLines(text)).toEqual([]);
  });
});
