/**
 * A finite CDO value can overflow in NCEI's rounding multiply (`round1` is `× 10`, `round2` is
 * `× 100`). Such a station is skipped exactly as a station with a missing value is, so the next
 * valid station answers, and when none does the existing `DataNotFoundError` sends the normals to
 * Open-Meteo (plan-display-unit-overflow, T1). The temperature guards run before the monthly
 * precipitation request, so an overflowing station costs no further request (rev 1, codex-R1).
 *
 * Harness copied from tests/unit/ncei.test.ts and tests/unit/ncei-error-text.test.ts (locks; not
 * imported).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { mockGet, mockUse } = vi.hoisted(() => ({
  mockGet: vi.fn(),
  mockUse: vi.fn()
}));

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => ({
      get: mockGet,
      defaults: { headers: { common: {} as Record<string, string> } },
      interceptors: { response: { use: mockUse } }
    }))
  }
}));

import { NCEIService } from '../../src/services/ncei.js';
import { DataNotFoundError } from '../../src/errors/ApiError.js';
import { renderNormalsSection } from '../../src/utils/normals.js';
import { IMPERIAL_PREFERENCES } from '../../src/config/units.js';
import { logger } from '../../src/utils/logger.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';

/** Synthetic, and spelled so a leak-scan hit on this file is recognisable (G112). */
const FIXTURE_TOKEN = 'tk-ncei-hyg-7731';

const SEATTLE = { latitude: 47.6062, longitude: -122.3321 };
const NOT_FOUND = 'No NCEI station with complete normals found near this location';

/** Finite, but `× 10` (and `× 100`) overflows to `Infinity`. */
const OVERFLOW_TEMP = 1.7e308;
/** Finite; `/ 31 × 100` overflows to `Infinity`. */
const OVERFLOW_PRECIP = 1e308;

const STATION_1 = {
  id: 'GHCND:USW00000001',
  name: 'NEAR STATION',
  latitude: 47.61,
  longitude: -122.33,
  datacoverage: 1
};
const STATION_2 = {
  id: 'GHCND:USW00000002',
  name: 'FAR STATION',
  latitude: 47.7,
  longitude: -122.4,
  datacoverage: 1
};

interface StationValues {
  tmax: number;
  tmin: number;
  /** `'reject'`: the monthly request fails if it is made. */
  monthlyPrecip: number | 'reject';
}

/** STATION_2 as the result's `station`: no elevation in the row, distance from SEATTLE. */
const FAR_STATION_RESULT = { name: 'FAR STATION', distanceKm: expect.closeTo(11.604010378347256, 9) };

const VALID: StationValues = { tmax: 76, tmin: 55.7, monthlyPrecip: 0.7 };

function setup(byStation: Record<string, StationValues>, stations: unknown[] = [STATION_1, STATION_2]) {
  mockGet.mockImplementation((url: string, config?: { params?: Record<string, unknown> }) => {
    const params = config?.params ?? {};
    if (url === '/stations') {
      return Promise.resolve({ data: { results: stations } });
    }
    const values = byStation[String(params.stationid)];
    if (url === '/data' && values && params.datasetid === 'NORMAL_DLY') {
      return Promise.resolve({
        data: {
          results: [
            { datatype: 'DLY-TMAX-NORMAL', value: values.tmax },
            { datatype: 'DLY-TMIN-NORMAL', value: values.tmin }
          ]
        }
      });
    }
    if (url === '/data' && values && params.datasetid === 'NORMAL_MLY') {
      if (values.monthlyPrecip === 'reject') {
        return Promise.reject(new Error('monthly request was not expected'));
      }
      return Promise.resolve({
        data: { results: [{ datatype: 'MLY-PRCP-NORMAL', value: values.monthlyPrecip }] }
      });
    }
    return Promise.resolve({ data: { results: [] } });
  });
}

/** The `/data` requests made for one station and dataset. */
function dataCalls(stationId: string, datasetId: string): unknown[][] {
  return mockGet.mock.calls.filter(call => {
    const params = (call[1] as { params?: Record<string, unknown> } | undefined)?.params ?? {};
    return call[0] === '/data' && params.stationid === stationId && params.datasetid === datasetId;
  });
}

let logSpies: Array<{ mock: { calls: unknown[][] } }>;
const thrownTexts: string[] = [];

beforeEach(() => {
  mockGet.mockReset();
  mockUse.mockClear();
  thrownTexts.length = 0;
  // Before any service is built, so construction-time lines are scanned too (G123).
  logSpies = [
    vi.spyOn(logger, 'info').mockImplementation(() => {}),
    vi.spyOn(logger, 'warn').mockImplementation(() => {}),
    vi.spyOn(logger, 'error').mockImplementation(() => {}),
    vi.spyOn(logger, 'debug').mockImplementation(() => {})
  ];
});

afterEach(() => {
  // Key hygiene across every case: no logger argument and no thrown text carries the token.
  for (const spy of logSpies) {
    for (const call of spy.mock.calls) {
      expect(JSON.stringify(call)).not.toContain(FIXTURE_TOKEN);
    }
  }
  for (const text of thrownTexts) {
    expect(text).not.toContain(FIXTURE_TOKEN);
  }
  vi.restoreAllMocks();
});

function build(): NCEIService {
  return new NCEIService({ token: FIXTURE_TOKEN });
}

