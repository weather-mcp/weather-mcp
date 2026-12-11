/**
 * Row 301 at the service: an empty active view under an index envelope that failed its feed's quiet
 * check is refused with the publisher's unexpected-shape sentence, never returned as an empty list.
 *
 * Driven through the real `NationalCapService` and the **shipped** feed map (G225, G48): `th` (TMD,
 * strict RSS), `co` (IDEAM, strict Atom) and `mx` (SMN-CONAGUA, windowed Atom, not strict). axios is
 * mocked at the service client's `get` (G70). The cache is on (G21, G7): with it off the "requests
 * the index again" rows would pass whether or not a refusal is cached.
 *
 * The clock is injected and starts at 2026-12-11T12:00:00Z (G67). Expired documents end at
 * 2026-12-11T11:00:00Z, active ones at 2026-12-12T00:00:00Z; the cache-hit row's document ends at
 * 12:02:00Z, inside the 5-minute alerts TTL, and the clock then moves to 12:03:00Z (G160).
 *
 * `mx`'s windowed Atom rule accepts any one of the feed `id`, `updated` or `title` (triage codex-R1),
 * so its bad envelope carries none of the three; the entry `updated` stays inside the 7-day index
 * window and the CAP document expires on its own. Its quiet control restores `updated` alone.
 */

import { describe, it, expect, beforeEach, afterEach, afterAll, vi, type MockInstance } from 'vitest';

// CacheConfig reads this at import (G21).
const { mockGet, savedCacheEnabled } = vi.hoisted(() => {
  const saved = process.env.CACHE_ENABLED;
  process.env.CACHE_ENABLED = 'true';
  return { mockGet: vi.fn(), savedCacheEnabled: saved };
});

afterAll(() => {
  if (savedCacheEnabled === undefined) delete process.env.CACHE_ENABLED;
  else process.env.CACHE_ENABLED = savedCacheEnabled;
});

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => ({
      get: (...args: unknown[]) => mockGet(...args),
      interceptors: { response: { use: () => undefined } }
    }))
  }
}));

import { NATIONAL_CAP_FEEDS, NationalCapService } from '../../src/services/nationalCap.js';
import { logger } from '../../src/utils/logger.js';

const START_MS = Date.parse('2026-12-11T12:00:00Z');
const EXPIRED = '2026-12-11T11:00:00+00:00';
const ACTIVE = '2026-12-12T00:00:00+00:00';
const ENDS_INSIDE_TTL = '2026-12-11T12:02:00+00:00';
const AFTER_THAT = Date.parse('2026-12-11T12:03:00Z');

const REASON = 'empty-view-unquiet-envelope';

type Country = 'th' | 'co' | 'mx';

const DOC_BASE: Record<Country, string> = {
  th: 'https://www.tmd.go.th/uploads/CAP/en/',
  co: 'https://alertascap.ideam.gov.co/ospa/xml/cap/',
  mx: 'https://smn.conagua.gob.mx/tools/PHP/feedsmn/'
};

const LANGUAGE: Record<Country, string> = { th: 'en-US', co: 'en', mx: 'es-MX' };

function docUrl(country: Country, id: string): string {
  return `${DOC_BASE[country]}${id}.xml`;
}

/** A CAP 1.2 document with one inline ring, ending at `expires`. */
function capDoc(country: Country, id: string, expires: string): string {
  return (
    '<?xml version="1.0" encoding="UTF-8"?><alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">' +
    `<identifier>${id}</identifier><sender>${country}@example.org</sender>` +
    '<sent>2026-12-11T06:00:00+00:00</sent><status>Actual</status><msgType>Alert</msgType>' +
    `<scope>Public</scope><info><language>${LANGUAGE[country]}</language><category>Met</category>` +
    '<event>Heavy Rain</event><urgency>Expected</urgency><severity>Moderate</severity>' +
    '<certainty>Likely</certainty><effective>2026-12-11T06:00:00+00:00</effective>' +
    `<expires>${expires}</expires>` +
    '<headline>Warning</headline><description>Text</description>' +
    '<area><areaDesc>Zone</areaDesc><polygon>6.0,101.0 6.0,101.5 6.5,101.5 6.0,101.0</polygon></area>' +
    '</info></alert>'
  );
}

/** One index member for `id`, in the feed's own index kind. */
function member(country: Country, id: string): string {
  const url = docUrl(country, id);
  if (country === 'th') {
    return `<item><guid>${id}</guid><pubDate>Fri, 11 Dec 2026 06:00:00 +0000</pubDate><link>${url}</link></item>`;
  }
  return (
    `<entry><id>${id}</id><updated>2026-12-11T06:00:00+00:00</updated>` +
    `<link type="application/cap+xml" href="${url}"/></entry>`
  );
}

