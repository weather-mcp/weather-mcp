/**
 * Live smoke test for the MET Malaysia district forecasts on data.gov.my (GOTCHAS G9, G47, G72).
 * Never in `npm test`; run with `npm run test:live` (read it with `--reporter=verbose --silent=false`, G175).
 *
 * One request goes through `MetMalaysiaService`, so it asserts what production parses. It checks
 * two things that a parsed list alone does not prove:
 * - the committed district ids are still the ids of the feed, in both directions. A new district
 *   or a withdrawn one fails here, and the failure names it;
 * - the feed still moves: today's date in Malaysia must be present for at least 150 districts.
 *
 * Wording that the translator does not know is printed and never failed: the server shows it in
 * Malay, which is correct output.
 *
 * The keyless limit is four requests a minute from one address, so the test never retries (G234).
 * It skips (reported skipped, with the reason as its note) only on the service's own fixed transport
 * messages, the 429 included. Anything else is rethrown, an unusable body and another 4xx included.
 * Every `expect` sits after that check.
 */
import { describe, it, expect } from 'vitest';
import { skipUnverified } from '../helpers/liveSkip.js';
import { MetMalaysiaService } from '../../src/services/metMalaysia.js';
import { selectMalaysiaDays, translateMalayForecast, type MalaysiaForecastRow } from '../../src/utils/malaysiaForecast.js';
import {
  MALAYSIA_DISTRICTS,
  MALAYSIA_RETIRED_IDS,
  MALAYSIA_SEPARATE_DISTRICTS,
} from '../../src/data/malaysiaDistricts.js';

/** Literals, not the module's constants, so a changed constant cannot move the expectation. */
const MIN_DISTRICTS_TODAY = 150;
const MALAYSIA_UTC_OFFSET_MS = 8 * 60 * 60 * 1000;

/** The first words of every English phrase the translator can build. Anything else was left in Malay. */
const ENGLISH = /^(No rain|Rain|Thunderstorms|Hazy|Windy|Cloudy|Isolated|Scattered|Widespread)\b/;

/** The service's fixed transport messages, matched exactly (G9). */
const MALAYSIA_TRANSPORT_MESSAGES: ReadonlySet<string> = new Set([
  'MET Malaysia request timed out',
  'Unable to connect to MET Malaysia',
  'MET Malaysia rate limit exceeded',
]);
const MALAYSIA_SERVER_ERROR = /^MET Malaysia server error \(status 5\d\d\)$/;

function isMalaysiaTransportFailure(err: unknown): err is Error {
  return (
    err instanceof Error &&
    (MALAYSIA_TRANSPORT_MESSAGES.has(err.message) || MALAYSIA_SERVER_ERROR.test(err.message))
  );
}

describe('Live MET Malaysia district forecasts (data.gov.my)', () => {
  it('has the committed district ids and a forecast for today', { retry: 0 }, async (ctx) => {
    let rows: MalaysiaForecastRow[];
    try {
      rows = await new MetMalaysiaService().getDistrictForecasts();
    } catch (err) {
      if (!isMalaysiaTransportFailure(err)) throw err;
      return skipUnverified(ctx, `MET Malaysia: transport failure (${err.message})`);
    }

    const today = new Date(Date.now() + MALAYSIA_UTC_OFFSET_MS).toISOString().slice(0, 10);
    const feedIds = new Set(rows.map((row) => row.districtId));
    // Through the selector, so a blank or repeated day does not count as a forecast.
    const idsToday = new Set([...feedIds].filter((id) => selectMalaysiaDays(rows, id, 1, Date.now()).length > 0));
    const dates = [...new Set(rows.map((row) => row.date))].sort();
    const texts = rows.flatMap((row) => [row.morning, row.afternoon, row.night]);
    const published = [...new Set(texts.filter((text) => text !== undefined))].sort();
    const leftInMalay = published.filter((text) => !ENGLISH.test(translateMalayForecast(text) ?? ''));

    console.log(
      `MET Malaysia live: ${rows.length} rows, ${feedIds.size} districts, ${idsToday.size} with ${today}; ` +
        `dates ${dates.join(', ')}`
    );
    console.log(`MET Malaysia live wording (${published.length}): ${published.join(' | ')}`);
    console.log(`MET Malaysia live, left in Malay (${leftInMalay.length}): ${leftInMalay.join(' | ') || 'none'}`);

    const withForecast = new Set(MALAYSIA_DISTRICTS.flatMap((district) => district.id ?? []));
    // Bario has two parents, so the separate ids are a set and not a count of entries.
    const separate = new Set(Object.values(MALAYSIA_SEPARATE_DISTRICTS).flatMap((list) => list.map(({ id }) => id)));
    const committed = new Set([...withForecast, ...separate, ...MALAYSIA_RETIRED_IDS]);

    expect([...feedIds].filter((id) => !committed.has(id)), 'feed ids the server does not have').toEqual([]);
    expect([...committed].filter((id) => !feedIds.has(id)), 'committed ids the feed does not have').toEqual([]);
    expect(committed.size, 'the three id sets share no id').toBe(
      withForecast.size + separate.size + MALAYSIA_RETIRED_IDS.length
    );
    expect(idsToday.size, `districts with a forecast for ${today}`).toBeGreaterThanOrEqual(MIN_DISTRICTS_TODAY);
  });
});
