/**
 * `get_current_conditions` waits 20 s at most for the snowpack section and 12 s for the drought line. Through
 * `handleGetCurrentConditions`, on the NOAA path, with stand-in sources and one fake clock for the timers,
 * `Date` and `performance.now`. The limits are written as literals on purpose: a changed constant must fail here.
 */
import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { readFileSync } from 'node:fs';
import type { AxiosAdapter } from 'axios';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import type { SnowpackSource } from '../../src/handlers/snowpackSection.js';
import { ServiceUnavailableError } from '../../src/errors/ApiError.js';
import { SnotelService } from '../../src/services/snotel.js';
import { UsdmService } from '../../src/services/usdm.js';
import { DROUGHT_LINE_WAIT_MS, parseUsdmCountyRows } from '../../src/utils/droughtMonitor.js';
import { logger } from '../../src/utils/logger.js';
import { SNOWPACK_SECTION_WAIT_MS, parseSnotelData, parseSnotelStations } from '../../src/utils/snowpack.js';

const text = (name: string): string => readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8');
const STATIONS_BODY: unknown = JSON.parse(text('snotel-stations-20261129.json'));
const DATA_BODY: unknown = JSON.parse(text('snotel-data-415-CO-20261129.json'));
const STATIONS = parseSnotelStations(STATIONS_BODY);
const COPPER = parseSnotelData(DATA_BODY, '415:CO:SNTL')!;

const CENSUS_BODY = text('census-geographies-chicago.json');
const DROUGHT_BODY = text('usdm-county-17031.json');
const COOK_ROWS = parseUsdmCountyRows(DROUGHT_BODY);

const BRECKENRIDGE = { latitude: 39.4817, longitude: -106.0384 };
const CHICAGO_FIRE = { latitude: 41.8781, longitude: -87.6298, include_fire_weather: true };
/** The day after the newest SNOTEL day of the fixture, six days after the newest drought map. */
const NOW_MS = Date.UTC(2026, 10, 30, 15);

const SNOW_HEADING = '\n## Mountain Snowpack (SNOTEL)\n';
const SNOW_EXPIRED = ['SNOTEL snowpack section omitted: wait expired', { service: 'SNOTEL' }];
const DROUGHT_TEXT = '**Drought (US Drought Monitor, map of 2026-11-24):** Cook County, IL';
const DROUGHT_EXPIRED = ['US Drought Monitor line omitted: wait expired', { service: 'USDM' }];

let info: MockInstance;
let warn: MockInstance;

beforeEach(() => {
  info = vi.spyOn(logger, 'info').mockImplementation(() => {});
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function startClock(): void {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] });
  vi.setSystemTime(NOW_MS);
}

const after = <T>(ms: number, value: T) => (): Promise<T> => new Promise((resolve) => setTimeout(() => resolve(value), ms));
const never = (): Promise<never> => new Promise(() => {});

function noaaFake() {
  const metres = (value: number) => ({ unitCode: 'wmoUnit:m', value });
  const station = 'https://api.weather.gov/stations/KLXV';
  return {
    getStations: async () => ({
      features: [{ properties: { '@id': station, stationIdentifier: 'KLXV', name: 'Leadville', timeZone: 'America/Denver', elevation: metres(3026) } }]
    }),
    getLatestObservation: async () => ({
      properties: {
        station,
        timestamp: new Date(NOW_MS - 30 * 60_000).toISOString(),
        textDescription: 'Clear',
        elevation: metres(3026),
        temperature: { unitCode: 'wmoUnit:degC', value: -2 },
        relativeHumidity: { unitCode: 'wmoUnit:percent', value: 50 }
      }
    }),
    getGridpointDataByCoordinates: async (): Promise<never> => { throw new Error('not needed'); }
  };
}

interface Sources {
  snotel?: SnowpackSource;
  usdm?: object;
  noaa?: object;
}

/** The whole answer, and the fake time at which it came (`undefined` while it is still pending). */
function start(args: Record<string, unknown>, { snotel, usdm, noaa = noaaFake() }: Sources) {
  const startedAt = Date.now();
  const call: { text?: string; error?: unknown; afterMs?: number } = {};
  void handleGetCurrentConditions(
    args,
    noaa as never,
    {} as never,
    { isAvailable: () => false } as never,
    {} as never,
    {} as never,
    undefined,
    {} as never,
    undefined,
    usdm as never,
    snotel
  )
    .then((result) => { call.text = result.content.map((block) => block.text).join('\n'); }, (error: unknown) => { call.error = error; })
    .finally(() => { call.afterMs = Date.now() - startedAt; });
  return call;
}

