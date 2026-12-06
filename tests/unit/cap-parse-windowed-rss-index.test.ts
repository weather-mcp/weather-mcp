import { describe, it, expect } from 'vitest';
import { parseCapIndex } from '../../src/utils/capParse.js';

/**
 * A windowed RSS index that is not strict takes the checked path, as a windowed Atom index does
 * (plan-windowed-rss-checked-index): an `error` element in the envelope metadata refuses the
 * index, a non-element `<item>` is counted in `nonElementCount` rather than dropped, and a
 * member-less or window-emptied channel is quiet only with non-blank `title`, `link` or
 * `description` text, any one (G4, G8). The link is read as text: never parsed, never checked
 * against a host. Every windowed row also runs with an explicit `strict: false`. The control rows
 * pin the unwindowed loose path (`in`, `ph`) on the same bodies.
 *
 * Every quiet-rule row has no `error` element, and every window-emptied row has an element item, so
 * each reaches the predicate rather than refusing on the error walk alone (G54).
 */

const SHAPE_ERROR = 'Alert feed index has an unexpected shape';

// Fixed anchor, never the clock (G67).
const W = { notBeforeMs: Date.parse('2026-11-26T00:00:00Z') };
const W_EXPLICIT = { ...W, strict: false };

const FRESH = 'Wed, 02 Dec 2026 12:00:00 GMT';
const OLD = 'Mon, 01 Jan 2024 00:00:00 GMT';

/** The member-less body with no channel metadata. `<channel></channel>` would parse to `""` and
 * refuse at the envelope check before the quiet rule is consulted (triage gemini-R2). */
const NO_METADATA = '<status>maintenance</status>';

function rss(channelBody: string, rootExtra = ''): string {
  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0">${rootExtra}<channel>${channelBody}</channel></rss>`;
}

function item(n: number, pubDate: string, extra = ''): string {
  return `<item><guid>g${n}</guid><link>https://example.test/cap/${n}.xml</link><pubDate>${pubDate}</pubDate>${extra}</item>`;
}

/** `levels` nested elements `<l1><l2>…inner…</l2></l1>`; `inner` sits one level below the last. */
function nest(levels: number, inner: string): string {
  let xml = inner;
  for (let level = levels; level >= 1; level--) {
    xml = `<l${level}>${xml}</l${level}>`;
  }
  return xml;
}

/** The windowed parse, implicit and explicit `strict: false`. */
function windowedBoth(xml: string): Array<() => ReturnType<typeof parseCapIndex>> {
  return [() => parseCapIndex(xml, 'rss', W), () => parseCapIndex(xml, 'rss', W_EXPLICIT)];
}

function expectRefused(xml: string): void {
  for (const parse of windowedBoth(xml)) {
    expect(parse).toThrow(SHAPE_ERROR);
  }
}

function expectWindowed(xml: string, expected: ReturnType<typeof parseCapIndex>): void {
  for (const parse of windowedBoth(xml)) {
    expect(parse()).toStrictEqual(expected);
  }
}

const HONEST_EMPTY = { entries: [], trimmed: false };

const entry = (n: number) => ({
  identifier: `g${n}`,
  documentUrl: `https://example.test/cap/${n}.xml`,
  published: FRESH,
  author: undefined
});

