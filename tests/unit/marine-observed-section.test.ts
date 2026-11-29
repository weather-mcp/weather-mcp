/**
 * The observed-water section of `get_marine_conditions` (plan-marine-tides-buoys T5).
 *
 * Drives the real `handleGetMarineConditions` with stub CO-OPS and NDBC services, stubbed at the
 * methods the section calls (G70), fed by the real pure parsers over the committed live captures
 * (`tests/fixtures/coops-*.json`, `ndbc-latest-obs.txt`). No I/O.
 *
 * Every assertion about the section reads the section block (or one part block) parsed out of the
 * report first (G96), and no assertion is a bare negative on a vocabulary word (G62).
 */

import { describe, it, expect, vi, beforeEach, afterEach, type Mock, type MockInstance } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { handleGetMarineConditions } from '../../src/handlers/marineConditionsHandler.js';
import {
  appendObservedSection,
  fetchObservedWaterData,
  renderObservedSection,
  type ObservedCoopsSource,
  type ObservedNdbcSource,
} from '../../src/handlers/observedWaterSection.js';
import {
  OBSERVED_COVERAGE_LINE,
  OBSERVED_SECTION_HEADING,
  OBSERVED_SECTION_INTRO,
  PART_FAILURE_LINES,
  PART_HEADINGS,
  classifyCoopsBody,
  parseStationIndex,
  type StationIndex,
} from '../../src/utils/tides.js';
import { parseLatestObs, type LatestObs } from '../../src/utils/buoyObs.js';
import { formatSeaStateLegend } from '../../src/utils/marine.js';
import { logger } from '../../src/utils/logger.js';
import type { CoopsService, CoopsDataOutcome } from '../../src/services/coops.js';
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

/** A one-reading water-level answer at an arbitrary instant (same shape as the live capture). */
function waterAt(iso: string, feet = '7.774'): CoopsDataOutcome {
  return outcomeOf({ data: [{ t: iso, v: feet, s: '0.082', f: '0,0,0,0', q: 'p' }] });
}

// Points (the fixtures' own station positions).
const BOSTON = { latitude: 42.3584, longitude: -71.0598 }; // ~0.9 km to 8443970, ~34 km to buoy 44013
const LAKE_MICHIGAN = { latitude: 41.9, longitude: -87.5 }; // ~19 km to Calumet Harbor (LWD), ~6 km to CHII2
const OFFSHORE_GULF = { latitude: 27.2, longitude: -90.0 }; // ~3 km to KATP, no CO-OPS station in 25 km
const DENVER = { latitude: 39.7392, longitude: -104.9903 };
const PAGO_PAGO = { latitude: -14.2781, longitude: -170.7025 }; // ~1.4 km to water-level 1770000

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

function coopsOf(stubs: Stubs): CoopsService {
  return stubs.coops as unknown as CoopsService;
}
function ndbcOf(stubs: Stubs): NdbcService {
  return stubs.ndbc as unknown as NdbcService;
}

// ---------------------------------------------------------------------------
// Report-path stubs (pattern of tests/unit/marine-render-parity.test.ts)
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

async function run(
  point: { latitude: number; longitude: number },
  stubs: Stubs | undefined,
  extra: Record<string, unknown> = {}
): Promise<string> {
  const args = { ...point, ...extra };
  const result = stubs === undefined
    ? await handleGetMarineConditions(args, noaaService, openMeteoService, locationStore, geocodingService)
    : await handleGetMarineConditions(args, noaaService, openMeteoService, locationStore, geocodingService, coopsOf(stubs), ndbcOf(stubs));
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

/** The report above the section (the existing report, byte for byte, with GD1's joining newline removed). */
function reportAbove(text: string): string {
  return text.slice(0, text.indexOf(OBSERVED_SECTION_HEADING) - 1);
}

type Part = keyof typeof PART_HEADINGS;
const PART_ORDER: Part[] = ['tide', 'waterLevel', 'buoy'];

/** The part headings present in the section, in render order. */
function partsOf(section: string): Part[] {
  return section
    .split('\n')
    .filter((l) => l.startsWith('### '))
    .map((l) => {
      const part = PART_ORDER.find((p) => PART_HEADINGS[p] === l);
      if (part === undefined) throw new Error(`unknown part heading ${l}`);
      return part;
    });
}

/** One part block's lines, below its heading and up to the next part or the end. Throws when absent. */
function partLines(section: string, part: Part): string[] {
  const lines = section.split('\n');
  const start = lines.indexOf(PART_HEADINGS[part]);
  if (start === -1) throw new Error(`no ${part} part in:\n${section}`);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => l.startsWith('### '));
  return (end === -1 ? rest : rest.slice(0, end)).filter((l) => l !== '');
}

