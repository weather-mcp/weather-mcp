/**
 * The candidate writer of `sources:add`: the protected folders, the all-or-nothing write, and the
 * refusal to replace work it did not write. Every test works in its own temp `root` (with its own
 * `src`, `tests`, `scripts` and a `.devdocs` link to another temp folder), removed in `afterEach`.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  constants,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'fs';
import { execFileSync } from 'child_process';
import { createHash } from 'crypto';
import { tmpdir } from 'os';
import { join, sep } from 'path';
import {
  PROTECTED_FOLDERS,
  SCAFFOLD_ENTRY_MAX_BYTES,
  SCAFFOLD_MANIFEST_NAME,
  ScaffoldError,
  checkTarget,
  isPlainEntryName,
  writeCandidate,
} from '../../scripts/sources/scaffold/write.js';
import type { ScaffoldErrorKind, WriteInput } from '../../scripts/sources/scaffold/write.js';
import { CANDIDATE_FILE_NAMES } from '../../scripts/sources/scaffold/generate.js';

// The bare 'fs' specifier, the one write.ts imports. Every spy passes through by default.
vi.mock('fs', async importOriginal => {
  const actual = await importOriginal<typeof import('fs')>();
  return {
    ...actual,
    openSync: vi.fn(actual.openSync),
    writeSync: vi.fn(actual.writeSync),
    fsyncSync: vi.fn(actual.fsyncSync),
    renameSync: vi.fn(actual.renameSync),
    unlinkSync: vi.fn(actual.unlinkSync),
    rmdirSync: vi.fn(actual.rmdirSync),
  };
});

const actualFs = await vi.importActual<typeof import('fs')>('fs');

const ID = 'eccc-swob-copy';

/** Six files, one with non-ASCII text, so bytes and UTF-16 units differ. */
function filesOf(tag: string): Map<string, string> {
  return new Map(CANDIDATE_FILE_NAMES.map(name => [name, `${name} ${tag} caf\u00e9\n`]));
}

const OLD = filesOf('old');
const NEW = filesOf('new');

let base: string;
let root: string;
let elsewhere: string;
let out: string;
let dir: string;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'source-scaffold-write-'));
  root = join(base, 'repo');
  elsewhere = join(base, 'elsewhere');
  mkdirSync(root);
  mkdirSync(elsewhere);
  for (const name of ['src', 'tests', 'scripts']) mkdirSync(join(root, name));
  mkdirSync(join(elsewhere, 'devdocs'));
  symlinkSync(join(elsewhere, 'devdocs'), join(root, '.devdocs'));
  out = join(root, '.claude', 'scratch', 'source-candidates');
  dir = join(out, ID);

  vi.mocked(openSync).mockReset().mockImplementation(actualFs.openSync);
  vi.mocked(writeSync)
    .mockReset()
    .mockImplementation(actualFs.writeSync as typeof writeSync);
  vi.mocked(fsyncSync).mockReset().mockImplementation(actualFs.fsyncSync);
  vi.mocked(renameSync).mockReset().mockImplementation(actualFs.renameSync);
  vi.mocked(unlinkSync).mockReset().mockImplementation(actualFs.unlinkSync);
  vi.mocked(rmdirSync).mockReset().mockImplementation(actualFs.rmdirSync);
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

const input = (over: Partial<WriteInput> = {}): WriteInput => ({ root, out, productId: ID, files: NEW, ...over });

function failure(fn: () => unknown): ScaffoldError {
  try {
    fn();
  } catch (error) {
    if (error instanceof ScaffoldError) return error;
    throw error;
  }
  throw new Error('It did not throw');
}

function expectKind(fn: () => unknown, kind: ScaffoldErrorKind): ScaffoldError {
  const error = failure(fn);
  expect(error.kind).toBe(kind);
  return error;
}

const sha = (text: string): string => createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');

/** Every entry of a folder and its bytes, so any change shows. */
function snapshot(folder: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const name of readdirSync(folder).sort()) {
    const path = join(folder, name);
    const stat = lstatSync(path);
    result[name] = stat.isFile() ? readFileSync(path).toString('base64') : stat.isSymbolicLink() ? 'link' : 'other';
  }
  return result;
}

/** The names in `out`, so a temp or backup folder left behind shows. */
const outNames = (): string[] => readdirSync(out).sort();

const errnoError = (code: string): Error => Object.assign(new Error(`${code}: library text`), { code });

describe('the fs mock', () => {
  it('is live: a write goes through openSync, writeSync, fsyncSync and renameSync', () => {
    writeCandidate(input());
    expect(vi.mocked(openSync)).toHaveBeenCalled();
    expect(vi.mocked(writeSync)).toHaveBeenCalled();
    expect(vi.mocked(fsyncSync)).toHaveBeenCalled();
    expect(vi.mocked(renameSync)).toHaveBeenCalled();
  });
});

