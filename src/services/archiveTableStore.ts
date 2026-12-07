/**
 * Closed-period archive tables on disk.
 *
 * A table derived from a closed period of the Open-Meteo archive (the 1991-2020
 * climate normals, for one) never changes, so a copy on disk saves a slow,
 * rate-limited bulk pull in every later process. This store keeps one file per
 * entry under `~/.weather-mcp/archive-cache/`:
 *
 * - **Names are derived.** `<kind>-v<version>-<sha256 hex, 32 chars>.json`, so no
 *   caller text reaches a path. The file holds an envelope that repeats the kind,
 *   its version and the key, and a read refuses an envelope that does not match.
 * - **Read** opens with `O_NOFOLLOW | O_NONBLOCK` and `fstat`s the descriptor. A
 *   symlink, a directory, a FIFO or an open/read error is **unreadable**: a miss,
 *   and this instance never writes over that file. An oversize file, bad JSON, a
 *   mismatched envelope or a table the kind refuses is **invalid**: a miss, and the
 *   next write replaces it, because it was read in full and judged.
 * - **Write** validates the table with the kind, writes a `wx` 0600 temp file in the
 *   same directory to completion (G102), `fsync`s and renames it over the entry.
 *   A fresh directory is created 0700; an existing one is never touched.
 * - **Bounds.** After a write, own entries over `maxEntries` are deleted oldest
 *   first (mtime, then name), and own temp files older than an hour are removed.
 *   Nothing the store does not own is read, counted or deleted.
 *
 * Synchronous only, so no `await` splits a read from a write (G20). Never throws:
 * every failure is a miss or a skipped write. Logs carry `{ kind, reason, code }`
 * only — never the path, the directory, the key, the file name or an error
 * message — at most once per `(kind, reason)` per instance.
 */

import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readSync,
  renameSync,
  unlinkSync,
  writeSync
} from 'fs';
import { createHash, randomBytes } from 'crypto';
import { homedir } from 'os';
import { dirname, join } from 'path';
import { logger } from '../utils/logger.js';

/** A kind of table the store holds: a name, a version and the validator for its shape. */
export interface ArchiveTableKind<T> {
  /** `/^[a-z][a-z0-9-]{0,31}$/`. Any other name is refused as `bad-kind`. */
  readonly name: string;
  /** A positive safe integer. Bump it when the request or the table shape changes. */
  readonly version: number;
  /** Validates a table read from disk, and a table before it is written. */
  readonly isValid: (value: unknown) => value is T;
}

export interface ArchiveTableStoreLimits {
  readonly maxEntries: number;
  readonly maxEntryBytes: number;
}

const DEFAULT_LIMITS: ArchiveTableStoreLimits = { maxEntries: 500, maxEntryBytes: 262_144 };

const ENVELOPE_FORMAT = 'weather-mcp-archive-table';
const ENVELOPE_FORMAT_VERSION = 1;

const KIND_NAME_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;
const OWN_ENTRY_PATTERN = /^[a-z][a-z0-9-]{0,31}-v[1-9]\d*-[0-9a-f]{32}\.json$/;
const OWN_TEMP_PATTERN = /^\.[a-z][a-z0-9-]{0,31}-v[1-9]\d*-[0-9a-f]{32}\.json\.\d+\.[0-9a-f]{8}\.tmp$/;

/** An own temp file older than this was left by a crash. */
const STALE_TEMP_MS = 3_600_000;

const LOG_MESSAGE = 'Archive table disk cache skipped';

type SkipReason =
  | 'bad-kind'
  | 'unreadable'
  | 'invalid'
  | 'refused'
  | 'oversize'
  | 'write-failed'
  | 'sweep-failed';

/** The default directory: `~/.weather-mcp/archive-cache`. */
export function defaultArchiveTableDir(): string {
  return join(homedir(), '.weather-mcp', 'archive-cache');
}

function isKindUsable(kind: ArchiveTableKind<unknown>): boolean {
  return (
    typeof kind === 'object' &&
    kind !== null &&
    typeof kind.name === 'string' &&
    KIND_NAME_PATTERN.test(kind.name) &&
    Number.isSafeInteger(kind.version) &&
    kind.version > 0 &&
    typeof kind.isValid === 'function'
  );
}

function entryNameFor(name: string, version: number, key: string): string {
  const digest = createHash('sha256')
    .update(`weather-mcp-archive-table|${name}|${version}|${key}`)
    .digest('hex')
    .slice(0, 32);
  return `${name}-v${version}-${digest}.json`;
}

/** The errno code of a caught error, when it is a string; nothing else of it is kept. */
function errnoCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string') {
      return code;
    }
  }
  return undefined;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

function ownField(record: Record<string, unknown>, field: string): unknown {
  return Object.prototype.hasOwnProperty.call(record, field) ? record[field] : undefined;
}

export class ArchiveTableStore {
  private readonly dir: string;
  private readonly limits: ArchiveTableStoreLimits;
  /** Entry names this instance could not read: never written over. */
  private readonly unreadable = new Set<string>();
  /** `${kind}:${reason}` pairs already warned. */
  private readonly warned = new Set<string>();

