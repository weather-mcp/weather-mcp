import { describe, it, expect } from 'vitest';
import {
  MAX_RINGS_PER_WARNING,
  filterActiveCapWarnings,
  flattenCapAlert,
  parseCapDocument,
  parseCapIndex
} from '../../src/utils/capParse.js';
import type { NationalCapWarning } from '../../src/types/cap.js';

/**
 * The three opt-in settings for a national CAP feed on a shared host: `polygonSource: 'none'` (the
 * drawn areas are not read), `omitSenderName` (the publisher puts a person's name there), and the
 * folder check on a quiet RSS channel's link. Each row has a control that pins the result with the
 * setting absent. The sender is a placeholder, never a name from a live feed.
 */

type FlattenFeed = Parameters<typeof flattenCapAlert>[1];

const SENDER = 'forecaster@example.invalid';
const SENDER_NAME = 'Example Person';
const NONE: FlattenFeed = { preferLanguage: 'en', polygonSource: 'none' };
const INLINE: FlattenFeed = { preferLanguage: 'en', polygonSource: 'inline' };

const GOOD_RING = '-8.0,160.0 -8.0,161.0 -9.0,161.0 -9.0,160.0 -8.0,160.0';
const UNCLOSED_RING = '-8.0,160.0 -8.0,161.0 -9.0,161.0 -9.0,160.0';

function capXml(rings: string[], parts: { msgType?: string; info?: boolean } = {}): string {
  const info =
    '<cap:info><cap:language>en</cap:language><cap:category>Met</cap:category><cap:event>Heavy Rain</cap:event>' +
    '<cap:responseType>Prepare</cap:responseType><cap:urgency>Expected</cap:urgency>' +
    '<cap:severity>Moderate</cap:severity><cap:certainty>Likely</cap:certainty>' +
    '<cap:effective>2026-12-12T15:00:00+11:00</cap:effective><cap:onset>2026-12-12T16:00:00+11:00</cap:onset>' +
    `<cap:expires>2026-12-13T16:00:00+11:00</cap:expires><cap:senderName>${SENDER_NAME}</cap:senderName>` +
    '<cap:headline>Heavy rain warning</cap:headline><cap:description>Heavy rain is expected.</cap:description>' +
    '<cap:instruction>Stay away from rivers.</cap:instruction><cap:web>https://example.invalid/w</cap:web>' +
    `<cap:area><cap:areaDesc>Malaita Province</cap:areaDesc>${rings
      .map(ring => `<cap:polygon>${ring}</cap:polygon>`)
      .join('')}</cap:area></cap:info>`;
  return (
    '<?xml version="1.0" encoding="UTF-8"?><cap:alert xmlns:cap="urn:oasis:names:tc:emergency:cap:1.2">' +
    `<cap:identifier>urn:example:2</cap:identifier><cap:sender>${SENDER}</cap:sender>` +
    '<cap:sent>2026-12-12T15:00:00+11:00</cap:sent><cap:status>Actual</cap:status>' +
    `<cap:msgType>${parts.msgType ?? 'Update'}</cap:msgType><cap:scope>Public</cap:scope>` +
    `<cap:references>${SENDER},urn:example:1,2026-12-12T09:00:00+11:00</cap:references>` +
    `${parts.info === false ? '' : info}</cap:alert>`
  );
}

function flatten(xml: string, feed: FlattenFeed): NationalCapWarning {
  const warning = flattenCapAlert(parseCapDocument(xml), feed, 'sb');
  if (!warning) {
    throw new Error('the fixture produced no warning');
  }
  return warning;
}

function geometry(warning: NationalCapWarning): Partial<NationalCapWarning> {
  const { polygons, polygonUnavailable, geometryTrimmed, ringsDropped, linkedPolygonUrl } = warning;
  return { polygons, polygonUnavailable, geometryTrimmed, ringsDropped, linkedPolygonUrl };
}

const NO_GEOMETRY = {
  polygons: [],
  polygonUnavailable: undefined,
  geometryTrimmed: undefined,
  ringsDropped: undefined,
  linkedPolygonUrl: undefined
};

