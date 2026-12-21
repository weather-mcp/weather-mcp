/**
 * The fourth observed part, `### Water temperature` (plan-coops-water-temperature T3, GD5-GD8).
 *
 * Drives the real `handleGetMarineConditions` with the four-method CO-OPS stub, the NDBC stub and a
 * separate two-method water-temperature stub (G167): the existing four-method stubs are never asked
 * for the new methods. The water-temperature source is passed as the ninth argument, only where a
 * test means it (G95: no helper defaults it to a stub).
 *
 * Every assertion about the section reads the section block (or one part block) parsed out of the
 * report first (G96).
 */

import { describe, it, expect, vi, beforeEach, afterEach, type Mock, type MockInstance } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { handleGetMarineConditions } from '../../src/handlers/marineConditionsHandler.js';
import {
  fetchObservedWaterData,
  renderObservedSection,
  type ObservedWaterTempSource,
} from '../../src/handlers/observedWaterSection.js';
import {
  OBSERVED_COVERAGE_LINE,
  OBSERVED_SECTION_HEADING,
  OBSERVED_SECTION_INTRO,
  PART_HEADINGS,
  classifyCoopsBody,
  parseStationIndex,
  type CoopsStationRow,
  type StationIndex,
} from '../../src/utils/tides.js';
import {
  WATER_TEMP_FAILURE_LINE,
  WATER_TEMP_PART_HEADING,
  formatWaterTempFailureBlock,
  type WaterTempStationIndex,
  type WaterTempStationRow,
} from '../../src/utils/coopsWaterTemp.js';
import { parseLatestObs, type LatestObs } from '../../src/utils/buoyObs.js';
import { logger } from '../../src/utils/logger.js';
import { CoopsService as RealCoopsService } from '../../src/services/coops.js';
import type { CoopsService, CoopsDataOutcome, WaterTempDataOutcome } from '../../src/services/coops.js';
import type { NdbcService } from '../../src/services/ndbc.js';
import type { OpenMeteoMarineResponse } from '../../src/types/openmeteo.js';
import type { GridpointResponse } from '../../src/types/noaa.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';

// ---------------------------------------------------------------------------
// Clock and fixtures
// ---------------------------------------------------------------------------

/** Just after the fixtures' newest rows (NDBC 05:00Z, CO-OPS water level 05:18Z). */
const NOW = Date.UTC(2026, 10, 29, 5, 30);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

function fixture(name: string): string {
  return readFileSync(fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url)), 'utf8');
}
function jsonFixture(name: string): unknown {
  return JSON.parse(fixture(name)) as unknown;
}

const TIDE_INDEX: StationIndex = parseStationIndex(jsonFixture('coops-stations-tidepredictions.json'));
const WATER_INDEX: StationIndex = parseStationIndex(jsonFixture('coops-stations-waterlevels.json'));
const NDBC_OBS: LatestObs = parseLatestObs(fixture('ndbc-latest-obs.txt'));

function outcomeOf(body: unknown): CoopsDataOutcome {
  const outcome = classifyCoopsBody(body);
  if (outcome.kind === 'error' || outcome.kind === 'unusable') {
    throw new Error(`fixture did not classify as an answer: ${outcome.kind}`);
  }
  return outcome;
}

const BOSTON_PREDICTIONS = outcomeOf(jsonFixture('coops-predictions-boston-hilo.json'));
const BOSTON_WATER = outcomeOf(jsonFixture('coops-water-level-boston-mllw.json'));
const BUFFALO_LWD = outcomeOf(jsonFixture('coops-water-level-buffalo-lwd.json'));

const BOSTON = { latitude: 42.3584, longitude: -71.0598 };
const LAKE_MICHIGAN = { latitude: 41.9, longitude: -87.5 };
const DENVER = { latitude: 39.7392, longitude: -104.9903 };
/** Coordinate digits of BOSTON at 2 dp or finer. */
const BOSTON_DIGITS = /42\.3[56]|71\.0[56]/;

