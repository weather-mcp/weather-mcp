/**
 * The one bounded, synchronous read of a small file in `~/.weather-mcp/`, and the path that a
 * writer of such a file replaces (`resolveWriteTarget`).
 *
 * Opening a named pipe for reading waits for a writer, and a synchronous open that waits
 * stops every tool with no way to end it. So the file is opened with `O_NONBLOCK`, and what
 * was opened is checked on the descriptor. A `statSync` before the open would not do: the path
 * can change between the two calls. On a regular file the flag changes one thing: while another
 * program holds a write lease on it (a file server can), the open fails with `EAGAIN` at once
 * instead of waiting for the lease to end. That call fails, nothing is written, and the next
 * one works.
 *
 * Symlinks are followed on purpose, so there is no `O_NOFOLLOW` here: a linked
 * `locations.json` is supported. A link to a pipe is still refused, because the check is on
 * the opened file. A reader that must refuse links has its own open (`archiveTableStore.ts`).
 */
import { closeSync, constants, fstatSync, lstatSync, openSync, readlinkSync, readSync } from 'fs';
import { dirname, isAbsolute, resolve, sep } from 'path';

/** Bytes asked for per read. The buffer is never sized from the caller's limit. */
const READ_CHUNK_BYTES = 64 * 1024;

/** Why `readRegularFileSync` refused a file that it could open. */
export type UnusableFileReason = 'not-regular' | 'too-large';

/**
 * The file opened, but it is not a regular file or it is over the limit. The message is
 * fixed and names no path. No `code` and no `syscall`: this is not a system error.
 */
export class UnusableFileError extends Error {
  readonly reason: UnusableFileReason;

  constructor(reason: UnusableFileReason, maxBytes: number) {
    super(
      reason === 'not-regular'
        ? 'Not a regular file'
        : `File is larger than the limit of ${maxBytes} bytes`
    );
    this.name = 'UnusableFileError';
    this.reason = reason;
  }
}

/**
 * Read a regular file of at most `maxBytes` bytes as UTF-8 text.
 *
 * @throws {UnusableFileError} when the path is not a regular file, or holds more than `maxBytes`
 * @throws the system error, unchanged, when the open or a read fails (`ENOENT`, `EACCES`, …)
 */
export function readRegularFileSync(path: string, maxBytes: number): string {
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    const stats = fstatSync(fd);
    if (!stats.isFile()) {
      throw new UnusableFileError('not-regular', maxBytes);
    }
    if (stats.size > maxBytes) {
      throw new UnusableFileError('too-large', maxBytes);
    }

    // The file can grow after the size check, so the bytes read are counted too.
    const chunks: Buffer[] = [];
    let total = 0;
    for (;;) {
      const chunk = Buffer.allocUnsafe(READ_CHUNK_BYTES);
      const bytesRead = readSync(fd, chunk, 0, chunk.length, null);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > maxBytes) {
        throw new UnusableFileError('too-large', maxBytes);
      }
      chunks.push(chunk.subarray(0, bytesRead));
    }
    // Decoded once, so a character split between two chunks is whole.
    return Buffer.concat(chunks, total).toString('utf8');
  } finally {
    try {
      closeSync(fd);
    } catch {
      // Ignored: a failed close must not hide the result or the real error.
    }
  }
}

/** Most paths looked at when resolving the write target: 31 links and the file. A cycle must not spin. */
const MAX_SYMLINK_HOPS = 32;

/**
 * The pathname that a writer of `path` must replace, found by walking the symlink chain. It is the
 * file that `readRegularFileSync(path)` opens.
 *
 * `realpathSync` cannot be used here: it reports `ENOENT` both for a path that is absent and for a
 * symlink whose target is absent, so falling back to the literal path on `ENOENT` renames **over the
 * symlink**, destroying it and writing the data at the link's own pathname. Dotfile managers and
 * synced folders make a not-yet-created link target an ordinary first-run state.
 *
 * A relative link is appended to its folder as it is written. `resolve` and `join` take a `..` off as
 * text, and where the folder itself is a link that names another file than the one the reader opens
 * (`~/.weather-mcp -> sync/config`, and in it `locations.json -> ../locations.json`). So the caller
 * must build its temporary path from `dirname(target)` and `sep` too, never with `join`. Windows
 * reads a `..` as text itself, so `resolve` stays there.
 *
 * @throws the system error of a failed `lstat` other than `ENOENT`, or an `Error` for a link whose bytes
 *   are not UTF-8 or for a chain that is too long. Nothing may be written then.
 */
export function resolveWriteTarget(path: string): string {
  let current = path;

  for (let hop = 0; hop < MAX_SYMLINK_HOPS; hop++) {
    let stats;
    try {
      stats = lstatSync(current);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        // Absent: a fresh install, or the intended target of a dangling link.
        return current;
      }
      throw error;
    }

    if (!stats.isSymbolicLink()) {
      return current;
    }

    // A name that is not UTF-8 would come back as another name, and that can be another file.
    const bytes = readlinkSync(current, { encoding: 'buffer' });
    const link = bytes.toString('utf8');
    if (!Buffer.from(link, 'utf8').equals(bytes)) {
      throw new Error(`A symlink names a path that is not UTF-8 text, from ${path}`);
    }
    if (isAbsolute(link)) current = link;
    else if (process.platform === 'win32') current = resolve(dirname(current), link);
    else current = `${dirname(current)}${sep}${link}`;
  }

  throw new Error(`Symlink chain too deep at ${path}`);
}
