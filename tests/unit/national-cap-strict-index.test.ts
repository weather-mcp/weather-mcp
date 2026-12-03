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
import { logger } from '../../src/utils/logger.js';
import type { NationalCapFeed } from '../../src/types/cap.js';

/**
 * `NationalCapFeed.strictIndexShape` through the service, on both index paths: `getWarnings`
 * (the refresh) and `getIndex` (the diagnostic). Feeds come in through the `feeds` override; the
 * real `co`/`sa`/`nz` entries arrive in T3. Each strict feed has a non-strict twin that pins
 * today's result for the same body.
 */

const NOW_ISO = '2026-12-03T11:00:00Z';
const SHAPE_ERROR = 'Alert feed index has an unexpected shape';

const NZ_HOST = 'alerts.metservice.com';
const CO_HOST = 'alertascap.ideam.gov.co';

/** MetService-shaped RSS feed (no window, no per-feed bound). */
const RSS_FEED: NationalCapFeed = {
  name: 'New Zealand (test)',
  indexUrl: `https://${NZ_HOST}/cap/rss`,
  indexKind: 'rss',
  polygonSource: 'inline',
  preferLanguage: 'en',
  publisher: 'MetService',
  attribution: 'MetService (test)',
  allowedHosts: [NZ_HOST],
  allowedPathPrefixes: ['/cap/'],
  strictIndexShape: true
};

/** IDEAM-shaped Atom feed (no window). */
const ATOM_FEED: NationalCapFeed = {
  name: 'Colombia (test)',
  indexUrl: `https://${CO_HOST}/ospa/xml`,
  indexKind: 'atom',
  polygonSource: 'inline',
  preferLanguage: 'en',
  publisher: 'IDEAM',
  attribution: 'IDEAM (test)',
  allowedHosts: [CO_HOST],
  allowedPathPrefixes: ['/ospa/xml/cap/'],
  strictIndexShape: true
};

/** The same feeds without the flag: today's parse. */
function loose(feed: NationalCapFeed): NationalCapFeed {
  const copy: NationalCapFeed = { ...feed };
  delete copy.strictIndexShape;
  return copy;
}

const RSS_LOOSE = loose(RSS_FEED);
const ATOM_LOOSE = loose(ATOM_FEED);

const FEEDS: Record<string, NationalCapFeed> = {
  rs: RSS_FEED,
  rl: RSS_LOOSE,
  as: ATOM_FEED,
  al: ATOM_LOOSE
};

const RSS_META =
  '<title>Metservice Public CAP Alerts</title><link>https://www.metservice.com</link>' +
  '<description>Current Watches, Warnings and Advisories for New Zealand issued by MetService</description>';
const ATOM_META =
  '<id>https://alertascap.ideam.gov.co/ospa/2026-12-02-2</id>' +
  '<updated>2026-12-02T20:35:03+00:00</updated>' +
  '<title>Current Watches, Warnings and Advisories Issued by Ideam</title>';

const NZ_DOC_URL = `https://${NZ_HOST}/cap/alert?id=nz-1`;
const CO_DOC_URL = `https://${CO_HOST}/ospa/xml/cap/co-1.xml`;

const RSS_ITEM =
  `<item><guid>nz-1</guid><pubDate>Thu, 03 Dec 2026 20:53:53 +1300</pubDate>` + `<link>${NZ_DOC_URL}</link></item>`;
const ATOM_ENTRY =
  `<entry><id>co-1</id><updated>2026-12-03T08:00:00+00:00</updated>` +
  `<link type="application/cap+xml" href="${CO_DOC_URL}"/></entry>`;

function rss(channelBody: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel>${channelBody}</channel></rss>`;
}

function atom(body: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom">${body}</feed>`;
}

/** A live English CAP document with one inline ring. */
function capDoc(id: string): string {
  return (
    '<?xml version="1.0" encoding="UTF-8"?><alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">' +
    `<identifier>${id}</identifier><sender>test@example.org</sender>` +
    '<sent>2026-12-03T08:00:00+00:00</sent><status>Actual</status><msgType>Alert</msgType>' +
    '<scope>Public</scope><info><language>en</language><category>Met</category>' +
    '<event>Strong Wind</event><urgency>Expected</urgency><severity>Moderate</severity>' +
    '<certainty>Likely</certainty><expires>2026-12-05T00:00:00+00:00</expires>' +
    '<headline>Warning</headline><description>Text</description>' +
    '<area><areaDesc>Zone</areaDesc><polygon>-41,174 -41,175 -40,175 -41,174</polygon></area>' +
    '</info></alert>'
  );
}

function ok(data: string) {
  return Promise.resolve({ data, status: 200 });
}

/** Serve `indexXml` at every index URL and a live CAP document at either document URL. */
function serve(indexXml: string): void {
  mockGet.mockImplementation((url: string) => {
    if (url === RSS_FEED.indexUrl || url === ATOM_FEED.indexUrl) return ok(indexXml);
    if (url === NZ_DOC_URL) return ok(capDoc('nz-1'));
    if (url === CO_DOC_URL) return ok(capDoc('co-1'));
    return Promise.reject(new Error(`unexpected URL in test: ${url}`));
  });
}

