/**
 * The factory serves the server instructions and the three prompts (T2 of
 * .devdocs/plan-mcp-prompts-impl.md), over an in-process client.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'standard';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'prompts-factory-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
});

// Import the factory exactly once, statically (G21).
import { createWeatherServer } from '../../src/server/weatherServer.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { toolConfig } from '../../src/config/tools.js';
import { SERVER_INSTRUCTIONS, getPrompt } from '../../src/server/prompts.js';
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

describe('prompts from the factory (ENABLED_TOOLS=standard)', () => {
  it('serves the instructions and advertises prompts beside tools', () => {
    expect(client.getInstructions()).toBe(SERVER_INSTRUCTIONS);
    const caps = client.getServerCapabilities();
    expect(caps?.prompts).toBeDefined();
    expect(caps?.tools).toBeDefined();
  });

  it('lists the three prompts', async () => {
    const { prompts } = await client.listPrompts();
    expect(prompts.map((p) => p.name)).toEqual(['severe_weather_briefing', 'trip_weather_check', 'compare_places']);
  });

  it.each([
    ['severe_weather_briefing', { location: 'Paris' }],
    ['trip_weather_check', { destination: 'Paris', dates: 'next week' }],
    ['compare_places', { places: 'Lyon, Nice' }],
  ])('%s returns the pure module output as one user message', async (name, args) => {
    const result = await client.getPrompt({ name, arguments: args });
    expect(result.messages).toHaveLength(1);
    expect(result.messages[0].role).toBe('user');
    expect(result.messages[0].content).toEqual(getPrompt(name, args, toolConfig.getEnabledTools()).messages[0].content);
  });

  it.each([
    ['severe_weather_briefing', {}, 'Missing required argument "location".', 'location'],
    ['trip_weather_check', { destination: 'x'.repeat(201) }, 'Argument "destination" is longer than 200 characters.', 'destination'],
    ['compare_places', { places: 'Lyon' }, 'Argument "places" must list 2 to 5 places, separated by commas.', 'places'],
    ['nope', {}, 'Unknown prompt.', 'name'],
  ])('%s with a fault arrives as -32602 with the fixed detail', async (name, args, detail, argument) => {
    const error = await refusal(name, args as Record<string, string>);
    expect(error.code).toBe(-32602);
    expect(error.message).toBe(clientMessage(detail));
    expect(error.data).toEqual({ argument });
  });

  it('a wrong-type argument reaches the server and its error does not echo the value', async () => {
    let caught: unknown;
    try {
      await client.getPrompt({ name: 'severe_weather_briefing', arguments: { location: 987654 } as unknown as Record<string, string> });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(McpError);
    const error = caught as McpError;
    // The SDK's own request schema (arguments: record of string) rejects it on the server
    // before getPrompt runs, and answers -32603 (protocol.js:426). Observed 2026-11-30.
    expect(error.code).toBe(-32603);
    expect(error.message).not.toContain('987654');
  });
});
