/**
 * The tool dispatch: what the error log holds, what a call with no `arguments` does, and how the
 * "is not enabled" refusal quotes the name. Driven through the real factory over MCP.
 */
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
  process.env.ANALYTICS_SALT = 'tool-dispatch-checks-test';
  process.env.WEATHER_LIGHTNING_PREWARM = 'false';
  process.env.WEATHER_DEFAULT_LOCATION = '';
  process.env.LOG_PII = 'false';
  process.env.LOG_LEVEL = '0';
});

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { TOOL_NAMES, toolConfig } from '../../src/config/tools.js';
import { createWeatherServer } from '../../src/server/weatherServer.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { NOAAService } from '../../src/services/noaa.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';

/** Written out: the location tools with no required argument. */
const LOCATION_TOOLS = [
  'get_forecast', 'get_current_conditions', 'get_alerts', 'get_weather_summary', 'get_air_quality',
  'get_marine_conditions', 'get_weather_imagery', 'get_lightning_activity', 'get_river_conditions',
  'get_wildfire_info', 'get_aviation_weather', 'get_space_weather', 'get_agricultural_weather', 'get_climate_trend'
];
const ALIAS_TOOLS = ['save_location', 'get_saved_location', 'remove_saved_location'];

let tempDir: string;
let client: Client;
let lines: string[];

async function connect(remoteCallers: boolean): Promise<void> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createWeatherServer({ locationStore: new LocationStore(join(tempDir, 'locations.json')), remoteCallers });
  await server.connect(serverTransport);
  client = new Client({ name: 'tool-dispatch-checks-test', version: '0.0.0' });
  await client.connect(clientTransport);
}

beforeEach(async () => {
  tempDir = mkdtempSync(join(tmpdir(), 'weather-mcp-dispatch-checks-'));
  lines = [];
  vi.spyOn(console, 'error').mockImplementation((...parts: unknown[]) => { lines.push(parts.map(String).join(' ')); });
  await connect(false);
});
afterEach(async () => {
  await client.close();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(tempDir, { recursive: true, force: true });
});

/** Send exactly these params; one with no `arguments` key sends none. */
async function send(params: { name: string; arguments?: Record<string, unknown> }) {
  const result = await client.callTool(params);
  return { isError: result.isError, text: (result.content as Array<{ text: string }>)[0]!.text };
}
/** The metadata of the one failed-call record. */
function record(): Record<string, unknown> {
  const failed = lines.filter(line => line.includes('Tool execution error'));
  expect(failed).toHaveLength(1);
  return (JSON.parse(failed[0]!) as { metadata: Record<string, unknown> }).metadata;
}

describe('the record of a failed call', () => {
  it('names the declared arguments in call order and counts the others', async () => {
    await send({
      name: 'get_alerts',
      arguments: { longitude: 'ZQPLACE7731', 'my home in ZQPLACE7731': 1, latitude: 'ZQPLACE7731' }
    });
    expect(record()).toEqual({ tool: 'get_alerts', name: 'Error', argKeys: ['longitude', 'latitude'], extraArgCount: 1 });
    expect(lines.join('\n')).not.toContain('ZQPLACE7731');
  });

  it('says a count of 0', async () => {
    await send({ name: 'get_alerts', arguments: { latitude: 1 } });
    expect(record()).toEqual({ tool: 'get_alerts', name: 'Error', argKeys: ['latitude'], extraArgCount: 0 });
  });

  it.each([
    ['a long made-up name', 'ZQPLACE7731 ' + 'x'.repeat(5000)],
    ['constructor', 'constructor'],
    ['__proto__', '__proto__']
  ])('calls a tool it does not have unknown: %s', async (_label, name) => {
    await send({ name, arguments: { latitude: 1, city: 'ZQPLACE7731' } });
    expect(record()).toEqual({ tool: 'unknown', name: 'Error', argKeys: [], extraArgCount: 2 });
    expect(lines.join('\n')).not.toMatch(/ZQPLACE7731|xxxx|constructor|__proto__/);
  });

  // The SDK's parse drops an argument named __proto__, so only constructor is counted.
  it('does not take an inherited name for a declared one', async () => {
    await send({ name: 'get_alerts', arguments: JSON.parse('{"latitude":1,"__proto__":1,"constructor":2}') as Record<string, unknown> });
    expect(record()).toEqual({ tool: 'get_alerts', name: 'Error', argKeys: ['latitude'], extraArgCount: 1 });
    expect(lines.join('\n')).not.toMatch(/__proto__|constructor/);
  });

  it('names a tool that exists but is not enabled', async () => {
    vi.spyOn(toolConfig, 'isEnabled').mockReturnValue(false);
    await send({ name: 'get_alerts', arguments: { latitude: 1 } });
    expect(record().tool).toBe('get_alerts');
  });

  it('holds the whole arguments with LOG_PII, without the saved name', async () => {
    vi.stubEnv('LOG_PII', 'true');
    await send({ name: 'save_location', arguments: { name: 'ZQADDRESS', note: 'extra words', latitude: 1 } });
    const metadata = record();
    expect(metadata).toMatchObject({ tool: 'save_location', argKeys: ['name', 'latitude'], extraArgCount: 1 });
    expect(metadata.args).toBe('{"note":"extra words","latitude":1}');
    expect(lines.join('\n')).not.toContain('ZQADDRESS');
  });

  it('with LOG_PII, an unknown tool is named by the error text only', async () => {
    vi.stubEnv('LOG_PII', 'true');
    await send({ name: 'my_tool', arguments: {} });
    const metadata = record();
    expect(metadata.tool).toBe('unknown');
    expect(metadata.message).toContain("Tool 'my_tool' is not enabled.");
  });
});