/** Envelope metadata, quiet and not, per feed. */
const ENVELOPES = {
  th: {
    quiet: '<title>TMD CAP Alerts</title><link>https://www.tmd.go.th/</link>',
    noTitle: '<link>https://www.tmd.go.th/</link><description>Alerts</description>',
    noLink: '<title>TMD CAP Alerts</title><description>Alerts</description>'
  },
  co: {
    quiet:
      '<id>https://alertascap.ideam.gov.co/ospa/2026-12-11-1</id>' +
      '<updated>2026-12-11T06:00:00+00:00</updated><title>Current Watches, Warnings and Advisories</title>',
    noTitle: '<id>https://alertascap.ideam.gov.co/ospa/2026-12-11-1</id><updated>2026-12-11T06:00:00+00:00</updated>'
  },
  mx: {
    quiet: '<updated>2026-12-11T06:00:00+00:00</updated>',
    noMetadata: '<author><name>SMN</name></author>'
  }
} as const;

function indexBody(country: Country, meta: string, members: string[]): string {
  if (country === 'th') {
    return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel>${meta}${members.join('')}</channel></rss>`;
  }
  return `<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom">${meta}${members.join('')}</feed>`;
}

/** Serve one index body and the listed documents by URL; anything else is a test error. */
function serve(country: Country, index: string, docs: Record<string, string>): void {
  mockGet.mockImplementation((url: string) => {
    if (url === NATIONAL_CAP_FEEDS[country].indexUrl) {
      return Promise.resolve({ data: index, status: 200 });
    }
    const body = docs[url];
    if (body !== undefined) {
      return Promise.resolve({ data: body, status: 200 });
    }
    return Promise.reject(new Error(`unexpected URL in test: ${url}`));
  });
}

function indexRequests(country: Country): number {
  return mockGet.mock.calls.filter(call => call[0] === NATIONAL_CAP_FEEDS[country].indexUrl).length;
}

const shapeSentence = (country: Country): string =>
  `${NATIONAL_CAP_FEEDS[country].publisher} alert feed index has an unexpected shape`;

async function rejection(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error('expected a rejection');
}

let clock = START_MS;
let warnSpy: MockInstance<typeof logger.warn>;

function refusalWarns(): unknown[][] {
  return warnSpy.mock.calls.filter(
    call =>
      call[0] === 'National CAP index unusable' &&
      typeof call[1] === 'object' &&
      call[1] !== null &&
      (call[1] as { reason?: unknown }).reason === REASON
  );
}

function newService(): NationalCapService {
  return new NationalCapService({ now: () => new Date(clock) });
}

beforeEach(() => {
  clock = START_MS;
  mockGet.mockReset();
  warnSpy = vi.spyOn(logger, 'warn');
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** The non-quiet envelopes under test, each with its feed. */
const BAD_ENVELOPES: Array<{ name: string; country: Country; meta: string }> = [
  { name: 'th (strict RSS) with no channel title', country: 'th', meta: ENVELOPES.th.noTitle },
  { name: 'th (strict RSS) with no channel link', country: 'th', meta: ENVELOPES.th.noLink },
  { name: 'co (strict Atom) with no feed title', country: 'co', meta: ENVELOPES.co.noTitle },
  { name: 'mx (windowed Atom) with no feed id, updated or title', country: 'mx', meta: ENVELOPES.mx.noMetadata }
];

describe('an empty active view under a non-quiet index envelope', () => {
  for (const { name, country, meta } of BAD_ENVELOPES) {
    describe(name, () => {
      it('one expired item: rejects with the publisher sentence, warns once, and caches nothing', async () => {
        serve(country, indexBody(country, meta, [member(country, 'x-1')]), {
          [docUrl(country, 'x-1')]: capDoc(country, 'x-1', EXPIRED)
        });
        const service = newService();

        expect(await rejection(service.getWarnings(country))).toBe(shapeSentence(country));
        expect(refusalWarns()).toHaveLength(1);
        expect(refusalWarns()[0]).toEqual([
          'National CAP index unusable',
          { country, reason: REASON, securityEvent: true }
        ]);
        expect(indexRequests(country)).toBe(1);

        // No list was cached: the second call reads the index again, and is refused again.
        expect(await rejection(service.getWarnings(country))).toBe(shapeSentence(country));
        expect(indexRequests(country)).toBe(2);
      });

      it('one active item: the warning is returned, with no refusal warn', async () => {
        serve(country, indexBody(country, meta, [member(country, 'x-1')]), {
          [docUrl(country, 'x-1')]: capDoc(country, 'x-1', ACTIVE)
        });
        const result = await newService().getWarnings(country);

        expect(result.warnings).toHaveLength(1);
        expect(result.warnings[0].identifier).toBe('x-1');
        expect(warnSpy.mock.calls.filter(call => call[0] === 'National CAP index unusable')).toHaveLength(0);
      });

      it('one expired item and one unreadable document: resolves empty with the unavailable count', async () => {
        serve(country, indexBody(country, meta, [member(country, 'x-1'), member(country, 'x-2')]), {
          [docUrl(country, 'x-1')]: capDoc(country, 'x-1', EXPIRED),
          [docUrl(country, 'x-2')]: '<html><body>maintenance</body></html>'
        });
        const result = await newService().getWarnings(country);

        expect(result.warnings).toEqual([]);
        expect(result.unavailableCount).toBe(1);
        expect(refusalWarns()).toHaveLength(0);
      });
    });
  }
});

describe('controls', () => {
  const QUIET: Array<{ country: Country; meta: string }> = [
    { country: 'th', meta: ENVELOPES.th.quiet },
    { country: 'co', meta: ENVELOPES.co.quiet },
    { country: 'mx', meta: ENVELOPES.mx.quiet }
  ];
  for (const { country, meta } of QUIET) {
    it(`${country}: a quiet envelope with only expired items resolves empty`, async () => {
      serve(country, indexBody(country, meta, [member(country, 'x-1')]), {
        [docUrl(country, 'x-1')]: capDoc(country, 'x-1', EXPIRED)
      });
      const result = await newService().getWarnings(country);

      expect(result.warnings).toEqual([]);
      expect(result.unavailableCount).toBe(0);
      expect(result.indexTrimmed).toBe(false);
      expect(refusalWarns()).toHaveLength(0);
    });
  }

  it('th: a trimmed index (201 items, all expired) under a non-quiet envelope is not refused', async () => {
    const ids = Array.from({ length: 201 }, (_, i) => `x-${i + 1}`);
    const docs: Record<string, string> = {};
    for (const id of ids) {
      docs[docUrl('th', id)] = capDoc('th', id, EXPIRED);
    }
    serve('th', indexBody('th', ENVELOPES.th.noTitle, ids.map(id => member('th', id))), docs);
    const result = await newService().getWarnings('th');

    expect(result.warnings).toEqual([]);
    expect(result.indexTrimmed).toBe(true);
    expect(result.unavailableCount).toBe(0);
    expect(refusalWarns()).toHaveLength(0);
  });
});

describe('a cached list read after its last warning expired', () => {
  it('th: the cache hit is refused, and that call does not request the index', async () => {
    serve('th', indexBody('th', ENVELOPES.th.noTitle, [member('th', 'x-1')]), {
      [docUrl('th', 'x-1')]: capDoc('th', 'x-1', ENDS_INSIDE_TTL)
    });
    const service = newService();

    const first = await service.getWarnings('th');
    expect(first.warnings).toHaveLength(1);
    expect(refusalWarns()).toHaveLength(0);
    expect(indexRequests('th')).toBe(1);

    clock = AFTER_THAT;
    expect(await rejection(service.getWarnings('th'))).toBe(shapeSentence('th'));
    expect(indexRequests('th')).toBe(1);
    expect(refusalWarns()).toHaveLength(1);
    expect(refusalWarns()[0][1]).toEqual({ country: 'th', reason: REASON, securityEvent: true });
  });

  it('th: the refused cache entry is evicted, so a repaired feed is read on the next call', async () => {
    // diff-review codex-M1: the refusal on a cache hit must not stay cached for the rest of the TTL.
    serve('th', indexBody('th', ENVELOPES.th.noTitle, [member('th', 'x-1')]), {
      [docUrl('th', 'x-1')]: capDoc('th', 'x-1', ENDS_INSIDE_TTL)
    });
    const service = newService();

    expect((await service.getWarnings('th')).warnings).toHaveLength(1);
    expect(indexRequests('th')).toBe(1);

    clock = AFTER_THAT;
    expect(await rejection(service.getWarnings('th'))).toBe(shapeSentence('th'));
    expect(indexRequests('th')).toBe(1);

    // The feed is repaired: a quiet envelope with the same expired item.
    serve('th', indexBody('th', ENVELOPES.th.quiet, [member('th', 'x-1')]), {
      [docUrl('th', 'x-1')]: capDoc('th', 'x-1', ENDS_INSIDE_TTL)
    });
    const third = await service.getWarnings('th');
    expect(indexRequests('th')).toBe(2);
    expect(third.warnings).toEqual([]);
    expect(third.unavailableCount).toBe(0);
    expect(refusalWarns()).toHaveLength(1);
  });
});
