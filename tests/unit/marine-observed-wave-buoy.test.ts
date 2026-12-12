/**
 * The fifth observed part, `### Wave buoy (Australia)` (plan-pacific-marine-observations T3, S6-S10).
 *
 * Drives `fetchObservedWaterData` and `appendObservedSection` with the stub shape of
 * `marine-observed-water-temp.test.ts`: four-method CO-OPS, two-method water temperature, NDBC, and
 * a separate one-method wave-buoy source. The wave-buoy source has no default in any helper (G95).
 *
 * Assertions about the section read the section parsed out of the report first (G96). Whole-text pins
 * flatten ICU's narrow no-break space (G75).
 */

import { readFileSync } from 'node:fs';
import { describe, it, expect, vi, beforeEach, afterEach, type Mock, type MockInstance } from 'vitest';
import {
  appendObservedSection,
  fetchObservedWaterData,
  type ObservedWaterData,
  type ObservedWaveBuoySource,
} from '../../src/handlers/observedWaterSection.js';
import type { CoopsService } from '../../src/services/coops.js';
import type { ImosService } from '../../src/services/imos.js';
import type { NdbcService } from '../../src/services/ndbc.js';
import { parseImosWaves, type ImosWaveRow } from '../../src/utils/imosBuoys.js';
import { markLogged } from '../../src/utils/loggedFailure.js';
import { logger } from '../../src/utils/logger.js';
import type { CoopsStationRow } from '../../src/utils/tides.js';

// ---------------------------------------------------------------------------
// Clock and fixtures
// ---------------------------------------------------------------------------

/** The capture time of the fixture; the Sydney buoy's newest row is 18:00Z. */
const NOW = Date.UTC(2026, 11, 12, 20, 14);
const MINUTE = 60_000;
const ZONE = 'Australia/Sydney';

const ROWS: ImosWaveRow[] = parseImosWaves(
  JSON.parse(readFileSync(new URL('../fixtures/imos/recent-waves.json', import.meta.url), 'utf8'))
);

interface Point {
  lat: number;
  lon: number;
}
const SYDNEY: Point = { lat: -33.87, lon: 151.21 };
/** Inside the request box, over 50 km from every buoy. */
const ALICE_SPRINGS: Point = { lat: -23.7, lon: 133.88 };
/** Outside the request box. */
const AUCKLAND: Point = { lat: -36.85, lon: 174.76 };
const BOSTON: Point = { lat: 42.3584, lon: -71.0598 };

/** A synthetic NOAA station about 1 km from SYDNEY. */
const NOAA_STATION: CoopsStationRow = { id: '9999901', name: 'Test Wharf', lat: -33.861, lng: 151.21, greatlakes: false };

const HEADING = '## 🌊 Observed Water Levels, Tides and Buoys';
const OLD_INTRO = '*Observed and preliminary data from NOAA CO-OPS and NDBC — not for navigation.*';
const NEW_INTRO =
  '*Observed and preliminary data from NOAA CO-OPS, NOAA NDBC and Australian wave buoys (IMOS/AODN) — not for navigation.*';
const COVERAGE =
  'No NOAA tide or water-level station lies within 25 km of this point, and no reporting NDBC buoy within 50 km. ' +
  'Observed water levels and buoys are US-centred (NOAA CO-OPS, NDBC).';
/** The same line above an Australian part: no sentence that buoys are US-centred. */
const COVERAGE_AU =
  'No NOAA tide or water-level station lies within 25 km of this point, and no reporting NDBC buoy within 50 km.';
