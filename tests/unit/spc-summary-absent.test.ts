/**
 * The SPC convective outlook line reaches `get_forecast` and never
 * `get_weather_summary` (T6 of .devdocs/plan-nws-discussion-spc-outlook-impl.md;
 * G19, G85, G93, G126).
 *
 * The line is wired by injection: only the `get_forecast` arm of the dispatch
 * passes `spcService`, as `handleGetForecast`'s 10th argument. The summary calls
 * the same handler with nine positionals, so the slot is `undefined` there by
 * construction. This file proves both halves through the real MCP dispatch over
 * `InMemoryTransport`, with the factory's own service instances stubbed at the
 * prototype (the harness of upstream-failure-iserror-dispatch.test.ts, G70):
 *   - `get_forecast` renders the line for a point inside a HIGH area;
 *   - `get_weather_summary`, sent `include_discussion: true` as well (G85: it is
 *     not declared on the summary, so it must not reach the forecast section),
 *     renders neither the line prefix nor `## Forecast discussion`, and the SPC
 *     stub is not called during the summary call.
 * The `get_forecast` call is the positive control that the stub is live.
 *
 * `CACHE_ENABLED='false'` (G158): `clearServiceCaches()` clears only NOAA and
 * Open-Meteo, so the factory's SpcService cache would otherwise carry answers
 * between tests. The stub sits on the prototype method the cache wraps, so it is
 * the outer seam regardless.
 *
 * Clock (G67): frozen at NOW = 2026-04-28T14:00:00Z. The synthetic HIGH day's
 * window (`VALID_ISO` 2026-04-28T13:00:00+00:00 to `EXPIRE_ISO`
 * 2026-04-29T12:00:00+00:00) is anchored to it, the same window as the committed
 * day-1 capture `tests/fixtures/spc-day1-20260428-1300-cat.json`.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// Pinned before the static imports below evaluate (G61, G26, G158).
vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'spc-summary-absent-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
  process.env.CACHE_ENABLED = 'false';
});

import { createWeatherServer, clearServiceCaches } from '../../src/server/weatherServer.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { NOAAService } from '../../src/services/noaa.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { NominatimService } from '../../src/services/nominatim.js';
import { SpcService } from '../../src/services/spc.js';
import { parseSpcCategoricalOutlook, type SpcDayOutlook } from '../../src/utils/spcOutlook.js';
import type { OpenMeteoForecastResponse } from '../../src/types/openmeteo.js';
import type { NwsTextProduct, PointsResponse } from '../../src/types/noaa.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';

/** 2026-04-28T14:00:00Z, one hour after the HIGH day's VALID_ISO 2026-04-28T13:00:00+00:00. */
const NOW = Date.UTC(2026, 3, 28, 14, 0);

/** Oklahoma City: inside the synthetic HIGH square (lat 34-37, lon -99 to -96) and SPC_DOMAIN_BOX. */
const OKC = { latitude: 35.47, longitude: -97.52 };

const SPC_PREFIX = '⛈️ **SPC convective outlook:**';
const HIGH_LINE_PREFIX = `${SPC_PREFIX} High Risk (level 5 of 5)`;
const DISCUSSION_HEADING = '## Forecast discussion';

function highDay(): SpcDayOutlook {
  return parseSpcCategoricalOutlook({
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        geometry: { type: 'Polygon', coordinates: [[[-99, 34], [-96, 34], [-96, 37], [-99, 37], [-99, 34]]] },
        properties: {
          DN: 8,
          LABEL: 'HIGH',
          VALID_ISO: '2026-04-28T13:00:00+00:00',
          EXPIRE_ISO: '2026-04-29T12:00:00+00:00',
        },
      },
    ],
  });
}

