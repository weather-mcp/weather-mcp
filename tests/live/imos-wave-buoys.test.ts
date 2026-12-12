/**
 * Live smoke test for the Australian wave buoys (IMOS / AODN) (GOTCHAS G9, G47, G72).
 * Never in `npm test`; run with `npm run test:live` (read it with `--reporter=verbose --silent=false`, G175).
 *
 * The one national request goes through `ImosService` and the pure selector, so it asserts what
 * production parses and shows. A parsed list alone does not prove that the feed still moves: at
 * least 10 sites must have a newest row under 6 hours old by the clock (21 did on 2026-12-12). The
 * positive control is a Queensland or NSW buoy that selects itself at its own position.
 *
 * Skips (reported skipped, with the reason as its note) only on the service's own fixed transport
 * messages. Anything else is rethrown, an unusable body and a 4xx included. Every `expect` sits after
 * the `try/catch`.
 */
import { describe, it, expect } from 'vitest';
import { skipUnverified } from '../helpers/liveSkip.js';
import { ImosService } from '../../src/services/imos.js';
import { selectNearestImosBuoy, type ImosWaveRow } from '../../src/utils/imosBuoys.js';

/** Literals, not the module's constants, so a changed constant cannot move the expectation. */
const SIX_HOURS_MS = 6 * 60 * 60 * 1000;
const FUTURE_SKEW_MS = 5 * 60 * 1000;
const MIN_FRESH_SITES = 10;

/** The service's fixed transport messages, matched exactly (G9). */
const IMOS_TRANSPORT_MESSAGES: ReadonlySet<string> = new Set([
  'IMOS wave buoy request timed out',
  'Unable to connect to the IMOS wave buoy service',
  'IMOS wave buoy rate limit exceeded',
]);
const IMOS_SERVER_ERROR = /^IMOS wave buoy server error \(status 5\d\d\)$/;

function isImosTransportFailure(err: unknown): boolean {
  return (
    err instanceof Error &&
    (IMOS_TRANSPORT_MESSAGES.has(err.message) || IMOS_SERVER_ERROR.test(err.message))
  );
}

/** The newest row of each site, grouped here and not by the module under test. */
function newestPerSite(rows: readonly ImosWaveRow[]): ImosWaveRow[] {
  const newest = new Map<string, ImosWaveRow>();
  for (const row of rows) {
    const key = `${row.institution} | ${row.site}`;
    const held = newest.get(key);
    if (held === undefined || row.timeMs > held.timeMs) newest.set(key, row);
  }
  return [...newest.values()];
}

describe('Live Australian wave buoys (IMOS/AODN)', () => {
  it('lists current buoys with no Bureau row, and an east-coast buoy selects itself', async (ctx) => {
    const nowMs = Date.now();
    let rows: ImosWaveRow[];
    try {
      rows = await new ImosService().getRecentWaves(nowMs);
    } catch (err) {
      if (!isImosTransportFailure(err)) throw err;
      skipUnverified(ctx, `IMOS wave buoys: transport failure (${(err as Error).message})`);
    }

    const sites = newestPerSite(rows);
    const fresh = sites.filter((row) => {
      const ageMs = nowMs - row.timeMs;
      return ageMs >= -FUTURE_SKEW_MS && ageMs < SIX_HOURS_MS;
    });
    const eastCoast = fresh.filter(
      (row) => row.heightM !== undefined && /queensland|\bNSW\b|new south wales/i.test(row.institution)
    );
    const selectedThemselves = eastCoast.filter((row) => {
      const near = selectNearestImosBuoy(rows, row.lat, row.lon, nowMs);
      return near?.row.site === row.site && near.distanceKm < 0.01;
    });
    const newestAgeHours = (nowMs - Math.max(...sites.map((row) => row.timeMs))) / 3_600_000;
    console.log(
      `IMOS live: ${rows.length} rows, ${sites.length} sites, ${fresh.length} under 6 h old, newest ` +
        `${newestAgeHours.toFixed(1)} h old; Queensland/NSW with a height: ${eastCoast.length}, ` +
        `selecting themselves: ${selectedThemselves.map((row) => row.site).join(', ')}`
    );

    expect(rows.length).toBeGreaterThan(0);
    expect(fresh.length).toBeGreaterThanOrEqual(MIN_FRESH_SITES);
    expect(rows.filter((row) => /bureau of meteorology/i.test(row.institution))).toEqual([]);
    expect(selectedThemselves.length).toBeGreaterThan(0);
  });
});
