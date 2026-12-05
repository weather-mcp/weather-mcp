import { describe, it, expect } from 'vitest';
import { MAX_ENVELOPE_METADATA_DEPTH, parseCapIndex } from '../../src/utils/capParse.js';

/**
 * On the strict and windowed index paths an `error` element anywhere in the envelope metadata,
 * to depth `MAX_ENVELOPE_METADATA_DEPTH`, refuses the index, and deeper nesting refuses too (B2,
 * G4). Members are not walked, text is never searched, and attribute, `#text` and processing-
 * instruction keys are leaves. The rejected alternatives each have a row that tells them apart:
 * the old direct-key check (the depth-2 rows), a regex over the raw XML (the CDATA, text and item
 * rows), a walk that enters members (the item rows), and a bound that returns instead of throwing
 * (the 9-level rows).
 */

const SHAPE_ERROR = 'Alert feed index has an unexpected shape';

const RSS_META =
  '<title>Metservice Public CAP Alerts</title><link>https://www.metservice.com</link>' +
  '<description>Current Watches, Warnings and Advisories for New Zealand issued by MetService</description>';
const RSS_STRICT = { strict: true, quietLinkHosts: ['alerts.metservice.com', 'www.metservice.com'] };
const RSS_ITEM =
  '<item><guid>nz-1</guid><pubDate>Thu, 03 Dec 2026 20:53:53 +1300</pubDate>' +
  '<link>https://alerts.metservice.com/cap/alert?id=nz-1</link></item>';

const ATOM_META =
  '<id>https://alertascap.ideam.gov.co/ospa/2026-12-02-2</id>' +
  '<updated>2026-12-02T20:35:03+00:00</updated>' +
  '<title>Current Watches, Warnings and Advisories Issued by Ideam</title>';
const ATOM_STRICT = { strict: true };
const ATOM_ENTRY =
  '<entry><id>co-1</id><updated>2026-12-02T20:35:03+00:00</updated>' +
  '<link type="application/cap+xml" href="https://alertascap.ideam.gov.co/ospa/xml/cap/co-1.xml"/></entry>';

// Mexico-shaped: windowed, not strict. Fixed anchor, never the clock (G67).
const MX_META = '<id>smn</id><updated>2026-12-03T05:00:00-06:00</updated>';
const MX_WINDOWED = { notBeforeMs: Date.parse('2026-11-26T00:00:00Z') };
const MX_ENTRY =
  '<entry><id>mx-1</id><updated>2026-12-03T04:00:00-06:00</updated>' +
  '<link rel="alternate" type="application/cap+xml" href="https://example.test/cap/mx-1.xml"/></entry>';

function rss(channelBody: string, rootExtra = ''): string {
  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0">${rootExtra}<channel>${channelBody}</channel></rss>`;
}

function atom(body: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom">${body}</feed>`;
}

/** `levels` nested elements `<l1><l2>…inner…</l2></l1>`; `inner` sits one level below the last. */
function nest(levels: number, inner: string): string {
  let xml = inner;
  for (let level = levels; level >= 1; level--) {
    xml = `<l${level}>${xml}</l${level}>`;
  }
  return xml;
}

const STATUS_DEPTH_2 = '<status><error>maintenance</error></status>';
const STATUS_DEPTH_3 = '<status><detail><error>maintenance</error></detail></status>';

