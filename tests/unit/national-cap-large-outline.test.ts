/**
 * A linked polygon file over the 2 MB limit (India). It is asked for once more with the larger limit of the
 * feed, and its drawing can only place the warning over a point: a warning that it draws elsewhere stays listed.
 *
 * The real `NationalCapService` runs behind a stubbed `axios` (G70) that refuses a body over the limit of the
 * request, as the transport does. Every instant is a literal.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { mockGet } = vi.hoisted(() => {
  process.env.ANALYTICS_ENABLED = 'false';
  return { mockGet: vi.fn() };
});

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => ({ get: mockGet, interceptors: { response: { use: () => undefined } } }))
  }
}));

import { LARGE_OUTLINE_CACHE_ENTRIES, NationalCapService, NATIONAL_CAP_FEEDS } from '../../src/services/nationalCap.js';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { mergeCapCopies } from '../../src/utils/capActiveFilter.js';
import { MAX_DOCUMENT_BYTES, parseLargeOutline } from '../../src/utils/capParse.js';
import {
  joinLargeOutlines,
  largeOutlineCovers,
  LARGE_OUTLINE_MAX_POINTS,
  LARGE_OUTLINE_MAX_POINTS_PER_RING
} from '../../src/utils/largeOutline.js';
import { logger } from '../../src/utils/logger.js';
import type { NationalCapFeed, NationalCapWarning } from '../../src/types/cap.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';

const BASE = 'https://sachet.ndma.gov.in/cap_public_website/';
const LUCKNOW = [26.85, 80.95] as const;
const MUMBAI = [19.08, 72.88] as const;
const AROUND_LUCKNOW = '26.5,80.5 26.5,81.5 27.5,81.5 27.5,80.5 26.5,80.5';
const AROUND_PATNA = '25.0,84.5 25.0,85.5 26.0,85.5 26.0,84.5 25.0,84.5';
const OPEN_RING = '12,72 12,73 13,73 13,72';
const LARGE = MAX_DOCUMENT_BYTES + 1;
const LIMIT = NATIONAL_CAP_FEEDS.in.maxLargeOutlineBytes ?? 0;

interface Item {
  id: string;
  severity?: string;
  rings: string[];
  /** Size of the polygon file. */
  bytes?: number;
  /** The message identifier and the polygon file, when they are not its own. */
  message?: string;
  file?: string;
}

const polygonFile = (rings: string[], extra = ''): string =>
  `<alert><identifier>p</identifier>${rings.map(ring => `<polygon>${ring}</polygon>`).join('')}${extra}</alert>`;

const documentOf = ({ id, severity = 'Severe', message = id, file = id }: Item): string =>
  `<cap:alert xmlns:cap="urn:oasis:names:tc:emergency:cap:1.2">` +
  `<cap:identifier>LO-${message}</cap:identifier><cap:sender>Test-SDMA</cap:sender>` +
  `<cap:sent>2026-12-30T00:00:00+00:00</cap:sent><cap:status>Actual</cap:status>` +
  `<cap:msgType>Alert</cap:msgType><cap:scope>Public</cap:scope>` +
  `<cap:info><cap:language>en</cap:language><cap:event>Dense Fog</cap:event>` +
  `<cap:urgency>Expected</cap:urgency><cap:severity>${severity}</cap:severity>` +
  `<cap:certainty>Possible</cap:certainty><cap:expires>2099-01-01T00:00:00+00:00</cap:expires>` +
  `<cap:headline>Fog ${id}</cap:headline>` +
  `<cap:parameter><cap:valueName>Polygon URL</cap:valueName><cap:value>${BASE}polygon-${file}</cap:value></cap:parameter>` +
  `<cap:area><cap:areaDesc>District ${id}</cap:areaDesc></cap:area></cap:info></cap:alert>`;

/** The polygon requests in order: the id and the limit that the request carried. */
let asked: Array<[string, number | undefined]>;
/** Called before a large file is answered. */
let onLarge: ((id: string) => Promise<void> | void) | undefined;

