/**
 * Locks the get_river_conditions `radius` schema property against a single
 * declared default (plan-river-radius-schema-default, T1).
 *
 * The handler has three path defaults: 50 km on the US gauge path, 25 km on
 * the Great Britain gauge path and 25 km on the Canada hydrometric station
 * path; the global model path ignores the radius. A declared `default: 50`
 * made a client that fills in declared defaults search 50 km in Great
 * Britain and Canada. The schema declares no default; its description lists
 * all three.
 *
 * tools-list-budget.test.ts locks `defaults` through its fingerprint, but not
 * `minimum`/`maximum` or the description wording, so this file pins those.
 * It also sweeps the adjacent `radius` properties of get_lightning_activity
 * and get_wildfire_info, which keep their single default of 100 on purpose.
 */

import { describe, it, expect, vi } from 'vitest';

// Set before the static import below evaluates; the same three pins as
// tests/unit/tools-list-budget.test.ts (see its header for why each is needed).
vi.hoisted(() => {
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'river-radius-schema-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
});

// Import once, statically; never re-import under vi.resetModules() (G21 point 3).
import { TOOL_DEFINITIONS } from '../../src/server/weatherServer.js';

type SchemaProperty = {
  type?: string;
  description?: string;
  minimum?: number;
  maximum?: number;
  default?: unknown;
};

type ToolDefinitionShape = {
  inputSchema: { properties?: Record<string, SchemaProperty> };
};

const DEFS = TOOL_DEFINITIONS as unknown as Record<string, ToolDefinitionShape>;

function radiusOf(tool: string): SchemaProperty {
  const radius = DEFS[tool]?.inputSchema.properties?.radius;
  if (radius === undefined) {
    throw new Error(`${tool} has no radius property`);
  }
  return radius;
}

describe('get_river_conditions radius schema', () => {
  const radius = radiusOf('get_river_conditions');

  it('declares no default (presence by own key)', () => {
    expect(Object.hasOwn(radius, 'default')).toBe(false);
  });

  it('lists every path default and the ignored path in the description', () => {
    // The whole string, not substrings: '25 on the ...' would also match '125 on the ...'.
    expect(radius.description).toBe(
      'Gauge search radius in kilometers (1-500). The default depends on the path: ' +
        '50 on the US gauge path, 25 on the Great Britain gauge path, ' +
        '25 on the Canada hydrometric station path. Ignored on the global model path'
    );
  });

  it('keeps the 1-500 bounds', () => {
    expect(radius.type).toBe('number');
    expect(radius.minimum).toBe(1);
    expect(radius.maximum).toBe(500);
  });
});

describe('adjacent radius properties keep their single default', () => {
  it.each(['get_lightning_activity', 'get_wildfire_info'])('%s radius defaults to 100', (tool) => {
    const radius = radiusOf(tool);
    expect(Object.hasOwn(radius, 'default')).toBe(true);
    expect(radius.default).toBe(100);
  });
});
