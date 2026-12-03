import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// The seam the service calls is the axios instance's `get` (G70), so the mocked
// module exposes only `default.create`, in the national-cap-service.test.ts style.
const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => ({
      get: (...args: unknown[]) => mockGet(...args),
      interceptors: { response: { use: () => undefined } }
    }))
  }
}));

import { NationalCapService } from '../../src/services/nationalCap.js';
import { pointInRing } from '../../src/utils/pointInPolygon.js';
import { logger } from '../../src/utils/logger.js';
import type { NationalCapFeed } from '../../src/types/cap.js';

/**
 * The clock is frozen at the Mexico probe's re-probe moment, 2026-12-03T11:00Z, and every
 * stamp below is computed from it (G67): "live" entries are hours old, "old" ones 10+ days.
 */
const NOW_ISO = '2026-12-03T11:00:00Z';
const NOW = Date.parse(NOW_ISO);
const DAY = 86_400_000;

const SMN_BASE = 'https://smn.conagua.gob.mx/tools/PHP/feedsmn/';

/** Mexico-shaped feed (the T3 entry is not in the shared map yet; tests use the override). */
const MX_FEED: NationalCapFeed = {
  name: 'Mexico',
  indexUrl: `${SMN_BASE}cap.php`,
  indexKind: 'atom',
  polygonSource: 'inline',
  preferLanguage: 'es',
  publisher: 'SMN-CONAGUA',
  attribution: 'SMN (Servicio Meteorológico Nacional, CONAGUA), via its public CAP feed (CC BY 4.0)',
  allowedHosts: ['smn.conagua.gob.mx'],
  allowedPathPrefixes: ['/tools/PHP/feedsmn/'],
  indexMaxAgeDays: 7,
  maxPointsPerRing: 50_000,
  maxDocumentBytes: 4_000_000
};

/** The same feed with no window and no per-feed bound: the IN/PH/ID defaults. */
const UNBOUNDED_FEED: NationalCapFeed = {
  name: 'Mexico (no bounds)',
  indexUrl: `${SMN_BASE}cap.php`,
  indexKind: 'atom',
  polygonSource: 'inline',
  preferLanguage: 'es',
  publisher: 'SMN-CONAGUA',
  attribution: MX_FEED.attribution,
  allowedHosts: ['smn.conagua.gob.mx'],
  allowedPathPrefixes: ['/tools/PHP/feedsmn/']
};

/** India's shape, verbatim from the shared map: no window, no per-feed bound. */
const IN_FEED: NationalCapFeed = {
  name: 'India',
  indexUrl: 'https://sachet.ndma.gov.in/cap_public_website/rss/rss_india.xml',
  indexKind: 'rss',
  polygonSource: 'linked-parameter',
  preferLanguage: 'en',
  publisher: 'NDMA SACHET',
  attribution:
    'NDMA SACHET (National Disaster Management Authority, Government of India) — public domain',
  allowedHosts: ['sachet.ndma.gov.in'],
  allowedPathPrefixes: ['/cap_public_website/']
};

/** India's shape with a raised ring bound, to prove the linked-polygon hop reads it. */
const IN_FEED_WIDE_RINGS: NationalCapFeed = { ...IN_FEED, maxPointsPerRing: 50_000 };

const FEEDS: Record<string, NationalCapFeed> = {
  mx: MX_FEED,
  nb: UNBOUNDED_FEED,
  in: IN_FEED,
  iw: IN_FEED_WIDE_RINGS
};

const SMALL_RING = '19,-100 19,-99 20,-99 19,-100';

/** A stamp `ms` rendered with the -06:00 offset SMN publishes. */
function smnStamp(ms: number): string {
  return new Date(ms - 6 * 3_600_000).toISOString().replace('Z', '-06:00');
}

function docUrl(i: number | string): string {
  return `${SMN_BASE}cap/${i}.xml`;
}

/** One Atom entry; `updated` null omits the element. */
function entry(i: number | string, updated: string | null): string {
  const stamp = updated === null ? '' : `<updated>${updated}</updated>`;
  return (
    `<entry><id>${docUrl(i)}</id>${stamp}` +
    `<link rel="alternate" type="application/cap+xml" href="${docUrl(i)}"/></entry>`
  );
}

function atomIndex(entries: string[]): string {
  return (
    '<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom">' +
    `<id>smn</id><title>SMN</title>${entries.join('')}</feed>`
  );
}