describe('an error element nested in the envelope metadata refuses the index', () => {
  const cases: Array<{
    name: string;
    xml: string;
    kind: 'rss' | 'atom';
    options: Parameters<typeof parseCapIndex>[2];
  }> = [
    {
      name: 'strict RSS channel, depth 2, quiet',
      xml: rss(`${RSS_META}${STATUS_DEPTH_2}`),
      kind: 'rss',
      options: RSS_STRICT
    },
    {
      name: 'strict RSS channel, depth 3, quiet',
      xml: rss(`${RSS_META}${STATUS_DEPTH_3}`),
      kind: 'rss',
      options: RSS_STRICT
    },
    {
      name: 'strict RSS channel, depth 2, items present',
      xml: rss(`${RSS_META}${RSS_ITEM}${STATUS_DEPTH_2}`),
      kind: 'rss',
      options: RSS_STRICT
    },
    {
      name: 'strict RSS channel, depth 3, items present',
      xml: rss(`${RSS_META}${STATUS_DEPTH_3}${RSS_ITEM}`),
      kind: 'rss',
      options: RSS_STRICT
    },
    {
      name: 'strict RSS root beside the channel, depth 2',
      xml: rss(`${RSS_META}${RSS_ITEM}`, STATUS_DEPTH_2),
      kind: 'rss',
      options: RSS_STRICT
    },
    {
      name: 'strict Atom feed, depth 2, quiet',
      xml: atom(`${ATOM_META}${STATUS_DEPTH_2}`),
      kind: 'atom',
      options: ATOM_STRICT
    },
    {
      name: 'strict Atom feed, depth 3, quiet',
      xml: atom(`${ATOM_META}${STATUS_DEPTH_3}`),
      kind: 'atom',
      options: ATOM_STRICT
    },
    {
      name: 'strict Atom feed, depth 2, entries present',
      xml: atom(`${ATOM_META}${ATOM_ENTRY}${STATUS_DEPTH_2}`),
      kind: 'atom',
      options: ATOM_STRICT
    },
    {
      name: 'windowed Atom (Mexico-shaped), depth 2, metadata only',
      xml: atom(`${MX_META}${STATUS_DEPTH_2}`),
      kind: 'atom',
      options: MX_WINDOWED
    },
    {
      name: 'windowed Atom (Mexico-shaped), depth 3, entries present',
      xml: atom(`${MX_META}${MX_ENTRY}${STATUS_DEPTH_3}`),
      kind: 'atom',
      options: MX_WINDOWED
    },
    {
      name: 'namespaced error element (prefix removed by the parser)',
      xml: rss(`${RSS_META}<status xmlns:x="urn:x"><x:error>maintenance</x:error></status>`),
      kind: 'rss',
      options: RSS_STRICT
    },
    {
      name: 'an empty error element in a repeated metadata element',
      xml: atom(`${ATOM_META}<category term="a"/><category term="b"><error/></category>`),
      kind: 'atom',
      options: ATOM_STRICT
    }
  ];

  for (const { name, xml, kind, options } of cases) {
    it(name, () => {
      expect(() => parseCapIndex(xml, kind, options)).toThrow(SHAPE_ERROR);
    });
  }
});

describe('the walk is bounded at MAX_ENVELOPE_METADATA_DEPTH and refuses past it', () => {
  it('is 8', () => {
    expect(MAX_ENVELOPE_METADATA_DEPTH).toBe(8);
  });

  it('an error key at depth 8 throws', () => {
    const xml = rss(`${RSS_META}${nest(7, '<error>maintenance</error>')}`);
    expect(() => parseCapIndex(xml, 'rss', RSS_STRICT)).toThrow(SHAPE_ERROR);
  });

  it('9 levels of nesting with no error throws (strict RSS, quiet channel)', () => {
    const xml = rss(`${RSS_META}${nest(9, 'v')}`);
    expect(() => parseCapIndex(xml, 'rss', RSS_STRICT)).toThrow(SHAPE_ERROR);
  });

  it('9 levels of nesting with no error throws (strict Atom, quiet feed)', () => {
    const xml = atom(`${ATOM_META}${nest(9, 'v')}`);
    expect(() => parseCapIndex(xml, 'atom', ATOM_STRICT)).toThrow(SHAPE_ERROR);
  });

  it('9 levels of nesting with no error throws (windowed Atom)', () => {
    const xml = atom(`${MX_META}${MX_ENTRY}${nest(9, 'v')}`);
    expect(() => parseCapIndex(xml, 'atom', MX_WINDOWED)).toThrow(SHAPE_ERROR);
  });

  it('8 levels of nesting with no error passes as a quiet envelope', () => {
    const xml = rss(`${RSS_META}${nest(8, 'v')}`);
    expect(parseCapIndex(xml, 'rss', RSS_STRICT)).toEqual({ entries: [], trimmed: false });
  });

  it('an attributed text leaf at depth 8 passes (#text and @_ keys are leaves)', () => {
    const xml = rss(`${RSS_META}${nest(7, '<l8 unit="u">v</l8>')}`);
    expect(parseCapIndex(xml, 'rss', RSS_STRICT)).toEqual({ entries: [], trimmed: false });
  });

  it('a real child element at depth 9 under an attributed element refuses', () => {
    const xml = rss(`${RSS_META}${nest(7, '<l8 unit="u"><child>v</child></l8>')}`);
    expect(() => parseCapIndex(xml, 'rss', RSS_STRICT)).toThrow(SHAPE_ERROR);
  });
});

