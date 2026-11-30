/**
 * Derived-finiteness guards: the SNOTEL percent of median and the climate-normal
 * averages and departures. Each maps a non-finite result onto the module's
 * existing "no value" path.
 */
import { describe, it, expect } from 'vitest';
import { formatSnowpackSection, type SnotelSiteData, type SnotelStation } from '../../src/utils/snowpack.js';
import { computeNormalsTable, formatNormals } from '../../src/utils/normals.js';
import { resolveUnitPreferences } from '../../src/utils/unitPreferences.js';
import type { OpenMeteoHistoricalResponse } from '../../src/types/openmeteo.js';

const M = Number.MAX_VALUE;
const imperial = resolveUnitPreferences({ units: 'imperial' });

const STATION: SnotelStation = {
  triplet: '415:CO:SNTL',
  name: 'Test Site',
  stateCode: 'CO',
  elevationFt: 10500,
  latitude: 39.5,
  longitude: -106.2
};

function siteData(value: number, median: number): SnotelSiteData {
  return { swe: { date: '2026-11-29', value, median } } as SnotelSiteData;
}

describe('formatSnowpackSection: percent of median', () => {
  it('uses the no-median wording when the ratio overflows (tiny median)', () => {
    const text = formatSnowpackSection(STATION, 10, 90, siteData(1, 5e-324), imperial);
    expect(text).toContain('no median is published for this site');
    expect(text).not.toContain('Infinity');
    expect(text).not.toContain('% of median');
  });

  it('uses the no-median wording when the product overflows', () => {
    const text = formatSnowpackSection(STATION, 10, 90, siteData(M, 0.5), imperial);
    expect(text).toContain('no median is published for this site');
    expect(text).not.toContain('% of median');
  });

  it('still renders a finite percentage', () => {
    const text = formatSnowpackSection(STATION, 10, 90, siteData(1.2, 3.4), imperial);
    expect(text).toContain('35% of median');
  });
});

function normalsFixture(highs: number[]): OpenMeteoHistoricalResponse {
  const time: string[] = [];
  const max: number[] = [];
  const min: number[] = [];
  const precip: number[] = [];
  for (const monthDay of ['06-01', '06-02']) {
    for (let i = 0; i < 20; i++) {
      time.push(`${1991 + i}-${monthDay}`);
      max.push(monthDay === '06-01' ? highs[i % highs.length] : 20);
      min.push(10);
      precip.push(1);
    }
  }
  return {
    latitude: 35, longitude: 139, elevation: 10, timezone: 'UTC', timezone_abbreviation: 'UTC',
    generationtime_ms: 0.5, utc_offset_seconds: 0,
    daily: { time, temperature_2m_max: max, temperature_2m_min: min, precipitation_sum: precip }
  };
}

describe('computeNormalsTable: averages that overflow', () => {
  it('nulls the month-day whose average is not finite and keeps its neighbour', () => {
    const table = computeNormalsTable(normalsFixture([M]));
    // G157: the not-found path a null entry leads to is unit-proven here only.
    expect(table['06-01']).toBeNull();
    expect(table['06-02']).not.toBeNull();
    expect(table['06-02']?.tempHigh).toBeCloseTo(68, 5);
  });

  it('nulls the entry when the converted value overflows (a sum of 1e308 samples)', () => {
    const table = computeNormalsTable(normalsFixture([1e308]));
    expect(table['06-01']).toBeNull();
  });
});

describe('formatNormals: departure that overflows', () => {
  it('omits only the departure line whose difference overflows', () => {
    const text = formatNormals(
      { tempHigh: -1e308, tempLow: 40, precipitation: 0.1, source: 'Open-Meteo', month: 6, day: 1 },
      { high: M, low: 45 },
      imperial
    );
    expect(text).not.toContain('High Departure');
    expect(text).toContain('**Low Departure:** +5');
    expect(text).not.toContain('Infinity');
    expect(text).not.toContain('NaN');
  });
});
