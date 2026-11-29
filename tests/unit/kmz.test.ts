/**
 * Tests for the bounded KMZ reader (`src/utils/kmz.ts`).
 *
 * The three `tests/fixtures/nhc-cone-*.kmz` files are real NHC forecast-cone
 * archives, fetched 2026-11-29 from `www.nhc.noaa.gov/storm_graphics/api/`
 * (the cone links of the 2024-09-27 Wayback capture of `CurrentStorms.json`:
 * Helene AL092024 016A, Isaac AL102024 006, John EP102024 018A). The reader
 * applies no recency rule, so the fixtures carry no clock (G67 does not bite).
 *
 * Every adversarial archive is built here by `buildZip`, from hand-packed
 * local file headers and `deflateRawSync`, rather than committed as a binary.
 */

import { readFileSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import { describe, it, expect } from 'vitest';
import {
  readFirstKmlEntry,
  KMZ_MAX_COMPRESSED_BYTES,
  KMZ_MAX_INFLATED_BYTES,
  KMZ_MAX_ENTRIES,
} from '../../src/utils/kmz.js';

const MALFORMED = 'KMZ archive is malformed';
const UNSUPPORTED = 'KMZ entry uses an unsupported format';
const TOO_LARGE = 'KMZ entry is too large';
const NO_KML = 'KMZ archive has no KML entry';

const KML = "<?xml version='1.0' encoding='UTF-8'?>\n<kml><Document/></kml>\n";

interface EntrySpec {
  name: string;
  /** Uncompressed content. */
  content: Uint8Array | string;
  /** 0 (stored) or 8 (Deflate) — any other value is written as-is with stored data. */
  method?: number;
  flags?: number;
  /** Overrides for the header's size fields; the data written is unchanged. */
  compressedSize?: number;
  uncompressedSize?: number;
  /** Replaces the data block written after the header. */
  rawData?: Uint8Array;
  extra?: Uint8Array;
}

function bytesOf(content: Uint8Array | string): Uint8Array {
  return typeof content === 'string' ? new Uint8Array(Buffer.from(content, 'utf8')) : content;
}

/**
 * A minimal zip writer: local file headers and data, then a central
 * directory and an end record (the reader never reads either, but a real
 * archive has them, and the walk must stop cleanly when it reaches them).
 */
function buildZip(entries: EntrySpec[], options: { centralDirectory?: boolean } = {}): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const method = entry.method ?? 8;
    const plain = bytesOf(entry.content);
    const data =
      entry.rawData !== undefined
        ? Buffer.from(entry.rawData)
        : method === 8
          ? deflateRawSync(plain)
          : Buffer.from(plain);
    const name = Buffer.from(entry.name, 'utf8');
    const extra = Buffer.from(entry.extra ?? new Uint8Array(0));
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(entry.flags ?? 0, 6);
    header.writeUInt16LE(method, 8);
    header.writeUInt32LE(0, 14); // CRC-32, not checked by the reader
    header.writeUInt32LE(entry.compressedSize ?? data.length, 18);
    header.writeUInt32LE(entry.uncompressedSize ?? plain.length, 22);
    header.writeUInt16LE(name.length, 26);
    header.writeUInt16LE(extra.length, 28);
    parts.push(header, name, extra, data);

    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50, 0);
    record.writeUInt16LE(method, 10);
    record.writeUInt16LE(name.length, 28);
    record.writeUInt32LE(offset, 42);
    central.push(record, name);
    offset += header.length + name.length + extra.length + data.length;
  }
  if (options.centralDirectory !== false) {
    const dir = Buffer.concat(central);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(entries.length, 8);
    end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(dir.length, 12);
    end.writeUInt32LE(offset, 16);
    parts.push(dir, end);
  }
  return Buffer.concat(parts);
}

function fixture(name: string): Buffer {
  return readFileSync(new URL(`../fixtures/${name}`, import.meta.url));
}

describe('readFirstKmlEntry — real NHC cone archives', () => {
  it.each([
    ['nhc-cone-al092024-016Aadv.kmz', 22518],
    ['nhc-cone-al102024-006adv.kmz', 48799],
    ['nhc-cone-ep102024-018Aadv.kmz', 22089],
  ])('reads %s to its whole KML document', (name, inflatedBytes) => {
    const text = readFirstKmlEntry(fixture(name));
    expect(text.startsWith('<?xml') || text.startsWith('<kml')).toBe(true);
    expect(text).toContain('<Polygon>');
    expect(text.trimEnd().endsWith('</kml>')).toBe(true);
    expect(Buffer.byteLength(text, 'utf8')).toBe(inflatedBytes);
  });

  it('reads a real cone passed as a plain Uint8Array view, not a Buffer', () => {
    const buf = fixture('nhc-cone-al092024-016Aadv.kmz');
    const padded = new Uint8Array(buf.length + 7);
    padded.set(buf, 7);
    const view = padded.subarray(7);
    expect(Buffer.isBuffer(view)).toBe(false);
    expect(readFirstKmlEntry(view)).toBe(readFirstKmlEntry(buf));
  });
});

