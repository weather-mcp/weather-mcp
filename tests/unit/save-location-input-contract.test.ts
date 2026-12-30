/**
 * save_location refuses a location detail it cannot use.
 *
 * A quoted, incomplete or out-of-range coordinate, or a query that is not text,
 * must never be taken as "no location details": the call would then change only
 * the details and report success at the old place. The refusal comes before the
 * first store read, before any lookup and before any write.
 *
 * Real store on a temp file. The geocoder is a spy that answers, so a check moved
 * below the lookup would save a place instead of failing on "no match".
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingResult, GeocodingService } from '../../src/services/geocoding.js';
import { handleSaveLocation } from '../../src/handlers/savedLocationsHandler.js';
import { resolveLocationAsync, type LocationInput } from '../../src/utils/locationResolver.js';

// Used only by the failure-log tests at the end of this file. Pinned before the
// server module is evaluated, which reads these values at import time.
vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all';
  process.env.CACHE_ENABLED = 'false';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'save-location-input-contract-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
});
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createWeatherServer } from '../../src/server/weatherServer.js';
import { logger, LogLevel } from '../../src/utils/logger.js';

const PARIS: GeocodingResult = {
  name: 'Paris',
  display_name: 'Paris, France',
  latitude: 48.8566,
  longitude: 2.3522,
  country: 'France',
  country_code: 'FR',
  confidence: 'high',
  source: 'openmeteo'
};

const CABIN = {
  name: 'Lake Tahoe, CA',
  latitude: 39.0968,
  longitude: -120.0324,
  notes: 'old note',
  saved_at: '2025-01-15T11:00:00.000Z',
  updated_at: '2025-01-15T11:00:00.000Z'
};

/** Stored states of the alias `cabin`: the file's text, or null for no file. */
const HEALTHY = JSON.stringify({ cabin: CABIN });
const BROKEN = JSON.stringify({ cabin: null });
const STATES: ReadonlyArray<readonly [string, string | null]> = [
  ['a healthy alias', HEALTHY],
  ['a new alias with no file', null],
  ['a stored entry that is not an object', BROKEN]
];

async function rejectionOf(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    return error as Error;
  }
  throw new Error('expected a rejection');
}

