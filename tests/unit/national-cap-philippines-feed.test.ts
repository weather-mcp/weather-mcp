/**
 * The Philippines national CAP feed, the shipped map entry, driven through the real NationalCapService
 * behind the axios seam, then through get_alerts and get_weather_summary. The entry reads no geometry,
 * because the areas that PAGASA draws leave out towns in the provinces that its warnings name.
 * `reverseCountry` is stubbed to 'ph', and the Google fake is built with a key: a Philippine point may
 * never reach it, which every row checks.
 *
 * The document is a real one: `tests/fixtures/pagasa-gfa-ilocos-sur-cap.xml`, a PAGASA-DOST General
 * Flood Advisory (CC BY 4.0), read from the Internet Archive's copy of the publisher's URL. Its `sent`
 * is 2025-11-10T17:05:21+08:00. Only the `<Signature>` element was removed; every other byte is kept.
 * The Atom index around it is synthetic, because the live index could not be read.
 *
 * The document expires, so the clock is pinned one hour after its `sent`, inside its validity
 * (`expires` is 2025-11-11T05:05:21+08:00).
 */

import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import { readFileSync } from 'node:fs';

// CacheConfig reads this at import.
const { mockGet, savedCacheEnabled } = vi.hoisted(() => {
  const saved = process.env.CACHE_ENABLED;
  process.env.CACHE_ENABLED = 'true';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'national-cap-philippines-test';
  return { mockGet: vi.fn(), savedCacheEnabled: saved };
});

afterAll(() => {
  if (savedCacheEnabled === undefined) delete process.env.CACHE_ENABLED;
  else process.env.CACHE_ENABLED = savedCacheEnabled;
});

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => ({
      get: (...args: unknown[]) => mockGet(...args) as Promise<unknown>,
      interceptors: { response: { use: vi.fn() } }
    }))
  }
}));

import { NationalCapService, NATIONAL_CAP_FEEDS } from '../../src/services/nationalCap.js';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { flattenCapAlert, isAllowedFeedUrl, parseCapDocument } from '../../src/utils/capParse.js';
import { pointInAnyRingAcrossAntimeridian } from '../../src/utils/pointInPolygon.js';
import { usePlainPhilippineFeed } from '../helpers/plainNationalFeed.js';
import { logger } from '../../src/utils/logger.js';
import type { NationalCapFeed } from '../../src/types/cap.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';

const DOCUMENT = readFileSync(new URL('../fixtures/pagasa-gfa-ilocos-sur-cap.xml', import.meta.url), 'utf8');

const INDEX_URL = 'https://publicalert.pagasa.dost.gov.ph/feeds/';
const OUTPUT = 'https://publicalert.pagasa.dost.gov.ph/output/gfa';
const DOCUMENT_ID = 'acc16906-6927-4c80-b675-2f036f45350d';
const MISSING_ID = '00000000-0000-4000-8000-000000000404';
const docUrl = (id: string): string => `${OUTPUT}/${id}.cap`;
/** Where the index has linked every document since 2026-12. */
const movedDocUrl = (id: string): string => `https://src.panahon.gov.ph/cap-tool/output/gfa/${id}.cap`;

/** One hour after the document's `sent`. */
const IN_FORCE = new Date('2025-11-10T10:05:21Z');
/** One hour after the document's `expires`. */
const EXPIRED = new Date('2025-11-10T22:05:21Z');

interface Point {
  latitude: number;
  longitude: number;
}

/** The capital of Ilocos Sur, a province that the advisory names. It is outside every drawn ring. */
const VIGAN: Point = { latitude: 17.5747, longitude: 120.3869 };
/** The capital of La Union, also named. It is inside a ring. */
const SAN_FERNANDO: Point = { latitude: 16.6159, longitude: 120.3166 };
/** On Mindanao, far from every province that the advisory names. */
const DAVAO: Point = { latitude: 7.0731, longitude: 125.6128 };

type Detail = 'summary' | 'standard' | 'full';

const REASON =
  'Only flood advisories and tropical cyclone warnings have been seen in this list, so a warning of another kind (heavy rain, ' +
  "thunderstorms, gales at sea) can be missing here (PAGASA's own site: https://www.pagasa.dost.gov.ph/).";

/** The shipped map with the polygons of `ph` read again. Nothing else in the map differs. */
const INLINE_FEEDS: Record<string, NationalCapFeed> = {
  ...NATIONAL_CAP_FEEDS,
  ph: { ...NATIONAL_CAP_FEEDS.ph, polygonSource: 'inline' }
};

