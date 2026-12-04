/**
 * Validator refusals quote the caller's value as sent (plan-input-echo-sanitiser T3, rows 203 + 205).
 *
 * Two layers. The dispatch layer drives the real `CallToolRequestSchema` handler through
 * `createWeatherServer`, so every row reads the text `formatErrorForUser` really renders: a value
 * holding a network code name is quoted verbatim, never reworded; a long value is bounded; a line
 * break is escaped. Every upstream-facing service prototype the refusals could reach is a
 * recording fake that throws, and each row asserts it recorded nothing. The `nooa` row is the
 * control: a dispatch that rendered nothing could not pass it (G10, G41).
 *
 * The unit layer pins the class: each converted validator throws `CallerInputError`, and the
 * `received <typeof>` throws stay plain `Error`s (decision 4).
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// Pinned before the static imports below evaluate (G61, G26). 'all' so the imagery tool is listed.
vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all';
  process.env.CACHE_ENABLED = 'false';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'caller-input-refusal-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
  process.env.LOG_PII = 'false';
});

import { createWeatherServer } from '../../src/server/weatherServer.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { NOAAService } from '../../src/services/noaa.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { MetnoService } from '../../src/services/metno.js';
import { GeocodingService } from '../../src/services/geocoding.js';
import { NominatimService } from '../../src/services/nominatim.js';
import { RainViewerService } from '../../src/services/rainviewer.js';
import { CallerInputError, ValidationError } from '../../src/errors/ApiError.js';
import {
  FORECAST_SOURCES,
  validateSource,
  validateDateString,
  validateGranularity,
  validateDetail,
  validateStationId
} from '../../src/utils/validation.js';
import { validateHistoricalDateRange } from '../../src/utils/validation.js';
import { resolveUnitPreferences } from '../../src/utils/unitPreferences.js';
import { getWeatherImagery } from '../../src/handlers/weatherImageryHandler.js';
import type { ImageryType } from '../../src/types/imagery.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';

const SEATTLE = { latitude: 47.6062, longitude: -122.3321 };
const ELLIPSIS = '\u2026';
/** Any raw line break, control, C1, zero-width, bidi or separator character. */
const RAW_UNSAFE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2028\u2029\u2060-\u2069\ufeff]/;
/** A lone surrogate: a high not followed by a low, or a low not preceded by a high. */
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
const EMOJI = '\u{1F600}';

/** The network code names the generic sanitiser rewrites in a plain Error. */
const CODE_NAMES = ['ETIMEDOUT', 'ECONNREFUSED', 'ENOTFOUND'] as const;

type Method = (...args: unknown[]) => unknown;

/** Replace every own method of a prototype with a fake that records its call and throws. */
function trapPrototype(proto: object, label: string, calls: string[]): void {
  for (const key of Object.getOwnPropertyNames(proto)) {
    if (key === 'constructor') {
      continue;
    }
    const descriptor = Object.getOwnPropertyDescriptor(proto, key);
    if (descriptor === undefined || typeof descriptor.value !== 'function') {
      continue;
    }
    vi.spyOn(proto as Record<string, Method>, key).mockImplementation(() => {
      calls.push(`${label}.${key}`);
      throw new Error(`${label}.${key} must not be called`);
    });
  }
}

