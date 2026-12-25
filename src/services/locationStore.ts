/**
 * Service for managing saved/favorite locations
 * Stores locations in ~/.weather-mcp/locations.json
 */

import {
  mkdirSync,
  existsSync,
  statSync,
  openSync,
  writeSync,
  fsyncSync,
  fchmodSync,
  closeSync,
  renameSync,
  unlinkSync
} from 'fs';
import { randomBytes } from 'crypto';
import { homedir } from 'os';
import { join, dirname, basename, sep } from 'path';
import type { SavedLocation, SavedLocationsStore } from '../types/savedLocations.js';
import { logger, isPiiLoggingEnabled } from '../utils/logger.js';
import { readRegularFileSync, resolveWriteTarget, UnusableFileError } from '../utils/regularFile.js';
import {
  MAX_SAVED_LOCATIONS,
  findSavedLocationLimitViolation,
  formatLimitViolation,
  isSavedLocationEntry,
  validateSavedLocationInput
} from '../utils/savedLocationShape.js';
import { toolText } from '../utils/toolMention.js';

/** Why the store refused its file; see `LocationStoreUnreadableError`. */
export type LocationStoreUnreadableReason = 'content' | 'permission' | 'read';

/**
 * Thrown when `~/.weather-mcp/locations.json` exists but cannot be read, parsed,
 * or does not hold a plain JSON object at the top level.
 *
 * The store is **contract**, not garnish: it is user data that only this server
 * writes, so "empty" and "unreadable" must never render as the same answer. An
 * unreadable file is refused by every read and every write — it is never renamed,
 * copied, or overwritten. `ENOENT`, and only `ENOENT`, means an empty store.
 *
 * The message is fixed apart from the path and the three forms below, one for each
 * `reason`. The underlying cause goes to the log, never into the message.
 *
 * - `content`: the file was read but is not a JSON object (the default), or it is over
 *   `MAX_STORE_FILE_BYTES` and was not read.
 * - `permission`: the read failed with `EACCES` or `EPERM`. The file may not even
 *   exist: a folder the server cannot enter gives the same code.
 * - `read`: any other read failure except `ENOENT` (`EIO`, `ELOOP`), or the path is not an
 *   ordinary file (a directory, a named pipe).
 *
 * `remoteMessage` is the same statement for a caller on another machine (the
 * HTTP entry): no path, and a remedy addressed to someone who cannot touch the
 * file. `errorTextForCaller` (`src/errors/ApiError.ts`) picks between the two.
 * No `code` or `syscall` property: that pair marks a runtime error to it.
 */
export class LocationStoreUnreadableError extends Error {
  readonly storePath: string;
  readonly remoteMessage: string;
  readonly reason: LocationStoreUnreadableReason;

  constructor(storePath: string, reason: LocationStoreUnreadableReason = 'content') {
    const head = `Saved locations file could not be read: ${storePath}\n\n`;
    const tail = 'Saved locations will work again as soon as that is done; no restart is needed.';
    const remoteHead = 'The saved locations file on the server could not be read.\n\n';
    let local: string;
    let remote: string;
    if (reason === 'permission') {
      local =
        'The server does not have permission to read it. The file was not modified. To recover, check the owner\n' +
        'and the permissions of the file and of the folder that holds it: the account that runs the server must\n' +
        'be able to open the folder, and to read and write both. No restart is needed.';
      remote =
        "The server does not have permission to read it. The file was not modified. The server's operator must\n" +
        'check the owner and the permissions of the file and of the folder that holds it.\n' + tail;
    } else if (reason === 'read') {
      local =
        'The file was not modified. To recover, check that the path is an ordinary file that can be opened.\n' +
        "The cause is in the server's error log. No restart is needed.";
      remote =
        "The file was not modified. The server's operator must check the file. The cause is in the server's log.\n" + tail;
    } else {
      local =
        'The file was not modified. To recover, either repair it so it contains a valid JSON object,\n' +
        'or move it aside (rename or delete it) to start with an empty list. No restart is needed.';
      remote =
        "The file was not modified. The server's operator must repair it or move it aside.\n" + tail;
    }
    super(head + local);
    this.name = 'LocationStoreUnreadableError';
    this.storePath = storePath;
    this.reason = reason;
    this.remoteMessage = remoteHead + remote;
  }
}

