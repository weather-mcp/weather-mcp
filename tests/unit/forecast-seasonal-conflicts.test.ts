/**
 * Drift lock for `SEASONAL_CONFLICTS` (T6 of .devdocs/plan-seasonal-outlook-impl.md, GD6).
 *
 * `granularity: "seasonal"` refuses every other `get_forecast` option that differs from its
 * default. The refusal table lives in `forecastHandler.ts`; the schema lives in
 * `weatherServer.ts`. This test makes the two agree: a future `get_forecast` parameter turns it
 * red until the table names it.
 *
 * Exempt groups: the location keys, the unit keys, `granularity` and `source`.
 * `detail` declares no schema `default` (the shared DETAIL_SCHEMA_PROPERTY has none, and must
 * not gain one), so its table default is pinned literally and the validator is asserted to agree.
 */

import { describe, it, expect, vi } from 'vitest';

vi.hoisted(() => {
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'forecast-seasonal-conflicts-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
});

import { TOOL_DEFINITIONS } from '../../src/server/weatherServer.js';
import { SEASONAL_CONFLICTS } from '../../src/handlers/forecastHandler.js';
import { validateDetail } from '../../src/utils/validation.js';

type Prop = { default?: unknown };

const EXEMPT = new Set([
  'latitude', 'longitude', 'location_name', 'city_name',
  'units', 'temperature_unit', 'wind_speed_unit', 'precipitation_unit', 'pressure_unit', 'distance_unit', 'time_format',
  'granularity', 'source',
]);

const SCHEMA = TOOL_DEFINITIONS.get_forecast.inputSchema.properties as unknown as Record<string, Prop>;

/** Every way the table and the schema disagree; empty when they agree. */
function driftProblems(properties: Record<string, Prop>): string[] {
  const problems: string[] = [];
  const schemaNames = Object.keys(properties).filter((n) => !EXEMPT.has(n));
  const tableNames = SEASONAL_CONFLICTS.map((c) => c.name);
  if (JSON.stringify(schemaNames) !== JSON.stringify(tableNames)) {
    problems.push(`names differ: schema ${JSON.stringify(schemaNames)} vs table ${JSON.stringify(tableNames)}`);
  }
  for (const entry of SEASONAL_CONFLICTS) {
    const prop = properties[entry.name];
    if (prop && 'default' in prop && prop.default !== entry.default) {
      problems.push(`${entry.name}: table default ${String(entry.default)} vs schema default ${String(prop.default)}`);
    }
  }
  return problems;
}

describe('SEASONAL_CONFLICTS drift lock', () => {
  it('names exactly the non-exempt get_forecast properties, in schema order, with the schema defaults', () => {
    expect(driftProblems(SCHEMA)).toEqual([]);
  });

  it('pins the detail default literally, because the shared schema declares none', () => {
    expect('default' in SCHEMA.detail).toBe(false);
    expect(SEASONAL_CONFLICTS.find((c) => c.name === 'detail')?.default).toBe('standard');
    expect(validateDetail(undefined)).toBe('standard');
  });

  it('goes red when a property is added to the schema without a table entry', () => {
    const copy: Record<string, Prop> = { ...SCHEMA, include_dummy: { default: false } };
    expect(driftProblems(copy)).not.toEqual([]);
  });

  it('goes red when a schema default moves away from the table default', () => {
    const copy: Record<string, Prop> = { ...SCHEMA, days: { default: 5 } };
    expect(driftProblems(copy)).not.toEqual([]);
  });
});
