/**
 * Locks every tool's display title and behaviour annotations (TOOL_METADATA in
 * src/config/tools.ts, spread into TOOL_DEFINITIONS) and proves they reach
 * tools/list over an in-process MCP client. Fields are read at runtime, and
 * this file is not typechecked by the gate (G103), so every contract is proved
 * by mutation of src/config/tools.ts.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'tool-annotations-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
});

import { createWeatherServer, TOOL_DEFINITIONS } from '../../src/server/weatherServer.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { TOOL_NAMES, TOOL_METADATA } from '../../src/config/tools.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';

type Annotations = Record<string, unknown>;

function defOf(name: string): { title?: unknown; annotations?: Annotations } {
  return (TOOL_DEFINITIONS as unknown as Record<string, { title?: unknown; annotations?: Annotations }>)[name];
}

function annOf(name: string): Annotations {
  return defOf(name).annotations as Annotations;
}

function namesWhere(pred: (name: string) => boolean): string[] {
  return TOOL_NAMES.filter(pred).slice().sort();
}

describe('tool titles and annotations', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'weather-mcp-annotations-'));
  });

  afterEach(() => {
    try {
      rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }
  });

  it('every tool has a non-empty title and own boolean readOnlyHint and openWorldHint', () => {
    expect(TOOL_NAMES.length).toBe(17);
    for (const name of TOOL_NAMES) {
      const def = defOf(name);
      expect(typeof def.title, `${name} title`).toBe('string');
      expect((def.title as string).length, `${name} title length`).toBeGreaterThan(0);
      expect(def.annotations, `${name} annotations`).toBeTypeOf('object');
      const ann = annOf(name);
      for (const key of ['readOnlyHint', 'openWorldHint']) {
        expect(Object.hasOwn(ann, key), `${name}.${key} is own`).toBe(true);
        expect(typeof ann[key], `${name}.${key} type`).toBe('boolean');
      }
    }
  });

  it('the 17 titles are distinct', () => {
    const titles = TOOL_NAMES.map((n) => defOf(n).title as string);
    expect(titles.length).toBe(17);
    expect(new Set(titles).size).toBe(17);
  });

  it('only save_location and remove_saved_location write, and both are destructive', () => {
    const writers = ['remove_saved_location', 'save_location'];
    expect(namesWhere((n) => annOf(n).readOnlyHint === false)).toEqual(writers);
    expect(namesWhere((n) => annOf(n).destructiveHint === true)).toEqual(writers);
    for (const name of TOOL_NAMES) {
      if (annOf(name).readOnlyHint === true) {
        expect(Object.hasOwn(annOf(name), 'destructiveHint'), `${name} destructiveHint`).toBe(false);
        expect(Object.hasOwn(annOf(name), 'idempotentHint'), `${name} idempotentHint`).toBe(false);
      }
    }
  });

  it('only the three saved-location reads and removal are closed-world', () => {
    expect(namesWhere((n) => annOf(n).openWorldHint === false)).toEqual([
      'get_saved_location',
      'list_saved_locations',
      'remove_saved_location'
    ]);
  });

  it('removal is idempotent and save is not', () => {
    expect(annOf('remove_saved_location').idempotentHint).toBe(true);
    expect(annOf('save_location').idempotentHint).toBe(false);
  });

  it('tools/list carries the title and annotations of every tool', async () => {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createWeatherServer({ locationStore: new LocationStore(join(tempDir, 'locations.json')) });
    await server.connect(serverTransport);
    const client = new Client({ name: 'tool-annotations-test', version: '0.0.0' });
    await client.connect(clientTransport);
    try {
      const { tools } = await client.listTools();
      expect(tools.length).toBe(17);
      // Positive control: the wire set is the full set, so the loop below is not vacuous.
      expect(tools.map((t) => t.name).sort()).toEqual([...TOOL_NAMES].sort());
      const meta = TOOL_METADATA as unknown as Record<string, { title: string; annotations: Annotations }>;
      for (const tool of tools) {
        expect(tool.title, `${tool.name} title`).toEqual(meta[tool.name].title);
        expect(tool.annotations, `${tool.name} annotations`).toEqual(meta[tool.name].annotations);
      }
    } finally {
      await client.close();
      await server.close();
    }
  });
});