const SYDNEY_BLOCK = [
  '### Wave buoy (Australia)',
  '- **Station:** Sydney, 20.6 km (12.8 mi) NE of this point',
  '- **Operator:** Manly Hydraulics Laboratory -NSW Department of Planning, Industry and Environment',
  '- **Observed:** Dec 13, 2026, 5:00 AM GMT+11 (2.2 hours ago)',
  '- **Waves:** height 1.1m (3.6ft), peak period 12.1s, from SSE (168°)',
  '',
  "*One buoy's reading, not quality controlled. It may sit in different water from this point, for example inside a bay or across a headland.*",
  '',
  "*Source: Data was sourced from Australia's Integrated Marine Observing System (IMOS) - IMOS is enabled by the National Collaborative Research Infrastructure strategy (NCRIS). AODN, CC BY 4.0.*",
].join('\n');
const FAILURE_BLOCK = '### Wave buoy (Australia)\nAustralian wave buoy readings could not be retrieved.';
/** The four NOAA parts when every one failed. */
const NOAA_FAILED = [
  '### Tide predictions\nTide predictions could not be retrieved.',
  '### Water level now\nThe current water level could not be retrieved.',
  '### Water temperature\nThe water temperature could not be retrieved.',
  '### Buoy observation\nBuoy observations could not be retrieved.',
].join('\n\n');

// ---------------------------------------------------------------------------
// Service stubs
// ---------------------------------------------------------------------------

interface Noaa {
  coops: {
    getTideStations: Mock<CoopsService['getTideStations']>;
    getWaterLevelStations: Mock<CoopsService['getWaterLevelStations']>;
    getTidePredictions: Mock<CoopsService['getTidePredictions']>;
    getLatestWaterLevel: Mock<CoopsService['getLatestWaterLevel']>;
  };
  waterTemp: {
    getWaterTempStations: Mock<CoopsService['getWaterTempStations']>;
    getLatestWaterTemperature: Mock<CoopsService['getLatestWaterTemperature']>;
  };
  ndbc: { getLatestObservations: Mock<NdbcService['getLatestObservations']> };
}

/** Every NOAA list is read, complete, and (by default) holds nothing near any point used here. */
function emptyNoaa(): Noaa {
  return {
    coops: {
      getTideStations: vi.fn<CoopsService['getTideStations']>(async () => ({ stations: [], trimmed: false })),
      getWaterLevelStations: vi.fn<CoopsService['getWaterLevelStations']>(async () => ({ stations: [], trimmed: false })),
      getTidePredictions: vi.fn<CoopsService['getTidePredictions']>(async () => ({
        kind: 'data',
        product: 'predictions',
        predictions: [{ timeMs: NOW + 3 * 60 * MINUTE, feet: 4.5, kind: 'H' }],
      })),
      getLatestWaterLevel: vi.fn<CoopsService['getLatestWaterLevel']>(async () => ({
        kind: 'data',
        product: 'water_level',
        readings: [{ timeMs: NOW - 12 * MINUTE, feet: 2.5, quality: 'p' }],
      })),
    },
    waterTemp: {
      getWaterTempStations: vi.fn<CoopsService['getWaterTempStations']>(async () => ({ stations: [], trimmed: false })),
      getLatestWaterTemperature: vi.fn<CoopsService['getLatestWaterTemperature']>(async () => ({
        kind: 'data',
        readings: [{ timeMs: NOW - 12 * MINUTE, celsius: 20, flags: '0,0,0' }],
      })),
    },
    ndbc: { getLatestObservations: vi.fn<NdbcService['getLatestObservations']>(async () => ({ rows: [], trimmed: false })) },
  };
}

/** One synthetic station and one synthetic buoy beside `at`, so all four NOAA parts show there. */
function shownNoaa(at: Point): Noaa {
  const noaa = emptyNoaa();
  const station = { ...NOAA_STATION, lat: at.lat + 0.02, lng: at.lon + 0.02 };
  noaa.coops.getTideStations.mockResolvedValue({ stations: [station], trimmed: false });
  noaa.coops.getWaterLevelStations.mockResolvedValue({ stations: [station], trimmed: false });
  noaa.waterTemp.getWaterTempStations.mockResolvedValue({
    stations: [{ ...station, waterTempSensor: 'active' }],
    trimmed: false,
  });
  noaa.ndbc.getLatestObservations.mockResolvedValue({
    rows: [{ id: '55099', lat: at.lat + 0.03, lon: at.lon + 0.03, timeMs: NOW - 14 * MINUTE, wvht: 1.2 }],
    trimmed: false,
  });
  return noaa;
}

