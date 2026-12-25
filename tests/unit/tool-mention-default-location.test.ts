/**
 * The configured default place is text of the server's owner. Its alias can read like a tool that is off, and
 * the local tool list still quotes it. The remote list never quotes it, and both are cleaned otherwise
 * (plan-missing-tool-texts, plan review R1).
 */

import { describe, it, expect, vi, afterEach } from 'vitest';

// The hint is built when the module loads.
vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all,-alerts,-list_saved_locations';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'tool-mention-default-location-test';
  process.env.WEATHER_DEFAULT_LOCATION = 'get_alerts';
});

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { toolConfig } from '../../src/config/tools.js';
import { createWeatherServer } from '../../src/server/weatherServer.js';

let client: Client;
afterEach(async () => { await client.close(); });

async function listed(remoteCallers: boolean): Promise<() => Promise<Array<Record<string, string>>>> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: 'tool-mention-default-location-test', version: '0.0.0' });
  await createWeatherServer({ locationStore: {} as never, remoteCallers }).connect(serverTransport);
  await client.connect(clientTransport);
  return async () => (await client.listTools()).tools
    .filter(tool => tool.inputSchema.properties?.city_name !== undefined)
    .map(tool => Object.fromEntries(
      Object.entries(tool.inputSchema.properties ?? {}).map(([key, value]) => [key, (value as { description: string }).description])
    ));
}

describe('a default place with the name of a tool that is off', () => {
  it.each([['local', false], ['remote', true]])('%s list, asked twice', async (_name, remoteCallers) => {
    const isEnabled = vi.spyOn(toolConfig, 'isEnabled');
    const list = await listed(remoteCallers);
    expect(isEnabled).not.toHaveBeenCalled();
    for (const tools of [await list(), await list()]) {
      expect(tools.length).toBeGreaterThan(10);
      for (const { latitude, location_name } of tools) {
        expect(location_name).toBe('A saved location alias, e.g. "home".');
        expect(latitude.split('("get_alerts")')).toHaveLength(remoteCallers ? 1 : 2);
        expect(latitude).toMatch(/default location/);
      }
    }
    const reads = isEnabled.mock.calls.length;
    await list();
    expect(isEnabled).toHaveBeenCalledTimes(reads);
    isEnabled.mockRestore();
  });
});