function serve(items: Item[]): void {
  const index =
    `<?xml version="1.0"?><rss version="2.0"><channel><title>Test</title>` +
    items
      .map(({ id }) => `<item><guid isPermaLink="false">${id}</guid><link>${BASE}doc-${id}</link><pubDate>Wed, 30 Dec 2026 00:00:00 GMT</pubDate></item>`)
      .join('') +
    `</channel></rss>`;
  mockGet.mockImplementation(async (url: string, config: { maxContentLength?: number } = {}) => {
    if (url === NATIONAL_CAP_FEEDS.in.indexUrl) {
      return { data: index, status: 200 };
    }
    const item = items.find(({ id }) => url.endsWith(`-${id}`));
    if (!item) {
      throw new Error('unexpected URL');
    }
    if (url.includes('/doc-')) {
      return { data: documentOf(item), status: 200 };
    }
    asked.push([item.id, config.maxContentLength]);
    if ((item.bytes ?? 0) > (config.maxContentLength ?? MAX_DOCUMENT_BYTES)) {
      throw Object.assign(new Error(`maxContentLength size of ${config.maxContentLength ?? MAX_DOCUMENT_BYTES} exceeded`), {
        isAxiosError: true,
        code: 'ERR_BAD_RESPONSE'
      });
    }
    if ((item.bytes ?? 0) > MAX_DOCUMENT_BYTES) {
      await onLarge?.(item.id);
    }
    return { data: polygonFile(item.rings), status: 200 };
  });
}

let clock: Date;

const service = (feed: NationalCapFeed = NATIONAL_CAP_FEEDS.in): NationalCapService =>
  new NationalCapService({ feeds: { in: feed }, now: () => clock, backoffJitter: () => 0.5 });

async function alerts(
  [latitude, longitude]: readonly [number, number],
  from: NationalCapService = service(),
  detail = 'standard'
): Promise<string> {
  const unused = {};
  const out = await handleGetAlerts(
    { latitude, longitude, detail },
    unused as NOAAService,
    { get: vi.fn(() => undefined) } as unknown as LocationStore,
    unused as GeocodingService,
    unused as MeteoAlarmService,
    unused as GeoMetService,
    { reverseCountry: vi.fn(async () => 'in') } as unknown as NominatimService,
    { isKeyAvailable: vi.fn(() => false) } as unknown as GoogleWeatherService,
    from
  );
  return out.content[0].text;
}

