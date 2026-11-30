/**
 * Derived finiteness (run-order row 142, T3): a model-comparison or ensemble
 * spread whose range, median, percentile or IQR is not finite reads as "no
 * spread" for that day, never as `Infinity` or `NaN`.
 */

import { describe, it, expect, vi } from 'vitest';
import { computeStatSummary, buildModelComparison } from '../../src/utils/modelComparison.js';
import { computeSpreadStats, buildEnsembleSpread } from '../../src/utils/ensembleSpread.js';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { OpenMeteoEnsembleResponse, OpenMeteoModelComparisonResponse } from '../../src/types/openmeteo.js';

const M = Number.MAX_VALUE;
const MILAN = { latitude: 45.4642, longitude: 9.19 };
const DATES = ['2026-08-18', '2026-08-19', '2026-08-20'];

/** Model highs per day; `null` means the model did not report that day. */
function comparisonResponse(highsByModel: Record<string, (number | null)[]>): OpenMeteoModelComparisonResponse {
  const daily: Record<string, unknown> = { time: DATES };
  const put = (model: string, highs: (number | null)[]): void => {
    daily[`temperature_2m_max_${model}`] = highs;
    daily[`temperature_2m_min_${model}`] = highs.map(h => (h === null ? null : 60));
    daily[`precipitation_sum_${model}`] = highs.map(h => (h === null ? null : 0));
    daily[`precipitation_probability_max_${model}`] = highs.map(h => (h === null ? null : 5));
    daily[`wind_speed_10m_max_${model}`] = highs.map(h => (h === null ? null : 10));
    daily[`weather_code_${model}`] = highs.map(h => (h === null ? null : 2));
  };
  for (const [model, highs] of Object.entries(highsByModel)) put(model, highs);
  put('best_match', [84, 85, 83]);
  return {
    latitude: 45.46,
    longitude: 9.19,
    elevation: 120,
    timezone: 'Europe/Rome',
    timezone_abbreviation: 'CEST',
    utc_offset_seconds: 7200,
    daily: daily as OpenMeteoModelComparisonResponse['daily'],
  };
}

/** Member highs per day (one array per member). */
function ensembleResponse(highsByMember: number[][]): OpenMeteoEnsembleResponse {
  const daily: Record<string, unknown> = { time: DATES };
  highsByMember.forEach((highs, m) => {
    const s = String(m + 1).padStart(2, '0');
    daily[`temperature_2m_max_member${s}`] = highs;
    daily[`temperature_2m_min_member${s}`] = highs.map(() => 60);
    daily[`precipitation_sum_member${s}`] = highs.map(() => 0);
    daily[`wind_speed_10m_max_member${s}`] = highs.map(() => 10);
    daily[`weather_code_member${s}`] = highs.map(() => 2);
  });
  return {
    latitude: 45.46,
    longitude: 9.19,
    elevation: 120,
    timezone: 'Europe/Rome',
    timezone_abbreviation: 'CEST',
    utc_offset_seconds: 7200,
    daily: daily as OpenMeteoEnsembleResponse['daily'],
  };
}

const OVERFLOW_COMPARISON: Record<string, (number | null)[]> = {
  gfs_seamless: [84, -M, 83],
  ecmwf_ifs025: [82, 0, 82],
  icon_seamless: [86, M, 84],
  gem_seamless: [83, null, 83],
  ukmo_seamless: [85, null, 84],
};

/** Five members; day 2 has finite p25/median/p75 whose IQR overflows. */
const OVERFLOW_ENSEMBLE: number[][] = [
  [84, -M, 83],
  [85, -M, 84],
  [84, 0, 83],
  [86, M, 85],
  [85, M, 84],
];

function fakes(openMeteo: Record<string, unknown>) {
  const noaa = { getPointData: vi.fn(), getForecast: vi.fn(), getHourlyForecast: vi.fn(), getGridpointData: vi.fn(), getGridpointDataByCoordinates: vi.fn() };
  return {
    noaa: noaa as unknown as NOAAService,
    openMeteo: { getForecast: vi.fn(), getWeatherDescription: vi.fn((code: number) => `TESTWX-${code}`), ...openMeteo } as unknown as OpenMeteoService,
    store: {} as unknown as LocationStore,
    geocoding: {} as unknown as GeocodingService,
    ncei: { isAvailable: vi.fn().mockReturnValue(false) } as unknown as NCEIService,
  };
}

async function render(args: Record<string, unknown>, openMeteo: Record<string, unknown>): Promise<string> {
  const f = fakes(openMeteo);
  const result = await handleGetForecast(args, f.noaa, f.openMeteo, f.store, f.geocoding, f.ncei);
  return result.content.map(b => b.text).join('\n');
}