describe('a fresh write', () => {
  it('gives exactly the files and the manifest, and leaves other entries in out alone', () => {
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, 'unrelated.txt'), 'keep me');
    const result = writeCandidate(input());
    expect(result).toEqual({ outcome: 'written', candidateDir: dir, leftover: null });
    expect(readdirSync(dir).sort()).toEqual([SCAFFOLD_MANIFEST_NAME, ...CANDIDATE_FILE_NAMES].sort());
    for (const [name, text] of NEW) expect(readFileSync(join(dir, name), 'utf8')).toBe(text);
    expect(outNames()).toEqual([ID, 'unrelated.txt']);
    expect(readFileSync(join(out, 'unrelated.txt'), 'utf8')).toBe('keep me');
  });

  it('writes a manifest of every file and its SHA-256, sorted by name', () => {
    writeCandidate(input());
    const manifest = JSON.parse(readFileSync(join(dir, SCAFFOLD_MANIFEST_NAME), 'utf8')) as unknown;
    expect(manifest).toEqual({
      format: 'weather-source-candidate-manifest',
      version: 1,
      files: [...CANDIDATE_FILE_NAMES].sort().map(name => ({ name, sha256: sha(NEW.get(name) ?? '') })),
    });
  });

  it('writes into an empty candidate folder', () => {
    mkdirSync(dir, { recursive: true });
    expect(writeCandidate(input()).outcome).toBe('written');
    expect(readdirSync(dir)).toHaveLength(7);
  });

  it('a second run is unchanged, with the same bytes and modification times, and opens nothing for writing', () => {
    writeCandidate(input());
    const before = snapshot(dir);
    const times = readdirSync(dir).map(name => statSync(join(dir, name)).mtimeMs);
    const dirTime = statSync(dir).mtimeMs;
    vi.mocked(openSync).mockClear();
    vi.mocked(renameSync).mockClear();
    expect(writeCandidate(input()).outcome).toBe('unchanged');
    expect(snapshot(dir)).toEqual(before);
    expect(readdirSync(dir).map(name => statSync(join(dir, name)).mtimeMs)).toEqual(times);
    expect(statSync(dir).mtimeMs).toBe(dirTime);
    expect(vi.mocked(openSync).mock.calls.some(call => call[1] === 'wx')).toBe(false);
    expect(vi.mocked(renameSync)).not.toHaveBeenCalled();
    expect(outNames()).toEqual([ID]);
  });

  it('a short write is finished by more writes', () => {
    vi.mocked(writeSync).mockImplementationOnce(((fd: number, buffer: Buffer, offset: number, length: number) =>
      actualFs.writeSync(fd, buffer, offset, Math.floor(length / 2))) as unknown as typeof writeSync);
    writeCandidate(input());
    expect(vi.mocked(writeSync).mock.calls.length).toBeGreaterThan(CANDIDATE_FILE_NAMES.length + 1);
    for (const [name, text] of NEW) expect(readFileSync(join(dir, name), 'utf8')).toBe(text);
    expect(outNames()).toEqual([ID]);
  });

  it('refuses a file larger than 1 MiB in bytes, also when its UTF-16 length is under it (G81)', () => {
    expect(SCAFFOLD_ENTRY_MAX_BYTES).toBe(1048576);
    const big = '\u00e9'.repeat(1048576 / 2 + 1);
    expect(big.length).toBeLessThan(1048576);
    expect(Buffer.byteLength(big, 'utf8')).toBeGreaterThan(1048576);
    const files = new Map(NEW);
    files.set('evidence.md', big);
    expectKind(() => writeCandidate(input({ files })), 'too-large');
    expect(existsSync(out)).toBe(false);
  });
});

