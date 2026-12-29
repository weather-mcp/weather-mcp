/**
 * A bounded reader for the two things this server needs from a zip archive:
 * the text of its first entry with a given suffix (`readFirstZipEntry`), and
 * the bytes of several entries under limits of the caller (`readZipEntries`).
 * Built for NHC's forecast-cone KMZs, which are one-entry zips (Deflate) of
 * plain KML, 8–19 KB on the wire; DWD's current station files (`.txt`, about
 * 1 KB) use the first too, and its station history files the second. Both use
 * one walk (`localEntries`) and one set of rules.
 *
 * Zero I/O, zero logging, no dependency: bytes in, a string or bytes (or a
 * thrown, fixed message) out. The only import is Node's built-in `zlib`; nothing is
 * ever written to disk, so an entry name (`../../evil.kml`) is inert — it is
 * matched by suffix and never used as a path.
 *
 * The archive is untrusted binary input, so every rule here refuses rather
 * than guesses:
 * - Local file headers are walked from offset 0. The central directory is
 *   never read; reaching it (or the end-of-central-directory record) simply
 *   ends the walk. A split or multi-disk archive starts with a different
 *   signature, so it is refused as malformed.
 * - Every header walked must be plain: no encryption (general-purpose bit
 *   0), no trailing data descriptor (bit 3 — the sizes in the header would
 *   be zero, so the entry could be neither skipped nor read), no ZIP64
 *   sentinel (`0xFFFFFFFF`) in either size, and a method of 0 (stored) or 8
 *   (Deflate).
 * - A header, a name, an extra field or a data block that runs past the end
 *   of the buffer is malformed.
 * - The first reader scans at most `KMZ_MAX_ENTRIES` headers; the first entry
 *   whose name ends with the suffix (`.kml`, any case) is read and every other
 *   entry is skipped by its declared compressed size. The second walks to the
 *   central directory and refuses an archive with more entries than its limit.
 * - For the first reader the input is capped at `KMZ_MAX_COMPRESSED_BYTES`
 *   (the service's axios cap) and the inflated entry at
 *   `KMZ_MAX_INFLATED_BYTES`; the caller of the second gives both limits, and
 *   the inflated one counts for all wanted entries together. The declared
 *   size is checked first, and `inflateRawSync`'s `maxOutputLength` enforces
 *   the cap during inflation, so a header that lies about its size still
 *   cannot make zlib allocate past it.
 * - The inflated length must equal the declared uncompressed size. CRC-32 is
 *   not checked (`zlib.crc32` needs Node 22.2; the engines floor is 18); the
 *   size check here and the XML validator downstream stand in for it.
 * - For the first reader the entry must be valid UTF-8; the second decodes nothing.
 *
 * Every thrown message is one of four fixed strings — never a name, a size
 * or a zlib message — so a hostile archive cannot put its own text into a
 * log or a tool result.
 */

import { inflateRawSync } from 'node:zlib';

/** Largest archive accepted, in bytes (equal to the NHC service's response cap). */
export const KMZ_MAX_COMPRESSED_BYTES = 1024 * 1024;

/** Largest inflated KML entry accepted, in bytes. */
export const KMZ_MAX_INFLATED_BYTES = 4 * 1024 * 1024;

/** Most local file headers scanned before giving up on finding a KML entry. */
export const KMZ_MAX_ENTRIES = 16;

const MALFORMED = 'KMZ archive is malformed';
const UNSUPPORTED = 'KMZ entry uses an unsupported format';
const TOO_LARGE = 'KMZ entry is too large';
const NO_KML = 'KMZ archive has no KML entry';

const LOCAL_FILE_HEADER_SIGNATURE = 0x04034b50;
const CENTRAL_DIRECTORY_SIGNATURE = 0x02014b50;
const END_OF_CENTRAL_DIRECTORY_SIGNATURE = 0x06054b50;
const LOCAL_FILE_HEADER_LENGTH = 30;
const FLAG_ENCRYPTED = 0x0001;
const FLAG_DATA_DESCRIPTOR = 0x0008;
const METHOD_STORED = 0;
const METHOD_DEFLATE = 8;
const ZIP64_SENTINEL = 0xffffffff;

/**
 * Return the text of the first `.kml` entry of a KMZ archive.
 *
 * @throws Error with one of four fixed messages: `KMZ archive is malformed`,
 *   `KMZ entry uses an unsupported format`, `KMZ entry is too large`, or
 *   `KMZ archive has no KML entry`.
 */
export function readFirstKmlEntry(buf: Uint8Array): string {
  return readFirstZipEntry(buf, '.kml');
}

/**
 * Return the text of the first entry whose name ends with `suffix`, under the
 * same rules and with the same four fixed messages, which name a KMZ whatever
 * the archive is. A caller with another kind of archive catches them and
 * throws its own text.
 *
 * @param suffix ASCII, lower case, with its dot, such as `.txt`.
 */
export function readFirstZipEntry(buf: Uint8Array, suffix: string): string {
  if (buf.length > KMZ_MAX_COMPRESSED_BYTES) {
    throw new Error(TOO_LARGE);
  }
  let scanned = 0;
  for (const entry of localEntries(buf)) {
    if (nameEndsWith(entry.name, suffix)) {
      return utf8Of(readEntry(entry, KMZ_MAX_INFLATED_BYTES));
    }
    scanned += 1;
    if (scanned === KMZ_MAX_ENTRIES) break;
  }
  throw new Error(NO_KML);
}

