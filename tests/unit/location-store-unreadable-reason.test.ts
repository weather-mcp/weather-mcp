/**
 * The unreadable-store error says why the file was refused: permission, another
 * read failure, or content that is not a JSON object. Real temp directories and
 * real permission bits; only EPERM and EIO need a mocked open (bits cannot make
 * them). Expected texts are literals, not imports from the source.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { execFileSync } from 'child_process';
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { LocationStore, LocationStoreUnreadableError } from '../../src/services/locationStore.js';
import { formatErrorForUser } from '../../src/errors/ApiError.js';
import { runWithCallerAudience } from '../../src/utils/callerAudience.js';

/** The bare `'fs'` specifier is what the store imports (G70). Spies pass through. */
vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return { ...actual, openSync: vi.fn(actual.openSync) };
});

const SEATTLE = { name: 'Seattle, WA', latitude: 47.6062, longitude: -122.3321 };

const PERMISSION_REMOTE =
  'The saved locations file on the server could not be read.\n\n' +
  "The server does not have permission to read it. The file was not modified. The server's operator must\n" +
  'check the owner and the permissions of the file and of the folder that holds it.\n' +
  'Saved locations will work again as soon as that is done; no restart is needed.';

const READ_REMOTE =
  'The saved locations file on the server could not be read.\n\n' +
  "The file was not modified. The server's operator must check the file. The cause is in the server's log.\n" +
  'Saved locations will work again as soon as that is done; no restart is needed.';

const CONTENT_REMOTE =
  'The saved locations file on the server could not be read.\n\n' +
  "The file was not modified. The server's operator must repair it or move it aside.\n" +
  'Saved locations will work again as soon as that is done; no restart is needed.';

function permissionLocal(path: string): string {
  return (
    `Saved locations file could not be read: ${path}\n\n` +
    'The server does not have permission to read it. The file was not modified. To recover, check the owner\n' +
    'and the permissions of the file and of the folder that holds it: the account that runs the server must\n' +
    'be able to open the folder, and to read and write both. No restart is needed.'
  );
}

function readLocal(path: string): string {
  return (
    `Saved locations file could not be read: ${path}\n\n` +
    'The file was not modified. To recover, check that the path is an ordinary file that can be opened.\n' +
    "The cause is in the server's error log. No restart is needed."
  );
}

function contentLocal(path: string): string {
  return (
    `Saved locations file could not be read: ${path}\n\n` +
    'The file was not modified. To recover, either repair it so it contains a valid JSON object,\n' +
    'or move it aside (rename or delete it) to start with an empty list. No restart is needed.'
  );
}

const actualFs = await vi.importActual<typeof import('fs')>('fs');

let tempDir: string;
const lockedPaths: string[] = [];

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'store-unreadable-reason-'));
  vi.mocked(openSync).mockReset().mockImplementation(actualFs.openSync);
});

afterEach(() => {
  for (const path of lockedPaths.splice(0)) {
    try {
      chmodSync(path, path.endsWith('.json') ? 0o600 : 0o700);
    } catch {
      // already gone
    }
  }
  rmSync(tempDir, { recursive: true, force: true });
});

function lock(path: string): void {
  lockedPaths.push(path);
  chmodSync(path, 0o000);
}

function caught(fn: () => unknown): LocationStoreUnreadableError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(LocationStoreUnreadableError);
    return error as LocationStoreUnreadableError;
  }
  throw new Error('expected the operation to throw');
}

const OPERATIONS: Array<[string, (store: LocationStore) => unknown]> = [
  ['get', (s) => s.get('home')],
  ['getAll', (s) => s.getAll()],
  ['has', (s) => s.has('home')],
  ['count', (s) => s.count()],
  ['set', (s) => s.set('home', SEATTLE)],
  ['remove', (s) => s.remove('home')],
  ['clear', (s) => s.clear()]
];

