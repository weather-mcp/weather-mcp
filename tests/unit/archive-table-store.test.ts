/**
 * Unit tests for ArchiveTableStore: the validated, atomic, bounded store for
 * closed-period archive tables.
 *
 * Every store here is constructed on a `mkdtempSync` directory, removed in
 * `afterEach`. `defaultArchiveTableDir()` resolves to the real home directory,
 * which live server instances share, so no test constructs a store on it.
 */

import { describe, it, expect, beforeEach, afterEach, vi, type MockInstance } from 'vitest';
import {
  ArchiveTableStore,
  defaultArchiveTableDir,
  type ArchiveTableKind
} from '../../src/services/archiveTableStore.js';
import { logger } from '../../src/utils/logger.js';
import {
  appendFileSync,
  chmodSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
  writeSync
} from 'fs';
import { createHash } from 'crypto';
import { tmpdir } from 'os';
import { join } from 'path';

/**
 * Mock the **bare `'fs'` specifier** — the one `src/services/archiveTableStore.ts`
 * imports (G70). The seam-live row asserts the spies record calls, so a
 * divergence between the two specifiers goes red rather than silently testing
 * the real filesystem only. Every spy passes through by default.
 */
vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return {
    ...actual,
    openSync: vi.fn(actual.openSync),
    fstatSync: vi.fn(actual.fstatSync),
    readdirSync: vi.fn(actual.readdirSync),
    unlinkSync: vi.fn(actual.unlinkSync),
    renameSync: vi.fn(actual.renameSync),
    fsyncSync: vi.fn(actual.fsyncSync),
    writeSync: vi.fn(actual.writeSync)
  };
});

const actualFs = await vi.importActual<typeof import('fs')>('fs');

function resetFsSpies(): void {
  vi.mocked(openSync).mockReset().mockImplementation(actualFs.openSync);
  vi.mocked(fstatSync).mockReset().mockImplementation(actualFs.fstatSync as typeof fstatSync);
  vi.mocked(readdirSync).mockReset().mockImplementation(actualFs.readdirSync as typeof readdirSync);
  vi.mocked(unlinkSync).mockReset().mockImplementation(actualFs.unlinkSync);
  vi.mocked(renameSync).mockReset().mockImplementation(actualFs.renameSync);
  vi.mocked(fsyncSync).mockReset().mockImplementation(actualFs.fsyncSync);
  vi.mocked(writeSync).mockReset().mockImplementation(actualFs.writeSync as typeof writeSync);
}

const POSIX_ONLY = process.platform === 'win32';
const IS_ROOT = process.getuid?.() === 0;

interface TestTable {
  n: number;
  pad?: string;
}

const TEST_KIND: ArchiveTableKind<TestTable> = {
  name: 'test',
  version: 1,
  isValid: (v: unknown): v is TestTable =>
    typeof v === 'object' &&
    v !== null &&
    !Array.isArray(v) &&
    typeof (v as { n?: unknown }).n === 'number' &&
    Number.isFinite((v as { n: number }).n) &&
    ((v as { pad?: unknown }).pad === undefined || typeof (v as { pad?: unknown }).pad === 'string')
};

const KEY = 'cell:41.88,-87.63';
const TABLE: TestTable = { n: 42 };

const OWN_ENTRY_PATTERN = /^[a-z][a-z0-9-]{0,31}-v[1-9]\d*-[0-9a-f]{32}\.json$/;

/** The entry file name, computed from the settled formula (GD2), not the module. */
function entryName(name: string, version: number, key: string): string {
  const digest = createHash('sha256')
    .update(`weather-mcp-archive-table|${name}|${version}|${key}`)
    .digest('hex')
    .slice(0, 32);
  return `${name}-v${version}-${digest}.json`;
}

function envelope(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    format: 'weather-mcp-archive-table',
    formatVersion: 1,
    kind: 'test',
    kindVersion: 1,
    key: KEY,
    savedAt: '2026-12-07T00:00:00.000Z',
    table: TABLE,
    ...overrides
  };
}

let root: string;
let dir: string;
let warnSpy: MockInstance<typeof logger.warn>;
/** File names created in a test, checked against every log argument. */
let namesSeen: string[];

