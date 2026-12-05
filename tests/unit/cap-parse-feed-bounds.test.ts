import { describe, it, expect } from 'vitest';
import {
  MAX_DOCUMENT_BYTES,
  MAX_POINTS_PER_RING,
  flattenCapAlert,
  normalizeIndexEntries,
  parseCapDocument,
  parseCapIndex,
  parseCapPolygon,
  parsePolygonDocument,
  selectPreferredInfo
} from '../../src/utils/capParse.js';
import type { CapAlertDocument } from '../../src/types/cap.js';

const NOW = Date.parse('2026-12-03T11:00:00Z');
const DAY = 86_400_000;
const NOT_BEFORE = NOW - 7 * DAY;

function atomStamp(ms: number): string {
  // Render with a -06:00 offset, as the Mexico probe does.
  const shifted = new Date(ms - 6 * 3_600_000).toISOString().replace('Z', '-06:00');
  return shifted;
}

function atomEntry(i: number, updated: string | null): string {
  const stamp = updated === null ? '' : updated === '' ? '<updated/>' : `<updated>${updated}</updated>`;
  return (
    `<entry><id>https://example.test/cap/${i}.xml</id>${stamp}` +
    `<link rel="alternate" type="application/cap+xml" href="https://example.test/cap/${i}.xml"/></entry>`
  );
}

function atomIndex(entries: string[], extra = ''): string {
  return `<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom"><title>t</title>${extra}${entries.join('')}</feed>`;
}

/** Probe-shaped index: 471 entries, recent ones only at 355-383. */
function probeIndex(): string {
  const entries: string[] = [];
  for (let i = 0; i < 471; i += 1) {
    if (i >= 355 && i <= 383) {
      entries.push(atomEntry(i, atomStamp(NOW - ((i - 355) % 3) * DAY - 3_600_000)));
    } else {
      entries.push(atomEntry(i, atomStamp(NOW - (10 + (i % 131)) * DAY)));
    }
  }
  return atomIndex(entries);
}

function ringText(points: number): string {
  const parts: string[] = [];
  for (let i = 0; i < points - 1; i += 1) {
    const angle = (2 * Math.PI * i) / (points - 1);
    parts.push(`${(20 + 0.5 * Math.sin(angle)).toFixed(6)},${(-100 + 0.5 * Math.cos(angle)).toFixed(6)}`);
  }
  parts.push(parts[0]);
  return parts.join(' ');
}

function capDocWithPadding(bytes: number): string {
  const head = '<?xml version="1.0"?><alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><identifier>x</identifier><info><language>es-MX</language><description>';
  const tail = '</description></info></alert>';
  return head + 'a'.repeat(bytes - Buffer.byteLength(head) - Buffer.byteLength(tail)) + tail;
}

describe('pinned constants', () => {
  it('keeps the defaults the design settled', () => {
    expect(MAX_POINTS_PER_RING).toBe(10_000);
    expect(MAX_DOCUMENT_BYTES).toBe(2_000_000);
  });
});

