/**
 * Handler tests for the Canada (ECCC real-time hydrometric) river conditions
 * path: routing into and out of the ECCC arm, and the ECCC renderer's own
 * contracts.
 *
 * Exercises the real handleGetRiverConditions with plain fake services (no
 * HTTP, no vi.mock), modelled on river-conditions-ea.test.ts, to prove:
 *   - `auto` routes to ECCC only on a positively resolved 'ca' inside the
 *     Canada box; 'us', 'gb', no signal and a rejected lookup keep the old
 *     chain (design Verification 1, G54)
 *   - a saved `country_code: 'CA'` routes with zero reverse lookups
 *   - S1: the Canada arm's 'us' is handed to the NWPS path, so its empty
 *     branch does not look the country up again
 *   - forced `eccc` anywhere and forced `noaa` at Toronto (no cross-fallback)
 *   - the render: level and discharge in both unit systems, `not reported`,
 *     the stale label, qualifiers, the unbanded sentence, the attribution, and
 *     no flood-band construct (design Verification 3)
 *   - caps 5 / 25 with the count from the full in-radius set (G8), the
 *     partial-list note, and the R2 partial-empty text
 *   - failures propagate, and through the dispatch arrive as isError (G4)
 *
 * The clock is frozen at 2026-12-03T16:00:00Z, five minutes after the
 * `DATETIME` in tests/fixtures/eccc-realtime-02HC003.json (G67).
 */

import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Pinned before the static imports evaluate (G61, G26). CACHE_ENABLED=false
// keeps the factory's module-scope service caches from leaking between
// dispatch tests (G158).
vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'river-conditions-eccc-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
  process.env.CACHE_ENABLED = 'false';
});

import {
  handleGetRiverConditions,
  CANADA_ARM_LOOKUP_DEADLINE_MS
} from '../../src/handlers/riverConditionsHandler.js';
import { createWeatherServer } from '../../src/server/weatherServer.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { NominatimService } from '../../src/services/nominatim.js';
import { EcccHydrometricService } from '../../src/services/ecccHydrometric.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { NWPSGauge } from '../../src/types/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { EnvironmentAgencyService } from '../../src/services/environmentAgency.js';
import type { SavedLocation } from '../../src/types/savedLocations.js';
import type { OpenMeteoFloodResponse } from '../../src/types/openmeteo.js';
import {
  parseEcccLatestReading,
  parseEcccStations,
  type EcccReading,
  type EcccStation
} from '../../src/utils/ecccGauges.js';
import { buildProbeGrid } from '../../src/utils/riverDischarge.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { textOf } from '../helpers/toolResult.js';
import { nominatimWithMock as makeNominatimFake } from '../helpers/nominatimFakes.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

/** Five minutes after the fixture reading's DATETIME (2026-12-03T15:55:00Z). */
const FROZEN_NOW = new Date('2026-12-03T16:00:00Z');

const ATTRIBUTION =
  'Contains information licenced under the Data Server End-use Licence of Environment and Climate Change Canada.';
const UNBANDED =
  'ECCC publishes readings, not flood thresholds: these levels are not banded. ' +
  "Each level is a height above that station's own reference datum (at some stations an elevation " +
  'above sea level), not a water depth. Check your provincial river forecast centre for flood status.';
const EMPTY_HEADLINE = '**No ECCC real-time hydrometric station was found within';
const PARTIAL_HEADLINE =
  '**ECCC returned a partial station list, so this report cannot name the nearest stations or count them.**';

// ---------------------------------------------------------------------------
// Coordinates
// ---------------------------------------------------------------------------

const TORONTO = { latitude: 43.65, longitude: -79.38 };
const VANCOUVER = { latitude: 49.28, longitude: -123.12 };
const WINDSOR = { latitude: 42.31, longitude: -83.04 };
const MONTREAL = { latitude: 45.5, longitude: -73.57 };
const CALGARY = { latitude: 51.05, longitude: -114.07 };
const DETROIT = { latitude: 42.33, longitude: -83.05 };
const BUFFALO = { latitude: 42.89, longitude: -78.88 };
const SEATTLE = { latitude: 47.61, longitude: -122.33 };
const LONDON = { latitude: 51.5074, longitude: -0.1278 };
const PARIS = { latitude: 48.8566, longitude: 2.3522 };
const ROTTERDAM = { latitude: 51.9244, longitude: 4.4777 };
const MEMPHIS = { latitude: 35.15, longitude: -90.05 };
/** On top of 02HC003 (Humber River at Weston), so it is the nearest station. */
const WESTON = { latitude: 43.6989, longitude: -79.5204 };

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function loadFixture(name: string): unknown {
  return JSON.parse(readFileSync(join(__dirname, '..', 'fixtures', name), 'utf8'));
}

const TORONTO_STATIONS: EcccStation[] = parseEcccStations(loadFixture('eccc-stations-toronto.json')).stations;
/**
 * The live national list (2026-12-03), trimmed to 400 of 2,627 rows in upstream
 * order: rows 0-119, every station within 150 km of Toronto, and every 25th row.
 */
const NATIONAL_FIXTURE = loadFixture('eccc-stations-national.json') as {
  features: Array<{ properties: { STATION_NUMBER: string } }>;
};
const NATIONAL_STATIONS: EcccStation[] = parseEcccStations(NATIONAL_FIXTURE).stations;
/** The E3 Toronto point. */
const TORONTO_E3 = { latitude: 43.6535, longitude: -79.3839 };
const HUMBER_READING = parseEcccLatestReading(loadFixture('eccc-realtime-02HC003.json'), '02HC003') as EcccReading;

