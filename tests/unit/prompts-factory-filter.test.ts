/**
 * With get_alerts disabled, the two prompts that direct it are hidden and refused
 * (T2 of .devdocs/plan-mcp-prompts-impl.md).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all,-alerts';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'prompts-factory-filter-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
});

// Import the factory exactly once, statically (G21).
import { createWeatherServer } from '../../src/server/weatherServer.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { toolConfig } from '../../src/config/tools.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { McpError } from '@modelcontextprotocol/sdk/types.js';

let tempDir: string;
let client: Client;

beforeEach(async () => {
  tempDir = mkdtempSync(join(tmpdir(), 'weather-mcp-prompts-'));
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createWeatherServer({ locationStore: new LocationStore(join(tempDir, 'locations.json')) });
  await server.connect(serverTransport);
  client = new Client({ name: 'prompts-factory-test', version: '0.0.0' });
  await client.connect(clientTransport);
});

afterEach(async () => {
  await client.close();
  rmSync(tempDir, { recursive: true, force: true });
});

async function refusal(name: string, args: Record<string, string>): Promise<McpError> {
  try {
    await client.getPrompt({ name, arguments: args });
  } catch (error) {
    expect(error).toBeInstanceOf(McpError);
    return error as McpError;
  }
  throw new Error('expected a refusal');
}

/** An SDK Client wraps the server's McpError again, so the detail arrives double-prefixed (rev 2, codex-R2). */
function clientMessage(detail: string): string {
  return `MCP error -32602: MCP error -32602: ${detail}`;
}

describe('prompts from the factory (ENABLED_TOOLS=all,-alerts)', () => {
  it('positive control: get_alerts is disabled and get_forecast is enabled', () => {
    expect(toolConfig.isEnabled('get_alerts')).toBe(false);
    expect(toolConfig.isEnabled('get_forecast')).toBe(true);
  });

  it('lists only compare_places', async () => {
    const { prompts } = await client.listPrompts();
    expect(prompts.map((p) => p.name)).toEqual(['compare_places']);
  });

  it.each([
    ['severe_weather_briefing', { location: 'Paris' }],
    ['trip_weather_check', { destination: 'Paris' }],
  ])('%s is refused with the disabled text', async (name, args) => {
    const error = await refusal(name, args);
    expect(error.code).toBe(-32602);
    expect(error.message).toBe(clientMessage(`Prompt "${name}" is not available: a tool it uses is disabled by ENABLED_TOOLS.`));
    expect(error.data).toEqual({ argument: 'name' });
  });
});
