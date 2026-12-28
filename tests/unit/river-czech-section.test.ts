/**
 * The Czech river gauge section (`src/handlers/czechGaugeSection.ts`): first on its own, then inside
 * `get_river_conditions` and through the MCP dispatch.
 *
 * Plain fakes stand in for `ChmiRiversService` and `NominatimService`. The files in `tests/fixtures/chmi-rivers/` were
 * recorded at NOW, so the clock is pinned to it (G67, G408); a station with no recorded file gets a made one, and the
 * tests that do so say it. Ordinary rows fake `Date` only; deadline rows fake every timer, after the services are built
 * (G133).
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import axios from 'axios';

// Pinned before the static imports below evaluate (G61). The cache stays on: the services of the dispatch are
// faked above their caches, and the dispatch row has a point of its own (G158).
vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all';
  process.env.CACHE_ENABLED = 'true';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'river-czech-section-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
});

// A section can start without calling its service, so its entry is seen too, with the real one behind it (G325).
const { entered } = vi.hoisted(() => ({ entered: vi.fn() }));
vi.mock('../../src/handlers/czechGaugeSection.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/handlers/czechGaugeSection.js')>();
  return {
    ...actual,
    fetchCzechGaugeSection: (...args: Parameters<typeof actual.fetchCzechGaugeSection>) => {
      entered();
      return actual.fetchCzechGaugeSection(...args);
    }
  };
});

import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { METRIC_PREFERENCES } from '../../src/config/units.js';
import { buildCzechGaugeSection, czechGaugeSectionText, fetchCzechGaugeSection } from '../../src/handlers/czechGaugeSection.js';
import { handleGetRiverConditions } from '../../src/handlers/riverConditionsHandler.js';
import { createWeatherServer } from '../../src/server/weatherServer.js';
import { ChmiRiversService } from '../../src/services/chmiRivers.js';
import type { EcccHydrometricService } from '../../src/services/ecccHydrometric.js';
import type { EnvironmentAgencyService } from '../../src/services/environmentAgency.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import { LocationStore } from '../../src/services/locationStore.js';
import type { NOAAService } from '../../src/services/noaa.js';
import { NominatimService } from '../../src/services/nominatim.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { PegelonlineService } from '../../src/services/pegelonline.js';
import type { OpenMeteoFloodResponse } from '../../src/types/openmeteo.js';
import { separateLines } from '../../src/utils/answerLines.js';
import {
  CHMI_RIVER_FILES_RESERVE_MS,
  CHMI_RIVER_FIRST_ROUND_MS,
  formatChmiRiverSection,
  nextStations,
  parseChmiRiverFile,
  parseChmiRiverStations,
  selectChmiGauges,
  type ChmiRiverFile,
  type ChmiRiverStation
} from '../../src/utils/chmiRivers.js';
import { markLogged } from '../../src/utils/loggedFailure.js';
import { logger } from '../../src/utils/logger.js';
import { CHMI_RIVER_NOW as NOW, PRAGUE, levelFile, riverFixture, riverId } from '../helpers/chmiRiverFixtures.js';
import { nominatimAnswering, nominatimWithMock } from '../helpers/nominatimFakes.js';

const MIN = 60_000;
const HOUR = 3_600_000;

type Point = readonly [latitude: number, longitude: number];
/** In Germany, with 14 Czech stations in reach. */
const ZITTAU: Point = [50.8961, 14.8072];
/** In Austria, with 3 in reach. */
const FREISTADT: Point = [48.5114, 14.5045];
/** In Germany and inside the Czech box, with none in reach. */
const DRESDEN: Point = [51.0504, 13.7373];

const LIST = parseChmiRiverStations(riverFixture('stations-cut'));
const RECORDED = ['200600', '200700', '201000'];
/** The recorded file, or a made one with a level of 50 cm read 20 minutes ago. */
const fileOf = (id: string): ChmiRiverFile => {
  const number = id.slice(8);
  return parseChmiRiverFile(RECORDED.includes(number) ? riverFixture(number) : levelFile(number, 50), id);
};
const deadFile = (id: string): ChmiRiverFile => parseChmiRiverFile(levelFile(id.slice(8), 50, 361), id);
const PRAGUE_FILES = new Map(RECORDED.map(number => [riverId(number), fileOf(riverId(number))]));
/** Whole texts are pinned in chmi-rivers.test.ts. */
const PRAGUE_SECTION = formatChmiRiverSection(
  selectChmiGauges(LIST, PRAGUE_FILES, ...PRAGUE, 3, NOW), METRIC_PREFERENCES, 'standard'
);
const CZECH = '## Measured River Gauges (Czechia)';
const GERMAN = '## Measured River Gauges (Germany)';
const EXPIRED = ['Czech river gauge section omitted: wait expired', { service: 'ChmiRivers' }];

function fakeRivers(
  readFile: (id: string) => Promise<ChmiRiverFile> = async id => fileOf(id),
  readList: () => Promise<ChmiRiverStation[]> = async () => LIST
) {
  const getStations = vi.fn(readList);
  const getReadings = vi.fn(readFile);
  return {
    service: { getStations, getReadings } as unknown as ChmiRiversService,
    getStations,
    getReadings,
    asked: () => getReadings.mock.calls.map(([id]) => id.slice(8))
  };
}

function never<T>(): Promise<T> {
  return new Promise<T>(() => undefined);
}

const loggedFailure = (): Error => {
  const error = new Error('Czech river readings request timed out');
  markLogged(error);
  return error;
};

/** One whole turn of the event loop, twice, so that every late handler has run. */
const settled = async (): Promise<void> => {
  for (let i = 0; i < 2; i++) await new Promise(resolve => setImmediate(resolve));
};

let warn: MockInstance;
let info: MockInstance;