describe('save_location refuses an unusable location detail', () => {
  let dir: string;
  let storePath: string;
  let store: LocationStore;
  let geocode: ReturnType<typeof vi.fn>;
  let geocoding: GeocodingService;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'weather-mcp-save-contract-'));
    storePath = join(dir, 'locations.json');
    store = new LocationStore(storePath);
    geocode = vi.fn(async () => [PARIS]);
    geocoding = { geocode } as unknown as GeocodingService;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  function seed(text: string | null): void {
    if (text !== null) {
      writeFileSync(storePath, text);
    }
  }

  async function save(args: Record<string, unknown>): Promise<string> {
    const result = await handleSaveLocation(args, store, geocoding);
    return result.content.map((block) => block.text).join('\n');
  }

  /** The call is refused with no store read, no lookup, and the directory as it was. */
  async function refusalOf(text: string | null, args: Record<string, unknown>): Promise<string> {
    seed(text);
    const load = vi.spyOn(store, 'load');
    const error = await rejectionOf(save(args));
    expect(load).not.toHaveBeenCalled();
    expect(geocode).not.toHaveBeenCalled();
    if (text === null) {
      expect(existsSync(storePath)).toBe(false);
      expect(readdirSync(dir)).toEqual([]);
    } else {
      expect(readFileSync(storePath, 'utf8')).toBe(text);
      expect(readdirSync(dir)).toEqual(['locations.json']);
    }
    return error.message;
  }

  const BAD_COORDINATES: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
    ['a quoted pair', { latitude: '39.1', longitude: '-120.03' }],
    ['a quoted latitude', { latitude: '39.1', longitude: -120.03 }],
    ['latitude alone', { latitude: 39.1 }],
    ['longitude alone', { longitude: -120.03 }],
    ['latitude 0 alone', { latitude: 0 }],
    ['a null latitude beside a number', { latitude: null, longitude: -120.03 }],
    ['a null longitude beside a number', { latitude: 39.1, longitude: null }],
    ['a NaN latitude', { latitude: NaN, longitude: -120.03 }],
    ['a NaN longitude', { latitude: 39.1, longitude: NaN }],
    ['latitude 91', { latitude: 91, longitude: -120.03 }],
    ['longitude 181', { latitude: 39.1, longitude: 181 }],
    ['an object', { latitude: { lat: 39.1 }, longitude: -120.03 }],
    ['an empty-string pair', { latitude: '', longitude: '' }],
    ['an empty-string latitude alone', { latitude: '' }]
  ];

  const QUERIES: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
    ['no query', {}],
    ['a good query', { location_query: 'Paris' }]
  ];

  describe.each(STATES)('coordinates, for %s', (_state, text) => {
    describe.each(QUERIES)('beside %s', (_query, query) => {
      it.each(BAD_COORDINATES)('refuses %s with the message of the weather tools', async (_label, coordinates) => {
        // The new note would change the file if the call were taken as a change of details.
        const message = await refusalOf(text, {
          alias: 'cabin',
          notes: 'new note',
          ...coordinates,
          ...query
        });

        const weatherTool = await rejectionOf(
          resolveLocationAsync(coordinates as unknown as LocationInput, store, geocoding)
        );
        expect(weatherTool.message).toMatch(/^Invalid (coordinates|latitude|longitude): /);
        expect(message).toBe(weatherTool.message);
      });
    });
  });

  it('says that coordinates given beside a query were not used', async () => {
    const line = 'The latitude and longitude in this call were not used';
    expect(await save({ alias: 'p', location_query: 'Paris', latitude: 1, longitude: 2 })).toContain(line);
    expect(store.get('p')).toMatchObject({ latitude: PARIS.latitude, longitude: PARIS.longitude });
    expect(await save({ alias: 'p', location_query: 'Paris' })).not.toContain(line);
    expect(await save({ alias: 'p', latitude: 1, longitude: 2, name: 'X' })).not.toContain(line);
  });

  it('names the types and not the values of a quoted pair', async () => {
    expect(
      await refusalOf(HEALTHY, { alias: 'cabin', latitude: '39.1', longitude: '-120.03' })
    ).toBe(
      'Invalid coordinates: latitude and longitude must both be numbers ' +
      '(received latitude: string, longitude: string).'
    );
  });

  const BAD_QUERIES: ReadonlyArray<readonly [string, unknown]> = [
    ['42', 42],
    ['0', 0],
    ['an object', { name: 'Paris' }],
    ['an array', ['Paris']],
    ['true', true],
    ['false', false]
  ];

  const PAIRS: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
    ['alone', {}],
    ['beside a valid pair with a name', { latitude: 10, longitude: 20, name: 'New Place' }]
  ];

  describe.each(STATES)('location_query, for %s', (_state, text) => {
    describe.each(PAIRS)('%s', (_pair, pair) => {
      it.each(BAD_QUERIES)('refuses %s', async (_label, query) => {
        expect(
          await refusalOf(text, { alias: 'cabin', notes: 'new note', location_query: query, ...pair })
        ).toBe('location_query must be a string');
      });
    });
  });

  describe('order of the refusals', () => {
    it('refuses a bad name before quoted coordinates', async () => {
      expect(
        await refusalOf(HEALTHY, { alias: 'cabin', name: 42, latitude: '39.1', longitude: '-120.03' })
      ).toBe('name must be a string');
    });

    it('refuses bad coordinates before a bad query', async () => {
      expect(
        await refusalOf(HEALTHY, { alias: 'cabin', latitude: 39.1, location_query: 42 })
      ).toBe(
        'Invalid coordinates: latitude and longitude must both be numbers ' +
        '(received latitude: number, longitude: missing).'
      );
    });
  });

  describe('calls that still work', () => {
    it.each<readonly [string, Record<string, unknown>]>([
      ['notes alone', {}],
      ['notes with null location details', { latitude: null, longitude: null, location_query: null }],
      ['notes with an empty query', { location_query: '' }]
    ])('changes only the details: %s', async (_label, extra) => {
      seed(HEALTHY);
      const output = await save({ alias: 'cabin', notes: 'new note', ...extra });

      expect(output.startsWith('# Updated Location\n')).toBe(true);
      expect(output).toContain('**Coordinates:** 39.0968°, -120.0324°\n');
      expect(geocode).not.toHaveBeenCalled();
      expect(store.get('cabin')).toEqual({
        ...CABIN,
        notes: 'new note',
        updated_at: expect.any(String)
      });
    });

    it('moves the place to a valid pair with a name', async () => {
      seed(HEALTHY);
      const output = await save({ alias: 'cabin', latitude: 10, longitude: 20, name: 'New Place' });

      expect(output.startsWith('# Updated Location\n')).toBe(true);
      expect(output).toContain('**Coordinates:** 10.0000°, 20.0000°\n');
      expect(geocode).not.toHaveBeenCalled();
      expect(store.get('cabin')).toMatchObject({ name: 'New Place', latitude: 10, longitude: 20 });
    });

    it('saves (0, 0) with a name', async () => {
      const output = await save({ alias: 'cabin', latitude: 0, longitude: 0, name: 'Null Island' });

      expect(output.startsWith('# Saved Location\n')).toBe(true);
      expect(output).toContain('**Coordinates:** 0.0000°, 0.0000°\n');
      expect(store.get('cabin')).toMatchObject({ name: 'Null Island', latitude: 0, longitude: 0 });
    });

    it('saves the place of the query beside a valid pair', async () => {
      const output = await save({ alias: 'cabin', location_query: ' Paris ', latitude: 10, longitude: 20 });

      expect(output).toContain('**Coordinates:** 48.8566°, 2.3522°\n');
      expect(geocode.mock.calls).toEqual([['Paris', 1]]);
      expect(store.get('cabin')).toMatchObject({ name: 'Paris', latitude: 48.8566, longitude: 2.3522 });
    });

    it('replaces a stored entry that is not an object from a valid pair', async () => {
      seed(BROKEN);
      await save({ alias: 'cabin', latitude: 10, longitude: 20, name: 'New Place' });

      expect(store.get('cabin')).toMatchObject({ name: 'New Place', latitude: 10, longitude: 20 });
    });
  });

  it('keeps the message for a query of spaces', async () => {
    seed(HEALTHY);
    const error = await rejectionOf(save({ alias: 'cabin', notes: 'new note', location_query: '   ' }));

    expect(error.message).toBe('location_query cannot be empty');
    expect(geocode).not.toHaveBeenCalled();
    expect(readFileSync(storePath, 'utf8')).toBe(HEALTHY);
  });
});

