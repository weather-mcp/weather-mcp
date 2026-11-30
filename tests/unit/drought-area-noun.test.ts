/**
 * The drought line names the unit USDM reports (parish, borough, planning
 * region, ...) instead of always saying "county". Spellings are the ones USDM
 * returned live on 2026-11-30. Lines are compared whole: the place text itself
 * carries "County", so a substring check would pass on the wrong part (G96).
 */

import { describe, it, expect } from 'vitest';
import type { UsdmCountyRow } from '../../src/types/usdm.js';
import {
  droughtAreaNoun,
  summarizeDrought,
  formatDroughtLine,
  type DroughtSummary
} from '../../src/utils/droughtMonitor.js';

const NOW = Date.UTC(2026, 10, 26);
const HEAD = '\u{1F3DC}️ **Drought (US Drought Monitor, map of 2026-11-24):** ';

function row(
  county: string,
  state: string,
  shares: { none: number; d0: number; d1?: number; d2?: number; d3?: number; d4?: number },
  mapDate = '2026-11-24T00:00:00'
): UsdmCountyRow {
  return { mapDate, county, state, d1: 0, d2: 0, d3: 0, d4: 0, ...shares };
}

function lineFor(r: UsdmCountyRow): string {
  const summary = summarizeDrought([r], NOW);
  if (summary === null || summary === 'stale') {
    throw new Error('expected a summary');
  }
  return formatDroughtLine(summary);
}

describe('droughtAreaNoun', () => {
  it.each([
    ['Cook County', 'county'],
    ['Baltimore County', 'county'],
    ['Orleans Parish', 'parish'],
    ['Fairbanks North Star Borough', 'borough'],
    ['Juneau City and Borough', 'borough'],
    ['Capitol Planning Region', 'planning region'],
    ['Anchorage Municipality', 'municipality'],
    ['Bethel Census Area', 'census area'],
    ['Richmond City', 'city'],
    ['San Juan Municipio', 'municipio'],
    ['Cook County ', 'county'],
    ['District of Columbia', 'area'],
    ['County', 'area'],
    ['Richmond city', 'area'],
    ['Cook county', 'area']
  ] as const)('%s -> %s', (name, noun) => {
    expect(droughtAreaNoun(name)).toBe(noun);
  });
});

describe('the drought line noun', () => {
  it('names the planning region in the all-clear sentence', () => {
    expect(lineFor(row('Capitol Planning Region', 'CT', { none: 100, d0: 0 }))).toBe(
      `${HEAD}Capitol Planning Region, CT — no drought or abnormal dryness in the planning region.`
    );
  });

  it('names the parish in the worst-category sentence', () => {
    expect(lineFor(row('Orleans Parish', 'LA', { none: 0, d0: 100, d1: 20 }))).toBe(
      `${HEAD}Orleans Parish, LA — 20% of the parish in D1 Moderate Drought, 100% at least abnormally dry (D0).`
    );
  });

  it('names the borough in the D1-D4 total sentence', () => {
    const r = row('Fairbanks North Star Borough', 'AK', { none: 50, d0: 50, d1: 1.2, d2: 0.8, d3: 0.4 });
    expect(lineFor(r)).toBe(
      `${HEAD}Fairbanks North Star Borough, AK — 1% of the borough in drought (D1–D4), 50% at least abnormally dry (D0).`
    );
  });

  it('names the census area in the D0-only sentence', () => {
    expect(lineFor(row('Bethel Census Area', 'AK', { none: 70, d0: 30 }))).toBe(
      `${HEAD}Bethel Census Area, AK — 30% of the census area abnormally dry (D0), none in drought.`
    );
  });

  it('names the municipality and the municipio', () => {
    expect(lineFor(row('Anchorage Municipality', 'AK', { none: 100, d0: 0 }))).toBe(
      `${HEAD}Anchorage Municipality, AK — no drought or abnormal dryness in the municipality.`
    );
    expect(lineFor(row('San Juan Municipio', 'PR', { none: 100, d0: 0 }))).toBe(
      `${HEAD}San Juan Municipio, PR — no drought or abnormal dryness in the municipio.`
    );
  });

  it('keeps "county" for a county and says "area" for an unknown name', () => {
    expect(lineFor(row('Cook County', 'IL', { none: 100, d0: 0 }))).toBe(
      `${HEAD}Cook County, IL — no drought or abnormal dryness in the county.`
    );
    expect(lineFor(row('District of Columbia', 'DC', { none: 100, d0: 0 }))).toBe(
      `${HEAD}District of Columbia, DC — no drought or abnormal dryness in the area.`
    );
  });

  it('renders a summary without area as county, byte-identical to area county', () => {
    const base: DroughtSummary = {
      mapDate: '2026-11-24',
      place: 'Cook County, IL',
      shown0: 98,
      shown1: 44,
      worst: { level: 1, name: 'Moderate Drought', shown: 44 },
      thenShown1: 0
    };
    const without = formatDroughtLine(base);
    expect(without).toContain('44% of the county in D1 Moderate Drought');
    expect(formatDroughtLine({ ...base, area: 'county' })).toBe(without);
  });

  it('takes the noun from the newest row when rows disagree (unsorted)', () => {
    const rows = [
      row('Old Name County', 'XX', { none: 100, d0: 0 }, '2026-11-17T00:00:00'),
      row('New Name Parish', 'XX', { none: 100, d0: 0 }, '2026-11-24T00:00:00'),
      row('Older Name Borough', 'XX', { none: 100, d0: 0 }, '2026-11-10T00:00:00')
    ];
    const summary = summarizeDrought(rows, NOW);
    expect(summary).not.toBeNull();
    expect(summary).not.toBe('stale');
    expect((summary as DroughtSummary).area).toBe('parish');
  });
});