function waterRow(id: string): CoopsStationRow {
  const row = WATER_INDEX.stations.find((s) => s.id === id);
  if (row === undefined) throw new Error(`no water-level row ${id}`);
  return row;
}

function wtRow(row: CoopsStationRow, waterTempSensor: WaterTempStationRow['waterTempSensor']): WaterTempStationRow {
  return { ...row, waterTempSensor };
}

const BOSTON_WT = wtRow(waterRow('8443970'), 'active');
const CALUMET_WT = wtRow(waterRow('9087044'), 'active');
/** A synthetic station about 1 km from DENVER, so the other three parts stay none-nearby. */
const DENVER_WT = wtRow({ id: '9999901', name: 'Test Reservoir', lat: 39.748, lng: -104.99, greatlakes: false }, 'active');

const WT_INDEX: WaterTempStationIndex = { stations: [BOSTON_WT, CALUMET_WT, DENVER_WT], trimmed: false };

function wtData(readings: Array<{ timeMs: number; celsius: number; flags?: string }>): WaterTempDataOutcome {
  return { kind: 'data', readings };
}
const FRESH = wtData([
  { timeMs: NOW - 2 * HOUR, celsius: 7.9, flags: '0,0,0' },
  { timeMs: NOW - 12 * MINUTE, celsius: 8.3, flags: '0,0,0' },
]);

// ---------------------------------------------------------------------------
// Service stubs
// ---------------------------------------------------------------------------

interface Stubs {
  coops: {
    getTideStations: Mock<CoopsService['getTideStations']>;
    getWaterLevelStations: Mock<CoopsService['getWaterLevelStations']>;
    getTidePredictions: Mock<CoopsService['getTidePredictions']>;
    getLatestWaterLevel: Mock<CoopsService['getLatestWaterLevel']>;
  };
  ndbc: { getLatestObservations: Mock<NdbcService['getLatestObservations']> };
}

interface WtStub {
  getWaterTempStations: Mock<CoopsService['getWaterTempStations']>;
  getLatestWaterTemperature: Mock<CoopsService['getLatestWaterTemperature']>;
}

function makeStubs(): Stubs {
  return {
    coops: {
      getTideStations: vi.fn<CoopsService['getTideStations']>(async () => TIDE_INDEX),
      getWaterLevelStations: vi.fn<CoopsService['getWaterLevelStations']>(async () => WATER_INDEX),
      getTidePredictions: vi.fn<CoopsService['getTidePredictions']>(async () => BOSTON_PREDICTIONS),
      getLatestWaterLevel: vi.fn<CoopsService['getLatestWaterLevel']>(async (id: string) =>
        id === '9087044' || id === '9063020' ? BUFFALO_LWD : BOSTON_WATER
      ),
    },
    ndbc: { getLatestObservations: vi.fn<NdbcService['getLatestObservations']>(async () => NDBC_OBS) },
  };
}

function makeWt(): WtStub {
  return {
    getWaterTempStations: vi.fn<CoopsService['getWaterTempStations']>(async () => WT_INDEX),
    getLatestWaterTemperature: vi.fn<CoopsService['getLatestWaterTemperature']>(async () => FRESH),
  };
}

function coopsOf(stubs: Stubs): CoopsService {
  return stubs.coops as unknown as CoopsService;
}
function ndbcOf(stubs: Stubs): NdbcService {
  return stubs.ndbc as unknown as NdbcService;
}
function wtOf(wt: WtStub): ObservedWaterTempSource {
  return wt;
}

// ---------------------------------------------------------------------------
// Report-path stubs (pattern of tests/unit/marine-observed-section.test.ts)
// ---------------------------------------------------------------------------

const getMarineMock = vi.fn();
const getStationsMock = vi.fn();
const getGridpointDataMock = vi.fn();
const noaaService = { getStations: getStationsMock, getGridpointDataByCoordinates: getGridpointDataMock } as never;
const openMeteoService = { getMarine: getMarineMock } as never;
const locationStore = {} as LocationStore;
const geocodingService = {} as GeocodingService;