/** Serve an Atom index that lists these ids. Only the fixture's own document exists; the rest are 404. */
function serveIndex(ids: string[], urlOf: (id: string) => string = docUrl): void {
  const entries = ids.map(id =>
    `<entry><id>urn:uuid:${id}</id><title>General Flood Advisory</title>` +
    '<updated>2025-11-10T17:05:21+08:00</updated>' +
    `<link rel="alternate" type="application/cap+xml" href="${urlOf(id)}"/></entry>`
  );
  const bodies = new Map([
    [
      INDEX_URL,
      '<?xml version="1.0" encoding="UTF-8"?>\n<feed xmlns="http://www.w3.org/2005/Atom">' +
        `<id>${INDEX_URL}</id><title>PAGASA</title><updated>2025-11-10T17:05:21+08:00</updated>` +
        `${entries.join('')}</feed>`
    ],
    [urlOf(DOCUMENT_ID), DOCUMENT]
  ]);
  mockGet.mockImplementation((url: string) =>
    bodies.has(url)
      ? Promise.resolve({ data: bodies.get(url), status: 200 })
      : Promise.reject({ response: { status: 404 } })
  );
}

const requested = (): string[] => mockGet.mock.calls.map(call => call[0] as string);

const getPublicAlerts = vi.fn(async () => ({ alerts: [], covered: true }));

interface CallOptions {
  detail?: Detail;
  feeds?: Record<string, NationalCapFeed>;
}

type Caller = (point: Point, options?: CallOptions) => Promise<string>;

/** With no `feeds`, the service reads its own shipped map. */
function deps(feeds?: Record<string, NationalCapFeed>) {
  return {
    noaa: {
      getStations: vi.fn(async () => ({ features: [] })),
      getAlerts: vi.fn(async () => ({ features: [] }))
    } as unknown as NOAAService,
    store: { get: vi.fn(() => undefined) } as unknown as LocationStore,
    geocoding: { search: vi.fn(async () => []) } as unknown as GeocodingService,
    meteoAlarm: { getWarnings: vi.fn(async () => []) } as unknown as MeteoAlarmService,
    geoMet: { getAlerts: vi.fn(async () => []), getMarineZones: vi.fn(async () => []) } as unknown as GeoMetService,
    nominatim: { reverseCountry: vi.fn(async () => 'ph') } as unknown as NominatimService,
    google: { isKeyAvailable: vi.fn(() => true), getPublicAlerts } as unknown as GoogleWeatherService,
    cap: new NationalCapService({ now: () => new Date(), backoffJitter: () => 0.5, ...(feeds ? { feeds } : {}) })
  };
}

const alertsText: Caller = async (point, { detail = 'full', feeds } = {}) => {
  const d = deps(feeds);
  const out = await handleGetAlerts(
    { ...point, detail }, d.noaa, d.store, d.geocoding, d.meteoAlarm, d.geoMet, d.nominatim, d.google, d.cap
  );
  return out.content[0].text;
};

const summaryText: Caller = async (point, { detail = 'full', feeds } = {}) => {
  const d = deps(feeds);
  const out = await handleGetWeatherSummary(
    { ...point, include: ['alerts'], detail },
    d.noaa,
    {} as unknown as OpenMeteoService,
    {} as unknown as NCEIService,
    d.store,
    d.geocoding,
    d.meteoAlarm,
    d.geoMet,
    d.nominatim,
    d.google,
    d.cap
  );
  return out.content[0].text;
};

const CALLERS: Array<[string, Caller]> = [
  ['get_alerts', alertsText],
  ['get_weather_summary', summaryText]
];

/** The text without its coordinate lines (the summary prints two). */
function withoutLocation(text: string): string {
  return text.split('\n').filter(line => !line.startsWith('**Location:**')).join('\n');
}

const COUNTRY_LEVEL_LINE =
  '**Country-level warnings** — *matched at country level (no usable area geometry for these alerts) — they may not affect your exact location:*';
const ALL_CLEAR = '✅ **No active weather alerts for your location in the Philippines.**';

