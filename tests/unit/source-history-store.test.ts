/**
 * The history file: bounded reads, the lock, and the atomic write. Every test works in its own `mkdtempSync`
 * folder, removed in `afterEach`.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  constants,
  existsSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  writeSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  StoreError,
  inspectStore,
  readReportFile,
  readStore,
  withStoreLock,
  writeStore,
} from '../../scripts/sources/history/store.js';
import type { StoreErrorKind } from '../../scripts/sources/history/store.js';
import { emptyState } from '../../scripts/sources/history/schema.js';
import type { HistoryRun, HistoryState, ProductAliases } from '../../scripts/sources/history/schema.js';

// The bare 'fs' specifier, the one store.ts imports. Every spy passes through by default.
vi.mock('fs', async importOriginal => {
  const actual = await importOriginal<typeof import('fs')>();
  return {
    ...actual,
    openSync: vi.fn(actual.openSync),
    fstatSync: vi.fn(actual.fstatSync),
    renameSync: vi.fn(actual.renameSync),
    fsyncSync: vi.fn(actual.fsyncSync),
    writeSync: vi.fn(actual.writeSync),
  };
});

const actualFs = await vi.importActual<typeof import('fs')>('fs');

const T0 = '2026-12-14T06:00:00.000Z';
const T1 = '2026-12-14T12:00:00.000Z';
const NO_ALIASES: ProductAliases = new Map();
const SENTINEL = 'https://example.invalid/Springfield';

const RUN: HistoryRun = {
  id: 'run-1',
  runner: 'laptop',
  revision: null,
  startedAt: T1,
  elapsedMs: 15000,
  diagnosis: null,
};

const STATE: HistoryState = {
  ...emptyState(T0),
  series: [
    {
      product: 'pegelonline',
      scope: 'point',
      probeVersion: 2,
      startedAt: T0,
      lastRunAt: T1,
      lastEvidenceAt: T1,
      lastHealthyAt: null,
      problem: { since: T0, count: 2, class: 'unreachable', classSince: T0, classCount: 2 },
      incident: null,
      lastEnded: null,
      results: [
        { at: T0, reason: 'server-error', held: false, probe: 'pegelonline-gauge', elapsedMs: 10 },
        { at: T1, reason: 'server-error', held: false, probe: 'pegelonline-gauge', elapsedMs: 20 },
      ],
    },
  ],
  runs: [RUN],
};

const textOf = (state: unknown): string => `${JSON.stringify(state, null, 2)}\n`;

let dir: string;
let store: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'source-history-store-'));
  store = join(dir, 'history.json');
  vi.mocked(openSync).mockReset().mockImplementation(actualFs.openSync);
  vi.mocked(fstatSync)
    .mockReset()
    .mockImplementation(actualFs.fstatSync as typeof fstatSync);
  vi.mocked(renameSync).mockReset().mockImplementation(actualFs.renameSync);
  vi.mocked(fsyncSync).mockReset().mockImplementation(actualFs.fsyncSync);
  vi.mocked(writeSync)
    .mockReset()
    .mockImplementation(actualFs.writeSync as typeof writeSync);
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** The error that `fn` throws, which must be a StoreError. */
function failure(fn: () => unknown): StoreError {
  try {
    fn();
  } catch (error) {
    if (error instanceof StoreError) return error;
    throw error;
  }
  throw new Error('It did not throw');
}

function expectKind(fn: () => unknown, kind: StoreErrorKind, path: string): StoreError {
  const error = failure(fn);
  expect(error.kind).toBe(kind);
  expect(error.message).toContain(path);
  return error;
}

/** Every name in the folder, so a temp or lock file left behind shows. */
const names = (): string[] => readdirSync(dir).sort();

const errnoError = (code: string): Error =>
  Object.assign(new Error(`${code}: library text, open '/opt/app/x'`), { code });