describe('readFirstKmlEntry — well-formed synthetic archives', () => {
  it('reads a Deflate entry', () => {
    expect(readFirstKmlEntry(buildZip([{ name: 'cone.kml', content: KML }]))).toBe(KML);
  });

  it('reads a stored (method 0) entry', () => {
    expect(readFirstKmlEntry(buildZip([{ name: 'cone.kml', content: KML, method: 0 }]))).toBe(KML);
  });

  it('matches the .kml suffix in any case', () => {
    expect(readFirstKmlEntry(buildZip([{ name: 'CONE.KmL', content: KML }]))).toBe(KML);
  });

  it('skips a .png entry ahead of the .kml', () => {
    const png = new Uint8Array(500).map((_, i) => (i * 37) & 0xff);
    const zip = buildZip([
      { name: 'icon.png', content: png },
      { name: 'cone.kml', content: KML },
    ]);
    expect(readFirstKmlEntry(zip)).toBe(KML);
  });

  it('reads only the first .kml entry', () => {
    const zip = buildZip([
      { name: 'first.kml', content: KML },
      { name: 'second.kml', content: '<kml>second</kml>' },
    ]);
    expect(readFirstKmlEntry(zip)).toBe(KML);
  });

  it('steps over an extra field', () => {
    const zip = buildZip([{ name: 'cone.kml', content: KML, extra: new Uint8Array(12).fill(0xab) }]);
    expect(readFirstKmlEntry(zip)).toBe(KML);
  });

  it('reads a traversal-named entry inertly, returning only its text', () => {
    const zip = buildZip([{ name: '../../evil.kml', content: KML }]);
    expect(readFirstKmlEntry(zip)).toBe(KML);
  });

  it('reads the .kml when it is the 16th entry (the scan limit)', () => {
    const entries: EntrySpec[] = [];
    for (let i = 0; i < 15; i++) entries.push({ name: `n${i}.png`, content: 'x' });
    entries.push({ name: 'cone.kml', content: KML });
    expect(readFirstKmlEntry(buildZip(entries))).toBe(KML);
  });

  it('reads an archive of exactly 1 MiB', () => {
    const empty = buildZip([{ name: 'cone.kml', content: '', method: 0 }]);
    const content = 'a'.repeat(1024 * 1024 - empty.length);
    const zip = buildZip([{ name: 'cone.kml', content, method: 0 }]);
    expect(zip.length).toBe(1024 * 1024);
    expect(readFirstKmlEntry(zip)).toBe(content);
  });

  it('inflates an entry of exactly 4 MiB', () => {
    const zip = buildZip([{ name: 'cone.kml', content: new Uint8Array(4 * 1024 * 1024) }]);
    expect(readFirstKmlEntry(zip).length).toBe(4 * 1024 * 1024);
  });
});

