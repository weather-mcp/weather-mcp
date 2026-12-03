/**
 * The G-AIRMET cycle clock for the live aviation smoke (G72): a frozen feed still answers 200 with
 * well-shaped rows, so only the clock shows it. A row's cycle is `validTime - forecastHour` hours.
 * Pure; imports the row type and the runtime's own `validTime` reader, so the smoke fails on the field the code trusts.
 */
import type { GAirmetAdvisory } from '../../src/types/aviationWeather.js';
import { readValidTime } from '../../src/utils/aviationHazards.js';

/** Oldest acceptable newest-cycle age: 9 hours (cycles are 6-hourly, plus publication lag). */
export const GAIRMET_CYCLE_MAX_AGE_MS = 9 * 3_600_000;
/** Furthest acceptable newest-cycle lead over now: 1 hour. */
export const GAIRMET_CYCLE_MAX_LEAD_MS = 1 * 3_600_000;

export type GAirmetCycleResult = { ok: true; cycleMs: number } | { ok: false; reason: string };

/**
 * The newest cycle named by the rows of one forecast hour. A row with no parseable `validTime` or no
 * finite numeric `forecastHour` returns `ok: false` naming which: the runtime cannot read its cycle
 * either. An empty array returns `ok: false` with reason `no rows`.
 */
export function newestGAirmetCycleMs(rows: readonly GAirmetAdvisory[]): GAirmetCycleResult {
  if (rows.length === 0) return { ok: false, reason: 'no rows' };
  let newest = -Infinity;
  for (const row of rows) {
    const validMs = readValidTime(row.validTime);
    if (validMs === undefined) {
      return { ok: false, reason: 'a row has no parseable validTime' };
    }
    const hour = row.forecastHour;
    if (typeof hour !== 'number' || !Number.isFinite(hour)) {
      return { ok: false, reason: 'a row has no numeric forecastHour' };
    }
    const cycleMs = validMs - hour * 3_600_000;
    if (cycleMs > newest) newest = cycleMs;
  }
  return { ok: true, cycleMs: newest };
}

/** True when the cycle is no older than the age limit and no further ahead than the lead limit. */
export function gairmetCycleIsCurrent(cycleMs: number, nowMs: number): boolean {
  return nowMs - cycleMs <= GAIRMET_CYCLE_MAX_AGE_MS && cycleMs - nowMs <= GAIRMET_CYCLE_MAX_LEAD_MS;
}