beforeEach(() => {
  resetFsSpies();
  root = mkdtempSync(join(tmpdir(), 'wx-archive-'));
  dir = join(root, 'weather-mcp', 'archive-cache');
  namesSeen = [entryName('test', 1, KEY)];
  warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  // Logs: no argument carries the directory, the key or a file name (GD6, G170).
  const logged = JSON.stringify(warnSpy.mock.calls);
  expect(logged).not.toContain(root);
  expect(logged).not.toContain(tmpdir());
  expect(logged).not.toContain(KEY);
  for (const name of namesSeen) {
    expect(logged).not.toContain(name);
  }
  for (const call of warnSpy.mock.calls) {
    expect(call[0]).toBe('Archive table disk cache skipped');
    const fields = call[1] as Record<string, unknown>;
    for (const field of Object.keys(fields)) {
      expect(['kind', 'reason', 'code', 'securityEvent']).toContain(field);
    }
  }
  warnSpy.mockRestore();
  resetFsSpies();
  // Restore permissions so the tree can be removed.
  try {
    chmodSync(join(dir, entryName('test', 1, KEY)), 0o600);
  } catch {
    // absent
  }
  rmSync(root, { recursive: true, force: true });
});

function reasons(): string[] {
  return warnSpy.mock.calls.map((call) => (call[1] as { reason: string }).reason);
}

function writeRaw(name: string, content: string | Buffer): string {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  writeFileSync(path, content);
  return path;
}

