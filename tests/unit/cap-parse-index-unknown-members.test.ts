import { describe, it, expect } from 'vitest';
import { parseCapIndex } from '../../src/utils/capParse.js';

/**
 * An unrecognised structured envelope member of a checked index (strict or windowed) is counted in
 * `unknownMemberCount` with `reportUnknownMembers: true`, never listed and never named (G4: an unread
 * member is not an empty list). The count has no cap (G8). Standard RSS 2.0 channel and Atom 1.0 feed
 * names, `channel` on the rss root, and scalar or attribute-only extensions are not counted. A counted
 * member skips the quiet refusal in both places: the member key absent, and every member aged out.
 *
 * The standard names are written out here, never imported (G160), so dropping a name from a set in
 * the module turns its row red. Windowed rows use a fixed anchor, never the clock (G67).
 */

const SHAPE_ERROR = 'Alert feed index has an unexpected shape';

const NOT_BEFORE = Date.parse('2026-11-26T00:00:00Z');
const RSS_FRESH = 'Wed, 02 Dec 2026 12:00:00 GMT';
const RSS_OLD = 'Mon, 01 Jan 2024 00:00:00 GMT';
const ATOM_FRESH = '2026-12-02T20:35:03+00:00';
const ATOM_OLD = '2024-01-01T00:00:00+00:00';

const RSS_HOSTS = ['www.metservice.com'];
const RSS_META =
  '<title>Metservice Public CAP Alerts</title><link>https://www.metservice.com</link>' +
  '<description>Current Watches, Warnings and Advisories</description>';
const ATOM_META = '<id>https://example.test/feed</id><updated>2026-12-02T20:35:03+00:00</updated><title>Alerts</title>';

const rssItemBody = (id: string, pubDate = RSS_FRESH): string =>
  `<guid>${id}</guid><link>https://www.metservice.com/cap/${id}.xml</link><pubDate>${pubDate}</pubDate>`;
const atomEntryBody = (id: string, updated = ATOM_FRESH): string =>
  `<id>${id}</id><updated>${updated}</updated><link type="application/cap+xml" href="https://example.test/cap/${id}.xml"/>`;

function rss(channelBody: string, rootExtra = ''): string {
  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0">${rootExtra}<channel>${channelBody}</channel></rss>`;
}

function atom(body: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom">${body}</feed>`;
}

type Options = NonNullable<Parameters<typeof parseCapIndex>[2]>;

interface Config {
  name: string;
  kind: 'rss' | 'atom';
  windowed: boolean;
  options: Options;
  wrap: (body: string) => string;
  meta: string;
  /** Envelope metadata the config's quiet rule refuses. */
  foreignMeta: string;
  real: (id: string, stamp?: string) => string;
  old: string;
  /** Renamed warning members, each with the count it must give. */
  renamed: Array<{ label: string; xml: string; count: number }>;
  /** Standard envelope names, written out (G160). */
  standardNames: string[];
  /** Names that are standard only in the other format or in another case: each is unknown here. */
  lookalikeNames: string[];
  /** The real children of the format's structured metadata member, never counted. */
  realMetadata: Array<{ label: string; xml: string }>;
}

const RSS_CHANNEL_NAMES = [
  'title',
  'link',
  'description',
  'language',
  'copyright',
  'managingEditor',
  'webMaster',
  'pubDate',
  'lastBuildDate',
  'category',
  'generator',
  'docs',
  'cloud',
  'ttl',
  'image',
  'rating',
  'textInput',
  'skipHours',
  'skipDays'
];
const ATOM_FEED_NAMES = [
  'author',
  'category',
  'contributor',
  'generator',
  'icon',
  'id',
  'link',
  'logo',
  'rights',
  'subtitle',
  'title',
  'updated'
];

// Exact, case-sensitive names per format: a name standard only in the other format, or in another case, is unknown.
const RSS_LOOKALIKES = ['Image', 'author'];
const ATOM_LOOKALIKES = ['Author', 'image'];
const RSS_REAL_METADATA = [
  { label: 'image{title,url,link}', xml: '<image><title>t</title><url>https://example.test/i.png</url><link>https://example.test</link></image>' }
];
const ATOM_REAL_METADATA = [
  { label: 'author{name,uri}', xml: '<author><name>SMN</name><uri>https://example.test</uri></author>' }
];