describe('Philippines national CAP feed (the shipped map entry)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(IN_FORCE);
    mockGet.mockReset();
    getPublicAlerts.mockClear();
    for (const method of ['debug', 'info', 'warn', 'error'] as const) {
      vi.spyOn(logger, method).mockImplementation(() => undefined);
    }
  });

  afterEach(() => {
    // Read before the restore, so that no reset can empty the record first.
    const googleCalls = getPublicAlerts.mock.calls.length;
    vi.useRealTimers();
    vi.restoreAllMocks();
    expect(googleCalls, 'Google must never be asked for the Philippines').toBe(0);
  });

  describe('map shape', () => {
    it('ph carries these values and sets no other option', () => {
      expect(NATIONAL_CAP_FEEDS.ph).toStrictEqual({
        name: 'Philippines',
        indexUrl: 'https://publicalert.pagasa.dost.gov.ph/feeds/',
        indexKind: 'atom',
        polygonSource: 'none',
        preferLanguage: 'en',
        publisher: 'PAGASA-DOST',
        attribution: 'PAGASA-DOST, via its public CAP feed (CC BY 4.0)',
        allowedHosts: ['publicalert.pagasa.dost.gov.ph', 'src.panahon.gov.ph'],
        allowedPathPrefixes: ['/output/', '/feeds/'],
        hostPathPrefixes: { 'src.panahon.gov.ph': ['/cap-tool/output/'] },
        withholdAllClear: REASON,
        scopeEmptyAnswerToFeed: true
      });
    });

    it.each([
      ['the document folder of the new host', 'https://src.panahon.gov.ph/cap-tool/output/gfa/x.cap', true],
      ['the document folder of the old host', 'https://publicalert.pagasa.dost.gov.ph/output/gfa/x.cap', true],
      ['the index', 'https://publicalert.pagasa.dost.gov.ph/feeds/', true],
      ['another folder of the new host', 'https://src.panahon.gov.ph/cap-tool/x.cap', false],
      ['a path of the old host on the new one', 'https://src.panahon.gov.ph/output/gfa/x.cap', false],
      ['the index path on the new host', 'https://src.panahon.gov.ph/feeds/', false],
      ['a path of the new host on the old one', 'https://publicalert.pagasa.dost.gov.ph/cap-tool/output/gfa/x.cap', false],
      ['a path that climbs out of the folder', 'https://src.panahon.gov.ph/cap-tool/output/../x.cap', false],
      ['an escaped slash', 'https://src.panahon.gov.ph/cap-tool/output/..%2fx.cap', false],
      ['http', 'http://src.panahon.gov.ph/cap-tool/output/gfa/x.cap', false],
      ['a port', 'https://src.panahon.gov.ph:8443/cap-tool/output/gfa/x.cap', false],
      ['the parent domain', 'https://panahon.gov.ph/cap-tool/output/gfa/x.cap', false],
      ['another subdomain', 'https://www.panahon.gov.ph/cap-tool/output/gfa/x.cap', false],
      ['a host that only ends the same way', 'https://src.panahon.gov.ph.example.test/cap-tool/output/gfa/x.cap', false]
    ])('%s: %s is allowed: %s', (_label, url, allowed) => {
      expect(isAllowedFeedUrl(url, NATIONAL_CAP_FEEDS.ph)).toBe(allowed);
    });

    it('ph, sb, tc, bw, bz, mg, ng, cr, ec, pa, py, ly, qa, bh, tz, cm, eg, do and dz read no geometry, in reads the linked one, and the other eight read the inline one', () => {
      const codesWith = (source: NationalCapFeed['polygonSource']): string[] =>
        Object.keys(NATIONAL_CAP_FEEDS).filter(code => NATIONAL_CAP_FEEDS[code].polygonSource === source).sort();

      expect(codesWith('none')).toEqual(['bh', 'bw', 'bz', 'cm', 'cr', 'do', 'dz', 'ec', 'eg', 'ly', 'mg', 'ng', 'pa', 'ph', 'py', 'qa', 'sb', 'tc', 'tz']);
      expect(codesWith('linked-parameter')).toEqual(['in']);
      expect(codesWith('inline')).toEqual(['ar', 'br', 'co', 'id', 'mx', 'nz', 'sa', 'th']);
    });
  });

  it('the drawn areas are complete, leave Vigan out and hold San Fernando', () => {
    const warning = flattenCapAlert(parseCapDocument(DOCUMENT), INLINE_FEEDS.ph, 'ph');
    if (!warning) throw new Error('the fixture did not parse');
    const inside = (p: Point): boolean =>
      pointInAnyRingAcrossAntimeridian(p.latitude, p.longitude, warning.polygons);

    expect(warning.areaDesc).toContain('Ilocos Sur');
    expect(warning.polygons).toHaveLength(5);
    expect(warning.polygonUnavailable).toBeUndefined();
    expect(inside(VIGAN)).toBe(false);
    expect(inside(SAN_FERNANDO)).toBe(true);
  });

  describe.each(CALLERS)('through %s', (_name, call) => {
    it('lists the advisory at Vigan, which is outside every drawn area', async () => {
      serveIndex([DOCUMENT_ID]);
      const lines = (await call(VIGAN)).split('\n');
      const text = lines.join('\n');

      expect(lines).toContain(COUNTRY_LEVEL_LINE);
      expect(lines).toContain(`⚠️ *${REASON} This is not a complete list.*`);
      expect(lines).toContain('**Headline:** General Flood Advisory');
      expect(lines).toContain('**Area:** Ilocos Norte; Pangasinan; La Union; Ilocos Sur');
      expect(text).not.toContain('✅');
      expect(text).not.toContain('matched to your location');
      expect(text).not.toContain('could not be loaded');

      const standard = (await call(VIGAN, { detail: 'standard' })).split('\n');
      expect(standard).toContain(COUNTRY_LEVEL_LINE);
      expect(standard).toContain('**Area:** Ilocos Norte; Pangasinan; La Union; Ilocos Sur');
    });

    it('lists the advisory when the index links it to the PANaHON host', async () => {
      serveIndex([DOCUMENT_ID], movedDocUrl);
      const text = await call(VIGAN);

      expect(text.split('\n')).toContain('**Headline:** General Flood Advisory');
      expect(text).not.toContain('could not be loaded');
      expect(text).not.toContain('✅');
      expect(requested()).toEqual([INDEX_URL, movedDocUrl(DOCUMENT_ID)]);
    });

    it('counts the advisory at Vigan when only counts are asked for', async () => {
      serveIndex([DOCUMENT_ID]);
      const text = await call(VIGAN, { detail: 'summary' });

      expect(text.split('\n')).toContain('**Country-level (no usable geometry):** Extreme: 1');
      expect(text).not.toContain('✅');
    });

    describe('with an empty list that counts as an all-clear', () => {
      usePlainPhilippineFeed();

      it('would give Vigan an all-clear if the drawn areas were read', async () => {
        serveIndex([DOCUMENT_ID]);
        const lines = (await call(VIGAN, { feeds: INLINE_FEEDS })).split('\n');

        expect(lines).toContain(ALL_CLEAR);
        expect(lines).toContain(
          "*Checked against PAGASA-DOST's public CAP feed — 1 active warning elsewhere in the Philippines, none covering this point.*"
        );
        expect(lines).not.toContain(COUNTRY_LEVEL_LINE);
      });
    });

    it.each([
      ['San Fernando, inside a drawn area', SAN_FERNANDO],
      ['Davao, far from every named province', DAVAO]
    ])('gives the same answer at %s', async (_label, point) => {
      serveIndex([DOCUMENT_ID]);
      const vigan = await call(VIGAN);

      expect(vigan).toContain(COUNTRY_LEVEL_LINE);
      expect(withoutLocation(await call(point))).toBe(withoutLocation(vigan));
    });

    it.each([
      ['the only advisory has expired', EXPIRED, [DOCUMENT_ID]],
      ['the index has no entries', IN_FORCE, []]
    ])('gives no all-clear, and says why, when %s', async (_label, now, ids) => {
      vi.setSystemTime(now);
      serveIndex(ids);
      const lines = (await call(VIGAN)).split('\n');

      expect(lines).toContain("ℹ️ **No active warning found in PAGASA-DOST's feed. This is not an all-clear.**");
      expect(lines).toContain(`*Checked against PAGASA-DOST's public CAP feed. ${REASON}*`);
      expect(lines.join('\n')).not.toContain('✅');
      expect(lines).not.toContain(COUNTRY_LEVEL_LINE);
      expect(requested()).toEqual([INDEX_URL, ...ids.map(docUrl)]);
    });

    it.each<Detail>(['summary', 'standard', 'full'])('beside a warning in force, a missing document is counted and the page is named once, at %s', async detail => {
      serveIndex([MISSING_ID, DOCUMENT_ID]);
      const text = await call(VIGAN, { detail });

      expect(text).toContain(detail === 'summary' ? 'Extreme: 1' : '**Headline:** General Flood Advisory');
      expect(text.split('1 alert in the PAGASA-DOST feed could not be loaded')).toHaveLength(2);
      expect(text.split('https://www.pagasa.dost.gov.ph/')).toHaveLength(2);
      expect(text).not.toContain('✅');
    });

    it('gives no all-clear when one document is missing and the other has expired', async () => {
      vi.setSystemTime(EXPIRED);
      serveIndex([MISSING_ID, DOCUMENT_ID]);
      const text = await call(VIGAN);

      expect(requested()).toContain(docUrl(MISSING_ID));
      expect(text.split('\n')).toContain(
        '⚠️ *1 alert in the PAGASA-DOST feed could not be loaded and is not shown — this is not an all-clear for those alerts.*'
      );
      expect(text.split('\n')).toContain("ℹ️ **No alert in force among those of PAGASA-DOST's feed that could be read.**");
      expect(text).not.toContain('✅');
    });
  });
});
