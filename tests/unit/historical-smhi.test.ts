/**
 * The Swedish station section inside `get_historical_weather`: where it lands in the answer, when
 * it starts, what a failure or a point elsewhere leaves unchanged, and the real dispatch.
 *
 * The handler rows use plain fakes. The dispatch row drives the factory over `InMemoryTransport`
 * with its services stubbed at the prototype (G61, G158). The captures in `tests/fixtures/smhi/`
 * were made early on 2026-12-16, so the clock is pinned to 2026-12-16T09:00:00Z.
 *
 * `resolveObservedDaysSection` is the real one behind a spy. One row replaces its answer, because
 * no real point is in both the US and Sweden: that row pins the order in the code, not a live answer.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as realHop } from 'node:timers/promises';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'historical-smhi-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
  process.env.CACHE_ENABLED = 'false';
});

vi.mock('../../src/handlers/observedDaysSection.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/handlers/observedDaysSection.js')>();
  return { ...actual, resolveObservedDaysSection: vi.fn(actual.resolveObservedDaysSection) };
});

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ServiceUnavailableError } from '../../src/errors/ApiError.js';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import { resolveObservedDaysSection } from '../../src/handlers/observedDaysSection.js';
import { clearServiceCaches, createWeatherServer } from '../../src/server/weatherServer.js';
import type { AcisService } from '../../src/services/acis.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import { LocationStore } from '../../src/services/locationStore.js';
import type { NOAAService } from '../../src/services/noaa.js';
import { NominatimService } from '../../src/services/nominatim.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { SmhiService, type SmhiListElement } from '../../src/services/smhi.js';
import type { OpenMeteoHistoricalResponse } from '../../src/types/openmeteo.js';
import { expectedDates, parseObservedDays, type AcisObservedCandidate } from '../../src/utils/acisObserved.js';
import { logger } from '../../src/utils/logger.js';
import { markLogged } from '../../src/utils/loggedFailure.js';
import {
  parseSmhiFile,
  parseSmhiStationList,
  type SmhiElement,
  type SmhiFile,
  type SmhiPeriod,
  type SmhiStation
} from '../../src/utils/smhiObserved.js';
import { nominatimWithMock } from '../helpers/nominatimFakes.js';

const NOW = Date.parse('2026-12-16T09:00:00.000Z');
const HEADING = '## Measured by SMHI stations (Sweden)';
const HOURLY = '# Historical Weather Observations (Hourly)';
const DAILY = '# Historical Weather Data (Daily Summaries)';
const OBSERVED = '## Observed at DENVER TEST (official daily record)';
/** The last line of the section, so a row can say that the section ends the answer. */
const SOURCE_LINE =
  '*Source: SMHI, CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). This server chose the stations and days and converted the units.*';

type Point = { latitude: number; longitude: number };
const STOCKHOLM: Point = { latitude: 59.3293, longitude: 18.0686 };
const HELSINGOR: Point = { latitude: 56.0361, longitude: 12.6136 };
const COPENHAGEN: Point = { latitude: 55.6761, longitude: 12.5683 };
const PARIS: Point = { latitude: 48.8566, longitude: 2.3522 };
const DENVER: Point = { latitude: 39.74, longitude: -104.99 };

const DECEMBER = { start_date: '2026-12-01', end_date: '2026-12-05' };
const LIST_CALLS = ['list high', 'list precip'];

const read = (name: string): string => readFileSync(new URL(`../fixtures/smhi/${name}`, import.meta.url), 'utf8');
const LISTS: Record<SmhiListElement, SmhiStation[]> = {
  high: parseSmhiStationList(JSON.parse(read('stations-high.json'))),
  precip: parseSmhiStationList(JSON.parse(read('stations-precip.json')))
};
const PREFIX: Record<SmhiPeriod, string> = { 'corrected-archive': 'archive', 'latest-months': 'recent' };
const capture = (element: SmhiElement, station: number, period: SmhiPeriod): SmhiFile =>
  parseSmhiFile(read(`${PREFIX[period]}-${element}-${station}.csv`), element, station);

interface SmhiFake {
  calls: string[];
  getStations: (element: SmhiListElement) => Promise<SmhiStation[]>;
  getFile: (element: SmhiElement, station: number, period: SmhiPeriod) => Promise<SmhiFile | null>;
}

