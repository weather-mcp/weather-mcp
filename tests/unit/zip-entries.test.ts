/**
 * `readZipEntries` (`src/utils/kmz.ts`): several entries of one archive under the caller's limits. The archives are
 * built here, but for one real station file of DWD (recorded on 2026-12-28, Deflate, with a central directory).
 */

import { readFileSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { readZipEntries, type ZipLimits } from '../../src/utils/kmz.js';

const MALFORMED = 'KMZ archive is malformed';
const UNSUPPORTED = 'KMZ entry uses an unsupported format';
const TOO_LARGE = 'KMZ entry is too large';

const WIDE: ZipLimits = { maxCompressedBytes: 1_000_000, maxInflatedBytes: 1_000_000, maxEntries: 64 };
const REAL = new Uint8Array(readFileSync(new URL('../fixtures/dwd-daily/recent-00011.zip', import.meta.url)));

interface Spec {
  name: string;
  content: string;
  stored?: boolean;
  flags?: number;
  compressedSize?: number;
  uncompressedSize?: number;
}

/** Local headers and data, then a directory signature (`end: false` leaves it out). */
function zip(entries: Spec[], end = true): Uint8Array {
  const parts: Buffer[] = [];
  for (const { name, content, stored = false, flags = 0, compressedSize, uncompressedSize } of entries) {
    const plain = Buffer.from(content, 'latin1');
    const data = stored ? plain : deflateRawSync(plain);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(flags, 6);
    header.writeUInt16LE(stored ? 0 : 8, 8);
    header.writeUInt32LE(compressedSize ?? data.length, 18);
    header.writeUInt32LE(uncompressedSize ?? plain.length, 22);
    header.writeUInt16LE(name.length, 26);
    parts.push(header, Buffer.from(name, 'latin1'), data);
  }
  if (end) {
    const directory = Buffer.alloc(46);
    directory.writeUInt32LE(0x02014b50, 0);
    parts.push(directory);
  }
  return new Uint8Array(Buffer.concat(parts));
}

const texts = (found: Map<string, Uint8Array>): Record<string, string> =>
  Object.fromEntries([...found].map(([name, bytes]) => [name, Buffer.from(bytes).toString('latin1')]));
const all = (): boolean => true;
const failure = (read: () => unknown): string => {
  try {
    read();
  } catch (error) {
    return (error as Error).message;
  }
  return 'no error';
};

describe('readZipEntries', () => {
  it.each([[false], [true]])('gives the three wanted of ten, wherever they stand (stored: %s)', (stored) => {
    const entries = Array.from({ length: 10 }, (_, i) => ({ name: `e${i}.txt`, content: `text ${i}`, stored }));
    const wanted = new Set(['e9.txt', 'e0.txt', 'e4.txt']);
    const expected = { 'e0.txt': 'text 0', 'e4.txt': 'text 4', 'e9.txt': 'text 9' };
    expect(texts(readZipEntries(zip(entries), (name) => wanted.has(name), WIDE))).toEqual(expected);
    expect(texts(readZipEntries(zip([...entries].reverse()), (name) => wanted.has(name), WIDE))).toEqual(expected);
  });

  it('gives an empty map when none is wanted, and for an archive with an end record only', () => {
    expect(readZipEntries(zip([{ name: 'a', content: 'x' }]), () => false, WIDE).size).toBe(0);
    const empty = Buffer.alloc(22);
    empty.writeUInt32LE(0x06054b50, 0);
    expect(readZipEntries(empty, all, WIDE).size).toBe(0);
  });

  it('gives the name as one character for each byte, and decodes nothing', () => {
    const found = readZipEntries(zip([{ name: 'K\xf6ln/../x', content: '\xe4\x80' }]), all, WIDE);
    expect([...found.keys()]).toEqual(['K\xf6ln/../x']);
    expect([...(found.get('K\xf6ln/../x') ?? [])]).toEqual([0xe4, 0x80]);
  });

  it('reads the 64th entry and refuses an archive with a 65th, wanted or not', () => {
    const many = (count: number): Uint8Array => zip(Array.from({ length: count }, (_, i) => ({ name: `e${i}`, content: `${i}` })));
    const last = (name: string): boolean => name === 'e63';
    expect(texts(readZipEntries(many(64), last, WIDE))).toEqual({ e63: '63' });
    expect(failure(() => readZipEntries(many(65), last, WIDE))).toBe(TOO_LARGE);
  });

  it('takes exactly the size of the archive that is allowed, and no byte more', () => {
    const archive = zip([{ name: 'a', content: 'x' }]);
    const read = (maxCompressedBytes: number) => (): unknown => readZipEntries(archive, all, { ...WIDE, maxCompressedBytes });
    expect(failure(read(archive.length))).toBe('no error');
    expect(failure(read(archive.length - 1))).toBe(TOO_LARGE);
  });

  it.each([[false], [true]])('counts the inflated limit for all wanted entries together (stored: %s)', (stored) => {
    const archive = zip([
      { name: 'a', content: 'x'.repeat(600), stored },
      { name: 'skipped', content: 'x'.repeat(5_000), stored },
      { name: 'b', content: 'y'.repeat(400), stored },
      { name: 'empty', content: '', stored }
    ]);
    const read = (maxInflatedBytes: number) => (): Map<string, Uint8Array> =>
      readZipEntries(archive, (name) => name !== 'skipped', { ...WIDE, maxInflatedBytes });
    expect([...read(1_000)().values()].map((bytes) => bytes.length)).toEqual([600, 400, 0]);
    expect(failure(read(999))).toBe(TOO_LARGE);
  });

  it('refuses an entry whose header lies about its size', () => {
    const lie = (uncompressedSize: number, maxInflatedBytes = 1_000) => (): unknown =>
      readZipEntries(zip([{ name: 'a', content: 'x'.repeat(900), uncompressedSize }]), all, { ...WIDE, maxInflatedBytes });
    expect(failure(lie(10))).toBe(MALFORMED);
    expect(failure(lie(901))).toBe(MALFORMED);
    // The declared size fits, and the data would inflate past the limit.
    expect(failure(lie(10, 500))).toBe(TOO_LARGE);
  });

  it('refuses two wanted entries of one name, and not two that nobody wants', () => {
    const archive = zip([{ name: 'a', content: '1' }, { name: 'b', content: '2' }, { name: 'a', content: '1' }]);
    expect(failure(() => readZipEntries(archive, all, WIDE))).toBe(MALFORMED);
    expect(texts(readZipEntries(archive, (name) => name === 'b', WIDE))).toEqual({ b: '2' });
  });

  it.each<[string, Partial<Spec>]>([
    ['an encrypted entry', { flags: 1 }],
    ['an entry with a data descriptor', { flags: 8 }],
    ['a ZIP64 entry, by its compressed size', { compressedSize: 0xffffffff }],
    ['a ZIP64 entry, by its plain size', { uncompressedSize: 0xffffffff }]
  ])('refuses %s, also when it is not wanted and stands last', (_name, spec) => {
    const archive = zip([{ name: 'a', content: '1' }, { name: 'b', content: '2', ...spec }]);
    expect(failure(() => readZipEntries(archive, (name) => name === 'a', WIDE))).toBe(UNSUPPORTED);
  });

  it('refuses an archive that ends before a directory, although every wanted entry is there', () => {
    expect(failure(() => readZipEntries(zip([{ name: 'a', content: '1' }], false), all, WIDE))).toBe(MALFORMED);
    expect(failure(() => readZipEntries(new Uint8Array(0), all, WIDE))).toBe(MALFORMED);
  });
});

describe('readZipEntries over a real station file', () => {
  /** The central directory starts here. Nothing after its signature is read. */
  const DIRECTORY = 9_589;
  const read = (length: number): Record<string, string> => texts(readZipEntries(REAL.subarray(0, length), all, WIDE));

  it('reads all of its entries', () => {
    const whole = read(REAL.length);
    expect(Object.keys(whole)).toHaveLength(10);
    const product = Object.keys(whole).find((name) => name.startsWith('produkt_klima_tag_'));
    expect(whole[product ?? '']).toMatch(/^STATIONS_ID;MESS_DATUM;/);
  });

  it('cut at every 97th byte, it gives a fixed text, or the whole entries once the directory has begun', () => {
    const whole = read(REAL.length);
    let refused = 0;
    let given = 0;
    for (let length = 0; length < REAL.length; length += 97) {
      if (length < DIRECTORY + 4) {
        expect(failure(() => read(length))).toBe(MALFORMED);
        refused += 1;
      } else {
        expect(read(length)).toEqual(whole);
        given += 1;
      }
    }
    expect([refused, given].every((count) => count > 5)).toBe(true);
  });
});
