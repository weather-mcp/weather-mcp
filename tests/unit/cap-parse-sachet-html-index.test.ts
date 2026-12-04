/**
 * SACHET's HTML index reader (`parseSachetHtmlIndex`) and the HTML-body detector (`isHtmlIndexBody`).
 *
 * The fixture `tests/fixtures/sachet-index-html.html` is the live India index body captured on
 * 2026-12-03 (`200 text/html`), trimmed to its first five entries and otherwise byte-exact (G206).
 * Expected values are literals, never derived from the module's constants (G160).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  MAX_DOCUMENT_BYTES,
  MAX_INDEX_ITEMS,
  SACHET_HTML_INDEX_HEADING,
  isHtmlIndexBody,
  parseCapIndex,
  parseSachetHtmlIndex
} from '../../src/utils/capParse.js';

const FIXTURE = readFileSync(new URL('../fixtures/sachet-index-html.html', import.meta.url), 'utf8');

const INDEX_URL = 'https://sachet.ndma.gov.in/cap_public_website/rss/rss_india.xml';
const OPTIONS = {
  indexUrl: INDEX_URL,
  allowedHosts: ['sachet.ndma.gov.in'],
  allowedPathPrefixes: ['/cap_public_website/']
} as const;
const SHAPE = 'Alert feed index has an unexpected shape';
const DOC = 'https://sachet.ndma.gov.in/cap_public_website/FetchXMLFile?identifier=';

const FIXTURE_TRIPLES = [
  {
    identifier: '1796347304308036',
    documentUrl: 'https://sachet.ndma.gov.in/cap_public_website/FetchXMLFile?identifier=1796347304308036',
    published: 'Fri, 04 Dec 2026 01:28:15 GMT'
  },
  {
    identifier: '1796347303187036',
    documentUrl: 'https://sachet.ndma.gov.in/cap_public_website/FetchXMLFile?identifier=1796347303187036',
    published: 'Fri, 04 Dec 2026 01:25:22 GMT'
  },
  {
    identifier: '1796333863507008',
    documentUrl: 'https://sachet.ndma.gov.in/cap_public_website/FetchXMLFile?identifier=1796333863507008',
    published: 'Thu, 03 Dec 2026 21:38:32 GMT'
  },
  {
    identifier: '1796326962456041',
    documentUrl: 'https://sachet.ndma.gov.in/cap_public_website/FetchXMLFile?identifier=1796326962456041',
    published: 'Thu, 03 Dec 2026 19:54:11 GMT'
  },
  {
    identifier: '1796326957432007',
    documentUrl: 'https://sachet.ndma.gov.in/cap_public_website/FetchXMLFile?identifier=1796326957432007',
    published: 'Thu, 03 Dec 2026 19:42:43 GMT'
  }
];

/** The fixture split around its entry list: everything through `<dl …>\n`, and `</dl>` onward. */
const FIRST_ENTRY_AT = FIXTURE.indexOf('<dd>');
const LIST_END_AT = FIXTURE.indexOf('</dl>');
const PAGE_HEAD = FIXTURE.slice(0, FIRST_ENTRY_AT);
const FIXTURE_ENTRIES = FIXTURE.slice(FIRST_ENTRY_AT, LIST_END_AT);
const PAGE_TAIL = FIXTURE.slice(LIST_END_AT);

/** One entry in the captured markup shape; `stamp: undefined` leaves the `<dt>` without its span. */
function entryMarkup(href: string, stamp: string | undefined): string {
  const span = stamp === undefined ? '' : `<span class="comments">${stamp}</span>\n`;
  return `<dd>\n<a href="${href}">Alert title</a>\n</dd>\n<dt>\n<br>\n${span}</dt>\n`;
}

/** The fixture with `extra` entry markup placed ahead of its five entries. */
function withLeadingEntries(extra: string): string {
  return `${PAGE_HEAD}${extra}${FIXTURE_ENTRIES}${PAGE_TAIL}`;
}