describe('the fs mock', () => {
  it('is live: a write goes through writeSync, fsyncSync and renameSync', () => {
    writeStore(store, STATE, NO_ALIASES);
    expect(vi.mocked(writeSync)).toHaveBeenCalled();
    expect(vi.mocked(fsyncSync)).toHaveBeenCalled();
    expect(vi.mocked(renameSync)).toHaveBeenCalled();
  });
});

describe('a round trip', () => {
  it('writes the state with a 2-space indent and a last line feed, and reads it back', () => {
    writeStore(store, STATE, NO_ALIASES);
    expect(readFileSync(store, 'utf8')).toBe(textOf(STATE));
    expect(readStore(store, NO_ALIASES)).toEqual(STATE);
    expect(names()).toEqual(['history.json']);
  });

  it('reads a former product ID as the current one, and writes it back', () => {
    const aliases: ProductAliases = new Map([['old-pegel', 'pegelonline']]);
    writeFileSync(store, textOf(STATE).replaceAll('"pegelonline"', '"old-pegel"'));
    const state = readStore(store, aliases);
    expect(state.series[0]?.product).toBe('pegelonline');
    expect(() => readStore(store, NO_ALIASES)).toThrow(StoreError);
    writeStore(store, state, aliases);
    expect(readFileSync(store, 'utf8')).toBe(textOf(STATE));
  });

  it('create writes an absent file, and refuses a regular file that is there', () => {
    writeStore(store, STATE, NO_ALIASES, 'create');
    expect(readFileSync(store, 'utf8')).toBe(textOf(STATE));
    const before = readFileSync(store);
    expectKind(() => writeStore(store, emptyState(T1), NO_ALIASES, 'create'), 'exists', store);
    expect(readFileSync(store)).toEqual(before);
    expect(names()).toEqual(['history.json']);
  });
});

describe('the write', () => {
  beforeEach(() => {
    writeFileSync(store, textOf(STATE));
  });

  const NEW = emptyState(T1);

  function expectUnchanged(kind: StoreErrorKind): void {
    const before = readFileSync(store);
    const error = expectKind(() => withStoreLock(store, () => writeStore(store, NEW, NO_ALIASES)), kind, store);
    expect(error.message).not.toContain('library text');
    expect(readFileSync(store)).toEqual(before);
    expect(names()).toEqual(['history.json']);
  }

  it('a short write is finished by more writes', () => {
    vi.mocked(writeSync).mockImplementationOnce(((fd: number, buffer: Buffer, offset: number, length: number) =>
      actualFs.writeSync(fd, buffer, offset, Math.floor(length / 2))) as unknown as typeof writeSync);
    writeStore(store, NEW, NO_ALIASES);
    expect(vi.mocked(writeSync).mock.calls.length).toBeGreaterThan(1);
    expect(readFileSync(store, 'utf8')).toBe(textOf(NEW));
    expect(names()).toEqual(['history.json']);
  });

  it('a write of 0 bytes fails, with the old bytes, no temp file and no lock', () => {
    vi.mocked(writeSync).mockImplementationOnce(() => 0);
    expectUnchanged('write-failed');
  });

  it('a failed fsync leaves the old bytes, no temp file and no lock', () => {
    vi.mocked(fsyncSync).mockImplementationOnce(() => {
      throw errnoError('EIO');
    });
    expectUnchanged('write-failed');
  });

  it('a failed rename leaves the old bytes, no temp file and no lock', () => {
    vi.mocked(renameSync).mockImplementationOnce(() => {
      throw errnoError('EXDEV');
    });
    expectUnchanged('write-failed');
  });

  it('refuses a state that its own reader refuses, before any write', () => {
    const bad = { ...NEW, createdAt: SENTINEL } as unknown as HistoryState;
    const before = readFileSync(store);
    const error = expectKind(() => writeStore(store, bad, NO_ALIASES), 'write-refused', store);
    expect(error.message).toContain('createdAt is not a UTC time with milliseconds.');
    expect(error.message).not.toContain('Springfield');
    expect(vi.mocked(openSync)).not.toHaveBeenCalled();
    expect(readFileSync(store)).toEqual(before);
  });

  it('refuses a folder that does not exist', () => {
    const path = join(dir, 'nowhere', 'history.json');
    expectKind(() => writeStore(path, NEW, NO_ALIASES), 'no-folder', path);
    expectKind(() => withStoreLock(path, () => 0), 'no-folder', path);
  });
});

