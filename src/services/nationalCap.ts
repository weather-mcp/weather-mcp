/**
 * Service for the keyless national CAP 1.2 alert feeds — NDMA SACHET
 * (India), PAGASA (Philippines), and BMKG (Indonesia), with per-feed index
 * windows and bounds that a feed such as SMN-CONAGUA (Mexico) needs.
 *
 * **Routing position.** `get_alerts` routes by country: US → NOAA, Canada →
 * GeoMet, MeteoAlarm members → MeteoAlarm, then *this* service, and only
 * then the optional keyed Google fallback. Reaching Google still proves the
 * point is in no keyless authority.
 *
 * **Contract, not garnish.** An index failure propagates with a fixed
 * sanitized message; a fabricated "no alerts" from a failed fetch would be a
 * dangerous lie on safety data. Per-document failures are counted and
 * disclosed, never silently dropped.
 *
 * **The N+1 and why the polygon hop runs after filtering.** SACHET publishes
 * geometry in a *separate* document per alert (`Polygon URL` parameter), so a
 * cold refresh is 1 index + N documents + N polygon documents. Polygons are
 * therefore fetched only for the warnings that survive the current read view
 * — not for expired or superseded ones. A warning resurrected later (because
 * the Update that superseded it expired first) renders at country level until
 * the next index refresh; that is rare, honest, and disclosed by the
 * country-level block's wording.
 *
 * **`(identifier, published stamp)` keying and the SACHET thread guid.** A
 * SACHET RSS `guid` is the alert *thread* id: `FetchXMLFile?identifier=<guid>`
 * serves whatever the *latest* version of that thread is. Keying the document
 * cache on the identifier alone would keep serving the version first seen —
 * an alert extended from 12:00 to 15:00 would read as *no alert* after 12:00,
 * the forbidden fabricated all-clear. The index `published` stamp changes
 * exactly when the document does, so the pair names one version of one index
 * entry. The pair is encoded as one injective token, because
 * `Cache.generateKey` joins components with an unescaped `:` and both
 * identifiers (`urn:uuid:…`) and ISO stamps contain colons.
 *
 * **The key names the index entry, not the body.** A publisher can repair an
 * entry's link and leave its identifier and stamp unchanged. So each cached
 * document and polygon records the URL it was fetched from (`FetchedFrom`),
 * and a read for another URL is a miss. The old body is never a fallback: an
 * expired one would hide a live warning at the new link.
 *
 * **No stamp, no version.** An entry with no `published` stamp cannot show that
 * its document changed, so its document and polygon are kept only for the alerts
 * TTL (`documentTtl`, which also says why `utcStampedAs` feeds are excepted).
 *
 * **Unfiltered cache, read-time filter.** The country list cache holds the
 * complete assembled set; `filterActiveCapWarnings` runs on every return,
 * cached or fresh (the MeteoAlarm precedent). Caching post-filter would stop
 * an original reappearing when the Update superseding it expires first, and
 * would re-fetch every expired document on each 5-minute refresh.
 *
 * **Network policy.** Every URL taken from a feed body — document URLs and
 * `Polygon URL` parameters alike — is checked against the feed's own
 * HTTPS host/path allowlist before it is fetched; redirects are not followed
 * (a 3xx is an error); the response size is bounded at the transport as well
 * as after reading. Each feed has a request-start limiter consulted before
 * *every* request, and a whole refresh is bounded by a deadline. The clock judges it as well as the
 * timer: after it no further document or polygon is taken up, also when the timer is late. A request
 * already waiting in the limiter, or in a retry, can still start a little later.
 *
 * **Per-feed index window and bounds.** A feed may set `indexMaxAgeDays`:
 * index entries whose stamp is provably older than that, measured from the
 * injected clock, are dropped by `parseCapIndex` *before* the item cap and
 * before any document fetch, so an index that keeps months of history (SMN
 * publishes 471 entries, newest past position 200) cannot crowd its live
 * entries out. An entry with no readable stamp is kept. A dropped entry is
 * expired by its own stamp, not unread, so it is never counted unavailable.
 * A windowed index, RSS or Atom, also refuses an envelope-level `error`
 * element and counts unavailable a non-element member and an unrecognised
 * structured envelope member (below); when the feed is not
 * strict, a member-less or window-emptied envelope needs only one metadata
 * field (RSS channel title, link or description text; Atom id, updated or
 * title), so the window never turns a status body into an all-clear (G4).
 * A feed may also set `maxPointsPerRing` and `maxDocumentBytes`; with neither
 * set (IN, PH, ID) the parse and the request config are exactly the defaults.
 * The item cap is 200 entries (`MAX_INDEX_ITEMS`) unless the feed sets `maxIndexItems`
 * (`indexItemLimit`). An entry past the cap is never read, so a trimmed list is
 * never an all-clear (G8).
 * A feed may set `strictIndexShape: true`, independent of the window: the index
 * parse then refuses an envelope-level `error` element and a member-less
 * envelope without the full quiet envelope the live feed carries (RSS
 * channel title and an https link on a listed host; Atom id, updated and
 * title), and counts a non-element member
 * (`<entry/>`, `<item/>`) unavailable rather than dropping it, outside the
 * item cap so it never takes a real warning's slot (G4, G8).
 * Every strict or windowed index (every feed but PH and the IN RSS index) also
 * counts unavailable each envelope member outside the RSS 2.0 / Atom 1.0
 * element names that has a child element (`parseCapIndex`'s
 * `reportUnknownMembers`): a warning list whose item tag is renamed (`<entry>`
 * in RSS, `<item>` in Atom, a wrapper) is a list the parse could not read,
 * never an empty one (G4). It warns under its own reason and never names the
 * member.
 *
 * **HTML index fallback (IN).** A feed may set `htmlIndexFallback: 'sachet'`. Its index body is
 * then read as HTML by `parseSachetHtmlIndex` when it is an HTML page, and by `parseCapIndex` when
 * it is RSS, so the feed survives the publisher switching between the two. SACHET's index URL has
 * answered GET with a server-side HTML rendering of its RSS since 2026-12-03. The HTML branch is
 * strict by construction (a fingerprint, and zero entries throws); an entry link it cannot read is
 * counted unavailable, never fetched, and logged once per refresh as a count.
 *
 * **Drawings over the size limit (IN).** With `maxLargeOutlineBytes`, a linked polygon file that is too
 * large is asked for once more after all others, for at most 12 s and 24 drawings in one refresh, two at once,
 * and not while a listed document is missing
 * (`loadLargeOutline`). It is kept in a small form (`src/utils/largeOutline.ts`) in a cache of its own. It
 * can only place a warning over a point: `polygonUnavailable` stays set, so no warning leaves an answer by it.
 *
 * **Per-feed fan-out.** A feed may set `documentFetchConcurrency`, the number
 * of document and linked-polygon fetches one refresh runs at once (default 6).
 * It pairs with `maxDocumentBytes`: the raw text in flight is about fan-out ×
 * byte cap, so a feed that raises the cap to 16 MB runs at 2 (about 32 MB),
 * against 6 × 2 MB = 12 MB for the defaults. A value that is not a positive
 * safe integer falls back to 6, never to 0 runners.
 *
 * **Pause after a refusal.** A feed may set `documentRefusalPauseMinutes`. A document answered with
 * HTTP 429 is then not asked for again, and no document of that feed is requested until that many
 * minutes after the last refusal, in this refresh or a later one. SMN Argentina needs it: a request
 * during its refusal keeps the refusal alive, so a retry makes it longer. The pause is judged in
 * `fetchText`, where the request starts, and set there too, each in one synchronous run (G20). It is
 * kept in memory for each feed and is not a cache entry, so it holds with the cache off. A cached
 * document still loads, and the index is outside the rule on both sides: it is read during a pause,
 * and its own 429 is retried and starts none. An entry left out this way is `unreachable` and counts
 * in `unavailableCount`, so it always takes the all-clear away, and in `limitedCount`, which says
 * that asking again later can read it. Such a feed also has a document cache of its own
 * (`documentCacheFor`): its cached documents are the progress towards a complete list, and it cannot read
 * them all again at once. The other feeds share one cache, because there a lost document costs one more
 * request.
 *
 * **Reading order.** A feed may set `interleaveSeries`. Its documents are then read one of each series in
 * turn (`seriesReadingOrder`), so that a request limit cannot leave out one kind of warning as a whole.
 * The order is of positions in the index, and `RefreshProgress` is keyed by position, so the shown
 * order, the merge of copies and the counts are the same as in index order.
 *
 * **Impossible expiry.** A feed may set `discloseImpossibleExpiry`. Its publisher
 * has sent new warnings whose `expires` is at or before their own `sent`, and the
 * expiry rule drops them, which would leave an all-clear over a place that has
 * just been warned. Such a document counts unavailable for 24 hours after `sent`
 * (`countImpossibleExpiries`), so the answer says that it is not an all-clear. The
 * count depends on the clock, so `unavailableAt` adds it on every read, cached or
 * fresh, and it is never written into the cached list or the refresh's progress.
 * On such a feed a warning whose `expires` names no certain moment is listed, and `readView` counts it in
 * `uncertainEndCount`, never as unavailable. That count also takes the all-clear away for the whole country.
 *
 * **No all-clear at all.** A feed may set `withholdAllClear`, the reason why its empty list proves nothing
 * (a publisher that sends few warnings, or not all of them, or ends some before their own text does, or lists only its newest
 * messages). The rule is in the renderer (`handleNationalCapAlerts`). This
 * service does not read the field and still reports what it read: a full list is never called trimmed
 * or unread to get the same effect.
 *
 * **Unreadable status.** A warning whose CAP `status` is none of the five words can be real or a test,
 * so it is not shown and, on every feed, counts unavailable for as long as it would be in force
 * (`judgeActiveCapWarnings`). `unavailableAt` adds this count in the same way. Its document is not
 * cached, so a corrected file is read at the next refresh. The same holds for a message whose `info` has
 * no content: its record gets such a status (`statusWithoutContent`), so it is never shown and ends nothing.
 *
 * **A first message marked `AllClear`.** The word says that a danger is over, but some publishers put it on
 * a new warning. A message so marked that names no earlier message is not shown and, on every feed, counts
 * unavailable for as long as it would be in force (`countFirstAllClears`), again in `unavailableAt`. One that
 * names an earlier message is a true end: it is not shown and not counted.
 *
 * **A second text in one language.** A message can have more than one `info` block in the chosen language,
 * and only the first is shown. Each other one that is in force counts unavailable, on every feed and in
 * the same way (`countOtherCapBlocks`), also one marked `AllClear`, unless its message names an earlier one.
 * It has not been seen in a real message.
 *
 * **References that leave out an ending.** A feed may set `referenceIdentifierSuffix`. The
 * publisher's edition then names the message that it replaces without the ending that the
 * edition's own identifiers carry, so the old warning would stay beside the new one until it
 * expires. `flattenCapAlert` adds the name with the ending beside the published one, as a full
 * triple. The added name ends the old warning when the update takes effect, not when it is sent:
 * the warning for the next period is sent early, and the old one stands until then. The lifecycle
 * filter is the same for every feed and stays strict.
 *
 * **A local label on UTC times.** A feed may set `utcStampedAs`. Its publisher writes UTC clock times
 * with a local label, so every time in the document reads hours late. `loadDocument` hands each new
 * document to `correctMislabelledUtc`, which moves the times back only when that document proves the
 * fault. A correction for the whole feed would end live warnings early on the day of the repair, a
 * false all-clear; a document that proves nothing keeps its published times. The record is corrected
 * once, before it is cached, because one proof is the time of the read: judged again an hour later, it
 * could fail. `sent` stays as published, because references name a message by it. A feed whose send time
 * alone has the fault sets `sentUtcStampedAs`: `correctMislabelledSent` then gives the issue time to print, and
 * nothing else moves.
 *
 * **Latin-1 bytes in a UTF-8 file.** A feed may set `repairLatin1Bytes`. Its publisher declares UTF-8, but
 * some files hold a letter such as `Ñ` as one Latin-1 byte, and the transport's own decode would turn it into
 * U+FFFD for good. `fetchText` then asks for the bytes and decodes them itself
 * (`decodeUtf8WithLatin1Bytes`), index and documents alike. Only a byte that is not valid UTF-8 is read
 * differently. The size limit of the transport counts the same bytes.
 *
 * **Language editions.** A publisher can send each language through a feed of its own, and a warning
 * can be in force in one of them only. A feed with `languageFeeds` is therefore read once per
 * edition, and `joinEditions` puts the results together. Each edition is read alone, under its own
 * internal key (`editionKey`), which is what the private methods here then take as `countryCode`. So
 * a reference never crosses editions (a `Cancel` in one language retires nothing in another), and an
 * edition that failed is asked again on the next call while the others come from the cache. A failed
 * edition is named in `unreadLanguages` and never silent, because a warning sent only there is
 * missing from the answer. When every edition fails, the main feed's error is thrown.
 *
 * All parsing lives in `src/utils/capParse.ts`; this module does fetching,
 * caching, bounding, and error mapping only. Errors are plain sanitized
 * `Error`s (the MeteoAlarm/ACIS/NIFC precedent — `ApiServiceName` is a closed
 * union and this is a peripheral service). No message or log argument ever
 * carries a URL, a response body, or polygon text.
 */

import axios, { AxiosInstance } from 'axios';
import type {
  CapIndexEntry,
  EarlierEditionRead,
  KeptDocument,
  KeptSelection,
  NationalCapFeed,
  NationalCapResult,
  NationalCapWarning,
  NormalizedCapIndexEntry
} from '../types/cap.js';
import {
  MAX_DOCUMENT_BYTES,
  MAX_INDEX_ITEMS,
  countFirstAllClears,
  countImpossibleExpiries,
  countOtherCapBlocks,
  filterActiveCapWarnings,
  judgeActiveCapWarnings,
  testMessagesInForce,
  flattenCapAlert,
  isAllowedFeedUrl,
  isHtmlIndexBody,
  normalizeIndexEntries,
  parseCapDocument,
  parseCapIndex,
  parseLargeOutline,
  parsePolygonDocument,
  parseSachetHtmlIndex,
  upgradeFeedLink
} from '../utils/capParse.js';
import {
  capIdentityKey,
  capMessageSignature,
  collapseEqualCapCopies,
  hasUncertainExpiry,
  mergeCapCopies
} from '../utils/capActiveFilter.js';
import { readCapStatus } from '../utils/capStatus.js';
import { correctMislabelledSent, correctMislabelledUtc, isUncorrectedCopy } from '../utils/capMislabelledUtc.js';
import { decodeUtf8WithLatin1Bytes } from '../utils/latin1Repair.js';
import { isRefusedTunnel } from '../utils/circuitBreaker.js';
import { isConnectionFailureCode } from '../utils/connectionFailure.js';
import { Cache, type CacheStats } from '../utils/cache.js';
import { CacheConfig } from '../config/cache.js';
import { logger } from '../utils/logger.js';
import { markLogged } from '../utils/loggedFailure.js';
import { getUserAgent } from '../utils/version.js';
import { withRequestDeadline } from '../utils/httpDeadline.js';
import { sharedPull } from '../utils/sharedPull.js';
import { compareBySeverityThenExpiry } from '../utils/alertOrder.js';
import type { LargeOutline } from '../utils/largeOutline.js';
import { seriesReadingOrder } from '../utils/capReadingOrder.js';
import { backoffFitsToolBudget, remainingToolBudgetMs } from '../utils/toolBudget.js';

/**
 * The national CAP feeds, as data rather than code. The only
 * per-country *code* is the SACHET polygon hop (`polygonSource:
 * 'linked-parameter'`). Exported so a future tool can reuse the country map.
 *
 * The comment of each field in `NationalCapFeed` (`src/types/cap.ts`) says what the setting does and
 * when to set it. The entries below show which feed sets it. A setting that an entry leaves out has its
 * default.
 *
 * `allowedHosts`/`allowedPathPrefixes` are required by the type, so a feed
 * cannot be added without an allowlist. The path prefixes are deliberately
 * one level broader than any single observed document family: PAGASA serves
 * CAP documents under at least `/output/gfa/` and `/output/acp/` (live
 * 2026-08-23), so `/output/` is both correct and future-proof, where
 * enumerating the observed families would silently drop an unsampled one.
 */
