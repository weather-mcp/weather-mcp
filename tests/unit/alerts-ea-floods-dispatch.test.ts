/**
 * Environment Agency flood warnings through the real MCP dispatch: `get_alerts` and
 * `get_weather_summary` both reach the section for a `gb` point, once each; a `de` point does not
 * call it. Factory instances are stubbed at the prototype (G70); every case stubs the EA method,
 * because the unit socket guard would otherwise answer EUNITNET (G89).
 */

import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.hoisted(() => {
  process.env.CACHE_ENABLED = 'false';
  process.env.ENABLED_TOOLS = 'all';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'alerts-ea-floods-dispatch-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
});

import { createWeatherServer, clearServiceCaches } from '../../src/server/weatherServer.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import { EnvironmentAgencyService } from '../../src/services/environmentAgency.js';
import { NominatimService } from '../../src/services/nominatim.js';
import { parseEaFloods } from '../../src/utils/eaFloodWarnings.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';

type MeteoAlarmPrivate = {
  makeRequest: (...args: Parameters<MeteoAlarmService['makeRequest']>) => Promise<unknown>;
};

const TETBURY = { latitude: 51.638, longitude: -2.159 };
const BERLIN = { latitude: 52.52, longitude: 13.405 };
const TETBURY_LIST = parseEaFloods(
  JSON.parse(readFileSync(new URL('../fixtures/ea-floods-tetbury-20261204.json', import.meta.url), 'utf8'))
);
const SECTION = '## Flood warnings — Environment Agency (England)';

describe('Environment Agency flood warnings through the MCP dispatch', () => {
  let tempDir: string;
  let client: Client;

  beforeEach(async () => {
    clearServiceCaches();
    tempDir = mkdtempSync(join(tmpdir(), 'weather-mcp-ea-floods-'));
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createWeatherServer({
      locationStore: new LocationStore(join(tempDir, 'locations.json'))
    });
    await server.connect(serverTransport);
    client = new Client({ name: 'alerts-ea-floods-dispatch-test', version: '0.0.0' });
    await client.connect(clientTransport);
  });

  afterEach(async () => {
    await client.close();
    vi.restoreAllMocks();
    clearServiceCaches();
    rmSync(tempDir, { recursive: true, force: true });
  });

  async function call(name: string, args: Record<string, unknown>) {
    const result = await client.callTool({ name, arguments: args });
    const content = result.content as Array<{ type: string; text: string }>;
    return { result, text: content[0].text };
  }

  function stubs(country: string) {
    vi.spyOn(NominatimService.prototype, 'reverseCountry').mockResolvedValue(country);
    vi.spyOn(MeteoAlarmService.prototype as unknown as MeteoAlarmPrivate, 'makeRequest').mockResolvedValue({
      warnings: []
    });
    return vi.spyOn(EnvironmentAgencyService.prototype, 'getFloodWarnings').mockResolvedValue(TETBURY_LIST);
  }

  it('get_alerts, gb point: renders the section and calls the service once', async () => {
    const spy = stubs('gb');
    const { text } = await call('get_alerts', TETBURY);

    expect(spy).toHaveBeenCalledTimes(1);
    expect(text).toContain(SECTION);
    expect(text).toContain('in force');
  });

  it('get_weather_summary, gb point: renders the section and calls the service once', async () => {
    const spy = stubs('gb');
    const { text } = await call('get_weather_summary', { ...TETBURY, include: ['alerts'] });

    expect(spy).toHaveBeenCalledTimes(1);
    expect(text).toContain(SECTION);
  });

  it('get_alerts, de point: the service is not called and no section renders', async () => {
    const spy = stubs('de');
    const { text } = await call('get_alerts', BERLIN);

    expect(spy).not.toHaveBeenCalled();
    expect(text).not.toContain(SECTION);
  });

  it('get_weather_summary, de point: the service is not called', async () => {
    const spy = stubs('de');
    const { text } = await call('get_weather_summary', { ...BERLIN, include: ['alerts'] });

    expect(spy).not.toHaveBeenCalled();
    expect(text).not.toContain(SECTION);
  });
});
