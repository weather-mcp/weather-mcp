/**
 * Reads MeteoAlarm's short warning list of one country, an Atom feed
 * (https://feeds.meteoalarm.org/feeds/meteoalarm-legacy-atom-<country>), into the links of the CAP
 * documents that it names. Pure: no request, no log, and the clock is a parameter.
 *
 * What the list is, measured 2026-12-24 against the JSON feeds of all 38 countries: one entry for each
 * area of each warning (26 entries for 10 Dutch warnings), rebuilt about every 10 minutes. **It leaves
 * out a warning that starts after tomorrow and a warning with no end time**, so an empty list is never an
 * all-clear. That is for the caller to say; this module only reads.
 *
 * It refuses, it never empties (G4): a body that is cut, is not the Atom envelope, belongs to another
 * country, or has no usable `updated` throws, and so does a list that is too old (G72: a dead feed still
 * answers 200) or too long (G8: an entry past the limit can be a warning). An entry that names no usable
 * document is counted in `unreadable`. Every error text is fixed and holds nothing of the body.
 */

import { capSeverityRank } from './alertOrder.js';
import { isAllowedFeedUrl, normalizeIndexEntries, parseCapIndex, parseXml } from './capParse.js';
import { capInstantMs } from './capTime.js';

/** Largest list read, in bytes: 8 times the largest list seen (Switzerland, a storm day, 2026-12-31: 2.18 MB). */
export const METEOALARM_INDEX_MAX_BYTES = 20 * 1024 * 1024;
/** Most entries read: 8 times the German list (954). A longer list is refused whole. */
export const METEOALARM_INDEX_MAX_ENTRIES = 8_000;
/** Oldest `updated` that is still read: 18 missed rebuilds. */
export const METEOALARM_INDEX_MAX_AGE_MS = 3 * 60 * 60_000;
/** Most that `updated` may lie ahead of the clock. A later stamp proves nothing about the age. */
export const METEOALARM_INDEX_MAX_AHEAD_MS = 60 * 60_000;

/** The host of the list and of its documents. */
const METEOALARM_FEED_HOST = 'feeds.meteoalarm.org';
/** The folder on that host that holds the documents, one folder `feeds-<slug>` for each country. */
export const METEOALARM_DOCUMENT_ROOT = '/api/v1/warnings';

/** `shape`: not the list of this country, or not readable whole. `stale`: too old to use. */
export type MeteoAlarmIndexFault = 'shape' | 'stale';

/** The list was refused. The text is fixed; the caller writes the text for the user from `reason`. */
export class MeteoAlarmIndexError extends Error {
  constructor(public readonly reason: MeteoAlarmIndexFault) {
    super(reason === 'stale' ? 'MeteoAlarm list is out of date' : 'MeteoAlarm list has an unexpected shape');
    this.name = 'MeteoAlarmIndexError';
  }
}

/** One document that the list names. */
export interface MeteoAlarmListedDocument {
  /** Its link, without a fragment. */
  url: string;
  /**
   * The `cap:identifier` of each entry with this link, each text once, so that the caller can tell whether
   * the document is the one the list names. Normally one. `''` stands for an entry that gives none, or more
   * than one: it equals no document's identifier, so such an entry proves nothing.
   */
  identifiers: string[];
}

export interface MeteoAlarmIndex {
  /** The documents to read, each once, the most severe first and an unknown severity last. */
  documents: MeteoAlarmListedDocument[];
  /**
   * The same documents in the order to read them, in case not all can be read: the extreme ones, then in turn one of
   * the others, the most severe first, and one with an entry of unknown or missing severity. That one can be anything,
   * so it does not come last, and in turn neither kind can keep the other from being asked when the service is slow.
   */
  readOrder: MeteoAlarmListedDocument[];
  /** Entries, and other members of the list, that name no usable document. */
  unreadable: number;
  /** The `updated` time of the list, as published. */
  updated: string;
}

type RawRecord = Record<string, unknown>;

function isRecord(value: unknown): value is RawRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The text of an element, also when it has attributes; anything else is `undefined`. */
function textOf(value: unknown): string | undefined {
  const text = isRecord(value) ? value['#text'] : value;
  return typeof text === 'string' ? text.trim() : undefined;
}

/** Whether a list stamped `updated` is too old to use at `now`. An unreadable stamp is too old. */
export function isMeteoAlarmIndexStale(updated: string, now: Date): boolean {
  const updatedMs = capInstantMs(updated);
  return updatedMs === undefined || now.getTime() - updatedMs > METEOALARM_INDEX_MAX_AGE_MS;
}

/**
 * Whether a feed `id` is that of this country's list: `tag:meteoalarm.org,<date>:<code>`, as in all 38 lists
 * on 2026-12-24. The code is the country code in upper case, but `UK` for `gb`. The date is not tested:
 * Ukraine's differs.
 */
function belongsTo(id: string | undefined, countryCode: string): boolean {
  const code = countryCode === 'gb' ? 'UK' : countryCode.toUpperCase();
  return /^tag:meteoalarm\.org,[^:]+:([A-Z]{2})$/.exec(id ?? '')?.[1] === code;
}

/** Run a parser and turn each of its errors into the one fixed `shape` error. */
function parsedOrRefused<T>(parse: () => T): T {
  try {
    return parse();
  } catch {
    throw new MeteoAlarmIndexError('shape');
  }
}

const UNKNOWN_SEVERITY = capSeverityRank(undefined);
const EXTREME_SEVERITY = capSeverityRank('Extreme');

interface RankedDocument {
  document: MeteoAlarmListedDocument;
  rank: number;
  hasUnknown: boolean;
}

