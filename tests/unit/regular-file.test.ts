/**
 * `readRegularFileSync`: a bounded read that refuses anything but a regular file and never
 * waits for a named pipe's writer. Real files in a temp directory; the `'fs'` spies (the
 * specifier the module imports, G70) pass through unless a row overrides one call.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { execFileSync } from 'child_process';
import {
  chmodSync,
  closeSync,
  constants,
  fstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  type Stats
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { readRegularFileSync, UnusableFileError } from '../../src/utils/regularFile.js';

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return {
    ...actual,
    openSync: vi.fn(actual.openSync),
    fstatSync: vi.fn(actual.fstatSync),
    readSync: vi.fn(actual.readSync),
    closeSync: vi.fn(actual.closeSync)
  };
});

const actualFs = await vi.importActual<typeof import('fs')>('fs');
const NO_PIPES = process.platform === 'win32';
const LIMIT = 1000;

let dir: string;
let file: string;

/** Reset every spy to pass through, and forget the calls that the fixtures made. */
function resetSpies(): void {
  vi.mocked(openSync).mockReset().mockImplementation(actualFs.openSync);
  vi.mocked(fstatSync).mockReset().mockImplementation(actualFs.fstatSync as typeof fstatSync);
  vi.mocked(readSync).mockReset().mockImplementation(actualFs.readSync as typeof readSync);
  vi.mocked(closeSync).mockReset().mockImplementation(actualFs.closeSync);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'regular-file-'));
  file = join(dir, 'file');
  resetSpies();
});

afterEach(() => {
  resetSpies();
  rmSync(dir, { recursive: true, force: true });
});

function caught(path: string, maxBytes = LIMIT): Error {
  try {
    readRegularFileSync(path, maxBytes);
  } catch (error) {
    return error as Error;
  }
  throw new Error('expected a throw');
}

function reasonOf(path: string, maxBytes = LIMIT): string {
  const error = caught(path, maxBytes);
  expect(error).toBeInstanceOf(UnusableFileError);
  return (error as UnusableFileError).reason;
}

function makePipe(path: string): void {
  execFileSync('mkfifo', [path]);
}

describe('a file it can use', () => {
  it('reads a regular file, an empty file and a symlink to a file', () => {
    writeFileSync(file, 'text é');
    writeFileSync(join(dir, 'empty'), '');
    symlinkSync(file, join(dir, 'link'));

    expect(readRegularFileSync(file, LIMIT)).toBe('text é');
    expect(readRegularFileSync(join(dir, 'empty'), LIMIT)).toBe('');
    expect(readRegularFileSync(join(dir, 'link'), LIMIT)).toBe('text é');
  });

  it('keeps a character that is split between two chunks whole', () => {
    // The two bytes of "é" are at 65535 and 65536: one on each side of the 64 KiB boundary.
    const text = `${'a'.repeat(65_535)}é${'b'.repeat(70_000)}`;
    writeFileSync(file, text);

    expect(readRegularFileSync(file, 1_000_000) === text).toBe(true);
    expect(vi.mocked(readSync).mock.calls.length).toBeGreaterThan(2);
  });

  it('goes on after a short read', () => {
    writeFileSync(file, 'abcdef');
    vi.mocked(readSync).mockImplementationOnce(((fd: number, buffer: Buffer) =>
      actualFs.readSync(fd, buffer, 0, 2, null)) as typeof readSync);

    expect(readRegularFileSync(file, LIMIT)).toBe('abcdef');
  });
});

describe('a path that is not a regular file', () => {
  it('refuses a directory', () => {
    mkdirSync(file);
    expect(reasonOf(file)).toBe('not-regular');
  });

  it.skipIf(NO_PIPES)('refuses a named pipe', () => {
    makePipe(file);
    expect(reasonOf(file)).toBe('not-regular');
  });

  it.skipIf(NO_PIPES)('refuses a symlink to a named pipe', () => {
    makePipe(join(dir, 'pipe'));
    symlinkSync(join(dir, 'pipe'), file);
    expect(reasonOf(file)).toBe('not-regular');
  });

  // On the flags and not on a pipe: without O_NONBLOCK a pipe hangs the test, it does not fail it.
  it.skipIf(NO_PIPES)('opens without waiting, and follows symlinks', () => {
    writeFileSync(file, 'x');
    readRegularFileSync(file, LIMIT);

    const flags = vi.mocked(openSync).mock.calls[0][1];
    expect(typeof flags).toBe('number');
    expect((flags as number) & constants.O_NONBLOCK).toBe(constants.O_NONBLOCK);
    expect((flags as number) & constants.O_NOFOLLOW).toBe(0);
  });
});

