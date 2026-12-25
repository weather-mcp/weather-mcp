/**
 * `remove_saved_location` counts the remaining locations from the object it saved,
 * not from a second read of the file. Each test has its own temp directory.
 * Expected texts are whole literals, not imports from the source.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// The texts here name the saved-location tools, which the default tool list does not have.
vi.hoisted(() => { process.env.ENABLED_TOOLS = 'full'; });

import { mkdtempSync, openSync, readdirSync, renameSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { LocationStore, LocationStoreWriteError } from '../../src/services/locationStore.js';
import { handleRemoveSavedLocation } from '../../src/handlers/savedLocationsHandler.js';
import { CallerInputError } from '../../src/errors/ApiError.js';

/** The bare `'fs'` specifier is what the store imports (G70). Spies pass through. */
vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return {
    ...actual,
    openSync: vi.fn(actual.openSync),
    renameSync: vi.fn(actual.renameSync)
  };
});

const actualFs = await vi.importActual<typeof import('fs')>('fs');

const ENTRY = {
  name: 'Seattle, WA',
  latitude: 47.6062,
  longitude: -122.3321,
  saved_at: '2026-01-15T10:30:00.000Z',
  updated_at: '2026-01-15T10:30:00.000Z'
};
const THREE = { home: ENTRY, work: ENTRY, cabin: ENTRY };

const TWO_LEFT =
  '# Location Removed\n\n' +
  'Successfully removed location: `home`\n\n' +
  '**Remaining locations:** 2\n\n' +
  'Use `list_saved_locations` to see remaining locations.\n';

let tempDir: string;
let storePath: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'remove-recount-'));
  storePath = join(tempDir, 'locations.json');
  vi.mocked(openSync).mockReset().mockImplementation(actualFs.openSync);
  vi.mocked(renameSync).mockReset().mockImplementation(actualFs.renameSync);
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

/** Write the store file: an object as JSON, or a string as it is. */
function seed(content: object | string): LocationStore {
  writeFileSync(storePath, typeof content === 'string' ? content : JSON.stringify(content));
  return new LocationStore(storePath);
}

/** The bytes on disk, read past the spies. */
function bytes(): string {
  return actualFs.readFileSync(storePath, 'utf-8');
}

function fsError(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`${code}: injected`), { code });
}

async function remove(store: LocationStore, alias: string): Promise<string> {
  const result = await handleRemoveSavedLocation({ alias }, store);
  expect(result).not.toHaveProperty('isError');
  expect(result.content).toHaveLength(1);
  return result.content[0].text;
}

async function errorOf(store: LocationStore, alias: string): Promise<Error> {
  try {
    await handleRemoveSavedLocation({ alias }, store);
  } catch (error) {
    return error as Error;
  }
  throw new Error('expected a throw');
}

describe('after the write, the file is not read again', () => {
  it.each(['EACCES', 'EIO'])('reports the remove when a later read would fail with %s', async (code) => {
    const store = seed(THREE);
    vi.mocked(renameSync).mockImplementation((from, to) => {
      actualFs.renameSync(from, to);
      vi.mocked(openSync).mockImplementation((path, flags, mode) => {
        if (path === storePath) {
          throw fsError(code);
        }
        return actualFs.openSync(path, flags, mode);
      });
    });

    expect(await remove(store, 'home')).toBe(TWO_LEFT);
    expect(renameSync).toHaveBeenCalledTimes(1);
    // The injected failure is in place: a read of the store now throws.
    expect(() => store.count()).toThrow('Saved locations file could not be read');
    expect(JSON.parse(bytes())).toEqual({ work: ENTRY, cabin: ENTRY });
  });

  it('reads the store file once in a successful remove', async () => {
    const store = seed(THREE);
    expect(await remove(store, 'home')).toBe(TWO_LEFT);
    const reads = vi.mocked(openSync).mock.calls.filter(([path]) => path === storePath);
    expect(reads).toHaveLength(1);
  });

  it("does not count another client's write that lands after the rename", async () => {
    const store = seed(THREE);
    const five = JSON.stringify({ a: ENTRY, b: ENTRY, c: ENTRY, d: ENTRY, e: ENTRY });
    vi.mocked(renameSync).mockImplementation((from, to) => {
      actualFs.renameSync(from, to);
      actualFs.writeFileSync(storePath, five);
    });

    expect(await remove(store, 'home')).toBe(TWO_LEFT);
    expect(bytes()).toBe(five);
  });
});