describe("polygonSource: 'none'", () => {
  const tooManyRings = Array.from({ length: MAX_RINGS_PER_WARNING + 1 }, () => GOOD_RING);

  it.each([
    { name: 'a good ring', rings: [GOOD_RING] },
    { name: 'a malformed ring', rings: [UNCLOSED_RING] },
    { name: 'more rings than the cap', rings: tooManyRings },
    { name: 'no polygon', rings: [] }
  ])('reads no geometry and reports no failure: $name', ({ rings }) => {
    expect(geometry(flatten(capXml(rings), NONE))).toEqual(NO_GEOMETRY);
  });

  it('control: inline reads the good ring and flags the unusable sets', () => {
    const good = flatten(capXml([GOOD_RING]), INLINE);
    expect(good.polygons).toHaveLength(1);
    expect(good.polygons[0]).toHaveLength(5);
    expect(good.polygonUnavailable).toBeUndefined();

    const malformed = flatten(capXml([UNCLOSED_RING]), INLINE);
    expect(malformed.polygons).toEqual([]);
    expect(malformed.polygonUnavailable).toBe(true);
    expect(malformed.ringsDropped).toBe(1);

    const trimmed = flatten(capXml(tooManyRings), INLINE);
    expect(trimmed.polygons).toEqual([]);
    expect(trimmed.polygonUnavailable).toBe(true);
    expect(trimmed.geometryTrimmed).toBe(true);
  });

  it('every field but the rings equals the inline result', () => {
    const none = flatten(capXml([GOOD_RING]), NONE);
    const inline = flatten(capXml([GOOD_RING]), INLINE);
    expect({ ...none, polygons: inline.polygons }).toEqual(inline);
    // Spelled out, so that two empty results cannot agree.
    expect(none.areaDesc).toEqual(['Malaita Province']);
    expect(none.references).toEqual(['urn:example:1']);
    expect(none.referenceIdentities).toEqual([
      { sender: SENDER, identifier: 'urn:example:1', sent: '2026-12-12T09:00:00+11:00' }
    ]);
    expect(none.sent).toBe('2026-12-12T15:00:00+11:00');
    expect(none.effective).toBe('2026-12-12T15:00:00+11:00');
    expect(none.onset).toBe('2026-12-12T16:00:00+11:00');
    expect(none.expires).toBe('2026-12-13T16:00:00+11:00');
  });

  it('keeps an info-less Cancel that names its target', () => {
    const cancel = flatten(capXml([], { msgType: 'Cancel', info: false }), NONE);
    expect(cancel.msgType).toBe('Cancel');
    expect(cancel.sender).toBe(SENDER);
    expect(cancel.references).toEqual(['urn:example:1']);
    expect(cancel.areaDesc).toEqual([]);
    expect(geometry(cancel)).toEqual(NO_GEOMETRY);
  });
});

describe('omitSenderName', () => {
  const xml = capXml([GOOD_RING]);

  it('true leaves out senderName and keeps sender', () => {
    const warning = flatten(xml, { ...NONE, omitSenderName: true });
    expect(warning.senderName).toBeUndefined();
    expect(warning.sender).toBe(SENDER);
    expect(JSON.stringify(warning)).not.toContain(SENDER_NAME);
  });

  it.each([
    { name: 'absent', feed: NONE },
    { name: 'false', feed: { ...NONE, omitSenderName: false } }
  ])('$name keeps both', ({ feed }) => {
    const warning = flatten(xml, feed);
    expect(warning.senderName).toBe(SENDER_NAME);
    expect(warning.sender).toBe(SENDER);
  });

  it('a Cancel retires only its own issuer\'s message, because the sender is kept', () => {
    const feed = { ...NONE, omitSenderName: true };
    const cancel = flatten(capXml([], { msgType: 'Cancel', info: false }), feed);
    // Two issuers reuse one identifier. Without the sender the two could not be told apart.
    const message = (sender: string): NationalCapWarning => ({
      ...flatten(xml.replace(`<cap:sender>${SENDER}<`, `<cap:sender>${sender}<`), feed),
      identifier: 'urn:example:1',
      sent: '2026-12-12T09:00:00+11:00',
      msgType: 'Alert',
      references: [],
      referenceIdentities: []
    });
    const target = message(SENDER);
    const other = message('other@example.invalid');
    const now = new Date('2026-12-12T06:00:00Z');
    expect(filterActiveCapWarnings([target, other], now)).toHaveLength(2);
    expect(filterActiveCapWarnings([target, other, cancel], now)).toEqual([other]);
  });
});