function openMeteoCurrent(lat: number, lon: number, timezone: string): OpenMeteoMarineResponse {
  return {
    latitude: lat,
    longitude: lon,
    generationtime_ms: 0.5,
    utc_offset_seconds: 0,
    timezone,
    timezone_abbreviation: 'X',
    elevation: 0,
    current: { time: '2026-11-29T05:00', interval: 3600, wave_height: 1.2, wave_direction: 200, wave_period: 7 },
  } as OpenMeteoMarineResponse;
}

function gridpointWithWaves(): GridpointResponse {
  const interval = `${new Date(NOW - 3_600_000).toISOString()}/P1D`;
  const stale = `${new Date(NOW - 25 * 3_600_000).toISOString()}/PT24H`;
  return {
    properties: {
      updateTime: '2026-11-29T04:00:00Z',
      waveHeight: { uom: 'wmoUnit:m', values: [{ validTime: stale, value: 1.5 }, { validTime: interval, value: 0.6 }] },
      wavePeriod: { uom: 'nwsUnit:s', values: [{ validTime: stale, value: 5 }, { validTime: interval, value: 4 }] },
    },
  } as unknown as GridpointResponse;
}

/** The eight-argument call (no water-temperature source), the eighth slot empty. */
async function run8(point: { latitude: number; longitude: number }, stubs: Stubs): Promise<string> {
  const result = await handleGetMarineConditions(
    { ...point }, noaaService, openMeteoService, locationStore, geocodingService, coopsOf(stubs), ndbcOf(stubs), undefined
  );
  return result.content[0].text;
}

/** The nine-argument call. `wt` has no default (G95). */
async function run9(point: { latitude: number; longitude: number }, stubs: Stubs, wt: WtStub): Promise<string> {
  const result = await handleGetMarineConditions(
    { ...point }, noaaService, openMeteoService, locationStore, geocodingService, coopsOf(stubs), ndbcOf(stubs), undefined, wtOf(wt)
  );
  return result.content[0].text;
}

// ---------------------------------------------------------------------------
// Parsing helpers (G96)
// ---------------------------------------------------------------------------

function count(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

/** The section block, from its heading to the end. Throws unless exactly one heading is present. */
function sectionOf(text: string): string {
  const n = count(text, OBSERVED_SECTION_HEADING);
  if (n !== 1) throw new Error(`expected one observed section, found ${n} in:\n${text}`);
  const section = text.slice(text.indexOf(OBSERVED_SECTION_HEADING));
  const lines = section.split('\n');
  if (lines[1] !== OBSERVED_SECTION_INTRO || lines[2] !== '') {
    throw new Error(`section does not open with the heading, the intro and a blank line:\n${section}`);
  }
  return section;
}

function bodyOf(section: string): string {
  return section.split('\n').slice(3).join('\n');
}

const HEADINGS = [PART_HEADINGS.tide, PART_HEADINGS.waterLevel, WATER_TEMP_PART_HEADING, PART_HEADINGS.buoy];

/** The part headings present in the section, in render order. Throws on an unknown heading. */
function headingsOf(section: string): string[] {
  return section
    .split('\n')
    .filter((l) => l.startsWith('### '))
    .map((l) => {
      if (!HEADINGS.includes(l)) throw new Error(`unknown part heading ${l}`);
      return l;
    });
}

/** The water-temperature part's lines below its heading, up to the next part. Throws when absent. */
function wtLines(section: string): string[] {
  const lines = section.split('\n');
  const start = lines.indexOf(WATER_TEMP_PART_HEADING);
  if (start === -1) throw new Error(`no water-temperature part in:\n${section}`);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => l.startsWith('### '));
  return (end === -1 ? rest : rest.slice(0, end)).filter((l) => l !== '');
}

function partWarns(spy: MockInstance<typeof logger.warn>): unknown[][] {
  return spy.mock.calls.filter(([msg]) => msg === 'Observed water section part failed');
}

// ---------------------------------------------------------------------------

let warnSpy: MockInstance<typeof logger.warn>;