function failedNoaa(): Noaa {
  const noaa = emptyNoaa();
  noaa.coops.getTideStations.mockRejectedValue(new Error('down'));
  noaa.coops.getWaterLevelStations.mockRejectedValue(new Error('down'));
  noaa.waterTemp.getWaterTempStations.mockRejectedValue(new Error('down'));
  noaa.ndbc.getLatestObservations.mockRejectedValue(new Error('down'));
  return noaa;
}

interface WaveStub {
  getRecentWaves: Mock<ImosService['getRecentWaves']>;
}
function waves(): WaveStub {
  return { getRecentWaves: vi.fn<ImosService['getRecentWaves']>(async () => ROWS) };
}
function failingWaves(error: unknown): WaveStub {
  return { getRecentWaves: vi.fn<ImosService['getRecentWaves']>().mockRejectedValue(error) };
}

const REPORT = '# Marine Conditions Report\n\nbody\n';

function fetch6(at: Point, noaa: Noaa): Promise<ObservedWaterData> {
  return fetchObservedWaterData(at.lat, at.lon, noaa.coops, noaa.ndbc, NOW, noaa.waterTemp);
}
function fetch7(at: Point, noaa: Noaa, source: ObservedWaveBuoySource | undefined): Promise<ObservedWaterData> {
  return fetchObservedWaterData(at.lat, at.lon, noaa.coops, noaa.ndbc, NOW, noaa.waterTemp, source);
}
/** The finished report of the six-argument call: today's output. */
function text6(at: Point, noaa: Noaa): Promise<string> {
  return appendObservedSection(REPORT, fetch6(at, noaa), ZONE);
}
function text7(at: Point, noaa: Noaa, source: ObservedWaveBuoySource | undefined): Promise<string> {
  return appendObservedSection(REPORT, fetch7(at, noaa, source), ZONE);
}

// ---------------------------------------------------------------------------
// Parsing helpers (G96)
// ---------------------------------------------------------------------------

/** Collapse any ICU whitespace so a U+202F cannot hide in an expectation (G75). */
function flat(s: string): string {
  return s.replace(/[\u202F\u00A0]/g, ' ');
}

/** The section, flattened. Throws unless the report is intact above exactly one section. */
function sectionOf(text: string): string {
  const parts = text.split(`${HEADING}\n`);
  if (parts.length !== 2 || parts[0] !== `${REPORT}\n`) throw new Error(`no single section in:\n${text}`);
  return flat(`${HEADING}\n${parts[1]}`);
}

function introOf(section: string): string | undefined {
  return section.split('\n')[1];
}
function headingsOf(section: string): string[] {
  return section.split('\n').filter((l) => l.startsWith('### '));
}

let warnSpy: MockInstance<typeof logger.warn>;
let infoSpy: MockInstance<typeof logger.info>;
let errorSpy: MockInstance<typeof logger.error>;
let debugSpy: MockInstance<typeof logger.debug>;

beforeEach(() => {
  warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  infoSpy = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
  debugSpy = vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
});

function allLogCalls(): unknown[][] {
  return [warnSpy, infoSpy, errorSpy, debugSpy].flatMap((s) => s.mock.calls as unknown[][]);
}

// ---------------------------------------------------------------------------

