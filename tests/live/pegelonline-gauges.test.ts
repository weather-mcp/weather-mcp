/**
 * Live smoke test for the PEGELONLINE river gauges (GOTCHAS G9, G47, G72).
 * Never in `npm test`; run with `npm run test:live` (read it with `--reporter=verbose --silent=false`, G175).
 *
 * Both requests go through `PegelonlineService` and the pure selector, so they assert what production
 * parses and shows. Cologne is the positive control: a parsed list alone does not prove that the feed
 * still moves, so the KÖLN level must also be recent by the clock. Munich is the honest empty answer.
 *
 * Skips (reported skipped, with the reason as its note) only on the service's own fixed transport
 * messages. Anything else is rethrown, an unusable body and a 4xx included. Every `expect` sits after
 * its `try/catch`.
 */
import { describe, it, expect } from 'vitest';
import { skipUnverified } from '../helpers/liveSkip.js';
import { PegelonlineService } from '../../src/services/pegelonline.js';
import { selectPegelGauges, type PegelStation } from '../../src/utils/pegelGauges.js';

const COLOGNE = { latitude: 50.94, longitude: 6.96 };
const MUNICH = { latitude: 48.14, longitude: 11.58 };
/** Literals, not the module's constants, so a changed constant cannot move the expectation. */
const THREE_HOURS_IN_MINUTES = 180;
const WATERWAYS_SHOWN = 3;

/** The service's fixed transport messages, matched exactly (G9). */
const PEGEL_TRANSPORT_MESSAGES: ReadonlySet<string> = new Set([
  'PEGELONLINE request timed out',
  'Unable to connect to the PEGELONLINE service',
  'PEGELONLINE rate limit exceeded',
]);
const PEGEL_SERVER_ERROR = /^PEGELONLINE server error \(status 5\d\d\)$/;

function isPegelTransportFailure(err: unknown): boolean {
  return (
    err instanceof Error &&
    (PEGEL_TRANSPORT_MESSAGES.has(err.message) || PEGEL_SERVER_ERROR.test(err.message))
  );
}

describe('Live PEGELONLINE river gauges', () => {
  it('Cologne shows the KÖLN gauge on the Rhine with a level under 3 hours old', async (ctx) => {
    const service = new PegelonlineService();
    let stations: PegelStation[];
    try {
      stations = await service.getStationsNear(COLOGNE.latitude, COLOGNE.longitude);
    } catch (err) {
      if (!isPegelTransportFailure(err)) throw err;
      skipUnverified(ctx, `PEGELONLINE Cologne: transport failure (${(err as Error).message})`);
    }
    const gauges = selectPegelGauges(
      stations,
      COLOGNE.latitude,
      COLOGNE.longitude,
      WATERWAYS_SHOWN,
      Date.now()
    );
    const rhine = gauges.find((gauge) => gauge.waterLong === 'RHEIN');
    console.log(`PEGELONLINE live: Cologne ${stations.length} stations, Rhine gauge`, JSON.stringify(rhine));
    expect(stations.length).toBeGreaterThan(0);
    expect(rhine?.name).toBe('KÖLN');
    expect(rhine?.distanceKm).toBeLessThan(2);
    const level = rhine?.level;
    // A notice or an old reading fails here: the feed must still move (G72).
    expect(level?.state).toBe('value');
    if (level?.state === 'value') {
      expect(level.unit).toBe('cm');
      expect(Number.isFinite(level.value)).toBe(true);
      expect(level.ageMinutes).toBeLessThan(THREE_HOURS_IN_MINUTES);
      expect(level.stale).toBe(false);
    }
  });

  it('Munich answers an honest empty list', async (ctx) => {
    const service = new PegelonlineService();
    let stations: PegelStation[];
    try {
      stations = await service.getStationsNear(MUNICH.latitude, MUNICH.longitude);
    } catch (err) {
      if (!isPegelTransportFailure(err)) throw err;
      skipUnverified(ctx, `PEGELONLINE Munich: transport failure (${(err as Error).message})`);
    }
    console.log(`PEGELONLINE live: Munich ${stations.length} stations`);
    expect(stations).toEqual([]);
  });
});