/** What `readZipEntries` accepts. */
export interface ZipLimits {
  /** Largest archive, in bytes. */
  maxCompressedBytes: number;
  /** Largest size of all wanted entries together, in bytes. */
  maxInflatedBytes: number;
  /** Most entries of the archive, wanted or not. */
  maxEntries: number;
}

/**
 * Return the bytes of every entry whose name is wanted, by name, under the same rules and with the first three of the
 * fixed messages. Nothing is decoded. An archive with no wanted entry gives an empty map: the caller decides.
 *
 * The walk goes on to the central directory (or the end record), so an archive that is cut before it is malformed.
 * Two wanted entries of one name are malformed too, because nothing says which of them holds.
 *
 * @param wanted Gets the raw name, one character for each byte. It may be called for a name that is no valid path.
 */
export function readZipEntries(
  buf: Uint8Array,
  wanted: (name: string) => boolean,
  { maxCompressedBytes, maxInflatedBytes, maxEntries }: ZipLimits
): Map<string, Uint8Array> {
  if (buf.length > maxCompressedBytes) {
    throw new Error(TOO_LARGE);
  }
  const found = new Map<string, Uint8Array>();
  let scanned = 0;
  let room = maxInflatedBytes;
  for (const entry of localEntries(buf)) {
    scanned += 1;
    if (scanned > maxEntries) {
      throw new Error(TOO_LARGE);
    }
    const name = Array.from(entry.name, (byte) => String.fromCharCode(byte)).join('');
    if (!wanted(name)) continue;
    if (found.has(name)) {
      throw new Error(MALFORMED);
    }
    const bytes = readEntry(entry, room);
    room -= bytes.length;
    found.set(name, bytes);
  }
  return found;
}

/** One entry as its local header declares it. */
interface LocalEntry {
  name: Uint8Array;
  data: Uint8Array;
  method: number;
  uncompressedSize: number;
}

/** The entries in their order, each header tested when it is reached. It ends at the central directory or the end record. */
function* localEntries(buf: Uint8Array): Generator<LocalEntry, void, undefined> {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let offset = 0;

  for (;;) {
    if (offset + 4 > buf.length) {
      throw new Error(MALFORMED);
    }
    const signature = view.getUint32(offset, true);
    if (signature !== LOCAL_FILE_HEADER_SIGNATURE) {
      // The central directory, or the end record of an empty archive, means
      // there are no more entries.
      if (
        signature === CENTRAL_DIRECTORY_SIGNATURE ||
        signature === END_OF_CENTRAL_DIRECTORY_SIGNATURE
      ) {
        return;
      }
      throw new Error(MALFORMED);
    }
    if (offset + LOCAL_FILE_HEADER_LENGTH > buf.length) {
      throw new Error(MALFORMED);
    }

    const flags = view.getUint16(offset + 6, true);
    const method = view.getUint16(offset + 8, true);
    const compressedSize = view.getUint32(offset + 18, true);
    const uncompressedSize = view.getUint32(offset + 22, true);
    const nameLength = view.getUint16(offset + 26, true);
    const extraLength = view.getUint16(offset + 28, true);

    if (
      (flags & FLAG_ENCRYPTED) !== 0 ||
      (flags & FLAG_DATA_DESCRIPTOR) !== 0 ||
      compressedSize === ZIP64_SENTINEL ||
      uncompressedSize === ZIP64_SENTINEL ||
      (method !== METHOD_STORED && method !== METHOD_DEFLATE)
    ) {
      throw new Error(UNSUPPORTED);
    }

    const nameStart = offset + LOCAL_FILE_HEADER_LENGTH;
    const dataStart = nameStart + nameLength + extraLength;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > buf.length) {
      throw new Error(MALFORMED);
    }

    yield {
      name: buf.subarray(nameStart, nameStart + nameLength),
      data: buf.subarray(dataStart, dataEnd),
      method,
      uncompressedSize
    };
    offset = dataEnd;
  }
}

/** True when the raw entry name ends with `suffix`, compared case-insensitively. */
function nameEndsWith(name: Uint8Array, suffix: string): boolean {
  if (name.length < suffix.length) {
    return false;
  }
  // Only the ASCII suffix matters, so the name's own encoding (CP437 or
  // UTF-8, per bit 11) never needs decoding.
  let ending = '';
  for (let i = name.length - suffix.length; i < name.length; i++) {
    ending += String.fromCharCode(name[i] ?? 0);
  }
  return ending.toLowerCase() === suffix;
}

/** One entry's inflated data, enforcing the size rules. */
function readEntry({ data, method, uncompressedSize }: LocalEntry, maxInflatedBytes: number): Uint8Array {
  if (uncompressedSize > maxInflatedBytes) {
    throw new Error(TOO_LARGE);
  }

  let bytes: Uint8Array;
  if (method === METHOD_STORED) {
    bytes = data;
  } else {
    try {
      // zlib refuses a limit of 0, which is left when the entries before filled the room exactly.
      bytes = inflateRawSync(data, { maxOutputLength: Math.max(1, maxInflatedBytes) });
    } catch (error) {
      if (
        error instanceof RangeError &&
        (error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE'
      ) {
        throw new Error(TOO_LARGE);
      }
      throw new Error(MALFORMED);
    }
  }

  if (bytes.length !== uncompressedSize) {
    throw new Error(MALFORMED);
  }
  return bytes;
}

function utf8Of(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Error(MALFORMED);
  }
}
