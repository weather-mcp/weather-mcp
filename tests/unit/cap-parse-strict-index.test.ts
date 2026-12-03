import { describe, it, expect } from 'vitest';
import { normalizeIndexEntries, parseCapIndex } from '../../src/utils/capParse.js';

/**
 * The opt-in strict index shape (`parseCapIndex(..., { strict: true })`), independent of the age
 * window: an envelope-level `error` element throws, a member-less envelope needs provider metadata,
 * and a present non-element member is kept as an empty entry that normalisation counts unavailable
 * (G4). Every row has a non-strict control that pins today's result for the same body.
 *
 * Envelopes follow the live shapes seen on 2026-12-03: IDEAM's Atom feed carries `id`, `updated`
 * and `title`; NCM's and MetService's RSS channels carry `title` and `link`.
 */

const SHAPE_ERROR = 'Alert feed index has an unexpected shape';
const STRICT = { strict: true };

const RSS_HEAD = '<?xml version="1.0" encoding="UTF-8"?><rss version="2.0">';
const ATOM_HEAD = '<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom">';

const RSS_META =
  '<title>Metservice Public CAP Alerts</title><link>https://www.metservice.com</link>' +
  '<description>Current Watches, Warnings and Advisories for New Zealand issued by MetService</description>';
const ATOM_META =
  '<id>https://alertascap.ideam.gov.co/ospa/2026-12-02-2</id>' +
  '<updated>2026-12-02T20:35:03+00:00</updated>' +
  '<title>Current Watches, Warnings and Advisories Issued by Ideam</title>';

const RSS_ITEM =
  '<item><guid>nz-1</guid><pubDate>Thu, 03 Dec 2026 20:53:53 +1300</pubDate>' +
  '<link>https://alerts.metservice.com/cap/alert?id=nz-1</link></item>';
const ATOM_ENTRY =
  '<entry><id>co-1</id><updated>2026-12-02T20:35:03+00:00</updated>' +
  '<link type="application/cap+xml" href="https://alertascap.ideam.gov.co/ospa/xml/cap/co-1.xml"/></entry>';

function rss(channelBody: string, outside = ''): string {
  return `${RSS_HEAD}<channel>${channelBody}</channel>${outside}</rss>`;
}

function atom(body: string): string {
  return `${ATOM_HEAD}${body}</feed>`;
}