describe('a call with no arguments', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-06-15T12:00:00Z') });
    const probe = {
      operational: true, outcome: 'ok' as const, httpStatus: 200, message: 'up', statusPage: 'https://example.com',
      timestamp: '2026-06-15T12:00:00.000Z'
    };
    vi.spyOn(NOAAService.prototype, 'checkServiceStatus').mockResolvedValue(probe);
    vi.spyOn(OpenMeteoService.prototype, 'checkServiceStatus').mockResolvedValue(probe);
  });

  describe.each([false, true])('remote caller: %s', remote => {
    it.each([...TOOL_NAMES])('%s answers as with an empty object', async name => {
      if (remote) {
        await client.close();
        await connect(true);
      }
      const answer = await send({ name });
      expect(answer).toEqual(await send({ name, arguments: {} }));
      expect(answer.text).not.toMatch(/Cannot read properties|internal error/);

      if (LOCATION_TOOLS.includes(name)) {
        expect(answer.isError).toBe(true);
        expect(answer.text).toContain('Provide one of:');
      } else if (ALIAS_TOOLS.includes(name)) {
        expect(answer).toEqual({ isError: true, text: 'Error: alias parameter is required and must be a string' });
      } else if (name === 'search_location') {
        expect(answer).toEqual({ isError: true, text: 'Error: query parameter is required and must be a string' });
      } else if (name === 'get_historical_weather') {
        expect(answer.isError).toBe(true);
        expect(answer.text).toContain('start_date');
      } else {
        expect(['check_service_status', 'list_saved_locations']).toContain(name);
        expect(answer.isError).toBeUndefined();
      }
    });
  });

  // get_climate_trend never retries, so the refused request ends the call at once.
  it('takes the default location when one is set', async () => {
    vi.stubEnv('WEATHER_DEFAULT_LOCATION', '47.6062,-122.3321');
    const table = vi.spyOn(OpenMeteoService.prototype, 'getClimateTrendTable');
    await send({ name: 'get_climate_trend' });
    expect(table.mock.calls.map(c => c.slice(0, 2))).toEqual([[47.6062, -122.3321]]);
  });
});

describe('the refusal of a tool that is not enabled', () => {
  it.each([
    ['a plain name', 'get_weather', 'get_weather'],
    ['a long name, cut', 'x'.repeat(5000), 'x'.repeat(64) + '\u2026'],
    ['a line break, visible', 'a\nb', 'a\\nb'],
    ['a name like a network code', 'ETIMEDOUT', 'ETIMEDOUT']
  ])('quotes %s', async (_label, name, quoted) => {
    const connectSpy = vi.spyOn(net.Socket.prototype, 'connect');
    const expected = { isError: true, text: `Error: Tool '${quoted}' is not enabled. Please check your ENABLED_TOOLS configuration.` };
    expect(await send({ name, arguments: {} })).toEqual(expected);
    await client.close();
    await connect(true);
    expect(await send({ name, arguments: {} })).toEqual(expected);
    expect(connectSpy).not.toHaveBeenCalled();
  });
});
