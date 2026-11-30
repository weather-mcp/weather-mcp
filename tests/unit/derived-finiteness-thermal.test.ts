/**
 * Derived-finiteness guards on thermal stress: a wind chill or WBGT that
 * overflows is `null`, the module's own "not computable" answer. The handler
 * cases (G45) drive the real renderer: a refused chill in wind at or above the
 * formula's 3 mph floor is never reported as "calm air".
 */
import { describe, it, expect, vi } from 'vitest';
import {
  calculateSimplifiedWbgtF,
  calculateWindChillF,
  pickDailyThermalPeaks,
  type ThermalHourSeries
} from '../../src/utils/thermalStress.js';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { AcisService } from '../../src/services/acis.js';
import type { AviationWeatherService } from '../../src/services/aviationWeather.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { BoundingBox, MetarObservation } from '../../src/types/aviationWeather.js';

describe('calculateWindChillF: overflow', () => {
  it('returns null, not -Infinity', () => {
    expect(calculateWindChillF(-Number.MAX_VALUE, 1e300)).toBeNull();
  });
  it('is unchanged for a finite chill', () => {
    expect(calculateWindChillF(0, 15)).toBeCloseTo(-19.4, 0);
  });
});

describe('calculateSimplifiedWbgtF: overflow', () => {
  it('returns null for an Infinity result', () => {
    expect(calculateSimplifiedWbgtF(-400, 50)).toBeNull();
  });
  it('returns null for a NaN result (0 times Infinity)', () => {
    expect(calculateSimplifiedWbgtF(-400, 0)).toBeNull();
  });
  it('is unchanged for a finite WBGT', () => {
    expect(calculateSimplifiedWbgtF(95, 50)).not.toBeNull();
  });
});

function hours(rows: Array<{ time: string; t: number; rh: number; w: number }>): ThermalHourSeries {
  return {
    time: rows.map(r => r.time),
    temperatureF: rows.map(r => r.t),
    relativeHumidity: rows.map(r => r.rh),
    windMph: rows.map(r => r.w),
    isDay: rows.map(() => 1),
    cloudCover: rows.map(() => 0)
  };
}

describe('pickDailyThermalPeaks: non-finite derived values', () => {
  it('keeps the finite WBGT hour over an earlier hour whose WBGT is NaN', () => {
    const series = hours([
      { time: '2026-06-21T01:00', t: -400, rh: 0, w: 0 },
      { time: '2026-06-21T14:00', t: 95, rh: 50, w: 0 }
    ]);
    const peak = pickDailyThermalPeaks(series, ['2026-06-21'], -1000).get('2026-06-21');
    expect(peak?.heat?.time).toBe('2026-06-21T14:00');
    expect(Number.isFinite(peak?.heat?.wbgtF)).toBe(true);
  });

  it('a windy overflow hour before a valid cold hour keeps the valid hour', () => {
    const series = hours([
      { time: '2026-01-10T01:00', t: -1.5e308, rh: 50, w: 300 },
      { time: '2026-01-10T05:00', t: -10, rh: 50, w: 20 }
    ]);
    const cold = pickDailyThermalPeaks(series, ['2026-01-10'], 200).get('2026-01-10')?.cold;
    expect(cold?.time).toBe('2026-01-10T05:00');
    expect(cold?.basis).toBe('windChill');
    expect(Number.isFinite(cold?.effectiveF)).toBe(true);
  });

  it('a windy overflow hour alone gives no cold peak', () => {
    const series = hours([{ time: '2026-01-10T01:00', t: -1.5e308, rh: 50, w: 300 }]);
    const entry = pickDailyThermalPeaks(series, ['2026-01-10'], 200).get('2026-01-10');
    expect(entry?.cold).toBeUndefined();
  });

  it('calm air still takes the air temperature', () => {
    const series = hours([{ time: '2026-01-10T01:00', t: -30, rh: 50, w: 1 }]);
    const cold = pickDailyThermalPeaks(series, ['2026-01-10'], 200).get('2026-01-10')?.cold;
    expect(cold).toMatchObject({ effectiveF: -30, basis: 'airTempCalm' });
  });
});

// --- Handler: the METAR path, an overflowing observation ---------------------

const SEATTLE = { latitude: 47.6062, longitude: -122.3321 };

function metar(overrides: Partial<MetarObservation>): MetarObservation {
  const nowIso = new Date().toISOString();
  return {
    icaoId: 'KSEA',
    name: 'Seattle-Tacoma Intl',
    lat: SEATTLE.latitude + 0.01,
    lon: SEATTLE.longitude + 0.01,
    elev: 130,
    obsTime: Math.round((Date.now() - 20 * 60000) / 1000),
    reportTime: nowIso,
    receiptTime: nowIso,
    rawOb: 'METAR KSEA 131453Z',
    metarType: 'METAR',
    qcField: 0,
    temp: 20,
    dewp: 10,
    wdir: 190,
    wspd: 6,
    altim: 1015,
    slp: 1016,
    visib: 10,
    clouds: [{ cover: 'FEW', base: 25000 }],
    fltCat: 'VFR',
    ...overrides
  } as MetarObservation;
}

async function render(obs: MetarObservation): Promise<string> {
  const fn = vi.fn<(box: BoundingBox) => Promise<MetarObservation[]>>();
  fn.mockResolvedValueOnce([obs]);
  fn.mockResolvedValue([]);
  const rejecting = () => vi.fn().mockRejectedValue(new Error('not expected on the METAR path'));
  const result = await handleGetCurrentConditions(
    { ...SEATTLE, source: 'metar', units: 'imperial' },
    { getCurrentConditions: rejecting(), getStations: rejecting(), getLatestObservation: rejecting(), getGridpointDataByCoordinates: rejecting() } as unknown as NOAAService,
    { getCurrentConditions: rejecting(), getWeatherDescription: vi.fn(() => 'x'), getClimateNormals: rejecting() } as unknown as OpenMeteoService,
    { isAvailable: vi.fn().mockReturnValue(false) } as unknown as NCEIService,
    {} as unknown as LocationStore,
    {} as unknown as GeocodingService,
    undefined as unknown as AcisService | undefined,
    { getMetarsInBoundingBox: fn } as unknown as AviationWeatherService
  );
  return result.content.map(b => b.text).join('\n');
}

describe('get_current_conditions (METAR): an overflowing wind chill', () => {
  it('never says "in calm air" for a windy observation whose chill overflows', async () => {
    // An extreme temperature in a 1e300 kt wind: the chill overflows, the wind is not calm.
    const text = await render(metar({ temp: -5e260, dewp: null as unknown as number, wspd: 1e300 }));
    expect(text).not.toContain('in calm air');
    expect(text).not.toContain('Frostbite risk');
  });

  it('keeps the calm-air line for a genuinely calm cold observation', async () => {
    const text = await render(metar({ temp: -40, dewp: null as unknown as number, wspd: 1 }));
    expect(text).toContain('in calm air');
  });
});
