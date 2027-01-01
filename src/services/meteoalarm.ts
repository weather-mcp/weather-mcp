/**
 * Service for the MeteoAlarm country warning feeds
 * (https://feeds.meteoalarm.org/api/v1/warnings/feeds-<country>).
 *
 * MeteoAlarm (EUMETNET) aggregates the official severe-weather warnings of
 * the European national meteorological services as keyless per-country CAP
 * JSON feeds. There is no pan-Europe aggregate on the keyless tier — one
 * fetch per country.
 *
 * Two sources:
 * - 37 countries: the JSON feed, one request for the whole country. When it is too slow or too large, and
 *   for no other failure, the short list of the country stands in (`getFeedOrShortList`): on 2026-12-24 the
 *   Swiss feed took 15.7 s of the 30 s it has, while its list and documents came in seconds.
 * - The Netherlands (`source: 'atom'`): MeteoAlarm's short Atom list
 *   (`/feeds/meteoalarm-legacy-atom-netherlands`) and the CAP documents that it names. On 2026-12-24 the
 *   Dutch JSON feed was 38,093,116 bytes and took 67 s, over the 30 s limit, so every call failed. 17,022 of
 *   its 17,034 entries were green ones of the water authority, which stay for days. The list was 55 KB and
 *   named the same ten warnings. **The list leaves out a warning that starts after tomorrow and a warning
 *   with no end time**, so the renderer never gives an all-clear from it. It is contract (F2): a list that
 *   fails, is stale, or is not whole is an error, a document that was not read is counted, and nothing falls
 *   back to the Dutch JSON feed. The list is reached only with an `Accept` of any type: `application/json` gets a 406.
 *
 * Load-bearing behaviours, all observed live (2026-08-13):
 * - `info[]` is duplicated per language; the `en`-prefixed entry is selected
 *   with a fallback to the first.
 * - Feeds contain expired warnings (Germany: 161 published, 51 unexpired) —
 *   client-side expiry filtering is mandatory, and it must run at **read
 *   time**: a cached list must never serve a warning that expired since it
 *   was cached.
 * - `Update` messages carry `references` naming the messages they replace
 *   (`sender,identifier,sent`); after expiry filtering, the message a
 *   surviving Update names is dropped (supersession). A reference names one
 *   message, not every message that shares an identifier.
 * - A feed can list one CAP message more than once (same `sender`,
 *   `identifier` and `sent`, each copy under its own feed `uuid`). Copies are
 *   merged into one record at the first copy's position, with `areaDesc`
 *   unioned, before the list is cached, so a count and the display cap see one
 *   message, but only when every copy agrees on its lifecycle fields
 *   (`expires`, `msgType`, `status`, `references`, `onset`) and on its level
 *   and event (`colour`, `severity`, `event`); a group that disagrees keeps
 *   every copy, each listed and counted with its own level and areas. A record missing any part of the triple is
 *   never merged: identity is the full triple, never the identifier alone.
 * - Payloads are large and uncompressed (Germany 2.76 MB) — the parsed
 *   result is cached for the alerts TTL (5 min) and the feed is never
 *   fetched per-request without the cache in front.
 *
 * Errors are `MeteoAlarmRequestError`s with fixed, pre-written messages (the
 * GeoMet precedent — no `ApiError` union change): upstream body text and
 * axios text are never forwarded, and the retry decision is the error's
 * `transient` flag, never its message.
 *
 * Licence terms honoured downstream (renderer): alerts display unmodified,
 * attribution "EUMETNET – MeteoAlarm" plus the national service, time of
 * issue always shown.
 */

import { isDeepStrictEqual } from 'node:util';
import axios, { AxiosInstance, AxiosRequestConfig } from 'axios';
import type {
  MeteoAlarmCapAlert,
  MeteoAlarmCapInfo,
  MeteoAlarmCountryFeed,
  MeteoAlarmDocumentOutcomes,
  MeteoAlarmFeedResponse,
  MeteoAlarmFeedWarning,
  MeteoAlarmWarning,
  MeteoAlarmWarningList
} from '../types/meteoalarm.js';
import { describeErrorForLogging, logger } from '../utils/logger.js';
import { getUserAgent } from '../utils/version.js';
import { Cache, type CacheStats } from '../utils/cache.js';
import { withRequestDeadline } from '../utils/httpDeadline.js';
import { isConnectionFailureCode } from '../utils/connectionFailure.js';
import { CacheConfig } from '../config/cache.js';
import {
  capLifecycleBaseFields,
  chooseInfo,
  collapseAgreeingCapCopies,
  countOtherBlocks,
  filterCapLifecycle,
  hasInfoContent,
  judgeCapLifecycle,
  namesEarlierMessage,
  otherInfoBlocks,
  parseCapReferences,
  SKIPPED_EMPTY_BLOCK,
  type CapOtherBlock
} from '../utils/capActiveFilter.js';
import { MAX_DOCUMENT_BYTES, MAX_RINGS_PER_WARNING, parseCapDocument, parseCapPolygon } from '../utils/capParse.js';
import { readCapStatus, statusWithoutContent } from '../utils/capStatus.js';
import { capInstantMs } from '../utils/capTime.js';
import {
  isMeteoAlarmIndexStale,
  METEOALARM_DOCUMENT_ROOT,
  METEOALARM_INDEX_MAX_BYTES,
  MeteoAlarmIndexError,
  readMeteoAlarmIndex,
  type MeteoAlarmIndex,
  type MeteoAlarmListedDocument
} from '../utils/meteoAlarmIndex.js';
import { hasNoArea } from '../utils/metAlertsMatch.js';
import type { Ring } from '../utils/pointInPolygon.js';
import { sharedPull } from '../utils/sharedPull.js';
import { backoffFitsToolBudget, remainingToolBudgetMs } from '../utils/toolBudget.js';
import { decodeDoubledAmpersand } from '../utils/upstreamText.js';

export interface MeteoAlarmServiceConfig {
  baseURL?: string;
  timeout?: number;
}

/**
 * The margin around a drawn area for the countries that have one (`nearKm`), in kilometres. The outlines are
 * simplified, so a town can lie outside the outline of the warning that names its own region. The largest such
 * error found was 0.9 km (Haparanda); Chur and Neuchâtel lie 0.3 km outside, Sion and Stirling 0.1 km
 * (2026-12-26, recorded feeds and lists of 2023 to 2026). No publisher states how large the error can be, so
 * the margin is more than five times that.
 *
 * In Norway, on the same day: Kristiansand and Andenes lie 0.2 km outside a warning, Oslo 0.3 km, and Haugesund
 * 4.1 km outside a coastal one. Coastal warnings are drawn along the shore only, so a town farther inland is not
 * reached: Bergen lies 7.9 km from the nearest gale outline.
 */
export const NEAR_OUTLINE_KM = 5;

/**
 * MeteoAlarm membership: lowercase ISO 3166-1 alpha-2 country code → feed
 * slug, display name, and (where known) the national meteorological service
 * for the attribution footer.
 *
 * Every slug in this table was live-verified (HTTP 200 JSON with a
 * `warnings` array) on 2026-08-13 — 38/38 members passed after one
 * correction (`mk`: `north-macedonia` 404'd; the live slug is
 * `republic-of-north-macedonia`). A country absent from this map routes to
 * the not-covered message by design, so the map degrades gracefully; never
 * add an unverified slug.
 *
 * A `service` is the publisher's own name, as the feed gives it in `senderName` where no page was read. Cyprus,
 * Luxembourg, Malta, North Macedonia and Romania have none: their feeds were empty on 2026-12-24. Malta's was
 * never seen to hold a warning, so an empty Maltese list gives no ✅ (`unservedAlertPlaces.ts`).
 */