function reading(overrides: Partial<EcccReading> = {}): EcccReading {
  return { ...HUMBER_READING, ...overrides };
}

/** `count` stations on a line north of `origin`, 0.5 km apart, all inside 25 km. */
function stationsNear(origin: { latitude: number; longitude: number }, count: number): EcccStation[] {
  return Array.from({ length: count }, (_, i) => ({
    stationNumber: `99ZZ${String(i).padStart(3, '0')}`,
    name: `TEST STATION ${i}`,
    province: 'ON',
    latitude: origin.latitude + (i * 0.5) / 111.2,
    longitude: origin.longitude
  }));
}

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

function buildNoaaFake() {
  return {
    getNWPSGaugesInBoundingBox: vi.fn().mockResolvedValue([]),
    getNWPSGauge: vi.fn().mockRejectedValue(new Error('detail unavailable')),
    getNWPSStageFlow: vi.fn()
  };
}

function buildAllNullGrid(centerLat: number, centerLon: number): OpenMeteoFloodResponse[] {
  return buildProbeGrid(centerLat, centerLon).map(point => ({
    latitude: point.latitude,
    longitude: point.longitude,
    generationtime_ms: 0.1,
    utc_offset_seconds: 0,
    timezone: 'UTC',
    timezone_abbreviation: 'UTC',
    daily_units: { time: 'iso8601', river_discharge: 'm³/s' },
    daily: { time: ['2026-01-01'], river_discharge: [null], river_discharge_median: [null] }
  }));
}

/** An ECCC fake: a station list, and one reading per station (null by default). */
function buildEcccFake(
  stations: EcccStation[] = [],
  readings: Record<string, EcccReading | null> = {},
  truncated = false
) {
  return {
    getStations: vi.fn().mockResolvedValue({ stations, truncated }),
    getLatestReadings: vi.fn(async (numbers: readonly string[]) =>
      new Map(numbers.map(n => [n, readings[n] ?? null] as [string, EcccReading | null]))
    )
  };
}

function buildEaFake() {
  return {
    getStationsNear: vi.fn().mockResolvedValue({ stations: [], truncated: false }),
    getLatestLevelReadings: vi.fn().mockResolvedValue({ readings: new Map(), truncated: false }),
    getStationDetail: vi.fn()
  };
}

function makeLocationStore(locations: Record<string, SavedLocation> = {}): LocationStore {
  return {
    get: (alias: string) => locations[alias.toLowerCase().trim()],
    getAll: () => locations
  } as unknown as LocationStore;
}

interface Fakes {
  noaa: ReturnType<typeof buildNoaaFake>;
  openMeteo: { getRiverDischarge: ReturnType<typeof vi.fn> };
  locationStore: LocationStore;
  nominatim?: ReturnType<typeof makeNominatimFake>;
  ea: ReturnType<typeof buildEaFake>;
  eccc?: ReturnType<typeof buildEcccFake>;
}

function buildFakes(openMeteoCells: OpenMeteoFloodResponse[] = []): Fakes {
  return {
    noaa: buildNoaaFake(),
    openMeteo: { getRiverDischarge: vi.fn().mockResolvedValue(openMeteoCells) },
    locationStore: makeLocationStore(),
    ea: buildEaFake(),
    eccc: buildEcccFake()
  };
}

function callRiverConditions(args: Record<string, unknown>, fakes: Fakes) {
  return handleGetRiverConditions(
    args,
    fakes.noaa as unknown as NOAAService,
    fakes.locationStore,
    {} as unknown as GeocodingService,
    fakes.openMeteo as unknown as OpenMeteoService,
    fakes.nominatim?.service,
    fakes.ea as unknown as EnvironmentAgencyService,
    fakes.eccc as unknown as EcccHydrometricService | undefined
  );
}