/** Answers the saved bodies, and records each request. */
function smhiAnswering(): SmhiFake {
  const calls: string[] = [];
  return {
    calls,
    getStations: async (element) => {
      calls.push(`list ${element}`);
      return LISTS[element];
    },
    getFile: async (element, station, period) => {
      calls.push(`${element} ${station} ${period}`);
      return capture(element, station, period);
    }
  };
}

/** A failure the service logged, as each request failure of the real one is. */
function loggedFailure(): Promise<never> {
  const error = new Error('SMHI request timed out');
  markLogged(error);
  return Promise.reject(error);
}

/** The model answer in the shape that was asked for, with one value a day or 24 an hour. */
function modelAnswer(
  latitude: number,
  longitude: number,
  startDate: string,
  endDate: string,
  useHourly: boolean
): OpenMeteoHistoricalResponse {
  const dates = expectedDates(startDate, endDate);
  const base = {
    latitude,
    longitude,
    generationtime_ms: 0.1,
    utc_offset_seconds: 0,
    timezone: 'UTC',
    timezone_abbreviation: 'UTC',
    elevation: 20
  };
  if (!useHourly) {
    return {
      ...base,
      daily: { time: dates, temperature_2m_max: dates.map(() => 6), temperature_2m_min: dates.map(() => 1) }
    } as OpenMeteoHistoricalResponse;
  }
  const time = dates.flatMap((date) =>
    Array.from({ length: 24 }, (_, hour) => `${date}T${String(hour).padStart(2, '0')}:00`)
  );
  return { ...base, hourly: { time, temperature_2m: time.map(() => 4) } } as OpenMeteoHistoricalResponse;
}

type MainLookup = (
  latitude: number,
  longitude: number,
  startDate: string,
  endDate: string,
  useHourly: boolean
) => Promise<OpenMeteoHistoricalResponse>;
const answering: MainLookup = async (...args) => modelAnswer(...args);

const denverStation: AcisObservedCandidate = {
  sid: '053005 2',
  name: 'DENVER TEST',
  latitude: 39.76,
  longitude: -104.99,
  tempCount: 5,
  precipCount: 5
};
const acis = {
  findObservedStations: async () => [denverStation],
  getObservedDays: async () =>
    parseObservedDays(
      { data: expectedDates(DECEMBER.start_date, DECEMBER.end_date).map((day) => [day, '50', '20', '0.10', '0.0', '0']) },
      DECEMBER.start_date,
      DECEMBER.end_date
    )
} as unknown as AcisService;

type Result = Awaited<ReturnType<typeof handleGetHistoricalWeather>>;

/** Seven arguments without `smhi`, as every caller before this section; nine with it. */
function run(
  args: Record<string, unknown>,
  smhi?: { service: Pick<SmhiFake, 'getStations' | 'getFile'>; nominatim: NominatimService },
  main: MainLookup = answering,
  store: LocationStore = {} as LocationStore
): Promise<Result> {
  const seven = [
    { units: 'metric', ...args },
    {} as NOAAService,
    { getHistoricalWeather: main, getWeatherDescription: () => 'WX' } as unknown as OpenMeteoService,
    store,
    {} as GeocodingService,
    undefined,
    acis
  ] as const;
  return smhi === undefined
    ? handleGetHistoricalWeather(...seven)
    : handleGetHistoricalWeather(...seven, smhi.service as SmhiService, smhi.nominatim);
}