/** An SMN-shaped CAP document: default namespace, `es-MX`, one inline ring. */
function smnDoc(id: string, opts: { ring?: string; expires?: string; padTo?: number } = {}): string {
  const head =
    '<?xml version="1.0" encoding="UTF-8"?><alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">' +
    `<identifier>${id}</identifier><sender>smn@conagua.gob.mx</sender>` +
    '<sent>2026-12-03T04:00:00-06:00</sent><status>Actual</status><msgType>Alert</msgType>' +
    '<scope>Public</scope><info><language>es-MX</language><category>Met</category>' +
    '<event>Lluvias fuertes</event><urgency>Expected</urgency><severity>Moderate</severity>' +
    `<certainty>Likely</certainty><expires>${opts.expires ?? '2026-12-05T00:00:00-06:00'}</expires>` +
    '<headline>Aviso</headline><description>';
  const tail =
    `</description><area><areaDesc>Zona</areaDesc><polygon>${opts.ring ?? SMALL_RING}</polygon>` +
    '</area></info></alert>';
  const pad =
    opts.padTo === undefined
      ? 'Texto'
      : 'a'.repeat(opts.padTo - Buffer.byteLength(head) - Buffer.byteLength(tail));
  return head + pad + tail;
}

/** A closed ring of `points` coordinate pairs around (20, -100). */
function ringText(points: number): string {
  const parts: string[] = [];
  for (let i = 0; i < points - 1; i += 1) {
    const angle = (2 * Math.PI * i) / (points - 1);
    parts.push(`${(20 + 0.5 * Math.sin(angle)).toFixed(6)},${(-100 + 0.5 * Math.cos(angle)).toFixed(6)}`);
  }
  parts.push(parts[0]);
  return parts.join(' ');
}

const LIVE_POSITIONS = [250, 355, 470];

/**
 * The probe's shape: 471 entries, not in date order, with the live ones past position 200
 * (here 250, 355 and 470). Every other entry is 10 to 140 days old.
 */
function probeIndex(): string {
  const entries: string[] = [];
  for (let i = 0; i < 471; i += 1) {
    const age = LIVE_POSITIONS.includes(i) ? 3_600_000 : (10 + (i % 131)) * DAY;
    entries.push(entry(i, smnStamp(NOW - age)));
  }
  return atomIndex(entries);
}

function ok(data: string) {
  return Promise.resolve({ data, status: 200 });
}

type Call = [string, Record<string, unknown> | undefined];

function calls(): Call[] {
  return mockGet.mock.calls as unknown as Call[];
}

function calledUrls(): string[] {
  return calls().map(c => c[0]);
}

