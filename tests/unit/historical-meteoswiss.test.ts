/**
 * The Swiss station section inside `get_historical_weather`: where it lands in the answer, when it
 * starts, which elevation it gets, what a failure or a point elsewhere leaves unchanged, and the
 * real dispatch.
 *
 * The handler rows use plain fakes. The baseline of each comparison is the nine-argument call, with
 * the Swedish section's services in place. The dispatch row drives the factory over
 * `InMemoryTransport` with its services stubbed at the prototype (G61, G158). The captures in
 * `tests/fixtures/meteoswiss/` (Windows-1252) and `tests/fixtures/smhi/` were made on 2026-12-16,
 * so the clock is pinned to 2026-12-16T13:00:00Z.
 *
 * `resolveObservedDaysSection` and `isInUS` are the real ones behind a spy. A row that replaces an
 * answer pins the order or the paths in the code: no real point is in both the US and Switzerland.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as realHop } from 'node:timers/promises';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'historical-meteoswiss-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
  process.env.CACHE_ENABLED = 'false';
});

vi.mock('../../src/handlers/observedDaysSection.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/handlers/observedDaysSection.js')>();
  return { ...actual, resolveObservedDaysSection: vi.fn(actual.resolveObservedDaysSection) };
});
vi.mock('../../src/utils/geography.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/utils/geography.js')>();
  return { ...actual, isInUS: vi.fn(actual.isInUS) };
});

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { DataNotFoundError, ServiceUnavailableError } from '../../src/errors/ApiError.js';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import { resolveObservedDaysSection } from '../../src/handlers/observedDaysSection.js';
import { clearServiceCaches, createWeatherServer } from '../../src/server/weatherServer.js';
import type { AcisService } from '../../src/services/acis.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { MeteoSwissService } from '../../src/services/meteoSwiss.js';
import type { NOAAService } from '../../src/services/noaa.js';
import { NominatimService } from '../../src/services/nominatim.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { SmhiService } from '../../src/services/smhi.js';
import type { OpenMeteoHistoricalResponse } from '../../src/types/openmeteo.js';
import { expectedDates, parseObservedDays, type AcisObservedCandidate } from '../../src/utils/acisObserved.js';
import { isInUS } from '../../src/utils/geography.js';
import { logger } from '../../src/utils/logger.js';
import { markLogged } from '../../src/utils/loggedFailure.js';
import {
  parseMeteoSwissFile,
  parseMeteoSwissInventory,
  parseMeteoSwissStations,
  type MeteoSwissFile,
  type MeteoSwissInventory,
  type MeteoSwissPeriod,
  type MeteoSwissStation
} from '../../src/utils/meteoSwissObserved.js';
import { parseSmhiFile, parseSmhiStationList, type SmhiElement, type SmhiPeriod } from '../../src/utils/smhiObserved.js';
import { nominatimWithMock } from '../helpers/nominatimFakes.js';

const NOW = Date.parse('2026-12-16T13:00:00.000Z');
const HEADING = '## Measured by MeteoSwiss stations (Switzerland)';
const SWEDISH = '## Measured by SMHI stations (Sweden)';
const OBSERVED = '## Observed at DENVER TEST (official daily record)';
const HOURLY = '# Historical Weather Observations (Hourly)';
const DAILY = '# Historical Weather Data (Daily Summaries)';

/** A place, with the elevation that the archive gives for it (null: the answer has none). */
interface Place {
  latitude: number;
  longitude: number;
  elevationM: number | null;
}
const BERN: Place = { latitude: 46.948, longitude: 7.447, elevationM: 554 };
const KONSTANZ: Place = { latitude: 47.6633, longitude: 9.1753, elevationM: 406 };
const COMO: Place = { latitude: 45.8081, longitude: 9.0852, elevationM: 216 };
const CHAMONIX: Place = { latitude: 45.9237, longitude: 6.8694, elevationM: 1041 };
const VADUZ: Place = { latitude: 47.141, longitude: 9.5215, elevationM: 464 };
const PARIS: Place = { latitude: 48.8566, longitude: 2.3522, elevationM: 38 };
const STOCKHOLM: Place = { latitude: 59.3293, longitude: 18.0686, elevationM: 20 };
const DENVER: Place = { latitude: 39.74, longitude: -104.99, elevationM: 1600 };

const DECEMBER = { start_date: '2026-12-01', end_date: '2026-12-05' };
/** Inside the NOAA path's seven days, for the rows that force that path. */
const RECENT = { start_date: '2026-12-11', end_date: '2026-12-14' };
const LISTS = ['stations', 'inventory'];

