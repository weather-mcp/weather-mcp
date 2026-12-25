/**
 * `get_current_conditions` does not wait longer than 12 s for a slow US garnish source. Through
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
import { logger } from '../../src/utils/logger.js';
import { parseSnotelData, parseSnotelStations } from '../../src/utils/snowpack.js';

const text = (name: string): string => readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8');
const STATIONS_BODY: unknown = JSON.parse(text('snotel-stations-20261129.json'));
const DATA_BODY: unknown = JSON.parse(text('snotel-data-415-CO-20261129.json'));
const STATIONS = parseSnotelStations(STATIONS_BODY);
const COPPER = parseSnotelData(DATA_BODY, '415:CO:SNTL')!;

const BRECKENRIDGE = { latitude: 39.4817, longitude: -106.0384 };
/** The day after the newest SNOTEL day of the fixture. */
const NOW_MS = Date.UTC(2026, 10, 30, 15);

const SNOW_HEADING = '\n## Mountain Snowpack (SNOTEL)\n';
const SNOW_EXPIRED = ['SNOTEL snowpack section omitted: wait expired', { service: 'SNOTEL' }];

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

describe('snowpack section', () => {
  beforeEach(startClock);

  it.each<[string, SnowpackSource]>([
    ['the site list never answers', { getStations: never, getSiteData: never }],
    ['the site list takes 8 s and the data never comes', { getStations: after(8_000, STATIONS), getSiteData: never }]
  ])('%s: the answer comes at 12 s, without the section', async (_name, snotel) => {
    const without = await plainAnswer(BRECKENRIDGE);
    const call = start(BRECKENRIDGE, { snotel });
    await vi.advanceTimersByTimeAsync(11_999);
    expect(call.afterMs).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(call).toEqual({ text: without, afterMs: 12_000 });
    expect(info.mock.calls).toEqual([SNOW_EXPIRED]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('two requests that end 1 ms before the limit: the section is shown, whole', async () => {
    const fast = await plainAnswer(BRECKENRIDGE, { snotel: { getStations: async () => STATIONS, getSiteData: async () => COPPER } });
    expect(fast).toContain(SNOW_HEADING);
    const call = start(BRECKENRIDGE, { snotel: { getStations: after(6_000, STATIONS), getSiteData: after(5_999, COPPER) } });
    await vi.advanceTimersByTimeAsync(11_999);
    expect(call).toEqual({ text: fast, afterMs: 11_999 });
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

it('a site list that comes after the limit is kept: the next call asks for no list and shows the section', async () => {
  const service = new SnotelService();
  const paths: Array<string | undefined> = [];
  // A transport that obeys the client's own time limit, so that a shorter one would lose the late list.
  const adapter: AxiosAdapter = (config) =>
    new Promise((resolve, reject) => {
      paths.push(config.url);
      const isList = config.url === '/stations';
      const takes = isList ? 20_000 : 0;
      const limit = config.timeout ?? 0;
      if (limit > 0 && limit < takes) {
        setTimeout(() => reject(Object.assign(new Error('timeout'), { code: 'ECONNABORTED', isAxiosError: true })), limit);
        return;
      }
      setTimeout(() => resolve({ data: isList ? STATIONS_BODY : DATA_BODY, status: 200, statusText: 'OK', headers: {}, config }), takes);
    });
  (service as unknown as { client: { defaults: { adapter: AxiosAdapter } } }).client.defaults.adapter = adapter;
  startClock();

  const first = start(BRECKENRIDGE, { snotel: service });
  await vi.advanceTimersByTimeAsync(12_000);
  expect(first.afterMs).toBe(12_000);
  expect(first.text).not.toContain(SNOW_HEADING);
  await vi.advanceTimersByTimeAsync(9_000);

  const second = start(BRECKENRIDGE, { snotel: service });
  await vi.advanceTimersByTimeAsync(0);
  expect(second.afterMs).toBe(0);
  expect(second.text).toContain(SNOW_HEADING);
  expect(paths.filter((path) => path === '/stations')).toHaveLength(1);
});
