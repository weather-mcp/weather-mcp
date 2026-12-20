/**
 * Stored marine, air-quality and current answers read after local midnight do
 * not show the day that ended. The forecast getters have their own file,
 * `openmeteo-past-midnight.test.ts`.
 * Only `Date` is faked; the clients are stubbed, so no row takes a retry wait.
 * Rows read 10 minutes apart: current conditions live 15 minutes.
 */
import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { CacheConfig } from '../../src/config/cache.js';
import { InvalidLocationError } from '../../src/errors/ApiError.js';

interface Block {
  time: string[];
  [series: string]: (string | number)[];
}
interface Body {
  timezone: string;
  current: { time: string; [name: string]: string | number };
  current_units: Record<string, string>;
  daily?: Block;
  hourly?: Block;
  pastDaysDropped?: number;
}
type Client = 'marineClient' | 'airQualityClient' | 'forecastClient';
type Get = Mock<(url: string, config: { params: Record<string, string | number> }) => Promise<{ data: Body }>>;
type Internals = Record<Client, { get: Get }> & {
  cache: { cache: Map<string, { value: { body: Body; receivedAt: number } }> };
};

const REGINA = 'America/Regina'; // UTC-6 all year
const D1 = '2025-01-10';
const D2 = '2025-01-11';
const D3 = '2025-01-12';
const AT_2345 = '2025-01-11T05:45:00Z'; // 23:45 on D1 in Regina
const AT_2355 = '2025-01-11T05:55:00Z';
const AT_0005 = '2025-01-11T06:05:00Z'; // 00:05 on D2
const AT_0008 = '2025-01-11T06:08:00Z';

const at = (iso: string): void => {
  vi.setSystemTime(new Date(iso));
};

/** Every value is its own, so a cut from the wrong end or of one series shows. */
function block(time: string[], names: string[]): Block {
  const out: Block = { time: [...time] };
  names.forEach((name, n) => {
    out[name] = time.map((_, i) => (n + 1) * 1000 + i);
  });
  return out;
}

function hoursOf(date: string): string[] {
  return Array.from({ length: 24 }, (_, h) => `${date}T${String(h).padStart(2, '0')}:00`);
}

function currentOnly(timezone: string, date: string): Body {
  return { timezone, current: { time: `${date}T23:45`, reading: 7 }, current_units: { reading: 'm' } };
}

const AIR_SERIES = ['us_aqi', 'european_aqi', 'uv_index'];

function airBody(dates: string[], timezone: string): Body {
  return { ...currentOnly(timezone, dates[0]), hourly: block(dates.flatMap(hoursOf), AIR_SERIES) };
}

function marineBody(dates: string[], timezone: string): Body {
  return {
    ...currentOnly(timezone, dates[0]),
    daily: block(dates, ['wave_height_max', 'wave_period_max', 'swell_wave_height_max']),
  };
}

function currentBody(dates: string[], timezone: string): Body {
  return {
    ...currentOnly(timezone, dates[0]),
    daily: block(dates, ['temperature_2m_max', 'temperature_2m_min']),
  };
}

/** The body with the first `date` gone from every series, built by position from its own `time`. */
function without(body: Body, date: string): Body {
  const cut = (b: Block): Block => {
    const n = b.time.filter(t => t.startsWith(date)).length;
    return Object.fromEntries(Object.entries(b).map(([k, v]) => [k, v.slice(n)])) as Block;
  };
  return {
    ...body,
    ...(body.daily ? { daily: cut(body.daily) } : {}),
    ...(body.hourly ? { hourly: cut(body.hourly) } : {}),
    pastDaysDropped: 1,
  };
}

interface Reader {
  name: string;
  client: Client;
  call: (s: OpenMeteoService, days: number) => Promise<unknown>;
  body: (dates: string[], timezone: string) => Body;
}

const MARINE: Reader = {
  name: 'getMarine',
  client: 'marineClient',
  call: (s, days) => s.getMarine(50, -104, true, days),
  body: marineBody,
};
const AIR: Reader = {
  name: 'getAirQuality',
  client: 'airQualityClient',
  call: (s, days) => s.getAirQuality(50, -104, true, days),
  body: airBody,
};
/** One day whatever `days` says. */
const CURRENT: Reader = {
  name: 'getCurrentConditions',
  client: 'forecastClient',
  call: s => s.getCurrentConditions(50, -104),
  body: currentBody,
};