export const NATIONAL_CAP_FEEDS: Record<string, NationalCapFeed> = {
  in: {
    name: 'India',
    indexUrl: 'https://sachet.ndma.gov.in/cap_public_website/rss/rss_india.xml',
    indexKind: 'rss',
    polygonSource: 'linked-parameter',
    preferLanguage: 'en',
    // The same warning in English and a language of India for each document. No recorded one has two ends (2026-12-30), and one that had would hide
    // the later end behind an all-clear.
    countLongerTranslation: true,
    publisher: 'NDMA SACHET',
    attribution:
      'NDMA SACHET (National Disaster Management Authority, Government of India) — public domain',
    allowedHosts: ['sachet.ndma.gov.in'],
    allowedPathPrefixes: ['/cap_public_website/'],
    // Since 2026-12-03 ~09:30Z the index URL has answered GET with a server-side HTML rendering of
    // the RSS (HEAD still says text/xml). Both bodies are read; SMN (Argentina) has been seen to
    // alternate between the two.
    htmlIndexFallback: 'sachet',
    // The drawings of warnings for a large state are over the 2 MB limit: 3 of 15 on 2026-12-30 (2.0, 3.9
    // and 5.8 MB), 4 of 18 on 2026-12-21. This is twice the largest, not eight times: two are read at once.
    maxLargeOutlineBytes: 12_000_000
  },
  ph: {
    name: 'Philippines',
    indexUrl: 'https://publicalert.pagasa.dost.gov.ph/feeds/',
    indexKind: 'atom',
    // The drawn areas leave out places that the warnings name, so they cannot say that a warning does
    // not cover a point. PAGASA draws each province with one fixed outline of 4 to 59 points. In 47 of
    // 62 archived documents, a town in a province that the warning names is more than 5 km outside the
    // outline: Vigan, the capital of Ilocos Sur, is 9.4 km outside (copies of 2025-11 to 2026-10, read
    // 2026-12-14).
    polygonSource: 'none',
    preferLanguage: 'en',
    publisher: 'PAGASA-DOST',
    attribution: 'PAGASA-DOST, via its public CAP feed (CC BY 4.0)',
    // Since 2026-12 the index links every document to PAGASA's PANaHON host (certificate O=PAGASA). The
    // old host answered 404 for the same files on 2026-12-23, but it still serves the index.
    allowedHosts: ['publicalert.pagasa.dost.gov.ph', 'src.panahon.gov.ph'],
    allowedPathPrefixes: ['/output/', '/feeds/'],
    // Since 2026-12-25 that host sends the wrong intermediate certificate; the HTTP seam has the right one
    // (`src/utils/missingIntermediate.ts`).
    hostPathPrefixes: { 'src.panahon.gov.ph': ['/cap-tool/output/'] },
    // 183 different messages of November 2025 and August, October and December 2026 were read: 161 flood
    // advisories and 22 tropical cyclone warnings, no other kind. PAGASA's site has also gale warnings, heavy
    // rainfall warnings and thunderstorm advisories, so an empty list says nothing about those.
    withholdAllClear:
      "Only flood advisories and tropical cyclone warnings have been seen in this list, so a warning of another kind (heavy rain, thunderstorms, gales at sea) can be missing here (PAGASA's own site: https://www.pagasa.dost.gov.ph/).",
    scopeEmptyAnswerToFeed: true
  },
  id: {
    name: 'Indonesia',
    indexUrl: 'https://www.bmkg.go.id/alerts/nowcast/en',
    indexKind: 'rss',
    polygonSource: 'inline',
    preferLanguage: 'en',
    publisher: 'BMKG',
    attribution: 'Sumber: BMKG — Badan Meteorologi, Klimatologi, dan Geofisika, BMKG Weather Alerts, https://www.bmkg.go.id/alerts/nowcast/en',
    allowedHosts: ['www.bmkg.go.id'],
    allowedPathPrefixes: ['/alerts/'],
    // BMKG documents 60 requests/minute/IP; the limiter below enforces it.
    requestsPerMinute: 60,
    // The live index (www.bmkg.go.id/alerts/nowcast/en, probe 2026-12-04) is RSS 2.0 whose channel
    // carries a title and a link on www.bmkg.go.id, so a quiet channel passes; an error element or a
    // channel without them is refused (G4).
    strictIndexShape: true,
    // BMKG's terms of use (https://www.bmkg.go.id/ketentuan-penggunaan, updated 2026-12-11), 10.a, require "Sumber: BMKG", the author,
    // the title, the access date and a direct link. Each warning prints its own title; the index's own title, BMKG Weather Alerts,
    // covers a quiet or counts-only answer, where no warning title is printed. The link is the public index the server reads.
    appendAccessDate: true
  },
  mx: {
    name: 'Mexico',
    indexUrl: 'https://smn.conagua.gob.mx/tools/PHP/feedsmn/cap.php',
    indexKind: 'atom',
    polygonSource: 'inline',
    preferLanguage: 'es',
    publisher: 'SMN-CONAGUA',
    attribution: 'SMN (Servicio Meteorológico Nacional, CONAGUA), via its public CAP feed (CC BY 4.0)',
    allowedHosts: ['smn.conagua.gob.mx'],
    allowedPathPrefixes: ['/tools/PHP/feedsmn/'],
    // SMN states no request rate, so there is no requestsPerMinute.
    // Longest validity measured about 3 days, with 3-hourly cyclone re-issue (probe 2026-12-03);
    // 7 days is the index window.
    indexMaxAgeDays: 7,
    // Largest ring measured 23,411 points (probe 2026-12-03); 50,000 is 2.1x that.
    maxPointsPerRing: 50_000,
    // Largest document measured 477 KB (probe 2026-12-03); 4 MB is 8.4x that.
    maxDocumentBytes: 4_000_000,
    // SMN names whole states and draws only parts of them: 68 of 299 city-against-named-state cases fell inside the drawing (measured 2026-12-20).
    listUndrawnWarnings: true
  },
  co: {
    name: 'Colombia',
    indexUrl: 'https://alertascap.ideam.gov.co/ospa/xml',
    indexKind: 'atom',
    polygonSource: 'inline',
    preferLanguage: 'en',
    // The same warning in English and Spanish for each document. No recorded one has two ends (2026-12-30), and one that had would hide
    // the later end behind an all-clear.
    countLongerTranslation: true,
    publisher: 'IDEAM',
    attribution:
      'IDEAM (Instituto de Hidrología, Meteorología y Estudios Ambientales), via its public CAP feed (CC BY 4.0)',
    allowedHosts: ['alertascap.ideam.gov.co'],
    allowedPathPrefixes: ['/ospa/xml/'],
    // IDEAM states no request rate, so there is no requestsPerMinute. The index lists only current
    // alerts (13 entries, probe 2026-12-03), so there is no indexMaxAgeDays.
    // Largest document measured 1,828,326 B (probe 2026-12-03); 16 MB is 8.75x that.
    maxDocumentBytes: 16_000_000,
    // 2 x 16 MB in flight, against 6 x 2 MB for the other feeds (design section 2).
    documentFetchConcurrency: 2,
    strictIndexShape: true
  },
  sa: {
    name: 'Saudi Arabia',
    indexUrl: 'https://www.ncm.gov.sa/en/cap-alerts',
    indexKind: 'rss',
    polygonSource: 'inline',
    preferLanguage: 'en',
    publisher: 'NCM',
    attribution: 'NCM (National Center for Meteorology, Saudi Arabia), via its public CAP feed (CC BY 4.0)',
    allowedHosts: ['www.ncm.gov.sa'],
    allowedPathPrefixes: ['/en/cap-alerts', '/cap/en/alerts/'],
    // NCM states no request rate, so there is no requestsPerMinute. The index lists only current
    // alerts (42 entries, probe 2026-12-03), so there is no indexMaxAgeDays.
    strictIndexShape: true
  },
  nz: {
    name: 'New Zealand',
    indexUrl: 'https://alerts.metservice.com/cap/rss',
    indexKind: 'rss',
    polygonSource: 'inline',
    preferLanguage: 'en',
    publisher: 'MetService',
    attribution: 'MetService (Meteorological Service of New Zealand), via its public CAP feed (CC BY 4.0)',
    allowedHosts: ['alerts.metservice.com'],
    // The document URLs carry the id in the query string (/cap/alert?id=...), which the allowlist does
    // not test; only the path prefix is checked.
    allowedPathPrefixes: ['/cap/'],
    // MetService states no request rate, so there is no requestsPerMinute. Its <info> has no
    // <language>, so the first info renders. The index lists only current alerts (7 entries, probe
    // 2026-12-03), so there is no indexMaxAgeDays.
    strictIndexShape: true,
    // The live channel <link> names the host www.metservice.com (2026-12-03), off allowedHosts. It is
    // listed here for the quiet-envelope check only, so it never authorises a document fetch.
    quietIndexLinkHosts: ['www.metservice.com'],
    // Every orange warning is `Moderate` and every red one `Severe` (179 recorded blocks, 2023 to 2026), one step
    // below the circles of this server.
    colourParameter: 'ColourCode'
  },
  br: {
    name: 'Brazil',
    indexUrl: 'https://apiprevmet3.inmet.gov.br/avisos/rss',
    indexKind: 'rss',
    polygonSource: 'inline',
    preferLanguage: 'pt',
    publisher: 'INMET',
    attribution:
      'INMET (Instituto Nacional de Meteorologia, Brazil), via its public CAP feed (reproduction permitted with the source cited)',
    allowedHosts: ['apiprevmet3.inmet.gov.br'],
    allowedPathPrefixes: ['/avisos/rss/'],
    // Licence (RSS channel comment): reproduction permitted with the source cited; the attribution
    // line renders in every Brazil response footer (D7).
    // INMET states no request rate, so there is no requestsPerMinute (D5).
    // No bound overrides: largest document 109,835 B (18x under the 2 MB default), largest ring 359
    // points (28x under 10,000), 68 items (under 200); the defaults meet the 8x convention.
    // The index keeps about 10 days of history (68 items, 5 live). Item pubDate is the CAP onset wall
    // clock labelled +0000, so it reads 3 h early and can be in the future; the longest validity
    // measured is 4.5 days, so 7 days keeps 2.5 days of margin. A future stamp is kept (probe
    // 2026-12-03).
    indexMaxAgeDays: 7,
    strictIndexShape: true,
    // The channel <link> names the host avisos.inmet.gov.br, which serves no CAP. It is listed for
    // the quiet-envelope check only, so it never authorises a document fetch.
    quietIndexLinkHosts: ['avisos.inmet.gov.br'],
    // `sent` is UTC with the local label, so it reads three hours late: 11 documents were saved 9 to 62 minutes
    // before their own `sent` (3 and 24 December 2026). `onset` and `expires` agree with the texts. Only first
    // messages carry a clock time; an update has a date alone. Not `discloseImpossibleExpiry`: with this `sent` a
    // warning that is valid for less than three hours seems to end before it was sent (29 December 2026).
    sentUtcStampedAs: '-03:00'
  },
  ar: {
    name: 'Argentina',
    indexUrl: 'https://ssl.smn.gob.ar/CAP/AR.php',
    indexKind: 'rss',
    polygonSource: 'inline',
    preferLanguage: 'es',
    publisher: 'SMN Argentina',
    attribution: 'SMN Argentina (Servicio Meteorológico Nacional), via its public CAP feed (CC BY 4.0)',
    allowedHosts: ['ssl.smn.gob.ar', 'www3.smn.gob.ar'],
    allowedPathPrefixes: ['/CAP/', '/feeds/CAP/'],
    // Licence (RSS channel `copyright`): CC BY 4.0; the attribution renders in every Argentina response
    // footer.
    // The index lists no old entry that a window could drop: the 171 area warnings parsed on 2026-12-21
    // were all in force or to come. So there is no indexMaxAgeDays.
    // On a stormy day it lists far more than the default 200: 288 entries on 2026-12-21 and 261 on
    // 2026-12-20. 600 is about twice the most seen.
    maxIndexItems: 600,
    // Largest document 7,112 B and largest ring 415 points (probe 2026-12-04): the defaults meet the 8x
    // convention, so no override.
    // SMN refuses with HTTP 429 and says why in the body: 180 requests in 10 minutes for its XML files.
    // With one request a minute the refusal still stood after 11 minutes; after 11 minutes with no
    // request it was over (measured 2026-12-21). The index answered all the time. A busy day has more than 180
    // documents, so a slower rate (requestsPerMinute) could not read them in one answer either.
    documentRefusalPauseMinutes: 11,
    // So a busy day cannot be read whole at once, and SMN lists its heat warnings last: with 288 entries
    // on 2026-12-21, none of the 22 was read. One document of each series in turn reads some of every kind.
    interleaveSeries: true,
    // The live channel title and link (`https:` on ssl.smn.gob.ar) make a quiet envelope valid; an HTML
    // body or an error envelope is refused with the shape error, never read as an all-clear.
    strictIndexShape: true,
    // The heat-wave product was indexed as an `http:` link on www3.smn.gob.ar and answers 200 over
    // https://www3.smn.gob.ar/feeds/CAP/ (probe 2026-12-04); upgradeHttpLinks fetches such a link there.
    // An `http:` link on any other host is not upgraded.
    upgradeHttpLinks: true,
    // Since about 2026-12-05 01:00Z SMN indexes the heat-wave product on
    // http://forms.smn.gob.ar/feeds/CAP/oladecalor/…. forms. does not answer on 443, and its 301 goes to
    // its own https (probe 2026-12-05). The same path answers 200 on ssl. and www3. with identical bytes;
    // ssl. serves the index and 195 of 197 links, so the alias targets it. forms. is deliberately not on
    // allowedHosts: it is never fetched.
    linkHostAliases: { 'forms.smn.gob.ar': 'ssl.smn.gob.ar' },
    // SMN writes UTC clock times with the label `-03:00`. Every document sampled from 2 to 22 December
    // 2026 does, in all three products, and all 451 area warnings read end at the ends of SMN's six-hour
    // periods in UTC. A short notice has no `onset` and no `pubDate` in the index, so only the time of the
    // read can prove its fault. One first read more than 2.5 hours after its true issue keeps its
    // published times: it is shown too long, never hidden.
    utcStampedAs: '-03:00',
    // SMN's files declare UTF-8, but a capital `Ñ` in a heat warning is the one Latin-1 byte 0xD1: 2 of the
    // 18 heat files on 2026-12-24, one byte each (`AÑatuya`, `Roque Saenz PeÑa`). The short notices are
    // correct UTF-8, so the feed cannot be read as Latin-1 as a whole.
    repairLatin1Bytes: true
    // `discloseImpossibleExpiry` is absent on purpose. SMN sends a batch again with every period of the
    // day, and one period had ended before the new send time (3 of 184 documents, read 2026-12-19).
    // Nothing new was hidden, and the setting would take the all-clear from the whole country for 24
    // hours.
  },
  th: {
    name: 'Thailand',
    indexUrl: 'https://www.tmd.go.th/en/api/xml/CAP',
    indexKind: 'rss',
    polygonSource: 'inline',
    preferLanguage: 'en',
    publisher: 'TMD',
    attribution: 'TMD (Thai Meteorological Department), via its public CAP feed (public domain)',
    allowedHosts: ['www.tmd.go.th'],
    allowedPathPrefixes: ['/uploads/CAP/'],
    // Licence (RSS channel `copyright`): public domain; the attribution renders in every Thailand
    // response.
    // No age window (probe 2026-12-11): 2 indexed items, one of them expired two days; the lifecycle
    // filter drops it, so there is no indexMaxAgeDays.
    // No bound overrides: largest document 114,286 B (17x under the 2 MB default), longest ring 556
    // points (18x under 10,000), most polygons in one alert 45 (5.7x under 256). TMD states no request
    // rate, so there is no requestsPerMinute.
    // The live channel title and `https:` link make a quiet envelope valid; an error envelope or an
    // HTML page is refused with the shape error, never read as an all-clear.
    // Item pubDate runs about 7 hours earlier than the CAP `sent`. It is only the cache stamp; the
    // rendered times come from the document.
    strictIndexShape: true,
    // 1 of 38 documents (2023 to 2026, read 2026-12-19) is a new warning that expired at 06:00 on the day
    // it was sent at 16:30. The correct copy followed four minutes later. The count is for the whole
    // country, although this feed is matched by polygon: a point outside the area loses the all-clear too.
    discloseImpossibleExpiry: true,
    // An English document names the message that it replaces by the Thai document's identifier, which has
    // no `-en`: 6 of the 6 references in the 18 readable English documents of 2026 (read 2026-12-20). The
    // same reference in the Thai copy is correct. The old message is saved for three of the six, and its
    // sender and send time match the reference exactly.
    referenceIdentifierSuffix: '-en',
    // Likely, not proven. All 40 saved messages are about heavy rain. A press report (search text only) names a warning
    // of TMD's southern centre for waves of 2 to 4 m, 26 to 29 December 2026; the list of those days was not saved.
    withholdAllClear:
      "Only heavy rain warnings have been seen in this list, so a warning of another kind (strong wind, high waves, storms) can be missing here (TMD's own site: https://www.tmd.go.th).",
    scopeEmptyAnswerToFeed: true
  },
  sb: {
    name: 'Solomon Islands',
    indexUrl: 'https://cap-sources.s3.amazonaws.com/sb-met-en/rss.xml',
    indexKind: 'rss',
    // The drawn areas leave out places that the warnings name, so they cannot say that a warning does
    // not cover a point. Of 260 documents that name a province, 28 leave at least one named provincial
    // capital outside the area (history read 2026-12-12).
    polygonSource: 'none',
    preferLanguage: 'en',
    publisher: 'Solomon Islands Meteorological Service',
    attribution: 'Solomon Islands Meteorological Service, via its public CAP feed (public domain)',
    // The WMO Register of Alerting Authorities lists this exact index URL for the service. The bucket is
    // shared by many publishers, so the path prefix is the publisher check: a prefix of `/` would accept
    // another country's documents as this one's.
    allowedHosts: ['cap-sources.s3.amazonaws.com'],
    allowedPathPrefixes: ['/sb-met-en/'],
    // Licence (RSS channel `copyright`): public domain; the attribution renders in every response.
    // No age window: the index keeps about 10 days, and the lifecycle filter drops what has expired.
    // No bound overrides: documents are 4-18 KB (over 100x under the 2 MB default). The publisher states
    // no request rate, so there is no requestsPerMinute.
    strictIndexShape: true,
    // The bucket host alone does not show whose index this is, so a quiet channel's link must be in this
    // publisher's own folder. Another publisher's empty index must never read as an all-clear here.
    checkQuietLinkPath: true,
    // 2 of the 636 documents of 2025 and 2026 (read 2026-12-19) are new warnings that expired before they
    // were sent. One expired 42 minutes before, and the correct message followed after 3 min 42 s. The
    // other had the date of the year before, and the next message came 24.6 hours later.
    discloseImpossibleExpiry: true,
    // The service does not put every warning into this feed. On 2027-01-01, 06:10 UTC, its own page
    // (https://met.gov.sb/heavy-rain-alert/) had heavy rain warning number nine, issued 7:00 AM local time that
    // day, current for all provinces. The feed had one, two, three, five and eight of that event, and eight had
    // expired; four, six, seven and nine were missing.
    withholdAllClear:
      'The Solomon Islands Meteorological Service does not put every warning into this feed, so a warning can be missing here (its own site: https://met.gov.sb/).',
    // "No active warnings nationwide" was false that day, so an empty answer speaks for the feed alone.
    scopeEmptyAnswerToFeed: true
  },
  tc: {
    name: 'Turks and Caicos Islands',
    indexUrl: 'https://cap-sources.s3.amazonaws.com/tc-gov-en/rss.xml',
    indexKind: 'rss',
    // As for `sb`: of 36 documents with a drawn area, 34 name the whole territory, but Providenciales,
    // where most people live, is inside only 2 of the areas (history read 2026-12-12).
    polygonSource: 'none',
    preferLanguage: 'en',
    publisher: 'TCI Emergency Alerts service',
    attribution: 'TCI Emergency Alerts (Turks and Caicos Islands), via its public CAP feed (public domain)',
    // Also listed in the WMO register with this exact index URL, in the same shared bucket, so the path
    // prefix is again the publisher check.
    allowedHosts: ['cap-sources.s3.amazonaws.com'],
    allowedPathPrefixes: ['/tc-gov-en/'],
    // The publisher sends each language through a feed of its own, and a warning can be in force in one
    // only. On 2025-10-06 the English high surf message ended 10.1 hours before the Creole one (history
    // read 2026-12-19), so English alone would have given an all-clear over a warning in force. The
    // order is the display order.
    languageName: 'English',
    languageFeeds: [
      {
        language: 'ht',
        languageName: 'Haitian Creole',
        indexUrl: 'https://cap-sources.s3.amazonaws.com/tc-gov-ht/rss.xml',
        allowedPathPrefixes: ['/tc-gov-ht/']
      },
      {
        language: 'es',
        languageName: 'Spanish',
        indexUrl: 'https://cap-sources.s3.amazonaws.com/tc-gov-es/rss.xml',
        allowedPathPrefixes: ['/tc-gov-es/']
      }
    ],
    // 118 message pairs of its history have equal times and severity, and none joins two different
    // warnings (read 2026-12-19).
    matchTranslations: true,
    // Public domain, about 10 days of index, small documents (longest ring 67 points) and no stated
    // request rate, so no window, bound or rate is set.
    strictIndexShape: true,
    checkQuietLinkPath: true,
    // This publisher's `senderName` is an individual forecaster and not an office, and the render prints
    // the field.
    omitSenderName: true,
    // 82 of 84 area texts say only "Turks and Caicos Islands" (test messages not counted, history read
    // 2026-12-19). Which waters or coasts are meant is in the description, where the warning says it.
    descriptionAtStandard: true,
    // One case in 88 English messages: the advisory of 19 October 2026 says "to 8 PM October 21st" and its `expires` is
    // 19 October 20:00, in all three languages. So nothing was in force in the feed for 48 hours. No page of the
    // government with its warnings was found, so the sentence does not say that the site has them.
    withholdAllClear:
      "TCI Emergency Alerts has ended a warning in this feed two days before its own text did (October 2026), so a warning can be missing here (the government's site: https://www.gov.tc/).",
    scopeEmptyAnswerToFeed: true
  },
  bw: {
    name: 'Botswana',
    indexUrl: 'https://cap-sources.s3.amazonaws.com/bw-met-en/rss.xml',
    indexKind: 'rss',
    // The drawn areas leave out places that the warnings name, so they cannot say that a warning does
    // not cover a point: 6 of the 13 documents that name a tested district do so (history of 2025 and
    // 2026, read 2026-12-16).
    polygonSource: 'none',
    preferLanguage: 'en',
    publisher: 'Botswana Department of Meteorological Services',
    attribution: 'Botswana Department of Meteorological Services, via its public CAP feed (public domain)',
    // As for `sb` and `tc`, here and in the three rows below: the WMO register lists this exact index URL,
    // and the bucket is shared, so the path prefix is the publisher check.
    allowedHosts: ['cap-sources.s3.amazonaws.com'],
    allowedPathPrefixes: ['/bw-met-en/'],
    // Licence (RSS channel `copyright`): public domain; the attribution renders in every response.
    // No unexpired document of 2025 or 2026 was missing from the index, so there is no window. Largest
    // document 6,060 B, longest ring 49 points: the defaults hold. No stated request rate.
    strictIndexShape: true,
    checkQuietLinkPath: true,
    // The area text is often only "Most Districts.", and the districts are in the description.
    descriptionAtStandard: true,
    // One case. The feed's history has a message of 10 January 2025 and then none until 25 June 2025, and a press
    // report of 20 February 2025 (APA) quotes the ministry's warning of heavy rain and flash floods. The limits: a
    // press report, and an old one; the feed is used more now (eight messages in December 2026); and the office's
    // own site did not answer on 2027-01-01, so it is not known whether that site lists the warnings.
    withholdAllClear:
      'The Botswana Department of Meteorological Services has left warnings out of this feed before (floods of February 2025), so a warning can be missing here (its own site: https://www.meteo.gov.bw).',
    scopeEmptyAnswerToFeed: true
  },
  bz: {
    name: 'Belize',
    indexUrl: 'https://cap-sources.s3.amazonaws.com/bz-nms-en/rss.xml',
    indexKind: 'rss',
    // As for `bw`: the area "Coastal and offshore areas" leaves Corozal, a town on the coast, outside in
    // 94 of 371 documents (history of 2025 and 2026, read 2026-12-16).
    polygonSource: 'none',
    preferLanguage: 'en',
    publisher: 'National Meteorological Service of Belize',
    attribution: 'National Meteorological Service of Belize, via its public CAP feed (public domain)',
    allowedHosts: ['cap-sources.s3.amazonaws.com'],
    allowedPathPrefixes: ['/bz-nms-en/'],
    // Public domain. Largest document 4,766 B, longest ring 44 points and no stated request rate, so no
    // window, bound or rate is set. Tsunami and earthquake statements also come through this feed, some
    // of them "no threat"; they are listed as sent.
    strictIndexShape: true,
    checkQuietLinkPath: true,
    // The area text is a broad zone, and the districts are in the description.
    descriptionAtStandard: true,
    // The next message on a hazard often comes after the last one has ended: 88 gaps of 5 minutes to 2.5 hours in
    // 2026, 49 hours together, most of them on small craft cautions. On 10 November 2026 one message of such a
    // run has the status `Test`, between two `Actual` ones with the same headline.
    withholdAllClear:
      'The National Meteorological Service of Belize often renews a warning in this feed only after the earlier one has ended, so a warning can be missing here (its own site: https://nms.gov.bz/).',
    scopeEmptyAnswerToFeed: true
  },
  mg: {
    name: 'Madagascar',
    indexUrl: 'https://cap-sources.s3.amazonaws.com/mg-meteo-en/rss.xml',
    indexKind: 'rss',
    // As for `bw`: in 12 of 296 documents the area is drawn in the other half of the island from its own
    // area text (history of 2025 and 2026, read 2026-12-16).
    polygonSource: 'none',
    preferLanguage: 'en',
    publisher: 'Météo Madagascar',
    attribution: 'Météo Madagascar, via its public CAP feed (public domain)',
    allowedHosts: ['cap-sources.s3.amazonaws.com'],
    allowedPathPrefixes: ['/mg-meteo-en/'],
    // Public domain. Largest document 7,880 B, longest ring 159 points and no stated request rate, so no
    // window, bound or rate is set.
    strictIndexShape: true,
    checkQuietLinkPath: true,
    // The area text can name the wrong half of the island, and only the description corrects it.
    descriptionAtStandard: true,
    // Strong evidence, not proof. Gezani struck Toamasina on 10 February 2026, and the feed held no message from
    // 31 January to 21 April. The service's vigilance page says that cyclones have a specific alert system. Of 345
    // messages only those on Ewetse and Fytia (January 2026) name a cyclone. The limit: no dated warning of the
    // service itself from those days of February was read.
    withholdAllClear:
      'Météo Madagascar has a separate alert system for cyclones, and this feed held no message when cyclone Gezani struck in February 2026, so a warning can be missing here (its own page: https://www.meteomadagascar.mg/vigilance/).',
    scopeEmptyAnswerToFeed: true
  },
  ng: {
    name: 'Nigeria',
    indexUrl: 'https://cap-sources.s3.amazonaws.com/ng-nimet-en/rss.xml',
    indexKind: 'rss',
    // As for `bw`: 130 of 189 documents leave the capital of a state that they name more than 5 km
    // outside the drawn area (history of 2025 and 2026, read 2026-12-16).
    polygonSource: 'none',
    preferLanguage: 'en',
    publisher: 'NiMet',
    attribution: 'NiMet (Nigerian Meteorological Agency), via its public CAP feed (public domain)',
    allowedHosts: ['cap-sources.s3.amazonaws.com'],
    allowedPathPrefixes: ['/ng-nimet-en/'],
    // Public domain. Largest document 4,959 B, longest ring 28 points and no stated request rate, so no
    // window, bound or rate is set.
    strictIndexShape: true,
    checkQuietLinkPath: true,
    // The area text is always "Some states in Nigeria will be affected.", and the states are in the
    // description.
    descriptionAtStandard: true,
    // 3 of the 189 documents are new warnings sent with the dates of an earlier one, so they expired
    // before they were sent. The correct message followed up to 10.6 hours later.
    discloseImpossibleExpiry: true
  },
  cr: {
    name: 'Costa Rica',
    indexUrl: 'https://cap-sources.s3.amazonaws.com/cr-imn-es/rss.xml',
    indexKind: 'rss',
    // As for `bw`: 53 of the 110 warnings for the whole country leave a named city more than 5 km outside the
    // drawn area (history of 2025 and 2026, read 2026-12-16, for this row and the four below).
    polygonSource: 'none',
    preferLanguage: 'es',
    publisher: 'IMN',
    attribution: 'IMN (Instituto Meteorológico Nacional, Costa Rica), via its public CAP feed (public domain)',
    // As for `bw`, here and in the four rows below: the WMO register lists this exact index URL, and the
    // path prefix is the publisher check. It also keeps out the same publisher's other-language folder.
    allowedHosts: ['cap-sources.s3.amazonaws.com'],
    allowedPathPrefixes: ['/cr-imn-es/'],
    // Public domain. The text is Spanish, because the English feed has been empty since 2023. Largest document
    // 221,585 B. Its ring has 13,169 points, over the default limit of 10,000, and it is never read, so no
    // bound is set. No stated request rate.
    strictIndexShape: true,
    checkQuietLinkPath: true,
    // The area text is often only "Costa Rica", and the places are in the description.
    descriptionAtStandard: true,
    // IMN does not put every warning into this feed, or puts it there late. Its own list against the feed, December
    // 2026: on eight days its warning was not there that day. After that of 30 December 17:40 (gusts to 95 km/h in
    // the north of Guanacaste) the first message came at 16:58 the next day; until then the newest one had ended
    // on 29 December (own list read 2027-01-01, feed copy of 2026-12-31 22:12 UTC).
    withholdAllClear:
      "IMN does not put every warning into this feed, or puts it there hours later, so a warning can be missing here (IMN's own list: https://www.imn.ac.cr/web/imn/avisos-meteorologicos).",
    scopeEmptyAnswerToFeed: true
  },
  ec: {
    name: 'Ecuador',
    indexUrl: 'https://cap-sources.s3.amazonaws.com/ec-inamhi-es/rss.xml',
    indexKind: 'rss',
    // As for `cr`: 121 of 145 warnings for the whole country leave a named city outside the drawn area.
    polygonSource: 'none',
    preferLanguage: 'es',
    publisher: 'INAMHI',
    attribution: 'INAMHI (Instituto Nacional de Meteorología e Hidrología, Ecuador), via its public CAP feed (public domain)',
    allowedHosts: ['cap-sources.s3.amazonaws.com'],
    allowedPathPrefixes: ['/ec-inamhi-es/'],
    // Public domain. Largest document 14,143 B, longest ring 606 points and no stated request rate, so no
    // window, bound or rate is set.
    strictIndexShape: true,
    checkQuietLinkPath: true,
    // The area text is a broad region such as "Litoral", and the provinces are in the description.
    descriptionAtStandard: true
  },
  pa: {
    name: 'Panama',
    indexUrl: 'https://cap-sources.s3.amazonaws.com/pa-imhpa-es/rss.xml',
    indexKind: 'rss',
    // As for `cr`: 3 of 56. That is few, but one place left out is a false all-clear.
    polygonSource: 'none',
    preferLanguage: 'es',
    publisher: 'IMHPA',
    attribution: 'IMHPA (Instituto de Meteorología e Hidrología de Panamá), via its public CAP feed (public domain)',
    allowedHosts: ['cap-sources.s3.amazonaws.com'],
    allowedPathPrefixes: ['/pa-imhpa-es/'],
    // Public domain. Largest document 11,157 B, longest ring 382 points and no stated request rate, so no
    // window, bound or rate is set.
    strictIndexShape: true,
    checkQuietLinkPath: true,
    // The area text is a broad coast or slope, and the description says more.
    descriptionAtStandard: true,
    // IMHPA marked a real warning as a test. The message of 17 September 2026 (72 hours of rain and storms, until
    // 20 September 23:59) has the status `Test`. The next one, of 21 September, calls itself its extension, and the
    // press of 18 September gives the warning with the same end (Telemetro). No `Actual` message covers that time.
    // The note "No se colocó el estatus" proves nothing: it stands on `Actual` messages too. IMHPA's own site was not read.
    withholdAllClear:
      'IMHPA has sent a real warning through this feed marked as a test (rain and storms, 17 to 20 September 2026), so a warning can be missing here (its own site: https://www.imhpa.gob.pa).',
    scopeEmptyAnswerToFeed: true
  },
  py: {
    name: 'Paraguay',
    indexUrl: 'https://cap-sources.s3.amazonaws.com/py-dmh-es/rss.xml',
    indexKind: 'rss',
    // As for `cr`: 100 of 104. The place can be only in the publisher's drawing, with the area text "Mapa 1 -
    // Naranja" ("map 1, orange") and no place in the description, so a warning here may not name its place at
    // all. It is still listed, for the whole country.
    polygonSource: 'none',
    preferLanguage: 'es',
    publisher: 'DMH-DINAC',
    attribution: 'DMH-DINAC (Dirección de Meteorología e Hidrología, Paraguay), via its public CAP feed (public domain)',
    allowedHosts: ['cap-sources.s3.amazonaws.com'],
    allowedPathPrefixes: ['/py-dmh-es/'],
    // Public domain. The text is Spanish, because the English feed holds only 8 test messages. Largest
    // document 18,353 B, longest ring 536 points and no stated request rate, so no window, bound or rate is
    // set.
    strictIndexShape: true,
    checkQuietLinkPath: true,
    // The area text can be only the name of a map, and the description gives the amounts.
    descriptionAtStandard: true
  },
  ly: {
    name: 'Libya',
    indexUrl: 'https://cap-sources.s3.amazonaws.com/ly-nmc-ar/rss.xml',
    indexKind: 'rss',
    // The drawn areas were not measured, so they are not trusted.
    polygonSource: 'none',
    preferLanguage: 'ar',
    publisher: 'Libyan National Meteorological Center',
    attribution: 'Libyan National Meteorological Center, via its public CAP feed (public domain)',
    allowedHosts: ['cap-sources.s3.amazonaws.com'],
    allowedPathPrefixes: ['/ly-nmc-ar/'],
    // Public domain. The text is Arabic, because the English feed has been empty since March 2025. Largest
    // document 7,262 B, longest ring 90 points and no stated request rate, so no window, bound or rate is set.
    strictIndexShape: true,
    checkQuietLinkPath: true,
    // The area text is a broad part of the country, and the towns are in the description.
    descriptionAtStandard: true,
    // Likely, not proven. A message on wind of 30 to 40 knots and waves of 5 to 6 m was sent twice on 29 November 2026,
    // both times with the status `Test` and never as `Actual`. Nothing outside the feed confirms it, and no site of
    // the service was found, so none is named.
    withholdAllClear:
      'A message about strong wind and high waves (29 November 2026) stood in this feed only marked as a test, so a warning can be missing here.',
    scopeEmptyAnswerToFeed: true
  },
  qa: {
    name: 'Qatar',
    indexUrl: 'https://cap-sources.s3.amazonaws.com/qa-caa-en/rss.xml',
    indexKind: 'rss',
    // The drawn areas leave out places that the warnings name: 27 of the 83 national warnings are drawn
    // so that a named city is outside (history of 2025 and 2026, read 2026-12-21).
    polygonSource: 'none',
    preferLanguage: 'en',
    publisher: 'Qatar Civil Aviation Authority',
    attribution: 'Qatar Civil Aviation Authority, via its public CAP feed (public domain)',
    allowedHosts: ['cap-sources.s3.amazonaws.com'],
    allowedPathPrefixes: ['/qa-caa-en/'],
    // Neither language is complete: a warning was in force in Arabic only for 33.5 hours, and in English
    // only for much longer. `matchTranslations` is left out: the forecaster types each edition by hand, so
    // the two start and end some minutes apart and no pair has equal times.
    languageName: 'English',
    languageFeeds: [
      {
        language: 'ar',
        languageName: 'Arabic',
        indexUrl: 'https://cap-sources.s3.amazonaws.com/qa-caa-ar/rss.xml',
        allowedPathPrefixes: ['/qa-caa-ar/']
      }
    ],
    // Public domain, documents of 5.4 KB at most and no stated request rate, so no window, bound or rate is
    // set. The same holds for `bh` and `tz`.
    strictIndexShape: true,
    checkQuietLinkPath: true,
    // The area text is always the whole country, and the description says which waters are meant.
    descriptionAtStandard: true,
    // Likely, not proven. Headlines of The Peninsula name warnings of the department for strong wind and high seas (17
    // and 18 March, 6 May, 9 July 2026). The feed had nothing in either language from 10 to 23 March, from 22 April to
    // 10 May and from 6 June to 16 July. The articles were not read, and the department's site did not answer.
    withholdAllClear:
      "Press headlines of March, May and July 2026 name warnings of strong wind and high seas that were not in this feed, so a warning can be missing here (the department's own site: https://www.qweather.gov.qa).",
    scopeEmptyAnswerToFeed: true
  },
  bh: {
    name: 'Bahrain',
    indexUrl: 'https://cap-sources.s3.amazonaws.com/bh-meteo-en/rss.xml',
    indexKind: 'rss',
    // As for `qa`: 3 of 191 warnings.
    polygonSource: 'none',
    preferLanguage: 'en',
    publisher: 'Bahrain Meteorological Directorate',
    attribution: 'Bahrain Meteorological Directorate, via its public CAP feed (public domain)',
    allowedHosts: ['cap-sources.s3.amazonaws.com'],
    allowedPathPrefixes: ['/bh-meteo-en/'],
    // A warning was in force in Arabic only for 40.6 hours of 2025 and 2026.
    languageName: 'English',
    languageFeeds: [
      {
        language: 'ar',
        languageName: 'Arabic',
        indexUrl: 'https://cap-sources.s3.amazonaws.com/bh-meteo-ar/rss.xml',
        allowedPathPrefixes: ['/bh-meteo-ar/']
      }
    ],
    // 178 message pairs of 2025 and 2026 have equal times and severity, and each is one warning (read
    // 2026-12-21). In 8 of them the two texts give other numbers for the wind or the waves.
    matchTranslations: true,
    strictIndexShape: true,
    checkQuietLinkPath: true,
    // The English `senderName` is a user account and not an office.
    omitSenderName: true,
    // The area text is always the kingdom "and nearby areas".
    descriptionAtStandard: true,
    // 42 messages in each language since January 2025 have the status `Test` and the wording of a usual warning
    // ("Strong NW'ly winds reaching 25kt at times"). Eight of them, 6 July to 19 December 2026, had no `Actual` one beside
    // them. The limit: the service's own page of those days was not seen, so the sentence says what the feed shows.
    withholdAllClear:
      'The Bahrain Meteorological Directorate has sent messages with the text of a usual warning through this feed marked as tests, so a warning can be missing here (its own site: https://www.bahrainweather.gov.bh/).',
    scopeEmptyAnswerToFeed: true
  },
  tz: {
    name: 'Tanzania',
    indexUrl: 'https://cap-sources.s3.amazonaws.com/tz-tma-en/rss.xml',
    indexKind: 'rss',
    // The drawn areas were not measured, so they are not trusted.
    polygonSource: 'none',
    preferLanguage: 'en',
    publisher: 'Tanzania Meteorological Authority',
    attribution: 'Tanzania Meteorological Authority, via its public CAP feed (public domain)',
    allowedHosts: ['cap-sources.s3.amazonaws.com'],
    allowedPathPrefixes: ['/tz-tma-en/'],
    // A warning was in force in Swahili only for 74.4 hours of 2025 and 2026. Never set `matchTranslations`
    // here: the publisher gives every warning of a day the same times and severity, one for each region. On
    // 2026-09-08 the match joined Lake Rukwa with Lake Victoria, which would hide the second area.
    languageName: 'English',
    languageFeeds: [
      {
        language: 'sw',
        languageName: 'Swahili',
        indexUrl: 'https://cap-sources.s3.amazonaws.com/tz-tma-sw/rss.xml',
        allowedPathPrefixes: ['/tz-tma-sw/']
      }
    ],
    strictIndexShape: true,
    checkQuietLinkPath: true,
    // The area text can name other regions than the description does.
    descriptionAtStandard: true,
    // 2 of the 580 documents of 2025 and 2026, one in each language, are new warnings that expired before
    // they were sent.
    discloseImpossibleExpiry: true,
    // Likely, not proven. Press reports, seen as search results only, name advisories of heavy rain for the coast and
    // the islands for 25 to 30 December 2026. The newest messages of the feeds were then of 12 December (English) and
    // 16 November (Swahili).
    withholdAllClear:
      'Press reports name advisories of heavy rain for late December 2026 that were not in this feed, so a warning can be missing here (its own page: https://www.meteo.go.tz/pages/severe-weather-alerts).',
    scopeEmptyAnswerToFeed: true
  },
  cm: {
    name: 'Cameroon',
    indexUrl: 'https://cap-sources.s3.amazonaws.com/cm-meteo-fr/rss.xml',
    indexKind: 'rss',
    // The drawn areas were not tested against towns, so they are not trusted. The area text can be wrong
    // too: one warning for the West had the area "Adamawa, East, Center and South".
    polygonSource: 'none',
    preferLanguage: 'fr',
    publisher: 'Cameroon National Meteorology Department',
    attribution: 'Cameroon National Meteorology Department, via its public CAP feed (public domain)',
    // As for `bw`, here and in the row below: the WMO register lists the exact index URL of each edition, and
    // the path prefix is the publisher check.
    allowedHosts: ['cap-sources.s3.amazonaws.com'],
    allowedPathPrefixes: ['/cm-meteo-fr/'],
    // Neither language is complete: in 2025 and 2026 a warning was in force in English only for 146 hours, and
    // in French only for 1,058 (read 2026-12-25). `matchTranslations` is left out: two pairs have equal times,
    // and one of them has the hazard code of another event. The register names a third feed, in Hausa
    // (`cm-meteo-ha`), which has held nothing since July 2022, so it is not read.
    languageName: 'French',
    languageFeeds: [
      {
        language: 'en',
        languageName: 'English',
        indexUrl: 'https://cap-sources.s3.amazonaws.com/cm-meteo-en/rss.xml',
        allowedPathPrefixes: ['/cm-meteo-en/']
      }
    ],
    // Public domain. Largest document 7 KB, longest ring 163 points and no stated request rate, so no window,
    // bound or rate is set.
    strictIndexShape: true,
    checkQuietLinkPath: true,
    // The area text can name other regions than the description does.
    descriptionAtStandard: true,
    // One of the 128 documents is a new warning that expired before it was sent (2025-05-17).
    discloseImpossibleExpiry: true,
    // In 4 of the 128 the text says "the next 24 hours" (or 12) and `expires` is 6.6 to 9.5 hours after `sent`
    // (2026-02-18, 02-21, 06-05 and 06-07). The server follows `expires`, so an empty list can hide a warning
    // that still holds.
    withholdAllClear:
      'The Cameroon National Meteorology Department ends some warnings in this feed hours before their own text does, so a warning can be missing here.'
  },
  eg: {
    name: 'Egypt',
    indexUrl: 'https://cap-sources.s3.amazonaws.com/eg-ema-en/rss.xml',
    indexKind: 'rss',
    // As for `cm`: not tested, so not trusted. The area text can be only "Most parts of Egypt".
    polygonSource: 'none',
    preferLanguage: 'en',
    publisher: 'Egyptian Meteorological Authority',
    attribution: 'Egyptian Meteorological Authority, via its public CAP feed (public domain)',
    allowedHosts: ['cap-sources.s3.amazonaws.com'],
    allowedPathPrefixes: ['/eg-ema-en/'],
    // A warning was in force in Arabic only for 350 hours of 2025 and 2026 (read 2026-12-25).
    // `matchTranslations` is left out: no pair has equal times, because each edition is typed by hand.
    languageName: 'English',
    languageFeeds: [
      {
        language: 'ar',
        languageName: 'Arabic',
        indexUrl: 'https://cap-sources.s3.amazonaws.com/eg-ema-ar/rss.xml',
        allowedPathPrefixes: ['/eg-ema-ar/']
      }
    ],
    // Public domain. 30 documents of 5 KB at most, longest ring 26 points and no stated request rate, so no
    // window, bound or rate is set. Some Arabic ones of January 2025 and
    // January 2026 have the summer label +03:00, so they ended one hour early. All since February 2026 have
    // +02:00.
    strictIndexShape: true,
    checkQuietLinkPath: true,
    // The area text is broad, and the description names the places and the days.
    descriptionAtStandard: true,
    // None of the 30 documents expired before it was sent. Set all the same: each edition is typed by hand, and
    // a warning with such a fault must be counted, not dropped without a word.
    discloseImpossibleExpiry: true,
    // The feed was silent from 2026-03-13 to 2026-07-30 and from 2026-08-12 to 2026-12-12, so its silence
    // does not show that nothing is in force.
    withholdAllClear:
      'The Egyptian Meteorological Authority sends few warnings through this feed, so a warning can be missing here.'
  },
  do: {
    name: 'Dominican Republic',
    indexUrl: 'https://cap-sources.s3.amazonaws.com/do-indomet-es/rss.xml',
    indexKind: 'rss',
    // The area is often another province than the one in the headline (104 of the 709 warnings that name one in
    // both, 1,760 documents of April 2025 to November 2026), so a drawn area must not decide that a warning is
    // elsewhere.
    polygonSource: 'none',
    preferLanguage: 'es',
    publisher: 'INDOMET',
    attribution: 'INDOMET (Instituto Dominicano de Meteorología), via its public CAP feed (public domain)',
    // INDOMET's own home page links to this index. As for `bw`, the folder is the publisher check.
    allowedHosts: ['cap-sources.s3.amazonaws.com'],
    allowedPathPrefixes: ['/do-indomet-es/'],
    // Public domain. Largest document 102 KB and no stated request rate, so no window, bound or rate is set.
    strictIndexShape: true,
    checkQuietLinkPath: true,
    // The description says what is expected; the area is only the name of a province, and can be the wrong one.
    descriptionAtStandard: true,
    // 3 of the 1,426 warnings expired before they were sent.
    discloseImpossibleExpiry: true,
    // The index holds 50 messages at most, and none much older than two weeks when it was last written: 50 of 8.8
    // days on 2026-12-16, and only the 7 of that day on 2026-12-31, after 38 days with none. Up to 47 warnings were
    // in force at one time, and some were valid for up to 61 days. By the limit of 50 alone, in 777 of the
    // 5,457 hours with a warning in force, one of them had already left the index; in 597 of those hours the
    // list had none at all (June and July 2026). All 1,426 warnings are about floods, rain or thunderstorms, so
    // the empty list says nothing about heat, wind or the sea.
    withholdAllClear:
      "INDOMET's list holds only its recent messages, 50 at most, almost all about floods and heavy rain, so a warning that is in force can be missing here (INDOMET's own site: https://indomet.gob.do).",
    // More than 10 warnings were in force in 2,230 of the 5,457 hours. Their texts are nearly equal, so the
    // place is the one fact that the count of the rest must not lose.
    nameAreasNotShown: true,
    // A Google alert can stand below this answer, and a warning in force can have left the index.
    scopeEmptyAnswerToFeed: true
  },
  dz: {
    name: 'Algeria',
    // The WMO register names this exact address. The list is the present state and not a history: the whole
    // list is written again near 05:00Z and 16:00Z, and between them when a warning changes (06:16Z on
    // 2026-12-29), and every entry then has a new identifier. Most evening warnings are for the next day.
    indexUrl: 'https://ametvigilance.meteo.dz/rss/rss_meteo_dz.xml',
    indexKind: 'atom',
    // Each warning draws one whole province, but the outline leaves out a town of it: Ziama Mansouria (12,642
    // people) is 0.5 km outside that of Jijel. The other 62 towns of the ten provinces warned on 2026-12-29 are
    // inside. One town is enough, because a drawn area must not decide that a warning is elsewhere.
    polygonSource: 'none',
    // Each document has the same warning in French, English and Arabic, with one end in all 16 documents read.
    preferLanguage: 'en',
    countLongerTranslation: true,
    publisher: 'Office National de la Météorologie',
    attribution: 'Office National de la Météorologie (Algeria), via its public CAP feed (CC BY 4.0)',
    allowedHosts: ['ametvigilance.meteo.dz'],
    allowedPathPrefixes: ['/CAPs/'],
    // The index of July 2024 had `http:` links. They are `https:` since September 2025, so `upgradeHttpLinks` is
    // off: should the old form come back, every warning counts as not loaded and the answer says so.
    // Largest document 21 KB, longest ring 315 points, 27 entries at most and no stated request rate, so no
    // window, bound or rate is set. An empty list has `id`, `updated` and `title` (copy of May 2025).
    strictIndexShape: true,
    // None of 70 index entries (2024 to 2026) expired before it was sent. Set all the same, as for `eg`: a
    // warning with such a fault must be counted, not dropped without a word.
    discloseImpossibleExpiry: true,
    // The service's own map is a web app whose data could not be read, and nothing in the list says that its
    // writer has stopped, so an empty list does not prove that no warning is in force.
    withholdAllClear:
      "This server could not compare this list with the Algerian weather office's own warning map (https://ametvigilance.meteo.dz), so a warning can be missing here.",
    scopeEmptyAnswerToFeed: true,
    // Google's API answers that it does not cover Algiers and Annaba (asked 2026-12-29), so this list hides none of
    // its alerts, and `GOOGLE_UNCONFIRMED_COUNTRIES` has no row for the country.
    // Up to 27 warnings were in the list, one for each province and period, and their texts differ only in the
    // place.
    nameAreasNotShown: true
  }
};