export const COUNTRY_FEEDS: Record<string, MeteoAlarmCountryFeed> = {
  at: { slug: 'austria', name: 'Austria', service: 'GeoSphere Austria' },
  be: { slug: 'belgium', name: 'Belgium', service: 'Royal Meteorological Institute of Belgium' },
  ba: {
    slug: 'bosnia-herzegovina',
    name: 'Bosnia and Herzegovina',
    // Two services publish into the one feed.
    service:
      'Hydrometeorological Institute of Federation of Bosnia and Herzegovina and ' +
      'Republic Hydrometeorological Service of the Republic of Srpska'
  },
  bg: { slug: 'bulgaria', name: 'Bulgaria', service: 'NIMH' },
  hr: { slug: 'croatia', name: 'Croatia', service: 'DHMZ' },
  cy: { slug: 'cyprus', name: 'Cyprus' },
  cz: { slug: 'czechia', name: 'Czechia', service: 'CHMI' },
  dk: { slug: 'denmark', name: 'Denmark', service: 'Danish Meteorological Institute' },
  ee: { slug: 'estonia', name: 'Estonia', service: 'Estonian Environment Agency', readsOutlines: true, nearKm: NEAR_OUTLINE_KM },
  fi: { slug: 'finland', name: 'Finland', service: 'Finnish Meteorological Institute' },
  fr: { slug: 'france', name: 'France', service: 'Météo-France' },
  de: { slug: 'germany', name: 'Germany', service: 'Deutscher Wetterdienst' },
  gr: { slug: 'greece', name: 'Greece', service: 'Hellenic National Meteorological Service' },
  hu: { slug: 'hungary', name: 'Hungary', service: 'Hungarian Meteorological Service' },
  is: { slug: 'iceland', name: 'Iceland', service: 'Icelandic Meteorological Office' },
  ie: { slug: 'ireland', name: 'Ireland', service: 'Met Éireann' },
  il: { slug: 'israel', name: 'Israel', service: 'Israel Meteorological Service' },
  it: { slug: 'italy', name: 'Italy', service: 'Italian Air Force National Meteorological Service' },
  lv: {
    slug: 'latvia',
    name: 'Latvia',
    service: 'Latvian Environment, Geology and Meteorology Centre',
    // The sea areas of the Gulf of Riga have no outline, so such a warning may apply anywhere in the country.
    readsOutlines: true,
    nearKm: NEAR_OUTLINE_KM
  },
  lt: { slug: 'lithuania', name: 'Lithuania', service: 'Lithuanian Hydrometeorological Service under the Ministry of Environment' },
  lu: { slug: 'luxembourg', name: 'Luxembourg' },
  mt: { slug: 'malta', name: 'Malta' },
  md: { slug: 'moldova', name: 'Moldova', service: 'Autoritatea de Meteorologie și Monitoring de Mediu' },
  me: { slug: 'montenegro', name: 'Montenegro', service: 'Zavod za hidrometeorologiju i seizmologiju' },
  nl: {
    slug: 'netherlands',
    name: 'Netherlands',
    service: 'KNMI',
    source: 'atom',
    // Two pages: on 2026-12-24 the first said "no warnings" while the second showed the three in force.
    officialPages:
      'https://www.knmi.nl/nederland-nu/weer/waarschuwingen (land) and ' +
      'https://www.knmi.nl/nederland-nu/weer/waarschuwingen-en-verwachtingen/waarschuwingen-kust-en-noordzee (coast and North Sea)'
  },
  mk: { slug: 'republic-of-north-macedonia', name: 'North Macedonia' },
  no: { slug: 'norway', name: 'Norway', service: 'MET Norway', readsOutlines: true, nearKm: NEAR_OUTLINE_KM },
  pl: { slug: 'poland', name: 'Poland', service: 'IMGW-PIB' },
  pt: { slug: 'portugal', name: 'Portugal', service: 'IPMA' },
  ro: { slug: 'romania', name: 'Romania' },
  rs: { slug: 'serbia', name: 'Serbia', service: 'RHMS Serbia' },
  sk: { slug: 'slovakia', name: 'Slovakia', service: 'SHMÚ' },
  si: { slug: 'slovenia', name: 'Slovenia', service: 'ARSO' },
  es: { slug: 'spain', name: 'Spain', service: 'AEMET' },
  se: { slug: 'sweden', name: 'Sweden', service: 'SMHI', readsOutlines: true, nearKm: NEAR_OUTLINE_KM },
  ch: { slug: 'switzerland', name: 'Switzerland', service: 'MeteoSwiss', readsOutlines: true, nearKm: NEAR_OUTLINE_KM },
  gb: { slug: 'united-kingdom', name: 'United Kingdom', service: 'UK Met Office', readsOutlines: true, nearKm: NEAR_OUTLINE_KM },
  ua: { slug: 'ukraine', name: 'Ukraine', service: 'Ukrainian Hydrometeorological Center' }
};

/**
 * Whether a country (lowercase ISO 3166-1 alpha-2 code) has a MeteoAlarm
 * feed in the verified membership map.
 */
export function isMeteoAlarmCountry(countryCode: string): boolean {
  return Object.prototype.hasOwnProperty.call(COUNTRY_FEEDS, countryCode);
}

/**
 * Select the language variant to render: the first `en`-prefixed `info`
 * entry (`en`, `en-GB`, …), falling back to the first entry. Feeds without
 * an English variant render in their own language, unmodified (a licence
 * term either way). The feed is not validated: a `language` that is no text
 * reads as absent, so it never fails the country, and its block can still be
 * the first entry.
 */
export function selectEnglishInfo(info: MeteoAlarmCapInfo[] | undefined): MeteoAlarmCapInfo | undefined {
  if (!info || info.length === 0) {
    return undefined;
  }
  const isEnglish = ({ language }: { language?: unknown }): boolean =>
    typeof language === 'string' && language.toLowerCase().startsWith('en');
  return info.find(isEnglish) ?? info[0];
}

/**
 * Parse a MeteoAlarm `awareness_level` parameter value
 * (`"2; yellow; Moderate"`) into its colour segment, lowercased. Malformed
 * values return `undefined` — never a throw. A non-string value (a number, an
 * object) is malformed too: the entry has no colour and stays a warning.
 */
export function parseAwarenessColour(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length === 0) {
    return undefined;
  }
  const parts = value.split(';').map(part => part.trim().toLowerCase());
  const colour = parts[1];
  if (!colour || !/^[a-z]+$/.test(colour)) {
    return undefined;
  }
  return colour;
}

/**
 * Narrow a raw CAP `responseType` at the parse boundary: keep the string
 * elements of an array. A non-array, or an array with no string element,
 * returns `undefined`, so the parsed record omits the key.
 */
function parseResponseType(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const strings = value.filter((entry): entry is string => typeof entry === 'string');
  return strings.length > 0 ? strings : undefined;
}

/**
 * Whether an active MeteoAlarm entry states that no warning is in force:
 * its awareness colour is `green` (MeteoAlarm's own "no particular awareness
 * required" level), or its `responseType` includes `AllClear` (exact string)
 * **and** the entry itself shows that it is over (`isOverAtIssue`).
 *
 * `AllClear` alone proves nothing: the Icelandic Meteorological Office puts it
 * on every warning, first messages and updates alike, and reading the word
 * alone gave a ✅ for Iceland with five warnings in force (G371).
 *
 * Positive-assertion-only: an entry with no colour or an unknown colour stays
 * a warning. `responseType: ["None"]` is **not** a no-warning signal: Poland,
 * Switzerland, Slovakia, Serbia, Greece, Sweden and Hungary publish real
 * yellow, orange and red warnings with it. No text field is read (identifier,
 * event, headline, description), in any language.
 */
export function isMeteoAlarmNonWarning(
  warning: Pick<MeteoAlarmWarning, 'colour' | 'responseType'> & ValidityFields
): boolean {
  return (
    warning.colour === 'green' || ((warning.responseType?.includes('AllClear') ?? false) && isOverAtIssue(warning))
  );
}

/** The fields that show whether a message was over when it was sent. */
type ValidityFields = Partial<Pick<MeteoAlarmWarning, 'identifier' | 'sent' | 'expires' | 'references' | 'referenceIdentities'>>;

/**
 * Whether a message names an earlier one and its validity ends no later than its own `sent`: the shape of all
 * 20 saved German cancellations. A time that names no certain moment proves no end, and neither does a
 * reference to nothing, to the message itself, or without a sender (`namesEarlierMessage`).
 */
function isOverAtIssue(warning: ValidityFields): boolean {
  const sent = capInstantMs(warning.sent);
  const expires = capInstantMs(warning.expires);
  return namesEarlierMessage(warning) && sent !== undefined && expires !== undefined && expires <= sent;
}

/**
 * Extract the referenced identifiers from a CAP `references` value: a
 * space-separated list of `sender,identifier,sent` triples. Entries without
 * a comma are taken as bare identifiers (permissive — feeds vary).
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

/**
 * Read-time filter pipeline — the shared CAP lifecycle core,
 * `filterCapLifecycle` (`src/utils/capActiveFilter.ts`), in order:
 *  1. an `Actual` `Cancel` retires the message each of its references names
 *     (sender, identifier, sent; a bare or partial reference retires only a
 *     unique match), whether or not the `Cancel` itself has expired;
 *  2. drop `Cancel` messages and every status but `Actual` and an absent one
 *     (`getWarnings` counts the unreadable ones);
 *  3. drop warnings already expired at `now`; an `expires` that names no
 *     certain moment (30 February, no time zone) never ends a warning;
 *  4. drop the message a *surviving* `Update` names (supersession —
 *     deliberately after expiry, so references held by expired Updates are
 *     inert; an Update whose own `expires` names no certain moment retires
 *     nothing, and none retires a message that expires at or before the
 *     Update's `onset`), and drop the cancelled ones.
 *
 * Pure and exported for tests; `getWarnings` applies the same rules on every
 * return, cached or fresh (`readView`) — a stale cache entry must never serve
 * a warning that expired after it was cached.
 */
export function filterActiveWarnings(warnings: MeteoAlarmWarning[], now: Date): MeteoAlarmWarning[] {
  return filterCapLifecycle(warnings, now);
}

/**
 * Merge two copies of one CAP message: the first copy's record with the union
 * of both copies' `areaDesc`. Call it only for copies whose lifecycle fields,
 * level and event agree (`collapseAgreeingCopies` checks). It is local, not `mergeCapAreas`, because a
 * MeteoAlarm record holds its outlines in another form (`rings`, with `outlineComplete`), and only for a country
 * with `readsOutlines`. The union only adds areas the
 * publisher stated, so the second half of a split message is never dropped.
 * Areas keep order, exact duplicates are dropped, and neither input is mutated. The outlines are those of both
 * copies, complete only when both are.
 */
