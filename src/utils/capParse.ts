/**
 * Pure XML parsing utilities for the national CAP 1.2 alert feeds — SACHET
 * (India, NDMA), PAGASA (Philippines), BMKG (Indonesia), SMN-CONAGUA
 * (Mexico), IDEAM (Colombia), NCM (Saudi Arabia), MetService (New Zealand), INMET (Brazil), SMN (Argentina), TMD (Thailand),
 * the Solomon Islands Meteorological Service, TCI Emergency Alerts (Turks and Caicos Islands), the
 * Botswana Department of Meteorological Services, the National Meteorological Service of Belize,
 * Météo Madagascar, NiMet (Nigeria), IMN (Costa Rica), INAMHI (Ecuador), IMHPA (Panama),
 * DMH-DINAC (Paraguay), the Libyan National Meteorological Center, the Qatar Civil Aviation Authority,
 * the Bahrain Meteorological Directorate, the Tanzania Meteorological Authority, the Cameroon National
 * Meteorology Department, the Egyptian Meteorological Authority, INDOMET (the Dominican Republic) and the
 * Office National de la Météorologie (Algeria).
 *
 * Zero I/O, zero logging: XML strings in, typed records (or a thrown, fixed,
 * sanitized message) out. The service layer owns fetching, caching, and
 * deciding garnish-vs-contract failure handling; this module owns every
 * shape/size constant and every parsing decision that follows from field
 * names, never from position.
 *
 * Load-bearing behaviours, verified live and in scratch on 2026-08-23:
 * - `fast-xml-parser`'s own parser is lenient — `parse('<a><b></a>')` returns
 *   `{"a":{"b":""}}` without throwing — so it must never be the
 *   well-formedness check. `XMLValidator.validate` is the check, but it too
 *   has gaps: it *accepts* two distinct self-closing roots
 *   (`<rss>…</rss><feed/>`, `<a/><b/>`) and it *accepts* two self-closing
 *   roots that share a tag name (`<alert/><alert/>`, which the parser then
 *   silently coalesces into a single `alert` key holding an array). Only a
 *   post-parse structural check — exactly one non-PI root key, and that
 *   key's value is not an array — catches every case actually seen.
 * - SACHET documents use a `cap:` namespace prefix throughout and carry no
 *   `<?xml` prolog; PAGASA and BMKG use a default namespace and do have one.
 *   `removeNSPrefix: true` makes this transparent to every accessor here.
 * - RSS `<guid>`/Atom `<id>` may parse as a plain string or as
 *   `{ '#text': string, '@_...': string }` when the tag also carries
 *   attributes (SACHET's `<guid isPermaLink="false">…</guid>`) — every index
 *   field is read through a text-or-`#text` accessor, never a bare cast.
 * - An HTTP 200 HTML error page is a *shape* failure, not a DOCTYPE failure —
 *   it gets its own message so a caller doesn't have to pattern-match on the
 *   word "DOCTYPE" to recognise "this wasn't even trying to be CAP".
 * - `processEntities: true` alone leaves numeric character references raw
 *   (`&#xE1;` stays `&#xE1;`), which XML requires decoded; SMN Argentina
 *   sends every accented letter that way. The parser's decoder is replaced
 *   by `decodeXmlReferences` (verified 2026-12-04 against 5.12.1).
 * - `trimValues: true` trims each piece of a value before it joins them, so CDATA (or, in `status`, a
 *   processing instruction) with a space beside it makes a word that the publisher did not write:
 *   `Can <![CDATA[cel]]>` reads `Cancel` (seen 2026-12-24 against 5.12.1). So there are two parsers with
 *   the same options, and `parseCapDocument` reads a document that holds such a piece a second time
 *   without trimming. Where the two readings of a lifecycle field differ, the field is unreadable. The value
 *   of a `parameter`, the names `awareness_level` and `ColourCode`, and a `polygon` take the text of the second reading there
 *   (`withoutSplitValues`). Every other value stays trimmed: the strict index checks need it.
 *
 * SACHET's HTML index (`parseSachetHtmlIndex`), probed 2026-12-03: SACHET's India index URL
 * (`…/rss/rss_india.xml`) began answering `200 text/html` with the server-side rendering of its
 * RSS: a page with no `<title>`, a `div#logo` self-link to the index URL, the heading
 * "CAP Integrated Alert System Warning Updates", and one `<dd>` per alert holding a
 * `FetchXMLFile?identifier=<digits>` link, followed by a `<dt>` holding its RFC 822 stamp in a
 * `<span class="comments">`. Both bodies are read, because SACHET may restore the RSS at any
 * time (SMN already flips between the two). The HTML reader is a bounded `indexOf` scan, never a
 * regex over the page and never an HTML parser dependency; it accepts the page only by its
 * fingerprint, and a fingerprinted page that yields zero entries throws, because nothing proves
 * it quiet. Every scan reads a same-length mask of the page in which HTML comments and
 * `<script>` / `<style>` elements are blanked (an unterminated one to the end of the page), so a
 * maintenance page that comments out the feed fails the fingerprint rather than reading as an
 * index. An `href` is read as HTML writes it: the name after whitespace, whitespace allowed around
 * `=`; an unquoted or unreadable value naming `FetchXMLFile` is counted unpaired, never dropped.
 *
 * Every thrown message here is fixed text — never the input XML, never a
 * raw parser error — so an oversize or malformed feed can't leak upstream
 * content into logs or user-facing errors.
 */

import { XMLParser, XMLValidator } from 'fast-xml-parser';
import {
  capTextSignature,
  chooseInfo,
  countOtherBlocks,
  highestCapColour,
  hasInfoContent,
  judgeCapLifecycle,
  namesEarlierMessage,
  otherInfoBlocks,
  SKIPPED_EMPTY_BLOCK,
  parseCapReferences
} from './capActiveFilter.js';
import type { CapLifecycleView, CapOtherBlock, CapReference } from './capActiveFilter.js';
import { readCapStatus, statusWithoutContent } from './capStatus.js';
import { capInstantMs, isoDatePartRoundTrips } from './capTime.js';
import {
  LARGE_OUTLINE_MAX_POINTS,
  LARGE_OUTLINE_MAX_POINTS_PER_RING,
  packRing,
  type LargeOutline,
  type PackedRing
} from './largeOutline.js';
import type {
  CapAlertArea,
  CapAlertDocument,
  CapAlertInfo,
  CapAlertParameter,
  CapIndexEntry,
  NationalCapFeed,
  NationalCapWarning,
  NormalizedCapIndexEntry
} from '../types/cap.js';

/** Maximum accepted byte size of a fetched CAP document or feed index. */
export const MAX_DOCUMENT_BYTES = 2_000_000;
/** Maximum number of entries kept from one feed index, for a feed that sets no limit of its own. */
export const MAX_INDEX_ITEMS = 200;
/**
 * Deepest envelope-metadata key the strict and windowed index paths read when they look for an
 * `error` element (`assertNoEnvelopeError`). Depth 1 is a direct key of the walked object. The live
 * strict and windowed envelopes reach depth 2-3; deeper nesting is refused, never skipped.
 */
export const MAX_ENVELOPE_METADATA_DEPTH = 8;
/** Maximum number of polygon rings kept for one warning's geometry. */
export const MAX_RINGS_PER_WARNING = 256;
/** Maximum number of coordinate pairs kept for one polygon ring. */
export const MAX_POINTS_PER_RING = 10_000;

/** Tag names fast-xml-parser must always coerce to an array, single-or-many. */
const ARRAY_TAGS = new Set([
  'info',
  'area',
  'polygon',
  'parameter',
  'geocode',
  'item',
  'entry',
  'link',
  'category',
  'responseType'
]);

/** XML's five predefined entities: the only names a document without a DOCTYPE can use (guard 4 refuses one). */
const XML_PREDEFINED_ENTITIES: Readonly<Record<string, string>> = {
  lt: '<',
  gt: '>',
  amp: '&',
  quot: '"',
  apos: "'"
};