const rssRenamed = [
  { label: '<entry>', xml: `<entry>${rssItemBody('u1')}</entry>`, count: 1 },
  { label: '<items> wrapping two <item>', xml: `<items><item>${rssItemBody('u1')}</item><item>${rssItemBody('u2')}</item></items>`, count: 1 }
];
const atomRenamed = [
  { label: '<item>', xml: `<item>${atomEntryBody('u1')}</item>`, count: 1 },
  {
    label: '<entries> wrapping two <entry>',
    xml: `<entries><entry>${atomEntryBody('u1')}</entry><entry>${atomEntryBody('u2')}</entry></entries>`,
    count: 1
  }
];

const RSS_REAL = (id: string, stamp = RSS_FRESH): string => `<item>${rssItemBody(id, stamp)}</item>`;
const ATOM_REAL = (id: string, stamp = ATOM_FRESH): string => `<entry>${atomEntryBody(id, stamp)}</entry>`;

const CONFIGS: Config[] = [
  {
    name: 'strict RSS',
    kind: 'rss',
    windowed: false,
    options: { strict: true, quietLinkHosts: RSS_HOSTS, reportUnknownMembers: true },
    wrap: rss,
    meta: RSS_META,
    foreignMeta: '<title>Maintenance</title>',
    real: RSS_REAL,
    old: RSS_OLD,
    renamed: rssRenamed,
    standardNames: RSS_CHANNEL_NAMES,
    lookalikeNames: RSS_LOOKALIKES,
    realMetadata: RSS_REAL_METADATA
  },
  {
    name: 'windowed RSS',
    kind: 'rss',
    windowed: true,
    options: { notBeforeMs: NOT_BEFORE, reportUnknownMembers: true },
    wrap: rss,
    meta: RSS_META,
    foreignMeta: '',
    real: RSS_REAL,
    old: RSS_OLD,
    renamed: rssRenamed,
    standardNames: RSS_CHANNEL_NAMES,
    lookalikeNames: RSS_LOOKALIKES,
    realMetadata: RSS_REAL_METADATA
  },
  {
    name: 'strict windowed RSS',
    kind: 'rss',
    windowed: true,
    options: { strict: true, quietLinkHosts: RSS_HOSTS, notBeforeMs: NOT_BEFORE, reportUnknownMembers: true },
    wrap: rss,
    meta: RSS_META,
    foreignMeta: '<title>Maintenance</title>',
    real: RSS_REAL,
    old: RSS_OLD,
    renamed: rssRenamed,
    standardNames: RSS_CHANNEL_NAMES,
    lookalikeNames: RSS_LOOKALIKES,
    realMetadata: RSS_REAL_METADATA
  },
  {
    name: 'strict Atom',
    kind: 'atom',
    windowed: false,
    options: { strict: true, reportUnknownMembers: true },
    wrap: atom,
    meta: ATOM_META,
    foreignMeta: '<title>Maintenance</title>',
    real: ATOM_REAL,
    old: ATOM_OLD,
    renamed: atomRenamed,
    standardNames: ATOM_FEED_NAMES,
    lookalikeNames: ATOM_LOOKALIKES,
    realMetadata: ATOM_REAL_METADATA
  },
  {
    name: 'windowed Atom (Mexico-shaped)',
    kind: 'atom',
    windowed: true,
    options: { notBeforeMs: NOT_BEFORE, reportUnknownMembers: true },
    wrap: atom,
    meta: '<id>smn</id><updated>2026-12-03T05:00:00-06:00</updated>',
    foreignMeta: '',
    real: ATOM_REAL,
    old: ATOM_OLD,
    renamed: atomRenamed,
    standardNames: ATOM_FEED_NAMES,
    lookalikeNames: ATOM_LOOKALIKES,
    realMetadata: ATOM_REAL_METADATA
  },
  {
    name: 'strict windowed Atom',
    kind: 'atom',
    windowed: true,
    options: { strict: true, notBeforeMs: NOT_BEFORE, reportUnknownMembers: true },
    wrap: atom,
    meta: ATOM_META,
    foreignMeta: '<title>Maintenance</title>',
    real: ATOM_REAL,
    old: ATOM_OLD,
    renamed: atomRenamed,
    standardNames: ATOM_FEED_NAMES,
    lookalikeNames: ATOM_LOOKALIKES,
    realMetadata: ATOM_REAL_METADATA
  }
];

const parse = (config: Config, body: string, options: Options = config.options): ReturnType<typeof parseCapIndex> =>
  parseCapIndex(config.wrap(body), config.kind, options);

