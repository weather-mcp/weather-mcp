/**
 * Stored aliases in saved-location errors (plan-stored-alias-text-cleaners T1).
 *
 * A key in a hand-edited `locations.json` can hold a bidi override, a zero-width character or a
 * newline. Every error that prints a stored key shows such a character as a visible escape
 * (`quoteCallerValue`), never raw. Fixtures are real JSON text in a `mkdtempSync` dir read by a
 * real `LocationStore(path)` (no `fs` mock). Unsafe characters are built from code points here and
 * the expected escapes from a runtime backslash, so no literal unsafe character or `\u` escape
 * sits in this source (G188).
 */

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';

// The texts here name the saved-location tools, which the default tool list does not have.
vi.hoisted(() => { process.env.ENABLED_TOOLS = 'full'; });

import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import {
  handleGetSavedLocation,
  handleRemoveSavedLocation,
} from '../../src/handlers/savedLocationsHandler.js';
import { resolveLocationAsync } from '../../src/utils/locationResolver.js';
import { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import { UNSAFE_TEXT_CHARS } from '../../src/utils/upstreamText.js';

const RLO = String.fromCharCode(0x202e);
const ZWSP = String.fromCharCode(0x200b);
const ALM = String.fromCharCode(0x061c);
const LS = String.fromCharCode(0x2028);
const PS = String.fromCharCode(0x2029);
const BS = String.fromCharCode(92);
const ELLIPSIS = String.fromCharCode(0x2026);

const PLAIN_ENTRY = { name: 'Place', latitude: 47.61, longitude: -122.33 };
const PREFIX = 'Available locations: ';
const ESCAPED_LIST =
  `home, a${BS}u202eb, z${BS}u200b, m${BS}u061cn, line${BS}nbreak`;

const tempDirs: string[] = [];
let savedDefault: string | undefined;

function newStore(entries: Record<string, unknown>): LocationStore {
  const dir = mkdtempSync(join(tmpdir(), 'wmcp-alias-escape-'));
  tempDirs.push(dir);
  const file = join(dir, 'locations.json');
  writeFileSync(file, JSON.stringify(entries, null, 2), 'utf-8');
  return new LocationStore(file);
}

function hostileStore(): LocationStore {
  return newStore({
    home: PLAIN_ENTRY,
    [`a${RLO}b`]: PLAIN_ENTRY,
    [`z${ZWSP}`]: PLAIN_ENTRY,
    [`m${ALM}n`]: PLAIN_ENTRY,
    'line\nbreak': PLAIN_ENTRY,
  });
}

const NO_GEOCODER = {
  geocode: () => {
    throw new Error('geocoder must not be called');
  },
} as unknown as GeocodingService;

/** The `Available locations:` line's payload, up to the end of that line. */
function payloadOf(message: string): string {
  const lines = message.split('\n').filter((l) => l.startsWith(PREFIX));
  expect(lines, 'one Available locations line').toHaveLength(1);
  return lines[0].slice(PREFIX.length);
}

/** True when the text holds no class character or U+2028/U+2029 (`.replace` only, G188/shared lastIndex). */
function hasNoUnsafe(text: string): boolean {
  const stripped = text.replace(UNSAFE_TEXT_CHARS, '').split(LS).join('').split(PS).join('');
  return stripped.length === text.length;
}

async function errorOf(promise: Promise<unknown>): Promise<Error> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(Error);
  return error as Error;
}

beforeEach(() => {
  savedDefault = process.env.WEATHER_DEFAULT_LOCATION;
  delete process.env.WEATHER_DEFAULT_LOCATION;
});

