/** Four tools whose dispatch arm had no other test: each call gives a result that only its own handler gives. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Pinned before the static imports below evaluate, which read them at load.
vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all';
  process.env.CACHE_ENABLED = 'false';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'tool-dispatch-arms-test';
  process.env.WEATHER_LIGHTNING_PREWARM = 'false';
  process.env.WEATHER_DEFAULT_LOCATION = '';
});

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createWeatherServer } from '../../src/server/weatherServer.js';
import { blitzortungService } from '../../src/services/blitzortung.js';
import { GeocodingService } from '../../src/services/geocoding.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { NOAAService } from '../../src/services/noaa.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';

let tempDir: string;
let store: LocationStore;
let client: Client;

beforeEach(async () => {
  tempDir = mkdtempSync(join(tmpdir(), 'weather-mcp-dispatch-arms-'));
  store = new LocationStore(join(tempDir, 'locations.json'));
  store.set('cabin', { name: 'The cabin', latitude: 39.1, longitude: -120.03 });
  store.set('home', { name: 'The house', latitude: 47.6, longitude: -122.33 });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await createWeatherServer({ locationStore: store }).connect(serverTransport);
  client = new Client({ name: 'tool-dispatch-arms-test', version: '0.0.0' });
  await client.connect(clientTransport);
});
afterEach(async () => {
  await client.close();
  vi.restoreAllMocks();
  rmSync(tempDir, { recursive: true, force: true });
});

async function answerOf(name: string, args: Record<string, unknown>): Promise<string> {
  const result = await client.callTool({ name, arguments: args });
  expect(result.isError).toBeUndefined();
  return (result.content as Array<{ text: string }>)[0]!.text;
}

describe('each tool reaches its own handler', () => {
  it('remove_saved_location removes the alias and only that one', async () => {
    expect(await answerOf('remove_saved_location', { alias: 'cabin' })).toContain('Successfully removed location');
    expect(store.has('cabin')).toBe(false);
    expect(store.has('home')).toBe(true);
  });

  it('search_location looks the query up', async () => {
    const geocode = vi.spyOn(GeocodingService.prototype, 'geocode').mockResolvedValue([
      { name: 'Zedville', latitude: 12.34, longitude: 56.78, display_name: 'Zedville, Nowhere', confidence: 'high', source: 'nominatim' }
    ]);
    expect(await answerOf('search_location', { query: 'zed town' })).toContain('Zedville');
    expect(geocode.mock.calls.map(c => c[0])).toEqual(['zed town']);
  });

  it('check_service_status probes both services', async () => {
    const probe = {
      operational: true, outcome: 'ok' as const, httpStatus: 200, message: 'up', statusPage: 'https://example.com',
      timestamp: '2026-06-15T12:00:00.000Z'
    };
    const noaa = vi.spyOn(NOAAService.prototype, 'checkServiceStatus').mockResolvedValue(probe);
    const openMeteo = vi.spyOn(OpenMeteoService.prototype, 'checkServiceStatus').mockResolvedValue(probe);
    expect(await answerOf('check_service_status', {})).toContain('# Weather API Service Status');
    expect([noaa.mock.calls.length, openMeteo.mock.calls.length]).toEqual([1, 1]);
  });

  it('get_lightning_activity asks for strikes at the place', async () => {
    const strikes = vi.spyOn(blitzortungService, 'getLightningStrikes').mockResolvedValue([]);
    expect(await answerOf('get_lightning_activity', { latitude: 30.5, longitude: -90.25 })).toContain('# ⚡ Lightning Activity Report');
    expect(strikes.mock.calls.map(c => c.slice(0, 2))).toEqual([[30.5, -90.25]]);
  });
});