beforeEach(() => {
  entered.mockClear();
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const build = (
  rivers: { service: ChmiRiversService },
  point: Point,
  country?: string,
  lookup?: ReturnType<typeof nominatimWithMock>,
  detail = 'standard'
): Promise<string> =>
  buildCzechGaugeSection(rivers.service, lookup?.service, point[0], point[1], country, METRIC_PREFERENCES, detail);
const headings = (text: string): string[] => text.match(/^### .*$/gm) ?? [];

describe('buildCzechGaugeSection: the routing', () => {
  it.each(['cz', 'CZ'])('Prague, %s: the list, three files, no lookup', async country => {
    const rivers = fakeRivers();
    const lookup = nominatimWithMock(async () => 'de');
    expect(await build(rivers, PRAGUE, country, lookup)).toBe(PRAGUE_SECTION);
    // Nothing about the place goes to the service but the numbers.
    expect(rivers.getStations.mock.calls).toEqual([[]]);
    expect(rivers.getReadings.mock.calls).toEqual(RECORDED.map(number => [riverId(number)]));
    expect(lookup.reverseCountry).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
  });

  it.each<[string, unknown]>([['no code', undefined], ['null', null], ['an empty code', ''], ['a code that is no text', 5]])(
    '%s in a saved place: one lookup, then the section',
    async (_name, country) => {
      const lookup = nominatimWithMock(async () => 'cz');
      expect(await build(fakeRivers(), PRAGUE, country as string | undefined, lookup)).toBe(PRAGUE_SECTION);
      expect(lookup.reverseCountry.mock.calls).toEqual([[...PRAGUE]]);
    }
  );

  it.each<[string, Point, string]>([
    ['Zittau, de', ZITTAU, 'de'],
    ['Freistadt, AT', FREISTADT, 'AT'],
    // A saved code and a far coordinate: the box decides first (G99).
    ['Berlin, cz', [52.52, 13.4], 'cz'],
    ['Vienna, cz', [48.21, 16.37], 'cz']
  ])('%s: no timer, no lookup, no request, no log', async (_name, point, country) => {
    const rivers = fakeRivers();
    const lookup = nominatimWithMock(async () => 'cz');
    const timer = vi.spyOn(globalThis, 'setTimeout');
    expect(await build(rivers, point, country, lookup)).toBe('');
    expect(timer).not.toHaveBeenCalled();
    expect(lookup.reverseCountry).not.toHaveBeenCalled();
    expect(rivers.getStations).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
  });

  it.each<[string, Point, string | null]>([
    ['Zittau', ZITTAU, 'de'], ['Freistadt', FREISTADT, 'at'], ['Zittau, no country', ZITTAU, null]
  ])('%s has Czech stations in reach, and only the country keeps the section away: no file is asked for', async (_name, point, answer) => {
    expect(await build(fakeRivers(), point, 'cz')).toContain(CZECH);
    const rivers = fakeRivers();
    const lookup = nominatimWithMock(async () => answer);
    expect(await build(rivers, point, undefined, lookup)).toBe('');
    expect(rivers.getStations).toHaveBeenCalledTimes(1);
    expect(lookup.reverseCountry).toHaveBeenCalledTimes(1);
    expect(rivers.getReadings).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
  });

  it('Dresden, no station in reach: the list is read, the country is not asked for, and nothing is said', async () => {
    const rivers = fakeRivers();
    const lookup = nominatimWithMock(async () => 'cz');
    expect(await build(rivers, DRESDEN, undefined, lookup)).toBe('');
    expect(rivers.getStations).toHaveBeenCalledTimes(1);
    expect(lookup.reverseCountry).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
  });

  it('a failed lookup, or no lookup service, is not Czechia', async () => {
    const lookup = nominatimWithMock(async () => {
      throw new Error('down');
    });
    const rivers = fakeRivers();
    expect(await build(rivers, PRAGUE, undefined, lookup)).toBe('');
    // The resolver's own line, and none of this section (G244).
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toContain('Reverse country lookup failed');
    expect(await build(rivers, PRAGUE)).toBe('');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(rivers.getReadings).not.toHaveBeenCalled();
  });

  it('a failed list: one warn with class and code only, and none when the service logged it', async () => {
    const failing = fakeRivers(undefined, async () => {
      throw Object.assign(new Error('Nusle at 50.07, 14.43'), { code: 'EBOOM' });
    });
    expect(await build(failing, PRAGUE, 'cz')).toBe('');
    expect(warn.mock.calls).toEqual([
      ['Czech river gauge section omitted', { service: 'ChmiRivers', reason: 'section', errorClass: 'Error', code: 'EBOOM' }]
    ]);
    warn.mockClear();
    expect(await build(fakeRivers(undefined, async () => { throw loggedFailure(); }), PRAGUE, 'cz')).toBe('');
    expect(warn).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
  });

  it('the text never throws: a fault in it is one warn and no section', () => {
    const broken = { stations: [null], files: new Map() } as never;
    expect(czechGaugeSectionText(broken, ...PRAGUE, METRIC_PREFERENCES, 'standard', NOW)).toBe('');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(czechGaugeSectionText(null, ...PRAGUE, METRIC_PREFERENCES, 'standard', NOW)).toBe('');
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('buildCzechGaugeSection: the files', () => {
  const numbers = (max: number, empty: string[] = []): string[] =>
    nextStations(LIST, ...PRAGUE, max, new Set(empty.map(riverId))).map(({ id }) => id.slice(8));

  it('one dead station: one more file, the next on the same river', async () => {
    const rivers = fakeRivers(async id => (id === riverId('200700') ? deadFile(id) : fileOf(id)));
    const text = await build(rivers, PRAGUE, 'cz');
    expect(rivers.asked()).toEqual([...RECORDED, '200900']);
    expect(headings(text)).toEqual([
      '### Botič, station Praha - Nusle', '### Vltava, station Praha - Na Františku', '### Rokytka, station Praha-Libeň'
    ]);
  });

  it('a failed file is replaced too, and the footer does not claim the nearest station (G349)', async () => {
    const rivers = fakeRivers(async id => {
      if (id === riverId('200700')) throw loggedFailure();
      return fileOf(id);
    });
    const text = await build(rivers, PRAGUE, 'cz');
    expect(rivers.asked()).toEqual([...RECORDED, '200900']);
    expect(text).toContain('### Vltava, station Praha - Na Františku\n- **Distance:** 2.2 km');
    expect(text).toContain('*Of the stations that could be read, the nearest with a recent reading');
    expect(text).toContain('A nearer station can be missing.');
    expect(warn).not.toHaveBeenCalled();
  });

  it('every station dead: six files, and never a third round', async () => {
    const rivers = fakeRivers(async id => deadFile(id));
    expect(await build(rivers, PRAGUE, 'cz')).toBe('');
    expect(rivers.asked()).toEqual([...RECORDED, ...numbers(3, RECORDED)]);
    expect(rivers.getReadings).toHaveBeenCalledTimes(6);
    expect(info).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it('full: six files and six rivers; with all dead twelve files', async () => {
    const rivers = fakeRivers();
    const text = await build(rivers, PRAGUE, 'cz', undefined, 'full');
    expect(rivers.asked()).toEqual(numbers(6));
    expect(headings(text)).toHaveLength(6);
    expect(text).toContain('within 25 km (at most 6).');
    const dead = fakeRivers(async id => deadFile(id));
    expect(await build(dead, PRAGUE, 'cz', undefined, 'full')).toBe('');
    expect(new Set(dead.asked()).size).toBe(12);
    expect(dead.getReadings).toHaveBeenCalledTimes(12);
  });

  it('every file fails: no section; one warn when nobody logged it', async () => {
    expect(await build(fakeRivers(async () => { throw loggedFailure(); }), PRAGUE, 'cz')).toBe('');
    expect(warn).not.toHaveBeenCalled();
    expect(await build(fakeRivers(async () => { throw new Error('0-203-1-200600'); }), PRAGUE, 'cz')).toBe('');
    expect(warn.mock.calls).toEqual([
      ['Czech river gauge section omitted', { service: 'ChmiRivers', reason: 'section', errorClass: 'Error' }]
    ]);
    expect(info).not.toHaveBeenCalled();
  });

  it('the files of a round are all open at the same time', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const rivers = fakeRivers(async id => {
      await gate;
      return fileOf(id);
    });
    const pending = build(rivers, PRAGUE, 'cz');
    await settled();
    expect(rivers.getReadings).toHaveBeenCalledTimes(3);
    release();
    expect(await pending).toBe(PRAGUE_SECTION);
  });

  it('the files of the second round are all open at the same time too', async () => {
    const releases: Array<() => void> = [];
    const rivers = fakeRivers(async id => {
      if (id === riverId('200600') || id === riverId('200700')) return deadFile(id);
      if (id !== riverId('201000')) await new Promise<void>(resolve => { releases.push(resolve); });
      return fileOf(id);
    });
    const pending = build(rivers, PRAGUE, 'cz');
    await settled();
    const open = releases.length;
    // A round that reads one after the other needs a release for each.
    while (releases.length > 0) {
      releases.shift()!();
      await settled();
    }
    expect(headings(await pending)).toHaveLength(3);
    expect(open).toBe(2);
    expect(rivers.getReadings).toHaveBeenCalledTimes(5);
  });

  it('a station whose row is 6 minutes ahead becomes showable later: still one block for its river', async () => {
    const rivers = fakeRivers(async id =>
      id === riverId('200700') ? parseChmiRiverFile(levelFile('200700', 89, -6), id) : fileOf(id));
    const parts = await fetchCzechGaugeSection(rivers.service, undefined, ...PRAGUE, 'cz', 'standard');
    const vltava = (nowMs: number): string[] =>
      headings(czechGaugeSectionText(parts, ...PRAGUE, METRIC_PREFERENCES, 'standard', nowMs)).filter(line => line.includes('Vltava'));
    expect(vltava(NOW)).toEqual(['### Vltava, station Praha - Na Františku']);
    expect(vltava(NOW + 2 * MIN)).toEqual(['### Vltava, station Praha - Výtoň']);
  });
});

describe('the wait of the Czech section', () => {
  it.each(['list', 'country', 'files'])('parked at the %s: no section at 6,000 ms, not before', async parked => {
    const rivers = fakeRivers(parked === 'files' ? () => never() : undefined, parked === 'list' ? () => never() : undefined);
    const lookup = nominatimWithMock(parked === 'country' ? () => never() : async () => 'cz');
    vi.useFakeTimers({ now: NOW });
    let answer: unknown = 'pending';
    void fetchCzechGaugeSection(rivers.service, lookup.service, ...PRAGUE, undefined, 'standard').then(parts => { answer = parts; });
    await vi.advanceTimersByTimeAsync(5_999);
    expect(answer).toBe('pending');
    await vi.advanceTimersByTimeAsync(1);
    expect(answer).toBeNull();
    expect(info.mock.calls).toEqual([EXPIRED]);
    expect(vi.getTimerCount()).toBe(0);
  });

  // No timer fires here: each fake moves the clock, as synchronous work does (G293).
  it.each<[string, number, number, number, boolean]>([
    ['list', 5_999, 1, 4, true],
    ['list', 6_000, 0, 0, false],
    ['country', 5_999, 1, 4, true],
    ['country', 6_000, 1, 0, false],
    // The dead station of round one leads to a fourth file.
    ['200600', 5_999, 1, 4, true],
    ['200600', 6_000, 1, 3, false],
    ['200900', 5_999, 1, 4, true],
    ['200900', 6_000, 1, 4, false]
  ])('the step %s takes %i ms: %i lookups, %i files, section %s', async (step, takes, lookups, files, shown) => {
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const pass = (name: string): void => {
      if (name === step) now += takes;
    };
    const lookup = nominatimWithMock(async () => { pass('country'); return 'cz'; });
    const rivers = fakeRivers(
      // The clock moves as the file arrives, when the whole round has started.
      async id => { await Promise.resolve(); pass(id.slice(8)); return id === riverId('200700') ? deadFile(id) : fileOf(id); },
      async () => { pass('list'); return LIST; }
    );
    const parts = await fetchCzechGaugeSection(rivers.service, lookup.service, ...PRAGUE, undefined, 'standard');
    expect(parts !== null).toBe(shown);
    expect(lookup.reverseCountry).toHaveBeenCalledTimes(lookups);
    expect(rivers.getReadings).toHaveBeenCalledTimes(files);
    expect(info.mock.calls).toEqual(shown ? [] : [EXPIRED]);
  });

  it('a complete first round that ends at the limit is not shown', async () => {
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const rivers = fakeRivers(async id => {
      if (id === riverId('201000')) now += 6_000;
      return fileOf(id);
    });
    expect(await fetchCzechGaugeSection(rivers.service, undefined, ...PRAGUE, 'cz', 'standard')).toBeNull();
    expect(rivers.getReadings).toHaveBeenCalledTimes(3);
    expect(info.mock.calls).toEqual([EXPIRED]);
  });

  // The search for a reading runs with no wait in it, so no answer from the network shows that the limit went by.
  it.each<[number, boolean, number, boolean]>([
    [5_999, false, 6, true],
    [6_000, false, 3, false],
    [5_999, true, 3, true],
    [6_000, true, 3, false]
  ])('the clock reaches %i ms while the files are looked through (a reading in them: %s): %i files, section %s', async (limit, usable, files, shown) => {
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const rivers = fakeRivers(async () => ({
      level: {
        timeUnreadable: false,
        get rows() {
          now = limit;
          return usable ? [{ atMs: NOW, value: 42, affected: 0 }] : [];
        }
      }
    }));
    const parts = await fetchCzechGaugeSection(rivers.service, undefined, ...PRAGUE, 'cz', 'standard');
    expect(parts !== null).toBe(shown);
    expect(rivers.getReadings).toHaveBeenCalledTimes(files);
    expect(info.mock.calls).toEqual(shown ? [] : [EXPIRED]);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([[1, 1], [2, 4]])('the limit passes as the first file of round %i is asked for: %i files, no more', async (_round, files) => {
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    let asked = 0;
    const rivers = fakeRivers(id => {
      if (++asked === files) now = 6_000;
      return Promise.resolve(deadFile(id));
    });
    expect(await fetchCzechGaugeSection(rivers.service, undefined, ...PRAGUE, 'cz', 'standard')).toBeNull();
    expect(rivers.getReadings).toHaveBeenCalledTimes(files);
    expect(info.mock.calls).toEqual([EXPIRED]);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each(['list', 'country', 'file'])('a %s that fails after the wait is handled and adds no line of this section', async step => {
    let fail!: (error: Error) => void;
    const late = <T>(): Promise<T> => new Promise<T>((_resolve, reject) => { fail = reject; });
    const rivers = fakeRivers(step === 'file' ? () => late() : undefined, step === 'list' ? () => late() : undefined);
    const lookup = nominatimWithMock(step === 'country' ? () => late() : async () => 'cz');
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'performance'], now: NOW });
      const pending = fetchCzechGaugeSection(rivers.service, lookup.service, ...PRAGUE, undefined, 'standard');
      await vi.advanceTimersByTimeAsync(6_000);
      expect(await pending).toBeNull();
      fail(new Error('late'));
      await settled();
      expect(unhandled).not.toHaveBeenCalled();
      // The resolver owns the line about its own failure.
      expect(warn.mock.calls.map(([line]) => String(line).includes('Reverse country lookup failed'))).toEqual(step === 'country' ? [true] : []);
      expect(info.mock.calls).toEqual([EXPIRED]);
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('late files: no section, and the next call has it with no request, with ages of its own', async () => {
    const release: Array<() => void> = [];
    const get = vi.fn((url: string) => new Promise(resolve => {
      const answer = (): void => resolve({ data: riverFixture(url.includes('meta1') ? 'stations-cut' : /(\d{6})\.json$/.exec(url)![1]!), status: 200 });
      if (url.includes('meta1')) answer();
      else release.push(answer);
    }));
    vi.spyOn(axios, 'create').mockReturnValue({ get } as never);
    const service = new ChmiRiversService();
    vi.useFakeTimers({ now: NOW - 7_000 });
    const first = fetchCzechGaugeSection(service, undefined, ...PRAGUE, 'cz', 'standard');
    await vi.advanceTimersByTimeAsync(6_000);
    expect(await first).toBeNull();
    await vi.advanceTimersByTimeAsync(1_000);
    release.forEach(answer => answer());
    await vi.advanceTimersByTimeAsync(0);

    const again = () => buildCzechGaugeSection(service, undefined, ...PRAGUE, 'cz', METRIC_PREFERENCES, 'standard');
    expect(await again()).toBe(PRAGUE_SECTION);
    vi.setSystemTime(NOW + 5 * MIN);
    expect(await again()).toContain('(observed 31 minutes ago)');
    expect(get).toHaveBeenCalledTimes(4);
  });
});

describe('one Czech file that hangs or comes late', () => {
  const VLTAVA_REPLACED = [
    '### Botič, station Praha - Nusle', '### Vltava, station Praha - Na Františku', '### Rokytka, station Praha-Libeň'
  ];
  const VLTAVA_MISSING = ['### Botič, station Praha - Nusle', '### Rokytka, station Praha-Libeň'];
  const ALL_FIRST = ['### Botič, station Praha - Nusle', '### Vltava, station Praha - Výtoň', '### Rokytka, station Praha-Libeň'];

  const after = <T>(ms: number, value: () => T): Promise<T> =>
    new Promise((resolve, reject) => {
      setTimeout(() => {
        try {
          resolve(value());
        } catch (error) {
          reject(error as Error);
        }
      }, ms);
    });

  /** The section for Prague under fake timers: the milliseconds it took, and its rivers (null for no section). */
  function start(rivers: { service: ChmiRiversService }) {
    vi.useFakeTimers({ now: NOW });
    const run: { tookMs?: number; rivers?: string[] | null } = {};
    const from = performance.now();
    void fetchCzechGaugeSection(rivers.service, undefined, ...PRAGUE, 'cz', 'standard').then(parts => {
      run.tookMs = performance.now() - from;
      run.rivers = parts === null
        ? null
        : headings(czechGaugeSectionText(parts, ...PRAGUE, METRIC_PREFERENCES, 'standard', Date.now()));
    });
    return run;
  }

  /** Nothing up to 1 ms before `atMs`, then the section with these rivers, and no timer left. */
  async function expectAt(atMs: number, rivers: { service: ChmiRiversService }, shown: string[] | null): Promise<void> {
    const run = start(rivers);
    await vi.advanceTimersByTimeAsync(atMs - 1);
    expect(run).toEqual({});
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toEqual({ tookMs: atMs, rivers: shown });
    expect(vi.getTimerCount()).toBe(0);
    expect(info.mock.calls).toEqual(shown === null ? [EXPIRED] : []);
    expect(warn).not.toHaveBeenCalled();
  }

  /** The files named hang; every other one takes 200 ms. */
  const hanging = (...numbers: string[]) => (id: string): Promise<ChmiRiverFile> =>
    numbers.includes(id.slice(8)) ? never() : after(200, () => fileOf(id));

  it('the two limits are the ones of the design', () => {
    expect([CHMI_RIVER_FIRST_ROUND_MS, CHMI_RIVER_FILES_RESERVE_MS]).toEqual([2_500, 50]);
  });

  it.each([0, 900, 2_000, 3_000])('the list after %i ms: three rivers, the hanging one from the next station on it', async listMs => {
    const rivers = fakeRivers(hanging('200700'), listMs === 0 ? undefined : () => after(listMs, () => LIST));
    await expectAt(listMs + 2_700, rivers, VLTAVA_REPLACED);
    expect(rivers.asked()).toEqual([...RECORDED, '200900']);
  });

  it('the list after 4,000 ms: the two rivers in hand at 5,950 ms, and the replacement is still asked for', async () => {
    const rivers = fakeRivers(hanging('200700', '200900'), () => after(4_000, () => LIST));
    await expectAt(5_950, rivers, VLTAVA_MISSING);
    expect(rivers.asked()).toEqual([...RECORDED, '200900']);
  });

  it('one first file is dead and its replacement comes at 5,800 ms: three rivers', async () => {
    const rivers = fakeRivers(
      id => after(2_400, () => (id === riverId('200700') ? deadFile(id) : fileOf(id))),
      () => after(1_000, () => LIST)
    );
    await expectAt(5_800, rivers, VLTAVA_REPLACED);
  });

  it('one first file comes at 5,900 ms: three rivers, and no other station is asked', async () => {
    const rivers = fakeRivers(id => after(id === riverId('200700') ? 1_900 : 200, () => fileOf(id)), () => after(4_000, () => LIST));
    await expectAt(5_900, rivers, ALL_FIRST);
    expect(rivers.asked()).toEqual(RECORDED);
  });

  it('two first files come at 5,800 ms, the third and its replacement hang: the two rivers at 5,950 ms', async () => {
    const rivers = fakeRivers(id => (RECORDED.includes(id.slice(8)) && id !== riverId('200700') ? after(1_800, () => fileOf(id)) : never()), () => after(4_000, () => LIST));
    await expectAt(5_950, rivers, VLTAVA_MISSING);
  });

  it('no other station on its river and no other river in reach: the rest at 2,500 ms', async () => {
    const list = LIST.filter(({ id }) => id === riverId('200600') || id === riverId('200700'));
    const rivers = fakeRivers(hanging('200700'), async () => list);
    await expectAt(2_500, rivers, ['### Botič, station Praha - Nusle']);
    expect(rivers.getReadings).toHaveBeenCalledTimes(2);
  });

  it('the file of the second round hangs too: the rivers of the first at 5,950 ms', async () => {
    const rivers = fakeRivers(hanging('200700', '200900'));
    await expectAt(5_950, rivers, VLTAVA_MISSING);
    expect(rivers.getReadings).toHaveBeenCalledTimes(4);
  });

  it('all files hang: three requests, never a second round, and no section at 6,000 ms', async () => {
    const rivers = fakeRivers(() => never());
    await expectAt(6_000, rivers, null);
    expect(rivers.asked()).toEqual(RECORDED);
  });

  it('all files take 3,000 ms: the service is slow, so they are waited for and no other is asked for', async () => {
    const rivers = fakeRivers(id => after(3_000, () => fileOf(id)));
    await expectAt(3_000, rivers, ALL_FIRST);
    expect(rivers.asked()).toEqual(RECORDED);
  });

  it('the first files all come at 5,900 ms: they are still shown', async () => {
    const rivers = fakeRivers(id => after(1_900, () => fileOf(id)), () => after(4_000, () => LIST));
    await expectAt(5_900, rivers, ALL_FIRST);
    expect(rivers.asked()).toEqual(RECORDED);
  });

  it.each<[string, (id: string) => ChmiRiverFile]>([
    ['dead', deadFile],
    ['failed', () => { throw loggedFailure(); }]
  ])('all first files come after 2,600 ms and are %s: other stations are still asked, three rivers at 2,800 ms', async (_, value) => {
    const rivers = fakeRivers(id => (RECORDED.includes(id.slice(8)) ? after(2_600, () => value(id)) : after(200, () => fileOf(id))));
    const run = start(rivers);
    await vi.advanceTimersByTimeAsync(2_799);
    expect(run).toEqual({});
    await vi.advanceTimersByTimeAsync(1);
    expect(run.tookMs).toBe(2_800);
    expect(run.rivers).toHaveLength(3);
    expect(rivers.getReadings).toHaveBeenCalledTimes(6);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('one file fails and the others hang: no section at 6,000 ms, and one line', async () => {
    const rivers = fakeRivers(id => (id === riverId('200600') ? Promise.reject(loggedFailure()) : never()));
    await expectAt(6_000, rivers, null);
    expect(rivers.getReadings.mock.calls.length).toBeGreaterThan(3);
  });

  it('first files with nothing to show, and replacements that come at 5,800 ms: they are waited for', async () => {
    const rivers = fakeRivers(
      id => after(2_400, () => (RECORDED.includes(id.slice(8)) ? deadFile(id) : fileOf(id))),
      () => after(1_000, () => LIST)
    );
    const run = start(rivers);
    await vi.advanceTimersByTimeAsync(5_799);
    expect(run).toEqual({});
    await vi.advanceTimersByTimeAsync(1);
    expect(run.tookMs).toBe(5_800);
    expect(run.rivers).toHaveLength(3);
    expect(rivers.getReadings).toHaveBeenCalledTimes(6);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a file that comes after the section does not change its text', async () => {
    let release!: () => void;
    const rivers = fakeRivers(id =>
      id === riverId('200700') ? new Promise(resolve => { release = () => resolve(fileOf(id)); }) : after(200, () => fileOf(id)));
    vi.useFakeTimers({ now: NOW });
    const pending = fetchCzechGaugeSection(rivers.service, undefined, ...PRAGUE, 'cz', 'standard');
    await vi.advanceTimersByTimeAsync(2_700);
    const parts = await pending;
    const text = (): string => czechGaugeSectionText(parts, ...PRAGUE, METRIC_PREFERENCES, 'standard', NOW);
    const before = text();
    expect(headings(before)).toEqual(VLTAVA_REPLACED);
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(text()).toBe(before);
  });

  it('a file that comes after the section is in the cache: the next call shows it with no request', async () => {
    let release!: () => void;
    const get = vi.fn((url: string) => new Promise(resolve => {
      const number = /(\d{6})\.json$/.exec(url)?.[1];
      const data = number === undefined ? riverFixture('stations-cut') : RECORDED.includes(number) ? riverFixture(number) : levelFile(number, 50);
      const answer = (): void => resolve({ data, status: 200 });
      if (number === '200700') release = answer;
      else answer();
    }));
    vi.spyOn(axios, 'create').mockReturnValue({ get } as never);
    const service = new ChmiRiversService();
    const first = start({ service });
    await vi.advanceTimersByTimeAsync(2_500);
    expect(first).toEqual({ tookMs: 2_500, rivers: VLTAVA_REPLACED });
    // The list, three files and the replacement
    expect(get).toHaveBeenCalledTimes(5);
    await vi.advanceTimersByTimeAsync(1_000);
    release();
    await vi.advanceTimersByTimeAsync(0);

    const next = start({ service });
    await vi.advanceTimersByTimeAsync(0);
    expect(next.rivers).toEqual(ALL_FIRST);
    expect(get).toHaveBeenCalledTimes(5);
  });
});

// ---------------------------------------------------------------------------
// Inside get_river_conditions
// ---------------------------------------------------------------------------

type ModelCall = (lats: number[], lons: number[]) => Promise<OpenMeteoFloodResponse[]>;

/** One flat series for each probed point: 31 past days, today and 6 more. */
const modelAnswer: ModelCall = async (lats, lons) => {
  const time = Array.from({ length: 38 }, (_unused, i) => new Date(NOW + (i - 31) * 24 * HOUR).toISOString().slice(0, 10));
  const series = time.map(() => 200);
  return lats.map((latitude, i) => ({
    latitude,
    longitude: lons[i] as number,
    generationtime_ms: 0.1,
    utc_offset_seconds: 0,
    timezone: 'UTC',
    timezone_abbreviation: 'UTC',
    daily_units: { time: 'iso8601', river_discharge: 'm³/s', river_discharge_median: 'm³/s' },
    daily: { time, river_discharge: series, river_discharge_median: series }
  }));
};

function fakeModel(impl: ModelCall = modelAnswer) {
  const getRiverDischarge = vi.fn(impl);
  return { service: { getRiverDischarge } as unknown as OpenMeteoService, getRiverDischarge };
}

const noaa = { getNWPSGaugesInBoundingBox: async () => [] } as unknown as NOAAService;
const environmentAgency = {
  getStationsNear: async () => ({ stations: [], truncated: false }),
  getLatestLevelReadings: async () => ({ readings: new Map(), truncated: false })
} as unknown as EnvironmentAgencyService;
const eccc = { getStations: async () => ({ stations: [], truncated: false }) } as unknown as EcccHydrometricService;

interface Setup {
  nominatim?: NominatimService;
  model?: OpenMeteoService;
  pegel?: PegelonlineService;
  store?: LocationStore;
}

/** `rivers` is the only section service unless the setup has a German one. */
async function river(
  [latitude, longitude]: Point,
  rivers: ChmiRiversService | undefined,
  setup: Setup = {},
  args: Record<string, unknown> = {}
): Promise<string> {
  const result = await handleGetRiverConditions(
    { latitude, longitude, units: 'metric', ...args }, noaa, setup.store ?? ({} as LocationStore), {} as GeocodingService,
    setup.model ?? fakeModel().service, setup.nominatim, environmentAgency, eccc, setup.pegel, undefined, undefined, rivers
  );
  expect(result).not.toHaveProperty('isError');
  return result.content[0]!.text;
}

describe('get_river_conditions with the Czech section', () => {
  it('Prague: the answer without the service is an exact prefix, and the rest is the section', async () => {
    const base = await river(PRAGUE, undefined, { nominatim: nominatimAnswering('cz') });
    expect(base).toContain('GloFAS');
    const text = await river(PRAGUE, fakeRivers().service, { nominatim: nominatimAnswering('cz') });
    expect(text.slice(0, base.length)).toBe(base);
    expect(text.slice(base.length)).toBe(`\n${PRAGUE_SECTION}\n`);
  });

  it('a saved place with country_code CZ, at full: no lookup, six files', async () => {
    const saved = { name: 'Praha', latitude: PRAGUE[0], longitude: PRAGUE[1], country_code: 'CZ', saved_at: '', updated_at: '' };
    const store = { get: () => saved, getAll: () => ({ p: saved }) } as unknown as LocationStore;
    const lookup = nominatimWithMock(async () => 'de');
    const rivers = fakeRivers();
    const text = await river(PRAGUE, rivers.service, { store, nominatim: lookup.service },
      { latitude: undefined, longitude: undefined, location_name: 'p', detail: 'full' });
    expect(text).toContain(CZECH);
    expect(text).toContain('within 25 km (at most 6).');
    expect(rivers.getReadings).toHaveBeenCalledTimes(6);
    expect(lookup.reverseCountry).not.toHaveBeenCalled();
  });

  it.each(['openmeteo', 'noaa', 'ea', 'eccc'])('a forced %s: the same answer, and the section does not start', async source => {
    const run = async (rivers?: ChmiRiversService): Promise<[string, number]> => {
      const lookup = nominatimWithMock(async () => 'cz');
      return [await river(PRAGUE, rivers, { nominatim: lookup.service }, { source }), lookup.reverseCountry.mock.calls.length];
    };
    const rivers = fakeRivers();
    expect(await run(rivers.service)).toEqual(await run());
    expect(entered).not.toHaveBeenCalled();
    expect(rivers.getStations).not.toHaveBeenCalled();
    // The control: the same call on auto starts it.
    await river(PRAGUE, rivers.service, { nominatim: nominatimAnswering('cz') });
    expect(entered).toHaveBeenCalledTimes(1);
  });

  it.each<[string, Point, string]>([
    ['London', [51.5074, -0.1278], 'gb'],
    ['Paris', [48.8566, 2.3522], 'fr'],
    ['Cologne', [50.94, 6.96], 'de'],
    ['Kristianstad', [56.0294, 14.1567], 'se'],
    ['Tokyo', [35.6762, 139.6503], 'jp'],
    ['Denver', [39.7392, -104.9903], 'us']
  ])('%s: the same answer, no request to CHMI', async (_name, point, country) => {
    const rivers = fakeRivers();
    const setup = { nominatim: nominatimAnswering(country) };
    expect(await river(point, rivers.service, setup)).toBe(await river(point, undefined, setup));
    expect(rivers.getStations).not.toHaveBeenCalled();
  });

  it('a failed list, failed files, Zittau and Freistadt: the same answer', async () => {
    const czech = { nominatim: nominatimAnswering('cz') };
    const down = async (): Promise<never> => { throw new Error('down'); };
    const base = await river(PRAGUE, undefined, czech);
    expect(await river(PRAGUE, fakeRivers(undefined, down).service, czech)).toBe(base);
    expect(await river(PRAGUE, fakeRivers(down).service, czech)).toBe(base);
    for (const [point, country] of [[ZITTAU, 'de'], [FREISTADT, 'at']] as const) {
      const setup = { nominatim: nominatimAnswering(country) };
      expect(await river(point, fakeRivers().service, setup)).toBe(await river(point, undefined, setup));
    }
  });

  it.each<[string, () => Promise<ChmiRiverStation[]>]>([['answers', async () => LIST], ['never answers', () => never()]])(
    'a model failure still fails the call at once, when the list %s',
    async (_name, impl) => {
      const failure = new Error('Open-Meteo is currently unavailable');
      const model = fakeModel(async () => {
        throw failure;
      });
      const rivers = fakeRivers(undefined, impl);
      vi.useFakeTimers({ now: NOW });
      let outcome: unknown = 'pending';
      const pending = river(PRAGUE, rivers.service, { model: model.service, nominatim: nominatimAnswering('cz') })
        .catch((error: unknown) => { outcome = error; });
      await vi.advanceTimersByTimeAsync(0);
      expect(outcome).toBe(failure);
      expect(rivers.getStations).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(6_000);
      await pending;
      expect(vi.getTimerCount()).toBe(0);
    }
  );

  it('the model request starts while the list is still open', async () => {
    const model = fakeModel();
    vi.useFakeTimers({ now: NOW });
    const pending = river(PRAGUE, fakeRivers(undefined, () => never()).service, { model: model.service, nominatim: nominatimAnswering('cz') });
    await vi.advanceTimersByTimeAsync(0);
    expect(model.getRiverDischarge).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(await pending).not.toContain(CZECH);
  });

  it.each<[string, number, string | null]>([
    ['at once', 0, 'observed 26 minutes ago)'],
    ['as the reading passes 3 hours', 3 * HOUR - 26 * MIN + 1, 'observed 3 hours ago — stale, older than 3 hours)'],
    ['as the readings pass 6 hours', 6 * HOUR - 26 * MIN + 1, null]
  ])('the files answer first and the model %s: the age is that of the answer', async (_name, held, expected) => {
    let release!: () => void;
    const model = fakeModel((lats, lons) => new Promise(resolve => {
      release = () => resolve(modelAnswer(lats, lons));
    }));
    const rivers = fakeRivers();
    const pending = river(PRAGUE, rivers.service, { model: model.service, nominatim: nominatimAnswering('cz') });
    await vi.waitFor(() => expect(rivers.getReadings).toHaveBeenCalledTimes(3));
    await settled();
    vi.setSystemTime(NOW + held);
    release();
    const text = await pending;
    expect(text).toContain('GloFAS');
    if (expected === null) expect(text).not.toContain(CZECH);
    else expect(text).toContain(expected);
  });

  it.each<[string, Record<string, unknown>, string]>([
    ['forecast_days 0', { forecast_days: 0 }, 'forecast_days'],
    ['an unknown unit', { temperature_unit: 'kelvin' }, 'temperature_unit']
  ])('%s, with no other section service: the same error, and the section does not start', async (_name, args, named) => {
    const model = fakeModel();
    const rivers = fakeRivers();
    const lookup = nominatimWithMock(async () => 'cz');
    const setup = { model: model.service, nominatim: lookup.service };
    const reason = (call: Promise<string>): Promise<string> => call.catch((error: Error) => error.message);
    const before = await reason(river(PRAGUE, undefined, setup, args));
    expect(before).toContain(named);
    expect(await reason(river(PRAGUE, rivers.service, setup, args))).toBe(before);
    expect(entered).not.toHaveBeenCalled();
    expect(lookup.reverseCountry).not.toHaveBeenCalled();
    expect(rivers.getStations).not.toHaveBeenCalled();
    expect(model.getRiverDischarge).not.toHaveBeenCalled();
    // The control: accepted, the same call starts it.
    await river(PRAGUE, rivers.service, setup);
    expect(entered).toHaveBeenCalledTimes(1);
  });

  it('no log line of a whole call names a station, a river, a number or a coordinate', async () => {
    const debug = vi.mocked(logger.debug);
    const rivers = fakeRivers(async id => {
      if (id === riverId('200700')) throw loggedFailure();
      if (id === riverId('200600')) throw new Error(`${id} Botič 50.07 14.43`);
      return fileOf(id);
    });
    await river(PRAGUE, rivers.service, { nominatim: nominatimAnswering('cz') });
    await river(PRAGUE, fakeRivers(async id => { throw new Error(`${id} Botič 50.07 14.43`); }).service, { nominatim: nominatimAnswering('cz') });
    const said = JSON.stringify([warn.mock.calls, info.mock.calls, debug.mock.calls]);
    expect(said).toContain('Czech river gauge section omitted');
    for (const secret of ['200600', '200700', 'Botič', 'Vltava', '50.07', '14.43']) expect(said).not.toContain(secret);
  });
});

describe('Prague lies in the German box too: one lookup for both sections', () => {
  /** A German gauge at the point, so that both sections need the country. */
  function germanGauge(wait: Promise<void> = Promise.resolve()): PegelonlineService {
    return {
      getStationsNear: async () => {
        await wait;
        return [{
          name: 'SCHOENA', waterShort: 'ELBE', waterLong: 'ELBE', latitude: PRAGUE[0], longitude: PRAGUE[1],
          series: { W: { unit: 'cm', value: 200, observedAtMs: NOW - 10 * MIN } }
        }];
      }
    } as unknown as PegelonlineService;
  }

  it.each<[string, string, string]>([['cz', CZECH, GERMAN], ['de', GERMAN, CZECH]])(
    '%s: its own section only, one lookup', async (country, own, other) => {
      const lookup = nominatimWithMock(async () => country);
      const text = await river(PRAGUE, fakeRivers().service, { nominatim: lookup.service, pegel: germanGauge() });
      expect(text).toContain(own);
      expect(text).not.toContain(other);
      expect(lookup.reverseCountry).toHaveBeenCalledTimes(1);
    }
  );

  it.each(['both wait for it', 'the Czech list comes after the failure', 'the German gauges come after the failure'])(
    'a failed lookup, %s: one lookup, one warning, the old answer', async order => {
      let releaseLate!: () => void;
      const late = new Promise<void>(resolve => { releaseLate = resolve; });
      let fail!: (error: Error) => void;
      const lookup = nominatimWithMock(() => new Promise((_resolve, reject) => { fail = reject; }));
      const rivers = fakeRivers(undefined, async () => {
        if (order.startsWith('the Czech')) await late;
        return LIST;
      });
      const pending = river(PRAGUE, rivers.service, {
        nominatim: lookup.service, pegel: germanGauge(order.startsWith('the German') ? late : undefined)
      });
      await vi.waitFor(() => expect(lookup.reverseCountry).toHaveBeenCalled());
      await settled();
      fail(new Error('down'));
      await settled();
      releaseLate();
      expect(await pending).toBe(await river(PRAGUE, undefined));
      expect(lookup.reverseCountry).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls.map(([line]) => line)).toEqual([expect.stringContaining('Reverse country lookup failed')]);
      expect(rivers.getReadings).not.toHaveBeenCalled();
    }
  );

  it('no station of either service in reach: no lookup', async () => {
    const lookup = nominatimWithMock(async () => 'de');
    const pegel = { getStationsNear: async () => [] } as unknown as PegelonlineService;
    await river(DRESDEN, fakeRivers().service, { nominatim: lookup.service, pegel });
    expect(lookup.reverseCountry).not.toHaveBeenCalled();
  });
});

describe('get_river_conditions through the MCP dispatch, at Brno', () => {
  const BRNO: Point = [49.1951, 16.6068];
  let folder: string;
  let client: Client;

  beforeEach(async () => {
    folder = mkdtempSync(join(tmpdir(), 'weather-mcp-river-czech-'));
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await createWeatherServer({ locationStore: new LocationStore(join(folder, 'locations.json')) }).connect(serverTransport);
    client = new Client({ name: 'river-czech-section-test', version: '0.0.0' });
    await client.connect(clientTransport);
  });

  afterEach(async () => {
    await client.close();
    rmSync(folder, { recursive: true, force: true });
  });

  it('the dispatch passes the service, and the section ends the answer after an empty line', async () => {
    vi.spyOn(NominatimService.prototype, 'reverseCountry').mockResolvedValue('cz');
    vi.spyOn(OpenMeteoService.prototype, 'getRiverDischarge').mockImplementation(modelAnswer);
    const list = vi.spyOn(ChmiRiversService.prototype, 'getStations').mockResolvedValue(LIST);
    // The file of the Svratka is recorded, the others are made.
    vi.spyOn(ChmiRiversService.prototype, 'getReadings').mockImplementation(async id =>
      id === riverId('449000') ? parseChmiRiverFile(riverFixture('449000'), id) : fileOf(id));

    const result = await client.callTool({
      name: 'get_river_conditions', arguments: { latitude: BRNO[0], longitude: BRNO[1], units: 'metric' }
    });
    const { text } = (result.content as Array<{ text: string }>)[0]!;
    const base = separateLines(await river(BRNO, undefined));
    expect(text.slice(0, base.length)).toBe(base);
    const rest = text.slice(base.length);
    expect(rest.startsWith(`\n${CZECH}\n\n### Svratka, station Brno - Poříčí\n- **Distance:** 1.5 km (0.9 mi)\n- **Water level:** 0.42 m on the station's own scale (observed 36 minutes ago)\n- **Level in the values of the hour up to that reading:** between 0.42 m and 0.43 m\n`)).toBe(true);
    expect(rest).toContain('\n\n### Svitava, station Bílovice nad Svitavou\n');
    expect(rest.endsWith('This server chose the stations and converted the units.*\n')).toBe(true);
    expect(list).toHaveBeenCalledTimes(1);
    expect(result).not.toHaveProperty('isError');
  });
});
