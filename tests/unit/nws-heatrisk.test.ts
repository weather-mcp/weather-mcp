import { describe, it, expect } from 'vitest';
import { heatRiskLevelAt, heatRiskLine, NWS_HEATRISK_LEVELS } from '../../src/utils/nwsHeatRisk.js';

// Key West gridpoint shape, no `uom` (live read 2026-12-04).
const KEY_WEST = {
  values: [
    { validTime: '2026-12-04T15:00:00+00:00/P3DT15H', value: 2 },
    { validTime: '2026-12-08T06:00:00+00:00/P4D', value: 1 }
  ]
};
const at = (iso: string) => Date.parse(iso);

describe('heatRiskLevelAt', () => {
  it('reads the level holding at an instant', () => {
    expect(heatRiskLevelAt(KEY_WEST, at('2026-12-05T17:00:00Z'))).toBe(2);
    expect(heatRiskLevelAt(KEY_WEST, at('2026-12-09T17:00:00Z'))).toBe(1);
  });
  it('gives the 06Z boundary to the new interval', () => {
    expect(heatRiskLevelAt(KEY_WEST, at('2026-12-08T05:59:59Z'))).toBe(2);
    expect(heatRiskLevelAt(KEY_WEST, at('2026-12-08T06:00:00Z'))).toBe(1);
  });
  it('gives null past the series end and before its start', () => {
    expect(heatRiskLevelAt(KEY_WEST, at('2026-12-12T06:00:00Z'))).toBeNull();
    expect(heatRiskLevelAt(KEY_WEST, at('2026-12-04T14:59:59Z'))).toBeNull();
  });
  it.each([
    ['0', 0], ['null', null], ['1.5', 1.5], ['-1', -1], ['5', 5], ['NaN string', 'NaN']
  ])('gives null for value %s', (_l, value) => {
    const s = { values: [{ validTime: '2026-12-04T06:00:00+00:00/P2D', value }] };
    expect(heatRiskLevelAt(s, at('2026-12-04T12:00:00Z'))).toBeNull();
  });
  it('gives null for an empty or absent series', () => {
    expect(heatRiskLevelAt({ values: [] }, at('2026-12-04T12:00:00Z'))).toBeNull();
    expect(heatRiskLevelAt({}, at('2026-12-04T12:00:00Z'))).toBeNull();
    expect(heatRiskLevelAt(undefined, at('2026-12-04T12:00:00Z'))).toBeNull();
  });
});

describe('heatRiskLine', () => {
  it('pins each level whole', () => {
    expect(heatRiskLine(1)).toBe('🌡️ **NWS HeatRisk (Minor, level 1 of 4):** Primarily affects those who are extremely sensitive to heat and without cooling/hydration.');
    expect(heatRiskLine(2)).toBe('🌡️ **NWS HeatRisk (Moderate, level 2 of 4):** Affects those who are sensitive to heat, especially those without cooling/hydration, and some health systems and industries.');
    expect(heatRiskLine(3)).toBe('🌡️ **NWS HeatRisk (Major, level 3 of 4):** Affects anyone without cooling/hydration as well as health systems and industries.');
    expect(heatRiskLine(4)).toBe('🌡️ **NWS HeatRisk (Extreme, level 4 of 4):** Rare and/or long-duration extreme heat with no overnight relief affecting anyone without cooling/hydration as well as health systems, industries, and infrastructure.');
  });
  it('has no level 0 entry', () => {
    expect(Object.keys(NWS_HEATRISK_LEVELS)).toEqual(['1', '2', '3', '4']);
  });
});
