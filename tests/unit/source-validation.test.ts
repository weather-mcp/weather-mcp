import { describe, it, expect, vi } from 'vitest';

vi.hoisted(() => {
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'source-validation-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
});

import {
  validateSource,
  FORECAST_SOURCES,
  CURRENT_CONDITIONS_SOURCES,
  SUMMARY_SOURCES,
  RIVER_SOURCES,
  WILDFIRE_SOURCES
} from '../../src/utils/validation.js';
import { TOOL_DEFINITIONS } from '../../src/server/weatherServer.js';

const ALLOWED = ['auto', 'noaa', 'openmeteo'] as const;
const MESSAGE = /^Invalid source "[^"]*"\. Valid sources for get_x: auto, noaa, openmeteo\.$/;

describe('validateSource', () => {
  it('returns undefined for undefined', () => {
    expect(validateSource(undefined, ALLOWED, 'get_x')).toBeUndefined();
  });

  it.each(ALLOWED)('returns %s as itself', value => {
    expect(validateSource(value, ALLOWED, 'get_x')).toBe(value);
  });

  it.each<[string, unknown, string]>([
    ['a typo', 'nooa', 'nooa'],
    ['the empty string', '', ''],
    ['null', null, 'null'],
    ['a number', 123, '123'],
    ['a boolean', false, 'false'],
    ['a wrong-case value', 'NOAA', 'NOAA'],
    ['a padded value', ' auto', ' auto'],
    ['an empty object', {}, '[object]'],
    ['an array', ['auto'], '[object]'],
    ['an object with a null toString', { toString: null }, '[object]'],
    ['an object whose toString throws', { toString: () => { throw new Error('boom'); } }, '[object]'],
    ['a function', () => 'auto', '[function]']
  ])('refuses %s with the listing message', (_label, value, shown) => {
    expect(() => validateSource(value, ALLOWED, 'get_x')).toThrow(MESSAGE);
    expect(() => validateSource(value, ALLOWED, 'get_x')).toThrow(`Invalid source "${shown}".`);
  });
});

describe('schema enum parity', () => {
  const DEFS = TOOL_DEFINITIONS as unknown as Record<
    string,
    { inputSchema: { properties: Record<string, { enum?: unknown[] }> } }
  >;

  it.each<[string, readonly string[]]>([
    ['get_forecast', FORECAST_SOURCES],
    ['get_current_conditions', CURRENT_CONDITIONS_SOURCES],
    ['get_weather_summary', SUMMARY_SOURCES],
    ['get_river_conditions', RIVER_SOURCES],
    ['get_wildfire_info', WILDFIRE_SOURCES]
  ])('%s source enum equals its constant, in order', (tool, constant) => {
    expect(DEFS[tool].inputSchema.properties.source.enum).toEqual([...constant]);
  });
});