afterEach(() => {
  if (savedDefault === undefined) delete process.env.WEATHER_DEFAULT_LOCATION;
  else process.env.WEATHER_DEFAULT_LOCATION = savedDefault;
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('row 1: get_saved_location lists stored keys as escapes', () => {
  it('shows each unsafe key as visible escaped text', async () => {
    const error = await errorOf(handleGetSavedLocation({ alias: 'missing' }, hostileStore()));
    const payload = payloadOf(error.message);
    expect(payload).toBe(ESCAPED_LIST);
    expect(hasNoUnsafe(payload)).toBe(true);
  });
});

describe('row 2: remove_saved_location and every location_name', () => {
  it('remove_saved_location lists stored keys as escapes', async () => {
    const error = await errorOf(handleRemoveSavedLocation({ alias: 'missing' }, hostileStore()));
    const payload = payloadOf(error.message);
    expect(payload).toBe(ESCAPED_LIST);
    expect(hasNoUnsafe(payload)).toBe(true);
  });

  it('resolveLocationAsync lists stored keys as escapes', async () => {
    const error = await errorOf(
      resolveLocationAsync({ location_name: 'missing' }, hostileStore(), NO_GEOCODER),
    );
    const payload = payloadOf(error.message);
    expect(payload).toBe(ESCAPED_LIST);
    expect(hasNoUnsafe(payload)).toBe(true);
  });
});

describe('row 3: plain keys are byte-identical on all three sites', () => {
  const plain = (): LocationStore =>
    newStore({ x: PLAIN_ENTRY, home: PLAIN_ENTRY, zurich: PLAIN_ENTRY });

  it('get_saved_location', async () => {
    const error = await errorOf(handleGetSavedLocation({ alias: 'nowhere' }, plain()));
    expect(error.message).toBe(
      'Location "nowhere" not found.\n\nAvailable locations: x, home, zurich\n\n' +
      'Use list_saved_locations to see all saved locations.',
    );
  });

  it('remove_saved_location', async () => {
    const error = await errorOf(handleRemoveSavedLocation({ alias: 'nowhere' }, plain()));
    expect(error.message).toBe('Location "nowhere" not found.\n\nAvailable locations: x, home, zurich');
  });

  it('resolveLocationAsync', async () => {
    const error = await errorOf(
      resolveLocationAsync({ location_name: 'nowhere' }, plain(), NO_GEOCODER),
    );
    expect(error.message).toBe(
      'Saved location "nowhere" not found.\n\nAvailable locations: x, home, zurich\n\n' +
      'Use list_saved_locations to see all saved locations.',
    );
  });
});

describe('row 4: the adjacent alias echoes', () => {
  it('get_saved_location names a malformed entry by its escaped key', async () => {
    const store = newStore({ [`a${RLO}b`]: { name: 'Place', latitude: 'north', longitude: 1 } });
    const error = await errorOf(handleGetSavedLocation({ alias: `a${RLO}b` }, store));
    expect(error.message.split('\n')[0].startsWith(`Saved location "a${BS}u202eb" cannot be shown: `)).toBe(true);
    expect(hasNoUnsafe(error.message.split('\n')[0])).toBe(true);
  });

  it('resolveLocationAsync names an invalid coordinate by its escaped key', async () => {
    const store = newStore({ [`c${RLO}d`]: { name: 'Place', latitude: 999, longitude: 1 } });
    const error = await errorOf(
      resolveLocationAsync({ location_name: `c${RLO}d` }, store, NO_GEOCODER),
    );
    expect(error.message.startsWith(`Saved location "c${BS}u202ed" has an invalid coordinate`)).toBe(true);
    expect(hasNoUnsafe(error.message)).toBe(true);
  });

  const NOT_OBJECT = (key: string): string =>
    `Saved location "${key}" cannot be used: the entry is not an object.`;

  it('a non-object entry is refused by its escaped key, by explicit location_name', async () => {
    const store = newStore({ [`a${RLO}b`]: null });
    const error = await errorOf(
      resolveLocationAsync({ location_name: `a${RLO}b` }, store, NO_GEOCODER),
    );
    expect(error.message.startsWith(NOT_OBJECT(`a${BS}u202eb`))).toBe(true);
    expect(hasNoUnsafe(error.message)).toBe(true);
  });

  it('a non-object entry is refused by its escaped key, by WEATHER_DEFAULT_LOCATION', async () => {
    process.env.WEATHER_DEFAULT_LOCATION = `a${RLO}b`;
    const store = newStore({ [`a${RLO}b`]: null });
    const error = await errorOf(resolveLocationAsync({}, store, NO_GEOCODER));
    expect(error.message.startsWith(NOT_OBJECT(`a${BS}u202eb`))).toBe(true);
    expect(hasNoUnsafe(error.message)).toBe(true);
  });
});

describe('row 5: a listed alias is capped at 64 code points', () => {
  it('lists a 70-character key as 64 characters plus an ellipsis', async () => {
    const store = newStore({ [`${'k'.repeat(70)}`]: PLAIN_ENTRY, home: PLAIN_ENTRY });
    const error = await errorOf(handleGetSavedLocation({ alias: 'missing' }, store));
    expect(payloadOf(error.message)).toBe(`${'k'.repeat(64)}${ELLIPSIS}, home`);
  });
});
