/**
 * An Open-Meteo body whose time axis the reader cannot cut is served once and
 * never stored, at each of the eight getters that store a forecast entry.
 * A stored body with such an axis would otherwise be reused for the whole TTL,
 * and its dates could not be cut at local midnight.
 * Only `Date` is faked and the cache is on; the clients are stubbed, so no row
 * takes a retry wait. Every call is made before local midnight in Regina.
 */
import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { CacheConfig } from '../../src/config/cache.js';
import { COMPARISON_MODELS } from '../../src/utils/modelComparison.js';
import { logger } from '../../src/utils/logger.js';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import { textOf } from '../helpers/toolResult.js';

type Block = Record<string, (string | number)[]>;
interface Body {
  timezone: string;
  current?: { time: string; [name: string]: string | number };
  current_units?: Record<string, string>;
  daily?: Block;
  hourly?: Block;
  daily_units?: Record<string, string>;
}
type Client = 'forecastClient' | 'ensembleClient' | 'marineClient' | 'airQualityClient';
type Get = Mock<() => Promise<{ data: Body }>>;
interface Internals {
  forecastClient: { get: Get };
  ensembleClient: { get: Get };
  marineClient: { get: Get };
  airQualityClient: { get: Get };
  cache: { cache: Map<string, { value: unknown }> };
}

const ZONE = 'America/Regina'; // UTC-6 all year
const D1 = '2025-01-10';
const D2 = '2025-01-11';
const D3 = '2025-01-12';
const NOON = '2025-01-10T18:00:00Z'; // 12:00 on D1
/** Distinctive decimals: neither may appear in any log argument. */
const LAT = 50.123456;
const LON = -104.654321;

function series(time: string[], names: string[]): Block {
  const out: Block = { time: [...time] };
  names.forEach((name, n) => {
    out[name] = time.map((_, i) => (n + 1) * 100 + i);
  });
  return out;
}

const hoursOf = (date: string): string[] =>
  Array.from({ length: 24 }, (_, h) => `${date}T${String(h).padStart(2, '0')}:00`);

const currentOnly = (): Body => ({
  timezone: ZONE,
  current: { time: `${D1}T12:00`, reading: 7 },
  current_units: { reading: 'm' },
});

/** The same body with every series of both blocks written back to front. */
function reversed(body: Body): Body {
  const flip = (b?: Block): Block | undefined =>
    b && (Object.fromEntries(Object.entries(b).map(([k, v]) => [k, [...v].reverse()])) as Block);
  const out: Body = { ...body };
  if (body.daily) out.daily = flip(body.daily);
  if (body.hourly) out.hourly = flip(body.hourly);
  return out;
}

const NO_TIME: Block = { temperature_2m: [1, 2, 3] };

interface Getter {
  name: string;
  client: Client;
  call: (s: OpenMeteoService, lat: number, lon: number, forecast: boolean) => Promise<unknown>;
  good: () => Body;
  /** A first answer that passes the getter's own checks and has an empty axis or a block with no `time`. */
  empty: () => Body;
}

const DATES = [D1, D2, D3];
const goodForecast = (): Body => ({
  timezone: ZONE,
  daily: series(DATES, ['temperature_2m_max', 'temperature_2m_min']),
});