describe('the destination of a write is checked with lstat', () => {
  const NEW = emptyState(T1);

  it('a link to a history is refused, and link and target stay as they are', () => {
    const target = join(dir, 'target.json');
    writeFileSync(target, textOf(STATE));
    symlinkSync(target, store);
    expectKind(() => writeStore(store, NEW, NO_ALIASES), 'not-a-file', store);
    expectKind(() => writeStore(store, NEW, NO_ALIASES, 'create'), 'not-a-file', store);
    expect(lstatSync(store).isSymbolicLink()).toBe(true);
    expect(readFileSync(target, 'utf8')).toBe(textOf(STATE));
    expect(vi.mocked(renameSync)).not.toHaveBeenCalled();
  });

  it('a dangling link is not absent, and its target is not made', () => {
    const target = join(dir, 'target.json');
    symlinkSync(target, store);
    expectKind(() => inspectStore(store), 'not-a-file', store);
    expectKind(() => writeStore(store, NEW, NO_ALIASES, 'create'), 'not-a-file', store);
    expect(readlinkSync(store)).toBe(target);
    expect(existsSync(target)).toBe(false);
  });

  it('a folder is refused', () => {
    mkdirSync(store);
    expectKind(() => writeStore(store, NEW, NO_ALIASES), 'not-a-file', store);
  });

  it('inspectStore tells absent from a regular file', () => {
    expect(inspectStore(store)).toBe('absent');
    writeFileSync(store, 'anything');
    expect(inspectStore(store)).toBe('file');
  });
});

describe('the read', () => {
  it('refuses a missing file', () => {
    expectKind(() => readStore(store, NO_ALIASES), 'missing', store);
    expect(existsSync(store)).toBe(false);
  });

  it.each([
    ['damaged', `{"format": "${SENTINEL}"`, 'damaged', 'It is not JSON.'],
    ['empty', '', 'damaged', 'It is empty.'],
    ['cut', textOf(STATE).slice(0, 200), 'damaged', 'It is not JSON.'],
    ['a list', `["${SENTINEL}"]`, 'damaged', 'The top level is not an object.'],
    ['foreign', textOf({ ...STATE, format: SENTINEL }), 'foreign', 'is not a weather source history.'],
    ['version 2', textOf({ ...STATE, stateVersion: 2 }), 'later-version', 'a later version of this tool.'],
    [
      'with an extra field',
      textOf({ ...STATE, note: SENTINEL }),
      'damaged',
      'The top level has a field that is not known.',
    ],
  ] as const)('refuses a %s file, without its text, and leaves it as it is', (_name, text, kind, sentence) => {
    writeFileSync(store, text);
    const error = expectKind(() => readStore(store, NO_ALIASES), kind, store);
    expect(error.message).toContain(sentence);
    expect(error.message).not.toContain('Springfield');
    expect(readFileSync(store, 'utf8')).toBe(text);
  });

  it('refuses a link with O_NOFOLLOW, also a dangling one', () => {
    const target = join(dir, 'target.json');
    writeFileSync(target, textOf(STATE));
    symlinkSync(target, store);
    expectKind(() => readStore(store, NO_ALIASES), 'not-a-file', store);
    rmSync(target);
    expectKind(() => readStore(store, NO_ALIASES), 'not-a-file', store);
  });

  it('refuses a folder', () => {
    mkdirSync(store);
    expectKind(() => readStore(store, NO_ALIASES), 'not-a-file', store);
  });

  it('refuses a FIFO, and the open cannot block on one', () => {
    writeFileSync(store, textOf(STATE));
    vi.mocked(fstatSync).mockImplementationOnce(
      () => ({ isFile: () => false, size: 0 }) as unknown as ReturnType<typeof fstatSync>
    );
    expectKind(() => readStore(store, NO_ALIASES), 'not-a-file', store);
    const flags = vi.mocked(openSync).mock.calls[0]?.[1];
    expect(typeof flags).toBe('number');
    expect((flags as number) & constants.O_NONBLOCK).toBe(constants.O_NONBLOCK);
    expect((flags as number) & constants.O_NOFOLLOW).toBe(constants.O_NOFOLLOW);
  });

  it('an open that fails is unreadable, and no library text reaches the message', () => {
    writeFileSync(store, textOf(STATE));
    vi.mocked(openSync).mockImplementationOnce(() => {
      throw errnoError('EACCES');
    });
    const error = expectKind(() => readStore(store, NO_ALIASES), 'unreadable', store);
    expect(error.message).not.toContain('library text');
    expect(error.message).not.toContain('EACCES');
  });

  it('reads a store of 8,388,608 bytes, and refuses one byte more', () => {
    const text = textOf(STATE);
    writeFileSync(store, text + ' '.repeat(8_388_608 - text.length));
    expect(readStore(store, NO_ALIASES)).toEqual(STATE);
    writeFileSync(store, text + ' '.repeat(8_388_609 - text.length));
    expectKind(() => readStore(store, NO_ALIASES), 'too-large', store);
  });
});

