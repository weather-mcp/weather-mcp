import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readSync,
  renameSync,
  unlinkSync,
  writeSync,
} from 'fs';
import { randomBytes } from 'crypto';
import { basename, dirname, join } from 'path';
import {
  HISTORY_FORMAT,
  HISTORY_STATE_VERSION,
  REPORT_MAX_BYTES,
  STORE_MAX_BYTES,
  readReport,
  readState,
} from './schema.js';
import type { CheckedReport, HistoryState, ProductAliases, ReadOutcome } from './schema.js';

/**
 * The history file: a bounded read, a lock beside it, and an atomic write. Synchronous, so nothing runs between
 * the read and the write (G20). The practice file of `sources:incidents` uses the same three parts. Every failure is
 * a `StoreError`. Its message holds the path as given and a fixed sentence, never the text of a library error or of
 * the file.
 */

export const STORE_ERROR_KINDS = [
  'missing',
  'not-a-file',
  'unreadable',
  'too-large',
  'damaged',
  'foreign',
  'later-version',
  'exists',
  'locked',
  'no-folder',
  'write-failed',
  'write-refused',
] as const;
export type StoreErrorKind = (typeof STORE_ERROR_KINDS)[number];

export class StoreError extends Error {
  constructor(
    readonly kind: StoreErrorKind,
    message: string
  ) {
    super(message);
    this.name = 'StoreError';
  }
}

const HISTORY = 'The history file';
const REPORT = 'The report file';

const errnoCode = (error: unknown): string | undefined => {
  if (typeof error !== 'object' || error === null) return undefined;
  const code: unknown = Object.getOwnPropertyDescriptor(error, 'code')?.value;
  return typeof code === 'string' ? code : undefined;
};

/** Reads at most `limit` bytes of a regular file, then parses them as JSON. */
export function readJson(path: string, noun: string, limit: number, followLink: boolean): unknown {
  // O_NONBLOCK, or a FIFO blocks the open before fstat can refuse it (G235).
  const flags = constants.O_RDONLY | (followLink ? 0 : (constants.O_NOFOLLOW ?? 0)) | (constants.O_NONBLOCK ?? 0);
  let fd: number;
  try {
    fd = openSync(path, flags);
  } catch (error) {
    const code = errnoCode(error);
    if (code === 'ENOENT') throw new StoreError('missing', `${noun} ${path} does not exist.`);
    // O_NOFOLLOW refuses a link, a dangling one too, with ELOOP.
    if (code === 'ELOOP') throw notAFile(noun, path);
    throw new StoreError('unreadable', `${noun} ${path} cannot be read.`);
  }
  let bytes: Buffer;
  try {
    let isFile: boolean;
    try {
      isFile = fstatSync(fd).isFile();
    } catch {
      throw new StoreError('unreadable', `${noun} ${path} cannot be read.`);
    }
    if (!isFile) throw notAFile(noun, path);
    // One byte past the limit, because the file may grow after any size check.
    const buf = Buffer.alloc(limit + 1);
    let total = 0;
    try {
      while (total < buf.length) {
        const n = readSync(fd, buf, total, buf.length - total, null);
        if (!(n > 0)) break;
        total += n;
      }
    } catch {
      throw new StoreError('unreadable', `${noun} ${path} cannot be read.`);
    }
    if (total > limit) throw new StoreError('too-large', `${noun} ${path} is larger than ${limit} bytes.`);
    bytes = buf.subarray(0, total);
  } finally {
    try {
      closeSync(fd);
    } catch {
      // Nothing was written through it.
    }
  }
  if (bytes.length === 0) throw new StoreError('damaged', `${noun} ${path} is damaged. It is empty.`);
  try {
    return JSON.parse(bytes.toString('utf8')) as unknown;
  } catch {
    throw new StoreError('damaged', `${noun} ${path} is damaged. It is not JSON.`);
  }
}

const notAFile = (noun: string, path: string): StoreError =>
  new StoreError('not-a-file', `${noun} ${path} is not a regular file. A link, a folder or a pipe is refused.`);

const ownField = (value: object, key: string): unknown => Object.getOwnPropertyDescriptor(value, key)?.value;

/** The reader's problem names a field and never quotes a value, so it may go in the message. */
function checkState(parsed: unknown, path: string, aliases: ProductAliases): HistoryState {
  if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
    if (ownField(parsed, 'format') !== HISTORY_FORMAT) {
      throw new StoreError('foreign', `The file ${path} is not a weather source history.`);
    }
    const version = ownField(parsed, 'stateVersion');
    if (typeof version === 'number' && version > HISTORY_STATE_VERSION) {
      throw new StoreError('later-version', `${HISTORY} ${path} was written by a later version of this tool.`);
    }
  }
  const outcome = readState(parsed, aliases);
  if (!outcome.ok) throw new StoreError('damaged', `${HISTORY} ${path} is damaged. ${outcome.problem}`);
  return outcome.value;
}

/** Reads and checks a history. A link is refused, also one whose target exists. */
export function readStore(path: string, aliases: ProductAliases): HistoryState {
  return checkState(readJson(path, HISTORY, STORE_MAX_BYTES, false), path, aliases);
}