describe('NationalCapService per-feed window and bounds', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(NOW_ISO));
    mockGet.mockReset();
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function makeService(): NationalCapService {
    return new NationalCapService({
      feeds: FEEDS,
      now: () => new Date(NOW),
      backoffJitter: () => 0.5
    });
  }

  /** Serve `indexXml` at the feed's index URL and an SMN document (expired when old) elsewhere. */
  function serve(indexXml: string, indexUrl = MX_FEED.indexUrl): void {
    mockGet.mockImplementation((url: string) => {
      if (url === indexUrl) return ok(indexXml);
      const i = Number(/cap\/(\d+)\.xml$/.exec(url)?.[1]);
      const live = LIVE_POSITIONS.includes(i);
      return ok(smnDoc(`smn-${i}`, live ? {} : { expires: '2026-11-01T00:00:00-06:00' }));
    });
  }

  describe('window before cap, end to end (verification 1)', () => {
    it('returns the three live warnings past position 200 and requests only their documents', async () => {
      serve(probeIndex());
      const result = await makeService().getWarnings('mx');

      expect(result.warnings.map(w => w.identifier).sort()).toEqual(['smn-250', 'smn-355', 'smn-470']);
      expect(result.unavailableCount).toBe(0);
      expect(result.indexTrimmed).toBe(false);
      expect(calledUrls().sort()).toEqual(
        [MX_FEED.indexUrl, ...LIVE_POSITIONS.map(docUrl)].sort()
      );
    });
  });

  describe('fail-open (verification 2)', () => {
    it('fetches an entry with no stamp and one with an unreadable stamp; skips a provably old one', async () => {
      const index = atomIndex([
        entry(1, smnStamp(NOW - 30 * DAY)),
        entry(250, null),
        entry(355, 'not-a-date'),
        entry(470, smnStamp(NOW - 3_600_000))
      ]);
      serve(index);
      const result = await makeService().getWarnings('mx');

      expect(calledUrls().sort()).toEqual([MX_FEED.indexUrl, docUrl(250), docUrl(355), docUrl(470)].sort());
      expect(result.warnings).toHaveLength(3);
      expect(result.unavailableCount).toBe(0);
    });
  });

  describe('not an all-clear (verification 5)', () => {
    it('counts every in-window document that fails as unavailable', async () => {
      mockGet.mockImplementation((url: string) => {
        if (url === MX_FEED.indexUrl) return ok(probeIndex());
        return Promise.reject({ response: { status: 500 } });
      });
      const result = await makeService().getWarnings('mx');

      expect(result.warnings).toEqual([]);
      expect(result.unavailableCount).toBe(LIVE_POSITIONS.length);
      // One retry each on a 5xx, and no old document requested.
      for (const url of LIVE_POSITIONS.map(docUrl)) {
        expect(calledUrls().filter(u => u === url)).toHaveLength(2);
      }
      expect(calledUrls()).toHaveLength(1 + 2 * LIVE_POSITIONS.length);
    });

    it('an index the window empties is an honest empty: nothing unavailable, nothing fetched', async () => {
      const index = atomIndex([
        entry(1, smnStamp(NOW - 8 * DAY)),
        entry(2, smnStamp(NOW - 30 * DAY)),
        entry(3, smnStamp(NOW - 140 * DAY))
      ]);
      serve(index);
      const result = await makeService().getWarnings('mx');

      expect(result.warnings).toEqual([]);
      expect(result.unavailableCount).toBe(0);
      expect(result.indexTrimmed).toBe(false);
      expect(calledUrls()).toEqual([MX_FEED.indexUrl]);
    });
  });

  describe('per-feed bounds (verification 4)', () => {
    const BIG_RING_POINTS = 23_411;

    function serveOneDoc(indexUrl: string, doc: string): void {
      const index = atomIndex([entry(470, smnStamp(NOW - 3_600_000))]);
      mockGet.mockImplementation((url: string) => (url === indexUrl ? ok(index) : ok(doc)));
    }

    it('keeps a 23,411-point inline ring for the Mexico feed, and it contains a point inside it', async () => {
      serveOneDoc(MX_FEED.indexUrl, smnDoc('big', { ring: ringText(BIG_RING_POINTS) }));
      const result = await makeService().getWarnings('mx');

      expect(result.warnings).toHaveLength(1);
      const [warning] = result.warnings;
      expect(warning.polygons).toHaveLength(1);
      expect(warning.polygons[0]).toHaveLength(BIG_RING_POINTS);
      expect(warning.polygonUnavailable).toBeUndefined();
      expect(result.polygonUnavailableCount).toBe(0);
      expect(pointInRing(20, -100, warning.polygons[0])).toBe(true);
    });

    it('the same ring under a feed with no bound goes country-level with the geometry flag', async () => {
      serveOneDoc(UNBOUNDED_FEED.indexUrl, smnDoc('big', { ring: ringText(BIG_RING_POINTS) }));
      const result = await makeService().getWarnings('nb');

      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0].polygonUnavailable).toBe(true);
      expect(result.warnings[0].polygons).toEqual([]);
      expect(result.polygonUnavailableCount).toBe(1);
    });

    it('reads a document over the 2 MB default for the Mexico feed, and refuses it with no bound', async () => {
      const doc = smnDoc('large', { padTo: 3_000_000 });
      serveOneDoc(MX_FEED.indexUrl, doc);
      const mx = await makeService().getWarnings('mx');
      expect(mx.warnings.map(w => w.identifier)).toEqual(['large']);
      expect(mx.unavailableCount).toBe(0);

      mockGet.mockReset();
      serveOneDoc(UNBOUNDED_FEED.indexUrl, doc);
      const nb = await makeService().getWarnings('nb');
      expect(nb.warnings).toEqual([]);
      expect(nb.unavailableCount).toBe(1);
    });

    it('a linked polygon document reads the feed ring bound', async () => {
      const polyUrl = 'https://sachet.ndma.gov.in/cap_public_website/poly/1';
      const linkedDoc =
        '<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><identifier>in-1</identifier>' +
        '<sent>2026-12-03T04:00:00+05:30</sent><status>Actual</status><msgType>Alert</msgType>' +
        '<info><language>en</language><event>Flood</event>' +
        '<expires>2026-12-05T00:00:00+05:30</expires><headline>h</headline>' +
        `<parameter><valueName>Polygon URL</valueName><value>${polyUrl}</value></parameter>` +
        '<area><areaDesc>District</areaDesc></area></info></alert>';
      const polygonDoc = `<alert><identifier>poly</identifier><polygon>${ringText(BIG_RING_POINTS)}</polygon></alert>`;
      const rss =
        '<?xml version="1.0"?><rss version="2.0"><channel><title>t</title><item>' +
        '<guid isPermaLink="false">in-1</guid><link>https://sachet.ndma.gov.in/cap_public_website/doc/1</link>' +
        '<pubDate>Thu, 03 Dec 2026 05:00:00 GMT</pubDate></item></channel></rss>';
      mockGet.mockImplementation((url: string) => {
        if (url === IN_FEED.indexUrl) return ok(rss);
        if (url === polyUrl) return ok(polygonDoc);
        return ok(linkedDoc);
      });

      const wide = await makeService().getWarnings('iw');
      expect(wide.warnings).toHaveLength(1);
      expect(wide.warnings[0].polygons[0]).toHaveLength(BIG_RING_POINTS);
      expect(wide.polygonUnavailableCount).toBe(0);

      const narrow = await makeService().getWarnings('in');
      expect(narrow.warnings).toHaveLength(1);
      expect(narrow.warnings[0].polygonUnavailable).toBe(true);
      expect(narrow.polygonUnavailableCount).toBe(1);
    });

    it('every Mexico request config carries the feed bound', async () => {
      serve(probeIndex());
      await makeService().getWarnings('mx');

      expect(calls().length).toBeGreaterThan(1);
      for (const [, config] of calls()) {
        expect(config?.maxContentLength).toBe(4_000_000);
        expect(config?.maxBodyLength).toBe(4_000_000);
      }
    });

    it('an India request config has no size key: the object is what it was before per-feed bounds', async () => {
      const rss = '<?xml version="1.0"?><rss version="2.0"><channel><title>t</title></channel></rss>';
      mockGet.mockImplementation(() => ok(rss));
      await makeService().getWarnings('in');

      expect(calls()).toHaveLength(1);
      const config = calls()[0][1] ?? {};
      expect(Object.keys(config).sort()).toEqual(['signal', 'timeout']);
      expect('maxContentLength' in config).toBe(false);
      expect('maxBodyLength' in config).toBe(false);
    });

    it('maps an oversize index rejection to the fixed too-large message naming SMN-CONAGUA', async () => {
      mockGet.mockImplementation(() =>
        Promise.reject({ code: 'ERR_BAD_RESPONSE', message: 'maxContentLength size of 4000000 exceeded' })
      );
      await expect(makeService().getWarnings('mx')).rejects.toThrow(
        'SMN-CONAGUA alert feed response too large'
      );
    });
  });

  describe('getIndex', () => {
    it('returns the windowed entries', async () => {
      serve(probeIndex());
      const result = await makeService().getIndex('mx');

      expect(result.entries.map(e => e.documentUrl).sort()).toEqual(LIVE_POSITIONS.map(docUrl).sort());
      expect(result.trimmed).toBe(false);
      expect(result.dropped).toBe(0);
      expect(calledUrls()).toEqual([MX_FEED.indexUrl]);
    });
  });
});

