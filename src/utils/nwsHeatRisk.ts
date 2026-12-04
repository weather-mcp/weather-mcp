/**
 * NWS HeatRisk from the gridpoint `heatRisk` series (0-4, no `uom`, CONUS only).
 *
 * Level names and wording are NWS's own, copied from the category table on
 * https://www.wpc.ncep.noaa.gov/heatrisk/ (read 2026-12-04). Level 0, "Little
 * to no risk from expected heat", has no entry and no line: the line is
 * positive-assertion-only, so its absence is never an all-clear.
 *
 * Pure: reads no clock; callers pass the instant.
 */
import { valueAt } from './gridpointSeries.js';

export const NWS_HEATRISK_LEVELS: Readonly<Record<1 | 2 | 3 | 4, { name: string; meaning: string }>> = {
  1: { name: 'Minor', meaning: 'Primarily affects those who are extremely sensitive to heat and without cooling/hydration.' },
  2: { name: 'Moderate', meaning: 'Affects those who are sensitive to heat, especially those without cooling/hydration, and some health systems and industries.' },
  3: { name: 'Major', meaning: 'Affects anyone without cooling/hydration as well as health systems and industries.' },
  4: { name: 'Extreme', meaning: 'Rare and/or long-duration extreme heat with no overnight relief affecting anyone without cooling/hydration as well as health systems, industries, and infrastructure.' }
};

/**
 * The HeatRisk level (1-4) holding at instantMs, or null for 0, a missing or
 * non-finite value, a non-integer, or anything outside 0-4.
 */
export function heatRiskLevelAt(
  series: { values?: ReadonlyArray<{ validTime?: unknown; value?: unknown }> } | undefined,
  instantMs: number
): 1 | 2 | 3 | 4 | null {
  const v = valueAt(series, instantMs);
  if (v === 1 || v === 2 || v === 3 || v === 4) {
    return v;
  }
  return null;
}

export function heatRiskLine(level: 1 | 2 | 3 | 4): string {
  const { name, meaning } = NWS_HEATRISK_LEVELS[level];
  return `🌡️ **NWS HeatRisk (${name}, level ${level} of 4):** ${meaning}`;
}
