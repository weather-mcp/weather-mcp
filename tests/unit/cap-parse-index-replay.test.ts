import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { NATIONAL_CAP_FEEDS, hasIndexWindow } from '../../src/services/nationalCap.js';
import { parseCapIndex, normalizeIndexEntries } from '../../src/utils/capParse.js';

/**
 * Replay lock: the seven live strict-index bodies captured 2026-12-05 (row 218 probe), parsed with
 * each feed's own index options. expected.json was generated from main's code, so any later change
 * to the parser must leave these seven answers byte-identical.
 *
 * Fixtures are read from tests/fixtures only (G79). The clock is never read (G67): every feed runs
 * unwindowed, and the windowed feeds (mx, br) also run at a window anchored to 2026-12-05T00:00:00Z,
 * the capture day, so the age cut is the same on every day the suite runs.
 */
const DIR = new URL('../fixtures/national-cap-index-20261205/', import.meta.url);
const ANCHOR_MS = Date.parse('2026-12-05T00:00:00Z');
const DAY_MS = 86_400_000;

interface Run {
  trimmed: boolean;
  nonElementCount: number;
  identifiers: string[];
  documentUrls: string[];
  dropped: number;
  /** Per normalized entry; `null` where the entry has none. Both feed the document version token. */
  published: Array<string | null>;
  author: Array<string | null>;
}
type Expected = Record<string, { unwindowed: Run; windowed?: Run }>;

// A missing expected.json throws here, at the top of the file: the suite fails, never skips.
const expected = JSON.parse(readFileSync(new URL('expected.json', DIR), 'utf8')) as Expected;

function run(cc: string, windowed: boolean): Run {
  const feed = NATIONAL_CAP_FEEDS[cc]!;
  const xml = readFileSync(new URL(`${cc}.xml`, DIR), 'utf8');
  const notBeforeMs = windowed ? ANCHOR_MS - (feed.indexMaxAgeDays as number) * DAY_MS : undefined;
  const options =
    feed.strictIndexShape === true
      ? {
          notBeforeMs,
          maxBytes: feed.maxDocumentBytes,
          strict: true,
          quietLinkHosts: [...feed.allowedHosts, ...(feed.quietIndexLinkHosts ?? [])]
        }
      : { notBeforeMs, maxBytes: feed.maxDocumentBytes, strict: false };
  const parsed = parseCapIndex(xml, feed.indexKind, options) as {
    entries: Parameters<typeof normalizeIndexEntries>[0];
    trimmed: boolean;
    nonElementCount?: number;
  };
  const normalized = normalizeIndexEntries(parsed.entries);
  return {
    trimmed: parsed.trimmed,
    nonElementCount: parsed.nonElementCount ?? 0,
    identifiers: normalized.entries.map(e => e.identifier),
    documentUrls: normalized.entries.map(e => e.documentUrl),
    dropped: normalized.dropped,
    published: normalized.entries.map(e => e.published ?? null),
    author: normalized.entries.map(e => e.author ?? null)
  };
}

const FEEDS = ['id', 'mx', 'co', 'sa', 'nz', 'br', 'ar'];
/** The windowed cases, fixed: removing a feed's window fails the suite rather than dropping its case. */
const WINDOWED_FEEDS = ['mx', 'br'];

describe('captured national CAP index bodies (2026-12-05)', () => {
  it('has an expected entry for every captured feed', () => {
    expect(Object.keys(expected).sort()).toEqual([...FEEDS].sort());
  });

  for (const cc of FEEDS) {
    it(`${cc}: unwindowed parse matches the main-generated answer`, () => {
      expect(run(cc, false)).toEqual(expected[cc]!.unwindowed);
    });
  }

  for (const cc of WINDOWED_FEEDS) {
    it(`${cc}: windowed parse (anchored at 2026-12-05T00:00:00Z) matches`, () => {
      expect(hasIndexWindow(NATIONAL_CAP_FEEDS[cc])).toBe(true);
      expect(expected[cc]!.windowed).toBeDefined();
      expect(run(cc, true)).toEqual(expected[cc]!.windowed);
    });
  }

  it('records a windowed answer for exactly the fixed windowed feeds', () => {
    expect(FEEDS.filter(cc => expected[cc]!.windowed !== undefined)).toEqual(WINDOWED_FEEDS);
  });

  it('keeps the design table counts', () => {
    const n = (cc: string): number => expected[cc]!.unwindowed.identifiers.length;
    expect([n('id'), n('co'), n('sa'), n('br'), n('nz'), n('ar'), n('mx')]).toEqual([11, 14, 52, 70, 0, 0, 200]);
    expect(expected.mx!.unwindowed.trimmed).toBe(true);
  });
});