describe('parseCapIndex age window', () => {
  it('windows before the item cap', () => {
    const result = parseCapIndex(probeIndex(), 'atom', { notBeforeMs: NOT_BEFORE });
    expect(result.trimmed).toBe(false);
    expect(result.entries).toHaveLength(29);
    const ids = result.entries.map(e => Number(/(\d+)\.xml$/.exec(e.identifier ?? '')?.[1]));
    expect(Math.min(...ids)).toBe(355);
    expect(Math.max(...ids)).toBe(383);
  });

  it('without a window the cap keeps the first 200 and misses the recent ones', () => {
    const result = parseCapIndex(probeIndex(), 'atom');
    expect(result.trimmed).toBe(true);
    expect(result.entries).toHaveLength(200);
    const ids = result.entries.map(e => Number(/(\d+)\.xml$/.exec(e.identifier ?? '')?.[1]));
    expect(ids.some(id => id >= 355 && id <= 383)).toBe(false);
  });

  it('keeps entries with a missing, unreadable or empty stamp', () => {
    const xml = atomIndex([
      atomEntry(1, null),
      atomEntry(2, 'not a date'),
      atomEntry(3, ''),
      atomEntry(4, '2020-01-01T00:00:00Z')
    ]);
    const result = parseCapIndex(xml, 'atom', { notBeforeMs: NOT_BEFORE });
    expect(result.entries.map(e => e.identifier)).toEqual([
      'https://example.test/cap/1.xml',
      'https://example.test/cap/2.xml',
      'https://example.test/cap/3.xml'
    ]);
  });

  it('windows an RSS index by RFC 822 pubDate', () => {
    const item = (n: number, pub: string): string =>
      `<item><guid>g${n}</guid><link>https://example.test/${n}.xml</link><pubDate>${pub}</pubDate></item>`;
    const xml =
      '<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>' +
      item(1, 'Mon, 01 Jan 2024 00:00:00 GMT') +
      item(2, 'Wed, 02 Dec 2026 12:00:00 GMT') +
      item(3, 'garbage') +
      '</channel></rss>';
    const result = parseCapIndex(xml, 'rss', { notBeforeMs: NOT_BEFORE });
    expect(result.entries.map(e => e.identifier)).toEqual(['g2', 'g3']);
  });

  it('keeps a stamp exactly at the edge and drops one millisecond older', () => {
    const edge = new Date(NOT_BEFORE).toISOString();
    const older = new Date(NOT_BEFORE - 1).toISOString();
    expect(edge).toBe('2026-11-26T11:00:00.000Z');
    const xml = atomIndex([atomEntry(1, edge), atomEntry(2, older)]);
    const result = parseCapIndex(xml, 'atom', { notBeforeMs: NOT_BEFORE });
    expect(result.entries.map(e => e.identifier)).toEqual(['https://example.test/cap/1.xml']);
  });

  it('still trims in-window entries to 200', () => {
    const entries: string[] = [];
    for (let i = 0; i < 250; i += 1) {
      entries.push(atomEntry(i, atomStamp(NOW - 3_600_000)));
    }
    const result = parseCapIndex(atomIndex(entries), 'atom', { notBeforeMs: NOT_BEFORE });
    expect(result.entries).toHaveLength(200);
    expect(result.trimmed).toBe(true);
  });

  it('returns an honest empty when every entry is old', () => {
    const xml = atomIndex([atomEntry(1, '2020-01-01T00:00:00Z'), atomEntry(2, '2021-01-01T00:00:00Z')]);
    expect(parseCapIndex(xml, 'atom', { notBeforeMs: NOT_BEFORE })).toEqual({ entries: [], trimmed: false });
  });

  it('returns an honest empty for a recognised empty Atom envelope', () => {
    expect(parseCapIndex(atomIndex([]), 'atom', { notBeforeMs: NOT_BEFORE })).toEqual({
      entries: [],
      trimmed: false
    });
  });

  it('throws on a feed-level error element when windowed', () => {
    const xml = atomIndex([atomEntry(1, atomStamp(NOW))], '<error>maintenance</error>');
    expect(() => parseCapIndex(xml, 'atom', { notBeforeMs: NOT_BEFORE })).toThrow(
      'Alert feed index has an unexpected shape'
    );
    const bare = '<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><error>maintenance</error></feed>';
    expect(() => parseCapIndex(bare, 'atom', { notBeforeMs: NOT_BEFORE })).toThrow(
      'Alert feed index has an unexpected shape'
    );
  });

  it('leaves the unwindowed Atom error path unchanged', () => {
    const bare = '<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><error>maintenance</error></feed>';
    expect(parseCapIndex(bare, 'atom')).toEqual({ entries: [], trimmed: false });
  });

  it('still throws on an HTML page and a wrong root when windowed', () => {
    expect(() => parseCapIndex('<html><body>x</body></html>', 'atom', { notBeforeMs: NOT_BEFORE })).toThrow(
      'Alert feed returned an unexpected shape'
    );
    expect(() =>
      parseCapIndex('<?xml version="1.0"?><rss version="2.0"><channel/></rss>', 'atom', { notBeforeMs: NOT_BEFORE })
    ).toThrow('Alert feed index has an unexpected shape');
  });

  it('ignores a non-finite notBeforeMs', () => {
    const xml = atomIndex([atomEntry(1, '2020-01-01T00:00:00Z')]);
    expect(parseCapIndex(xml, 'atom', { notBeforeMs: Number.NaN }).entries).toHaveLength(1);
  });
});

