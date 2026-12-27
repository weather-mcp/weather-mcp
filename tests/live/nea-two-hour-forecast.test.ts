/**
 * Live smoke test for NEA's two-hour forecast on the v1 address of data.gov.sg (GOTCHAS G9, G47, G72).
 * Never in `npm test`; run it alone with
 * `npx vitest run --project live tests/live/nea-two-hour-forecast.test.ts --reporter=verbose --silent=false` (G175).
 *
 * One request through `NeaTwoHourForecastService`, never repeated (G234). It proves the shape: at least 40 areas, a
 * word for the area nearest to Bedok, and a period of two hours. It does not assert that the period runs: two
 * issues of 2026-12-26 came 74 and 104 minutes late. The age and the state of the period are printed, with every
 * distinct word, because the full list of NEA's words is not known.
 *
 * It skips only on the service's own fixed transport messages, the 429 included. Anything else is rethrown.
 */
import { describe, it, expect } from 'vitest';
import { skipUnverified } from '../helpers/liveSkip.js';
import { NeaTwoHourForecastService } from '../../src/services/neaTwoHourForecast.js';
import { selectNeaTwoHourForecast, type NeaTwoHourForecast } from '../../src/utils/singaporeForecast.js';

const BEDOK = { latitude: 1.325, longitude: 103.9289 };
const TWO_HOURS_MS = 2 * 60 * 60 * 1000;

/** The service's fixed transport messages, matched exactly (G9). */
const TRANSPORT_MESSAGES: ReadonlySet<string> = new Set([
  'NEA two-hour forecast request timed out',
  'Unable to connect to the NEA two-hour forecast service',
  'NEA two-hour forecast rate limit exceeded',
]);
const SERVER_ERROR = /^NEA two-hour forecast server error \(status 5\d\d\)$/;

describe('Live NEA two-hour forecast (api.data.gov.sg)', () => {
  it('names over 40 areas, a word near Bedok and a period of two hours', { retry: 0 }, async (ctx) => {
    let file: NeaTwoHourForecast;
    try {
      file = await new NeaTwoHourForecastService().getForecast();
    } catch (err) {
      if (!(err instanceof Error) || !(TRANSPORT_MESSAGES.has(err.message) || SERVER_ERROR.test(err.message))) throw err;
      return skipUnverified(ctx, `NEA two-hour forecast: transport failure (${err.message})`);
    }

    const nowMs = Date.now();
    const words = [...new Set(file.areas.map((area) => area.word ?? '(none)'))].sort();
    const shown = selectNeaTwoHourForecast(file, BEDOK.latitude, BEDOK.longitude, nowMs);
    console.log(
      `NEA two-hour live: issued ${((nowMs - file.issuedAtMs) / 60_000).toFixed(1)} min ago; ` +
        `period ${new Date(file.startMs).toISOString()} to ${new Date(file.endMs).toISOString()}; ` +
        `Bedok: ${shown === null ? 'no period to show now' : shown.word}; words: ${words.join(', ')}`
    );

    expect(file.areas.length).toBeGreaterThanOrEqual(40);
    expect(file.endMs - file.startMs).toBe(TWO_HOURS_MS);
    // At the start of its own period, so a late issue does not fail the test.
    const atStart = selectNeaTwoHourForecast(file, BEDOK.latitude, BEDOK.longitude, Math.max(file.startMs, file.issuedAtMs));
    expect(atStart?.area).toBe('Bedok');
    expect(atStart?.word).toBeTruthy();
  });
});