const GETTERS: Getter[] = [
  {
    name: 'getForecast',
    client: 'forecastClient',
    call: (s, lat, lon) => s.getForecast(lat, lon, 3),
    good: goodForecast,
    empty: () => ({ ...goodForecast(), hourly: { ...NO_TIME } }),
  },
  {
    name: 'getThermalStressHours',
    client: 'forecastClient',
    call: (s, lat, lon) => s.getThermalStressHours(lat, lon, 3),
    good: () => ({ timezone: ZONE, hourly: series(DATES.flatMap(hoursOf), ['temperature_2m']) }),
    empty: () => ({ timezone: ZONE, hourly: { time: [], temperature_2m: [] } }),
  },
  {
    name: 'getSolarDaily',
    client: 'forecastClient',
    call: (s, lat, lon) => s.getSolarDaily(lat, lon, 3),
    good: () => ({
      timezone: ZONE,
      daily_units: { shortwave_radiation_sum: 'MJ/m²' },
      daily: series(DATES, ['shortwave_radiation_sum', 'sunshine_duration']),
    }),
    empty: () => ({
      timezone: ZONE,
      daily_units: { shortwave_radiation_sum: 'MJ/m²' },
      daily: { time: [], shortwave_radiation_sum: [], sunshine_duration: [] },
    }),
  },
  {
    name: 'getCurrentConditions',
    client: 'forecastClient',
    call: (s, lat, lon) => s.getCurrentConditions(lat, lon),
    good: () => ({ ...currentOnly(), daily: series(DATES, ['temperature_2m_max', 'temperature_2m_min']) }),
    empty: () => ({ ...currentOnly(), daily: { time: [], temperature_2m_max: [], temperature_2m_min: [] } }),
  },
  {
    name: 'getModelComparison',
    client: 'forecastClient',
    call: (s, lat, lon) => s.getModelComparison(lat, lon, 3),
    good: () => ({
      timezone: ZONE,
      daily: series(DATES, COMPARISON_MODELS.map(m => `temperature_2m_max_${m}`)),
    }),
    empty: () => ({
      timezone: ZONE,
      daily: series(DATES, COMPARISON_MODELS.map(m => `temperature_2m_max_${m}`)),
      hourly: { ...NO_TIME },
    }),
  },
  {
    name: 'getEnsembleSpread',
    client: 'ensembleClient',
    call: (s, lat, lon) => s.getEnsembleSpread(lat, lon, 3),
    good: () => ({
      timezone: ZONE,
      daily: series(DATES, ['temperature_2m_max', 'temperature_2m_max_member01', 'temperature_2m_max_member02']),
    }),
    empty: () => ({
      timezone: ZONE,
      daily: series(DATES, ['temperature_2m_max', 'temperature_2m_max_member01', 'temperature_2m_max_member02']),
      hourly: { ...NO_TIME },
    }),
  },
  {
    name: 'getAirQuality',
    client: 'airQualityClient',
    call: (s, lat, lon, forecast) => s.getAirQuality(lat, lon, forecast, 3),
    good: () => ({
      ...currentOnly(),
      hourly: series(DATES.flatMap(hoursOf), ['us_aqi', 'european_aqi', 'uv_index']),
    }),
    empty: () => ({ ...currentOnly(), hourly: { ...NO_TIME } }),
  },
  {
    name: 'getMarine',
    client: 'marineClient',
    call: (s, lat, lon, forecast) => s.getMarine(lat, lon, forecast, 3),
    good: () => ({
      ...currentOnly(),
      daily: series(DATES, ['wave_height_max', 'wave_period_max', 'swell_wave_height_max']),
    }),
    empty: () => ({ ...currentOnly(), daily: { ...NO_TIME } }),
  },
];

const FIXED_MESSAGE = 'Open-Meteo forecast body not cached: unusable time axis';

