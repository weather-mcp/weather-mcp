/** A bad unit is one error for the whole weather summary, before the place is looked up. Through the dispatch. */
import net from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Pinned before the static imports below evaluate, which read them at load.
vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all';
  process.env.CACHE_ENABLED = 'false';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'weather-summary-units-test';
  process.env.WEATHER_LIGHTNING_PREWARM = 'false';
  process.env.WEATHER_DEFAULT_LOCATION = '';
});

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createWeatherServer } from '../../src/server/weatherServer.js';
import { GeocodingService } from '../../src/services/geocoding.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { clearCityGeocodeCache } from '../../src/utils/locationResolver.js';

const ACCEPTED: Array<[string, string]> = [
  ['units', 'imperial, metric'],
  ['temperature_unit', 'F, C'],
  ['wind_speed_unit', 'mph, kmh, ms, kn'],
  ['precipitation_unit', 'inch, mm'],
  ['pressure_unit', 'inHg, hPa'],
  ['distance_unit', 'mi, km'],
  ['time_format', '12h, 24h']
];

let tempDir: string;
let client: Client;

beforeEach(async () => {
  clearCityGeocodeCache();
  tempDir = mkdtempSync(join(tmpdir(), 'weather-mcp-summary-units-'));
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await createWeatherServer({ locationStore: new LocationStore(join(tempDir, 'locations.json')) }).connect(serverTransport);
  client = new Client({ name: 'weather-summary-units-test', version: '0.0.0' });
  await client.connect(clientTransport);
});
afterEach(async () => {
  await client.close();
  vi.restoreAllMocks();
  rmSync(tempDir, { recursive: true, force: true });
});

async function summary(args: Record<string, unknown>) {
  const geocode = vi.spyOn(GeocodingService.prototype, 'geocode').mockResolvedValue([]);
  // No mock implementation: the call still reaches the refusal of tests/setup/no-network.ts.
  const socket = vi.spyOn(net.Socket.prototype, 'connect');
  const result = await client.callTool({ name: 'get_weather_summary', arguments: args });
  return {
    isError: result.isError,
    text: (result.content as Array<{ text: string }>)[0]!.text,
    geocodes: geocode.mock.calls.length,
    sockets: socket.mock.calls.length
  };
}

describe('get_weather_summary with a unit it does not know', () => {
  it.each(ACCEPTED)('%s is refused before any request', async (unit, accepted) => {
    const refused = {
      isError: true, text: `Error: Invalid ${unit}: "kelvin". Accepted values: ${accepted}.`, geocodes: 0, sockets: 0
    };
    expect(await summary({ city_name: 'Paris', [unit]: 'kelvin' })).toEqual(refused);
    expect(await summary({ city_name: 'Paris', [unit]: 'kelvin', include: ['alerts'] })).toEqual(refused);
  });

  it('names an object by its kind', async () => {
    expect((await summary({ city_name: 'Paris', units: { toString: null } })).text)
      .toBe('Error: Invalid units: "[object]". Accepted values: imperial, metric.');
  });

  it('is named after a bad source, and before a missing place or a bad include', async () => {
    expect((await summary({ city_name: 'Paris', units: 'kelvin', source: 'metar' })).text).toContain('source');
    expect((await summary({ units: 'kelvin' })).text).toContain('Invalid units');
    expect((await summary({ city_name: 'Paris', units: 'kelvin', include: ['tides'] })).text).toContain('Invalid units');
  });

  it.each([[null], [''], ['metric'], ['METRIC'], [['metric']]])('control: units %j goes on to the place', async units => {
    expect((await summary({ city_name: 'Paris', units })).geocodes).toBe(1);
  });
});
