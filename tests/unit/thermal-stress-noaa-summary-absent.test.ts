/**
 * The NOAA path's per-day thermal-stress lines reach `get_forecast` and never
 * `get_weather_summary` (T4 of .devdocs/plan-noaa-forecast-thermal-stress-impl.md;
 * G19, G93, G126, G158).
 *
 * Both halves run through the real MCP dispatch over `InMemoryTransport`, with the
 * factory's own NOAA instance stubbed at the prototype. Assertions are on the text and
 * the gridpoint call, never on argument positions (G93). `CACHE_ENABLED=false` (G158).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi, type MockInstance } from 'vitest';
import { DateTime } from 'luxon';

vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'thermal-stress-noaa-summary-absent-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
  process.env.CACHE_ENABLED = 'false';
});

import { createWeatherServer, clearServiceCaches } from '../../src/server/weatherServer.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { NOAAService } from '../../src/services/noaa.js';
import { NominatimService } from '../../src/services/nominatim.js';
import { SpcService } from '../../src/services/spc.js';
import type { ForecastPeriod, GridpointDataSeries } from '../../src/types/noaa.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';

const PHOENIX = { latitude: 33.45, longitude: -112.07 };
const ZONE = 'America/Phoenix';
const HEAT_PREFIX = '🥵 **Heat stress (';

function hourly(values: readonly number[], uom: string): GridpointDataSeries {
  const start = DateTime.fromISO('2026-07-15', { zone: ZONE }).startOf('day');
  return {
    uom,
    values: values.map((value, i) => ({
      validTime: `${start.plus({ hours: i }).toUTC().toISO({ suppressMilliseconds: true })}/PT1H`,
      value,
    })),
  };
}

function hotGridpoint() {
  const temps = Array.from({ length: 24 }, (_, h) => (h === 15 ? 42 : 30));
  return {
    properties: {
      gridId: 'PSR',
      gridX: 159,
      gridY: 57,
      temperature: hourly(temps, 'wmoUnit:degC'),
      relativeHumidity: hourly(Array<number>(24).fill(40), 'wmoUnit:percent'),
      windSpeed: hourly(Array<number>(24).fill(10), 'wmoUnit:km_h-1'),
      skyCover: hourly(Array<number>(24).fill(10), 'wmoUnit:percent'),
    },
  };
}

function hotPeriod(): ForecastPeriod {
  return {
    number: 1,
    name: 'Wednesday',
    startTime: '2026-07-15T06:00:00-07:00',
    endTime: '2026-07-15T18:00:00-07:00',
    isDaytime: true,
    temperature: 108,
    temperatureUnit: 'F',
    temperatureTrend: null,
    probabilityOfPrecipitation: { unitCode: 'wmoUnit:percent', value: null },
    relativeHumidity: { unitCode: 'wmoUnit:percent', value: 20 },
    windSpeed: '5 mph',
    windDirection: 'S',
    icon: '',
    shortForecast: 'Sunny',
    detailedForecast: 'Sunny and hot.',
  } as ForecastPeriod;
}

describe('NOAA thermal-stress lines: get_forecast only, never the summary (dispatch)', () => {
  let tempDir: string;
  let client: Client;
  let gridSpy: MockInstance<NOAAService['getGridpointData']>;

  beforeEach(async () => {
    clearServiceCaches();
    tempDir = mkdtempSync(join(tmpdir(), 'weather-mcp-thermal-noaa-summary-'));
    vi.spyOn(NominatimService.prototype, 'reverseCountry').mockResolvedValue('us');
    vi.spyOn(NOAAService.prototype, 'getAlerts').mockResolvedValue({ features: [] } as never);
    vi.spyOn(NOAAService.prototype, 'getPointData').mockResolvedValue({
      properties: { gridId: 'PSR', gridX: 159, gridY: 57, timeZone: ZONE },
    } as never);
    vi.spyOn(NOAAService.prototype, 'getForecast').mockResolvedValue({
      properties: {
        updateTime: '2026-07-15T00:00:00-07:00',
        generatedAt: '2026-07-15T00:00:00-07:00',
        elevation: { unitCode: 'wmoUnit:m', value: 330 },
        periods: [hotPeriod()],
      },
    } as never);
    gridSpy = vi.spyOn(NOAAService.prototype, 'getGridpointData').mockResolvedValue(hotGridpoint() as never);
    vi.spyOn(SpcService.prototype, 'getDayOutlook').mockResolvedValue({ features: [] } as never);

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createWeatherServer({
      locationStore: new LocationStore(join(tempDir, 'locations.json')),
    });
    await server.connect(serverTransport);
    client = new Client({ name: 'thermal-stress-noaa-summary-absent-test', version: '0.0.0' });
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

  it('get_forecast on the NOAA path renders the heat line (positive control)', async () => {
    const text = await call('get_forecast', { ...PHOENIX, days: 1 });
    expect(text).toContain('*Data source: NOAA National Weather Service (US)*');
    expect(text.split('\n').filter((l) => l.startsWith(HEAT_PREFIX))).toHaveLength(1);
    expect(gridSpy).toHaveBeenCalled();
  });

  it('get_weather_summary renders no line for the same hot NOAA fixture', async () => {
    const forecastText = await call('get_forecast', { ...PHOENIX, days: 1 });
    expect(forecastText).toContain(HEAT_PREFIX);

    const summary = await call('get_weather_summary', { ...PHOENIX, days: 1, include: ['forecast'] });
    expect(summary).toContain('# Weather Summary');
    expect(summary).not.toContain('## forecast (unavailable)');
    // The summary's forecast section rendered this NOAA fixture (G10: present before absent counts).
    expect(summary).toContain('108');
    expect(summary).not.toContain(HEAT_PREFIX);
    expect(summary).not.toContain('🥶');
  });
});
