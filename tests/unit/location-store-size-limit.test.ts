/**
 * The saved-location file never grows past the 16 MiB that the server reads (G324). Indentation makes a compact file
 * made by hand larger, so the compact form is the second try, and a refusal leaves the old file as it was.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { LocationStore, LocationStoreWriteError } from '../../src/services/locationStore.js';
import { formatErrorForUser } from '../../src/errors/ApiError.js';
import { runWithCallerAudience } from '../../src/utils/callerAudience.js';
import { logger } from '../../src/utils/logger.js';

const LIMIT = 16 * 1024 * 1024;
const HOME = { name: 'Seattle, WA', latitude: 47.6062, longitude: -122.3321 };
/** Fixed length, whatever the clock says: `saved_at` and `updated_at` are 24 characters. */
const NOW = '2026-12-25T12:00:00.000Z';

let dir: string;
let path: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'wmcp-size-'));
  path = join(dir, 'locations.json');
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

const saved = { ...HOME, saved_at: NOW, updated_at: NOW };
const bytes = (text: string): number => Buffer.byteLength(text, 'utf8');
/** What the store holds after `set('home', HOME)` on a file with the entry `big`. */
const after = (extra: unknown): unknown => ({ big: { ...HOME, extra }, home: saved });
const write = (extra: unknown): string => {
  const text = JSON.stringify({ big: { ...HOME, extra } });
  writeFileSync(path, text);
  return text;
};
function refusal(act: () => unknown): LocationStoreWriteError {
  try {
    act();
  } catch (error) {
    expect(error).toBeInstanceOf(LocationStoreWriteError);
    return error as LocationStoreWriteError;
  }
  throw new Error('expected a refusal');
}

describe('the size of a saved file', () => {
  /** A text of `é` (2 bytes each) and one filler, so that the file after a save has `target` bytes in the given form. */
  function extraFor(target: number, indent: number | undefined): string {
    const room = target - bytes(JSON.stringify(after(''), null, indent));
    return 'é'.repeat(Math.floor(room / 2)) + 'a'.repeat(room % 2);
  }

  it('exactly 16 MiB is written indented, as always', () => {
    const extra = extraFor(LIMIT, 2);
    write(extra);
    new LocationStore(path).set('home', HOME);
    expect(statSync(path).size).toBe(LIMIT);
    expect(readFileSync(path, 'utf8') === JSON.stringify(after(extra), null, 2)).toBe(true);
    expect(new LocationStore(path).count()).toBe(2);
  });

  it('one byte more is written compact, and loads', () => {
    const extra = extraFor(LIMIT + 1, 2);
    write(extra);
    new LocationStore(path).set('home', HOME);
    expect(readFileSync(path, 'utf8') === JSON.stringify(after(extra))).toBe(true);
    expect(statSync(path).size).toBeLessThan(LIMIT);
    expect(new LocationStore(path).get('home')?.name).toBe(HOME.name);
  });

  it('exactly 16 MiB in the compact form is still written', () => {
    write(extraFor(LIMIT, undefined));
    new LocationStore(path).set('home', HOME);
    expect(statSync(path).size).toBe(LIMIT);
    expect(new LocationStore(path).count()).toBe(2);
  });

  it('too large in both forms: refused, with the old file and folder as they were', () => {
    const old = write(extraFor(LIMIT + 1, undefined));
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const errorLog = vi.spyOn(logger, 'error').mockImplementation(() => undefined);

    const error = refusal(() => new LocationStore(path).set('home', HOME));
    const local =
      `Saved locations were not changed: ${path} would be larger than 16 MiB, the most that the server reads. ` +
      'Remove a location, or make the file smaller.';
    const remote =
      'Nothing was changed: the saved locations file on the server would be larger than the server reads. ' +
      "Remove a location, or ask the server's operator to make the file smaller.";
    expect(error.message).toBe(local);
    expect(error.remoteMessage).toBe(remote);
    expect(formatErrorForUser(error)).toContain(local);
    const shown = runWithCallerAudience(true, () => formatErrorForUser(error));
    expect(shown).toContain(remote);
    expect(shown).not.toContain(dir);

    expect(readFileSync(path, 'utf8') === old).toBe(true);
    expect(readdirSync(dir)).toEqual(['locations.json']);
    expect(new LocationStore(path).count()).toBe(1);
    expect(warn.mock.calls).toEqual([['Saved locations not written: the file would be over the size limit', { path }]]);
    expect(errorLog).not.toHaveBeenCalled();
  });

  it('a remove works on a compact file that indentation would take over the limit', () => {
    const big = { ...HOME, extra: Array<number>(2_000_000).fill(1) };
    writeFileSync(path, JSON.stringify({ home: HOME, big }));
    expect(bytes(JSON.stringify({ big }, null, 2))).toBeGreaterThan(LIMIT);
    expect(new LocationStore(path).removeAndCount('home')).toBe(1);
    expect(readFileSync(path, 'utf8') === JSON.stringify({ big })).toBe(true);
    expect(new LocationStore(path).count()).toBe(1);
  });

  it('a remove works when the indented text cannot be made at all', () => {
    // Deep nesting can take the indented text over the longest string of V8; the failure is simulated, not allocated.
    const big = { ...HOME, extra: [[[0]]] };
    writeFileSync(path, JSON.stringify({ home: HOME, big }));
    const stringify = JSON.stringify;
    vi.spyOn(JSON, 'stringify').mockImplementation(((value: unknown, replacer: null, space?: number) => {
      if (space !== undefined) throw new RangeError('Invalid string length');
      return stringify(value, replacer);
    }) as typeof JSON.stringify);
    expect(new LocationStore(path).removeAndCount('home')).toBe(1);
    expect(readFileSync(path, 'utf8')).toBe(stringify({ big }));
  });

  it('an error with no remote text of its own keeps the general one', () => {
    expect(new LocationStoreWriteError('text', path).remoteMessage).toContain('its directory are writable');
  });
});