/** Whether a country (lowercase ISO 3166-1 alpha-2 code) has a national CAP feed. */
export function isNationalCapCountry(countryCode: string): boolean {
  return Object.prototype.hasOwnProperty.call(NATIONAL_CAP_FEEDS, countryCode);
}

/**
 * Whether a feed has an index age window: a positive finite `indexMaxAgeDays`. The one definition,
 * read by the service's parse options and by the renderer's trim copy, so the two cannot disagree.
 */
export function hasIndexWindow(feed: NationalCapFeed | undefined): boolean {
  const days = feed?.indexMaxAgeDays;
  return typeof days === 'number' && Number.isFinite(days) && days > 0;
}

/**
 * How many entries of a feed's index are read: its `maxIndexItems` when that is a positive safe
 * integer, else `MAX_INDEX_ITEMS`. The one definition, read by the service's parse options, by the
 * renderer's trim copy and by the source registry's request budget, so they cannot disagree.
 */
export function indexItemLimit(feed: NationalCapFeed | undefined): number {
  const limit = feed?.maxIndexItems;
  return typeof limit === 'number' && Number.isSafeInteger(limit) && limit > 0 ? limit : MAX_INDEX_ITEMS;
}

/**
 * The internal key of a language edition other than the main one, e.g. `tc/ht`. It names the
 * edition's caches, limiter and shared refresh, and appears in log lines. Both parts are the server's
 * own constants, and a country code holds no `/`, so no key can collide with another.
 */