describe('quietLinkPathPrefixes', () => {
  const SHAPE_ERROR = 'Alert feed index has an unexpected shape';
  const HOST = 'https://cap-sources.s3.amazonaws.com';
  const HOST_ONLY = { strict: true, quietLinkHosts: ['cap-sources.s3.amazonaws.com'] };
  const OWN_FOLDER = { ...HOST_ONLY, quietLinkPathPrefixes: ['/sb-met-en/'] };

  /** The live channel head: `atom:link` elements, which carry no text, come before the text `link`. */
  function channel(link: string, member = ''): string {
    return (
      '<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel>' +
      `<atom:link rel="self" href="${HOST}/sb-met-en/rss.xml" type="application/rss+xml" />` +
      `<title>Latest alerts from Meteorological Service</title><link>${link}</link>${member}</channel></rss>`
    );
  }

  const QUIET = { entries: [], trimmed: false };

  it.each([
    { name: 'own folder', link: `${HOST}/sb-met-en/rss.xml` },
    { name: 'own folder root', link: `${HOST}/sb-met-en/` },
    { name: 'dot segments that resolve into the own folder', link: `${HOST}/tc-gov-en/../sb-met-en/rss.xml` },
    { name: 'encoded dot segments that resolve into the own folder', link: `${HOST}/tc-gov-en/%2e%2e/sb-met-en/rss.xml` }
  ])('accepts $name', ({ link }) => {
    expect(parseCapIndex(channel(link), 'rss', OWN_FOLDER)).toEqual(QUIET);
  });

  it.each([
    { name: 'sibling folder', link: `${HOST}/tc-gov-en/rss.xml` },
    { name: 'folder whose name starts with the own one', link: `${HOST}/sb-met-en-other/rss.xml` },
    { name: 'own folder without its slash', link: `${HOST}/sb-met-en` },
    { name: 'own folder deeper in the path', link: `${HOST}/tc-gov-en/sb-met-en/rss.xml` },
    { name: 'dot segments out of the own folder', link: `${HOST}/sb-met-en/../tc-gov-en/rss.xml` },
    { name: 'encoded dot segments out of the own folder', link: `${HOST}/sb-met-en/%2e%2e/tc-gov-en/rss.xml` },
    { name: 'encoded slash behind dot segments', link: `${HOST}/sb-met-en/..%2ftc-gov-en/rss.xml` },
    { name: 'malformed escape', link: `${HOST}/sb-met-en/%zz/rss.xml` },
    { name: 'bucket root', link: HOST }
  ])('refuses $name; without the option the host alone decides', ({ link }) => {
    expect(() => parseCapIndex(channel(link), 'rss', OWN_FOLDER)).toThrow(SHAPE_ERROR);
    expect(parseCapIndex(channel(link), 'rss', HOST_ONLY)).toEqual(QUIET);
  });

  it.each([
    { name: 'relative link', link: '/sb-met-en/rss.xml' },
    { name: 'undecodable host', link: 'https://%zz/sb-met-en/rss.xml' },
    { name: 'own folder on another host', link: 'https://example.invalid/sb-met-en/rss.xml' }
  ])('refuses $name with and without the option', ({ link }) => {
    expect(() => parseCapIndex(channel(link), 'rss', OWN_FOLDER)).toThrow(SHAPE_ERROR);
    expect(() => parseCapIndex(channel(link), 'rss', HOST_ONLY)).toThrow(SHAPE_ERROR);
  });

  it('a prefix written without its slash is still compared as a whole folder', () => {
    const options = { ...HOST_ONLY, quietLinkPathPrefixes: ['/sb-met-en'] };
    expect(parseCapIndex(channel(`${HOST}/sb-met-en/rss.xml`), 'rss', options)).toEqual(QUIET);
    expect(() => parseCapIndex(channel(`${HOST}/sb-met-en-other/rss.xml`), 'rss', options)).toThrow(SHAPE_ERROR);
  });

  it('any one of several prefixes is enough, and an empty list accepts none', () => {
    const body = channel(`${HOST}/sb-met-en/rss.xml`);
    const two = { ...HOST_ONLY, quietLinkPathPrefixes: ['/tc-gov-en/', '/sb-met-en/'] };
    expect(parseCapIndex(body, 'rss', two)).toEqual(QUIET);
    expect(() => parseCapIndex(body, 'rss', { ...HOST_ONLY, quietLinkPathPrefixes: [] })).toThrow(SHAPE_ERROR);
  });

  it('reaches the report on a channel that keeps a member', () => {
    const item = `<item><guid>sb-1</guid><link>${HOST}/sb-met-en/sb-1.xml</link></item>`;
    const body = channel(`${HOST}/tc-gov-en/rss.xml`, item);
    const reported = parseCapIndex(body, 'rss', { ...OWN_FOLDER, reportUnquietEnvelope: true });
    expect(reported.entries).toHaveLength(1);
    expect(reported.unquietEnvelope).toBe(true);
    expect(parseCapIndex(body, 'rss', { ...HOST_ONLY, reportUnquietEnvelope: true }).unquietEnvelope).toBeUndefined();
  });

  it('is ignored without strict', () => {
    const body = channel(`${HOST}/tc-gov-en/rss.xml`);
    expect(parseCapIndex(body, 'rss', { quietLinkPathPrefixes: ['/sb-met-en/'] })).toEqual(QUIET);
  });
});