/** A page carrying only the given entry markup. */
function pageOf(entries: string): string {
  return `${PAGE_HEAD}${entries}${PAGE_TAIL}`;
}

const STAMP = 'Fri, 04 Dec 2026 01:28:15 GMT';

function rssIndexOf(triples: typeof FIXTURE_TRIPLES): string {
  const items = triples
    .map(
      triple =>
        `<item><title>t</title><link>${triple.documentUrl}</link>` +
        `<guid isPermaLink="false">${triple.identifier}</guid><pubDate>${triple.published}</pubDate></item>`
    )
    .join('');
  return `<rss version="2.0"><channel><title>${SACHET_HTML_INDEX_HEADING}</title>${items}</channel></rss>`;
}

describe('the captured fixture', () => {
  it('is the trimmed live page: five entries, non-ASCII titles, 3,655 bytes', () => {
    expect(FIXTURE.startsWith('<html>\n<head>')).toBe(true);
    expect(FIXTURE.split('FetchXMLFile').length - 1).toBe(5);
    expect(FIXTURE.split('<span class="comments">').length - 1).toBe(5);
    expect(Buffer.byteLength(FIXTURE, 'utf8')).toBe(3655);
    // G81: the two rulers differ, so a byte bound measured with `.length` would be caught.
    expect(Buffer.byteLength(FIXTURE, 'utf8')).toBeGreaterThan(FIXTURE.length);
  });

  it('pins the module constants the rows below restate as literals (G160)', () => {
    expect(SACHET_HTML_INDEX_HEADING).toBe('CAP Integrated Alert System Warning Updates');
    expect(MAX_INDEX_ITEMS).toBe(200);
    expect(MAX_DOCUMENT_BYTES).toBe(2_000_000);
  });
});

describe('parseSachetHtmlIndex — entries', () => {
  it('reads the five (identifier, documentUrl, published) triples', () => {
    const result = parseSachetHtmlIndex(FIXTURE, OPTIONS);
    expect(result.trimmed).toBe(false);
    expect(result.unpaired).toBe(0);
    expect(
      result.entries.map(entry => ({
        identifier: entry.identifier,
        documentUrl: entry.documentUrl,
        published: entry.published
      }))
    ).toEqual(FIXTURE_TRIPLES);
  });

  it('matches what parseCapIndex reads from an RSS index of the same five items', () => {
    const fromHtml = parseSachetHtmlIndex(FIXTURE, OPTIONS).entries;
    const fromRss = parseCapIndex(rssIndexOf(FIXTURE_TRIPLES), 'rss').entries;
    const triple = (entry: { identifier?: string; documentUrl?: string; published?: string }) => ({
      identifier: entry.identifier,
      documentUrl: entry.documentUrl,
      published: entry.published
    });
    expect(fromRss).toHaveLength(5);
    expect(fromHtml.map(triple)).toEqual(fromRss.map(triple));
  });

  it('decodes &amp; in the self-link before comparing it with indexUrl', () => {
    const indexUrl = 'https://sachet.ndma.gov.in/cap_public_website/rss/rss_india.xml?a=1&b=2';
    const page = FIXTURE.replace(
      `<a href="${INDEX_URL}">`,
      '<a href="https://sachet.ndma.gov.in/cap_public_website/rss/rss_india.xml?a=1&amp;b=2">'
    );
    expect(page).not.toBe(FIXTURE);
    const result = parseSachetHtmlIndex(page, { ...OPTIONS, indexUrl });
    expect(result.entries).toHaveLength(5);
    // The comparison is on the decoded value: the raw `&amp;` spelling is not a self-link.
    expect(() =>
      parseSachetHtmlIndex(page, {
        ...OPTIONS,
        indexUrl: 'https://sachet.ndma.gov.in/cap_public_website/rss/rss_india.xml?a=1&amp;b=2'
      })
    ).toThrow(SHAPE);
  });
});

