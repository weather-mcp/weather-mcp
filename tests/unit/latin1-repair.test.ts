/**
 * `decodeUtf8WithLatin1Bytes`: each byte that is not valid UTF-8 is read as Latin-1, and nothing else
 * changes. Inputs are byte numbers, and the characters that an editor could change or hide are escapes.
 */

import { describe, it, expect } from 'vitest';
import { decodeUtf8WithLatin1Bytes } from '../../src/utils/latin1Repair.js';

/** Bytes from numbers and ASCII text. */
function bytes(...parts: Array<number | string>): Uint8Array {
  return Uint8Array.from(
    parts.flatMap(part => (typeof part === 'number' ? [part] : [...part].map(c => c.charCodeAt(0))))
  );
}

const decode = (...parts: Array<number | string>): string => decodeUtf8WithLatin1Bytes(bytes(...parts));

describe('decodeUtf8WithLatin1Bytes', () => {
  it('reads the two place names that SMN sent on 2026-12-24', () => {
    expect(decode(0x41, 0xd1, 0x61, 0x74, 0x75, 0x79, 0x61)).toBe('A\u00D1atuya');
    expect(decode('Roque Saenz Pe', 0xd1, 'a y alrededores')).toBe('Roque Saenz Pe\u00D1a y alrededores');
  });

  it('keeps a correct character in a text that also has a broken byte', () => {
    expect(decode(0xc3, 0xa1, ' y ', 0xd1, 'a')).toBe('\u00E1 y \u00D1a');
    expect(decode(0xd1, ' y ', 0xc3, 0xa1)).toBe('\u00D1 y \u00E1');
    expect(decode(0xc3, 0xa1, 0xd1, 'a')).toBe('\u00E1\u00D1a');
    expect(decode(0xd1, 0xc3, 0xa1)).toBe('\u00D1\u00E1');
  });

  it('reads a broken byte alone, at the end and twice in a row', () => {
    expect(decode(0xd1)).toBe('\u00D1');
    expect(decode('A', 0xd1)).toBe('A\u00D1');
    expect(decode(0xd1, 0xd1)).toBe('\u00D1\u00D1');
  });

  it('does not guess at a stray byte from 0x80 to 0x9F', () => {
    for (const stray of [0x80, 0x92, 0x9f]) {
      expect(decode('a', stray, 'b')).toBe('a\uFFFDb');
      expect(decode(stray)).toBe('\uFFFD');
    }
    expect(decode(0xff)).toBe('\u00FF');
  });

  it('makes no white space: a stray 0xA0 stays, and a correct no-break space is kept', () => {
    expect(decode('a', 0xa0, 'b')).toBe('a\uFFFDb');
    expect(decode('a', 0xa1, 'b')).toBe('a\u00A1b');
    expect(decode('a', 0xc2, 0xa0, 'b', 0xd1)).toBe('a\u00A0b\u00D1');
    for (let stray = 0x80; stray <= 0xff; stray++) expect(decode(stray)).not.toMatch(/\s/);
  });

  it('keeps a replacement character that the publisher sent', () => {
    expect(decode('a', 0xef, 0xbf, 0xbd, 'b')).toBe('a\uFFFDb');
    expect(decode(0xef, 0xbf, 0xbd, 0xd1)).toBe('\uFFFD\u00D1');
    expect(decode(0xd1, 0xef, 0xbf, 0xbd)).toBe('\u00D1\uFFFD');
  });

  it('keeps characters of 2, 3 and 4 bytes beside a broken byte', () => {
    const characters: Array<[number[], string]> = [
      [[0xc2, 0xb0], '\u00B0'],
      [[0xe2, 0x82, 0xac], '\u20AC'],
      [[0xe0, 0xa4, 0x95], '\u0915'],
      [[0xed, 0x9f, 0xbf], '\uD7FF'],
      [[0xf0, 0x9f, 0x8c, 0xa9], '\u{1F329}'],
      [[0xf4, 0x8f, 0xbf, 0xbf], '\u{10FFFF}']
    ];
    for (const [sequence, text] of characters) {
      expect(decode(...sequence, 0xd1)).toBe(`${text}\u00D1`);
      expect(decode(0xd1, ...sequence)).toBe(`\u00D1${text}`);
    }
  });

  it('makes no markup and no surrogate from a sequence that UTF-8 forbids', () => {
    // An overlong slash, a surrogate, a value above U+10FFFF, and an overlong 3-byte and 4-byte form.
    expect(decode(0xc0, 0xaf)).toBe('\u00C0\u00AF');
    expect(decode(0xed, 0xa0, 0x80)).toBe('\u00ED\uFFFD\uFFFD');
    expect(decode(0xf4, 0x90, 0x80, 0x80)).toBe('\u00F4\uFFFD\uFFFD\uFFFD');
    expect(decode(0xe0, 0x80, 0xaf)).toBe('\u00E0\uFFFD\u00AF');
    expect(decode(0xf0, 0x80, 0x80, 0xaf)).toBe('\u00F0\uFFFD\uFFFD\u00AF');
  });

  it('reads on at the next byte after a sequence that is cut', () => {
    expect(decode(0xe1, 0x80, 0x41)).toBe('\u00E1\uFFFDA');
    expect(decode('a', 0xc3)).toBe('a\u00C3');
    expect(decode(0xe1, 0xc3, 0xa1)).toBe('\u00E1\u00E1');
  });

  it('removes one leading byte order mark, with and without a repair', () => {
    expect(decode(0xef, 0xbb, 0xbf, 'a')).toBe('a');
    expect(decode(0xef, 0xbb, 0xbf, 'a', 0xd1)).toBe('a\u00D1');
    expect(decode(0xef, 0xbb, 0xbf, 0xef, 0xbb, 0xbf, 'a')).toBe('\uFEFFa');
    expect(decode(0xef, 0xbb, 0xbf, 0xef, 0xbb, 0xbf, 0xd1)).toBe('\uFEFF\u00D1');
  });

  it('gives an empty text for no bytes', () => {
    expect(decodeUtf8WithLatin1Bytes(new Uint8Array(0))).toBe('');
  });

  it('reads only its own part of a larger buffer, and changes nothing in it', () => {
    const whole = Buffer.from([0x78, 0xd1, 0x41, 0xd1, 0x61, 0xd1, 0x78]);
    const before = [...whole];
    expect(decodeUtf8WithLatin1Bytes(whole.subarray(2, 5))).toBe('A\u00D1a');
    expect([...whole]).toEqual(before);
  });

  it('differs from a plain UTF-8 decode only where that prints a replacement character', () => {
    const strict = new TextDecoder('utf-8', { fatal: true });
    const plain = new TextDecoder('utf-8');
    const failures: string[] = [];
    let valid = 0;
    let broken = 0;
    for (let first = 0; first <= 0xff; first++) {
      for (let second = 0; second <= 0xff; second++) {
        const input = Uint8Array.of(0x61, first, second, 0x7a);
        const text = decodeUtf8WithLatin1Bytes(input);
        let expected: string | undefined;
        try {
          expected = strict.decode(input);
        } catch {
          expected = undefined;
        }
        let ok: boolean;
        if (expected !== undefined) {
          valid += 1;
          ok = text === expected;
        } else {
          broken += 1;
          const pattern = plain
            .decode(input)
            .split(/\uFFFD+/)
            .map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
            .join('[\\u00A1-\\u00FF\\uFFFD]+');
          ok = new RegExp(`^${pattern}$`).test(text);
        }
        if (!ok) failures.push(`${first.toString(16)} ${second.toString(16)}`);
      }
    }
    expect(failures).toEqual([]);
    // 128 x 128 pairs of ASCII, and 30 first bytes with 64 second ones.
    expect([valid, broken]).toEqual([128 * 128 + 30 * 64, 65536 - 128 * 128 - 30 * 64]);
  });
});