describe('a refused target makes nothing', () => {
  function expectRefused(over: Partial<WriteInput>, kind: ScaffoldErrorKind = 'protected'): void {
    const before = snapshot(root);
    expectKind(() => checkTarget(input(over)), kind);
    expectKind(() => writeCandidate(input(over)), kind);
    expect(snapshot(root)).toEqual(before);
    expect(vi.mocked(openSync).mock.calls.some(call => call[1] === 'wx')).toBe(false);
  }

  it('lists the five protected folders', () => {
    expect([...PROTECTED_FOLDERS]).toEqual(['src', 'tests', 'scripts', '.devdocs', 'dist']);
  });

  it.each(['src', 'tests', 'scripts', '.devdocs', 'dist'])('out as %s, and a folder below it', name => {
    if (name === 'dist') mkdirSync(join(root, 'dist'));
    expectRefused({ out: join(root, name) });
    expectRefused({ out: join(root, name, 'below', 'deeper') });
    expect(existsSync(join(root, name, 'below'))).toBe(false);
  });

  it('out as dist when dist does not exist yet', () => {
    expectRefused({ out: join(root, 'dist') });
    expect(existsSync(join(root, 'dist'))).toBe(false);
  });

  it('out as a link to src, and a folder below that link', () => {
    const link = join(elsewhere, 'to-src');
    symlinkSync(join(root, 'src'), link);
    expectRefused({ out: link });
    expectRefused({ out: join(link, 'below') });
    expect(readdirSync(join(root, 'src'))).toEqual([]);
  });

  it('out as a link into dist', () => {
    mkdirSync(join(root, 'dist', 'server'), { recursive: true });
    const link = join(elsewhere, 'to-dist');
    symlinkSync(join(root, 'dist', 'server'), link);
    expectRefused({ out: link });
    expect(readdirSync(join(root, 'dist', 'server'))).toEqual([]);
  });

  it('out as the real target of .devdocs', () => {
    expectRefused({ out: join(elsewhere, 'devdocs') });
    expect(readdirSync(join(elsewhere, 'devdocs'))).toEqual([]);
  });

  it('out through a dangling link', () => {
    const link = join(elsewhere, 'dangling');
    symlinkSync(join(elsewhere, 'absent'), link);
    expectRefused({ out: link }, 'dangling-link');
    expectRefused({ out: join(link, 'below') }, 'dangling-link');
    expect(existsSync(join(elsewhere, 'absent'))).toBe(false);
  });

  it('out through a link whose text is <link>/.., which the kernel resolves into src', () => {
    mkdirSync(join(root, 'src', 'services'));
    const alias = join(elsewhere, 'alias');
    mkdirSync(alias);
    symlinkSync(join(root, 'src', 'services'), join(alias, 'child'));
    const indirect = join(elsewhere, 'indirect');
    // Not join(): it would drop the `..` before the link is made.
    symlinkSync(`${join(alias, 'child')}${sep}..`, indirect);
    expectRefused({ out: indirect });
    expectRefused({ out: join(indirect, 'below') });
    expect(readdirSync(join(root, 'src'))).toEqual(['services']);
    expect(readdirSync(join(root, 'src', 'services'))).toEqual([]);
    expect(readdirSync(alias)).toEqual(['child']);
  });

  it('out as <link>/.. typed by the caller, where the link points into src (QA E16c)', () => {
    mkdirSync(join(root, 'src', 'sources'));
    const lnk = join(elsewhere, 'lnk');
    mkdirSync(lnk);
    symlinkSync(join(root, 'src', 'sources'), join(lnk, 'link2'));
    // As typed: the kernel reads link2 first, so this is src, not lnk.
    const typed = `${join(lnk, 'link2')}${sep}..`;
    expectRefused({ out: typed });
    expectRefused({ out: `${typed}${sep}below` });
    expect(readdirSync(join(root, 'src'))).toEqual(['sources']);
    expect(readdirSync(join(root, 'src', 'sources'))).toEqual([]);
    expect(readdirSync(lnk)).toEqual(['link2']);
  });

  it('a . or .. part after the last folder that exists', () => {
    const before = snapshot(elsewhere);
    for (const typed of [
      `${elsewhere}${sep}missing${sep}..${sep}x`,
      `${elsewhere}${sep}missing${sep}.${sep}x`,
      `${elsewhere}${sep}missing${sep}..`,
    ]) {
      expectKind(() => checkTarget(input({ out: typed })), 'bad-path');
      expectKind(() => writeCandidate(input({ out: typed })), 'bad-path');
    }
    expect(snapshot(elsewhere)).toEqual(before);
    expect(vi.mocked(openSync).mock.calls.some(call => call[1] === 'wx')).toBe(false);
  });

  it.each(['src', 'tests', 'scripts', 'dist'])('out as the root with the product ID %s', id => {
    expectRefused({ out: root, productId: id });
  });

  it('a candidate folder that is a link to src', () => {
    mkdirSync(out, { recursive: true });
    symlinkSync(join(root, 'src'), dir);
    expectRefused({});
  });

  it.each(['../x', 'a/b', '%2e%2e', '..', '.', '', 'Src', 'a\\b', 'x'.repeat(65)])(
    'a traversal or malformed ID %j passed straight to the writer',
    id => {
      expectRefused({ productId: id }, 'bad-id');
      expect(existsSync(out)).toBe(false);
    }
  );

  it('allows src-notes, a name that starts like a protected folder', () => {
    const notes = join(root, 'src-notes');
    expect(checkTarget(input({ out: notes }))).toBe(join(notes, ID));
    expect(writeCandidate(input({ out: notes })).outcome).toBe('written');
  });

  it('allows a folder named dist outside the checkout', () => {
    const other = join(elsewhere, 'dist');
    expect(writeCandidate(input({ out: other })).outcome).toBe('written');
    expect(writeCandidate(input({ out: join(elsewhere, 'parent'), productId: 'dist' })).outcome).toBe('written');
  });

  it('checkTarget writes nothing, also for an allowed target', () => {
    expect(checkTarget(input())).toBe(dir);
    expect(existsSync(out)).toBe(false);
  });
});