describe('parseSachetHtmlIndex — throws a fixed message', () => {
  it.each([
    ['an empty body', ''],
    ['a whitespace-only body', '  \n\t '],
    [
      'a minimal non-SACHET HTML page',
      `<!DOCTYPE html><html><head><title>Sign in</title></head><body><a href="${INDEX_URL}">x</a>` +
        `<a href="${DOC}1">y</a><span class="comments">${STAMP}</span></body></html>`
    ],
    ['an RSS body', rssIndexOf(FIXTURE_TRIPLES)]
  ])('%s', (_label, body) => {
    expect(() => parseSachetHtmlIndex(body, OPTIONS)).toThrow(SHAPE);
  });

  it('the fixture with its heading text changed', () => {
    const page = FIXTURE.replace(
      '<div class="titleWithLine">CAP Integrated Alert System Warning Updates</div>',
      '<div class="titleWithLine">Scheduled maintenance</div>'
    );
    expect(page).not.toBe(FIXTURE);
    expect(() => parseSachetHtmlIndex(page, OPTIONS)).toThrow(SHAPE);
  });

  it('the fixture with its self-link removed', () => {
    const page = FIXTURE.replace(`<a href="${INDEX_URL}">All India: CAP Disaster Alert Feeds</a>`, '');
    expect(page).not.toBe(FIXTURE);
    expect(() => parseSachetHtmlIndex(page, OPTIONS)).toThrow(SHAPE);
  });

  it('the fixture with every <dd> removed (zero entries)', () => {
    const page = FIXTURE.replace(/<dd>[\s\S]*?<\/dd>\n/g, '');
    expect(page.includes('<dd>')).toBe(false);
    expect(page.includes('<span class="comments">')).toBe(true);
    expect(() => parseSachetHtmlIndex(page, OPTIONS)).toThrow(SHAPE);
  });

  it('the fixture with every stamp span removed (all unpaired, zero entries)', () => {
    const page = FIXTURE.replace(/<span class="comments">[^<]*<\/span>\n/g, '');
    expect(page.includes('<span class="comments">')).toBe(false);
    expect(page.split('FetchXMLFile').length - 1).toBe(5);
    expect(() => parseSachetHtmlIndex(page, OPTIONS)).toThrow(SHAPE);
  });

  it('a body one byte over maxBytes, and parses at exactly its byte length', () => {
    expect(() => parseSachetHtmlIndex(FIXTURE, { ...OPTIONS, maxBytes: 3655 - 1 })).toThrow(
      'CAP document too large'
    );
    expect(parseSachetHtmlIndex(FIXTURE, { ...OPTIONS, maxBytes: 3655 }).entries).toHaveLength(5);
  });
});

describe('parseSachetHtmlIndex — counted unpaired, never an entry', () => {
  it.each([
    ['an http:// FetchXMLFile href', entryMarkup('http://sachet.ndma.gov.in/cap_public_website/FetchXMLFile?identifier=9001', STAMP)],
    ['an off-allowlist host', entryMarkup('https://evil.example/cap_public_website/FetchXMLFile?identifier=1', STAMP)],
    ['an explicit port', entryMarkup('https://sachet.ndma.gov.in:8443/cap_public_website/FetchXMLFile?identifier=9002', STAMP)],
    ['userinfo', entryMarkup('https://user@sachet.ndma.gov.in/cap_public_website/FetchXMLFile?identifier=9003', STAMP)],
    ['a relative href', entryMarkup('FetchXMLFile?identifier=2', STAMP)],
    ['a non-digit identifier', entryMarkup(`${DOC}12a`, STAMP)],
    ['an extra query parameter', entryMarkup(`${DOC}9004&x=2`, STAMP)],
    [
      'a path below the prefix',
      entryMarkup('https://sachet.ndma.gov.in/cap_public_website/other/FetchXMLFile?identifier=9005', STAMP)
    ],
    ['a valid href with no span before the next candidate', entryMarkup(`${DOC}9006`, undefined)],
    ['a valid href whose span reads "not a date"', entryMarkup(`${DOC}9007`, 'not a date')],
    ['a valid href whose span names an impossible date', entryMarkup(`${DOC}9008`, '2026-09-31T00:00:00Z')]
  ])('%s', (_label, extra) => {
    const result = parseSachetHtmlIndex(withLeadingEntries(extra), OPTIONS);
    expect(result.unpaired).toBe(1);
    expect(result.trimmed).toBe(false);
    expect(
      result.entries.map(entry => ({
        identifier: entry.identifier,
        documentUrl: entry.documentUrl,
        published: entry.published
      }))
    ).toEqual(FIXTURE_TRIPLES);
  });
});

