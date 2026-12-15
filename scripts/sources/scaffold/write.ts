import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeSync,
} from 'fs';
import { createHash, randomBytes } from 'crypto';
import { basename, dirname, join, resolve, sep } from 'path';
import { CANDIDATE_ID_MAX_CHARS, CANDIDATE_ID_PATTERN } from './input.js';

/**
 * Writes one candidate set of `sources:add`, all or nothing. Synchronous, so nothing runs between
 * the check of what is there and the write (G20).
 *
 * - The target is refused when it is, or is inside, a protected folder of the repository. Both the
 *   resolved and the real path are compared, against both the resolved and the real folder.
 * - The files go to a temp folder beside the target, then one `rename` puts them in place. A
 *   replacement moves the old set aside first, because `rename` does not replace a folder that
 *   has files in it.
 * - An existing set is replaced only when every entry in it is listed in its `.scaffold-manifest`
 *   and still has the listed hash. Anything else is manual work: the run is refused and names it.
 *
 * Every failure is a `ScaffoldError`. Its message holds a path and a fixed sentence, never the
 * text of a library error or of a file.
 */

export const SCAFFOLD_MANIFEST_NAME = '.scaffold-manifest';
export const SCAFFOLD_MANIFEST_FORMAT = 'weather-source-candidate-manifest';
export const SCAFFOLD_MANIFEST_VERSION = 1;
/** The most bytes read from, or written to, one entry of a candidate set (G81, G235). */
export const SCAFFOLD_ENTRY_MAX_BYTES = 1024 * 1024;
/** Folders of the repository that a candidate is never written into, or beside, inside. */
export const PROTECTED_FOLDERS = ['src', 'tests', 'scripts', '.devdocs', 'dist'] as const;

export const SCAFFOLD_ERROR_KINDS = [
  'bad-id',
  'bad-name',
  'protected',
  'dangling-link',
  'unreadable',
  'not-a-folder',
  'no-manifest',
  'damaged-manifest',
  'manual-work',
  'too-large',
  'write-failed',
] as const;
export type ScaffoldErrorKind = (typeof SCAFFOLD_ERROR_KINDS)[number];

export class ScaffoldError extends Error {
  constructor(
    readonly kind: ScaffoldErrorKind,
    message: string
  ) {
    super(message);
    this.name = 'ScaffoldError';
  }
}

export type WriteOutcome = 'written' | 'replaced' | 'unchanged';

export interface WriteResult {
  readonly outcome: WriteOutcome;
  /** The candidate folder, resolved. */
  readonly candidateDir: string;
  /**
   * The folder that still holds the old set when it could not be removed after a good
   * replacement. The new set is in place. `null` when nothing was left.
   */
  readonly leftover: string | null;
}

export interface TargetInput {
  /** The repository root. */
  readonly root: string;
  /** The folder that holds candidate folders. */
  readonly out: string;
  readonly productId: string;
}

export interface WriteInput extends TargetInput {
  /** File name to text. Each name is a plain base name. */
  readonly files: ReadonlyMap<string, string>;
}

const errnoCode = (error: unknown): string | undefined => {
  if (typeof error !== 'object' || error === null) return undefined;
  const code: unknown = Object.getOwnPropertyDescriptor(error, 'code')?.value;
  return typeof code === 'string' ? code : undefined;
};

const ownField = (value: object, key: string): unknown => Object.getOwnPropertyDescriptor(value, key)?.value;

/**
 * A plain base name: not empty, not `.` or `..`, no `/`, `\` or NUL, and not the manifest's own
 * name. Both the generator's names and every name a manifest lists pass this before any join.
 */
export function isPlainEntryName(name: unknown): name is string {
  return (
    typeof name === 'string' &&
    name.length > 0 &&
    name !== '.' &&
    name !== '..' &&
    name !== SCAFFOLD_MANIFEST_NAME &&
    !name.includes('/') &&
    !name.includes('\\') &&
    !name.includes('\0')
  );
}

function checkId(productId: unknown): string {
  if (
    typeof productId !== 'string' ||
    productId.length > CANDIDATE_ID_MAX_CHARS ||
    !CANDIDATE_ID_PATTERN.test(productId)
  ) {
    throw new ScaffoldError(
      'bad-id',
      'The product ID is not lower-case letters and digits in parts joined by single hyphens. Nothing was written.'
    );
  }
  return productId;
}

/**
 * The real path of `path`, which need not exist: the real path of the nearest entry that `lstat`
 * finds, plus the rest. A dangling link on the way is refused, not read as absent (G101).
 */