function editionKey(countryCode: string, language: string): string {
  return `${countryCode}/${language}`;
}

/** The country code of an internal key: `tc` for both `tc` and `tc/ht`. Records carry this one. */
function countryOfKey(key: string): string {
  return key.split('/', 1)[0];
}

/** One language edition of a feed, ready to be read as a feed of its own. */
interface FeedEdition {
  key: string;
  languageName: string;
  feed: NationalCapFeed;
}

/** The editions of a feed with `languageFeeds`: the main feed first, then the others in table order. */
function feedEditions(countryCode: string, feed: NationalCapFeed): FeedEdition[] {
  const main = { key: countryCode, languageName: feed.languageName ?? feed.preferLanguage, feed };
  const others = (feed.languageFeeds ?? []).map(edition => ({
    key: editionKey(countryCode, edition.language),
    languageName: edition.languageName,
    feed: {
      ...feed,
      indexUrl: edition.indexUrl,
      // The folder is the publisher check on a shared host, so each edition accepts its own only.
      allowedPathPrefixes: edition.allowedPathPrefixes,
      preferLanguage: edition.language,
      languageFeeds: undefined
    }
  }));
  return [main, ...others];
}

/** The primary part of a language tag in lowercase: `ar` for `ar-BH`. `undefined` for no tag. */
function primaryLanguage(tag: string | undefined): string | undefined {
  return tag?.trim().toLowerCase().split(/[-_]/, 1)[0] || undefined;
}

/**
 * The language name a warning carries as `editionLanguage`: the name of the folder it was read from,
 * unless the document itself states another language. A message sent through the wrong folder must not
 * pass for a translation of one that it has nothing to do with, so it takes the name of the edition
 * whose language it states, or its own tag when the feed has no such edition.
 */
function statedEditionLanguage(warning: NationalCapWarning, edition: FeedEdition, editions: readonly FeedEdition[]): string {
  const stated = primaryLanguage(warning.language);
  if (stated === undefined || stated === primaryLanguage(edition.feed.preferLanguage)) {
    return edition.languageName;
  }
  const other = editions.find(candidate => primaryLanguage(candidate.feed.preferLanguage) === stated);
  return other?.languageName ?? warning.language ?? edition.languageName;
}

/** Copies of the warnings read from one edition, marked with the language they state and the feed they came from. */
function copiesOfEdition(warnings: readonly NationalCapWarning[], edition: FeedEdition, editions: readonly FeedEdition[]): NationalCapWarning[] {
  return warnings.map(warning => ({
    ...warning,
    editionLanguage: statedEditionLanguage(warning, edition, editions),
    sourceEdition: edition.languageName
  }));
}

/** Concurrent in-flight document/polygon fetches per refresh, for a feed that sets no fan-out. */
const DOCUMENT_FETCH_CONCURRENCY = 6;
/**
 * A feed's document and linked-polygon fan-out: its `documentFetchConcurrency` when that is a
 * positive safe integer, else `DOCUMENT_FETCH_CONCURRENCY`. A bad value (0, negative, fractional,
 * NaN) never means 0 runners, which would end the refresh with every entry unsettled.
 */
function fetchConcurrency(feed: NationalCapFeed): number {
  const value = feed.documentFetchConcurrency;
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
    ? value
    : DOCUMENT_FETCH_CONCURRENCY;
}
/**
 * How long a feed's documents are left alone after a refusal, in ms: its
 * `documentRefusalPauseMinutes` when that is a positive finite number, else 0, which means no pause.
 */
function documentPauseMs(feed: NationalCapFeed): number {
  const minutes = feed.documentRefusalPauseMinutes;
  return typeof minutes === 'number' && Number.isFinite(minutes) && minutes > 0 ? minutes * MINUTE_MS : 0;
}
/**
 * Whether the publisher limits how often this feed may be asked: a request rate, or a pause after a
 * refusal. The HTTP seam then never sends a request of the feed twice (`repeatOnReset`).
 */
export function isRationed(feed: NationalCapFeed): boolean {
  return documentPauseMs(feed) > 0 || (feed.requestsPerMinute ?? 0) > 0;
}
/** Whole-refresh budget, measured from refresh start. */
const REFRESH_DEADLINE_MS = 40_000;
/** Per-document/polygon request timeout ceiling (the index gets the full API timeout). */
const DOCUMENT_TIMEOUT_CEILING_MS = 10_000;
/** How long one refresh asks again for drawings over the usual size limit (`maxLargeOutlineBytes`). */
const LARGE_OUTLINE_PASS_MS = 12_000;
/** Concurrent fetches of such drawings, so at most this many times `maxLargeOutlineBytes` of raw text is in flight. */
const LARGE_OUTLINE_CONCURRENCY = 2;
/**
 * Most such drawings read for one refresh, and most kept, about 2 MB each and 12 MB at most. The list of a refresh holds
 * its drawings too, so this is the limit of both: the warnings beyond it stay at country level.
 */
export const LARGE_OUTLINE_CACHE_ENTRIES = 24;
/** One minute, for a feed's `documentRefusalPauseMinutes`. */
const MINUTE_MS = 60_000;
/** One day, for a feed's `indexMaxAgeDays` window. */
const DAY_MS = 86_400_000;

export interface NationalCapServiceConfig {
  timeout?: number;
  /** Feed map override — lets tests point URLs at fixtures without touching the real map. */
  feeds?: Record<string, NationalCapFeed>;
  /** Injectable clock, so read-time filtering is deterministic under test. */
  now?: () => Date;
  /** Injectable retry jitter (default `Math.random`), so backoff is deterministic under test. */
  backoffJitter?: () => number;
}

/**
 * One request-start limiter per feed, consulted before **every** request —
 * index, documents, polygons, and retries alike, not only document misses.
 * A feed that declares no rate limit is bounded only by the fan-out.
 *
 * A promise chain, so starts are serialised and spaced; no dependency.
 */
class FeedLimiter {
  private readonly minIntervalMs: number;
  private chain: Promise<void> = Promise.resolve();
  private lastStart = -Infinity;

  constructor(requestsPerMinute?: number) {
    this.minIntervalMs =
      requestsPerMinute && requestsPerMinute > 0 ? Math.ceil(60_000 / requestsPerMinute) : 0;
  }

  /** Resolves when the caller may start its request. */
  acquire(): Promise<void> {
    if (this.minIntervalMs === 0) {
      return Promise.resolve();
    }
    const next = this.chain.then(async () => {
      const wait = this.lastStart + this.minIntervalMs - Date.now();
      if (wait > 0) {
        await new Promise<void>(resolve => setTimeout(resolve, wait));
      }
      this.lastStart = Date.now();
    });
    // A rejected link must not poison the chain for later callers.
    this.chain = next.catch(() => undefined);
    return next;
  }
}

/** Minimal structural shape of an axios-style error, checked without `any`. */
interface AxiosLikeError {
  response?: { status: number };
  code?: string;
  message?: string;
}

/**
 * Structural guard rather than `axios.isAxiosError`: unit tests mock the
 * axios module down to `default.create`, so an imported helper or an
 * `AxiosError` class reference would be undefined there.
 */
function isAxiosLikeError(error: unknown): error is AxiosLikeError {
  return typeof error === 'object' && error !== null;
}

/** The index parsers' oversize sentence (`src/utils/capParse.ts`), mapped to the transport one. */
const INDEX_TOO_LARGE_SENTENCE = 'CAP document too large';

/**
 * The index parsers' fixed sentences (`src/utils/capParse.ts`). A caught message is logged as the
 * index warn's `reason` only when it equals one of these exactly; anything else logs
 * `'unclassified'`, so no library or upstream text reaches the log (G123).
 */
const INDEX_PARSER_SENTENCES: ReadonlySet<string> = new Set([
  INDEX_TOO_LARGE_SENTENCE,
  'Alert feed returned an unexpected shape',
  'CAP document contains a DOCTYPE declaration',
  'CAP document is not well-formed XML',
  'Alert feed index has an unexpected shape'
]);

/**
 * The errors `toFeedError` built for an oversize response body. A document fetch that fails with
 * one of these is `unusable` (a body arrived and was refused), not `unreachable`. Read only by
 * `loadDocument`; the index path ignores it. A mark rather than a subclass, so the error's class
 * and message (and every log line and lock that reads them) stay as they were.
 */
const oversizeFailures = new WeakSet<Error>();

/**
 * The errors `toFeedError` built for a definitive HTTP refusal: a 4xx status other than 429. A
 * document fetch that fails with one of these is `refused` — the publisher answered and said no —
 * not `unreachable`, which is kept for failures where no answer came (timeout, connection failure)
 * or the answer said "try later" (429, 5xx). Read only by `loadDocument`; the index path ignores
 * it. A mark rather than a subclass, like `oversizeFailures`, so the error's class and message stay
 * as they were.
 */
const refusedFailures = new WeakSet<Error>();

/**
 * The errors of a request that the publisher's limit stopped, on a feed that sets
 * `documentRefusalPauseMinutes`: a 429, and a request that the pause did not let start. Such a
 * request is never retried, and an index entry that fails with one counts in `limitedCount`. A mark,
 * like the two above, so that no decision reads a message (`isRetryable` does).
 */
const limitFailures = new WeakSet<Error>();
/** The part of `limitFailures` that was never sent: the pause stopped the request. */
const pausedRequests = new WeakSet<Error>();

/**
 * One document's outcome in a refresh, classified by which step failed — the fetch or the parse —
 * never by message text. `limited` is set when the publisher's request limit was the cause
 * (`limitFailures`), and `paused` when the request was not even sent (`pausedRequests`).
 */
type DocumentOutcome =
  | { kind: 'loaded'; warning: NationalCapWarning }
  | { kind: 'refused' }
  | { kind: 'unreachable'; limited: boolean; paused: boolean }
  | { kind: 'unusable' };

/**
 * The least room each document cache has, whatever `CACHE_MAX_SIZE` says: the shared one, and the one of a
 * feed that limits its requests (`documentCacheFor`). A cache smaller than a
 * feed's list loses documents before the list is complete, so a feed that limits its requests
 * (Argentina, up to 600 entries) would never be read in full.
 */
export const NATIONAL_CAP_DOCUMENT_CACHE_MIN_ENTRIES = 1000;

/** An empty document cache. The one place that sets its size. */
function newDocumentCache<T = unknown>(): Cache<T> {
  return new Cache(Math.max(CacheConfig.maxSize, NATIONAL_CAP_DOCUMENT_CACHE_MIN_ENTRIES));
}

export class NationalCapService {
  private client: AxiosInstance;
  /** The assembled list of each country or language edition. */
  private cache: Cache<unknown>;
  /**
   * Documents and linked polygons, apart from the lists so that a small `CACHE_MAX_SIZE` cannot evict them.
   * Shared by every feed that does not limit its requests. Read and written through `documentCacheFor`.
   */
  private documentCache: Cache<unknown>;
  /** The document cache of each feed that limits its requests, keyed as `limiters` is, made on first use. */
  private ownDocumentCaches = new Map<string, Cache<unknown>>();
  /** Drawings over the usual size limit, few and apart because each is large. Made on first use. */
  private largeOutlines: Cache<FetchedFrom<LargeOutline>> | undefined;
  /**
   * The linked files that were read again (`isReread`), by version and link, as many as documents. Apart from the drawings,
   * so the mark stays when a large one leaves the cache, or when the file has no usable ring and is asked for again.
   */
  private rereadMarks: Cache<FetchedFrom<true>> | undefined;
  private feeds: Record<string, NationalCapFeed>;
  private limiters = new Map<string, FeedLimiter>();
  /**
   * When each feed last refused a document with HTTP 429, in ms, keyed as `limiters` is. Written only
   * for a feed with `documentRefusalPauseMinutes`. It belongs to the feed and not to one request, on
   * purpose: the publisher counts every request from this address together.
   */
  private lastRefusal = new Map<string, number>();
  private inFlight = new Map<string, Promise<EditionRead>>();
  /**
   * The state of the refresh in flight per country, so a caller whose tool budget ends before the
   * refresh does can be answered with the view so far (`capBudgetSpent`). Not a promise map.
   */
  private progress = new Map<string, RefreshProgress>();
  /** Per edition key: the index that the next refresh reads in place of a request (`askAgainForDocuments`). */
  private keptIndexes = new Map<string, KeptIndex>();
  private now: () => Date;
  private backoffJitter: () => number;
  private documentTimeout: number;
  private maxIndexRetries = 3;

  constructor(config: NationalCapServiceConfig = {}) {
    const {
      timeout = CacheConfig.apiTimeoutMs,
      feeds = NATIONAL_CAP_FEEDS,
      now = () => new Date(),
      backoffJitter = Math.random
    } = config;

    this.feeds = feeds;
    this.now = now;
    this.backoffJitter = backoffJitter;
    this.documentTimeout = Math.min(timeout, DOCUMENT_TIMEOUT_CEILING_MS);
    this.cache = new Cache(CacheConfig.maxSize);
    this.documentCache = newDocumentCache();

    this.client = axios.create({
      timeout,
      headers: {
        'Accept':
          'application/xml, text/xml, application/rss+xml, application/atom+xml;q=0.9, */*;q=0.5',
        'User-Agent': getUserAgent()
      },
      responseType: 'text',
      // A 3xx is an error, never followed: a redirect off an allowlisted host
      // would defeat the allowlist entirely.
      maxRedirects: 0,
      // Refused at the transport; the post-read byte check in `parseXml` is
      // the second line of defence. `maxBodyLength` is request-side and set
      // only for symmetry.
      maxContentLength: MAX_DOCUMENT_BYTES,
      maxBodyLength: MAX_DOCUMENT_BYTES,
      adapter: withRequestDeadline(),
    });
  }

  /** The limiter for a feed, created on first use. */
  private limiterFor(countryCode: string, feed: NationalCapFeed): FeedLimiter {
    let limiter = this.limiters.get(countryCode);
    if (!limiter) {
      limiter = new FeedLimiter(feed.requestsPerMinute);
      this.limiters.set(countryCode, limiter);
    }
    return limiter;
  }

  /**
   * The cache for a feed's documents and linked polygons. A feed with `documentRefusalPauseMinutes` has
   * one of its own, created on first use, so that the documents of other feeds cannot push its own out.
   * Every other feed shares one. Call it only where the cache is on, so that none is made when it is off.
   */
  private documentCacheFor(countryCode: string, feed: NationalCapFeed): Cache<unknown> {
    if (documentPauseMs(feed) === 0) {
      return this.documentCache;
    }
    let own = this.ownDocumentCaches.get(countryCode);
    if (!own) {
      own = newDocumentCache();
      this.ownDocumentCaches.set(countryCode, own);
    }
    return own;
  }

  /**
   * Map a request failure to a fixed message naming the publisher. Never
   * includes a URL, a body, or a raw axios error.
   */
  private toFeedError(error: unknown, feed: NationalCapFeed): Error {
    if (isAxiosLikeError(error)) {
      // Checked *before* the `response` branch: an oversize-body rejection
      // carries no `response` at all, so testing `error.response` first would
      // misclassify it as a connection failure.
      if (
        error.code === 'ERR_BAD_RESPONSE' &&
        /maxContentLength/.test(error.message ?? '')
      ) {
        const oversize = new Error(`${feed.publisher} alert feed response too large`);
        oversizeFailures.add(oversize);
        return oversize;
      }

      if (error.response) {
        const status = error.response.status;
        if (status === 429) {
          return new Error(`${feed.publisher} alert feed rate limit exceeded`);
        }
        if (status >= 500) {
          return new Error(`${feed.publisher} alert feed server error (status ${status})`);
        }
        const failure = new Error(`${feed.publisher} alert feed returned status ${status}`);
        if (status >= 400 && status < 500) {
          refusedFailures.add(failure);
        }
        return failure;
      }

      if (
        error.code === 'ECONNABORTED' ||
        error.code === 'ETIMEDOUT' ||
        error.code === 'ERR_CANCELED'
      ) {
        return new Error(`${feed.publisher} alert feed request timed out`);
      }

      // Not in isRetryable on purpose: every connection code fails fast, like ENOTFOUND.
      if (isConnectionFailureCode(error.code)) {
        return new Error(`Unable to connect to the ${feed.publisher} alert feed`);
      }
    }

    return new Error(`Unknown error occurred while contacting the ${feed.publisher} alert feed`);
  }

  /**
   * Whether a mapped failure is worth retrying: a rate limit or a 5xx.
   *
   * Not a timeout: it has exhausted either its own deadline (API_TIMEOUT_MS,
   * 30 s by default; 10 s for a document) or the enclosing tool call's
   * remaining budget (`toolBudget.ts`). Either way a retry would answer after
   * the caller has given up — the v1.34.2 rule for NOAA and Open-Meteo, which
   * MeteoAlarm and GeoMet follow. Not a connection failure either: those fail
   * fast (see `toFeedError`).
   */
  private isRetryable(error: Error): boolean {
    const message = error.message;
    return message.includes('rate limit') || message.includes('server error');
  }

  /**
   * The parse options for a feed's index: the lower bound of its age window, read from the injected
   * clock, its size bound, its item limit, and whether its index shape is strict. A feed with no positive finite
   * `indexMaxAgeDays` has no window, one with no `maxDocumentBytes` gets the parser's default, and
   * one without `strictIndexShape: true` is not strict, so IN/PH/MX parse exactly as before.
   * A strict feed also gets `quietLinkHosts`, the hosts its member-less RSS channel `link` may name
   * (`allowedHosts` plus `quietIndexLinkHosts`); a feed that is not strict gets none. With
   * `checkQuietLinkPath` it also gets `quietLinkPathPrefixes`, its own `allowedPathPrefixes`. The key
   * is absent for every other feed, so only the link's host is checked there.
   * Every feed asks for `reportUnquietEnvelope`, which changes no entry and only reports (`parseIndex`).
   * Every feed asks for `reportUnknownMembers` too, on both return paths: a strict or windowed parse
   * then counts an unrecognised structured envelope member (`unknownMemberCount`), and a loose parse
   * (PH, the IN RSS index) ignores the option. MX takes the path that is not strict.
   * Synchronous: callers compute it after the index `await` and pass it straight to `parseCapIndex`.
   */
  private indexOptions(feed: NationalCapFeed): {
    notBeforeMs?: number;
    maxBytes?: number;
    strict?: boolean;
    quietLinkHosts?: string[];
    quietLinkPathPrefixes?: string[];
    reportUnquietEnvelope: true;
    reportUnknownMembers: true;
    maxItems: number;
  } {
    const notBeforeMs = hasIndexWindow(feed)
      ? this.now().getTime() - (feed.indexMaxAgeDays as number) * DAY_MS
      : undefined;
    if (feed.strictIndexShape !== true) {
      return {
        notBeforeMs,
        maxBytes: feed.maxDocumentBytes,
        strict: false,
        reportUnquietEnvelope: true,
        reportUnknownMembers: true,
        maxItems: indexItemLimit(feed)
      };
    }
    return {
      notBeforeMs,
      maxBytes: feed.maxDocumentBytes,
      strict: true,
      quietLinkHosts: [...feed.allowedHosts, ...(feed.quietIndexLinkHosts ?? [])],
      ...(feed.checkQuietLinkPath === true ? { quietLinkPathPrefixes: feed.allowedPathPrefixes } : {}),
      reportUnquietEnvelope: true,
      reportUnknownMembers: true,
      maxItems: indexItemLimit(feed)
    };
  }