  /** Stores its arguments. Touches no disk. */
  constructor(dir: string, limits?: Partial<ArchiveTableStoreLimits>) {
    this.dir = dir;
    this.limits = {
      maxEntries: limits?.maxEntries ?? DEFAULT_LIMITS.maxEntries,
      maxEntryBytes: limits?.maxEntryBytes ?? DEFAULT_LIMITS.maxEntryBytes
    };
  }

  /** The table stored for `key`, or `undefined` on a miss of any kind. Never throws. */
  read<T>(kind: ArchiveTableKind<T>, key: string): T | undefined {
    try {
      return this.readEntry(kind, key);
    } catch (error) {
      // Defensive: readEntry handles its own failures. A throw here is a validator bug.
      this.warnOnce(this.kindLabel(kind), 'invalid', errnoCode(error));
      return undefined;
    }
  }

  /** Store `table` for `key`, or skip. Never throws. */
  write<T>(kind: ArchiveTableKind<T>, key: string, table: T): void {
    try {
      this.writeEntry(kind, key, table);
    } catch (error) {
      this.warnOnce(this.kindLabel(kind), 'write-failed', errnoCode(error));
    }
  }

  // ---------------------------------------------------------------------------

  private readEntry<T>(kind: ArchiveTableKind<T>, key: string): T | undefined {
    if (!isKindUsable(kind)) {
      this.warnOnce(this.kindLabel(kind), 'bad-kind');
      return undefined;
    }
    const entryName = entryNameFor(kind.name, kind.version, key);
    const target = join(this.dir, entryName);
    const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

    let fd: number;
    try {
      fd = openSync(target, flags);
    } catch (error) {
      const code = errnoCode(error);
      if (code === 'ENOENT') {
        // Gone: a cell deleted or replaced after a mark may be written again.
        this.unreadable.delete(entryName);
        return undefined;
      }
      // ELOOP (a symlink under O_NOFOLLOW), EACCES, EIO, ENOTDIR, anything else.
      this.markUnreadable(kind.name, entryName, code);
      return undefined;
    }

    let bytes: Buffer;
    try {
      let size: number;
      try {
        const stat = fstatSync(fd);
        if (!stat.isFile()) {
          this.markUnreadable(kind.name, entryName);
          return undefined;
        }
        size = stat.size;
      } catch (error) {
        this.markUnreadable(kind.name, entryName, errnoCode(error));
        return undefined;
      }

      const max = this.limits.maxEntryBytes;
      if (size > max) {
        this.unreadable.delete(entryName);
        this.warnOnce(kind.name, 'invalid');
        return undefined;
      }

      // Bounded read: the file may have grown since the fstat.
      const buf = Buffer.alloc(max + 1);
      let total = 0;
      try {
        while (total < buf.length) {
          const n = readSync(fd, buf, total, buf.length - total, null);
          if (!(n > 0)) {
            break;
          }
          total += n;
        }
      } catch (error) {
        this.markUnreadable(kind.name, entryName, errnoCode(error));
        return undefined;
      }
      if (total > max) {
        this.unreadable.delete(entryName);
        this.warnOnce(kind.name, 'invalid');
        return undefined;
      }
      bytes = buf.subarray(0, total);
    } finally {
      try {
        closeSync(fd);
      } catch {
        // Ignore: nothing was written through it.
      }
    }

    // Read in full: whatever it holds, it is no longer unreadable.
    this.unreadable.delete(entryName);

    let parsed: unknown;
    try {
      parsed = JSON.parse(bytes.toString('utf8'));
    } catch {
      this.warnOnce(kind.name, 'invalid');
      return undefined;
    }

    if (
      !isPlainObject(parsed) ||
      ownField(parsed, 'format') !== ENVELOPE_FORMAT ||
      ownField(parsed, 'formatVersion') !== ENVELOPE_FORMAT_VERSION ||
      ownField(parsed, 'kind') !== kind.name ||
      ownField(parsed, 'kindVersion') !== kind.version ||
      ownField(parsed, 'key') !== key
    ) {
      this.warnOnce(kind.name, 'invalid');
      return undefined;
    }

    const table = ownField(parsed, 'table');
    if (!kind.isValid(table)) {
      this.warnOnce(kind.name, 'invalid');
      return undefined;
    }
    return table;
  }

