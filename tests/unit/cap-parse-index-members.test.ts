import { describe, it, expect } from 'vitest';
import { MAX_INDEX_ITEMS, parseCapIndex } from '../../src/utils/capParse.js';

/**
 * A non-element index member (`<item/>`, `<entry/>`, text) on a strict or windowed index is
 * counted in `nonElementCount`, never listed and never capped, so it cannot take an item-cap
 * slot from a real warning (B1, G8). The rejected alternatives each have a row that tells them
 * apart: keeping the empty entries after the cap (the `≤ MAX_INDEX_ITEMS` assertions), a
 * separate cap on the count (the 201 row), and the old mixed slice (the 200-ahead rows).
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
const NOT_BEFORE = Date.parse('2026-11-26T00:00:00Z');
const MX_META = '<id>smn</id><updated>2026-12-03T05:00:00-06:00</updated>';
const MX_WINDOWED = { notBeforeMs: NOT_BEFORE };
const mxEntry = (id: string, updated: string): string =>
  `<entry><id>${id}</id><updated>${updated}</updated>` +
  `<link rel="alternate" type="application/cap+xml" href="https://example.test/cap/${id}.xml"/></entry>`;
const MX_ENTRY = mxEntry('mx-1', '2026-12-03T04:00:00-06:00');

function rss(channelBody: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel>${channelBody}</channel></rss>`;
}

function atom(body: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom">${body}</feed>`;
}

const repeat = (member: string, n: number): string => member.repeat(n);

describe('non-element members never take an item-cap slot', () => {
  const ahead: Array<{
    name: string;
    build: (nonElements: string) => string;
    kind: 'rss' | 'atom';
    options: Parameters<typeof parseCapIndex>[2];
    member: string;
    text: string;
    id: string;
  }> = [
    {
      name: 'strict RSS',
      build: nonElements => rss(`${RSS_META}${nonElements}${RSS_ITEM}`),
      kind: 'rss',
      options: RSS_STRICT,
      member: '<item/>',
      text: '<item>junk</item>',
      id: 'nz-1'
    },
    {
      name: 'strict Atom',
      build: nonElements => atom(`${ATOM_META}${nonElements}${ATOM_ENTRY}`),
      kind: 'atom',
      options: ATOM_STRICT,
      member: '<entry/>',
      text: '<entry>text</entry>',
      id: 'co-1'
    },
    {
      name: 'windowed Atom (Mexico-shaped, not strict)',
      build: nonElements => atom(`${MX_META}${nonElements}${MX_ENTRY}`),
      kind: 'atom',
      options: MX_WINDOWED,
      member: '<entry/>',
      text: '<entry>text</entry>',
      id: 'mx-1'
    }
  ];

  it.each(ahead)('$name: 200 empty members ahead of one element leave the element listed', row => {
    const result = parseCapIndex(row.build(repeat(row.member, 200)), row.kind, row.options);
    expect(result.entries.map(e => e.identifier)).toEqual([row.id]);
    expect(result.trimmed).toBe(false);
    expect(result.nonElementCount).toBe(200);
    expect(result.entries.length).toBeLessThanOrEqual(MAX_INDEX_ITEMS);
  });

  it.each(ahead)('$name: 200 text members ahead of one element leave the element listed', row => {
    const result = parseCapIndex(row.build(repeat(row.text, 200)), row.kind, row.options);
    expect(result.entries.map(e => e.identifier)).toEqual([row.id]);
    expect(result.trimmed).toBe(false);
    expect(result.nonElementCount).toBe(200);
    expect(result.entries.length).toBeLessThanOrEqual(MAX_INDEX_ITEMS);
  });

  it.each(ahead)('$name: 201 non-elements and one element count all 201', row => {
    const result = parseCapIndex(row.build(repeat(row.member, 201)), row.kind, row.options);
    expect(result.entries.map(e => e.identifier)).toEqual([row.id]);
    expect(result.trimmed).toBe(false);
    expect(result.nonElementCount).toBe(201);
  });

  it('strict RSS: 201 elements still trim at 200, with no nonElementCount key', () => {
    const items = Array.from({ length: 201 }, (_, i) => RSS_ITEM.replace(/nz-1/g, `nz-${i}`)).join('');
    const result = parseCapIndex(rss(`${RSS_META}${items}`), 'rss', RSS_STRICT);
    expect(result.trimmed).toBe(true);
    expect(result.entries).toHaveLength(MAX_INDEX_ITEMS);
    expect('nonElementCount' in result).toBe(false);
  });

  it('strict Atom: 201 elements still trim at 200, with no nonElementCount key', () => {
    const entries = Array.from({ length: 201 }, (_, i) => ATOM_ENTRY.replace(/co-1/g, `co-${i}`)).join('');
    const result = parseCapIndex(atom(`${ATOM_META}${entries}`), 'atom', ATOM_STRICT);
    expect(result.trimmed).toBe(true);
    expect(result.entries).toHaveLength(MAX_INDEX_ITEMS);
    expect('nonElementCount' in result).toBe(false);
  });

  it('201 elements behind 5 non-elements trim the elements only and count the 5', () => {
    const items = Array.from({ length: 201 }, (_, i) => RSS_ITEM.replace(/nz-1/g, `nz-${i}`)).join('');
    const result = parseCapIndex(rss(`${RSS_META}${repeat('<item/>', 5)}${items}`), 'rss', RSS_STRICT);
    expect(result.trimmed).toBe(true);
    expect(result.entries).toHaveLength(MAX_INDEX_ITEMS);
    expect(result.entries[0].identifier).toBe('nz-0');
    expect(result.nonElementCount).toBe(5);
  });
});

describe('a list of only non-elements is not member-less', () => {
  const FOREIGN_RSS = '<title>Maintenance</title><link>https://example.invalid</link>';
  const FOREIGN_ATOM = '<title>Maintenance</title>';

  const rows: Array<{
    name: string;
    body: string;
    kind: 'rss' | 'atom';
    options: Parameters<typeof parseCapIndex>[2];
    count: number;
  }> = [
    {
      name: 'strict RSS, quiet channel',
      body: rss(`${RSS_META}${repeat('<item/>', 3)}`),
      kind: 'rss',
      options: RSS_STRICT,
      count: 3
    },
    {
      name: 'strict RSS, foreign channel',
      body: rss(`${FOREIGN_RSS}${repeat('<item/>', 3)}`),
      kind: 'rss',
      options: RSS_STRICT,
      count: 3
    },
    {
      name: 'strict Atom, quiet feed',
      body: atom(`${ATOM_META}${repeat('<entry/>', 2)}`),
      kind: 'atom',
      options: ATOM_STRICT,
      count: 2
    },
    {
      name: 'strict Atom, foreign feed',
      body: atom(`${FOREIGN_ATOM}${repeat('<entry/>', 2)}`),
      kind: 'atom',
      options: ATOM_STRICT,
      count: 2
    },
    {
      name: 'windowed Atom, quiet feed',
      body: atom(`${MX_META}<entry>text</entry>`),
      kind: 'atom',
      options: MX_WINDOWED,
      count: 1
    },
    {
      name: 'windowed Atom, no metadata',
      body: atom('<entry>text</entry><entry/>'),
      kind: 'atom',
      options: MX_WINDOWED,
      count: 2
    }
  ];

  it.each(rows)('$name: no throw, no entries, every member counted', ({ body, kind, options, count }) => {
    const result = parseCapIndex(body, kind, options);
    expect(result).toEqual({ entries: [], trimmed: false, nonElementCount: count });
  });
});

describe('a window that ages out every element beside a non-element (Recon row 2)', () => {
  const OLD_PUB = 'Tue, 24 Nov 2026 12:00:00 +0000';
  const oldItem =
    '<item><guid>old</guid><link>https://alerts.metservice.com/cap/alert?id=old</link>' +
    `<pubDate>${OLD_PUB}</pubDate></item>`;
  const FOREIGN_RSS = '<title>Maintenance</title><link>https://example.invalid</link>';

  it('strict windowed RSS under a foreign channel: no throw, count 1', () => {
    const body = rss(`${FOREIGN_RSS}${oldItem}<item/>`);
    const result = parseCapIndex(body, 'rss', { ...RSS_STRICT, notBeforeMs: NOT_BEFORE });
    expect(result).toEqual({ entries: [], trimmed: false, nonElementCount: 1 });
  });

  it('windowed Atom with no metadata: no throw, count 1', () => {
    const body = atom(`${mxEntry('mx-old', '2026-11-20T05:00:00-06:00')}<entry/>`);
    const result = parseCapIndex(body, 'atom', MX_WINDOWED);
    expect(result).toEqual({ entries: [], trimmed: false, nonElementCount: 1 });
  });

  it('control: the same bodies without the non-element still throw', () => {
    expect(() =>
      parseCapIndex(rss(`${FOREIGN_RSS}${oldItem}`), 'rss', { ...RSS_STRICT, notBeforeMs: NOT_BEFORE })
    ).toThrow(SHAPE_ERROR);
    expect(() =>
      parseCapIndex(atom(mxEntry('mx-old', '2026-11-20T05:00:00-06:00')), 'atom', MX_WINDOWED)
    ).toThrow(SHAPE_ERROR);
  });
});

describe('the loose paths never set the key', () => {
  it('unwindowed, non-strict RSS and Atom drop non-elements silently, as before', () => {
    const rssResult = parseCapIndex(rss(`${RSS_META}<item/>${RSS_ITEM}`), 'rss');
    expect('nonElementCount' in rssResult).toBe(false);
    const atomResult = parseCapIndex(atom(`${ATOM_META}<entry/>${ATOM_ENTRY}`), 'atom');
    expect('nonElementCount' in atomResult).toBe(false);
  });
});

describe('an attributed member with no child field is a non-element (diff review codex-B1)', () => {
  // The compact parser keeps attributes, so `<item xml:lang="en"/>` parses to `{ '@_lang': 'en' }`
  // and `<item xml:lang="en">unknown</item>` to `{ '#text': 'unknown', '@_lang': 'en' }`. Both are
  // plain objects with no child field; neither may take a cap slot from the covering element (G8).
  const rows: Array<{
    name: string;
    form: 'attributed-empty' | 'attributed-text';
    body: string;
    kind: 'rss' | 'atom';
    options: Parameters<typeof parseCapIndex>[2];
    id: string;
  }> = [
    {
      name: 'strict RSS',
      form: 'attributed-empty',
      body: rss(`${RSS_META}${repeat('<item xml:lang="en"/>', 200)}${RSS_ITEM}`),
      kind: 'rss',
      options: RSS_STRICT,
      id: 'nz-1'
    },
    {
      name: 'strict RSS',
      form: 'attributed-text',
      body: rss(`${RSS_META}${repeat('<item xml:lang="en">unknown</item>', 200)}${RSS_ITEM}`),
      kind: 'rss',
      options: RSS_STRICT,
      id: 'nz-1'
    },
    {
      name: 'strict Atom',
      form: 'attributed-empty',
      body: atom(`${ATOM_META}${repeat('<entry xml:lang="en"/>', 200)}${ATOM_ENTRY}`),
      kind: 'atom',
      options: ATOM_STRICT,
      id: 'co-1'
    },
    {
      name: 'strict Atom',
      form: 'attributed-text',
      body: atom(`${ATOM_META}${repeat('<entry xml:lang="en">text</entry>', 200)}${ATOM_ENTRY}`),
      kind: 'atom',
      options: ATOM_STRICT,
      id: 'co-1'
    },
    {
      name: 'windowed Atom (Mexico-shaped, not strict)',
      form: 'attributed-empty',
      body: atom(`${MX_META}${repeat('<entry xml:lang="es"/>', 200)}${MX_ENTRY}`),
      kind: 'atom',
      options: MX_WINDOWED,
      id: 'mx-1'
    },
    {
      name: 'windowed Atom (Mexico-shaped, not strict)',
      form: 'attributed-text',
      body: atom(`${MX_META}${repeat('<entry xml:lang="es">text</entry>', 200)}${MX_ENTRY}`),
      kind: 'atom',
      options: MX_WINDOWED,
      id: 'mx-1'
    }
  ];

  it.each(rows)('$name, $form: 200 ahead of one element leave the element listed, count 200', row => {
    const result = parseCapIndex(row.body, row.kind, row.options);
    expect(result.entries.map(e => e.identifier)).toEqual([row.id]);
    expect(result.trimmed).toBe(false);
    expect(result.nonElementCount).toBe(200);
  });
});