describe('LocationStoreUnreadableError: reason', () => {
  it('runs as a user the permission bits bind', () => {
    expect(process.getuid?.()).not.toBe(0);
  });

  describe('permission (real mode bits)', () => {
    it('a file at mode 000: every operation names permission and changes nothing', () => {
      const storePath = join(tempDir, 'locations.json');
      const bytes = '{"home":{"name":"Seattle, WA","latitude":47.6062,"longitude":-122.3321}}';
      writeFileSync(storePath, bytes, { mode: 0o600 });
      const listing = readdirSync(tempDir).sort();
      lock(storePath);
      const store = new LocationStore(storePath);

      for (const [, op] of OPERATIONS) {
        const error = caught(() => op(store));
        expect(error.reason).toBe('permission');
        expect(error.message).toBe(permissionLocal(storePath));
        // Checked while the lock is in force: the restore below would hide a change.
        expect(statSync(storePath).mode & 0o777).toBe(0);
      }

      chmodSync(storePath, 0o600);
      expect(readFileSync(storePath, 'utf-8')).toBe(bytes);
      expect(readdirSync(tempDir).sort()).toEqual(listing);
    });

    it('a valid file in a folder at mode 000: every operation names permission and changes nothing', () => {
      const dir = join(tempDir, 'store');
      mkdirSync(dir, { mode: 0o700 });
      const storePath = join(dir, 'locations.json');
      const bytes = '{"home":{"name":"Seattle, WA","latitude":47.6062,"longitude":-122.3321}}';
      writeFileSync(storePath, bytes, { mode: 0o600 });
      const modeBefore = statSync(storePath).mode & 0o777;
      const listing = readdirSync(dir).sort();
      lock(dir);
      const store = new LocationStore(storePath);

      for (const [, op] of OPERATIONS) {
        const error = caught(() => op(store));
        expect(error.reason).toBe('permission');
        expect(error.message).toBe(permissionLocal(storePath));
        expect(statSync(dir).mode & 0o777).toBe(0);
      }

      chmodSync(dir, 0o700);
      expect(readFileSync(storePath, 'utf-8')).toBe(bytes);
      expect(statSync(storePath).mode & 0o777).toBe(modeBefore);
      expect(readdirSync(dir).sort()).toEqual(listing);
    });

    it('no file in a folder at mode 000: count() is the permission error, not an empty store', () => {
      const dir = join(tempDir, 'store');
      mkdirSync(dir, { mode: 0o700 });
      lock(dir);
      const storePath = join(dir, 'locations.json');

      const error = caught(() => new LocationStore(storePath).count());

      expect(error.reason).toBe('permission');
      expect(error.message).toBe(permissionLocal(storePath));
    });

    it('one store instance reads the entry after the mode is restored (no restart)', () => {
      const storePath = join(tempDir, 'locations.json');
      writeFileSync(storePath, JSON.stringify({ home: SEATTLE }), { mode: 0o600 });
      lock(storePath);
      const store = new LocationStore(storePath);

      expect(caught(() => store.getAll()).reason).toBe('permission');

      chmodSync(storePath, 0o600);
      expect(store.get('home')?.name).toBe('Seattle, WA');
    });
  });

  // The messages disagree with the codes on purpose: only `code` may pick the reason.
  describe('mocked read failures', () => {
    it('EPERM gives permission', () => {
      const storePath = join(tempDir, 'locations.json');
      vi.mocked(openSync).mockImplementationOnce(() => {
        throw Object.assign(new Error(`operation not permitted, open '${storePath}'`), { code: 'EPERM' });
      });

      const error = caught(() => new LocationStore(storePath).count());

      expect(error.reason).toBe('permission');
      expect(error.message).toBe(permissionLocal(storePath));
    });

    it('EIO gives read', () => {
      const storePath = join(tempDir, 'locations.json');
      vi.mocked(openSync).mockImplementationOnce(() => {
        throw Object.assign(new Error(`EACCES: i/o error, read '${storePath}'`), { code: 'EIO' });
      });

      const error = caught(() => new LocationStore(storePath).count());

      expect(error.reason).toBe('read');
      expect(error.message).toBe(readLocal(storePath));
    });
  });

  describe('read (real file system)', () => {
    it('a directory at the path (EISDIR)', () => {
      const storePath = join(tempDir, 'locations.json');
      mkdirSync(storePath);

      const error = caught(() => new LocationStore(storePath).count());

      expect(error.reason).toBe('read');
      expect(error.message).toBe(readLocal(storePath));
    });

    it.skipIf(process.platform === 'win32')('a named pipe, which is still a pipe afterwards', () => {
      const storePath = join(tempDir, 'locations.json');
      execFileSync('mkfifo', [storePath]);

      const error = caught(() => new LocationStore(storePath).count());

      expect(error.reason).toBe('read');
      expect(error.message).toBe(readLocal(storePath));
      expect(error.remoteMessage).toBe(READ_REMOTE);
      expect(lstatSync(storePath).isFIFO()).toBe(true);
    });

    it('a store path below an ordinary file (ENOTDIR)', () => {
      const plain = join(tempDir, 'plain');
      writeFileSync(plain, 'x');
      const storePath = join(plain, 'locations.json');

      const error = caught(() => new LocationStore(storePath).count());

      expect(error.reason).toBe('read');
      expect(error.message).toBe(readLocal(storePath));
    });

    it('a symlink to itself (ELOOP)', () => {
      const storePath = join(tempDir, 'locations.json');
      symlinkSync(storePath, storePath);

      const error = caught(() => new LocationStore(storePath).count());

      expect(error.reason).toBe('read');
      expect(error.message).toBe(readLocal(storePath));
    });
  });

  describe('content', () => {
    const cases: Array<[string, string]> = [
      ['bad JSON', 'not json'],
      ['an array', '[]'],
      ['an empty file', '']
    ];
    for (const [label, body] of cases) {
      it(`${label} keeps today's text, local and remote`, () => {
        const storePath = join(tempDir, 'locations.json');
        writeFileSync(storePath, body);

        const error = caught(() => new LocationStore(storePath).getAll());

        expect(error.reason).toBe('content');
        expect(error.message).toBe(contentLocal(storePath));
        expect(error.remoteMessage).toBe(CONTENT_REMOTE);
      });
    }

    it('one byte over the 16 MiB limit: not read, not changed', () => {
      const storePath = join(tempDir, 'locations.json');
      writeFileSync(storePath, '');
      truncateSync(storePath, 16_777_217);

      const error = caught(() => new LocationStore(storePath).getAll());

      expect(error.reason).toBe('content');
      expect(error.message).toBe(contentLocal(storePath));
      expect(error.remoteMessage).toBe(CONTENT_REMOTE);
      expect(statSync(storePath).size).toBe(16_777_217);
    });

    it('valid JSON of exactly 16 MiB is read, and one byte more is refused', () => {
      const storePath = join(tempDir, 'locations.json');
      const json = JSON.stringify({ home: SEATTLE });
      writeFileSync(storePath, json + ' '.repeat(16_777_216 - json.length));

      expect(new LocationStore(storePath).count()).toBe(1);

      writeFileSync(storePath, json + ' '.repeat(16_777_217 - json.length));
      expect(caught(() => new LocationStore(storePath).count()).reason).toBe('content');
    });

    it('a one-argument construction is the content text', () => {
      const error = new LocationStoreUnreadableError('/srv/x/locations.json');
      expect(error.reason).toBe('content');
      expect(error.message).toBe(contentLocal('/srv/x/locations.json'));
      expect(error.remoteMessage).toBe(CONTENT_REMOTE);
    });
  });

  describe('remote text', () => {
    const storePath = join('/srv/weather-data', 'locations.json');
    const rows: Array<['permission' | 'read' | 'content', string]> = [
      ['permission', PERMISSION_REMOTE],
      ['read', READ_REMOTE],
      ['content', CONTENT_REMOTE]
    ];
    for (const [reason, text] of rows) {
      it(`${reason}: exact text, no path, no errno code, no runtime error text`, () => {
        const error = new LocationStoreUnreadableError(storePath, reason);

        expect(error.remoteMessage).toBe(text);
        const remote = runWithCallerAudience(true, () => formatErrorForUser(error));
        expect(remote).toBe(`Error: ${text}`);
        expect(remote).not.toContain(storePath);
        expect(remote).not.toContain('/srv/weather-data');
        expect(remote).not.toContain(tmpdir());
        expect(remote).not.toMatch(/\bE[A-Z]{2,}\b/);
        expect(remote.toLowerCase()).not.toContain('permission denied');
        expect(remote.toLowerCase()).not.toContain('illegal operation');
        expect(runWithCallerAudience(false, () => formatErrorForUser(error))).toBe(`Error: ${error.message}`);
      });
    }

    it('a real permission failure carries no temp path to a remote caller', () => {
      const real = join(tempDir, 'locations.json');
      writeFileSync(real, '{}', { mode: 0o600 });
      lock(real);

      const error = caught(() => new LocationStore(real).count());
      const remote = runWithCallerAudience(true, () => formatErrorForUser(error));

      expect(remote).toBe(`Error: ${PERMISSION_REMOTE}`);
      expect(remote).not.toContain(tempDir);
    });
  });
});