describe('parseSachetHtmlIndex — the 200-candidate cap', () => {
  it('201 valid entries → the first 200, trimmed', () => {
    const entries = Array.from({ length: 201 }, (_, index) => entryMarkup(`${DOC}${5000 + index}`, STAMP)).join('');
    const result = parseSachetHtmlIndex(pageOf(entries), OPTIONS);
    expect(result.entries).toHaveLength(200);
    expect(result.trimmed).toBe(true);
    expect(result.unpaired).toBe(0);
    expect(result.entries[0].identifier).toBe('5000');
    expect(result.entries[199].identifier).toBe('5199');
  });

  it('199 valid, one stamp-less, one valid → 199 entries, unpaired 1; the 201st is neither read nor counted', () => {
    const valid = Array.from({ length: 199 }, (_, index) => entryMarkup(`${DOC}${6000 + index}`, STAMP)).join('');
    const entries = `${valid}${entryMarkup(`${DOC}7000`, undefined)}${entryMarkup(`${DOC}7001`, STAMP)}`;
    const result = parseSachetHtmlIndex(pageOf(entries), OPTIONS);
    expect(result.entries).toHaveLength(199);
    expect(result.unpaired).toBe(1);
    expect(result.trimmed).toBe(true);
    expect(result.entries.some(entry => entry.identifier === '7001')).toBe(false);
  });
});

describe('isHtmlIndexBody', () => {
  it.each([
    ['the fixture', FIXTURE],
    ['a BOM, whitespace and a doctype', '\uFEFF  <!DOCTYPE html><html>'],
    ['an upper-case root with attributes', '<HTML lang=en>']
  ])('true for %s', (_label, body) => {
    expect(isHtmlIndexBody(body)).toBe(true);
  });

  it.each([
    ['an empty body', ''],
    ['an RSS body', rssIndexOf(FIXTURE_TRIPLES)],
    ['an XML prolog and RSS root', '<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"></rss>'],
    ['a doctype with no <html in the first 1,024 characters', `<!DOCTYPE html>${' '.repeat(1100)}<html>`],
    ['an <htmlx> root', '<htmlx>']
  ])('false for %s', (_label, body) => {
    expect(isHtmlIndexBody(body)).toBe(false);
  });
});

describe('parseSachetHtmlIndex — linear time', () => {
  it('a 1.9 MB body of unterminated hrefs and unclosed stamp spans completes with the shape error', () => {
    const head = `<html><body><div class="titleWithLine">${SACHET_HTML_INDEX_HEADING}</div><a href="${INDEX_URL}">x</a>`;
    const filler = 'href="FetchXMLFile?identifier=1 '.repeat(30_000) + '<span class="comments">'.repeat(42_000);
    const body = head + filler;
    expect(Buffer.byteLength(body)).toBeGreaterThan(1_900_000);
    expect(Buffer.byteLength(body)).toBeLessThan(2_000_000);
    expect(() => parseSachetHtmlIndex(body, OPTIONS)).toThrow(SHAPE);
  });
});