describe('byte identity with the six-argument call', () => {
  const noaaStates: Array<[string, (at: Point) => Noaa]> = [
    ['every NOAA part empty', emptyNoaa],
    ['every NOAA part shown', shownNoaa],
    ['every NOAA part failed', failedNoaa],
  ];
  for (const [label, make] of noaaStates) {
    it(`no source: ${label}`, async () => {
      const before = await text6(SYDNEY, make(SYDNEY));
      expect(introOf(sectionOf(before))).toBe(OLD_INTRO);
      expect(await text7(SYDNEY, make(SYDNEY), undefined)).toBe(before);
    });

    it(`outside the box with a source, zero calls: ${label}`, async () => {
      for (const at of [AUCKLAND, BOSTON]) {
        const source = waves();
        const before = await text6(at, make(at));
        expect(introOf(sectionOf(before))).toBe(OLD_INTRO);
        expect(await text7(at, make(at), source)).toBe(before);
        expect(source.getRecentWaves).not.toHaveBeenCalled();
      }
    });

    it(`inside the box with no buoy in range, one call and no Australian text: ${label}`, async () => {
      const source = waves();
      const after = await text7(ALICE_SPRINGS, make(ALICE_SPRINGS), source);
      expect(after).toBe(await text6(ALICE_SPRINGS, make(ALICE_SPRINGS)));
      expect(after).not.toMatch(/Austral|IMOS/);
      expect(source.getRecentWaves).toHaveBeenCalledTimes(1);
      expect(source.getRecentWaves).toHaveBeenCalledWith(NOW);
    });
  }

  it('the shown state does show all four NOAA parts at every point compared above', async () => {
    for (const at of [SYDNEY, AUCKLAND, BOSTON, ALICE_SPRINGS]) {
      expect(headingsOf(sectionOf(await text6(at, shownNoaa(at))))).toEqual([
        '### Tide predictions',
        '### Water level now',
        '### Water temperature',
        '### Buoy observation',
      ]);
    }
  });

  it('the coverage line alone and all four failures keep their text', async () => {
    expect(sectionOf(await text7(ALICE_SPRINGS, emptyNoaa(), waves()))).toBe(`${HEADING}\n${OLD_INTRO}\n\n${COVERAGE}`);
    expect(sectionOf(await text6(SYDNEY, failedNoaa()))).toBe(`${HEADING}\n${OLD_INTRO}\n\n${NOAA_FAILED}`);
  });

  it('an empty section stays empty when a datum is refused and no Australian buoy is in range', async () => {
    const refused = (at: Point): Noaa => {
      const noaa = emptyNoaa();
      noaa.coops.getWaterLevelStations.mockResolvedValue({
        stations: [{ ...NOAA_STATION, lat: at.lat, lng: at.lon }],
        trimmed: false,
      });
      noaa.coops.getLatestWaterLevel.mockResolvedValue({ kind: 'datum-unavailable' });
      return noaa;
    };
    expect(await text7(ALICE_SPRINGS, refused(ALICE_SPRINGS), waves())).toBe(REPORT);
    // With a buoy in range the block stands alone: no coverage line was earned.
    expect(sectionOf(await text7(SYDNEY, refused(SYDNEY), waves()))).toBe(
      `${HEADING}\n${NEW_INTRO}\n\n${SYDNEY_BLOCK}`
    );
  });

  it('carries the waveBuoyAu key only with a source and a point inside the box', async () => {
    const noKey = ['buoy', 'nowMs', 'tide', 'waterLevel', 'waterTemp'];
    expect(Object.keys(await fetch7(SYDNEY, emptyNoaa(), undefined)).sort()).toEqual(noKey);
    expect(Object.keys(await fetch7(AUCKLAND, emptyNoaa(), waves())).sort()).toEqual(noKey);
    expect((await fetch7(ALICE_SPRINGS, emptyNoaa(), waves())).waveBuoyAu).toEqual({ kind: 'none-nearby' });
    expect((await fetch7(SYDNEY, emptyNoaa(), waves())).waveBuoyAu?.kind).toBe('shown');
  });

  it('logs nothing outside the box, with no buoy in range, or for a shown buoy', async () => {
    for (const at of [AUCKLAND, ALICE_SPRINGS, SYDNEY]) await text7(at, emptyNoaa(), waves());
    expect(allLogCalls()).toEqual([]);
  });
});

