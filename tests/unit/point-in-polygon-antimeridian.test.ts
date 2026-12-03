/**
 * Unit tests for `pointInAnyRingAcrossAntimeridian` — the national CAP
 * polygon match for rings that cross +/-180 degrees longitude
 * (plan-national-cap-co-sa-nz T2, review R2 and R6).
 *
 * Every coordinate below is a literal, and every expected answer is worked
 * out from the geometry by hand (G160). The handler rows copy the
 * `callAlerts` harness from `alerts-national-cap.test.ts` rather than edit
 * that file, and use `'ph'`: the Philippines is in the real feed map today,
 * and the handler reads the map before it calls the (fake) service.
 */

import { describe, it, expect, vi } from 'vitest';
import {
  pointInAnyRing,
  pointInAnyRingAcrossAntimeridian,
  type Ring
} from '../../src/utils/pointInPolygon.js';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';
import type { NationalCapService } from '../../src/services/nationalCap.js';
import type { NationalCapResult, NationalCapWarning } from '../../src/types/cap.js';

// ---------------------------------------------------------------------------
// Rings (closed, as CAP requires)
// ---------------------------------------------------------------------------

/** Chatham-style: wholly in negative longitude, span 1 degree. */
const CHATHAM: Array<[number, number]> = [
  [-44.5, -177.0],
  [-44.5, -176.0],
  [-43.5, -176.0],
  [-43.5, -177.0],
  [-44.5, -177.0]
];

/** Sign-flip form: 179 -> -179 across the antimeridian; stored span 358. */
const SIGN_FLIP: Array<[number, number]> = [
  [-30.0, 179.0],
  [-30.0, -179.0],
  [-29.0, -179.0],
  [-29.0, 179.0],
  [-30.0, 179.0]
];

/** Closes on +180 (span 1): east edge is the antimeridian, spelled +180. */
const CLOSES_ON_PLUS_180: Array<[number, number]> = [
  [-30.0, 179.0],
  [-30.0, 180.0],
  [-29.0, 180.0],
  [-29.0, 179.0],
  [-30.0, 179.0]
];

/** The mirror: closes on -180 (span 1): west edge is the antimeridian, spelled -180. */
const CLOSES_ON_MINUS_180: Array<[number, number]> = [
  [-30.0, -180.0],
  [-30.0, -179.0],
  [-29.0, -179.0],
  [-29.0, -180.0],
  [-30.0, -180.0]
];

// ---------------------------------------------------------------------------
// Geometry
// ---------------------------------------------------------------------------

describe('pointInAnyRingAcrossAntimeridian — rings that do not cross', () => {
  it('matches inside a ring wholly in negative longitude', () => {
    expect(pointInAnyRingAcrossAntimeridian(-44.0, -176.5, [CHATHAM])).toBe(true);
  });

  it('does not match the mirror-image longitude of that point', () => {
    expect(pointInAnyRingAcrossAntimeridian(-44.0, 176.5, [CHATHAM])).toBe(false);
  });

  it('returns false for no rings and for an empty ring', () => {
    expect(pointInAnyRingAcrossAntimeridian(-44.0, -176.5, [])).toBe(false);
    expect(pointInAnyRingAcrossAntimeridian(-44.0, -176.5, [[]])).toBe(false);
  });
});

describe('pointInAnyRingAcrossAntimeridian — the sign-flip form', () => {
  it.each([
    ['west of the line', -29.5, 179.5, true],
    ['east of the line', -29.5, -179.5, true],
    ['on the line, spelled +180', -29.5, 180.0, true],
    ['on the line, spelled -180', -29.5, -180.0, true],
    ['at the prime meridian', -29.5, 0.0, false],
    ['one degree beyond the west edge', -29.5, 178.0, false],
    ['one degree beyond the east edge', -29.5, -178.0, false],
    ['north of the ring, east of the line', -28.5, -179.5, false]
  ])('%s (%s, %s) -> %s', (_label, lat, lon, expected) => {
    expect(pointInAnyRingAcrossAntimeridian(lat, lon, [SIGN_FLIP])).toBe(expected);
  });

  it('is the defect under pointInAnyRing: both inside points read as outside', () => {
    expect(pointInAnyRing(-29.5, 179.5, [SIGN_FLIP])).toBe(false);
    expect(pointInAnyRing(-29.5, -179.5, [SIGN_FLIP])).toBe(false);
  });

  it('matches when the sign-flip ring is the second ring of the area', () => {
    expect(pointInAnyRingAcrossAntimeridian(-29.5, -179.5, [CHATHAM, SIGN_FLIP])).toBe(true);
  });
});