describe('what the walk does not refuse', () => {
  it('an item containing an error element is listed as today (strict RSS)', () => {
    const item =
      '<item><guid>nz-2</guid><link>https://alerts.metservice.com/cap/alert?id=nz-2</link>' +
      '<error>bad item</error></item>';
    const result = parseCapIndex(rss(`${RSS_META}${item}${RSS_ITEM}`), 'rss', RSS_STRICT);
    expect(result.entries.map(entry => entry.identifier)).toEqual(['nz-2', 'nz-1']);
  });

  it('an entry containing an error element is listed as today (strict Atom)', () => {
    const entry =
      '<entry><id>co-2</id><error>bad entry</error>' +
      '<link type="application/cap+xml" href="https://alertascap.ideam.gov.co/ospa/xml/cap/co-2.xml"/></entry>';
    const result = parseCapIndex(atom(`${ATOM_META}${entry}`), 'atom', ATOM_STRICT);
    expect(result.entries.map(e => e.identifier)).toEqual(['co-2']);
  });

  it('an entry containing an error element is listed as today (windowed Atom)', () => {
    const entry =
      '<entry><id>mx-2</id><updated>2026-12-03T04:00:00-06:00</updated><error>bad entry</error>' +
      '<link rel="alternate" type="application/cap+xml" href="https://example.test/cap/mx-2.xml"/></entry>';
    const result = parseCapIndex(atom(`${MX_META}${entry}`), 'atom', MX_WINDOWED);
    expect(result.entries.map(e => e.identifier)).toEqual(['mx-2']);
  });

  it('channel description text "error in previous issue" passes', () => {
    const meta =
      '<title>Metservice Public CAP Alerts</title><link>https://www.metservice.com</link>' +
      '<description>Correction: error in previous issue</description>';
    expect(parseCapIndex(rss(meta), 'rss', RSS_STRICT)).toEqual({ entries: [], trimmed: false });
  });

  it('a CDATA channel description containing <error> passes', () => {
    const meta =
      '<title>Metservice Public CAP Alerts</title><link>https://www.metservice.com</link>' +
      '<description><![CDATA[<error>not an element</error>]]></description>';
    expect(parseCapIndex(rss(meta), 'rss', RSS_STRICT)).toEqual({ entries: [], trimmed: false });
  });

  it('an item CDATA description containing <error> passes and the item is listed', () => {
    const item =
      '<item><guid>nz-3</guid><link>https://alerts.metservice.com/cap/alert?id=nz-3</link>' +
      '<description><![CDATA[<error>quoted in the warning text</error>]]></description></item>';
    const result = parseCapIndex(rss(`${RSS_META}${item}`), 'rss', RSS_STRICT);
    expect(result.entries.map(entry => entry.identifier)).toEqual(['nz-3']);
  });

  it('an error attribute on channel metadata is a leaf, not an element', () => {
    const meta =
      '<title error="none">Metservice Public CAP Alerts</title><link>https://www.metservice.com</link>' +
      '<status error="0">ok</status>';
    expect(parseCapIndex(rss(meta), 'rss', RSS_STRICT)).toEqual({ entries: [], trimmed: false });
  });

  it('an error attribute on Atom feed metadata is a leaf, not an element', () => {
    const xml = atom(`${ATOM_META}<generator error="0" version="1">gen</generator>${ATOM_ENTRY}`);
    expect(parseCapIndex(xml, 'atom', ATOM_STRICT).entries.map(e => e.identifier)).toEqual(['co-1']);
  });

  it('loose RSS control: the depth-2 body with no strict and no window parses as today', () => {
    const result = parseCapIndex(rss(`${RSS_META}${STATUS_DEPTH_2}${RSS_ITEM}`), 'rss');
    expect(result.entries.map(entry => entry.identifier)).toEqual(['nz-1']);
    expect(parseCapIndex(rss(`${RSS_META}${STATUS_DEPTH_2}`), 'rss')).toEqual({ entries: [], trimmed: false });
  });

  it('loose Atom control: the depth-2 body with no strict and no window parses as today', () => {
    const result = parseCapIndex(atom(`${ATOM_META}${STATUS_DEPTH_2}${ATOM_ENTRY}`), 'atom');
    expect(result.entries.map(e => e.identifier)).toEqual(['co-1']);
    expect(parseCapIndex(atom(`${ATOM_META}${STATUS_DEPTH_2}`), 'atom')).toEqual({ entries: [], trimmed: false });
  });
});