describe('the whole success text', () => {
  it('with 0 left', async () => {
    expect(await remove(seed({ home: ENTRY }), 'home')).toBe(
      '# Location Removed\n\n' +
        'Successfully removed location: `home`\n\n' +
        '**Remaining locations:** 0\n\n' +
        'No saved locations remaining.\n\n' +
        'Use `save_location` to save new locations.'
    );
    expect(JSON.parse(bytes())).toEqual({});
  });

  it('with 1 left', async () => {
    expect(await remove(seed({ home: ENTRY, work: ENTRY }), 'home')).toBe(
      '# Location Removed\n\n' +
        'Successfully removed location: `home`\n\n' +
        '**Remaining locations:** 1\n\n' +
        'Use `list_saved_locations` to see remaining locations.\n'
    );
  });

  it('with 3 left', async () => {
    expect(await remove(seed({ ...THREE, lake: ENTRY }), 'home')).toBe(
      '# Location Removed\n\n' +
        'Successfully removed location: `home`\n\n' +
        '**Remaining locations:** 3\n\n' +
        'Use `list_saved_locations` to see remaining locations.\n'
    );
  });

  it('counts each malformed entry and a __proto__ key', async () => {
    // Raw JSON: an object literal would set the prototype and lose the key (G117).
    const store = seed(
      `{"home":${JSON.stringify(ENTRY)},"a":null,"b":"text","c":[1],"d":{"latitude":1},` +
        `"__proto__":${JSON.stringify(ENTRY)}}`
    );
    expect(await remove(store, 'home')).toBe(
      '# Location Removed\n\n' +
        'Successfully removed location: `home`\n\n' +
        '**Remaining locations:** 5\n\n' +
        'Use `list_saved_locations` to see remaining locations.\n'
    );
    expect(Object.keys(JSON.parse(bytes()) as object)).toEqual(['a', 'b', 'c', 'd', '__proto__']);
  });
});

describe('an alias that is not there', () => {
  it.each([
    ['a populated store', THREE, 'Location "lake" not found.\n\nAvailable locations: home, work, cabin'],
    ['an empty store', {}, 'Location "lake" not found.\n\nNo saved locations.']
  ])('is refused and writes nothing: %s', async (_name, content, message) => {
    const store = seed(content);
    const before = bytes();

    const error = await errorOf(store, 'lake');

    expect(error).toBeInstanceOf(CallerInputError);
    expect(error.message).toBe(message);
    expect(renameSync).not.toHaveBeenCalled();
    expect(bytes()).toBe(before);
    expect(readdirSync(tempDir)).toEqual(['locations.json']);
  });
});

describe('a failed write', () => {
  it('gives the write error and leaves the file as it was', async () => {
    const store = seed(THREE);
    const before = bytes();
    vi.mocked(renameSync).mockImplementation(() => {
      throw fsError('EACCES');
    });

    const error = await errorOf(store, 'home');

    expect(error).toBeInstanceOf(LocationStoreWriteError);
    expect(error.message).toBe(`Failed to save locations to ${storePath}`);
    expect((error as LocationStoreWriteError).remoteMessage).toBe(
      'The server could not save to its saved locations file, so nothing was changed. ' +
        "The server's operator must check that the file and its directory are writable."
    );
    expect(renameSync).toHaveBeenCalledTimes(1);
    expect(bytes()).toBe(before);
    expect(readdirSync(tempDir)).toEqual(['locations.json']);
  });
});

describe('LocationStore.removeAndCount and remove', () => {
  it('counts down to 0, then returns undefined', () => {
    const store = seed(THREE);
    expect(store.removeAndCount('  HOME ')).toBe(2);
    expect(store.removeAndCount('work')).toBe(1);
    expect(store.removeAndCount('cabin')).toBe(0);
    expect(store.removeAndCount('cabin')).toBeUndefined();
  });

  it('returns undefined for an inherited name the file does not hold', () => {
    expect(seed(THREE).removeAndCount('constructor')).toBeUndefined();
  });

  it('remove() is true for the last entry and false for an absent one', () => {
    const store = seed({ home: ENTRY });
    expect(store.remove('home')).toBe(true);
    expect(store.remove('home')).toBe(false);
  });
});