/** Reads and checks a check report. A link to a report is followed; a folder or a pipe is refused. */
export function readReportFile(path: string): CheckedReport {
  const outcome: ReadOutcome<CheckedReport> = readReport(readJson(path, REPORT, REPORT_MAX_BYTES, true));
  if (!outcome.ok) throw new StoreError('damaged', `${REPORT} ${path} is damaged. ${outcome.problem}`);
  return outcome.value;
}

/**
 * What is at the path now: nothing, or a regular file. Only ENOENT is absent; a dangling link is not (G101),
 * and anything that is not a regular file is refused, because a rename would replace it.
 */
function inspectFile(path: string, noun: string): 'absent' | 'file' {
  try {
    if (lstatSync(path).isFile()) return 'file';
  } catch (error) {
    if (errnoCode(error) === 'ENOENT') return 'absent';
    throw new StoreError('unreadable', `${noun} ${path} cannot be read.`);
  }
  throw notAFile(noun, path);
}

export const inspectStore = (path: string): 'absent' | 'file' => inspectFile(path, HISTORY);

const lockedError = (subject: string, lock: string): StoreError =>
  new StoreError(
    'locked',
    `${subject} is locked by ${lock}. Another command may be running. ` +
      'Delete the lock file only when no other command runs.'
  );

/** For a command that only reads the history: it refuses a held lock, and makes none of its own. */
export function refuseLockedStore(path: string): void {
  const lock = `${path}.lock`;
  try {
    lstatSync(lock);
  } catch {
    // No lock, or a path that the read itself will refuse with its own sentence.
    return;
  }
  throw lockedError('The history', lock);
}

/**
 * Runs `fn` while holding `<path>.lock`. Never reads the age of a lock and never takes one over.
 * `subject` starts the message about a held lock.
 */
export function withFileLock<T>(path: string, subject: string, fn: () => T): T {
  const lock = `${path}.lock`;
  try {
    closeSync(openSync(lock, 'wx'));
  } catch (error) {
    const code = errnoCode(error);
    if (code === 'EEXIST') {
      throw lockedError(subject, lock);
    }
    if (code === 'ENOENT') throw new StoreError('no-folder', `The folder of ${path} does not exist.`);
    throw new StoreError('write-failed', `The lock file ${lock} could not be made.`);
  }
  try {
    return fn();
  } finally {
    try {
      unlinkSync(lock);
    } catch {
      // A lock left behind is named by the next command, and a person removes it.
    }
  }
}

export const withStoreLock = <T>(path: string, fn: () => T): T => withFileLock(path, 'The history', fn);

/**
 * Checks `state`, then replaces the file at `path` in one rename. `create` also refuses a regular file that is
 * there. Call it under `withStoreLock`.
 */
export function writeStore(
  path: string,
  state: HistoryState,
  aliases: ProductAliases,
  mode: 'create' | 'replace' = 'replace'
): void {
  const text = `${JSON.stringify(state, null, 2)}\n`;
  const buf = Buffer.from(text, 'utf8');
  // Bytes, not UTF-16 units (G81). The store refuses to write what it could not read back.
  if (buf.length > STORE_MAX_BYTES) {
    throw new StoreError(
      'too-large',
      `The history would be larger than ${STORE_MAX_BYTES} bytes. ${path} is unchanged.`
    );
  }
  // Check the text that will be read back, so a fault here cannot replace a good store with a bad one.
  const outcome = readState(JSON.parse(text) as unknown, aliases);
  if (!outcome.ok) {
    throw new StoreError('write-refused', `The history failed its own check. ${path} is unchanged. ${outcome.problem}`);
  }
  replaceFile(path, HISTORY, buf, mode);
}

/** Replaces the file at `path` in one rename, or leaves it as it was. Call it under the lock of `path`. */
export function replaceFile(path: string, noun: string, buf: Buffer, mode: 'create' | 'replace' = 'replace'): void {
  if (inspectFile(path, noun) === 'file' && mode === 'create') {
    throw new StoreError('exists', `The file ${path} exists already. It is not replaced.`);
  }

  const tmp = join(dirname(path), `.${basename(path)}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
  let fd: number | undefined;
  try {
    fd = openSync(tmp, 'wx', 0o644);
  } catch (error) {
    if (errnoCode(error) === 'ENOENT') throw new StoreError('no-folder', `The folder of ${path} does not exist.`);
    throw writeFailed(noun, path);
  }
  try {
    for (let off = 0; off < buf.length;) {
      // A short write returns a smaller count and does not throw (G102).
      const n = writeSync(fd, buf, off, buf.length - off);
      if (!(n > 0)) throw writeFailed(noun, path);
      off += n;
    }
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    renameSync(tmp, path);
  } catch {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // The first error is the one that counts.
      }
    }
    try {
      unlinkSync(tmp);
    } catch {
      // Nothing more can be done about it here.
    }
    throw writeFailed(noun, path);
  }
}

const writeFailed = (noun: string, path: string): StoreError =>
  new StoreError('write-failed', `${noun} ${path} could not be written. It is unchanged.`);
