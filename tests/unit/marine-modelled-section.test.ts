/**
 * The modelled-water section of `get_marine_conditions` (plan-marine-modelled-tide-sst T3:
 * GD6, GD7, GD8).
 *
 * Drives the real `handleGetMarineConditions` and the real section module with stub services,
 * stubbed at the methods the code calls (G70). The modelled source is a separate
 * `getSeaLevelAndTemperature` fake; no existing fake changes (G167). No I/O, no wall clock (the
 * system time is pinned).
 *
 * Every assertion about the section reads the section block parsed out of the report first (G96).
 */

import { describe, it, expect, vi, beforeEach, afterEach, type Mock, type MockInstance } from 'vitest';
import { readFileSync } from 'node:fs';
import { handleGetMarineConditions } from '../../src/handlers/marineConditionsHandler.js';
import {
  appendModelledSection,
  fetchModelledWaterData,
  type ModelledWaterData,
  type ModelledWaterSource,
} from '../../src/handlers/modelledWaterSection.js';
import type { ObservedWaterData, TideOutcome } from '../../src/handlers/observedWaterSection.js';
import { MODELLED_SECTION_HEADING } from '../../src/utils/modelledTide.js';
import {
  OBSERVED_SECTION_HEADING,
  tidePredictionsInWindow,
  type CoopsStationRow,
  type NearestStation,
  type TidePrediction,
} from '../../src/utils/tides.js';
import { formatSeaStateLegend } from '../../src/utils/marine.js';
import { logger } from '../../src/utils/logger.js';
import { markLogged } from '../../src/utils/loggedFailure.js';
import { ServiceUnavailableError } from '../../src/errors/ApiError.js';
import type { CoopsService } from '../../src/services/coops.js';
import type { NdbcService } from '../../src/services/ndbc.js';
import type { OpenMeteoMarineResponse, OpenMeteoSeaLevelResponse } from '../../src/types/openmeteo.js';
import type { GridpointResponse } from '../../src/types/noaa.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';

// ---------------------------------------------------------------------------
// Clock, points and bodies
// ---------------------------------------------------------------------------

const HOUR = 3_600_000;
/** 21:30Z; the synthetic series starts at 20:00Z (one past hour before the current hour). */
const NOW = Date.UTC(2026, 11, 3, 21, 30);
const SERIES_START = Date.UTC(2026, 11, 3, 20, 0);

/** Off Lisbon: not US, no NOAA marine region, so the Open-Meteo path. Digits chosen to be findable. */
const LISBON_OFFSHORE = { latitude: 38.6137, longitude: -9.4721 };
/** Lake Michigan: the NOAA gridpoint path when a gridpoint is supplied. */
const LAKE_MICHIGAN = { latitude: 41.9, longitude: -87.5 };

function stamp(ms: number): string {
  return new Date(ms).toISOString().slice(0, 16);
}

