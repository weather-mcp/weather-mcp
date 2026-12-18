import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// The seam the service calls is the axios instance's `get` (G70), as in national-cap-strict-index.test.ts.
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
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { logger } from '../../src/utils/logger.js';
import type { NationalCapFeed } from '../../src/types/cap.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';

/**
 * A windowed RSS feed that is not strict takes the checked index path through `NationalCapService`,
 * on both index paths (`getWarnings`, `getIndex`). G4: a status body is never an all-clear. G8: a
 * non-element member is counted outside the cap. G67: no clock reads; every stamp is relative to NOW_ISO.
 */

const NOW_ISO = '2026-12-05T12:00:00Z';
const HOST = 'alerts.example.org';
const DOC_URL = `https://${HOST}/cap/alert?id=w-1`;

/** Windowed RSS, not strict: `strictIndexShape` is absent. */
const WINDOWED_FEED: NationalCapFeed = {
  name: 'Windowed RSS (test)',
  indexUrl: `https://${HOST}/cap/rss`,
  indexKind: 'rss',
  polygonSource: 'inline',
  preferLanguage: 'en',
  publisher: 'TestPublisher',
  attribution: 'TestPublisher (test)',
  allowedHosts: [HOST],
  allowedPathPrefixes: ['/cap/'],
  indexMaxAgeDays: 7
};

/** The control: the same feed with no window (unwindowed, not strict). */
const UNWINDOWED_FEED: NationalCapFeed = { ...WINDOWED_FEED };
delete UNWINDOWED_FEED.indexMaxAgeDays;

const FEEDS: Record<string, NationalCapFeed> = { ww: WINDOWED_FEED, uu: UNWINDOWED_FEED };
const shapeError = (feed: NationalCapFeed): string => `${feed.publisher} alert feed index has an unexpected shape`;

const TITLE = '<title>Test CAP Alerts</title>';
// A member-less "no metadata" channel: a bare `<channel></channel>` would parse to '' and throw earlier (gemini-R2).
const NO_METADATA = '<status>maintenance</status>';
const REPRODUCTION = `${TITLE}<status><error>maintenance</error></status>`;

// One day before NOW_ISO: inside the 7-day window.
const RSS_ITEM = `<item><guid>w-1</guid><pubDate>Fri, 04 Dec 2026 12:00:00 +0000</pubDate><link>${DOC_URL}</link></item>`;