describe('the size limit', () => {
  it('reads a file of exactly the limit and refuses one byte more', () => {
    writeFileSync(file, 'a'.repeat(1000));
    expect(readRegularFileSync(file, LIMIT)).toBe('a'.repeat(1000));

    writeFileSync(file, 'a'.repeat(1001));
    expect(reasonOf(file)).toBe('too-large');
    // Both calls are from the first file: the second is refused on its size, before a read.
    expect(readSync).toHaveBeenCalledTimes(2);
  });

  it('refuses a file that grows past the limit after the size check', () => {
    writeFileSync(file, 'a'.repeat(1001));
    vi.mocked(fstatSync).mockImplementationOnce(((fd: number) => {
      const stats: Stats = actualFs.fstatSync(fd);
      stats.size = 10;
      return stats;
    }) as typeof fstatSync);
    // A short first read: two reads, each within the limit, pass it together.
    vi.mocked(readSync).mockImplementationOnce(((fd: number, buffer: Buffer) =>
      actualFs.readSync(fd, buffer, 0, 600, null)) as typeof readSync);

    expect(reasonOf(file)).toBe('too-large');
  });
});

describe('system errors', () => {
  it('runs as a user the permission bits bind', () => {
    expect(process.getuid?.()).not.toBe(0);
  });

  it('pass through with their code', () => {
    writeFileSync(join(dir, 'locked'), 'x');
    chmodSync(join(dir, 'locked'), 0o000);
    symlinkSync(join(dir, 'loop'), join(dir, 'loop'));

    for (const [name, code] of [
      ['absent', 'ENOENT'],
      ['locked', 'EACCES'],
      ['loop', 'ELOOP']
    ]) {
      const error = caught(join(dir, name));
      expect(error).not.toBeInstanceOf(UnusableFileError);
      expect((error as NodeJS.ErrnoException).code).toBe(code);
    }
    // Nothing was opened, so there is nothing to close.
    expect(closeSync).not.toHaveBeenCalled();
  });
});

describe('the descriptor', () => {
  const rows: Array<[string, () => void, string | undefined]> = [
    ['after a success', () => writeFileSync(file, 'x'), undefined],
    ['after a not-regular refusal', () => mkdirSync(file), 'Not a regular file'],
    [
      'after a too-large refusal',
      () => writeFileSync(file, 'a'.repeat(1001)),
      'File is larger than the limit of 1000 bytes'
    ],
    [
      'after a failed fstat',
      () => {
        writeFileSync(file, 'x');
        vi.mocked(fstatSync).mockImplementationOnce(() => {
          throw new Error('fstat failed');
        });
      },
      'fstat failed'
    ],
    [
      'after a failed read',
      () => {
        writeFileSync(file, 'x');
        vi.mocked(readSync).mockImplementationOnce(() => {
          throw new Error('read failed');
        });
      },
      'read failed'
    ]
  ];

  it.each(rows)('is closed once %s', (_name, make, message) => {
    make();
    vi.mocked(openSync).mockClear();
    vi.mocked(closeSync).mockClear();

    if (message === undefined) {
      expect(readRegularFileSync(file, LIMIT)).toBe('x');
    } else {
      expect(caught(file).message).toBe(message);
    }

    expect(openSync).toHaveBeenCalledTimes(1);
    const fd: unknown = vi.mocked(openSync).mock.results[0].value;
    expect(vi.mocked(closeSync).mock.calls).toEqual([[fd]]);
  });

  it('a failed close hides neither the text nor the refusal', () => {
    const failClose = (fd: number): void => {
      actualFs.closeSync(fd);
      throw new Error('close failed');
    };
    writeFileSync(file, 'x');
    vi.mocked(closeSync).mockImplementationOnce(failClose);
    expect(readRegularFileSync(file, LIMIT)).toBe('x');

    mkdirSync(join(dir, 'folder'));
    vi.mocked(closeSync).mockImplementationOnce(failClose);
    expect(reasonOf(join(dir, 'folder'))).toBe('not-regular');
  });
});

describe('UnusableFileError', () => {
  it('has a fixed message with no path, and no system error property', () => {
    mkdirSync(file);
    const notRegular = caught(file);
    writeFileSync(join(dir, 'big'), 'a'.repeat(1001));
    const tooLarge = caught(join(dir, 'big'));

    expect(notRegular.message).toBe('Not a regular file');
    expect(tooLarge.message).toBe('File is larger than the limit of 1000 bytes');
    for (const error of [notRegular, tooLarge]) {
      expect(error.name).toBe('UnusableFileError');
      expect(error.message).not.toContain(dir);
      expect(error).not.toHaveProperty('code');
      expect(error).not.toHaveProperty('syscall');
    }
  });
});
