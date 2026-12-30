import type { CapOtherBlock, CapReference } from '../utils/capActiveFilter.js';
import type { Ring } from '../utils/pointInPolygon.js';

/**
 * Types for the MeteoAlarm country warning feeds
 * (https://feeds.meteoalarm.org/api/v1/warnings/feeds-<country>).
 *
 * MeteoAlarm aggregates the official warnings of ~35 European national
 * meteorological services as per-country CAP JSON feeds. The feed shape was
 * live-verified 2026-08-13: `{ warnings: [{ alert: <CAP>, uuid }] }`, where
 * `alert` is a CAP 1.2-shaped object whose `info[]` entries are duplicated
 * per language (Germany carries up to 8 language variants per warning).
 *
 * The CAP documents of a short list (`source: 'atom'`) are parsed into the same `alert` shape.
 *
 * Fields are optional wherever presence is not guaranteed by observation —
 * feeds differ per national service.
 */

/** A single named area within a CAP `info` block. */
export interface MeteoAlarmCapArea {
  areaDesc?: string;
  /** EMMA_ID / WARNCELLID geocodes. Not read. */
  geocode?: unknown;
  /** Text of `lat,lon` pairs, or a list of such texts. Read only for a country with `readsOutlines`. */
  polygon?: unknown;
  /** Never matched to a point: an area with one counts as not fully read. None was seen in the feeds that are read. */
  circle?: unknown;
}

/** A CAP `parameter` entry (`awareness_level`, `awareness_type`, etc.). */
export interface MeteoAlarmCapParameter {
  valueName?: string;
  /** A string on every feed seen; typed `unknown` because the feed is unvalidated (`parseAwarenessColour` narrows it). */
  value?: unknown;
}

/**
 * One language variant of a warning's content. Feeds duplicate this block per
 * language (`de-DE`, `en`, `fr`, …); consumers select the `en`-prefixed entry
 * and fall back to the first.
 */
export interface MeteoAlarmCapInfo {
  language?: string;
  category?: string[];
  event?: string;
  severity?: string;
  urgency?: string;
  certainty?: string;
  onset?: string;
  effective?: string;
  expires?: string;
  headline?: string;
  description?: string;
  instruction?: string;
  senderName?: string;
  web?: string;
  responseType?: string[];
  area?: MeteoAlarmCapArea[];
  parameter?: MeteoAlarmCapParameter[];
}

/** The CAP-shaped `alert` object carried by each feed entry. */
export interface MeteoAlarmCapAlert {
  identifier?: string;
  sender?: string;
  sent?: string;
  status?: string;
  msgType?: string;
  scope?: string;
  /**
   * Present on `msgType: "Update"` or `"Cancel"` — a space-separated list of
   * CAP `sender,identifier,sent` triples naming the warnings this one replaces
   * or cancels.
   */
  references?: string;
  info?: MeteoAlarmCapInfo[];
}

/** One entry in the feed's `warnings` array. */
export interface MeteoAlarmFeedWarning {
  alert?: MeteoAlarmCapAlert;
  uuid?: string;
}

/** Top-level country feed response. */
export interface MeteoAlarmFeedResponse {
  warnings?: MeteoAlarmFeedWarning[];
}

/**
 * A warning normalized to a single language variant and a flat shape — the
 * internal currency of `MeteoAlarmService` and the alerts renderer.
 */
export interface MeteoAlarmWarning {
  identifier: string;
  status?: string;
  msgType?: string;
  /** Identifiers parsed out of the CAP `references` triples (Updates or Cancellations). */
  references: string[];
  /** CAP `sender`, when the feed gives a string; part of the message identity. */
  sender?: string;
  /** The parsed `references` (`parseCapReferences`): the messages this one cancels or replaces. */
  referenceIdentities?: CapReference[];
  /**
   * The published event, or the publisher's own hazard word (`awareness_type`) where that names no hazard
   * (`eventName` in `src/services/meteoalarm.ts`). Absent when there is neither.
   */
  event?: string;
  /** CAP severity vocabulary: Minor / Moderate / Severe / Extreme. */
  severity?: string;
  /** MeteoAlarm awareness colour (green/yellow/orange/red), when parseable. */
  colour?: string;
  urgency?: string;
  certainty?: string;
  onset?: string;
  expires?: string;
  headline?: string;
  description?: string;
  instruction?: string;
  senderName?: string;
  /**
   * CAP `responseType` of the selected `info` (the same variant every other
   * field reads), string elements only; absent when the feed sends none.
   * Read by `isMeteoAlarmNonWarning`, which never trusts `AllClear` alone (G371); the copy-agreement signature
   * (`meteoAlarmCopySignature`) reads it only through that disposition.
   */
  responseType?: string[];
  /**
   * What the lifecycle needs of each further `info` block in the chosen language that differs from the
   * chosen one. No reader is shown such a block, so one in force counts as an entry that could not be
   * read (`countOtherBlocks`, `src/utils/capActiveFilter.ts`). An empty block that was passed over is here
   * too (`onlyIfNotShown`). Present only when there is one.
   */
  otherBlocks?: CapOtherBlock[];
  /** Affected area descriptions (one per CAP `area` entry). */
  areaDesc: string[];
  sent?: string;
  /**
   * The outlines that could be read, `[lat, lon]`, one that encloses no area included. Present only for a
   * country with `readsOutlines`, and so is `outlineComplete`.
   */
  rings?: readonly Ring[];
  /**
   * Whether every published area has an outline that could be used, and there is at least one. For a country
   * with `nearKm` it also needs that no other language of the message draws more than `rings`. When it is not
   * true, the warning may apply anywhere: a point outside the rings proves nothing (G8).
   */
  outlineComplete?: boolean;
}