let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  mockGet.mockReset();
  asked = [];
  onLarge = undefined;
  clock = new Date('2026-12-30T01:00:00Z');
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('get_alerts in India with a drawing over the 2 MB limit', () => {
  it('matches the warning to a point inside the drawing', async () => {
    serve([{ id: 'a', rings: [AROUND_LUCKNOW, AROUND_LUCKNOW], bytes: LARGE }]);
    const text = await alerts(LUCKNOW);
    expect(text).toContain('⚠️ **1 active warning matched to your location**');
    expect(text).toContain('**Headline:** Fog a');
    expect(text).not.toContain('Country-level warnings');
    expect(asked).toEqual([['a', undefined], ['a', LIMIT]]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('keeps the warning listed for a point outside the drawing, with no all-clear', async () => {
    serve([{ id: 'a', rings: [AROUND_LUCKNOW], bytes: LARGE }]);
    const text = await alerts(MUMBAI);
    expect(text).toContain('**Headline:** Fog a');
    expect(text).toContain(
      '*1 alert has a very large area drawing that does not cover your point. It is still listed here, because this server uses such drawings only to find warnings over a point.*'
    );
    expect(text).toContain(
      '*matched at country level (no usable area geometry for these alerts, or a very large drawing that does not cover your point) — they may not affect your exact location:*'
    );
    expect(text).not.toContain('could not be loaded or parsed');
    expect(text).not.toContain('✅');
  });

  it('counts it at country level at summary detail', async () => {
    serve([{ id: 'a', rings: [AROUND_LUCKNOW], bytes: LARGE }]);
    const from = service();
    expect(await alerts(MUMBAI, from, 'summary')).toContain(
      '**Country-level (no usable geometry, or a very large area drawing that does not cover your point):** Severe: 1'
    );
    expect(await alerts(LUCKNOW, from, 'summary')).toContain('**Matched to your location:** Severe: 1');
  });

  it('says that a drawing which was read only in part could not be parsed, and still matches by it', async () => {
    serve([{ id: 'a', rings: [AROUND_LUCKNOW, OPEN_RING], bytes: LARGE }]);
    const from = service();
    const outside = await alerts(MUMBAI, from);
    expect(outside).toContain('*Area geometry for 1 alert could not be loaded or parsed,');
    expect(outside).not.toContain('does not cover your point');
    expect(await alerts(LUCKNOW, from)).toContain('1 active warning matched to your location');
  });

  it('counts each kind on its own, also when the matched warnings use the whole display limit', async () => {
    const matched = Array.from({ length: 10 }, (_, index) => ({ id: `m${index}`, rings: [AROUND_LUCKNOW] }));
    serve([
      ...matched,
      { id: 'large', rings: [AROUND_PATNA], bytes: LARGE },
      { id: 'over', rings: [AROUND_PATNA], bytes: LIMIT + 1 }
    ]);
    const text = await alerts(LUCKNOW);
    expect(text).toContain('*1 further alert had no usable area geometry and is counted in the remainder below');
    expect(text).toContain('*1 further alert has a very large area drawing that does not cover your point and is counted in the remainder below.*');
  });

  it('treats a file over the larger limit as before, and logs it once', async () => {
    serve([{ id: 'a', rings: [AROUND_LUCKNOW], bytes: LIMIT + 1 }]);
    const text = await alerts(LUCKNOW);
    expect(text).toContain('*Area geometry for 1 alert could not be loaded or parsed,');
    expect(text).toContain('**Headline:** Fog a');
    expect(warn.mock.calls.filter((call: unknown[]) => call[0] === 'National CAP polygon document unavailable')).toHaveLength(1);
  });

  it('treats a large file with no usable ring as before', async () => {
    serve([{ id: 'a', rings: [OPEN_RING], bytes: LARGE }]);
    const text = await alerts(LUCKNOW);
    expect(text).toContain('*Area geometry for 1 alert could not be loaded or parsed,');
    expect(text).not.toContain('does not cover your point');
  });

  it('is not asked for again on a feed with no larger limit', async () => {
    const feed: NationalCapFeed = { ...NATIONAL_CAP_FEEDS.in, maxLargeOutlineBytes: undefined };
    serve([{ id: 'a', rings: [AROUND_LUCKNOW], bytes: LARGE }]);
    const text = await alerts(LUCKNOW, service(feed));
    expect(asked).toEqual([['a', undefined]]);
    expect(text).toContain('*Area geometry for 1 alert could not be loaded or parsed,');
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('the second look at large drawings', () => {
  it('comes after every usual drawing, the most severe warning first, two at once', async () => {
    let running = 0;
    let most = 0;
    onLarge = async () => {
      running += 1;
      most = Math.max(most, running);
      await new Promise(resolve => setTimeout(resolve, 5));
      running -= 1;
    };
    serve([
      { id: 'minor', severity: 'Minor', rings: [AROUND_PATNA], bytes: LARGE },
      { id: 'moderate', severity: 'Moderate', rings: [AROUND_PATNA], bytes: LARGE },
      { id: 'extreme', severity: 'Extreme', rings: [AROUND_PATNA], bytes: LARGE },
      ...Array.from({ length: 8 }, (_, index) => ({ id: `small${index}`, rings: [AROUND_PATNA] }))
    ]);
    await service().getWarnings('in');
    expect(asked).toHaveLength(14);
    expect(asked.slice(0, 11).every(([, limit]) => limit === undefined)).toBe(true);
    expect(asked.slice(11)).toEqual([['extreme', LIMIT], ['moderate', LIMIT], ['minor', LIMIT]]);
    expect(most).toBe(2);
  });

  it('starts no request after 12 seconds, and the warnings stay listed', async () => {
    let elapsed = 0;
    const realNow = performance.now.bind(performance);
    vi.spyOn(performance, 'now').mockImplementation(() => realNow() + elapsed);
    onLarge = () => {
      elapsed = 12_000;
    };
    const items = ['a', 'b', 'c', 'd'].map(id => ({ id, rings: [AROUND_LUCKNOW], bytes: LARGE }));
    serve(items);
    const text = await alerts(LUCKNOW);
    expect(asked.filter(([, limit]) => limit === LIMIT)).toHaveLength(2);
    expect(text).toContain('⚠️ **2 active warnings matched to your location**');
    for (const { id } of items) {
      expect(text).toContain(`**Headline:** Fog ${id}`);
    }
  });

  it('reads a drawing once and keeps it for the next refresh', async () => {
    serve([{ id: 'a', rings: [AROUND_LUCKNOW], bytes: LARGE }]);
    const from = service();
    await alerts(LUCKNOW, from);
    expect(from.getCacheStats().size).toBe(3);
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 6 * 60_000);
    clock = new Date('2026-12-30T01:06:00Z');
    expect(await alerts(LUCKNOW, from)).toContain('1 active warning matched to your location');
    expect(mockGet.mock.calls.filter(([url]) => url === NATIONAL_CAP_FEEDS.in.indexUrl)).toHaveLength(2);
    expect(asked).toHaveLength(2);
    from.clearCache();
    expect(from.getCacheStats().size).toBe(0);
  });

  it('gives a second copy of the message the same drawing', async () => {
    const drawn = { rings: [AROUND_LUCKNOW], bytes: LARGE, message: 'one', file: 'a' };
    serve([{ id: 'a', ...drawn }, { id: 'b', ...drawn }]);
    const text = await alerts(LUCKNOW);
    expect(asked).toEqual([['a', undefined], ['a', LIMIT]]);
    expect(text).toContain('⚠️ **2 active warnings matched to your location**');
  });

  it('does not use a kept drawing for a changed link', async () => {
    const document = { id: 'a', rings: [AROUND_LUCKNOW], bytes: LARGE };
    serve([document]);
    const from = service();
    await alerts(LUCKNOW, from);
    // The document leaves its cache after 24 hours by the clock of the cache; the drawing is made to stay.
    const { documentCache } = from as unknown as { documentCache: { clear(): void } };
    documentCache.clear();
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 6 * 60_000);
    clock = new Date('2026-12-30T01:06:00Z');
    serve([{ ...document, file: 'z' }, { id: 'z', rings: [AROUND_PATNA], bytes: LARGE }]);
    expect(await alerts(LUCKNOW, from)).not.toContain('matched to your location');
    expect(asked.filter(([id]) => id === 'z').length).toBeGreaterThan(0);
  });

  it('keeps at most a fixed number of drawings', async () => {
    const more = LARGE_OUTLINE_CACHE_ENTRIES + 3;
    serve(Array.from({ length: more }, (_, index) => ({ id: `n${index}x`, rings: [AROUND_PATNA], bytes: LARGE })));
    const from = service();
    await from.getWarnings('in');
    // The list, one document for each warning, and the drawings.
    expect(from.getCacheStats().size).toBe(1 + more + LARGE_OUTLINE_CACHE_ENTRIES);
  });
});

describe('the small form of a large drawing', () => {
  const circle = (count: number): string => {
    const points = Array.from({ length: count - 1 }, (_, index) => {
      const angle = (2 * Math.PI * index) / (count - 1);
      return `${(20 + Math.sin(angle)).toFixed(6)},${(78 + Math.cos(angle)).toFixed(6)}`;
    });
    return [...points, points[0]].join(' ');
  };

  it('keeps a repeated ring once', () => {
    const outline = parseLargeOutline(polygonFile([AROUND_LUCKNOW, AROUND_PATNA, AROUND_LUCKNOW]), LIMIT);
    expect(outline?.rings).toHaveLength(2);
    expect(outline?.isComplete).toBe(true);
  });

  it('reads a ring over the usual 10,000 points', () => {
    const outline = parseLargeOutline(polygonFile([circle(11_291)]), LIMIT);
    expect(outline?.isComplete).toBe(true);
    expect(outline && largeOutlineCovers(outline, 20.5, 78.5)).toBe(true);
    expect(outline && largeOutlineCovers(outline, 20.8, 78.8)).toBe(false);
  });

  it('counts a point on the edge and a corner as covered', () => {
    const outline = parseLargeOutline(polygonFile([AROUND_LUCKNOW]), LIMIT);
    expect(outline && largeOutlineCovers(outline, 27.5, 81.0)).toBe(true);
    expect(outline && largeOutlineCovers(outline, 26.5, 80.5)).toBe(true);
    expect(outline && largeOutlineCovers(outline, 27.500001, 81.0)).toBe(false);
  });

  it.each([
    ['a ring that is not closed', polygonFile([AROUND_LUCKNOW, OPEN_RING])],
    ['a circle', polygonFile([AROUND_LUCKNOW], '<circle>20,78 10</circle>')],
    ['a ring over the point limit', polygonFile([AROUND_LUCKNOW, circle(LARGE_OUTLINE_MAX_POINTS_PER_RING + 1)])]
  ])('is not complete with %s', (_name, xml) => {
    const outline = parseLargeOutline(xml, LIMIT);
    expect(outline?.rings).toHaveLength(1);
    expect(outline?.isComplete).toBe(false);
  });

  it('keeps no more points and rings than its limits, and is then not complete', () => {
    const big = circle(90_000);
    const shifted = Array.from({ length: 9 }, (_, index) => `${big.replace(/\s\S+$/, '')} ${index},78 ${big.split(' ')[0]}`);
    const byPoints = parseLargeOutline(polygonFile(shifted), Number.MAX_SAFE_INTEGER);
    const kept = byPoints?.rings.reduce((sum, ring) => sum + ring.points.length / 2, 0) ?? 0;
    expect(kept).toBeGreaterThan(0);
    expect(kept).toBeLessThanOrEqual(LARGE_OUTLINE_MAX_POINTS);
    expect(byPoints?.isComplete).toBe(false);

    const many = Array.from({ length: 257 }, (_, index) => `1,${index / 10} 1,79 2,79 1,${index / 10}`);
    const byRings = parseLargeOutline(polygonFile(many), LIMIT);
    expect(byRings?.rings).toHaveLength(256);
    expect(byRings?.isComplete).toBe(false);
  });

  it('refuses a body over its limit and one that is no such file', () => {
    expect(() => parseLargeOutline(polygonFile([AROUND_LUCKNOW]), 20)).toThrow('CAP document too large');
    expect(() => parseLargeOutline('<html></html>', LIMIT)).toThrow('unexpected shape');
  });

  it('joins the drawings of two copies, complete only when both are', () => {
    const first = parseLargeOutline(polygonFile([AROUND_LUCKNOW]), LIMIT);
    const second = parseLargeOutline(polygonFile([AROUND_PATNA]), LIMIT);
    expect(joinLargeOutlines(first, first)).toBe(first);
    expect(joinLargeOutlines(first, second)).toMatchObject({ isComplete: true, rings: { length: 2 } });
    expect(joinLargeOutlines(undefined, second)).toMatchObject({ isComplete: false, rings: { length: 1 } });

    const copy = (largeOutline: typeof first, linkedPolygonUrl: string): NationalCapWarning =>
      ({ areaDesc: [], polygons: [], references: [], polygonUnavailable: true, linkedPolygonUrl, largeOutline }) as unknown as NationalCapWarning;
    const merged = mergeCapCopies(copy(undefined, 'u1'), copy(second, 'u2'));
    expect(merged.largeOutline?.rings).toHaveLength(1);
    expect(merged.largeOutline?.isComplete).toBe(false);
    expect(merged.polygonUnavailable).toBe(true);
  });
});
