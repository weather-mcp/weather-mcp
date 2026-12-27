/**
 * The English rain section (`src/handlers/eaRainSection.ts`): on its own, then inside `get_historical_weather` and
 * through the MCP dispatch.
 *
 * Plain fakes stand in for `EaRainfallService`. The bodies in `tests/fixtures/ea-rainfall/` were recorded on
 * 2026-12-27, so the clock is pinned to 02:20 UTC of that day (G67): yesterday is 26 December. Ordinary rows fake
 * `Date` only; deadline rows fake every timer. Limits and texts are literals (G160).
 */

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi, type MockInstance } from 'vitest';

vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'historical-ea-rain-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
  process.env.CACHE_ENABLED = 'false';
});

import axios from 'axios';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CacheConfig } from '../../src/config/cache.js';
import { IMPERIAL_PREFERENCES, METRIC_PREFERENCES, type UnitPreferences } from '../../src/config/units.js';
import { ServiceUnavailableError } from '../../src/errors/ApiError.js';
import { buildEaRainSection } from '../../src/handlers/eaRainSection.js';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import { createWeatherServer } from '../../src/server/weatherServer.js';
import { EaRainfallService } from '../../src/services/eaRainfall.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import { LocationStore } from '../../src/services/locationStore.js';
import type { NOAAService } from '../../src/services/noaa.js';
import { NominatimService } from '../../src/services/nominatim.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { OpenMeteoHistoricalResponse } from '../../src/types/openmeteo.js';
import { separateLines } from '../../src/utils/answerLines.js';
import { parseEaRainReadings, parseEaRainStations, type EaRainReading, type EaRainStation } from '../../src/utils/eaRainfall.js';
import { markLogged } from '../../src/utils/loggedFailure.js';
import { logger } from '../../src/utils/logger.js';
import { nominatimWithMock, type ReverseCountry } from '../helpers/nominatimFakes.js';

const NOW = Date.parse('2026-12-27T02:20:00Z');
const NEWEST = Date.parse('2026-12-27T02:15:00Z');
const QUARTER = 900_000;
const YESTERDAY = '2026-12-26';

type Point = readonly [latitude: number, longitude: number];
const KESWICK: Point = [54.6013, -3.1347];
const CARDIFF: Point = [51.4816, -3.1791];
const GRETNA: Point = [54.995, -3.067];
const DUBLIN: Point = [53.3498, -6.2603];

const capture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../fixtures/ea-rainfall/${name}.json`, import.meta.url), 'utf8'));
const LIST = parseEaRainStations(capture('stations'));
const RECORDED = parseEaRainReadings(capture('readings-592860'), LIST.find(({ ref }) => ref === '592860')!.measureId);
/** A whole day of 0.1 mm a quarter-hour: 9.6 mm. */
const STEADY: EaRainReading[] = Array.from({ length: 96 }, (_unused, i) => ({ timeMs: NEWEST - i * QUARTER, value: 0.1 }));

type Rows = (ref: string) => Promise<EaRainReading[]>;
function fakeRain(rows: Rows = async (ref) => (ref === '592860' ? RECORDED : []), list: () => Promise<EaRainStation[]> = async () => LIST) {
  const getStations = vi.fn(list);
  const getReadings = vi.fn((gauge: { ref: string }) => rows(gauge.ref));
  return {
    service: { getStations, getReadings } as unknown as EaRainfallService,
    getStations,
    asked: () => getReadings.mock.calls.map(([{ ref }]) => ref)
  };
}
type Rain = ReturnType<typeof fakeRain>;

interface Ask {
  point?: Point;
  code?: string;
  nominatim?: NominatimService;
  start?: string;
  end?: string;
  prefs?: UnitPreferences;
}
const build = (rain: Rain, { point = KESWICK, code = 'GB', nominatim, start = YESTERDAY, end = start, prefs = METRIC_PREFERENCES }: Ask = {}) =>
  buildEaRainSection(rain.service, nominatim, point[0], point[1], code || undefined, start, end, prefs);
const lookup = (impl: ReverseCountry) => nominatimWithMock(impl);

/** The section at Keswick, whose nearest two gauges are silent. */
const section = (total: string): string => `## Measured rain nearby (Environment Agency, England)