beforeEach(() => {
  vi.clearAllMocks();
  vi.setSystemTime(NOW);
  getStationsMock.mockRejectedValue(new Error('no station coverage'));
  getGridpointDataMock.mockRejectedValue(new Error('no gridpoint'));
  getMarineMock.mockImplementation(async (lat: number, lon: number) => openMeteoCurrent(lat, lon, 'America/New_York'));
  warnSpy = vi.spyOn(logger, 'warn');
});

afterEach(() => {
  vi.useRealTimers();
  warnSpy.mockRestore();
});

describe('byte identity per report path: the block is the whole difference', () => {
  for (const path of ['Open-Meteo', 'NOAA'] as const) {
    it(`${path}: text before the water-temperature heading and from the buoy heading on is the eight-argument text`, async () => {
      const point = path === 'NOAA' ? LAKE_MICHIGAN : BOSTON;
      if (path === 'NOAA') getGridpointDataMock.mockResolvedValue(gridpointWithWaves());

      const eight = await run8(point, makeStubs());
      const wt = makeWt();
      const nine = await run9(point, makeStubs(), wt);

      // Construct checks on each side (G10).
      if (path === 'NOAA') {
        expect(eight).toMatch(/^# Marine Conditions Report - Lake Michigan/m);
      } else {
        expect(eight).toMatch(/^# Marine Conditions Report$/m);
      }
      expect(count(eight, WATER_TEMP_PART_HEADING)).toBe(0);
      expect(count(nine, WATER_TEMP_PART_HEADING)).toBe(1);
      expect(count(eight, PART_HEADINGS.buoy)).toBe(1);
      expect(count(nine, PART_HEADINGS.buoy)).toBe(1);

      const wtAt = nine.indexOf(WATER_TEMP_PART_HEADING);
      const buoyAt9 = nine.indexOf(PART_HEADINGS.buoy);
      const buoyAt8 = eight.indexOf(PART_HEADINGS.buoy);
      expect(nine.slice(0, wtAt)).toBe(eight.slice(0, buoyAt8));
      expect(nine.slice(buoyAt9)).toBe(eight.slice(buoyAt8));

      // The inserted text is exactly the block and its blank separator line.
      const inserted = nine.slice(wtAt, buoyAt9);
      expect(inserted).toMatch(
        /^### Water temperature\n\*\*Station:\*\* [^\n]+, \d+\.\d km \(\d+\.\d mi\) [NESW]{1,3} of this point\n\*\*Water temperature:\*\* 46\.9°F \(8\.3°C\)\n\*\*Observed:\*\* [^\n]+\n\n$/
      );
      expect(wt.getLatestWaterTemperature).toHaveBeenCalledTimes(1);
      expect(wt.getLatestWaterTemperature).toHaveBeenCalledWith(path === 'NOAA' ? '9087044' : '8443970');
    });
  }
});

describe('order and the shown part', () => {
  it('Boston renders tide, water level, water temperature, buoy', async () => {
    const section = sectionOf(await run9(BOSTON, makeStubs(), makeWt()));
    expect(headingsOf(section)).toEqual([
      '### Tide predictions',
      '### Water level now',
      '### Water temperature',
      '### Buoy observation',
    ]);
  });

  it('shown: station, temperature in both units, observation time and age from the newest reading', async () => {
    const lines = wtLines(sectionOf(await run9(BOSTON, makeStubs(), makeWt())));
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/^\*\*Station:\*\* Boston \(8443970\), 0\.\d km \(0\.\d mi\) [NESW]{1,3} of this point$/);
    expect(lines[1]).toBe('**Water temperature:** 46.9°F (8.3°C)');
    // 05:18Z is 12:18 AM EST.
    expect(lines[2]).toMatch(/^\*\*Observed:\*\* Nov 29, 2026,\s12:18\sAM EST \(12 min/);
  });
});

describe('outcomes', () => {
  it('no-data from the service renders the no-recent-reading line', async () => {
    const wt = makeWt();
    wt.getLatestWaterTemperature.mockResolvedValue({ kind: 'no-data' });
    const lines = wtLines(sectionOf(await run9(BOSTON, makeStubs(), wt)));
    expect(lines).toEqual(['Station Boston (8443970) published no recent reading.']);
  });

  const badNewest: Array<[string, WaterTempDataOutcome]> = [
    ['stale (3 h 1 min)', wtData([{ timeMs: NOW - 3 * HOUR - MINUTE, celsius: 8.3, flags: '0,0,0' }])],
    ['from the future (6 min ahead)', wtData([
      { timeMs: NOW - 12 * MINUTE, celsius: 8.3, flags: '0,0,0' },
      { timeMs: NOW + 6 * MINUTE, celsius: 8.3, flags: '0,0,0' },
    ])],
    ['flagged', wtData([
      { timeMs: NOW - 30 * MINUTE, celsius: 8.3, flags: '0,0,0' },
      { timeMs: NOW - 12 * MINUTE, celsius: 8.3, flags: '0,1,0' },
    ])],
    ['out of range (51 °C)', wtData([
      { timeMs: NOW - 30 * MINUTE, celsius: 8.3, flags: '0,0,0' },
      { timeMs: NOW - 12 * MINUTE, celsius: 51, flags: '0,0,0' },
    ])],
    ['an empty reading list', wtData([])],
  ];
  for (const [label, outcome] of badNewest) {
    it(`a newest reading that is ${label} renders no-data, never an older reading`, async () => {
      const wt = makeWt();
      wt.getLatestWaterTemperature.mockResolvedValue(outcome);
      const section = sectionOf(await run9(BOSTON, makeStubs(), wt));
      expect(wtLines(section)).toEqual(['Station Boston (8443970) published no recent reading.']);
      expect(wt.getLatestWaterTemperature).toHaveBeenCalledTimes(1);
    });
  }

  const failures: Array<[string, (wt: WtStub) => void]> = [
    ['a thrown index', (wt) => { wt.getWaterTempStations.mockRejectedValue(new Error('CO-OPS is not available')); }],
    ['a trimmed index', (wt) => { wt.getWaterTempStations.mockResolvedValue({ ...WT_INDEX, trimmed: true }); }],
    ['a thrown reading call', (wt) => { wt.getLatestWaterTemperature.mockRejectedValue(new Error('CO-OPS throttled')); }],
  ];
  for (const [label, arrange] of failures) {
    it(`failed from ${label}: the failure line, one warn naming the part, nothing identifying`, async () => {
      const wt = makeWt();
      arrange(wt);
      const section = sectionOf(await run9(BOSTON, makeStubs(), wt));
      expect(wtLines(section)).toEqual([WATER_TEMP_FAILURE_LINE]);
      expect(headingsOf(section)).toEqual(HEADINGS);

      const warns = partWarns(warnSpy);
      expect(warns).toEqual([['Observed water section part failed', { part: 'waterTemp', securityEvent: false }]]);
      const logged = JSON.stringify(warnSpy.mock.calls);
      expect(logged).not.toContain('8443970');
      expect(logged).not.toContain('http');
      expect(logged).not.toMatch(BOSTON_DIGITS);
    });
  }

  it('a refused index envelope through the real service is failed, never none-nearby, and the next call recovers (B1)', async () => {
    const stubs = makeStubs();
    const service = new RealCoopsService();
    const get = vi.fn(async (_path: string, cfg: { params: Record<string, string> }) => {
      if (cfg.params.product !== undefined) {
        return { data: { data: [{ t: '2026-11-29 05:24', v: '16.2', f: '0,0,0' }] } };
      }
      if (get.mock.calls.filter(([, c]) => c.params.product === undefined).length === 1) {
        throw Object.assign(new Error('HTTP 400'), {
          response: { status: 400, data: { error: { message: 'station index unavailable' }, stations: [], count: 236 } },
        });
      }
      return { data: { stations: [{ id: '9999901', name: 'Test Reservoir', lat: 39.748, lng: -104.99 }], count: 1 } };
    });
    (service as unknown as { client: { get: typeof get } }).client = { get };
    const call = () => fetchObservedWaterData(DENVER.latitude, DENVER.longitude, coopsOf(stubs), ndbcOf(stubs), NOW, service);
    expect((await call()).waterTemp).toEqual({ kind: 'failed' });
    expect((await call()).waterTemp?.kind).toBe('shown');
  });

  it('a trimmed index makes no reading call', async () => {
    const wt = makeWt();
    wt.getWaterTempStations.mockResolvedValue({ ...WT_INDEX, trimmed: true });
    await run9(BOSTON, makeStubs(), wt);
    expect(wt.getLatestWaterTemperature).not.toHaveBeenCalled();
  });

  it('none-nearby renders no water-temperature part and makes no reading call', async () => {
    const wt = makeWt();
    wt.getWaterTempStations.mockResolvedValue({ stations: [CALUMET_WT], trimmed: false });
    const section = sectionOf(await run9(BOSTON, makeStubs(), wt));
    expect(headingsOf(section)).toEqual([PART_HEADINGS.tide, PART_HEADINGS.waterLevel, PART_HEADINGS.buoy]);
    expect(wt.getLatestWaterTemperature).not.toHaveBeenCalled();
    expect(partWarns(warnSpy)).toEqual([]);
  });
});

describe('one request', () => {
  it('a none-sensor row nearer than an active row leads to one call, for the active id', async () => {
    const wt = makeWt();
    const deadNearer = wtRow({ id: '9999902', name: 'Dead Sensor', lat: BOSTON.latitude, lng: BOSTON.longitude, greatlakes: false }, 'none');
    wt.getWaterTempStations.mockResolvedValue({ stations: [deadNearer, BOSTON_WT], trimmed: false });
    const lines = wtLines(sectionOf(await run9(BOSTON, makeStubs(), wt)));
    expect(wt.getLatestWaterTemperature).toHaveBeenCalledTimes(1);
    expect(wt.getLatestWaterTemperature).toHaveBeenCalledWith('8443970');
    expect(lines[0]).toMatch(/^\*\*Station:\*\* Boston \(8443970\)/);
  });

  it('a no-data answer leads to no second call, even with another active station in range', async () => {
    const wt = makeWt();
    const fartherActive = wtRow({ id: '9999903', name: 'Farther', lat: 42.4, lng: -71.06, greatlakes: false }, 'active');
    wt.getWaterTempStations.mockResolvedValue({ stations: [BOSTON_WT, fartherActive], trimmed: false });
    wt.getLatestWaterTemperature.mockResolvedValue({ kind: 'no-data' });
    await run9(BOSTON, makeStubs(), wt);
    expect(wt.getLatestWaterTemperature).toHaveBeenCalledTimes(1);
    expect(wt.getLatestWaterTemperature).toHaveBeenCalledWith('8443970');
  });
});

describe('coverage line', () => {
  it('prints with three none-nearby parts and the water temperature none-nearby', async () => {
    const wt = makeWt();
    wt.getWaterTempStations.mockResolvedValue({ stations: [BOSTON_WT], trimmed: false });
    const section = sectionOf(await run9(DENVER, makeStubs(), wt));
    expect(bodyOf(section)).toBe(OBSERVED_COVERAGE_LINE);
  });

  it('prints with three none-nearby parts and no source, and the new methods are never called', async () => {
    const wt = makeWt();
    const section = sectionOf(await run8(DENVER, makeStubs()));
    expect(bodyOf(section)).toBe(OBSERVED_COVERAGE_LINE);
    expect(wt.getWaterTempStations).not.toHaveBeenCalled();
  });

  it('does not print beside a failed part: the section holds the failure block alone', async () => {
    const wt = makeWt();
    wt.getWaterTempStations.mockRejectedValue(new Error('CO-OPS is not available'));
    const section = sectionOf(await run9(DENVER, makeStubs(), wt));
    expect(bodyOf(section)).toBe(formatWaterTempFailureBlock());
  });

  it('does not print beside a shown part: the section holds that block alone', async () => {
    const section = sectionOf(await run9(DENVER, makeStubs(), makeWt()));
    expect(headingsOf(section)).toEqual([WATER_TEMP_PART_HEADING]);
    const body = bodyOf(section);
    expect(body.startsWith(`${WATER_TEMP_PART_HEADING}\n**Station:** Test Reservoir (9999901), `)).toBe(true);
    expect(body.split('\n')).toHaveLength(4);
    expect(body).not.toContain(OBSERVED_COVERAGE_LINE);
  });

  it('does not print beside a no-data part: the section holds that block alone', async () => {
    const wt = makeWt();
    wt.getLatestWaterTemperature.mockResolvedValue({ kind: 'no-data' });
    const section = sectionOf(await run9(DENVER, makeStubs(), wt));
    expect(bodyOf(section)).toBe(
      `${WATER_TEMP_PART_HEADING}\nStation Test Reservoir (9999901) published no recent reading.`
    );
  });
});

describe('absent source', () => {
  it('the eight-argument handler call never calls the new methods', async () => {
    const wt = makeWt();
    const text = await run8(BOSTON, makeStubs());
    expect(count(sectionOf(text), WATER_TEMP_PART_HEADING)).toBe(0);
    expect(wt.getWaterTempStations).not.toHaveBeenCalled();
    expect(wt.getLatestWaterTemperature).not.toHaveBeenCalled();
  });

  it('fetchObservedWaterData without the source (omitted or undefined) returns no waterTemp key', async () => {
    const stubs = makeStubs();
    const omitted = await fetchObservedWaterData(BOSTON.latitude, BOSTON.longitude, coopsOf(stubs), ndbcOf(stubs), NOW);
    const explicit = await fetchObservedWaterData(
      BOSTON.latitude, BOSTON.longitude, coopsOf(stubs), ndbcOf(stubs), NOW, undefined
    );
    for (const data of [omitted, explicit]) {
      expect(Object.keys(data).sort()).toEqual(['buoy', 'nowMs', 'tide', 'waterLevel']);
      expect('waterTemp' in data).toBe(false);
    }
  });

  it('fetchObservedWaterData with the source carries the waterTemp key', async () => {
    const stubs = makeStubs();
    const data = await fetchObservedWaterData(
      BOSTON.latitude, BOSTON.longitude, coopsOf(stubs), ndbcOf(stubs), NOW, wtOf(makeWt())
    );
    expect(data.waterTemp?.kind).toBe('shown');
    expect(renderObservedSection(data, 'America/New_York')).toContain(WATER_TEMP_PART_HEADING);
  });
});

describe('never rejects', () => {
  it('when Open-Meteo throws the tool rejects as before, and the abandoned part leaves no unhandled rejection', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      getMarineMock.mockRejectedValue(new Error('Open-Meteo down'));
      const wt = makeWt();
      const late = (): Promise<never> => new Promise((_, reject) => setTimeout(() => reject(new Error('late')), 5));
      wt.getWaterTempStations.mockImplementation(late);
      await expect(run9(BOSTON, makeStubs(), wt)).rejects.toThrow('Open-Meteo down');
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(wt.getWaterTempStations).toHaveBeenCalledTimes(1);
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('a source whose methods throw synchronously resolves to failed', async () => {
    const stubs = makeStubs();
    const boom = (): never => {
      throw new Error('sync');
    };
    const source = { getWaterTempStations: boom, getLatestWaterTemperature: boom } as unknown as ObservedWaterTempSource;
    const data = await fetchObservedWaterData(BOSTON.latitude, BOSTON.longitude, coopsOf(stubs), ndbcOf(stubs), NOW, source);
    expect(data.waterTemp).toEqual({ kind: 'failed' });
  });
});

describe('dispatch', () => {
  it('passes coopsService in the ninth position (read as text)', () => {
    const source = readFileSync(new URL('../../src/server/weatherServer.ts', import.meta.url), 'utf8');
    expect(source).toContain(
      'handleGetMarineConditions(args, noaaService, openMeteoService, locationStore, geocodingService, coopsService, ndbcService, openMeteoService, coopsService, imosService, noaaService)'
    );
  });
});
