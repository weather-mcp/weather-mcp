/**
 * The SPC storm-report section reaches `get_historical_weather` through the real dispatch
 * (T4 of .devdocs/plan-spc-storm-reports-impl.md; G93, G126, G158).
 *
 * Driven over `InMemoryTransport` with the factory's own services stubbed at the prototype.
 * Assertions are on the SPC call count and the rendered text, never on argument positions
 * (G93). `CACHE_ENABLED=false` because `clearServiceCaches()` reaches only NOAA and
 * Open-Meteo (G158). The outlook seam is stubbed so no request is attempted (G70).
 * The RCC ACIS observed-days lookups are stubbed at the prototype too, so the positive
 * control also fails if the dispatch stops passing `acisService` (codex-M2).
 */
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'historical-storm-reports-dispatch-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
  process.env.CACHE_ENABLED = 'false';
});

import { createWeatherServer, clearServiceCaches } from '../../src/server/weatherServer.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { NominatimService } from '../../src/services/nominatim.js';
import { SpcService } from '../../src/services/spc.js';
import { AcisService } from '../../src/services/acis.js';
import { parseStormReportCsv } from '../../src/utils/stormReports.js';
import { parseObservedDays, type AcisObservedCandidate } from '../../src/utils/acisObserved.js';
import type { OpenMeteoHistoricalResponse } from '../../src/types/openmeteo.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';

const NEVADA_MO = { latitude: 37.8392, longitude: -94.3547 };
const BERLIN = { latitude: 52.52, longitude: 13.405 };
const SECTION = '## Storm Reports (NOAA SPC, preliminary)';
const DAY = '2025-04-02';
const OBSERVED = '## Observed at NEVADA (official daily record)';
/** About 1.2 km north of NEVADA_MO; qualifies on a one-day range. */
const NEVADA_STATION: AcisObservedCandidate = {
  sid: '235987 2',
  name: 'NEVADA',
  latitude: 37.85,
  longitude: -94.3547,
  tempCount: 1,
  precipCount: 1
};
const NEVADA_DAYS = parseObservedDays({ data: [[DAY, '70', '50', '0.25', '0.0', '0']] }, DAY, DAY);

const fixture = parseStormReportCsv(
  readFileSync(join(__dirname, '../fixtures/spc-reports-250402-filtered.csv'), 'utf8')
);

function archive(latitude: number, longitude: number): OpenMeteoHistoricalResponse {
  return {
    latitude,
    longitude,
    generationtime_ms: 0.1,
    utc_offset_seconds: 0,
    timezone: 'UTC',
    timezone_abbreviation: 'UTC',
    elevation: 300,
    daily: {
      time: [DAY],
      temperature_2m_max: [60],
      temperature_2m_min: [40],
    },
  } as unknown as OpenMeteoHistoricalResponse;
}

describe('get_historical_weather storm-report section (dispatch)', () => {
  let tempDir: string;
  let client: Client;
  let reportsSpy: ReturnType<typeof vi.spyOn>;
  let stationsSpy: ReturnType<typeof vi.spyOn>;
  let daysSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    // In summer time, as the dates asked for.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-06-15T18:00:00Z') });
    clearServiceCaches();
    tempDir = mkdtempSync(join(tmpdir(), 'weather-mcp-storm-dispatch-'));
    vi.spyOn(NominatimService.prototype, 'reverseCountry').mockResolvedValue('us');
    vi.spyOn(OpenMeteoService.prototype, 'getHistoricalWeather').mockImplementation(
      async (lat: number, lon: number) => archive(lat, lon)
    );
    vi.spyOn(SpcService.prototype, 'getDayOutlook').mockResolvedValue({ features: [] } as never);
    reportsSpy = vi
      .spyOn(SpcService.prototype, 'getStormReports')
      .mockResolvedValue({ status: 'published', file: fixture });
    stationsSpy = vi.spyOn(AcisService.prototype, 'findObservedStations').mockResolvedValue([NEVADA_STATION]);
    daysSpy = vi.spyOn(AcisService.prototype, 'getObservedDays').mockResolvedValue(NEVADA_DAYS);

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createWeatherServer({
      locationStore: new LocationStore(join(tempDir, 'locations.json')),
    });
    await server.connect(serverTransport);
    client = new Client({ name: 'historical-storm-reports-dispatch-test', version: '0.0.0' });
    await client.connect(clientTransport);
  });

  afterEach(async () => {
    await client.close();
    vi.useRealTimers();
    vi.restoreAllMocks();
    clearServiceCaches();
    rmSync(tempDir, { recursive: true, force: true });
  });

  async function call(args: Record<string, unknown>): Promise<string> {
    const result = await client.callTool({ name: 'get_historical_weather', arguments: args });
    const content = result.content as Array<{ type: string; text: string }>;
    return content.map(block => block.text).join('\n');
  }

  it('a US point in the gate calls the service once per day and renders the section (positive control)', async () => {
    const text = await call({ ...NEVADA_MO, start_date: DAY, end_date: DAY });

    // The day before too: its file has the first hours of the date in local time.
    expect(reportsSpy.mock.calls.map((call: unknown[]) => call[0])).toEqual(['2025-04-01', DAY]);
    expect(text).toContain(SECTION);
    expect(text).toContain(`### ${DAY}`);
    expect(text).toContain('Nevada');

    // The ACIS observed section through the same dispatch, after the storm section.
    expect(stationsSpy).toHaveBeenCalledTimes(1);
    expect(stationsSpy).toHaveBeenCalledWith(NEVADA_MO.latitude, NEVADA_MO.longitude, DAY, DAY, 20_000);
    expect(daysSpy).toHaveBeenCalledTimes(1);
    expect(daysSpy).toHaveBeenCalledWith('235987 2', DAY, DAY);
    expect(text).toContain(OBSERVED);
    expect(text).toContain(`| ${DAY} | 70°F | 50°F | 0.25 in | 0.0 in | 0.0 in |`);
    expect(text.indexOf(OBSERVED)).toBeGreaterThan(text.indexOf(SECTION));
  });

  it('calls the service once per day of a multi-day range', async () => {
    const text = await call({ ...NEVADA_MO, start_date: DAY, end_date: '2025-04-04' });

    expect(reportsSpy).toHaveBeenCalledTimes(4);
    expect(text).toContain(SECTION);
  });

  it('a non-US point makes no storm-report call and renders no section', async () => {
    vi.mocked(NominatimService.prototype.reverseCountry).mockResolvedValue('de');
    const text = await call({ ...BERLIN, start_date: DAY, end_date: DAY });

    expect(reportsSpy).not.toHaveBeenCalled();
    expect(stationsSpy).not.toHaveBeenCalled();
    expect(text).not.toContain(SECTION);
    expect(text).toContain('Historical Weather');
  });
});