describe('NationalCapService strict index shape', () => {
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
      now: () => new Date(NOW_ISO),
      backoffJitter: () => 0.5
    });
  }

  it('the strict flag is set on the strict feeds and absent on their twins', () => {
    expect(RSS_FEED.strictIndexShape).toBe(true);
    expect(ATOM_FEED.strictIndexShape).toBe(true);
    expect('strictIndexShape' in RSS_LOOSE).toBe(false);
    expect('strictIndexShape' in ATOM_LOOSE).toBe(false);
  });

  describe('quiet RSS channel is an honest empty', () => {
    it('strict: no warnings, nothing unavailable, only the index fetched', async () => {
      serve(rss(RSS_META));
      const result = await makeService().getWarnings('rs');
      expect(result.warnings).toEqual([]);
      expect(result.unavailableCount).toBe(0);
      expect(mockGet).toHaveBeenCalledTimes(1);
    });

    it('strict getIndex: empty, none dropped', async () => {
      serve(rss(RSS_META));
      expect(await makeService().getIndex('rs')).toEqual({ entries: [], trimmed: false, dropped: 0 });
    });

    it('quiet Atom feed is an honest empty under strict', async () => {
      serve(atom(ATOM_META));
      const result = await makeService().getWarnings('as');
      expect(result.warnings).toEqual([]);
      expect(result.unavailableCount).toBe(0);
    });
  });

  describe('envelope-level error element throws', () => {
    it('Atom error envelope: strict throws', async () => {
      serve(atom('<error>maintenance</error>'));
      await expect(makeService().getWarnings('as')).rejects.toThrow(SHAPE_ERROR);
    });

    it('Atom error envelope with metadata: strict getIndex throws', async () => {
      serve(atom(`${ATOM_META}<error>maintenance</error>`));
      await expect(makeService().getIndex('as')).rejects.toThrow(SHAPE_ERROR);
    });

    it('Atom error envelope: non-strict control reads an empty list', async () => {
      serve(atom('<error>maintenance</error>'));
      const result = await makeService().getWarnings('al');
      expect(result.warnings).toEqual([]);
      expect(result.unavailableCount).toBe(0);
    });

    it('RSS channel error: strict throws', async () => {
      serve(rss(`${RSS_META}<error>maintenance</error>`));
      await expect(makeService().getWarnings('rs')).rejects.toThrow(SHAPE_ERROR);
    });

    it('RSS channel error: non-strict control reads an empty list', async () => {
      serve(rss(`${RSS_META}<error>maintenance</error>`));
      const result = await makeService().getWarnings('rl');
      expect(result.warnings).toEqual([]);
      expect(result.unavailableCount).toBe(0);
    });
  });

  describe('metadata-less envelope throws', () => {
    it('RSS channel with no title or link: strict throws', async () => {
      serve(rss('<description>down</description>'));
      await expect(makeService().getWarnings('rs')).rejects.toThrow(SHAPE_ERROR);
    });

    it('RSS channel with no title or link: non-strict control reads an empty list', async () => {
      serve(rss('<description>down</description>'));
      const result = await makeService().getWarnings('rl');
      expect(result.warnings).toEqual([]);
      expect(result.unavailableCount).toBe(0);
    });

    it('Atom feed with no id, updated or title: strict throws', async () => {
      serve(atom('<generator>Ideam</generator>'));
      await expect(makeService().getWarnings('as')).rejects.toThrow(SHAPE_ERROR);
    });

    it('Atom feed with no id, updated or title: non-strict control reads an empty list', async () => {
      serve(atom('<generator>Ideam</generator>'));
      const result = await makeService().getWarnings('al');
      expect(result.warnings).toEqual([]);
      expect(result.unavailableCount).toBe(0);
    });
  });

  describe('non-element member is counted unavailable', () => {
    it('RSS <item/> beside a real item: strict counts it unavailable', async () => {
      serve(rss(`${RSS_META}<item/>${RSS_ITEM}`));
      const result = await makeService().getWarnings('rs');
      expect(result.warnings.map(w => w.identifier)).toEqual(['nz-1']);
      expect(result.unavailableCount).toBe(1);
    });

    it('RSS <item/> alone: strict is not an all-clear', async () => {
      serve(rss(`${RSS_META}<item/>`));
      const result = await makeService().getWarnings('rs');
      expect(result.warnings).toEqual([]);
      expect(result.unavailableCount).toBe(1);
    });

    it('RSS <item/>: strict getIndex reports it dropped', async () => {
      serve(rss(`${RSS_META}<item/>`));
      expect(await makeService().getIndex('rs')).toEqual({ entries: [], trimmed: false, dropped: 1 });
    });

    it('RSS <item/>: non-strict control lets it vanish', async () => {
      serve(rss(`${RSS_META}<item/>${RSS_ITEM}`));
      const result = await makeService().getWarnings('rl');
      expect(result.warnings.map(w => w.identifier)).toEqual(['nz-1']);
      expect(result.unavailableCount).toBe(0);
    });

    it('Atom <entry/> beside a real entry: strict counts it unavailable', async () => {
      serve(atom(`${ATOM_META}<entry/>${ATOM_ENTRY}`));
      const result = await makeService().getWarnings('as');
      expect(result.warnings.map(w => w.identifier)).toEqual(['co-1']);
      expect(result.unavailableCount).toBe(1);
    });

    it('Atom <entry/> alone: strict is not an all-clear', async () => {
      serve(atom(`${ATOM_META}<entry/>`));
      const result = await makeService().getWarnings('as');
      expect(result.warnings).toEqual([]);
      expect(result.unavailableCount).toBe(1);
    });

    it('Atom <entry/>: non-strict control lets it vanish', async () => {
      serve(atom(`${ATOM_META}<entry/>${ATOM_ENTRY}`));
      const result = await makeService().getWarnings('al');
      expect(result.warnings.map(w => w.identifier)).toEqual(['co-1']);
      expect(result.unavailableCount).toBe(0);
    });
  });
});