describe('per-feed ring bound', () => {
  it('parses a 23,411-point ring only with a raised bound', () => {
    const text = ringText(23_411);
    expect(parseCapPolygon(text, 50_000)).toHaveLength(23_411);
    expect(parseCapPolygon(text)).toBeNull();
  });

  const bigDoc = (): CapAlertDocument => ({
    identifier: 'mx-1',
    info: [
      { language: 'en-US', area: [{ areaDesc: 'x', polygon: [] }] },
      { language: 'es-MX', area: [{ areaDesc: 'Zona', polygon: [ringText(23_411)] }] }
    ]
  });

  it('flattenCapAlert honours the feed bound', () => {
    const ok = flattenCapAlert(
      bigDoc(),
      { polygonSource: 'inline', preferLanguage: 'es', maxPointsPerRing: 50_000 },
      'mx'
    );
    expect(ok?.polygons).toHaveLength(1);
    expect(ok?.polygonUnavailable).toBeUndefined();
    const dropped = flattenCapAlert(bigDoc(), { polygonSource: 'inline', preferLanguage: 'es' }, 'mx');
    expect(dropped?.polygonUnavailable).toBe(true);
    expect(dropped?.ringsDropped).toBe(1);
    expect(dropped?.polygons).toEqual([]);
  });

  it('selectPreferredInfo picks an es-MX block', () => {
    expect(selectPreferredInfo(bigDoc().info, 'es')?.language).toBe('es-MX');
  });

  it('parsePolygonDocument passes the bound through', () => {
    const xml = `<?xml version="1.0"?><alert><polygon>${ringText(23_411)}</polygon></alert>`;
    expect(parsePolygonDocument(xml, 50_000).rings).toHaveLength(1);
    expect(parsePolygonDocument(xml).failed).toBe(1);
  });
});

describe('per-feed size bound', () => {
  it('accepts 3,000,000 bytes only with a raised bound, through the document parser', () => {
    const xml = capDocWithPadding(3_000_000);
    expect(Buffer.byteLength(xml)).toBe(3_000_000);
    expect(parseCapDocument(xml, 4_000_000).identifier).toBe('x');
    expect(() => parseCapDocument(xml)).toThrow('CAP document too large');
  });

  it('accepts 3,000,000 bytes only with a raised bound, through the index parser', () => {
    const pad = 'a'.repeat(3_000_000);
    const xml = atomIndex([atomEntry(1, atomStamp(NOW))], `<subtitle>${pad}</subtitle>`);
    expect(parseCapIndex(xml, 'atom', { maxBytes: 4_000_000 }).entries).toHaveLength(1);
    expect(() => parseCapIndex(xml, 'atom')).toThrow('CAP document too large');
  });

  it('applies the bound to the linked polygon document', () => {
    const pad = 'a'.repeat(3_000_000);
    const xml = `<?xml version="1.0"?><alert><note>${pad}</note><polygon>${ringText(5)}</polygon></alert>`;
    expect(parsePolygonDocument(xml, undefined, 4_000_000).rings).toHaveLength(1);
    expect(() => parsePolygonDocument(xml)).toThrow('CAP document too large');
  });
});