export function mergeMeteoAlarmAreas(first: MeteoAlarmWarning, duplicate: MeteoAlarmWarning): MeteoAlarmWarning {
  const areaDesc = [...first.areaDesc];
  for (const area of duplicate.areaDesc) {
    if (!areaDesc.includes(area)) {
      areaDesc.push(area);
    }
  }
  return {
    ...first,
    areaDesc,
    ...(first.rings || duplicate.rings
      ? boundedOutline(
          [...(first.rings ?? []), ...(duplicate.rings ?? [])],
          first.outlineComplete === true && duplicate.outlineComplete === true
        )
      : {})
  };
}

/** At most `MAX_RINGS_PER_WARNING` rings. When more came, the outline is not complete, so no ring is dropped in silence. */
function boundedOutline(rings: readonly Ring[], complete: boolean): Pick<MeteoAlarmWarning, 'rings' | 'outlineComplete'> {
  return { rings: rings.slice(0, MAX_RINGS_PER_WARNING), outlineComplete: complete && rings.length <= MAX_RINGS_PER_WARNING };
}

/** What a country's row says of its outlines. */
type OutlineSettings = Pick<MeteoAlarmCountryFeed, 'readsOutlines' | 'nearKm'>;

/**
 * The outlines of the areas of one `info` block. A `polygon` is one text or a list of texts, in CAP's order
 * `lat,lon`. An area with no polygon, one with a `circle` (which is not read), a polygon that cannot be read, or one that encloses no area makes the
 * outline incomplete; every ring that can be read stays, because a point on it still matches.
 */
export function readOutline(areas: readonly unknown[]): { rings: Ring[]; complete: boolean } {
  const rings: Ring[] = [];
  let complete = areas.length > 0;
  for (const area of areas) {
    const polygon = isPlainObject(area) ? area.polygon : undefined;
    const texts: unknown[] = Array.isArray(polygon) ? polygon : [polygon];
    complete &&= texts.length > 0 && !(isPlainObject(area) && hasCircle(area.circle));
    for (const text of texts) {
      const ring = typeof text === 'string' ? parseCapPolygon(text) : null;
      complete &&= ring !== null && !hasNoArea(ring);
      if (ring) {
        rings.push(ring);
      }
    }
  }
  return { rings, complete };
}

/**
 * Whether another `info` block of the message has an outline that cannot be read whole, or a ring that is not
 * among `rings`. The blocks are one warning in several languages, so what only one of them draws can still hold
 * the point. A block with no areas, or with fewer, says nothing against `rings`.
 */
export function drawsMore({ area }: MeteoAlarmCapInfo, rings: readonly Ring[]): boolean {
  const areas: unknown = area;
  if (areas === undefined || areas === null || (Array.isArray(areas) && areas.length === 0)) {
    return false;
  }
  const other = readOutline(Array.isArray(areas) ? areas : []);
  const known = new Set(rings.map(ring => JSON.stringify(ring)));
  return !other.complete || other.rings.some(ring => !known.has(JSON.stringify(ring)));
}

function hasCircle(circle: unknown): boolean {
  return circle !== undefined && circle !== null && !(Array.isArray(circle) && circle.length === 0);
}

/**
 * Collapse copies of one CAP message (equal full `sender`, `identifier`,
 * `sent` triple) into one record at the first copy's position, areas unioned,
 * but only when every copy in the group agrees on its lifecycle fields, its
 * level and its event. A group with any disagreement passes through unchanged,
 * every copy at its original position, so the lifecycle filter judges each copy
 * as before. A record missing any part of the triple always passes through.
 *
 * The rule lives in `collapseAgreeingCapCopies` (`src/utils/capActiveFilter.ts`),
 * shared with national CAP; the signature is MeteoAlarm's own
 * (`meteoAlarmCopySignature`).
 */
export function collapseAgreeingCopies(warnings: MeteoAlarmWarning[]): MeteoAlarmWarning[] {
  return collapseAgreeingCapCopies(warnings, mergeMeteoAlarmAreas, meteoAlarmCopySignature);
}

/**
 * MeteoAlarm's copy-agreement signature: the shared lifecycle fields
 * (`capLifecycleBaseFields`) plus the warning disposition
 * (`isMeteoAlarmNonWarning`), in place of national CAP's raw `responseType`,
 * plus the level (`colour`, `severity`) and the `event`. A record has no
 * `effective`; with one, this must compare it, because the filter reads it.
 *
 * The level and the event are compared because the merged record is the first copy
 * with the areas of both: a yellow copy would hide an orange one, or give its own level
 * to the areas of the other. If any copy of a message differs, all its copies stay entries of
 * their own, each listed and counted, also those that agree. The event is the chosen name (`eventName`), so two
 * copies that both say `Yellow Warning`, one for rain and one for wind, stay two. An absent level differs from a present one. Headline, description, instruction
 * and areas are not compared: copies that differ only there still merge.
 *
 * The disposition is what the render reads to keep or drop a record, so a
 * green (or ended `AllClear`) copy and a warning copy of one message never merge:
 * a first-wins merge would carry the first copy's colour and hide the
 * warning behind a false all-clear. An `AllClear` copy that ends nothing is a
 * warning too, and still never merges with a copy without the word, also when the
 * two have one colour. The raw array is not compared, so two warning copies that
 * differ only in a non-`AllClear` `responseType` (`Prepare` against `None`) merge.
 */
export function meteoAlarmCopySignature(warning: MeteoAlarmWarning): string {
  const nonWarning = isMeteoAlarmNonWarning(warning);
  const warningMarkedAllClear = !nonWarning && (warning.responseType?.includes('AllClear') ?? false);
  return JSON.stringify([
    ...capLifecycleBaseFields(warning),
    nonWarning,
    warningMarkedAllClear,
    warning.colour,
    warning.severity,
    warning.event
  ]);
}

/** Outlines under one equal text that a warning is compared with. The saved feeds of 37 countries stay far below. */
const MAX_OUTLINES_COMPARED = 20;

/**
 * The warnings of an answer with each content once: the one issued last, at the place of the first. Austria can send two
 * messages for one district in one version, and its next `Update` seems to name only one of them; Bosnia sends the same
 * warning again with no reference (both seen 2027-01-01). So each stays in force and they read alike. Only for what is listed and counted: the
 * lifecycle, the matching by identifier and the choice between two tries need each message.
 *
 * Only the identifier, the time of issue, the fields of the lifecycle and `responseType` may differ. Every other field is
 * compared, a new one too. The outlines are large, so they are never written out (G424), and are compared only between
 * warnings that are equal in the rest, with the last `MAX_OUTLINES_COMPARED` of them: beyond that a warning stays apart.
 */
export function newestOfEqual(warnings: readonly MeteoAlarmWarning[]): MeteoAlarmWarning[] {
  const newest: MeteoAlarmWarning[] = [];
  const placesByContent = new Map<string, number[]>();
  const issuedMs = ({ sent }: MeteoAlarmWarning): number => capInstantMs(sent) ?? -Infinity;
  for (const warning of warnings) {
    const content = JSON.stringify({
      ...warning,
      identifier: undefined, sent: undefined, status: undefined, msgType: undefined,
      references: undefined, referenceIdentities: undefined, responseType: undefined, rings: undefined
    });
    const places = placesByContent.get(content) ?? [];
    placesByContent.set(content, places);
    const place = places.slice(-MAX_OUTLINES_COMPARED).find(at => isDeepStrictEqual(newest[at].rings, warning.rings));
    if (place === undefined) {
      places.push(newest.push(warning) - 1);
    } else if (issuedMs(warning) > issuedMs(newest[place])) {
      newest[place] = warning;
    }
  }
  return newest;
}

/** What a failed request means for one document of a short list (`MeteoAlarmDocumentOutcomes`). */
type RequestFault = 'refused' | 'unusable' | 'unreachable';

/**
 * A MeteoAlarm failure already classified by `handleError`. `transient` is the
 * retry decision — read by `makeRequest`, decided in exactly one place. `fault` is read only for the
 * documents of a short list, and is not `transient`: a timeout is not retried but is `unreachable`.
 * `feedTooSlow` is set for a timeout and an oversize answer only: the two that let the short list stand in. A plain
 * `Error` subclass on purpose: MeteoAlarm is outside `ApiServiceName` (CLAUDE.md,
 * Error Handling), so `formatErrorForUser` renders `Error: <message>` unchanged. Exported for the alerts
 * handler, which adds where to look (`withWhereToLook`) to these errors only.
 */
export class MeteoAlarmRequestError extends Error {
  constructor(
    message: string,
    public readonly transient: boolean,
    public readonly fault: RequestFault = 'unreachable',
    public readonly feedTooSlow = false
  ) {
    super(message);
    this.name = 'MeteoAlarmRequestError';
  }
}

/**
 * Response-size cap. Design sweep 2026-11-27: `feeds-germany` was 8,631,036 decoded bytes, the largest
 * of nine member feeds probed, in late November. ≥ 8×, rounded up to a multiple of 4 MiB. The headroom
 * is large on purpose: a storm day multiplies the feed, and a cap near today's size would turn that day
 * into an alerts outage for the whole country.
 */
const METEOALARM_MAX_RESPONSE_BYTES = 68 * 1024 * 1024;

