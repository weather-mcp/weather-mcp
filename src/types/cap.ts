import type { CapOtherBlock, CapReference, CapWarningColour } from '../utils/capActiveFilter.js';
import type { LargeOutline } from '../utils/largeOutline.js';

/**
 * Types for CAP 1.2 alert feeds shared by the NDMA SACHET (India),
 * PAGASA (Philippines), BMKG (Indonesia), and SMN-CONAGUA (Mexico) national
 * alert services.
 *
 * CAP (Common Alerting Protocol) is an international XML standard for
 * emergency alerts. These types model the XML structure as parsed by
 * fast-xml-parser into a JavaScript object.
 *
 * Fields are optional wherever presence is not guaranteed by observation —
 * national implementations vary in the fields they populate.
 */

/** One entry from a CAP index (RSS/Atom feed). */
export interface CapIndexEntry {
  /**
   * The index entry's own id — RSS `<guid>`, Atom `<id>`. This is the *index*
   * identifier and is **not** necessarily the CAP document's `identifier`:
   * SACHET's guid is the alert thread id (the document is `IN-<guid>_<n>`) and
   * PAGASA's is `urn:uuid:<uuid>` to the document's bare uuid. Never assert
   * equality between the two.
   */
  identifier?: string;
  /** URL of the CAP document this entry points at (RSS `<link>`, Atom `cap+xml` link). */
  documentUrl?: string;
  /** Timestamp of when this feed entry was published. */
  published?: string;
  /** Author or publisher name. */
  author?: string;
}

/** A validated (normalized) CAP index entry with required fields guaranteed. */
export interface NormalizedCapIndexEntry {
  /** The index entry's own id (see `CapIndexEntry.identifier`) — guaranteed non-empty. */
  identifier: string;
  /** CAP document URL — guaranteed non-empty, and allowlist-checked before any fetch. */
  documentUrl: string;
  /** Timestamp of when this feed entry was published. */
  published?: string;
  /** Author or publisher name. */
  author?: string;
}

/** One geographic area affected by an alert (CAP `<area>` block). */
export interface CapAlertArea {
  /** Human-readable area description. */
  areaDesc?: string;
  /** Array of polygon strings (WKT or lat,lon space-separated coordinate pairs). */
  polygon?: string[];
  /** Geocodes (EMMA_ID, WARNCELLID, etc.). */
  geocode?: unknown;
  /** Whatever the `circle` elements gave. Set only for a reader that keeps unusable areas; no reader matches it. */
  circle?: unknown;
}

/** One key-value pair in a CAP alert's parameters (CAP `<parameter>` block). */
export interface CapAlertParameter {
  /** Parameter name (e.g. "Fosberg Index", "Wind Speed Gust"). */
  valueName?: string;
  /** Parameter value. */
  value?: string;
}

/**
 * One language variant of an alert's content (CAP `<info>` block).
 * National feeds duplicate this per language; consumers select the preferred
 * language variant and fall back to the first.
 */
export interface CapAlertInfo {
  /** Language code (e.g., "en", "tl", "id"). */
  language?: string;
  /** Alert event type (e.g., "Flood Warning", "Typhoon Warning"). */
  event?: string;
  /** Recommended response action types (e.g., "Execute", "Shelter", "Evacuate"). */
  responseType?: string[];
  /** Urgency (Expected/Future/Past/Immediate). */
  urgency?: string;
  /** Severity (Extreme/Severe/Moderate/Minor). */
  severity?: string;
  /** Certainty of the alert (Observed/Likely/Possible/Unknown). */
  certainty?: string;
  /** Time alert becomes effective. */
  effective?: string;
  /** Time alert is expected to begin (may differ from effective). */
  onset?: string;
  /** Time alert expires. */
  expires?: string;
  /** Name/title of the issuing sender/agency. */
  senderName?: string;
  /** Short alert headline. */
  headline?: string;
  /** Longer description of the alert. */
  description?: string;
  /** Recommended action or instruction. */
  instruction?: string;
  /** URL with more information. */
  web?: string;
  /** Array of key-value parameters. */
  parameter?: CapAlertParameter[];
  /** Array of affected geographic areas. */
  area?: CapAlertArea[];
}