function headingCount(text: string): number {
  return text.split('\n').filter(line => line.startsWith('### ')).length;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(FROZEN_NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------
// 1. Routing (design Verification 1)
// ---------------------------------------------------------------------------

describe('handleGetRiverConditions — ECCC routing on auto', () => {
  it.each([
    ['Toronto', TORONTO],
    ['Vancouver', VANCOUVER],
    ['Windsor', WINDSOR],
    ['Montreal', MONTREAL],
    ['Calgary', CALGARY]
  ])('routes %s with a resolved ca to ECCC, and touches no other backend', async (_name, point) => {
    const fakes = buildFakes();
    fakes.nominatim = makeNominatimFake(async () => 'ca');

    const text = textOf(await callRiverConditions({ ...point }, fakes));

    expect(fakes.nominatim.reverseCountry).toHaveBeenCalledTimes(1);
    expect(fakes.eccc?.getStations).toHaveBeenCalledTimes(1);
    expect(fakes.noaa.getNWPSGaugesInBoundingBox).not.toHaveBeenCalled();
    expect(fakes.ea.getStationsNear).not.toHaveBeenCalled();
    expect(fakes.openMeteo.getRiverDischarge).not.toHaveBeenCalled();
    expect(text).toContain('Environment and Climate Change Canada real-time hydrometric data');
  });

  it.each([
    ['Detroit', DETROIT],
    ['Buffalo', BUFFALO],
    ['Seattle', SEATTLE]
  ])('keeps %s with a resolved us on NWPS, and never touches ECCC', async (_name, point) => {
    const fakes = buildFakes();
    fakes.nominatim = makeNominatimFake(async () => 'us');

    const text = textOf(await callRiverConditions({ ...point }, fakes));

    expect(fakes.noaa.getNWPSGaugesInBoundingBox).toHaveBeenCalledTimes(1);
    expect(fakes.eccc?.getStations).not.toHaveBeenCalled();
    expect(text).toContain('ℹ️ **No river gauges found within 50 km**');
  });

  // Inside the Canada box but neither Canada nor the US: only a positive 'ca'
  // routes, so a negative test (`!== 'us'`) would send these to ECCC.
  it.each([
    // OSM resolves Saint-Pierre to 'fr' at country zoom, verified live 2026-12-03 (G48).
    ['Saint-Pierre (fr)', { latitude: 46.78, longitude: -56.18 }, 'fr'],
    ['Qaanaaq, Greenland (gl)', { latitude: 77.47, longitude: -69.23 }, 'gl']
  ])('keeps %s on GloFAS, and never touches ECCC', async (_name, point, code) => {
    const fakes = buildFakes(buildAllNullGrid(point.latitude, point.longitude));
    fakes.nominatim = makeNominatimFake(async () => code);

    await callRiverConditions({ ...point }, fakes);

    expect(fakes.nominatim.reverseCountry).toHaveBeenCalledTimes(1);
    expect(fakes.openMeteo.getRiverDischarge).toHaveBeenCalled();
    expect(fakes.eccc?.getStations).not.toHaveBeenCalled();
    expect(fakes.noaa.getNWPSGaugesInBoundingBox).not.toHaveBeenCalled();
  });

  it('keeps London with a resolved gb on EA, and never touches ECCC', async () => {
    const fakes = buildFakes();
    fakes.nominatim = makeNominatimFake(async () => 'gb');

    await callRiverConditions({ ...LONDON }, fakes);

    expect(fakes.ea.getStationsNear).toHaveBeenCalledTimes(1);
    expect(fakes.eccc?.getStations).not.toHaveBeenCalled();
  });

  it('keeps Toronto with no Nominatim service on NWPS (no country signal is today\'s path)', async () => {
    const fakes = buildFakes();

    const text = textOf(await callRiverConditions({ ...TORONTO }, fakes));

    expect(fakes.noaa.getNWPSGaugesInBoundingBox).toHaveBeenCalledTimes(1);
    expect(fakes.eccc?.getStations).not.toHaveBeenCalled();
    expect(text).toContain('ℹ️ **No river gauges found within 50 km**');
  });

  it('keeps Toronto with a rejecting Nominatim on NWPS', async () => {
    const fakes = buildFakes();
    fakes.nominatim = makeNominatimFake(async () => {
      throw new Error('nominatim down');
    });

    await callRiverConditions({ ...TORONTO }, fakes);

    expect(fakes.noaa.getNWPSGaugesInBoundingBox).toHaveBeenCalledTimes(1);
    expect(fakes.eccc?.getStations).not.toHaveBeenCalled();
  });

  it('routes a saved location with country_code CA at Toronto to ECCC with zero reverse lookups', async () => {
    const fakes = buildFakes();
    fakes.nominatim = makeNominatimFake(async () => 'us');
    fakes.locationStore = makeLocationStore({
      home: {
        name: 'Toronto, Ontario, Canada',
        latitude: TORONTO.latitude,
        longitude: TORONTO.longitude,
        country_code: 'CA',
        saved_at: '2026-01-01T00:00:00.000Z',
        updated_at: '2026-01-01T00:00:00.000Z'
      } as SavedLocation
    });

    await callRiverConditions({ location_name: 'home' }, fakes);

    expect(fakes.nominatim.reverseCountry).not.toHaveBeenCalled();
    expect(fakes.eccc?.getStations).toHaveBeenCalledTimes(1);
    expect(fakes.noaa.getNWPSGaugesInBoundingBox).not.toHaveBeenCalled();
  });

  it('never looks the country up at Rotterdam (outside the Canada, US and GB boxes)', async () => {
    const fakes = buildFakes(buildAllNullGrid(ROTTERDAM.latitude, ROTTERDAM.longitude));
    fakes.nominatim = makeNominatimFake(async () => 'nl');

    await callRiverConditions({ ...ROTTERDAM }, fakes);

    expect(fakes.nominatim.reverseCountry).not.toHaveBeenCalled();
    expect(fakes.eccc?.getStations).not.toHaveBeenCalled();
  });

  it('looks the country up once at Memphis (outside the Canada box; the NWPS empty branch only)', async () => {
    const fakes = buildFakes();
    fakes.nominatim = makeNominatimFake(async () => 'us');

    await callRiverConditions({ ...MEMPHIS }, fakes);

    expect(fakes.nominatim.reverseCountry).toHaveBeenCalledTimes(1);
    expect(fakes.eccc?.getStations).not.toHaveBeenCalled();
  });

  it('S1: Detroit with us and an empty NWPS list looks the country up exactly once', async () => {
    const fakes = buildFakes();
    fakes.nominatim = makeNominatimFake(async () => 'us');

    const text = textOf(await callRiverConditions({ ...DETROIT }, fakes));

    expect(fakes.nominatim.reverseCountry).toHaveBeenCalledTimes(1);
    expect(text).toContain('ℹ️ **No river gauges found within 50 km**');
  });
});

// ---------------------------------------------------------------------------
// 1b. The Canada-arm lookup is bounded (diff review codex-B1)
// ---------------------------------------------------------------------------

/** Margin past the deadline for the bounded call to finish under fake timers. */
const DEADLINE_MARGIN_MS = 50;

/** One NWPS gauge on the Detroit River, inside 50 km of DETROIT. */
const DETROIT_GAUGE: NWPSGauge = {
  lid: 'DTTM4',
  name: 'Detroit River at Detroit',
  latitude: 42.33,
  longitude: -83.04,
  state: { abbreviation: 'MI', name: 'Michigan' },
  status: {
    observed: {
      primary: 3.1,
      secondary: 0,
      floodCategory: null,
      validTime: '2026-12-03T15:00:00Z'
    }
  }
};

/** A lookup that never settles: slower than any deadline. */
const neverSettles = (): Promise<string | null> => new Promise<string | null>(() => undefined);

describe('handleGetRiverConditions — the Canada-arm lookup deadline (codex-B1)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(FROZEN_NOW);
  });

  it('Detroit with a lookup that never settles routes to NWPS at the deadline, with its output and no isError', async () => {
    const fakes = buildFakes();
    fakes.noaa.getNWPSGaugesInBoundingBox.mockResolvedValue([DETROIT_GAUGE]);
    fakes.noaa.getNWPSStageFlow.mockRejectedValue(new Error('stageflow unavailable'));
    fakes.nominatim = makeNominatimFake(neverSettles);

    let settled = false;
    const pending = callRiverConditions({ ...DETROIT }, fakes).finally(() => {
      settled = true;
    });

    await vi.advanceTimersByTimeAsync(CANADA_ARM_LOOKUP_DEADLINE_MS - 1);
    expect(settled).toBe(false);
    expect(fakes.noaa.getNWPSGaugesInBoundingBox).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1 + DEADLINE_MARGIN_MS);
    expect(settled).toBe(true);
    const result = await pending;
    const text = textOf(result);

    expect(fakes.nominatim.reverseCountry).toHaveBeenCalledTimes(1);
    expect(fakes.noaa.getNWPSGaugesInBoundingBox).toHaveBeenCalledTimes(1);
    expect(fakes.eccc?.getStations).not.toHaveBeenCalled();
    expect(text).toContain('📊 **Found 1 river gauge**');
    expect(text).toContain('Detroit River at Detroit');
    expect(result.isError).toBeUndefined();
    // The deadline timer has fired; nothing is left to hold the process (G114).
    expect(vi.getTimerCount()).toBe(0);
  });

  it('Toronto with a lookup that never settles routes as a null code does today: NWPS, never ECCC', async () => {
    const fakes = buildFakes();
    fakes.nominatim = makeNominatimFake(neverSettles);
    // The NWPS gauge list is non-empty, so the empty branch's own (unbounded,
    // pre-existing) lookup is not reached.
    fakes.noaa.getNWPSGaugesInBoundingBox.mockResolvedValue([
      { ...DETROIT_GAUGE, lid: 'TORX1', name: 'Humber Test Gauge', latitude: 43.66, longitude: -79.38 }
    ]);
    fakes.noaa.getNWPSStageFlow.mockRejectedValue(new Error('stageflow unavailable'));

    let settled = false;
    const pending = callRiverConditions({ ...TORONTO }, fakes).finally(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(CANADA_ARM_LOOKUP_DEADLINE_MS + DEADLINE_MARGIN_MS);
    expect(settled).toBe(true);
    const result = await pending;

    expect(fakes.noaa.getNWPSGaugesInBoundingBox).toHaveBeenCalledTimes(1);
    expect(fakes.eccc?.getStations).not.toHaveBeenCalled();
    expect(result.isError).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a lookup that settles inside the deadline still decides, and leaves no timer armed', async () => {
    const fakes = buildFakes();
    fakes.nominatim = makeNominatimFake(async () => 'ca');

    const result = await callRiverConditions({ ...TORONTO }, fakes);

    expect(fakes.eccc?.getStations).toHaveBeenCalledTimes(1);
    expect(fakes.noaa.getNWPSGaugesInBoundingBox).not.toHaveBeenCalled();
    expect(result.isError).toBeUndefined();
    // Cleared when the lookup won, so no ref'd timer outlives the call (G114).
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('handleGetRiverConditions — forced sources and the ECCC arm', () => {
  it('forced eccc at Paris with no station renders the not-found text, with no lookup and no isError', async () => {
    const fakes = buildFakes();
    fakes.nominatim = makeNominatimFake(async () => 'fr');

    const result = await callRiverConditions({ ...PARIS, source: 'eccc' }, fakes);
    const text = textOf(result);

    expect(fakes.nominatim.reverseCountry).not.toHaveBeenCalled();
    expect(fakes.eccc?.getStations).toHaveBeenCalledTimes(1);
    expect(fakes.eccc?.getLatestReadings).not.toHaveBeenCalled();
    expect(text).toContain(`${EMPTY_HEADLINE} 25 km.**`);
    expect(text).toContain(
      'This search uses the ECCC hydrometric network: river, lake and coastal stations in Canada, plus a few near its border. ' +
      'Finding no station is an absence of gauging, not an all-clear: rivers here may be in flood. ' +
      'Try a larger `radius`, or use `source: "openmeteo"` for Open-Meteo Flood (GloFAS) modeled river discharge, which is global.'
    );
    expect(text).toContain(ATTRIBUTION);
    expect(text).not.toContain('✅');
    expect(result).not.toHaveProperty('isError');
  });

  it('forced noaa at Toronto with ca keeps the NWPS disclosure and never answers from ECCC', async () => {
    const fakes = buildFakes();
    fakes.nominatim = makeNominatimFake(async () => 'ca');

    const text = textOf(await callRiverConditions({ ...TORONTO, source: 'noaa' }, fakes));

    expect(text).toContain('United States and Puerto Rico only');
    expect(fakes.eccc?.getStations).not.toHaveBeenCalled();
  });

  it('a missing ECCC service is a contract failure, never "no station"', async () => {
    const fakes = buildFakes();
    fakes.eccc = undefined;

    await expect(callRiverConditions({ ...TORONTO, source: 'eccc' }, fakes)).rejects.toThrow(
      'ECCC river gauge data is unavailable: the service is not configured'
    );
  });
});

// ---------------------------------------------------------------------------
// 2. Render (design Verification 3)
// ---------------------------------------------------------------------------

describe('formatECCCRiverConditions — the render', () => {
  function humberFakes(humber: EcccReading | null = HUMBER_READING): Fakes {
    const fakes = buildFakes();
    fakes.eccc = buildEcccFake(TORONTO_STATIONS, { '02HC003': humber });
    return fakes;
  }

  it('renders Humber River at Weston in imperial: level in ft, discharge in m³/s and ft³/s', async () => {
    const fakes = humberFakes();

    const text = textOf(await callRiverConditions({ ...WESTON, source: 'eccc', units: 'imperial' }, fakes));

    expect(text).toContain('**Source:** Environment and Climate Change Canada real-time hydrometric data (observed, 5-minute)');
    expect(text).toContain('### HUMBER RIVER AT WESTON (02HC003) — ON\n- **Distance:** 0.0 km (0.0 mi)\n');
    expect(text).toContain('- **Level:** 7.42 ft above the station datum\n');
    expect(text).toContain('- **Discharge:** 3.8 m³/s (133 ft³/s)\n');
    expect(text).toContain('- **Observed:** 5 minutes ago\n');
    expect(text).not.toContain('stale');
    expect(text).toContain(`*${UNBANDED}*`);
    expect(text).toContain(`*${ATTRIBUTION}*`);
    expect(fakes.eccc?.getLatestReadings.mock.calls[0][0][0]).toBe('02HC003');
  });

  it('renders the same reading in metric: level in m, discharge in m³/s only', async () => {
    const text = textOf(await callRiverConditions({ ...WESTON, source: 'eccc', units: 'metric' }, humberFakes()));

    expect(text).toContain('- **Level:** 2.26 m above the station datum\n');
    expect(text).toContain('- **Discharge:** 3.8 m³/s\n');
    expect(text).not.toContain('ft³/s');
  });

  it.each([
    [0.0007, 'less than 0.01 m³/s', 'less than 0.01 m³/s (less than 0.2 ft³/s)'],
    [0.005, '0.01 m³/s', '0.01 m³/s (0.18 ft³/s)'],
    [0, '0.00 m³/s', '0.00 m³/s (0.00 ft³/s)']
  ])('a very small discharge is not printed as none: %d', async (discharge, metric, imperial) => {
    for (const [units, words] of [['metric', metric], ['imperial', imperial]]) {
      const text = textOf(await callRiverConditions({ ...WESTON, source: 'eccc', units }, humberFakes(reading({ discharge }))));
      expect(text).toContain(`- **Discharge:** ${words}\n`);
    }
  });

  it('a null discharge or level reads "not reported", never 0', async () => {
    const noDischarge = textOf(
      await callRiverConditions({ ...WESTON, source: 'eccc', units: 'metric' }, humberFakes(reading({ discharge: null })))
    );
    expect(noDischarge).toContain('- **Discharge:** not reported\n');
    expect(noDischarge).not.toContain('0.00 m³/s');

    const noLevel = textOf(
      await callRiverConditions({ ...WESTON, source: 'eccc', units: 'metric' }, humberFakes(reading({ level: null })))
    );
    expect(noLevel).toContain('- **Level:** not reported\n');
    expect(noLevel).not.toContain('0.00 m');
  });

  it('labels a 4-hour-old reading stale, and a 180-minute-old one not', async () => {
    const old = textOf(
      await callRiverConditions(
        { ...WESTON, source: 'eccc' },
        humberFakes(reading({ observedAt: '2026-12-03T12:00:00Z' }))
      )
    );
    expect(old).toContain('- **Observed:** 4 hours ago — stale (older than 3 hours)\n');

    const edge = textOf(
      await callRiverConditions(
        { ...WESTON, source: 'eccc' },
        humberFakes(reading({ observedAt: '2026-12-03T13:00:00Z' }))
      )
    );
    expect(edge).toContain('- **Observed:** 3 hours ago\n');
    expect(edge).not.toContain('stale');
  });

  it('a station with no reading is listed and counted, with no value', async () => {
    const fakes = buildFakes();
    fakes.eccc = buildEcccFake(stationsNear(WESTON, 2), {});

    const text = textOf(await callRiverConditions({ ...WESTON, source: 'eccc' }, fakes));

    expect(text).toContain('📊 **Found 2 ECCC hydrometric stations**');
    expect(text.match(/- \*\*Level:\*\* not currently reported by this station\n/g)).toHaveLength(2);
    expect(text).not.toContain('**Discharge:**');
  });

  it('renders qualifiers and upstream text as single lines (R6)', async () => {
    const fakes = buildFakes();
    fakes.eccc = buildEcccFake(
      [{ stationNumber: '08HDX05\n## injected', name: 'CREEK\n# HEADING', province: 'BC', ...WESTON }],
      { '08HDX05\n## injected': reading({ levelQualifier: 'Ice\nB', dischargeQualifier: 'Estimated' }) }
    );

    const text = textOf(await callRiverConditions({ ...WESTON, source: 'eccc' }, fakes));

    expect(text).toContain('### CREEK # HEADING (08HDX05 ## injected) — BC\n');
    expect(text).toContain('- **Level qualifier:** Ice B\n');
    expect(text).toContain('- **Discharge qualifier:** Estimated\n');
    expect(text.split('\n').some(line => line.startsWith('## injected') || line.startsWith('# HEADING'))).toBe(false);
  });

  it('renders no flood-band construct anywhere in the ECCC output (G62: constructs, not words)', async () => {
    const text = textOf(await callRiverConditions({ ...WESTON, source: 'eccc', detail: 'full' }, humberFakes()));

    expect(text).not.toContain('**Flood Category:**');
    expect(text).not.toContain('**Typical range:**');
    expect(text).not.toContain('**Against typical range:**');
    expect(text).not.toContain('### Flood Stages');
  });
});

// ---------------------------------------------------------------------------
// 3. Caps, trims and empties (S4, G8, R2)
// ---------------------------------------------------------------------------

describe('formatECCCRiverConditions — caps and partial lists', () => {
  it('30 stations in radius: shows 5, counts 30, fetches readings for the nearest 5 only', async () => {
    const fakes = buildFakes();
    const stations = stationsNear(WESTON, 30);
    fakes.eccc = buildEcccFake([...stations].reverse(), {});

    const text = textOf(await callRiverConditions({ ...WESTON, source: 'eccc' }, fakes));

    expect(text).toContain('📊 **Found 30 ECCC hydrometric stations**');
    expect(headingCount(text)).toBe(5);
    expect(text).toContain(
      '*Note: 25 additional stations found within radius (showing nearest 5 only — use detail="full" for more)*'
    );
    expect(fakes.eccc?.getLatestReadings).toHaveBeenCalledWith(stations.slice(0, 5).map(s => s.stationNumber));
  });

  it('detail full shows 25 of 30', async () => {
    const fakes = buildFakes();
    fakes.eccc = buildEcccFake(stationsNear(WESTON, 30), {});

    const text = textOf(await callRiverConditions({ ...WESTON, source: 'eccc', detail: 'full' }, fakes));

    expect(text).toContain('📊 **Found 30 ECCC hydrometric stations**');
    expect(headingCount(text)).toBe(25);
    expect(text).toContain('*Note: 5 additional stations found within radius (showing nearest 25)*');
  });

  it('G8: an incomplete list with stations in radius names no station and gives no count', async () => {
    const fakes = buildFakes();
    // A defensive input: the parser returns no stations for an incomplete list.
    fakes.eccc = buildEcccFake(stationsNear(WESTON, 2), {}, true);

    const text = textOf(await callRiverConditions({ ...WESTON, source: 'eccc' }, fakes));

    expect(text).toContain(PARTIAL_HEADLINE);
    expect(text).toContain(
      'Stations may be present within 25 km. That is not an all-clear: rivers here may be in flood. ' +
      'Consult your provincial river forecast centre, or use `source: "openmeteo"` for Open-Meteo Flood (GloFAS) ' +
      'modeled river discharge, which is global.'
    );
    expect(text).toContain(ATTRIBUTION);
    expect(text).not.toContain('📊 **Found');
    expect(headingCount(text)).toBe(0);
    expect(text).not.toContain(EMPTY_HEADLINE);
    expect(fakes.eccc?.getLatestReadings).not.toHaveBeenCalled();
  });

  it('G8: an incomplete empty list renders the partial text, never the definitive empty text', async () => {
    const fakes = buildFakes();
    fakes.eccc = buildEcccFake([], {}, true);

    const text = textOf(await callRiverConditions({ ...WESTON, source: 'eccc', radius: 150 }, fakes));

    expect(text).toContain(PARTIAL_HEADLINE);
    expect(text).toContain('Stations may be present within 150 km.');
    expect(text).not.toContain(EMPTY_HEADLINE);
    expect(fakes.eccc?.getLatestReadings).not.toHaveBeenCalled();
  });

  it('a complete page with zero stations in radius renders the definitive empty text', async () => {
    const fakes = buildFakes();
    const far = stationsNear({ latitude: WESTON.latitude + 50 / 111.2, longitude: WESTON.longitude }, 1);
    fakes.eccc = buildEcccFake(far, {}, false);

    const text = textOf(await callRiverConditions({ ...WESTON, source: 'eccc' }, fakes));

    expect(text).toContain(`${EMPTY_HEADLINE} 25 km.**`);
    expect(text).not.toContain(PARTIAL_HEADLINE);
  });

  it('at the maximum radius the empty text drops the larger-radius advice and keeps the openmeteo pointer', async () => {
    const fakes = buildFakes();
    fakes.eccc = buildEcccFake([], {}, false);

    const atMax = textOf(await callRiverConditions({ ...PARIS, source: 'eccc', radius: 500 }, fakes));
    const clamped = textOf(await callRiverConditions({ ...PARIS, source: 'eccc', radius: 9000 }, fakes));
    const below = textOf(await callRiverConditions({ ...PARIS, source: 'eccc', radius: 499 }, fakes));

    for (const text of [atMax, clamped]) {
      expect(text).toContain(`${EMPTY_HEADLINE} 500 km.**`);
      expect(text).toContain(
        'Finding no station is an absence of gauging, not an all-clear: rivers here may be in flood. ' +
        'Use `source: "openmeteo"` for Open-Meteo Flood (GloFAS) modeled river discharge, which is global.'
      );
      expect(text).not.toContain('larger `radius`');
    }
    expect(below).toContain(
      'Try a larger `radius`, or use `source: "openmeteo"` for Open-Meteo Flood (GloFAS) modeled river discharge, which is global.'
    );
  });

  it('Toronto 150 km over the national list: the nearest station first, though it sits past row 100 upstream, with the full count', async () => {
    const order = NATIONAL_FIXTURE.features.map(f => f.properties.STATION_NUMBER);
    expect(order.indexOf('02HC024')).toBeGreaterThan(100);
    expect(NATIONAL_STATIONS.length).toBeGreaterThan(100);

    const fakes = buildFakes();
    fakes.eccc = buildEcccFake(NATIONAL_STATIONS, {});

    const text = textOf(await callRiverConditions({ ...TORONTO_E3, source: 'eccc', radius: 150 }, fakes));
    const headings = text.split('\n').filter(line => line.startsWith('### '));

    expect(text).toContain('📊 **Found 186 ECCC hydrometric stations**');
    expect(headings[0]).toBe('### DON RIVER AT TODMORDEN (02HC024) — ON');
    expect(text).toContain('- **Distance:** 4.0 km');
    expect(text).not.toContain('partial station list');
    expect(fakes.eccc?.getLatestReadings.mock.calls[0]?.[0]?.[0]).toBe('02HC024');
  });

  it('honours radius, clamped 1-500', async () => {
    const fakes = buildFakes();

    const high = textOf(await callRiverConditions({ ...WESTON, source: 'eccc', radius: 9000 }, fakes));
    const low = textOf(await callRiverConditions({ ...WESTON, source: 'eccc', radius: 0 }, fakes));

    expect(high).toContain('**Search Radius:** 500 km (');
    expect(low).toContain('**Search Radius:** 1 km (');
  });
});

// ---------------------------------------------------------------------------
// Rows of the station list that could not be read
// ---------------------------------------------------------------------------

describe('formatECCCRiverConditions — unreadable rows of the station list', () => {
  const SOURCE = '**Source:** Environment and Climate Change Canada real-time hydrometric data (observed, 5-minute)';
  const LINES: Array<[number, string]> = [
    [1, "⚠️ *1 row of ECCC's station list could not be read, so a station near this point may be missing — this is not an all-clear.*"],
    [3, "⚠️ *3 rows of ECCC's station list could not be read, so a station near this point may be missing — this is not an all-clear.*"]
  ];
  const FAR = { latitude: WESTON.latitude + 5, longitude: WESTON.longitude };

  /** One good row at `good`, and `bad` rows on the point that have no station number. */
  function listWith(good: { latitude: number; longitude: number }, bad: number) {
    const row = (number: string | null, at: { latitude: number; longitude: number }) => ({
      geometry: { type: 'Point', coordinates: [at.longitude, at.latitude] },
      properties: { STATION_NUMBER: number, STATION_NAME: 'TEST RIVER', PROV_TERR_STATE_LOC: 'ON', REAL_TIME: 1 }
    });
    return parseEcccStations({ features: [row('99ZZ001', good), ...Array.from({ length: bad }, () => row(null, WESTON))] });
  }

  async function render(list: ReturnType<typeof parseEcccStations>, args: Record<string, unknown> = {}): Promise<string> {
    const fakes = buildFakes();
    fakes.eccc = buildEcccFake();
    fakes.eccc.getStations.mockResolvedValue(list);
    return textOf(await callRiverConditions({ ...WESTON, source: 'eccc', ...args }, fakes));
  }

  it.each(LINES)('%i unreadable, a station in range: the line stands alone between the source and the count', async (bad, line) => {
    const text = await render(listWith(WESTON, bad));
    expect(text).toContain(`${SOURCE}\n\n${line}\n\n📊 **Found 1 ECCC hydrometric station**\n\n### TEST RIVER (99ZZ001)`);
    expect(text.split('could not be read')).toHaveLength(2);
  });

  it.each(LINES)('%i unreadable, none in range: the empty text claims only the rows that could be read', async (bad, line) => {
    const text = await render(listWith(FAR, bad));
    expect(text).toContain(
      `${SOURCE}\n\n${line}\n\n` +
      '**No ECCC real-time hydrometric station was found within 25 km among the rows that could be read.**\n\n' +
      'This search uses the ECCC hydrometric network: river, lake and coastal stations in Canada, plus a few near its border. ' +
      'That is not an all-clear: rivers here may be in flood. ' +
      'Try a larger `radius`, or use `source: "openmeteo"` for Open-Meteo Flood (GloFAS) modeled river discharge, which is global.\n' +
      `\n---\n*${ATTRIBUTION}*\n`
    );
    expect(text).not.toContain('absence of gauging');
  });

  it.each(['metric', 'imperial'])('says that a station is missing when the list gives another one twice, in %s units', async (units) => {
    const row = (at: { latitude: number; longitude: number }) => ({
      geometry: { type: 'Point', coordinates: [at.longitude, at.latitude] },
      properties: { STATION_NUMBER: '99ZZ001', STATION_NAME: 'TEST RIVER', PROV_TERR_STATE_LOC: 'ON', REAL_TIME: 1 }
    });
    const repeated = (at: { latitude: number; longitude: number }) =>
      parseEcccStations({ numberMatched: 2, features: [row(at), row(at)] });
    const near = await render(repeated(WESTON), { units });
    expect(near).toContain(`${SOURCE}\n\n${LINES[0][1]}\n\n📊 **Found 1 ECCC hydrometric station**\n\n### TEST RIVER (99ZZ001)`);
    const none = await render(repeated(FAR), { units });
    expect(none).toContain(`${SOURCE}\n\n${LINES[0][1]}\n\n**No ECCC real-time hydrometric station was found within 25 km among the rows that could be read.**`);
    expect(none).toContain('That is not an all-clear: rivers here may be in flood.');
  });

  it('drops the larger-radius advice at the maximum radius here too', async () => {
    const text = await render(listWith(FAR, 1), { radius: 500, latitude: 0, longitude: 0 });
    expect(text).toContain('That is not an all-clear: rivers here may be in flood. Use `source: "openmeteo"`');
  });

  it('says nothing about unreadable rows for a clean list', async () => {
    for (const good of [WESTON, FAR]) {
      const text = await render(listWith(good, 0));
      expect(text).toContain(`${SOURCE}\n\n${good === WESTON ? '📊 **Found 1 ' : `${EMPTY_HEADLINE} 25 km.**`}`);
      expect(text).not.toContain('could not be read');
      expect(text).not.toContain('could be read');
    }
  });

  it('gives the partial answer, not "no station", for an empty page with a next link', async () => {
    const text = await render(parseEcccStations({ numberMatched: 0, features: [], links: [{ rel: 'next' }] }));
    expect(text).toContain(`${SOURCE}\n\n${PARTIAL_HEADLINE}`);
    expect(text).not.toContain('No ECCC real-time');
  });

  it('leaves the answer for an incomplete list as it is', async () => {
    const text = await render({ stations: [], truncated: true });
    expect(text).toContain(`${SOURCE}\n\n${PARTIAL_HEADLINE}`);
    expect(text).not.toContain('could not be read');
  });
});

// ---------------------------------------------------------------------------
// 4. Failures (design Verification 4)
// ---------------------------------------------------------------------------

describe('formatECCCRiverConditions — failures propagate', () => {
  it('a rejected station list rejects the handler with its fixed text, never "no station"', async () => {
    const fakes = buildFakes();
    fakes.eccc = buildEcccFake();
    fakes.eccc.getStations.mockRejectedValue(new Error('ECCC hydrometric server error (status 503)'));

    await expect(callRiverConditions({ ...WESTON, source: 'eccc' }, fakes)).rejects.toThrow(
      'ECCC hydrometric server error (status 503)'
    );
  });

  it('a rejected reading rejects the handler', async () => {
    const fakes = buildFakes();
    fakes.eccc = buildEcccFake(TORONTO_STATIONS);
    fakes.eccc.getLatestReadings.mockRejectedValue(new Error('ECCC hydrometric request timed out'));

    await expect(callRiverConditions({ ...WESTON, source: 'eccc' }, fakes)).rejects.toThrow(
      'ECCC hydrometric request timed out'
    );
  });
});

describe('ECCC through the MCP dispatch', () => {
  /** Winnipeg: no other test in this file uses it (G158). */
  const WINNIPEG = { latitude: 49.8951, longitude: -97.1384 };
  let tempDir: string;
  let client: Client;

  beforeEach(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'weather-mcp-eccc-'));
    vi.spyOn(NominatimService.prototype, 'reverseCountry').mockResolvedValue('ca');
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createWeatherServer({
      locationStore: new LocationStore(join(tempDir, 'locations.json'))
    });
    await server.connect(serverTransport);
    client = new Client({ name: 'river-conditions-eccc-test', version: '0.0.0' });
    await client.connect(clientTransport);
  });

  afterEach(async () => {
    await client.close();
    vi.restoreAllMocks();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('a failed station list on auto at Winnipeg arrives with isError true and the fixed text', async () => {
    const spy = vi.spyOn(EcccHydrometricService.prototype, 'getStations')
      .mockRejectedValue(new Error('ECCC hydrometric server error (status 503)'));

    const result = await client.callTool({ name: 'get_river_conditions', arguments: WINNIPEG });
    const text = (result.content as Array<{ type: string; text: string }>)[0].text;

    expect(spy).toHaveBeenCalledTimes(1);
    expect(result.isError).toBe(true);
    expect(text).toContain('ECCC hydrometric server error (status 503)');
    expect(text).not.toContain(EMPTY_HEADLINE);
  });
});
