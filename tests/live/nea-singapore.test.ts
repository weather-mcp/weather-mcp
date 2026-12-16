/**
 * Live smoke test for the NEA Singapore readings on data.gov.sg (GOTCHAS G9, G47, G72).
 * Never in `npm test`; run with `npm run test:live` (read it with `--reporter=verbose --silent=false`, G175).
 *
 * One set of four requests goes through `NeaSingaporeService` and the pure selector, so it asserts
 * what production parses and shows. A parsed file alone does not prove that the feed still moves:
 * each file's stamp must be under 60 minutes old by the clock. The positive control is the city
 * centre, which must have a rain, a temperature and a humidity reading within 10 km. A WBGT station
 * must be in range too, but its value can be `"NA"`, so a missing value is printed and not failed.
 *
 * The keyless limit is 6 calls per 10 seconds from one address, so the test never retries (G234).
 * It skips (reported skipped, with the reason as its note) only on the service's own fixed transport
 * messages, the 429 included. Anything else is rethrown, an unusable body and another 4xx included.
 * The order is: rethrow what is not a transport failure; check every file that arrived, each under its
 * own name; skip if any file failed in transport; then assert that all four arrived, in order.
 */
import { describe, it, expect } from 'vitest';
import { skipUnverified } from '../helpers/liveSkip.js';
import { NeaSingaporeService } from '../../src/services/neaSingapore.js';
import { selectNeaReading, type NeaFeed, type NeaProduct } from '../../src/utils/singaporeReadings.js';
import { calculateDistance } from '../../src/utils/distance.js';

/** Literals, not the module's constants, so a changed constant cannot move the expectation. */
const SIXTY_MINUTES_MS = 60 * 60 * 1000;
const FUTURE_SKEW_MS = 5 * 60 * 1000;
const RADIUS_KM = 10;
const CITY = { latitude: 1.2897, longitude: 103.8501 };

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

describe('Live NEA Singapore readings (data.gov.sg)', () => {
  it('four current files, with readings near the city centre', { retry: 0 }, async (ctx) => {
    const service = new NeaSingaporeService();
    const products: readonly NeaProduct[] = ['wbgt', 'rainfall', 'temperature', 'humidity'];
    const settled = await Promise.allSettled([
      service.getWbgt(),
      service.getRainfall(),
      service.getTemperature(),
      service.getHumidity(),
    ]);
    const nowMs = Date.now();

    // Every failure is read before any skip, so a transport failure never hides an unusable body.
    const failed = settled.flatMap((result, index) =>
      result.status === 'rejected' ? [{ product: products[index], reason: result.reason as unknown }] : []
    );
    for (const { reason } of failed) {
      if (!isNeaTransportFailure(reason)) throw reason;
    }

    // The name comes from the index in `settled`, before the failed files are removed.
    const rows = settled.flatMap((result, index) => {
      if (result.status !== 'fulfilled') return [];
      const feed: NeaFeed = result.value;
      const distances = feed.stations.map((station) =>
        calculateDistance(CITY.latitude, CITY.longitude, station.latitude, station.longitude)
      );
      return [
        {
          product: products[index],
          ageMs: nowMs - feed.observedAtMs,
          nearestStationKm: Math.min(...distances),
          reading: selectNeaReading(feed, CITY.latitude, CITY.longitude, nowMs),
        },
      ];
    });
    for (const row of rows) {
      const shown =
        row.reading === null
          ? 'no usable reading in range'
          : `${row.reading.value} ${row.reading.level ?? ''} at ${row.reading.name}, ${row.reading.distanceKm.toFixed(2)} km`;
      console.log(`NEA live ${row.product}: stamp ${(row.ageMs / 60_000).toFixed(1)} min old; city: ${shown}`);
    }

    // Plain `expect`, so a failure throws before the skip below can replace it (G9).
    for (const row of rows) {
      expect(row.ageMs, `${row.product}: the stamp is under 60 minutes old`).toBeLessThan(SIXTY_MINUTES_MS);
      expect(row.ageMs, `${row.product}: the stamp is not in the future`).toBeGreaterThanOrEqual(-FUTURE_SKEW_MS);
      expect(row.nearestStationKm, `${row.product}: a station in range`).toBeLessThanOrEqual(RADIUS_KM);
      if (row.product !== 'wbgt') {
        expect(row.reading, `${row.product}: a reading near the city centre`).not.toBeNull();
      }
    }

    if (failed.length > 0) {
      const named = failed.map((f) => `${f.product}: ${(f.reason as Error).message}`).join('; ');
      skipUnverified(ctx, `NEA Singapore: transport failure (${named})`);
    }

    expect(rows.map((row) => row.product)).toEqual(['wbgt', 'rainfall', 'temperature', 'humidity']);
  });
});