/** The parsed CAP alert document (namespace-stripped). */
export interface CapAlertDocument {
  /** Unique identifier for this alert (URI). */
  identifier?: string;
  /** Identifier of the issuer. */
  sender?: string;
  /** Timestamp when this alert was sent. */
  sent?: string;
  /** Status of the alert (Actual/Exercise/System/Test). */
  status?: string;
  /** Message type (Alert/Update/Cancel/Ack). */
  msgType?: string;
  /** Scope (Public/Restricted/Private). */
  scope?: string;
  /** Space-separated references (for msgType: "Update" or "Cancel"). */
  references?: string;
  /** Array of info blocks (one per language). */
  info?: CapAlertInfo[];
  /** An `<info/>` with nothing in it was left out of `info`. */
  hasEmptyInfo?: true;
}

/**
 * A warning normalized to a single language variant and flat shape —
 * the internal currency of the CAP service and the alerts renderer.
 * Shares most fields with MeteoAlarmWarning (its `colour` is another one: the level of the list) and
 * adds CAP-specific fields (`responseType`, `web`, `polygons`).
 */
export interface NationalCapWarning {
  /** Unique identifier for this alert (required). */
  identifier: string;
  /** Status (Actual/Exercise/System/Test). */
  status?: string;
  /** Message type (Alert/Update/Cancel/Ack). */
  msgType?: string;
  /** Alert identifiers referenced by this one (Updates/Cancellations). */
  references: string[];
  /** The parsed `references` (sender, identifier, sent per entry); the lifecycle filter reads these when present. */
  referenceIdentities?: CapReference[];
  /** Event type (e.g., "Flood Warning"). */
  event?: string;
  /** Severity (Extreme/Severe/Moderate/Minor). */
  severity?: string;
  /** The publisher's own colour of the warning (`NationalCapFeed.colourParameter`). Its circle, the counts and the lines of the
   * gravest at `summary` read it, and the test whether a real warning repeats one that is marked as a test. */
  colour?: CapWarningColour;
  /** Urgency (Immediate/Expected/Future/Past). */
  urgency?: string;
  /** Certainty (Observed/Likely/Possible/Unknown). */
  certainty?: string;
  /** Time alert is expected to begin. */
  onset?: string;
  /** Time alert becomes effective. */
  effective?: string;
  /** Time alert expires. */
  expires?: string;
  /**
   * Timestamp when alert was sent, always as published. The references of other messages name this
   * one by that text, so a corrected time goes in `issued` and never here.
   */
  sent?: string;
  /**
   * The send time to show, for a warning whose times were corrected (`correctMislabelledUtc`, or
   * `correctMislabelledSent` for this one alone, `src/utils/capMislabelledUtc.ts`). The key is present only on a corrected warning, so it also
   * marks one. It is for display and is never used for identity.
   */
  issued?: string;
  /**
   * The CAP `sender`. With `identifier` and `sent` it is the message's CAP
   * identity, the triple `collapseEqualCapCopies` groups on. A publisher can
   * give one triple to different warnings, so equal triples alone do not make
   * two records one warning (`capMessageSignature`).
   */
  sender?: string;
  /** Short headline. */
  headline?: string;
  /** Full description. */
  description?: string;
  /** Recommended action/instruction. */
  instruction?: string;
  /** Issuing agency or authority. */
  senderName?: string;
  /** Affected area descriptions (one per CAP area block). */
  areaDesc: string[];
  /** Recommended response actions. */
  responseType?: string[];
  /**
   * What the lifecycle needs of each further `info` block in the chosen language that differs from the
   * chosen one. No reader is shown such a block, so one in force counts as not loaded
   * (`countOtherBlocks`, `src/utils/capActiveFilter.ts`). An empty block that was passed over is here too
   * (`onlyIfNotShown`). Present only when there is one.
   */
  otherBlocks?: CapOtherBlock[];
  /**
   * Only on a message marked as a test: each text (`info`) besides the chosen one that is not its plain translation, and an
   * empty entry for what cannot be read. `testMessagesInForce` alone reads it, so no count of real warnings changes.
   */
  furtherTexts?: Array<Pick<NationalCapWarning, 'expires' | 'responseType' | 'headline' | 'event'>>;
  /** URL with additional information. */
  web?: string;
  /** Polygons as rings of [lat, lon] coordinate pairs. */
  polygons: Array<Array<[number, number]>>;
  /** True if polygon geometry was expected but could not be fetched/parsed, or if a part of the outline cannot be read. */
  polygonUnavailable?: boolean;
  /**
   * A drawing that was over the usual size limit (`maxLargeOutlineBytes`). It can only show that the warning
   * covers a point, never that it does not, so `polygonUnavailable` stays set beside it and `polygons` empty.
   */
  largeOutline?: LargeOutline;
  /** URL to the linked polygon (SACHET "Polygon URL" parameter). */
  linkedPolygonUrl?: string;
  /** True if the polygon set was trimmed due to size limits. */
  geometryTrimmed?: boolean;
  /**
   * Count of `<polygon>` elements that were published but could not be
   * parsed. In a linked file (`parsePolygonDocument`) any other shape in the
   * file (a `<circle>`, a polygon deeper in it) adds one. Any value above zero
   * means the ring set is **incomplete**, so it may be used to include a point but never to exclude one — see
   * `polygonUnavailable`, which is always set alongside it.
   */
  ringsDropped?: number;
  /**
   * The linked file holds a polygon that markup splits, or a shape that is not directly under its root, so the
   * place of the warning in the answer can be another one than a plain reading gives. The render always prints
   * it, and it takes no place from another warning. It stays set when the file is repaired, and then the warning is
   * still never left out by its drawing.
   */
  isReread?: true;
  /** Language code of this variant. */
  language?: string;
  /** ISO 3166-1 alpha-2 country code of the issuing authority. */
  countryCode: string;
  /**
   * The name of the language edition this warning was read from (e.g. "Haitian Creole"), in the
   * server's own words. A document that states another language takes that edition's name, or its own
   * tag as published when the feed has no such edition, so it is upstream text at the render.
   * `NationalCapService` sets it on the returned copy. Absent for a feed without `languageFeeds`.
   */
  editionLanguage?: string;
  /**
   * The name of the language edition whose feed this warning was read from. `editionLanguage` can differ: a
   * document in that feed can state another language. Set and absent with it. Not for a reader.
   */
  sourceEdition?: string;
}