/**
 * A saved location's name is a full address and is never logged, also when
 * LOG_PII=true adds the arguments of a failed call to its record.
 */
describe('the failure log of a refused save_location', () => {
  const DISPLAY_NAME = 'Zqname Lane 7731, Zqtown';
  const REFUSAL =
    'Invalid coordinates: latitude and longitude must both be numbers ' +
    '(received latitude: string, longitude: string).';
  const RESEND = {
    alias: 'cabin',
    name: DISPLAY_NAME,
    latitude: '39.1',
    longitude: '-120.03',
    notes: 'zqnotes7731'
  };

  interface LogRecord {
    message: string;
    metadata?: Record<string, unknown>;
  }

  let dir: string;
  let client: Client;
  let savedLevel: LogLevel;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    savedLevel = logger.getLevel();
    logger.setLevel(LogLevel.DEBUG);
    dir = mkdtempSync(join(tmpdir(), 'weather-mcp-save-log-'));
    const store = new LocationStore(join(dir, 'locations.json'));
    store.set('cabin', { name: DISPLAY_NAME, latitude: 39.0968, longitude: -120.0324 });

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await createWeatherServer({ locationStore: store }).connect(serverTransport);
    client = new Client({ name: 'save-location-input-contract-test', version: '0.0.0' });
    await client.connect(clientTransport);
  });

  afterEach(async () => {
    await client.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    logger.setLevel(savedLevel);
    rmSync(dir, { recursive: true, force: true });
  });

  /** Call a tool that must fail; give its text, its one failure record and every log line. */
  async function fail(tool: string, args: Record<string, unknown>) {
    const result = (await client.callTool({ name: tool, arguments: args })) as {
      isError?: boolean;
      content: Array<{ text: string }>;
    };
    expect(result.isError).toBe(true);
    const lines = errorSpy.mock.calls.map((call: unknown[]) => call.map(String).join(' '));
    const records = lines
      .map((line: string) => JSON.parse(line) as LogRecord)
      .filter((record: LogRecord) => record.message === 'Tool execution error');
    expect(records).toHaveLength(1);
    return {
      text: result.content.map((block) => block.text).join('\n'),
      metadata: records[0].metadata ?? {},
      log: lines.join('\n')
    };
  }

  it.each([
    ['an existing alias', 'cabin'],
    ['a new alias', 'zqnew7731']
  ])('leaves the name out of the arguments under LOG_PII, for %s', async (_label, alias) => {
    vi.stubEnv('LOG_PII', 'true');
    const { text, metadata, log } = await fail('save_location', { ...RESEND, alias });

    expect(text).toBe(`Error: ${REFUSAL}`);
    expect(metadata.tool).toBe('save_location');
    expect(metadata.argKeys).toEqual(['alias', 'name', 'latitude', 'longitude', 'notes']);
    expect(JSON.parse(String(metadata.args))).toEqual({
      alias,
      latitude: '39.1',
      longitude: '-120.03',
      notes: 'zqnotes7731'
    });
    expect(log).not.toContain('Zqname');
  });

  it('logs no arguments when LOG_PII is off', async () => {
    vi.stubEnv('LOG_PII', '');
    const { text, metadata, log } = await fail('save_location', RESEND);

    expect(text).toBe(`Error: ${REFUSAL}`);
    expect(metadata.argKeys).toEqual(['alias', 'name', 'latitude', 'longitude', 'notes']);
    expect(metadata).not.toHaveProperty('args');
    expect(log).not.toContain('Zqname');
    expect(log).not.toContain('zqnotes7731');
  });

  it('keeps every argument of another tool under LOG_PII', async () => {
    vi.stubEnv('LOG_PII', 'true');
    const args = { latitude: '39.1', longitude: '-120.03', name: 'zqother7731' };
    const { metadata } = await fail('get_forecast', args);

    expect(metadata.args).toBe(JSON.stringify(args));
  });
});