- **24 hours to about 02:15 UTC on 27 December 2026:** ${total} at rain gauge 592860, 6.0 km (3.7 mi) away
- **Readings:** 96 of 96 quarter-hours

*This is not the total for the dates asked for. This gauge measures rain over a rolling 24 hours. The model reports hourly values or daily summaries for a grid cell. The periods and amounts can differ. Rain can differ greatly over a few kilometres. A blocked or frozen gauge can read too low or zero, and snow is not measured well.*
*This uses Environment Agency rainfall data from the real-time data API (Beta). Open Government Licence v3.0.*`;

let warn: MockInstance;
let info: MockInstance;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the section', () => {
  it.each([
    ['metric', METRIC_PREFERENCES, '37.6 mm'],
    ['imperial', IMPERIAL_PREFERENCES, '1.48 in']
  ] as const)('at Keswick for yesterday, %s: two silent gauges are passed over', async (_name, prefs, total) => {
    const rain = fakeRain();
    expect(await build(rain, { prefs })).toBe(section(total));
    expect(rain.asked()).toEqual(['593321', '593362', '592860']);
    expect(warn).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
  });

  it('asks no other gauge after a good one', async () => {
    const rain = fakeRain(async () => STEADY);
    expect(await build(rain)).toContain('9.6 mm at rain gauge 593321, 1.7 km (1.1 mi) away');
    expect(rain.asked()).toEqual(['593321']);
  });

  it('three silent gauges: none, and a fourth is never asked', async () => {
    const rain = fakeRain(async () => []);
    expect(await build(rain)).toBe('');
    expect(rain.asked()).toEqual(['593321', '593362', '592860']);
  });

  it('a gauge with an impossible value uses up its try', async () => {
    const rain = fakeRain(async (ref) => (ref === '593321' ? [{ timeMs: NEWEST, value: 20_000_000 }, ...STEADY.slice(1)] : STEADY));
    expect(await build(rain)).toContain('at rain gauge 593362');
  });

  it('a gauge with an impossible value on a row whose time cannot be read uses up its try too', async () => {
    const read = (ref: string, broken: boolean) => {
      const measure = LIST.find((station) => station.ref === ref)!.measureId;
      const items = STEADY.map(({ timeMs, value }) => ({ measure, dateTime: new Date(timeMs).toISOString(), value }));
      const bad = { measure, dateTime: '2026-02-30T02:00:00Z', value: 20_000_000 };
      return parseEaRainReadings({ items: broken ? [...items, bad] : items }, measure);
    };
    const rain = fakeRain(async (ref) => read(ref, ref === '593321'));
    expect(await build(rain)).toContain('9.6 mm at rain gauge 593362');
    expect(rain.asked()).toEqual(['593321', '593362']);
  });

  it('in Scotland near an English gauge, with its distance', async () => {
    expect(await build(fakeRain(async () => STEADY), { point: GRETNA })).toContain('at rain gauge 613467, 4.4 km (2.8 mi) away');
  });

  it.each<[string, Point, string]>([
    ['Dublin', DUBLIN, ''],
    ['Cardiff known as France', CARDIFF, 'fr'],
    ['Keswick known as Ireland', KESWICK, 'ie'],
    ['Keswick known as the Isle of Man', KESWICK, 'IM']
  ])('nothing is sent or looked up for %s', async (_name, point, code) => {
    const rain = fakeRain();
    const { service, reverseCountry } = lookup(async () => 'gb');
    const timer = vi.spyOn(globalThis, 'setTimeout');
    expect(await build(rain, { point, code, nominatim: service })).toBe('');
    expect(rain.getStations).not.toHaveBeenCalled();
    expect(reverseCountry).not.toHaveBeenCalled();
    expect(timer).not.toHaveBeenCalled();
  });

  it.each(['GB', ''])('Cardiff with the country "%s": the list, and no lookup, readings or section', async (code) => {
    const rain = fakeRain();
    const { service, reverseCountry } = lookup(async () => 'gb');
    expect(await build(rain, { point: CARDIFF, code, nominatim: service })).toBe('');
    expect(rain.getStations).toHaveBeenCalledTimes(1);
    expect(rain.asked()).toEqual([]);
    expect(reverseCountry).not.toHaveBeenCalled();
  });
});

describe('the country of raw coordinates', () => {
  it('is looked up once, after the list and before the readings', async () => {
    const order: string[] = [];
    const rain = fakeRain(async () => { order.push('readings'); return STEADY; }, async () => { order.push('list'); return LIST; });
    const { service, reverseCountry } = lookup(async () => { order.push('lookup'); return 'gb'; });
    expect(await build(rain, { code: '', nominatim: service })).toContain('9.6 mm');
    expect(order).toEqual(['list', 'lookup', 'readings']);
    expect(reverseCountry).toHaveBeenCalledTimes(1);
  });

  it.each<[string, ReverseCountry | undefined]>([
    ['a failed lookup', async () => { throw new Error('down'); }],
    ['no country', async () => null],
    ['France', async () => 'fr'],
    ['no lookup service', undefined]
  ])('%s: no section and no readings request', async (_name, impl) => {
    const rain = fakeRain();
    expect(await build(rain, { code: '', nominatim: impl && lookup(impl).service })).toBe('');
    expect(rain.asked()).toEqual([]);
  });
});

describe('the range', () => {
  it.each<[string, string, string, string, boolean]>([
    ['ends two days ago', '2026-12-27T02:20:00Z', '2026-12-20', '2026-12-25', false],
    ['ends yesterday', '2026-12-27T02:20:00Z', '2026-12-20', '2026-12-26', true],
    ['is today', '2026-12-27T02:20:00Z', '2026-12-27', '2026-12-27', true],
    // 00:30 on 1 July in London.
    ['ends on 29 June, late on 30 June in UTC', '2026-06-30T23:30:00Z', '2026-06-29', '2026-06-29', false],
    ['ends on 30 June, late on 30 June in UTC', '2026-06-30T23:30:00Z', '2026-06-30', '2026-06-30', true]
  ])('%s', async (_name, clock, start, end, starts) => {
    vi.setSystemTime(Date.parse(clock));
    const newest = Math.floor(Date.parse(clock) / QUARTER) * QUARTER;
    const rain = fakeRain(async () => STEADY.map(({ value }, i) => ({ timeMs: newest - i * QUARTER, value })));
    expect((await build(rain, { start, end })) !== '').toBe(starts);
    expect(rain.getStations).toHaveBeenCalledTimes(starts ? 1 : 0);
  });
});

describe('failures', () => {
  const failing = (logged: boolean) => async (): Promise<never> => {
    const error = new Error('Environment Agency rainfall request timed out');
    if (logged) markLogged(error);
    throw error;
  };
  const WARN = ['English rain section omitted', { service: 'EnvironmentAgencyRain', reason: 'section', errorClass: 'Error' }];

  it.each([[true, []], [false, [WARN]]])('of the list, logged by the service: %s', async (logged, lines) => {
    const rain = fakeRain(undefined, failing(logged));
    expect(await build(rain)).toBe('');
    expect(warn.mock.calls).toEqual(lines);
    expect(info).not.toHaveBeenCalled();
  });

  it.each([[true, []], [false, [WARN]]])('of the first readings, logged by the service: %s: the second gauge is shown', async (logged, lines) => {
    const rain = fakeRain((ref) => (ref === '593321' ? failing(logged)() : Promise.resolve(STEADY)));
    expect(await build(rain)).toContain('at rain gauge 593362');
    expect(warn.mock.calls).toEqual(lines);
  });
});

describe('the wait of 6 seconds', () => {
  const EXPIRED = [['English rain section omitted: wait expired', { service: 'EnvironmentAgencyRain' }]];
  const unhandled = vi.fn();
  beforeEach(() => {
    vi.useRealTimers();
    vi.useFakeTimers({ now: NOW });
    unhandled.mockClear();
    process.on('unhandledRejection', unhandled);
  });
  afterEach(() => {
    process.off('unhandledRejection', unhandled);
  });
  const after = <T>(ms: number, answer: () => T): Promise<T> =>
    new Promise((resolve, reject) => {
      setTimeout(() => {
        try { resolve(answer()); } catch (error) { reject(error as Error); }
      }, ms);
    });
  /** The section's text, after a check that it settled at 6 s and not at 5.999 s. */
  const settledAt = async (work: Promise<string>): Promise<string> => {
    const done = vi.fn();
    void work.then(done);
    await vi.advanceTimersByTimeAsync(5_999);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toHaveBeenCalledTimes(1);
    const text = await work;
    await vi.advanceTimersByTimeAsync(60_000);
    return text;
  };

  it('a list that comes later starts no lookup and no readings', async () => {
    const rain = fakeRain(undefined, () => after(6_500, () => LIST));
    const { service, reverseCountry } = lookup(async () => 'gb');
    expect(await settledAt(build(rain, { code: '', nominatim: service }))).toBe('');
    expect(reverseCountry).not.toHaveBeenCalled();
    expect(rain.asked()).toEqual([]);
    expect(info.mock.calls).toEqual(EXPIRED);
    expect(warn).not.toHaveBeenCalled();
  });

  it('a list that comes later, at a place known to be in Great Britain: the readings of the nearest gauge only', async () => {
    const rain = fakeRain(async () => [], () => after(6_500, () => LIST));
    expect(await settledAt(build(rain))).toBe('');
    expect(rain.asked()).toEqual(['593321']);
    expect(info.mock.calls).toEqual(EXPIRED);
  });

  it('a list that fails later starts no readings', async () => {
    const rain = fakeRain(undefined, () => after(6_500, () => { throw new Error('late'); }));
    expect(await settledAt(build(rain))).toBe('');
    expect(rain.asked()).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
    expect(unhandled).not.toHaveBeenCalled();
  });

  it('readings that are empty later start no other gauge', async () => {
    const rain = fakeRain(() => after(6_500, () => []));
    expect(await settledAt(build(rain))).toBe('');
    expect(rain.asked()).toEqual(['593321']);
  });

  it('a text that would come after the limit is not shown, although the timer has not fired', async () => {
    let clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    expect(await build(fakeRain(async () => { clock = 6_000; return STEADY; }))).toBe('');
    expect(info.mock.calls).toEqual(EXPIRED);
  });

  /** The real service with requests that are answered by hand, by their place in the order sent. */
  function held() {
    const answers: Array<(answer: unknown) => void> = [];
    const get = vi.fn<(url: string) => Promise<unknown>>(() => new Promise((resolve) => { answers.push(resolve); }));
    vi.spyOn(axios, 'create').mockReturnValue({ get } as never);
    const service = new EaRainfallService();
    return {
      ask: () => buildEaRainSection(service, undefined, ...KESWICK, 'GB', YESTERDAY, YESTERDAY, METRIC_PREFERENCES),
      asked: () => get.mock.calls.map(([url]) => url.split('/stations')[1]),
      answer: async (index: number, data: unknown) => {
        answers[index]({ data, status: 200 });
        await vi.advanceTimersByTimeAsync(0);
      }
    };
  }
  /** The recorded rows under the number of the nearest gauge. */
  const NEAREST = JSON.parse(JSON.stringify(capture('readings-592860')).replaceAll('592860', '593321')) as unknown;

  describe('with the cache on', () => {
    const saved = CacheConfig.enabled;
    beforeEach(() => { (CacheConfig as { enabled: boolean }).enabled = true; });
    afterEach(() => { (CacheConfig as { enabled: boolean }).enabled = saved; });

    it('a slow source: two calls share each request and have no section, and the next call has it with none', async () => {
      const { ask, asked, answer: reply } = held();
      const both = Promise.all([ask(), ask()]);
      await vi.advanceTimersByTimeAsync(6_000);
      expect(await both).toEqual(['', '']);
      expect(asked()).toEqual(['']);
      await vi.advanceTimersByTimeAsync(4_000);
      await reply(0, capture('stations'));
      expect(asked()).toEqual(['', '/593321/readings']);
      await vi.advanceTimersByTimeAsync(16_400);
      await reply(1, NEAREST);

      expect(await ask()).toContain('37.6 mm at rain gauge 593321');
      expect(asked()).toHaveLength(2);
      expect(info.mock.calls).toEqual([...EXPIRED, ...EXPIRED]);
      expect(warn).not.toHaveBeenCalled();
    });

    it('kept rows are judged with the clock of the answer', async () => {
      const { ask, asked, answer: reply } = held();
      const first = ask();
      await reply(0, capture('stations'));
      vi.setSystemTime(NEWEST + 6 * 3_600_000 - 60_000);
      await reply(1, NEAREST);
      expect(await first).toContain('24 hours to about 02:15 UTC on 27 December 2026');
      vi.setSystemTime(NEWEST + 6 * 3_600_000 + 60_000);
      void ask();
      await vi.advanceTimersByTimeAsync(0);
      // Too old now, so the next gauge is asked.
      expect(asked()).toEqual(['', '/593321/readings', '/593362/readings']);
    });
  });

  it.each<[string, () => string, number]>([
    ['gives gb', () => 'gb', 0],
    ['fails', () => { throw new Error('down'); }, 1]
  ])('a lookup that %s later starts no readings', async (_name, answer, resolverLines) => {
    const rain = fakeRain();
    const { service } = lookup(() => after(6_500, answer));
    expect(await settledAt(build(rain, { code: '', nominatim: service }))).toBe('');
    expect(rain.asked()).toEqual([]);
    expect(info.mock.calls).toEqual(EXPIRED);
    // The resolver's own line (G244), and none from the section.
    expect(warn).toHaveBeenCalledTimes(resolverLines);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('English rain');
    expect(unhandled).not.toHaveBeenCalled();
  });

  it('readings that fail later start no other gauge and leave nothing unhandled', async () => {
    const rain = fakeRain(() => after(6_500, () => { throw new Error('late'); }));
    expect(await settledAt(build(rain))).toBe('');
    expect(rain.asked()).toEqual(['593321']);
    expect(info.mock.calls).toEqual(EXPIRED);
    expect(warn).not.toHaveBeenCalled();
    expect(unhandled).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Inside get_historical_weather
// ---------------------------------------------------------------------------

/** A model answer: an hourly one for up to 31 dates, else a daily one. */
function modelAnswer(startDate: string, endDate: string, useHourly: boolean): OpenMeteoHistoricalResponse {
  const dates: string[] = [];
  for (let ms = Date.parse(startDate); ms <= Date.parse(endDate); ms += 86_400_000) dates.push(new Date(ms).toISOString().slice(0, 10));
  const base = {
    latitude: 54.6, longitude: -3.1, generationtime_ms: 0.1, utc_offset_seconds: 0,
    timezone: 'Europe/London', timezone_abbreviation: 'GMT', elevation: 90
  };
  if (!useHourly) return { ...base, daily: { time: dates, temperature_2m_max: dates.map(() => 6), precipitation_sum: dates.map(() => 2) } } as OpenMeteoHistoricalResponse;
  const time = dates.flatMap((date) => Array.from({ length: 24 }, (_unused, hour) => `${date}T${String(hour).padStart(2, '0')}:00`));
  return { ...base, hourly: { time, temperature_2m: time.map(() => 4), precipitation: time.map(() => 0.3) } } as OpenMeteoHistoricalResponse;
}

const openMeteo = (fails = false) => ({
  getHistoricalWeather: async (_lat: number, _lon: number, start: string, end: string, hourly: boolean) => {
    if (fails) throw new ServiceUnavailableError('OpenMeteo');
    return modelAnswer(start, end, hourly);
  },
  getArchiveZone: async () => 'Europe/London',
  getWeatherDescription: () => 'WX'
}) as unknown as OpenMeteoService;

async function answer(args: Record<string, unknown>, rain?: Rain, fails = false, code: string | null = 'gb'): Promise<string> {
  const result = await handleGetHistoricalWeather(
    { latitude: KESWICK[0], longitude: KESWICK[1], start_date: YESTERDAY, end_date: YESTERDAY, units: 'metric', ...args },
    {} as NOAAService,
    openMeteo(fails),
    {} as LocationStore,
    {} as GeocodingService,
    undefined,
    undefined,
    undefined,
    lookup(async () => code).service,
    undefined,
    rain?.service
  );
  expect(result).not.toHaveProperty('isError');
  return result.content[0].text;
}

describe('in the answer of get_historical_weather', () => {
  it.each<[string, Record<string, unknown>, string, string]>([
    ['yesterday, hourly', {}, '# Historical Weather Observations (Hourly)', '37.6 mm'],
    ['one hour of it, imperial', { limit: 1, units: 'imperial' }, '# Historical Weather Observations (Hourly)', '1.48 in'],
    ['32 dates to yesterday, daily', { start_date: '2026-11-25' }, '# Historical Weather Data (Daily Summaries)', '37.6 mm']
  ])('%s: last, and the answer without it is an exact prefix', async (_name, args, heading, total) => {
    const without = await answer(args);
    expect(without.startsWith(heading)).toBe(true);
    const text = await answer(args, fakeRain());
    expect(text).toBe(without + section(total));
    expect(text).toMatch(/[^\n]\n\n## Measured rain nearby/);
  });

  it('nothing changes for an old range, another country and a failure', async () => {
    const down = async (): Promise<never> => { throw new Error('down'); };
    const old = { start_date: '2026-11-01', end_date: '2026-11-07' };
    const rain = fakeRain();
    expect(await answer(old, rain)).toBe(await answer(old));
    expect(rain.getStations).not.toHaveBeenCalled();
    expect(await answer({}, fakeRain(), false, 'fr')).toBe(await answer({}));
    expect(await answer({}, fakeRain(undefined, down))).toBe(await answer({}));
    expect(await answer({}, fakeRain(down))).toBe(await answer({}));
  });

  it('a failure of the main answer is the same error', async () => {
    const failure = async (rain?: Rain) => answer({}, rain, true).then(() => undefined, (e: unknown) => e as Error);
    const [plain, withRain] = [await failure(), await failure(fakeRain())];
    expect(plain).toBeInstanceOf(ServiceUnavailableError);
    expect(withRain).toBeInstanceOf(ServiceUnavailableError);
    expect(withRain?.message).toBe(plain?.message);
  });
});

describe('through the dispatch', () => {
  it('a saved place in England has the section with no country lookup', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'weather-mcp-ea-rain-'));
    const rain = fakeRain();
    vi.spyOn(EaRainfallService.prototype, 'getStations').mockImplementation(rain.service.getStations);
    vi.spyOn(EaRainfallService.prototype, 'getReadings').mockImplementation(rain.service.getReadings);
    const reverseCountry = vi.spyOn(NominatimService.prototype, 'reverseCountry').mockRejectedValue(new Error('not expected'));
    vi.spyOn(OpenMeteoService.prototype, 'getHistoricalWeather').mockImplementation(async (_lat, _lon, start, end, hourly) => modelAnswer(start, end, hourly === true));
    vi.spyOn(OpenMeteoService.prototype, 'getArchiveZone').mockResolvedValue('Europe/London');
    const store = new LocationStore(join(dir, 'locations.json'));
    store.set('lakes', {
      name: 'Keswick', latitude: KESWICK[0], longitude: KESWICK[1], timezone: 'Europe/London', country_code: 'GB'
    });
    const client = new Client({ name: 'historical-ea-rain-test', version: '0.0.0' });
    try {
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      await createWeatherServer({ locationStore: store }).connect(serverTransport);
      await client.connect(clientTransport);
      const result = await client.callTool({
        name: 'get_historical_weather',
        arguments: { location_name: 'lakes', start_date: YESTERDAY, end_date: YESTERDAY, units: 'metric' }
      });
      const text = (result.content as Array<{ text: string }>)[0].text;
      expect(text.endsWith(separateLines(section('37.6 mm')))).toBe(true);
      expect(result.isError).toBeUndefined();
      expect(reverseCountry).not.toHaveBeenCalled();
    } finally {
      await client.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