function realPathOf(path: string, shown: string): string {
  const rest: string[] = [];
  let at = path;
  for (;;) {
    try {
      lstatSync(at);
      break;
    } catch (error) {
      if (errnoCode(error) !== 'ENOENT') {
        throw new ScaffoldError('unreadable', `The folder ${shown} cannot be read.`);
      }
    }
    const parent = dirname(at);
    if (parent === at) {
      throw new ScaffoldError('unreadable', `The folder ${shown} cannot be read.`);
    }
    rest.unshift(basename(at));
    at = parent;
  }
  let real: string;
  try {
    real = realpathSync(at);
  } catch (error) {
    if (errnoCode(error) === 'ENOENT') {
      throw new ScaffoldError(
        'dangling-link',
        `The path ${shown} goes through a link whose target does not exist. Nothing was written.`
      );
    }
    throw new ScaffoldError('unreadable', `The folder ${shown} cannot be read.`);
  }
  return join(real, ...rest);
}

/** The real path of a protected folder, or `undefined` when it has none (absent, or a dangling link). */
function realOrNone(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}

/** `path` is `folder`, or inside it, by whole path parts. */
function isInside(path: string, folder: string): boolean {
  return path === folder || path.startsWith(folder.endsWith(sep) ? folder : `${folder}${sep}`);
}

/**
 * Checks where a candidate would go, and writes nothing. Returns the candidate folder, resolved.
 * Refuses an ID that is not the candidate ID shape, a path through a dangling link, and an `out`
 * or candidate folder that is, or is inside, a protected folder of `root`.
 */
export function checkTarget({ root, out, productId }: TargetInput): string {
  const id = checkId(productId);
  const rootResolved = resolve(root);
  const outResolved = resolve(out);
  const candidateResolved = join(outResolved, id);

  const paths = [
    outResolved,
    realPathOf(outResolved, out),
    candidateResolved,
    realPathOf(candidateResolved, candidateResolved),
  ];
  const rootReal = realOrNone(rootResolved);
  for (const name of PROTECTED_FOLDERS) {
    const folders = [join(rootResolved, name)];
    if (rootReal !== undefined) folders.push(join(rootReal, name));
    const real = realOrNone(join(rootResolved, name));
    if (real !== undefined) folders.push(real);
    for (const folder of folders) {
      if (paths.some(path => isInside(path, folder))) {
        throw new ScaffoldError(
          'protected',
          `The folder ${out} would put the candidate inside the repository's ${name} folder. Nothing was written.`
        );
      }
    }
  }
  return candidateResolved;
}

// ---------------------------------------------------------------------------------------------
// Reading what is there
// ---------------------------------------------------------------------------------------------

type Read = { readonly ok: true; readonly bytes: Buffer } | { readonly ok: false; readonly why: string };

/** At most the entry limit of a regular file, never through a link, and never blocking on a pipe (G235). */
function readEntry(path: string): Read {
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
  let fd: number;
  try {
    fd = openSync(path, flags);
  } catch (error) {
    return { ok: false, why: errnoCode(error) === 'ELOOP' ? 'is a link' : 'cannot be read' };
  }
  try {
    let isFile: boolean;
    try {
      isFile = fstatSync(fd).isFile();
    } catch {
      return { ok: false, why: 'cannot be read' };
    }
    if (!isFile) return { ok: false, why: 'is not a regular file' };
    // One byte past the limit, because the file may grow after any size check.
    const buf = Buffer.alloc(SCAFFOLD_ENTRY_MAX_BYTES + 1);
    let total = 0;
    try {
      while (total < buf.length) {
        const n = readSync(fd, buf, total, buf.length - total, null);
        if (!(n > 0)) break;
        total += n;
      }
    } catch {
      return { ok: false, why: 'cannot be read' };
    }
    if (total > SCAFFOLD_ENTRY_MAX_BYTES) return { ok: false, why: 'is larger than this command writes' };
    return { ok: true, bytes: buf.subarray(0, total) };
  } finally {
    try {
      closeSync(fd);
    } catch {
      // Nothing was written through it.
    }
  }
}

const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
const SHA256_PATTERN = /^[0-9a-f]{64}$/;