/** The section body below the intro and blank line. */
function bodyOf(section: string): string {
  return section.split('\n').slice(3).join('\n');
}

// ---------------------------------------------------------------------------

let warnSpy: MockInstance<typeof logger.warn>;

beforeEach(() => {
  vi.clearAllMocks();
  vi.setSystemTime(NOW);
  getStationsMock.mockRejectedValue(new Error('no station coverage'));
  // Every point takes the Open-Meteo path unless a test supplies a gridpoint.
  getGridpointDataMock.mockRejectedValue(new Error('no gridpoint'));
  getMarineMock.mockImplementation(async (lat: number, lon: number) => openMeteoCurrent(lat, lon, 'America/New_York'));
  warnSpy = vi.spyOn(logger, 'warn');
});

afterEach(() => {
  vi.useRealTimers();
  warnSpy.mockRestore();
});

describe('point shapes', () => {
  it('Boston renders all three parts, tide then water level then buoy, after the sea-state legend', async () => {
    const stubs = makeStubs();
    const text = await run(BOSTON, stubs);
    const section = sectionOf(text);

    expect(partsOf(section)).toEqual(['tide', 'waterLevel', 'buoy']);
    // The section follows the legend, and the legend is still rendered exactly once.
    const legend = formatSeaStateLegend();
    expect(count(text, legend)).toBe(1);
    expect(text.indexOf(legend) + legend.length).toBeLessThanOrEqual(text.indexOf(OBSERVED_SECTION_HEADING));
    expect(reportAbove(text).endsWith(legend)).toBe(true);

    const tide = partLines(section, 'tide');
    expect(tide[0]).toMatch(/^\*\*Station:\*\* BOSTON \(8443970\), 0\.\d km/);
    expect(tide[1]).toMatch(/^\*\*Datum:\*\* MLLW/);
    // 07:26Z is 2:26 AM EST (the handler's zone for this stubbed call is guessed from the coordinates).
    expect(tide[2]).toMatch(/^- High: Nov 29, 2026,\s2:26\sAM EST, 9\.6 ft \(2\.94 m\)$/);
    expect(stubs.coops.getTidePredictions).toHaveBeenCalledWith('8443970', NOW);

    const water = partLines(section, 'waterLevel');
    expect(water[1]).toBe('**Water level:** 7.8 ft (2.37 m) above MLLW (preliminary, not quality-controlled)');
    expect(stubs.coops.getLatestWaterLevel).toHaveBeenCalledWith('8443970', 'MLLW');

    const buoy = partLines(section, 'buoy');
    expect(buoy[0]).toMatch(/^\*\*Station:\*\* NDBC station 44013, 3\d\.\d km/);
  });

  it('Lake Michigan (NOAA gridpoint path) renders an LWD water level and a buoy, and no tide part', async () => {
    getGridpointDataMock.mockResolvedValue(gridpointWithWaves());
    const stubs = makeStubs();
    const text = await run(LAKE_MICHIGAN, stubs);
    expect(text).toMatch(/^# Marine Conditions Report - Lake Michigan/m);
    const section = sectionOf(text);

    expect(partsOf(section)).toEqual(['waterLevel', 'buoy']);
    expect(stubs.coops.getLatestWaterLevel).toHaveBeenCalledWith('9087044', 'LWD');
    expect(partLines(section, 'waterLevel')[1]).toBe(
      '**Water level:** 2.6 ft (0.78 m) above LWD (low water datum) (preliminary, not quality-controlled)'
    );
    expect(partLines(section, 'buoy')[0]).toMatch(/^\*\*Station:\*\* NDBC station CHII2, /);
    expect(stubs.coops.getTidePredictions).not.toHaveBeenCalled();
    // The NOAA path's legend is still rendered once, above the section.
    expect(count(text, formatSeaStateLegend())).toBe(1);
    expect(reportAbove(text).endsWith(formatSeaStateLegend())).toBe(true);
  });

  it('offshore Gulf renders the buoy part only', async () => {
    const text = await run(OFFSHORE_GULF, makeStubs());
    const section = sectionOf(text);
    expect(partsOf(section)).toEqual(['buoy']);
    expect(partLines(section, 'buoy')[0]).toMatch(/^\*\*Station:\*\* NDBC station KATP, /);
    expect(bodyOf(section)).not.toContain(OBSERVED_COVERAGE_LINE);
  });

  it('an inland point with every index read renders the coverage line only', async () => {
    const text = await run(DENVER, makeStubs());
    const section = sectionOf(text);
    expect(bodyOf(section)).toBe(OBSERVED_COVERAGE_LINE);
    expect(partsOf(section)).toEqual([]);
  });

  it('Pago Pago renders its times in Pacific/Pago_Pago (UTC-11), not Pacific/Apia (G176)', async () => {
    const text = await run(PAGO_PAGO, makeStubs());
    const section = sectionOf(text);
    expect(partsOf(section)).toEqual(['waterLevel']);
    const observed = partLines(section, 'waterLevel')[2];
    // 05:18Z on Nov 29 is 6:18 PM on Nov 28 in Pago Pago; Apia would read Nov 29.
    expect(observed).toMatch(/^\*\*Observed:\*\* Nov 28, 2026,\s6:18\sPM\s(?:SST|GMT-11) \(/);
  });
});

describe('failure and absence, per part', () => {
  it('a failed tide index renders the tide failure line and never the coverage line', async () => {
    const stubs = makeStubs();
    stubs.coops.getTideStations.mockRejectedValue(new Error('CO-OPS is not available'));
    // Denver: the other two parts are none-nearby, so only the index failure stands between this and the claim.
    const section = sectionOf(await run(DENVER, stubs));
    expect(partsOf(section)).toEqual(['tide']);
    expect(partLines(section, 'tide')).toEqual([PART_FAILURE_LINES.tide]);
    expect(bodyOf(section)).not.toContain(OBSERVED_COVERAGE_LINE);
    expect(warnSpy).toHaveBeenCalledWith('Observed water section part failed', { part: 'tide', securityEvent: false });
  });

  it('a trimmed tide index with a hit in the retained prefix is failed, and the data call is never made', async () => {
    const stubs = makeStubs();
    stubs.coops.getTideStations.mockResolvedValue({ ...TIDE_INDEX, trimmed: true });
    const section = sectionOf(await run(BOSTON, stubs));
    expect(partLines(section, 'tide')).toEqual([PART_FAILURE_LINES.tide]);
    expect(stubs.coops.getTidePredictions).not.toHaveBeenCalled();
    expect(partsOf(section)).toEqual(['tide', 'waterLevel', 'buoy']);
  });

  it('a trimmed index or row set with no hit is failed, not none-nearby, in every part', async () => {
    const stubs = makeStubs();
    stubs.coops.getTideStations.mockResolvedValue({ ...TIDE_INDEX, trimmed: true });
    stubs.coops.getWaterLevelStations.mockResolvedValue({ ...WATER_INDEX, trimmed: true });
    stubs.ndbc.getLatestObservations.mockResolvedValue({ ...NDBC_OBS, trimmed: true });
    const section = sectionOf(await run(DENVER, stubs));
    expect(partsOf(section)).toEqual(['tide', 'waterLevel', 'buoy']);
    expect(partLines(section, 'tide')).toEqual([PART_FAILURE_LINES.tide]);
    expect(partLines(section, 'waterLevel')).toEqual([PART_FAILURE_LINES.waterLevel]);
    expect(partLines(section, 'buoy')).toEqual([PART_FAILURE_LINES.buoy]);
    expect(bodyOf(section)).not.toContain(OBSERVED_COVERAGE_LINE);
  });

  it('a trimmed water-level index or buoy row set with a hit is failed', async () => {
    const stubs = makeStubs();
    stubs.coops.getWaterLevelStations.mockResolvedValue({ ...WATER_INDEX, trimmed: true });
    stubs.ndbc.getLatestObservations.mockResolvedValue({ ...NDBC_OBS, trimmed: true });
    const section = sectionOf(await run(BOSTON, stubs));
    expect(partLines(section, 'waterLevel')).toEqual([PART_FAILURE_LINES.waterLevel]);
    expect(partLines(section, 'buoy')).toEqual([PART_FAILURE_LINES.buoy]);
    expect(stubs.coops.getLatestWaterLevel).not.toHaveBeenCalled();
  });

  it('a 403 on predictions renders the tide failure line beside the other parts', async () => {
    const stubs = makeStubs();
    stubs.coops.getTidePredictions.mockRejectedValue(new Error('CO-OPS throttled'));
    const section = sectionOf(await run(BOSTON, stubs));
    expect(partsOf(section)).toEqual(['tide', 'waterLevel', 'buoy']);
    expect(partLines(section, 'tide')).toEqual([PART_FAILURE_LINES.tide]);
    expect(partLines(section, 'waterLevel')[0]).toMatch(/^\*\*Station:\*\* Boston \(8443970\)/);
  });

  it('a failed buoy file and a failed water-level call render their own failure lines', async () => {
    const stubs = makeStubs();
    stubs.coops.getLatestWaterLevel.mockRejectedValue(new Error('CO-OPS request timed out'));
    stubs.ndbc.getLatestObservations.mockRejectedValue(new Error('NDBC is not available'));
    const section = sectionOf(await run(BOSTON, stubs));
    expect(partLines(section, 'waterLevel')).toEqual([PART_FAILURE_LINES.waterLevel]);
    expect(partLines(section, 'buoy')).toEqual([PART_FAILURE_LINES.buoy]);
  });

  it('no-data on predictions renders the station no-recent-reading line', async () => {
    const stubs = makeStubs();
    stubs.coops.getTidePredictions.mockResolvedValue({ kind: 'no-data' });
    const section = sectionOf(await run(BOSTON, stubs));
    expect(partLines(section, 'tide')).toEqual(['Station BOSTON (8443970) published no recent reading.']);
  });

  it('a water level older than 3 hours renders the no-recent-reading line', async () => {
    const stubs = makeStubs();
    // 3 h 1 min before NOW.
    stubs.coops.getLatestWaterLevel.mockResolvedValue(waterAt('2026-11-29 02:29'));
    const section = sectionOf(await run(BOSTON, stubs));
    expect(partLines(section, 'waterLevel')).toEqual(['Station Boston (8443970) published no recent reading.']);
  });

  it('a water level 2 h 59 min old is shown (the stale boundary)', async () => {
    const stubs = makeStubs();
    stubs.coops.getLatestWaterLevel.mockResolvedValue(waterAt('2026-11-29 02:31'));
    const section = sectionOf(await run(BOSTON, stubs));
    expect(partLines(section, 'waterLevel')[1]).toMatch(/^\*\*Water level:\*\* 7\.8 ft/);
  });

  it('datum-unavailable renders no water-level part, no failure line and no coverage line', async () => {
    const stubs = makeStubs();
    stubs.coops.getLatestWaterLevel.mockResolvedValue({ kind: 'datum-unavailable' });
    const section = sectionOf(await run(BOSTON, stubs));
    expect(partsOf(section)).toEqual(['tide', 'buoy']);
    expect(bodyOf(section)).not.toContain(PART_FAILURE_LINES.waterLevel);
    expect(bodyOf(section)).not.toContain(OBSERVED_COVERAGE_LINE);
  });

  it('a predictions call answered with a water-level body is failed, not data', async () => {
    const stubs = makeStubs();
    stubs.coops.getTidePredictions.mockResolvedValue(BOSTON_WATER);
    const section = sectionOf(await run(BOSTON, stubs));
    expect(partLines(section, 'tide')).toEqual([PART_FAILURE_LINES.tide]);
  });
});

describe('report paths and byte identity', () => {
  it('when Open-Meteo throws the tool rejects as before, and the abandoned fetch leaves no unhandled rejection', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      getMarineMock.mockRejectedValue(new Error('Open-Meteo down'));
      const stubs = makeStubs();
      // Every section leg rejects too, after the report has already failed.
      const late = (): Promise<never> => new Promise((_, reject) => setTimeout(() => reject(new Error('late')), 5));
      stubs.coops.getTideStations.mockImplementation(late);
      stubs.coops.getWaterLevelStations.mockImplementation(late);
      stubs.ndbc.getLatestObservations.mockImplementation(late);

      await expect(run(BOSTON, stubs)).rejects.toThrow('Open-Meteo down');
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(stubs.coops.getTideStations).toHaveBeenCalledTimes(1);
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('the Open-Meteo no-current-data early return still gets the section', async () => {
    getMarineMock.mockImplementation(async (lat: number, lon: number) => {
      const data = openMeteoCurrent(lat, lon, 'America/New_York');
      delete data.current;
      return data;
    });
    const text = await run(BOSTON, makeStubs());
    expect(text).toContain('⚠️ **No current marine conditions data available for this location.**\n\n' + OBSERVED_SECTION_HEADING);
    expect(partsOf(sectionOf(text))).toEqual(['tide', 'waterLevel', 'buoy']);
  });

  it('services undefined: byte-identical to the five-argument call, and no section is started', async () => {
    const five = await run(BOSTON, undefined);
    const explicit = (
      await handleGetMarineConditions(BOSTON, noaaService, openMeteoService, locationStore, geocodingService, undefined, undefined)
    ).content[0].text;
    const stubs = makeStubs();
    const coopsOnly = (
      await handleGetMarineConditions(BOSTON, noaaService, openMeteoService, locationStore, geocodingService, coopsOf(stubs), undefined)
    ).content[0].text;

    // Construct check on each side first (G10): both rendered a report.
    for (const t of [five, explicit, coopsOnly]) expect(t).toMatch(/^# Marine Conditions Report$/m);
    expect(explicit).toBe(five);
    expect(coopsOnly).toBe(five);
    expect(count(five, OBSERVED_SECTION_HEADING)).toBe(0);
    expect(stubs.coops.getTideStations).not.toHaveBeenCalled();
    expect(stubs.coops.getWaterLevelStations).not.toHaveBeenCalled();
  });

  it('with the section, the report above it is byte-identical to the five-argument report', async () => {
    const five = await run(BOSTON, undefined);
    const withSection = await run(BOSTON, makeStubs());
    expect(five).toMatch(/^# Marine Conditions Report$/m);
    expect(reportAbove(withSection)).toBe(five);
    expect(withSection).toBe(`${five}\n${sectionOf(withSection)}`);
  });
});

describe('fetchObservedWaterData', () => {
  it('never rejects when every service method throws synchronously', async () => {
    const boom = (): never => {
      throw new Error('sync');
    };
    const coops = {
      getTideStations: boom,
      getWaterLevelStations: boom,
      getTidePredictions: boom,
      getLatestWaterLevel: boom,
    } as unknown as ObservedCoopsSource;
    const ndbc = { getLatestObservations: boom } as unknown as ObservedNdbcSource;
    const data = await fetchObservedWaterData(BOSTON.latitude, BOSTON.longitude, coops, ndbc, NOW);
    expect([data.tide.kind, data.waterLevel.kind, data.buoy.kind]).toEqual(['failed', 'failed', 'failed']);
    expect(renderObservedSection(data, 'America/New_York')).not.toContain(OBSERVED_COVERAGE_LINE);
  });
});

describe('appendObservedSection render boundary (diff-review codex-B2)', () => {
  it('a section that throws while rendering leaves the report unchanged and warns once', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const nowMs = Date.UTC(2026, 10, 29, 5, 30);
    const data = {
      nowMs,
      tide: {
        kind: 'shown' as const,
        near: {
          station: { id: '8443970', name: 'Boston', lat: 42.35, lng: -71.05, greatlakes: false },
          distanceKm: 1,
          bearing: 0,
        },
        predictions: [{ timeMs: nowMs + 3_600_000, feet: 9.6, kind: 'H' as const }],
      },
      waterLevel: { kind: 'none-nearby' as const },
      buoy: { kind: 'none-nearby' as const },
    };
    const report = '# Marine Conditions Report\n\nbody\n';
    // A non-IANA zone makes the time formatter throw a RangeError.
    const out = await appendObservedSection(report, Promise.resolve(data), 'Not/A_Zone');
    expect(out).toBe(report);
    const renderWarns = warn.mock.calls.filter(([msg]) => msg === 'Observed water section render failed; omitting it');
    expect(renderWarns).toHaveLength(1);
    warn.mockRestore();
  });
});