/** Configuration for one national CAP alert feed. */
export interface NationalCapFeed {
  /** Display name (e.g., "India NDMA Alerts"). */
  name: string;
  /** URL to the feed index (RSS/Atom). */
  indexUrl: string;
  /** Feed format ('rss' | 'atom'). */
  indexKind: 'rss' | 'atom';
  /**
   * Polygon source ('inline' = within CAP doc, 'linked-parameter' = via Parameter URL, 'none' = not
   * read). `'none'` is for a publisher whose drawn areas leave out places that its warnings name, so
   * they cannot include or exclude a point. Every warning of that feed is listed at country level.
   * That is a decision and not a load failure, so `polygonUnavailable` stays unset.
   */
  polygonSource: 'inline' | 'linked-parameter' | 'none';
  /** Preferred language code (e.g., "en", "tl", "id") for flattening. */
  preferLanguage: string;
  /** Attribution string for licensing/credit. */
  attribution: string;
  /** Publisher name. */
  publisher: string;
  /**
   * Exact hostnames this feed may be fetched from. Required — a feed cannot be
   * added without an allowlist. Applied to **every** feed-supplied URL: index
   * links, CAP document URLs, and SACHET `Polygon URL` parameters alike.
   */
  allowedHosts: string[];
  /** Allowed URL path prefixes, checked alongside `allowedHosts` on every feed-supplied URL. */
  allowedPathPrefixes: string[];
  /**
   * The path prefixes for one host of `allowedHosts`, in place of `allowedPathPrefixes`. Set it for a
   * second host that serves only one folder of the feed, so that the feed's other paths stay refused there.
   */
  hostPathPrefixes?: Readonly<Record<string, readonly string[]>>;
  /**
   * The publisher's other language editions, in display order. Each has its own index and folder; all
   * other settings are the feed's own. Set it where a warning can be in force in one language only,
   * so that reading one edition could give a false all-clear. Absent for a publisher read in one
   * language, and then the result has no `unreadLanguages` and no record has `editionLanguage`.
   */
  languageFeeds?: readonly {
    /** Language code of the edition; its `preferLanguage`. */
    language: string;
    /** Name of the language, as shown to the user. */
    languageName: string;
    indexUrl: string;
    allowedPathPrefixes: string[];
  }[];
  /** The name of the main feed's language; set with `languageFeeds`, and absent for a feed without it. */
  languageName?: string;
  /**
   * Show a warning and its translations as one entry (`groupCapTranslations`). Set it only after a
   * replay of this publisher's own history showed that equal `onset`, `expires` and `severity` always
   * mean the same warning. Without it every message is an entry of its own, so a new publisher is never
   * matched by accident. It has no effect without `languageFeeds`.
   */
  matchTranslations?: boolean;
  /**
   * Optional rate limit (requests per minute) for the feed. With `languageFeeds` it applies to each
   * edition on its own, so the publisher can get that many requests for every edition.
   */
  requestsPerMinute?: number;
  /**
   * Drop index entries whose stamp is provably older than this many days, before
   * the item cap (`maxIndexItems`). A missing or unreadable stamp is kept.
   */
  indexMaxAgeDays?: number;
  /**
   * Maximum number of entries read from one index. Default: `MAX_INDEX_ITEMS`. Set it where the
   * publisher lists more warnings than that on a busy day, because an entry past the limit is never
   * read. A value that is not a positive safe integer means the default (`indexItemLimit`,
   * `src/services/nationalCap.ts`). The HTML index reader has a limit of its own and does not read
   * this one, so a feed with `htmlIndexFallback` must not set it.
   */
  maxIndexItems?: number;
  /**
   * Minutes to leave the feed's documents alone after it refused one with HTTP 429. Set it where a
   * request during a refusal keeps the refusal alive. The refused document is then not asked for
   * again, and until this many minutes after the last refusal no document is requested, in this
   * refresh or a later one. The pause is kept in memory for each feed (and each language edition). A
   * document in the cache still loads, and the index is still read: an index 429 starts no pause and
   * keeps its retries. An entry left out this way counts as `unreachable`, in `unavailableCount` and
   * in `limitedCount`. A linked polygon obeys the same rule and its warning ends as
   * `polygonUnavailable`; it is not in `limitedCount`. No shipped feed has both. Default: no pause,
   * so a 429 is retried once and the other documents go on. A value that is not a positive finite
   * number means the default.
   */
  documentRefusalPauseMinutes?: number;
  /**
   * Read one document of each series in turn (`seriesReadingOrder`), not in the order of the index. A
   * series is the entries whose document links differ only in their numbers. Set it where the
   * publisher's request limit can cut a long list, so that no kind of warning is left out as a whole.
   * Only the reading order changes: the shown order and every count follow the index. Default: off, so
   * the documents are read in index order.
   */
  interleaveSeries?: boolean;
  /**
   * Maximum coordinate pairs kept for one polygon ring. Default: `MAX_POINTS_PER_RING`. Set it to a
   * multiple of the largest ring measured in the feed.
   */
  maxPointsPerRing?: number;
  /**
   * Maximum byte size of the index, a CAP document and a linked polygon document. The limit applies at
   * the transport and again after the body is read. Default: `MAX_DOCUMENT_BYTES`. Set it to a multiple
   * of the largest body measured in the feed.
   */
  maxDocumentBytes?: number;
  /**
   * Maximum byte size of a linked polygon document that was over the usual limit and is asked for once more,
   * after all others and for a bounded time. Its drawing only places a warning over a point and never takes
   * one out of an answer (`src/utils/largeOutline.ts`). Default: none, so such a drawing is not read.
   */
  maxLargeOutlineBytes?: number;
  /**
   * Concurrent document and linked-polygon fetches per refresh. Default: 6. Set lower beside a
   * raised `maxDocumentBytes`, so raw text in flight stays bounded.
   */
  documentFetchConcurrency?: number;
  /**
   * Opt-in strict index shape, independent of `indexMaxAgeDays`. When `true`, an envelope-level
   * `error` element throws; an index with no `entry`/`item` element must carry the full quiet
   * envelope (Atom feed `id`, `updated` and `title`; RSS channel `title` and an `https:` `link` on
   * `allowedHosts` or `quietIndexLinkHosts`) or throw; and a present member that is not an element
   * (`<entry/>`, `<item/>`, text) is counted unavailable rather than dropped, outside the item cap, so
   * it never takes the place of a warning. An envelope member outside the RSS 2.0 / Atom 1.0 element
   * names that has a child element (a renamed item tag) is counted unavailable as well; that count
   * applies to a windowed feed (`indexMaxAgeDays`) too.
   * Default: off, so an existing feed parses exactly as before.
   */
  strictIndexShape?: boolean;
  /**
   * Extra hosts a strict RSS index's channel `link` may name for a member-less index to read as
   * quiet, beside `allowedHosts`. Only the quiet-envelope check reads it: it authorises no fetch,
   * so a publisher's home-page host never joins the document allowlist. Ignored unless
   * `strictIndexShape` is `true`.
   */
  quietIndexLinkHosts?: string[];
  /**
   * Read an HTML index body too. When set to `'sachet'` and the index body is HTML
   * (`isHtmlIndexBody`), the index is read by `parseSachetHtmlIndex` with the feed's `indexUrl`,
   * `maxDocumentBytes` and allowlist; an unreadable or off-allowlist entry link is counted
   * unavailable. Otherwise the body is read by `parseCapIndex` exactly as without this field. No
   * age window (`indexMaxAgeDays`), strict rule (`strictIndexShape`) or quiet host
   * (`quietIndexLinkHosts`) applies to the HTML branch, so a feed that sets this sets none of them.
   */
  htmlIndexFallback?: 'sachet';
  /**
   * When `true`, a feed-supplied `http:` URL whose host is exactly on `allowedHosts` is fetched as
   * `https:` with nothing else changed, and `isAllowedFeedUrl` then runs on the result unchanged
   * (userinfo, port, host and path rules apply). An `http:` URL on any other host is not
   * rewritten, so it is refused. No redirect is followed. The quiet-envelope check does not read
   * it. Default: off, so every other feed refuses `http:` exactly as before.
   */
  upgradeHttpLinks?: boolean;
  /**
   * Per-feed link host alias. A feed-supplied `http:` or `https:` URL whose host is exactly a key
   * (written as the whole authority: no userinfo, no port, no trailing dot) is fetched from the
   * value host over `https:`, with path, query and fragment unchanged. `isAllowedFeedUrl` then runs
   * on the result unchanged and stays the only gate, so a value must be on `allowedHosts`. A key
   * host is never fetched and is never on `allowedHosts`. The quiet-envelope check does not read
   * it. Independent of `upgradeHttpLinks`. Default: off, so every other feed is unchanged.
   */
  linkHostAliases?: Readonly<Record<string, string>>;
  /**
   * When `true`, `senderName` is left out of every warning of this feed. Set it where the publisher
   * puts an individual's name or a user account there and not an office, because the render prints the field. `sender`
   * is kept, because cancellations and updates match on it; it is never rendered or logged.
   * Default: off.
   */
  omitSenderName?: boolean;
  /**
   * When `true`, the channel `link` of a strict RSS index must also sit under `allowedPathPrefixes`
   * for the index to read as quiet. Set it where many publishers share one host, so that the host
   * alone does not show whose index this is. Ignored unless `strictIndexShape` is `true`.
   * Default: off, so only the link's host is checked.
   */
  checkQuietLinkPath?: boolean;
  /**
   * When `true`, a warning of this feed whose `expires` is at or before its own `sent` counts as
   * unavailable for 24 hours after `sent` (`countImpossibleExpiries`, `src/utils/capParse.ts`). Set
   * it where the publisher has sent new warnings with a wrong date, often copied from an earlier one:
   * the expiry rule drops such a warning, so without the count the answer could be an all-clear. The
   * warning itself is not shown, because its other dates can be wrong too. Do not set it for a feed
   * that only sends an ended period again: nothing new is hidden there. A warning whose `expires` names
   * no certain moment is shown, and counts in `NationalCapResult.uncertainEndCount` for as long as it is
   * listed. Default: off, so a warning of the first kind is only expired, and one of the second is only listed.
   */
  discloseImpossibleExpiry?: boolean;
  /**
   * Why an empty list from this feed is not an all-clear: one finished sentence, printed as it is. Set
   * it where the publisher's silence, its expiry times or the list itself (one that is too short to hold every
   * warning in force) cannot show that nothing is in force. No
   * answer of the feed then has a ✅: an empty one that was fully read gives the sentence as its reason,
   * and every other one, a list of warnings included, says under its header that it is not a complete
   * list. Default: off, and the answers are the usual ones.
   */
  withholdAllClear?: string;
  /**
   * When `true`, an answer with no warning says only that this feed holds none: never that there is none for
   * the point, or none nationwide. Set it beside `withholdAllClear` where the answer can stand next to a
   * second source, whose alert the usual sentences would deny, or where warnings in force are known to be missing. Default: off, and the sentences are the usual ones.
   */
  scopeEmptyAnswerToFeed?: boolean;
  /**
   * When `true`, a message whose block in another language ends later than the one that is shown counts as not loaded
   * once the shown one has ended: one warning with two ends has no certain end. Default: off, and the end of the shown
   * block is the end of the warning.
   */
  countLongerTranslation?: boolean;
  /**
   * When `true`, an answer that cannot show every warning names the areas of the rest: those beyond the
   * display limit at `standard` and `full`, and all of them at `summary`, which prints counts only. Set it
   * for a country-level feed that often has more warnings in force than the limit and whose texts differ
   * mostly in the place. Default: off, so the rest is only counted.
   */
  nameAreasNotShown?: boolean;
  /**
   * The name of the CAP parameter that holds the publisher's own colour (`'ColourCode'`). Set it where the colour is
   * higher than the one that stands for the severity here, so that the circle would contradict the headline. Exactly
   * `Red`, `Orange` or `Yellow` counts. The circle takes it only when it is the stronger one. At `summary` orange and red
   * are counted below the severities and have a line with headline and times. The severity, the order and the counts stay. Default: off, and the circle follows the severity.
   */
  colourParameter?: string;
  /**
   * The offset label that the publisher puts on UTC times (`'-03:00'`). Set it where the publisher's
   * clock times are UTC but carry a local label, so every time reads some hours off. The field alone
   * corrects nothing: each document must still prove the fault (`correctMislabelledUtc`,
   * `src/utils/capMislabelledUtc.ts`), and one that does not keeps its published times. Do not set
   * it beside `discloseImpossibleExpiry`: that rule compares `expires` with `sent`, and on a
   * corrected warning `sent` is still as published, so a good warning would count as unavailable.
   * Default: off, so the times are read as published.
   */
  utcStampedAs?: string;
  /**
   * The offset label that the publisher puts on a `sent` in UTC, where its other times are right. The field
   * alone corrects nothing: the read of each document must prove the fault (`correctMislabelledSent`), and
   * then only the printed issue time changes. Not beside `utcStampedAs`. Do not set it beside
   * `discloseImpossibleExpiry`: that rule compares `expires` with `sent`, so a warning that is valid for less
   * than the offset would count as unavailable. Default: off.
   */
  sentUtcStampedAs?: string;
  /**
   * When `true`, each byte of the feed's index and documents that is not valid UTF-8 is read as Latin-1
   * (`decodeUtf8WithLatin1Bytes`, `src/utils/latin1Repair.ts`). Set it where the publisher's files say
   * UTF-8 and some of them hold Latin-1 bytes, which a plain decode prints as U+FFFD. Correct UTF-8 in the
   * same feed, or in the same file, is read as before. It changes only how the bytes are read, not the
   * number of requests, the size limits or any time.
   * Default: off, so the transport decodes the body as UTF-8.
   */
  repairLatin1Bytes?: boolean;
  /**
   * The ending that this edition's own identifiers carry and its `references` leave out (`'-en'`).
   * Set it where the publisher's edition names the message that it replaces by the identifier of
   * another language edition, so that an update or a cancellation would end nothing here. In a
   * document whose own identifier ends with it, each reference that has all three parts (sender,
   * identifier, send time) and no such ending also names the identifier with the ending, with the
   * same sender and send time. The published reference stays beside it. The added name of an update
   * works from the time that the update takes effect (`effective`). A reference with a part
   * missing is left alone: it does not prove which message is meant. The comparison is exact.
   * Default: off, so `references` are read as published.
   */
  referenceIdentifierSuffix?: string;
  /**
   * When `true`, a warning's description prints at `detail: "standard"` as well as at `"full"`. Set
   * it where the area text does not say which places a warning means and the description does.
   * `"summary"` stays counts only. Default: off, so the description prints at `"full"` only.
   */
  descriptionAtStandard?: boolean;
  /**
   * When `true`, the feed names whole areas in each warning but draws only parts of them, so a
   * warning whose complete ring set does not contain the point is listed in one line ("not drawn
   * over this point") rather than counted as elsewhere, and the honest-empty ✅ is withheld while
   * any warning is in force. Default: off, so such a warning is counted as elsewhere, as before.
   */
  listUndrawnWarnings?: boolean;
  /**
   * When `true`, the footer's credit is followed by `, accessed YYYY-MM-DD (UTC)`, the UTC date the
   * answer was made, for a publisher whose terms ask for the access date (BMKG, terms of use 10.a).
   * The list shown was read at most one alerts TTL earlier: the date is when the answer was made, not
   * a promise of when the list was fetched. Default: off, so the footer is the attribution alone.
   */
  appendAccessDate?: boolean;
}