/** Real bytes, Windows-1252. Never read as UTF-8. */
const bytes = (name: string): Buffer => readFileSync(new URL(`../fixtures/meteoswiss/${name}`, import.meta.url));
const STATIONS = parseMeteoSwissStations(bytes('stations.csv'));
const INVENTORY = parseMeteoSwissInventory(bytes('inventory.csv'));
const BER_RECENT = parseMeteoSwissFile(bytes('ber-recent.csv'), 'BER');

interface SwissFake {
  calls: string[];
  getStations: () => Promise<MeteoSwissStation[]>;
  getInventory: () => Promise<MeteoSwissInventory>;
  getFile: (code: string, period: MeteoSwissPeriod) => Promise<MeteoSwissFile>;
}

/** Answers the saved bodies, and records each request. Bern's file of this year is the only file. */
function swissAnswering(): SwissFake {
  const calls: string[] = [];
  return {
    calls,
    getStations: async () => {
      calls.push('stations');
      return STATIONS;
    },
    getInventory: async () => {
      calls.push('inventory');
      return INVENTORY;
    },
    getFile: async (code, period) => {
      calls.push(`${code} ${period}`);
      if (code !== 'BER' || period !== 'recent') throw new Error(`unplanned file ${code} ${period}`);
      return BER_RECENT;
    }
  };
}

/** A failure the service logged, as each request failure of the real one is. */
function loggedFailure(): Promise<never> {
  const error = new Error('MeteoSwiss request timed out');
  markLogged(error);
  return Promise.reject(error);
}

const smhiBody = (name: string): string => readFileSync(new URL(`../fixtures/smhi/${name}`, import.meta.url), 'utf8');
const SMHI_PREFIX: Record<SmhiPeriod, string> = { 'corrected-archive': 'archive', 'latest-months': 'recent' };
const smhi = {
  getStations: async (element: 'high' | 'precip') =>
    parseSmhiStationList(JSON.parse(smhiBody(`stations-${element}.json`))),
  getFile: async (element: SmhiElement, station: number, period: SmhiPeriod) =>
    parseSmhiFile(smhiBody(`${SMHI_PREFIX[period]}-${element}-${station}.csv`), element, station)
} as unknown as SmhiService;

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

