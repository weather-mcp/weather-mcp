/**
 * A stored Open-Meteo forecast read after local midnight does not start with
 * yesterday. One table over the five getters that share the entry helpers.
 * Only `Date` is faked; the clients are stubbed, so no row takes a retry wait.
 */
import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { CacheConfig } from '../../src/config/cache.js';
import { COMPARISON_MODELS } from '../../src/utils/modelComparison.js';

interface Block {
  time: string[];
  [series: string]: (string | number)[];
}
interface Body {
  timezone: string;
  daily?: Block;
  hourly?: Block;
  daily_units?: Record<string, string>;
  pastDaysDropped?: number;
}
type Get = Mock<() => Promise<{ data: Body }>>;
interface Internals {
  forecastClient: { get: Get };
  ensembleClient: { get: Get };
  cache: { cache: Map<string, { value: { body: Body; receivedAt: number } }> };
}

const ZONE = 'America/Regina'; // UTC-6 all year
const D1 = '2025-01-10';
const D2 = '2025-01-11';
const D3 = '2025-01-12';
const AT_2300 = '2025-01-11T05:00:00Z'; // 23:00 on D1
const AT_2330 = '2025-01-11T05:30:00Z';
const AT_0030 = '2025-01-11T06:30:00Z'; // 00:30 on D2
const AT_0040 = '2025-01-11T06:40:00Z';

/** Every value is its own, so a cut from the wrong end shows. */
function daily(dates: string[], names: string[]): Block {
  const block: Block = { time: [...dates] };
  names.forEach((name, n) => {
    block[name] = dates.map((_, i) => (n + 1) * 100 + i);
  });
  return block;
}

function hourly(dates: string[]): Block {
  const time = dates.flatMap(d => Array.from({ length: 24 }, (_, h) => `${d}T${String(h).padStart(2, '0')}:00`));
  return { time, temperature_2m: time.map((_, i) => i) };
}

interface Getter {
  name: string;
  client: 'forecastClient' | 'ensembleClient';
  call: (s: OpenMeteoService, days: number) => Promise<unknown>;
  body: (dates: string[], timezone?: string) => Body;
}

const GETTERS: Getter[] = [
  {
    name: 'getForecast',
    client: 'forecastClient',
    call: (s, days) => s.getForecast(50, -104, days),
    body: (dates, timezone = ZONE) => ({ timezone, daily: daily(dates, ['temperature_2m_max', 'temperature_2m_min']) }),
  },
  {
    name: 'getForecast hourly',
    client: 'forecastClient',
    call: (s, days) => s.getForecast(50, -104, days, true),
    body: (dates, timezone = ZONE) => ({
      timezone,
      daily: daily(dates, ['temperature_2m_max']),
      hourly: hourly(dates),
    }),
  },
  {
    name: 'getThermalStressHours',
    client: 'forecastClient',
    call: (s, days) => s.getThermalStressHours(50, -104, days),
    body: (dates, timezone = ZONE) => ({ timezone, hourly: hourly(dates) }),
  },
  {
    name: 'getSolarDaily',
    client: 'forecastClient',
    call: (s, days) => s.getSolarDaily(50, -104, days),
    body: (dates, timezone = ZONE) => ({
      timezone,
      daily_units: { shortwave_radiation_sum: 'MJ/m²' },
      daily: daily(dates, ['shortwave_radiation_sum', 'sunshine_duration']),
    }),
  },
  {
    name: 'getModelComparison',
    client: 'forecastClient',
    call: (s, days) => s.getModelComparison(50, -104, days),
    body: (dates, timezone = ZONE) => ({
      timezone,
      daily: daily(dates, COMPARISON_MODELS.map(m => `temperature_2m_max_${m}`)),
    }),
  },
  {
    name: 'getEnsembleSpread',
    client: 'ensembleClient',
    call: (s, days) => s.getEnsembleSpread(50, -104, days),
    body: (dates, timezone = ZONE) => ({
      timezone,
      daily: daily(dates, ['temperature_2m_max', 'temperature_2m_max_member01', 'temperature_2m_max_member02']),
    }),
  },
];

const at = (iso: string): void => {
  vi.setSystemTime(new Date(iso));
};

/** The body with its first `days` dates gone from every series, built by hand. */
function without(body: Body, days: number): Body {
  const cut = (block: Block, n: number): Block =>
    Object.fromEntries(Object.entries(block).map(([k, v]) => [k, v.slice(n)])) as Block;
  return {
    ...body,
    ...(body.daily ? { daily: cut(body.daily, days) } : {}),
    ...(body.hourly ? { hourly: cut(body.hourly, days * 24) } : {}),
    pastDaysDropped: days,
  };
}