/** Result of fetching and parsing a national CAP feed. */
export interface NationalCapResult {
  /** Array of normalized warnings from the feed. */
  warnings: NationalCapWarning[];
  /**
   * Count of alerts that could not be fetched or parsed, plus, for a feed with
   * `discloseImpossibleExpiry`, those whose impossible expiry hides them at the read instant. On every
   * feed it also takes the warnings in force whose status cannot be read, the messages with no content
   * (`statusWithoutContent`, `src/utils/capStatus.ts`), each second text in the
   * chosen language that is in force (`otherBlocks`), and the messages in force that are marked
   * `AllClear` and name no earlier message (`countFirstAllClears`, `src/utils/capParse.ts`).
   */
  unavailableCount: number;
  /** Count of alerts whose polygons could not be fetched/parsed. */
  polygonUnavailableCount: number;
  /** True if the warning list was trimmed due to size limits. */
  indexTrimmed: boolean;
  /**
   * Per-document outcome of the refresh this view came from. `loaded`: fetched and usable, or a
   * document-cache hit. `unusable`: a body arrived and could not be used (allowlist refusal,
   * oversize, parse failure, no usable record). `refused`: the fetch got a definitive HTTP refusal
   * (a 4xx other than 429). `unreachable`: the fetch failed any other way (timeout, connection
   * failure, 429, 5xx), or the document was not requested because of the feed's pause after a
   * refusal (`documentRefusalPauseMinutes`). `unsettled`: not settled by the refresh deadline.
   * `unusable + refused + unreachable + unsettled` plus the entries dropped at the index
   * (normalisation drops, SACHET HTML unpaired links, non-element members and unrecognised
   * structured envelope members of a strict or windowed index: index losses that count towards
   * `unavailableCount` without incrementing any document outcome) equals `unavailableCount`, with one
   * exception: a document that counts for an impossible expiry, an unreadable status, no content, a
   * second text or a first `AllClear` was read, so it is `loaded` here and also counts in `unavailableCount`. Always set by `NationalCapService`; optional so hand-built
   * results need not carry it. The counts are not printed. `get_alerts` reads `loaded` to tell a
   * list that failed from a list with nothing in force; an absent field reads as nothing loaded.
   */
  documentOutcomes?: {
    loaded: number;
    unusable: number;
    refused: number;
    unreachable: number;
    unsettled: number;
  };
  /**
   * How many index entries were not read because of the publisher's request limit: refused with HTTP
   * 429, or not requested during the pause after a refusal (`documentRefusalPauseMinutes`). They are
   * part of `unavailableCount`. Present only when above 0, so always absent for a feed without the
   * pause.
   */
  limitedCount?: number;
  /**
   * For a feed with `discloseImpossibleExpiry`: how many of `warnings` have an `expires` that names no
   * certain moment (`hasUncertainExpiry`, `src/utils/capActiveFilter.ts`). They are shown, so they are
   * never part of `unavailableCount`. The publisher has sent wrong dates before, so a result with this
   * field is never an all-clear, also for a point outside their areas. Present only when above 0.
   */
  uncertainEndCount?: number;
  /**
   * The messages marked as not real (`Test`, `Exercise`, `System`, `Draft`) that would be in force now if they were
   * (`testMessagesInForce`, `src/utils/capParse.ts`). Not in `warnings`, nor in any count. Some services have sent real
   * warnings so, so an answer that names one is never an all-clear. Present only when there is one.
   */
  testMessages?: NationalCapWarning[];
  /**
   * The names of the language editions that could not be read. A warning sent only in one of them is
   * missing from `warnings`, so a result with this field is never an all-clear. Absent when every
   * edition was read, and always absent for a feed without `languageFeeds`.
   */
  unreadLanguages?: string[];
  /**
   * For `get_weather_summary` alone: the warnings in force that an edition of `unreadLanguages` gave to an earlier
   * read of the same call. Not in `warnings`, nor in any count. Absent when there is none.
   */
  earlierRead?: EarlierEditionRead[];
  /**
   * For `get_weather_summary` alone (`withKeptDocuments`): gives the same read, completed with `count` documents that
   * failed now and that an earlier read of the same call had. Each call completes it again, by the clock of that moment and
   * with what the summary has read until then, so it can give nothing later. That read has no `withKept` of its own.
   * Absent when nothing was completed. `added` names those documents. With `only`, not all of them are added.
   */
  withKept?: (only?: KeptSelection) => { read: NationalCapResult; count: number; added?: readonly KeptDocument[] } | undefined;
}

