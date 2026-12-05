import { describe, it, expect } from 'vitest';
import { normalizeIndexEntries, parseCapIndex } from '../../src/utils/capParse.js';

/**
 * The opt-in strict index shape (`parseCapIndex(..., { strict: true })`), independent of the age
 * window: an envelope-level `error` element throws, a member-less envelope needs provider metadata,
 * and a present non-element member is counted in `nonElementCount`, outside the item cap, and
 * reaches the unavailable count (G4). Every row has a non-strict control that pins today's result for the same body.
 *
 * Envelopes follow the live shapes seen on 2026-12-03: IDEAM's Atom feed carries `id`, `updated`
 * and `title`; NCM's and MetService's RSS channels carry `title` and `link`. A member-less strict
 * envelope is quiet only with that full set, and an RSS link must be https on a host in
 * `quietLinkHosts` (codex-B1): a maintenance body that keeps the feed's title is not an all-clear.
 */

const SHAPE_ERROR = 'Alert feed index has an unexpected shape';
const STRICT = { strict: true };
/** Strict with the hosts the service passes for the live RSS feeds (NCM's own host; MetService's home page). */
const STRICT_RSS = { strict: true, quietLinkHosts: ['www.ncm.gov.sa', 'alerts.metservice.com', 'www.metservice.com'] };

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
      expect(parseCapIndex(rss(RSS_META), 'rss', STRICT_RSS)).toEqual({ entries: [], trimmed: false });
    });

    it('NCM-shaped channel (title, own-host link, image) and no item', () => {
      const body = rss(
        '<title>Early Warning System from National Center of Meteorology, Saudi Arabia</title>' +
          '<link>https://www.ncm.gov.sa/en/cap-alerts</link><language>en</language>' +
          '<image><title>NCM</title><url>https://www.ncm.gov.sa/logo.png</url>' +
          '<link>https://www.ncm.gov.sa/en/cap-alerts</link></image>'
      );
      expect(parseCapIndex(body, 'rss', STRICT_RSS)).toEqual({ entries: [], trimmed: false });
    });

    it('Atom feed with id, updated and title and no entry', () => {
      expect(parseCapIndex(atom(ATOM_META), 'atom', STRICT)).toEqual({ entries: [], trimmed: false });
    });
  });

  describe('feed-shaped maintenance body without the full quiet envelope throws (codex-B1)', () => {
    const MAINTENANCE_TITLE = '<title>Service temporarily unavailable</title>';
    const rows: Array<{ name: string; body: string; kind: 'rss' | 'atom' }> = [
      { name: 'RSS title only', body: rss(MAINTENANCE_TITLE), kind: 'rss' },
      { name: 'RSS feed title only', body: rss('<title>Metservice Public CAP Alerts</title>'), kind: 'rss' },
      { name: 'RSS link only', body: rss('<link>https://www.ncm.gov.sa/en/cap-alerts</link>'), kind: 'rss' },
      {
        name: 'RSS title + off-allowlist link',
        body: rss(`${MAINTENANCE_TITLE}<link>https://status.example.net/</link>`),
        kind: 'rss'
      },
      {
        name: 'RSS title + http link on a listed host',
        body: rss(`${MAINTENANCE_TITLE}<link>http://www.metservice.com</link>`),
        kind: 'rss'
      },
      {
        name: 'RSS title + listed host with a port',
        body: rss(`${MAINTENANCE_TITLE}<link>https://www.metservice.com:8443/</link>`),
        kind: 'rss'
      },
      {
        name: 'RSS title + listed host with userinfo',
        body: rss(`${MAINTENANCE_TITLE}<link>https://user@www.metservice.com/</link>`),
        kind: 'rss'
      },
      { name: 'RSS title + unparseable link', body: rss(`${MAINTENANCE_TITLE}<link>not a url</link>`), kind: 'rss' },
      { name: 'Atom title only', body: atom(MAINTENANCE_TITLE), kind: 'atom' },
      {
        name: 'Atom id + title without updated',
        body: atom(`<id>https://alertascap.ideam.gov.co/ospa/2026-12-02-2</id>${MAINTENANCE_TITLE}`),
        kind: 'atom'
      },
      {
        name: 'Atom id + updated without title',
        body: atom('<id>https://alertascap.ideam.gov.co/ospa/2026-12-02-2</id><updated>2026-12-02T20:35:03+00:00</updated>'),
        kind: 'atom'
      },
      {
        name: 'Atom updated + title without id',
        body: atom(`<updated>2026-12-02T20:35:03+00:00</updated>${MAINTENANCE_TITLE}`),
        kind: 'atom'
      }
    ];

    it.each(rows)('$name: strict throws, non-strict reads an empty list', ({ body, kind }) => {
      expect(() => parseCapIndex(body, kind, STRICT_RSS)).toThrow(SHAPE_ERROR);
      expect(parseCapIndex(body, kind).entries).toEqual([]);
    });

    it('a quiet RSS channel throws when the parse is given no quiet link hosts', () => {
      expect(() => parseCapIndex(rss(RSS_META), 'rss', STRICT)).toThrow(SHAPE_ERROR);
      expect(() => parseCapIndex(rss(RSS_META), 'rss', { strict: true, quietLinkHosts: [] })).toThrow(SHAPE_ERROR);
    });

    it('quietLinkHosts is ignored without strict', () => {
      const body = rss(MAINTENANCE_TITLE);
      expect(parseCapIndex(body, 'rss', { quietLinkHosts: ['www.metservice.com'] }).entries).toEqual([]);
    });
  });

  describe('envelope-level error element throws', () => {
    it('RSS channel error', () => {
      const body = rss(`${RSS_META}<error>maintenance</error>`);
      expect(() => parseCapIndex(body, 'rss', STRICT_RSS)).toThrow(SHAPE_ERROR);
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
      expect(() => parseCapIndex(body, 'rss', STRICT_RSS)).toThrow(SHAPE_ERROR);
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
      expect(() => parseCapIndex(body, 'rss', STRICT_RSS)).toThrow(SHAPE_ERROR);
      expect(parseCapIndex(body, 'rss').entries).toEqual([]);
    });

    it('RSS channel whose title and link are blank', () => {
      const body = rss('<title>  </title><link></link><status>down</status>');
      expect(() => parseCapIndex(body, 'rss', STRICT_RSS)).toThrow(SHAPE_ERROR);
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
      expect(strict.entries).toEqual([]);
      expect(strict.nonElementCount).toBe(1);
      expect(normalizeIndexEntries(strict.entries)).toEqual({ entries: [], dropped: 0 });
      // Control: today's parse lets it vanish.
      expect(normalizeIndexEntries(parseCapIndex(body, 'rss').entries)).toEqual({ entries: [], dropped: 0 });
    });

    it('RSS text item beside a real item', () => {
      const body = rss(`${RSS_META}<item>junk</item>${RSS_ITEM}`);
      const strict = parseCapIndex(body, 'rss', STRICT);
      const normalized = normalizeIndexEntries(strict.entries);
      expect(normalized.dropped).toBe(0);
      expect(strict.nonElementCount).toBe(1);
      expect(normalized.entries.map(e => e.identifier)).toEqual(['nz-1']);
      expect(normalizeIndexEntries(parseCapIndex(body, 'rss').entries).dropped).toBe(0);
    });

    it('Atom <entry/> alone', () => {
      const body = atom(`${ATOM_META}<entry/>`);
      const strict = parseCapIndex(body, 'atom', STRICT);
      expect(strict.entries).toEqual([]);
      expect(strict.nonElementCount).toBe(1);
      expect(normalizeIndexEntries(strict.entries)).toEqual({ entries: [], dropped: 0 });
      expect(normalizeIndexEntries(parseCapIndex(body, 'atom').entries)).toEqual({ entries: [], dropped: 0 });
    });

    it('Atom <entry/> beside a real entry', () => {
      const body = atom(`${ATOM_META}<entry/>${ATOM_ENTRY}`);
      const strict = parseCapIndex(body, 'atom', STRICT);
      const normalized = normalizeIndexEntries(strict.entries);
      expect(normalized.dropped).toBe(0);
      expect(strict.nonElementCount).toBe(1);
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
      const result = parseCapIndex(body, 'rss', { strict: true, notBeforeMs });
      const normalized = normalizeIndexEntries(result.entries);
      expect(normalized.entries.map(e => e.identifier)).toEqual(['nz-1']);
      expect(normalized.dropped).toBe(0);
      expect(result.nonElementCount).toBe(1);
    });

    it('strict: false behaves as no option', () => {
      const body = rss(`${RSS_META}<error>maintenance</error>`);
      expect(parseCapIndex(body, 'rss', { strict: false }).entries).toEqual([]);
    });
  });

  describe('a window that ages out every member needs the same quiet envelope (codex-B2)', () => {
    // Live INMET channel shape (probe 2026-12-03); the hosts are the ones the service passes for br.
    const INMET_META = '<title>Avisos</title><link>https://avisos.inmet.gov.br</link>';
    const INMET_HOSTS = ['apiprevmet3.inmet.gov.br', 'avisos.inmet.gov.br'];
    const notBeforeMs = Date.parse('2026-11-26T00:00:00Z');
    const WINDOWED = { strict: true, quietLinkHosts: INMET_HOSTS, notBeforeMs };
    const oldItem = (id: string): string =>
      `<item><guid>${id}</guid><link>https://apiprevmet3.inmet.gov.br/avisos/rss/${id}</link>` +
      '<pubDate>Tue, 24 Nov 2026 12:00:00 +0000</pubDate></item>';
    const freshItem =
      '<item><guid>fresh</guid><link>https://apiprevmet3.inmet.gov.br/avisos/rss/fresh</link>' +
      '<pubDate>Thu, 03 Dec 2026 00:00:00 +0000</pubDate></item>';

    it('the live quiet channel with only old items is an honest empty', () => {
      const body = rss(`${INMET_META}${oldItem('a')}${oldItem('b')}`);
      expect(parseCapIndex(body, 'rss', WINDOWED)).toEqual({ entries: [], trimmed: false });
    });

    const refused: Array<{ name: string; meta: string }> = [
      { name: 'foreign link', meta: '<title>Maintenance</title><link>https://example.invalid</link>' },
      { name: 'title only', meta: '<title>Avisos</title>' },
      { name: 'http link on the quiet host', meta: '<title>Avisos</title><link>http://avisos.inmet.gov.br</link>' }
    ];

    it.each(refused)('$name with only old items throws; unwindowed, the same body keeps its item', ({ meta }) => {
      const body = rss(`${meta}${oldItem('a')}`);
      expect(() => parseCapIndex(body, 'rss', WINDOWED)).toThrow(SHAPE_ERROR);
      // Control: no window, so no member ages out and the envelope is not consulted (unchanged).
      const unwindowed = parseCapIndex(body, 'rss', { strict: true, quietLinkHosts: INMET_HOSTS });
      expect(unwindowed.entries.map(e => e.identifier)).toEqual(['a']);
    });

    it('a window that keeps one item is unchanged, even under a foreign channel', () => {
      const body = rss(`<title>Maintenance</title><link>https://example.invalid</link>${oldItem('a')}${freshItem}`);
      expect(parseCapIndex(body, 'rss', WINDOWED).entries.map(e => e.identifier)).toEqual(['fresh']);
    });

    it('a non-element member beside old items is still counted unavailable', () => {
      const body = rss(`<title>Maintenance</title><link>https://example.invalid</link>${oldItem('a')}<item/>`);
      const result = parseCapIndex(body, 'rss', WINDOWED);
      expect(result.entries).toEqual([]);
      expect(result.nonElementCount).toBe(1);
      expect(normalizeIndexEntries(result.entries)).toEqual({ entries: [], dropped: 0 });
    });

    describe('windowed, not strict (Mexico-shaped Atom): the any-one-field rule applies in the same place', () => {
      const OPEN = '<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom">';
      const oldEntry =
        '<entry><id>mx-old</id><updated>2026-11-20T05:00:00-06:00</updated>' +
        '<link rel="alternate" type="application/cap+xml" href="https://example.test/cap/mx-old.xml"/></entry>';
      const MX = { notBeforeMs };

      it('every entry old, live SMN metadata (updated only): honest empty', () => {
        const body = `${OPEN}<updated>2026-12-03T05:00:00-06:00</updated>${oldEntry}</feed>`;
        expect(parseCapIndex(body, 'atom', MX)).toEqual({ entries: [], trimmed: false });
      });

      it('every entry old, no feed metadata: throws (pinned decision)', () => {
        const body = `${OPEN}<status>maintenance</status>${oldEntry}</feed>`;
        expect(() => parseCapIndex(body, 'atom', MX)).toThrow(SHAPE_ERROR);
        // Control: unwindowed, the same body reads its entry.
        expect(parseCapIndex(body, 'atom').entries.map(e => e.identifier)).toEqual(['mx-old']);
      });
    });
  });
});