describe('a shown buoy', () => {
  it('Sydney with the four NOAA parts empty, pinned whole: heading, new intro, coverage line, block', async () => {
    const text = await text7(SYDNEY, emptyNoaa(), waves());
    expect(sectionOf(text)).toBe(`${HEADING}\n${NEW_INTRO}\n\n${COVERAGE_AU}\n\n${SYDNEY_BLOCK}`);
  });

  it('all five parts shown: tide, level, temperature, NDBC, Australia, and no coverage line', async () => {
    const section = sectionOf(await text7(SYDNEY, shownNoaa(SYDNEY), waves()));
    expect(introOf(section)).toBe(NEW_INTRO);
    expect(headingsOf(section)).toEqual([
      '### Tide predictions',
      '### Water level now',
      '### Water temperature',
      '### Buoy observation',
      '### Wave buoy (Australia)',
    ]);
    expect(section).not.toContain(COVERAGE_AU);

    // Everything between the intro and the new block is the six-argument body, and the block ends the section.
    const before = sectionOf(await text6(SYDNEY, shownNoaa(SYDNEY)));
    expect(section).toBe(`${before.replace(OLD_INTRO, NEW_INTRO)}\n\n${SYDNEY_BLOCK}`);
  });

  it('beside an NDBC failure: no coverage line, the NDBC line first', async () => {
    const noaa = emptyNoaa();
    noaa.ndbc.getLatestObservations.mockRejectedValue(new Error('down'));
    expect(sectionOf(await text7(SYDNEY, noaa, waves()))).toBe(
      `${HEADING}\n${NEW_INTRO}\n\n### Buoy observation\nBuoy observations could not be retrieved.\n\n${SYDNEY_BLOCK}`
    );
  });
});

describe('a failed buoy fetch', () => {
  it('beside four empty parts: the coverage line and the failure line both show', async () => {
    expect(sectionOf(await text7(SYDNEY, emptyNoaa(), failingWaves(new Error('down'))))).toBe(
      `${HEADING}\n${NEW_INTRO}\n\n${COVERAGE_AU}\n\n${FAILURE_BLOCK}`
    );
  });

  it('with no buoy in range of the point the failure is still stated', async () => {
    const section = sectionOf(await text7(ALICE_SPRINGS, emptyNoaa(), failingWaves(new Error('down'))));
    expect(section.endsWith(`\n\n${FAILURE_BLOCK}`)).toBe(true);
  });

  it('beside four failed parts: five failure blocks and no coverage line', async () => {
    expect(sectionOf(await text7(SYDNEY, failedNoaa(), failingWaves(new Error('down'))))).toBe(
      `${HEADING}\n${NEW_INTRO}\n\n${NOAA_FAILED}\n\n${FAILURE_BLOCK}`
    );
  });

  it('an unmarked failure gives one section warn that names the part only', async () => {
    const leaky = new Error('Sydney Manly Hydraulics Laboratory -33.87 151.21 https://geoserver-123.aodn.org.au');
    await text7(SYDNEY, emptyNoaa(), failingWaves(leaky));
    expect(allLogCalls()).toEqual([
      ['Observed water section part failed', { part: 'waveBuoyAu', securityEvent: false }],
    ]);
  });

  it('a failure its service already logged gives no section warn and the same text', async () => {
    const logged = new Error('IMOS wave buoy request timed out');
    markLogged(logged);
    const section = sectionOf(await text7(SYDNEY, emptyNoaa(), failingWaves(logged)));
    expect(section.endsWith(`\n\n${FAILURE_BLOCK}`)).toBe(true);
    expect(allLogCalls()).toEqual([]);
  });

  it('a source that throws synchronously is a failure, never a rejection, and is asked once', async () => {
    const source: WaveStub = {
      getRecentWaves: vi.fn<ImosService['getRecentWaves']>(() => {
        throw new Error('sync');
      }),
    };
    expect((await fetch7(SYDNEY, emptyNoaa(), source)).waveBuoyAu).toEqual({ kind: 'failed' });
    expect(source.getRecentWaves).toHaveBeenCalledTimes(1);
  });
});