const ZONES: [string, string, string][] = [
  [REGINA, AT_2355, AT_0005],
  ['Asia/Tokyo', '2025-01-10T14:55:00Z', '2025-01-10T15:05:00Z'],
  ['Asia/Kolkata', '2025-01-10T18:25:00Z', '2025-01-10T18:35:00Z'],
];
/** The zones Open-Meteo gives at sea. */
const SEA_ZONES: [string, string, string][] = [
  ['GMT', '2025-01-10T23:55:00Z', '2025-01-11T00:05:00Z'],
  ['Etc/GMT+3', '2025-01-11T02:55:00Z', '2025-01-11T03:05:00Z'],
];

describe('stored marine, air-quality and current answers after local midnight', () => {
  const originalEnabled = CacheConfig.enabled;
  let service: OpenMeteoService;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    (CacheConfig as { enabled: boolean }).enabled = true;
    service = new OpenMeteoService();
  });

  afterEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = originalEnabled;
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const internals = (): Internals => service as unknown as Internals;

  function stub(client: Client, ...answers: (Body | Error)[]): Get {
    const get: Get = vi.fn();
    for (const a of answers) {
      if (a instanceof Error) get.mockRejectedValueOnce(a);
      else get.mockResolvedValueOnce({ data: a });
    }
    get.mockRejectedValue(new Error('one request too many'));
    internals()[client].get = get;
    return get;
  }

  function onlyEntry(): { body: Body; receivedAt: number } {
    const entries = [...internals().cache.cache.values()];
    expect(entries).toHaveLength(1);
    return entries[0].value;
  }

  describe.each([MARINE, AIR])('$name with a forecast', ({ client, call, body }) => {
    it('gives the same object before midnight, with one request', async () => {
      const sent = body([D1, D2, D3], REGINA);
      const get = stub(client, sent);
      at(AT_2345);
      expect(await call(service, 3)).toBe(sent);
      at(AT_2355);
      const second = await call(service, 3);
      expect(second).toBe(sent);
      expect(second).not.toHaveProperty('pastDaysDropped');
      expect(get).toHaveBeenCalledTimes(1);
    });

    it('drops the ended day, and keeps the current block and the stored body', async () => {
      const sent = body([D1, D2, D3], REGINA);
      const whole = structuredClone(sent);
      const get = stub(client, sent);
      at(AT_2355);
      await call(service, 3);
      at(AT_0005);
      const second = (await call(service, 3)) as Body;
      expect((second.daily ?? second.hourly)?.time[0].slice(0, 10)).toBe(D2);
      expect(second.pastDaysDropped).toBe(1);
      expect(second.current).toEqual(whole.current);
      expect(second).toEqual(without(whole, D1));
      expect(onlyEntry().body).toEqual(whole);

      at(AT_0008);
      expect(await call(service, 3)).toEqual(second);
      expect(onlyEntry()).toEqual({ body: whole, receivedAt: Date.parse(AT_2355) });
      expect(get).toHaveBeenCalledTimes(1);
    });
  });

  describe.each([MARINE, AIR, CURRENT])('$name with one day', ({ client, call, body }) => {
    it('gives the same object before midnight, with one request', async () => {
      const sent = body([D1], REGINA);
      const get = stub(client, sent);
      at(AT_2345);
      await call(service, 1);
      at(AT_2355);
      expect(await call(service, 1)).toBe(sent);
      expect(get).toHaveBeenCalledTimes(1);
    });

    it('asks once more after midnight, and stores the new body', async () => {
      const fresh = body([D2], REGINA);
      const get = stub(client, body([D1], REGINA), fresh);
      at(AT_2355);
      await call(service, 1);
      at(AT_0005);
      expect(await call(service, 1)).toBe(fresh);
      expect(get).toHaveBeenCalledTimes(2);
      expect(onlyEntry()).toEqual({ body: fresh, receivedAt: Date.parse(AT_0005) });
      at(AT_0008);
      expect(await call(service, 1)).toBe(fresh);
      expect(get).toHaveBeenCalledTimes(2);
    });

    it('passes the error on when that request fails', async () => {
      const get = stub(client, body([D1], REGINA), new Error('upstream down'));
      at(AT_2355);
      await call(service, 1);
      at(AT_0005);
      await expect(call(service, 1)).rejects.toThrow('upstream down');
      expect(get).toHaveBeenCalledTimes(2);
    });

    it('does not store an answer that was on its way over midnight', async () => {
      const late = body([D1], REGINA);
      const fresh = body([D2], REGINA);
      const get = stub(client);
      get.mockImplementationOnce(() => {
        at('2025-01-11T06:00:01Z'); // sent at 23:59:59, received at 00:00:01
        return Promise.resolve({ data: late });
      });
      get.mockResolvedValueOnce({ data: fresh });
      at('2025-01-11T05:59:59Z');
      expect(await call(service, 1)).toBe(late);
      expect(internals().cache.cache.size).toBe(0);
      at(AT_0005);
      expect(await call(service, 1)).toBe(fresh);
      expect(get).toHaveBeenCalledTimes(2);
    });

    it('stores nothing with caching off', async () => {
      (CacheConfig as { enabled: boolean }).enabled = false;
      const get = stub(client, body([D1], REGINA), body([D1], REGINA));
      at(AT_2345);
      await call(service, 1);
      await call(service, 1);
      expect(get).toHaveBeenCalledTimes(2);
      expect(internals().cache.cache.size).toBe(0);
    });
  });

  it.each([
    { name: 'getMarine', client: 'marineClient' as const, call: (s: OpenMeteoService) => s.getMarine(50, -104, false) },
    { name: 'getAirQuality', client: 'airQualityClient' as const, call: (s: OpenMeteoService) => s.getAirQuality(50, -104, false) },
  ])('$name without a forecast: the same object after midnight', async ({ client, call }) => {
    const sent = currentOnly(REGINA, D1);
    const get = stub(client, sent);
    at(AT_2355);
    await call(service);
    at(AT_0005);
    const second = await call(service);
    expect(second).toBe(sent);
    expect(second).not.toHaveProperty('pastDaysDropped');
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('current conditions: does not store the answer when midnight passed before the second request ended', async () => {
    const late = currentBody([D1], REGINA);
    const get = stub('forecastClient');
    // The client's interceptor makes this error from a 400; a stubbed `get` has no interceptor.
    get.mockRejectedValueOnce(new InvalidLocationError('OpenMeteo', 'Invalid request parameters'));
    get.mockImplementationOnce(() => {
      at('2025-01-11T06:00:01Z');
      return Promise.resolve({ data: late });
    });
    at('2025-01-11T05:59:59Z');
    expect(await service.getCurrentConditions(50, -104, undefined, true)).toBe(late);
    expect(get).toHaveBeenCalledTimes(2);
    expect(get.mock.calls[0][1].params.current).toContain('vapour_pressure_deficit');
    expect(get.mock.calls[1][1].params.current).not.toContain('vapour_pressure_deficit');
    expect(internals().cache.cache.size).toBe(0);
  });

  it.each([
    ...ZONES.map(z => [MARINE.name, ...z, MARINE] as const),
    ...SEA_ZONES.map(z => [MARINE.name, ...z, MARINE] as const),
    ...ZONES.map(z => [AIR.name, ...z, AIR] as const),
  ])('counts the midnight of the forecast place: %s, %s', async (_name, zone, before, after, { client, call, body }) => {
    const sent = body([D1, D2, D3], zone);
    const get = stub(client, sent);
    at(before);
    await call(service, 3);
    at(after);
    expect(await call(service, 3)).toEqual(without(sent, D1));
    expect(get).toHaveBeenCalledTimes(1);
  });

  it.each(ZONES)('current conditions ask again after the midnight of %s', async (zone, before, after) => {
    const fresh = currentBody([D2], zone);
    const get = stub('forecastClient', currentBody([D1], zone), fresh);
    at(before);
    await CURRENT.call(service, 1);
    at(after);
    expect(await CURRENT.call(service, 1)).toBe(fresh);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it.each([
    {
      name: 'a fall-back day (01:00 twice)',
      day: '2024-11-03',
      next: '2024-11-04',
      hours: hoursOf('2024-11-03').flatMap(t => (t.endsWith('T01:00') ? [t, t] : [t])),
      count: 25,
      before: '2024-11-04T04:55:00Z',
      after: '2024-11-04T05:05:00Z',
    },
    {
      name: 'a spring-forward day (no 02:00)',
      day: '2024-03-10',
      next: '2024-03-11',
      hours: hoursOf('2024-03-10').filter(t => !t.endsWith('T02:00')),
      count: 23,
      before: '2024-03-11T03:55:00Z',
      after: '2024-03-11T04:05:00Z',
    },
  ])('air quality: drops exactly the hours of $name', async ({ day, next, hours, count, before, after }) => {
    expect(hours).toHaveLength(count);
    const sent: Body = {
      ...currentOnly('America/New_York', day),
      hourly: block([...hours, ...hoursOf(next)], AIR_SERIES),
    };
    const get = stub('airQualityClient', sent);
    at(before);
    await AIR.call(service, 2);
    at(after);
    const read = (await AIR.call(service, 2)) as Body;
    expect(read.hourly?.time).toEqual(hoursOf(next));
    AIR_SERIES.forEach((name, n) => {
      expect(read.hourly?.[name]).toEqual(Array.from({ length: 24 }, (_, i) => (n + 1) * 1000 + count + i));
    });
    expect(read.pastDaysDropped).toBe(1);
    expect(get).toHaveBeenCalledTimes(1);
  });
});