function textOf(result: Result): string {
  expect(result.content).toHaveLength(1);
  return result.content[0]!.text;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the Swedish section in the answer', () => {
  it.each([
    ['31 days: hourly model data, station rows', '2026-08-31', HOURLY, 31],
    ['32 days: daily model data, totals only', '2026-09-01', DAILY, 0],
    ['33 days: daily model data, totals only', '2026-09-02', DAILY, 0]
  ])('%s', async (_name, end_date, modelHeading, rows) => {
    // In summer time, as the dates asked for.
    vi.setSystemTime(new Date('2026-09-15T13:00:00Z'));
    const args = { ...STOCKHOLM, start_date: '2026-08-01', end_date };
    const smhi = smhiAnswering();
    const { service: nominatim, reverseCountry } = nominatimWithMock(async () => 'se');
    const without = textOf(await run(args));
    const result = await run(args, { service: smhi, nominatim });
    const text = textOf(result);

    expect(without.startsWith(`${modelHeading}\n`)).toBe(true);
    expect(without).not.toContain(HEADING);
    expect(text.split(HEADING)).toHaveLength(2);
    // Cutting the section out gives the seven-argument text, byte for byte.
    const section = text.slice(text.indexOf(HEADING));
    expect(text.slice(0, text.indexOf(HEADING))).toBe(without);
    expect(text).toMatch(/[^\n]\n\n## Measured by SMHI stations \(Sweden\)\n\n[^\n]/);
    expect(section.endsWith(SOURCE_LINE)).toBe(true);
    expect(section.match(/^\| 2026-\d\d-\d\d \|/gm) ?? []).toHaveLength(rows);
    expect(section.includes('Daily rows are shown for ranges up to 31 days.')).toBe(rows === 0);
    expect(section).toContain('**Totals:** precipitation ');
    expect(result).not.toHaveProperty('isError');
    expect(reverseCountry).toHaveBeenCalledTimes(1);
  });

  it('follows the observed-days section in the code, although no point has both', async () => {
    vi.mocked(resolveObservedDaysSection).mockResolvedValueOnce('## Observed stub\n\n');
    const { service: nominatim } = nominatimWithMock(async () => 'se');
    const text = textOf(await run({ ...STOCKHOLM, ...DECEMBER }, { service: smhiAnswering(), nominatim }));
    expect(text.indexOf('## Observed stub')).toBeGreaterThan(0);
    expect(text.indexOf(HEADING)).toBeGreaterThan(text.indexOf('## Observed stub'));
  });
});