const ERROR_DEPTH_2 = rss('<title>t</title><status><error>m</error></status>');
const ERROR_DEPTH_2_ITEMS = rss(`<title>t</title><status><error>m</error></status>${item(1, FRESH)}`);
const ERROR_BESIDE_CHANNEL = rss('<title>t</title>', '<status><error>m</error></status>');
const ERROR_DEPTH_8 = rss(`<title>t</title>${nest(7, '<error>m</error>')}`);
const NEST_9 = rss(`<title>t</title>${nest(9, 'v')}`);
const NEST_8 = rss(`<title>t</title>${nest(8, 'v')}`);
const CODEX_REPRO = rss('<title>Metservice Public CAP Alerts</title><status><error>maintenance</error></status>');
const LONE_ITEM_TITLED = rss('<title>t</title><item/>');
const LONE_ITEM_NO_METADATA = rss(`${NO_METADATA}<item/>`);
const ATTRIBUTE_ONLY_ITEM = rss('<title>t</title><item xml:lang="en"/>');
const MANY_NON_ELEMENTS = rss(`<title>t</title>${item(1, FRESH)}${'<item/>'.repeat(201)}`);
const MEMBERLESS_NO_METADATA = rss(NO_METADATA);
const ALL_OLD_TITLED = rss(`<title>t</title>${item(1, OLD)}${item(2, OLD)}`);
const ALL_OLD_NO_METADATA = rss(`${NO_METADATA}${item(1, OLD)}${item(2, OLD)}`);

describe('windowed RSS, not strict: an error element in the envelope refuses the index', () => {
  it('a titled channel with <status><error> at depth 2 refuses', () => {
    expectRefused(ERROR_DEPTH_2);
  });

  it('the same with element items present refuses', () => {
    expectRefused(ERROR_DEPTH_2_ITEMS);
  });

  it('an <rss><status><error> beside the channel refuses', () => {
    expectRefused(ERROR_BESIDE_CHANNEL);
  });

  it('an error element at depth 8 refuses', () => {
    expectRefused(ERROR_DEPTH_8);
  });

  it('9 levels of nesting with no error refuses', () => {
    expectRefused(NEST_9);
  });

  it('8 levels of nesting with no error passes', () => {
    expectWindowed(NEST_8, HONEST_EMPTY);
  });

  it('an <item> holding <error> does not refuse: members are not walked', () => {
    expectWindowed(rss(`<title>t</title>${item(1, FRESH, '<error>x</error>')}`), {
      entries: [entry(1)],
      trimmed: false
    });
  });

  it('the codex reproduction (titled channel, status error, no items) refuses on the error walk', () => {
    expectRefused(CODEX_REPRO);
  });
});

describe('windowed RSS, not strict: a non-element item is counted, not listed', () => {
  it('a lone <item/> under a titled channel is counted', () => {
    expectWindowed(LONE_ITEM_TITLED, { entries: [], trimmed: false, nonElementCount: 1 });
  });

  it('a lone <item/> under a channel with no metadata is counted: the list is not member-less', () => {
    expectWindowed(LONE_ITEM_NO_METADATA, { entries: [], trimmed: false, nonElementCount: 1 });
  });

  it('an attribute-only <item xml:lang="en"/> is counted, not listed', () => {
    expectWindowed(ATTRIBUTE_ONLY_ITEM, { entries: [], trimmed: false, nonElementCount: 1 });
  });

  it('201 <item/> beside one element item: the element is listed, the count is 201 and not capped (G8)', () => {
    expectWindowed(MANY_NON_ELEMENTS, { entries: [entry(1)], trimmed: false, nonElementCount: 201 });
  });
});

