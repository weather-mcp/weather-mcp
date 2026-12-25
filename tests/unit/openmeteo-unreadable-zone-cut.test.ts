/**
 * A stored Open-Meteo answer whose zone name this Node cannot read still loses the day that ended: the midnights are
 * counted in the zone of the answer's own coordinates. Through the service, and through every tool that shows it.
 * Only `Date` is faked; the clients are stubbed.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { CacheConfig } from '../../src/config/cache.js';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { COMPARISON_MODELS } from '../../src/utils/modelComparison.js';
import { SOIL_MOISTURE_LAYERS, SOIL_TEMPERATURE_DEPTHS } from '../../src/utils/agriculture.js';
import { logger } from '../../src/utils/logger.js';
import { textOf } from '../helpers/toolResult.js';

/** Regina, UTC-6 all year. 23:30 there on the 10th is 05:30Z on the 11th. */
const POINT = { latitude: 50.45, longitude: -104.6 };
const [D1, D2, D3] = ['2025-01-10', '2025-01-11', '2025-01-12'];
const AT_2330 = '2025-01-11T05:30:00Z';
const AT_2355 = '2025-01-11T05:55:00Z';
const AT_0005 = '2025-01-11T06:05:00Z';
const AT_0030 = '2025-01-11T06:30:00Z';
const UNREADABLE = ['Not/AZone', 'local'];

const NONE = {} as never;
const emptyStore = { get: () => undefined, getAll: () => ({}) } as never;
const at = (iso: string): void => void vi.setSystemTime(new Date(iso));
type Body = Record<string, unknown> & { daily?: { time: string[]; [series: string]: unknown }; pastDaysDropped?: number };

function hours(dates: string[]): string[] {
  return dates.flatMap(d => Array.from({ length: 24 }, (_, h) => `${d}T${String(h).padStart(2, '0')}:00`));
}
function forecast(dates: string[], timezone: unknown, coordinates: object = POINT): Body {
  return {
    ...coordinates, timezone, elevation: 577, utc_offset_seconds: -21600,
    daily: { time: dates, temperature_2m_max: dates.map((_, i) => 21 + i), temperature_2m_min: dates.map(() => 1) }
  };
}
function agriculture(dates: string[], timezone: unknown): Body {
  const time = hours(dates);
  const same = (unit: string, names: string[]) => Object.fromEntries(names.map(n => [n, unit]));
  const soilT = SOIL_TEMPERATURE_DEPTHS.map(d => `soil_temperature_${d}`);
  const soilM = SOIL_MOISTURE_LAYERS.map(l => `soil_moisture_${l}`);
  return {
    timezone,
    daily_units: {
      ...same('°C', ['temperature_2m_max', 'temperature_2m_min']), ...same('mm', ['et0_fao_evapotranspiration', 'precipitation_sum'])
    },
    daily: {
      time: dates,
      ...Object.fromEntries(['temperature_2m_max', 'temperature_2m_min', 'et0_fao_evapotranspiration', 'precipitation_sum'].map(n => [n, dates.map(() => 5)]))
    },
    hourly_units: { ...same('°C', soilT), ...same('m³/m³', soilM) },
    hourly: { time, ...Object.fromEntries([...soilT, ...soilM].map(n => [n, time.map(() => 0.2)])) }
  };
}