/**
 * Thrown when the store could not create its directory or write its file.
 *
 * `message` names the path, because the machine's owner needs it to act.
 * `remoteMessage` says the same thing to a caller on another machine, with no
 * path. The underlying cause goes to the log, never into either. A failure with
 * another remedy than "make it writable" gives its own `remoteMessage`.
 */
export class LocationStoreWriteError extends Error {
  readonly storePath: string;
  readonly remoteMessage: string;

  constructor(message: string, storePath: string, remoteMessage?: string) {
    super(message);
    this.name = 'LocationStoreWriteError';
    this.storePath = storePath;
    this.remoteMessage = remoteMessage ??
      'The server could not save to its saved locations file, so nothing was changed. ' +
      "The server's operator must check that the file and its directory are writable.";
  }
}

/**
 * Largest file the store reads, and so the largest that it writes. The store's own limits allow
 * about 4 MB, and a real file is under 1 KB; a larger one is refused, never read in part and
 * never replaced.
 */
const MAX_STORE_FILE_BYTES = 16 * 1024 * 1024;

/**
 * The file text for `locations`, or `undefined` when the store could not read it back. Indented,
 * unless only the compact form fits: a compact file made by hand can grow past the limit when it
 * is indented, and a remove must still work on it (G324). The compact form is made first, because
 * the indented one of deep nesting can pass the longest string there is, which throws.
 */
function storeText(locations: SavedLocationsStore): string | undefined {
  const fits = (text: string): boolean => Buffer.byteLength(text, 'utf8') <= MAX_STORE_FILE_BYTES;
  const compact = JSON.stringify(locations);
  if (!fits(compact)) return undefined;
  try {
    const indented = JSON.stringify(locations, null, 2);
    return fits(indented) ? indented : compact;
  } catch {
    return compact;
  }
}

export class LocationStore {
  private readonly storePath: string;
  private readonly storeDir: string;

  constructor(customPath?: string) {
    if (customPath) {
      this.storePath = customPath;
      this.storeDir = join(customPath, '..');
    } else {
      this.storeDir = join(homedir(), '.weather-mcp');
      this.storePath = join(this.storeDir, 'locations.json');
    }
  }

  /**
   * Ensure the storage directory exists
   * @private
   */
  private ensureDirectoryExists(): void {
    if (!existsSync(this.storeDir)) {
      try {
        // Private by default: the store holds where the user lives. umask can
        // only tighten this. An existing directory is never touched.
        mkdirSync(this.storeDir, { recursive: true, mode: 0o700 });
        logger.info('Created locations storage directory', { path: this.storeDir });
      } catch (error) {
        logger.error('Failed to create storage directory', error as Error, {
          path: this.storeDir
        });
        throw new LocationStoreWriteError(`Failed to create storage directory at ${this.storeDir}`, this.storePath);
      }
    }
  }

  /**
   * Load all saved locations from disk.
   *
   * Reads the file on **every** call — there is no cache. Two clients on one
   * machine share this file, so a cached copy written back whole silently deletes
   * the other client's saves. Every call returns a fresh object.
   *
   * The returned object has no prototype, so every lowercase alias, `__proto__`
   * and `constructor` included, is an ordinary key.
   *
   * @throws {LocationStoreUnreadableError} when the file exists but cannot be
   *   read, cannot be parsed, or is not a plain JSON object at the top level.
   *   A zero-byte or whitespace-only file is a parse failure like any other. A path
   *   that is not an ordinary file (a named pipe, a directory) and a file over
   *   `MAX_STORE_FILE_BYTES` are refused without waiting for them or reading them.
   */
  load(): SavedLocationsStore {
    let data: string;
    try {
      data = readRegularFileSync(this.storePath, MAX_STORE_FILE_BYTES);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        logger.debug('No saved locations file found, starting fresh', {
          path: this.storePath
        });
        return Object.create(null) as SavedLocationsStore;
      }
      // Any other failure (not an ordinary file, over the limit, EACCES, EIO, ENOTDIR) is
      // unreadable, not empty. Only the refusal's reason or the code picks the text: the
      // errno message holds the path.
      const code = (error as NodeJS.ErrnoException).code;
      const tooLarge = error instanceof UnusableFileError && error.reason === 'too-large';
      logger.error('Failed to read saved locations', error as Error, {
        path: this.storePath
      });
      throw new LocationStoreUnreadableError(
        this.storePath,
        tooLarge ? 'content' : code === 'EACCES' || code === 'EPERM' ? 'permission' : 'read'
      );
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch (error) {
      // JSON.parse messages quote the file's bytes, which include the saved `name`,
      // so the message is never logged, not even under LOG_PII.
      logger.error('Failed to parse saved locations', undefined, {
        path: this.storePath,
        name: error instanceof Error ? error.name : typeof error
      });
      throw new LocationStoreUnreadableError(this.storePath);
    }

    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      logger.error('Saved locations file is not a JSON object', undefined, {
        path: this.storePath
      });
      throw new LocationStoreUnreadableError(this.storePath);
    }