/** An answer that nothing holds up, to compare with. Its own log lines are cleared. */
async function plainAnswer(args: Record<string, unknown>, sources: Sources = {}): Promise<string> {
  const call = start(args, sources);
  await vi.advanceTimersByTimeAsync(0);
  info.mockClear();
  warn.mockClear();
  expect(call.text).toContain('# Current Weather Conditions');
  return call.text!;
}

it('the two limits are exactly 20 s and 12 s', () => {
  expect(SNOWPACK_SECTION_WAIT_MS).toBe(20_000);
  expect(DROUGHT_LINE_WAIT_MS).toBe(12_000);
});

describe('snowpack section', () => {
  beforeEach(startClock);

  it.each<[string, SnowpackSource]>([
    ['the site list never answers', { getStations: never, getSiteData: never }],
    ['the site list takes 8 s and the data never comes', { getStations: after(8_000, STATIONS), getSiteData: never }]
  ])('%s: the answer comes at 20 s, without the section', async (_name, snotel) => {
    const without = await plainAnswer(BRECKENRIDGE);
    const call = start(BRECKENRIDGE, { snotel });
    await vi.advanceTimersByTimeAsync(19_999);
    expect(call.afterMs).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(call).toEqual({ text: without, afterMs: 20_000 });
    expect(info.mock.calls).toEqual([SNOW_EXPIRED]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('two requests that end 1 ms before the limit: the section is shown, whole', async () => {
    const fast = await plainAnswer(BRECKENRIDGE, { snotel: { getStations: async () => STATIONS, getSiteData: async () => COPPER } });
    expect(fast).toContain(SNOW_HEADING);
    const call = start(BRECKENRIDGE, { snotel: { getStations: after(10_000, STATIONS), getSiteData: after(9_999, COPPER) } });
    await vi.advanceTimersByTimeAsync(19_999);
    expect(call).toEqual({ text: fast, afterMs: 19_999 });
    expect(info).not.toHaveBeenCalled();
  });

  it('an observation that fails while the site list hangs: the error comes at once', async () => {
    const failure = new ServiceUnavailableError('NOAA', 'NOAA API is currently unavailable');
    const noaa = { ...noaaFake(), getStations: async (): Promise<never> => { throw failure; } };
    const call = start(BRECKENRIDGE, { snotel: { getStations: never, getSiteData: never }, noaa });
    await vi.advanceTimersByTimeAsync(0);
    expect(call.error).toBe(failure);
    expect(call.afterMs).toBe(0);
  });
});

describe('drought line', () => {
  beforeEach(startClock);

  it.each<[string, object]>([
    ['the county never answers', { getCountyFips: never, getCountyRows: never }],
    ['the county takes 8 s and the map data never comes', { getCountyFips: after(8_000, '17031'), getCountyRows: never }]
  ])('%s: the answer comes at 12 s, without the line', async (_name, usdm) => {
    const without = await plainAnswer(CHICAGO_FIRE);
    expect(without).toContain('## Fire Weather');
    const call = start(CHICAGO_FIRE, { usdm });
    await vi.advanceTimersByTimeAsync(11_999);
    expect(call.afterMs).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(call).toEqual({ text: without, afterMs: 12_000 });
    expect(info.mock.calls).toEqual([DROUGHT_EXPIRED]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('two requests that end 1 ms before the limit: the line is shown, whole', async () => {
    const fast = await plainAnswer(CHICAGO_FIRE, { usdm: { getCountyFips: async () => '17031', getCountyRows: async () => COOK_ROWS } });
    expect(fast).toContain(DROUGHT_TEXT);
    const call = start(CHICAGO_FIRE, { usdm: { getCountyFips: after(6_000, '17031'), getCountyRows: after(5_999, COOK_ROWS) } });
    await vi.advanceTimersByTimeAsync(11_999);
    expect(call).toEqual({ text: fast, afterMs: 11_999 });
    expect(info).not.toHaveBeenCalled();
  });

  it('an observation that fails while the county hangs: the error comes at once', async () => {
    const failure = new ServiceUnavailableError('NOAA', 'NOAA API is currently unavailable');
    const noaa = { ...noaaFake(), getStations: async (): Promise<never> => { throw failure; } };
    const call = start(CHICAGO_FIRE, { usdm: { getCountyFips: never, getCountyRows: never }, noaa });
    await vi.advanceTimersByTimeAsync(0);
    expect(call.error).toBe(failure);
    expect(call.afterMs).toBe(0);
  });

  it('SNOTEL and the county both hang: the two waits run together, so the answer comes at 20 s, not 32 s', async () => {
    const args = { ...BRECKENRIDGE, include_fire_weather: true };
    const without = await plainAnswer(args);
    const call = start(args, {
      snotel: { getStations: never, getSiteData: never },
      usdm: { getCountyFips: never, getCountyRows: never }
    });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(call).toEqual({ text: without, afterMs: 20_000 });
    expect(info.mock.calls).toEqual(expect.arrayContaining([SNOW_EXPIRED, DROUGHT_EXPIRED]));
    expect(info).toHaveBeenCalledTimes(2);
  });
});

describe('a first answer that comes after the limit is kept for the next call', () => {
  /**
   * A transport that obeys the client's own time limit, so that a shorter one would lose the late answer. No answer
   * comes in 0 ms, so a request that the second call sends itself shows in its time.
   */
  const transport = (urls: string[], slow: string, bodies: Record<string, unknown>): AxiosAdapter => (config) =>
    new Promise((resolve, reject) => {
      const url = `${config.baseURL ?? ''}${config.url ?? ''}`;
      urls.push(url);
      const takes = url.includes(slow) ? 25_000 : 25;
      const limit = config.timeout ?? 0;
      if (limit > 0 && limit < takes) {
        setTimeout(() => reject(Object.assign(new Error('timeout'), { code: 'ECONNABORTED', isAxiosError: true })), limit);
        return;
      }
      const data = Object.entries(bodies).find(([part]) => url.includes(part))?.[1];
      setTimeout(() => resolve({ data, status: 200, statusText: 'OK', headers: {}, config }), takes);
    });
  type Client = { defaults: { adapter: AxiosAdapter } };

  it.each<[string, number, string, string, string, Record<string, unknown>, (urls: string[]) => Sources]>([
    ['the SNOTEL site list', 20_000, '/stations', '/data', SNOW_HEADING, BRECKENRIDGE, (urls) => {
      const service = new SnotelService();
      (service as unknown as { client: Client }).client.defaults.adapter =
        transport(urls, '/stations', { '/stations': STATIONS_BODY, '/data': DATA_BODY });
      return { snotel: service };
    }],
    ['the county of the drought line', 12_000, 'census.gov', 'unl.edu', DROUGHT_TEXT, CHICAGO_FIRE, (urls) => {
      const service = new UsdmService();
      const clients = service as unknown as { censusClient: Client; usdmClient: Client };
      const adapter = transport(urls, 'census.gov', { 'census.gov': CENSUS_BODY, 'unl.edu': DROUGHT_BODY });
      clients.censusClient.defaults.adapter = adapter;
      clients.usdmClient.defaults.adapter = adapter;
      return { usdm: service };
    }]
  ])('%s', async (_name, limitMs, slow, next, shown, args, build) => {
    const urls: string[] = [];
    // The service is built on the real clock: its cache has a clean-up timer.
    const sources = build(urls);
    startClock();

    const first = start(args, sources);
    await vi.advanceTimersByTimeAsync(limitMs);
    expect(first.afterMs).toBe(limitMs);
    expect(first.text).not.toContain(shown);
    // One second past the late answer, so that the request after it has its answer too.
    await vi.advanceTimersByTimeAsync(26_000 - limitMs);
    // The first call sent both requests, and went on with the second after its own answer had gone out.
    expect(urls).toEqual([expect.stringContaining(slow), expect.stringContaining(next)]);

    const second = start(args, sources);
    await vi.advanceTimersByTimeAsync(0);
    expect(second.afterMs).toBe(0);
    expect(second.text).toContain(shown);
    expect(urls).toHaveLength(2);
  });
});
