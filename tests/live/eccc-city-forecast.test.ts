/**
 * Live smoke test for Environment Canada's city forecast, `citypageweather-realtime` on MSC GeoMet
 * (GOTCHAS G9, G47, G72). Never in `npm test`; run with `npm run test:live` (read it with
 * `--reporter=verbose --silent=false`, G175).
 *
 * Three places go through `EcccCityForecastService` and the pure selector, one after the other, so
 * the test asserts what production parses and shows. A parsed answer alone proves little: GeoMet
 * answers 200 with zero rows for a parameter it does not know, and a place it stopped updating keeps
 * its last forecast. So at least one of the three must show a forecast in range and fresh by the
 * clock. One quiet place is not a failure, and no place name, region or count is asserted.
 *
 * It skips (reported skipped, with the reason as its note) only on the service's own fixed transport
 * messages. Anything else is rethrown, an unusable body and a 400 included. Every `expect` sits after
 * that check.
 */
import { describe, it, expect } from 'vitest';
import { skipUnverified } from '../helpers/liveSkip.js';
import { EcccCityForecastService } from '../../src/services/ecccCityForecast.js';
import {
  selectCityForecast,
  type CityForecastPlace,
  type CityForecastSelection,
} from '../../src/utils/cityForecast.js';

/** Literals, not the module's constants, so a changed constant cannot move the expectation. */
const RADIUS_KM = 10;
const MAX_AGE_MS = 18 * 60 * 60 * 1000;
const FUTURE_SKEW_MS = 60 * 60 * 1000;
const DAYS = 7;
const PLACES = [
  { name: 'Ottawa', latitude: 45.4215, longitude: -75.6972 },
  { name: 'Toronto', latitude: 43.6532, longitude: -79.3832 },
  { name: 'Iqaluit', latitude: 63.7467, longitude: -68.517 },
] as const;

/** The service's fixed transport messages, matched exactly (G9). */
const CITY_FORECAST_TRANSPORT_MESSAGES: ReadonlySet<string> = new Set([
  'ECCC city forecast request timed out',
  'Unable to connect to the ECCC city forecast API',
  'ECCC city forecast rate limit exceeded',
]);
const CITY_FORECAST_SERVER_ERROR = /^ECCC city forecast server error \(status 5\d\d\)$/;

function isCityForecastTransportFailure(err: unknown): err is Error {
  return (
    err instanceof Error &&
    (CITY_FORECAST_TRANSPORT_MESSAGES.has(err.message) || CITY_FORECAST_SERVER_ERROR.test(err.message))
  );
}

interface Answer {
  place: string;
  places: CityForecastPlace[];
  selected: CityForecastSelection | null;
  ageMs: number | null;
}

describe('Live Environment Canada city forecast (MSC GeoMet)', () => {
  it('three places parse, and at least one shows a fresh forecast in range', async (ctx) => {
    const service = new EcccCityForecastService();
    const answers: Answer[] = [];
    const failures: unknown[] = [];
    for (const place of PLACES) {
      try {
        const places = await service.getForecastsNear(place.latitude, place.longitude);
        const nowMs = Date.now();
        const selected = selectCityForecast(places, place.latitude, place.longitude, nowMs, DAYS);
        answers.push({
          place: place.name,
          places,
          selected,
          ageMs: selected === null ? null : nowMs - selected.issuedAtMs,
        });
      } catch (err) {
        failures.push(err);
      }
    }

    for (const { place, places, selected } of answers) {
      const shown =
        selected === null
          ? 'no fresh forecast in range'
          : `${selected.name} (${selected.region}), ${selected.distanceKm.toFixed(2)} km, issued ${selected.issuedAt}, ` +
            `${selected.periods.length} periods from ${selected.periods[0]?.name}`;
      console.log(`City forecast live ${place}: ${places.length} places; ${shown}`);
    }

    // Every failure is read before any skip, so a transport failure never hides an unusable body.
    for (const failure of failures) {
      if (!isCityForecastTransportFailure(failure)) throw failure;
    }
    if (failures.length > 0) {
      skipUnverified(ctx, `ECCC city forecast: transport failure (${(failures[0] as Error).message})`);
    }

    expect(answers.map((answer) => answer.place)).toEqual(['Ottawa', 'Toronto', 'Iqaluit']);
    const shown = answers.filter((answer) => answer.selected !== null);
    expect(shown.length, 'at least one place shows a forecast').toBeGreaterThan(0);
    for (const { place, selected, ageMs } of shown) {
      expect(selected?.distanceKm, `${place}: in range`).toBeLessThanOrEqual(RADIUS_KM);
      expect(ageMs, `${place}: fresh by the clock`).toBeLessThanOrEqual(MAX_AGE_MS);
      expect(ageMs, `${place}: not in the future`).toBeGreaterThanOrEqual(-FUTURE_SKEW_MS);
      expect(selected?.region, `${place}: a region`).toBeTruthy();
      expect(selected?.periods.length, `${place}: periods`).toBeGreaterThan(0);
      for (const period of selected?.periods ?? []) {
        expect(period.name, `${place}: a period name`).toBeTruthy();
        expect(period.text, `${place}: ${period.name} text`).toBeTruthy();
      }
    }
  });
});