describe('pointInAnyRingAcrossAntimeridian — both spellings of +/-180 (R6)', () => {
  it.each([
    ['+180 ring, point spelled +180', CLOSES_ON_PLUS_180, -29.5, 180.0, true],
    ['+180 ring, point spelled -180', CLOSES_ON_PLUS_180, -29.5, -180.0, true],
    ['+180 ring, beyond the west edge', CLOSES_ON_PLUS_180, -29.5, 178.5, false],
    ['+180 ring, just across the line', CLOSES_ON_PLUS_180, -29.5, -179.5, false],
    ['-180 ring, point spelled -180', CLOSES_ON_MINUS_180, -29.5, -180.0, true],
    ['-180 ring, point spelled +180', CLOSES_ON_MINUS_180, -29.5, 180.0, true],
    ['-180 ring, beyond the east edge', CLOSES_ON_MINUS_180, -29.5, -178.5, false],
    ['-180 ring, just across the line', CLOSES_ON_MINUS_180, -29.5, 179.5, false],
    ['+180 ring, on the line but north of the ring', CLOSES_ON_PLUS_180, -28.5, -180.0, false]
  ])('%s (%s, %s) -> %s', (_label, ring, lat, lon, expected) => {
    expect(pointInAnyRingAcrossAntimeridian(lat, lon, [ring])).toBe(expected);
  });

  it('is the defect under pointInAnyRing: the other spelling reads as outside', () => {
    expect(pointInAnyRing(-29.5, -180.0, [CLOSES_ON_PLUS_180])).toBe(false);
    expect(pointInAnyRing(-29.5, 180.0, [CLOSES_ON_MINUS_180])).toBe(false);
  });
});