/**
 * Most documents read for one short list; the rest are counted. The largest list seen named 267 (Switzerland, a
 * storm day, 2026-12-31), and with the old limit of 200 a call left 67 of them out. This is almost four times that.
 * About 40 documents came in a second that day, so on a longer list the clock ends a refresh before this number
 * does, and the next call goes on from the documents that are kept.
 */
export const MAX_LIST_DOCUMENTS = 1_000;
/**
 * Places for documents, of all countries together: 28 lists as long as that Swiss one. A Swiss warning with its
 * outlines takes about 8 KB, so a full cache is about 60 MB. It does not grow with `MAX_LIST_DOCUMENTS`: when
 * places run out, a document is asked for again and nothing is lost from an answer.
 */
const MAX_KEPT_DOCUMENTS = 7_600;
/** Documents requested at a time. */
const DOCUMENT_CONCURRENCY = 6;
/** Longest time for one document, in ms. */
const DOCUMENT_TIMEOUT_MS = 10_000;
/**
 * No document is requested this long after the refresh began, the list included. With the time of the last
 * document, a Dutch answer then comes in about 30 s at worst, inside the 55 s tool budget.
 */
const DOCUMENT_START_LIMIT_MS = 20_000;
/** The short list of a country is asked when its full feed has run this long, beside the running request. */
export const LIST_START_AFTER_MS = 20_000;
/**
 * The longest that a call waits for the short list, counted from the moment it asks. Together 40 s, so that the
 * answer comes well inside the 55 s tool budget. Like each limit of `sharedPull`, it holds inside a tool call.
 */
export const LIST_WAIT_LIMIT_MS = 20_000;
/**
 * The documents of a list that stands in for a feed end this long after the refresh began, also the one that
 * hangs, so that the call still gets those that were read.
 */
const STAND_IN_READ_LIMIT_MS = LIST_WAIT_LIMIT_MS - 1_000;

/** The one timeout text, also for a caller whose tool budget ends while it waits for a shared refresh. */
const TIMEOUT_TEXT = 'MeteoAlarm request timed out';
const SHAPE_TEXT = 'MeteoAlarm feed returned an unexpected shape';

/** What became of one document of a short list. */
type DocumentResult = MeteoAlarmWarning | RequestFault | 'unsettled';

/** What became of the full feed. */
type FeedOutcome = { ok: true; warnings: MeteoAlarmWarningList } | { ok: false; error: unknown };

/** The calls that wait for one refresh of a list which stands in for a full feed; the last to leave stops it. */
interface ListReaders {
  /** The refresh in `listRefreshes`. No two have the same key, so a stopped one is never joined. */
  pullKey: string;
  count: number;
  stop: AbortController;
}

/**
 * MeteoAlarm country feed client. No API key required.
 */
export class MeteoAlarmService {
  private client: AxiosInstance;
  private cache: Cache<unknown>;
  /** The parsed documents of the short lists, by link. Apart from `cache`, so they never push out a list. */
  private documentCache: Cache<MeteoAlarmWarning>;
  /** The refreshes of the short lists that are running, joined only through `sharedPull`. */
  private listRefreshes = new Map<string, Promise<unknown>>();
  private listReaders = new Map<string, ListReaders>();
  private listGeneration = 0;
  private baseURL: string;
  private timeout: number;
  private maxRetries = 3;

  constructor(config: MeteoAlarmServiceConfig = {}) {
    const {
      baseURL = 'https://feeds.meteoalarm.org/api/v1/warnings',
      timeout = CacheConfig.apiTimeoutMs
    } = config;

    this.baseURL = baseURL;
    this.timeout = timeout;
    this.cache = new Cache(CacheConfig.maxSize);
    // The cache carries the progress of a list that needs more than one call. A user's small `CACHE_MAX_SIZE`
    // must not end that, nor the lists of the other countries (G311).
    this.documentCache = new Cache(Math.max(CacheConfig.maxSize, MAX_KEPT_DOCUMENTS));

    this.client = axios.create({
      baseURL,
      timeout,
      headers: {
        'Accept': 'application/json',
        'User-Agent': getUserAgent()
      },
      // A 3xx is an error, never followed.
      maxRedirects: 0,
      maxContentLength: METEOALARM_MAX_RESPONSE_BYTES,
      adapter: withRequestDeadline(),
    });

    this.client.interceptors.response.use(
      response => response,
      error => this.handleError(error)
    );
  }

  /**
   * Fetch the current warnings for a MeteoAlarm member country.
   *
   * The **parsed** (unfiltered) warning list is cached for the alerts TTL —
   * one worst-case country fetch (`feeds-germany`, 8.6 MB decoded on 2026-11-27) per 5 minutes — and
   * `readView` runs on every return so expiry and supersession
   * are always evaluated against the caller's `now`. Copies of one CAP message
   * (same `sender`, `identifier`, `sent`) are merged into one record, areas
   * unioned, before caching, only when their lifecycle fields agree; a record
   * missing any part of the triple is never merged. The collapse reads no clock and drops no message.
   *
   * An entry with no `alert`, no identifier or no `info` is not in the list, and
   * neither is a warning whose status cannot be read. The returned array
   * carries their number as `unreadableCount`, fresh or cached, so the caller
   * does not read an empty list as an all-clear.
   *
   * A country with `source: 'atom'` is read from the short list instead (`refreshShortList`). Its array also
   * carries `listUpdated`, and a cached list whose own time passed the age limit is read again. So does the
   * array of any other country whose full feed did not arrive (`getFeedOrShortList`). **Never read an array
   * with `listUpdated` as an all-clear.**
   *
   * @param countryCode Lowercase ISO 3166-1 alpha-2 code of a member country
   * @throws {Error} If the country is not in the verified membership map, or
   *   the feed request fails.
   */
  async getWarnings(countryCode: string): Promise<MeteoAlarmWarningList> {
    const feed = COUNTRY_FEEDS[countryCode];
    if (!feed) {
      throw new Error(`No MeteoAlarm feed for country code "${countryCode}"`);
    }

    const cacheKey = Cache.generateKey('meteoalarm', countryCode);
    const kept = this.keptView(countryCode, cacheKey);
    if (kept) {
      return kept;
    }

    if (feed.source === 'atom') {
      return this.getShortListWarnings(countryCode, feed, cacheKey);
    }
    return this.getFeedOrShortList(countryCode, feed, cacheKey);
  }

  /** The answer from the list kept under the country's own key, or `undefined`. @private */
  private keptView(countryCode: string, cacheKey: string): MeteoAlarmWarningList | undefined {
    const cached = CacheConfig.enabled ? (this.cache.get(cacheKey) as MeteoAlarmWarningList | undefined) : undefined;
    const now = new Date();
    // Only a short list has `listUpdated`; its age limit also ends the copy kept here.
    if (!cached || (cached.listUpdated !== undefined && isMeteoAlarmIndexStale(cached.listUpdated, now))) {
      return undefined;
    }
    logger.info('MeteoAlarm cache hit', { country: countryCode });
    return this.readView(cached, now, countryCode);
  }

  /**
   * The full feed, or the short list of the country when the feed is too slow or too large.
   *
   * The feed decides, always: if it arrives, the answer is made from it, also when the list was ready first,
   * because the list leaves out some warnings. The list is asked when the feed has run for
   * `LIST_START_AFTER_MS`, or at once when the feed ends sooner in one of the two errors with `feedTooSlow`.
   * Any other error of the feed is the answer. When the list does not help, the feed's own error stands, as
   * the same object: the list failed, was late, is over 3 hours old by now, or named warnings of which none
   * could be read. A full feed that another call has kept meanwhile goes before the list.
   *
   * No request of the list goes on after the last call has stopped waiting for it (`joinShortList`).
   * @private
   */
  private async getFeedOrShortList(
    countryCode: string,
    feed: MeteoAlarmCountryFeed,
    cacheKey: string
  ): Promise<MeteoAlarmWarningList> {
    const request = this.getFeedWarnings(countryCode, feed, cacheKey).then(
      (warnings): FeedOutcome => ({ ok: true, warnings }),
      (error: unknown): FeedOutcome => ({ ok: false, error })
    );
    // The list starts after this `await` and never in the timer itself, so it keeps the tool budget (G201).
    const early = await settledWithin(request, LIST_START_AFTER_MS);
    if (early?.ok) {
      return early.warnings;
    }
    if (early && !isTooSlow(early.error)) {
      throw early.error;
    }

    const { list, leave } = this.joinShortList(countryCode, feed);
    try {
      const outcome = early ?? (await request);
      if (outcome.ok) {
        return outcome.warnings;
      }
      if (!isTooSlow(outcome.error)) {
        throw outcome.error;
      }
      const standIn = await list;
      const kept = this.keptView(countryCode, cacheKey);
      if (kept) {
        return kept;
      }
      // Judged now, not when the list arrived: a warning may have ended, and the list may be too old (G6).
      const now = new Date();
      if (standIn?.listUpdated === undefined || isMeteoAlarmIndexStale(standIn.listUpdated, now)) {
        throw outcome.error;
      }
      const view = this.readView(standIn, now, countryCode);
      const nothingRead = standIn.every(warning => readCapStatus(warning.status) === 'unreadable');
      if ((view.unreadableCount ?? 0) > 0 && nothingRead) {
        throw outcome.error;
      }
      logger.info('MeteoAlarm list used in place of the feed', { country: countryCode, count: view.length });
      return view;
    } finally {
      leave();
    }
  }