describe('windowed Atom envelope and entry acceptance (diff review D1)', () => {
  const ATOM_OPEN = '<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom">';

  it('throws on an entry-less windowed envelope with no feed metadata', () => {
    const xml = `${ATOM_OPEN}<status>maintenance</status></feed>`;
    expect(() => parseCapIndex(xml, 'atom', { notBeforeMs: NOT_BEFORE })).toThrow(
      'Alert feed index has an unexpected shape'
    );
    const blank = `${ATOM_OPEN}<id> </id><updated></updated><status>maintenance</status></feed>`;
    expect(() => parseCapIndex(blank, 'atom', { notBeforeMs: NOT_BEFORE })).toThrow(
      'Alert feed index has an unexpected shape'
    );
  });

  it('returns an honest empty for a quiet feed with the live SMN metadata', () => {
    const quiet = `${ATOM_OPEN}<id>smn</id><updated>2026-12-03T05:00:00-06:00</updated></feed>`;
    expect(parseCapIndex(quiet, 'atom', { notBeforeMs: NOT_BEFORE })).toEqual({ entries: [], trimmed: false });
    const updatedOnly = `${ATOM_OPEN}<updated>2026-12-03T05:00:00-06:00</updated></feed>`;
    expect(parseCapIndex(updatedOnly, 'atom', { notBeforeMs: NOT_BEFORE })).toEqual({
      entries: [],
      trimmed: false
    });
  });

  it('returns an honest empty for a feed whose entries are all old', () => {
    const xml = `${ATOM_OPEN}<id>smn</id><updated>2026-12-03T05:00:00-06:00</updated>${atomEntry(
      1,
      '2020-01-01T00:00:00Z'
    )}</feed>`;
    expect(parseCapIndex(xml, 'atom', { notBeforeMs: NOT_BEFORE })).toEqual({ entries: [], trimmed: false });
  });

  it('counts an empty or text entry member unavailable rather than letting it vanish', () => {
    const xml =
      `${ATOM_OPEN}<id>smn</id><updated>2026-12-03T05:00:00-06:00</updated>` +
      `<entry/><entry>text</entry>${atomEntry(3, atomStamp(NOW - 3_600_000))}${atomEntry(4, '2020-01-01T00:00:00Z')}</feed>`;
    const result = parseCapIndex(xml, 'atom', { notBeforeMs: NOT_BEFORE });
    expect(result.entries).toHaveLength(1);
    expect(result.nonElementCount).toBe(2);
    const normalized = normalizeIndexEntries(result.entries);
    expect(normalized.dropped).toBe(0);
    expect(normalized.entries.map(e => e.identifier)).toEqual(['https://example.test/cap/3.xml']);
  });

  it('counts a lone empty entry unavailable', () => {
    const xml = `${ATOM_OPEN}<title>SMN</title><id>smn</id><updated>2026-12-03T05:00:00-06:00</updated><entry/></feed>`;
    const result = parseCapIndex(xml, 'atom', { notBeforeMs: NOT_BEFORE });
    expect(normalizeIndexEntries(result.entries)).toEqual({ entries: [], dropped: 0 });
    expect(result.nonElementCount).toBe(1);
  });

  it('leaves the unwindowed Atom envelope and entry paths unchanged', () => {
    expect(parseCapIndex(`${ATOM_OPEN}<status>maintenance</status></feed>`, 'atom')).toEqual({
      entries: [],
      trimmed: false
    });
    expect(parseCapIndex(`${ATOM_OPEN}<id>x</id><entry/><entry>text</entry></feed>`, 'atom')).toEqual({
      entries: [],
      trimmed: false
    });
  });
});

describe('windowed stamp calendar check (diff review D2)', () => {
  it('keeps an impossible calendar date even when the repaired instant would be old', () => {
    expect(Number.isFinite(Date.parse('2026-09-31T00:00:00-06:00'))).toBe(true);
    const xml = atomIndex([
      atomEntry(1, '2026-09-31T00:00:00-06:00'),
      atomEntry(2, '2026-02-29T23:00:00-06:00'),
      atomEntry(3, '2026-09-30T00:00:00-06:00')
    ]);
    const result = parseCapIndex(xml, 'atom', { notBeforeMs: NOT_BEFORE });
    expect(result.entries.map(e => e.identifier)).toEqual([
      'https://example.test/cap/1.xml',
      'https://example.test/cap/2.xml'
    ]);
  });

  it('still drops a valid old date whose offset carries it into the next UTC day', () => {
    // 2026-09-30T23:00-06:00 is 2026-10-01T05:00Z: a real date, so the offset must not make it unreadable.
    const xml = atomIndex([atomEntry(1, '2026-09-30T23:00:00-06:00'), atomEntry(2, '2024-02-29T12:00:00Z')]);
    expect(parseCapIndex(xml, 'atom', { notBeforeMs: NOT_BEFORE }).entries).toEqual([]);
  });

  it('keeps windowing RFC 822 stamps', () => {
    const xml =
      '<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>' +
      '<item><guid>old</guid><link>https://example.test/1.xml</link><pubDate>Wed, 30 Sep 2026 12:00:00 GMT</pubDate></item>' +
      '<item><guid>new</guid><link>https://example.test/2.xml</link><pubDate>Wed, 02 Dec 2026 12:00:00 -0600</pubDate></item>' +
      '</channel></rss>';
    expect(parseCapIndex(xml, 'rss', { notBeforeMs: NOT_BEFORE }).entries.map(e => e.identifier)).toEqual(['new']);
  });
});