/** One XML reference: decimal or hex (`x` either case) character reference, or a predefined entity. */
const XML_REFERENCE = /&(?:#([0-9]+)|#[xX]([0-9A-Fa-f]+)|(lt|gt|amp|quot|apos));/g;

/** XML 1.0's `Char` production: the only code points a character reference may name. */
function isXmlChar(codePoint: number): boolean {
  return (
    codePoint === 0x9 ||
    codePoint === 0xa ||
    codePoint === 0xd ||
    (codePoint >= 0x20 && codePoint <= 0xd7ff) ||
    (codePoint >= 0xe000 && codePoint <= 0xfffd) ||
    (codePoint >= 0x10000 && codePoint <= 0x10ffff)
  );
}

/**
 * Decode the references in one parsed text or attribute value, in a single left-to-right pass.
 *
 * fast-xml-parser's own decoder decodes only the predefined entities unless `htmlEntities` is
 * set, and that option also decodes HTML-only names (`&nbsp;`, `&copy;`) that XML does not
 * define. SMN Argentina sends every accented letter as a numeric reference (`&#xE1;`), so this
 * decoder replaces the parser's. It runs where the parser's ran, on text and attribute values
 * and never on CDATA, so it sees `&amp;#225;` and not `&#225;`; the single pass turns that into
 * the text `&#225;` and never decodes it a second time. A `tagValueProcessor` cannot do this:
 * it runs after the parser's decoder, when both forms already read `&#225;`. A reference to a
 * code point outside `Char` (zero, a surrogate, past U+10FFFF, a C0 control other than tab,
 * LF and CR) stays literal text; so does any other `&` sequence. A decoded control or bidi
 * character is left to the render guards (`singleLineText`, `fenceRawText`).
 */
function decodeXmlReferences(text: string): string {
  return text.replace(
    XML_REFERENCE,
    (reference: string, decimal: string | undefined, hex: string | undefined, name: string | undefined) => {
      if (name !== undefined) {
        return XML_PREDEFINED_ENTITIES[name] ?? reference;
      }
      const codePoint = decimal !== undefined ? Number.parseInt(decimal, 10) : Number.parseInt(hex ?? '', 16);
      return Number.isSafeInteger(codePoint) && isXmlChar(codePoint) ? String.fromCodePoint(codePoint) : reference;
    }
  );
}

/**
 * The parser's entity decoder, replaced by `decodeXmlReferences`. The entity hooks are no-ops:
 * guard 4 refuses every DOCTYPE, so a document can declare no entity, and one that reached the
 * parser would stay literal rather than expand.
 */
export const XML_REFERENCE_DECODER = {
  setExternalEntities: (): void => undefined,
  addInputEntities: (): void => undefined,
  reset: (): void => undefined,
  setXmlVersion: (): void => undefined,
  decode: decodeXmlReferences
};

/** The options of both parsers — see the file header for why each one is set. */
const PARSER_OPTIONS = {
  removeNSPrefix: true,
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  processEntities: true,
  entityDecoder: XML_REFERENCE_DECODER,
  isArray: (name: string) => ARRAY_TAGS.has(name)
};

/** The parser of every document and index, configured once at module scope. */
const parser = new XMLParser(PARSER_OPTIONS);

/** The parser of the second reading of a CAP document (`withoutSplitValues`): it keeps every space. */
const spaceKeepingParser = new XMLParser({ ...PARSER_OPTIONS, trimValues: false });

/** Loosely-typed parsed-XML node, narrowed with `isPlainObject` before any field access. */
type RawRecord = Record<string, unknown>;

function isPlainObject(value: unknown): value is RawRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/**
 * Text content of a node that may be a plain string, or `{ '#text': string,
 * '@_...': string }` when the tag also carries attributes (RSS `<guid
 * isPermaLink="...">`, Atom `<id>` variants).
 */
function textValue(value: unknown): string | undefined {
  if (typeof value === 'string') {
    return value;
  }
  if (isPlainObject(value) && typeof value['#text'] === 'string') {
    return value['#text'];
  }
  return undefined;
}

/**
 * The document without a BOM and without any CDN-prepended space before `<?xml`. Neither is a
 * well-formedness failure worth failing a country on, but `XMLValidator` does reject an XML declaration
 * that is not the very first thing in the document.
 */
function withoutLeadingSpace(xml: string): string {
  return xml.replace(/^\uFEFF/, '').trimStart();
}

/** Run one parser. Its own error text never leaves this function. */
function parseTree(xmlParser: XMLParser, stripped: string): unknown {
  try {
    return xmlParser.parse(stripped);
  } catch {
    throw new Error('CAP document is not well-formed XML');
  }
}

/**
 * Parse an XML document into an untyped structural tree, applying every
 * pre-parse guard in a fixed order and throwing a fixed, sanitized message —
 * never the input text, never a raw parser error — for any failure.
 */
export function parseXml(xml: string, maxBytes: number = MAX_DOCUMENT_BYTES): unknown {
  // 1. Size guard — before anything else touches the string. The bound is
  //    per feed (`NationalCapFeed.maxDocumentBytes`); the default is the
  //    module constant.
  if (Buffer.byteLength(xml) > maxBytes) {
    throw new Error('CAP document too large');
  }

  // 2. Strip a BOM and leading whitespace.
  const stripped = withoutLeadingSpace(xml);

  // 3. A 200 HTML error page — report it as *shape*, not as DOCTYPE.
  if (/^\s*(<!DOCTYPE\s+html|<html)/i.test(stripped)) {
    throw new Error('Alert feed returned an unexpected shape');
  }

  // 4. Any other DOCTYPE — these feeds never use one; defence in depth
  //    against entity expansion.
  if (/<!DOCTYPE/i.test(stripped)) {
    throw new Error('CAP document contains a DOCTYPE declaration');
  }

  // 5. The well-formedness check. The parser itself is lenient and must
  //    never be trusted for this (see file header).
  const validation = XMLValidator.validate(stripped);
  if (validation !== true) {
    throw new Error('CAP document is not well-formed XML');
  }

  // 6. Parse, wrapping any parser exception as the same not-well-formed
  //    message (defence in depth — XMLValidator should have already caught
  //    anything the parser itself would choke on).
  const parsed = parseTree(parser, stripped);

  if (!isPlainObject(parsed)) {
    throw new Error('CAP document is not well-formed XML');
  }

  // 7. Exactly one non-PI root key, and — because XMLValidator accepts two
  //    self-closing roots sharing one tag name (`<alert/><alert/>`, which
  //    the parser coalesces into a single `alert` key holding an array) —
  //    that key's value must not itself be an array. None of our three
  //    valid roots (`rss`, `feed`, `alert`) is legitimately an array at the
  //    top level, so this is a safe extra guard, not an over-restriction.
  const rootKeys = Object.keys(parsed).filter(key => !key.startsWith('?'));
  if (rootKeys.length !== 1 || Array.isArray(parsed[rootKeys[0]])) {
    throw new Error('CAP document is not well-formed XML');
  }

  return parsed;
}

/** Cap a raw items/entries array at `maxItems`, reporting whether it trimmed anything. */
function capIndexItems<T>(items: T[], maxItems = MAX_INDEX_ITEMS): { items: T[]; trimmed: boolean } {
  if (items.length > maxItems) {
    return { items: items.slice(0, maxItems), trimmed: true };
  }
  return { items, trimmed: false };
}

/** First non-empty href of the Atom `link` array whose `@_type` is `application/cap+xml`, else the first link's href. */
function preferredAtomLink(value: unknown): string | undefined {
  const links = Array.isArray(value) ? value.filter(isPlainObject) : [];
  const capLink = links.find(link => link['@_type'] === 'application/cap+xml');
  const chosen = capLink ?? links.find(link => typeof link['@_href'] === 'string');
  return chosen ? asString(chosen['@_href']) : undefined;
}

/** First non-empty text value of an RSS `link` array. */
function firstLinkText(value: unknown): string | undefined {
  if (!Array.isArray(value)) {
    return textValue(value);
  }
  for (const entry of value) {
    const text = textValue(entry);
    if (text) {
      return text;
    }
  }
  return undefined;
}

/** Atom `author`: `entry.author?.name` when it is an object, else the string, else `undefined` — never a non-string. */
function atomAuthor(value: unknown): string | undefined {
  if (isPlainObject(value)) {
    return asString(value.name);
  }
  return asString(value);
}

/**
 * Parse a CAP feed index (RSS or Atom) into flat entries, by field name
 * only. Root/envelope checks require an **exact** root↔kind pairing and a
 * non-null envelope object — an rss-configured feed that returns Atom (or
 * vice versa), or any other unexpected top shape, throws rather than
 * returning `[]`: a silent empty list on safety data is a fabricated
 * all-clear. A recognised envelope with no `item`/`entry` array is an
 * honest empty and returns normally.
 *
 * A windowed index (a finite `notBeforeMs`), RSS or Atom, takes the checked
 * member rules of `parseCheckedMembers`; `strict` (opt-in, per feed) applies
 * them to an unwindowed index too and tightens the quiet envelope. The rules:
 * an `error` element anywhere in the envelope metadata, to depth
 * `MAX_ENVELOPE_METADATA_DEPTH` (8), throws; deeper nesting throws; an envelope with no member list
 * must carry a quiet envelope or throw, and a present non-object member is
 * never listed: it is counted in `nonElementCount`, outside the item cap, and the
 * service counts it unavailable. The key is present only when the count is above 0,
 * and only on the strict and windowed paths.
 * The full quiet envelope is what the live strict feeds carry: an RSS channel
 * with a non-blank `title` and a `link` that is `https:` on a host in
 * `quietLinkHosts`; an Atom feed with non-blank `id`, `updated` and `title`.
 * A maintenance body that keeps the feed's title is therefore refused (G4).
 * `quietLinkHosts` is read only under `strict`; absent or empty, no RSS link
 * qualifies and every member-less RSS index throws. It is independent of the
 * age window. `quietLinkPathPrefixes` (opt-in, read only under `strict`) also requires that link to
 * sit in one of the named folders, for a host that many publishers share; absent, only the host is
 * checked. Without `strict`, and without a window, the parse is unchanged (the
 * loose path: no envelope walk, non-elements dropped). A windowed index that
 * is not strict has the any-one-field quiet rule instead: Atom `id`, `updated`
 * or `title` text (Mexico); RSS channel `title`, `link` or `description` text,
 * with the link read as text and never checked against a host.
 *
 * `reportUnquietEnvelope` (opt-in, trailing) makes a checked parse that keeps at least one member
 * under an envelope `isQuiet` would refuse carry `unquietEnvelope: true`. The key reports, it never
 * refuses: the entries are returned as today, and the key is absent (not `false`) otherwise, on
 * the loose path always. A non-quiet envelope that keeps members is a fact the service judges
 * against the active view (G4); a member-less one still throws.
 *
 * `reportUnknownMembers` (opt-in, trailing, checked path only) counts the envelope members the parse
 * does not recognise and that could hold a warning: on RSS, the `rss` root's members other than
 * `channel` plus the channel's members other than `item` and the 19 RSS 2.0 channel elements; on
 * Atom, the feed's members other than `entry` and the 12 Atom 1.0 feed elements. Names are exact and
 * case-sensitive, after the namespace prefix is removed. Only a structured member (a child element)
 * counts, once per element; a scalar or attribute-only extension does not. The count runs after the
 * error walk, so an `error` element or a nesting past the bound still throws. It is returned as
 * `unknownMemberCount`, only when above 0, and it never names a member. A counted member makes the
 * list non-empty for the quiet test, so a member-less or window-emptied envelope with one is not
 * refused; the service counts it unavailable (G4). Off, absent or on the loose path, the parse is
 * unchanged and the key is absent.
 *
 * `maxItems` (trailing, default `MAX_INDEX_ITEMS`) is the item cap, on every path of both kinds.
 */
export function parseCapIndex(
  xml: string,
  kind: 'rss' | 'atom',
  options: {
    notBeforeMs?: number;
    maxBytes?: number;
    strict?: boolean;
    quietLinkHosts?: readonly string[];
    reportUnquietEnvelope?: boolean;
    quietLinkPathPrefixes?: readonly string[];
    reportUnknownMembers?: boolean;
    maxItems?: number;
  } = {}
): {
  entries: CapIndexEntry[];
  trimmed: boolean;
  nonElementCount?: number;
  unquietEnvelope?: true;
  unknownMemberCount?: number;
} {
  const parsed = parseXml(xml, options.maxBytes);
  const notBeforeMs = options.notBeforeMs;
  const windowed = typeof notBeforeMs === 'number' && Number.isFinite(notBeforeMs);
  const strict = options.strict === true;
  const maxItems = options.maxItems ?? MAX_INDEX_ITEMS;
  /**
   * The age window drops an index item only when its stamp parses to a finite
   * instant strictly before `notBeforeMs`. A missing, non-string or unreadable
   * stamp is kept: the window may only remove what it can prove old, and
   * `capActiveFilter.ts` stays the authority on what is live. An offset-free
   * stamp is read in the server's zone (G162), which moves the edge by hours on
   * a multi-day window; that tolerance is accepted. It runs on the raw array,
   * before the item cap, so old entries never crowd out recent ones.
   */
  const inWindow = (stamp: unknown): boolean => {
    if (!windowed) {
      return true;
    }
    const text = asString(stamp);
    if (text === undefined) {
      return true;
    }
    // `Date.parse` repairs an impossible calendar date (`2026-09-31` reads as October 1), so an
    // ISO-like stamp whose date part does not round-trip is unreadable, and kept.
    if (!isoDatePartRoundTrips(text)) {
      return true;
    }
    const ms = Date.parse(text);
    return !(Number.isFinite(ms) && ms < notBeforeMs);
  };
  if (!isPlainObject(parsed)) {
    throw new Error('Alert feed index has an unexpected shape');
  }

  if (kind === 'rss') {
    if (!('rss' in parsed) || !isPlainObject(parsed.rss)) {
      throw new Error('Alert feed index has an unexpected shape');
    }
    const rss = parsed.rss;
    if (!isPlainObject(rss.channel)) {
      throw new Error('Alert feed index has an unexpected shape');
    }
    // A windowed or strict feed takes the checked path, as Atom does. An error element anywhere in
    // the rss or channel metadata is a status body, not a quiet feed (G4). The channel is walked on
    // its own, so the rss walk skips it; members are not walked.
    if (windowed || strict) {
      assertNoEnvelopeError(rss, 'channel');
      assertNoEnvelopeError(rss.channel, 'item');
      // Counted after the error walks, so an `error` element or a nesting past the bound still throws.
      const unknownMemberCount =
        options.reportUnknownMembers === true
          ? countUnknownMembers(rss, undefined, RSS_ROOT_STANDARD_NAMES) +
            countUnknownMembers(rss.channel, 'item', RSS_CHANNEL_STANDARD_NAMES)
          : 0;
      const quietLinkHosts = options.quietLinkHosts ?? [];
      return parseCheckedMembers(
        rss.channel,
        'item',
        strict
          ? channel => isQuietRssChannel(channel, quietLinkHosts, options.quietLinkPathPrefixes)
          : hasRssChannelMetadata,
        rssIndexEntry,
        inWindow,
        options.reportUnquietEnvelope === true,
        unknownMemberCount,
        maxItems
      );
    }
    const rawItems = Array.isArray(rss.channel.item)
      ? rss.channel.item.filter(isPlainObject).filter(item => inWindow(item.pubDate))
      : [];
    const { items, trimmed } = capIndexItems(rawItems, maxItems);
    const entries: CapIndexEntry[] = items.map(rssIndexEntry);
    return { entries, trimmed };
  }

  if (!('feed' in parsed) || !isPlainObject(parsed.feed)) {
    throw new Error('Alert feed index has an unexpected shape');
  }
  const feed = parsed.feed;
  // A windowed or strict feed must not read an error element anywhere in its metadata
  // as an empty list: a maintenance envelope would render an all-clear (G4).
  if (windowed || strict) {
    assertNoEnvelopeError(feed, 'entry');
  }
  if (windowed || strict) {
    const unknownMemberCount =
      options.reportUnknownMembers === true ? countUnknownMembers(feed, 'entry', ATOM_FEED_STANDARD_NAMES) : 0;
    return parseCheckedMembers(
      feed,
      'entry',
      strict ? isQuietAtomFeed : hasAtomFeedMetadata,
      atomIndexEntry,
      inWindow,
      options.reportUnquietEnvelope === true,
      unknownMemberCount,
      maxItems
    );
  }
  const rawEntries = Array.isArray(feed.entry) ? feed.entry.filter(isPlainObject) : [];
  const { items, trimmed } = capIndexItems(rawEntries, maxItems);
  const entries: CapIndexEntry[] = items.map(atomIndexEntry);
  return { entries, trimmed };
}

/** One RSS `item` as an index entry, by field name. */
function rssIndexEntry(item: RawRecord): CapIndexEntry {
  return {
    identifier: textValue(item.guid),
    documentUrl: firstLinkText(item.link),
    published: asString(item.pubDate),
    author: asString(item.author)
  };
}

/** One Atom `entry` as an index entry, by field name. */
function atomIndexEntry(entry: RawRecord): CapIndexEntry {
  return {
    identifier: textValue(entry.id),
    documentUrl: preferredAtomLink(entry.link),
    published: asString(entry.updated),
    author: atomAuthor(entry.author)
  };
}

/** Whether a feed-level Atom element carries non-empty text. */
function hasFeedText(value: unknown): boolean {
  const text = textValue(value);
  return text !== undefined && text.trim() !== '';
}

/**
 * Windowed (Mexico) Atom feed metadata: `id`, `updated` or `title` text, any one (the live SMN feed
 * carries `updated`). Not used by a strict feed, which needs `isQuietAtomFeed`.
 */
function hasAtomFeedMetadata(feed: RawRecord): boolean {
  return hasFeedText(feed.id) || hasFeedText(feed.updated) || hasFeedText(feed.title);
}

/**
 * Windowed RSS channel metadata, the RSS twin of `hasAtomFeedMetadata`: non-blank `title`, `link`
 * or `description` text, any one. The link is read as text only: it is never parsed as a URL and
 * its scheme and host are not checked, because a feed that is not strict has no quiet link hosts.
 * An attribute-only link such as `<atom:link href="…"/>` carries no text and does not count. Not
 * used by a strict feed, which needs `isQuietRssChannel`. Never throws.
 */
function hasRssChannelMetadata(channel: RawRecord): boolean {
  return (
    hasFeedText(channel.title) ||
    hasFeedText(channel.description) ||
    // Any link member counts, not only the first: a whitespace-only first link (`&#32;` or CDATA, which
    // `trimValues` does not strip) must not hide a later link with text.
    (Array.isArray(channel.link) ? channel.link.some(hasFeedText) : hasFeedText(channel.link))
  );
}

/**
 * A compact-parser key that is not a child element: `#text` (text content), `@_…` (an attribute)
 * or `?…` (a processing instruction). The one skip set shared by the envelope-error walk and the
 * checked member partition. Pure.
 */
function isNonElementKey(key: string): boolean {
  return key === '#text' || key.startsWith('@_') || key.startsWith('?');
}

/**
 * A member that is an element with structure: a plain object with at least one child-element key.
 * `<item xml:lang="en"/>` parses to `{ '@_lang': 'en' }` and an attributed text member to
 * `{ '#text': …, '@_lang': … }`; both are plain objects but carry no field, so they are not
 * elements here and are counted with the scalar placeholders (G8). Pure.
 */
function isStructuredMember(value: unknown): value is RawRecord {
  return isPlainObject(value) && Object.keys(value).some(key => !isNonElementKey(key));
}

/**
 * The RSS 2.0 `channel` elements. A channel member with one of these names is envelope metadata, not
 * a warning, and is never counted by `countUnknownMembers`. Exact and case-sensitive, after
 * `removeNSPrefix`.
 */
const RSS_CHANNEL_STANDARD_NAMES: ReadonlySet<string> = new Set([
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
]);

/** The Atom 1.0 `feed` elements, as `RSS_CHANNEL_STANDARD_NAMES` is for an RSS channel. */
const ATOM_FEED_STANDARD_NAMES: ReadonlySet<string> = new Set([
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
]);

/** The RSS 2.0 `rss` root elements: `channel` only. */
const RSS_ROOT_STANDARD_NAMES: ReadonlySet<string> = new Set(['channel']);

/**
 * Count the envelope members a checked index does not recognise and could hold a warning: a key that
 * is not `memberKey`, not in `standardNames` and not a non-element key (`isNonElementKey`), whose
 * value is a structured member (`isStructuredMember`, at least one child element). Each array element
 * counts once; a wrapper counts once, whatever it holds. A scalar, attribute-only or attributed-text
 * member (a namespaced extension such as `dc:publisher` or `atom:link href=…`) is not counted: a
 * warning always has child elements. No cap (G8): the parser's byte ceiling bounds it. Never returns a
 * name, which is upstream text. Pure.
 */
function countUnknownMembers(
  envelope: RawRecord,
  memberKey: string | undefined,
  standardNames: ReadonlySet<string>
): number {
  let count = 0;
  for (const key of Object.keys(envelope)) {
    if (key === memberKey || standardNames.has(key) || isNonElementKey(key)) {
      continue;
    }
    const value = envelope[key];
    const values: unknown[] = Array.isArray(value) ? value : [value];
    count += values.filter(isStructuredMember).length;
  }
  return count;
}

/**
 * Throw the index shape error when an envelope's metadata carries an `error` element at any depth up
 * to `MAX_ENVELOPE_METADATA_DEPTH`, or nests an element deeper than that (refused, never skipped).
 * `memberKey` (`item` / `entry`), and `channel` on the rss root, are not walked: an `error` inside
 * one member is that member's problem, not a status body for the whole feed.
 *
 * Depth 1 is a direct key of `envelope`; a plain object's keys sit one level below it; an array's
 * elements sit at the array's own depth. Keys named `#text` and keys starting `@_` (attributes) or
 * `?` (processing instructions) are skipped before the depth test and the name test, so an
 * attributed text leaf at the bound passes and an `error` attribute is not an element. The name
 * match is exact and case-sensitive; `removeNSPrefix` has already turned `x:error` into `error`.
 * Text is never searched, so wording such as "error in previous issue" passes. Pure, synchronous.
 */
function assertNoEnvelopeError(envelope: RawRecord, memberKey: string): void {
  const walkKeys = (node: RawRecord, depth: number, skipKey?: string): void => {
    for (const key of Object.keys(node)) {
      if (key === skipKey || isNonElementKey(key)) {
        continue;
      }
      if (depth > MAX_ENVELOPE_METADATA_DEPTH || key === 'error') {
        throw new Error('Alert feed index has an unexpected shape');
      }
      walkValue(node[key], depth + 1);
    }
  };
  const walkValue = (value: unknown, depth: number): void => {
    if (Array.isArray(value)) {
      for (const element of value) {
        walkValue(element, depth);
      }
    } else if (isPlainObject(value)) {
      walkKeys(value, depth);
    }
  };
  walkKeys(envelope, 1, memberKey);
}

/**
 * Strict Atom quiet envelope: non-blank `id`, `updated` **and** `title`, as the live IDEAM feed
 * carries. A status body that keeps only the feed's title, or drops its `updated`, is refused (G4).
 */
function isQuietAtomFeed(feed: RawRecord): boolean {
  return hasFeedText(feed.id) && hasFeedText(feed.updated) && hasFeedText(feed.title);
}

/**
 * Strict RSS quiet envelope: a non-blank channel `title` **and** a channel `link` that is `https:`,
 * with no userinfo or port, on a host in `quietLinkHosts` (the live NCM channel links to its own
 * index host; MetService's to `www.metservice.com`). A maintenance body that keeps only the title,
 * or links off the list or over `http:`, is refused (G4). Never throws.
 *
 * With `quietLinkPathPrefixes` the link must also pass `isAllowedFeedUrl` for those prefixes, which
 * reads the normalised path, so `/own/../other/` is judged as `/other/`. Each prefix is compared as
 * a whole folder, so `/own` does not accept `/own-other/`. A path that still holds a `%` after
 * normalisation is refused: an escaped slash or a malformed escape can hide another folder, and a
 * refusal here is an error, never a false all-clear. An empty list accepts no link.
 */
function isQuietRssChannel(
  channel: RawRecord,
  quietLinkHosts: readonly string[],
  quietLinkPathPrefixes?: readonly string[]
): boolean {
  if (!hasFeedText(channel.title)) {
    return false;
  }
  const link = firstLinkText(channel.link)?.trim();
  if (!link) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(link);
  } catch {
    return false;
  }
  const onQuietHost =
    parsed.protocol === 'https:' &&
    parsed.username === '' &&
    parsed.password === '' &&
    parsed.port === '' &&
    quietLinkHosts.includes(parsed.hostname);
  if (!onQuietHost || quietLinkPathPrefixes === undefined) {
    return onQuietHost;
  }
  return (
    !parsed.pathname.includes('%') &&
    isAllowedFeedUrl(link, {
      allowedHosts: [...quietLinkHosts],
      allowedPathPrefixes: quietLinkPathPrefixes.map(prefix => (prefix.endsWith('/') ? prefix : `${prefix}/`))
    })
  );
}