describe('windowed RSS, not strict: the member-less quiet rule (any one of title, link, description)', () => {
  it.each([
    ['title only', '<title>Avisos</title>'],
    ['link text only (https)', '<link>https://example.test/feed</link>'],
    ['link text only (http)', '<link>http://example.test/feed</link>'],
    ['description only', '<description>Current warnings</description>']
  ])('%s is an honest empty with no nonElementCount key', (_name, body) => {
    expectWindowed(rss(body), HONEST_EMPTY);
  });

  it.each([
    ['none of the three', NO_METADATA],
    ['whitespace-only title', '<title>   </title>'],
    ['whitespace-only link', '<link>   </link>'],
    ['whitespace-only description', '<description>   </description>'],
    ['an attribute-only <atom:link href> alone', '<atom:link href="https://example.test/feed" rel="self"/>'],
    // `trimValues` strips literal spaces before the predicate; these survive it (diff-triage gemini-M1).
    ['entity-whitespace title', '<title>&#x20;</title>'],
    ['entity-whitespace link', '<link>&#32;</link>'],
    ['entity-whitespace description', '<description>&#x20;&#x20;</description>'],
    ['CDATA-whitespace title', '<title><![CDATA[   ]]></title>'],
    ['CDATA-whitespace link', '<link><![CDATA[   ]]></link>'],
    ['CDATA-whitespace description', '<description><![CDATA[   ]]></description>']
  ])('%s refuses', (_name, body) => {
    expectRefused(rss(body));
  });

  it('a whitespace-only first link does not hide a later link with text (diff-triage codex-M1)', () => {
    expectWindowed(rss('<ext:link>&#32;</ext:link><link>https://example.test/feed</link>'), HONEST_EMPTY);
  });

  it('the no-metadata status variant refuses on the quiet rule', () => {
    expectRefused(MEMBERLESS_NO_METADATA);
  });
});

describe('windowed RSS, not strict: the window-emptied quiet rule', () => {
  it('every element item aged out under a titled channel is an honest empty', () => {
    expectWindowed(ALL_OLD_TITLED, HONEST_EMPTY);
  });

  it('every element item aged out under a whitespace-first then real link is an honest empty (codex-M1)', () => {
    expectWindowed(
      rss(`<ext:link>&#32;</ext:link><link>https://example.test/feed</link>${item(1, OLD)}`),
      HONEST_EMPTY
    );
  });

  it('every element item aged out under a channel with no metadata refuses', () => {
    expectRefused(ALL_OLD_NO_METADATA);
  });

  it('one fresh item under a channel with no metadata is listed: the window kept one', () => {
    expectWindowed(rss(`${NO_METADATA}${item(1, OLD)}${item(2, FRESH)}`), {
      entries: [entry(2)],
      trimmed: false
    });
  });
});

describe('control: unwindowed, not strict RSS keeps the loose path (in, ph)', () => {
  const loose = (xml: string) => parseCapIndex(xml, 'rss');

  it.each([
    ['error at depth 2', ERROR_DEPTH_2],
    ['error beside the channel', ERROR_BESIDE_CHANNEL],
    ['error at depth 8', ERROR_DEPTH_8],
    ['9 levels of nesting', NEST_9],
    ['the codex reproduction', CODEX_REPRO],
    ['the member-less no-metadata status body', MEMBERLESS_NO_METADATA],
    ['an attribute-only atom:link alone', rss('<atom:link href="https://example.test/feed" rel="self"/>')]
  ])('%s is an empty list', (_name, xml) => {
    expect(loose(xml)).toStrictEqual(HONEST_EMPTY);
  });

  it('a status body with element items lists them', () => {
    expect(loose(ERROR_DEPTH_2_ITEMS)).toStrictEqual({ entries: [entry(1)], trimmed: false });
  });

  it('a lone <item/> yields no entry and no count, under either channel', () => {
    expect(loose(LONE_ITEM_TITLED)).toStrictEqual(HONEST_EMPTY);
    expect(loose(LONE_ITEM_NO_METADATA)).toStrictEqual(HONEST_EMPTY);
  });

  it('the attribute-only item is listed as a fieldless entry', () => {
    const result = loose(ATTRIBUTE_ONLY_ITEM);
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0]).toEqual({});
    expect(result).not.toHaveProperty('nonElementCount');
  });

  it('201 <item/> beside one element item lists the element with no count', () => {
    expect(loose(MANY_NON_ELEMENTS)).toStrictEqual({ entries: [entry(1)], trimmed: false });
  });

  it('every item old: both items listed, no window applied', () => {
    expect(loose(ALL_OLD_NO_METADATA).entries.map(e => e.identifier)).toEqual(['g1', 'g2']);
  });
});