    logger.debug('Loaded saved locations', {
      count: Object.keys(parsed).length,
      path: this.storePath
    });

    return Object.assign(Object.create(null) as SavedLocationsStore, parsed);
  }

  /**
   * Whether `alias` is an own key of `locations`, never one inherited from a prototype.
   */
  private static owns(locations: SavedLocationsStore, alias: string): boolean {
    return Object.prototype.hasOwnProperty.call(locations, alias);
  }

  /**
   * Save all locations to disk. A result that the store could not read back is
   * refused before anything is created, so the old file stays as it was.
   * @private
   */
  private save(locations: SavedLocationsStore): void {
    try {
      const data = storeText(locations);
      if (data === undefined) {
        logger.warn('Saved locations not written: the file would be over the size limit', {
          path: this.storePath
        });
        throw new LocationStoreWriteError(
          `Saved locations were not changed: ${this.storePath} would be larger than 16 MiB, the most that the server reads. ` +
          'Remove a location, or make the file smaller.',
          this.storePath,
          'Nothing was changed: the saved locations file on the server would be larger than the server reads. ' +
          "Remove a location, or ask the server's operator to make the file smaller."
        );
      }
      this.ensureDirectoryExists();
      this.writeAtomically(data);
      logger.info('Saved locations to disk', {
        count: Object.keys(locations).length,
        path: this.storePath
      });
    } catch (error) {
      // Said already, with its own text: the size refusal, or a directory that could not be made.
      if (error instanceof LocationStoreWriteError) throw error;
      logger.error('Failed to save locations', error as Error, {
        path: this.storePath
      });
      throw new LocationStoreWriteError(`Failed to save locations to ${this.storePath}`, this.storePath);
    }
  }

  /**
   * Replace the store file atomically: write a uniquely named temp file in the same
   * directory, fsync it, then rename it over the target. A reader sees the old file
   * or the new one, never a partial — today's in-place write truncates first, and a
   * reader landing in that window destroys the file through the parse-failure path.
   *
   * On any failure the temp file is removed and the target is left untouched. There
   * is deliberately **no** fallback to an in-place write: that would reintroduce the
   * truncation window exactly where the environment is already unusual.
   *
   * @private
   */
  private writeAtomically(data: string): void {
    const target = resolveWriteTarget(this.storePath);

    // A rename replaces the directory entry, where an in-place write goes through
    // it — so an existing file's permission bits have to be carried over
    // explicitly. A file that does not exist yet is created 0600. An existing
    // mode is never tightened: migrating it is a separate decision.
    //
    // ENOENT, and only ENOENT, means there is no file yet. Any other stat
    // failure is thrown before anything is created, so a 0600 file never
    // replaces an existing file whose mode could not be read.
    let mode: number | undefined;
    try {
      mode = statSync(target).mode & 0o777;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }
      mode = undefined;
    }

    // Not `join`: it would shorten a `..` that the filesystem has to read (`resolveWriteTarget`).
    const tmp =
      `${dirname(target)}${sep}.${basename(target)}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;

    let fd: number | undefined;
    try {
      // 0600 at creation, so the temp file is never readable by others, even empty.
      fd = openSync(tmp, 'wx', 0o600);
      if (mode !== undefined) {
        // Carry the existing target's mode, which umask would otherwise mask.
        fchmodSync(fd, mode);
      }

      // writeSync returns the number of bytes written and is NOT documented to
      // write the buffer whole. A short write under ENOSPC or a signal, followed
      // by fsync and rename, would durably and atomically publish truncated JSON
      // as a successful save — the exact unreadable state this replace exists to
      // prevent. Loop to completion and treat no progress as a failure.
      const buf = Buffer.from(data, 'utf8');
      for (let off = 0; off < buf.length; ) {
        const written = writeSync(fd, buf, off, buf.length - off);
        if (!(written > 0)) {
          throw new Error(`Write made no progress at offset ${off} of ${buf.length}`);
        }
        off += written;
      }

      // Only after the whole buffer is written.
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
      throw error;
    }
  }

  /**
   * Get a saved location by alias
   */
  get(alias: string): SavedLocation | undefined {
    const locations = this.load();
    const normalized = alias.toLowerCase().trim();
    return LocationStore.owns(locations, normalized) ? locations[normalized] : undefined;
  }

  /**
   * Get all saved locations
   */
  getAll(): SavedLocationsStore {
    return this.load();
  }

  /**
   * Save or update a location
   */
  set(alias: string, location: Omit<SavedLocation, 'saved_at' | 'updated_at'>): SavedLocation {
    // Validate alias
    const normalized = alias.toLowerCase().trim();
    if (!normalized || normalized.length === 0) {
      throw new Error('Location alias cannot be empty');
    }

    if (normalized.length > 50) {
      throw new Error('Location alias must be 50 characters or less');
    }

    // Validate the whole record before the file is read or written, so a bad
    // record from any writer is refused and the file is left untouched.
    const validated = validateSavedLocationInput(location);

    // The size limits bind the whole record, every field of it, whatever the file holds
    // already: there is no exemption for a field that equals the stored copy. Checked
    // before the read, so a refused record leaves the file untouched.
    const violation = findSavedLocationLimitViolation(validated);
    if (violation) {
      throw new Error(formatLimitViolation(violation));
    }

    const locations = this.load();
    const isUpdate = LocationStore.owns(locations, normalized);
    const now = new Date().toISOString();

    // The count limit binds creation only. An update, a replace of an unreadable entry
    // and a remove always work, so a file hand-edited past the limit can be repaired.
    // No await between the read above and the write below (G20).
    if (!isUpdate && Object.keys(locations).length >= MAX_SAVED_LOCATIONS) {
      throw new Error(
        `Cannot save more than ${MAX_SAVED_LOCATIONS} locations.` +
        toolText(' Remove one with remove_saved_location, then save again.')
      );
    }

    // The file is hand-editable: the stored value may be anything. `saved_at` is carried
    // over only from an entry that has one as text; otherwise the record is stamped now,
    // so every written record has both timestamps.
    const previous: unknown = isUpdate ? locations[normalized] : undefined;
    const savedLocation: SavedLocation = {
      ...validated,
      saved_at:
        isSavedLocationEntry(previous) && typeof previous.saved_at === 'string'
          ? previous.saved_at
          : now,
      updated_at: now
    };

    locations[normalized] = savedLocation;
    this.save(locations);

    // `name` is never logged: it is the geocoder's display_name, a full address. The alias identifies the record.
    logger.info(isUpdate ? 'Updated saved location' : 'Created new saved location', {
      isUpdate,
      ...(isPiiLoggingEnabled() ? { alias: normalized } : {})
    });

    return savedLocation;
  }

  /**
   * Remove a saved location. Returns whether it was there.
   */
  remove(alias: string): boolean {
    return this.removeAndCount(alias) !== undefined;
  }

  /**
   * Remove a saved location and return how many are left.
   *
   * The count is of the object that was just saved, not of a second read. After the
   * write, a second read can fail, or can see another client's write, and the caller
   * would then report something untrue about a remove that worked.
   *
   * `0` means "removed, none left". `undefined` means "not there, nothing written".
   * Test for `undefined`, never for a falsy value.
   */
  removeAndCount(alias: string): number | undefined {
    const locations = this.load();
    const normalized = alias.toLowerCase().trim();

    if (!LocationStore.owns(locations, normalized)) {
      return undefined;
    }

    delete locations[normalized];
    this.save(locations);

    logger.info('Removed saved location', isPiiLoggingEnabled() ? { alias: normalized } : undefined);
    return Object.keys(locations).length;
  }

  /**
   * Check if a location exists
   */
  has(alias: string): boolean {
    const locations = this.load();
    const normalized = alias.toLowerCase().trim();
    return LocationStore.owns(locations, normalized);
  }

  /**
   * Get the number of saved locations
   */
  count(): number {
    const locations = this.load();
    return Object.keys(locations).length;
  }

  /**
   * Clear all saved locations
   */
  clear(): void {
    // Load first so clear() refuses an unreadable file like every other operation.
    this.load();
    this.save({});
    logger.info('Cleared all saved locations');
  }

  /**
   * Get the storage file path
   */
  getStorePath(): string {
    return this.storePath;
  }
}
