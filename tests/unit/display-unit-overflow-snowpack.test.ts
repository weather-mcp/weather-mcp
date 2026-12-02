/**
 * A SNOTEL value whose metric display conversion overflows is omitted, not
 * printed as `Infinity`. SWE is the section's subject (the section goes);
 * a median, a depth or a peak goes alone (G68: the percent leaves with its median).
 */
import { describe, it, expect, vi } from 'vitest';
import { fetchSnowpackSection, type SnowpackSource } from '../../src/handlers/snowpackSection.js';
import {
  formatSnowpackSection,
  type SnotelSiteData,
  type SnotelStation,
  type SnotelStationList,
} from '../../src/utils/snowpack.js';
import { resolveUnitPreferences } from '../../src/utils/unitPreferences.js';

const M = Number.MAX_VALUE;
const metric = resolveUnitPreferences({ units: 'metric' });
const imperial = resolveUnitPreferences({ units: 'imperial' });

const COPPER: SnotelStation = {
  triplet: '415:CO:SNTL',
  name: 'Copper Mountain',
  stateCode: 'CO',
  elevationFt: 10500,
  latitude: 39.48917,
  longitude: -106.17154,
};
const KM = 11.456054900743453;
const BEARING = 274.2002316159066;

function site(over: {
  swe?: { value: number; median?: number };
  depth?: number;
  peak?: number;
}): SnotelSiteData {
  const swe = over.swe ?? { value: 10, median: 20 };
  return {
    swe: { date: '2026-11-29', value: swe.value, median: swe.median },
    depth: over.depth === undefined ? undefined : { date: '2026-11-29', value: over.depth },
    medianPeak: over.peak === undefined ? undefined : { month: 4, day: 26, value: over.peak },
    unknownUnit: false,
  };
}

function render(data: SnotelSiteData, prefs = metric): string {
  return formatSnowpackSection(COPPER, KM, BEARING, data, prefs);
}

function noOverflowWords(text: string): void {
  expect(text).not.toContain('Infinity');
  expect(text).not.toContain('NaN');
}

describe('SNOTEL metric overflow', () => {
  it('omits the section when the SWE value overflows', () => {
    expect(render(site({ swe: { value: M, median: 20 }, depth: 8, peak: 17 }))).toBe('');
  });

  it('reaches the handler output: the section is absent', async () => {
    const list: SnotelStationList = { stations: [COPPER], trimmed: false, skippedRows: 0 };
    const source: SnowpackSource = {
      getStations: vi.fn().mockResolvedValue(list),
      getSiteData: vi.fn().mockResolvedValue(site({ swe: { value: M, median: 20 } })),
    };
    const out = await fetchSnowpackSection(source, 39.4817, -106.0384, metric, Date.UTC(2026, 10, 30, 15));
    expect(out).toBe('');
    // control: a finite value renders
    const ok: SnowpackSource = {
      getStations: vi.fn().mockResolvedValue(list),
      getSiteData: vi.fn().mockResolvedValue(site({ swe: { value: 10, median: 20 } })),
    };
    expect(await fetchSnowpackSection(ok, 39.4817, -106.0384, metric, Date.UTC(2026, 10, 30, 15))).toContain(
      '## Mountain Snowpack (SNOTEL)'
    );
  });

  it('takes the no-median wording when the median overflows', () => {
    const text = render(site({ swe: { value: 10, median: M } }));
    noOverflowWords(text);
    const main = text.split('\n').find((l) => l.includes('snow water equivalent')) ?? '';
    expect(main).toContain('no median is published for this site');
    expect(main).not.toContain('% of median');
  });

  it('omits only the depth clause when the depth overflows', () => {
    const text = render(site({ depth: M, peak: 17 }));
    noOverflowWords(text);
    expect(text).not.toContain('snow depth');
    const control = render(site({ peak: 17 }));
    expect(text).toBe(control);
    expect(text).toContain('snow water equivalent');
  });

  it('omits only the median-peak line when the peak overflows', () => {
    const text = render(site({ depth: 8, peak: M }));
    noOverflowWords(text);
    expect(text).not.toContain('Median peak');
    expect(text).toContain('snow depth 8 cm'.replace('8 cm', `${Math.round(8 * 2.54)} cm`));
    expect(text).toContain('*Source: USDA NRCS SNOTEL*');
    expect(text).toContain('*Measured at the SNOTEL site');
  });

  it('imperial: the section still renders for a huge SWE (exponent form, deferred)', () => {
    const text = render(site({ swe: { value: M, median: 20 } }), imperial);
    expect(text).toContain('## Mountain Snowpack (SNOTEL)');
    noOverflowWords(text.replace(/% of median.*/, ''));
    const main = text.split('\n').find((l) => l.includes('snow water equivalent')) ?? '';
    expect(main).toContain('snow water equivalent 1.7976931348623157e+308 in on ');
  });
});
