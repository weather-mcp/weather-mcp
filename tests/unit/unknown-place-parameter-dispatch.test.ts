/**
 * A place sent only under a name that the tool does not have is refused before any handler runs.
 *
 * Driven through the real dispatch. A default location is set, so a lost name would be answered
 * for the default place and would open a socket. The controls at the end show that the geocoder
 * spy and the socket spy both see calls.
 */
import net from 'node:net';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Pinned before the static imports below evaluate, which read them at load.
vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all';
  process.env.CACHE_ENABLED = 'false';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'unknown-place-parameter-test';
  process.env.WEATHER_LIGHTNING_PREWARM = 'false';
  process.env.WEATHER_DEFAULT_LOCATION = '47.6062,-122.3321';
  process.env.LOG_PII = 'false';
  process.env.LOG_LEVEL = '0';
});

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { toolConfig } from '../../src/config/tools.js';
import { createWeatherServer } from '../../src/server/weatherServer.js';
import { GeocodingService } from '../../src/services/geocoding.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { clearCityGeocodeCache } from '../../src/utils/locationResolver.js';

/** Written out, so a new location tool must join the list. */
const LOCATION_TOOLS = [
  'get_forecast', 'get_current_conditions', 'get_alerts', 'get_historical_weather', 'get_weather_summary',
  'get_air_quality', 'get_marine_conditions', 'get_weather_imagery', 'get_lightning_activity', 'get_river_conditions',
  'get_wildfire_info', 'get_aviation_weather', 'get_space_weather', 'get_agricultural_weather', 'get_climate_trend'
];
/** Without them the tool would refuse the call for another reason. */
const REQUIRED_ARGS: Record<string, Record<string, unknown>> = {
  get_historical_weather: { start_date: '2020-01-01', end_date: '2020-01-01' }
};
const COMMON = 'Send the place as city_name (a place name), location_name (a saved alias), or latitude and longitude';
const text = (tool: string, name: string): string => tool === 'save_location'
  ? `Error: save_location has no parameter "${name}". Send the place as location_query, or as latitude, longitude and name. Nothing was saved.`
  : `Error: ${tool} has no parameter "${name}". ${COMMON}${tool === 'get_aviation_weather' ? ', or send station (an ICAO code).' : '.'}`;

let tempDir: string;
let client: Client;
const storeFile = (): string => join(tempDir, 'locations.json');

async function connect(remoteCallers: boolean): Promise<void> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createWeatherServer({ locationStore: new LocationStore(storeFile()), remoteCallers });
  await server.connect(serverTransport);
  client = new Client({ name: 'unknown-place-parameter-test', version: '0.0.0' });
  await client.connect(clientTransport);
}

beforeEach(async () => {
  clearCityGeocodeCache();
  tempDir = mkdtempSync(join(tmpdir(), 'weather-mcp-unknown-place-'));
  new LocationStore(storeFile()).set('cabin', {
    name: 'Lake Tahoe, CA', latitude: 39.0968, longitude: -120.0324
  });
  await connect(false);
});
afterEach(async () => {
  await client.close();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(tempDir, { recursive: true, force: true });
});

/** Call a tool and record what it asked of the geocoder and the network, and whether the store changed. */
async function call(name: string, args: Record<string, unknown>) {
  const geocode = vi.spyOn(GeocodingService.prototype, 'geocode').mockResolvedValue([]);
  // No mock implementation: the call still reaches the refusal of tests/setup/no-network.ts.
  const socket = vi.spyOn(net.Socket.prototype, 'connect');
  const load = vi.spyOn(LocationStore.prototype, 'load');
  const before = readFileSync(storeFile(), 'utf8');
  const result = await client.callTool({ name, arguments: args });
  return {
    isError: result.isError,
    text: (result.content as Array<{ type: string; text: string }>)[0]!.text,
    geocodes: geocode.mock.calls.length,
    sockets: socket.mock.calls.length,
    loads: load.mock.calls.length,
    storeSame: readFileSync(storeFile(), 'utf8') === before && readdirSync(tempDir).join() === 'locations.json'
  };
}
const refused = (tool: string, name: string) => ({
  isError: true, text: text(tool, name), geocodes: 0, sockets: 0, loads: 0, storeSame: true
});

