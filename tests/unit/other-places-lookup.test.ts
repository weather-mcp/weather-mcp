/**
 * The lookup of other places of one name: the one bounded request in `GeocodingService`
 * (`findOtherPlaces`), and the resolver that keeps its result and hands it to the location line.
 *
 * No provider is mocked away: Census and Nominatim answer through a stubbed `client.get`, and
 * Open-Meteo through a planted axios adapter inside the real `withRequestDeadline`, because a bare
 * stub in its place would take the 1.5 s limit out of the test (G249). Rests and tool budgets read
 * `performance.now`, so that clock is moved, not `Date` (G271).
 */

import { readFileSync } from 'node:fs';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  AxiosError,
  type AxiosAdapter,
  type AxiosInstance,
  type AxiosResponse,
  type InternalAxiosRequestConfig
} from 'axios';
import { GeocodingService, type GeocodingResult } from '../../src/services/geocoding.js';
import { NOAAService } from '../../src/services/noaa.js';
import { CIRCUIT_BREAKER } from '../../src/config/circuitBreaker.js';
import { withRequestDeadline } from '../../src/utils/httpDeadline.js';
import { logger, LogLevel } from '../../src/utils/logger.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';
import { CacheConfig } from '../../src/config/cache.js';
import { Cache } from '../../src/utils/cache.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import {
  clearCityGeocodeCache,
  formatLocationLine,
  otherPlacesFor,
  resolveLocationAsync,
  type LocationInput
} from '../../src/utils/locationResolver.js';

const LISTS = (
  JSON.parse(
    readFileSync(new URL('../fixtures/open-meteo-place-names.json', import.meta.url), 'utf8')
  ) as { lists: Record<string, unknown[]> }
).lists;

const RIVER = { latitude: 29.7443, longitude: -102.6747, country_code: 'US' };
const RIVER_PLACES = {
  places: [
    'Rio Grande, Rio Grande do Sul, Brazil',
    'Rio Grande, Tierra del Fuego, Argentina',
    'Río Grande, Zacatecas, Mexico'
  ],
  more: true
};
const NONE = { places: [], more: false };

/** What Nominatim gives for the river, as the provider reads it. */
const NOMINATIM_RIVER = [
  {
    name: 'Rio Grande',
    display_name: 'Rio Grande, United States',
    lat: '29.7443',
    lon: '-102.6747',
    type: 'river',
    importance: 0.6,
    address: { country: 'United States', country_code: 'us' }
  }
];

type Answer = (config: InternalAxiosRequestConfig) => Promise<AxiosResponse>;

const body =
  (data: unknown): Answer =>
  async (config) => ({ status: 200, statusText: 'OK', headers: {}, config, data });

const list = (name: string): Answer => body({ results: LISTS[name] });

function httpError(status: number, refusedByProxy = false): Answer {
  return async (config) => {
    const response = {
      status,
      statusText: refusedByProxy ? 'Proxy refused CONNECT' : '',
      headers: {},
      config,
      data: {},
      request: { protocol: 'https:', socket: { encrypted: !refusedByProxy } }
    } as AxiosResponse;
    throw new AxiosError(`Request failed with status code ${status}`, undefined, config, response.request, response);
  };
}

/** Never answers, but ends when the deadline seam cuts it. */
const hang: Answer = (config) =>
  new Promise((_resolve, reject) => {
    config.signal?.addEventListener?.('abort', () => reject(new Error('aborted')), { once: true });
  });

interface Planted {
  service: GeocodingService;
  /** Every request that reached the Open-Meteo adapter. */
  asked: InternalAxiosRequestConfig[];
  openMeteoGet: ReturnType<typeof vi.spyOn>;
  nominatimGet: ReturnType<typeof vi.spyOn>;
  /** Changes what Open-Meteo answers from now on. */
  answer: (next: Answer) => void;
}

type Provider = { client: AxiosInstance; spacer?: { reserve: () => Promise<void> } };