describe('an Open-Meteo body with an unusable time axis is not stored', () => {
  const originalEnabled = CacheConfig.enabled;
  let service: OpenMeteoService;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(NOON));
    (CacheConfig as { enabled: boolean }).enabled = true;
    service = new OpenMeteoService();
  });

  afterEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = originalEnabled;
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const internals = (): Internals => service as unknown as Internals;

  function stub(client: Client, ...answers: Body[]): Get {
    const get: Get = vi.fn();
    for (const a of answers) get.mockResolvedValueOnce({ data: a });
    get.mockRejectedValue(new Error('one request too many'));
    internals()[client].get = get;
    return get;
  }

  const stored = (): number => internals().cache.cache.size;

  describe.each(GETTERS)('$name', ({ name, client, call, good, empty }) => {
    it('row 1: serves an out-of-order body once, stores nothing, then asks again and stores the good one', async () => {
      const bad = reversed(good());
      const fine = good();
      const get = stub(client, bad, fine);
      expect(await call(service, LAT, LON, true)).toBe(bad);
      expect(stored()).toBe(0);
      expect(await call(service, LAT, LON, true)).toBe(fine);
      expect(get).toHaveBeenCalledTimes(2);
      expect(stored()).toBe(1);
      expect(await call(service, LAT, LON, true)).toBe(fine);
      expect(get).toHaveBeenCalledTimes(2);
    });

    it('row 2: serves an empty axis or a block with no time once, stores nothing, and warns once', async () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const bad = empty();
      const fine = good();
      const get = stub(client, bad, fine);
      expect(await call(service, LAT, LON, false)).toBe(bad);
      expect(stored()).toBe(0);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(FIXED_MESSAGE, { service: 'OpenMeteo', getter: name });
      expect(await call(service, LAT, LON, false)).toBe(fine);
      expect(get).toHaveBeenCalledTimes(2);
      expect(stored()).toBe(1);
      expect(await call(service, LAT, LON, false)).toBe(fine);
      expect(get).toHaveBeenCalledTimes(2);
      expect(warn).toHaveBeenCalledTimes(1);
    });

    it('row 5: logs exactly one fixed warn per refusal, with no coordinate, and none for a good body', async () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      stub(client, good());
      await call(service, LAT, LON, true);
      expect(warn).not.toHaveBeenCalledWith(FIXED_MESSAGE, expect.anything());
      warn.mockClear();

      internals().cache.cache.clear();
      stub(client, reversed(good()));
      await call(service, LAT, LON, true);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(FIXED_MESSAGE, { service: 'OpenMeteo', getter: expect.any(String) });
      const logged = JSON.stringify(warn.mock.calls);
      for (const part of ['123456', '654321']) expect(logged).not.toContain(part);
    });
  });

  it('row 5: each getter names itself in the warn', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    for (const g of GETTERS) {
      warn.mockClear();
      internals().cache.cache.clear();
      stub(g.client, reversed(g.good()));
      await g.call(service, LAT, LON, true);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]).toEqual([FIXED_MESSAGE, { service: 'OpenMeteo', getter: g.name }]);
    }
  });

  it('row 6: a local midnight that falls while the time axis is being read keeps the ended day out of the store', async () => {
    const stale = goodForecast();
    const times = stale.daily?.time as string[];
    const second = times[1];
    let armed = false;
    // Reading the second date moves the clock to 01:00 on D2 in Regina, once the body has arrived.
    Object.defineProperty(times, 1, {
      get: () => {
        if (armed) {
          armed = false;
          vi.setSystemTime(new Date('2025-01-11T07:00:00Z'));
        }
        return second;
      },
    });
    const get: Get = vi.fn();
    get.mockImplementationOnce(() => {
      armed = true;
      return Promise.resolve({ data: stale });
    });
    get.mockRejectedValue(new Error('one request too many'));
    internals().forecastClient.get = get;

    expect(await service.getForecast(LAT, LON, 3)).toBe(stale);
    // Stamped before the scan, so the warm read sees the midnight and cuts the ended day.
    const warm = await service.getForecast(LAT, LON, 3);
    expect(warm.daily?.time[0]).toBe(D2);
    expect(warm.daily?.time).toEqual([D2, D3]);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('row 3: a repeated daily date is not stored', async () => {
    const bad: Body = { timezone: ZONE, daily: series([D1, D1, D2], ['temperature_2m_max', 'temperature_2m_min']) };
    const fine = goodForecast();
    const get = stub('forecastClient', bad, fine);
    expect(await service.getForecast(LAT, LON, 3)).toBe(bad);
    expect(stored()).toBe(0);
    expect(await service.getForecast(LAT, LON, 3)).toBe(fine);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('row 3: a repeated hour (a fall-back day) is stored and reused', async () => {
    const hours = hoursOf(D1).flatMap(t => (t.endsWith('T01:00') ? [t, t] : [t]));
    const body: Body = { timezone: ZONE, hourly: series([...hours, ...hoursOf(D2), ...hoursOf(D3)], ['temperature_2m']) };
    const get = stub('forecastClient', body);
    expect(await service.getThermalStressHours(LAT, LON, 3)).toBe(body);
    expect(stored()).toBe(1);
    expect(await service.getThermalStressHours(LAT, LON, 3)).toBe(body);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it.each([
    { name: 'getAirQuality', client: 'airQualityClient' as const, call: (s: OpenMeteoService) => s.getAirQuality(LAT, LON, false) },
    { name: 'getMarine', client: 'marineClient' as const, call: (s: OpenMeteoService) => s.getMarine(LAT, LON, false) },
  ])('row 4: $name with no block at all is stored and reused', async ({ client, call }) => {
    const body = currentOnly();
    const get = stub(client, body);
    expect(await call(service)).toBe(body);
    expect(stored()).toBe(1);
    expect(await call(service)).toBe(body);
    expect(get).toHaveBeenCalledTimes(1);
  });
});

/* ---- the handlers over the real service (codex-R2, smaller form) ---- */

const POINT = { latitude: 50.4452, longitude: -104.6189 };
const NO_SERVICE = {} as unknown;
const NCEI = { isAvailable: () => false } as unknown as NCEIService;
const dayHeadings = (text: string): string[] => text.match(/^## \w+day, \w+ \d+$/gm) ?? [];

/** The high of a day is its day of the month plus 30: mild, so no thermal-stress request is made. */
function dailyBody(days: string[]): Body & { latitude: number; longitude: number; elevation: number } {
  return {
    ...POINT,
    elevation: 577,
    timezone: ZONE,
    daily: {
      time: days,
      temperature_2m_max: days.map(d => 30 + Number(d.slice(8))),
      temperature_2m_min: days.map(() => 20),
    },
  };
}

describe('the forecast and the summary over the real service', () => {
  const originalEnabled = CacheConfig.enabled;
  let service: OpenMeteoService;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2025-01-10T12:00:00-06:00'));
    (CacheConfig as { enabled: boolean }).enabled = true;
    service = new OpenMeteoService();
  });
  afterEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = originalEnabled;
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('shows the order sent once, then the ordered answer, then reuses it: two requests in all', async () => {
    const get: Get = vi.fn();
    get.mockResolvedValueOnce({ data: dailyBody([D2, D1]) });
    get.mockResolvedValueOnce({ data: dailyBody([D1, D2]) });
    get.mockRejectedValue(new Error('one request too many'));
    (service as unknown as Internals).forecastClient.get = get;

    const forecast = textOf(
      await handleGetForecast(
        { ...POINT, days: 2, source: 'openmeteo' },
        NO_SERVICE as NOAAService,
        service,
        NO_SERVICE as LocationStore,
        NO_SERVICE as GeocodingService,
        NCEI
      )
    );
    expect(dayHeadings(forecast)).toEqual(['## Saturday, January 11', '## Friday, January 10']);

    const summary = async (): Promise<string> =>
      textOf(
        await handleGetWeatherSummary(
          { ...POINT, days: 2, source: 'openmeteo', include: ['forecast'] },
          NO_SERVICE as NOAAService,
          service,
          NCEI,
          NO_SERVICE as LocationStore,
          NO_SERVICE as GeocodingService
        )
      );
    expect(dayHeadings(await summary())).toEqual(['## Friday, January 10', '## Saturday, January 11']);
    expect(get).toHaveBeenCalledTimes(2);
    expect(dayHeadings(await summary())).toEqual(['## Friday, January 10', '## Saturday, January 11']);
    expect(get).toHaveBeenCalledTimes(2);
  });
});