function rss(channelBody: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel>${channelBody}</channel></rss>`;
}

function capDoc(id: string): string {
  return (
    '<?xml version="1.0" encoding="UTF-8"?><alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">' +
    `<identifier>${id}</identifier><sender>test@example.org</sender>` +
    '<sent>2026-12-04T12:00:00+00:00</sent><status>Actual</status><msgType>Alert</msgType>' +
    '<scope>Public</scope><info><language>en</language><category>Met</category>' +
    '<event>Strong Wind</event><urgency>Expected</urgency><severity>Moderate</severity>' +
    '<certainty>Likely</certainty><expires>2026-12-07T00:00:00+00:00</expires>' +
    '<headline>Warning</headline><description>Text</description>' +
    '<area><areaDesc>Zone</areaDesc><polygon>-41,174 -41,175 -40,175 -41,174</polygon></area>' +
    '</info></alert>'
  );
}

function ok(data: string) {
  return Promise.resolve({ data, status: 200 });
}

function serve(indexXml: string): void {
  mockGet.mockImplementation((url: string) => {
    if (url === WINDOWED_FEED.indexUrl) return ok(indexXml);
    if (url === DOC_URL) return ok(capDoc('w-1'));
    return Promise.reject(new Error(`unexpected URL in test: ${url}`));
  });
}

describe('NationalCapService windowed RSS index (not strict)', () => {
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

  it('the feed is windowed and not strict', () => {
    expect(WINDOWED_FEED.indexMaxAgeDays).toBe(7);
    expect('strictIndexShape' in WINDOWED_FEED).toBe(false);
    expect('indexMaxAgeDays' in UNWINDOWED_FEED).toBe(false);
  });

  it('codex reproduction (titled channel, status error, no items): both index paths reject', async () => {
    serve(rss(REPRODUCTION));
    await expect(makeService().getWarnings('ww')).rejects.toThrow(shapeError(WINDOWED_FEED));
    await expect(makeService().getIndex('ww')).rejects.toThrow(shapeError(WINDOWED_FEED));
  });

  it('member-less channel with no title, link or description: both index paths reject', async () => {
    serve(rss(NO_METADATA));
    await expect(makeService().getWarnings('ww')).rejects.toThrow(shapeError(WINDOWED_FEED));
    await expect(makeService().getIndex('ww')).rejects.toThrow(shapeError(WINDOWED_FEED));
  });

  it('member-less titled channel: an honest empty', async () => {
    serve(rss(TITLE));
    const result = await makeService().getWarnings('ww');
    expect(result.warnings).toEqual([]);
    expect(result.unavailableCount).toBe(0);
    expect(await makeService().getIndex('ww')).toEqual({ entries: [], trimmed: false, dropped: 0 });
  });

  it('titled channel with one <item/> and one real item: the warning loads, the empty one is unavailable', async () => {
    serve(rss(`${TITLE}<item/>${RSS_ITEM}`));
    const result = await makeService().getWarnings('ww');
    expect(result.warnings.map(w => w.identifier)).toEqual(['w-1']);
    expect(result.unavailableCount).toBe(1);
    expect((await makeService().getIndex('ww')).dropped).toBe(1);

    const memberWarns = vi.mocked(logger.warn).mock.calls.filter(([msg]) => msg === 'National CAP index members not read');
    // getWarnings warned once; getIndex is a separate diagnostic and logs nothing of its own here.
    expect(memberWarns).toHaveLength(1);
    expect(memberWarns[0][1]).toEqual({
      country: 'ww',
      count: 1,
      reason: 'non-element-member',
      securityEvent: true
    });
  });

  it('control: without indexMaxAgeDays the reproduction body still resolves empty', async () => {
    serve(rss(REPRODUCTION));
    const result = await makeService().getWarnings('uu');
    expect(result.warnings).toEqual([]);
    expect(result.unavailableCount).toBe(0);
  });

  describe('through handleGetAlerts (gemini-R3)', () => {
    function callAlerts(service: NationalCapService) {
      return handleGetAlerts(
        { latitude: -41.2866, longitude: 174.7756 },
        {
          getStations: vi.fn(async () => ({ features: [] })),
          getAlerts: vi.fn(async () => ({ features: [] }))
        } as unknown as NOAAService,
        { get: vi.fn(() => undefined) } as unknown as LocationStore,
        { search: vi.fn(async () => []) } as unknown as GeocodingService,
        { getWarnings: vi.fn(async () => []) } as unknown as MeteoAlarmService,
        { getAlerts: vi.fn(async () => []), getMarineZones: vi.fn(async () => []) } as unknown as GeoMetService,
        { reverseCountry: vi.fn(async () => 'nz') } as unknown as NominatimService,
        {
          isKeyAvailable: vi.fn(() => true),
          getPublicAlerts: vi.fn(async () => ({ alerts: [], covered: true }))
        } as unknown as GoogleWeatherService,
        service
      );
    }

    it('the reproduction rejects with the feed shape sentence and renders no all-clear', async () => {
      serve(rss(REPRODUCTION));
      // The handler routes on the shipped country list, so the override rides on the real `nz` key.
      const service = new NationalCapService({
        feeds: { nz: WINDOWED_FEED },
        now: () => new Date(NOW_ISO),
        backoffJitter: () => 0.5
      });
      let rendered = '';
      await expect(
        callAlerts(service).then(out => {
          rendered = out.content[0].text;
          return out;
        })
      ).rejects.toThrow(shapeError(WINDOWED_FEED));
      expect(rendered).not.toContain('✅');
    });
  });
});