function planted(first: Answer, nominatim: unknown = NOMINATIM_RIVER): Planted {
  const service = new GeocodingService();
  const { census, nominatim: osm, openmeteo } = service as unknown as Record<
    'census' | 'nominatim' | 'openmeteo',
    Provider
  >;
  for (const provider of [census, osm]) {
    vi.spyOn(provider.spacer as { reserve: () => Promise<void> }, 'reserve').mockResolvedValue();
  }
  vi.spyOn(census.client, 'get').mockResolvedValue({ data: { result: { addressMatches: [] } } });
  const nominatimGet = vi.spyOn(osm.client, 'get').mockResolvedValue({ data: nominatim });

  let current = first;
  const asked: InternalAxiosRequestConfig[] = [];
  const adapter: AxiosAdapter = (config) => {
    asked.push(config);
    return current(config);
  };
  openmeteo.client.defaults.adapter = withRequestDeadline(adapter);
  return {
    service,
    asked,
    openMeteoGet: vi.spyOn(openmeteo.client, 'get'),
    nominatimGet,
    answer: (next) => {
      current = next;
    }
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('GeocodingService.findOtherPlaces', () => {
  it('1. Nominatim gave the place: one Open-Meteo request for 20 results in 1.5 s', async () => {
    const { service, asked } = planted(list('Río Grande'));
    const [place] = await service.geocode('Río Grande', 1);
    expect(place.source).toBe('nominatim');
    expect(asked).toHaveLength(0);

    expect(await service.findOtherPlaces('Río Grande', place)).toEqual(RIVER_PLACES);
    expect(asked).toHaveLength(1);
    expect(asked[0].params).toEqual({ name: 'Río Grande', count: 20, language: 'en', format: 'json' });
    expect(asked[0].timeout).toBe(1500);
  });

  it('2. Open-Meteo gave the place: its own list is used, with no second request', async () => {
    const { service, asked } = planted(list('London'), []);
    const [place] = await service.geocode('London', 1);
    expect(place.source).toBe('openmeteo');
    expect(asked).toHaveLength(1);

    expect(await service.findOtherPlaces('London', place)).toEqual({
      places: ['London, Ontario, Canada'],
      more: false
    });
    expect(asked).toHaveLength(1);
  });

  it('3. geocode() itself asks as before: no timeout of its own, the same objects', async () => {
    const { service, asked, openMeteoGet } = planted(list('London'), []);
    const provider = (service as unknown as { openmeteo: { geocode: () => Promise<GeocodingResult[]> } }).openmeteo;
    const providerGeocode = vi.spyOn(provider, 'geocode');
    const results = await service.geocode('London', 3);

    expect(Object.keys(openMeteoGet.mock.calls[0][1] as object)).toEqual(['params']);
    expect(asked[0].timeout).toBe(10_000);
    const whole = await (providerGeocode.mock.results[0].value as Promise<GeocodingResult[]>);
    expect(results).toHaveLength(3);
    results.forEach((result, i) => expect(result).toBe(whole[i]));

    await service.findOtherPlaces('London', RIVER);
    expect((openMeteoGet.mock.calls[1][1] as { timeout?: number }).timeout).toBe(1500);
  });

  it.each(['Paris, France', 'Paris，France', 'Route 66', 'SW１A', 'x'.repeat(101)])('4. %j is no bare name: no request', async (query) => {
    const { service, asked } = planted(list('Río Grande'));
    expect(await service.findOtherPlaces(query, RIVER)).toEqual(NONE);
    expect(asked).toHaveLength(0);
  });

  describe('5. a host that fails', () => {
    it('hangs: "not known" after 1.5 s', async () => {
      const { service } = planted(hang);
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
      let done: unknown = 'waiting';
      const lookup = service.findOtherPlaces('London', RIVER).then((value) => {
        done = value;
      });
      await vi.advanceTimersByTimeAsync(1_499);
      expect(done).toBe('waiting');
      await vi.advanceTimersByTimeAsync(1);
      await lookup;
      expect(done).toBeUndefined();
    });

    it.each([
      ['429', httpError(429)],
      ['500', httpError(500)],
      ['a body of []', body([])],
      ['a text', body('<html>')],
      ['results that are no list', body({ results: 'x' })],
      ['a result that is null', body({ results: [null] })]
    ])('answers %s: "not known"', async (_what, answer) => {
      const { service } = planted(answer);
      expect(await service.findOtherPlaces('London', RIVER)).toBeUndefined();
    });

    it.each([
      ['no results', body({})],
      ['404', httpError(404)]
    ])('answers with %s: none', async (_what, answer) => {
      const { service } = planted(answer);
      expect(await service.findOtherPlaces('London', RIVER)).toEqual(NONE);
    });
  });

  describe('the breaker', () => {
    let clock: number;

    beforeEach(() => {
      clock = 1_000;
      vi.spyOn(performance, 'now').mockImplementation(() => clock);
    });

    const ask = async (service: GeocodingService, times: number): Promise<void> => {
      for (let i = 0; i < times; i++) {
        expect(await service.findOtherPlaces('London', RIVER)).toBeUndefined();
      }
    };

    it('6. three failures rest the lookup for 60 s; then one answer ends the rest', async () => {
      const { service, asked, answer } = planted(httpError(500));
      await ask(service, 4);
      expect(asked).toHaveLength(3);

      clock += 59_999;
      await ask(service, 1);
      expect(asked).toHaveLength(3);

      clock += 1;
      answer(list('London'));
      expect(await service.findOtherPlaces('London', RIVER)).toMatchObject({ more: false });
      expect(asked).toHaveLength(4);
      await service.findOtherPlaces('London', RIVER);
      expect(asked).toHaveLength(5);
    });

    it('7. an unexpected throw in the probe does not rest the lookup for good', async () => {
      const { service, asked, answer } = planted(httpError(500));
      await ask(service, 3);
      clock += 60_000;
      const provider = (service as unknown as { openmeteo: { geocode: () => Promise<unknown> } }).openmeteo;
      vi.spyOn(provider, 'geocode').mockRejectedValueOnce(new TypeError('a defect of ours'));
      await ask(service, 1);
      expect(asked).toHaveLength(3);

      answer(list('London'));
      expect(await service.findOtherPlaces('London', RIVER)).toBeDefined();
      expect(asked).toHaveLength(4);
    });

    it('8. while it rests, geocode() still asks Open-Meteo', async () => {
      const { service, asked, answer } = planted(httpError(500), []);
      await ask(service, 4);
      expect(asked).toHaveLength(3);

      answer(list('London'));
      expect((await service.geocode('London', 1))[0].source).toBe('openmeteo');
      expect(asked).toHaveLength(4);
    });

    it('9. with less than 26.5 s of tool budget left nothing is asked, and nothing is counted', async () => {
      const { service, asked, answer } = planted(httpError(500));
      const withLeft = (ms: number): Promise<unknown> =>
        runWithToolBudget(ms, () => service.findOtherPlaces('London', RIVER));

      for (const left of [1_400, 1_500, 26_499]) expect(await withLeft(left)).toBeUndefined();
      expect(asked).toHaveLength(0);

      answer(list('London'));
      expect(await withLeft(26_500)).toEqual({ places: expect.any(Array) as string[], more: false });
      expect(asked).toHaveLength(1);
    });

    it('9. a list that is known already is used at any remainder', async () => {
      const { service } = planted(list('London'), []);
      const [place] = await service.geocode('London', 1);
      expect(await runWithToolBudget(1, () => service.findOtherPlaces('London', place))).toMatchObject({
        places: ['London, Ontario, Canada']
      });
    });

    it('9. after a late place lookup the warning request of NWS still starts', async () => {
      const { service, asked, answer, nominatimGet } = planted(hang);
      nominatimGet.mockImplementation(async () => {
        clock += 53_400; // 1.6 s left
        return { data: NOMINATIM_RIVER };
      });
      answer(async () => {
        clock += 1_600;
        throw new AxiosError('timeout of 1500ms exceeded', 'ECONNABORTED');
      });
      const noaa = new NOAAService({ maxRetries: 0 });
      const nws = vi.fn<AxiosAdapter>(async (config) => body({ features: [] })(config));
      (noaa as unknown as { client: AxiosInstance }).client.defaults.adapter = withRequestDeadline(nws);

      await runWithToolBudget(55_000, async () => {
        const [place] = await service.geocode('Río Grande', 1);
        await service.findOtherPlaces('Río Grande', place);
        await noaa.getAlerts(place.latitude, place.longitude);
      });
      expect(asked).toHaveLength(0);
      expect(nws).toHaveBeenCalledTimes(1);
    });

    it('9b. a refusal by the proxy is no failure of the host; a 429 of the host is', async () => {
      const proxy = planted(httpError(429, true));
      await ask(proxy.service, 4);
      expect(proxy.asked).toHaveLength(4);

      const host = planted(httpError(429));
      await ask(host.service, 4);
      expect(host.asked).toHaveLength(3);
    });

    it('9b. a 407 of the proxy is "not known", never "none"', async () => {
      const { service } = planted(httpError(407, true));
      expect(await service.findOtherPlaces('London', RIVER)).toBeUndefined();
    });

    it('with the switch off nothing rests', async () => {
      const saved = CIRCUIT_BREAKER.enabled;
      CIRCUIT_BREAKER.enabled = false;
      try {
        const { service, asked } = planted(httpError(500));
        await ask(service, 5);
        expect(asked).toHaveLength(5);
      } finally {
        CIRCUIT_BREAKER.enabled = saved;
      }
    });

    it('10. no log line has the name, at debug level and with a warning of the breaker', async () => {
      const level = logger.getLevel();
      vi.stubEnv('LOG_PII', 'false');
      const lines: string[] = [];
      vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
        lines.push(args.map(String).join(' '));
      });
      logger.setLevel(LogLevel.DEBUG);
      try {
        const { service, answer } = planted(httpError(500));
        for (let i = 0; i < 4; i++) await service.findOtherPlaces('Zanzibarville', RIVER);
        clock += 60_000;
        answer(list('London'));
        await service.findOtherPlaces('Zanzibarville', RIVER);
      } finally {
        logger.setLevel(level);
      }
      const log = lines.join('\n');
      expect(log).toContain('Open-Meteo geocode');
      const resting = lines.filter((line) => line.includes('Optional source resting after repeated failures'));
      expect(resting).toHaveLength(1);
      expect(resting[0]).toContain('OpenMeteoGeocoding');
      expect(resting[0]).toContain('60000');
      expect(lines.filter((line) => line.includes('Optional source answering again'))).toHaveLength(1);
      expect(log).not.toMatch(/zanzibarville/i);
    });
  });
});