/** The block for one day: from its `## ` heading to the next `## ` heading (G96). */
function dayBlock(text: string, date: string): string {
  const label = new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
  const block = text.split(/\n(?=## )/).find(b => b.startsWith(`## ${label}`));
  expect(block, `day block for ${label}`).toBeDefined();
  return block ?? '';
}

describe('computeStatSummary — non-finite results', () => {
  it('a range that overflows gives the empty summary', () => {
    expect(computeStatSummary([-M, 0, M])).toEqual({ min: 0, max: 0, range: 0, median: 0, count: 0 });
  });

  it('a median that overflows gives the empty summary', () => {
    expect(computeStatSummary([M, M])).toEqual({ min: 0, max: 0, range: 0, median: 0, count: 0 });
  });

  it('finite inputs are unchanged', () => {
    expect(computeStatSummary([82, 86, 84])).toEqual({ min: 82, max: 86, range: 4, median: 84, count: 3 });
  });
});

describe('computeSpreadStats — non-finite results', () => {
  it('a median that overflows gives the empty summary', () => {
    expect(computeSpreadStats([-M, M]).count).toBe(0);
  });

  const EMPTY = { min: 0, max: 0, median: 0, p25: 0, p75: 0, count: 0 };

  it('only p25 overflows: [-M, M, M] gives the empty summary', () => {
    expect(computeSpreadStats([-M, M, M])).toEqual(EMPTY);
  });

  it('only p75 overflows: [-M, -M, M] gives the empty summary', () => {
    expect(computeSpreadStats([-M, -M, M])).toEqual(EMPTY);
  });

  it('only the median overflows: [-M, -M, M, M] gives the empty summary', () => {
    expect(computeSpreadStats([-M, -M, M, M])).toEqual(EMPTY);
  });

  it('finite percentiles with an overflowing IQR stay a real summary', () => {
    const stats = computeSpreadStats([-M, -M, 0, M, M]);
    expect(stats.count).toBe(5);
    expect(Number.isFinite(stats.p25) && Number.isFinite(stats.median) && Number.isFinite(stats.p75)).toBe(true);
  });
});

describe('builders map a non-finite spread to participantCount 0', () => {
  it('model comparison', () => {
    const result = buildModelComparison(comparisonResponse(OVERFLOW_COMPARISON).daily, 'F', 'inch');
    expect(result.days[1]?.participantCount).toBe(0);
    expect(result.days[0]?.participantCount).toBe(5);
  });

  it('model comparison: an empty residual summary never names a driver (R1)', () => {
    const highs: Record<string, (number | null)[]> = {
      gfs_seamless: [84, 1e308, 83],
      ecmwf_ifs025: [82, 1.2e308, 82],
      icon_seamless: [86, 1.7e308, 84],
      gem_seamless: [83, null, 83],
      ukmo_seamless: [85, null, 84],
    };
    const day = buildModelComparison(comparisonResponse(highs).daily, 'F', 'inch').days[1];
    expect(day?.temperature.outlierModel).toBeUndefined();
  });

  it('ensemble spread (the IQR guard)', () => {
    const result = buildEnsembleSpread(ensembleResponse(OVERFLOW_ENSEMBLE).daily, 'F', 'inch');
    expect(result.days[1]?.participantCount).toBe(0);
    expect(result.days[0]?.participantCount).toBe(5);
  });
});

describe('get_forecast renders no Infinity or NaN for an overflowing spread', () => {
  it('compare_models: the overflow day reads "Only 0 models"; the others keep their spread', async () => {
    const text = await render(
      { ...MILAN, compare_models: true, days: 3 },
      { getModelComparison: vi.fn().mockResolvedValue(comparisonResponse(OVERFLOW_COMPARISON)) }
    );
    expect(text).not.toMatch(/Infinity|NaN/);
    expect(dayBlock(text, DATES[1])).toContain('Only 0 models returned data for this day');
    expect(dayBlock(text, DATES[0])).not.toContain('Only 0 models');
  });

  it('ensemble_spread: the overflow day reads "Only 0 members"; the others keep their spread', async () => {
    const text = await render(
      { ...MILAN, ensemble_spread: true, days: 3 },
      { getEnsembleSpread: vi.fn().mockResolvedValue(ensembleResponse(OVERFLOW_ENSEMBLE)) }
    );
    expect(text).not.toMatch(/Infinity|NaN/);
    expect(dayBlock(text, DATES[1])).toContain('Only 0 members returned data for this day');
    expect(dayBlock(text, DATES[0])).not.toContain('Only 0 members');
  });
});
