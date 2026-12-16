/**
 * Live smoke test for NEA Singapore's regional PSI and PM2.5 files on data.gov.sg (GOTCHAS G9, G47, G72).
 * Never in `npm test`; run with `npm run test:live` (read it with `--reporter=verbose --silent=false`, G175).
 *
 * Two requests go through `NeaSingaporeService` and the pure selector, so it asserts what production
 * parses and shows: each stamp is at most 2 hours old by the clock, and all five regions have a value.
 *
 * The keyless limit is 6 calls per 10 seconds from one address, shared with `nea-singapore.test.ts`,
 * which makes four and can run just before or after. So this file waits 15 s on both sides and never
 * retries (G234, G248). It skips (reported skipped, with the reason as its note) only on the service's
 * own fixed transport messages, the 429 included. An unusable body and a 404 are rethrown.
 * The order is: rethrow what is not a transport failure; check every file that arrived, each under its
 * own name; skip if any file failed in transport; then assert that both arrived.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { skipUnverified } from '../helpers/liveSkip.js';
import { NeaSingaporeService } from '../../src/services/neaSingapore.js';
import { selectNeaRegionReading } from '../../src/utils/singaporeAirQuality.js';

/** Literals, not the module's constants, so a changed constant cannot move the expectation. */
const TWO_HOURS_MS = 2 * 60 * 60 * 1000;
const FUTURE_SKEW_MS = 5 * 60 * 1000;
const REGIONS = ['central', 'east', 'north', 'south', 'west'];
const SPACING_MS = 15_000;

/** The service's fixed transport messages, matched exactly (G9). */
const NEA_TRANSPORT_MESSAGES: ReadonlySet<string> = new Set([
  'NEA Singapore request timed out',
  'Unable to connect to the NEA Singapore service',
  'NEA Singapore rate limit exceeded',
]);
const NEA_SERVER_ERROR = /^NEA Singapore server error \(status 5\d\d\)$/;

function isNeaTransportFailure(err: unknown): err is Error {
  return (
    err instanceof Error && (NEA_TRANSPORT_MESSAGES.has(err.message) || NEA_SERVER_ERROR.test(err.message))
  );
}

const pause = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, SPACING_MS));

describe('Live NEA Singapore PSI and PM2.5 (data.gov.sg)', () => {
  beforeAll(pause);
  afterAll(pause);

  it('two current files, each with all five regions', { retry: 0 }, async (ctx) => {
    const service = new NeaSingaporeService();
    const settled = await Promise.allSettled([service.getPsi(), service.getPm25()]);
    const nowMs = Date.now();

    const products = ['psi', 'pm25'] as const;
    // Every failure is read before any skip, so a transport failure never hides an unusable body.
    const failed = settled.flatMap((result, index) =>
      result.status === 'rejected' ? [{ product: products[index], reason: result.reason as unknown }] : []
    );
    for (const { reason } of failed) {
      if (!isNeaTransportFailure(reason)) throw reason;
    }

    // The name comes from the index in `settled`, before the failed files are removed. Plain `expect`,
    // so a failure throws before the skip below can replace it (G9).
    const arrived = settled.flatMap((result, index) =>
      result.status === 'fulfilled' ? [{ product: products[index], feed: result.value }] : []
    );
    for (const { product, feed } of arrived) {
      const ageMs = nowMs - feed.observedAtMs;
      console.log(`NEA live ${product}: stamp ${(ageMs / 60_000).toFixed(1)} min old; ${JSON.stringify(feed.regions)}`);
      expect(ageMs, `${product}: the stamp is at most 2 hours old`).toBeLessThanOrEqual(TWO_HOURS_MS);
      expect(ageMs, `${product}: the stamp is not in the future`).toBeGreaterThanOrEqual(-FUTURE_SKEW_MS);
      expect(Object.keys(feed.regions).sort(), `${product}: five regions`).toEqual(REGIONS);
      expect(selectNeaRegionReading(feed, nowMs), `${product}: shown`).not.toBeNull();
    }

    if (failed.length > 0) {
      const named = failed.map((f) => `${f.product}: ${(f.reason as Error).message}`).join('; ');
      skipUnverified(ctx, `NEA Singapore: transport failure (${named})`);
    }

    expect(arrived.map((row) => row.product)).toEqual(['psi', 'pm25']);
    expect(arrived).toHaveLength(2);
  });
});
