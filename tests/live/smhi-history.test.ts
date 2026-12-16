/**
 * Live smoke test for SMHI's station lists and daily station files (GOTCHAS G9, G47, G72, G234).
 * Never in `npm test`; run with `npm run test:live` (read it with `--reporter=verbose --silent=false`, G175).
 *
 * The requests go through `SmhiService` and the pure selector, one after the other, so it asserts
 * what production parses and shows near Stockholm. The recent range is the freshness check: its
 * dates come from the clock, so a feed that stopped fails. The 2010 range reads the archive.
 * Both tests share one service, so the two lists are asked for once: six requests in all.
 *
 * SMHI asks that its history files are fetched rarely, so nothing here retries. It skips (reported
 * skipped, with the reason as its note) only on the service's own fixed transport messages. An
 * unusable body, a 404 and the "unknown error" text fail.
 */
import { describe, it, expect, type TestContext } from 'vitest';
import { skipUnverified } from '../helpers/liveSkip.js';
import { SmhiService, type SmhiListElement } from '../../src/services/smhi.js';
import {
  chooseSmhiCandidates,
  selectSmhiDays,
  smhiPlace,
  type SmhiPeriod,
} from '../../src/utils/smhiObserved.js';

const LATITUDE = 59.3293;
const LONGITUDE = 18.0686;
const DAY_MS = 86_400_000;
/** Literals, not the module's constants, so a changed constant cannot move the expectation. */
const RANGE_DAYS = 10;
const DAYS_NEEDED = 8;
const PLAUSIBLE = { high: [-40, 45], precip: [0, 200] } as const;

/** The service's fixed transport messages, matched exactly (G9). */
const SMHI_TRANSPORT_MESSAGES: ReadonlySet<string> = new Set([
  'SMHI request timed out',
  'Unable to connect to the SMHI service',
  'SMHI rate limit exceeded',
]);
const SMHI_SERVER_ERROR = /^SMHI server error \(status 5\d\d\)$/;

function isSmhiTransportFailure(err: unknown): err is Error {
  return err instanceof Error && (SMHI_TRANSPORT_MESSAGES.has(err.message) || SMHI_SERVER_ERROR.test(err.message));
}

/** One answer from the service. A transport failure skips the test; anything else is rethrown. */
async function answerOrSkip<T>(ctx: TestContext, request: Promise<T>): Promise<T> {
  try {
    return await request;
  } catch (error) {
    if (!isSmhiTransportFailure(error)) throw error;
    return skipUnverified(ctx, `SMHI: transport failure (${error.message})`);
  }
}

const utcDate = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

describe('Live SMHI station history (opendata-download-metobs.smhi.se)', () => {
  const service = new SmhiService();

  async function checkRange(ctx: TestContext, period: SmhiPeriod, startDate: string, endDate: string): Promise<void> {
    for (const element of ['high', 'precip'] as const satisfies readonly SmhiListElement[]) {
      const label = `${element} ${startDate} to ${endDate}`;
      const stations = await answerOrSkip(ctx, service.getStations(element));
      const [nearest] = chooseSmhiCandidates(stations, LATITUDE, LONGITUDE, startDate, endDate);
      if (nearest === undefined) throw new Error(`${label}: no SMHI station in reach`);

      const file = await answerOrSkip(ctx, service.getFile(element, nearest.station.id, period));
      expect(file, `${label}: SMHI has the file`).not.toBeNull();

      const [archive, recent] = period === 'corrected-archive' ? [file, null] : [null, file];
      const days = selectSmhiDays(archive, recent, startDate, endDate);
      const place = smhiPlace(days, archive, recent, LATITUDE, LONGITUDE);
      console.log(
        `SMHI live ${label}: station ${nearest.station.id}, ${days.length} of ${RANGE_DAYS} days; ` +
          days.map((day) => `${day.date} ${day.value}${day.marked ? ' Y' : ''}`).join(', ')
      );
      expect(days.length, `${label}: days with a value`).toBeGreaterThanOrEqual(DAYS_NEEDED);
      expect(place, `${label}: the station has a place in reach`).not.toBeNull();
      for (const day of days) {
        expect(day.hour, `${label}: window hour on ${day.date}`).toBe(element === 'high' ? 18 : 6);
        expect(day.value, `${label}: ${day.date}`).toBeGreaterThanOrEqual(PLAUSIBLE[element][0]);
        expect(day.value, `${label}: ${day.date}`).toBeLessThanOrEqual(PLAUSIBLE[element][1]);
      }
    }
  }

  it('the latest months reach three days ago', { retry: 0 }, async (ctx) => {
    const nowMs = Date.now();
    await checkRange(ctx, 'latest-months', utcDate(nowMs - 12 * DAY_MS), utcDate(nowMs - 3 * DAY_MS));
  });

  it('the archive holds January 2010', { retry: 0 }, async (ctx) => {
    await checkRange(ctx, 'corrected-archive', '2010-01-01', '2010-01-10');
  });
});