describe('readFirstKmlEntry — malformed archives', () => {
  it('refuses an empty buffer', () => {
    expect(() => readFirstKmlEntry(new Uint8Array(0))).toThrow(MALFORMED);
  });

  it('refuses a truncated local file header (< 30 bytes)', () => {
    const real = fixture('nhc-cone-al092024-016Aadv.kmz');
    expect(() => readFirstKmlEntry(real.subarray(0, 29))).toThrow(MALFORMED);
    expect(() => readFirstKmlEntry(real.subarray(0, 3))).toThrow(MALFORMED);
  });

  it('refuses a non-zip body (an HTML 404 page)', () => {
    const html = Buffer.from(
      '<!DOCTYPE html><html><head><title>404 Not Found</title></head><body>Not Found</body></html>',
    );
    expect(() => readFirstKmlEntry(html)).toThrow(MALFORMED);
  });

  it('refuses a split-archive marker in place of the first header', () => {
    const zip = buildZip([{ name: 'cone.kml', content: KML }]);
    const split = Buffer.concat([Buffer.from([0x50, 0x4b, 0x07, 0x08]), zip]);
    expect(() => readFirstKmlEntry(split)).toThrow(MALFORMED);
  });

  it('refuses a compressed size that runs past the buffer', () => {
    const zip = buildZip([{ name: 'cone.kml', content: KML, compressedSize: 1_000_000 }]);
    expect(() => readFirstKmlEntry(zip)).toThrow(MALFORMED);
  });

  it('refuses a name or extra field that runs past the buffer', () => {
    const zip = buildZip([{ name: 'cone.kml', content: KML }], { centralDirectory: false });
    const longName = Buffer.from(zip);
    longName.writeUInt16LE(0xffff, 26);
    expect(() => readFirstKmlEntry(longName)).toThrow(MALFORMED);
    const longExtra = Buffer.from(zip);
    longExtra.writeUInt16LE(0xffff, 28);
    expect(() => readFirstKmlEntry(longExtra)).toThrow(MALFORMED);
  });

  it('refuses a skipped entry whose data runs past the buffer', () => {
    const zip = buildZip([
      { name: 'icon.png', content: 'x', compressedSize: 1_000_000 },
      { name: 'cone.kml', content: KML },
    ]);
    expect(() => readFirstKmlEntry(zip)).toThrow(MALFORMED);
  });

  it('refuses an archive truncated after a skipped entry', () => {
    const zip = buildZip([{ name: 'icon.png', content: 'x' }], { centralDirectory: false });
    expect(() => readFirstKmlEntry(zip)).toThrow(MALFORMED);
  });

  it('refuses an unknown signature after the first entry', () => {
    const first = buildZip([{ name: 'icon.png', content: 'x' }], { centralDirectory: false });
    const zip = Buffer.concat([first, Buffer.from('GARBAGE-GARBAGE-GARBAGE-GARBAGE-GARBAGE')]);
    expect(() => readFirstKmlEntry(zip)).toThrow(MALFORMED);
  });

  it('refuses a Deflate entry whose inflated size differs from the declared size', () => {
    const over = buildZip([{ name: 'cone.kml', content: KML, uncompressedSize: KML.length + 1 }]);
    expect(() => readFirstKmlEntry(over)).toThrow(MALFORMED);
    const under = buildZip([{ name: 'cone.kml', content: KML, uncompressedSize: KML.length - 1 }]);
    expect(() => readFirstKmlEntry(under)).toThrow(MALFORMED);
  });

  it('refuses a stored entry whose sizes disagree', () => {
    const zip = buildZip([
      { name: 'cone.kml', content: KML, method: 0, uncompressedSize: KML.length - 1 },
    ]);
    expect(() => readFirstKmlEntry(zip)).toThrow(MALFORMED);
  });

  it('refuses corrupt Deflate data', () => {
    const zip = buildZip([
      { name: 'cone.kml', content: KML, rawData: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]) },
    ]);
    expect(() => readFirstKmlEntry(zip)).toThrow(MALFORMED);
  });

  it('refuses truncated Deflate data', () => {
    const full = deflateRawSync(Buffer.from(KML));
    const zip = buildZip([
      { name: 'cone.kml', content: KML, rawData: full.subarray(0, full.length - 4) },
    ]);
    expect(() => readFirstKmlEntry(zip)).toThrow(MALFORMED);
  });

  it('refuses an entry that is not valid UTF-8', () => {
    const zip = buildZip([{ name: 'cone.kml', content: new Uint8Array([0x3c, 0xff, 0xfe, 0x3e]) }]);
    expect(() => readFirstKmlEntry(zip)).toThrow(MALFORMED);
  });
});

describe('readFirstKmlEntry — unsupported entry formats', () => {
  it('refuses compression method 12 (bzip2)', () => {
    const zip = buildZip([{ name: 'cone.kml', content: KML, method: 12 }]);
    expect(() => readFirstKmlEntry(zip)).toThrow(UNSUPPORTED);
  });

  it('refuses the encrypted flag (general-purpose bit 0)', () => {
    const zip = buildZip([{ name: 'cone.kml', content: KML, flags: 0x0001 }]);
    expect(() => readFirstKmlEntry(zip)).toThrow(UNSUPPORTED);
  });

  it('refuses the data-descriptor flag (general-purpose bit 3)', () => {
    const zip = buildZip([{ name: 'cone.kml', content: KML, flags: 0x0008 }]);
    expect(() => readFirstKmlEntry(zip)).toThrow(UNSUPPORTED);
  });

  it('refuses a ZIP64 compressed size', () => {
    const zip = buildZip([{ name: 'cone.kml', content: KML, compressedSize: 0xffffffff }]);
    expect(() => readFirstKmlEntry(zip)).toThrow(UNSUPPORTED);
  });

  it('refuses a ZIP64 uncompressed size', () => {
    const zip = buildZip([{ name: 'cone.kml', content: KML, uncompressedSize: 0xffffffff }]);
    expect(() => readFirstKmlEntry(zip)).toThrow(UNSUPPORTED);
  });

  it('refuses an unsupported entry ahead of the .kml, since it cannot be skipped safely', () => {
    const zip = buildZip([
      { name: 'icon.png', content: 'x', flags: 0x0008 },
      { name: 'cone.kml', content: KML },
    ]);
    expect(() => readFirstKmlEntry(zip)).toThrow(UNSUPPORTED);
  });
});

