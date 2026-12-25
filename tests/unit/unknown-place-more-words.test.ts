/** Tool texts: seven more wrong names for a place (the rule itself is in unknown-place-parameter.test.ts), and what the marine tool promises. */
import { describe, expect, it, vi } from 'vitest';

// Pinned before the server module is imported (G61)
vi.hoisted(() => {
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'unknown-place-more-words-test';
});

import { TOOL_DEFINITIONS } from '../../src/server/weatherServer.js';
import { assertPlaceArgumentsDeclared } from '../../src/utils/locationResolver.js';

const ALERTS = ['latitude', 'longitude', 'location_name', 'city_name', 'active_only', 'detail'];
const SAVE = ['alias', 'location_query', 'latitude', 'longitude', 'name', 'notes'];
const WORDS = ['station_id', 'stationId', 'icao_code', 'loc', 'q', 'locations', 'coordinate', 'cities'];

describe.each(WORDS)('%s', word => {
  it('alone is refused by its name', () => {
    expect(() => assertPlaceArgumentsDeclared('get_alerts', { [word]: 'x' }, ALERTS)).toThrow(
      `get_alerts has no parameter "${word}". Send the place as city_name (a place name), location_name (a saved alias), or latitude and longitude.`
    );
  });

  it('beside a declared place is ignored', () => {
    expect(() => assertPlaceArgumentsDeclared('get_alerts', { [word]: 'x', city_name: 'Paris' }, ALERTS)).not.toThrow();
  });

  it('save_location says which name it takes', () => {
    expect(() => assertPlaceArgumentsDeclared('save_location', { alias: 'cabin', [word]: 'x' }, SAVE)).toThrow(
      `save_location has no parameter "${word}". Send the place as location_query, or as latitude, longitude and name. Nothing was saved.`
    );
  });
});

it('no tool declares one of them', () => {
  const declared = Object.values(TOOL_DEFINITIONS).flatMap(tool => Object.keys(tool.inputSchema.properties));
  expect(declared).toContain('city_name');
  expect(declared.filter(name => WORDS.includes(name))).toEqual([]);
});

it('the marine tool promises one line of advice on wave height, and no safety assessment', () => {
  const { description } = TOOL_DEFINITIONS.get_marine_conditions;
  expect(description).toContain('"boating conditions"');
  expect(description).toContain(' Gives one line of advice, judged on wave height only, not on wind, currents or storms. ');
  expect(description).not.toMatch(/safe to boat|safety assessment/);
});