describe('refusals through the real dispatch', () => {
  let tempDir: string;
  let client: Client;
  let calls: string[];

  beforeEach(async () => {
    calls = [];
    trapPrototype(NOAAService.prototype, 'noaa', calls);
    trapPrototype(OpenMeteoService.prototype, 'openMeteo', calls);
    trapPrototype(MetnoService.prototype, 'metno', calls);
    trapPrototype(GeocodingService.prototype, 'geocoding', calls);
    trapPrototype(NominatimService.prototype, 'nominatim', calls);
    trapPrototype(RainViewerService.prototype, 'rainViewer', calls);

    tempDir = mkdtempSync(join(tmpdir(), 'weather-mcp-caller-input-refusal-'));
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createWeatherServer({
      locationStore: new LocationStore(join(tempDir, 'locations.json'))
    });
    await server.connect(serverTransport);
    client = new Client({ name: 'caller-input-refusal-test', version: '0.0.0' });
    await client.connect(clientTransport);
  });

  afterEach(async () => {
    await client.close();
    vi.restoreAllMocks();
    rmSync(tempDir, { recursive: true, force: true });
  });

  async function call(name: string, args: Record<string, unknown>) {
    const result = await client.callTool({ name, arguments: args });
    const content = result.content as Array<{ type: string; text: string }>;
    return { isError: result.isError, text: content[0].text };
  }

  it('control: a plain refused source renders the pre-existing text exactly', async () => {
    const { isError, text } = await call('get_forecast', { ...SEATTLE, source: 'nooa' });
    expect(isError).toBe(true);
    expect(text).toBe('Error: Invalid source "nooa". Valid sources for get_forecast: auto, noaa, openmeteo.');
    expect(calls).toEqual([]);
  });

  it.each(CODE_NAMES)('get_forecast source "%s" is quoted verbatim, never reworded', async (code) => {
    const { isError, text } = await call('get_forecast', { ...SEATTLE, source: code });
    expect(isError).toBe(true);
    expect(text).toBe(`Error: Invalid source "${code}". Valid sources for get_forecast: auto, noaa, openmeteo.`);
    expect(calls).toEqual([]);
  });

  it('get_weather_summary source "ETIMEDOUT" is quoted verbatim, never reworded', async () => {
    const { isError, text } = await call('get_weather_summary', { ...SEATTLE, source: 'ETIMEDOUT' });
    expect(isError).toBe(true);
    expect(text).toBe(
      'Error: Invalid source "ETIMEDOUT". Valid sources for get_weather_summary: auto, noaa, openmeteo.'
    );
    expect(calls).toEqual([]);
  });

  it('a 5,000-character source is bounded to 64 characters and an ellipsis', async () => {
    const { isError, text } = await call('get_forecast', { ...SEATTLE, source: 'x'.repeat(5000) });
    expect(isError).toBe(true);
    expect(text).toBe(
      `Error: Invalid source "${'x'.repeat(64)}${ELLIPSIS}". Valid sources for get_forecast: auto, noaa, openmeteo.`
    );
    expect(Buffer.byteLength(text, 'utf8')).toBeLessThan(1024);
    expect(calls).toEqual([]);
  });

  it('a start_date with a trailing line break is quoted with an escape, on one line', async () => {
    const { isError, text } = await call('get_historical_weather', {
      ...SEATTLE,
      start_date: '2024-07-04\n',
      end_date: '2024-07-05'
    });
    expect(isError).toBe(true);
    expect(text).toContain('"2024-07-04\\n"');
    expect(text).toBe(
      'Error: Invalid start_date: "2024-07-04\\n" is not a valid date format; use YYYY-MM-DD (for example 2024-07-04).'
    );
    expect(text).not.toMatch(RAW_UNSAFE);
    expect(calls).toEqual([]);
  });

  it('get_historical_weather: a start before 1940 is refused with its own reason, no service reached', async () => {
    const { isError, text } = await call('get_historical_weather', {
      ...SEATTLE,
      start_date: '1939-12-31',
      end_date: '1940-01-02'
    });
    expect(isError).toBe(true);
    expect(text).toBe(
      'Error: Invalid start_date: "1939-12-31" is before 1940-01-01, the earliest date get_historical_weather covers.'
    );
    expect(calls).toEqual([]);
  });

  it('get_historical_weather: a 367-day range is refused with its own reason, no service reached', async () => {
    const { isError, text } = await call('get_historical_weather', {
      ...SEATTLE,
      start_date: '2023-01-01',
      end_date: '2024-01-02'
    });
    expect(isError).toBe(true);
    expect(text).toBe(
      'Error: Invalid date range: 2023-01-01 to 2024-01-02 is 367 days; get_historical_weather returns at most 366 days per call. Split the range into calls of a year or less.'
    );
    expect(calls).toEqual([]);
  });

  it('get_historical_weather: a non-calendar start_date is refused, no service reached', async () => {
    const { isError, text } = await call('get_historical_weather', {
      ...SEATTLE,
      start_date: '2024-02-30',
      end_date: '2024-03-05'
    });
    expect(isError).toBe(true);
    expect(text).toBe('Error: Invalid start_date: "2024-02-30" is not a valid YYYY-MM-DD calendar date.');
    expect(calls).toEqual([]);
  });

  // Rev 1 A2: the units-family refusal.
  it('get_forecast units "ETIMEDOUT" is quoted verbatim, never reworded', async () => {
    const { isError, text } = await call('get_forecast', { ...SEATTLE, units: 'ETIMEDOUT' });
    expect(isError).toBe(true);
    expect(text).toBe('Error: Invalid units: "ETIMEDOUT". Accepted values: imperial, metric.');
    expect(calls).toEqual([]);
  });

  it('get_forecast units {"toString": null} is named by its kind, never a TypeError (G204)', async () => {
    const { isError, text } = await call('get_forecast', { ...SEATTLE, units: { toString: null } });
    expect(isError).toBe(true);
    expect(text).toBe('Error: Invalid units: "[object]". Accepted values: imperial, metric.');
    expect(calls).toEqual([]);
  });

  // Rev 1 A2: the imagery `type` refusal keeps its ValidationError class and prefix.
  it('get_weather_imagery type "ETIMEDOUT" keeps its Validation Error text', async () => {
    const { isError, text } = await call('get_weather_imagery', { ...SEATTLE, type: 'ETIMEDOUT' });
    expect(isError).toBe(true);
    expect(text).toBe(
      'Validation Error: Invalid imagery type: ETIMEDOUT. Must be one of: radar, satellite, precipitation'
    );
    expect(calls).toEqual([]);
  });

  it('get_weather_imagery type with a line break, at length, is bounded and escaped', async () => {
    const { isError, text } = await call('get_weather_imagery', {
      ...SEATTLE,
      type: 'radar\n' + 'y'.repeat(5000)
    });
    expect(isError).toBe(true);
    expect(text).toBe(
      `Validation Error: Invalid imagery type: radar\\n${'y'.repeat(58)}${ELLIPSIS}. Must be one of: radar, satellite, precipitation`
    );
    expect(text).not.toMatch(RAW_UNSAFE);
    expect(calls).toEqual([]);
  });

  it('get_weather_imagery type {"toString": null} is named by its kind, never a TypeError (G204)', async () => {
    const { isError, text } = await call('get_weather_imagery', { ...SEATTLE, type: { toString: null } });
    expect(isError).toBe(true);
    expect(text).toBe(
      'Validation Error: Invalid imagery type: [object]. Must be one of: radar, satellite, precipitation'
    );
    expect(calls).toEqual([]);
  });
});

