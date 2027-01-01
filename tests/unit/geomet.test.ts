import { describe, it, expect, beforeEach, vi } from 'vitest';

// Mock the axios instance used by GeoMetService so no real network calls are
// made. Routes a rejection through the service's own registered error
// interceptor before it reaches makeRequest's retry/catch logic, exactly as
// real axios does internally (mirrors tests/unit/metar-service.test.ts).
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

import { afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { GeoMetService, filterActiveGeoMetAlerts } from '../../src/services/geomet.js';
import type { GeoMetAlertFeature, GeoMetFeatureCollection } from '../../src/types/geomet.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';
import { wasLogged } from '../../src/utils/loggedFailure.js';

/** A small polygon stub — coordinate detail is never consumed by the service. */
const STUB_GEOMETRY = {
  type: 'Polygon',
  coordinates: [[[-79.5, 43.5], [-79.4, 43.5], [-79.4, 43.6], [-79.5, 43.6], [-79.5, 43.5]]]
};

/** A trimmed, hand-edited feature modeled on a live GeoMet capture (2026-08-13). */
function buildFeature(overrides: Partial<GeoMetAlertFeature['properties']> = {}): GeoMetAlertFeature {
  return {
    type: 'Feature',
    id: '1622087161879808596202608130501_fea1-1813',
    geometry: STUB_GEOMETRY,
    properties: {
      alert_code: 'WA',
      alert_type: 'warning',
      alert_name_en: 'heat warning',
      alert_short_name_en: 'Heat',
      alert_text_en: 'A heat warning is in effect. Short trimmed body for tests.',
      feature_name_en: 'City of Toronto',
      province: 'ON',
      status_en: 'active',
      risk_colour_en: 'Orange',
      confidence_en: 'High',
      impact_en: null,
      publication_datetime: '2026-08-13T09:00:00.000Z',
      validity_datetime: '2026-08-13T09:00:00.000Z',
      event_end_datetime: '2026-08-14T03:00:00.000Z',
      expiration_datetime: '2099-01-01T00:00:00.000Z', // far future, never expires in tests
      feature_id: 'fea1-1813',
      ...overrides
    }
  };
}

function jsonResponse(data: GeoMetFeatureCollection) {
  return Promise.resolve({ data, status: 200 });
}

function collection(features: GeoMetAlertFeature[], numberMatched?: number): GeoMetFeatureCollection {
  return {
    type: 'FeatureCollection',
    features,
    numberMatched: numberMatched ?? features.length
  };
}

describe('filterActiveGeoMetAlerts', () => {
  const NOW = new Date('2026-08-13T12:00:00.000Z');

  it('should keep an active, unexpired feature', () => {
    const feature = buildFeature();
    expect(filterActiveGeoMetAlerts([feature], NOW)).toHaveLength(1);
  });

  it('should filter out status_en: "ended" (case-insensitive)', () => {
    const ended = buildFeature({ status_en: 'ended' });
    const endedCaps = buildFeature({ status_en: 'Ended' });
    expect(filterActiveGeoMetAlerts([ended], NOW)).toHaveLength(0);
    expect(filterActiveGeoMetAlerts([endedCaps], NOW)).toHaveLength(0);
  });

  it('should filter out a feature past its expiration_datetime', () => {
    const expired = buildFeature({ expiration_datetime: '2026-08-13T00:00:00.000Z', event_end_datetime: '2026-08-13T01:00:00.000Z' });
    expect(filterActiveGeoMetAlerts([expired], NOW)).toHaveLength(0);
  });

  it('should keep a feature missing status_en/expiration_datetime entirely', () => {
    const feature = buildFeature({ status_en: undefined, expiration_datetime: undefined });
    expect(filterActiveGeoMetAlerts([feature], NOW)).toHaveLength(1);
  });
});

describe('GeoMetService', () => {
  beforeEach(() => {
    mockGet.mockReset();
    mockUse.mockClear();
  });

  describe('getAlerts', () => {
    it('should map a normal active feature through with its properties', async () => {
      const feature = buildFeature();
      mockGet.mockImplementation(() => jsonResponse(collection([feature])));

      const service = new GeoMetService();
      const alerts = await service.getAlerts(43.6532, -79.3832);

      expect(alerts).toHaveLength(1);
      expect(alerts[0].properties.alert_type).toBe('warning');
      expect(alerts[0].properties.alert_name_en).toBe('heat warning');
      expect(alerts[0].properties.feature_name_en).toBe('City of Toronto');
      expect(alerts[0].properties.province).toBe('ON');
      expect(alerts[0].properties.alert_text_en).toContain('heat warning is in effect');
    });

    it('should send the bbox as ±0.25° around the point with f=json', async () => {
      mockGet.mockImplementation(() => jsonResponse(collection([])));
      const service = new GeoMetService();
      await service.getAlerts(43.6532, -79.3832);

      expect(mockGet).toHaveBeenCalledWith(
        '/collections/weather-alerts/items',
        expect.objectContaining({
          params: {
            bbox: '-79.6332,43.4032,-79.1332,43.9032',
            f: 'json'
          }
        })
      );
    });

    it('should filter out a status_en: "ended" feature (and "Ended")', async () => {
      const ended = buildFeature({ status_en: 'ended', feature_id: 'ended-1' });
      const endedCaps = buildFeature({ status_en: 'Ended', feature_id: 'ended-2' });
      const active = buildFeature({ feature_id: 'active-1' });
      mockGet.mockImplementation(() => jsonResponse(collection([ended, endedCaps, active])));

      const service = new GeoMetService();
      const alerts = await service.getAlerts(43.6532, -79.3832);

      expect(alerts).toHaveLength(1);
      expect(alerts[0].properties.feature_id).toBe('active-1');
    });

    it('should filter out a feature past its expiration_datetime', async () => {
      const expired = buildFeature({
        expiration_datetime: '2000-01-01T00:00:00.000Z',
        feature_id: 'expired-1'
      });
      const active = buildFeature({ feature_id: 'active-1' });
      mockGet.mockImplementation(() => jsonResponse(collection([expired, active])));

      const service = new GeoMetService();
      const alerts = await service.getAlerts(43.6532, -79.3832);

      expect(alerts).toHaveLength(1);
      expect(alerts[0].properties.feature_id).toBe('active-1');
    });

    it('should return [] for a numberMatched: 0 body (happy empty path)', async () => {
      mockGet.mockImplementation(() => jsonResponse(collection([], 0)));

      const service = new GeoMetService();
      const alerts = await service.getAlerts(0, 0);

      expect(alerts).toEqual([]);
    });

    it('should map a feature with missing optional fields without crashing', async () => {
      const sparse: GeoMetAlertFeature = {
        type: 'Feature',
        properties: {}
      };
      mockGet.mockImplementation(() => jsonResponse(collection([sparse])));

      const service = new GeoMetService();
      const alerts = await service.getAlerts(43.6532, -79.3832);

      expect(alerts).toHaveLength(1);
      expect(alerts[0].properties.alert_type).toBeUndefined();
      expect(alerts[0].properties.status_en).toBeUndefined();
    });

    it('should serve a second call with the same rounded coordinates from cache (one HTTP request)', async () => {
      const feature = buildFeature();
      mockGet.mockImplementation(() => jsonResponse(collection([feature])));

      const service = new GeoMetService();
      await service.getAlerts(43.6532, -79.3832);
      const callsAfterFirst = mockGet.mock.calls.length;
      const second = await service.getAlerts(43.6532, -79.3832);

      expect(mockGet.mock.calls.length).toBe(callsAfterFirst);
      expect(second).toHaveLength(1);
    });

    it('should not serve a cached feature past its expiry even without a fresh fetch', async () => {
      // Fetch a feature whose expiration_datetime is already in the past
      // relative to "now" at read time, but was still in the raw cached
      // payload (the cache stores the raw list; filtering is applied on
      // every read, not baked in at fetch time).
      const almostExpired = buildFeature({
        expiration_datetime: new Date(Date.now() + 50).toISOString() // expires in 50ms
      });
      mockGet.mockImplementation(() => jsonResponse(collection([almostExpired])));

      const service = new GeoMetService();
      const first = await service.getAlerts(43.6532, -79.3832);
      expect(first).toHaveLength(1);

      await new Promise(resolve => setTimeout(resolve, 100));

      const second = await service.getAlerts(43.6532, -79.3832);
      expect(second).toHaveLength(0);
      // Still only one HTTP request — served from cache, filtered at read time.
      expect(mockGet).toHaveBeenCalledTimes(1);
    });
  });

  describe('error handling', () => {
    function getErrorInterceptor() {
      new GeoMetService();
      const lastCall = mockUse.mock.calls[mockUse.mock.calls.length - 1];
      return lastCall[1] as (error: unknown) => Promise<never>;
    }

    it('should surface a 429 with a retryable "rate limit" message', async () => {
      const onRejected = getErrorInterceptor();
      await expect(
        onRejected({ response: { status: 429, data: {} } })
      ).rejects.toThrow(/rate limit/);
    });

    it('should surface a 5xx with a retryable "server error" message', async () => {
      const onRejected = getErrorInterceptor();
      await expect(
        onRejected({ response: { status: 503, data: {} } })
      ).rejects.toThrow(/server error/);
    });

    it('should map a timeout to a "timed out" message', async () => {
      const onRejected = getErrorInterceptor();
      await expect(onRejected({ code: 'ETIMEDOUT' })).rejects.toThrow(/timed out/);
    });

    it('should map connection errors to a clear message', async () => {
      const onRejected = getErrorInterceptor();
      await expect(onRejected({ code: 'ENOTFOUND' })).rejects.toThrow(/Unable to connect/);
    });

    it('should fall back to a generic message for unrecognized errors', async () => {
      const onRejected = getErrorInterceptor();
      await expect(onRejected('not an object')).rejects.toThrow(/Unknown error/);
    });

    it('should retry a transient 503 and succeed on the second attempt', async () => {
      const feature = buildFeature();
      let call = 0;
      mockGet.mockImplementation(() => {
        call++;
        if (call === 1) {
          return Promise.reject({ response: { status: 503, data: {} } });
        }
        return jsonResponse(collection([feature]));
      });

      const service = new GeoMetService();
      const alerts = await service.getAlerts(43.6532, -79.3832);

      expect(alerts).toHaveLength(1);
      expect(mockGet).toHaveBeenCalledTimes(2);
    }, 10000);
  });

  describe('retry by class', () => {
    // Fake timers go on AFTER construction (the Cache owns a setInterval) and
    // are driven by advanceTimersByTimeAsync alone (G133).
    const BACKOFF_BUDGET_MS = 30_000;
    const LAT = 43.6532;
    const LON = -79.3832;

    afterEach(() => {
      vi.useRealTimers();
    });

    /** Drive a call to its rejection value (or a sentinel Error on resolution) with fake timers running the backoff. */
    async function settleRejection(start: () => Promise<unknown>): Promise<unknown> {
      vi.useFakeTimers();
      const pending = start().then(
        () => new Error('expected a rejection, got a resolution'),
        (e: unknown) => e
      );
      await vi.advanceTimersByTimeAsync(BACKOFF_BUDGET_MS);
      return pending;
    }

    /** Sustained failure: every call rejects with the same axios-shaped object. */
    async function failWith(rejection: unknown, config?: { maxRetries?: number }): Promise<Error> {
      mockGet.mockImplementation(() => Promise.reject(rejection));
      const service = new GeoMetService(config);
      const err = await settleRejection(() => service.getAlerts(LAT, LON));
      expect(err).toBeInstanceOf(Error);
      return err as Error;
    }

    // 1. A 503/429 once, then success: retried by status class.
    it.each([
      [503, 'Service Unavailable'],
      [429, 'Too Many Requests']
    ])('should retry a %i once and then resolve with the alert', async (status, message) => {
      let call = 0;
      mockGet.mockImplementation(() => {
        call++;
        if (call === 1) {
          return Promise.reject({ response: { status, data: { message } } });
        }
        return jsonResponse(collection([buildFeature()]));
      });

      const service = new GeoMetService();
      vi.useFakeTimers();
      const pending = service.getAlerts(LAT, LON);
      await vi.advanceTimersByTimeAsync(BACKOFF_BUDGET_MS);
      const alerts = await pending;

      expect(alerts).toHaveLength(1);
      expect(mockGet).toHaveBeenCalledTimes(2);
    });

    // 2. Upstream body text is never forwarded.
    it.each([429, 503, 404])(
      'should throw a fixed message for a %i and never forward upstream body text',
      async (status) => {
        const err = await failWith(
          { response: { status, data: { message: 'UPSTREAM-SENTINEL-TEXT' } } },
          { maxRetries: 0 }
        );

        const fixed: Record<number, string> = {
          429: 'GeoMet API returned status 429 (rate limit)',
          503: 'GeoMet API returned status 503 (server error)',
          404: 'GeoMet API returned status 404'
        };
        expect(err.message).toBe(fixed[status]);
        expect(err.message).not.toContain('UPSTREAM-SENTINEL-TEXT');
        expect(err).toMatchObject({ name: 'GeoMetRequestError' });
      }
    );

    // 3. Sustained 5xx exhausts the retry budget.
    it('should retry a sustained 503 maxRetries times and then throw the fixed message', async () => {
      const err = await failWith({ response: { status: 503, data: {} } });

      expect(err.message).toBe('GeoMet API returned status 503 (server error)');
      expect(mockGet).toHaveBeenCalledTimes(4);
    });

    // 4. A timeout is never retried.
    it.each(['ECONNABORTED', 'ETIMEDOUT'])(
      'should not retry a %s timeout',
      async (code) => {
        const err = await failWith({ code });

        expect(err.message).toBe('GeoMet request timed out');
        expect(mockGet).toHaveBeenCalledTimes(1);
      }
    );

    // 5. A bare client-side message is neither retried nor forwarded.
    it('should not retry an object that carries only a message, and must not forward it', async () => {
      const err = await failWith({ message: 'socket hang up at https://api.weather.gc.ca/secret?x=1' });

      expect(err.message).toBe('GeoMet request failed');
      expect(err.message).not.toContain('api.weather.gc.ca');
      expect(mockGet).toHaveBeenCalledTimes(1);
    });

    // 6. A non-retryable status is not retried.
    it('should not retry a 404', async () => {
      const err = await failWith({
        response: { status: 404, data: { code: 'NotFound', description: 'Collection not found' } }
      });

      expect(err.message).toBe('GeoMet API returned status 404');
      expect(mockGet).toHaveBeenCalledTimes(1);
    });

    // 8. A failed connection is retried.
    // Every Node/axios transport code for a connection that failed before any
    // answer — not just the two a local dead-port or bad-host probe produces.
    it.each(['ECONNREFUSED', 'ENOTFOUND', 'ECONNRESET', 'EAI_AGAIN', 'EPIPE', 'ENETUNREACH', 'EHOSTUNREACH'])(
      'should retry a sustained %s maxRetries times',
      async (code) => {
        const err = await failWith({ code });

        expect(err.message).toBe('Unable to connect to GeoMet API');
        expect(mockGet).toHaveBeenCalledTimes(4);
      }
    );

    it('should not retry an unrecognised transport code', async () => {
      const err = await failWith({ code: 'ERR_SOMETHING_NEW', message: 'boom' });

      expect(err.message).toBe('GeoMet request failed');
      expect(mockGet).toHaveBeenCalledTimes(1);
    });

    // 9. maxRetries: 0 means one attempt.
    it('should make a single attempt with maxRetries: 0 on a sustained 503', async () => {
      const err = await failWith({ response: { status: 503, data: {} } }, { maxRetries: 0 });

      expect(err.message).toBe('GeoMet API returned status 503 (server error)');
      expect(mockGet).toHaveBeenCalledTimes(1);
    });
  });

  describe('wrong-shaped 200 body', () => {
    const REFUSAL = 'GeoMet API returned an unexpected shape';
    const LAT = 43.6532;
    const LON = -79.3832;
    const respond = (data: unknown) => Promise.resolve({ data, status: 200 });

    it.each<[string, unknown]>([
      ['an HTML page', '<html><body>Maintenance</body></html>'],
      ['a gateway error object', { error: 'Bad gateway' }],
      ['an empty body (axios delivers "")', ''],
      ['JSON null', null],
      ['an empty object', {}],
      ['features that is not an array', { features: 'x' }],
      ['a bare array', []],
      ['a null feature', { features: [null] }],
      ['a feature without properties', { features: [{ type: 'Feature' }] }],
      ['an error key beside no features', { features: [], error: 'down' }],
      ['an error key beside a valid feature', { features: [{ type: 'Feature', id: 'a', properties: {} }], error: 'down' }],
      ['a null error key beside no features', { features: [], error: null }]
    ])('refuses %s, does not retry it and does not cache it', async (_label, body) => {
      mockGet.mockImplementation(() => respond(body));
      const service = new GeoMetService();

      await expect(service.getAlerts(LAT, LON)).rejects.toThrow(new RegExp(`^${REFUSAL}$`));
      expect(mockGet).toHaveBeenCalledTimes(1);

      // Nothing was cached: the next call goes back to the feed.
      mockGet.mockImplementation(() => jsonResponse(collection([], 0)));
      await expect(service.getAlerts(LAT, LON)).resolves.toEqual([]);
      expect(mockGet).toHaveBeenCalledTimes(2);
    });

    it('positive control: the honest empty collection resolves [] and is cached', async () => {
      mockGet.mockImplementation(() => jsonResponse(collection([], 0)));
      const service = new GeoMetService();

      await expect(service.getAlerts(LAT, LON)).resolves.toEqual([]);
      await expect(service.getAlerts(LAT, LON)).resolves.toEqual([]);
      expect(mockGet).toHaveBeenCalledTimes(1);
    });
  });
});

describe('getMarineZones', () => {
  // Fixtures are byte-for-byte live answers (2026-12-17, api.weather.gc.ca, `marineweather-realtime`,
  // `limit=100`, the service's own box). The zone name is at `properties.area.value.en`.
  const fixture = (name: string): Record<string, unknown> & { features: Record<string, unknown>[] } =>
    JSON.parse(readFileSync(new URL(`../fixtures/geomet-marine-${name}.json`, import.meta.url), 'utf8'));
  const respond = (data: unknown) => Promise.resolve({ data, status: 200 });
  const REFUSED = 'GeoMet API returned an unexpected shape';
  const INCOMPLETE = 'GeoMet marine response incomplete';
  const GEORGIA = { lat: 49.2, lon: -123.7 };
  const KM_PER_DEG = 111.195;

  /** A deep copy of the live Georgia feature to derive hand-built variants from (derived, not live). */
  const georgiaFeature = () => fixture('georgia').features[0]!;
  const withFeatures = (features: unknown[], extra: Record<string, unknown> = {}) => ({
    type: 'FeatureCollection',
    features,
    numberMatched: features.length,
    numberReturned: features.length,
    links: [{ rel: 'self', href: 'https://example.invalid/self' }],
    ...extra
  });

  function bboxOf(callIndex = 0): [number, number, number, number] {
    const params = (mockGet.mock.calls[callIndex]![1] as { params: { bbox: string } }).params;
    return params.bbox.split(',').map(Number) as [number, number, number, number];
  }

  const originalEnabled = CacheConfig.enabled;

  beforeEach(() => {
    mockGet.mockReset();
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = originalEnabled;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('returns the live Georgia zone with its two gale warnings, and pins the request', async () => {
    mockGet.mockImplementation(() => respond(fixture('georgia')));
    const zones = await new GeoMetService().getMarineZones(GEORGIA.lat, GEORGIA.lon);

    expect(zones).toHaveLength(1);
    const properties = zones[0]!.properties as {
      area: { value: { en: string } };
      warnings: { locations: { events: { name: { en: string }; status: { en: string } }[] }[] };
    };
    expect(properties.area.value.en).toBe('Strait of Georgia');
    expect(properties.warnings.locations.map(l => l.events[0]!.name.en)).toEqual(['Gale warning', 'Gale warning']);
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(mockGet.mock.calls[0]![0]).toBe('/collections/marineweather-realtime/items');
    expect(mockGet.mock.calls[0]![1]).toEqual({
      params: { bbox: '-123.8485,49.1029,-123.5515,49.2971', f: 'json', limit: 100 }
    });
  });

  it('reads the other live zones (two at Halifax in feed order, Lake Ontario, the Beaufort pair)', async () => {
    for (const [name, lat, lon, expected] of [
      ['halifax', 44.65, -63.57, ['Eastern Shore', 'Halifax Harbour and Approaches']],
      ['ontario', 43.6, -77.5, ['Lake Ontario']],
      ['beaufort', 70.5, -135.0, ['Mackenzie', 'Tuktoyaktuk']]
    ] as const) {
      mockGet.mockImplementation(() => respond(fixture(name)));
      const zones = await new GeoMetService().getMarineZones(lat, lon);
      expect(zones.map(z => (z.properties as { area: { value: { en: string } } }).area.value.en)).toEqual(expected);
    }
  });

  it('asks for a box holding a point 10 km due east and one 10 km due north (G269)', async () => {
    mockGet.mockImplementation(() => respond(withFeatures([])));
    await new GeoMetService().getMarineZones(GEORGIA.lat, GEORGIA.lon);
    const [minLon, minLat, maxLon, maxLat] = bboxOf();
    const east = GEORGIA.lon + 10 / (KM_PER_DEG * Math.cos((GEORGIA.lat * Math.PI) / 180));
    const north = GEORGIA.lat + 10 / KM_PER_DEG;
    expect(east).toBeGreaterThan(minLon);
    expect(east).toBeLessThan(maxLon);
    expect(north).toBeGreaterThan(minLat);
    expect(north).toBeLessThan(maxLat);
    // The widest point of the 10 km cap is off the centre latitude: the box holds it too.
    expect(GEORGIA.lon - 10 / (KM_PER_DEG * Math.cos((GEORGIA.lat * Math.PI) / 180))).toBeGreaterThan(minLon);
  });

  it('builds the box around the rounded point: a zone 10 km from another point of the cell is in it (R2)', async () => {
    mockGet.mockImplementation(() => respond(withFeatures([])));
    const service = new GeoMetService();
    // 49.196 and 49.204 share the 2 dp cell 49.20 (the cache key).
    await service.getMarineZones(49.196, GEORGIA.lon);
    const [, , , maxLat] = bboxOf();
    const tenKmNorthOfSecond = 49.204 + 9.99 / KM_PER_DEG;
    // A box built around the unrounded first point would end at 49.196 + 10.79 km = 49.2930, short of it.
    expect(tenKmNorthOfSecond).toBeGreaterThan(49.196 + 10.7863 / KM_PER_DEG);
    expect(tenKmNorthOfSecond).toBeLessThan(maxLat);
    // The second point reads the warm cache: one request serves the whole cell.
    await service.getMarineZones(49.204, GEORGIA.lon);
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it('caches the unfiltered list under the 2 dp key and serves the next call from it', async () => {
    mockGet.mockImplementation(() => respond(fixture('halifax')));
    const service = new GeoMetService();
    const first = await service.getMarineZones(44.65, -63.57);
    const second = await service.getMarineZones(44.651, -63.5701);
    expect(second).toEqual(first);
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it('does not read or write the cache when CACHE_ENABLED is off (G169)', async () => {
    (CacheConfig as { enabled: boolean }).enabled = false;
    mockGet.mockImplementation(() => respond(fixture('halifax')));
    const service = new GeoMetService();
    await service.getMarineZones(44.65, -63.57);
    await service.getMarineZones(44.65, -63.57);
    expect(mockGet).toHaveBeenCalledTimes(2);
    // The write guard, not only the read guard: nothing was stored while the switch was off.
    (CacheConfig as { enabled: boolean }).enabled = true;
    await service.getMarineZones(44.65, -63.57);
    expect(mockGet).toHaveBeenCalledTimes(3);
  });

  it('an honest empty collection is returned and cached', async () => {
    mockGet.mockImplementation(() => respond(withFeatures([])));
    const service = new GeoMetService();
    await expect(service.getMarineZones(45, -60)).resolves.toEqual([]);
    await expect(service.getMarineZones(45, -60)).resolves.toEqual([]);
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  describe('refusals are errors, logged once and marked, never cached, never retried', () => {
    const rowOf = (mutate: (f: Record<string, unknown>) => void) => {
      const feature = georgiaFeature();
      mutate(feature);
      return withFeatures([feature]);
    };
    const props = (f: Record<string, unknown>) => f.properties as Record<string, unknown>;
    const warnings = (f: Record<string, unknown>) => props(f).warnings as { locations: Record<string, unknown>[] };

    it.each<[string, unknown, string]>([
      ['an HTML page', '<html><body>Maintenance</body></html>', REFUSED],
      ['an empty body (axios delivers "")', '', REFUSED],
      ['JSON null', null, REFUSED],
      ['a gateway error object', { error: 'Bad gateway' }, REFUSED],
      ['features that is not an array', { features: {} }, REFUSED],
      ['a feature that is not an object', withFeatures(['x']), REFUSED],
      ['a feature without properties', withFeatures([{ type: 'Feature', id: 'a', geometry: null }]), REFUSED],
      ['a page with a next link', withFeatures([georgiaFeature()], { links: [{ rel: 'next', href: 'https://example.invalid/n' }] }), INCOMPLETE],
      ['a numberMatched above the rows', withFeatures([georgiaFeature()], { numberMatched: 2 }), INCOMPLETE],
      ['a repeated zone id', withFeatures([georgiaFeature(), georgiaFeature()]), INCOMPLETE],
      ['an error key beside an empty list (B2)', withFeatures([], { error: 'maintenance' }), REFUSED],
      ['a numberReturned above the rows (B2)', withFeatures([], { numberReturned: 1 }), INCOMPLETE],
      ['a Polygon whose coordinates are a string (B1)', rowOf(f => { (f.geometry as Record<string, unknown>).coordinates = 'unavailable'; }), REFUSED],
      ['a Polygon whose outer ring has two vertices (B1)', rowOf(f => { f.geometry = { type: 'Polygon', coordinates: [[[-123.7, 49.2], [-123.6, 49.3]]] }; }), REFUSED],
      ['a MultiPolygon with no readable polygon (B1)', rowOf(f => { f.geometry = { type: 'MultiPolygon', coordinates: 'x' }; }), REFUSED],
      ['null warning locations (R3)', rowOf(f => { warnings(f).locations = null as unknown as Record<string, unknown>[]; }), REFUSED],
      ['no warnings object on an outlined zone (R3)', rowOf(f => { delete props(f).warnings; }), REFUSED],
      ['a location that is not an object (R3)', rowOf(f => { warnings(f).locations = ['x'] as unknown as Record<string, unknown>[]; }), REFUSED],
      ['a location with malformed events (R3)', rowOf(f => { warnings(f).locations[0]!.events = 'IN EFFECT'; }), REFUSED],
      ['an event that is not an object (R3)', rowOf(f => { warnings(f).locations[0]!.events = [null]; }), REFUSED]
    ])('%s', async (_label, body, text) => {
      mockGet.mockImplementation(() => respond(body));
      const service = new GeoMetService();
      const failure = await service.getMarineZones(GEORGIA.lat, GEORGIA.lon).then(
        () => undefined,
        (e: unknown) => e
      );
      expect(failure).toBeInstanceOf(Error);
      expect((failure as Error).message).toBe(text);
      expect(wasLogged(failure)).toBe(true);
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(mockGet).toHaveBeenCalledTimes(1);

      // Not cached: the next call asks again, and an honest answer then reads.
      mockGet.mockImplementation(() => respond(withFeatures([])));
      await expect(service.getMarineZones(GEORGIA.lat, GEORGIA.lon)).resolves.toEqual([]);
      expect(mockGet).toHaveBeenCalledTimes(2);
    });

    it('controls: an empty warning list, an ended-only zone and a null-geometry zone with no warnings are accepted', async () => {
      const noOutline = georgiaFeature();
      noOutline.geometry = null;
      noOutline.id = 'm-null';
      delete props(noOutline).warnings;
      const endedOnly = georgiaFeature();
      endedOnly.id = 'm-ended';
      for (const location of warnings(endedOnly).locations) {
        for (const event of location.events as Record<string, unknown>[]) {
          event.status = { en: 'ENDED' };
        }
      }
      const outlinedEmpty = georgiaFeature();
      outlinedEmpty.id = 'm-empty';
      warnings(outlinedEmpty).locations = [];
      mockGet.mockImplementation(() =>
        respond(withFeatures([georgiaFeature(), noOutline, endedOnly, outlinedEmpty]))
      );
      const zones = await new GeoMetService().getMarineZones(GEORGIA.lat, GEORGIA.lon);
      expect(zones.map(zone => zone.id)).toEqual([georgiaFeature().id, 'm-null', 'm-ended', 'm-empty']);
    });

    it('HTTP 400 with the InvalidParameterValue body: fixed status text, one request, not cached', async () => {
      mockGet.mockImplementation(() =>
        Promise.reject({
          response: { status: 400, data: { code: 'InvalidParameterValue', description: 'bbox should be either 4 values' } }
        })
      );
      const service = new GeoMetService();
      const failure = await service.getMarineZones(GEORGIA.lat, GEORGIA.lon).then(
        () => undefined,
        (e: unknown) => e
      );
      expect((failure as Error).message).toBe('GeoMet API returned status 400');
      expect((failure as Error).message).not.toContain('bbox');
      expect(mockGet).toHaveBeenCalledTimes(1);
      mockGet.mockImplementation(() => respond(withFeatures([])));
      await expect(service.getMarineZones(GEORGIA.lat, GEORGIA.lon)).resolves.toEqual([]);
    });

    it('an oversize answer: fixed text, one request, not cached', async () => {
      mockGet.mockImplementation(() =>
        Promise.reject({ code: 'ERR_BAD_RESPONSE', message: 'maxContentLength size of 4194304 exceeded' })
      );
      const service = new GeoMetService();
      await expect(service.getMarineZones(GEORGIA.lat, GEORGIA.lon)).rejects.toThrow(/^GeoMet response too large$/);
      expect(mockGet).toHaveBeenCalledTimes(1);
      // Not cached: the same point on the same instance asks again and reads the valid body.
      mockGet.mockImplementation(() => respond(fixture('georgia')));
      const zones = await service.getMarineZones(GEORGIA.lat, GEORGIA.lon);
      expect(mockGet).toHaveBeenCalledTimes(2);
      expect(JSON.stringify(zones)).toContain('Gale warning');
      expect(zones).toHaveLength(1);
      expect(warnings(zones[0] as unknown as Record<string, unknown>).locations.flatMap(l => l.events as unknown[])).toHaveLength(2);
    });

    it('a box that would cross 180 degrees throws the fixed text before any request (I4)', async () => {
      const service = new GeoMetService();
      const failure = await service.getMarineZones(60, 179.99).then(
        () => undefined,
        (e: unknown) => e
      );
      expect((failure as Error).message).toBe('GeoMet marine request box crosses 180°');
      expect(wasLogged(failure)).toBe(true);
      expect(mockGet).not.toHaveBeenCalled();
    });
  });

  it('retries a transient 503 on the alert ladder and then reads', async () => {
    let call = 0;
    mockGet.mockImplementation(() => {
      call += 1;
      return call === 1 ? Promise.reject({ response: { status: 503, data: {} } }) : respond(fixture('ontario'));
    });
    const zones = await new GeoMetService().getMarineZones(43.6, -77.5);
    expect(zones).toHaveLength(1);
    expect(mockGet).toHaveBeenCalledTimes(2);
    expect(mockGet.mock.calls[1]).toEqual(mockGet.mock.calls[0]);
  }, 10000);

  it('logs no coordinate finer than 2 dp and no body text', async () => {
    mockGet.mockImplementation(() => respond(fixture('georgia')));
    await new GeoMetService().getMarineZones(49.123456, -123.654321);
    const logged = JSON.stringify([...vi.mocked(logger.info).mock.calls, ...vi.mocked(logger.warn).mock.calls]);
    expect(logged).not.toMatch(/49\.123456|123\.654321/);
    expect(logged).not.toContain('Strait of Georgia');
    expect(logged).toContain('Fetched GeoMet marine zones');
  });

  it('leaves the alert request alone: one service, two methods, two different paths', async () => {
    mockGet.mockImplementation(() => respond(withFeatures([])));
    const service = new GeoMetService();
    await service.getAlerts(49.2, -123.7);
    await service.getMarineZones(49.2, -123.7);
    expect(mockGet.mock.calls[0]![0]).toBe('/collections/weather-alerts/items');
    expect(mockGet.mock.calls[0]![1]).toEqual({ params: { bbox: '-123.95,48.95,-123.45,49.45', f: 'json' } });
    expect(mockGet.mock.calls[1]![0]).toBe('/collections/marineweather-realtime/items');
  });
});
