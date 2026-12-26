/**
 * Live NWS smoke forecast (never in `npm test`). Read with `--reporter=verbose --silent=false` (G175).
 *
 * One place in each of the three sectors, through the service, so the test asserts what production parses: 52 hours
 * one hour apart, one run under 30 hours old, every value plausible. It says nothing about the amount: a day without
 * smoke is a good answer (G33). A run that has stopped still answers 200, so only the clock shows it (G72).
 *
 * It skips only on the service's own fixed transport messages (G9). The map server sometimes answers HTTP 200 with
 * an error body, and a wrong query gets the same body. So an unusable answer is asked again, three asks for a place
 * at most, and then it is red; and once a place gave one, a transport failure is red too, not a skip. No retry of
 * the test itself, which would start the count again (G234).
 *
 * What it cannot see: a change of the model behind the same service. The section names NOAA's RAP model.
 */
import { describe, it, expect } from 'vitest';
import { isSmokeTransportFailure } from '../helpers/liveServiceTransport.js';
import { skipUnverified } from '../helpers/liveSkip.js';
import { SmokeForecastService } from '../../src/services/smokeForecast.js';
import { smokeSector, type SmokeForecast } from '../../src/utils/smokeForecast.js';

/** Literals, not the module's constants, so a changed constant cannot move the expectation. */
const HOUR_MS = 3_600_000;
const UNUSABLE = 'NWS smoke forecast returned an unusable response';
const MAX_ASKS = 3;
const WAIT_MS = 3_000;
const PLACES = [
  { name: 'Denver', latitude: 39.7392, longitude: -104.9903, sector: 'conus' },
  { name: 'Anchorage', latitude: 61.2181, longitude: -149.9003, sector: 'alaska' },
  { name: 'Honolulu', latitude: 21.3069, longitude: -157.8583, sector: 'hawaii' }
] as const;

describe('Live NWS smoke forecast', () => {
  for (const { name, latitude, longitude, sector } of PLACES) {
    it(`${name}: a whole recent run`, { retry: 0 }, async (ctx) => {
      expect(smokeSector(latitude, longitude)).toBe(sector);
      const service = new SmokeForecastService();
      let run: SmokeForecast | undefined;
      let unusable = 0;
      while (run === undefined) {
        try {
          run = await service.getForecast(latitude, longitude, sector);
        } catch (err) {
          if (err instanceof Error && err.message === UNUSABLE) {
            unusable += 1;
            if (unusable === MAX_ASKS) throw err;
            await new Promise((resolve) => setTimeout(resolve, WAIT_MS));
          } else if (unusable === 0 && isSmokeTransportFailure(err)) {
            skipUnverified(ctx, `NWS smoke forecast, ${name}: transport failure (${(err as Error).message})`);
          } else {
            throw err;
          }
        }
      }

      const ageHours = (Date.now() - run.issuedAtMs) / HOUR_MS;
      const values = run.hours.map((hour) => hour.ugPerM3);
      console.log(
        `POSITIVE CONTROL smoke ${name}: ${run.hours.length} hours, run ${new Date(run.issuedAtMs).toISOString()} ` +
          `(${ageHours.toFixed(1)} h old), highest ${Math.max(...values.map((v) => v ?? -1)).toFixed(3)} μg/m³, ` +
          `${unusable} unusable answers before`
      );
      expect(run.hours).toHaveLength(52);
      run.hours.forEach((hour, i) => expect(hour.validAtMs).toBe(run.hours[0]!.validAtMs + i * HOUR_MS));
      expect(ageHours).toBeLessThan(30);
      expect(ageHours).toBeGreaterThan(-1);
      for (const value of values) {
        expect(value).not.toBeNull();
        expect(value).toBeGreaterThanOrEqual(0);
        expect(value).toBeLessThanOrEqual(100_000);
      }
    });
  }
});