describe('readFirstKmlEntry — size bounds', () => {
  it('pins the bounds to their literals', () => {
    expect(KMZ_MAX_COMPRESSED_BYTES).toBe(1024 * 1024);
    expect(KMZ_MAX_INFLATED_BYTES).toBe(4 * 1024 * 1024);
    expect(KMZ_MAX_ENTRIES).toBe(16);
  });

  it('refuses an input over 1 MiB before reading it', () => {
    const zip = buildZip([{ name: 'cone.kml', content: KML }]);
    const big = Buffer.concat([zip, Buffer.alloc(1024 * 1024 + 1 - zip.length)]);
    expect(big.length).toBe(1024 * 1024 + 1);
    expect(() => readFirstKmlEntry(big)).toThrow(TOO_LARGE);
  });

  it('refuses an inflate bomb whose header declares a small size (4 MiB + 1 zeros)', () => {
    // The header lies, so only inflateRawSync's maxOutputLength stops the
    // inflation; without it the entry inflates in full and is refused as a
    // size mismatch (malformed) instead.
    const zip = buildZip([
      { name: 'cone.kml', content: new Uint8Array(4 * 1024 * 1024 + 1), uncompressedSize: 100 },
    ]);
    expect(zip.length).toBeLessThan(1024 * 1024);
    expect(() => readFirstKmlEntry(zip)).toThrow(TOO_LARGE);
  });

  it('refuses an entry whose declared size is over 4 MiB', () => {
    const zip = buildZip([{ name: 'cone.kml', content: new Uint8Array(4 * 1024 * 1024 + 1) }]);
    expect(() => readFirstKmlEntry(zip)).toThrow(TOO_LARGE);
  });

  it('refuses a stored entry by its declared size before comparing sizes', () => {
    const zip = buildZip([
      { name: 'cone.kml', content: KML, method: 0, uncompressedSize: 4 * 1024 * 1024 + 1 },
    ]);
    expect(() => readFirstKmlEntry(zip)).toThrow(TOO_LARGE);
  });
});

describe('readFirstKmlEntry — no KML entry', () => {
  it('refuses an archive with no .kml entry', () => {
    const zip = buildZip([
      { name: 'icon.png', content: 'x' },
      { name: 'doc.kmz', content: 'y' },
      { name: 'kml', content: 'z' },
    ]);
    expect(() => readFirstKmlEntry(zip)).toThrow(NO_KML);
  });

  it('refuses an empty archive (an end record and nothing else)', () => {
    expect(() => readFirstKmlEntry(buildZip([]))).toThrow(NO_KML);
  });

  it('stops the scan at 16 entries: 17 non-KML entries then a .kml', () => {
    const entries: EntrySpec[] = [];
    for (let i = 0; i < 17; i++) entries.push({ name: `n${i}.png`, content: 'x' });
    entries.push({ name: 'cone.kml', content: KML });
    expect(() => readFirstKmlEntry(buildZip(entries))).toThrow(NO_KML);
  });

  it('stops the scan at 16 entries: the .kml as the 17th entry', () => {
    const entries: EntrySpec[] = [];
    for (let i = 0; i < 16; i++) entries.push({ name: `n${i}.png`, content: 'x' });
    entries.push({ name: 'cone.kml', content: KML });
    expect(() => readFirstKmlEntry(buildZip(entries))).toThrow(NO_KML);
  });
});

describe('readFirstKmlEntry — messages are fixed text', () => {
  it('never echoes the entry name or a zlib message', () => {
    const zip = buildZip([
      { name: 'SENTINEL-NAME.kml', content: KML, rawData: new Uint8Array([9, 9, 9, 9]) },
    ]);
    let message = '';
    try {
      readFirstKmlEntry(zip);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toBe(MALFORMED);
  });
});

describe('src/utils/kmz.ts — source scan', () => {
  const source = readFileSync(new URL('../../src/utils/kmz.ts', import.meta.url), 'utf8');

  it('imports node:zlib and nothing else', () => {
    const imports = [...source.matchAll(/^\s*import\b[^;]*?from\s+['"]([^'"]+)['"]/gm)].map(
      (m) => m[1],
    );
    expect(imports).toEqual(['node:zlib']);
    expect(source).not.toMatch(/\brequire\s*\(/);
    expect(source).not.toMatch(/\bimport\s*\(/);
    expect(source).not.toMatch(/['"](node:)?fs(\/promises)?['"]/);
  });
});