describe('pointInAnyRingAcrossAntimeridian — identity off the antimeridian', () => {
  /** mulberry32: a small deterministic PRNG. */
  function seeded(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  it('equals pointInAnyRing on 200 seeded ring/point pairs inside +/-170', () => {
    const random = seeded(20261203);
    let matches = 0;
    let misses = 0;
    let negativeMatches = 0;
    for (let i = 0; i < 200; i++) {
      // An irregular star-shaped ring: 3 to 12 vertices, varying radii,
      // centre and radii chosen so every vertex stays inside +/-170.
      const centreLat = -60 + random() * 120;
      const centreLon = -150 + random() * 300;
      const vertices = 3 + Math.floor(random() * 10);
      const ring: Array<[number, number]> = [];
      for (let v = 0; v < vertices; v++) {
        const angle = (2 * Math.PI * v) / vertices;
        const radius = 0.5 + random() * 15;
        ring.push([centreLat + radius * Math.sin(angle), centreLon + radius * Math.cos(angle)]);
      }
      ring.push([ring[0][0], ring[0][1]]);

      // Half the points near the centre (mostly inside), half anywhere in range.
      const near = random() < 0.5;
      const lat = near ? centreLat + (random() - 0.5) * 10 : -70 + random() * 140;
      const lon = near ? centreLon + (random() - 0.5) * 10 : -170 + random() * 340;

      const expected = pointInAnyRing(lat, lon, [ring]);
      expect(pointInAnyRingAcrossAntimeridian(lat, lon, [ring])).toBe(expected);
      if (expected) {
        matches++;
        if (lon < 0) negativeMatches++;
      } else {
        misses++;
      }
    }
    // The comparison is not vacuous: both answers occur, including matches
    // in negative longitude (where a wrongly unwrapped ring would move away).
    expect(matches).toBeGreaterThan(20);
    expect(misses).toBeGreaterThan(20);
    expect(negativeMatches).toBeGreaterThan(5);
  });
});

describe('pointInAnyRingAcrossAntimeridian — the stored ring stays pristine', () => {
  it('leaves a sign-flip ring exactly as published after a call', () => {
    const stored: Array<[number, number]> = SIGN_FLIP.map(([lat, lon]) => [lat, lon]);
    const snapshot = Object.freeze(stored.map(([lat, lon]) => Object.freeze([lat, lon])));

    // Probed west of the line, so the row reads only the ring, not the + 360 probe.
    expect(pointInAnyRingAcrossAntimeridian(-29.5, 179.5, [stored])).toBe(true);
    expect(stored).toEqual(snapshot);
    expect(stored[1]).toEqual([-30.0, -179.0]);
  });

  it('accepts a frozen ring', () => {
    const frozen: Ring = Object.freeze(
      SIGN_FLIP.map(([lat, lon]) => Object.freeze([lat, lon] as const))
    );
    expect(pointInAnyRingAcrossAntimeridian(-29.5, 179.5, [frozen])).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Handler: the national CAP match uses the antimeridian-safe function (R2)
// ---------------------------------------------------------------------------

function makeNoaaFake(): NOAAService {
  return {
    getStations: vi.fn(async () => ({ features: [] })),
    getAlerts: vi.fn(async () => ({ updated: '2026-08-23T00:00:00Z', features: [] }))
  } as unknown as NOAAService;
}

function makeGeoMetFake(): GeoMetService {
  return { getAlerts: vi.fn(async () => []) } as unknown as GeoMetService;
}

function makeMeteoAlarmFake(): MeteoAlarmService {
  return { getWarnings: vi.fn(async () => []) } as unknown as MeteoAlarmService;
}

function makeNominatimFake(country: string | null): NominatimService {
  return { reverseCountry: vi.fn(async () => country) } as unknown as NominatimService;
}

function makeGoogleFake(): GoogleWeatherService {
  return {
    isKeyAvailable: vi.fn(() => true),
    getPublicAlerts: vi.fn(async () => ({ alerts: [], covered: true }))
  } as unknown as GoogleWeatherService;
}

function makeNationalFake(result: Partial<NationalCapResult>): NationalCapService {
  return {
    getWarnings: vi.fn(async () => ({
      warnings: [],
      unavailableCount: 0,
      polygonUnavailableCount: 0,
      indexTrimmed: false,
      ...result
    }))
  } as unknown as NationalCapService;
}

const emptyStore = { get: vi.fn(() => undefined) } as unknown as LocationStore;
const emptyGeocoding = { search: vi.fn(async () => []) } as unknown as GeocodingService;

function signFlipWarning(): NationalCapWarning {
  return {
    identifier: 'PH-AM-1',
    status: 'Actual',
    msgType: 'Alert',
    references: [],
    event: 'Gale Warning',
    severity: 'Severe',
    urgency: 'Expected',
    certainty: 'Likely',
    sent: '2026-12-03T06:00:00+08:00',
    expires: '2026-12-03T18:00:00+08:00',
    headline: 'Gale warning across the date line',
    description: 'Synthetic ring in the sign-flip form.',
    instruction: 'Stay in port.',
    senderName: 'PAGASA',
    areaDesc: ['Synthetic date-line area'],
    polygons: [SIGN_FLIP],
    countryCode: 'ph'
  };
}

async function callAlerts(
  coords: { latitude: number; longitude: number },
  national: NationalCapService
): Promise<string> {
  const result = await handleGetAlerts(
    coords,
    makeNoaaFake(),
    emptyStore,
    emptyGeocoding,
    makeMeteoAlarmFake(),
    makeGeoMetFake(),
    makeNominatimFake('ph'),
    makeGoogleFake(),
    national
  );
  return result.content[0].text;
}

describe('get_alerts national CAP match across the antimeridian', () => {
  it('renders a sign-flip warning as matched at a point east of the line', async () => {
    const national = makeNationalFake({ warnings: [signFlipWarning()] });
    const text = await callAlerts({ latitude: -29.5, longitude: -179.5 }, national);

    expect(national.getWarnings).toHaveBeenCalledWith('ph');
    expect(text).toContain('1 active warning matched to your location');
    expect(text).toContain('Gale Warning');
  });

  it('renders the same warning as elsewhere at a point outside the ring', async () => {
    const national = makeNationalFake({ warnings: [signFlipWarning()] });
    const text = await callAlerts({ latitude: -29.5, longitude: 178.0 }, national);

    expect(text).toContain('1 active warning elsewhere in the Philippines, none covering this point');
    expect(text).not.toContain('Gale Warning');
  });
});