  /**
   * Parse one index body: the SACHET HTML reader when the feed sets `htmlIndexFallback: 'sachet'`
   * and the body is HTML, else `parseCapIndex` with the feed's options exactly as without the field.
   * `unpaired` counts the index members neither branch could list: on the HTML branch the entry
   * links the reader could not read, on the RSS or Atom branch the non-element members a strict or
   * windowed parse counted (`nonElementCount`, else 0). `unknownMembers` is separate: the
   * unrecognised structured envelope members a strict or windowed RSS or Atom parse counted
   * (`unknownMemberCount`, else 0; always 0 on the HTML branch). It is not folded into `unpaired`,
   * because the two warn under different reasons (G123). `html` says which branch ran. Synchronous, and called right after the
   * index `await` with none between, so the `indexOptions` clock read happens with the parse (G20).
   *
   * `unquietEnvelope` says a strict or windowed RSS or Atom parse kept members under an envelope its
   * own quiet rule refuses (`parseCapIndex`'s `reportUnquietEnvelope`); always `false` on the HTML
   * branch and on a loose parse. It refuses nothing here: the service judges it against the active
   * view at read time (`refusesEmptyView`).
   *
   * A parse failure throws a fixed sentence naming the feed's publisher, never an empty list (G4):
   * the parser's `CAP document too large` becomes `<publisher> alert feed response too large` (the
   * sentence `toFeedError` gives a transport oversize, so one condition has one text), and any other
   * throw becomes `<publisher> alert feed index has an unexpected shape`. One warn records the
   * parser's sentence as `reason` when it is one of the parser's fixed sentences, else
   * `'unclassified'`, so no library or upstream text reaches the log (G123).
   */
  private parseIndex(
    body: string,
    feed: NationalCapFeed,
    countryCode: string
  ): {
    entries: CapIndexEntry[];
    trimmed: boolean;
    unpaired: number;
    unknownMembers: number;
    html: boolean;
    unquietEnvelope: boolean;
  } {
    try {
      if (feed.htmlIndexFallback === 'sachet' && isHtmlIndexBody(body)) {
        const { entries, trimmed, unpaired } = parseSachetHtmlIndex(body, {
          indexUrl: feed.indexUrl,
          maxBytes: feed.maxDocumentBytes,
          allowedHosts: feed.allowedHosts,
          allowedPathPrefixes: feed.allowedPathPrefixes
        });
        return { entries, trimmed, unpaired, unknownMembers: 0, html: true, unquietEnvelope: false };
      }
      const { entries, trimmed, nonElementCount, unquietEnvelope, unknownMemberCount } = parseCapIndex(
        body,
        feed.indexKind,
        this.indexOptions(feed)
      );
      return {
        entries,
        trimmed,
        unpaired: nonElementCount ?? 0,
        unknownMembers: unknownMemberCount ?? 0,
        html: false,
        unquietEnvelope: unquietEnvelope === true
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : undefined;
      const reason =
        message !== undefined && INDEX_PARSER_SENTENCES.has(message) ? message : 'unclassified';
      logger.warn('National CAP index unusable', {
        country: countryCode,
        reason,
        securityEvent: true
      });
      const failure = new Error(
        message === INDEX_TOO_LARGE_SENTENCE
          ? `${feed.publisher} alert feed response too large`
          : `${feed.publisher} alert feed index has an unexpected shape`
      );
      markLogged(failure);
      throw failure;
    }
  }

  /**
   * One limited GET returning the response body as text. A feed with `maxDocumentBytes` raises the
   * client's transport bound for its own requests; with none, the request config carries only the
   * timeout and the signal, so the client's default bound applies. A feed with `repairLatin1Bytes` gets
   * the body as bytes and decodes them here; no other feed's request has that key, and a body that is
   * already text is used as it is.
   *
   * `maxBytes` takes the place of the feed's own bound for one request (`loadLargeOutline`).
   *
   * `isDocument` is set for a document or a linked polygon and never for the index. On a feed with
   * `documentRefusalPauseMinutes` such a request is not sent during the pause, and its 429 starts the
   * pause again. The pause is read after the limiter's wait with no `await` before the request, so a
   * refusal that arrives during the wait stops it (G20). A proxy that refuses the tunnel is not the
   * publisher, whatever its status, so it starts no pause (G266).
   */
  private async fetchText(
    url: string,
    countryCode: string,
    feed: NationalCapFeed,
    options: { timeout?: number | (() => number); signal?: AbortSignal; isDocument?: boolean; maxBytes?: number } = {}
  ): Promise<string> {
    const maxBytes = options.maxBytes ?? feed.maxDocumentBytes;
    const pauseMs = options.isDocument === true ? documentPauseMs(feed) : 0;
    await this.limiterFor(countryCode, feed).acquire();
    if (pauseMs > 0 && this.inRefusalPause(countryCode, pauseMs)) {
      const paused = new Error(`${feed.publisher} alert feed not asked during the pause after a refusal`);
      limitFailures.add(paused);
      pausedRequests.add(paused);
      throw paused;
    }
    // A function reads the clock here, after the wait above and with no `await` before the request. It can throw.
    const timeout = typeof options.timeout === 'function' ? options.timeout() : options.timeout;
    try {
      const repairs = feed.repairLatin1Bytes === true;
      const response = await this.client.get<unknown>(url, {
        timeout,
        signal: options.signal,
        ...(maxBytes !== undefined
          ? { maxContentLength: maxBytes, maxBodyLength: maxBytes }
          : {}),
        ...(repairs ? { responseType: 'arraybuffer' as const } : {}),
        ...(isRationed(feed) ? { repeatOnReset: false } : {})
      });
      if (repairs && response.data instanceof Uint8Array) {
        return decodeUtf8WithLatin1Bytes(response.data);
      }
      return typeof response.data === 'string' ? response.data : String(response.data);
    } catch (error) {
      const response = pauseMs > 0 && isAxiosLikeError(error) ? error.response : undefined;
      if (response && isRefusedTunnel(response)) {
        throw new Error(`Unable to connect to the ${feed.publisher} alert feed`);
      }
      const mapped = this.toFeedError(error, feed);
      if (response?.status === 429) {
        this.lastRefusal.set(countryCode, this.now().getTime());
        limitFailures.add(mapped);
      }
      throw mapped;
    }
  }

  /**
   * Whether the feed refused a document less than `pauseMs` ago. A clock that was set back to before
   * the refusal ends the pause, so it can never last longer than its length. A pause that has ended
   * is forgotten here, so a later change of the clock does not bring it back.
   */
  private inRefusalPause(countryCode: string, pauseMs: number): boolean {
    const refusedAt = this.lastRefusal.get(countryCode);
    if (refusedAt === undefined) {
      return false;
    }
    const elapsed = this.now().getTime() - refusedAt;
    if (elapsed >= 0 && elapsed < pauseMs) {
      return true;
    }
    this.lastRefusal.delete(countryCode);
    return false;
  }

  /**
   * The index fetch, with MeteoAlarm-style backoff on a rate limit or a 5xx.
   *
   * `signal` is the refresh's abort signal. Once the refresh deadline has
   * passed, the in-flight GET is cancelled and no further attempt starts, so
   * nothing keeps fetching after the caller has its answer — even when
   * API_TIMEOUT_MS is longer than the 40 s refresh deadline. `getIndex`, the
   * diagnostic path, has no refresh deadline and passes none.
   *
   * A backoff the tool budget cannot fit is not taken, and neither is one whose sleep would reach
   * the refresh's own deadline (`refreshRemainingMs`, the refresh's 40 s clock): the ladder then
   * ends with the mapped error it holds. A shorter backoff is taken, and a retry that then hangs
   * ends at the refresh deadline with the timeout error. The refresh clock is read again when the
   * backoff wakes: after an event-loop stall the wake can run before the already-due deadline
   * callback, and no retry request may start after the deadline.
   *
   * `onRetryRead` is called when an attempt after the first returns the index, so the refresh can
   * tell a retry-read index from a first-attempt one.
   */
  private async fetchIndex(
    countryCode: string,
    feed: NationalCapFeed,
    signal?: AbortSignal,
    retries = 0,
    refreshRemainingMs?: () => number,
    onRetryRead?: () => void
  ): Promise<string> {
    try {
      const xml = await this.fetchText(feed.indexUrl, countryCode, feed, { signal });
      if (retries > 0) {
        onRetryRead?.();
      }
      return xml;
    } catch (error) {
      const mapped = error as Error;
      if (retries < this.maxIndexRetries && this.isRetryable(mapped) && !signal?.aborted) {
        const baseDelay = Math.pow(2, retries) * 1000;
        const delay = baseDelay * (0.5 + this.backoffJitter() * 0.5);
        if (!backoffFitsToolBudget(delay)) throw mapped;
        // Inside a tool call only: outside one, today's ladder (and its refresh timeout) is unchanged.
        if (
          refreshRemainingMs &&
          remainingToolBudgetMs() !== undefined &&
          refreshRemainingMs() <= delay
        ) {
          throw mapped;
        }
        await new Promise<void>(resolve => setTimeout(resolve, delay));
        // Synchronous with the wake: the deadline callback may still be queued behind this timer.
        if (signal?.aborted || (refreshRemainingMs && refreshRemainingMs() <= 0)) {
          throw mapped;
        }
        return this.fetchIndex(
          countryCode,
          feed,
          signal,
          retries + 1,
          refreshRemainingMs,
          onRetryRead
        );
      }
      throw mapped;
    }
  }

  /**
   * A document/polygon fetch: one retry on a rate limit or a 5xx; none on a timeout, 4xx or 3xx. On a
   * feed with `documentRefusalPauseMinutes` a rate limit is not retried (`limitFailures`).
   */
  private async fetchDocument(
    url: string,
    countryCode: string,
    feed: NationalCapFeed,
    signal: AbortSignal
  ): Promise<string> {
    try {
      return await this.fetchText(url, countryCode, feed, {
        timeout: this.documentTimeout,
        signal,
        isDocument: true
      });
    } catch (error) {
      const mapped = error as Error;
      if (limitFailures.has(mapped)) {
        throw mapped;
      }
      if (this.isRetryable(mapped) && !signal.aborted) {
        return this.fetchText(url, countryCode, feed, {
          timeout: this.documentTimeout,
          signal,
          isDocument: true
        });
      }
      throw mapped;
    }
  }

  /**
   * The one injective cache-version token for a document/polygon. Both parts
   * are untrusted strings that routinely contain `:`, and
   * `Cache.generateKey` joins components with an unescaped `:` — passing them
   * as two adjacent components would let `('thread:2026-08-23T00', '00:00Z')`
   * and `('thread', '2026-08-23T00:00:00Z')` collide.
   */
  private versionToken(entry: NormalizedCapIndexEntry): string {
    return JSON.stringify([entry.identifier, indexStamp(entry)]);
  }

  /**
   * How long an entry's document and linked polygon are kept. The index stamp is what makes a
   * changed document a new cache entry. With no stamp a change at the same address cannot be seen,
   * so the body is read again after the alerts TTL. A stamp that cannot be read as a date still
   * names a version, because it is part of the key.
   *
   * A feed with `utcStampedAs` keeps the long TTL. With no index stamp, only a read soon after the
   * issue can prove that a document's times are mislabelled. A later read would lose the correction
   * and show the warning past its true end.
   */
  private documentTtl(entry: NormalizedCapIndexEntry, feed: NationalCapFeed): number {
    return indexStamp(entry) === '' && feed.utcStampedAs === undefined
      ? CacheConfig.ttl.alerts
      : CacheConfig.ttl.capDocument;
  }

  /**
   * Fetch, parse and normalise one feed index. Uncached and un-deduped —
   * exposed for the live integration smoke and for diagnostics, deliberately
   * not on the `getWarnings` path.
   *
   * `dropped` counts the entries normalisation dropped plus the index members `parseIndex` could
   * not list (`unpaired`): on the HTML branch the entry links the reader could not read, on the RSS
   * or Atom branch the non-element members of a strict or windowed index; plus that index's
   * unrecognised structured envelope members (`unknownMembers`). Like the rest, it logs no warn
   * here. `indexFormat: 'html'`
   * is present only when the body was read as HTML (`htmlIndexFallback`); on an RSS or Atom body
   * the key is absent.
   *
   * A body that cannot be parsed throws the same publisher-named sentence a refresh does
   * (`parseIndex`).
   */
  async getIndex(countryCode: string): Promise<{
    entries: NormalizedCapIndexEntry[];
    trimmed: boolean;
    dropped: number;
    indexFormat?: 'html';
  }> {
    const feed = this.feeds[countryCode];
    if (!feed) {
      throw new Error(`No national CAP feed for country code "${countryCode}"`);
    }
    const body = await this.fetchIndex(countryCode, feed);
    // The same dispatch and window `refresh` applies, so the live smoke sees what a refresh reads.
    const { entries, trimmed, unpaired, unknownMembers, html } = this.parseIndex(body, feed, countryCode);
    const normalized = normalizeIndexEntries(entries);
    return {
      entries: normalized.entries,
      trimmed,
      dropped: normalized.dropped + unpaired + unknownMembers,
      ...(html ? { indexFormat: 'html' as const } : {})
    };
  }

  /**
   * Current warnings for a national CAP country.
   *
   * The cached set is the complete, **unfiltered** assembly; the returned
   * view is always filtered against `now`, cached or fresh.
   * `polygonUnavailableCount` is derived over that returned view on every
   * call and never cached — a refresh-time count rendered over a re-filtered
   * list could contradict the block beneath it.
   *
   * @throws {Error} If the country has no feed, or the index request fails, or the index body
   *   cannot be parsed (`<publisher> alert feed index has an unexpected shape`, or
   *   `<publisher> alert feed response too large` for an oversize body). The unexpected-shape
   *   sentence also covers a view that is empty at read time (no active warning, nothing counted
   *   unavailable, index not trimmed) under an index envelope that was not quiet: an empty answer
   *   from a feed whose envelope failed its quiet check is not an all-clear (`refusesEmptyView`).
   *   For a feed with `languageFeeds`, only when every edition failed, and then with the main feed's
   *   error; an edition that failed beside one that was read is named in `unreadLanguages`.
   *
   * `earlierLists` is for a caller that asks more than once in one call (`get_weather_summary`): the last list of each
   * language edition, filled here. What is still in force of the list of an edition that now failed is in `earlierRead`.
   * It is no cache: it is read only after the feed was asked and failed, and it saves no request. A feed read in one
   * language ignores it.
   */
  async getWarnings(countryCode: string, earlierLists?: EarlierLists): Promise<NationalCapResult> {
    const feed = this.feeds[countryCode];
    if (!feed) {
      throw new Error(`No national CAP feed for country code "${countryCode}"`);
    }
    if (!feed.languageFeeds?.length) {
      const { result, list } = await this.readEdition(countryCode, feed).catch((error: unknown) => {
        throw noteRefused(error, documents => rememberRefused(countryCode, error, documents));
      });
      const readAt = this.now();
      completions.set(result, {
        remember: documents => rememberList(countryCode, list, documents, feed.utcStampedAs),
        complete: (documents, only) => {
          const filled = this.filledRead(countryCode, feed, list, documents, readAt, only);
          return filled && { read: filled.read.result, count: filled.added.length, added: filled.added };
        }
      });
      return result;
    }
    const editions = feedEditions(countryCode, feed);
    // All are started in one synchronous run, and joined only when all have settled.
    const outcomes = await Promise.allSettled(
      editions.map(edition => this.readEdition(edition.key, edition.feed))
    );
    const remember = (documents: KeptDocuments): void => editions.forEach(({ key, feed: { utcStampedAs } }, index) => {
      const outcome = outcomes[index];
      if (outcome.status === 'fulfilled') {
        rememberList(key, outcome.value.list, documents, utcStampedAs);
      } else {
        rememberRefused(key, outcome.reason, documents);
      }
    });
    let joined: NationalCapResult;
    try {
      joined = this.joinEditions(editions, outcomes, this.now());
    } catch (error) {
      throw noteRefused(error, remember);
    }
    outcomes.forEach((outcome, index) => {
      if (outcome.status === 'rejected') {
        logger.warn('National CAP language edition not read', {
          country: editions[index].key,
          reason: fixedFailureReason(outcome.reason, editions[index].feed),
          securityEvent: true
        });
      }
    });
    const result = this.withEarlierRead(joined, editions, outcomes, earlierLists);
    // A copy: another try of the caller changes its own map
    const listsNow: EarlierLists = new Map(earlierLists);
    const readAt = this.now();
    completions.set(result, {
      remember,
      complete: (documents, only) => this.fillEditions(editions, outcomes, listsNow, documents, readAt, only)
    });
    return result;
  }

  /** `joined` with what an edition that failed now gave to an earlier read of the same caller (`earlierWarnings`). */
  private withEarlierRead(
    joined: NationalCapResult,
    editions: FeedEdition[],
    outcomes: PromiseSettledResult<EditionRead>[],
    earlierLists: EarlierLists | undefined
  ): NationalCapResult {
    const earlierRead = earlierLists ? this.earlierWarnings(editions, outcomes, earlierLists) : [];
    return earlierRead.length > 0 ? { ...joined, earlierRead } : joined;
  }

  /**
   * The second read of `withKeptDocuments` for a feed with several languages. Each edition is filled by itself. One that
   * failed now is filled in its last list, so that `earlierRead` is made from the filled list. One that cannot be filled,
   * or whose filled view would be refused, keeps what it read, without what is over at this instant, and adds nothing to
   * the count. No list of an earlier try gets past `withoutEnded`: what `earlierRead` has without the completion and
   * lacks with it is in `over`, apart from the warnings in force. So `only.isShown` counts for the editions read now alone.
   */
  private fillEditions(
    editions: FeedEdition[],
    outcomes: PromiseSettledResult<EditionRead>[],
    earlierLists: EarlierLists,
    documents: KeptDocuments,
    readAt: Date,
    only?: KeptSelection
  ): CompletedRead | undefined {
    const filledLists: EarlierLists = new Map(earlierLists);
    const addedTo = new Map<string, number>();
    const added: KeptDocument[] = [];
    const filledOutcomes = outcomes.map((outcome, index): PromiseSettledResult<EditionRead> => {
      const { key, feed } = editions[index];
      const list = outcome.status === 'fulfilled' ? outcome.value.list : earlierLists.get(key);
      const own = only && { ...only, isShown: outcome.status === 'fulfilled' ? only.isShown : () => false };
      const filled = list && this.filledRead(key, feed, list, documents, readAt, own);
      if (!filled) {
        // Nothing to add, but a warning of this edition can have ended since its read. Its list of an earlier try too:
        // `earlierRead` is made from it
        const now = this.now();
        const standing = list && withoutEnded(list, readAt, documents.endings.get(key) ?? [], now, own);
        if (standing) {
          filledLists.set(key, standing);
        }
        if (outcome.status === 'rejected' || !standing) {
          return outcome;
        }
        return { status: 'fulfilled', value: { list: standing, result: viewAt(standing, now, feed) } };
      }
      added.push(...filled.added.map(({ id, warning }) => ({ id, warning: { ...warning, sourceEdition: editions[index].languageName } })));
      addedTo.set(editions[index].languageName, filled.added.length);
      filledLists.set(key, filled.read.list);
      return outcome.status === 'fulfilled' ? { status: 'fulfilled', value: filled.read } : outcome;
    });
    if (added.length === 0) {
      return undefined;
    }
    const joined = this.joinEditions(editions, filledOutcomes, this.now());
    const asRead = this.earlierWarnings(editions, outcomes, new Map(earlierLists));
    const completed = this.earlierWarnings(editions, filledOutcomes, filledLists);
    const earlierRead = asRead.concat(completed.filter(({ language }) => !asRead.some(entry => entry.language === language)))
      .map(({ language }): EarlierEditionRead => {
        const warnings = completed.find(entry => entry.language === language)?.warnings ?? [];
        const before = asRead.find(entry => entry.language === language)?.warnings ?? [];
        let at = 0;
        const over = before.flatMap(warning => {
          const index = warnings.findIndex(standing => isSameMessage(standing, warning));
          at = index < 0 ? at : index + 1;
          return index < 0 ? [{ at, warning }] : [];
        });
        return { language, warnings, added: addedTo.get(language) ?? 0, ...(over.length > 0 && { over }) };
      });
    return { read: earlierRead.length > 0 ? { ...joined, earlierRead } : joined, count: added.length, added };
  }

  /**
   * One edition with the documents that this read lacks and an earlier one had (`fillFromKept`), and which those are.
   * Undefined when there is none, or when the view would be refused (`refusesEmptyView`). `readAt` is the time of the read,
   * and the view is that of now, without what is known to be over (`withoutEnded`). No request and no log line.
   */
  private filledRead(
    editionKey: string,
    feed: NationalCapFeed,
    list: CachedList,
    documents: KeptDocuments,
    readAt: Date,
    only?: KeptSelection
  ): { read: EditionRead; added: readonly KeptDocument[] } | undefined {
    const now = this.now();
    const filled = fillFromKept(editionKey, list, documents, now, only);
    if (!filled) {
      return undefined;
    }
    const standing = withoutEnded(filled.list, readAt, documents.endings.get(editionKey) ?? [], now, only);
    const result = viewAt(standing, now, feed);
    return refusesEmptyView(standing, result.warnings, result.unavailableCount)
      ? undefined
      : { read: { result, list: standing }, added: filled.added };
  }

  /**
   * Join the settled reads of a feed's language editions, in edition order. Nothing is filtered here:
   * each edition's lifecycle filter has run over its own messages only, so an `Update` or `Cancel`
   * cannot retire a message of another language. Each warning is a copy, so `editionLanguage` never
   * reaches a cached record. The messages marked as a test are judged here, all at `now`, because an edition that was
   * read first can hold one that has ended since. What an edition gave to an earlier read is not joined here (`earlierWarnings`).
   */
  private joinEditions(
    editions: FeedEdition[],
    outcomes: PromiseSettledResult<EditionRead>[],
    now: Date
  ): NationalCapResult {
    const [main] = outcomes;
    if (main.status === 'rejected' && outcomes.every(outcome => outcome.status === 'rejected')) {
      // The main feed's error whichever edition failed first, so the text does not depend on timing.
      throw main.reason;
    }

    const warnings: NationalCapWarning[] = [];
    const testMessages: NationalCapWarning[] = [];
    const documentOutcomes = { loaded: 0, unusable: 0, refused: 0, unreachable: 0, unsettled: 0 };
    const unreadLanguages: string[] = [];
    let unavailableCount = 0;
    let polygonUnavailableCount = 0;
    let limitedCount = 0;
    let uncertainEndCount = 0;
    let indexTrimmed = false;

    outcomes.forEach((outcome, index) => {
      if (outcome.status === 'rejected') {
        unreadLanguages.push(editions[index].languageName);
        return;
      }
      const { result, list } = outcome.value;
      warnings.push(...copiesOfEdition(result.warnings, editions[index], editions));
      testMessages.push(...testMessagesInForce(list.warnings, now));
      unavailableCount += result.unavailableCount;
      polygonUnavailableCount += result.polygonUnavailableCount;
      limitedCount += result.limitedCount ?? 0;
      uncertainEndCount += result.uncertainEndCount ?? 0;
      // A trimmed index in one language can have lost a warning, so it holds for the whole answer.
      indexTrimmed = indexTrimmed || result.indexTrimmed;
      documentOutcomes.loaded += result.documentOutcomes?.loaded ?? 0;
      documentOutcomes.unusable += result.documentOutcomes?.unusable ?? 0;
      documentOutcomes.refused += result.documentOutcomes?.refused ?? 0;
      documentOutcomes.unreachable += result.documentOutcomes?.unreachable ?? 0;
      documentOutcomes.unsettled += result.documentOutcomes?.unsettled ?? 0;
    });

    return {
      warnings,
      unavailableCount,
      polygonUnavailableCount,
      indexTrimmed,
      documentOutcomes,
      ...(limitedCount > 0 ? { limitedCount } : {}),
      ...(uncertainEndCount > 0 ? { uncertainEndCount } : {}),
      ...(testMessages.length > 0 ? { testMessages } : {}),
      ...(unreadLanguages.length > 0 ? { unreadLanguages } : {})
    };
  }

  /**
   * Keep the list of each edition that was read, and give what is in force now of the kept list of one that was not.
   * The last read of an edition counts, also when it had fewer warnings than the one before. The kept list is the
   * unfiltered one, so an end, a `Cancel` or an `Update` inside it is judged at this instant (G6). Each caller fills its
   * own map after its own wait, never the shared refresh (G43, G195).
   */
  private earlierWarnings(
    editions: FeedEdition[],
    outcomes: PromiseSettledResult<EditionRead>[],
    earlierLists: EarlierLists
  ): NonNullable<NationalCapResult['earlierRead']> {
    return editions.flatMap((edition, index) => {
      const outcome = outcomes[index];
      if (outcome.status === 'fulfilled') {
        earlierLists.set(edition.key, outcome.value.list);
        return [];
      }
      const list = earlierLists.get(edition.key);
      const inForce = list ? filterActiveCapWarnings(list.warnings, this.now()) : [];
      return inForce.length > 0
        ? [{ language: edition.languageName, warnings: copiesOfEdition(inForce, edition, editions) }]
        : [];
    });
  }

  /**
   * Make the next `getWarnings` of this country ask for the documents that could not be reached, in place of
   * giving the kept list with the same gap. For `get_weather_summary`, which asks twice in one call. Nothing is
   * requested here. The next refresh reads the kept index and the kept documents, so only the missing ones are
   * requested, under the feed's own rate and pauses, and of a rationed feed (`isRationed`) no document that was refused
   * or unusable. The new list ends when the forgotten one would have, so
   * the index is never used for longer. A list with no gap, or with only entries that the publisher's request
   * limit kept back, stays, and so does one with only refused or unusable documents when the feed is rationed.
   * With the cache off there is no kept list, and the next read asks for everything again.
   */
  askAgainForDocuments(countryCode: string): void {
    const feed = this.feeds[countryCode];
    if (!feed || !CacheConfig.enabled) {
      return;
    }
    for (const { key } of feedEditions(countryCode, feed)) {
      const listKey = listKeyFor(key);
      const list = this.cache.get(listKey) as CachedList | undefined;
      if (list?.keptIndex) {
        this.cache.delete(listKey);
        this.keptIndexes.set(key, list.keptIndex);
      }
    }
  }

  /**
   * Read one feed, or one language edition of a feed, under its internal key: from the list cache,
   * or by joining or starting its shared refresh. `countryCode` is the key (`editionKey`), which is
   * the plain country code for a main feed.
   */
  private async readEdition(countryCode: string, feed: NationalCapFeed): Promise<EditionRead> {
    const listKey = Cache.generateKey('nationalcap', 'list', countryCode);
    if (CacheConfig.enabled) {
      const cached = this.cache.get(listKey) as CachedList | undefined;
      if (cached) {
        logger.info('National CAP cache hit', { country: countryCode });
        const now = this.now();
        // A list that was usable when cached can be refused once its last warning expires inside
        // the TTL (`refusesEmptyView`). Evict it before `readView` throws, so the next call reads
        // the index again rather than replaying the refusal for the rest of the TTL; a refused
        // list is never kept, on this path or the refresh's.
        if (
          refusesEmptyView(
            cached,
            filterActiveCapWarnings(cached.warnings, now),
            unavailableAt(cached, now, feed)
          )
        ) {
          this.cache.delete(listKey);
        }
        return this.readView(cached, now, countryCode, feed);
      }
    }

    // Join a refresh already running for this country rather than racing it. The refresh runs on
    // a budget of its own and to its own 40 s deadline (`sharedPull.ts`); each caller waits for it
    // no longer than its own tool budget, then gets the view so far (`capBudgetSpent`). A failed
    // refresh is never cached nor left behind for the next caller to join.
    if (this.inFlight.has(countryCode)) {
      logger.info('Joining in-flight national CAP refresh', { country: countryCode });
    }
    return sharedPull(
      this.inFlight,
      countryCode,
      () => this.refresh(countryCode, feed),
      () => this.capBudgetSpent(countryCode, feed)
    );
  }

  /**
   * The answer for a caller whose tool budget ends before the refresh does: the refresh's view at
   * this instant (loaded warnings, the rest counted unavailable, unloaded linked geometry
   * disclosed), or, before the index is read, the feed's timed-out error. The same answer the
   * refresh's own deadline gives. Never cached; the warnings are copies the refresh cannot change.
   */
  private capBudgetSpent(countryCode: string, feed: NationalCapFeed): EditionRead {
    const progress = this.progress.get(countryCode);
    if (!progress || !progress.indexRead) {
      throw new Error(`${feed.publisher} alert feed request timed out`);
    }
    const now = this.now();
    return this.readView(refreshView(progress, now), now, countryCode, feed);
  }

  /**
   * The current read view of an assembled set at `now` (`viewAt`), with its log lines and its refusal.
   *
   * Every return of `getWarnings` passes through here, so this is where an empty view under a
   * non-quiet index envelope is refused (`refusesEmptyView`): one warn under a fixed reason, then
   * the publisher's unexpected-shape sentence, the same text a parse-time refusal gives. The test is
   * made on every read, cache hits included, because a list cached while one warning was active
   * empties when that warning expires inside the TTL.
   *
   * `unavailableCount` is the total at `now` (`unavailableAt`). When it includes warnings with an
   * impossible expiry, an unreadable status, a second text or a first `AllClear`, one warn for each fault gives their number and no
   * upstream text. So does one for the listed warnings of `uncertainEndCount`. They are in the view, so
   * they never decide the refusal or the caching of an empty one.
   */
  private readView(cached: CachedList, now: Date, countryCode: string, feed: NationalCapFeed): EditionRead {
    const result = viewAt(cached, now, feed);
    if (refusesEmptyView(cached, result.warnings, result.unavailableCount)) {
      logger.warn('National CAP index unusable', {
        country: countryCode,
        reason: 'empty-view-unquiet-envelope',
        securityEvent: true
      });
      const failure = new Error(`${feed.publisher} alert feed index has an unexpected shape`);
      markLogged(failure);
      refusedLists.set(failure, cached);
      throw failure;
    }
    const withheld = withheldAt(cached, now, feed);
    if (withheld.impossibleExpiry > 0) {
      logger.warn('National CAP warnings with an impossible expiry not shown', {
        country: countryCode,
        count: withheld.impossibleExpiry,
        reason: 'impossible-expiry',
        securityEvent: true
      });
    }
    if (withheld.unreadableStatus > 0) {
      logger.warn('National CAP warnings with an unreadable status not shown', {
        country: countryCode,
        count: withheld.unreadableStatus,
        reason: 'unreadable-status',
        securityEvent: true
      });
    }
    if (withheld.otherBlocks > 0) {
      logger.warn('National CAP alerts with another text that is not shown', {
        country: countryCode,
        count: withheld.otherBlocks,
        reason: 'other-info-block',
        securityEvent: true
      });
    }
    if (withheld.firstAllClear > 0) {
      logger.warn('National CAP messages marked AllClear that name no earlier message not shown', {
        country: countryCode,
        count: withheld.firstAllClear,
        reason: 'first-all-clear',
        securityEvent: true
      });
    }
    if (result.uncertainEndCount !== undefined) {
      logger.warn('National CAP warnings with an uncertain expiry listed as in force', {
        country: countryCode,
        count: result.uncertainEndCount,
        reason: 'uncertain-expiry',
        securityEvent: true
      });
    }
    return { result, list: cached };
  }

  /** One full refresh: index → documents → polygons for the current view. */
  private async refresh(countryCode: string, feed: NationalCapFeed): Promise<EditionRead> {
    const controller = new AbortController();
    let deadlinePassed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    // Published synchronously, before the first `await`, so a caller whose budget ends at any point
    // of this refresh finds it (G20).
    const progress: RefreshProgress = {
      indexRead: false,
      assembled: new Map(),
      siblings: new Map(),
      settled: new Set(),
      failed: new Map(),
      entryCount: 0,
      entryNames: [],
      limited: new Set(),
      unavailableCount: 0,
      documentsLoaded: 0,
      documentsUnusable: 0,
      documentsRefused: 0,
      documentsUnreachable: 0,
      indexTrimmed: false,
      indexEnvelopeUnquiet: false,
      indexReadOnRetry: false
    };
    this.progress.set(countryCode, progress);
    const kept = this.keptIndexes.get(countryCode);
    this.keptIndexes.delete(countryCode);
    const keptIndex = kept && kept.usableUntil > this.now().getTime() ? kept : undefined;

    // The refresh runs on a budget of its own (`sharedPull.ts`), so this is always its own 40 s.
    // A caller with less time left is answered by `capBudgetSpent`, and the refresh keeps going.
    // `runBounded` races this deadline, so it bounds the limiter's sleeps too.
    const deadlineMs = REFRESH_DEADLINE_MS;
    const refreshStartedAt = performance.now();
    const refreshRemainingMs = (): number => deadlineMs - (performance.now() - refreshStartedAt);
    // A timer can run late (a busy event loop), so the clock decides whether new work may start and
    // whether a cut list may be cached (G293). A result that has arrived is judged by the flag alone:
    // a warning that has loaded is shown, not thrown away.
    const refreshOver = (): boolean => deadlinePassed || refreshRemainingMs() <= 0;

    const deadline = new Promise<void>(resolve => {
      timer = setTimeout(() => {
        deadlinePassed = true;
        // Abort so sockets are released rather than held to their own timeout.
        controller.abort();
        resolve();
      }, deadlineMs);
    });

    try {
      // The index is the contract: its failure propagates, and a 200 HTML
      // error page is a parse failure, not zero alerts.
      const indexXml = keptIndex?.xml ?? await Promise.race([
        this.fetchIndex(countryCode, feed, controller.signal, 0, refreshRemainingMs, () => {
          progress.indexReadOnRetry = true;
        }),
        deadline.then(() => {
          throw new Error(`${feed.publisher} alert feed request timed out`);
        })
      ]);

      // The window is read from the clock now, after the index arrived. Entries it drops never
      // reach `normalizeIndexEntries`, so they are never counted unavailable; the cap (and its
      // warn) applies to what the window leaves. An HTML index (`htmlIndexFallback`) has no window;
      // its unreadable entry links (`unpaired`) are counted unavailable. On an RSS or Atom index,
      // `unpaired` is the non-element members a strict or windowed parse counted outside the cap,
      // also counted unavailable. `unknownMembers` is that parse's unrecognised structured envelope
      // members (a renamed item tag), counted unavailable too. Each branch warns under its own fixed
      // reason, with a count and no member name, which is upstream text (G123).
      const {
        entries: rawEntries,
        trimmed: indexTrimmed,
        unpaired,
        unknownMembers,
        html,
        unquietEnvelope
      } = this.parseIndex(indexXml, feed, countryCode);
      if (unpaired > 0) {
        if (html) {
          logger.warn('National CAP HTML index entries not read', {
            country: countryCode,
            count: unpaired,
            reason: 'html-index-unpaired',
            securityEvent: true
          });
        } else {
          logger.warn('National CAP index members not read', {
            country: countryCode,
            count: unpaired,
            reason: 'non-element-member',
            securityEvent: true
          });
        }
      }
      if (unknownMembers > 0) {
        logger.warn('National CAP index members not read', {
          country: countryCode,
          count: unknownMembers,
          reason: 'unknown-envelope-member',
          securityEvent: true
        });
      }
      if (indexTrimmed) {
        logger.warn('National CAP index trimmed to the item cap', {
          country: countryCode,
          securityEvent: true
        });
      }

      const { entries, dropped } = normalizeIndexEntries(rawEntries);
      progress.entryCount = entries.length;
      progress.entryNames = entries.map(entry => ({
        identifier: entry.identifier,
        key: JSON.stringify([this.versionToken(entry), upgradeFeedLink(entry.documentUrl, feed)])
      }));
      progress.unavailableCount = dropped + unpaired + unknownMembers;
      progress.indexTrimmed = indexTrimmed;
      progress.indexEnvelopeUnquiet = unquietEnvelope;
      progress.indexRead = true;

      // --- Documents ---------------------------------------------------
      const { assembled, settled } = progress;
      // The polygon stage runs on the filtered read view, which has lost the
      // link back to the index entry — so the entry's version token and TTL
      // are carried here, keeping document and polygon on the same injective
      // (identifier, stamp) pair and the same lifetime.
      const versionByWarning = new Map<NationalCapWarning, EntryVersion>();
      // The loaded copies of each message that link one area file (`sharedFileKey`).
      const loadedByFile = new Map<string, NationalCapWarning[]>();
      // Read from the feed synchronously; the same fan-out bounds the polygon stage below.
      const fanOut = fetchConcurrency(feed);
      let pausedCount = 0;
      const notAgain = new Map<string, 'refused' | 'unusable'>();

      // Computed on the normalised entries: a position is the key of `settled` and `assembled`. The
      // worker takes the position itself; the second argument of `runBounded`'s worker is only the rank
      // in the reading order.
      const readingOrder =
        feed.interleaveSeries === true
          ? seriesReadingOrder(entries.map(entry => entry.documentUrl))
          : entries.map((_entry, position) => position);

      await this.runBounded(
        readingOrder,
        async position => {
          const entry = entries[position];
          const before = keptIndex?.notAgain.get(entry.identifier);
          const outcome: DocumentOutcome = before
            ? { kind: before }
            : await this.loadDocument(entry, countryCode, feed, controller.signal);
          // A result that arrives after the deadline is discarded for this
          // refresh's assembled set; the document cache entry it may have
          // written still helps the next one, for the same link.
          if (deadlinePassed) {
            return;
          }
          // The settle and its counter are one synchronous run (G20): `capBudgetSpent` reads
          // `progress` at any instant and must never see a settled index with no counter.
          settled.add(position);
          if (outcome.kind !== 'loaded') {
            progress.failed.set(position, outcome.kind);
          }
          switch (outcome.kind) {
            case 'loaded':
              assembled.set(position, outcome.warning);
              versionByWarning.set(outcome.warning, {
                token: this.versionToken(entry),
                ttl: this.documentTtl(entry, feed)
              });
              this.applyRereadMark(outcome.warning, versionByWarning.get(outcome.warning), loadedByFile, countryCode, feed);
              progress.documentsLoaded += 1;
              break;
            case 'unusable':
              notAgain.set(entry.identifier, outcome.kind);
              progress.documentsUnusable += 1;
              progress.unavailableCount += 1;
              break;
            case 'refused':
              notAgain.set(entry.identifier, outcome.kind);
              progress.documentsRefused += 1;
              progress.unavailableCount += 1;
              break;
            case 'unreachable':
              progress.documentsUnreachable += 1;
              progress.unavailableCount += 1;
              if (outcome.limited) {
                progress.limited.add(position);
              }
              if (outcome.paused) {
                pausedCount += 1;
              }
              break;
            default: {
              const unhandled: never = outcome;
              return unhandled;
            }
          }
        },
        deadline,
        refreshOver,
        fanOut
      );

      // One warn for all of them: a pause can stop hundreds of documents.
      if (pausedCount > 0) {
        logger.warn('National CAP documents not requested during a rate-limit pause', {
          country: countryCode,
          count: pausedCount,
          reason: 'document-refusal-pause',
          securityEvent: true
        });
      }

      const all = [...assembled.values()];

      // --- Polygons, for the current read view only ---------------------
      // The stage runs on the loaded copies, before the CAP-identity merge (`refreshView`), so each
      // keeps its own version token; `polygonFetchList` fetches a polygon URL once per CAP identity,
      // and `applyRepresentativeGeometry` hands the outcome to that identity's other copies.
      const view = filterActiveCapWarnings(all, this.now());
      const { fetch: needsPolygon, siblings } = polygonFetchList(
        assembled,
        view,
        warning => versionByWarning.get(warning)?.ttl ?? 0
      );
      progress.siblings = siblings;
      const sharing = (warning: NationalCapWarning): NationalCapWarning[] => [warning, ...(siblings.get(warning) ?? [])];
      const keepMark = (warning: NationalCapWarning): void => {
        if (warning.isReread) {
          sharing(warning).forEach(each => this.keepRereadMark(each, versionByWarning.get(each), countryCode, feed));
        }
      };

      if (needsPolygon.length > 0) {
        const tooLarge: NationalCapWarning[] = [];
        await this.runBounded(
          needsPolygon,
          async warning => {
            const version = versionByWarning.get(warning);
            if (!version) {
              // Unreachable: every warning in the view came from the document
              // stage. Skipping rather than inventing a token keeps the
              // polygon cache keyed on the same pair as the document cache.
              return;
            }
            const outcome = await this.loadPolygon(
              warning,
              version,
              countryCode,
              feed,
              controller.signal,
              () => deadlinePassed
            );
            keepMark(warning);
            if (outcome === 'too-large') {
              tooLarge.push(warning);
            }
          },
          deadline,
          refreshOver,
          fanOut
        );

        // Last, so a large drawing takes no time from a document or a usual drawing. The most severe first, by the most
        // severe of the copies that one file stands for.
        if (tooLarge.length > 0) {
          const passEndsAt = performance.now() + LARGE_OUTLINE_PASS_MS;
          const passOver = (): boolean => refreshOver() || performance.now() >= passEndsAt;
          const versionOf = (warning: NationalCapWarning): EntryVersion | undefined => versionByWarning.get(warning);
          const keptOf = (warning: NationalCapWarning): LargeOutline | undefined =>
            this.keptLargeOutline(warning, versionOf(warning), countryCode, feed);
          // The summary asks a second time for a list that lacks a document, if enough of its time is left. A drawing
          // must not use up that time, so such a refresh uses only the drawings that are kept already.
          const lacksDocument = progress.failed.size > 0 || progress.settled.size < progress.entryCount;
          const byPriority = (lacksDocument ? tooLarge.filter(warning => keptOf(warning) !== undefined) : tooLarge)
            .map(warning => ({ warning, first: sharing(warning).sort(compareBySeverityThenExpiry)[0] }))
            // A marked one last: it is printed without its drawing too, so it takes no place from another one here either.
            .sort((a, b) => Number(a.warning.isReread === true) - Number(b.warning.isReread === true) ||
              compareBySeverityThenExpiry(a.first, b.first))
            .map(({ warning }) => warning);
          if (byPriority.length < tooLarge.length) {
            logger.info('National CAP large drawings not read while a document is missing', {
              country: countryCode,
              count: tooLarge.length - byPriority.length
            });
          }
          const chosen = byPriority.slice(0, LARGE_OUTLINE_CACHE_ENTRIES);
          if (chosen.length < byPriority.length) {
            logger.warn('National CAP large drawings over the limit for one refresh', {
              country: countryCode,
              count: byPriority.length - chosen.length,
              reason: 'large-outlines-trimmed',
              securityEvent: true
            });
          }
          // The others leave the cache first. A new one would else push out one that the list still holds.
          const chosenKeys = new Set(chosen.map(warning => polygonKey(countryCode, versionOf(warning)?.token ?? '')));
          this.largeOutlines?.deleteWhere(key => !chosenKeys.has(key));
          // The list holds no other drawing either, also when an earlier answer of this refresh gave one to a sibling.
          for (const warning of tooLarge.flatMap(sharing)) {
            warning.largeOutline = undefined;
          }
          for (const warning of chosen) {
            warning.largeOutline = keptOf(warning);
          }
          await this.runBounded(
            chosen.filter(warning => warning.largeOutline === undefined),
            async warning => {
              const version = versionOf(warning);
              if (version) {
                await this.loadLargeOutline(warning, version, countryCode, feed, controller.signal, passEndsAt, passOver);
                keepMark(warning);
              }
            },
            deadline,
            passOver,
            LARGE_OUTLINE_CONCURRENCY
          );
        }

        // A linked warning still without geometry after the polygon stage —
        // fetch failure, disallowed URL, or a deadline miss — is
        // geometry-unavailable. That is not an *unavailable alert*: it still
        // renders, at country level, with the disclosure.
        for (const warning of needsPolygon) {
          if (warning.polygons.length === 0) {
            warning.polygonUnavailable = true;
          }
        }
        // After the flags above, so a sibling also inherits a missing-geometry flag set there.
        applyRepresentativeGeometry(siblings);
      }

      // The same view a caller whose budget ended earlier received: anything not settled by the
      // deadline counts unavailable, and linked geometry not loaded is disclosed.
      // One clock read for the list, the cache decision and the returned view, with no `await`
      // between them (G20).
      const now = this.now();
      const list = refreshView(progress, now);
      // Cached even when some documents failed or the 40 s deadline cut the refresh short: a
      // partial refresh is the honest answer for the next five minutes, disclosed by the count.
      // No caller's budget cuts a refresh short any more (`sharedPull.ts`).
      // One exception: an index read on a retry, with entries the deadline left unsettled. A late
      // retry leaves the documents almost no time (BMKG's limiter spaces requests 1 s apart), so
      // that partial says more about this refresh's clock than about the feed. Cached, it would
      // hide a recovered feed for the alerts TTL; before late retries were taken the same refresh
      // ended in an uncached error and the next call read the feed again. It is not cached.
      const cutAfterRetryRead =
        progress.indexReadOnRetry && refreshOver() && progress.settled.size < progress.entryCount;
      // A list whose own answer is the empty-view refusal is not cached either: a cached refusal
      // would hide a recovered feed for the alerts TTL. The next call reads the index again, as it
      // does after a parse-time refusal. `readView` below throws for the same list and instant.
      const refused = refusesEmptyView(
        list,
        filterActiveCapWarnings(list.warnings, now),
        unavailableAt(list, now, feed)
      );
      if (CacheConfig.enabled && !cutAfterRetryRead && !refused) {
        const usableUntil = keptIndex?.usableUntil ?? now.getTime() + CacheConfig.ttl.alerts;
        const { unreachable, unsettled, refused: refusedDocuments, unusable } = list.documentOutcomes;
        if (unreachable + unsettled > list.limitedCount || (!isRationed(feed) && refusedDocuments + unusable > 0)) {
          if (!isRationed(feed)) {
            notAgain.clear();
          }
          list.keptIndex = { xml: indexXml, usableUntil, notAgain };
        }
        this.cache.set(listKeyFor(countryCode), list, Math.max(1, usableUntil - now.getTime()));
      }
      return this.readView(list, now, countryCode, feed);
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
      if (this.progress.get(countryCode) === progress) {
        this.progress.delete(countryCode);
      }
    }
  }

  /**
   * Run `worker` over `items` with a bounded fan-out, stopping early when the
   * deadline fires: no new work starts, and the caller treats anything not
   * settled as unavailable. `concurrency` is the feed's fan-out
   * (`fetchConcurrency`), always a positive integer.
   */
  private async runBounded<T>(
    items: T[],
    worker: (item: T, index: number) => Promise<void>,
    deadline: Promise<void>,
    isDeadlinePassed: () => boolean,
    concurrency: number
  ): Promise<void> {
    let cursor = 0;
    const runnerCount = Math.min(concurrency, items.length);
    const runners: Array<Promise<void>> = [];

    for (let i = 0; i < runnerCount; i++) {
      runners.push(
        (async () => {
          for (;;) {
            const index = cursor++;
            if (index >= items.length || isDeadlinePassed()) {
              return;
            }
            await worker(items[index], index);
          }
        })()
      );
    }

    await Promise.race([Promise.all(runners), deadline]);
  }

  /**
   * One index entry → its outcome: `loaded` with a flattened warning (a fresh fetch or a
   * document-cache hit); `unusable` when a body arrived and could not be used (allowlist refusal,
   * oversize, parse failure, no usable record); `refused` when the fetch got a definitive 4xx
   * other than 429; `unreachable` when the fetch failed any other way, or was not sent because of the
   * feed's pause after a refusal (no warn here: `refresh` logs the number once). Classified by which step
   * failed and by the mark `toFeedError` set, never by message text.
   *
   * The document cache holds the flattened record **without any refresh-time
   * geometry state**, and every refresh builds fresh objects from it — so a
   * transient polygon failure can never be frozen into a cached document.
   * An entry with no index stamp is kept for a shorter time (`documentTtl`).
   * The key names the index entry; the entry answers only for the effective
   * URL its record was fetched from (`FetchedFrom`). After a changed link, a
   * failed fetch takes its own outcome and the old record stays unused.
   */
  private async loadDocument(
    entry: NormalizedCapIndexEntry,
    countryCode: string,
    feed: NationalCapFeed,
    signal: AbortSignal
  ): Promise<DocumentOutcome> {
    const key = Cache.generateKey('nationalcap', 'doc', countryCode, this.versionToken(entry));
    const documentUrl = upgradeFeedLink(entry.documentUrl, feed);

    if (CacheConfig.enabled) {
      const documentCache = this.documentCacheFor(countryCode, feed);
      const cached = documentCache.get(key) as FetchedFrom<NationalCapWarning> | undefined;
      if (cached && cached.url === documentUrl) {
        this.noteInlineGeometryTrim(cached.body, countryCode);
        return { kind: 'loaded', warning: freshCopy(cached.body) };
      }
    }

    if (!isAllowedFeedUrl(documentUrl, feed)) {
      logger.warn('National CAP document URL outside the feed allowlist', {
        country: countryCode,
        reason: 'url-not-allowed',
        securityEvent: true
      });
      return { kind: 'unusable' };
    }

    let xml: string;
    try {
      xml = await this.fetchDocument(documentUrl, countryCode, feed, signal);
    } catch (error) {
      if (error instanceof Error && pausedRequests.has(error)) {
        return { kind: 'unreachable', limited: true, paused: true };
      }
      logger.warn('National CAP document unavailable', {
        country: countryCode,
        reason: (error as Error).message
      });
      // An oversize body arrived and was refused; a definitive 4xx (not 429) is the publisher
      // saying no; every other fetch failure got no usable answer.
      if (error instanceof Error && oversizeFailures.has(error)) {
        return { kind: 'unusable' };
      }
      if (error instanceof Error && refusedFailures.has(error)) {
        return { kind: 'refused' };
      }
      return {
        kind: 'unreachable',
        limited: error instanceof Error && limitFailures.has(error),
        paused: false
      };
    }

    let record: NationalCapWarning | undefined;
    try {
      record = flattenCapAlert(
        // An outline that says where a warning does not apply keeps a place for each part that cannot be read (G378).
        parseCapDocument(xml, feed.maxDocumentBytes, feed.polygonSource === 'inline'),
        feed,
        countryOfKey(countryCode)
      );
    } catch (error) {
      logger.warn('National CAP document unavailable', {
        country: countryCode,
        reason: (error as Error).message
      });
      return { kind: 'unusable' };
    }

    if (!record) {
      // A well-formed document with no identifier, or with no info block and
      // not a Cancel (`flattenCapAlert` keeps those for their
      // references), is a shape failure, not an honest empty: count it, and
      // do not cache it as a successful document.
      logger.warn('National CAP document had an unusable shape', { country: countryCode });
      return { kind: 'unusable' };
    }
    if (CacheConfig.enabled && feed.polygonSource === 'linked-parameter') {
      this.dropOtherDrawings(record, this.versionToken(entry), countryCode, feed);
    }

    if (feed.utcStampedAs !== undefined) {
      // Before the cache write, so a later read does not judge again: it could come too late to prove
      // the fault (`documentTtl`). The clock is read here, after the document has arrived.
      record = correctMislabelledUtc(record, feed.utcStampedAs, entry.published, this.now());
    }
    if (feed.sentUtcStampedAs !== undefined) {
      // Before the cache write too, for the same reason: the read is the proof.
      record = correctMislabelledSent(record, feed.sentUtcStampedAs, this.now());
    }

    // A document with an unreadable status, or with no content (`statusWithoutContent`), is read again at the
    // next refresh, so a corrected file does not wait for the document TTL. It stays `loaded`: the read view
    // counts it (`withheldAt`).
    if (CacheConfig.enabled && readCapStatus(record.status) !== 'unreadable') {
      const fetched: FetchedFrom<NationalCapWarning> = { url: documentUrl, body: record };
      const documentCache = this.documentCacheFor(countryCode, feed);
      documentCache.set(key, fetched, this.documentTtl(entry, feed));
    }
    this.noteInlineGeometryTrim(record, countryCode);
    return { kind: 'loaded', warning: freshCopy(record) };
  }

  /**
   * Surface an inline ring-cap trim as a bounded-array security event.
   *
   * The flattener detects the trim but cannot log it — `capParse.ts` is a
   * pure zero-I/O module — so the service reports it here, matching what
   * `applyRings` does for the linked-polygon path. Without this, an inline
   * feed's over-cap geometry would be dropped silently.
   */
  private noteInlineGeometryTrim(record: NationalCapWarning, countryCode: string): void {
    if (record.geometryTrimmed) {
      logger.warn('National CAP geometry exceeded the ring cap', {
        country: countryCode,
        reason: 'rings-trimmed',
        securityEvent: true
      });
    }
    if (record.ringsDropped) {
      logger.warn('National CAP geometry partly unparseable', {
        country: countryCode,
        reason: 'rings-dropped',
        securityEvent: true
      });
    }
  }

  /**
   * Fetch and attach a linked polygon document, caching only a successful parse. `'too-large'` when the file is
   * over the usual limit and the feed allows a second look (`loadLargeOutline`), which then logs a failure, and
   * when such a drawing is kept already.
   */
  private async loadPolygon(
    warning: NationalCapWarning,
    version: EntryVersion,
    countryCode: string,
    feed: NationalCapFeed,
    signal: AbortSignal,
    isDeadlinePassed: () => boolean
  ): Promise<'too-large' | void> {
    const url = warning.linkedPolygonUrl;
    if (!url) {
      return;
    }
    const key = polygonKey(countryCode, version.token);
    const polygonUrl = upgradeFeedLink(url, feed);

    if (CacheConfig.enabled) {
      const documentCache = this.documentCacheFor(countryCode, feed);
      const cached = documentCache.get(key) as FetchedFrom<PolygonCacheEntry> | undefined;
      if (cached && cached.url === polygonUrl) {
        this.applyRings(warning, cached.body, countryCode);
        return;
      }
      const kept = this.keptLargeOutline(warning, version, countryCode, feed);
      if (kept) {
        // Now and not in the pass for large drawings, so that a caller which leaves before that pass has it too.
        warning.largeOutline = kept;
        return 'too-large';
      }
    }

    if (!isAllowedFeedUrl(polygonUrl, feed)) {
      logger.warn('National CAP polygon URL outside the feed allowlist', {
        country: countryCode,
        reason: 'url-not-allowed',
        securityEvent: true
      });
      return;
    }

    let parsed: PolygonCacheEntry;
    try {
      const xml = await this.fetchDocument(polygonUrl, countryCode, feed, signal);
      parsed = parsePolygonDocument(xml, feed.maxPointsPerRing, feed.maxDocumentBytes);
    } catch (error) {
      if (feed.maxLargeOutlineBytes !== undefined && error instanceof Error && oversizeFailures.has(error)) {
        return 'too-large';
      }
      // Nothing is cached on failure, so the next refresh retries it.
      logger.warn('National CAP polygon document unavailable', {
        country: countryCode,
        reason: (error as Error).message
      });
      return;
    }

    if (CacheConfig.enabled) {
      const fetched: FetchedFrom<PolygonCacheEntry> = { url: polygonUrl, body: parsed };
      const documentCache = this.documentCacheFor(countryCode, feed);
      documentCache.set(key, fetched, version.ttl);
      // One version has one drawing: an older one of another size must not answer when the link changes back.
      this.largeOutlines?.delete(key);
    }
    if (isDeadlinePassed()) {
      return;
    }
    this.applyRings(warning, parsed, countryCode);
  }

  /**
   * Forget the drawing of this version that was read under another link than the document names now. Not left to the
   * read of the new drawing, which can fail: the link can change back later, and its file can have changed by then.
   */
  private dropOtherDrawings(record: NationalCapWarning, token: string, countryCode: string, feed: NationalCapFeed): void {
    const key = polygonKey(countryCode, token);
    const url = record.linkedPolygonUrl === undefined ? undefined : upgradeFeedLink(record.linkedPolygonUrl, feed);
    const isOther = (name: string, kept: unknown): boolean => name === key && (kept as FetchedFrom<unknown>).url !== url;
    this.documentCacheFor(countryCode, feed).deleteWhere(isOther);
    this.largeOutlines?.deleteWhere(isOther);
  }

  /**
   * Give a kept mark to a warning as soon as its document is there, and to the loaded copies of it that link the same file:
   * a caller can leave before the other documents are read, and its answer prints the marked ones too.
   */
  private applyRereadMark(
    warning: NationalCapWarning,
    version: EntryVersion | undefined,
    loadedByFile: Map<string, NationalCapWarning[]>,
    countryCode: string,
    feed: NationalCapFeed
  ): void {
    const key = sharedFileKey(warning);
    const copies = [...((key !== undefined && loadedByFile.get(key)) || []), warning];
    if (key !== undefined) {
      loadedByFile.set(key, copies);
    }
    if (this.hasRereadMark(warning, version, countryCode, feed) || copies.some(({ isReread }) => isReread)) {
      copies.forEach(copy => { copy.isReread = true; });
    }
  }

  /** Whether the area file of this version, under the same link, was read again. */
  private hasRereadMark(
    warning: NationalCapWarning,
    version: EntryVersion | undefined,
    countryCode: string,
    feed: NationalCapFeed
  ): boolean {
    if (!CacheConfig.enabled || !version || warning.linkedPolygonUrl === undefined) {
      return false;
    }
    const mark = this.rereadMarks?.get(polygonKey(countryCode, version.token));
    return mark?.url === upgradeFeedLink(warning.linkedPolygonUrl, feed);
  }

  /**
   * Keep that mark as long as the version is in the list, also after a failed read and after the file is repaired: an
   * answer never prints less of a warning because its file was asked for again.
   */
  private keepRereadMark(
    warning: NationalCapWarning,
    version: EntryVersion | undefined,
    countryCode: string,
    feed: NationalCapFeed
  ): void {
    if (!CacheConfig.enabled || !version || warning.linkedPolygonUrl === undefined) {
      return;
    }
    this.rereadMarks ??= newDocumentCache();
    const mark: FetchedFrom<true> = { url: upgradeFeedLink(warning.linkedPolygonUrl, feed), body: true };
    this.rereadMarks.set(polygonKey(countryCode, version.token), mark, version.ttl);
  }

  /** The kept large drawing of this version, read under the same link. */
  private keptLargeOutline(
    warning: NationalCapWarning,
    version: EntryVersion | undefined,
    countryCode: string,
    feed: NationalCapFeed
  ): LargeOutline | undefined {
    if (!CacheConfig.enabled || !version || warning.linkedPolygonUrl === undefined) {
      return undefined;
    }
    const kept = this.largeOutlines?.get(polygonKey(countryCode, version.token));
    return kept?.url === upgradeFeedLink(warning.linkedPolygonUrl, feed) ? kept.body : undefined;
  }

  /**
   * One request for a drawing that was over the usual limit, with the larger limit of the feed. The record keeps
   * its missing-geometry flag whatever comes back: the drawing can place the warning over a point, and nothing else.
   * The link was checked against the allowlist by `loadPolygon`. No retry, and nothing is cached on a failure.
   * An answer that is there or read only after the end of the pass (`isOver`, by the clock: a timer can run late) counts as
   * a timeout.
   */
  private async loadLargeOutline(
    warning: NationalCapWarning,
    version: EntryVersion,
    countryCode: string,
    feed: NationalCapFeed,
    signal: AbortSignal,
    endsAt: number,
    isOver: () => boolean
  ): Promise<void> {
    const maxBytes = feed.maxLargeOutlineBytes;
    if (warning.linkedPolygonUrl === undefined || maxBytes === undefined) {
      return;
    }
    const url = upgradeFeedLink(warning.linkedPolygonUrl, feed);
    const refuseWhenOver = (): void => {
      if (isOver()) {
        throw new Error(`${feed.publisher} alert feed request timed out`);
      }
    };
    let outline: LargeOutline | undefined;
    let isTrimmed = false;
    try {
      const timeout = (): number => {
        refuseWhenOver();
        return Math.max(1, Math.min(this.documentTimeout, Math.floor(endsAt - performance.now())));
      };
      const xml = await this.fetchText(url, countryCode, feed, { timeout, signal, isDocument: true, maxBytes });
      refuseWhenOver();
      const parsed = parseLargeOutline(xml, maxBytes);
      if (parsed.isReread) {
        // Before the refusals below, which leave the warning at country level.
        warning.isReread = true;
      }
      refuseWhenOver();
      ({ outline, isTrimmed } = parsed);
      if (!outline) {
        throw new Error('CAP document has no usable polygon');
      }
    } catch (error) {
      logger.warn('National CAP polygon document unavailable', {
        country: countryCode,
        reason: (error as Error).message
      });
      return;
    }
    if (!outline.isComplete) {
      // Once for each file read, not at each use of the kept drawing. The texts of `applyRings`.
      logger.warn(isTrimmed ? 'National CAP geometry exceeded the ring cap' : 'National CAP geometry partly unparseable', {
        country: countryCode,
        reason: isTrimmed ? 'rings-trimmed' : 'rings-dropped',
        securityEvent: true
      });
    }
    if (CacheConfig.enabled) {
      const key = polygonKey(countryCode, version.token);
      this.largeOutlines ??= new Cache(LARGE_OUTLINE_CACHE_ENTRIES);
      this.largeOutlines.set(key, { url, body: outline }, version.ttl);
      this.documentCacheFor(countryCode, feed).delete(key);
    }
    warning.largeOutline = outline;
  }

  /** Attach a parsed ring set, honouring the ring cap's all-or-nothing rule. */
  private applyRings(
    warning: NationalCapWarning,
    parsed: PolygonCacheEntry,
    countryCode: string
  ): void {
    if (parsed.isReread) {
      warning.isReread = true;
    }
    if (parsed.trimmed) {
      // A partial ring set must never be used for exclusion — a point covered
      // only by the ring beyond the cap must not read as "elsewhere".
      logger.warn('National CAP geometry exceeded the ring cap', {
        country: countryCode,
        reason: 'rings-trimmed',
        securityEvent: true
      });
      warning.polygons = [];
      warning.polygonUnavailable = true;
      warning.geometryTrimmed = true;
      return;
    }
    if (parsed.rings.length === 0) {
      // A successfully fetched polygon document with no usable ring is
      // geometry-unavailable, not geometry-absent.
      warning.polygonUnavailable = true;
      return;
    }
    warning.polygons = parsed.rings;
    if (parsed.failed > 0) {
      // Some siblings parsed and some did not. Keep the survivors — they can
      // still match the point — but mark the set incomplete so a *non*-match
      // falls through to the country-level block instead of dropping the
      // warning. Same rule as the ring cap above, different door.
      logger.warn('National CAP geometry partly unparseable', {
        country: countryCode,
        reason: 'rings-dropped',
        securityEvent: true
      });
      warning.polygonUnavailable = true;
      warning.ringsDropped = parsed.failed;
    }
  }

  /** The list cache, the shared document cache, the document cache of each feed that has its own, the large drawings and their marks. */
  private allCaches(): Array<Pick<Cache<unknown>, 'getStats' | 'clear'>> {
    const large = this.largeOutlines ? [this.largeOutlines] : [];
    const marks = this.rereadMarks ? [this.rereadMarks] : [];
    return [this.cache, this.documentCache, ...this.ownDocumentCaches.values(), ...large, ...marks];
  }

  /**
   * Get cache statistics: the lists and all documents together. `maxSize` grows when a feed that limits
   * its requests is first read, because its document cache is made then.
   */
  getCacheStats(): CacheStats {
    const total: CacheStats = { hits: 0, misses: 0, evictions: 0, size: 0, maxSize: 0 };
    for (const cache of this.allCaches()) {
      const stats = cache.getStats();
      total.hits += stats.hits;
      total.misses += stats.misses;
      total.evictions += stats.evictions;
      total.size += stats.size;
      total.maxSize += stats.maxSize;
    }
    return total;
  }

  /** Clear the lists and all documents. */
  clearCache(): void {
    for (const cache of this.allCaches()) {
      cache.clear();
    }
  }
}

/**
 * The text of a failed read for a log line. Every sentence this service builds names the publisher's
 * alert feed. Anything else, such as a runtime error, logs `'unclassified'`, so no library or
 * upstream text reaches the log (G123).
 */
function fixedFailureReason(error: unknown, feed: NationalCapFeed): string {
  const message = error instanceof Error ? error.message : '';
  return message.includes(`${feed.publisher} alert feed`) ? message : 'unclassified';
}

/** The text of an index, for a second look at its documents while its list would still be in use. */
interface KeptIndex {
  xml: string;
  /** In ms, by the clock of the service. */
  usableUntil: number;
  /**
   * Of a rationed feed (`isRationed`): the index entries whose document was refused or gave no record. The next
   * refresh counts them as before and does not request them. By identifier, because an index window moves the positions.
   */
  notAgain: ReadonlyMap<string, 'refused' | 'unusable'>;
}

/** The complete, unfiltered assembly cached per country, or per language edition. */
interface CachedList {
  warnings: NationalCapWarning[];
  /** What the refresh could not read. A read takes its total from `unavailableAt`, never from here. */
  unavailableCount: number;
  indexTrimmed: boolean;
  /**
   * Whether the index envelope failed its feed's quiet check while still listing members
   * (`parseIndex`'s `unquietEnvelope`). A refresh-time fact about the index, never a verdict: it is
   * judged against the active view at read time (`refusesEmptyView`), on every read (G7).
   */
  indexEnvelopeUnquiet: boolean;
  /** The refresh's per-document outcomes (`NationalCapResult.documentOutcomes`); refresh-time facts like `unavailableCount`. */
  documentOutcomes: {
    loaded: number;
    unusable: number;
    refused: number;
    unreachable: number;
    unsettled: number;
  };
  /** Entries not read because of the publisher's limit (`NationalCapResult.limitedCount`); 0 when none. */
  limitedCount: number;
  /** Only when another request can bring a document that is missing (`askAgainForDocuments`). */
  keptIndex?: KeptIndex;
  /** The index entries in their order, each with its own record. Read by `fillFromKept` alone; copies, never written. */
  entries?: readonly ListEntry[];
}

/** One index entry of a list. */
interface ListEntry {
  /** The index identifier: no other entry of one list has it. */
  identifier: string;
  /** Its document: the `versionToken` and the effective link. Another index date or another link is another document. */
  key: string;
  /** Its record before the copies of one message are joined; absent when the document could not be read. */
  warning?: NationalCapWarning;
  /** Not read because of the publisher's request limit (`limitedCount`). */
  isLimited: boolean;
  /** The one count of `documentOutcomes` that it is in. */
  outcome: keyof CachedList['documentOutcomes'];
}

/** One read of an edition: the view at that instant, and the list it was made from. */
interface EditionRead {
  result: NationalCapResult;
  list: CachedList;
}

/** The last list of each language edition within one summary, by edition key: made there, filled and read here. */
export type EarlierLists = Map<string, CachedList>;

/** What the reads of one summary gave, for `withKeptDocuments`: made there with `keptDocuments`, filled and read here. */
export interface KeptDocuments {
  /**
   * By edition and index identifier, one record for each entry: the newest that was read, with the `key` it was read
   * under. It goes when a later list names the entry with another date or link, or not at all, so that a text that was
   * replaced or taken off once does not come back when the index does (G241).
   */
  records: Map<string, Map<string, { key: string; warning: NationalCapWarning }>>;
  /** By edition, each message that was read and names another one. None goes: what it ended stays ended. */
  endings: Map<string, NationalCapWarning[]>;
}

/** An empty store for one caller. */
export const keptDocuments = (): KeptDocuments => ({ records: new Map(), endings: new Map() });

/** A read that was completed, and with which documents. */
interface CompletedRead {
  read: NationalCapResult;
  count: number;
  added: readonly KeptDocument[];
}

/**
 * How to keep the documents of each result of `getWarnings`, and to complete it. Beside it and not in it, as in
 * `unreadParts.ts`, so no caller sees it.
 */
const completions = new WeakMap<NationalCapResult, {
  remember: (documents: KeptDocuments) => void;
  complete: (documents: KeptDocuments, only?: KeptSelection) => CompletedRead | undefined;
}>();

/** The list of each edition that `readView` refused, by its error. Its documents were read, so what they end is over. */
const refusedLists = new WeakMap<object, CachedList>();

/** How to keep what a call of `getWarnings` read that threw this error (`keepRefusedRead`). */
const refusals = new WeakMap<object, (documents: KeptDocuments) => void>();

/** Note `remember` on `error`, and return it, the same object. */
function noteRefused(error: unknown, remember: (documents: KeptDocuments) => void): unknown {
  if (typeof error === 'object' && error !== null) {
    refusals.set(error, remember);
  }
  return error;
}

/**
 * For a caller that asks more than once in one call (`get_weather_summary`), after each answer of `getWarnings`: keep the
 * documents of `result` in `documents`, and give a copy of it with `withKept` when a document that it lacks is there from
 * an earlier read (`fillFromKept`). The same object comes back when nothing was filled, or when the service did not make it.
 *
 * `withKept` completes the read again at each call, by the clock of that moment and with all that `documents` has then. The
 * caller calls it when it chooses, because a warning can end, and a later try can read its `Cancel`, after this answer.
 *
 * It is no cache: it saves no request, makes none and logs nothing. Each caller fills its own store after its own wait,
 * never inside a shared refresh (G43, G195).
 */
export function withKeptDocuments(result: NationalCapResult, documents: KeptDocuments): NationalCapResult {
  const completion = completions.get(result);
  completion?.remember(documents);
  return completion?.complete(documents) ? { ...result, withKept: only => completion.complete(documents, only) } : result;
}

/** The same for a call of `getWarnings` that threw `error`: a list that was refused as empty can have had a `Cancel`. */
export function keepRefusedRead(error: unknown, documents: KeptDocuments): void {
  if (typeof error === 'object' && error !== null) {
    refusals.get(error)?.(documents);
  }
}

/** Whether two records are copies of one message. */
const isSameMessage = (one: NationalCapWarning, other: NationalCapWarning): boolean =>
  one.identifier === other.identifier && one.sender === other.sender && one.sent === other.sent;

/** Whether a message can end another one. */
const namesOther = ({ msgType, references, referenceIdentities }: NationalCapWarning): boolean =>
  msgType === 'Cancel' || references.length > 0 || (referenceIdentities ?? []).length > 0;

/** Keep the documents of `list`, the newest one of its edition. */
function rememberList(editionKey: string, { entries = [] }: CachedList, documents: KeptDocuments, utcStampedAs?: string): void {
  const before = documents.records.get(editionKey);
  const records: NonNullable<typeof before> = new Map();
  for (const { identifier, key, warning } of entries) {
    const earlier = before?.get(identifier);
    // A proof that times are mislabelled can be gone some seconds later (`documentTtl`), and the true end with it. A message
    // that changed in any other way is a new one, and the text before it is over
    const isProven = warning && earlier?.key === key && utcStampedAs !== undefined &&
      isUncorrectedCopy(freshCopy(warning), earlier.warning, utcStampedAs);
    const kept = warning && !isProven ? { key, warning: freshCopy(warning) } : earlier;
    // One with an unreadable status is not kept, as the document cache does not, and the record before it is not the newest
    if (kept?.key === key && readCapStatus(kept.warning.status) !== 'unreadable') {
      records.set(identifier, kept);
    }
  }
  documents.records.set(editionKey, records);
  rememberEndings(editionKey, entries, documents);
}

function rememberEndings(editionKey: string, entries: readonly ListEntry[], documents: KeptDocuments): void {
  documents.endings.set(editionKey, [
    ...(documents.endings.get(editionKey) ?? []),
    // Without its own end: an `Update` that is over does not bring the older warning back. An end that names no certain
    // moment stays, because the lifecycle filter keeps the older warning beside such an `Update`
    ...entries.flatMap(({ warning }) => (warning && namesOther(warning)
      ? { ...freshCopy(warning), expires: hasUncertainExpiry(warning) ? warning.expires : undefined }
      : []))
  ]);
}

/**
 * Keep what the documents of a refused read end. Its list is not trusted, so an entry that it lacks keeps its record, but
 * an entry whose document it had loses it.
 */
function rememberRefused(editionKey: string, error: unknown, documents: KeptDocuments): void {
  const { entries = [] } = (typeof error === 'object' && error !== null && refusedLists.get(error)) || {};
  for (const { identifier, warning } of entries) {
    if (warning) {
      documents.records.get(editionKey)?.delete(identifier);
    }
  }
  rememberEndings(editionKey, entries, documents);
}

/**
 * Whether one of `endings` ends `warning`. Each is judged alone with it, so no other message can make its reference
 * unclear. The failure is an answer that lacks a kept warning, and says that a document was not read.
 */
const wasEnded = (warning: NationalCapWarning, endings: readonly NationalCapWarning[], now: Date): boolean =>
  filterActiveCapWarnings([warning], now).length > 0 &&
  endings.some(message => !filterActiveCapWarnings([warning, message], now).includes(warning));

/**
 * `list` for an answer that is made at `now`, later than its read, without the warnings that are known to be over:
 * - one that another message of the list ended at `readAt`. That message can be an `Update` that is over since then.
 * - one that a message of any read of this caller ended (`wasEnded`). It counts as not read, because each pair is judged
 *   alone, and a reference that is unclear in the whole list ends nothing there. With `only`, one that the answer to be
 *   replaced shows stays: that answer would stay in its place, and show it all the same.
 */
function withoutEnded(
  list: CachedList,
  readAt: Date,
  endings: readonly NationalCapWarning[],
  now: Date,
  only?: KeptSelection
): CachedList {
  const active = new Set(filterActiveCapWarnings(list.warnings, readAt));
  const standing = list.warnings.filter(
    warning => active.has(warning) || filterActiveCapWarnings([warning], readAt).length === 0
  );
  const warnings = standing.filter(warning => !wasEnded(warning, endings, now) || only?.isShown(warning));
  return { ...list, warnings, unavailableCount: list.unavailableCount + standing.length - warnings.length };
}

/**
 * Complete `list` with the kept record of each entry that has none, read under the same index identifier, date and link,
 * the test that the document cache makes. Undefined when there is no such record. A kept one takes its own place before
 * the lifecycle filter, so a `Cancel`, an `Update` or an end that has passed counts for it as for any other. One that a
 * message of any read of this caller ended is left out, and its entry still counts as not read (`wasEnded`). So is one
 * that is not in `only`.
 */
function fillFromKept(
  editionKey: string,
  list: CachedList,
  documents: KeptDocuments,
  now: Date,
  only?: KeptSelection
): { list: CachedList; added: readonly KeptDocument[] } | undefined {
  const records = documents.records.get(editionKey);
  const endings = documents.endings.get(editionKey) ?? [];
  const added: KeptDocument[] = [];
  let limitedCount = list.limitedCount;
  const documentOutcomes = { ...list.documentOutcomes };
  const entries = (list.entries ?? []).map((entry): ListEntry => {
    const kept = entry.warning ? undefined : records?.get(entry.identifier);
    const id = JSON.stringify([editionKey, entry.identifier]);
    // The selection first: `wasEnded` is the slow test, and each kept document is asked for alone (`withSomeKept`)
    if (kept?.key !== entry.key || only?.ids.has(id) === false || wasEnded(kept.warning, endings, now)) {
      return entry;
    }
    added.push({ id, warning: kept.warning });
    limitedCount -= entry.isLimited ? 1 : 0;
    documentOutcomes[entry.outcome] -= 1;
    documentOutcomes.loaded += 1;
    return { ...entry, warning: kept.warning, isLimited: false, outcome: 'loaded' };
  });
  if (added.length === 0) {
    return undefined;
  }
  const assembled = new Map(
    entries.flatMap(({ warning }, position) => (warning ? [[position, warning] as const] : []))
  );
  return {
    list: {
      ...list,
      entries,
      warnings: assembledWarnings(assembled).map(freshCopy),
      unavailableCount: list.unavailableCount - added.length,
      limitedCount,
      documentOutcomes
    },
    added
  };
}

/** What a reader gets of `list` at `now`: the warnings in force and the counts for that instant. No log line, no refusal. */
function viewAt(list: CachedList, now: Date, feed: NationalCapFeed): NationalCapResult {
  // A linked warning with no rings is geometry-unavailable on every read, not only the one that
  // refreshed: a warning outside the refresh's active view (an Update that has since expired
  // superseded it) skipped the polygon stage and `refreshView`'s flag, and reappears here once it
  // is active again. Flagged on a copy, never on the cached record.
  const warnings = filterActiveCapWarnings(list.warnings, now).map(warning =>
    warning.linkedPolygonUrl !== undefined && warning.polygons.length === 0 && !warning.polygonUnavailable
      ? { ...warning, polygonUnavailable: true }
      : warning
  );
  const uncertainEndCount = feed.discloseImpossibleExpiry === true ? warnings.filter(hasUncertainExpiry).length : 0;
  const testMessages = testMessagesInForce(list.warnings, now);
  return {
    warnings,
    unavailableCount: unavailableAt(list, now, feed),
    indexTrimmed: list.indexTrimmed,
    // Derived over the *returned* view, never cached: an inline flattener
    // flag and a failed linked hop both count here, and a warning that has
    // since expired must stop counting.
    polygonUnavailableCount: warnings.filter(warning => warning.polygonUnavailable).length,
    // A copy: the cached counts are never handed to a caller to mutate.
    documentOutcomes: { ...list.documentOutcomes },
    ...(list.limitedCount > 0 ? { limitedCount: list.limitedCount } : {}),
    ...(uncertainEndCount > 0 ? { uncertainEndCount } : {}),
    ...(testMessages.length > 0 ? { testMessages } : {})
  };
}

/** A parsed linked-polygon document, as cached. */
interface PolygonCacheEntry {
  rings: Array<Array<[number, number]>>;
  trimmed: boolean;
  failed: number;
  /** As `isReread` of the warning. */
  isReread?: true;
}

/**
 * A cached document or polygon with the URL its body was fetched from: the effective one, after
 * `upgradeFeedLink`. Compared as an exact string; a read for another URL is a miss. A wrapper, so
 * the URL never becomes a field of the record a caller receives.
 */
interface FetchedFrom<T> {
  url: string;
  body: T;
}

/** What the polygon stage needs from the index entry a warning came from. */
interface EntryVersion {
  /** The entry's `versionToken`. */
  token: string;
  /** The entry's `documentTtl`. */
  ttl: number;
}

/** The state of one refresh, readable by a caller whose budget ends before the refresh does. */
interface RefreshProgress {
  /** Whether the index has been read and normalised; before that there is no view. */
  indexRead: boolean;
  /** Loaded warnings by index position, in completion order. The polygon stage mutates these. */
  assembled: Map<number, NationalCapWarning>;
  /** The records that share the area file of another one, by that one (`polygonFetchList`); set with the polygon stage. */
  siblings: PolygonFetchPlan['siblings'];
  /** Index positions whose document has settled, loaded or not. */
  settled: Set<number>;
  /** How the document of a settled position failed. */
  failed: Map<number, Exclude<DocumentOutcome['kind'], 'loaded'>>;
  entryCount: number;
  /** What names the entry and the document of each index position; set with `entryCount`. */
  entryNames: ReadonlyArray<Pick<ListEntry, 'identifier' | 'key'>>;
  /** The positions, a part of `documentsUnreachable`, that the publisher's request limit kept back. */
  limited: Set<number>;
  /**
   * Entries dropped at the index (normalisation drops plus `parseIndex`'s `unpaired`: SACHET HTML
   * links it could not read, or a strict or windowed index's non-element members; plus its
   * `unknownMembers`, that index's unrecognised structured envelope members) plus
   * documents that settled `unusable`, `refused` or `unreachable`. Unsettled documents are added
   * by `refreshView`, not here.
   */
  unavailableCount: number;
  /** Documents settled `loaded` (fresh fetch or document-cache hit). */
  documentsLoaded: number;
  /** Documents settled `unusable`: a body arrived and could not be used. */
  documentsUnusable: number;
  /** Documents settled `refused`: the fetch got a definitive 4xx other than 429. */
  documentsRefused: number;
  /** Documents settled `unreachable`: the fetch failed any other way. */
  documentsUnreachable: number;
  indexTrimmed: boolean;
  /** Whether the index envelope was not quiet (`CachedList.indexEnvelopeUnquiet`); set with `indexTrimmed`. */
  indexEnvelopeUnquiet: boolean;
  /** Whether the index was read by a retry rather than the first attempt (decides list caching). */
  indexReadOnRetry: boolean;
}

/**
 * The refresh's assembled set at this instant, as a list a reader cannot change: every warning is
 * a copy, every index entry not yet settled counts unavailable, and a linked warning in the active
 * view still without geometry is geometry-unavailable. The per-document outcomes come from the
 * refresh's counters, with `unsettled` derived here from the same loop that counts the unsettled
 * entries unavailable. The refresh's own completion and its 40 s deadline read this same function,
 * so a late caller and the cache see one assembly rule.
 */
function refreshView(progress: RefreshProgress, now: Date): CachedList {
  // At once for a file that was read again, whose warnings are always printed, and for a large drawing, which leaves
  // none out. The rings of any other file wait for the end of the polygon stage, as the answer before that end can print
  // a sibling at country level.
  applyRepresentativeGeometry(progress.siblings, ({ isReread, largeOutline }) => isReread === true || largeOutline !== undefined);
  const warnings = assembledWarnings(progress.assembled).map(freshCopy);
  const active = new Set(filterActiveCapWarnings(warnings, now));
  for (const warning of warnings) {
    if (active.has(warning) && warning.linkedPolygonUrl !== undefined && warning.polygons.length === 0) {
      warning.polygonUnavailable = true;
    }
  }
  let unsettled = 0;
  for (let index = 0; index < progress.entryCount; index++) {
    if (!progress.settled.has(index)) {
      unsettled += 1;
    }
  }
  return {
    warnings,
    unavailableCount: progress.unavailableCount + unsettled,
    indexTrimmed: progress.indexTrimmed,
    indexEnvelopeUnquiet: progress.indexEnvelopeUnquiet,
    documentOutcomes: {
      loaded: progress.documentsLoaded,
      unusable: progress.documentsUnusable,
      refused: progress.documentsRefused,
      unreachable: progress.documentsUnreachable,
      unsettled
    },
    limitedCount: progress.limited.size,
    entries: progress.entryNames.map((name, position) => {
      const record = progress.assembled.get(position);
      const isLimited = progress.limited.has(position);
      return record
        ? { ...name, isLimited, outcome: 'loaded', warning: freshCopy(record) }
        : { ...name, isLimited, outcome: progress.failed.get(position) ?? 'unsettled' };
    })
  };
}

/**
 * The loaded warnings that are not shown at `now` and may be in force, by fault: an unreadable status,
 * on every feed, an impossible expiry, on a feed that sets `discloseImpossibleExpiry`, and a first
 * message marked `AllClear` (`countFirstAllClears`), on every feed. No warning is in two of these numbers,
 * and none of them is in the active view: `countImpossibleExpiries` takes only a record that the list as
 * published neither shows nor counts for its status, and neither it nor the status count takes an `AllClear`.
 *
 * `otherBlocks` counts texts, not messages: a second text in the chosen language of a message, on every
 * feed. Its message can be in the active view or in another number, because that is about its first text.
 */
function withheldAt(
  list: CachedList,
  now: Date,
  feed: NationalCapFeed
): { impossibleExpiry: number; unreadableStatus: number; otherBlocks: number; firstAllClear: number } {
  return {
    impossibleExpiry: feed.discloseImpossibleExpiry === true ? countImpossibleExpiries(list.warnings, now) : 0,
    unreadableStatus: judgeActiveCapWarnings(list.warnings, now).unread.length,
    otherBlocks: countOtherCapBlocks(list.warnings, now),
    firstAllClear: countFirstAllClears(list.warnings, now)
  };
}

/**
 * The unavailable total of a list at `now`: what the refresh could not read, plus the loaded warnings
 * that a fault hides at that instant (`withheldAt`).
 * Every reader of the total uses this one function with the instant it filters at, so the count, the
 * empty-view refusal and the cache decision agree. Computed on each read and never stored (G6).
 */
function unavailableAt(list: CachedList, now: Date, feed: NationalCapFeed): number {
  const { impossibleExpiry, unreadableStatus, otherBlocks, firstAllClear } = withheldAt(list, now, feed);
  return list.unavailableCount + impossibleExpiry + unreadableStatus + otherBlocks + firstAllClear;
}

/**
 * Whether a read view must be refused rather than returned: the index envelope was not quiet, the
 * view at the read instant holds no warning, nothing is counted unavailable and the index was not
 * trimmed. The read-time twin of the parse-time rule for a member-less envelope (`capParse.ts`):
 * an empty answer needs a quiet envelope. Any active warning, any unavailable count, or a trimmed
 * index keeps its existing answer (the trimmed branch already renders its own not-an-all-clear
 * text, G8). Pure; `active` is `filterActiveCapWarnings(list.warnings, now)` and `unavailableCount`
 * is `unavailableAt(list, now, feed)`, both for the same instant.
 */
function refusesEmptyView(
  list: CachedList,
  active: readonly NationalCapWarning[],
  unavailableCount: number
): boolean {
  return list.indexEnvelopeUnquiet && active.length === 0 && unavailableCount === 0 && !list.indexTrimmed;
}

/** The loaded warnings in index order (the assembly Map is in completion order). */
function inIndexOrder(assembled: Map<number, NationalCapWarning>): NationalCapWarning[] {
  return [...assembled.entries()].sort((a, b) => a[0] - b[0]).map(([, warning]) => warning);
}

/**
 * The loaded warnings with the copies of one warning merged (`collapseEqualCapCopies`,
 * `capMessageSignature`, `mergeCapCopies`). SMN Argentina lists one warning at two index URLs, and
 * also gives one CAP identity to different warnings of a batch. So records with one identity merge
 * only when the reader would see the same warning: equal text, equal lifecycle fields, and a drawn
 * area on both or on neither. Then they become one record, the copy at the lower index position with
 * the areas and the references of every copy, and every count the renderer derives from the list
 * counts the warning once. The merged-in copy loaded and settled, so it is not unavailable. A record
 * that differs keeps its own index position, text and area beside them, and the lifecycle filter
 * judges each one. At worst a warning renders and counts twice; none is lost. In index order; the merge returns new records and never mutates the assembly.
 */
function assembledWarnings(assembled: Map<number, NationalCapWarning>): NationalCapWarning[] {
  return collapseEqualCapCopies(inIndexOrder(assembled), mergeCapCopies, capMessageSignature);
}

/** The polygon stage's work: the warnings to fetch for, and the copies each one stands for. */
interface PolygonFetchPlan {
  /** One representative per CAP identity and polygon URL, plus every copy with no full identity. */
  fetch: NationalCapWarning[];
  /** Representative → the other copies (index order) of its identity that link the same URL. */
  siblings: Map<NationalCapWarning, NationalCapWarning[]>;
}

/** The name of the area file that the copies of one message share; undefined for a copy with no full identity or no link. */
function sharedFileKey(warning: NationalCapWarning): string | undefined {
  const identity = capIdentityKey(warning);
  return identity === undefined || warning.linkedPolygonUrl === undefined
    ? undefined
    : JSON.stringify([identity, warning.linkedPolygonUrl]);
}

/**
 * The view's linked warnings still without geometry, one fetch per CAP identity and polygon URL: the
 * copy with the shortest document lifetime (`documentTtl`) is the representative, the first in index
 * order among equals, and every other copy of that identity linking the same URL is its sibling. A
 * longer-lived representative would answer for an undated copy from a polygon up to 24 hours old,
 * and a moved area would stay hidden. This holds for every group, whether `assembledWarnings` merges it into
 * one record or keeps one record per copy (different text, times or lifecycle fields):
 * either way the copies cite one resource, so one GET serves them all: N GETs of one slow polygon
 * would spend the refresh deadline that a distinct warning's polygon needs. After the stage,
 * `applyRepresentativeGeometry` gives each sibling the representative's rings or its
 * missing-geometry state. A copy with no full identity is always fetched on its own.
 */
function polygonFetchList(
  assembled: Map<number, NationalCapWarning>,
  view: NationalCapWarning[],
  lifetimeOf: (warning: NationalCapWarning) => number
): PolygonFetchPlan {
  const candidates = new Set(
    view.filter(warning => warning.linkedPolygonUrl !== undefined && warning.polygons.length === 0)
  );
  const copiesByKey = new Map<string, NationalCapWarning[]>();
  const chosen = new Set<NationalCapWarning>();
  for (const warning of inIndexOrder(assembled)) {
    if (!candidates.has(warning)) {
      continue;
    }
    const key = sharedFileKey(warning);
    if (key === undefined) {
      chosen.add(warning);
      continue;
    }
    const copies = copiesByKey.get(key);
    if (copies === undefined) {
      copiesByKey.set(key, [warning]);
    } else {
      copies.push(warning);
    }
  }
  const siblings = new Map<NationalCapWarning, NationalCapWarning[]>();
  for (const copies of copiesByKey.values()) {
    const representative = copies.reduce((best, copy) => (lifetimeOf(copy) < lifetimeOf(best) ? copy : best));
    siblings.set(representative, copies.filter(copy => copy !== representative));
    chosen.add(representative);
  }
  return { fetch: view.filter(warning => chosen.has(warning)), siblings };
}

/**
 * Give each sibling its representative's geometry outcome after the polygon stage: the rings (each
 * copied, so no two records share an array), or the missing-geometry state (`polygonUnavailable`,
 * `geometryTrimmed`, `ringsDropped`, and a large drawing, which is shared), and `isReread`. Each copy then keeps its
 * own record with the geometry the one shared GET produced. Where `assembledWarnings` merges the group, it unions equal rings once and
 * ORs the same flags, so the merged record is the same as with one copy.
 */
function applyRepresentativeGeometry(
  siblings: PolygonFetchPlan['siblings'],
  isDue: (representative: NationalCapWarning) => boolean = () => true
): void {
  for (const [representative, copies] of siblings) {
    if (!isDue(representative)) {
      continue;
    }
    for (const copy of copies) {
      copy.polygons = representative.polygons.map(ring => [...ring]);
      if (representative.polygonUnavailable) {
        copy.polygonUnavailable = true;
      }
      if (representative.largeOutline) {
        copy.largeOutline = representative.largeOutline;
      }
      if (representative.geometryTrimmed) {
        copy.geometryTrimmed = true;
      }
      if (representative.ringsDropped !== undefined) {
        copy.ringsDropped = representative.ringsDropped;
      }
      if (representative.isReread) {
        copy.isReread = true;
      }
    }
  }
}

/** An index entry's stamp as published, trimmed; `''` when the index gives none. */
function indexStamp(entry: NormalizedCapIndexEntry): string {
  return entry.published?.trim() ?? '';
}

function polygonKey(countryCode: string, token: string): string {
  return Cache.generateKey('nationalcap', 'poly', countryCode, token);
}

function listKeyFor(countryCode: string): string {
  return Cache.generateKey('nationalcap', 'list', countryCode);
}

/**
 * A per-refresh copy of a cached document record. The polygon stage writes
 * only into these, never into a cache value — otherwise one polygon timeout
 * would render that alert country-level for as long as the document is kept.
 */
function freshCopy(record: NationalCapWarning): NationalCapWarning {
  return {
    ...record,
    polygons: record.polygons.map(ring => [...ring]),
    polygonUnavailable: record.polygonUnavailable,
    geometryTrimmed: record.geometryTrimmed,
    ringsDropped: record.ringsDropped
  };
}