  /**
   * The short list of a country that has a full feed: a kept one, or one refresh that calls at the same time
   * share. It is kept under a key of its own, never the country's, so the next call asks for the full feed
   * first. `list` never rejects: `undefined` when it failed or did not come within `LIST_WAIT_LIMIT_MS` or the
   * tool budget.
   *
   * A call leaves once: when its wait for the list ends, or when it calls `leave()` because the full feed
   * decided. The last to leave ends the requests that still run, and the next call starts a refresh of its
   * own; the documents that were read stay in their cache.
   * @private
   */
  private joinShortList(
    countryCode: string,
    feed: MeteoAlarmCountryFeed
  ): { list: Promise<MeteoAlarmWarningList | undefined>; leave: () => void } {
    const cacheKey = Cache.generateKey('meteoalarm-list', countryCode);
    const kept = CacheConfig.enabled ? (this.cache.get(cacheKey) as MeteoAlarmWarningList | undefined) : undefined;
    if (kept?.listUpdated !== undefined && !isMeteoAlarmIndexStale(kept.listUpdated, new Date())) {
      return { list: Promise.resolve(kept), leave: () => undefined };
    }

    const readers = this.listReaders.get(cacheKey) ?? {
      pullKey: `${cacheKey}#${++this.listGeneration}`,
      count: 0,
      stop: new AbortController()
    };
    this.listReaders.set(cacheKey, readers);
    readers.count++;
    const { signal } = readers.stop;
    let waiting = true;
    const leave = (): void => {
      if (!waiting) {
        return;
      }
      waiting = false;
      readers.count--;
      if (readers.count === 0) {
        this.listReaders.delete(cacheKey);
        readers.stop.abort();
      }
    };

    // The clock is read when the list settles: no timer can fire while its XML is being parsed (G293).
    const remaining = remainingToolBudgetMs();
    const deadline = remaining === undefined ? Infinity : performance.now() + Math.min(remaining, LIST_WAIT_LIMIT_MS);
    const list = sharedPull(
      this.listRefreshes,
      readers.pullKey,
      (): Promise<MeteoAlarmWarningList | undefined> => this.refreshShortList(countryCode, feed, cacheKey, signal),
      () => undefined,
      LIST_WAIT_LIMIT_MS
    )
      .then(value => (performance.now() > deadline ? undefined : value))
      .catch((error: unknown) => {
        if (!signal.aborted) {
          logger.warn('MeteoAlarm list not available', { country: countryCode, ...describeErrorForLogging(error) });
        }
        return undefined;
      })
      .finally(leave);
    return { list, leave };
  }

  /** The full JSON feed of a country, read and kept. @private */
  private async getFeedWarnings(
    countryCode: string,
    feed: MeteoAlarmCountryFeed,
    cacheKey: string
  ): Promise<MeteoAlarmWarningList> {
    logger.info('MeteoAlarm feed fetch', { country: countryCode, slug: feed.slug });
    const data: unknown = await this.makeRequest<unknown>(`/feeds-${feed.slug}`);
    // A 200 whose body is not the verified envelope is an error, never an empty list (G4).
    // Thrown outside `makeRequest`, so it is never retried, and before `cache.set`, so never cached.
    if (!isMeteoAlarmFeed(data)) {
      logger.warn('MeteoAlarm feed returned an unexpected shape', {
        country: countryCode,
        securityEvent: true
      });
      throw new MeteoAlarmRequestError(SHAPE_TEXT, false);
    }
    const parsed = parseFeed(data, feed);
    if (parsed.unreadableCount > 0) {
      logger.warn('MeteoAlarm feed has warnings that could not be read', {
        country: countryCode,
        count: parsed.unreadableCount,
        securityEvent: true
      });
    }
    const warnings = withUnreadableCount(collapseAgreeingCopies(parsed.warnings), parsed.unreadableCount);

    if (CacheConfig.enabled) {
      this.cache.set(cacheKey, warnings, CacheConfig.ttl.alerts);
    }

    return this.readView(warnings, new Date(), countryCode);
  }

  /**
   * The warnings of a country that is read from the short list. Callers at the same time share one refresh,
   * and there is no `await` between the cache read in `getWarnings` and the join (G20). Every error leaves
   * here with the warning pages of the national service, the one of a spent tool budget included.
   * @private
   */
  private async getShortListWarnings(
    countryCode: string,
    feed: MeteoAlarmCountryFeed,
    cacheKey: string
  ): Promise<MeteoAlarmWarningList> {
    try {
      const list = await sharedPull(
        this.listRefreshes,
        cacheKey,
        (): Promise<MeteoAlarmWarningList> => this.refreshShortList(countryCode, feed, cacheKey),
        () => {
          throw new MeteoAlarmRequestError(TIMEOUT_TEXT, false);
        }
      );
      return this.readView(list, new Date(), countryCode);
    } catch (error) {
      if (!(error instanceof MeteoAlarmRequestError)) {
        logger.warn('MeteoAlarm list refresh failed', { country: countryCode, ...describeErrorForLogging(error) });
      }
      throw withOfficialPages(error, feed);
    }
  }

  /**
   * Read the short list and its documents: at most `MAX_LIST_DOCUMENTS`, `DOCUMENT_CONCURRENCY` at a time,
   * each asked once, none started after `DOCUMENT_START_LIMIT_MS`. A document already in the cache costs no
   * request, so no limit of time holds it back. The extreme ones are read first, then the others, the most
   * severe first, in turn with those of unknown severity (`readOrder`), so that a limit or the clock leaves out mild ones. The records keep the order of
   * `documents`, whichever document is asked or answers first, and go through the rules of the JSON feed
   * (`collapseAgreeingCopies`, then `readView`).
   *
   * A document must be the one the list names: its identifier is compared, exactly, with the `cap:identifier`
   * of the entries (`unprovenEntries`), fresh or from the cache. Another warning than the named one is still
   * shown, because it may be in force, but the entry counts as unread. A document in the cache that fails the
   * test is asked for again, and shown if the new one gives no record.
   *
   * Whatever was not read is in `unreadableCount`. Only a list with nothing unread is kept, so the next call
   * asks for the list and for what is missing. Expiry is judged on each read, never before the write (G6).
   *
   * `signal` is given for a list that stands in for a full feed. After it nothing more is requested or kept,
   * and the refresh rejects. Such a list is read in `STAND_IN_READ_LIMIT_MS`, and a warning that it does not
   * name is not shown: it would take the place of the feed's error with nothing of the list read.
   * @private
   */
  private async refreshShortList(
    countryCode: string,
    feed: MeteoAlarmCountryFeed,
    cacheKey: string,
    signal?: AbortSignal
  ): Promise<MeteoAlarmWarningList> {
    const startedAt = performance.now();
    const timeLeft = (): number =>
      (signal ? STAND_IN_READ_LIMIT_MS : DOCUMENT_START_LIMIT_MS) - (performance.now() - startedAt);
    logger.info('MeteoAlarm list fetch', { country: countryCode, slug: feed.slug });
    const index = await this.fetchIndex(countryCode, feed, signal);

    const readOrder = index.readOrder.slice(0, MAX_LIST_DOCUMENTS);
    const chosen = new Set(readOrder);
    const wanted = index.documents.filter(document => chosen.has(document));
    const kept = wanted.map(({ url }) => this.cachedDocument(url));
    const results: DocumentResult[] = wanted.map((document, position) => {
      const record = kept[position];
      return record !== undefined && unprovenEntries(record, document) === 0 ? record : 'unsettled';
    });
    const missing = readOrder
      .map(document => wanted.indexOf(document))
      .filter(position => results[position] === 'unsettled');
    let next = 0;
    const readNext = async (): Promise<void> => {
      // The clock is read before each start: a timer cannot fire while a document is being parsed (G293).
      while (next < missing.length && timeLeft() > 0) {
        const position = missing[next++];
        results[position] = await this.fetchDocument(
          wanted[position],
          feed,
          signal && { signal, timeout: Math.ceil(timeLeft()) }
        );
      }
    };
    await Promise.all(Array.from({ length: Math.min(DOCUMENT_CONCURRENCY, missing.length) }, readNext));
    signal?.throwIfAborted();

    const records: MeteoAlarmWarning[] = [];
    let loaded = 0;
    let notTheOneNamed = 0;
    results.forEach((result, position) => {
      const record = typeof result === 'object' ? result : kept[position];
      const { identifiers } = wanted[position];
      if (record !== undefined && (!signal || identifiers.includes(record.identifier))) {
        records.push(record);
      }
      if (typeof result === 'object') {
        const unproven = unprovenEntries(result, wanted[position]);
        notTheOneNamed += unproven;
        loaded += unproven < identifiers.length ? 1 : 0;
      }
    });
    const count = (fault: DocumentResult): number => results.filter(result => result === fault).length;
    const overLimit = index.documents.length - wanted.length;
    const outcomes: MeteoAlarmDocumentOutcomes = {
      loaded,
      unusable: count('unusable') + notTheOneNamed,
      refused: count('refused') + index.unreadable,
      unreachable: count('unreachable'),
      unsettled: count('unsettled') + overLimit
    };
    const unread = outcomes.unusable + outcomes.refused + outcomes.unreachable + outcomes.unsettled;
    if (unread > 0) {
      logger.warn('MeteoAlarm warnings could not be read', {
        country: countryCode,
        count: unread,
        total: index.documents.length + index.unreadable,
        failed: count('refused') + count('unreachable'),
        unusable: outcomes.unusable,
        overLimit,
        notStarted: count('unsettled'),
        link: index.unreadable,
        ...(notTheOneNamed > 0 && { notTheOneNamed }),
        securityEvent: true
      });
    }

    const list = withUnreadableCount(collapseAgreeingCopies(records), unread);
    list.listUpdated = index.updated;
    list.documentOutcomes = outcomes;
    // A stand-in list (`signal`) is read late, and another try would first wait for the full feed again
    list.askAgain = {
      missing: count('unreachable') + count('unsettled'),
      refused: signal ? 0 : count('refused') + count('unusable')
    };
    if (CacheConfig.enabled && unread === 0) {
      this.cache.set(cacheKey, list, CacheConfig.ttl.alerts);
    }
    return list;
  }