function openMeteoForecast(): OpenMeteoForecastResponse {
  return {
    latitude: 35.47,
    longitude: -97.52,
    generationtime_ms: 0.1,
    utc_offset_seconds: -18000,
    timezone: 'America/Chicago',
    timezone_abbreviation: 'CDT',
    elevation: 366,
    daily: {
      time: ['2026-04-28', '2026-04-29', '2026-04-30'],
      temperature_2m_max: [82, 79, 74],
      temperature_2m_min: [63, 60, 55],
    },
  };
}

const AFD: NwsTextProduct = {
  id: '0f9a1c2e-3b4d-4e5f-8a6b-7c8d9e0f1a2b',
  issuanceTime: '2026-04-28T11:00:00+00:00',
  productText: '\n000\nFXUS64 KOUN 281100\nAFDOUN\n\nArea Forecast Discussion\n\n$$\n',
};

describe('SPC line: get_forecast only, never the summary (dispatch)', () => {
  let tempDir: string;
  let client: Client;
  let spcSpy: ReturnType<typeof vi.spyOn>;
  let productSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    clearServiceCaches();
    tempDir = mkdtempSync(join(tmpdir(), 'weather-mcp-spc-summary-'));

    vi.spyOn(NominatimService.prototype, 'reverseCountry').mockResolvedValue('us');
    // The critical-alert banner's one fetch: no alerts, so no banner.
    vi.spyOn(NOAAService.prototype, 'getAlerts').mockResolvedValue({ features: [] } as never);
    vi.spyOn(OpenMeteoService.prototype, 'getForecast').mockResolvedValue(openMeteoForecast());
    // Stubbed so a mutant that forwards include_discussion renders the section
    // rather than an offline failure note.
    vi.spyOn(NOAAService.prototype, 'getPointData').mockResolvedValue({
      properties: { gridId: 'OUN', gridX: 40, gridY: 40, cwa: 'OUN', timeZone: 'America/Chicago' },
    } as unknown as PointsResponse);
    productSpy = vi.spyOn(NOAAService.prototype, 'getLatestTextProduct').mockResolvedValue(AFD);
    // Day 1 is the HIGH hit; days 2 and 3 are honest-empty (no feature).
    spcSpy = vi
      .spyOn(SpcService.prototype, 'getDayOutlook')
      .mockImplementation(async (day: 1 | 2 | 3) => (day === 1 ? highDay() : { features: [] }));

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createWeatherServer({
      locationStore: new LocationStore(join(tempDir, 'locations.json')),
    });
    await server.connect(serverTransport);
    client = new Client({ name: 'spc-summary-absent-test', version: '0.0.0' });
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
    const text = await call('get_forecast', { ...OKC, source: 'openmeteo', days: 1 });

    expect(spcSpy).toHaveBeenCalledTimes(3);
    const lines = text.split('\n').filter(line => line.startsWith(SPC_PREFIX));
    expect(lines).toEqual([`${HIGH_LINE_PREFIX}, 8 AM Tue – 7 AM Wed CDT`]);
  });

  it('get_weather_summary renders neither the line nor the discussion, and calls no SPC', async () => {
    const forecastText = await call('get_forecast', { ...OKC, source: 'openmeteo', days: 1 });
    expect(forecastText).toContain(HIGH_LINE_PREFIX);
    const callsBefore = spcSpy.mock.calls.length;
    expect(callsBefore).toBe(3);

    const summary = await call('get_weather_summary', {
      ...OKC,
      source: 'openmeteo',
      days: 1,
      include: ['forecast'],
      include_discussion: true,
    });

    // The forecast section did render (so absence is not a failed section).
    expect(summary).toContain('# Weather Summary');
    expect(summary).toContain('High 82°F / Low 63°F');
    expect(summary).not.toContain('## forecast (unavailable)');

    expect(summary).not.toContain(SPC_PREFIX);
    expect(summary).not.toContain(DISCUSSION_HEADING);
    expect(spcSpy.mock.calls.length).toBe(callsBefore);
    expect(productSpy).not.toHaveBeenCalled();
  });
});