/**
 * Diff review D4: the rows above inject a copy of the Mexico feed, so the shipped
 * `NATIONAL_CAP_FEEDS.mx` window was pinned only through that copy. These rows use the default map
 * (no `feeds` override), with the HTTP seam stubbed and the clock frozen at NOW_ISO. The stamps are
 * built from literals on both sides of the deployed 7-day cutoff (G160), never from the constant.
 */
describe('NationalCapService shipped Mexico feed window (diff review D4)', () => {
  /** 6 days 23 hours: inside the deployed 7-day window. */
  const INSIDE_MS = (6 * 24 + 23) * 3_600_000;
  /** 7 days 1 hour: outside the deployed 7-day window. */
  const OUTSIDE_MS = (7 * 24 + 1) * 3_600_000;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(NOW_ISO));
    mockGet.mockReset();
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('keeps an entry 6 d 23 h old and drops one 7 d 1 h old, past position 200 of 471', async () => {
    const ages = new Map<number, number>([
      [250, 3_600_000],
      [355, INSIDE_MS],
      [470, OUTSIDE_MS]
    ]);
    const entries: string[] = [];
    for (let i = 0; i < 471; i += 1) {
      entries.push(entry(i, smnStamp(NOW - (ages.get(i) ?? (10 + (i % 131)) * DAY))));
    }
    const index = atomIndex(entries);
    // Every document is active, so only the window decides which ones are read.
    mockGet.mockImplementation((url: string) => {
      if (url === 'https://smn.conagua.gob.mx/tools/PHP/feedsmn/cap.php') return ok(index);
      const i = Number(/cap\/(\d+)\.xml$/.exec(url)?.[1]);
      return ok(smnDoc(`smn-${i}`));
    });

    const service = new NationalCapService({ now: () => new Date(NOW), backoffJitter: () => 0.5 });
    const result = await service.getWarnings('mx');

    expect(calledUrls().sort()).toEqual(
      ['https://smn.conagua.gob.mx/tools/PHP/feedsmn/cap.php', docUrl(250), docUrl(355)].sort()
    );
    expect(result.warnings.map(w => w.identifier).sort()).toEqual(['smn-250', 'smn-355']);
    expect(result.unavailableCount).toBe(0);
    expect(result.indexTrimmed).toBe(false);
  });
});
