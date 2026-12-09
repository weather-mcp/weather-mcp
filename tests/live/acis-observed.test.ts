/**
 * Live checks for the RCC ACIS observed-day calls (`findObservedStations`, `getObservedDays`).
 * Real `AcisService`, no mock. Per GOTCHAS G9 a test skips (with a note) only on
 * `isAcisTransportFailure`; every other failure rethrows, and every `expect` runs after the
 * try/catch. Read the result with `--reporter=verbose --silent=false` (G175).
 * Ranges come from the UTC clock: the last full Monday-Sunday week, the previous calendar month.
 */

import { describe, it, expect, type TestContext } from 'vitest';
import { AcisService } from '../../src/services/acis.js';
import {
  ACIS_OBSERVED_MIN_COVERAGE,
  expectedDates,
  selectObservedStation,
  usableRangeDays,
  type AcisObservedCandidate,
  type AcisObservedDay,
  type AcisObservedSelection
} from '../../src/utils/acisObserved.js';
import { isAcisTransportFailure } from '../helpers/liveServiceTransport.js';
import { skipUnverified } from '../helpers/liveSkip.js';

const DCA_LAT = 38.8951;
const DCA_LON = -77.0364;
const BOULDER_LAT = 40.015;
const BOULDER_LON = -105.27;
const DAY_MS = 86_400_000;

function iso(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function todayUtc(): string {
  return iso(Date.now());
}

/** Monday to Sunday of the last complete week, from the UTC clock. */
function lastFullWeek(): { start: string; end: string } {
  const now = new Date();
  const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const sinceMonday = (now.getUTCDay() + 6) % 7;
  const thisMonday = midnight - sinceMonday * DAY_MS;
  return { start: iso(thisMonday - 7 * DAY_MS), end: iso(thisMonday - DAY_MS) };
}

/** First to last day of the previous calendar month, from the UTC clock. */
function previousMonth(): { start: string; end: string } {
  const now = new Date();
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  return { start: iso(Date.UTC(y, m - 1, 1)), end: iso(Date.UTC(y, m, 0)) };
}

function skipOnTransport(ctx: TestContext, label: string, error: unknown): never {
  if (!isAcisTransportFailure(error)) {
    throw error;
  }
  return skipUnverified(
    ctx,
    `ACIS observed ${label}: transport failure (${error instanceof Error ? error.message : String(error)})`
  );
}

describe('ACIS observed station days — live', () => {
  it('picks a temperature station for the last full week at DCA and returns its days', async (ctx) => {
    const { start, end } = lastFullWeek();
    const acis = new AcisService();
    let candidates: AcisObservedCandidate[] | undefined;
    let picked: AcisObservedSelection | null = null;
    let days: AcisObservedDay[] | undefined;
    const usable = usableRangeDays(start, end, todayUtc());
    try {
      candidates = await acis.findObservedStations(DCA_LAT, DCA_LON, start, end);
      picked = selectObservedStation(candidates, DCA_LAT, DCA_LON, usable);
      if (picked !== null) {
        days = await acis.getObservedDays(picked.candidate.sid, start, end);
      }
    } catch (error) {
      skipOnTransport(ctx, 'DCA week', error);
    }

    // An empty upstream is a failure here: Washington has stations (G9).
    expect(candidates).toBeDefined();
    expect(candidates?.length ?? 0).toBeGreaterThan(0);
    expect(usable).toBe(7);
    expect(picked).not.toBeNull();
    expect(days).toBeDefined();
    if (picked === null || days === undefined) {
      return;
    }
    expect(picked.precipOnly).toBe(false);
    expect(picked.distanceKm).toBeLessThanOrEqual(25);
    expect(picked.candidate.tempCount).toBeGreaterThanOrEqual(
      Math.ceil(ACIS_OBSERVED_MIN_COVERAGE * usable)
    );
    expect(days.map(d => d.date)).toEqual(expectedDates(start, end));
    const reported = days.filter(d => d.maxt.kind === 'value').length;
    expect(reported).toBeGreaterThan(0);
    console.log(
      `DCA week ${start}..${end}: ${candidates?.length} candidate(s); selected ` +
        `${picked.candidate.name} (${picked.candidate.sid}), ${picked.distanceKm.toFixed(1)} km, ` +
        `${days.length} day(s), ${reported} with a maximum temperature`
    );
  });

  it('picks a temperature station for the previous month at Boulder, with a precip-only candidate listed', async (ctx) => {
    const { start, end } = previousMonth();
    const acis = new AcisService();
    let candidates: AcisObservedCandidate[] | undefined;
    let picked: AcisObservedSelection | null = null;
    let days: AcisObservedDay[] | undefined;
    const usable = usableRangeDays(start, end, todayUtc());
    const needed = Math.ceil(ACIS_OBSERVED_MIN_COVERAGE * usable);
    try {
      candidates = await acis.findObservedStations(BOULDER_LAT, BOULDER_LON, start, end);
      picked = selectObservedStation(candidates, BOULDER_LAT, BOULDER_LON, usable);
      if (picked !== null) {
        days = await acis.getObservedDays(picked.candidate.sid, start, end);
      }
    } catch (error) {
      skipOnTransport(ctx, 'Boulder month', error);
    }

    expect(candidates).toBeDefined();
    expect(candidates?.length ?? 0).toBeGreaterThan(0);
    expect(picked).not.toBeNull();
    expect(days).toBeDefined();
    if (candidates === undefined || picked === null || days === undefined) {
      return;
    }
    expect(picked.precipOnly).toBe(false);
    expect(picked.candidate.tempCount).toBeGreaterThanOrEqual(needed);
    expect(days.map(d => d.date)).toEqual(expectedDates(start, end));
    const precipOnly = candidates.filter(c => c.tempCount < needed && c.precipCount >= needed);
    expect(precipOnly.length).toBeGreaterThan(0);
    console.log(
      `Boulder month ${start}..${end}: ${candidates.length} candidate(s); selected ` +
        `${picked.candidate.name} (${picked.candidate.sid}), ${picked.distanceKm.toFixed(1)} km, ` +
        `${days.length} day(s); ${precipOnly.length} precip-only, first: ` +
        precipOnly.slice(0, 3).map(c => `${c.name} (${c.sid})`).join(', ')
    );
  });
});