describe('resolveLocationAsync', () => {
  const HOME = {
    name: 'Home, Ohio',
    latitude: 40.1,
    longitude: -82.9,
    country_code: 'US',
    saved_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z'
  };
  const store = {
    get: (alias: string) => (alias === 'home' ? HOME : undefined),
    getAll: () => ({ home: HOME })
  } as unknown as LocationStore;
  const resolve = (
    service: GeocodingService,
    input: LocationInput = { city_name: 'Río Grande' }
  ): ReturnType<typeof resolveLocationAsync> => resolveLocationAsync(input, store, service);

  const RIVER_ANSWER = {
    latitude: 29.7443,
    longitude: -102.6747,
    source: 'geocoded',
    location_name: 'Rio Grande, United States',
    country_code: 'US'
  };
  const SENTENCE =
    '*This answer is only for the place above. The same name is also: Rio Grande, Rio Grande do Sul, Brazil; Rio Grande, Tierra del Fuego, Argentina; Río Grande, Zacatecas, Mexico; and others. If you mean one of them, add the country to the name.*\n\n';

  /** A stand-in whose place and other places a test sets. */
  function standIn(place: Record<string, unknown>, findOtherPlaces?: () => Promise<unknown>): GeocodingService {
    return {
      geocode: vi.fn(async () => [place]),
      ...(findOtherPlaces === undefined ? {} : { findOtherPlaces })
    } as unknown as GeocodingService;
  }

  beforeEach(() => {
    clearCityGeocodeCache();
  });

  it.each([
    ['a 500', httpError(500)],
    ['a 407 of the proxy', httpError(407, true)]
  ])('1. after %s the next call asks again and has the line; the place is asked once', async (_what, failure) => {
    const { service, asked, answer, nominatimGet } = planted(failure);
    expect(await resolve(service)).toStrictEqual(RIVER_ANSWER);

    answer(list('Río Grande'));
    expect(await resolve(service)).toStrictEqual({ ...RIVER_ANSWER, otherPlaces: RIVER_PLACES });
    expect(asked).toHaveLength(2);
    expect(nominatimGet).toHaveBeenCalledTimes(1);
  });

  it('2. "none" is kept: the second call sends nothing', async () => {
    const { service, asked } = planted(body({}));
    expect(await resolve(service)).toStrictEqual(RIVER_ANSWER);
    expect(await resolve(service)).toStrictEqual(RIVER_ANSWER);
    expect(asked).toHaveLength(1);
  });

  it.each([
    ['places', list('Río Grande'), 1],
    ['"none"', body({}), 1],
    ['a failure', httpError(500), 0]
  ])('2. %s: kept without an end, or not at all', async (_what, answer, writes) => {
    const set = vi.spyOn(Cache.prototype, 'set');
    await resolve(planted(answer).service);
    const kept = set.mock.calls.filter(([key]) => key.startsWith('other-places:'));
    expect(kept.map(([, , ttl]) => ttl)).toEqual(Array<number>(writes).fill(Infinity));
    // The place itself is always written, so the spy does see the resolver.
    expect(set.mock.calls.filter(([key]) => key.startsWith('city-geocode:'))).toHaveLength(1);
  });

  it('3. a second call has the same line and sends nothing, in any casing', async () => {
    const { service, asked } = planted(list('Río Grande'));
    const first = await resolve(service);
    expect(first.otherPlaces).toEqual(RIVER_PLACES);
    expect(await resolve(service, { city_name: ' río GRANDE ' })).toStrictEqual(first);
    expect(asked).toHaveLength(1);
  });

  it('3. a place that Open-Meteo gave has its line from one request in all', async () => {
    const { service, asked } = planted(list('London'), []);
    const first = await resolve(service, { city_name: 'London' });
    expect(first.otherPlaces?.places).toEqual(['London, Ontario, Canada']);
    expect(await resolve(service, { city_name: 'London' })).toStrictEqual(first);
    expect(asked).toHaveLength(1);
  });

  it('4. the same name with another chosen place, or another country code, has its own selection', async () => {
    const { service, asked } = planted(list('Río Grande'));
    const namesFor = async (place: { latitude: number; longitude: number; country_code?: string }): Promise<string[]> =>
      (await otherPlacesFor('Río Grande', place, service))?.places ?? [];
    // The same code as the river: only the point tells the two apart.
    const argentina = { latitude: -53.78769, longitude: -67.70946, country_code: 'US' };

    expect((await namesFor(RIVER)).some((name) => name.includes('Argentina'))).toBe(true);
    expect((await namesFor(argentina)).some((name) => name.includes('Argentina'))).toBe(false);

    const withoutCode = { latitude: RIVER.latitude, longitude: RIVER.longitude };
    expect((await namesFor(withoutCode)).some((name) => name.includes('Brazil'))).toBe(true);
    expect((await namesFor({ ...withoutCode, country_code: 'br' })).some((name) => name.includes('Brazil'))).toBe(false);
    expect(asked).toHaveLength(4);
    await namesFor({ ...withoutCode, country_code: 'BR' });
    expect(asked).toHaveLength(4);
  });

  it('5. with the cache off each call asks, and nothing is written', async () => {
    const switches = CacheConfig as { enabled: boolean };
    const { service, asked } = planted(list('Río Grande'));
    try {
      switches.enabled = false;
      expect((await resolve(service)).otherPlaces).toEqual(RIVER_PLACES);
      expect((await resolve(service)).otherPlaces).toEqual(RIVER_PLACES);
      expect(asked).toHaveLength(2);
    } finally {
      switches.enabled = true;
    }
    // An entry written above would answer this call.
    await resolve(service);
    expect(asked).toHaveLength(3);
  });

  it('6. coordinates and saved names ask nothing and read as before', async () => {
    const { service, asked } = planted(list('Río Grande'));
    const lookup = vi.spyOn(service, 'findOtherPlaces');

    const coordinates = await resolve(service, { latitude: 1, longitude: 2 });
    expect(coordinates).toStrictEqual({ latitude: 1, longitude: 2, source: 'coordinates' });
    expect(formatLocationLine(coordinates)).toBe('');
    const saved = await resolve(service, { location_name: 'home' });
    expect(Object.keys(saved)).not.toContain('otherPlaces');
    expect(formatLocationLine(saved)).toBe('**Location:** home (40.1000, -82.9000)\n\n');

    vi.stubEnv('WEATHER_DEFAULT_LOCATION', 'home');
    expect(formatLocationLine(await resolve(service, {}))).toBe(
      '**Location:** home (40.1000, -82.9000) — server default\n\n'
    );
    vi.stubEnv('WEATHER_DEFAULT_LOCATION', '1.5,2.5');
    expect(formatLocationLine(await resolve(service, {}))).toBe(
      '**Location:** 1.5000, 2.5000 — server default\n\n'
    );
    expect(lookup).not.toHaveBeenCalled();
    expect(asked).toHaveLength(0);
  });

  it('7. a free-text default has the line under its own header', async () => {
    const { service } = planted(list('Río Grande'));
    vi.stubEnv('WEATHER_DEFAULT_LOCATION', 'Río Grande');
    expect(formatLocationLine(await resolve(service, {}))).toBe(
      `**Location:** Rio Grande, United States (29.7443, -102.6747) — server default\n\n${SENTENCE}`
    );
  });

  it('8. a geocoder without the method, or with one that throws, gives the answer without the line', async () => {
    const place = { ...RIVER, display_name: 'Rio Grande, United States' };
    expect(await resolve(standIn(place))).toStrictEqual(RIVER_ANSWER);
    clearCityGeocodeCache();
    const throwing = standIn(place, () => Promise.reject(new Error('boom')));
    expect(await resolve(throwing)).toStrictEqual(RIVER_ANSWER);
    clearCityGeocodeCache();
    const sync = standIn(place, () => {
      throw new Error('boom');
    });
    expect(await resolve(sync)).toStrictEqual(RIVER_ANSWER);
  });

  it('9. a slow lookup does not lose the place', async () => {
    let release: (value: unknown) => void = () => undefined;
    const service = standIn({ ...RIVER, display_name: 'Rio Grande, United States' }, () =>
      new Promise((resolveLookup) => {
        release = resolveLookup;
      })
    );
    const first = resolve(service);
    await vi.waitFor(() => expect(service.geocode).toHaveBeenCalledTimes(1));
    await new Promise((done) => setImmediate(done));
    const releaseFirst = release;
    const second = resolve(service);
    await new Promise((done) => setImmediate(done));
    expect(service.geocode).toHaveBeenCalledTimes(1);
    releaseFirst(undefined);
    release(undefined);
    expect(await first).toStrictEqual(await second);
  });
});
