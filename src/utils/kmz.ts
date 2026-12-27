/**
 * A bounded reader for the one thing this server needs from a zip archive:
 * the text of its first entry with a given suffix. Built for NHC's
 * forecast-cone KMZs, which are one-entry zips (Deflate) of plain KML,
 * 8–19 KB on the wire; DWD's station files (`.txt`, about 1 KB) use it too.
 *
 * Zero I/O, zero logging, no dependency: bytes in, a string (or a thrown,
 * fixed message) out. The only import is Node's built-in `zlib`; nothing is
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
 * - At most `KMZ_MAX_ENTRIES` headers are scanned; the first entry whose name
 *   ends with the suffix (`.kml`, any case) is read and every other entry is skipped by its
 *   declared compressed size.
 * - The input is capped at `KMZ_MAX_COMPRESSED_BYTES` (the service's axios
 *   cap) and the inflated entry at `KMZ_MAX_INFLATED_BYTES`. The declared
 *   size is checked first, and `inflateRawSync`'s `maxOutputLength` enforces
 *   the cap during inflation, so a header that lies about its size still
 *   cannot make zlib allocate past it.
 * - The inflated length must equal the declared uncompressed size. CRC-32 is
 *   not checked (`zlib.crc32` needs Node 22.2; the engines floor is 18); the
 *   size check here and the XML validator downstream stand in for it.
 * - The entry must be valid UTF-8.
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
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let offset = 0;

  for (let index = 0; index < KMZ_MAX_ENTRIES; index++) {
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
        throw new Error(NO_KML);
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

    if (nameEndsWith(buf.subarray(nameStart, nameStart + nameLength), suffix)) {
      return readEntry(buf.subarray(dataStart, dataEnd), method, uncompressedSize);
    }
    offset = dataEnd;
  }

  throw new Error(NO_KML);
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

/** Decode one entry's data to text, enforcing the size rules. */
function readEntry(data: Uint8Array, method: number, uncompressedSize: number): string {
  if (uncompressedSize > KMZ_MAX_INFLATED_BYTES) {
    throw new Error(TOO_LARGE);
  }

  let bytes: Uint8Array;
  if (method === METHOD_STORED) {
    bytes = data;
  } else {
    try {
      bytes = inflateRawSync(data, { maxOutputLength: KMZ_MAX_INFLATED_BYTES });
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

  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Error(MALFORMED);
  }
}