describe('the size limit on a write', () => {
  /** A state whose text is exactly `bytes` long, tuned by the length of each runner name. */
  function stateOfSize(bytes: number): HistoryState {
    const at = (i: number): string => new Date(Date.parse(T0) + i * 1000).toISOString();
    const runsWith = (lengths: readonly number[]): HistoryRun[] =>
      lengths.map((length, i) => ({
        ...RUN,
        id: `r${String(i).padStart(6, '0')}`,
        runner: 'x'.repeat(length),
        startedAt: at(i),
      }));
    const longest =
      Buffer.byteLength(textOf({ ...STATE, runs: runsWith([64]) })) - Buffer.byteLength(textOf({ ...STATE, runs: [] }));
    // Less than the true size of one run, which the delta above overstates by the brackets around the list.
    const count = Math.ceil(bytes / (longest - 16));
    const lengths = new Array<number>(count).fill(1);
    let missing = bytes - Buffer.byteLength(textOf({ ...STATE, runs: runsWith(lengths) }));
    for (let i = 0; i < count && missing > 0; i += 1) {
      const add = Math.min(63, missing);
      lengths[i] = 1 + add;
      missing -= add;
    }
    const state = { ...STATE, runs: runsWith(lengths) };
    expect(Buffer.byteLength(textOf(state))).toBe(bytes);
    return state;
  }

  it('writes 8,388,608 bytes, and refuses one byte more with the old bytes kept', () => {
    const atLimit = stateOfSize(8_388_608);
    writeStore(store, atLimit, NO_ALIASES);
    expect(readStore(store, NO_ALIASES).runs.length).toBe(atLimit.runs.length);

    writeFileSync(store, textOf(STATE));
    const over = stateOfSize(8_388_609);
    expectKind(() => writeStore(store, over, NO_ALIASES), 'too-large', store);
    expect(readFileSync(store, 'utf8')).toBe(textOf(STATE));
    expect(names()).toEqual(['history.json']);
  });
});