describe('refused before any request, read or write', () => {
  it('the checked tools are the listed ones and save_location', async () => {
    const { tools } = await client.listTools();
    const checked = tools.filter(tool => 'latitude' in (tool.inputSchema.properties ?? {})).map(tool => tool.name);
    expect(checked.sort()).toEqual([...LOCATION_TOOLS, 'save_location'].sort());
  });

  it.each(LOCATION_TOOLS)('%s with city', async tool => {
    expect(await call(tool, { ...REQUIRED_ARGS[tool], city: 'Paris' })).toEqual(refused(tool, 'city'));
  });

  it.each([
    ['get_alerts', { alias: 'cabin' }, 'alias'],
    ['get_aviation_weather', { icao: 'KJFK' }, 'icao'],
    ['get_aviation_weather', { station: '    ', icao: 'KJFK' }, 'icao'],
    ['save_location', { alias: 'cabin', city_name: 'Denver, Colorado' }, 'city_name'],
    ['save_location', { alias: 'cabin', location: 'Denver, Colorado' }, 'location'],
    ['save_location', { alias: 'cabin', lat: 39.7, lon: -105 }, 'lat'],
    ['save_location', { alias: 'cabin', notes: 'new', state: 'CA' }, 'state'],
    ['save_location', { alias: 'new place', city_name: 'Denver, Colorado' }, 'city_name']
  ])('%s with %j', async (tool, args, name) => {
    expect(await call(tool, args)).toEqual(refused(tool, name));
  });

  it('with no default set, the text is the same', async () => {
    vi.stubEnv('WEATHER_DEFAULT_LOCATION', '');
    expect(await call('get_alerts', { city: 'Paris' })).toEqual(refused('get_alerts', 'city'));
  });

  it('for a remote caller, the text is the same', async () => {
    await client.close();
    await connect(true);
    expect(await call('get_alerts', { city: 'Paris' })).toEqual(refused('get_alerts', 'city'));
  });

  it('the place is in neither the text nor the log', async () => {
    const lines: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...parts: unknown[]) => { lines.push(parts.map(String).join(' ')); });
    const answer = await call('get_alerts', { city: 'ZQPLACE7731' });
    expect(answer.isError).toBe(true);
    expect(answer.text).not.toContain('ZQPLACE7731');
    expect(lines.filter(l => l.includes('Tool execution error'))).toHaveLength(1);
    expect(lines.join('\n')).not.toContain('ZQPLACE7731');
  });
});

describe('the order of the checks', () => {
  it('a tool that is not enabled says so first', async () => {
    vi.spyOn(toolConfig, 'isEnabled').mockReturnValue(false);
    expect((await call('get_alerts', { city: 'Paris' })).text).toContain("Tool 'get_alerts' is not enabled.");
  });

  it.each(['nope', 'constructor'])('a name that is not a tool: %s', async name => {
    vi.spyOn(toolConfig, 'isEnabled').mockReturnValue(true);
    expect((await call(name, { city: 'Paris' })).text).toBe(`Error: Unknown tool: ${name}`);
  });
});

// get_climate_trend never retries, so the refused request ends the call at once.
describe('controls: these calls go on', () => {
  it.each([
    [{}, 47.6062, -122.3321],
    [{ foo: 1 }, 47.6062, -122.3321],
    [{ latitude: 48.85, longitude: 2.35, city: 'Paris' }, 48.85, 2.35]
  ])('%j asks for %d, %d', async (args, latitude, longitude) => {
    const table = vi.spyOn(OpenMeteoService.prototype, 'getClimateTrendTable');
    const answer = await call('get_climate_trend', args);
    expect(answer.geocodes).toBe(0);
    expect(answer.sockets).toBeGreaterThanOrEqual(1);
    expect(table.mock.calls.map(c => c.slice(0, 2))).toEqual([[latitude, longitude]]);
  });

  it('a city_name beside a country reaches the geocoder', async () => {
    expect((await call('get_climate_trend', { city_name: 'Paris', country: 'France' })).geocodes).toBe(1);
    expect(vi.mocked(GeocodingService.prototype.geocode).mock.calls[0]![0]).toBe('Paris');
  });

  it('a change of notes with an unknown harmless name is saved', async () => {
    const answer = await call('save_location', { alias: 'cabin', notes: 'new', color: 'red' });
    expect(answer.isError).toBeUndefined();
    expect(answer.text).toContain('# Updated Location');
    expect(answer.loads).toBeGreaterThan(0);
    expect(new LocationStore(storeFile()).get('cabin')).toMatchObject({ notes: 'new', latitude: 39.0968, longitude: -120.0324 });
  });

  it('search_location keeps its own message', async () => {
    expect((await call('search_location', { location: 'Paris' })).text).toContain('query parameter is required');
  });
});