/**
 * The checked member list of a windowed or strict index, Atom `entry` or RSS `item`.
 * Two shapes that would otherwise read as an honest empty are refused or counted, so neither
 * renders an all-clear (G4):
 * - An envelope with no member element is a quiet feed only when `isQuiet` accepts it: the full
 *   quiet envelope for a strict feed, any one metadata field for a windowed feed that is not strict
 *   (`hasAtomFeedMetadata`, `hasRssChannelMetadata`). Anything less, such as a maintenance status,
 *   throws.
 * - A present member that is not an element with a child field (`<entry/>`, `<item/>`, text, or an
 *   attribute-only or attributed-text member such as `<item xml:lang="en"/>`) is counted, not
 *   listed: `nonElementCount`, returned only when above 0, which the service counts unavailable.
 *   The window and the item cap apply to element members only, so a non-element can never take a
 *   cap slot from a real warning. The count has no cap of its own (a capped count would understate
 *   what could not be read, G8); the parser's byte ceiling bounds it.
 * - Members whose every one aged out of the window leave the same empty list, so `isQuiet` must
 *   accept the envelope there too, or the parse throws. A list that keeps one element, or holds a
 *   non-element, is not that empty answer: it is unchanged.
 * - With `reportUnquietEnvelope`, a list that keeps a member under an envelope `isQuiet` refuses
 *   returns `unquietEnvelope: true` (never `false`; absent otherwise). The key reports, it never
 *   refuses; the service judges it against the active view (G4). `isQuiet` runs once per call.
 * - `unknownMemberCount` (trailing, default 0) is the caller's count of unrecognised structured
 *   envelope members (`countUnknownMembers`). Above 0 it is returned as `unknownMemberCount` (absent
 *   otherwise), and it skips the quiet refusal in both places, as a non-element does: a member-less
 *   envelope and a window-emptied list are not the empty answer when something could not be read.
 *   With the member key absent the member list is empty.
 * - `maxItems` (trailing, default `MAX_INDEX_ITEMS`) is the item cap.
 */
function parseCheckedMembers(
  envelope: RawRecord,
  memberKey: 'entry' | 'item',
  isQuiet: (envelope: RawRecord) => boolean,
  toEntry: (member: RawRecord) => CapIndexEntry,
  inWindow: (stamp: unknown) => boolean,
  reportUnquietEnvelope = false,
  unknownMemberCount = 0,
  maxItems = MAX_INDEX_ITEMS
): {
  entries: CapIndexEntry[];
  trimmed: boolean;
  nonElementCount?: number;
  unquietEnvelope?: true;
  unknownMemberCount?: number;
} {
  const hasMemberKey = memberKey in envelope;
  if (!hasMemberKey && unknownMemberCount === 0) {
    if (!isQuiet(envelope)) {
      throw new Error('Alert feed index has an unexpected shape');
    }
    return { entries: [], trimmed: false };
  }
  const stampKey = memberKey === 'entry' ? 'updated' : 'pubDate';
  const value = envelope[memberKey];
  // With the member key absent and an unrecognised member counted, the list is empty, not
  // `[undefined]`, which would read as a false non-element.
  const members: unknown[] = !hasMemberKey ? [] : Array.isArray(value) ? value : [value];
  const elements = members.filter(isStructuredMember);
  const nonElementCount = members.length - elements.length;
  const kept = elements.filter(member => inWindow(member[stampKey]));
  // The window emptied the list: every member was an element and aged out. That is the same empty
  // answer as a member-less envelope, so it needs the same quiet envelope; one stale item must not
  // let a maintenance or foreign channel past the check (G4). A non-element member is not aged out:
  // it is counted unavailable, so the list is not that empty answer. An unrecognised structured
  // envelope member is counted unavailable in the same way.
  const memberless = kept.length === 0 && nonElementCount === 0 && unknownMemberCount === 0;
  let quiet: boolean | undefined;
  if (memberless) {
    quiet = isQuiet(envelope);
    if (!quiet) {
      throw new Error('Alert feed index has an unexpected shape');
    }
  }
  const { items, trimmed } = capIndexItems(kept, maxItems);
  const entries: CapIndexEntry[] = items.map(toEntry);
  const unquiet = reportUnquietEnvelope && (quiet ?? isQuiet(envelope)) === false;
  return {
    entries,
    trimmed,
    ...(nonElementCount > 0 ? { nonElementCount } : {}),
    ...(unquiet ? { unquietEnvelope: true as const } : {}),
    ...(unknownMemberCount > 0 ? { unknownMemberCount } : {})
  };
}

/**
 * Drop and count any index entry lacking a non-empty trimmed `identifier` or
 * `documentUrl`. A repeated identifier keeps the first entry. A repeat that
 * names a **different** link (trimmed, compared with the first-seen link for
 * that identifier) is counted in `dropped`: its document is never read, so it
 * is not an all-clear (G8). A repeat that names the same link is a silent
 * dedupe, because nothing is lost. `published` and `author` are not compared.
 * SACHET (IN) uses one link for every version of a thread, so a repeated
 * thread is not counted. Only validated values may become cache keys
 * downstream.
 */
export function normalizeIndexEntries(
  entries: CapIndexEntry[]
): { entries: NormalizedCapIndexEntry[]; dropped: number } {
  const firstLink = new Map<string, string>();
  const result: NormalizedCapIndexEntry[] = [];
  let dropped = 0;

  for (const entry of entries) {
    const identifier = entry.identifier?.trim();
    const documentUrl = entry.documentUrl?.trim();
    if (!identifier || !documentUrl) {
      dropped += 1;
      continue;
    }
    const kept = firstLink.get(identifier);
    if (kept !== undefined) {
      if (kept !== documentUrl) {
        dropped += 1;
      }
      continue;
    }
    firstLink.set(identifier, documentUrl);
    result.push({
      identifier,
      documentUrl,
      published: entry.published,
      author: entry.author
    });
  }

  return { entries: result, dropped };
}

/**
 * An escaped slash or backslash, also where its percent sign is escaped again (`%2f`, `%252f`).
 * No `g` flag: it would keep a position between `.test` calls.
 */
const ESCAPED_PATH_SEPARATOR = /%(?:25)*(?:2f|5c)/i;

/**
 * Pure SSRF guard for every feed-supplied URL (index links, CAP document
 * URLs, SACHET `Polygon URL` parameters alike): `https:` only, hostname
 * **exactly** in the feed's allowlist (no port, no userinfo — a `user@host`
 * form is rejected), path starting with one of the feed's allowed prefixes, or
 * of the host's own (`hostPathPrefixes`) where the feed sets them.
 * The path is also refused if it still holds an escaped slash or backslash
 * after normalisation: a host that decodes it could serve another folder than
 * the one the prefix test read. The query is not tested.
 * Never throws.
 */
export function isAllowedFeedUrl(
  url: string,
  feed: Pick<NationalCapFeed, 'allowedHosts' | 'allowedPathPrefixes' | 'hostPathPrefixes'>
): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'https:') {
    return false;
  }
  if (parsed.username !== '' || parsed.password !== '') {
    return false;
  }
  // An explicit port is rejected even on an allowlisted host: the allowlist
  // authorises a published feed on 443, not every service that happens to
  // listen on another port behind the same hostname.
  if (parsed.port !== '') {
    return false;
  }
  if (!feed.allowedHosts.includes(parsed.hostname)) {
    return false;
  }
  if (ESCAPED_PATH_SEPARATOR.test(parsed.pathname)) {
    return false;
  }
  const prefixes = feed.hostPathPrefixes?.[parsed.hostname] ?? feed.allowedPathPrefixes;
  return prefixes.some(prefix => parsed.pathname.startsWith(prefix));
}

const HTTP_SCHEME = /^http:\/\//i;
const HTTP_OR_HTTPS_SCHEME = /^https?:\/\//i;

