/**
 * A climate-normals line whose display conversion overflows is omitted, not
 * rendered as `Infinity`. The stored value is finite; only the conversion
 * (`(f - 32) * 5`, `in * 254`, `in * 100`) leaves the double range.
 */
import { describe, it, expect } from 'vitest';
import { formatNormals, renderNormalsSection } from '../../src/utils/normals.js';
import { getRecordsLine } from '../../src/utils/records.js';
import { IMPERIAL_PREFERENCES, METRIC_PREFERENCES } from '../../src/config/units.js';
import { NceiTokenRejectedError } from '../../src/services/ncei.js';
import type { ClimateNormals } from '../../src/types/openmeteo.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { AcisService } from '../../src/services/acis.js';

const M = Number.MAX_VALUE;
const HEADING_AND_NOTE = (text: string) => text.includes('*Note: NCEI_API_TOKEN was rejected.*');

function normals(over: Partial<ClimateNormals>): ClimateNormals {
  return { tempHigh: 70, tempLow: 50, precipitation: 0.1, source: 'Open-Meteo', month: 7, day: 14, ...over };
}
function lineOf(text: string, label: string): string | undefined {
  return text.split('\n').find(l => l.startsWith(label));
}
function expectNoNonFinite(text: string): void {
  expect(text).not.toContain('Infinity');
  expect(text).not.toContain('NaN');
}

describe('formatNormals display-unit overflow', () => {
  it('metric tempHigh at the double ceiling: no Normal High, no High Departure', () => {
    const text = formatNormals(normals({ tempHigh: M }), { high: 20, low: 10 }, METRIC_PREFERENCES);
    expectNoNonFinite(text);
    expect(lineOf(text, '**Normal High')).toBeUndefined();
    expect(lineOf(text, '**High Departure')).toBeUndefined();
    expect(lineOf(text, '**Normal Low:**')).toBe('**Normal Low:** 10°C');
    expect(lineOf(text, '**Low Departure:**')).toBeDefined();
    expect(lineOf(text, '**Normal Precipitation:**')).toBeDefined();
  });

  it('metric tempLow at the negative ceiling: the mirror', () => {
    const text = formatNormals(normals({ tempLow: -M }), { high: 20, low: 10 }, METRIC_PREFERENCES);
    expectNoNonFinite(text);
    expect(lineOf(text, '**Normal Low')).toBeUndefined();
    expect(lineOf(text, '**Low Departure')).toBeUndefined();
    expect(lineOf(text, '**Normal High:**')).toBeDefined();
    expect(lineOf(text, '**High Departure:**')).toBeDefined();
    expect(lineOf(text, '**Normal Precipitation:**')).toBeDefined();
  });

  it('metric precipitation 1e306: no Normal Precipitation, both temperature lines render', () => {
    const text = formatNormals(normals({ precipitation: 1e306 }), undefined, METRIC_PREFERENCES);
    expectNoNonFinite(text);
    expect(lineOf(text, '**Normal Precipitation')).toBeUndefined();
    expect(lineOf(text, '**Normal High:**')).toBeDefined();
    expect(lineOf(text, '**Normal Low:**')).toBeDefined();
  });

  it('imperial precipitation 1e307: no Normal Precipitation', () => {
    const text = formatNormals(normals({ precipitation: 1e307 }), undefined, IMPERIAL_PREFERENCES);
    expectNoNonFinite(text);
    expect(lineOf(text, '**Normal Precipitation')).toBeUndefined();
    expect(lineOf(text, '**Normal High:**')).toBeDefined();
  });

  it('imperial tempHigh at the ceiling still renders (the imperial branch stays finite)', () => {
    const text = formatNormals(normals({ tempHigh: M }), undefined, IMPERIAL_PREFERENCES);
    expectNoNonFinite(text);
    expect(lineOf(text, '**Normal High:**')).toBeDefined();
  });

  it('metric, all three overflow: the section is empty', () => {
    const text = formatNormals(
      normals({ tempHigh: M, tempLow: -M, precipitation: 1e306 }),
      { high: 1, low: 1 },
      METRIC_PREFERENCES
    );
    expect(text).toBe('');
  });
});

describe('renderNormalsSection with an all-overflow result', () => {
  const overflowing = { tempHigh: M, tempLow: -M, precipitation: 1e306 };
  function om(): OpenMeteoService {
    return {
      getClimateNormals: async () => normals(overflowing),
      getWeatherDescription: () => 'x'
    } as unknown as OpenMeteoService;
  }
  const rejecting = {
    isAvailable: () => true,
    getClimateNormals: () => Promise.reject(new NceiTokenRejectedError())
  } as unknown as NCEIService;

  it('without a rejected token: empty string', async () => {
    const text = await renderNormalsSection(om(), undefined, 47.6, -122.3, 7, 14, {}, METRIC_PREFERENCES);
    expect(text).toBe('');
  });

  it('with a rejected token: the heading and the short note, nothing else', async () => {
    const text = await renderNormalsSection(om(), rejecting, 47.6, -122.3, 7, 14, {}, METRIC_PREFERENCES);
    expect(HEADING_AND_NOTE(text)).toBe(true);
    expect(text).toMatch(/^\n.+\n\n\*Note: NCEI_API_TOKEN was rejected\.\*\n$/);
    expect(text).not.toContain('Open-Meteo normals');
    expectNoNonFinite(text);
  });
});

describe('getRecordsLine display-unit overflow', () => {
  function acis(high?: number, low?: number): AcisService {
    const days = Array.from({ length: 366 }, () => ({}));
    days[224] = {
      ...(high !== undefined ? { high: { value: high, year: 1977 } } : {}),
      ...(low !== undefined ? { low: { value: low, year: 1953 } } : {})
    };
    return {
      findRecordsStation: async () => ({ id: 'x', name: 'STN', porStartYear: 1945 }),
      getDailyRecords: async () => ({ porStartYear: 1945, days })
    } as unknown as AcisService;
  }

  it('metric high 1e308: the High side is omitted, the Low side stays', async () => {
    const line = await getRecordsLine(acis(1e308, 49), 47.6, -122.3, 8, 12, METRIC_PREFERENCES);
    expect(line).toBeDefined();
    expectNoNonFinite(line!);
    expect(line).not.toContain('High ');
    expect(line).toContain('Low 9°C (1953)');
  });

  it('metric low -1e308: the Low side is omitted, the High side stays', async () => {
    const line = await getRecordsLine(acis(96, -1e308), 47.6, -122.3, 8, 12, METRIC_PREFERENCES);
    expect(line).toBeDefined();
    expectNoNonFinite(line!);
    expect(line).not.toContain('Low ');
    expect(line).toContain('High 36°C (1977)');
  });

  it('metric, both sides overflow: no records line', async () => {
    const line = await getRecordsLine(acis(1e308, -1e308), 47.6, -122.3, 8, 12, METRIC_PREFERENCES);
    expect(line).toBeUndefined();
  });

  it('imperial 1e308 still renders (Math.round stays finite)', async () => {
    const line = await getRecordsLine(acis(1e308, 49), 47.6, -122.3, 8, 12, IMPERIAL_PREFERENCES);
    expect(line).toBeDefined();
    expectNoNonFinite(line!);
    expect(line).toContain('High 1e+308°F (1977)');
    expect(line).toContain('Low 49°F (1953)');
  });
});