describe('refusals through the real dispatch, remote callers', () => {
  let tempDir: string;
  let client: Client;
  let calls: string[];

  beforeEach(async () => {
    calls = [];
    trapPrototype(NOAAService.prototype, 'noaa', calls);
    trapPrototype(OpenMeteoService.prototype, 'openMeteo', calls);
    trapPrototype(MetnoService.prototype, 'metno', calls);
    trapPrototype(GeocodingService.prototype, 'geocoding', calls);
    trapPrototype(NominatimService.prototype, 'nominatim', calls);
    trapPrototype(RainViewerService.prototype, 'rainViewer', calls);

    tempDir = mkdtempSync(join(tmpdir(), 'weather-mcp-caller-input-refusal-remote-'));
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createWeatherServer({
      locationStore: new LocationStore(join(tempDir, 'locations.json')),
      remoteCallers: true
    });
    await server.connect(serverTransport);
    client = new Client({ name: 'caller-input-refusal-remote-test', version: '0.0.0' });
    await client.connect(clientTransport);
  });

  afterEach(async () => {
    await client.close();
    vi.restoreAllMocks();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('get_forecast units {"toString": null} keeps the refusal text for a remote caller (G204)', async () => {
    const result = await client.callTool({ name: 'get_forecast', arguments: { ...SEATTLE, units: { toString: null } } });
    const content = result.content as Array<{ type: string; text: string }>;
    expect(result.isError).toBe(true);
    expect(content[0].text).toBe('Error: Invalid units: "[object]". Accepted values: imperial, metric.');
    expect(calls).toEqual([]);
  });
});

describe('converted validator throws are CallerInputError', () => {
  function thrownBy(fn: () => unknown): unknown {
    try {
      fn();
    } catch (error) {
      return error;
    }
    throw new Error('expected a throw');
  }

  it.each([
    ['validateSource', () => validateSource('ETIMEDOUT', FORECAST_SOURCES, 'get_forecast')],
    ['validateSource (object)', () => validateSource({ toString: null }, FORECAST_SOURCES, 'get_forecast')],
    ['validateDateString', () => validateDateString('2024-02-30', 'start_date')],
    ['validateHistoricalDateRange (format)', () => validateHistoricalDateRange('March 7', '2024-03-08', new Date())],
    ['validateHistoricalDateRange (calendar)', () => validateHistoricalDateRange('2024-02-30', '2024-03-08', new Date())],
    ['validateHistoricalDateRange (before 1940)', () => validateHistoricalDateRange('1939-12-31', '1940-01-02', new Date())],
    ['validateHistoricalDateRange (span)', () => validateHistoricalDateRange('2023-01-01', '2024-01-02', new Date())],
    ['validateGranularity', () => validateGranularity('weekly')],
    ['validateDetail', () => validateDetail('bogus')],
    ['validateStationId', () => validateStationId('KJ-K')],
    ['resolveUnitPreferences (units)', () => resolveUnitPreferences({ units: 'freedom' })],
    ['resolveUnitPreferences (temperature_unit)', () => resolveUnitPreferences({ temperature_unit: 'kelvin' })],
    ['resolveUnitPreferences (object)', () => resolveUnitPreferences({ units: { toString: null } as unknown as string })]
  ])('%s', (_name, fn) => {
    const error = thrownBy(fn);
    expect(error).toBeInstanceOf(CallerInputError);
    expect(error).not.toBeInstanceOf(ValidationError);
  });

  it.each([
    ['validateDateString', () => validateDateString(5, 'start_date')],
    ['validateGranularity', () => validateGranularity(5)],
    ['validateDetail', () => validateDetail(5)],
    ['validateStationId', () => validateStationId(5)]
  ])('the typeof throw of %s stays a plain Error', (_name, fn) => {
    const error = thrownBy(fn);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(CallerInputError);
    expect((error as Error).message).toMatch(/received number$/);
  });

  it('validateHistoricalDateRange: the order and future throws stay plain Errors', () => {
    const now = new Date();
    for (const fn of [
      () => validateHistoricalDateRange('2025-01-02', '2025-01-01', now),
      () => validateHistoricalDateRange('2999-01-01', '2999-01-02', now),
      () => validateHistoricalDateRange('2024-01-01', '2999-01-01', now)
    ]) {
      const error = thrownBy(fn);
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(CallerInputError);
    }
  });

  it('granularity and detail echo a line break as an escape and bound a long value', () => {
    expect(() => validateGranularity('a\nb')).toThrow('Invalid granularity: "a\\nb".');
    const detail = thrownBy(() => validateDetail('z'.repeat(5000))) as Error;
    expect(detail.message).toBe(
      `Invalid detail: "${'z'.repeat(64)}${ELLIPSIS}". Must be one of "summary", "standard", or "full".`
    );
  });

  it('a number unit value still reads as its text (unchanged)', () => {
    expect(() => resolveUnitPreferences({ units: 5 as unknown as string })).toThrow(
      'Invalid units: "5". Accepted values: imperial, metric.'
    );
  });

  it('getWeatherImagery refuses an object type by kind with a ValidationError', async () => {
    const refusal = getWeatherImagery({ ...SEATTLE, type: { toString: null } as unknown as ImageryType });
    await expect(refusal).rejects.toBeInstanceOf(ValidationError);
    await expect(refusal).rejects.toThrow(
      'Invalid imagery type: [object]. Must be one of: radar, satellite, precipitation'
    );
  });

  // Rev 1 A8: the 16-unit station slice never ends in half of a surrogate pair.
  it('a station of 15 ASCII characters and an emoji echoes no lone surrogate', () => {
    const error = thrownBy(() => validateStationId('ABCDEFGHIJKLMNO' + EMOJI)) as Error;
    expect(error).toBeInstanceOf(CallerInputError);
    expect(error.message).toBe(
      'Invalid station: "ABCDEFGHIJKLMNO". Must be a four-character ICAO airport identifier, for example KJFK or EGLL.'
    );
    expect(error.message).not.toMatch(LONE_SURROGATE);
  });

  it('control: an emoji that fits inside 16 units is kept whole', () => {
    const error = thrownBy(() => validateStationId('ABCDEFGHIJKLMN' + EMOJI)) as Error;
    expect(error.message).toContain(`"ABCDEFGHIJKLMN${EMOJI}"`);
    expect(error.message).not.toMatch(LONE_SURROGATE);
  });
});

describe('unit settings that are not strings are quoted by kind', () => {
  it.each([
    ['units', { units: {} }, 'Invalid units: "[object]". Accepted values: imperial, metric.'],
    ['temperature_unit', { temperature_unit: ['Kelvin'] }, 'Invalid temperature_unit: "[object]". Accepted values: F, C.']
  ])('%s refused with the kind, not the coerced text', (_name, args, message) => {
    let thrown: unknown;
    try {
      resolveUnitPreferences(args as unknown as Parameters<typeof resolveUnitPreferences>[0]);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(CallerInputError);
    expect((thrown as Error).message).toBe(message);
  });

  it('units ["metric"] is still accepted', () => {
    const prefs = resolveUnitPreferences({ units: ['metric'] } as unknown as Parameters<typeof resolveUnitPreferences>[0]);
    expect(prefs).toEqual(resolveUnitPreferences({ units: 'metric' }));
  });
});