  /**
   * Request and read the short list. A list that is not whole, not of this country, or too old is an error,
   * never an empty list (G4, G72).
   * @private
   */
  private async fetchIndex(
    countryCode: string,
    feed: MeteoAlarmCountryFeed,
    signal?: AbortSignal
  ): Promise<MeteoAlarmIndex> {
    // The list is outside the folder of `baseURL`, on the same host.
    const address = new URL(`/feeds/meteoalarm-legacy-atom-${feed.slug}`, this.baseURL).href;
    const body = await this.makeRequest<unknown>(address, 0, textRequest(METEOALARM_INDEX_MAX_BYTES, this.timeout, signal));
    try {
      return readMeteoAlarmIndex(typeof body === 'string' ? body : '', countryCode, feed.slug, new Date());
    } catch (error) {
      const stale = error instanceof MeteoAlarmIndexError && error.reason === 'stale';
      logger.warn('MeteoAlarm list refused', {
        country: countryCode,
        reason: stale ? 'stale' : 'shape',
        securityEvent: true
      });
      // The text for the Netherlands; for another country the error of its full feed stands in its place.
      throw new MeteoAlarmRequestError(
        stale ? `MeteoAlarm's list for the ${feed.name} is out of date.` : SHAPE_TEXT,
        false
      );
    }
  }

  /** @private */
  private cachedDocument(url: string): MeteoAlarmWarning | undefined {
    return CacheConfig.enabled ? this.documentCache.get(documentKey(url)) : undefined;
  }

  /**
   * Request one document, once, and read it with the rules of a JSON entry. Its `url` passed the allowlist in
   * `readMeteoAlarmIndex`; it is asked by its path, relative to `baseURL`. Never rejects.
   *
   * A document is kept for `capDocument`, because a changed warning gets a new link. One whose status cannot
   * be read is not kept: `readView` counts it, and a later read may find it repaired. Neither is one that is
   * not the document the list names.
   * @private
   */
  private async fetchDocument(
    document: MeteoAlarmListedDocument,
    outlines: OutlineSettings,
    standIn?: { signal: AbortSignal; timeout: number }
  ): Promise<DocumentResult> {
    const { pathname, search } = new URL(document.url);
    let body: unknown;
    try {
      const response = await this.client.get<unknown>(
        `${pathname.slice(METEOALARM_DOCUMENT_ROOT.length)}${search}`,
        textRequest(
          MAX_DOCUMENT_BYTES,
          Math.min(this.timeout, DOCUMENT_TIMEOUT_MS, standIn?.timeout ?? Infinity),
          standIn?.signal
        )
      );
      body = response.data;
    } catch (error) {
      return error instanceof MeteoAlarmRequestError ? error.fault : 'unreachable';
    }

    const record = readDocument(body, outlines);
    if (record === undefined) {
      return 'unusable';
    }
    if (
      CacheConfig.enabled &&
      readCapStatus(record.status) !== 'unreadable' &&
      unprovenEntries(record, document) === 0
    ) {
      this.documentCache.set(documentKey(document.url), record, CacheConfig.ttl.capDocument);
    }
    return record;
  }

  /**
   * The answer from the unfiltered list at `now`: the warnings in force, and in `unreadableCount` the
   * entries that gave no record plus the warnings that would be in force if their unreadable status were
   * `Actual` (an entry with no content is among them, `statusWithoutContent`), plus each second text in the
   * chosen language that is in force, or the empty one in its place (`countOtherBlocks`). An
   * unread entry or a second text that `isMeteoAlarmNonWarning` names holds no warning and is not counted. The
   * last two numbers depend on the clock, so they are made here and never written into the cached list,
   * whose own `unreadableCount` is the parse-time number only (G6).
   * @private
   */
  private readView(list: MeteoAlarmWarningList, now: Date, countryCode: string): MeteoAlarmWarningList {
    const { active, unread } = judgeCapLifecycle<MeteoAlarmWarning>(list, now);
    const unreadWarnings = unread.filter(warning => !isMeteoAlarmNonWarning(warning)).length;
    if (unreadWarnings > 0) {
      logger.warn('MeteoAlarm warnings with an unreadable status not shown', {
        country: countryCode,
        count: unreadWarnings,
        reason: 'unreadable-status',
        securityEvent: true
      });
    }
    const otherBlocks = countOtherBlocks<MeteoAlarmWarning>(
      list,
      now,
      warnings => judgeCapLifecycle(warnings, now),
      isMeteoAlarmNonWarning
    );
    if (otherBlocks > 0) {
      logger.warn('MeteoAlarm alerts with a second text in one language not shown', {
        country: countryCode,
        count: otherBlocks,
        reason: 'second-info-block',
        securityEvent: true
      });
    }
    const view = withUnreadableCount(active, (list.unreadableCount ?? 0) + unreadWarnings + otherBlocks);
    if (list.listUpdated !== undefined) {
      view.listUpdated = list.listUpdated;
    }
    if (list.documentOutcomes !== undefined) {
      view.documentOutcomes = { ...list.documentOutcomes };
    }
    if (list.askAgain !== undefined) {
      view.askAgain = { ...list.askAgain };
    }
    const ended = list.listUpdated === undefined ? endedIn(list, [...active, ...unread]) : [];
    if (ended.length > 0) {
      // Not enumerable, so that the answer is the same as before for every other reader
      Object.defineProperty(view, 'ended', { value: ended });
    }
    return view;
  }

  /**
   * Request with retry/backoff: a 429, a 5xx or a failed connection is
   * retried up to `maxRetries` times with exponential backoff and jitter; a
   * timeout and any other status are not. The decision is
   * `MeteoAlarmRequestError.transient`, set once in `handleError` — the
   * thrown message is never read. A backoff the tool budget cannot fit is not taken: the ladder ends with the error it holds.
   * `config` is set for a short list only; a JSON feed is asked with the client's own settings.
   * @private
   */
  private async makeRequest<T>(url: string, retries = 0, config?: AxiosRequestConfig): Promise<T> {
    try {
      const response = await (config === undefined ? this.client.get<T>(url) : this.client.get<T>(url, config));
      return response.data;
    } catch (error) {
      if (retries < this.maxRetries && error instanceof MeteoAlarmRequestError && error.transient) {
        const baseDelay = Math.pow(2, retries) * 1000;
        const delay = baseDelay * (0.5 + Math.random() * 0.5);
        if (!backoffFitsToolBudget(delay)) throw error;
        await pause(delay, config?.signal);
        if (config?.signal?.aborted) throw error;
        return this.makeRequest<T>(url, retries + 1, config);
      }
      throw error;
    }
  }

  /**
   * Normalize API failures into `MeteoAlarmRequestError`s with fixed,
   * pre-written messages — upstream body text and axios text are never
   * forwarded; the alerts handler formats messages for users.
   * @private
   */
  private async handleError(error: unknown): Promise<never> {
    if (isAxiosLikeError(error)) {
      // An oversize answer, before the `response` branch: the rejection carries none. Gated on the code
      // *and* the message, so another ERR_BAD_RESPONSE keeps the generic fixed text below. Contract path:
      // it throws, never an empty alert list.
      const axiosMessage = (error as { message?: unknown }).message;
      if (
        error.code === 'ERR_BAD_RESPONSE' &&
        typeof axiosMessage === 'string' &&
        /maxContentLength/.test(axiosMessage)
      ) {
        throw new MeteoAlarmRequestError('MeteoAlarm response too large', false, 'unusable', true);
      }

      if (error.response) {
        const status = error.response.status;
        if (status === 429) {
          throw new MeteoAlarmRequestError('MeteoAlarm API rate limit exceeded', true);
        }
        if (status >= 500) {
          throw new MeteoAlarmRequestError(`MeteoAlarm API server error (status ${status})`, true);
        }
        throw new MeteoAlarmRequestError(`MeteoAlarm API returned status ${status}`, false, 'refused');
      }

      // Not retried: a timeout has exhausted either its own deadline
      // (API_TIMEOUT_MS, 30 s by default) or the enclosing tool call's
      // remaining budget (`toolBudget.ts`); either way a retry would answer
      // after the client has given up — the v1.34.2 rule for NOAA and
      // Open-Meteo. Checked before the connection set, which excludes it.
      if (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT') {
        throw new MeteoAlarmRequestError(TIMEOUT_TEXT, false, 'unreachable', true);
      }

      // The retry flag (`true`) is MeteoAlarm's own decision, not the util's.
      if (isConnectionFailureCode(error.code)) {
        throw new MeteoAlarmRequestError('Unable to connect to the MeteoAlarm feed service', true);
      }

      if ((error as { message?: unknown }).message) {
        throw new MeteoAlarmRequestError('MeteoAlarm request failed', false);
      }
    }

    // `isAxiosLikeError` accepts any object, so this rethrow is reached only
    // by an `Error` whose message is empty — there is no text to forward.
    if (error instanceof Error) {
      throw error;
    }

    throw new MeteoAlarmRequestError('Unknown error occurred while contacting MeteoAlarm', false);
  }