/** A document that `NationalCapResult.withKept` added. `id` is its own among all that the call kept. */
export interface KeptDocument {
  id: string;
  warning: NationalCapWarning;
}

/** Which documents to add (`NationalCapResult.withKept`), for an answer that takes the place of another one. */
export interface KeptSelection {
  /** The documents to add, by `KeptDocument.id`. One that a read ended is not added all the same. */
  ids: ReadonlySet<string>;
  /**
   * Whether the answer to be replaced shows this warning. The newest read then keeps its own one also when a message of
   * another read ended it. Asked for such a warning alone.
   */
  isShown: (warning: NationalCapWarning) => boolean;
}

/** What one language edition that failed now gave to an earlier read of the same call (`NationalCapResult.earlierRead`). */
export interface EarlierEditionRead {
  language: string;
  warnings: NationalCapWarning[];
  /**
   * In a completed read alone: how many documents were added to this edition. Its display limit grows by no more than that,
   * so a document that was added to another edition brings no further message of this one into view.
   */
  added?: number;
  /**
   * In a completed read alone: warnings that `earlierRead` has without the completion, and that another message ended.
   * They are over, so they are printed only where the answer that this one would replace prints them. `at` is the place of
   * each: the index in `warnings` that it comes before. The display limit cuts equal warnings by their order.
   */
  over?: Array<{ at: number; warning: NationalCapWarning }>;
}