/** The fixture's five triples, as plain objects, for a whole-result comparison. */
function triplesOf(result: { entries: Array<{ identifier?: string; documentUrl?: string; published?: string }> }) {
  return result.entries.map(entry => ({
    identifier: entry.identifier,
    documentUrl: entry.documentUrl,
    published: entry.published
  }));
}

describe('parseSachetHtmlIndex — comments and raw-text elements are not page content', () => {
  it('a maintenance page whose logo, heading and list sit inside one comment throws the shape error', () => {
    const page =
      '<html><body><h1>Scheduled maintenance</h1><!--' +
      FIXTURE.slice(FIXTURE.indexOf('<div id="logo">'), FIXTURE.indexOf('</body>')) +
      '--></body></html>';
    expect(page).toContain('CAP Integrated Alert System Warning Updates');
    expect(page.split('FetchXMLFile').length - 1).toBe(5);
    expect(() => parseSachetHtmlIndex(page, OPTIONS)).toThrow(SHAPE);
  });

  it('an extra FetchXMLFile entry inside a comment is neither an entry nor counted', () => {
    const result = parseSachetHtmlIndex(withLeadingEntries(`<!--\n${entryMarkup(`${DOC}9100`, STAMP)}-->\n`), OPTIONS);
    expect(result.unpaired).toBe(0);
    expect(result.trimmed).toBe(false);
    expect(triplesOf(result)).toEqual(FIXTURE_TRIPLES);
  });

  it('an unterminated <!-- before the list masks the rest of the page and throws', () => {
    const page = `${PAGE_HEAD}<!--\n${FIXTURE_ENTRIES}${PAGE_TAIL}`;
    expect(() => parseSachetHtmlIndex(page, OPTIONS)).toThrow(SHAPE);
  });

  it('a <script> holding a FetchXMLFile href and a stamp span is ignored', () => {
    const script = `<script>var row = '<a href="${DOC}9"></a><span class="comments">${STAMP}</span>';</script>\n`;
    const result = parseSachetHtmlIndex(withLeadingEntries(script), OPTIONS);
    expect(result.unpaired).toBe(0);
    expect(triplesOf(result)).toEqual(FIXTURE_TRIPLES);
  });

  it('a <STYLE> element (any case) holding a FetchXMLFile href is ignored', () => {
    const style = `<STYLE>a::after { content: ' href="${DOC}9"'; }</Style >\n`;
    const result = parseSachetHtmlIndex(withLeadingEntries(style), OPTIONS);
    expect(result.unpaired).toBe(0);
    expect(triplesOf(result)).toEqual(FIXTURE_TRIPLES);
  });

  it('the heading text inside a comment, with the real heading absent, throws', () => {
    const headingDiv = '<div class="titleWithLine">CAP Integrated Alert System Warning Updates</div>';
    const page = FIXTURE.replace(headingDiv, `<!--${headingDiv}-->`);
    expect(page).not.toBe(FIXTURE);
    expect(() => parseSachetHtmlIndex(page, OPTIONS)).toThrow(SHAPE);
  });

  it('a self-link only inside a comment throws', () => {
    const selfLink = `<a href="${INDEX_URL}">All India: CAP Disaster Alert Feeds</a>`;
    const page = FIXTURE.replace(selfLink, `<!--${selfLink}-->`);
    expect(page).not.toBe(FIXTURE);
    expect(() => parseSachetHtmlIndex(page, OPTIONS)).toThrow(SHAPE);
  });

  it('a stamp span inside a comment does not pair with the entry before it', () => {
    const extra = entryMarkup(`${DOC}9101`, undefined) + `<!--<span class="comments">${STAMP}</span>-->\n`;
    const result = parseSachetHtmlIndex(withLeadingEntries(extra), OPTIONS);
    expect(result.unpaired).toBe(1);
    expect(triplesOf(result)).toEqual(FIXTURE_TRIPLES);
  });

  it('the fixture parses unchanged with its head <style> block masked', () => {
    expect(FIXTURE).toContain('<style type="text/css">');
    expect(triplesOf(parseSachetHtmlIndex(FIXTURE, OPTIONS))).toEqual(FIXTURE_TRIPLES);
  });
});