describe.each(CONFIGS)('$name with reportUnknownMembers', config => {
  describe.each(config.renamed)('a renamed member $label', renamed => {
    it('under a quiet envelope with no member gives no entries and the count', () => {
      expect(parse(config, `${config.meta}${renamed.xml}`)).toStrictEqual({
        entries: [],
        trimmed: false,
        unknownMemberCount: renamed.count
      });
    });

    it('under a foreign envelope with no member does not throw and gives the count', () => {
      // The same body without the renamed member is refused (control).
      expect(() => parse(config, `${config.foreignMeta}<status>maintenance</status>`)).toThrow(SHAPE_ERROR);
      expect(parse(config, `${config.foreignMeta}${renamed.xml}`)).toStrictEqual({
        entries: [],
        trimmed: false,
        unknownMemberCount: renamed.count
      });
    });

    it('beside a real member keeps the real one listed and gives the count', () => {
      const result = parse(config, `${config.meta}${renamed.xml}${config.real('r1')}`);
      expect(result.entries.map(entry => entry.identifier)).toStrictEqual(['r1']);
      expect(result.trimmed).toBe(false);
      expect(result.unknownMemberCount).toBe(renamed.count);
      expect(result.nonElementCount).toBeUndefined();
    });
  });

  it('two unknown members of one name count once each', () => {
    const [first] = config.renamed;
    expect(parse(config, `${config.meta}${first.xml}${first.xml}`)).toStrictEqual({
      entries: [],
      trimmed: false,
      unknownMemberCount: 2
    });
  });

  it.each(config.standardNames)('the standard name %s with a child element is not counted', name => {
    const result = parse(config, `${config.meta}<${name}><x>1</x></${name}>${config.real('r1')}`);
    expect(result.entries.map(entry => entry.identifier)).toStrictEqual(['r1']);
    expect('unknownMemberCount' in result).toBe(false);
  });

  it.each(config.lookalikeNames)('the name %s is not standard here: a child element counts once', name => {
    const result = parse(config, `${config.meta}<${name}><link>u</link></${name}>${config.real('r1')}`);
    expect(result.entries.map(entry => entry.identifier)).toStrictEqual(['r1']);
    expect(result.unknownMemberCount).toBe(1);
  });

  it.each(config.realMetadata)('the real metadata shape $label is not counted', ({ xml }) => {
    const result = parse(config, `${config.meta}${xml}${config.real('r1')}`);
    expect(result.entries.map(entry => entry.identifier)).toStrictEqual(['r1']);
    expect('unknownMemberCount' in result).toBe(false);
  });

  it.each([
    ['an empty sibling before a structured one', '<extra/><extra><link>u</link></extra>'],
    ['a structured sibling before an empty one', '<extra><link>u</link></extra><extra/>']
  ])('same-name siblings of mixed shape, %s, count only the structured one', (_label, xml) => {
    expect(parse(config, `${config.meta}${xml}`)).toStrictEqual({
      entries: [],
      trimmed: false,
      unknownMemberCount: 1
    });
  });

  it('201 repeated unknown members beside a real member are all counted, with no cap', () => {
    const [first] = config.renamed;
    const result = parse(config, `${config.meta}${first.xml.repeat(201)}${config.real('r1')}`);
    expect(result.entries.map(entry => entry.identifier)).toStrictEqual(['r1']);
    expect(result.unknownMemberCount).toBe(201);
  });

  it.each([
    ['a scalar publisher', '<dc:publisher xmlns:dc="http://purl.org/dc/elements/1.1/">SMN</dc:publisher>'],
    ['an attribute-only member', '<extra href="https://example.test/x"/>'],
    ['an attributed text member', '<extra lang="en">text</extra>'],
    ['an empty member', '<extra/>']
  ])('%s is not counted', (_label, xml) => {
    expect(parse(config, `${config.meta}${xml}`)).toStrictEqual({ entries: [], trimmed: false });
    const beside = parse(config, `${config.meta}${xml}${config.real('r1')}`);
    expect('unknownMemberCount' in beside).toBe(false);
  });

  it('a body with a non-element member and an unknown member gives both counts', () => {
    const nonElement = config.kind === 'rss' ? '<item/>' : '<entry/>';
    const [first] = config.renamed;
    expect(parse(config, `${config.meta}${nonElement}${first.xml}${first.xml}`)).toStrictEqual({
      entries: [],
      trimmed: false,
      nonElementCount: 1,
      unknownMemberCount: 2
    });
  });

  it('an unknown member holding an error element throws', () => {
    expect(() => parse(config, `${config.meta}<status><error>maintenance</error></status>`)).toThrow(SHAPE_ERROR);
  });

  it('without the option the key is absent', () => {
    const without: Options = { ...config.options };
    delete without.reportUnknownMembers;
    const [first] = config.renamed;
    expect(parse(config, `${config.meta}${first.xml}`, without)).toStrictEqual({ entries: [], trimmed: false });
    expect(parse(config, `${config.meta}${first.xml}`, { ...without, reportUnknownMembers: false })).toStrictEqual({
      entries: [],
      trimmed: false
    });
    const beside = parse(config, `${config.meta}${first.xml}${config.real('r1')}`, without);
    expect('unknownMemberCount' in beside).toBe(false);
  });

  if (config.windowed) {
    it('an aged-out member plus an unknown member under a foreign envelope does not throw', () => {
      const [first] = config.renamed;
      // Control: the same body without the unknown member is refused (G4).
      expect(() => parse(config, `${config.foreignMeta}${config.real('old', config.old)}`)).toThrow(SHAPE_ERROR);
      expect(parse(config, `${config.foreignMeta}${config.real('old', config.old)}${first.xml}`)).toStrictEqual({
        entries: [],
        trimmed: false,
        unknownMemberCount: 1
      });
    });
  }
});