async function rejectionOf(promise: Promise<unknown>): Promise<Error> {
  return promise.then(
    () => { throw new Error('expected a rejection'); },
    (error: unknown) => {
      const e = error as Error;
      thrownTexts.push(e.message, String(e.stack));
      return e;
    }
  );
}

describe('NCEIService.getClimateNormals skips a station whose rounded normals overflow', () => {
  it('skips a station whose daily high overflows; the next valid station answers', async () => {
    setup({
      [STATION_1.id]: { ...VALID, tmax: OVERFLOW_TEMP },
      [STATION_2.id]: VALID
    });

    const normals = await build().getClimateNormals(SEATTLE.latitude, SEATTLE.longitude, 7, 14);

    expect(normals).toEqual({ tempHigh: 76, tempLow: 55.7, precipitation: 0.02, source: 'NCEI', month: 7, day: 14, station: FAR_STATION_RESULT });
    expect(dataCalls(STATION_2.id, 'NORMAL_DLY')).toHaveLength(1);
  });

  it('skips a station whose daily low overflows; the next valid station answers', async () => {
    setup({
      [STATION_1.id]: { ...VALID, tmin: OVERFLOW_TEMP },
      [STATION_2.id]: VALID
    });

    const normals = await build().getClimateNormals(SEATTLE.latitude, SEATTLE.longitude, 7, 14);

    expect(normals).toEqual({ tempHigh: 76, tempLow: 55.7, precipitation: 0.02, source: 'NCEI', month: 7, day: 14, station: FAR_STATION_RESULT });
    expect(dataCalls(STATION_2.id, 'NORMAL_DLY')).toHaveLength(1);
  });

  it('skips a station whose daily precipitation overflows; the next valid station answers', async () => {
    setup({
      [STATION_1.id]: { ...VALID, monthlyPrecip: OVERFLOW_PRECIP },
      [STATION_2.id]: VALID
    });

    const normals = await build().getClimateNormals(SEATTLE.latitude, SEATTLE.longitude, 7, 14);

    expect(normals).toEqual({ tempHigh: 76, tempLow: 55.7, precipitation: 0.02, source: 'NCEI', month: 7, day: 14, station: FAR_STATION_RESULT });
    expect(dataCalls(STATION_1.id, 'NORMAL_MLY')).toHaveLength(1);
    expect(dataCalls(STATION_2.id, 'NORMAL_DLY')).toHaveLength(1);
  });

  it.each([
    ['high', { tmax: OVERFLOW_TEMP }],
    ['low', { tmin: OVERFLOW_TEMP }]
  ])('makes no monthly request for a station whose daily %s overflows', async (_label, override) => {
    setup({
      [STATION_1.id]: { ...VALID, ...override, monthlyPrecip: 'reject' },
      [STATION_2.id]: VALID
    });

    const normals = await build().getClimateNormals(SEATTLE.latitude, SEATTLE.longitude, 7, 14);

    expect(normals.source).toBe('NCEI');
    expect(normals.tempHigh).toBe(76);
    expect(dataCalls(STATION_1.id, 'NORMAL_MLY')).toHaveLength(0);
    expect(dataCalls(STATION_2.id, 'NORMAL_MLY')).toHaveLength(1);
  });

  it.each([
    ['high', { tmax: OVERFLOW_TEMP }],
    ['low', { tmin: OVERFLOW_TEMP }],
    ['precipitation', { monthlyPrecip: OVERFLOW_PRECIP }]
  ])('rejects with DataNotFoundError when every station\'s %s overflows', async (_label, override) => {
    setup({
      [STATION_1.id]: { ...VALID, ...override },
      [STATION_2.id]: { ...VALID, ...override }
    });

    const error = await rejectionOf(build().getClimateNormals(SEATTLE.latitude, SEATTLE.longitude, 7, 14));

    expect(error).toBeInstanceOf(DataNotFoundError);
    expect(error.message).toContain(NOT_FOUND);
  });
});

describe('renderNormalsSection when every NCEI station overflows', () => {
  const OM_NORMALS = { tempHigh: 70, tempLow: 50, precipitation: 0.1, source: 'Open-Meteo', month: 7, day: 14 };

  it.each([
    ['high', { tmax: OVERFLOW_TEMP }],
    ['low', { tmin: OVERFLOW_TEMP }],
    ['precipitation', { monthlyPrecip: OVERFLOW_PRECIP }]
  ])('renders the Open-Meteo normals (%s overflow), with no Infinity and no error', async (_label, override) => {
    setup({
      [STATION_1.id]: { ...VALID, ...override },
      [STATION_2.id]: { ...VALID, ...override }
    });
    const om = { getClimateNormals: vi.fn(() => Promise.resolve(OM_NORMALS)) };

    const text = await renderNormalsSection(
      om as unknown as OpenMeteoService,
      build(),
      SEATTLE.latitude,
      SEATTLE.longitude,
      7,
      14,
      {},
      IMPERIAL_PREFERENCES
    );

    expect(om.getClimateNormals).toHaveBeenCalledTimes(1);
    expect(text).toContain('*Source: Open-Meteo*');
    expect(text).toContain('**Normal High:** 70°F');
    expect(text).not.toContain('Infinity');
    expect(text).not.toContain('NaN');
    expect(text).not.toContain(FIXTURE_TOKEN);
  });
});
