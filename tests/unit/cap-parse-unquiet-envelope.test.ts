import { describe, it, expect } from 'vitest';
import { parseCapIndex } from '../../src/utils/capParse.js';

/**
 * `reportUnquietEnvelope`: a checked parse (strict or windowed) that keeps a member under an
 * envelope the quiet rule would refuse lists the entry AND carries `unquietEnvelope: true`. The key
 * reports, it never refuses (G4); it is absent, never `false`, otherwise. Fixtures are inline
 * literals (G160).
 */

const SHAPE_ERROR = 'Alert feed index has an unexpected shape';
const STRICT_RSS = { strict: true, quietLinkHosts: ['www.metservice.com'], reportUnquietEnvelope: true };
const STRICT_ATOM = { strict: true, reportUnquietEnvelope: true };
// Fixed anchor, never the clock (G67).
const WINDOWED = { notBeforeMs: Date.parse('2026-11-26T00:00:00Z'), reportUnquietEnvelope: true };

const RSS_HEAD = '<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel>';
const RSS_TAIL = '</channel></rss>';
const ATOM_HEAD = '<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom">';
const ATOM_TAIL = '</feed>';

const RSS_ITEM =
  '<item><guid>nz-1</guid><pubDate>Wed, 02 Dec 2026 12:00:00 GMT</pubDate>' +
  '<link>https://alerts.metservice.com/cap/alert?id=nz-1</link></item>';
const ATOM_ENTRY =
  '<entry><id>co-1</id><updated>2026-12-02T20:35:03+00:00</updated>' +
  '<link type="application/cap+xml" href="https://alertascap.ideam.gov.co/ospa/xml/cap/co-1.xml"/></entry>';

const RSS_TITLE = '<title>Metservice Public CAP Alerts</title>';
const RSS_LINK = '<link>https://www.metservice.com</link>';
const ATOM_ID = '<id>https://alertascap.ideam.gov.co/ospa/2026-12-02-2</id>';
const ATOM_UPDATED = '<updated>2026-12-02T20:35:03+00:00</updated>';
const ATOM_TITLE = '<title>Current Watches, Warnings and Advisories Issued by Ideam</title>';

const rss = (body: string): string => `${RSS_HEAD}${body}${RSS_TAIL}`;
const atom = (body: string): string => `${ATOM_HEAD}${body}${ATOM_TAIL}`;

const RSS_ENTRY = {
  identifier: 'nz-1',
  documentUrl: 'https://alerts.metservice.com/cap/alert?id=nz-1',
  published: 'Wed, 02 Dec 2026 12:00:00 GMT',
  author: undefined
};
const ATOM_LISTED = {
  identifier: 'co-1',
  documentUrl: 'https://alertascap.ideam.gov.co/ospa/xml/cap/co-1.xml',
  published: '2026-12-02T20:35:03+00:00',
  author: undefined
};

const STRICT_RSS_OFF = { strict: true, quietLinkHosts: ['www.metservice.com'] };
const STRICT_ATOM_OFF = { strict: true };
const WINDOWED_OFF = { notBeforeMs: Date.parse('2026-11-26T00:00:00Z') };