describe('the rss root', () => {
  const STRICT: Options = { strict: true, quietLinkHosts: RSS_HOSTS, reportUnknownMembers: true };
  const WINDOWED: Options = { notBeforeMs: NOT_BEFORE, reportUnknownMembers: true };

  it.each([
    ['strict', STRICT],
    ['windowed', WINDOWED]
  ])('%s: two <item> beside <channel> count once each', (_label, options) => {
    const extra = `<item>${rssItemBody('u1')}</item><item>${rssItemBody('u2')}</item>`;
    expect(parseCapIndex(rss(RSS_META, extra), 'rss', options)).toStrictEqual({
      entries: [],
      trimmed: false,
      unknownMemberCount: 2
    });
  });

  it.each([
    ['strict', STRICT],
    ['windowed', WINDOWED]
  ])('%s: rss-level and channel-level counts are added', (_label, options) => {
    const xml = rss(`${RSS_META}<entry>${rssItemBody('u2')}</entry>`, `<item>${rssItemBody('u1')}</item>`);
    expect(parseCapIndex(xml, 'rss', options)).toStrictEqual({ entries: [], trimmed: false, unknownMemberCount: 2 });
  });

  it('channel itself is not counted, and scalar root members are not counted', () => {
    const xml = rss(RSS_META, '<publisher>x</publisher>');
    expect(parseCapIndex(xml, 'rss', STRICT)).toStrictEqual({ entries: [], trimmed: false });
  });

  it('an rss-level unknown member holding an error element throws', () => {
    const xml = rss(RSS_META, '<status><error>maintenance</error></status>');
    expect(() => parseCapIndex(xml, 'rss', STRICT)).toThrow(SHAPE_ERROR);
  });
});

describe('the loose path ignores the option', () => {
  it('RSS: unwindowed and not strict, the key is absent and the real item is listed', () => {
    const xml = rss(`${RSS_META}<entry>${rssItemBody('u1')}</entry>${RSS_REAL('r1')}`, `<item>${rssItemBody('u2')}</item>`);
    const result = parseCapIndex(xml, 'rss', { reportUnknownMembers: true });
    expect(result).toStrictEqual(parseCapIndex(xml, 'rss'));
    expect('unknownMemberCount' in result).toBe(false);
    expect(result.entries.map(entry => entry.identifier)).toStrictEqual(['r1']);
  });

  it('RSS: a member-less channel with an unknown member is the loose empty answer', () => {
    const xml = rss(`${RSS_META}<entry>${rssItemBody('u1')}</entry>`);
    expect(parseCapIndex(xml, 'rss', { reportUnknownMembers: true })).toStrictEqual({ entries: [], trimmed: false });
  });

  it('Atom: unwindowed and not strict, the key is absent', () => {
    const xml = atom(`${ATOM_META}<item>${atomEntryBody('u1')}</item>${ATOM_REAL('r1')}`);
    const result = parseCapIndex(xml, 'atom', { reportUnknownMembers: true });
    expect(result).toStrictEqual(parseCapIndex(xml, 'atom'));
    expect('unknownMemberCount' in result).toBe(false);
    expect(result.entries.map(entry => entry.identifier)).toStrictEqual(['r1']);
  });
});
