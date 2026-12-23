/**
 * Every location tool refuses a place name that is not a string.
 *
 * Driven through the real dispatch. A default location is set, so a name that was
 * skipped instead of refused would be answered for the default place and would
 * open a socket. The last two tests are the controls: they show that the geocoder
 * spy and the socket spy both see calls.
 */

import net from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// Pinned before the static imports below evaluate, which read them at load.
vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all';
  process.env.CACHE_ENABLED = 'false';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'location-name-dispatch-test';
  process.env.WEATHER_LIGHTNING_PREWARM = 'false';
  process.env.WEATHER_DEFAULT_LOCATION = '47.6062,-122.3321';
  process.env.LOG_PII = 'false';
});

import { createWeatherServer } from '../../src/server/weatherServer.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { GeocodingService } from '../../src/services/geocoding.js';
import { clearCityGeocodeCache } from '../../src/utils/locationResolver.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';

/** Written out, so a new location tool must join the list. */
const LOCATION_TOOLS = [
  'get_forecast',
  'get_current_conditions',
  'get_alerts',
  'get_historical_weather',
  'get_weather_summary',
  'get_air_quality',
  'get_marine_conditions',
  'get_weather_imagery',
  'get_lightning_activity',
  'get_river_conditions',
  'get_wildfire_info',
  'get_aviation_weather',
  'get_space_weather',
  'get_agricultural_weather',
  'get_climate_trend'
];

/** Arguments a tool needs before it reaches the location resolver. */
const REQUIRED_ARGS: Record<string, Record<string, unknown>> = {
  get_historical_weather: { start_date: '2020-01-01', end_date: '2020-01-01' }
};

describe('a place name that is not a string, through the dispatch', () => {
  let tempDir: string;
  let client: Client;

  beforeEach(async () => {
    clearCityGeocodeCache();
    tempDir = mkdtempSync(join(tmpdir(), 'weather-mcp-location-name-dispatch-'));
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createWeatherServer({
      locationStore: new LocationStore(join(tempDir, 'locations.json'))
    });
    await server.connect(serverTransport);
    client = new Client({ name: 'location-name-dispatch-test', version: '0.0.0' });
    await client.connect(clientTransport);
  });

  afterEach(async () => {
    await client.close();
    vi.restoreAllMocks();
    rmSync(tempDir, { recursive: true, force: true });
  });

  /** Call a tool and record what it asked of the geocoder and the network. */
  async function call(name: string, args: Record<string, unknown>) {
    const geocode = vi.spyOn(GeocodingService.prototype, 'geocode').mockResolvedValue([]);
    // No mock implementation: the call still reaches the refusal of tests/setup/no-network.ts.
    const connect = vi.spyOn(net.Socket.prototype, 'connect');
    const result = await client.callTool({ name, arguments: args });
    const content = result.content as Array<{ type: string; text: string }>;
    return {
      isError: result.isError,
      text: content[0].text,
      geocodes: geocode.mock.calls.length,
      sockets: connect.mock.calls.length
    };
  }

  it('the tools that take city_name are the listed ones', async () => {
    const { tools } = await client.listTools();
    const named = tools
      .filter(tool => 'city_name' in (tool.inputSchema.properties ?? {}))
      .map(tool => tool.name);
    expect(named.sort()).toEqual([...LOCATION_TOOLS].sort());
  });

  describe.each(LOCATION_TOOLS)('%s', tool => {
    it.each([
      ['city_name', { name: 'Seattle' }],
      ['location_name', ['home']]
    ])('refuses an object-typed %s', async (field, value) => {
      const answer = await call(tool, { ...REQUIRED_ARGS[tool], [field]: value });
      expect(answer).toEqual({
        isError: true,
        text: `Error: ${field} must be a string (received: object).`,
        geocodes: 0,
        sockets: 0
      });
    });
  });

  // The type rule lives in the resolver, so the station conflict is still the answer here.
  it('get_aviation_weather with a station and city_name false gives the conflict message', async () => {
    const answer = await call('get_aviation_weather', { station: 'KJFK', city_name: false });
    expect(answer).toEqual({
      isError: true,
      text: 'Error: Provide either station or a location (latitude and longitude, location_name, or city_name), not both.',
      geocodes: 0,
      sockets: 0
    });
  });

  it('control: a string city_name reaches the geocoder spy', async () => {
    const answer = await call('get_climate_trend', { city_name: 'Seattle' });
    expect(answer.isError).toBe(true);
    expect(answer.geocodes).toBe(1);
  });

  // get_climate_trend never retries, so the refused request ends the call at once.
  it('control: with no location the default is used and the socket spy sees the request', async () => {
    const answer = await call('get_climate_trend', {});
    expect(answer.isError).toBe(true);
    expect(answer.geocodes).toBe(0);
    expect(answer.sockets).toBeGreaterThanOrEqual(1);
  });
});