describe('the folder checked, returned and written is the one the kernel resolves (QA Observation 1)', () => {
  it('out through a link whose text ends in .., beside the root: the set lands where checkTarget says', () => {
    // nested -> alias/.., alias -> <root>/src: the kernel reads nested as <root>.
    const scratch = join(elsewhere, 'scratch');
    mkdirSync(scratch);
    symlinkSync(join(root, 'src'), join(scratch, 'alias'));
    symlinkSync(`alias${sep}..`, join(scratch, 'nested'));
    const typed = join(scratch, 'nested');
    const landing = join(realpathSync.native(root), ID);

    const target = checkTarget(input({ out: typed }));
    expect(target).toBe(landing);
    const result = writeCandidate(input({ out: typed }));
    expect(result.outcome).toBe('written');
    expect(result.candidateDir).toBe(landing);
    for (const [name, text] of NEW) expect(readFileSync(join(landing, name), 'utf8')).toBe(text);
    // Nothing else: the scratch folder holds its two links, src is empty.
    expect(readdirSync(scratch).sort()).toEqual(['alias', 'nested']);
    expect(readdirSync(join(root, 'src'))).toEqual([]);
  });

  it('a relative out is joined to the working folder as text, then resolved by the kernel', () => {
    const lnk = join(elsewhere, 'lnk');
    const deep = join(elsewhere, 'far', 'deep');
    mkdirSync(lnk);
    mkdirSync(deep, { recursive: true });
    symlinkSync(deep, join(lnk, 'link2'));
    const spy = vi.spyOn(process, 'cwd').mockReturnValue(lnk);
    try {
      const landing = join(realpathSync.native(join(elsewhere, 'far')), 'cands', ID);
      expect(checkTarget(input({ out: `link2${sep}..${sep}cands` }))).toBe(landing);
      expect(writeCandidate(input({ out: `link2${sep}..${sep}cands` })).candidateDir).toBe(landing);
      expect(readdirSync(landing).sort()).toEqual([...CANDIDATE_FILE_NAMES, SCAFFOLD_MANIFEST_NAME].sort());
      expect(readdirSync(lnk)).toEqual(['link2']);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('a failure during a fresh write leaves no candidate and no temp folder', () => {
  function expectNothing(): void {
    expectKind(() => writeCandidate(input()), 'write-failed');
    expect(existsSync(dir)).toBe(false);
    expect(outNames()).toEqual([]);
  }

  it('at the third file', () => {
    vi.mocked(openSync).mockImplementation(((path: string, flags: unknown, mode?: number) => {
      if (flags === 'wx' && String(path).endsWith(CANDIDATE_FILE_NAMES[2])) throw errnoError('ENOSPC');
      return actualFs.openSync(path, flags as number, mode);
    }) as typeof openSync);
    expectNothing();
  });

  it('in a write of 0 bytes', () => {
    vi.mocked(writeSync).mockImplementationOnce(() => 0);
    expectNothing();
  });

  it('at the fsync', () => {
    vi.mocked(fsyncSync).mockImplementationOnce(() => {
      throw errnoError('EIO');
    });
    expectNothing();
  });

  it('at the manifest', () => {
    vi.mocked(openSync).mockImplementation(((path: string, flags: unknown, mode?: number) => {
      if (flags === 'wx' && String(path).endsWith(SCAFFOLD_MANIFEST_NAME)) throw errnoError('ENOSPC');
      return actualFs.openSync(path, flags as number, mode);
    }) as typeof openSync);
    expectNothing();
  });

  it('at the rename', () => {
    vi.mocked(renameSync).mockImplementationOnce(() => {
      throw errnoError('EXDEV');
    });
    expectNothing();
  });

  it('and no library text reaches the message', () => {
    vi.mocked(renameSync).mockImplementationOnce(() => {
      throw errnoError('EXDEV');
    });
    const error = expectKind(() => writeCandidate(input()), 'write-failed');
    expect(error.message).not.toContain('library text');
    expect(error.message).toContain(dir);
  });
});

describe('a replacement', () => {
  beforeEach(() => {
    writeCandidate(input({ files: OLD }));
  });

  it('replaces an untouched set, and a file the new set does not have is gone', () => {
    const files = new Map(NEW);
    files.delete('probe.md');
    expect(writeCandidate(input({ files }))).toEqual({ outcome: 'replaced', candidateDir: dir, leftover: null });
    expect(readdirSync(dir).sort()).toEqual([SCAFFOLD_MANIFEST_NAME, ...files.keys()].sort());
    for (const [name, text] of files) expect(readFileSync(join(dir, name), 'utf8')).toBe(text);
    expect(outNames()).toEqual([ID]);
  });

  it('with a listed file missing is replaced, whole, with no temp or backup folder left', () => {
    rmSync(join(dir, 'evidence.md'));
    expect(writeCandidate(input({ files: OLD }))).toEqual({ outcome: 'replaced', candidateDir: dir, leftover: null });
    expect(readdirSync(dir)).toHaveLength(7);
    for (const [name, text] of OLD) expect(readFileSync(join(dir, name), 'utf8')).toBe(text);
    expect(outNames()).toEqual([ID]);
    expect(writeCandidate(input({ files: OLD })).outcome).toBe('unchanged');
  });

  describe('that fails leaves the old set whole and no temp folder', () => {
    function expectOldSet(): void {
      const before = snapshot(dir);
      expectKind(() => writeCandidate(input()), 'write-failed');
      expect(snapshot(dir)).toEqual(before);
      expect(outNames()).toEqual([ID]);
    }

    it('at the third file', () => {
      vi.mocked(openSync).mockImplementation(((path: string, flags: unknown, mode?: number) => {
        if (flags === 'wx' && String(path).endsWith(CANDIDATE_FILE_NAMES[2])) throw errnoError('ENOSPC');
        return actualFs.openSync(path, flags as number, mode);
      }) as typeof openSync);
      expectOldSet();
    });

    it('in a write of 0 bytes', () => {
      vi.mocked(writeSync).mockImplementationOnce(() => 0);
      expectOldSet();
    });

    it('at the manifest', () => {
      vi.mocked(openSync).mockImplementation(((path: string, flags: unknown, mode?: number) => {
        if (flags === 'wx' && String(path).endsWith(SCAFFOLD_MANIFEST_NAME)) throw errnoError('ENOSPC');
        return actualFs.openSync(path, flags as number, mode);
      }) as typeof openSync);
      expectOldSet();
    });

    it('at the first rename, which moves the old set aside', () => {
      vi.mocked(renameSync).mockImplementationOnce(() => {
        throw errnoError('EXDEV');
      });
      expectOldSet();
    });

    it('at the second rename, which moves the old set back', () => {
      vi.mocked(renameSync).mockClear();
      vi.mocked(renameSync)
        .mockImplementationOnce(actualFs.renameSync)
        .mockImplementationOnce(() => {
          throw errnoError('EXDEV');
        });
      expectOldSet();
      expect(vi.mocked(renameSync)).toHaveBeenCalledTimes(3);
    });
  });

  it('that cannot remove the old copy keeps the new set and names the leftover', () => {
    vi.mocked(rmdirSync).mockImplementation(((path: string) => {
      if (String(path).includes(`.${ID}-old-`)) throw errnoError('EBUSY');
      return actualFs.rmdirSync(path);
    }) as typeof rmdirSync);
    const result = writeCandidate(input());
    expect(result.outcome).toBe('replaced');
    expect(result.leftover).not.toBeNull();
    expect(result.leftover).toContain(`.${ID}-old-`);
    expect(existsSync(result.leftover ?? '')).toBe(true);
    for (const [name, text] of NEW) expect(readFileSync(join(dir, name), 'utf8')).toBe(text);
  });

  describe('checks the old set again after it is moved aside', () => {
    const live = (): string => join(dir, 'evidence.md');
    const NOTE = 'my new review notes\n';

    /** The first fsync of the staged set runs `act`, as an editor saving at that moment would. */
    function atFirstFsync(act: () => void): void {
      let n = 0;
      vi.mocked(fsyncSync).mockImplementation(fd => {
        actualFs.fsyncSync(fd);
        n += 1;
        if (n === 1) act();
      });
    }

    it('an edit saved while the new set is staged is kept, and the run is refused naming the live file', () => {
      atFirstFsync(() => actualFs.appendFileSync(live(), NOTE));
      const error = expectKind(() => writeCandidate(input()), 'manual-work');
      expect(error.message).toContain(`${live()} was changed`);
      expect(error.message).not.toContain('-old-');
      expect(readFileSync(live(), 'utf8')).toBe(`${OLD.get('evidence.md') ?? ''}${NOTE}`);
      for (const [name, text] of OLD) if (name !== 'evidence.md') expect(readFileSync(join(dir, name), 'utf8')).toBe(text);
      expect(outNames()).toEqual([ID]);
    });

    it('a file removed while the new set is staged refuses the run and is not written', () => {
      atFirstFsync(() => actualFs.unlinkSync(live()));
      const error = expectKind(() => writeCandidate(input()), 'manual-work');
      expect(error.message).toContain(`The candidate folder ${dir} changed`);
      expect(existsSync(live())).toBe(false);
      expect(readFileSync(join(dir, 'probe.md'), 'utf8')).toBe(OLD.get('probe.md'));
      expect(outNames()).toEqual([ID]);
    });

    it('an edit, when the old set cannot be moved back, is kept whole where it was moved and named', () => {
      atFirstFsync(() => actualFs.appendFileSync(live(), NOTE));
      vi.mocked(renameSync).mockClear();
      vi.mocked(renameSync)
        .mockImplementationOnce(actualFs.renameSync)
        .mockImplementationOnce(() => {
          throw errnoError('EXDEV');
        });
      const error = expectKind(() => writeCandidate(input()), 'manual-work');
      const aside = outNames().filter(name => name.startsWith(`.${ID}-old-`));
      expect(aside).toHaveLength(1);
      expect(error.message).toContain(join(out, aside[0] ?? ''));
      expect(readFileSync(join(out, aside[0] ?? '', 'evidence.md'), 'utf8')).toBe(`${OLD.get('evidence.md') ?? ''}${NOTE}`);
      expect(outNames()).toEqual([aside[0]]);
    });
  });

  it('removes the old copy entry by entry, never recursively', () => {
    writeCandidate(input());
    const removed = vi.mocked(unlinkSync).mock.calls.map(call => String(call[0]));
    expect(removed.filter(path => path.includes(`.${ID}-old-`))).toHaveLength(7);
    expect(removed.at(-1)).toContain(SCAFFOLD_MANIFEST_NAME);
  });
});

describe('a temp folder that cannot be removed after a failed write is named', () => {
  /** The third fsync fails, and then the first staged file cannot be removed. */
  function failStagingAndCleanup(): void {
    let n = 0;
    vi.mocked(fsyncSync).mockImplementation(fd => {
      n += 1;
      if (n === 3) throw errnoError('EIO');
      actualFs.fsyncSync(fd);
    });
    vi.mocked(unlinkSync).mockImplementation(path => {
      const text = String(path);
      if (text.includes(`${sep}.${ID}-`) && text.endsWith(`${sep}coverage-cases.md`)) throw errnoError('EBUSY');
      actualFs.unlinkSync(path);
    });
  }

  const leftovers = (): string[] => outNames().filter(name => name.startsWith(`.${ID}-`));

  it('on a fresh write', () => {
    failStagingAndCleanup();
    const error = expectKind(() => writeCandidate(input()), 'write-failed');
    expect(leftovers()).toHaveLength(1);
    expect(error.message).toContain(`still at ${join(out, leftovers()[0] ?? '')}`);
    expect(error.message).not.toContain('Nothing was left behind');
    expect(existsSync(dir)).toBe(false);
  });

  it('on a replacement, and the old set is unchanged', () => {
    writeCandidate(input({ files: OLD }));
    const before = snapshot(dir);
    failStagingAndCleanup();
    const error = expectKind(() => writeCandidate(input()), 'write-failed');
    expect(leftovers()).toHaveLength(1);
    expect(error.message).toContain('The old set is unchanged.');
    expect(error.message).toContain(`still at ${join(out, leftovers()[0] ?? '')}`);
    expect(snapshot(dir)).toEqual(before);
  });
});

describe('a folder with no manifest is refused and what it holds is named', () => {
  it('a folder that holds only a note', () => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'field-notes.md'), 'mine\n');
    const error = expectKind(() => writeCandidate(input()), 'no-manifest');
    expect(error.message).toContain(dir);
    expect(error.message).toContain('"field-notes.md"');
    expect(readdirSync(dir)).toEqual(['field-notes.md']);
    expect(readFileSync(join(dir, 'field-notes.md'), 'utf8')).toBe('mine\n');
    expect(outNames()).toEqual([ID]);
  });

  it('names every entry, sorted, with a control character, a quote and a backslash escaped', () => {
    const bs = String.fromCharCode(92);
    const esc = String.fromCharCode(0x1b);
    const odd = `a${esc}[31m${String.fromCharCode(0x202e)}b"${bs}`;
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'z.md'), 'z');
    writeFileSync(join(dir, odd), 'x');
    const error = expectKind(() => writeCandidate(input()), 'no-manifest');
    const quoted = `"a${bs}u001b[31m${bs}u202eb${bs}"${bs}${bs}"`;
    expect(error.message).toContain(`It holds ${quoted}, "z.md".`);
    expect(error.message).not.toContain(esc);
    expect(error.message).not.toContain(String.fromCharCode(0x202e));
  });
});