describe('parseCapIndex reportUnquietEnvelope', () => {
  describe('non-quiet envelope that keeps a member reports the key', () => {
    const rows: Array<{ name: string; xml: string; kind: 'rss' | 'atom'; on: object; off: object; entry: object }> = [
      {
        name: 'strict RSS, no title',
        xml: rss(RSS_LINK + RSS_ITEM),
        kind: 'rss',
        on: STRICT_RSS,
        off: STRICT_RSS_OFF,
        entry: RSS_ENTRY
      },
      {
        name: 'strict RSS, no link',
        xml: rss(RSS_TITLE + RSS_ITEM),
        kind: 'rss',
        on: STRICT_RSS,
        off: STRICT_RSS_OFF,
        entry: RSS_ENTRY
      },
      {
        name: 'strict Atom, no title',
        xml: atom(ATOM_ID + ATOM_UPDATED + ATOM_ENTRY),
        kind: 'atom',
        on: STRICT_ATOM,
        off: STRICT_ATOM_OFF,
        entry: ATOM_LISTED
      },
      {
        name: 'windowed RSS, no metadata',
        xml: rss('<status>maintenance</status>' + RSS_ITEM),
        kind: 'rss',
        on: WINDOWED,
        off: WINDOWED_OFF,
        entry: RSS_ENTRY
      },
      {
        // hasAtomFeedMetadata accepts any one of id/updated/title: the feed carries none, and the
        // entry's own updated is inside the window.
        name: 'windowed Atom, no feed id, updated or title',
        xml: atom(ATOM_ENTRY),
        kind: 'atom',
        on: WINDOWED,
        off: WINDOWED_OFF,
        entry: ATOM_LISTED
      }
    ];

    for (const row of rows) {
      it(`${row.name}: entry listed and unquietEnvelope true`, () => {
        expect(parseCapIndex(row.xml, row.kind, row.on)).toEqual({
          entries: [row.entry],
          trimmed: false,
          unquietEnvelope: true
        });
      });

      it(`${row.name}: without the option the old shape, no key`, () => {
        const result = parseCapIndex(row.xml, row.kind, row.off);
        expect(result).toEqual({ entries: [row.entry], trimmed: false });
        expect('unquietEnvelope' in result).toBe(false);
      });
    }
  });

  describe('quiet envelope carries no key', () => {
    it('strict RSS', () => {
      const result = parseCapIndex(rss(RSS_TITLE + RSS_LINK + RSS_ITEM), 'rss', STRICT_RSS);
      expect(result).toEqual({ entries: [RSS_ENTRY], trimmed: false });
      expect('unquietEnvelope' in result).toBe(false);
    });

    it('strict Atom', () => {
      const result = parseCapIndex(atom(ATOM_ID + ATOM_UPDATED + ATOM_TITLE + ATOM_ENTRY), 'atom', STRICT_ATOM);
      expect(result).toEqual({ entries: [ATOM_LISTED], trimmed: false });
      expect('unquietEnvelope' in result).toBe(false);
    });

    it('windowed RSS', () => {
      const result = parseCapIndex(rss(RSS_TITLE + RSS_ITEM), 'rss', WINDOWED);
      expect(result).toEqual({ entries: [RSS_ENTRY], trimmed: false });
      expect('unquietEnvelope' in result).toBe(false);
    });

    it('windowed Atom', () => {
      const result = parseCapIndex(atom(ATOM_TITLE + ATOM_ENTRY), 'atom', WINDOWED);
      expect(result).toEqual({ entries: [ATOM_LISTED], trimmed: false });
      expect('unquietEnvelope' in result).toBe(false);
    });

    it('a member-less quiet envelope is the honest empty with no key', () => {
      const result = parseCapIndex(rss(RSS_TITLE + RSS_LINK), 'rss', STRICT_RSS);
      expect(result).toEqual({ entries: [], trimmed: false });
      expect('unquietEnvelope' in result).toBe(false);
    });
  });

  it('a loose body (no strict, no window) with the option reports no key', () => {
    const result = parseCapIndex(rss(RSS_ITEM), 'rss', { reportUnquietEnvelope: true });
    expect(result).toEqual({ entries: [RSS_ENTRY], trimmed: false });
    expect('unquietEnvelope' in result).toBe(false);
    const atomResult = parseCapIndex(atom(ATOM_ENTRY), 'atom', { reportUnquietEnvelope: true });
    expect('unquietEnvelope' in atomResult).toBe(false);
  });

  it('a member-less non-quiet envelope still throws with the option', () => {
    expect(() => parseCapIndex(rss(RSS_TITLE), 'rss', STRICT_RSS)).toThrow(SHAPE_ERROR);
    expect(() => parseCapIndex(atom(ATOM_TITLE), 'atom', STRICT_ATOM)).toThrow(SHAPE_ERROR);
    expect(() => parseCapIndex(rss('<status>maintenance</status>'), 'rss', WINDOWED)).toThrow(SHAPE_ERROR);
  });
});