describe('parseSachetHtmlIndex — href attribute spellings', () => {
  const firstHref = `href="${FIXTURE_TRIPLES[0].documentUrl}"`;

  it.each([
    ['href = "…"', `href = "${FIXTURE_TRIPLES[0].documentUrl}"`],
    ['href= "…"', `href= "${FIXTURE_TRIPLES[0].documentUrl}"`],
    ['href =<LF>"…"', `href =\n"${FIXTURE_TRIPLES[0].documentUrl}"`],
    ['HREF="…"', `HREF="${FIXTURE_TRIPLES[0].documentUrl}"`],
    ["href='…'", `href='${FIXTURE_TRIPLES[0].documentUrl}'`]
  ])('%s on the first entry reads as a normal entry', (_label, spelling) => {
    const page = FIXTURE.replace(firstHref, spelling);
    expect(page).not.toBe(FIXTURE);
    const result = parseSachetHtmlIndex(page, OPTIONS);
    expect(result.unpaired).toBe(0);
    expect(triplesOf(result)).toEqual(FIXTURE_TRIPLES);
  });

  it('an unquoted FetchXMLFile href counts unpaired', () => {
    const extra = entryMarkup(`${DOC}1`, STAMP).replace(`href="${DOC}1"`, `href=${DOC}1`);
    expect(extra).toContain(`href=${DOC}1>`);
    const result = parseSachetHtmlIndex(withLeadingEntries(extra), OPTIONS);
    expect(result.unpaired).toBe(1);
    expect(triplesOf(result)).toEqual(FIXTURE_TRIPLES);
  });

  it('an unquoted FetchXMLFile href with spaces around = counts unpaired', () => {
    const extra = entryMarkup(`${DOC}2`, STAMP).replace(`href="${DOC}2"`, `href = ${DOC}2 `);
    const result = parseSachetHtmlIndex(withLeadingEntries(extra), OPTIONS);
    expect(result.unpaired).toBe(1);
    expect(triplesOf(result)).toEqual(FIXTURE_TRIPLES);
  });

  it('an unquoted self-link is not the self-link', () => {
    const page = FIXTURE.replace(`<a href="${INDEX_URL}">`, `<a href=${INDEX_URL}>`);
    expect(page).not.toBe(FIXTURE);
    expect(() => parseSachetHtmlIndex(page, OPTIONS)).toThrow(SHAPE);
  });

  it('data-href="…" is not an href attribute', () => {
    const extra = entryMarkup(`${DOC}3`, STAMP).replace('href=', 'data-href=');
    expect(extra).toContain(`data-href="${DOC}3"`);
    const result = parseSachetHtmlIndex(withLeadingEntries(extra), OPTIONS);
    expect(result.unpaired).toBe(0);
    expect(triplesOf(result)).toEqual(FIXTURE_TRIPLES);
  });
});

describe('parseSachetHtmlIndex — long identifiers, parity with RSS', () => {
  it.each([
    ['33 digits', '1'.repeat(33)],
    ['64 digits', '9876543210'.repeat(6) + '1234']
  ])('%s parse in HTML and in RSS alike', (_label, identifier) => {
    const triple = { identifier, documentUrl: `${DOC}${identifier}`, published: STAMP };
    const fromHtml = parseSachetHtmlIndex(pageOf(entryMarkup(`${DOC}${identifier}`, STAMP)), OPTIONS);
    expect(fromHtml.unpaired).toBe(0);
    expect(triplesOf(fromHtml)).toEqual([triple]);
    const fromRss = parseCapIndex(rssIndexOf([triple]), 'rss').entries;
    expect(triplesOf({ entries: fromRss })).toEqual([triple]);
  });
});