  private writeEntry<T>(kind: ArchiveTableKind<T>, key: string, table: T): void {
    // 1. A kind the store cannot name a file for.
    if (!isKindUsable(kind)) {
      this.warnOnce(this.kindLabel(kind), 'bad-kind');
      return;
    }
    // 2. A table its own kind refuses: a parser bug upstream of the store.
    if (!kind.isValid(table)) {
      this.warnOnce(kind.name, 'refused', undefined, true);
      return;
    }
    // 3. A file this instance could not read is never written over.
    const entryName = entryNameFor(kind.name, kind.version, key);
    if (this.unreadable.has(entryName)) {
      return;
    }
    // 4. Size.
    const envelope = {
      format: ENVELOPE_FORMAT,
      formatVersion: ENVELOPE_FORMAT_VERSION,
      kind: kind.name,
      kindVersion: kind.version,
      key,
      savedAt: new Date().toISOString(),
      table
    };
    const buf = Buffer.from(JSON.stringify(envelope), 'utf8');
    if (buf.length > this.limits.maxEntryBytes) {
      this.warnOnce(kind.name, 'oversize');
      return;
    }

    // 5. Directories: two non-recursive calls, so each fresh one is 0700 and an
    //    existing one is never touched.
    for (const d of [dirname(this.dir), this.dir]) {
      if (!existsSync(d)) {
        try {
          mkdirSync(d, { mode: 0o700 });
        } catch (error) {
          const code = errnoCode(error);
          if (code !== 'EEXIST') {
            this.warnOnce(kind.name, 'write-failed', code);
            return;
          }
        }
      }
    }

    // 6. Guards against something other than a regular file at the entry name
    //    (a directory, a symlink, a FIFO). A regular file there, whatever its
    //    mode, is replaced by the rename below.
    const target = join(this.dir, entryName);
    try {
      const stat = lstatSync(target);
      if (!stat.isFile()) {
        this.markUnreadable(kind.name, entryName);
        return;
      }
    } catch (error) {
      const code = errnoCode(error);
      if (code !== 'ENOENT') {
        this.warnOnce(kind.name, 'write-failed', code);
        return;
      }
    }

    // 7. Temp file, written whole, fsynced, renamed.
    const tmp = join(
      this.dir,
      `.${entryName}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
    );
    let fd: number | undefined;
    try {
      fd = openSync(tmp, 'wx', 0o600);
      for (let off = 0; off < buf.length; ) {
        const written = writeSync(fd, buf, off, buf.length - off);
        if (!(written > 0)) {
          throw new Error('Write made no progress');
        }
        off += written;
      }
      fsyncSync(fd);
      closeSync(fd);
      fd = undefined;
      renameSync(tmp, target);
    } catch (error) {
      if (fd !== undefined) {
        try {
          closeSync(fd);
        } catch {
          // Ignore: the original error is what matters.
        }
      }
      try {
        unlinkSync(tmp);
      } catch {
        // Ignore: the temp file may never have been created.
      }
      this.warnOnce(kind.name, 'write-failed', errnoCode(error));
      return;
    }

    // 8. Bounds. A failure here never undoes the write.
    try {
      this.sweep(entryName);
    } catch (error) {
      this.warnOnce(kind.name, 'sweep-failed', errnoCode(error));
    }
  }

  /** Delete own entries over the cap (oldest first, never `justWritten`) and stale own temps. */
  private sweep(justWritten: string): void {
    const names = readdirSync(this.dir);
    const entries: { name: string; mtimeMs: number }[] = [];
    const staleBefore = Date.now() - STALE_TEMP_MS;

    for (const name of names) {
      if (OWN_ENTRY_PATTERN.test(name)) {
        try {
          const stat = lstatSync(join(this.dir, name));
          if (stat.isFile()) {
            entries.push({ name, mtimeMs: stat.mtimeMs });
          }
        } catch {
          // Gone or unreadable: neither counted nor deleted.
        }
      } else if (OWN_TEMP_PATTERN.test(name)) {
        try {
          const path = join(this.dir, name);
          const stat = lstatSync(path);
          if (stat.isFile() && stat.mtimeMs < staleBefore) {
            unlinkSync(path);
          }
        } catch {
          // Another process may have renamed or removed it.
        }
      }
    }

    let excess = entries.length - this.limits.maxEntries;
    if (excess <= 0) {
      return;
    }
    const candidates = entries
      .filter((entry) => entry.name !== justWritten)
      .sort((a, b) => a.mtimeMs - b.mtimeMs || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of candidates) {
      if (excess <= 0) {
        break;
      }
      try {
        unlinkSync(join(this.dir, entry.name));
      } catch (error) {
        // Another process evicted it first: it is gone, which is the goal.
        if (errnoCode(error) !== 'ENOENT') {
          throw error;
        }
      }
      excess -= 1;
    }
  }

  private markUnreadable(kindName: string, entryName: string, code?: string): void {
    this.unreadable.add(entryName);
    this.warnOnce(kindName, 'unreadable', code);
  }

  /** The kind name for a log line: only a name that passes the pattern is echoed. */
  private kindLabel(kind: ArchiveTableKind<unknown>): string {
    return typeof kind === 'object' &&
      kind !== null &&
      typeof kind.name === 'string' &&
      KIND_NAME_PATTERN.test(kind.name)
      ? kind.name
      : '(invalid)';
  }

  private warnOnce(kind: string, reason: SkipReason, code?: string, securityEvent = false): void {
    const dedupeKey = `${kind}:${reason}`;
    if (this.warned.has(dedupeKey)) {
      return;
    }
    this.warned.add(dedupeKey);
    const fields: Record<string, unknown> = { kind, reason };
    if (code !== undefined) {
      fields.code = code;
    }
    if (securityEvent) {
      fields.securityEvent = true;
    }
    logger.warn(LOG_MESSAGE, fields);
  }
}
