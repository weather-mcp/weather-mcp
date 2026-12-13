/**
 * Live smoke test for the ECCC hourly station readings, SWOB on MSC GeoMet (GOTCHAS G9, G47, G72).
 * Never in `npm test`; run with `npm run test:live` (read it with `--reporter=verbose --silent=false`, G175).
 *
 * Three places go through `EcccSwobService` and the pure selector, one after the other, so the test
 * asserts what production parses and shows. A parsed answer alone proves little: GeoMet answers 200
 * with zero rows when a filter name or value stops matching, and a stopped feed also looks empty.
 * So at least one of the three must show a reading in range and recent by the clock. One quiet
 * station is not a failure, and no station name or count is asserted.
 *
 * It skips (reported skipped, with the reason as its note) only on the service's own fixed transport
 * messages. Anything else is rethrown, an unusable body and a 400 (a renamed field) included. Every
 * `expect` sits after that check.
 */
import { describe, it, expect } from 'vitest';
import { skipUnverified } from '../helpers/liveSkip.js';
import { EcccSwobService } from '../../src/services/ecccSwob.js';
import { selectSwobReading, type SwobReading, type SwobRow } from '../../src/utils/swobReadings.js';

/** Literals, not the module's constants, so a changed constant cannot move the expectation. */
const RADIUS_KM = 25;
const MAX_AGE_MS = 90 * 60 * 1000;
const FUTURE_SKEW_MS = 5 * 60 * 1000;
const PLACES = [
  { name: 'Saguenay', latitude: 48.43, longitude: -71.07 },
  { name: 'Toronto', latitude: 43.65, longitude: -79.38 },
  { name: 'Banff', latitude: 51.18, longitude: -115.57 },
] as const;

/** The service's fixed transport messages, matched exactly (G9). */
const SWOB_TRANSPORT_MESSAGES: ReadonlySet<string> = new Set([
  'ECCC station readings request timed out',
  'Unable to connect to the ECCC station readings API',
  'ECCC station readings rate limit exceeded',
]);
const SWOB_SERVER_ERROR = /^ECCC station readings server error \(status 5\d\d\)$/;

function isSwobTransportFailure(err: unknown): err is Error {
  return (
    err instanceof Error && (SWOB_TRANSPORT_MESSAGES.has(err.message) || SWOB_SERVER_ERROR.test(err.message))
  );
}

interface Answer {
  place: string;
  rows: SwobRow[];
  reading: SwobReading | null;
  ageMs: number | null;
}

describe('Live ECCC station readings (SWOB, MSC GeoMet)', () => {
  it('three places parse, and at least one shows a current reading in range', async (ctx) => {
    const service = new EcccSwobService();
    const answers: Answer[] = [];
    const failures: unknown[] = [];
    for (const place of PLACES) {
      try {
        const rows = await service.getReadingsNear(place.latitude, place.longitude);
        const nowMs = Date.now();
        const reading = selectSwobReading(rows, place.latitude, place.longitude, nowMs);
        answers.push({
          place: place.name,
          rows,
          reading,
          ageMs: reading === null ? null : nowMs - reading.observedAtMs,
        });
      } catch (err) {
        failures.push(err);
      }
    }

    for (const { place, rows, reading } of answers) {
      const shown =
        reading === null
          ? 'no usable reading in range'
          : `${reading.name}, ${reading.distanceKm.toFixed(2)} km, ${reading.ageMinutes} min old, ${reading.temperatureC} °C`;
      console.log(`SWOB live ${place}: ${rows.length} rows; ${shown}`);
    }

    // Every failure is read before any skip, so a transport failure never hides an unusable body.
    for (const failure of failures) {
      if (!isSwobTransportFailure(failure)) throw failure;
    }
    if (failures.length > 0) {
      skipUnverified(ctx, `ECCC station readings: transport failure (${(failures[0] as Error).message})`);
    }

    expect(answers.map((answer) => answer.place)).toEqual(['Saguenay', 'Toronto', 'Banff']);
    const shown = answers.filter((answer) => answer.reading !== null);
    expect(shown.length, 'at least one place shows a reading').toBeGreaterThan(0);
    for (const { place, reading, ageMs } of shown) {
      expect(reading?.distanceKm, `${place}: in range`).toBeLessThanOrEqual(RADIUS_KM);
      expect(ageMs, `${place}: recent by the clock`).toBeLessThanOrEqual(MAX_AGE_MS);
      expect(ageMs, `${place}: not in the future`).toBeGreaterThanOrEqual(-FUTURE_SKEW_MS);
      expect(Number.isFinite(reading?.temperatureC), `${place}: a temperature`).toBe(true);
    }
  });
});
