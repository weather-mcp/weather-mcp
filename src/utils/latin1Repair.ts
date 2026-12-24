/**
 * UTF-8 text from a file that holds some Latin-1 bytes.
 *
 * SMN Argentina's heat warnings declare UTF-8, but a capital `Ñ` in an area name is the single byte `0xD1`,
 * which is not valid UTF-8. A plain decoder prints U+FFFD there.
 *
 * - **Each broken byte is repaired alone, not the whole file.** The same feed sends correct UTF-8 in other
 *   files. With the whole file read as Latin-1, one broken byte would turn every `á` into `Ã¡`. So the
 *   text can differ from a plain UTF-8 decode only where that prints U+FFFD.
 * - **A stray byte `0x80` to `0x9F` stays U+FFFD.** Latin-1 has control characters there and Windows-1252 has
 *   quotes and dashes. The byte does not say which one is meant, so this module does not guess.
 * - **A stray byte `0xA0` stays U+FFFD too.** As Latin-1 it is a no-break space, and the CAP parsers split
 *   references and polygon points at white space. A repair there could cut one broken reference in two, and
 *   the first part could then cancel another warning. No other byte above it is white space.
 * - **The limit:** two stray bytes that together form a valid UTF-8 sequence are read as that sequence.
 *   Nothing in the bytes tells the two cases apart.
 *
 * Pure: no I/O, no import, and the input is never changed.
 */

const REPLACEMENT = '\uFFFD';

/**
 * The length of the well-formed UTF-8 sequence that starts at `i`, or 0 (Unicode table 3-7). The second
 * byte has a narrower range after `E0`, `ED`, `F0` and `F4`, which refuses overlong forms, surrogates and
 * values above U+10FFFF. A read past the end is `undefined`, which is in no range.
 */
function sequenceLength(bytes: Uint8Array, i: number): number {
  const first = bytes[i];
  if (first <= 0x7f) return 1;

  let length: number;
  if (first >= 0xc2 && first <= 0xdf) length = 2;
  else if (first >= 0xe0 && first <= 0xef) length = 3;
  else if (first >= 0xf0 && first <= 0xf4) length = 4;
  else return 0;

  const low = first === 0xe0 ? 0xa0 : first === 0xf0 ? 0x90 : 0x80;
  const high = first === 0xed ? 0x9f : first === 0xf4 ? 0x8f : 0xbf;
  const second = bytes[i + 1];
  if (!(second >= low && second <= high)) return 0;
  for (let k = 2; k < length; k++) {
    const next = bytes[i + k];
    if (!(next >= 0x80 && next <= 0xbf)) return 0;
  }
  return length;
}

/**
 * UTF-8 text, with each byte that is not part of a valid UTF-8 sequence read as Latin-1. One leading byte
 * order mark is removed.
 *
 * After a sequence that fails, only its first byte is stray, and the walk goes on at the next byte. A
 * repair writes only U+00A1 to U+00FF or U+FFFD, so it can make no control character, no white space and no markup.
 */
export function decodeUtf8WithLatin1Bytes(bytes: Uint8Array): string {
  const decoder = new TextDecoder('utf-8');
  const plain = decoder.decode(bytes);
  if (!plain.includes(REPLACEMENT)) return plain;

  // The longest repair writes 3 bytes for 1.
  const repaired = new Uint8Array(bytes.length * 3);
  let size = 0;
  let i = 0;
  while (i < bytes.length) {
    const length = sequenceLength(bytes, i);
    if (length > 0) {
      for (let k = 0; k < length; k++) repaired[size++] = bytes[i + k];
      i += length;
      continue;
    }
    const stray = bytes[i];
    if (stray > 0xa0) {
      repaired[size++] = 0xc0 | (stray >> 6);
      repaired[size++] = 0x80 | (stray & 0x3f);
    } else {
      repaired[size++] = 0xef;
      repaired[size++] = 0xbf;
      repaired[size++] = 0xbd;
    }
    i += 1;
  }
  return decoder.decode(repaired.subarray(0, size));
}