describe('parseCapIndex strict index shape', () => {
  describe('quiet envelope with provider metadata is an honest empty', () => {
    it('RSS channel with title and link and no item', () => {
      expect(parseCapIndex(rss(RSS_META), 'rss', STRICT)).toEqual({ entries: [], trimmed: false });
    });

    it('RSS channel with only a title, and with only a link', () => {
      expect(parseCapIndex(rss('<title>NCM</title>'), 'rss', STRICT).entries).toEqual([]);
      expect(parseCapIndex(rss('<link>https://www.ncm.gov.sa/en/cap-alerts</link>'), 'rss', STRICT).entries).toEqual(
        []
      );
    });

    it('Atom feed with id, updated and title and no entry', () => {
      expect(parseCapIndex(atom(ATOM_META), 'atom', STRICT)).toEqual({ entries: [], trimmed: false });
    });
  });

  describe('envelope-level error element throws', () => {
    it('RSS channel error', () => {
      const body = rss(`${RSS_META}<error>maintenance</error>`);
      expect(() => parseCapIndex(body, 'rss', STRICT)).toThrow(SHAPE_ERROR);
      // Control: today's non-strict parse reads it as an empty list.
      expect(parseCapIndex(body, 'rss').entries).toEqual([]);
    });

    it('RSS channel error beside items still throws', () => {
      const body = rss(`${RSS_META}${RSS_ITEM}<error>maintenance</error>`);
      expect(() => parseCapIndex(body, 'rss', STRICT)).toThrow(SHAPE_ERROR);
      expect(parseCapIndex(body, 'rss').entries).toHaveLength(1);
    });

    it('rss-level error beside a channel', () => {
      const body = rss(RSS_META, '<error>maintenance</error>');
      expect(() => parseCapIndex(body, 'rss', STRICT)).toThrow(SHAPE_ERROR);
      expect(parseCapIndex(body, 'rss').entries).toEqual([]);
    });

    it('Atom feed error with metadata', () => {
      const body = atom(`${ATOM_META}<error>maintenance</error>`);
      expect(() => parseCapIndex(body, 'atom', STRICT)).toThrow(SHAPE_ERROR);
      expect(parseCapIndex(body, 'atom').entries).toEqual([]);
    });

    it('bare Atom error envelope', () => {
      const body = atom('<error>maintenance</error>');
      expect(() => parseCapIndex(body, 'atom', STRICT)).toThrow(SHAPE_ERROR);
      expect(parseCapIndex(body, 'atom').entries).toEqual([]);
    });
  });

  describe('member-less envelope without provider metadata throws', () => {
    it('RSS channel with only a description', () => {
      const body = rss('<description>Service temporarily unavailable</description>');
      expect(() => parseCapIndex(body, 'rss', STRICT)).toThrow(SHAPE_ERROR);
      expect(parseCapIndex(body, 'rss').entries).toEqual([]);
    });

    it('RSS channel whose title and link are blank', () => {
      const body = rss('<title>  </title><link></link><status>down</status>');
      expect(() => parseCapIndex(body, 'rss', STRICT)).toThrow(SHAPE_ERROR);
      expect(parseCapIndex(body, 'rss').entries).toEqual([]);
    });

    it('Atom feed with only a generator', () => {
      const body = atom('<generator>Ideam</generator>');
      expect(() => parseCapIndex(body, 'atom', STRICT)).toThrow(SHAPE_ERROR);
      expect(parseCapIndex(body, 'atom').entries).toEqual([]);
    });

    it('Atom feed whose id, updated and title are blank', () => {
      const body = atom('<id> </id><updated></updated><title/><status>down</status>');
      expect(() => parseCapIndex(body, 'atom', STRICT)).toThrow(SHAPE_ERROR);
      expect(parseCapIndex(body, 'atom').entries).toEqual([]);
    });
  });

  describe('present non-element member is counted unavailable, not dropped', () => {
    it('RSS <item/> alone', () => {
      const body = rss(`${RSS_META}<item/>`);
      const strict = parseCapIndex(body, 'rss', STRICT);
      expect(strict.entries).toEqual([{}]);
      expect(normalizeIndexEntries(strict.entries)).toEqual({ entries: [], dropped: 1 });
      // Control: today's parse lets it vanish.
      expect(normalizeIndexEntries(parseCapIndex(body, 'rss').entries)).toEqual({ entries: [], dropped: 0 });
    });

    it('RSS text item beside a real item', () => {
      const body = rss(`${RSS_META}<item>junk</item>${RSS_ITEM}`);
      const normalized = normalizeIndexEntries(parseCapIndex(body, 'rss', STRICT).entries);
      expect(normalized.dropped).toBe(1);
      expect(normalized.entries.map(e => e.identifier)).toEqual(['nz-1']);
      expect(normalizeIndexEntries(parseCapIndex(body, 'rss').entries).dropped).toBe(0);
    });

    it('Atom <entry/> alone', () => {
      const body = atom(`${ATOM_META}<entry/>`);
      const strict = parseCapIndex(body, 'atom', STRICT);
      expect(strict.entries).toEqual([{}]);
      expect(normalizeIndexEntries(strict.entries)).toEqual({ entries: [], dropped: 1 });
      expect(normalizeIndexEntries(parseCapIndex(body, 'atom').entries)).toEqual({ entries: [], dropped: 0 });
    });

    it('Atom <entry/> beside a real entry', () => {
      const body = atom(`${ATOM_META}<entry/>${ATOM_ENTRY}`);
      const normalized = normalizeIndexEntries(parseCapIndex(body, 'atom', STRICT).entries);
      expect(normalized.dropped).toBe(1);
      expect(normalized.entries.map(e => e.identifier)).toEqual(['co-1']);
      expect(normalizeIndexEntries(parseCapIndex(body, 'atom').entries).dropped).toBe(0);
    });
  });

  describe('well-formed members parse the same with and without strict', () => {
    it('RSS', () => {
      const body = rss(`${RSS_META}${RSS_ITEM}`);
      const expected = [
        {
          identifier: 'nz-1',
          documentUrl: 'https://alerts.metservice.com/cap/alert?id=nz-1',
          published: 'Thu, 03 Dec 2026 20:53:53 +1300',
          author: undefined
        }
      ];
      expect(parseCapIndex(body, 'rss', STRICT)).toEqual({ entries: expected, trimmed: false });
      expect(parseCapIndex(body, 'rss')).toEqual({ entries: expected, trimmed: false });
    });

    it('Atom', () => {
      const body = atom(`${ATOM_META}${ATOM_ENTRY}`);
      const expected = [
        {
          identifier: 'co-1',
          documentUrl: 'https://alertascap.ideam.gov.co/ospa/xml/cap/co-1.xml',
          published: '2026-12-02T20:35:03+00:00',
          author: undefined
        }
      ];
      expect(parseCapIndex(body, 'atom', STRICT)).toEqual({ entries: expected, trimmed: false });
      expect(parseCapIndex(body, 'atom')).toEqual({ entries: expected, trimmed: false });
    });

    it('the item cap still trims at 200 under strict', () => {
      const items = Array.from({ length: 201 }, (_, i) => RSS_ITEM.replace(/nz-1/g, `nz-${i}`)).join('');
      const result = parseCapIndex(rss(`${RSS_META}${items}`), 'rss', STRICT);
      expect(result.trimmed).toBe(true);
      expect(result.entries).toHaveLength(200);
    });
  });

  describe('strict is independent of the age window', () => {
    it('a strict RSS index with a window drops only provably old items', () => {
      const old = RSS_ITEM.replace(/nz-1/g, 'nz-old').replace('Thu, 03 Dec 2026', 'Mon, 02 Nov 2026');
      const body = rss(`${RSS_META}${old}${RSS_ITEM}<item/>`);
      const notBeforeMs = Date.parse('2026-11-26T00:00:00Z');
      const normalized = normalizeIndexEntries(parseCapIndex(body, 'rss', { strict: true, notBeforeMs }).entries);
      expect(normalized.entries.map(e => e.identifier)).toEqual(['nz-1']);
      expect(normalized.dropped).toBe(1);
    });

    it('strict: false behaves as no option', () => {
      const body = rss(`${RSS_META}<error>maintenance</error>`);
      expect(parseCapIndex(body, 'rss', { strict: false }).entries).toEqual([]);
    });
  });
});