/** The model answer, only in the shape that was asked for. A null elevation leaves the key out. */
function modelAnswer(
  elevationM: number | null,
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
    ...(elevationM === null ? {} : { elevation: elevationM })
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
const answeringAt =
  (elevationM: number | null): MainLookup =>
  async (...args) =>
    modelAnswer(elevationM, ...args);

type Result = Awaited<ReturnType<typeof handleGetHistoricalWeather>>;
type Range = { start_date: string; end_date: string };

interface RunOptions {
  main?: MainLookup;
  noaa?: NOAAService;
  nominatim?: NominatimService;
}

/** Nine arguments without `swiss`, as the dispatch had before this section; ten with it. */
function run(
  place: Place,
  range: Range,
  country: string,
  swiss?: Omit<SwissFake, 'calls'>,
  { main = answeringAt(place.elevationM), noaa = {} as NOAAService, nominatim }: RunOptions = {}
): Promise<Result> {
  const nine = [
    { units: 'metric', latitude: place.latitude, longitude: place.longitude, ...range },
    noaa,
    { getHistoricalWeather: main, getWeatherDescription: () => 'WX' } as unknown as OpenMeteoService,
    {} as LocationStore,
    {} as GeocodingService,
    undefined,
    acis,
    smhi,
    nominatim ?? nominatimWithMock(async () => country).service
  ] as const;
  return swiss === undefined
    ? handleGetHistoricalWeather(...nine)
    : handleGetHistoricalWeather(...nine, swiss as unknown as MeteoSwissService);
}

function textOf(result: Result): string {
  expect(result.content).toHaveLength(1);
  return result.content[0]!.text;
}

const errorOf = (promise: Promise<Result>): Promise<unknown> =>
  promise.then(
    () => 'no error',
    (error: unknown) => error
  );

/** A promise that a row opens by hand. */
function gate(): { opened: Promise<void>; open: () => void } {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { opened, open };
}

async function settle(): Promise<void> {
  for (let hop = 0; hop < 4; hop++) await realHop();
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

describe('the Swiss section in the answer', () => {
  it.each([
    ['31 days: hourly model data, station rows', '2026-08-31', true, HOURLY, 31],
    ['32 days: daily model data, totals only', '2026-09-01', false, DAILY, 0],
    ['33 days: daily model data, totals only', '2026-09-02', false, DAILY, 0]
  ])('%s', async (_name, end_date, hourly, modelHeading, rows) => {
    // In summer time, as the dates asked for.
    vi.setSystemTime(new Date('2026-09-15T13:00:00Z'));
    const range = { start_date: '2026-08-01', end_date };
    const swiss = swissAnswering();
    const main = vi.fn(answeringAt(BERN.elevationM));
    const { service: nominatim, reverseCountry } = nominatimWithMock(async () => 'ch');
    const without = textOf(await run(BERN, range, 'ch'));
    const result = await run(BERN, range, 'ch', swiss, { main, nominatim });
    const text = textOf(result);

    expect(main.mock.calls.map((call) => call[4])).toEqual([hourly]);
    expect(without.startsWith(`${modelHeading}\n`)).toBe(true);
    expect(without).not.toContain(HEADING);
    expect(text.split(HEADING)).toHaveLength(2);
    // Cutting the section out gives the nine-argument text, byte for byte.
    const section = text.slice(text.indexOf(HEADING));
    expect(text.slice(0, text.indexOf(HEADING))).toBe(without);
    expect(text).toMatch(/[^\n]\n\n## Measured by MeteoSwiss stations \(Switzerland\)\n\n[^\n]/);
    expect(section.match(/^#/gm)).toHaveLength(1);
    expect(section).toContain('Bern / Zollikofen, 4.9 km from the point');
    expect(section.match(/^\| 2026-\d\d-\d\d \|/gm) ?? []).toHaveLength(rows);
    expect(section.includes('Daily rows are shown for ranges up to 31 days.')).toBe(rows === 0);
    expect(section).toContain('**Totals:** precipitation ');
    expect(result).not.toHaveProperty('isError');
    expect(swiss.calls).toEqual([...LISTS, 'BER recent']);
    expect(reverseCountry).toHaveBeenCalledTimes(1);
  });

  it('follows the observed-days section, and its file is asked for while that one still waits', async () => {
    const observed = gate();
    vi.mocked(resolveObservedDaysSection).mockImplementationOnce(async () => {
      await observed.opened;
      return '## Observed stub\n\n';
    });
    const swiss = swissAnswering();
    const pending = run(BERN, DECEMBER, 'ch', swiss);
    await settle();
    expect(swiss.calls).toEqual([...LISTS, 'BER recent']);
    observed.open();
    const text = textOf(await pending);
    expect(text.indexOf('## Observed stub')).toBeGreaterThan(0);
    expect(text.indexOf(HEADING)).toBeGreaterThan(text.indexOf('## Observed stub'));
  });
});

describe('an answer that does not change', () => {
  it('every MeteoSwiss call fails, or only the file does', async () => {
    const { getStations, getInventory } = swissAnswering();
    const baseline = textOf(await run(BERN, DECEMBER, 'ch'));
    expect(baseline).toContain(HOURLY);
    const failing = vi.fn(loggedFailure);
    for (const service of [
      { getStations: failing, getInventory: failing, getFile: failing },
      { getStations, getInventory: failing, getFile: failing },
      { getStations, getInventory, getFile: failing }
    ]) {
      const result = await run(BERN, DECEMBER, 'ch', service);
      expect(textOf(result)).toBe(baseline);
      expect(result).not.toHaveProperty('isError');
    }
    expect(failing).toHaveBeenCalledTimes(3);
  });

  it.each<[string, Place, string, string[], number, string]>([
    ['Konstanz: the lists and one lookup', KONSTANZ, 'de', LISTS, 1, HOURLY],
    ['Como: the lists and one lookup', COMO, 'it', LISTS, 1, HOURLY],
    ['Chamonix: the lists and one lookup', CHAMONIX, 'fr', LISTS, 1, HOURLY],
    ['Vaduz: the lists and one lookup', VADUZ, 'li', LISTS, 1, HOURLY],
    ['Paris: no request', PARIS, 'fr', [], 0, HOURLY],
    ['Stockholm: no request, and the Swedish section stays', STOCKHOLM, 'se', [], 1, SWEDISH],
    ['Denver: no request, and the observed section stays', DENVER, 'us', [], 0, OBSERVED]
  ])('%s', async (_name, place, country, calls, lookups, control) => {
    const swiss = swissAnswering();
    const { service: nominatim, reverseCountry } = nominatimWithMock(async () => country);
    const result = await run(place, DECEMBER, country, swiss, { nominatim });
    await settle();
    expect(textOf(result)).toBe(textOf(await run(place, DECEMBER, country)));
    expect(textOf(result)).toContain(control);
    expect(result).not.toHaveProperty('isError');
    expect(swiss.calls).toEqual(calls);
    expect(reverseCountry).toHaveBeenCalledTimes(lookups);
  });
});

describe('the elevation of the archive answer', () => {
  it.each<[string, number | null]>([
    ['no elevation', null],
    ['1,053 m, 500 m above the station', 1053]
  ])('%s: no file and no section', async (_name, elevationM) => {
    const place = { ...BERN, elevationM };
    const swiss = swissAnswering();
    const result = await run(place, DECEMBER, 'ch', swiss);
    await settle();
    expect(textOf(result)).toBe(textOf(await run(place, DECEMBER, 'ch')));
    expect(textOf(result)).toContain(HOURLY);
    expect(swiss.calls).not.toContain('BER recent');
    expect(swiss.calls[0]).toBe('stations');
  });

  it('two calls at once each use their own', async () => {
    const mains = gate();
    const at = (elevationM: number): MainLookup => async (...args) => {
      await mains.opened;
      return modelAnswer(elevationM, ...args);
    };
    const pending = [554, 1053, 554].map((elevationM) =>
      run(BERN, DECEMBER, 'ch', swissAnswering(), { main: at(elevationM) })
    );
    await settle();
    mains.open();
    const texts = (await Promise.all(pending)).map(textOf);
    expect(texts.map((text) => text.includes(HEADING))).toEqual([true, false, true]);
  });
});

describe('when the section starts and stops', () => {
  /** A fake whose first list waits for the gate. */
  function parkedList(): { swiss: SwissFake; list: ReturnType<typeof gate> } {
    const swiss = swissAnswering();
    const list = gate();
    const { getStations } = swiss;
    return { swiss: { ...swiss, getStations: () => getStations().then((s) => list.opened.then(() => s)) }, list };
  }

  it('a refused date gives the same error and no MeteoSwiss request', async () => {
    // The range has ended days in it, so a section started too early would ask for them.
    const range = { start_date: '2026-12-01', end_date: '2026-12-31' };
    const swiss = swissAnswering();
    const refused = (await errorOf(run(BERN, range, 'ch', swiss))) as Error;
    await settle();
    expect(refused.message).toMatch(/future/i);
    expect(refused).toEqual(await errorOf(run(BERN, range, 'ch')));
    expect(swiss.calls).toEqual([]);
  });

  it('a failed main lookup rejects at once with its own error, and no later request follows', async () => {
    // Every timer is faked and none is advanced, so only an immediate rejection can settle this.
    vi.useFakeTimers({ now: NOW });
    const { swiss, list } = parkedList();
    const { service: nominatim, reverseCountry } = nominatimWithMock(async () => 'ch');
    const failure = new ServiceUnavailableError('OpenMeteo', 'down');
    const main: MainLookup = () => Promise.reject(failure);
    expect(await errorOf(run(BERN, DECEMBER, 'ch', swiss, { main, nominatim }))).toBe(failure);
    list.open();
    await settle();
    expect(swiss.calls).toEqual(['stations']);
    expect(reverseCountry).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('an archive answer with an elevation and no data also stops it', async () => {
    const { swiss, list } = parkedList();
    const main: MainLookup = async () => ({ elevation: 554 }) as OpenMeteoHistoricalResponse;
    const error = await errorOf(run(BERN, DECEMBER, 'ch', swiss, { main }));
    list.open();
    await settle();
    expect(error).toEqual(await errorOf(run(BERN, DECEMBER, 'ch', undefined, { main })));
    expect((error as Error).message).toBe('Unable to retrieve historical data: No weather data available in response');
    expect(swiss.calls).toEqual(['stations']);
  });

  it('an answer with no elevation does not wait for it, and no later request follows', async () => {
    const place = { ...BERN, elevationM: null };
    const { swiss, list } = parkedList();
    const text = textOf(await run(place, DECEMBER, 'ch', swiss));
    list.open();
    await settle();
    expect(text).toBe(textOf(await run(place, DECEMBER, 'ch')));
    expect(swiss.calls).toEqual(['stations']);
  });

  it('the main request and the first list request both start before either settles', async () => {
    const started: string[] = [];
    const mainGate = gate();
    const { swiss, list } = parkedList();
    const main: MainLookup = async (...args) => {
      started.push('main');
      await mainGate.opened;
      return modelAnswer(BERN.elevationM, ...args);
    };
    const pending = run(BERN, DECEMBER, 'ch', swiss, { main });
    await settle();
    expect(started).toEqual(['main']);
    expect(swiss.calls).toEqual(['stations']);
    mainGate.open();
    list.open();
    expect(textOf(await pending)).toContain(HEADING);
  });

  describe('on the NOAA path, forced at Bern', () => {
    // Only main() reads this answer: the observed section is replaced, so the one `true` is its.
    beforeEach(() => {
      vi.mocked(resolveObservedDaysSection).mockResolvedValueOnce('');
      vi.mocked(isInUS).mockReturnValueOnce(true);
    });
    const observation = { properties: { timestamp: '2026-12-14T12:00:00Z' } };

    it.each([
      ['no observations', [], 'No historical observations found'],
      ['one observation', [observation], '**Data source:** NOAA Real-time API']
    ])('%s: no elevation, so it stops at once with no section', async (_name, features, shown) => {
      const { swiss, list } = parkedList();
      const noaa = { getHistoricalObservations: async () => ({ features }) } as unknown as NOAAService;
      const text = textOf(await run(BERN, RECENT, 'ch', swiss, { noaa }));
      list.open();
      await settle();
      expect(text).toContain(shown);
      expect(text).not.toContain(HEADING);
      expect(swiss.calls).toEqual(['stations']);
    });

    it('a refusal that falls back to the archive has its elevation, so the section shows', async () => {
      const refusal = new DataNotFoundError('NOAA', 'not covered');
      const noaa = { getHistoricalObservations: () => Promise.reject(refusal) } as unknown as NOAAService;
      const text = textOf(await run(BERN, RECENT, 'ch', swissAnswering(), { noaa }));
      expect(text).toContain('NOAA does not cover this location');
      expect(text).toContain(HEADING);
    });

    it('a NOAA failure that propagates stops it', async () => {
      const { swiss, list } = parkedList();
      const failure = new ServiceUnavailableError('NOAA', 'down');
      const noaa = { getHistoricalObservations: () => Promise.reject(failure) } as unknown as NOAAService;
      expect(await errorOf(run(BERN, RECENT, 'ch', swiss, { noaa }))).toBe(failure);
      list.open();
      await settle();
      expect(swiss.calls).toEqual(['stations']);
    });
  });
});

describe('through the dispatch', () => {
  it('get_historical_weather at Bern shows the section', async () => {
    clearServiceCaches();
    const dir = mkdtempSync(join(tmpdir(), 'weather-mcp-historical-meteoswiss-'));
    const swiss = swissAnswering();
    vi.spyOn(MeteoSwissService.prototype, 'getStations').mockImplementation(swiss.getStations);
    vi.spyOn(MeteoSwissService.prototype, 'getInventory').mockImplementation(swiss.getInventory);
    vi.spyOn(MeteoSwissService.prototype, 'getFile').mockImplementation(swiss.getFile);
    const reverseCountry = vi.spyOn(NominatimService.prototype, 'reverseCountry').mockResolvedValue('ch');
    vi.spyOn(OpenMeteoService.prototype, 'getHistoricalWeather').mockImplementation(
      async (latitude, longitude, startDate, endDate, useHourly) =>
        modelAnswer(BERN.elevationM, latitude, longitude, startDate, endDate, useHourly === true)
    );
    const client = new Client({ name: 'historical-meteoswiss-test', version: '0.0.0' });
    try {
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const server = createWeatherServer({ locationStore: new LocationStore(join(dir, 'locations.json')) });
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      const result = await client.callTool({
        name: 'get_historical_weather',
        arguments: { latitude: BERN.latitude, longitude: BERN.longitude, ...DECEMBER }
      });
      const text = (result.content as Array<{ text: string }>)[0]!.text;
      expect(text).toContain(HOURLY);
      expect(text).toContain(HEADING);
      expect(text.lastIndexOf('\n## ')).toBe(text.indexOf(HEADING) - 1);
      expect(result.isError).toBeUndefined();
      expect(swiss.calls).toEqual([...LISTS, 'BER recent']);
      expect(reverseCountry).toHaveBeenCalledTimes(1);
    } finally {
      await client.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