  /** Get cache statistics: the lists and the documents together. */
  getCacheStats(): CacheStats {
    const lists = this.cache.getStats();
    const documents = this.documentCache.getStats();
    return {
      hits: lists.hits + documents.hits,
      misses: lists.misses + documents.misses,
      evictions: lists.evictions + documents.evictions,
      size: lists.size + documents.size,
      maxSize: lists.maxSize + documents.maxSize
    };
  }

  /** Clear both caches. */
  clearCache(): void {
    this.cache.clear();
    this.documentCache.clear();
  }
}

/**
 * The settings of a request for the list or for a document: text, with its own limits, and an `Accept` that
 * the Atom address takes. The client's `application/json` gets a 406 there, and so does `application/atom+xml`.
 */
function textRequest(maxContentLength: number, timeout: number, signal?: AbortSignal): AxiosRequestConfig {
  return { responseType: 'text', headers: { Accept: '*/*' }, maxContentLength, timeout, signal };
}

/** Whether the feed failed in one of the two ways that let the short list stand in. */
function isTooSlow(error: unknown): boolean {
  return error instanceof MeteoAlarmRequestError && error.feedTooSlow;
}

/** The value of `promise` if it settles within `ms`, else `undefined`. The timer never outlives the wait. */
async function settledWithin<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>(resolve => {
    timer = setTimeout(() => resolve(undefined), ms);
  });
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Wait `ms`, or until `signal`. */
function pause(ms: number, signal?: AxiosRequestConfig['signal']): Promise<void> {
  return new Promise(resolve => {
    const done = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener?.('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener?.('abort', done);
  });
}

/** The key of a document in its own cache; the link is the only part, so two links never share one (G5). */
function documentKey(url: string): string {
  return Cache.generateKey('meteoalarm-document', url);
}

/**
 * How many of the warnings that the list names under this link are not this record; 0 for the right document.
 * The texts are compared as published: on 2026-12-24 all 13 Dutch pairs were equal, version ending (`_6`)
 * included. An entry with no identifier always counts, because nothing proves its document.
 */
function unprovenEntries(record: MeteoAlarmWarning, document: MeteoAlarmListedDocument): number {
  return document.identifiers.filter(identifier => identifier !== record.identifier).length;
}

/**
 * The one record of a CAP document, read with the rules of a JSON entry, or `undefined` when it gives none:
 * not XML, not a CAP alert, no identifier, or no `info`. The caller counts such a document once (G4), because the
 * list named a warning; the count that `parseFeed` makes for it is not read here. With `readsOutlines`
 * the parser keeps a place for each area that it cannot read, so that the outline is known to be incomplete.
 */
function readDocument(body: unknown, outlines: OutlineSettings): MeteoAlarmWarning | undefined {
  if (typeof body !== 'string') {
    return undefined;
  }
  try {
    const feed: unknown = { warnings: [{ alert: parseCapDocument(body, MAX_DOCUMENT_BYTES, outlines.readsOutlines) }] };
    return isMeteoAlarmFeed(feed) ? parseFeed(feed, outlines).warnings[0] : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The same failure with the warning pages of the national service at the end, so that a reader knows where to look.
 * An error that is not one of ours keeps nothing of its text.
 */
function withOfficialPages(error: unknown, feed: MeteoAlarmCountryFeed): MeteoAlarmRequestError {
  const known = error instanceof MeteoAlarmRequestError ? error : undefined;
  const text = known?.message ?? 'MeteoAlarm request failed';
  const sentence = text.endsWith('.') ? text : `${text}.`;
  const pointer = feed.officialPages
    ? ` See the official warnings of ${feed.service ?? 'the national weather service'}: ${feed.officialPages}`
    : '';
  return new MeteoAlarmRequestError(
    `${sentence} This is not an all-clear.${pointer}`,
    known?.transient ?? false,
    known?.fault
  );
}

/**
 * Minimal structural shape of an axios-style error, checked without `any`.
 * Deliberately carries no `message` field: `handleError` never forwards
 * upstream body text or the HTTP client's own text.
 */
interface AxiosLikeError {
  response?: { status: number };
  code?: string;
}

function isAxiosLikeError(error: unknown): error is AxiosLikeError {
  return typeof error === 'object' && error !== null;
}

/** A JSON object — not `null`, not an array, not a string (G4, G111: `''` is the real empty body). */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The verified feed envelope: an object whose `warnings` is an array of objects. */
type MeteoAlarmFeedEnvelope = MeteoAlarmFeedResponse & { warnings: MeteoAlarmFeedWarning[] };

/**
 * True for one `warnings[]` entry in the verified shape. `alert`, `identifier`
 * and `info` may each be **absent**: `parseFeed` makes no record of such an entry
 * (but of a cancellation with no `info` it does) and counts it, unless it is a
 * cancellation or marked as not real. When present each must be the
 * verified type: `alert` an object, `identifier` a string, `info` an array of
 * objects. Otherwise a malformed entry would be skipped like an empty one, and
 * a feed of them would render the all-clear (G4, one level down). All 3,612 entries of the 38 live feeds had the
 * full shape on 2026-11-10.
 */
function isMeteoAlarmEntry(entry: unknown): boolean {
  if (!isPlainObject(entry)) {
    return false;
  }
  if (entry.alert === undefined) {
    return true;
  }
  const alert = entry.alert;
  if (!isPlainObject(alert)) {
    return false;
  }
  if (alert.identifier !== undefined && typeof alert.identifier !== 'string') {
    return false;
  }
  return alert.info === undefined || (Array.isArray(alert.info) && alert.info.every(isPlainObject));
}

/**
 * True only for the verified envelope `{ warnings: [ {…}, … ] }` whose every
 * entry passes `isMeteoAlarmEntry`. An HTML page, a gateway's `{ error }`
 * object, `''`, `null`, a bare array, or any malformed entry is refused; the
 * caller throws rather than reading an empty list.
 */
function isMeteoAlarmFeed(data: unknown): data is MeteoAlarmFeedEnvelope {
  return isPlainObject(data) && Array.isArray(data.warnings) && data.warnings.every(isMeteoAlarmEntry);
}

/**
 * Whether an alert that cannot become a record (no identifier, or no `info`) may be a warning: any status but
 * `Test`, `Exercise`, `System` and `Draft`, and not a `Cancel`. An unreadable status can be a damaged `Actual`,
 * so it counts. Neither expiry and colour nor the presence of an `info` block is read: nothing proves that an
 * alert with no text holds no warning.
 */
function holdsWarning(alert: MeteoAlarmCapAlert): boolean {
  return readCapStatus(alert.status) !== 'not-actual' && alert.msgType !== 'Cancel';
}

/**
 * A field of the unvalidated feed as text: absent stays `undefined`, a string
 * stays, and any other present value is `''`, which every reader calls
 * unreadable. `null` must not pass as it is: `JSON.stringify` writes `null` and
 * `undefined` alike in an array, so the copy signature would merge a copy with
 * `status: null` and one with no status, and the first copy's `null` would hide
 * a warning in force.
 */
function presentText(value: unknown): string | undefined {
  return value === undefined || typeof value === 'string' ? value : '';
}

/** The awareness colour of one `info` block, or `undefined` when it has none that can be read. */
function colourOf(info: MeteoAlarmCapInfo): string | undefined {
  // The feed is unvalidated, and every block is read here, so a damaged one must not fail the country.
  const parameters: unknown[] = Array.isArray(info.parameter) ? info.parameter : [];
  const level = parameters.filter(isPlainObject).find(parameter => parameter.valueName === 'awareness_level');
  return parseAwarenessColour(level?.value);
}

/** The colours of MeteoAlarm. `parseAwarenessColour` takes any word, and a damaged level can hold `Wind`. */
const AWARENESS_COLOURS: ReadonlySet<string> = new Set(['green', 'yellow', 'orange', 'red']);

/** An event made of codes only: `awareness_type=6, awareness_level=2` (Romania, and green Dutch entries). */
const EVENT_CODES = /^awareness_type\s*=\s*[\d.]+\s*,\s*awareness_level\s*=\s*[\d.]+$/i;

/**
 * The event of the block that is shown, or, when that names no hazard, MeteoAlarm's own hazard word from the
 * parameter `awareness_type` of the same block (`6; low-temperature` gives "Low-temperature warning").
 *
 * Seen without a hazard: Romania (the codes), Luxembourg (`no text`), Greece (`Yellow Warning`). The parameter was
 * in all 10,346 blocks of 15 recorded feeds. An absent, blank or `no text` event is always replaced. The other two
 * forms say the level, so they are replaced only when that level was read as the colour: the heading prints it
 * after the name, and nothing is lost. Every other event stays as published, also an unhelpful one. The word is
 * the publisher's, never a table of ours or a guess from the prose. Without a usable word an absent, blank or
 * `no text` event is `undefined` (the renderer's "Weather warning"), and the other two forms stay.
 *
 * It decides a name only. Whether an entry is a warning is read from the raw block. The feed is unvalidated, so
 * nothing here may throw: one bad entry would fail the country.
 */
function eventName(info: MeteoAlarmCapInfo, colour: string | undefined): string | undefined {
  const event: unknown = info.event;
  const word = typeof event === 'string' ? event.trim().toLowerCase() : '';
  const unnamed = word === '' || word === 'no text';
  const levelOnly = colour !== undefined && AWARENESS_COLOURS.has(colour) && (EVENT_CODES.test(word) || word === `${colour} warning`);
  if (!unnamed && !levelOnly) {
    return info.event;
  }
  const parameters: unknown[] = Array.isArray(info.parameter) ? info.parameter : [];
  const type = parameters.filter(isPlainObject).find(parameter => parameter.valueName === 'awareness_type')?.value;
  // Letters, spaces and hyphens only, 2 to 40 characters, so the word can hold no Markdown.
  const name = typeof type === 'string' ? /^\s*\d+\s*;\s*([a-z][a-z -]{0,38}[a-z])\s*$/i.exec(type)?.[1] : undefined;
  if (name) {
    return `${name.charAt(0).toUpperCase()}${name.slice(1).toLowerCase()} warning`;
  }
  return unnamed ? undefined : info.event;
}

/** `ended` of the answer (`MeteoAlarmWarningList`), from the unfiltered list. `standing`: what is, or may be, in force in it. */
function endedIn(list: readonly MeteoAlarmWarning[], standing: readonly MeteoAlarmWarning[]): string[] {
  const kept = new Set(standing.map(({ identifier }) => identifier));
  const ended = list.flatMap(({ identifier, status, msgType, references }) => {
    const read = readCapStatus(status);
    return read === 'not-actual' ? identifier : read === 'actual' && msgType === 'Cancel' ? references : [];
  });
  return [...new Set(ended)].filter(identifier => !kept.has(identifier));
}

/**
 * A copy of the list that carries the count of unreadable entries. The
 * property is set only above 0, so a normal answer stays a plain array.
 */
function withUnreadableCount(warnings: MeteoAlarmWarning[], count: number | undefined): MeteoAlarmWarningList {
  const list: MeteoAlarmWarningList = [...warnings];
  if (count !== undefined && count > 0) {
    list.unreadableCount = count;
  }
  return list;
}

/**
 * Parse a country feed into flat single-language warnings. The envelope has
 * already passed `isMeteoAlarmFeed`, so a missing list is not tolerated here.
 * An entry whose identifier is absent, empty or only white space never becomes a record, because the cancel and
 * update rules need the identifier; it is counted in `unreadableCount` when it
 * may be a warning (`holdsWarning`). The block is the English or first one, or, when
 * that one has no content and no colour, the first with some (`chooseInfo`). When none
 * has, the record of an entry that is no `Cancel` gets the status of `statusWithoutContent`:
 * `readView` never shows it and counts it, and it still stands for its identifier. An entry
 * with no `alert`, or with no `info` block, gives nothing to render or track, so it becomes no record. It is
 * counted too, the second one by the same test, because the feed had an entry there and nothing says that it was
 * no warning. The exception is an info-less `Cancel` with references. CAP 1.2 lets a
 * cancellation stand alone, and its `references` are what
 * `filterActiveWarnings` retires, so it becomes a lifecycle-only record with
 * no area. It never renders: the filter drops every `Cancel`. Any other record gets no
 * status test here, only `presentText`; the filter owns `Actual`/`Test`/`Exercise`.
 *
 * `readsOutlines` is the country's setting: only then does a record get `rings` and `outlineComplete`, from the
 * areas of the block that is shown. With `nearKm` too, the outline is complete only when no other block draws
 * more (`drawsMore`), in any language.
 *
 * `headline` and `areaDesc` lose a doubled `&amp;` (`decodeDoubledAmpersand`), for every country and for both
 * sources, and a list of areas that held one names each area once. Only the record gets it: `info` stays as
 * published, so the content test, the event, the level and the outlines read what they read before.
 */
function parseFeed(
  data: MeteoAlarmFeedEnvelope,
  { readsOutlines, nearKm }: OutlineSettings
): { warnings: MeteoAlarmWarning[]; unreadableCount: number } {
  const warnings: MeteoAlarmWarning[] = [];
  let unreadableCount = 0;
  let overRingLimit = 0;

  for (const entry of data.warnings) {
    const alert = entry.alert;
    if (!alert) {
      unreadableCount++;
      continue;
    }
    // Only spaces is no identifier: no reference can name it, and two such warnings would merge as one.
    if (!alert.identifier?.trim()) {
      if (holdsWarning(alert)) {
        unreadableCount++;
      }
      continue;
    }

    // The envelope guard checks only `identifier`; a non-string `references`
    // or `sender` from an unvalidated feed is never read as text.
    const rawReferences = typeof alert.references === 'string' ? alert.references : undefined;
    const sender = typeof alert.sender === 'string' ? alert.sender : undefined;
    // Same narrowing as `sender`: the collapse keys on strings only.
    const sent = typeof alert.sent === 'string' ? alert.sent : undefined;
    const referenceIdentities = parseCapReferences(rawReferences);

    const hasContent = (block: MeteoAlarmCapInfo): boolean => hasInfoContent(block) || colourOf(block) !== undefined;
    const { info, skippedEmpty } = chooseInfo(alert.info ?? [], selectEnglishInfo, hasContent);
    if (!info) {
      const references = parseReferences(rawReferences);
      if (alert.msgType === 'Cancel' && references.length > 0) {
        warnings.push({
          identifier: alert.identifier,
          status: presentText(alert.status),
          msgType: alert.msgType,
          references,
          sender,
          referenceIdentities,
          areaDesc: [],
          sent
        });
      } else if (holdsWarning(alert)) {
        unreadableCount++;
      }
      continue;
    }

    const colour = colourOf(info);
    const status = presentText(alert.status);
    // Narrowed like `sender` and `sent`: the feed is unvalidated, and the copy
    // signature and `isMeteoAlarmNonWarning` read strings only. Omitted when
    // nothing usable, so a feed that sends none parses as before.
    const responseType = parseResponseType(info.responseType);
    const otherBlocks: CapOtherBlock[] = otherInfoBlocks(alert.info ?? [], info)
      .filter(hasContent)
      .map(block => ({
        expires: presentText(block.expires ?? undefined),
        responseType: parseResponseType(block.responseType),
        colour: colourOf(block)
      }));
    if (skippedEmpty) {
      otherBlocks.push(SKIPPED_EMPTY_BLOCK);
    }

    // Unvalidated like the rest: a list or an area of another kind must not fail the country.
    const areas: unknown[] = Array.isArray(info.area) ? info.area : [];
    const outline = readsOutlines ? readOutline(areas) : undefined;
    if (outline?.complete && nearKm !== undefined) {
      outline.complete = !(alert.info ?? []).some(block => block !== info && drawsMore(block, outline.rings));
    }
    if (outline && outline.rings.length > MAX_RINGS_PER_WARNING) {
      overRingLimit++;
    }

    const published = areas
      .map(area => (isPlainObject(area) ? area.areaDesc : undefined))
      .filter((desc): desc is string => typeof desc === 'string' && desc.length > 0);
    const decoded = published.map(decodeDoubledAmpersand);
    // Only a list that held an escape: a feed without one stays byte-identical, its repeats included.
    const areaNames = decoded.some((name, i) => name !== published[i]) ? [...new Set(decoded)] : decoded;
    warnings.push({
      identifier: alert.identifier,
      status: alert.msgType === 'Cancel' || hasContent(info) ? status : statusWithoutContent(status),
      msgType: alert.msgType,
      references: parseReferences(rawReferences),
      sender,
      referenceIdentities,
      event: eventName(info, colour),
      severity: info.severity,
      colour,
      urgency: info.urgency,
      certainty: info.certainty,
      onset: info.onset,
      // `null` is absent here: no copy signature or render tells the two apart.
      expires: presentText(info.expires ?? undefined),
      // Typed as text, but nothing checks the feed: a headline of another kind must not fail the country.
      headline: typeof info.headline === 'string' ? decodeDoubledAmpersand(info.headline) : info.headline,
      description: info.description,
      instruction: info.instruction,
      senderName: info.senderName,
      ...(responseType !== undefined ? { responseType } : {}),
      ...(otherBlocks.length > 0 ? { otherBlocks } : {}),
      areaDesc: areaNames,
      sent,
      ...(outline ? boundedOutline(outline.rings, outline.complete) : {})
    });
  }

  if (overRingLimit > 0) {
    logger.warn('MeteoAlarm warnings with more outlines than the limit', {
      service: 'MeteoAlarm',
      count: overRingLimit,
      maxRings: MAX_RINGS_PER_WARNING,
      securityEvent: true
    });
  }
  return { warnings, unreadableCount };
}