describe('a stored Open-Meteo forecast after local midnight', () => {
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

  function stub(client: Getter['client'], ...answers: (Body | Error)[]): Get {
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

  describe.each(GETTERS)('$name', ({ client, call, body }) => {
    it('gives the same object before midnight, with one request', async () => {
      const sent = body([D1, D2, D3]);
      const get = stub(client, sent);
      at(AT_2300);
      const first = await call(service, 3);
      expect(first).toBe(sent);
      at(AT_2330);
      const second = await call(service, 3);
      expect(second).toBe(sent);
      expect(second).not.toHaveProperty('pastDaysDropped');
      expect(get).toHaveBeenCalledTimes(1);
    });

    it('drops the ended day from every series, and keeps the stored body whole', async () => {
      const sent = body([D1, D2, D3]);
      const whole = structuredClone(sent);
      const get = stub(client, sent);
      at(AT_2330);
      await call(service, 3);
      at(AT_0030);
      const second = (await call(service, 3)) as Body;
      expect((second.daily ?? second.hourly)?.time[0].slice(0, 10)).toBe('2025-01-11');
      expect(second.pastDaysDropped).toBe(1);
      expect(second).toEqual(without(whole, 1));
      expect(onlyEntry().body).toEqual(whole);

      at(AT_0040);
      expect(await call(service, 3)).toEqual(second);
      expect(onlyEntry()).toEqual({ body: whole, receivedAt: Date.parse('2025-01-11T05:30:00Z') });
      expect(get).toHaveBeenCalledTimes(1);
    });

    it('asks once more when no day is left, and stores the new body', async () => {
      const fresh = body([D2]);
      const get = stub(client, body([D1]), fresh);
      at(AT_2330);
      await call(service, 1);
      at(AT_0030);
      expect(await call(service, 1)).toBe(fresh);
      expect(get).toHaveBeenCalledTimes(2);
      at(AT_0040);
      expect(await call(service, 1)).toBe(fresh);
      expect(get).toHaveBeenCalledTimes(2);
      expect(onlyEntry().receivedAt).toBe(Date.parse('2025-01-11T06:30:00Z'));
    });

    it('passes the error on when no day is left and the request fails', async () => {
      const get = stub(client, body([D1]), new Error('upstream down'));
      at(AT_2330);
      await call(service, 1);
      at(AT_0030);
      await expect(call(service, 1)).rejects.toThrow('upstream down');
      expect(get).toHaveBeenCalledTimes(2);
    });

    it('drops nothing when the clock is a day ahead of the data and no midnight passed', async () => {
      const sent = body([D1, D2, D3]);
      const get = stub(client, sent);
      at('2025-01-12T05:00:00Z'); // 23:00 on D2
      await call(service, 3);
      at('2025-01-12T05:30:00Z');
      expect(await call(service, 3)).toBe(sent);
      expect(get).toHaveBeenCalledTimes(1);
    });

    it('stores nothing with caching off', async () => {
      (CacheConfig as { enabled: boolean }).enabled = false;
      const get = stub(client, body([D1, D2]), body([D1, D2]));
      at(AT_2300);
      await call(service, 2);
      await call(service, 2);
      expect(get).toHaveBeenCalledTimes(2);
      expect(internals().cache.cache.size).toBe(0);
    });
  });

  it.each([
    ['America/Regina', '2025-01-11T05:30:00Z', '2025-01-11T06:30:00Z'],
    ['Asia/Tokyo', '2025-01-10T14:30:00Z', '2025-01-10T15:30:00Z'],
    ['Asia/Kolkata', '2025-01-10T18:00:00Z', '2025-01-10T19:00:00Z'],
  ])('counts the midnight of the forecast place: %s', async (zone, before, after) => {
    const { client, call, body } = GETTERS[0];
    const get = stub(client, body([D1, D2, D3], zone));
    at(before);
    await call(service, 3);
    at(after);
    const read = (await call(service, 3)) as Body;
    expect(read.daily?.time).toEqual(['2025-01-11', '2025-01-12']);
    expect(read.pastDaysDropped).toBe(1);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it.each(GETTERS)('$name: does not store an answer that was on its way over midnight', async ({ client, call, body }) => {
    const late = body([D1, D2]);
    const fresh = body([D2, D3]);
    const get = stub(client);
    get.mockReset();
    get.mockImplementationOnce(() => {
      at('2025-01-11T06:00:01Z'); // sent at 23:59:59, received at 00:00:01
      return Promise.resolve({ data: late });
    });
    get.mockResolvedValueOnce({ data: fresh });
    at('2025-01-11T05:59:59Z');
    expect(await call(service, 2)).toBe(late);
    expect(internals().cache.cache.size).toBe(0);
    at(AT_0030);
    expect(await call(service, 2)).toBe(fresh);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('keeps the newer answer when an older request ends last', async () => {
    const { client, call, body } = GETTERS[0];
    const fresh = body([D2, D3]);
    let finishLate: (value: { data: Body }) => void = () => undefined;
    const get = stub(client);
    get.mockReset();
    get.mockImplementationOnce(() => new Promise(resolve => { finishLate = resolve; }));
    get.mockResolvedValueOnce({ data: fresh });
    at('2025-01-11T05:59:59Z');
    const late = call(service, 2);
    at('2025-01-11T06:00:02Z');
    expect(await call(service, 2)).toBe(fresh);
    finishLate({ data: body([D1, D2]) });
    await late;
    at(AT_0030);
    expect(await call(service, 2)).toBe(fresh);
    expect(get).toHaveBeenCalledTimes(2);
  });
});
