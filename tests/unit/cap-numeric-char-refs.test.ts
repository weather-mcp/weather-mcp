import { describe, it, expect } from 'vitest';
import { parseXml, parseCapIndex, parseCapDocument, flattenCapAlert } from '../../src/utils/capParse.js';
import { fenceRawText, singleLineText } from '../../src/utils/upstreamText.js';

/**
 * Numeric character references in CAP documents and indexes (T2b). fast-xml-parser 5.12.1 with
 * `processEntities: true` decodes only the five predefined entities and leaves `&#xE1;` raw; SMN
 * Argentina sends every accented letter that way. Invisible code points are built with
 * `String.fromCodePoint`, never typed (G188).
 */

/** The text of `<b>` in `<a><b>…</b></a>` after the shared parser. */
function textOf(body: string): unknown {
  const parsed = parseXml(`<a><b>${body}</b></a>`) as { a: { b: unknown } };
  return parsed.a.b;
}

/** A CAP document whose one info block carries `event` and `description` as given (raw XML text). */
function capDoc(event: string, description: string): string {
  return (
    `<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><identifier>NCR-1</identifier>` +
    `<sent>2026-12-03T09:07:27-03:00</sent><status>Actual</status><msgType>Alert</msgType><scope>Public</scope>` +
    `<info><language>es-AR</language><event>${event}</event><severity>Moderate</severity>` +
    `<expires>2099-01-01T00:00:00+00:00</expires><description>${description}</description>` +
    `<area><areaDesc>Zona</areaDesc><polygon>10,10 10,20 20,20 10,10</polygon></area></info></alert>`
  );
}

describe('numeric character references are decoded', () => {
  it('decimal', () => {
    expect(textOf('ser&#225;')).toBe('será');
  });

  it('hex, upper-case digits (the live SMN form)', () => {
    expect(textOf('El &#xE1;rea')).toBe('El área');
  });

  it('hex, lower-case digits', () => {
    expect(textOf('El &#xe1;rea')).toBe('El área');
  });

  it('hex with an upper-case X (attribute; the validator refuses it in text)', () => {
    const parsed = parseXml('<a x="&#XE1;"/>') as { a: { '@_x': unknown } };
    expect(parsed.a['@_x']).toBe('á');
  });

  it('an astral code point (&#x1F327;) becomes one code point, a surrogate pair', () => {
    const value = textOf('lluvia &#x1F327;');
    expect(value).toBe(`lluvia ${String.fromCodePoint(0x1f327)}`);
    expect(Array.from(value as string)).toHaveLength(8);
  });

  it('leading zeros are allowed', () => {
    expect(textOf('&#x00E1;&#0225;')).toBe('áá');
  });

  it('the predefined entities still decode', () => {
    expect(textOf('&lt;&gt;&amp;&quot;&apos;')).toBe(`<>&"'`);
  });

  it('a literal &amp;#225; comes out as the text &#225;, never decoded twice', () => {
    expect(textOf('&amp;#225; y &amp;#xE1;')).toBe('&#225; y &#xE1;');
  });

  it('an attribute value', () => {
    const parsed = parseXml('<a x="&#225;rea &amp;#233;"/>') as { a: { '@_x': unknown } };
    expect(parsed.a['@_x']).toBe('área &#233;');
  });

  it('CDATA stays verbatim', () => {
    expect(textOf('<![CDATA[&#225;]]>')).toBe('&#225;');
  });
});

describe('invalid references stay literal and never throw', () => {
  it.each([
    ['zero', '&#0;'],
    ['zero, hex', '&#x0;'],
    ['a high surrogate', '&#xD800;'],
    ['a low surrogate', '&#57343;'],
    ['past U+10FFFF', '&#x110000;'],
    ['a decimal too large for a safe integer', '&#99999999999999999999;'],
    ['a C0 control outside Char', '&#x1;'],
    ['U+FFFE', '&#xFFFE;'],
    ['no digits', '&#;'],
    ['no hex digits', '&#x;']
  ])('%s: %s', (_label, reference) => {
    expect(textOf(`a ${reference} b`)).toBe(`a ${reference} b`);
  });

  it('a malformed hex reference in an attribute stays literal', () => {
    const parsed = parseXml('<a x="&#xZZ; &#12a;"/>') as { a: { '@_x': unknown } };
    expect(parsed.a['@_x']).toBe('&#xZZ; &#12a;');
  });

  it('an HTML-only named entity stays literal (htmlEntities is not on)', () => {
    expect(textOf('a&nbsp;b &copy;')).toBe('a&nbsp;b &copy;');
  });

  it('tab, LF and CR references decode (they are Char)', () => {
    const parsed = parseXml('<a x="1&#9;2&#xA;3&#13;4"/>') as { a: { '@_x': unknown } };
    expect(parsed.a['@_x']).toBe('1\t2\n3\r4');
  });
});

describe('an RSS index', () => {
  const RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>&#xDA;ltimos Avisos</title>
    <link>https://example.test/rss.xml</link>
    <item>
      <title>Tormenta en la regi&#xF3;n</title>
      <link>https://example.test/doc?identifier=1&amp;lang=es</link>
      <author>Servicio Meteorol&#243;gico Nacional</author>
      <guid isPermaLink="false">1</guid>
      <pubDate>Fri, 04 Dec 2026 07:00:02 GMT</pubDate>
    </item>
  </channel>
</rss>`;

  it('the channel and item titles decode', () => {
    const parsed = parseXml(RSS) as { rss: { channel: { title: unknown; item: Array<{ title: unknown }> } } };
    expect(parsed.rss.channel.title).toBe('Últimos Avisos');
    expect(parsed.rss.channel.item[0].title).toBe('Tormenta en la región');
  });

  it('parseCapIndex reads the decoded author and the &amp; link', () => {
    const { entries } = parseCapIndex(RSS, 'rss');
    expect(entries).toHaveLength(1);
    expect(entries[0].author).toBe('Servicio Meteorológico Nacional');
    expect(entries[0].documentUrl).toBe('https://example.test/doc?identifier=1&lang=es');
  });
});

describe('decoded characters reach the render guards unchanged', () => {
  const feed = { preferLanguage: 'es', polygonSource: 'inline' } as const;

  it('a decoded &#x202E; in a single-line field is a space after singleLineText', () => {
    const warning = flattenCapAlert(parseCapDocument(capDoc('Tormenta&#x202E;fuerte', 'x')), feed, 'ar');
    const rlo = String.fromCodePoint(0x202e);
    expect(warning?.event).toBe(`Tormenta${rlo}fuerte`);
    expect(singleLineText(warning?.event)).toBe('Tormenta fuerte');
  });

  it('decoded prose goes into a fence verbatim', () => {
    const warning = flattenCapAlert(parseCapDocument(capDoc('Tormenta', 'El &#xE1;rea ser&#225; afectada.')), feed, 'ar');
    expect(warning?.description).toBe('El área será afectada.');
    expect(fenceRawText(warning?.description ?? '')).toBe('```\nEl área será afectada.\n```');
  });
});

describe('the size bound applies to the raw input', () => {
  it('a body over maxBytes is refused even though decoding would shrink it', () => {
    const body = `<a><b>${'&#xE1;'.repeat(20)}</b></a>`;
    expect(Buffer.byteLength(body)).toBeGreaterThan(100);
    expect(() => parseXml(body, 100)).toThrow('CAP document too large');
  });
});