describe('the lock', () => {
  const lock = (): string => `${store}.lock`;

  it('is held while fn runs, and gone after', () => {
    const result = withStoreLock(store, () => {
      expect(readFileSync(lock(), 'utf8')).toBe('');
      return 7;
    });
    expect(result).toBe(7);
    expect(existsSync(lock())).toBe(false);
  });

  it('an existing lock refuses, names the lock file, and stays', () => {
    writeFileSync(store, textOf(STATE));
    writeFileSync(lock(), '');
    const fn = vi.fn(() => writeStore(store, emptyState(T1), NO_ALIASES));
    const error = expectKind(() => withStoreLock(store, fn), 'locked', lock());
    expect(error.message).toContain('Delete the lock file only when no other command runs.');
    expect(fn).not.toHaveBeenCalled();
    expect(existsSync(lock())).toBe(true);
    expect(readFileSync(store, 'utf8')).toBe(textOf(STATE));
  });

  it('a link at the lock path counts as a lock, also a dangling one', () => {
    symlinkSync(join(dir, 'elsewhere'), lock());
    expectKind(() => withStoreLock(store, () => 0), 'locked', lock());
    expect(lstatSync(lock()).isSymbolicLink()).toBe(true);
  });

  it('goes when fn throws, and the error is the one fn threw', () => {
    const thrown = new Error('from fn');
    expect(() =>
      withStoreLock(store, () => {
        throw thrown;
      })
    ).toThrow(thrown);
    expect(existsSync(lock())).toBe(false);
  });
});

describe('the report file', () => {
  const REPORT = {
    reportVersion: 1,
    revision: null,
    startedAt: T1,
    elapsedMs: 15000,
    note: SENTINEL,
    results: [
      {
        product: 'pegelonline',
        probe: 'pegelonline-gauge',
        probeVersion: 2,
        scope: 'point',
        outcome: 'failed',
        reason: 'server-error',
        elapsedMs: 20,
        checkedAt: T1,
        place: SENTINEL,
      },
    ],
  };
  const reportPath = (): string => join(dir, 'report.json');

  it('reads a report and drops the fields the history does not use', () => {
    writeFileSync(reportPath(), JSON.stringify(REPORT));
    const report = readReportFile(reportPath());
    expect(report).toEqual({
      revision: null,
      startedAt: T1,
      elapsedMs: 15000,
      results: [
        {
          product: 'pegelonline',
          probe: 'pegelonline-gauge',
          probeVersion: 2,
          scope: 'point',
          reason: 'server-error',
          elapsedMs: 20,
        },
      ],
    });
    expect(JSON.stringify(report)).not.toContain('Springfield');
  });

  it('follows a link to a report', () => {
    writeFileSync(reportPath(), JSON.stringify(REPORT));
    const link = join(dir, 'latest.json');
    symlinkSync(reportPath(), link);
    expect(readReportFile(link).startedAt).toBe(T1);
  });

  it('refuses a bad report without its value', () => {
    const bad = { ...REPORT, results: [{ ...REPORT.results[0], reason: SENTINEL }] };
    writeFileSync(reportPath(), JSON.stringify(bad));
    const error = expectKind(() => readReportFile(reportPath()), 'damaged', reportPath());
    expect(error.message).toContain('results[0].reason is missing or is not a known word.');
    expect(error.message).not.toContain('Springfield');
  });

  it('refuses a missing report, a folder and a FIFO, and opens without blocking', () => {
    expectKind(() => readReportFile(reportPath()), 'missing', reportPath());
    mkdirSync(reportPath());
    expectKind(() => readReportFile(reportPath()), 'not-a-file', reportPath());
    rmSync(reportPath(), { recursive: true });

    writeFileSync(reportPath(), JSON.stringify(REPORT));
    vi.mocked(openSync).mockClear();
    vi.mocked(fstatSync).mockImplementationOnce(
      () => ({ isFile: () => false, size: 0 }) as unknown as ReturnType<typeof fstatSync>
    );
    expectKind(() => readReportFile(reportPath()), 'not-a-file', reportPath());
    const flags = vi.mocked(openSync).mock.calls[0]?.[1];
    expect((flags as number) & constants.O_NONBLOCK).toBe(constants.O_NONBLOCK);
  });

  it('reads a report of 1,048,576 bytes, and refuses one byte more', () => {
    const text = JSON.stringify(REPORT);
    writeFileSync(reportPath(), text + ' '.repeat(1_048_576 - text.length));
    expect(readReportFile(reportPath()).startedAt).toBe(T1);
    writeFileSync(reportPath(), text + ' '.repeat(1_048_577 - text.length));
    expectKind(() => readReportFile(reportPath()), 'too-large', reportPath());
  });
});