/** The manifest rows, name to hash. Every name is checked before any path is joined. */
function readManifest(dir: string): { readonly rows: ReadonlyMap<string, string>; readonly bytes: Buffer } {
  const path = join(dir, SCAFFOLD_MANIFEST_NAME);
  const damaged = (why: string): ScaffoldError =>
    new ScaffoldError(
      'damaged-manifest',
      `The manifest ${path} ${why}. The folder ${dir} is unchanged. Move it away to write a fresh candidate.`
    );
  const read = readEntry(path);
  if (!read.ok) throw damaged(read.why);
  let parsed: unknown;
  try {
    parsed = JSON.parse(read.bytes.toString('utf8')) as unknown;
  } catch {
    throw damaged('is not JSON');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw damaged('is not an object');
  if (ownField(parsed, 'format') !== SCAFFOLD_MANIFEST_FORMAT) throw damaged('is not a candidate manifest');
  if (ownField(parsed, 'version') !== SCAFFOLD_MANIFEST_VERSION) throw damaged('has a version this tool does not read');
  const list = ownField(parsed, 'files');
  if (!Array.isArray(list)) throw damaged('has no file list');
  const rows = new Map<string, string>();
  for (const row of list as unknown[]) {
    if (typeof row !== 'object' || row === null || Array.isArray(row)) throw damaged('has a row that is not an object');
    const name = ownField(row, 'name');
    const hash = ownField(row, 'sha256');
    // Before any join, rows whose file is gone included: a stored name never leaves the folder.
    if (!isPlainEntryName(name)) throw damaged('lists a name that is not a plain file name');
    if (rows.has(name)) throw damaged('lists a name twice');
    if (typeof hash !== 'string' || !SHA256_PATTERN.test(hash)) throw damaged('has a row with no SHA-256 hash');
    rows.set(name, hash);
  }
  return { rows, bytes: read.bytes };
}

type Existing =
  | { readonly state: 'absent' }
  | { readonly state: 'empty' }
  | {
      readonly state: 'set';
      /** Entries found in the folder and verified against the manifest. */
      readonly verified: readonly string[];
      /** Listed names whose file is gone. They are written again. */
      readonly missing: readonly string[];
      readonly manifestBytes: Buffer;
    };

function inspect(dir: string): Existing {
  try {
    const stat = lstatSync(dir);
    if (!stat.isDirectory()) {
      throw new ScaffoldError(
        'not-a-folder',
        `The candidate path ${dir} is not a plain folder. A link or a file is refused. Nothing was written.`
      );
    }
  } catch (error) {
    if (error instanceof ScaffoldError) throw error;
    if (errnoCode(error) === 'ENOENT') return { state: 'absent' };
    throw new ScaffoldError('unreadable', `The candidate folder ${dir} cannot be read.`);
  }
  let entries: string[];
  try {
    entries = readdirSync(dir).sort();
  } catch {
    throw new ScaffoldError('unreadable', `The candidate folder ${dir} cannot be read.`);
  }
  if (entries.length === 0) return { state: 'empty' };
  if (!entries.includes(SCAFFOLD_MANIFEST_NAME)) {
    throw new ScaffoldError(
      'no-manifest',
      `The folder ${dir} has no ${SCAFFOLD_MANIFEST_NAME}, so this command did not write it. Nothing was written.`
    );
  }
  const { rows, bytes } = readManifest(dir);
  const problems: string[] = [];
  const verified: string[] = [];
  for (const name of entries) {
    if (name === SCAFFOLD_MANIFEST_NAME) continue;
    const path = join(dir, name);
    const expected = rows.get(name);
    if (expected === undefined) {
      problems.push(`${path} is not listed in the manifest`);
      continue;
    }
    let isFile: boolean;
    try {
      isFile = lstatSync(path).isFile();
    } catch {
      problems.push(`${path} cannot be read`);
      continue;
    }
    if (!isFile) {
      problems.push(`${path} is not a regular file`);
      continue;
    }
    const read = readEntry(path);
    if (!read.ok) {
      problems.push(`${path} ${read.why}`);
      continue;
    }
    // Hash the bytes, not the decoded text (G81).
    if (sha256(read.bytes) !== expected) {
      problems.push(`${path} was changed after it was written`);
      continue;
    }
    verified.push(name);
  }
  if (problems.length > 0) {
    throw new ScaffoldError(
      'manual-work',
      `The candidate folder ${dir} holds work this command did not write: ${problems.join('; ')}. ` +
        'Nothing was written. Move that work away, or the folder, and run again.'
    );
  }
  const present = new Set(verified);
  const missing = [...rows.keys()].filter(name => !present.has(name)).sort();
  return { state: 'set', verified, missing, manifestBytes: bytes };
}

// ---------------------------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------------------------

function manifestText(buffers: ReadonlyMap<string, Buffer>): string {
  const files = [...buffers.keys()].sort().map(name => ({ name, sha256: sha256(buffers.get(name) ?? Buffer.alloc(0)) }));
  return `${JSON.stringify({ format: SCAFFOLD_MANIFEST_FORMAT, version: SCAFFOLD_MANIFEST_VERSION, files }, null, 2)}\n`;
}

/** Creates `path` with `wx`, writes every byte (G102), then fsyncs. */
function writeFileWhole(path: string, buf: Buffer): void {
  const fd = openSync(path, 'wx', 0o644);
  try {
    for (let off = 0; off < buf.length; ) {
      // A short write returns a smaller count and does not throw (G102).
      const n = writeSync(fd, buf, off, buf.length - off);
      if (!(n > 0)) throw new Error('no progress');
      off += n;
    }
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** Removes the named entries of a folder this command made, then the folder. Never recursive. */
function removeFolder(dir: string, names: readonly string[]): boolean {
  let clean = true;
  for (const name of names) {
    try {
      unlinkSync(join(dir, name));
    } catch (error) {
      // An entry that is already gone is the goal.
      if (errnoCode(error) !== 'ENOENT') clean = false;
    }
  }
  try {
    rmdirSync(dir);
  } catch (error) {
    if (errnoCode(error) !== 'ENOENT') clean = false;
  }
  return clean;
}

/**
 * Writes the candidate set for `productId` into `<out>/<productId>/`. `'unchanged'` touches
 * nothing. Any failure before the new set is in place leaves the old set as it was and no temp
 * folder.
 */
export function writeCandidate({ root, out, productId, files }: WriteInput): WriteResult {
  const dir = checkTarget({ root, out, productId });

  if (files.size === 0) {
    throw new ScaffoldError('bad-name', 'The candidate set has no files. Nothing was written.');
  }
  const buffers = new Map<string, Buffer>();
  for (const [name, text] of files) {
    if (!isPlainEntryName(name)) {
      throw new ScaffoldError('bad-name', 'A file of the candidate set has a name that is not a plain file name. Nothing was written.');
    }
    const buf = Buffer.from(text, 'utf8');
    // Bytes, not UTF-16 units (G81). Nothing is written that a rerun could not read back.
    if (buf.length > SCAFFOLD_ENTRY_MAX_BYTES) {
      throw new ScaffoldError(
        'too-large',
        `A file of the candidate set is larger than ${SCAFFOLD_ENTRY_MAX_BYTES} bytes. Nothing was written.`
      );
    }
    buffers.set(name, buf);
  }
  const manifest = Buffer.from(manifestText(buffers), 'utf8');

  const existing = inspect(dir);
  if (existing.state === 'set' && existing.missing.length === 0 && existing.manifestBytes.equals(manifest)) {
    // Every listed file is there with its hash, and the hashes are the new ones.
    return { outcome: 'unchanged', candidateDir: dir, leftover: null };
  }

  const outDir = dirname(dir);
  const writeFailed = (): ScaffoldError =>
    new ScaffoldError(
      'write-failed',
      existing.state === 'set'
        ? `The candidate ${dir} could not be written. The old set is unchanged.`
        : `The candidate ${dir} could not be written. Nothing was left behind.`
    );

  try {
    mkdirSync(outDir, { recursive: true });
  } catch {
    throw writeFailed();
  }
  let tmp: string;
  try {
    tmp = mkdtempSync(join(outDir, `.${productId}-`));
  } catch {
    throw writeFailed();
  }
  const written: string[] = [];
  try {
    for (const name of [...buffers.keys()].sort()) {
      written.push(name);
      writeFileWhole(join(tmp, name), buffers.get(name) ?? Buffer.alloc(0));
    }
    // The manifest last, so a folder with a manifest has every file in it.
    written.push(SCAFFOLD_MANIFEST_NAME);
    writeFileWhole(join(tmp, SCAFFOLD_MANIFEST_NAME), manifest);
  } catch {
    removeFolder(tmp, written);
    throw writeFailed();
  }

  if (existing.state !== 'set') {
    try {
      // An empty folder is replaced by the rename.
      renameSync(tmp, dir);
    } catch {
      removeFolder(tmp, written);
      throw writeFailed();
    }
    return { outcome: 'written', candidateDir: dir, leftover: null };
  }

  const old = join(outDir, `.${productId}-old-${randomBytes(6).toString('hex')}`);
  try {
    renameSync(dir, old);
  } catch {
    removeFolder(tmp, written);
    throw writeFailed();
  }
  try {
    renameSync(tmp, dir);
  } catch {
    removeFolder(tmp, written);
    try {
      renameSync(old, dir);
    } catch {
      throw new ScaffoldError(
        'write-failed',
        `The candidate ${dir} could not be written, and the old set could not be moved back. It is whole in ${old}.`
      );
    }
    throw writeFailed();
  }
  // The new set is in place. Remove only what step 2 found and verified, then the manifest.
  const clean = removeFolder(old, [...existing.verified, SCAFFOLD_MANIFEST_NAME]);
  return { outcome: 'replaced', candidateDir: dir, leftover: clean ? null : old };
}