describe('work this command did not write refuses the run and is named', () => {
  beforeEach(() => {
    writeCandidate(input({ files: OLD }));
  });

  function expectManual(...named: string[]): ScaffoldError {
    const before = snapshot(dir);
    const error = expectKind(() => writeCandidate(input()), 'manual-work');
    for (const name of named) expect(error.message).toContain(join(dir, name));
    expect(snapshot(dir)).toEqual(before);
    expect(outNames()).toEqual([ID]);
    return error;
  }

  it('a hand-edited file', () => {
    writeFileSync(join(dir, 'evidence.md'), 'my notes\n');
    expect(expectManual('evidence.md').message).toContain('was changed');
  });

  it('a hand-edited file, also when the input is unchanged', () => {
    writeFileSync(join(dir, 'evidence.md'), 'my notes\n');
    expectKind(() => writeCandidate(input({ files: OLD })), 'manual-work');
    expect(readFileSync(join(dir, 'evidence.md'), 'utf8')).toBe('my notes\n');
  });

  it('two hand-edited files are both named', () => {
    writeFileSync(join(dir, 'evidence.md'), 'my notes\n');
    writeFileSync(join(dir, 'probe.md'), 'my probe\n');
    expectManual('evidence.md', 'probe.md');
  });

  it('an unknown file', () => {
    writeFileSync(join(dir, 'notes.md'), 'mine\n');
    expect(expectManual('notes.md').message).toContain('not listed');
  });

  it('a file replaced by a link', () => {
    writeFileSync(join(elsewhere, 'target.md'), OLD.get('probe.md') ?? '');
    rmSync(join(dir, 'probe.md'));
    symlinkSync(join(elsewhere, 'target.md'), join(dir, 'probe.md'));
    expectManual('probe.md');
  });

  it('a FIFO', () => {
    rmSync(join(dir, 'probe.md'));
    execFileSync('mkfifo', [join(dir, 'probe.md')]);
    expectManual('probe.md');
  });

  it('a sub-folder', () => {
    mkdirSync(join(dir, 'drafts'));
    expectManual('drafts');
  });

  it('a missing manifest', () => {
    rmSync(join(dir, SCAFFOLD_MANIFEST_NAME));
    const before = snapshot(dir);
    expect(expectKind(() => writeCandidate(input()), 'no-manifest').message).toContain(dir);
    expect(snapshot(dir)).toEqual(before);
  });

  it.each([
    ['not JSON', '{"format":'],
    ['empty', ''],
    ['a list', '[]'],
    ['of another format', JSON.stringify({ format: 'other', version: 1, files: [] })],
    ['of version 2', JSON.stringify({ format: 'weather-source-candidate-manifest', version: 2, files: [] })],
    ['with a bad hash', JSON.stringify({ format: 'weather-source-candidate-manifest', version: 1, files: [{ name: 'probe.md', sha256: 'x' }] })],
  ])('a damaged manifest: %s', (_name, text) => {
    writeFileSync(join(dir, SCAFFOLD_MANIFEST_NAME), text);
    const before = snapshot(dir);
    expect(expectKind(() => writeCandidate(input()), 'damaged-manifest').message).toContain(SCAFFOLD_MANIFEST_NAME);
    expect(snapshot(dir)).toEqual(before);
  });

  it('a manifest with a field added by hand, though every file still matches', () => {
    const path = join(dir, SCAFFOLD_MANIFEST_NAME);
    writeFileSync(path, readFileSync(path, 'utf8').replace('{\n', '{\n  "reviewNotes": "mine",\n'));
    expect(JSON.parse(readFileSync(path, 'utf8'))).toHaveProperty('reviewNotes', 'mine');
    const before = snapshot(dir);
    const error = expectKind(() => writeCandidate(input()), 'damaged-manifest');
    expect(error.message).toContain(path);
    expect(snapshot(dir)).toEqual(before);
    expect(outNames()).toEqual([ID]);
  });

  it('a manifest with its rows reordered by hand', () => {
    const path = join(dir, SCAFFOLD_MANIFEST_NAME);
    const manifest = JSON.parse(readFileSync(path, 'utf8')) as { files: unknown[] };
    manifest.files.reverse();
    writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`);
    const before = snapshot(dir);
    expectKind(() => writeCandidate(input()), 'damaged-manifest');
    expect(snapshot(dir)).toEqual(before);
  });

  it('a manifest that is a link', () => {
    const real = join(elsewhere, 'manifest');
    writeFileSync(real, readFileSync(join(dir, SCAFFOLD_MANIFEST_NAME)));
    rmSync(join(dir, SCAFFOLD_MANIFEST_NAME));
    symlinkSync(real, join(dir, SCAFFOLD_MANIFEST_NAME));
    expectKind(() => writeCandidate(input()), 'damaged-manifest');
    expect(lstatSync(join(dir, SCAFFOLD_MANIFEST_NAME)).isSymbolicLink()).toBe(true);
  });

  it('reads the manifest and each entry with O_NOFOLLOW and O_NONBLOCK (G235)', () => {
    vi.mocked(openSync).mockClear();
    writeCandidate(input({ files: OLD }));
    const reads = vi.mocked(openSync).mock.calls.filter(call => typeof call[1] === 'number');
    expect(reads.length).toBe(7);
    for (const call of reads) {
      const flags = call[1] as number;
      expect(flags & constants.O_NONBLOCK).toBe(constants.O_NONBLOCK);
      expect(flags & constants.O_NOFOLLOW).toBe(constants.O_NOFOLLOW);
    }
  });

  it('a candidate path that is a file, or a link to a folder', () => {
    rmSync(dir, { recursive: true });
    writeFileSync(dir, 'a file');
    expectKind(() => writeCandidate(input()), 'not-a-folder');
    expect(readFileSync(dir, 'utf8')).toBe('a file');
    rmSync(dir);
    mkdirSync(join(elsewhere, 'set'));
    symlinkSync(join(elsewhere, 'set'), dir);
    expectKind(() => writeCandidate(input()), 'not-a-folder');
    expect(lstatSync(dir).isSymbolicLink()).toBe(true);
  });
});

describe('stored names are checked before any path is joined', () => {
  function manifestWith(extra: { name: string; sha256: string }): void {
    const path = join(dir, SCAFFOLD_MANIFEST_NAME);
    const manifest = JSON.parse(readFileSync(path, 'utf8')) as { files: { name: string; sha256: string }[] };
    manifest.files.push(extra);
    writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`);
  }

  beforeEach(() => {
    writeCandidate(input({ files: OLD }));
  });

  it('a manifest that lists ../victim.txt is refused, and that file is unchanged', () => {
    const victim = join(out, 'victim.txt');
    writeFileSync(victim, 'victim');
    manifestWith({ name: '../victim.txt', sha256: sha('victim') });
    const before = snapshot(dir);
    expectKind(() => writeCandidate(input()), 'damaged-manifest');
    expect(readFileSync(victim, 'utf8')).toBe('victim');
    expect(snapshot(dir)).toEqual(before);
    expect(outNames()).toEqual([ID, 'victim.txt']);
  });

  it.each([
    ['a repeated name', 'probe.md'],
    ['the manifest name', SCAFFOLD_MANIFEST_NAME],
    ['an absolute path', '/etc/passwd'],
    ['a backslash', 'a\\b'],
    ['a dot', '.'],
    ['two dots', '..'],
    ['an empty name', ''],
  ])('a manifest that lists %s is refused', (_label, name) => {
    manifestWith({ name, sha256: sha('x') });
    const before = snapshot(dir);
    expectKind(() => writeCandidate(input()), 'damaged-manifest');
    expect(snapshot(dir)).toEqual(before);
    expect(outNames()).toEqual([ID]);
  });
});

describe('the generator names pass the same check', () => {
  it('every candidate file name is a plain entry name', () => {
    for (const name of CANDIDATE_FILE_NAMES) expect(isPlainEntryName(name)).toBe(true);
  });

  it.each(['../x', 'a/b', 'a\\b', '.', '..', '', SCAFFOLD_MANIFEST_NAME, 'a\0b'])(
    'a file named %j is refused before anything is made',
    name => {
      const files = new Map(NEW);
      files.set(name, 'x');
      expectKind(() => writeCandidate(input({ files })), 'bad-name');
      expect(existsSync(out)).toBe(false);
    }
  );

  it('an empty set is refused', () => {
    expectKind(() => writeCandidate(input({ files: new Map() })), 'bad-name');
    expect(existsSync(out)).toBe(false);
  });
});