/** `MeteoAlarmIndex.readOrder` of documents that are sorted by rank. */
function readOrderOf(ranked: readonly RankedDocument[]): MeteoAlarmListedDocument[] {
  const extreme = ranked.filter(({ rank }) => rank === EXTREME_SEVERITY);
  const others = ranked.filter(({ rank }) => rank !== EXTREME_SEVERITY);
  const known = others.filter(({ hasUnknown }) => !hasUnknown);
  const unknown = others.filter(({ hasUnknown }) => hasUnknown);
  const inTurn = Array.from({ length: Math.max(known.length, unknown.length) }, (_, i) => [known[i], unknown[i]]);
  return [...extreme, ...inTurn.flat().filter(entry => entry !== undefined)].map(({ document }) => document);
}

/** What the entries with one `id` say of their document. */
interface EntryFacts {
  /** The best severity rank. */
  rank: number;
  /** Whether an entry has an unknown or missing severity. */
  hasUnknown: boolean;
  /** As `MeteoAlarmListedDocument.identifiers`. */
  identifiers: Set<string>;
}

/**
 * The facts of the entries with each `id`. `parseCapIndex` gives neither, and it leaves out empty entries,
 * so the two lists are matched by `id` and never by position.
 */
function entryFactsById(feed: RawRecord): Map<string, EntryFacts> {
  const facts = new Map<string, EntryFacts>();
  const entries: unknown[] = Array.isArray(feed.entry) ? feed.entry : [feed.entry];
  for (const entry of entries) {
    if (!isRecord(entry)) {
      continue;
    }
    const id = textOf(entry.id);
    if (id) {
      const known = facts.get(id) ?? { rank: Infinity, hasUnknown: false, identifiers: new Set<string>() };
      const rank = capSeverityRank(textOf(entry.severity));
      known.rank = Math.min(known.rank, rank);
      known.hasUnknown ||= rank === UNKNOWN_SEVERITY;
      known.identifiers.add(textOf(entry.identifier) ?? '');
      facts.set(id, known);
    }
  }
  return facts;
}

/**
 * The documents to read, most severe first; `unreadable` counts the entries that name no usable
 * document. This is the order of the answer; `readOrder` is the order of reading. A document that several
 * entries name is listed once, by its most severe entry; equal ones keep the order of the list. A refused
 * link counts once, however many entries carry it.
 *
 * The feed `id` must be MeteoAlarm's own for this country (`belongsTo`).
 *
 * @throws {MeteoAlarmIndexError} for anything that is not a whole, current list of this country.
 */
export function readMeteoAlarmIndex(
  xml: string,
  countryCode: string,
  slug: string,
  now: Date
): MeteoAlarmIndex {
  const { index, root } = parsedOrRefused(() => ({
    index: parseCapIndex(xml, 'atom', {
      strict: true,
      reportUnknownMembers: true,
      maxItems: METEOALARM_INDEX_MAX_ENTRIES,
      maxBytes: METEOALARM_INDEX_MAX_BYTES
    }),
    root: parseXml(xml, METEOALARM_INDEX_MAX_BYTES)
  }));

  const feed = isRecord(root) ? root.feed : undefined;
  if (index.trimmed || !isRecord(feed) || !belongsTo(textOf(feed.id), countryCode)) {
    throw new MeteoAlarmIndexError('shape');
  }

  const updated = textOf(feed.updated);
  const updatedMs = capInstantMs(updated);
  if (
    updated === undefined ||
    updatedMs === undefined ||
    updatedMs - now.getTime() > METEOALARM_INDEX_MAX_AHEAD_MS
  ) {
    throw new MeteoAlarmIndexError('shape');
  }
  if (isMeteoAlarmIndexStale(updated, now)) {
    throw new MeteoAlarmIndexError('stale');
  }

  const { entries, dropped } = normalizeIndexEntries(index.entries);
  const allowed = {
    allowedHosts: [METEOALARM_FEED_HOST],
    allowedPathPrefixes: [`${METEOALARM_DOCUMENT_ROOT}/feeds-${slug}/`]
  };
  const factsById = entryFactsById(feed);
  const factsByUrl = new Map<string, EntryFacts>();
  const refused = new Set<string>();
  for (const entry of entries) {
    if (!isAllowedFeedUrl(entry.documentUrl, allowed)) {
      refused.add(entry.documentUrl);
      continue;
    }
    // A fragment is never sent, so links that differ only there are one document.
    const link = new URL(entry.documentUrl);
    link.hash = '';
    const url = link.href;
    const own = factsById.get(entry.identifier) ?? {
      rank: UNKNOWN_SEVERITY,
      hasUnknown: true,
      identifiers: new Set([''])
    };
    const known = factsByUrl.get(url);
    factsByUrl.set(url, {
      rank: Math.min(known?.rank ?? Infinity, own.rank),
      hasUnknown: (known?.hasUnknown ?? false) || own.hasUnknown,
      identifiers: new Set([...(known?.identifiers ?? []), ...own.identifiers])
    });
  }

  const ranked = [...factsByUrl]
    .sort(([, a], [, b]) => a.rank - b.rank)
    .map(([url, { identifiers, rank, hasUnknown }]) => ({ document: { url, identifiers: [...identifiers] }, rank, hasUnknown }));
  return {
    documents: ranked.map(({ document }) => document),
    readOrder: readOrderOf(ranked),
    unreadable: dropped + refused.size + (index.nonElementCount ?? 0) + (index.unknownMemberCount ?? 0),
    updated
  };
}
