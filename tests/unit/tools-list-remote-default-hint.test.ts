/**
 * The default-location hint in `tools/list`, local against remote
 * (plan-default-location-remote-echo T2).
 *
 * With WEATHER_DEFAULT_LOCATION set, a local factory lists the module's
 * TOOL_DEFINITIONS unchanged: the shared `latitude` description quotes the
 * configured value. A remote factory (`remoteCallers: true`) lists copies whose
 * shared `latitude` carries the same sentence without the value. The copies are
 * matched by identity with the shared schema object, so a tool with its own
 * `latitude` (save_location) is listed as it is, and nothing in the module is
 * written.
 *
 * The default is pinned non-empty here, so this is its own file: every other
 * factory test pins it empty (`vi.hoisted`). "Default unset → no hint on either
 * side" is held by those locks (tools-list-budget.test.ts, the factory test);
 * a row here would need a module re-import (GOTCHAS G21).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, afterEach, vi } from 'vitest';

// Pinned before the factory's static import evaluates (GOTCHAS G61, G26): the hint
// is computed at module load.
vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'tools-list-remote-default-hint-test';
  process.env.WEATHER_DEFAULT_LOCATION = '221B Baker Street';
});

import { createWeatherServer, TOOL_DEFINITIONS } from '../../src/server/weatherServer.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { toolConfig } from '../../src/config/tools.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';

const VALUE = '221B Baker Street';
const LATITUDE_BASE = 'Latitude (-90 to 90). Not required if location_name or city_name is provided.';
const REMOTE_HINT = ` If the user does not specify a location, omit all location parameters — the server's configured default location is used.`;
const LOCAL_HINT = ` If the user does not specify a location, omit all location parameters — the server's configured default location ("${VALUE}") is used.`;
const REMOTE_LATITUDE_DESCRIPTION = `${LATITUDE_BASE}${REMOTE_HINT}`;
const LOCAL_LATITUDE_DESCRIPTION = `${LATITUDE_BASE}${LOCAL_HINT}`;

interface LatitudeShape {
  type?: string;
  description?: string;
  minimum?: number;
  maximum?: number;
}
interface ToolShape {
  name: string;
  title?: string;
  annotations?: Record<string, unknown>;
  inputSchema: { properties?: Record<string, unknown> };
}

// Taken at file load, before any factory in this file is built.
const LOAD_TIME_SNAPSHOT = structuredClone(TOOL_DEFINITIONS);
const DEFS = TOOL_DEFINITIONS as unknown as Record<string, ToolShape>;
// get_forecast spreads LOCATION_SCHEMA_PROPERTIES, so its latitude IS the shared object.
const SHARED_LATITUDE = DEFS.get_forecast.inputSchema.properties!.latitude;
const SHARED_TOOL_NAMES = Object.keys(DEFS).filter(
  name => DEFS[name].inputSchema.properties?.latitude === SHARED_LATITUDE
);

const open: Array<{ close: () => Promise<void> }> = [];
const tempDirs: string[] = [];

afterEach(async () => {
  for (const closable of open.splice(0)) await closable.close();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function listTools(remoteCallers?: boolean): Promise<ToolShape[]> {
  const dir = mkdtempSync(join(tmpdir(), 'remote-default-hint-'));
  tempDirs.push(dir);
  const locationStore = new LocationStore(join(dir, 'locations.json'));
  const server = createWeatherServer(remoteCallers === undefined ? { locationStore } : { locationStore, remoteCallers });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'tools-list-remote-default-hint-test', version: '0.0.0' });
  await client.connect(clientTransport);
  open.push(client, server);
  const { tools } = await client.listTools();
  return tools as unknown as ToolShape[];
}

function latitudeOf(tool: ToolShape): LatitudeShape {
  return tool.inputSchema.properties!.latitude as LatitudeShape;
}

describe('the default-location pin took effect (positive control)', () => {
  it('the module get_forecast latitude quotes the configured value', () => {
    expect((SHARED_LATITUDE as LatitudeShape).description).toContain(`("${VALUE}")`);
    expect((SHARED_LATITUDE as LatitudeShape).description).toBe(LOCAL_LATITUDE_DESCRIPTION);
  });

  it('the shared latitude is spread into most tools, and save_location has its own', () => {
    expect(SHARED_TOOL_NAMES.length).toBeGreaterThanOrEqual(15);
    expect(SHARED_TOOL_NAMES).toContain('get_forecast');
    expect(SHARED_TOOL_NAMES).not.toContain('save_location');
    expect(DEFS.save_location.inputSchema.properties!.latitude).toBeDefined();
  });
});

describe('remote factory: tools/list carries no configured value', () => {
  it('the whole payload does not contain the value', async () => {
    const tools = await listTools(true);
    expect(tools.length).toBe(Object.keys(DEFS).length);
    expect(JSON.stringify(tools)).not.toContain(VALUE);
  });

  it('every shared latitude lists exactly the base sentence and the remote hint', async () => {
    const tools = await listTools(true);
    const byName = new Map(tools.map(tool => [tool.name, tool]));
    for (const name of SHARED_TOOL_NAMES) {
      const listed = byName.get(name);
      expect(listed, name).toBeDefined();
      const latitude = latitudeOf(listed!);
      expect(latitude.description, name).toBe(REMOTE_LATITUDE_DESCRIPTION);
      expect(latitude.type, name).toBe('number');
      expect(latitude.minimum, name).toBe(-90);
      expect(latitude.maximum, name).toBe(90);
    }
  });

  it('every listed tool keeps its title, annotations and other properties', async () => {
    const tools = await listTools(true);
    for (const tool of tools) {
      const def = DEFS[tool.name];
      expect(tool.title, tool.name).toBe(def.title);
      expect(tool.annotations, tool.name).toEqual(def.annotations);
      const listedRest = { ...tool.inputSchema.properties };
      const moduleRest = { ...def.inputSchema.properties };
      delete listedRest.latitude;
      delete moduleRest.latitude;
      expect(listedRest, tool.name).toEqual(moduleRest);
      expect({ ...tool.inputSchema, properties: undefined }, tool.name).toEqual({ ...def.inputSchema, properties: undefined });
    }
  });

  it('a tool with its own latitude is listed as it is (identity, not shape)', async () => {
    const tools = await listTools(true);
    const saveLocation = tools.find(tool => tool.name === 'save_location');
    expect(saveLocation).toBeDefined();
    expect(saveLocation!.inputSchema.properties!.latitude).toEqual(DEFS.save_location.inputSchema.properties!.latitude);
    expect(latitudeOf(saveLocation!).description).not.toBe(REMOTE_LATITUDE_DESCRIPTION);
  });
});

describe('the module definitions are never written', () => {
  it('a remote list leaves TOOL_DEFINITIONS as they were before any factory was built', async () => {
    const before = structuredClone(TOOL_DEFINITIONS);
    await listTools(true);
    expect(TOOL_DEFINITIONS).toEqual(before);
    // Earlier rows built remote factories too; compare with the load-time snapshot as well.
    expect(TOOL_DEFINITIONS).toEqual(LOAD_TIME_SNAPSHOT);
  });

  it('a local list after a remote one quotes the value (remote first, local second)', async () => {
    await listTools(true);
    const local = await listTools();
    const forecast = local.find(tool => tool.name === 'get_forecast');
    expect(latitudeOf(forecast!).description).toBe(LOCAL_LATITUDE_DESCRIPTION);
  });
});

describe('local factory with a default set: stdio unchanged', () => {
  it('lists the module definitions, deep-equal', async () => {
    const tools = await listTools();
    expect(tools).toEqual(toolConfig.getEnabledTools().map(name => DEFS[name]));
  });

  it('remoteCallers: false lists the module definitions too', async () => {
    const tools = await listTools(false);
    expect(tools).toEqual(toolConfig.getEnabledTools().map(name => DEFS[name]));
  });
});