/** A semidiurnal-like series, 0.5 m amplitude, so the range is far above the small-range line. */
function seaLevelBody(options: {
  sst: number | null;
  heights?: 'tide' | 'none' | 'all-null';
  samples?: number;
}): OpenMeteoSeaLevelResponse {
  const samples = options.samples ?? 56;
  const time: string[] = [];
  const level: (number | null)[] = [];
  for (let i = 0; i < samples; i++) {
    time.push(stamp(SERIES_START + i * HOUR));
    level.push(options.heights === 'all-null' ? null : Number((0.5 * Math.cos((2 * Math.PI * i) / 12.42)).toFixed(3)));
  }
  const body: OpenMeteoSeaLevelResponse = {
    current: { time: stamp(Date.UTC(2026, 11, 3, 21, 15)), sea_surface_temperature: options.sst },
  };
  if (options.heights !== 'none') body.hourly = { time, sea_level_height_msl: level };
  return body;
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

function openMeteoCurrent(lat: number, lon: number): OpenMeteoMarineResponse {
  return {
    latitude: lat,
    longitude: lon,
    generationtime_ms: 0.5,
    utc_offset_seconds: 0,
    timezone: 'Europe/Lisbon',
    timezone_abbreviation: 'X',
    elevation: 0,
    current: { time: '2026-12-03T21:00', interval: 3600, wave_height: 1.2, wave_direction: 200, wave_period: 7 },
  } as OpenMeteoMarineResponse;
}

function gridpointWithWaves(): GridpointResponse {
  const interval = `${new Date(NOW - HOUR).toISOString()}/P1D`;
  return {
    properties: {
      updateTime: '2026-12-03T20:00:00Z',
      waveHeight: { uom: 'wmoUnit:m', values: [{ validTime: interval, value: 0.6 }] },
      wavePeriod: { uom: 'nwsUnit:s', values: [{ validTime: interval, value: 4 }] },
    },
  } as unknown as GridpointResponse;
}

/** Observed stubs whose every index is empty: every part `none-nearby`, so the coverage line. */
function emptyObservedStubs(): { coops: CoopsService; ndbc: NdbcService } {
  return {
    coops: {
      getTideStations: vi.fn(async () => ({ stations: [], trimmed: false })),
      getWaterLevelStations: vi.fn(async () => ({ stations: [], trimmed: false })),
      getTidePredictions: vi.fn(),
      getLatestWaterLevel: vi.fn(),
    } as unknown as CoopsService,
    ndbc: { getLatestObservations: vi.fn(async () => ({ rows: [], trimmed: false })) } as unknown as NdbcService,
  };
}

type SeaLevelMock = Mock<ModelledWaterSource['getSeaLevelAndTemperature']>;

function sourceReturning(body: unknown): { source: ModelledWaterSource; mock: SeaLevelMock } {
  const mock = vi.fn<ModelledWaterSource['getSeaLevelAndTemperature']>(
    async () => body as OpenMeteoSeaLevelResponse
  );
  return { source: { getSeaLevelAndTemperature: mock }, mock };
}

async function runHandler(
  point: { latitude: number; longitude: number },
  seaLevel: ModelledWaterSource | undefined
): Promise<string> {
  const { coops, ndbc } = emptyObservedStubs();
  const result = seaLevel === undefined
    ? await handleGetMarineConditions(point, noaaService, openMeteoService, locationStore, geocodingService, coops, ndbc)
    : await handleGetMarineConditions(point, noaaService, openMeteoService, locationStore, geocodingService, coops, ndbc, seaLevel);
  return result.content[0].text;
}

// ---------------------------------------------------------------------------
// Parsing helpers (G96)
// ---------------------------------------------------------------------------

const INTRO =
  '*Modelled by Open-Meteo Marine from Copernicus Marine Service ocean models (about 8 km grid), not observed. Not for navigation.*';
const TIDE_HEADING = '### Modelled high and low tide';
const SST_LINE = /^\*\*Sea surface temperature \(modelled\):\*\* -?\d+\.\d°F \(-?\d+\.\d°C\)$/;

function count(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

/** The section block, from its heading to the end. Throws unless exactly one well-formed section. */
function sectionOf(text: string): string {
  const n = count(text, MODELLED_SECTION_HEADING);
  if (n !== 1) throw new Error(`expected one modelled section, found ${n} in:\n${text}`);
  const section = text.slice(text.indexOf(MODELLED_SECTION_HEADING));
  const lines = section.split('\n');
  if (lines[1] !== INTRO || lines[2] !== '') {
    throw new Error(`section does not open with the heading, the intro and a blank line:\n${section}`);
  }
  return section;
}

/**
 * The report above the section, with the separator removed. Both wiring cases carry an observed
 * section, which ends without a newline, so the join is a blank line: two newlines.
 */
function reportAbove(text: string): string {
  const above = text.slice(0, text.indexOf(MODELLED_SECTION_HEADING));
  expect(above.endsWith('\n\n')).toBe(true);
  return above.slice(0, -2);
}

function sstLines(section: string): string[] {
  return section.split('\n').filter((l) => l.startsWith('**Sea surface temperature'));
}

function tideListLines(section: string): string[] {
  const lines = section.split('\n');
  const start = lines.indexOf(TIDE_HEADING);
  if (start === -1) return [];
  return lines.slice(start + 1).filter((l) => /^- (High|Low): /.test(l));
}

// ---------------------------------------------------------------------------
// Observed-data builders (GD6)
// ---------------------------------------------------------------------------

const STATION: CoopsStationRow = { id: '9999999', name: 'TEST', lat: 38.6, lng: -9.4, greatlakes: false };
const NEAR: NearestStation = { station: STATION, distanceKm: 1, bearing: 0 };

function observedWith(tide: TideOutcome, nowMs = NOW): ObservedWaterData {
  return { nowMs, tide, waterLevel: { kind: 'none-nearby' }, buoy: { kind: 'none-nearby' } };
}

function prediction(timeMs: number, kind: 'H' | 'L' = 'H'): TidePrediction {
  return { timeMs, feet: 3.2, kind };
}

const REPORT = '# Marine Conditions Report\n\nbody\n';

async function appendWith(
  body: unknown,
  observed: ObservedWaterData | undefined,
  timezone = 'Europe/Lisbon'
): Promise<string> {
  const pending = fetchModelledWaterData(
    LISBON_OFFSHORE.latitude,
    LISBON_OFFSHORE.longitude,
    sourceReturning(body).source,
    NOW
  );
  return appendModelledSection(
    REPORT,
    pending,
    observed === undefined ? undefined : Promise.resolve(observed),
    timezone
  );
}

// ---------------------------------------------------------------------------

let warnSpy: MockInstance<typeof logger.warn>;

beforeEach(() => {
  vi.clearAllMocks();
  vi.setSystemTime(NOW);
  getStationsMock.mockRejectedValue(new Error('no station coverage'));
  getGridpointDataMock.mockRejectedValue(new Error('no gridpoint'));
  getMarineMock.mockImplementation(async (lat: number, lon: number) => openMeteoCurrent(lat, lon));
  warnSpy = vi.spyOn(logger, 'warn');
});

afterEach(() => {
  vi.useRealTimers();
  warnSpy.mockRestore();
});

describe('handler wiring (GD7)', () => {
  it('Open-Meteo path: the section follows the observed section, and the report above it is the 7-argument output', async () => {
    const { source, mock } = sourceReturning(seaLevelBody({ sst: 15.3 }));
    const withSection = await runHandler(LISBON_OFFSHORE, source);
    const without = await runHandler(LISBON_OFFSHORE, undefined);

    const section = sectionOf(withSection);
    expect(reportAbove(withSection)).toBe(without);
    expect(withSection.indexOf(OBSERVED_SECTION_HEADING)).toBeGreaterThan(-1);
    expect(withSection.indexOf(OBSERVED_SECTION_HEADING)).toBeLessThan(withSection.indexOf(MODELLED_SECTION_HEADING));
    expect(sstLines(section)).toEqual(['**Sea surface temperature (modelled):** 59.5°F (15.3°C)']);
    expect(tideListLines(section).length).toBeGreaterThan(0);
    expect(mock).toHaveBeenCalledTimes(1);
    expect(mock).toHaveBeenCalledWith(LISBON_OFFSHORE.latitude, LISBON_OFFSHORE.longitude);
    expect(count(withSection, formatSeaStateLegend())).toBe(1);
  });

  it('NOAA gridpoint path: the section follows the observed section, and the report above it is the 7-argument output', async () => {
    getGridpointDataMock.mockResolvedValue(gridpointWithWaves());
    const { source } = sourceReturning(seaLevelBody({ sst: 4.1 }));
    const withSection = await runHandler(LAKE_MICHIGAN, source);
    const without = await runHandler(LAKE_MICHIGAN, undefined);

    expect(withSection).toMatch(/^# Marine Conditions Report - Lake Michigan/m);
    const section = sectionOf(withSection);
    expect(reportAbove(withSection)).toBe(without);
    expect(withSection.indexOf(OBSERVED_SECTION_HEADING)).toBeLessThan(withSection.indexOf(MODELLED_SECTION_HEADING));
    expect(sstLines(section)).toEqual(['**Sea surface temperature (modelled):** 39.4°F (4.1°C)']);
    expect(tideListLines(section).length).toBeGreaterThan(0);
  });

  it('a body with nothing to render leaves the 8-argument report byte-identical to the 7-argument one', async () => {
    const { source } = sourceReturning({});
    expect(await runHandler(LISBON_OFFSHORE, source)).toBe(await runHandler(LISBON_OFFSHORE, undefined));
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('when getMarine rejects the tool rejects as before, and the abandoned modelled fetch leaves no unhandled rejection', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      getMarineMock.mockRejectedValue(new Error('Open-Meteo down'));
      const mock = vi.fn<ModelledWaterSource['getSeaLevelAndTemperature']>(
        () => new Promise((_, reject) => setTimeout(() => reject(new Error('late')), 5))
      );
      await expect(runHandler(LISBON_OFFSHORE, { getSeaLevelAndTemperature: mock })).rejects.toThrow('Open-Meteo down');
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(mock).toHaveBeenCalledTimes(1);
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('the dispatch passes openMeteoService in the eighth position (read as text)', () => {
    const source = readFileSync(new URL('../../src/server/weatherServer.ts', import.meta.url), 'utf8');
    expect(source).toContain(
      'handleGetMarineConditions(args, noaaService, openMeteoService, locationStore, geocodingService, coopsService, ndbcService, openMeteoService, coopsService, imosService, noaaService)'
    );
  });
});

describe('parts (GD5 composition)', () => {
  it('SST only: no hourly series renders the SST line and no tide part', async () => {
    const section = sectionOf(await appendWith(seaLevelBody({ sst: 25.7, heights: 'none' }), undefined));
    expect(sstLines(section)).toEqual(['**Sea surface temperature (modelled):** 78.3°F (25.7°C)']);
    expect(section.split('\n')).not.toContain(TIDE_HEADING);
  });

  it('tide only: a null SST renders the tide part and no SST line', async () => {
    const section = sectionOf(await appendWith(seaLevelBody({ sst: null }), undefined));
    expect(sstLines(section)).toEqual([]);
    expect(section.split('\n')).toContain(TIDE_HEADING);
    expect(tideListLines(section).length).toBeGreaterThan(0);
  });

  it('both: the SST line, a blank line, then the tide part', async () => {
    const text = await appendWith(seaLevelBody({ sst: 25.7 }), undefined);
    expect(text.startsWith(`${REPORT}\n${MODELLED_SECTION_HEADING}`)).toBe(true);
    // REPORT ends with a newline, so one more makes the blank line before the heading.
    expect(text.slice(0, text.indexOf(MODELLED_SECTION_HEADING)).endsWith('body\n\n')).toBe(true);
    const lines = sectionOf(text).split('\n');
    expect(lines[3]).toMatch(SST_LINE);
    expect(lines[4]).toBe('');
    expect(lines[5]).toBe(TIDE_HEADING);
  });

  it('neither (null SST, all-null series): the report is returned unchanged', async () => {
    expect(await appendWith(seaLevelBody({ sst: null, heights: 'all-null' }), undefined)).toBe(REPORT);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('no pending fetch: the report is returned unchanged', async () => {
    expect(await appendModelledSection(REPORT, undefined, undefined, 'UTC')).toBe(REPORT);
  });
});

describe('suppression against the official list (GD6)', () => {
  const inWindow = [prediction(NOW + 2 * HOUR, 'H'), prediction(NOW + 8 * HOUR, 'L')];
  const cases: Array<{ name: string; observed: ObservedWaterData | undefined; listed: boolean }> = [
    { name: 'shown with predictions in the window', observed: observedWith({ kind: 'shown', near: NEAR, predictions: inWindow }), listed: false },
    { name: 'none-nearby', observed: observedWith({ kind: 'none-nearby' }), listed: true },
    { name: 'failed', observed: observedWith({ kind: 'failed' }), listed: true },
    { name: 'no-data', observed: observedWith({ kind: 'no-data', station: STATION }), listed: true },
    { name: 'datum-unavailable', observed: observedWith({ kind: 'datum-unavailable' }), listed: true },
    { name: 'no observed promise', observed: undefined, listed: true },
    { name: 'shown with no predictions (codex-R1)', observed: observedWith({ kind: 'shown', near: NEAR, predictions: [] }), listed: true },
    {
      name: 'shown with every prediction outside the 48 h window (codex-R1)',
      observed: observedWith({
        kind: 'shown',
        near: NEAR,
        predictions: [prediction(NOW - 60_000), prediction(NOW + 48 * HOUR), prediction(NOW + 50 * HOUR, 'L')],
      }),
      listed: true,
    },
  ];

  for (const c of cases) {
    it(`${c.name}: tide list ${c.listed ? 'renders' : 'omitted'}, SST renders`, async () => {
      const section = sectionOf(await appendWith(seaLevelBody({ sst: 25.7 }), c.observed));
      expect(sstLines(section)).toHaveLength(1);
      if (c.listed) {
        expect(section.split('\n')).toContain(TIDE_HEADING);
        expect(tideListLines(section).length).toBeGreaterThan(0);
      } else {
        expect(section.split('\n')).not.toContain(TIDE_HEADING);
        expect(tideListLines(section)).toEqual([]);
      }
    });
  }

  it('the window is judged at the instant of the observed data, with the same predicate the observed list uses', async () => {
    // One prediction at the observed instant: inside for the observed data (t = now is included).
    const observedNow = NOW - 10 * 60_000;
    const predictions = [prediction(observedNow)];
    expect(tidePredictionsInWindow(predictions, observedNow)).toHaveLength(1);
    const section = sectionOf(
      await appendWith(seaLevelBody({ sst: 25.7 }), observedWith({ kind: 'shown', near: NEAR, predictions }, observedNow))
    );
    expect(section.split('\n')).not.toContain(TIDE_HEADING);
  });

  it('suppressed tide with a null SST: no section at all', async () => {
    const observed = observedWith({ kind: 'shown', near: NEAR, predictions: inWindow });
    expect(await appendWith(seaLevelBody({ sst: null }), observed)).toBe(REPORT);
  });
});

describe('failure posture (GD8)', () => {
  const COORDINATE_DIGITS = /38\.61|9\.47/;

  function axiosLike(message: string, code: string): Error {
    return Object.assign(new Error(message), { code });
  }

  const failures: Array<{ name: string; source: ModelledWaterSource; errorType: string; code?: string }> = [
    {
      name: 'a thrown error',
      source: {
        getSeaLevelAndTemperature: () => {
          throw new TypeError('bad https://marine-api.open-meteo.com/v1/marine?latitude=38.6137&longitude=-9.4721');
        },
      },
      errorType: 'TypeError',
    },
    {
      name: 'a rejected promise',
      source: {
        getSeaLevelAndTemperature: () =>
          Promise.reject(new Error('failed for 38.6137,-9.4721 at https://marine-api.open-meteo.com')),
      },
      errorType: 'Error',
    },
    {
      name: 'a deadline ECONNABORTED error',
      source: { getSeaLevelAndTemperature: () => Promise.reject(axiosLike('timeout of 0ms exceeded', 'ECONNABORTED')) },
      errorType: 'Error',
      code: 'ECONNABORTED',
    },
    {
      name: 'an oversize ERR_BAD_RESPONSE error',
      source: {
        getSeaLevelAndTemperature: () =>
          Promise.reject(axiosLike('maxContentLength size of 2097152 exceeded', 'ERR_BAD_RESPONSE')),
      },
      errorType: 'Error',
      code: 'ERR_BAD_RESPONSE',
    },
    {
      name: 'a mapped ServiceUnavailableError keeping its transport code as causeCode (codex-M3a)',
      source: {
        getSeaLevelAndTemperature: () =>
          Promise.reject(new ServiceUnavailableError('OpenMeteo', axiosLike('socket hang up', 'ECONNRESET'))),
      },
      errorType: 'ServiceUnavailableError',
      code: 'ECONNRESET',
    },
    {
      name: 'a malformed (empty-string) body',
      source: sourceReturning('').source,
      errorType: 'DataNotFoundError',
    },
  ];

  for (const f of failures) {
    it(`${f.name}: no section and exactly one warn with the class and code only`, async () => {
      const pending = fetchModelledWaterData(LISBON_OFFSHORE.latitude, LISBON_OFFSHORE.longitude, f.source, NOW);
      const data: ModelledWaterData = await pending;
      expect(data.kind).toBe('failed');
      expect(await appendModelledSection(REPORT, pending, undefined, 'Europe/Lisbon')).toBe(REPORT);

      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledWith('Modelled water section unavailable; omitting it', {
        errorType: f.errorType,
        ...(f.code !== undefined ? { code: f.code } : {}),
        securityEvent: false,
      });
      const logged = JSON.stringify(warnSpy.mock.calls);
      expect(logged).not.toMatch(COORDINATE_DIGITS);
      expect(logged).not.toContain('http');
    });
  }

  it('an error the service already logged gives no section and no warn from the section', async () => {
    const error = new Error('rate limited');
    markLogged(error);
    const pending = fetchModelledWaterData(1, 2, { getSeaLevelAndTemperature: () => Promise.reject(error) }, NOW);
    expect(await appendModelledSection(REPORT, pending, undefined, 'UTC')).toBe(REPORT);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('a trimmed series logs one securityEvent warn and renders the SST part only', async () => {
    const text = await appendWith(seaLevelBody({ sst: 25.7, samples: 121 }), undefined);
    const section = sectionOf(text);
    expect(sstLines(section)).toHaveLength(1);
    expect(section.split('\n')).not.toContain(TIDE_HEADING);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    const [, fields] = warnSpy.mock.calls[0] ?? [];
    expect(fields).toMatchObject({ securityEvent: true });
    expect(JSON.stringify(warnSpy.mock.calls)).not.toMatch(COORDINATE_DIGITS);
  });

  it('a render failure leaves the report unchanged with one warn', async () => {
    const pending = fetchModelledWaterData(1, 2, sourceReturning(seaLevelBody({ sst: 25.7 })).source, NOW);
    // The observed promise never rejects in production; force the catch.
    const observed = Promise.reject(new Error('render fault'));
    expect(await appendModelledSection(REPORT, pending, observed, 'UTC')).toBe(REPORT);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledWith('Modelled water section render failed; omitting it', {
      errorType: 'Error',
      securityEvent: false,
    });
  });
});