const WEEK = ['10', '11', '12', '13', '14', '15', '16'].map(d => `2025-01-${d}`);
const originalEnabled = CacheConfig.enabled;
let service: OpenMeteoService;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  (CacheConfig as { enabled: boolean }).enabled = true;
  service = new OpenMeteoService();
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
});
afterEach(() => {
  (CacheConfig as { enabled: boolean }).enabled = originalEnabled;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** Answers the requests for this kind of body in order. A request that is not one, or one too many, fails. */
function stub(answers: Body[], beforeAnswer?: () => void, isOne: (params: Record<string, unknown>) => boolean = () => true) {
  const queue = [...answers];
  const get = vi.fn(async (_url: string, config: { params: Record<string, unknown> }) => {
    if (!isOne(config.params)) throw new Error('not this kind');
    beforeAnswer?.();
    const next = queue.shift();
    if (!next) throw new Error('not stubbed');
    return { data: structuredClone(next) };
  });
  (service as unknown as { forecastClient: { get: typeof get } }).forecastClient.get = get;
  return get;
}

const GETTERS = [
  { name: 'getForecast', dates: [D1, D2, D3], body: forecast, read: async () => ((await service.getForecast(50.45, -104.6, 3)) as unknown as Body).daily!.time },
  {
    name: 'getModelComparison', dates: [D1, D2, D3],
    body: (dates: string[], zone: unknown): Body => ({
      ...forecast(dates, zone),
      daily: { time: dates, ...Object.fromEntries(COMPARISON_MODELS.map(m => [`temperature_2m_max_${m}`, dates.map(() => 1)])) }
    }),
    read: async () => ((await service.getModelComparison(50.45, -104.6, 3)) as unknown as Body).daily!.time
  },
  { name: 'getAgriculturalForecast', dates: WEEK, body: agriculture, read: async () => (await service.getAgriculturalForecast(50.45, -104.6)).dates }
];

describe.each(GETTERS)('$name with a zone name that cannot be read', ({ dates, body, read }) => {
  it.each(UNREADABLE)('%s: whole before midnight, from today after it, with one request', async zone => {
    const get = stub([body(dates, zone)]);
    at(AT_2330);
    expect(await read()).toEqual(dates);
    at(AT_2355);
    expect(await read()).toEqual(dates);
    at(AT_0030);
    expect(await read()).toEqual(dates.slice(1));
    expect(get).toHaveBeenCalledTimes(1);
  });

  it.each(UNREADABLE)('%s: an answer that was on its way over midnight is not stored', async zone => {
    let moved = false;
    const get = stub([body(dates, zone), body(dates.slice(1).concat('2025-01-17'), zone)], () => {
      if (!moved) at(AT_0005);
      moved = true;
    });
    at(AT_2355);
    expect((await read())[0]).toBe(D1);
    expect((await read())[0]).toBe(D2);
    expect(get).toHaveBeenCalledTimes(2);
  });
});

describe('where nothing is known, nothing is cut', () => {
  it.each([
    ['no zone', undefined, POINT],
    ['an empty zone', '', POINT],
    ['no coordinates', 'Not/AZone', {}],
    ['a latitude of 95', 'Not/AZone', { ...POINT, latitude: 95 }],
    ['a longitude as text', 'Not/AZone', { ...POINT, longitude: '-104.6' }]
  ])('%s', async (_, zone, coordinates) => {
    // Over midnight in Regina, and over midnight in UTC: the guess for a point that is on no map.
    for (const [stored, read] of [[AT_2330, AT_0030], ['2025-01-10T23:30:00Z', '2025-01-11T00:30:00Z']]) {
      service = new OpenMeteoService();
      stub([forecast([D1, D2, D3], zone, coordinates)]);
      at(stored);
      const first = await service.getForecast(50.45, -104.6, 3);
      at(read);
      expect(await service.getForecast(50.45, -104.6, 3)).toBe(first);
    }
  });
});

describe('an unreadable name with a coordinate that cannot be used', () => {
  const { latitude, longitude } = POINT;
  const UNUSABLE: [string, object][] = [
    ['no coordinates', {}],
    ['no longitude', { latitude }],
    ['no latitude', { longitude }],
    ['a latitude of 95', { latitude: 95, longitude }],
    ['a longitude of 181', { latitude, longitude: 181 }]
  ];
  const cases = ['Not/AZone', 'local', 'LOCAL', 'system', 'default'].flatMap(zone => UNUSABLE.map(([text, c]) => [zone, text, c] as const));

  // Each hour of a day in turn, so one of the steps passes midnight on this computer, whatever its zone is.
  it.each(cases)('%s, %s: never cut, and stored', async (zone, _text, coordinates) => {
    for (let hour = 0; hour < 24; hour++) {
      service = new OpenMeteoService();
      const get = stub([forecast([D1, D2, D3], zone, coordinates)]);
      const start = Date.UTC(2025, 0, 10, hour, 30);
      vi.setSystemTime(start);
      const first = await service.getForecast(latitude, longitude, 3);
      vi.setSystemTime(start + 3_600_000);
      expect(await service.getForecast(latitude, longitude, 3)).toBe(first);
      expect(get).toHaveBeenCalledTimes(1);
    }
  });

  it.each(UNUSABLE)('a name that Node knows needs none: %s', async (_text, coordinates) => {
    stub([forecast([D1, D2, D3], 'America/Regina', coordinates)]);
    at(AT_2330);
    await service.getForecast(latitude, longitude, 3);
    at(AT_0030);
    expect((await service.getForecast(latitude, longitude, 3)).daily?.time).toEqual([D2, D3]);
  });
});

describe('through the tools, loaded at 23:55 and read at 00:05', () => {
  const noaa = new Proxy({}, { get: () => vi.fn().mockRejectedValue(new Error('NOAA not expected')) }) as never;
  const isDaily = (p: Record<string, unknown>): boolean => 'daily' in p && String(p.daily).includes('sunrise');
  const summary = (args: object): Promise<string> =>
    handleGetWeatherSummary({ ...POINT, source: 'openmeteo', ...args }, noaa, service, NONE, emptyStore, NONE).then(textOf);

  it('the forecast, alone and in the summary, starts with today', async () => {
    const days = { days: 2, forecast_days: 2 };
    const alone = (): Promise<string> =>
      handleGetForecast({ ...POINT, source: 'openmeteo', days: 2 }, noaa, service, emptyStore, NONE).then(textOf);
    for (const run of [alone, () => summary({ ...days, include: ['forecast'] }), () => summary({ ...days, include: ['forecast'], detail: 'standard' })]) {
      service = new OpenMeteoService();
      const get = stub([forecast([D1, D2], 'Not/AZone')], undefined, isDaily);
      at(AT_2355);
      expect(await run()).toContain('January 10');
      at(AT_0005);
      const text = await run();
      expect(text).toContain('January 11');
      expect(text).not.toContain('January 10');
      expect(get.mock.calls.filter(([, c]) => isDaily(c.params))).toHaveLength(1);
    }
  });

  it("today's range, alone and in the summary, comes from a new request", async () => {
    const current = (date: string, zone: string, high: number): Body => ({
      ...POINT, timezone: zone, utc_offset_seconds: -21600,
      current: { time: `${date}T23:45`, interval: 900, temperature_2m: 5 }, current_units: { temperature_2m: '°C' },
      daily: { time: [date], temperature_2m_max: [high], temperature_2m_min: [2] }
    });
    const alone = (): Promise<string> =>
      handleGetCurrentConditions({ ...POINT, source: 'openmeteo' }, noaa, service, NONE, emptyStore, NONE).then(textOf);
    for (const run of [alone, () => summary({ include: ['current'] })]) {
      service = new OpenMeteoService();
      const get = stub([current(D1, 'Not/AZone', 11), current(D2, 'America/Regina', 22)]);
      at(AT_2355);
      // Seeded at the service: the tool itself has no answer for a zone name that it cannot read.
      await service.getCurrentConditions(POINT.latitude, POINT.longitude);
      at(AT_0005);
      const text = await run();
      expect(text).toContain('High 22°F');
      expect(text).not.toContain('High 11');
      expect(get).toHaveBeenCalledTimes(2);
    }
  });
});