/**
 * What `MeteoAlarmService.getWarnings` returns: the active warnings, with the
 * number of feed entries that have no `alert`, no identifier, no `info`, an `info`
 * block with no content, or a status that cannot be read (never a cancellation or a
 * message marked as not real). It also takes each second text
 * in the chosen language that is in force (`otherBlocks`). Those entries are not in the array. The property is absent when there are none. Array
 * methods that return a new array (`filter`, `slice`) drop it.
 *
 * `listUpdated` and `documentOutcomes` are set only on an answer from MeteoAlarm's short list: always for a
 * country with `source: 'atom'`, and for any other when its full feed was too slow or too large. They are the
 * `updated` time of that list as published, and what became of its documents. The list leaves out some
 * warnings, so an answer with `listUpdated` never has an all-clear.
 */
export type MeteoAlarmWarningList = MeteoAlarmWarning[] & {
  unreadableCount?: number;
  listUpdated?: string;
  documentOutcomes?: MeteoAlarmDocumentOutcomes;
  askAgain?: MeteoAlarmAskAgain;
  /**
   * The messages that the full feed itself says are over and that are not in the array: what a real `Cancel` names, and
   * each test message. Never one that is, or may be, in force in the same feed. For `withLostWarning`
   * (`src/utils/unreadParts.ts`) alone: nothing is printed of it, and it takes no warning out of an answer.
   */
  ended?: readonly string[];
  /**
   * Of every list, for `withOtherReads` (`src/handlers/otherReads.ts`) alone, with the sender and the time of issue as far as
   * they are stated: every entry, not shown ones too, and what the full feed says is over, also when it still lists it.
   */
  messages?: { readonly all: readonly CapReference[]; readonly ended: readonly CapReference[] };
};

/**
 * What another try in the same call can still bring, for `get_weather_summary`. Set with `documentOutcomes`,
 * never printed. An entry over the limit of the list, or one that names no usable document, is in neither count.
 */
export interface MeteoAlarmAskAgain {
  /** Documents that did not answer, or that were not started in time. */
  missing: number;
  /** Documents that were refused or gave no record; 0 for a list that stands in for a slow full feed. */
  refused: number;
}

/**
 * The outcome of each document of a short list, with the meanings of `NationalCapResult.documentOutcomes`.
 * `loaded`: read, or taken from the document cache. `unusable`: a body arrived and gave no warning record, or
 * the record is not the warning that the entry names (it is still in the list).
 * `refused`: a definitive HTTP refusal, or an entry of the list that names no usable document.
 * `unreachable`: any other failed request. `unsettled`: not requested, because the time or the number of
 * documents was at its limit. All but `loaded` add up to the entries that could not be read. Never printed.
 */
export interface MeteoAlarmDocumentOutcomes {
  loaded: number;
  unusable: number;
  refused: number;
  unreachable: number;
  unsettled: number;
}

/** An entry in the MeteoAlarm membership map (country → feed). */
export interface MeteoAlarmCountryFeed {
  /** Feed slug: hyphenated lowercase English country name (`united-kingdom`). */
  slug: string;
  /** Display name for headings ("Germany"). */
  name: string;
  /** National meteorological service, for the attribution footer, where known. */
  service?: string;
  /**
   * `'atom'`: read MeteoAlarm's short Atom list and the CAP documents it names, not the JSON feed. That
   * list leaves out some warnings, so an answer made from it never has an all-clear. Absent: the JSON feed, and
   * the short list only when that feed is too slow or too large.
   */
  source?: 'atom';
  /**
   * The public warning pages of the national service, as the answer prints them. Every error for this
   * country then names them. Name each page that is needed to see all warnings.
   */
  officialPages?: string;
  /**
   * The outlines of the warnings are read (`rings`), so the answer can put those for the point first. Set it only
   * after a check, over lists of several months, that the country's feed publishes outlines and that they can be
   * read. For Norway all 505 recorded ones could be (2026-12-25), and so could all 1,129 of Sweden, Switzerland,
   * the United Kingdom, Estonia and Latvia (2026-12-26). Outlines never leave a warning out.
   */
  readsOutlines?: true;
  /**
   * How far beside a drawn area, in kilometres, a point still counts as "for your point". Set it only with
   * `readsOutlines`. Its presence puts the warnings for the point first in the answer. In Norway the margin holds
   * for MET Norway's own list too, and without that list the answer stays at country level.
   */
  nearKm?: number;
}