describe('ArchiveTableStore', () => {
  it('defaultArchiveTableDir is ~/.weather-mcp/archive-cache', () => {
    expect(defaultArchiveTableDir().endsWith(join('.weather-mcp', 'archive-cache'))).toBe(true);
  });

  it('the constructor touches no disk', () => {
    new ArchiveTableStore(dir);
    expect(() => statSync(join(root, 'weather-mcp'))).toThrow();
  });

  it('the fs mock seam is live: a successful write calls writeSync, fsyncSync and renameSync', () => {
    new ArchiveTableStore(dir).write(TEST_KIND, KEY, TABLE);
    expect(vi.mocked(writeSync)).toHaveBeenCalled();
    expect(vi.mocked(fsyncSync)).toHaveBeenCalled();
    expect(vi.mocked(renameSync)).toHaveBeenCalled();
  });

  describe('round trip', () => {
    it('a second instance on the same directory reads what the first wrote', () => {
      new ArchiveTableStore(dir).write(TEST_KIND, KEY, TABLE);
      expect(new ArchiveTableStore(dir).read(TEST_KIND, KEY)).toEqual(TABLE);
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it('the file name is the own-entry pattern and holds no part of the key', () => {
      new ArchiveTableStore(dir).write(TEST_KIND, KEY, TABLE);
      const names = readdirSync(dir);
      expect(names).toEqual([entryName('test', 1, KEY)]);
      expect(names[0]).toMatch(OWN_ENTRY_PATTERN);
      for (let i = 0; i + 4 <= KEY.length; i++) {
        expect(names[0]).not.toContain(KEY.slice(i, i + 4));
      }
    });

    it('the envelope on disk carries the settled fields', () => {
      new ArchiveTableStore(dir).write(TEST_KIND, KEY, TABLE);
      const onDisk = JSON.parse(readFileSync(join(dir, entryName('test', 1, KEY)), 'utf8'));
      expect(onDisk).toMatchObject({
        format: 'weather-mcp-archive-table',
        formatVersion: 1,
        kind: 'test',
        kindVersion: 1,
        key: KEY,
        table: TABLE
      });
      expect(typeof onDisk.savedAt).toBe('string');
    });

    it('a different key, kind version or kind name is a different file', () => {
      const store = new ArchiveTableStore(dir);
      store.write(TEST_KIND, KEY, TABLE);
      expect(store.read(TEST_KIND, 'cell:0.00,0.00')).toBeUndefined();
      expect(store.read({ ...TEST_KIND, version: 2 }, KEY)).toBeUndefined();
      expect(store.read({ ...TEST_KIND, name: 'other' }, KEY)).toBeUndefined();
      expect(warnSpy).not.toHaveBeenCalled();
    });
  });

  describe('read classes — each a miss', () => {
    const name = (): string => entryName('test', 1, KEY);

    it('absent: a miss with no log', () => {
      expect(new ArchiveTableStore(dir).read(TEST_KIND, KEY)).toBeUndefined();
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it.skipIf(POSIX_ONLY)('a symlink to a valid entry is unreadable', () => {
      const elsewhere = join(root, 'elsewhere');
      new ArchiveTableStore(elsewhere).write(TEST_KIND, KEY, TABLE);
      mkdirSync(dir, { recursive: true });
      symlinkSync(join(elsewhere, name()), join(dir, name()));
      expect(new ArchiveTableStore(dir).read(TEST_KIND, KEY)).toBeUndefined();
      expect(reasons()).toEqual(['unreadable']);
    });

    it('a directory at the entry name is unreadable', () => {
      mkdirSync(join(dir, name()), { recursive: true });
      expect(new ArchiveTableStore(dir).read(TEST_KIND, KEY)).toBeUndefined();
      expect(reasons()).toEqual(['unreadable']);
    });

    it.skipIf(POSIX_ONLY || IS_ROOT)('mode 0000 is unreadable', () => {
      const path = writeRaw(name(), JSON.stringify(envelope()));
      chmodSync(path, 0o000);
      expect(new ArchiveTableStore(dir).read(TEST_KIND, KEY)).toBeUndefined();
      expect(warnSpy).toHaveBeenCalledWith('Archive table disk cache skipped', {
        kind: 'test',
        reason: 'unreadable',
        code: 'EACCES'
      });
    });

    it('a FIFO (non-regular after fstat) is unreadable, and the open never blocks on it (R1)', () => {
      writeRaw(name(), JSON.stringify(envelope()));
      vi.mocked(fstatSync).mockImplementationOnce(
        () => ({ isFile: () => false, size: 0 }) as unknown as ReturnType<typeof fstatSync>
      );
      const store = new ArchiveTableStore(dir);
      expect(store.read(TEST_KIND, KEY)).toBeUndefined();
      expect(reasons()).toEqual(['unreadable']);

      const flags = vi.mocked(openSync).mock.calls[0]?.[1];
      expect(typeof flags).toBe('number');
      expect((flags as number) & constants.O_NONBLOCK).toBe(constants.O_NONBLOCK);
      expect((flags as number) & constants.O_NOFOLLOW).toBe(constants.O_NOFOLLOW);

      // And it is never written over.
      const before = readFileSync(join(dir, name()));
      store.write(TEST_KIND, KEY, { n: 7 });
      expect(readFileSync(join(dir, name()))).toEqual(before);
    });

    it('262,145 bytes is invalid (literal, G160)', () => {
      writeRaw(name(), Buffer.alloc(262_145, 0x20));
      expect(new ArchiveTableStore(dir).read(TEST_KIND, KEY)).toBeUndefined();
      expect(reasons()).toEqual(['invalid']);
    });

    it('a file that grew past the limit after the fstat is invalid (bounded read)', () => {
      writeRaw(name(), Buffer.alloc(262_145, 0x20));
      vi.mocked(fstatSync).mockImplementationOnce(
        () => ({ isFile: () => true, size: 10 }) as unknown as ReturnType<typeof fstatSync>
      );
      expect(new ArchiveTableStore(dir).read(TEST_KIND, KEY)).toBeUndefined();
      expect(reasons()).toEqual(['invalid']);
    });

    it('a deleted unreadable cell can be written again (ENOENT clears the mark)', () => {
      mkdirSync(join(dir, name()), { recursive: true });
      const store = new ArchiveTableStore(dir);
      expect(store.read(TEST_KIND, KEY)).toBeUndefined();
      store.write(TEST_KIND, KEY, TABLE);
      expect(lstatSync(join(dir, name())).isDirectory()).toBe(true);

      rmdirSync(join(dir, name()));
      expect(store.read(TEST_KIND, KEY)).toBeUndefined();
      store.write(TEST_KIND, KEY, TABLE);
      expect(new ArchiveTableStore(dir).read(TEST_KIND, KEY)).toEqual(TABLE);
    });

    it('a replaced unreadable cell that is oversize can be written again (fstat size)', () => {
      writeRaw(name(), JSON.stringify(envelope()));
      vi.mocked(fstatSync).mockImplementationOnce(
        () => ({ isFile: () => false, size: 0 }) as unknown as ReturnType<typeof fstatSync>
      );
      const store = new ArchiveTableStore(dir);
      expect(store.read(TEST_KIND, KEY)).toBeUndefined();
      writeRaw(name(), Buffer.alloc(262_145, 0x20));
      expect(store.read(TEST_KIND, KEY)).toBeUndefined();
      store.write(TEST_KIND, KEY, TABLE);
      expect(new ArchiveTableStore(dir).read(TEST_KIND, KEY)).toEqual(TABLE);
    });

    it('a replaced unreadable cell that grew past the limit can be written again (bounded read)', () => {
      writeRaw(name(), JSON.stringify(envelope()));
      vi.mocked(fstatSync).mockImplementationOnce(
        () => ({ isFile: () => false, size: 0 }) as unknown as ReturnType<typeof fstatSync>
      );
      const store = new ArchiveTableStore(dir);
      expect(store.read(TEST_KIND, KEY)).toBeUndefined();
      writeRaw(name(), Buffer.alloc(262_145, 0x20));
      vi.mocked(fstatSync).mockImplementationOnce(
        () => ({ isFile: () => true, size: 10 }) as unknown as ReturnType<typeof fstatSync>
      );
      expect(store.read(TEST_KIND, KEY)).toBeUndefined();
      store.write(TEST_KIND, KEY, TABLE);
      expect(new ArchiveTableStore(dir).read(TEST_KIND, KEY)).toEqual(TABLE);
    });

    it('bad JSON is invalid', () => {
      writeRaw(name(), '{"format":');
      expect(new ArchiveTableStore(dir).read(TEST_KIND, KEY)).toBeUndefined();
      expect(reasons()).toEqual(['invalid']);
    });

    it('a top level that is not a plain object is invalid', () => {
      writeRaw(name(), JSON.stringify([envelope()]));
      expect(new ArchiveTableStore(dir).read(TEST_KIND, KEY)).toBeUndefined();
      expect(reasons()).toEqual(['invalid']);
    });

    it.each([
      ['format', { format: 'something-else' }],
      ['formatVersion', { formatVersion: 2 }],
      ['kind', { kind: 'other' }],
      ['kindVersion', { kindVersion: 2 }],
      ['key', { key: 'cell:0.00,0.00' }]
    ])('an envelope %s mismatch is invalid', (_field, overrides) => {
      writeRaw(name(), JSON.stringify(envelope(overrides)));
      expect(new ArchiveTableStore(dir).read(TEST_KIND, KEY)).toBeUndefined();
      expect(reasons()).toEqual(['invalid']);
    });

    it('a table the kind refuses is invalid', () => {
      writeRaw(name(), JSON.stringify(envelope({ table: { n: 'not a number' } })));
      expect(new ArchiveTableStore(dir).read(TEST_KIND, KEY)).toBeUndefined();
      expect(reasons()).toEqual(['invalid']);
    });

    it('a correct envelope written by hand is a hit', () => {
      writeRaw(name(), JSON.stringify(envelope()));
      expect(new ArchiveTableStore(dir).read(TEST_KIND, KEY)).toEqual(TABLE);
    });

    it('two identical failures warn once', () => {
      writeRaw(name(), '{"format":');
      writeRaw(entryName('test', 1, 'cell:0.00,0.00'), 'not json');
      namesSeen.push(entryName('test', 1, 'cell:0.00,0.00'));
      const store = new ArchiveTableStore(dir);
      expect(store.read(TEST_KIND, KEY)).toBeUndefined();
      expect(store.read(TEST_KIND, KEY)).toBeUndefined();
      expect(store.read(TEST_KIND, 'cell:0.00,0.00')).toBeUndefined();
      expect(warnSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe('replace rules', () => {
    const name = (): string => entryName('test', 1, KEY);

    it('after an invalid read, write replaces the file and a fresh read hits', () => {
      writeRaw(name(), '{"format":');
      const store = new ArchiveTableStore(dir);
      expect(store.read(TEST_KIND, KEY)).toBeUndefined();
      store.write(TEST_KIND, KEY, TABLE);
      expect(new ArchiveTableStore(dir).read(TEST_KIND, KEY)).toEqual(TABLE);
    });

    it.skipIf(POSIX_ONLY)('after an unreadable read (symlink), write leaves the link and its target unchanged', () => {
      const elsewhere = join(root, 'elsewhere');
      new ArchiveTableStore(elsewhere).write(TEST_KIND, KEY, TABLE);
      const linkTarget = join(elsewhere, name());
      const targetBytes = readFileSync(linkTarget);
      mkdirSync(dir, { recursive: true });
      symlinkSync(linkTarget, join(dir, name()));
      const before = lstatSync(join(dir, name()));

      const store = new ArchiveTableStore(dir);
      expect(store.read(TEST_KIND, KEY)).toBeUndefined();
      store.write(TEST_KIND, KEY, { n: 7 });

      const after = lstatSync(join(dir, name()));
      expect(after.isSymbolicLink()).toBe(true);
      expect(after.ino).toBe(before.ino);
      expect(readFileSync(linkTarget)).toEqual(targetBytes);
      expect(vi.mocked(renameSync)).toHaveBeenCalledTimes(1); // the setup write only
    });

    it.skipIf(POSIX_ONLY || IS_ROOT)('after an unreadable read (mode 0000), write leaves the file unchanged', () => {
      const path = writeRaw(name(), JSON.stringify(envelope({ table: { n: 1 } })));
      chmodSync(path, 0o000);
      const before = lstatSync(path);
      const store = new ArchiveTableStore(dir);
      expect(store.read(TEST_KIND, KEY)).toBeUndefined();
      store.write(TEST_KIND, KEY, { n: 7 });
      const after = lstatSync(path);
      expect(after.ino).toBe(before.ino);
      expect(after.mode & 0o777).toBe(0o000);
      chmodSync(path, 0o600);
      expect(JSON.parse(readFileSync(path, 'utf8')).table).toEqual({ n: 1 });
    });

    it.skipIf(POSIX_ONLY)('a symlink at the entry name with no prior read is left unchanged (GD4 step 6)', () => {
      const elsewhere = join(root, 'elsewhere');
      mkdirSync(elsewhere, { recursive: true });
      const linkTarget = join(elsewhere, 'target.json');
      writeFileSync(linkTarget, 'original');
      mkdirSync(dir, { recursive: true });
      symlinkSync(linkTarget, join(dir, name()));
      const before = lstatSync(join(dir, name()));

      new ArchiveTableStore(dir).write(TEST_KIND, KEY, TABLE);

      const after = lstatSync(join(dir, name()));
      expect(after.isSymbolicLink()).toBe(true);
      expect(after.ino).toBe(before.ino);
      expect(readFileSync(linkTarget, 'utf8')).toBe('original');
      expect(vi.mocked(renameSync)).not.toHaveBeenCalled();
      expect(reasons()).toEqual(['unreadable']);
    });
  });

  describe('write skips', () => {
    it('a table the kind refuses: no file, one securityEvent warn', () => {
      const store = new ArchiveTableStore(dir);
      store.write(TEST_KIND, KEY, { n: Number.NaN });
      store.write(TEST_KIND, KEY, { n: Number.NaN });
      expect(() => statSync(dir)).toThrow();
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledWith('Archive table disk cache skipped', {
        kind: 'test',
        reason: 'refused',
        securityEvent: true
      });
    });

    it('an envelope over the size limit: no file', () => {
      new ArchiveTableStore(dir, { maxEntries: 500, maxEntryBytes: 100 }).write(TEST_KIND, KEY, {
        n: 1,
        pad: 'x'.repeat(200)
      });
      expect(() => readdirSync(dir)).toThrow();
      expect(reasons()).toEqual(['oversize']);
    });

    it.each([
      ['a name with a path', { ...TEST_KIND, name: '../x' }],
      ['version 0', { ...TEST_KIND, version: 0 }],
      ['a fractional version', { ...TEST_KIND, version: 1.5 }],
      ['an uppercase name', { ...TEST_KIND, name: 'Test' }]
    ])('bad-kind (%s): no file, no throw, a miss on read', (_label, kind) => {
      const store = new ArchiveTableStore(dir);
      expect(() => store.write(kind, KEY, TABLE)).not.toThrow();
      expect(() => statSync(join(root, 'weather-mcp'))).toThrow();
      expect(store.read(kind, KEY)).toBeUndefined();
      expect(reasons()).toEqual(['bad-kind']);
      expect(JSON.stringify(warnSpy.mock.calls)).not.toContain('../x');
    });
  });

  describe.skipIf(POSIX_ONLY)('modes', () => {
    it('fresh parent and child directories are 0700; a fresh entry is 0600', () => {
      new ArchiveTableStore(dir).write(TEST_KIND, KEY, TABLE);
      expect(statSync(join(root, 'weather-mcp')).mode & 0o777).toBe(0o700);
      expect(statSync(dir).mode & 0o777).toBe(0o700);
      expect(statSync(join(dir, entryName('test', 1, KEY))).mode & 0o777).toBe(0o600);
    });

    it('an existing parent at 0755 stays 0755', () => {
      mkdirSync(join(root, 'weather-mcp'));
      chmodSync(join(root, 'weather-mcp'), 0o755);
      new ArchiveTableStore(dir).write(TEST_KIND, KEY, TABLE);
      expect(statSync(join(root, 'weather-mcp')).mode & 0o777).toBe(0o755);
      expect(statSync(dir).mode & 0o777).toBe(0o700);
    });

    it('a replaced entry is 0600', () => {
      const store = new ArchiveTableStore(dir);
      store.write(TEST_KIND, KEY, TABLE);
      const path = join(dir, entryName('test', 1, KEY));
      chmodSync(path, 0o644);
      store.write(TEST_KIND, KEY, { n: 7 });
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(store.read(TEST_KIND, KEY)).toEqual({ n: 7 });
    });
  });

  describe('short write (G102)', () => {
    const tmpResidue = (): string[] => readdirSync(dir).filter((n) => n.endsWith('.tmp'));

    it('no progress: no entry published, no temp left, previous bytes unchanged', () => {
      const store = new ArchiveTableStore(dir);
      store.write(TEST_KIND, KEY, TABLE);
      const path = join(dir, entryName('test', 1, KEY));
      const before = readFileSync(path);

      vi.mocked(writeSync).mockImplementationOnce(() => 0);
      store.write(TEST_KIND, KEY, { n: 7 });

      expect(readFileSync(path)).toEqual(before);
      expect(tmpResidue()).toEqual([]);
      expect(reasons()).toEqual(['write-failed']);
    });

    it('no progress on a first write: no entry at all', () => {
      vi.mocked(writeSync).mockImplementationOnce(() => 0);
      new ArchiveTableStore(dir).write(TEST_KIND, KEY, TABLE);
      expect(readdirSync(dir)).toEqual([]);
    });

    it('a half write then the rest: the full entry is published', () => {
      vi.mocked(writeSync).mockImplementationOnce(((
        fd: number,
        buffer: Buffer,
        offset: number,
        length: number
      ) => actualFs.writeSync(fd, buffer, offset, Math.floor(length / 2))) as unknown as typeof writeSync);
      const store = new ArchiveTableStore(dir);
      store.write(TEST_KIND, KEY, { n: 7, pad: 'y'.repeat(100) });
      expect(vi.mocked(writeSync).mock.calls.length).toBeGreaterThan(1);
      expect(new ArchiveTableStore(dir).read(TEST_KIND, KEY)).toEqual({ n: 7, pad: 'y'.repeat(100) });
      expect(tmpResidue()).toEqual([]);
    });
  });

  describe('bounds', () => {
    const hoursAgo = (h: number): Date => new Date(Date.now() - h * 3_600_000);

    it('maxEntries 3: five staggered writes leave the three newest', () => {
      const store = new ArchiveTableStore(dir, { maxEntries: 3, maxEntryBytes: 262_144 });
      const keys = ['k1', 'k2', 'k3', 'k4', 'k5'];
      keys.forEach((key, i) => {
        store.write(TEST_KIND, key, { n: i });
        const t = hoursAgo(10 - i);
        utimesSync(join(dir, entryName('test', 1, key)), t, t);
      });
      namesSeen.push(...keys.map((k) => entryName('test', 1, k)));
      expect(readdirSync(dir).sort()).toEqual(['k3', 'k4', 'k5'].map((k) => entryName('test', 1, k)).sort());
      for (const key of ['k3', 'k4', 'k5']) {
        expect(store.read(TEST_KIND, key)).toBeDefined();
      }
    });

    it('equal mtimes: the name breaks the tie (R9)', () => {
      const store = new ArchiveTableStore(dir, { maxEntries: 2, maxEntryBytes: 262_144 });
      const t = hoursAgo(5);
      for (const key of ['a', 'b']) {
        store.write(TEST_KIND, key, { n: 1 });
        utimesSync(join(dir, entryName('test', 1, key)), t, t);
      }
      const tied = ['a', 'b'].map((k) => entryName('test', 1, k)).sort();
      namesSeen.push(...tied, entryName('test', 1, 'c'));

      // Directory order is descending by name, so only the tie-break picks the victim.
      const real = actualFs.readdirSync;
      vi.mocked(readdirSync).mockImplementationOnce(((d: string) =>
        (real(d) as string[]).slice().sort().reverse()) as unknown as typeof readdirSync);
      store.write(TEST_KIND, 'c', { n: 1 });

      // The lower name is the older of two equal mtimes.
      expect(readdirSync(dir).sort()).toEqual([tied[1], entryName('test', 1, 'c')].sort());
    });

    it('an eviction another process already did (ENOENT) counts as evicted, with no warning', () => {
      const store = new ArchiveTableStore(dir, { maxEntries: 2, maxEntryBytes: 262_144 });
      for (const [i, key] of ['a', 'b'].entries()) {
        store.write(TEST_KIND, key, { n: 1 });
        const t = hoursAgo(10 - i);
        utimesSync(join(dir, entryName('test', 1, key)), t, t);
      }
      namesSeen.push(entryName('test', 1, 'a'), entryName('test', 1, 'b'), entryName('test', 1, 'c'));
      vi.mocked(unlinkSync).mockImplementationOnce((path) => {
        actualFs.unlinkSync(path);
        throw Object.assign(new Error('gone'), { code: 'ENOENT' });
      });
      store.write(TEST_KIND, 'c', { n: 1 });
      expect(reasons()).toEqual([]);
      expect(readdirSync(dir).sort()).toEqual(
        ['b', 'c'].map((k) => entryName('test', 1, k)).sort()
      );
    });

    it('the entry just written is never the one evicted', () => {
      const store = new ArchiveTableStore(dir, { maxEntries: 1, maxEntryBytes: 262_144 });
      store.write(TEST_KIND, 'k1', { n: 1 });
      // The first entry carries a future mtime, so the new one is the oldest by clock.
      const future = new Date(Date.now() + 3_600_000);
      utimesSync(join(dir, entryName('test', 1, 'k1')), future, future);
      store.write(TEST_KIND, 'k2', { n: 2 });
      namesSeen.push(entryName('test', 1, 'k1'), entryName('test', 1, 'k2'));
      expect(readdirSync(dir)).toEqual([entryName('test', 1, 'k2')]);
    });

    it('foreign files are neither deleted nor counted', () => {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'notes.txt'), 'mine');
      writeFileSync(join(dir, 'normals-v1-short.json'), '{}');
      const old = hoursAgo(48);
      utimesSync(join(dir, 'notes.txt'), old, old);
      utimesSync(join(dir, 'normals-v1-short.json'), old, old);

      const store = new ArchiveTableStore(dir, { maxEntries: 2, maxEntryBytes: 262_144 });
      store.write(TEST_KIND, 'k1', { n: 1 });
      store.write(TEST_KIND, 'k2', { n: 2 });
      namesSeen.push(entryName('test', 1, 'k1'), entryName('test', 1, 'k2'));

      expect(readdirSync(dir).sort()).toEqual(
        ['notes.txt', 'normals-v1-short.json', entryName('test', 1, 'k1'), entryName('test', 1, 'k2')].sort()
      );
    });

    it('an own temp aged 2 h is removed; one aged 10 min stays', () => {
      mkdirSync(dir, { recursive: true });
      const base = entryName('test', 1, 'k9');
      const oldTemp = `.${base}.12345.0a1b2c3d.tmp`;
      const newTemp = `.${base}.12345.deadbeef.tmp`;
      writeFileSync(join(dir, oldTemp), 'partial');
      writeFileSync(join(dir, newTemp), 'partial');
      utimesSync(join(dir, oldTemp), hoursAgo(2), hoursAgo(2));
      const tenMin = new Date(Date.now() - 600_000);
      utimesSync(join(dir, newTemp), tenMin, tenMin);
      namesSeen.push(base, oldTemp, newTemp);

      new ArchiveTableStore(dir).write(TEST_KIND, KEY, TABLE);

      const names = readdirSync(dir);
      expect(names).not.toContain(oldTemp);
      expect(names).toContain(newTemp);
    });
  });

  it.skipIf(POSIX_ONLY)('the directory itself may be a symlink (GD3)', () => {
    const real = join(root, 'shared');
    mkdirSync(real);
    mkdirSync(join(root, 'weather-mcp'));
    symlinkSync(real, dir);
    new ArchiveTableStore(dir).write(TEST_KIND, KEY, TABLE);
    expect(new ArchiveTableStore(dir).read(TEST_KIND, KEY)).toEqual(TABLE);
    expect(readdirSync(real)).toEqual([entryName('test', 1, KEY)]);
  });

  it('never throws: a directory under a regular file', () => {
    const file = join(root, 'plain-file');
    writeFileSync(file, 'x');
    const store = new ArchiveTableStore(join(file, 'weather-mcp', 'archive-cache'));
    expect(() => store.write(TEST_KIND, KEY, TABLE)).not.toThrow();
    expect(store.read(TEST_KIND, KEY)).toBeUndefined();
    expect(reasons()).toContain('write-failed');
    expect(warnSpy.mock.calls.some((c) => (c[1] as { code?: string }).code === 'ENOTDIR')).toBe(true);
  });

  describe('defaults as literals (G160)', () => {
    it('a 262,144-byte envelope is written and read; 262,145 is skipped and refused on read', () => {
      const store = new ArchiveTableStore(dir);
      const path = join(dir, entryName('test', 1, KEY));

      // Measure the envelope with an empty pad, then pad to the exact byte count.
      store.write(TEST_KIND, KEY, { n: 1, pad: '' });
      const base = statSync(path).size;
      rmSync(path);

      store.write(TEST_KIND, KEY, { n: 1, pad: 'p'.repeat(262_145 - base) });
      expect(() => statSync(path)).toThrow();
      expect(reasons()).toEqual(['oversize']);

      const exact = { n: 1, pad: 'p'.repeat(262_144 - base) };
      store.write(TEST_KIND, KEY, exact);
      expect(statSync(path).size).toBe(262_144);
      expect(new ArchiveTableStore(dir).read(TEST_KIND, KEY)).toEqual(exact);

      // One trailing byte (still valid JSON) crosses the read limit.
      appendFileSync(path, ' ');
      expect(statSync(path).size).toBe(262_145);
      expect(new ArchiveTableStore(dir).read(TEST_KIND, KEY)).toBeUndefined();
    });

    it('the default entry cap is 500', () => {
      const store = new ArchiveTableStore(dir);
      expect((store as unknown as { limits: { maxEntries: number; maxEntryBytes: number } }).limits).toEqual({
        maxEntries: 500,
        maxEntryBytes: 262_144
      });
    });
  });
});