describe('an answer that does not change', () => {
  it('every SMHI request fails', async () => {
    const calls: string[] = [];
    const failing = (name: string): Promise<never> => {
      calls.push(name);
      return loggedFailure();
    };
    const { service: nominatim } = nominatimWithMock(async () => 'se');
    const args = { ...STOCKHOLM, ...DECEMBER };
    for (const service of [
      { getStations: () => failing('list'), getFile: () => failing('file') },
      { getStations: smhiAnswering().getStations, getFile: () => failing('file') }
    ]) {
      const result = await run(args, { service, nominatim });
      expect(textOf(result)).toBe(textOf(await run(args)));
      expect(textOf(result)).toContain(HOURLY);
      expect(result).not.toHaveProperty('isError');
    }
    expect(calls).toEqual(['list', 'list', 'file', 'file']);
  });

  it.each<[string, Point, string, string[], number]>([
    ['Helsingør: two lists, one lookup, no file', HELSINGOR, 'dk', LIST_CALLS, 1],
    ['Copenhagen: two lists, no lookup', COPENHAGEN, 'dk', LIST_CALLS, 0],
    ['Paris: no request', PARIS, 'fr', [], 0],
    ['Denver: no request', DENVER, 'us', [], 0]
  ])('%s', async (_name, point, country, calls, lookups) => {
    const smhi = smhiAnswering();
    const { service: nominatim, reverseCountry } = nominatimWithMock(async () => country);
    const result = await run({ ...point, ...DECEMBER }, { service: smhi, nominatim });
    expect(textOf(result)).toBe(textOf(await run({ ...point, ...DECEMBER })));
    expect(textOf(result)).toContain(HOURLY);
    // The control: the observed section still renders where it belongs.
    expect(textOf(result).includes(OBSERVED)).toBe(point === DENVER);
    expect(result).not.toHaveProperty('isError');
    expect(smhi.calls).toEqual(calls);
    expect(reverseCountry).toHaveBeenCalledTimes(lookups);
  });

  it('a saved place in Denmark: its stored country ends the section before any request', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'weather-mcp-historical-smhi-'));
    try {
      const store = new LocationStore(join(dir, 'locations.json'));
      store.set('harbour', { name: 'Helsingør', ...HELSINGOR, country_code: 'DK' });
      const smhi = smhiAnswering();
      const { service: nominatim, reverseCountry } = nominatimWithMock(async () => 'se');
      const text = textOf(
        await run({ location_name: 'harbour', ...DECEMBER }, { service: smhi, nominatim }, answering, store)
      );
      expect(text).toContain(HOURLY);
      expect(text).not.toContain(HEADING);
      expect(smhi.calls).toEqual([]);
      expect(reverseCountry).not.toHaveBeenCalled();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('when the section starts', () => {
  it('a refused date gives the same error and no SMHI request', async () => {
    // The range has ended days in it, so a section started too early would ask for them.
    const args = { ...STOCKHOLM, start_date: '2026-12-01', end_date: '2026-12-31' };
    const smhi = smhiAnswering();
    const { service: nominatim } = nominatimWithMock(async () => 'se');
    const messageOf = (promise: Promise<Result>): Promise<string> =>
      promise.then(
        () => 'no refusal',
        (error: unknown) => (error as Error).message
      );
    const refused = await messageOf(run(args, { service: smhi, nominatim }));
    await realHop();
    expect(refused).toMatch(/future/i);
    expect(refused).toBe(await messageOf(run(args)));
    expect(smhi.calls).toEqual([]);
  });

  it('a failed main lookup is not held up by an SMHI request that never settles', async () => {
    // Every timer is faked and none is advanced, so only an immediate rejection can settle this.
    vi.useFakeTimers({ now: NOW });
    const asked = vi.fn();
    const service = {
      getStations: () => {
        asked();
        return new Promise<never>(() => undefined);
      },
      getFile: () => new Promise<never>(() => undefined)
    };
    const { service: nominatim } = nominatimWithMock(async () => 'se');
    const failure = new ServiceUnavailableError('OpenMeteo', 'down');
    const main: MainLookup = () => Promise.reject(failure);
    await expect(run({ ...STOCKHOLM, ...DECEMBER }, { service, nominatim }, main)).rejects.toBe(failure);
    expect(asked).toHaveBeenCalledTimes(1);
    vi.clearAllTimers();
  });

  it('the main request and the first SMHI request both start before either settles', async () => {
    const started: string[] = [];
    let releaseMain!: () => void;
    let releaseList!: () => void;
    const mainGate = new Promise<void>((resolve) => (releaseMain = resolve));
    const listGate = new Promise<void>((resolve) => (releaseList = resolve));
    const smhi = smhiAnswering();
    const service = {
      ...smhi,
      getStations: async (element: SmhiListElement) => {
        started.push(`list ${element}`);
        await listGate;
        return LISTS[element];
      }
    };
    const main: MainLookup = async (...args) => {
      started.push('main');
      await mainGate;
      return modelAnswer(...args);
    };
    const { service: nominatim } = nominatimWithMock(async () => 'se');
    const pending = run({ ...STOCKHOLM, ...DECEMBER }, { service, nominatim }, main);
    await realHop();
    expect([...started].sort()).toEqual(['list high', 'main']);
    releaseMain();
    releaseList();
    expect(textOf(await pending)).toContain(HEADING);
  });
});

describe('through the dispatch', () => {
  it('get_historical_weather at Stockholm shows the section', async () => {
    clearServiceCaches();
    const dir = mkdtempSync(join(tmpdir(), 'weather-mcp-historical-smhi-'));
    const smhi = smhiAnswering();
    vi.spyOn(SmhiService.prototype, 'getStations').mockImplementation(smhi.getStations);
    vi.spyOn(SmhiService.prototype, 'getFile').mockImplementation(smhi.getFile);
    const reverseCountry = vi.spyOn(NominatimService.prototype, 'reverseCountry').mockResolvedValue('se');
    vi.spyOn(OpenMeteoService.prototype, 'getHistoricalWeather').mockImplementation(
      async (latitude, longitude, startDate, endDate, useHourly) =>
        modelAnswer(latitude, longitude, startDate, endDate, useHourly === true)
    );
    const client = new Client({ name: 'historical-smhi-test', version: '0.0.0' });
    try {
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const server = createWeatherServer({ locationStore: new LocationStore(join(dir, 'locations.json')) });
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      const result = await client.callTool({
        name: 'get_historical_weather',
        arguments: { ...STOCKHOLM, ...DECEMBER }
      });
      const text = (result.content as Array<{ text: string }>)[0]!.text;
      expect(text).toContain(HOURLY);
      expect(text).toContain(HEADING);
      expect(text.endsWith(SOURCE_LINE)).toBe(true);
      expect(result.isError).toBeUndefined();
      expect(smhi.calls.slice(0, 2)).toEqual(LIST_CALLS);
      expect(smhi.calls).toHaveLength(5);
      expect(reverseCountry).toHaveBeenCalledTimes(1);
    } finally {
      await client.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
