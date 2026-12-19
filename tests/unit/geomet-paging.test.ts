/**
 * GeoMet paging: read every page of the weather-alerts collection, or mark the read incomplete.
 *
 * The axios mock answers by the request's `offset` param (absent = the first page), so every
 * page a row serves is distinct and a request for the wrong offset gets no page (it throws).
 * Offline: the mock never opens a socket.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { mockGet, mockUse } = vi.hoisted(() => ({
  mockGet: vi.fn(),
  mockUse: vi.fn()
}));

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => {
      let errorInterceptor: ((error: unknown) => Promise<never>) | undefined;
      return {
        get: (...args: unknown[]) =>
          mockGet(...args).catch((error: unknown) => {
            if (errorInterceptor) {
              return errorInterceptor(error);
            }
            throw error;
          }),
        defaults: { headers: { common: {} as Record<string, string> } },
        interceptors: {
          response: {
            use: (onFulfilled: unknown, onRejected: (error: unknown) => Promise<never>) => {
              errorInterceptor = onRejected;
              mockUse(onFulfilled, onRejected);
            }
          }
        }
      };
    })
  }
}));

import {
  GeoMetService,
  countedNumberMatched,
  hasNextLink
} from '../../src/services/geomet.js';
import type { GeoMetAlertFeature } from '../../src/types/geomet.js';
import { CacheConfig } from '../../src/config/cache.js';
import { Cache } from '../../src/utils/cache.js';
import { logger } from '../../src/utils/logger.js';

const LAT = 43.6532;
const LON = -79.3832;
const BBOX = '-79.6332,43.4032,-79.1332,43.9032';
const PATH = '/collections/weather-alerts/items';
const SHAPE_REFUSAL = 'GeoMet API returned an unexpected shape';
const NEXT = [{ rel: 'next', href: 'https://api.weather.gc.ca/collections/weather-alerts/items?offset=999' }];

/** Anchored, escaped regex: `toThrow('<string>')` is a substring match (G65). */
function exactly(message: string): RegExp {
  return new RegExp(`^${message.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
}

function feature(id: string, overrides: Partial<GeoMetAlertFeature['properties']> = {}): GeoMetAlertFeature {
  return {
    type: 'Feature',
    id,
    properties: {
      alert_type: 'warning',
      alert_name_en: 'heat warning',
      status_en: 'active',
      expiration_datetime: '2099-01-01T00:00:00.000Z',
      feature_id: id,
      ...overrides
    }
  };
}

function features(prefix: string, count: number): GeoMetAlertFeature[] {
  return Array.from({ length: count }, (_, i) => feature(`${prefix}-${i}`));
}

/** A body to serve with status 200, or a function returning the mock's own promise. */
type Answer = unknown;

interface RequestConfig {
  params?: Record<string, unknown>;
}

/**
 * Serve one body per offset. Key 0 is the first page and answers only a request with **no**
 * offset key; a request for an offset with no page throws, so a wrong offset is never served.
 */
function servePages(pages: Record<number, Answer>): void {
  mockGet.mockImplementation((path: unknown, config: RequestConfig | undefined) => {
    if (path !== PATH) return Promise.reject(new Error(`unexpected path ${String(path)}`));
    const params = config?.params ?? {};
    const hasOffset = Object.hasOwn(params, 'offset');
    const offset = hasOffset ? params.offset : 0;
    if (hasOffset && offset === 0) return Promise.reject(new Error('offset 0 sent explicitly'));
    if (typeof offset !== 'number' || !Object.hasOwn(pages, offset)) {
      return Promise.reject(new Error(`no page at offset ${String(offset)}`));
    }
    const answer = pages[offset];
    if (typeof answer === 'function') return (answer as () => Promise<unknown>)();
    return Promise.resolve({ data: answer, status: 200 });
  });
}

function paramsOf(call: number): Record<string, unknown> {
  return (mockGet.mock.calls[call][1] as RequestConfig).params ?? {};
}

function ids(list: GeoMetAlertFeature[]): string[] {
  return list.map(f => f.properties.feature_id ?? '');
}

describe('pure helpers', () => {
  it('hasNextLink: true only for a plain-object member whose rel is the string "next"', () => {
    expect(hasNextLink({ links: [{ rel: 'self' }, { rel: 'next', href: 'x' }] })).toBe(true);
    expect(hasNextLink({ links: [{ rel: 'next' }] })).toBe(true);
    for (const links of [
      undefined,
      null,
      'next',
      { rel: 'next' },
      ['next'],
      [null],
      [[{ rel: 'next' }]],
      [{ rel: ['next'] }],
      [{ rel: 'NEXT' }],
      [{ rel: 'self' }],
      []
    ]) {
      expect(hasNextLink({ links })).toBe(false);
    }
    expect(hasNextLink({})).toBe(false);
  });

  it('countedNumberMatched: a finite number only, anything else absent', () => {
    expect(countedNumberMatched({ numberMatched: 0 })).toBe(0);
    expect(countedNumberMatched({ numberMatched: 130 })).toBe(130);
    for (const value of ['5', NaN, Infinity, -Infinity, null, undefined, {}, [3], true]) {
      expect(countedNumberMatched({ numberMatched: value })).toBeUndefined();
    }
    expect(countedNumberMatched({})).toBeUndefined();
  });
});

describe('GeoMetService paging', () => {
  beforeEach(() => {
    mockGet.mockReset();
    mockUse.mockClear();
    vi.spyOn(logger, 'info').mockImplementation(() => {});
    vi.spyOn(logger, 'warn').mockImplementation(() => {});
    vi.spyOn(logger, 'debug').mockImplementation(() => {});
    vi.spyOn(logger, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('complete one-page body: one request, a plain array with no incomplete key', async () => {
    servePages({ 0: { type: 'FeatureCollection', features: features('a', 2), numberMatched: 2 } });
    const result = await new GeoMetService().getAlerts(LAT, LON);

    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(paramsOf(0)).toStrictEqual({ bbox: BBOX, f: 'json' });
    expect(ids(result)).toEqual(['a-0', 'a-1']);
    expect(Object.hasOwn(result, 'incomplete')).toBe(false);
  });

  it('numberMatched 0 with no features: one request, [] with no marker (the honest empty)', async () => {
    servePages({ 0: { type: 'FeatureCollection', features: [], numberMatched: 0 } });
    const result = await new GeoMetService().getAlerts(LAT, LON);

    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(result).toEqual([]);
    expect(Object.hasOwn(result, 'incomplete')).toBe(false);
  });

  it('next link and numberMatched 3 of 2 read: page 2 at offset 2, same bbox; completes with all 3', async () => {
    servePages({
      0: { features: [feature('p1-0'), feature('p1-1')], numberMatched: 3, links: NEXT },
      2: { features: [feature('p2-0')], numberMatched: 3 }
    });
    const result = await new GeoMetService().getAlerts(LAT, LON);

    expect(mockGet).toHaveBeenCalledTimes(2);
    expect(paramsOf(0)).toStrictEqual({ bbox: BBOX, f: 'json' });
    expect(Object.hasOwn(paramsOf(0), 'offset')).toBe(false);
    expect(mockGet.mock.calls[1][0]).toBe(PATH);
    expect(paramsOf(1)).toStrictEqual({ bbox: BBOX, f: 'json', offset: 2 });
    expect(ids(result)).toEqual(['p1-0', 'p1-1', 'p2-0']);
    expect(Object.hasOwn(result, 'incomplete')).toBe(false);
  });

  it('next link only (no numberMatched): pages until a page has no next link', async () => {
    servePages({
      0: { features: [feature('p1')], links: NEXT },
      1: { features: [feature('p2')], links: NEXT },
      2: { features: [feature('p3')] }
    });
    const result = await new GeoMetService().getAlerts(LAT, LON);

    expect(mockGet).toHaveBeenCalledTimes(3);
    expect(paramsOf(1).offset).toBe(1);
    expect(paramsOf(2).offset).toBe(2);
    expect(ids(result)).toEqual(['p1', 'p2', 'p3']);
    expect(Object.hasOwn(result, 'incomplete')).toBe(false);
  });

  it('numberMatched only (no links): pages until the count is reached', async () => {
    servePages({
      0: { features: [feature('p1')], numberMatched: 3 },
      1: { features: [feature('p2')], numberMatched: 3 },
      2: { features: [feature('p3')], numberMatched: 3 }
    });
    const result = await new GeoMetService().getAlerts(LAT, LON);

    expect(mockGet).toHaveBeenCalledTimes(3);
    expect(ids(result)).toEqual(['p1', 'p2', 'p3']);
    expect(Object.hasOwn(result, 'incomplete')).toBe(false);
  });

  it('page cap: every page says more → exactly 5 requests, marker with every raw feature read', async () => {
    const pages: Record<number, Answer> = {};
    for (let offset = 0; offset < 20; offset += 2) {
      pages[offset] = { features: features(`o${offset}`, 2), numberMatched: 100, links: NEXT };
    }
    servePages(pages);
    const result = await new GeoMetService().getAlerts(LAT, LON);

    // The literal 5, not the imported constant (G160).
    expect(mockGet).toHaveBeenCalledTimes(5);
    expect([1, 2, 3, 4].map(i => paramsOf(i).offset)).toEqual([2, 4, 6, 8]);
    expect(result).toHaveLength(10);
    expect(result.incomplete).toStrictEqual({ matched: 100, read: 10 });
  });

  it('a later page with zero features while incomplete: stops, marker present, no further request', async () => {
    servePages({
      0: { features: [feature('p1')], numberMatched: 3, links: NEXT },
      1: { features: [], numberMatched: 3, links: NEXT },
      2: { features: [feature('never')], numberMatched: 3 }
    });
    const result = await new GeoMetService().getAlerts(LAT, LON);

    expect(mockGet).toHaveBeenCalledTimes(2);
    expect(ids(result)).toEqual(['p1']);
    expect(result.incomplete).toStrictEqual({ matched: 3, read: 1 });
  });

  it('largest count kept across pages: page 2 drops numberMatched and next → still incomplete (matched 3, read 1)', async () => {
    servePages({
      0: { features: [feature('p1')], numberMatched: 3, links: NEXT },
      1: { features: [] }
    });
    const result = await new GeoMetService().getAlerts(LAT, LON);

    expect(mockGet).toHaveBeenCalledTimes(2);
    expect(ids(result)).toEqual(['p1']);
    expect(result.incomplete).toStrictEqual({ matched: 3, read: 1 });
  });

  it('largest count kept across pages: a later smaller numberMatched does not complete the read', async () => {
    servePages({
      0: { features: [feature('p1')], numberMatched: 4 },
      1: { features: [feature('p2')], numberMatched: 1 },
      2: { features: [feature('p3')], numberMatched: 4 },
      3: { features: [feature('p4')], numberMatched: 4 }
    });
    const result = await new GeoMetService().getAlerts(LAT, LON);

    expect(mockGet).toHaveBeenCalledTimes(4);
    expect(ids(result)).toEqual(['p1', 'p2', 'p3', 'p4']);
    expect(Object.hasOwn(result, 'incomplete')).toBe(false);
  });

  it('matched is omitted when the largest count is not greater than read', async () => {
    servePages({
      0: { features: [feature('p1')], numberMatched: 1, links: NEXT },
      1: { features: [], numberMatched: 1, links: NEXT }
    });
    const result = await new GeoMetService().getAlerts(LAT, LON);

    expect(mockGet).toHaveBeenCalledTimes(2);
    expect(result.incomplete).toStrictEqual({ read: 1 });
    expect(Object.hasOwn(result.incomplete ?? {}, 'matched')).toBe(false);
  });

  it('first page features [] with numberMatched 5: one request (offset 0 never re-requested), marker {matched 5, read 0}', async () => {
    servePages({ 0: { features: [], numberMatched: 5 } });
    const result = await new GeoMetService().getAlerts(LAT, LON);

    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(result).toHaveLength(0);
    expect(result.incomplete).toStrictEqual({ matched: 5, read: 0 });
  });

  it.each<[string, unknown]>([
    ['a string', '5'],
    ['NaN', NaN],
    ['Infinity', Infinity],
    ['null', null]
  ])('numberMatched as %s reads as absent: with no next the read is complete', async (_label, numberMatched) => {
    servePages({ 0: { features: [feature('p1')], numberMatched } });
    const result = await new GeoMetService().getAlerts(LAT, LON);

    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(ids(result)).toEqual(['p1']);
    expect(Object.hasOwn(result, 'incomplete')).toBe(false);
  });

  it.each<[string, unknown]>([
    ['an object, not an array', { rel: 'next', href: 'x' }],
    ['a string', 'next'],
    ['an array of strings', ['next']],
    ['an array holding null', [null]],
    ['an array holding a nested array', [[{ rel: 'next' }]]],
    ['a member whose rel is not a string', [{ rel: ['next'], href: 'x' }]],
    ['a member whose rel is another relation', [{ rel: 'self', href: 'x' }]]
  ])('links as %s is no next link: one request, complete', async (_label, links) => {
    servePages({ 0: { features: [feature('p1')], numberMatched: 1, links } });
    const result = await new GeoMetService().getAlerts(LAT, LON);

    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(ids(result)).toEqual(['p1']);
    expect(Object.hasOwn(result, 'incomplete')).toBe(false);
  });

  it('ended and expired features on page 2 are filtered; read counts them raw', async () => {
    servePages({
      0: { features: [feature('active')], numberMatched: 5, links: NEXT },
      1: {
        features: [
          feature('ended', { status_en: 'ended' }),
          feature('expired', { expiration_datetime: '2000-01-01T00:00:00.000Z' })
        ],
        numberMatched: 5
      },
      3: { features: [], numberMatched: 5 }
    });
    const result = await new GeoMetService().getAlerts(LAT, LON);

    expect(mockGet).toHaveBeenCalledTimes(3);
    expect(paramsOf(2).offset).toBe(3);
    expect(ids(result)).toEqual(['active']);
    expect(result.incomplete).toStrictEqual({ matched: 5, read: 3 });
  });

  it('a later page that fails with a 400 fails the call with the fixed message and caches nothing', async () => {
    servePages({
      0: { features: [feature('p1')], numberMatched: 2, links: NEXT },
      1: () => Promise.reject({ response: { status: 400, data: { description: 'UPSTREAM-SENTINEL' } } })
    });
    const service = new GeoMetService();

    await expect(service.getAlerts(LAT, LON)).rejects.toThrow(exactly('GeoMet API returned status 400'));
    expect(mockGet).toHaveBeenCalledTimes(2);

    servePages({ 0: { features: [], numberMatched: 0 } });
    await expect(service.getAlerts(LAT, LON)).resolves.toEqual([]);
    expect(mockGet).toHaveBeenCalledTimes(3);
  });

  it('a later page with an unusable envelope rejects with the shape message and caches nothing', async () => {
    servePages({
      0: { features: [feature('p1')], numberMatched: 2, links: NEXT },
      1: {}
    });
    const service = new GeoMetService();

    await expect(service.getAlerts(LAT, LON)).rejects.toThrow(exactly(SHAPE_REFUSAL));
    expect(mockGet).toHaveBeenCalledTimes(2);
    expect(logger.warn).toHaveBeenCalledWith(SHAPE_REFUSAL, { lat: 43.65, lon: -79.38, securityEvent: true });

    servePages({ 0: { features: [], numberMatched: 0 } });
    await expect(service.getAlerts(LAT, LON)).resolves.toEqual([]);
    expect(mockGet).toHaveBeenCalledTimes(3);
  });

  it('a later page 503 is retried by the ladder with the same offset', async () => {
    let page2Calls = 0;
    servePages({
      0: { features: [feature('p1')], numberMatched: 2, links: NEXT },
      1: () => {
        page2Calls += 1;
        if (page2Calls === 1) return Promise.reject({ response: { status: 503, data: {} } });
        return Promise.resolve({ data: { features: [feature('p2')], numberMatched: 2 }, status: 200 });
      }
    });
    // Built before fake timers: the Cache arms a cleanup interval (G133).
    const service = new GeoMetService();
    vi.useFakeTimers();
    const pending = service.getAlerts(LAT, LON);
    await vi.advanceTimersByTimeAsync(30_000);
    const result = await pending;

    expect(mockGet).toHaveBeenCalledTimes(3);
    expect(paramsOf(1)).toStrictEqual({ bbox: BBOX, f: 'json', offset: 1 });
    expect(paramsOf(2)).toStrictEqual({ bbox: BBOX, f: 'json', offset: 1 });
    expect(ids(result)).toEqual(['p1', 'p2']);
    expect(Object.hasOwn(result, 'incomplete')).toBe(false);
  });

  describe('cache', () => {
    const originalEnabled = CacheConfig.enabled;

    afterEach(() => {
      (CacheConfig as { enabled: boolean }).enabled = originalEnabled;
    });

    it('an incomplete read is cached as incomplete: the hit makes no request and carries the same marker', async () => {
      servePages({ 0: { features: [feature('p1')], numberMatched: 5 }, 1: { features: [] } });
      const service = new GeoMetService();
      const first = await service.getAlerts(LAT, LON);
      expect(mockGet).toHaveBeenCalledTimes(2);
      expect(first.incomplete).toStrictEqual({ matched: 5, read: 1 });

      const second = await service.getAlerts(LAT, LON);
      expect(mockGet).toHaveBeenCalledTimes(2);
      expect(ids(second)).toEqual(['p1']);
      expect(second.incomplete).toStrictEqual({ matched: 5, read: 1 });
    });

    it('a complete read is cached as complete: the hit carries no marker', async () => {
      servePages({
        0: { features: [feature('p1')], numberMatched: 2, links: NEXT },
        1: { features: [feature('p2')], numberMatched: 2 }
      });
      const service = new GeoMetService();
      await service.getAlerts(LAT, LON);
      const second = await service.getAlerts(LAT, LON);

      expect(mockGet).toHaveBeenCalledTimes(2);
      expect(ids(second)).toEqual(['p1', 'p2']);
      expect(Object.hasOwn(second, 'incomplete')).toBe(false);
    });

    it('with the cache disabled nothing is set and every call reads again', async () => {
      (CacheConfig as { enabled: boolean }).enabled = false;
      const setSpy = vi.spyOn(Cache.prototype, 'set');
      servePages({ 0: { features: [], numberMatched: 5 } });
      const service = new GeoMetService();

      const first = await service.getAlerts(LAT, LON);
      const second = await service.getAlerts(LAT, LON);

      expect(setSpy).not.toHaveBeenCalled();
      expect(mockGet).toHaveBeenCalledTimes(2);
      expect(first.incomplete).toStrictEqual({ matched: 5, read: 0 });
      expect(second.incomplete).toStrictEqual({ matched: 5, read: 0 });
    });
  });

  describe('logging', () => {
    const INCOMPLETE = 'GeoMet alerts read incomplete';

    function incompleteWarns(): unknown[][] {
      return vi.mocked(logger.warn).mock.calls.filter(call => call[0] === INCOMPLETE);
    }

    it('an incomplete fresh read warns once with exactly read, matched, pages, securityEvent and 2 dp coordinates; a hit does not', async () => {
      servePages({
        0: { features: [feature('p1')], numberMatched: 4, links: NEXT },
        1: { features: [], numberMatched: 4, links: NEXT }
      });
      const service = new GeoMetService();
      await service.getAlerts(LAT, LON);

      expect(incompleteWarns()).toEqual([
        [INCOMPLETE, { lat: 43.65, lon: -79.38, read: 1, matched: 4, pages: 2, securityEvent: true }]
      ]);
      expect(Object.keys(incompleteWarns()[0][1] as object).sort()).toEqual(
        ['lat', 'lon', 'matched', 'pages', 'read', 'securityEvent']
      );

      await service.getAlerts(LAT, LON);
      expect(incompleteWarns()).toHaveLength(1);
    });

    it('a complete read does not warn, and its info line carries pages only past one page', async () => {
      servePages({
        0: { features: [feature('p1')], numberMatched: 2, links: NEXT },
        1: { features: [feature('p2')], numberMatched: 2 }
      });
      await new GeoMetService().getAlerts(LAT, LON);
      expect(incompleteWarns()).toHaveLength(0);
      expect(logger.info).toHaveBeenCalledWith('Fetched GeoMet alerts', {
        lat: 43.65,
        lon: -79.38,
        numberMatched: 2,
        pages: 2
      });

      vi.mocked(logger.info).mockClear();
      servePages({ 0: { features: [feature('p1')], numberMatched: 1 } });
      await new GeoMetService().getAlerts(LAT, LON);
      expect(logger.info).toHaveBeenCalledWith('Fetched GeoMet alerts', {
        lat: 43.65,
        lon: -79.38,
        numberMatched: 1
      });
    });
  });
});

// ---------------------------------------------------------------------------
// codex-C1 (diff review): completeness counts DISTINCT features by GeoJSON `id`; offsets count raw
// rows. codex-C3: a non-string `status_en` is "not ended", never a throw, fresh or from cache.
// ---------------------------------------------------------------------------

describe('GeoMetService paging — repeated rows and nested status types', () => {
  const originalEnabled = CacheConfig.enabled;

  beforeEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = true;
    mockGet.mockReset();
    vi.spyOn(logger, 'info').mockImplementation(() => {});
    vi.spyOn(logger, 'warn').mockImplementation(() => {});
    vi.spyOn(logger, 'debug').mockImplementation(() => {});
    vi.spyOn(logger, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = originalEnabled;
    vi.restoreAllMocks();
  });

  function offsetsRequested(): Array<unknown> {
    return mockGet.mock.calls.map((_, i) => paramsOf(i).offset);
  }

  it('[A ended],[A ended],[B active]: the repeat never completes the read; page 3 at offset 2 reads B; fresh and hit', async () => {
    servePages({
      0: { features: [feature('A', { status_en: 'ended' })], numberMatched: 2, links: NEXT },
      1: { features: [feature('A', { status_en: 'ended' })], numberMatched: 2 },
      2: { features: [feature('B')], numberMatched: 2 }
    });
    const service = new GeoMetService();
    const first = await service.getAlerts(LAT, LON);
    const hit = await service.getAlerts(LAT, LON);

    expect(offsetsRequested()).toEqual([undefined, 1, 2]);
    for (const list of [first, hit]) {
      expect(ids(list)).toEqual(['B']);
      expect(Object.hasOwn(list, 'incomplete')).toBe(false);
    }
  });

  it('[A ended],[A ended],[]: distinct 1 < matched 2 stays incomplete {matched 2, read 1}; fresh and hit', async () => {
    servePages({
      0: { features: [feature('A', { status_en: 'ended' })], numberMatched: 2, links: NEXT },
      1: { features: [feature('A', { status_en: 'ended' })], numberMatched: 2 },
      2: { features: [], numberMatched: 2 }
    });
    const service = new GeoMetService();
    const first = await service.getAlerts(LAT, LON);
    const hit = await service.getAlerts(LAT, LON);

    expect(offsetsRequested()).toEqual([undefined, 1, 2]);
    for (const list of [first, hit]) {
      expect(list).toHaveLength(0);
      expect(list.incomplete).toStrictEqual({ matched: 2, read: 1 });
    }
  });

  it('[A],[A],[B] all active: A is returned once (first wins), the read completes; fresh and hit', async () => {
    servePages({
      0: { features: [feature('A', { alert_name_en: 'first A' })], numberMatched: 2, links: NEXT },
      1: { features: [feature('A', { alert_name_en: 'second A' })], numberMatched: 2 },
      2: { features: [feature('B')], numberMatched: 2 }
    });
    const service = new GeoMetService();
    const first = await service.getAlerts(LAT, LON);
    const hit = await service.getAlerts(LAT, LON);

    expect(mockGet).toHaveBeenCalledTimes(3);
    for (const list of [first, hit]) {
      expect(ids(list)).toEqual(['A', 'B']);
      expect(list[0].properties.alert_name_en).toBe('first A');
      expect(Object.hasOwn(list, 'incomplete')).toBe(false);
    }
  });

  it('a shared properties.feature_id with distinct ids is two alerts (feature_id names the area, not the alert)', async () => {
    servePages({
      0: {
        features: [
          { ...feature('alert-1', { feature_id: 'fea1-893' }) },
          { ...feature('alert-2', { feature_id: 'fea1-893', alert_name_en: 'snowfall warning' }) }
        ],
        numberMatched: 2
      }
    });
    const list = await new GeoMetService().getAlerts(LAT, LON);

    expect(list.map(f => f.id)).toEqual(['alert-1', 'alert-2']);
    expect(Object.hasOwn(list, 'incomplete')).toBe(false);
  });

  it('features with no id count as distinct by position: [x],[x] with numberMatched 2 completes with both', async () => {
    const noId = (): GeoMetAlertFeature => {
      const f = feature('x');
      delete f.id;
      return f;
    };
    servePages({
      0: { features: [noId()], numberMatched: 2, links: NEXT },
      1: { features: [noId()], numberMatched: 2 }
    });
    const list = await new GeoMetService().getAlerts(LAT, LON);

    expect(mockGet).toHaveBeenCalledTimes(2);
    expect(list).toHaveLength(2);
    expect(Object.hasOwn(list, 'incomplete')).toBe(false);
  });

  it('page 2 with status_en 7: no throw, the feature is kept as not ended, and the cache hit still answers', async () => {
    servePages({
      0: { features: [feature('A', { status_en: 'ended' })], numberMatched: 2, links: NEXT },
      1: {
        features: [{ ...feature('B'), properties: { ...feature('B').properties, status_en: 7 as unknown as string } }],
        numberMatched: 2
      }
    });
    const service = new GeoMetService();
    const first = await service.getAlerts(LAT, LON);
    const hit = await service.getAlerts(LAT, LON);

    expect(mockGet).toHaveBeenCalledTimes(2);
    for (const list of [first, hit]) {
      expect(ids(list)).toEqual(['B']);
      expect(Object.hasOwn(list, 'incomplete')).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------
// A page that counts more rows (`numberReturned`) than it holds leaves the read incomplete, and a
// page with an `error` key is refused.
// ---------------------------------------------------------------------------

describe('GeoMetService paging: short pages and error bodies', () => {
  const originalEnabled = CacheConfig.enabled;

  beforeEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = true;
    mockGet.mockReset();
    vi.spyOn(logger, 'info').mockImplementation(() => {});
    vi.spyOn(logger, 'warn').mockImplementation(() => {});
    vi.spyOn(logger, 'debug').mockImplementation(() => {});
    vi.spyOn(logger, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = originalEnabled;
    vi.restoreAllMocks();
  });

  const a = feature('a');
  const b = feature('b');
  const c = feature('c');

  it.each<[string, Record<number, Answer>, Array<number | undefined>, string[], { matched: number; read: number }]>([
    [
      'no rows, returned 3: one request, nothing read of 3',
      { 0: { features: [], numberReturned: 3 } },
      [undefined],
      [],
      { matched: 3, read: 0 }
    ],
    [
      'one row, returned 3, then an empty page',
      { 0: { features: [a], numberReturned: 3 }, 1: { features: [], numberReturned: 0 } },
      [undefined, 1],
      ['a'],
      { matched: 3, read: 1 }
    ],
    [
      'a short page 2 adds its missing rows to the whole read',
      {
        0: { features: [a, b], numberReturned: 2, links: NEXT },
        2: { features: [c], numberReturned: 3 },
        3: { features: [] }
      },
      [undefined, 2, 3],
      ['a', 'b', 'c'],
      { matched: 5, read: 3 }
    ],
    [
      'a repeated row on a short page: the total counts distinct features',
      {
        0: { features: [a], numberReturned: 1, links: NEXT },
        1: { features: [a, b], numberReturned: 3 },
        3: { features: [] }
      },
      [undefined, 1, 3],
      ['a', 'b'],
      { matched: 3, read: 2 }
    ],
    [
      'a smaller numberMatched does not hide the missing rows',
      { 0: { features: [a], numberReturned: 3, numberMatched: 1 }, 1: { features: [] } },
      [undefined, 1],
      ['a'],
      { matched: 3, read: 1 }
    ],
    [
      'a larger numberMatched is never lowered',
      { 0: { features: [a], numberReturned: 3, numberMatched: 10 }, 1: { features: [] } },
      [undefined, 1],
      ['a'],
      { matched: 10, read: 1 }
    ]
  ])('incomplete: %s', async (_label, pages, offsets, expectedIds, marker) => {
    servePages(pages);
    const result = await new GeoMetService().getAlerts(LAT, LON);

    expect(mockGet.mock.calls.map((_, i) => paramsOf(i).offset)).toEqual(offsets);
    expect(ids(result)).toEqual(expectedIds);
    expect(result.incomplete).toStrictEqual(marker);
  });

  it('the missing rows arrive on page 2: all three, complete', async () => {
    servePages({
      0: { features: [a], numberReturned: 3, numberMatched: 3 },
      1: { features: [b, c], numberReturned: 2, numberMatched: 3 }
    });
    const result = await new GeoMetService().getAlerts(LAT, LON);

    expect(mockGet).toHaveBeenCalledTimes(2);
    expect(paramsOf(1)).toStrictEqual({ bbox: BBOX, f: 'json', offset: 1 });
    expect(ids(result)).toEqual(['a', 'b', 'c']);
    expect(Object.hasOwn(result, 'incomplete')).toBe(false);
  });

  // `b` is missing from a page that says more follow, and the rows read later reach the known total.
  it.each<[string, Record<string, unknown>]>([
    ['no numberMatched', {}],
    ['a numberMatched below the rows read', { numberMatched: 3 }]
  ])('a lost row is never covered by later rows (%s)', async (_label, count) => {
    servePages({
      0: { features: [a, c], numberReturned: 3, links: NEXT, ...count },
      2: { features: [c, feature('d'), feature('e')], numberReturned: 3, ...count }
    });
    const result = await new GeoMetService().getAlerts(LAT, LON);

    expect(mockGet).toHaveBeenCalledTimes(2);
    expect(ids(result)).toEqual(['a', 'c', 'd', 'e']);
    expect(result.incomplete).toStrictEqual({ read: 4 });
  });

  // After a short page only a count equal to the rows read proves the read whole. First call and cache hit.
  const d = feature('d');
  it.each<[string, Record<number, Record<string, unknown>>, string[], boolean]>([
    ['a short page with no next link, then a repeated row',
      { 0: { features: [a, c], numberReturned: 3 }, 2: { features: [c, d], numberReturned: 2 } }, ['a', 'c', 'd'], false],
    ['the next link only on the page after it',
      { 0: { features: [a, c], numberReturned: 3 }, 2: { features: [c], numberReturned: 1, links: NEXT }, 3: { features: [d] } },
      ['a', 'c', 'd'], false],
    ['rows that reach the total with no numberMatched anywhere',
      { 0: { features: [a], numberReturned: 3 }, 1: { features: [b, c], numberReturned: 2 } }, ['a', 'b', 'c'], false],
    ['a later short page does not clear an earlier one',
      { 0: { features: [a], numberReturned: 2, links: NEXT }, 1: { features: [b], numberReturned: 2 }, 2: { features: [c] } },
      ['a', 'b', 'c'], false],
    ['a first count on page 2 that ties the inferred total',
      { 0: { features: [a], numberReturned: 2, links: NEXT }, 1: { features: [b], numberMatched: 2 } }, ['a', 'b'], true],
    ['a smaller count first, then one that ties the total',
      { 0: { features: [a], numberReturned: 2, numberMatched: 1, links: NEXT }, 1: { features: [b], numberMatched: 2 } }, ['a', 'b'], true],
    ['a count on page 1 only',
      { 0: { features: [a], numberReturned: 2, numberMatched: 2, links: NEXT }, 1: { features: [b] } }, ['a', 'b'], true],
    ['a smaller count last',
      { 0: { features: [a], numberReturned: 2, numberMatched: 2, links: NEXT }, 1: { features: [b], numberMatched: 1 } }, ['a', 'b'], true]
  ])('after a short page: %s', async (_label, pages, expectedIds, whole) => {
    servePages(pages);
    const service = new GeoMetService();
    for (const list of [await service.getAlerts(LAT, LON), await service.getAlerts(LAT, LON)]) {
      expect(ids(list)).toEqual(expectedIds);
      expect(list.incomplete).toStrictEqual(whole ? undefined : { read: expectedIds.length });
    }
    expect(mockGet).toHaveBeenCalledTimes(Object.keys(pages).length);
  });

  it('a short page with more to follow is complete when numberMatched equals the rows read', async () => {
    servePages({
      0: { features: [a], numberReturned: 2, numberMatched: 3, links: NEXT },
      1: { features: [b, c], numberReturned: 2, numberMatched: 3 }
    });
    const result = await new GeoMetService().getAlerts(LAT, LON);

    expect(ids(result)).toEqual(['a', 'b', 'c']);
    expect(Object.hasOwn(result, 'incomplete')).toBe(false);
  });

  it.each<[string, GeoMetAlertFeature[], Record<string, unknown>]>([
    ['equal to the rows', [a, b], { numberReturned: 2 }],
    ['below the rows', [a, b], { numberReturned: 1 }],
    ['0 beside two rows', [a, b], { numberReturned: 0 }],
    ['absent', [a, b], {}],
    ['text', [a], { numberReturned: '3' }],
    ['negative', [a], { numberReturned: -1 }],
    ['a fraction', [a], { numberReturned: 2.5 }],
    ['NaN', [a], { numberReturned: NaN }],
    ['Infinity', [a], { numberReturned: Infinity }],
    ['null', [a], { numberReturned: null }]
  ])('numberReturned %s: one request, complete', async (_label, rows, fields) => {
    servePages({ 0: { features: rows, ...fields } });
    const result = await new GeoMetService().getAlerts(LAT, LON);

    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(ids(result)).toEqual(ids(rows));
    expect(Object.hasOwn(result, 'incomplete')).toBe(false);
  });

  it('a short read is cached with its marker: the hit makes no request', async () => {
    servePages({ 0: { features: [], numberReturned: 3 } });
    const service = new GeoMetService();
    const first = await service.getAlerts(LAT, LON);
    const hit = await service.getAlerts(LAT, LON);

    expect(mockGet).toHaveBeenCalledTimes(1);
    for (const list of [first, hit]) {
      expect(list).toHaveLength(0);
      expect(list.incomplete).toStrictEqual({ matched: 3, read: 0 });
    }
  });

  it('an error key on page 2 rejects with the shape message, is not retried and caches nothing', async () => {
    servePages({
      0: { features: [a], numberReturned: 1, links: NEXT },
      1: { features: [b], numberReturned: 1, error: 'down' }
    });
    const service = new GeoMetService();

    await expect(service.getAlerts(LAT, LON)).rejects.toThrow(exactly(SHAPE_REFUSAL));
    expect(mockGet).toHaveBeenCalledTimes(2);

    servePages({ 0: { features: [c], numberReturned: 1 } });
    const later = await service.getAlerts(LAT, LON);
    expect(mockGet).toHaveBeenCalledTimes(3);
    expect(Object.hasOwn(paramsOf(2), 'offset')).toBe(false);
    expect(ids(later)).toEqual(['c']);
    expect(Object.hasOwn(later, 'incomplete')).toBe(false);
  });
});