/**
 * The `linkHostAliases` step of `upgradeFeedLink`: the rewritten URL, or `undefined` when the
 * step does not apply. A string edit of scheme and authority only (G145); the own-key test keeps
 * `constructor` and its siblings from reading `Object.prototype` (G117). Pure; never throws.
 */
function aliasFeedLinkHost(
  url: string,
  aliases: Readonly<Record<string, string>> | undefined
): string | undefined {
  if (aliases === undefined) {
    return undefined;
  }
  const scheme = HTTP_OR_HTTPS_SCHEME.exec(url);
  if (scheme === null) {
    return undefined;
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  const prefixLength = scheme[0].length;
  const rest = url.slice(prefixLength);
  const end = rest.search(/[/?#]/);
  const authority = end === -1 ? rest : rest.slice(0, end);
  // The authority as written must be the bare hostname: userinfo (`@`), any port (`:`, `:80`
  // included, which the parser drops), a trailing dot, percent-encoding, a backslash or stripped
  // whitespace all leave it unequal. No IPv6 literal is a key, so a bracketed hostname never
  // matches (G109) — the safe direction.
  if (authority.toLowerCase() !== parsed.hostname) {
    return undefined;
  }
  if (!Object.prototype.hasOwnProperty.call(aliases, parsed.hostname)) {
    return undefined;
  }
  return 'https://' + aliases[parsed.hostname] + url.slice(prefixLength + authority.length);
}

/**
 * Opt-in `http:` → `https:` upgrade for a feed's own links, run before
 * `isAllowedFeedUrl`, which stays the only gate. Returns `url` unchanged unless
 * the feed sets `upgradeHttpLinks`, the URL starts `http://` (any case), it
 * parses, it names no explicit port, and its hostname is exactly on
 * `allowedHosts`. Pure; never throws.
 *
 * The rewrite is a string edit of the scheme alone, never `parsed.protocol =
 * 'https:'`: the URL parser drops a port that is the new scheme's default, so
 * `http://host:443/…` would come back with no port and pass the port ban. A URL
 * with any explicit port (`:80`, `:443`, `:8080`) is returned as given, so the
 * `https:`-only rule refuses it. Nothing else is canonicalised (G145).
 *
 * Before that, and whether or not `upgradeHttpLinks` is set, a feed's `linkHostAliases` applies:
 * an `http:` or `https:` URL whose authority as written equals its parsed hostname (so no
 * userinfo, no port of any value, no trailing dot or encoding) and whose hostname is an own key
 * of the map becomes `https://<value>` plus the rest of the string as given. Comparing the written
 * authority, not `parsed.port`, keeps a default port such as `:80` from being erased; a URL that
 * fails the test is returned unchanged, and the allowlist refuses it.
 */
export function upgradeFeedLink(
  url: string,
  feed: Pick<NationalCapFeed, 'allowedHosts' | 'upgradeHttpLinks' | 'linkHostAliases'>
): string {
  const aliased = aliasFeedLinkHost(url, feed.linkHostAliases);
  if (aliased !== undefined) {
    return aliased;
  }
  if (feed.upgradeHttpLinks !== true) {
    return url;
  }
  if (!HTTP_SCHEME.test(url)) {
    return url;
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  if (parsed.port !== '') {
    return url;
  }
  // Exact comparison, as isAllowedFeedUrl makes. No IPv6 literal is on any
  // list, so a bracketed hostname never matches (G109) — the safe direction.
  if (!feed.allowedHosts.includes(parsed.hostname)) {
    return url;
  }
  return 'https://' + url.slice('http://'.length);
}

/**
 * The text of the first `<div class="titleWithLine">` on SACHET's HTML index page, trimmed with
 * internal whitespace collapsed. Part of the page's fingerprint: the page has no `<title>` element.
 */
export const SACHET_HTML_INDEX_HEADING = 'CAP Integrated Alert System Warning Updates';

/** Characters of a body's start that `isHtmlIndexBody` reads. */
const HTML_DETECT_PREFIX_CHARS = 1_024;
/** Longest quoted `href` value the HTML index scan reads; a longer or unterminated one is unusable. */
const HTML_HREF_MAX_CHARS = 2_048;
/** Longest `<span class="comments">` stamp text the HTML index scan reads; a longer one is unusable. */
const HTML_STAMP_MAX_CHARS = 128;
/** Longest heading text the HTML index fingerprint reads. */
const HTML_HEADING_MAX_CHARS = 256;

const HTML_HEADING_OPEN = '<div class="titlewithline">';
const HTML_STAMP_OPEN = '<span class="comments">';
const HTML_STAMP_CLOSE = '</span>';
const HTML_FETCH_XML_FILE = 'FetchXMLFile';

/**
 * Whether a fetched index body is an HTML page rather than XML: after a leading BOM and
 * whitespace, an `<html` start tag, optionally behind an `<!DOCTYPE html …>`. Reads only the first
 * 1,024 characters with one anchored pattern, so it is linear whatever the body. Never throws.
 */
export function isHtmlIndexBody(body: string): boolean {
  const head = body.replace(/^\uFEFF/, '').trimStart().slice(0, HTML_DETECT_PREFIX_CHARS);
  return /^(?:<!doctype\s+html\b[^>]{0,256}>\s*)?<html[\s>]/i.test(head);
}

/**
 * ASCII-only lower case. `String.prototype.toLowerCase` can change a string's length (`İ` becomes
 * two code units), and the HTML scan reads positions on the lowered copy and slices the original
 * at them, so only `A-Z` may change.
 */
function asciiLowerCase(text: string): string {
  return text.replace(/[A-Z]+/g, run => run.toLowerCase());
}

/**
 * `text.indexOf(needle, from)` for a caller whose `from` never decreases, re-scanning only once the
 * cached hit is behind `from`. The scanned ranges are disjoint, so a page of unterminated values
 * costs one pass, not one pass per value.
 */
function forwardFinder(
  text: string,
  needle: string,
  accept?: (position: number) => boolean
): (from: number) => number {
  let scannedFrom = -1;
  let hit = -1;
  return (from: number): number => {
    if (scannedFrom !== -1 && from >= scannedFrom && (hit === -1 || hit >= from)) {
      return hit;
    }
    scannedFrom = from;
    hit = text.indexOf(needle, from);
    while (accept && hit !== -1 && !accept(hit)) {
      hit = text.indexOf(needle, hit + 1);
    }
    return hit;
  };
}

/** HTML whitespace: space, tab, LF, FF, CR (by code, so no escape sequence is written here, G188). */
function isHtmlWhitespaceCode(code: number): boolean {
  return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d;
}

/**
 * The ASCII-lowered page with every HTML comment and every `<script>` / `<style>` element (start
 * tag, raw-text body and end tag) replaced by spaces of the same length, so a position in the mask
 * is the same position in the page. Whichever of `<!--`, `<script`, `<style` starts first wins, so
 * a `<!--` inside a script body is not a comment and a `<script` inside a comment is not a script.
 * A comment ends at the first `-->` or `--!>` from its third character (so `<!-->` and `<!--->`
 * are complete, as in HTML); an element ends at the `>` of its matching end tag. An unterminated
 * one masks to the end of the page. Every search is a forward `indexOf`, so the pass is linear.
 *
 * It is a text-level mask, not a tokenizer: a `<!--` inside an attribute value masks too, which
 * can only hide markup, never make hidden markup visible.
 */
function maskHtmlNonContent(lower: string): string {
  const tagNameEnds = (at: number): boolean => {
    const code = lower.charCodeAt(at);
    return Number.isNaN(code) || isHtmlWhitespaceCode(code) || code === 0x2f || code === 0x3e;
  };
  const nextCommentOpen = forwardFinder(lower, '<!--');
  const nextCommentClose = forwardFinder(lower, '-->');
  const nextCommentBangClose = forwardFinder(lower, '--!>');
  const nextTagEnd = forwardFinder(lower, '>');
  const rawText = ['script', 'style'].map(name => ({
    openLength: name.length + 1,
    nextOpen: forwardFinder(lower, `<${name}`, at => tagNameEnds(at + name.length + 1)),
    nextClose: forwardFinder(lower, `</${name}`, at => tagNameEnds(at + name.length + 2))
  }));

  const parts: string[] = [];
  let pos = 0;
  for (;;) {
    let start = nextCommentOpen(pos);
    let element: (typeof rawText)[number] | undefined;
    for (const candidate of rawText) {
      const open = candidate.nextOpen(pos);
      if (open !== -1 && (start === -1 || open < start)) {
        start = open;
        element = candidate;
      }
    }
    if (start === -1) {
      break;
    }
    let end = lower.length;
    if (element === undefined) {
      const close = nextCommentClose(start + 2);
      const bangClose = nextCommentBangClose(start + 2);
      if (close !== -1 && (bangClose === -1 || close <= bangClose)) {
        end = close + 3;
      } else if (bangClose !== -1) {
        end = bangClose + 4;
      }
    } else {
      const close = element.nextClose(start + element.openLength);
      const tagEnd = close === -1 ? -1 : nextTagEnd(close);
      if (tagEnd !== -1) {
        end = tagEnd + 1;
      }
    }
    parts.push(lower.slice(pos, start), ' '.repeat(end - start));
    pos = end;
  }
  parts.push(lower.slice(pos));
  return parts.join('');
}

/** One `FetchXMLFile` href found by the HTML index scan: its position, and its `&amp;`-decoded value when readable. */
interface HtmlIndexCandidate {
  position: number;
  value: string | undefined;
}

/** One `<span class="comments">` found by the HTML index scan: its position, and its text when readable. */
interface HtmlIndexStamp {
  position: number;
  text: string | undefined;
}

/**
 * One paired candidate as an index entry, or `undefined` when it must be counted unpaired: an
 * unreadable or off-allowlist href, a path other than `<allowed prefix>FetchXMLFile`, a query
 * other than `?identifier=<digits>`, or a missing or unreadable stamp.
 */
function sachetHtmlEntry(
  candidate: HtmlIndexCandidate,
  stamp: string | undefined,
  feed: Pick<NationalCapFeed, 'allowedHosts' | 'allowedPathPrefixes'>
): CapIndexEntry | undefined {
  const value = candidate.value;
  if (value === undefined || !isAllowedFeedUrl(value, feed)) {
    return undefined;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (!feed.allowedPathPrefixes.some(prefix => url.pathname === `${prefix}${HTML_FETCH_XML_FILE}`)) {
    return undefined;
  }
  const identifier = /^\?identifier=(\d+)$/.exec(url.search);
  if (!identifier) {
    return undefined;
  }
  const published = stamp?.trim();
  if (!published || published.includes('<') || !isoDatePartRoundTrips(published)) {
    return undefined;
  }
  if (!Number.isFinite(Date.parse(published))) {
    return undefined;
  }
  return { identifier: identifier[1], documentUrl: value.trim(), published };
}

/**
 * Read SACHET's HTML index page (the server-side rendering of its RSS index) into the same index
 * entries `parseCapIndex` returns for the RSS body: `identifier` is the `FetchXMLFile` digits (the
 * RSS `guid`), `documentUrl` the href, `published` the stamp text (the RSS `pubDate` string).
 *
 * In order: the byte bound (`CAP document too large`); the fingerprint — an HTML body, the first
 * `<div class="titleWithLine">` reading `SACHET_HTML_INDEX_HEADING`, and an href equal to
 * `indexUrl` — else `Alert feed index has an unexpected shape`; one `indexOf` scan of every
 * `href` attribute and every `<span class="comments">`, with capped reads; candidates (hrefs naming
 * `FetchXMLFile`) capped to the first `MAX_INDEX_ITEMS` by position (`trimmed`); each paired with
 * the first stamp after it and before the next candidate.
 *
 * The fingerprint and every scan read a mask of the page in which each HTML comment and each
 * `<script>` / `<style>` element is replaced by spaces of the same length; an unterminated one
 * masks to the end of the page. Markup inside them is not on the page: it neither fingerprints nor
 * counts. A heading, href or stamp is sliced from the page only when its whole range is unmasked.
 * An `href` attribute is the name `href` (any case) preceded by HTML whitespace (space, tab, LF,
 * CR, FF), then optional whitespace, `=`, optional whitespace, then its value; `data-href` is not
 * one. A quoted value within `HTML_HREF_MAX_CHARS` is readable. An unquoted value is never
 * readable and never the self-link.
 *
 * A candidate that is unreadable (unquoted, unterminated, over the cap, or crossing a masked
 * region), off the feed's allowlist, not `https:`, relative or malformed, or that has no readable
 * stamp, is counted in `unpaired` and never returned as an entry, so it is never fetched and never
 * keyed with an empty stamp. The identifier is `?identifier=<digits>` with no digit limit of its
 * own (the href cap bounds it), as in the RSS index. Zero entries throws, whatever `unpaired` is: a page that
 * yields nothing is not provably quiet. Pure: no I/O, no logging, fixed messages only.
 */
export function parseSachetHtmlIndex(
  html: string,
  options: {
    indexUrl: string;
    maxBytes?: number;
    allowedHosts: readonly string[];
    allowedPathPrefixes: readonly string[];
  }
): { entries: CapIndexEntry[]; trimmed: boolean; unpaired: number } {
  const maxBytes = options.maxBytes ?? MAX_DOCUMENT_BYTES;
  if (Buffer.byteLength(html) > maxBytes) {
    throw new Error('CAP document too large');
  }
  if (!isHtmlIndexBody(html)) {
    throw new Error('Alert feed index has an unexpected shape');
  }
  const lower = asciiLowerCase(html);
  // Comments and script/style bodies are not page content: every scan below reads this mask, and a
  // value is sliced from the page only when its whole range is unmasked.
  const masked = maskHtmlNonContent(lower);
  const unmasked = (start: number, end: number): boolean => masked.slice(start, end) === lower.slice(start, end);

  // Fingerprint: the first heading div must carry SACHET's heading text exactly.
  const headingAt = masked.indexOf(HTML_HEADING_OPEN);
  if (headingAt === -1) {
    throw new Error('Alert feed index has an unexpected shape');
  }
  const headingStart = headingAt + HTML_HEADING_OPEN.length;
  const headingEnd = masked.slice(headingStart, headingStart + HTML_HEADING_MAX_CHARS + 6).indexOf('</div>');
  if (headingEnd === -1 || headingEnd > HTML_HEADING_MAX_CHARS || !unmasked(headingStart, headingStart + headingEnd)) {
    throw new Error('Alert feed index has an unexpected shape');
  }
  const heading = html.slice(headingStart, headingStart + headingEnd).trim().replace(/\s+/g, ' ');
  if (heading !== SACHET_HTML_INDEX_HEADING) {
    throw new Error('Alert feed index has an unexpected shape');
  }

  // One linear scan of every `href` attribute: the name at an attribute boundary (after HTML
  // whitespace), HTML whitespace allowed around `=`. A FetchXMLFile one is a candidate, readable or
  // not; an unquoted value is never readable and never the self-link.
  const nextDoubleQuote = forwardFinder(masked, '"');
  const nextSingleQuote = forwardFinder(masked, "'");
  const skipWhitespace = (from: number): number => {
    let at = from;
    while (at < masked.length && isHtmlWhitespaceCode(masked.charCodeAt(at))) {
      at += 1;
    }
    return at;
  };
  const candidates: HtmlIndexCandidate[] = [];
  let selfLinked = false;
  for (let at = masked.indexOf('href', 0); at !== -1; at = masked.indexOf('href', at + 1)) {
    if (at === 0 || !isHtmlWhitespaceCode(masked.charCodeAt(at - 1))) {
      continue;
    }
    const equalsAt = skipWhitespace(at + 'href'.length);
    if (masked[equalsAt] !== '=') {
      continue;
    }
    const quoteAt = skipWhitespace(equalsAt + 1);
    const quote = masked[quoteAt];
    if (quote !== '"' && quote !== "'") {
      // Unquoted: the value runs to HTML whitespace or `>`, read no further than the cap.
      let valueEnd = quoteAt;
      const valueLimit = Math.min(masked.length, quoteAt + HTML_HREF_MAX_CHARS + 1);
      while (
        valueEnd < valueLimit &&
        masked[valueEnd] !== '>' &&
        !isHtmlWhitespaceCode(masked.charCodeAt(valueEnd))
      ) {
        valueEnd += 1;
      }
      if (asciiLowerCase(html.slice(quoteAt, valueEnd)).includes('fetchxmlfile')) {
        candidates.push({ position: at, value: undefined });
      }
      at = Math.max(at, valueEnd - 1);
      continue;
    }
    const valueStart = quoteAt + 1;
    const closeAt = quote === '"' ? nextDoubleQuote(valueStart) : nextSingleQuote(valueStart);
    const readable =
      closeAt !== -1 && closeAt - valueStart <= HTML_HREF_MAX_CHARS && unmasked(valueStart, closeAt);
    const raw = html.slice(
      valueStart,
      closeAt !== -1 && closeAt - valueStart <= HTML_HREF_MAX_CHARS ? closeAt : valueStart + HTML_HREF_MAX_CHARS
    );
    const decoded = raw.replace(/&amp;/g, '&');
    if (readable && decoded === options.indexUrl) {
      selfLinked = true;
    }
    if (asciiLowerCase(decoded).includes('fetchxmlfile')) {
      candidates.push({ position: at, value: readable ? decoded : undefined });
    }
    if (readable) {
      // Resume after the value, so an `href` inside it is not read as another attribute.
      at = closeAt;
    }
  }
  if (!selfLinked) {
    throw new Error('Alert feed index has an unexpected shape');
  }

  // Every stamp span, with its text when it closes within the cap.
  const nextStampClose = forwardFinder(masked, HTML_STAMP_CLOSE);
  const stamps: HtmlIndexStamp[] = [];
  for (let at = masked.indexOf(HTML_STAMP_OPEN, 0); at !== -1; at = masked.indexOf(HTML_STAMP_OPEN, at + 1)) {
    const textStart = at + HTML_STAMP_OPEN.length;
    const closeAt = nextStampClose(textStart);
    const readable =
      closeAt !== -1 && closeAt - textStart <= HTML_STAMP_MAX_CHARS && unmasked(textStart, closeAt);
    stamps.push({ position: at, text: readable ? html.slice(textStart, closeAt) : undefined });
  }

  // Cap the candidates by position, then pair and validate only those kept. The allowlist is copied
  // once into the mutable shape `isAllowedFeedUrl` takes.
  const allowlist = {
    allowedHosts: [...options.allowedHosts],
    allowedPathPrefixes: [...options.allowedPathPrefixes]
  };
  const { items: kept, trimmed } = capIndexItems(candidates);
  const entries: CapIndexEntry[] = [];
  let unpaired = 0;
  let stampIndex = 0;
  for (let index = 0; index < kept.length; index += 1) {
    const candidate = kept[index];
    const nextPosition = index + 1 < candidates.length ? candidates[index + 1].position : Infinity;
    while (stampIndex < stamps.length && stamps[stampIndex].position < candidate.position) {
      stampIndex += 1;
    }
    const stamp =
      stampIndex < stamps.length && stamps[stampIndex].position < nextPosition ? stamps[stampIndex] : undefined;
    const entry = sachetHtmlEntry(candidate, stamp?.text, allowlist);
    if (entry) {
      entries.push(entry);
    } else {
      unpaired += 1;
    }
  }
  if (entries.length === 0) {
    throw new Error('Alert feed index has an unexpected shape');
  }
  return { entries, trimmed, unpaired };
}

/** A CAP `<responseType>`-shaped array, always an array (possibly empty). */
function parseStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((entry): entry is string => typeof entry === 'string');
}

function parseParameterArray(value: unknown): CapAlertParameter[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter(isPlainObject).map(node => ({
    valueName: asString(node.valueName),
    value: asString(node.value)
  }));
}

/**
 * With `keepUnusable`, an area that is no element with content stays as `{ polygon: [] }`, and a polygon that has
 * no plain text (an attribute, a child) stays as `''`. A `circle` is kept as it came. A reader that says where a warning does *not* apply
 * needs to see that a part of the area is missing (G8). Without it all three are left out.
 */
function parseAreaArray(value: unknown, keepUnusable: boolean): CapAlertArea[] {
  if (!Array.isArray(value)) {
    return [];
  }
  if (keepUnusable) {
    return value.map((node: unknown) =>
      isPlainObject(node)
        ? {
            areaDesc: asString(node.areaDesc),
            polygon: Array.isArray(node.polygon) ? node.polygon.map(text => asString(text) ?? '') : [],
            geocode: node.geocode,
            ...(node.circle === undefined ? {} : { circle: node.circle })
          }
        : { polygon: [] }
    );
  }
  return value.filter(isPlainObject).map(node => ({
    areaDesc: asString(node.areaDesc),
    polygon: parseStringArray(node.polygon),
    geocode: node.geocode
  }));
}

/**
 * The text of an element, or `''` when it is there in a form that has no plain text of its own: with an
 * attribute, repeated, or with a child. Only an absent element is `undefined`. An `Update` with no
 * `expires` ends the warning that it names, so an unusual element must not read as none.
 */
function presentText(value: unknown): string | undefined {
  return value === undefined || typeof value === 'string' ? value : '';
}

function parseInfo(node: RawRecord, keepUnusableAreas: boolean): CapAlertInfo {
  return {
    language: asString(node.language),
    event: asString(node.event),
    responseType: parseStringArray(node.responseType),
    urgency: asString(node.urgency),
    severity: asString(node.severity),
    certainty: asString(node.certainty),
    effective: asString(node.effective),
    // Present but unreadable is not absent: the lifecycle filter then takes no other time for the begin.
    onset: presentText(node.onset),
    expires: presentText(node.expires),
    senderName: asString(node.senderName),
    headline: asString(node.headline),
    description: asString(node.description),
    instruction: asString(node.instruction),
    web: asString(node.web),
    parameter: parseParameterArray(node.parameter),
    area: parseAreaArray(node.area, keepUnusableAreas)
  };
}

function parseInfoArray(value: unknown, keepUnusableAreas: boolean): CapAlertInfo[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter(isPlainObject).map(node => parseInfo(node, keepUnusableAreas));
}

/** The one text of an element that has attributes or is repeated, or `''` when there is none. */
function sharedText(value: unknown): string {
  if (Array.isArray(value)) {
    const texts = new Set(value.map(sharedText));
    return texts.size === 1 ? [...texts][0] : '';
  }
  if (isPlainObject(value)) {
    return isStructuredMember(value) ? '' : asString(value['#text']) ?? '';
  }
  return asString(value) ?? '';
}

/**
 * The text of the `status` element. The parser gives a string for a plain element, an object for one
 * with an attribute or a child, and an array for one that is repeated. `asString` would read the last
 * two as absent, and an absent status is `Actual`: a `Test` with an attribute would then print as a
 * real warning, and a `Test` cancellation in that form would end one.
 *
 * Absent stays `undefined`, and a plain element is its text. An element in an unusual form is read
 * only when its one text is `Actual`. Every other one gives `''`, which `readCapStatus` calls
 * unreadable, so the message is counted as not loaded. That holds for `Test` too: a message in this
 * form printed before, so it does not vanish without a count.
 */
function statusText(value: unknown): string | undefined {
  if (value === undefined || typeof value === 'string') {
    return value;
  }
  return sharedText(value) === 'Actual' ? 'Actual' : '';
}

/**
 * Whether a value in the document can be in pieces: CDATA or a processing instruction anywhere from the
 * root element on. Most national documents have an `<?xml-stylesheet` line above the root, and it can
 * split nothing. When no root start tag is found, the whole text is searched, so the check is never skipped.
 */
function canHoldSplitValues(xml: string): boolean {
  const root = /<(?:[^\s<>/:]+:)?alert[\s/>]/.exec(xml);
  return hasSplitMark(xml, root?.index ?? 0);
}

/**
 * The same question for a linked area file, where a missed split can hide a warning. The search starts at the first `<`
 * that can open an element. That is the root, whatever its prefix is, or a text before it in a comment, and never a
 * place after it. A whole document keeps the search above: another start would change which warnings are shown.
 */
function canHoldSplitShapes(xml: string): boolean {
  return hasSplitMark(xml, Math.max(0, xml.search(/<[^?!]/)));
}

function hasSplitMark(xml: string, from: number): boolean {
  return xml.indexOf('<![CDATA[', from) !== -1 || xml.indexOf('<?', from) !== -1;
}

/** The text of an element without its outer space; a repeated element gives one text for each copy. */
function comparableText(value: unknown): string {
  return JSON.stringify((Array.isArray(value) ? value : [value]).map(piece => (textValue(piece) ?? '').trim()));
}

/** Two readings of one repeated element as pairs. One document cannot give two shapes, so that is refused. */
function pairedReadings(trimmed: unknown, kept: unknown): Array<[unknown, unknown]> {
  if (trimmed === undefined && kept === undefined) {
    return [];
  }
  if (!Array.isArray(trimmed) || !Array.isArray(kept) || trimmed.length !== kept.length) {
    throw new Error('CAP document has an unexpected shape');
  }
  return trimmed.map((value: unknown, index): [unknown, unknown] => [value, kept[index]]);
}

/**
 * The text as it was published, without its outer space, where the two readings differ by more than the amount
 * of space; else the trimmed one, as it is. Two spaces for one, or a line break, change no level and no point.
 * An element that is not plain text in both readings stays as it is too.
 */
function writtenText(trimmed: unknown, kept: unknown): unknown {
  const words = (text: string): string => text.trim().replace(/\s+/g, ' ');
  if (typeof trimmed !== 'string' || typeof kept !== 'string' || words(trimmed) === words(kept)) {
    return trimmed;
  }
  return kept.trim();
}

/** The parameter names that a split can make out of another name, and that then say something false (`writtenParameter`). */
const NAMES_READ_AS_WRITTEN: readonly unknown[] = ['awareness_level', 'ColourCode'];

/**
 * One `parameter` with its value as it was published. Its name is read so only where the joined name is
 * `awareness_level`, because a false one can say "no warning", or `ColourCode`, because a false one can give a warning a
 * colour that it does not have. An entry with that name and no value then
 * stands before it: a reader that takes the first level finds one that it cannot read, and not a later green
 * one in the place of a warning that it read before. Every other split name stays joined, as it always was: a
 * recovered `Polygon URL` could take the place of the link that is used, and an empty entry that of a real text.
 */
function writtenParameter(node: unknown, keptNode: unknown): unknown[] {
  if (!isPlainObject(node) || !isPlainObject(keptNode)) {
    return [node];
  }
  const valueName =
    NAMES_READ_AS_WRITTEN.includes(node.valueName) ? writtenText(node.valueName, keptNode.valueName) : node.valueName;
  const written = { ...node, valueName, value: writtenText(node.value, keptNode.value) };
  return valueName === node.valueName ? [written] : [{ valueName: node.valueName, value: '' }, written];
}

/**
 * One `area`, or the `alert` of a linked file, with its polygons as they were published. A ring that only the
 * second reading gives has an empty polygon after it. Every reader counts that as a part that it cannot read, so the ring can prove that a place
 * is inside and never that one is outside (G8, G378). `ringsDropped` counts it too, although no ring was dropped.
 */
function writtenArea(node: RawRecord, keptNode: RawRecord): RawRecord {
  const polygon = pairedReadings(node.polygon, keptNode.polygon).flatMap(([text, keptText]) => {
    const written = writtenText(text, keptText);
    // No point limit here: a feed can set a higher one than the default.
    const isRecovered = written !== text && typeof written === 'string' && parseCapPolygon(written, Infinity) !== null;
    return isRecovered ? [written, ''] : [written];
  });
  return { ...node, polygon };
}

/**
 * The `alert` element with every lifecycle value that is split with a space inside made unreadable, and
 * every parameter value, level name and polygon that is split so read as it was published.
 * `trimmed` and `kept` are the readings of one document by the two parsers. Where they differ by more
 * than outer space, the word or the time in `trimmed` is not what the publisher wrote:
 * - `status` and `expires` become `''`, which their readers call unreadable;
 * - `msgType` becomes `''`, which is no `Cancel` and no `Update`, so the message ends nothing;
 * - a `responseType` is left out, so it is no `AllClear`;
 * - `references` becomes `''`, because the joined text can name a message that the publisher did not. A
 *   split `sent` does the same, because it says when the message came, and so what it may end. The time
 *   itself stays as read: with none, a full reference to this message would fall back to its identifier,
 *   and `countImpossibleExpiries` would lose its count.
 * A parameter's `value`, the names `awareness_level` and `ColourCode`, and a `polygon` take the text of `kept` instead
 * (`writtenParameter`, `writtenArea`): `1; Gre <![CDATA[en]]>; Minor` is no green, and `1 <![CDATA[0,10]]>`
 * closes no ring.
 * Blocks, parameters, areas and polygons are paired by position before any reader drops an empty one. Every
 * other value stays as `trimmed` has it. Pure: neither input changes.
 */
function withoutSplitValues(trimmed: RawRecord, kept: RawRecord): RawRecord {
  const isSplit = (a: RawRecord, b: RawRecord, field: string): boolean =>
    comparableText(a[field]) !== comparableText(b[field]);

  const alert: RawRecord = { ...trimmed };
  for (const field of ['status', 'msgType']) {
    if (isSplit(trimmed, kept, field)) {
      alert[field] = '';
    }
  }
  if (isSplit(trimmed, kept, 'references') || isSplit(trimmed, kept, 'sent')) {
    alert.references = '';
  }
  if (trimmed.info !== undefined) {
    alert.info = pairedReadings(trimmed.info, kept.info).map(([info, keptInfo]) => {
      if (!isPlainObject(info)) {
        return info;
      }
      if (!isPlainObject(keptInfo)) {
        throw new Error('CAP document has an unexpected shape');
      }
      const block: RawRecord = { ...info };
      if (isSplit(info, keptInfo, 'expires')) {
        block.expires = '';
      }
      block.responseType = pairedReadings(info.responseType, keptInfo.responseType)
        .filter(([value, keptValue]) => comparableText(value) === comparableText(keptValue))
        .map(([value]) => value);
      block.parameter = pairedReadings(info.parameter, keptInfo.parameter).flatMap(pair => writtenParameter(...pair));
      block.area = pairedReadings(info.area, keptInfo.area).map(([area, keptArea]) =>
        isPlainObject(area) && isPlainObject(keptArea) ? writtenArea(area, keptArea) : area
      );
      return block;
    });
  }
  return alert;
}

/**
 * The `alert` element of a document, and beside it the reading that keeps every space (`kept`) when a value in
 * it can be in pieces. The second reading costs as much as the first, so most documents have none.
 */
function alertReadings(xml: string, canBeSplit: (xml: string) => boolean, maxBytes?: number): { alert: RawRecord; kept?: RawRecord } {
  const read = (tree: unknown): RawRecord => {
    if (!isPlainObject(tree) || !isPlainObject(tree.alert)) {
      throw new Error('CAP document has an unexpected shape');
    }
    return tree.alert;
  };
  const alert = read(parseXml(xml, maxBytes));
  return canBeSplit(xml)
    ? { alert, kept: read(parseTree(spaceKeepingParser, withoutLeadingSpace(xml))) }
    : { alert };
}

/**
 * Parse a CAP alert document. Root must be `alert` (any namespace prefix
 * already stripped) — else throws. `info[]`/`area[]`/`parameter[]`/
 * `polygon[]` are always arrays, never `undefined`, whether the source XML
 * had zero, one, or many. `status` is read by `statusText`: absent only when
 * the element is absent. A `status`, `msgType`, `expires` or `responseType` that
 * CDATA splits is read as unreadable, a split `references` or `sent` makes the message name no other, and a
 * split `value` of a parameter, `awareness_level` or `ColourCode` as its name, or `polygon` is read as it was published
 * (`withoutSplitValues`). `keepUnusableAreas` keeps a place for each area and polygon that cannot be read
 * (`parseAreaArray`). It is set for every document whose outline can exclude a point: the national feeds with
 * `polygonSource: 'inline'`, MeteoAlarm's documents of a country whose outlines are read, and NVE's.
 */
export function parseCapDocument(xml: string, maxBytes?: number, keepUnusableAreas = false): CapAlertDocument {
  const { alert: trimmed, kept } = alertReadings(xml, canHoldSplitValues, maxBytes);
  const alert = kept ? withoutSplitValues(trimmed, kept) : trimmed;
  const info = parseInfoArray(alert.info, keepUnusableAreas);

  return {
    identifier: asString(alert.identifier),
    sender: asString(alert.sender),
    sent: asString(alert.sent),
    status: statusText(alert.status),
    msgType: asString(alert.msgType),
    scope: asString(alert.scope),
    references: asString(alert.references),
    info,
    ...(Array.isArray(alert.info) && alert.info.length > info.length && { hasEmptyInfo: true as const })
  };
}

/**
 * Run every ring text through `parseCapPolygon`, applying the ring cap and
 * counting the rings that failed to parse.
 *
 * `failed > 0` means the published geometry is only partly usable. The caller
 * must treat that set as **incomplete**: fine for a positive match, never
 * usable to decide that a warning does *not* cover a point. This is the same
 * rule the ring cap enforces below, reached through the other door — a
 * malformed `<polygon>` sibling rather than a 257th valid one.
 */
function buildRings(
  polygonTexts: string[],
  maxPoints: number = MAX_POINTS_PER_RING
): { rings: Array<Array<[number, number]>>; trimmed: boolean; failed: number } {
  const rings: Array<Array<[number, number]>> = [];
  let failed = 0;
  for (const text of polygonTexts) {
    const ring = parseCapPolygon(text, maxPoints);
    if (ring) {
      rings.push(ring);
    } else {
      failed += 1;
    }
  }
  // Ring-cap rule: a partial ring set must never be used for exclusion — a
  // point covered only by ring 257 must not read as "elsewhere". Keep none,
  // and say so, rather than silently truncating.
  if (rings.length > MAX_RINGS_PER_WARNING) {
    return { rings: [], trimmed: true, failed };
  }
  return { rings, trimmed: false, failed };
}

/**
 * Parse SACHET's separate linked-polygon document: `<alert><identifier/>
 * <polygon>…</polygon><polygon>…</polygon></alert>` siblings. Each ring
 * through `parseCapPolygon`. `failed` counts the parts that cannot be used: a
 * polygon that is no ring or has no plain text, and, once for a file that has
 * a polygon, any other shape in it (`parsePolygonTexts`). This may
 * legitimately return `rings: []` (the *service* decides what that means:
 * geometry unavailable). More than `MAX_RINGS_PER_WARNING` valid rings
 * keeps none and reports `trimmed: true`.
 */
export function parsePolygonDocument(
  xml: string,
  maxPointsPerRing?: number,
  maxBytes?: number
): { rings: Array<Array<[number, number]>>; trimmed: boolean; failed: number; isReread?: true } {
  const { texts, hasOtherShape, isReread } = parsePolygonTexts(xml, maxBytes);
  const outline = buildRings(texts, maxPointsPerRing);
  const failed = outline.failed + (texts.length > 0 && hasOtherShape ? 1 : 0);
  return { ...outline, failed, ...(isReread && { isReread }) };
}

/** The name of each start tag. As in the validator of the parser, only the four white space characters of XML end it. */
const START_TAG_NAME = /<([^ \t\r\n<>/!?][^ \t\r\n<>/]*)/g;

/**
 * How many start tags name a shape, in any letter case. The parser takes a name off at its first colon, whatever stands
 * before it: `<:polygon>` is a polygon, and `<a:b:circle>` is `b:circle`. So a part between any two colons counts. The
 * validator lets characters through at which the parser then cuts the name (U+FEFF), or that no reader sees, so a name
 * is compared cut there and uncut, and with its ASCII characters only.
 */
function countShapeTags(xml: string): number {
  let count = 0;
  for (const [, name] of xml.matchAll(START_TAG_NAME)) {
    const parts = [...name.split(':'), ...name.split(/[\s:]/)];
    if (parts.some(part => /^(?:polygon|circle)$/i.test(part.replace(/[^!-~]/g, '')))) {
      count += 1;
    }
  }
  return count;
}

/**
 * The text of each `<polygon>` directly under the `<alert>` of a linked file, `''` for one with no plain text. One
 * that CDATA or a processing instruction splits is read as it was published (`writtenArea`): `1 <![CDATA[0,10]]>`
 * closes no ring, and a ring that only this reading gives has an empty text after it.
 * `hasOtherShape`: the file has more shapes than these polygons, so they are not the whole drawing. A `<circle>`, a
 * polygon deeper in the file or in a comment, and a `<Polygon>` count.
 * `isReread`: only that reading or that count may have changed what the file says (a `<circle>` directly under the
 * `<alert>` was always seen).
 */
function parsePolygonTexts(
  xml: string,
  maxBytes?: number
): { texts: string[]; hasOtherShape: boolean; isReread: boolean } {
  const { alert, kept } = alertReadings(xml, canHoldSplitShapes, maxBytes);
  // An unusable part keeps its place, as in `parseAreaArray` with `keepUnusable` (G378).
  const textsOf = ({ polygon }: RawRecord): string[] =>
    Array.isArray(polygon) ? polygon.map(text => asString(text) ?? '') : [];
  const joined = textsOf(alert);
  const texts = kept ? textsOf(writtenArea(alert, kept)) : joined;
  const hasCircle = alert.circle !== undefined;
  // Counted against the polygons of the file, before `writtenArea` adds an empty one.
  const hasOtherShape = hasCircle || countShapeTags(xml) > joined.length;
  const isReread = texts.some((text, index) => text !== joined[index]) || (hasOtherShape && !hasCircle);
  return { texts, hasOtherShape, isReread };
}

/**
 * Read a linked drawing file of at most `maxBytes`. A ring that cannot be read, a ring or point over the
 * limits and any other shape in the file leave the drawing incomplete; the rings that were read still count. No `outline`
 * when no ring can be used. `isTrimmed` when the limit of rings, or of points in all, left a ring out, for the
 * log of the service. Throws the fixed texts of `parseXml` on a body that is no such file.
 */
export function parseLargeOutline(
  xml: string,
  maxBytes: number
): { outline?: LargeOutline; isTrimmed: boolean; isReread: boolean } {
  const { texts, hasOtherShape, isReread } = parsePolygonTexts(xml, maxBytes);
  const rings: PackedRing[] = [];
  let isComplete = !hasOtherShape;
  let isTrimmed = false;
  let kept = 0;
  for (const text of new Set(texts)) {
    // Ring by ring, so the pairs of one ring at a time are in memory.
    const ring = parseCapPolygon(text, LARGE_OUTLINE_MAX_POINTS_PER_RING);
    if (!ring) {
      isComplete = false;
    } else if (rings.length === MAX_RINGS_PER_WARNING || kept + ring.length > LARGE_OUTLINE_MAX_POINTS) {
      isComplete = false;
      isTrimmed = true;
    } else {
      kept += ring.length;
      rings.push(packRing(ring));
    }
  }
  return { ...(rings.length > 0 && { outline: { rings, isComplete } }), isTrimmed, isReread };
}

/**
 * Parse one CAP polygon string: whitespace-separated `"lat,lon"` pairs.
 * Never throws — returns `null` for fewer than 4 points, a non-finite
 * number, an out-of-range lat/lon, an **unclosed** ring (first point ≠ last
 * point — never auto-closed), or more than `maxPoints` points (default `MAX_POINTS_PER_RING`).
 */
export function parseCapPolygon(
  text: string,
  maxPoints: number = MAX_POINTS_PER_RING
): Array<[number, number]> | null {
  const tokens = text.trim().split(/\s+/).filter(token => token.length > 0);
  if (tokens.length === 0 || tokens.length > maxPoints || tokens.length < 4) {
    return null;
  }

  const points: Array<[number, number]> = [];
  for (const token of tokens) {
    const parts = token.split(',');
    if (parts.length !== 2) {
      return null;
    }
    // An empty part must be rejected explicitly: `Number('')` is 0, so a
    // malformed `",5"` would otherwise silently become the valid coordinate
    // 0 rather than failing the ring (the same null-coerces-to-0 trap the
    // project conventions call out).
    if (parts[0].trim() === '' || parts[1].trim() === '') {
      return null;
    }
    const lat = Number(parts[0]);
    const lon = Number(parts[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      return null;
    }
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) {
      return null;
    }
    points.push([lat, lon]);
  }

  const first = points[0];
  const last = points[points.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) {
    return null;
  }

  return points;
}

/**
 * Select the language variant to render: the first block whose `language`
 * starts (case-insensitively) with `preferLanguage`, else the first block.
 * Generalised from `selectEnglishInfo` in `src/services/meteoalarm.ts:116`.
 * No script detection — a mislabelled `language` renders unmodified, same
 * as MeteoAlarm.
 */
export function selectPreferredInfo(
  info: CapAlertInfo[] | undefined,
  preferLanguage: string
): CapAlertInfo | undefined {
  if (!info || info.length === 0) {
    return undefined;
  }
  const preferred = preferLanguage.toLowerCase();
  return info.find(entry => (entry.language ?? '').toLowerCase().startsWith(preferred)) ?? info[0];
}

/**
 * Extract the referenced identifiers from a CAP `references` value: a
 * space-separated list of `sender,identifier,sent` triples. Entries without
 * a comma are taken as bare identifiers (permissive — feeds vary).
 *
 * Deliberate copy of `parseReferences` in `src/services/meteoalarm.ts`
 * (lines 145-161) rather than a shared import: this is a pure util and must
 * not import a service module, and the MeteoAlarm path — including its
 * existing tests — is locked and must not change to accommodate this
 * feature.
 */
export function parseReferences(references: string | undefined): string[] {
  if (!references) {
    return [];
  }
  const identifiers: string[] = [];
  for (const triple of references.trim().split(/\s+/)) {
    if (!triple) {
      continue;
    }
    const parts = triple.split(',');
    const identifier = parts.length >= 2 ? parts[1] : parts[0];
    if (identifier) {
      identifiers.push(identifier);
    }
  }
  return identifiers;
}

/** The selected info block's `parameter` whose `valueName === 'Polygon URL'` (SACHET). */
export function linkedPolygonUrl(info: CapAlertInfo): string | undefined {
  return info.parameter?.find(parameter => parameter.valueName === 'Polygon URL')?.value;
}

/** A date, a time to the second and an offset, as CAP 1.2 asks. */
const FULL_STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

/** Whether `text` is one instant in any server zone: the full shape, a real calendar date and a readable time. */
function isFullStamp(text: string): boolean {
  return FULL_STAMP.test(text) && isoDatePartRoundTrips(text) && Number.isFinite(Date.parse(text));
}

/**
 * The messages that a document's `references` name, for the lifecycle filter. With no `suffix` this
 * is `parseCapReferences`. With one (`referenceIdentifierSuffix`), the publisher leaves that ending
 * out when its edition names another of its own messages. So when the document's own identifier ends
 * with it, each full reference without the ending is followed by the same triple with the ending.
 *
 * The published reference stays, so a correct one still works. Only a full triple is repaired: a
 * partial one would reach the filter's bare-identifier rule, which needs less proof, and could end a
 * warning that is in force. A triple that is already in the list is not added again.
 *
 * `effective` is the time that the message takes effect. The publisher sends the warning for the next
 * period before the old one ends, and the new area can be smaller. So the added entry of an `Update`
 * works from that time only (`CapReference.from`): until then the old warning still stands, and a
 * place that only it covers must not read an all-clear. With no `effective` the entry works at once,
 * as CAP 1.2 says. With one that is not a full stamp of a real date, nothing is added, so the old
 * warning stays until it expires: `Date` would read `0` or `2026-11-31` as some other instant, and a
 * stamp with no offset in the server's zone. A `Cancel` replaces nothing, so it does not wait.
 */
function referencesWithSuffix(
  doc: CapAlertDocument,
  suffix: string | undefined,
  effective: string | undefined
): CapReference[] {
  const published = parseCapReferences(doc.references);
  if (!suffix || !doc.identifier?.endsWith(suffix)) {
    return published;
  }
  const from = doc.msgType === 'Update' ? effective : undefined;
  if (from !== undefined && !isFullStamp(from)) {
    return published;
  }
  // Not `capIdentityKey`: it gives every partial reference the same key, `undefined`.
  const keyOf = (reference: CapReference): string =>
    JSON.stringify([reference.sender, reference.identifier, reference.sent]);
  const seen = new Set(published.map(keyOf));
  const out: CapReference[] = [];
  for (const reference of published) {
    out.push(reference);
    if (!reference.sender || !reference.sent || reference.identifier.endsWith(suffix)) {
      continue;
    }
    const repaired: CapReference = { ...reference, identifier: reference.identifier + suffix };
    if (from !== undefined) {
      repaired.from = from;
    }
    const key = keyOf(repaired);
    if (!seen.has(key)) {
      seen.add(key);
      out.push(repaired);
    }
  }
  return out;
}

/**
 * CAP 1.2 lets a cancellation stand alone, with no `info` block. Such a
 * document carries nothing to render, but its `references` are what
 * `filterCapLifecycle` retires, so it must survive normalisation: a
 * lifecycle-only record with no area and no geometry. It never renders — the
 * filter drops every `Cancel` — so the empty `areaDesc`/`polygons` reach no
 * matcher. Narrow on purpose: `Cancel` **and** at least one reference. No
 * status test here; the filter owns `Actual`/`Test`/`Exercise`.
 */
function lifecycleOnlyCancel(
  doc: CapAlertDocument,
  identifier: string,
  countryCode: string,
  referenceIdentifierSuffix: string | undefined
): NationalCapWarning | undefined {
  const references = parseReferences(doc.references);
  if (doc.msgType !== 'Cancel' || references.length === 0) {
    return undefined;
  }
  return {
    identifier,
    status: doc.status,
    msgType: doc.msgType,
    references,
    referenceIdentities: referencesWithSuffix(doc, referenceIdentifierSuffix, undefined),
    sent: doc.sent,
    sender: doc.sender,
    areaDesc: [],
    polygons: [],
    countryCode
  };
}

/**
 * Whether a block has a circle, which is not matched, or a polygon that cannot be read (`''`, also of an empty
 * element). `hasInfoContent` calls such a block empty, because it says nothing that can be shown.
 */
function holdsUnreadShape(block: CapAlertInfo): boolean {
  return (block.area ?? []).some(({ polygon = [], circle }) => circle !== undefined || polygon.includes(''));
}

/** Whether two blocks differ in what a translation shares with its original: the end, the response and the drawing. */
function differsBeyondText(one: CapAlertInfo, other: CapAlertInfo): boolean {
  const sharedPart = ({ expires, responseType, area = [] }: CapAlertInfo): string =>
    JSON.stringify([expires, responseType, area.map(({ polygon, circle }) => [polygon, circle])]);
  return sharedPart(one) !== sharedPart(other);
}

/**
 * Flatten a parsed CAP document to a single-language-variant warning.
 * Returns `undefined` when there is no identifier, or no info block and it is not
 * an info-less `Cancel` (`lifecycleOnlyCancel`) — a
 * document-shape failure the caller must count as unavailable, not an
 * honest empty.
 *
 * The block is the one of the preferred language, or, when that one has no content
 * (`hasInfoContent`), the first with some (`chooseInfo`). When none has, the
 * record of a message that is no `Cancel` carries the status of `statusWithoutContent`:
 * the filter never shows it, and it still stands for its identifier. When an empty
 * block was passed over, its area is not known, so the drawn area of a feed whose
 * polygons are read is marked as incomplete and never excludes a point.
 *
 * `polygonSource: 'inline'` reads rings from every `area[].polygon[]` in the
 * *selected* info block. `polygonSource: 'linked-parameter'` sets
 * `linkedPolygonUrl` and leaves `polygons: []` for the service to fill after
 * fetching that URL. `polygonSource: 'none'` reads no geometry at all: it
 * leaves `polygons: []` and sets none of the geometry flags, because nothing
 * failed. The warning is then listed at country level.
 *
 * `omitSenderName` leaves `senderName` undefined, for a feed that names an
 * individual there. `sender` stays, because the lifecycle filter matches on it.
 *
 * `referenceIdentifierSuffix` adds entries to `referenceIdentities`, which is what the lifecycle
 * filter reads (`referencesWithSuffix`), here and in an info-less `Cancel`. `references`, the bare
 * list, stays as published.
 *
 * A further block with content in the language of the chosen one goes into `otherBlocks`. It is counted
 * and never shown (`countOtherCapBlocks`). With `polygonSource: 'inline'` a block that holds only a circle or
 * a polygon that cannot be read goes there too (`holdsUnreadShape`): it can be over the point.
 *
 * With `colourParameter` the record has the publisher's `colour`, the highest when the block gives several.
 *
 * With `countLongerTranslation` the block of another language that ends last goes there too, when it ends later than the
 * chosen one, with `onlyIfNotShown`.
 *
 * `polygonUnavailable`/`geometryTrimmed` are normally the service's call,
 * with one exception handled here: an inline document of which a `<polygon>`
 * failed to parse, whose ring count exceeded `MAX_RINGS_PER_WARNING`, or that
 * has beside a `<polygon>` an area with none or a `<circle>`, sets
 * `polygonUnavailable: true` (geometry was published but is unusable, trimmed
 * or not whole) — the trim case also sets `geometryTrimmed: true`. The last
 * case needs a document parsed with `keepUnusableAreas`.
 */
export function flattenCapAlert(
  doc: CapAlertDocument,
  feed: Pick<
    NationalCapFeed,
    'preferLanguage' | 'polygonSource' | 'maxPointsPerRing' | 'omitSenderName' | 'referenceIdentifierSuffix' | 'countLongerTranslation' | 'colourParameter'
  >,
  countryCode: string
): NationalCapWarning | undefined {
  if (!doc.identifier) {
    return undefined;
  }

  const { info, skippedEmpty } = chooseInfo(
    doc.info ?? [],
    blocks => selectPreferredInfo(blocks, feed.preferLanguage),
    hasInfoContent
  );
  if (!info) {
    return lifecycleOnlyCancel(doc, doc.identifier, countryCode, feed.referenceIdentifierSuffix);
  }
  const isPlain = doc.msgType === 'Cancel' || hasInfoContent(info);

  const areaDesc = (info.area ?? [])
    .map(area => area.areaDesc)
    .filter((desc): desc is string => typeof desc === 'string' && desc.length > 0);

  const warning: NationalCapWarning = {
    identifier: doc.identifier,
    status: isPlain ? doc.status : statusWithoutContent(doc.status),
    msgType: doc.msgType,
    references: parseReferences(doc.references),
    referenceIdentities: referencesWithSuffix(doc, feed.referenceIdentifierSuffix, info.effective),
    event: info.event,
    severity: info.severity,
    urgency: info.urgency,
    certainty: info.certainty,
    onset: info.onset,
    effective: info.effective,
    expires: info.expires,
    sent: doc.sent,
    sender: doc.sender,
    headline: info.headline,
    description: info.description,
    instruction: info.instruction,
    senderName: feed.omitSenderName === true ? undefined : info.senderName,
    areaDesc,
    responseType: info.responseType,
    web: info.web,
    polygons: [],
    language: info.language,
    countryCode
  };

  if (feed.colourParameter !== undefined) {
    const colour = highestCapColour(
      (info.parameter ?? []).filter(({ valueName }) => valueName === feed.colourParameter).map(({ value }) => value)
    );
    if (colour !== undefined) {
      warning.colour = colour;
    }
  }

  const inLanguage = otherInfoBlocks(doc.info ?? [], info);
  const otherBlocks: CapOtherBlock[] = inLanguage
    .filter(block => hasInfoContent(block) || (feed.polygonSource === 'inline' && holdsUnreadShape(block)))
    .map(({ expires, responseType }) => ({ expires, responseType }));
  if (isMarkedAsTest(doc)) {
    // Each one that is not a plain translation of the chosen text. An empty one is unclear, so it has no end.
    const furtherTexts = (doc.info ?? [])
      .filter(block => block !== info && (inLanguage.includes(block) || differsBeyondText(block, info)))
      .map(({ expires, responseType, headline, event }) => ({ expires, responseType, headline, event }));
    const unclear = !isPlain || doc.hasEmptyInfo ? [{}] : [];
    if (furtherTexts.length + unclear.length > 0) {
      warning.furtherTexts = [...furtherTexts, ...unclear];
    }
  }
  if (skippedEmpty) {
    otherBlocks.push(SKIPPED_EMPTY_BLOCK);
    // A feed that reads no geometry lists every warning at country level, so nothing is missing there.
    if (feed.polygonSource !== 'none') {
      warning.polygonUnavailable = true;
    }
  }
  if (feed.countLongerTranslation === true) {
    // An end that names no certain moment is the last one
    const endOf = ({ expires }: { expires?: string }): number => capInstantMs(expires) ?? Infinity;
    const isCounted = new Set(otherInfoBlocks(doc.info ?? [], info));
    const longest = (doc.info ?? [])
      .filter(block => !isCounted.has(block) && hasInfoContent(block))
      .reduce((last, block) => (endOf(block) > endOf(last) ? block : last), info);
    if (longest !== info) {
      otherBlocks.push({ expires: longest.expires, responseType: longest.responseType, onlyIfNotShown: true });
    }
  }
  if (otherBlocks.length > 0) {
    warning.otherBlocks = otherBlocks;
  }

  if (feed.polygonSource === 'linked-parameter') {
    warning.linkedPolygonUrl = linkedPolygonUrl(info);
    return warning;
  }

  // Without this branch the feed would fall through to the inline path and its rings would be read.
  if (feed.polygonSource === 'none') {
    return warning;
  }

  const polygonTexts = (info.area ?? []).flatMap(area => area.polygon ?? []);
  const { rings, trimmed, failed } = buildRings(polygonTexts, feed.maxPointsPerRing);

  // Four cases, all of which mean "do not exclude on this geometry":
  // nothing parsed, the cap discarded the set, *some* rings parsed and
  // some did not, or a part of the area has no polygon or is a circle, which
  // is not matched. The last two are the dangerous ones — the survivors look
  // like a complete area, so a point inside a lost part would read as
  // "elsewhere" and the warning would vanish from the output entirely.
  // A ring that encloses no area is no such case: 11 of 104 recorded Indonesian
  // documents have one beside good rings, and would be listed for the whole country.
  const partMissing = (info.area ?? []).some(({ polygon = [], circle }) => polygon.length === 0 || circle !== undefined);
  if (polygonTexts.length > 0 && (rings.length === 0 || failed > 0 || partMissing)) {
    warning.polygonUnavailable = true;
    if (trimmed) {
      warning.geometryTrimmed = true;
    }
    if (failed > 0) {
      warning.ringsDropped = failed;
    }
  }
  warning.polygons = rings;

  return warning;
}

/**
 * Read-time filter pipeline, in this exact order:
 *  1-5. the shared CAP lifecycle core, `judgeCapLifecycle`
 *     (`src/utils/capActiveFilter.ts`): an `Actual` `Cancel` retires the
 *     message each reference names, expired or not; then drop the statuses
 *     `Test`, `Exercise`, `System` and `Draft`, put an unreadable status in the
 *     `unread` list (`judgeActiveCapWarnings`), drop `msgType === 'Cancel'`, drop expired `expires`
 *     (missing, or no certain moment → keep), build the superseded set from every
 *     *surviving* `msgType === 'Update'` — including `AllClear` ones, but not
 *     one whose own `expires` names no certain moment, and not for a message that
 *     expires at or before the `Update` begins — and drop superseded and cancelled;
 *  6. **last**, drop `responseType` containing `'AllClear'`.
 *
 * Supersession and step 6 must run in this order: dropping AllClear before building the
 * superseded set (step 4) would leave a PAGASA-cancelled-but-still-unexpired
 * advisory live — PAGASA's "Final" advisory is itself `msgType: 'Update'` +
 * `responseType: ['AllClear']`, and *it* is the message that retires the
 * prior advisory via `references`. On SACHET, supersession is a no-op:
 * SACHET republishes a warning under a new numeric identifier with
 * `references` pointing at the prior version, but that prior version was
 * never independently indexed, so steps 4-5 never have anything to match —
 * only expiry, an explicit AllClear (step 6) or a `Cancel` retires a SACHET
 * warning. SACHET publishes its `Cancel` in the cancelled alert's own index
 * slot, so the `Cancel` drop alone already removes it there.
 *
 * A publisher can give one `sender`, `identifier`, `sent` triple to different
 * warnings. A `Cancel` or an `Update` that names such a triple does not say
 * which one it means, so it retires none of them (`capTextSignature`). At worst
 * a warning that was ended shows until it expires.
 */
export function filterActiveCapWarnings(warnings: NationalCapWarning[], now: Date): NationalCapWarning[] {
  return judgeActiveCapWarnings(warnings, now).active;
}

/**
 * The two lists of the pipeline above, both without `AllClear`. `active` is what
 * `filterActiveCapWarnings` returns. `unread` holds the warnings that would be in it if their
 * unreadable status were `Actual` (`judgeCapLifecycle`). They are not shown, because the word can be a
 * damaged `Test`. A caller counts them as not loaded and gives no all-clear.
 *
 * An `AllClear` in neither list may still have to be counted: see `countFirstAllClears`.
 */
export function judgeActiveCapWarnings(
  warnings: NationalCapWarning[],
  now: Date
): CapLifecycleView<NationalCapWarning> {
  const { active, unread } = judgeCapLifecycle(warnings, now, capTextSignature);
  const isWarning = (warning: NationalCapWarning): boolean => !isAllClear(warning);
  return { active: active.filter(isWarning), unread: unread.filter(isWarning) };
}

/** Whether a message is marked `Test`, `Exercise`, `System` or `Draft`. */
function isMarkedAsTest({ status }: Pick<NationalCapWarning, 'status'>): boolean {
  return readCapStatus(status) === 'not-actual';
}

/** Whether `one` is certainly before `other`: both name a certain moment. */
function isBefore(one: string | undefined, other: string | undefined): boolean {
  return (capInstantMs(one) ?? Infinity) < (capInstantMs(other) ?? -Infinity);
}

/**
 * The end of a text of a test. One that is not after the time of issue says nothing for 24 hours, on every feed
 * (`countImpossibleExpiries` has the rule for real warnings): it is then `''`, an end that names no certain moment.
 */
function endOfTestText(expires: string | undefined, { issued, sent }: NationalCapWarning, now: Date): string | undefined {
  const sentMs = new Date(issued ?? sent ?? '').getTime();
  const isImpossible = new Date(expires ?? '').getTime() <= sentMs && now.getTime() < sentMs + IMPOSSIBLE_EXPIRY_NOTICE_MS;
  return isImpossible ? '' : expires;
}

/** The texts of a test that are not certainly over: by their end, or as an all-clear that names a message before it. */
function standingTexts(test: NationalCapWarning, now: Date): NonNullable<NationalCapWarning['furtherTexts']> {
  const namesEarlier = (test.referenceIdentities ?? []).some(({ sender, sent }) => sender !== undefined && isBefore(sent, test.sent));
  return [test, ...(test.furtherTexts ?? [])].filter(({ expires, responseType }) =>
    (capInstantMs(endOfTestText(expires, test, now)) ?? Infinity) > now.getTime() &&
    !(namesEarlier && responseType?.includes('AllClear')));
}

/** What two messages must share to be one, or undefined when a part of it is not known for certain. */
function wholeContentOf(warning: NationalCapWarning): string | undefined {
  const isWhole =
    !warning.polygonUnavailable && !warning.geometryTrimmed && !warning.ringsDropped && !warning.isReread &&
    !warning.largeOutline && warning.linkedPolygonUrl === undefined && warning.otherBlocks === undefined &&
    warning.furtherTexts === undefined;
  return isWhole
    ? JSON.stringify([capTextSignature(warning), warning.responseType, warning.areaDesc, warning.polygons, warning.colour])
    : undefined;
}

/**
 * The messages marked `Test`, `Exercise`, `System` or `Draft` that would be in force at `now` if they were real.
 * Some services have sent real warnings so (Panama, September 2026), so a caller names them and gives no all-clear.
 * They stay out of both lists above and out of every count of warnings. Whatever is not known for certain about one
 * leaves it here. It is left out only when:
 *  - all its texts are over (`standingTexts`). While a further text stands, the area of the message is not known, so
 *    the drawing of the first one must not leave it out of an answer;
 *  - it is a `Cancel`, or a message that was certainly sent later ends it: an `Actual` one, or another test (Costa Rica
 *    ends its tests so). A test that is an `Update` and has a further or an unclear text ends none. To a real warning
 *    a test does nothing (`judgeActiveCapWarnings`);
 *  - a real warning in force repeats it, so the answer has that warning. Text, colour, named area and drawing must be equal, and
 *    known in full on both sides (`wholeContentOf`).
 */
export function testMessagesInForce(warnings: NationalCapWarning[], now: Date): NationalCapWarning[] {
  if (!warnings.some(isMarkedAsTest)) {
    return [];
  }
  const listed = new Set(filterActiveCapWarnings(warnings, now).map(wholeContentOf).filter(content => content !== undefined));
  const asReal = warnings.map(warning => {
    if (!isMarkedAsTest(warning)) {
      return warning;
    }
    const [{ expires, responseType } = warning] = standingTexts(warning, now);
    const isClear = warning.furtherTexts === undefined || warning.msgType === 'Cancel';
    // A message with an unreadable status ends nothing.
    return { ...warning, status: isClear ? 'Actual' : '', expires: endOfTestText(expires, warning, now), responseType };
  });
  return warnings.flatMap((test, index) => {
    const [text, ...more] = isMarkedAsTest(test) ? standingTexts(test, now) : [];
    if (text === undefined || listed.has(wholeContentOf(test) ?? '')) {
      return [];
    }
    const canEnd = ({ referenceIdentities = [], sent }: NationalCapWarning): boolean =>
      referenceIdentities.some(({ identifier }) => identifier === test.identifier) && isBefore(test.sent, sent);
    const pool = asReal.flatMap((other, at) =>
      at === index || canEnd(other) ? [other] : other.identifier === test.identifier ? [{ ...other, status: '' }] : []);
    const { active, unread } = judgeCapLifecycle(pool, now, capTextSignature);
    if (![...active, ...unread].includes(asReal[index])) {
      return [];
    }
    return text === test && more.length === 0
      ? [test]
      : [{ ...test, headline: text.headline, event: text.event, polygonUnavailable: true }];
  });
}

function isAllClear(warning: NationalCapWarning): boolean {
  return (warning.responseType ?? []).includes('AllClear');
}

/**
 * How many messages marked `AllClear` would be in force at `now` and name no earlier message. A
 * reference to nothing, to the message itself, or without a sender names none (`namesEarlierMessage`). Such a
 * message ends nothing, and some publishers put the word on a new warning, so the caller counts it as
 * not loaded and gives no all-clear. It is not shown, because it can also be a true end (Solomon Islands).
 *
 * One that names an earlier message is a true end in the feeds that ship, and never counts. Its
 * validity runs on for hours after `sent`, so MeteoAlarm's test of the times (`isMeteoAlarmNonWarning`)
 * would be wrong here (G371).
 *
 * Both lists of `judgeCapLifecycle` are read, so an unreadable status counts here once and an ended,
 * cancelled, replaced or `Test` message does not count. A message whose empty preferred text was
 * passed over is left to `countOtherCapBlocks`, which already counts it, and so are its further texts. Computed on each read (G6).
 */
export function countFirstAllClears(warnings: NationalCapWarning[], now: Date): number {
  const { active, unread } = judgeCapLifecycle(warnings, now, capTextSignature);
  return [...active, ...unread].filter(
    warning =>
      isAllClear(warning) &&
      !namesEarlierMessage(warning) &&
      !(warning.otherBlocks ?? []).some(block => block.onlyIfNotShown === true)
  ).length;
}

/**
 * How many second texts in the chosen language are in force at `now` and not shown
 * (`countOtherBlocks`, `src/utils/capActiveFilter.ts`). Computed on each read (G6).
 *
 * One marked `AllClear` counts too, unless its message names an earlier one: the rule of
 * `countFirstAllClears`, which reads only the chosen text and says nothing once that has expired. So the
 * judge here does not take the `AllClear` messages out, as `judgeActiveCapWarnings` does.
 */
export function countOtherCapBlocks(warnings: NationalCapWarning[], now: Date): number {
  return countOtherBlocks(
    warnings,
    now,
    list => judgeCapLifecycle(list, now, capTextSignature),
    isAllClear,
    warning => isAllClear(warning) && namesEarlierMessage(warning)
  );
}

/** How long after its `sent` a warning with an impossible expiry is counted (`countImpossibleExpiries`): 24 hours. */
export const IMPOSSIBLE_EXPIRY_NOTICE_MS = 86_400_000;

/**
 * How many warnings the expiry rule alone hides at `now` although their expiry is impossible:
 * `expires` at or before `sent`. Such a message is usually a new warning sent with the dates of an
 * earlier one, so the place may be under a warning that `filterActiveCapWarnings` has dropped, and
 * the caller must not read the empty list as an all-clear.
 *
 * A record is a candidate when `sent` and `expires` can both be read, `expires <= sent`,
 * `expires <= now` (a future `expires` is still in force and already listed) and `now` is less than
 * `IMPOSSIBLE_EXPIRY_NOTICE_MS` after `sent`. Past that limit it is an ordinary expired warning.
 *
 * Both times are read by `Date`, more loosely than the lifecycle filter reads `expires`
 * (`capInstantMs`), so a record with an uncertain `expires` can pass this test and still be in one of
 * the two lists. The list as published is therefore judged first, and only a record in neither list is
 * a candidate. One in `active` is shown, and its uncertain end has a count of its own
 * (`hasUncertainExpiry`). One in `unread` is already counted for its status. Nothing is counted twice.
 *
 * A candidate counts when it would be in force without its expiry: that one record is replaced by a
 * copy with no `expires`, and `judgeActiveCapWarnings` judges the whole list. So a `Test`, a
 * `Cancel`, an all-clear, and a message that a `Cancel` or a surviving `Update` retires never count,
 * by the same rules that decide what is shown. A copy with an unreadable status lands in `unread`, and
 * counts too: a warning with both faults must not vanish. Candidates are tested one at a time, with every other
 * record as published, so an `Update` that has itself expired still retires nothing.
 *
 * The answer depends on the clock, so a caller computes it on each read and never caches it (G6).
 * Pure: no input record is changed.
 */
export function countImpossibleExpiries(warnings: NationalCapWarning[], now: Date): number {
  const nowMs = now.getTime();
  const published = judgeActiveCapWarnings(warnings, now);
  const placed = new Set([...published.active, ...published.unread]);
  let count = 0;
  warnings.forEach((warning, index) => {
    if (!warning.sent || !warning.expires || placed.has(warning)) {
      return;
    }
    // An unparseable time is NaN and fails every test.
    const sentMs = new Date(warning.sent).getTime();
    const expiresMs = new Date(warning.expires).getTime();
    const isCandidate =
      expiresMs <= sentMs && expiresMs <= nowMs && nowMs < sentMs + IMPOSSIBLE_EXPIRY_NOTICE_MS;
    if (!isCandidate) {
      return;
    }
    const withoutExpiry: NationalCapWarning = { ...warning, expires: undefined };
    const list = warnings.map((other, position) => (position === index ? withoutExpiry : other));
    const { active, unread } = judgeActiveCapWarnings(list, now);
    if (active.includes(withoutExpiry) || unread.includes(withoutExpiry)) {
      count += 1;
    }
  });
  return count;
}
