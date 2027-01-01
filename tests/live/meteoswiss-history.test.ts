/**
 * Live smoke test for MeteoSwiss's two lists and daily station files (GOTCHAS G9, G47, G72, G234).
 * Never in `npm test`; run with `npm run test:live` (read it with `--reporter=verbose --silent=false`, G175).
 *
 * The requests go through `MeteoSwissService` and the pure selector, one after the other, so it
 * asserts what production parses and shows near Bern. The recent range is the freshness check: its
 * dates come from the clock, so a feed that stopped fails. The 2010 range reads the `historical`
 * file. Both tests share one service, so each list and file is asked for once: four requests in all.
 *
 * `recent` holds this calendar year (in January it can still hold the old one), and `historical` takes
 * in the old year some time after it ends. So the recent range is cut to days of this year, and early in January it skips with a reason.
 *
 * MeteoSwiss prohibits high-frequency downloading of the same content, so nothing here retries. It
 * skips (reported skipped, with the reason as its note) only on the service's own fixed transport
 * messages. An unusable body, a 403, a 404 and the "unknown error" text fail.
 */
import { describe, it, expect, type TestContext } from 'vitest';
import { skipUnverified } from '../helpers/liveSkip.js';
import { MeteoSwissService } from '../../src/services/meteoSwiss.js';
import {
  limitMeteoSwissCandidates,
  listMeteoSwissCandidates,
  selectMeteoSwissDays,
  type MeteoSwissPeriod,
} from '../../src/utils/meteoSwissObserved.js';

const LATITUDE = 46.948;
const LONGITUDE = 7.447;
const ELEVATION_M = 554;
const DAY_MS = 86_400_000;
/** Literals, not the module's constants, so a changed constant cannot move the expectation. */
const SHARE_NEEDED = 0.8;
const FEWEST_DAYS = 5;
const PLAUSIBLE = { high: [-30, 45], precip: [0, 200] } as const;

/** The service's fixed transport messages, matched exactly (G9). */
const METEOSWISS_TRANSPORT_MESSAGES: ReadonlySet<string> = new Set([
  'MeteoSwiss request timed out',
  'Unable to connect to the MeteoSwiss service',
  'MeteoSwiss rate limit exceeded',
]);
const METEOSWISS_SERVER_ERROR = /^MeteoSwiss server error \(status 5\d\d\)$/;

function isMeteoSwissTransportFailure(err: unknown): err is Error {
  return (
    err instanceof Error && (METEOSWISS_TRANSPORT_MESSAGES.has(err.message) || METEOSWISS_SERVER_ERROR.test(err.message))
  );
}

async function answerOrSkip<T>(ctx: TestContext, request: Promise<T>): Promise<T> {
  try {
    return await request;
  } catch (error) {
    if (!isMeteoSwissTransportFailure(error)) throw error;
    return skipUnverified(ctx, `MeteoSwiss: transport failure (${error.message})`);
  }
}

const utcDate = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

describe('Live MeteoSwiss station history (data.geo.admin.ch)', () => {
  const service = new MeteoSwissService();

  async function checkRange(
    ctx: TestContext,
    period: MeteoSwissPeriod,
    startDate: string,
    endDate: string,
    rangeDays: number
  ): Promise<void> {
    const stations = await answerOrSkip(ctx, service.getStations());
    const inventory = await answerOrSkip(ctx, service.getInventory());
    for (const [product, value] of [['temperature', 'high'], ['precip', 'precip']] as const) {
      const label = `${value} ${startDate} to ${endDate}`;
      const inReach = listMeteoSwissCandidates(stations, inventory, product, LATITUDE, LONGITUDE, startDate, endDate);
      const [nearest] = limitMeteoSwissCandidates(inReach, ELEVATION_M);
      if (nearest === undefined) throw new Error(`${label}: no MeteoSwiss station in reach`);

      const file = await answerOrSkip(ctx, service.getFile(nearest.station.code, period));
      const [historical, recent] = period === 'historical' ? [file, null] : [null, file];
      const readings = selectMeteoSwissDays(historical, recent, startDate, endDate).flatMap((day) => {
        const reading = day[value];
        return reading === null ? [] : [{ date: day.date, reading }];
      });
      console.log(
        `MeteoSwiss live ${label}: station ${nearest.station.code}, ${readings.length} of ${rangeDays} days; ` +
          readings.map(({ date, reading }) => `${date} ${reading}`).join(', ')
      );
      expect(readings.length, `${label}: days with a value`).toBeGreaterThanOrEqual(Math.ceil(SHARE_NEEDED * rangeDays));
      for (const { date, reading } of readings) {
        expect(reading, `${label}: ${date}`).toBeGreaterThanOrEqual(PLAUSIBLE[value][0]);
        expect(reading, `${label}: ${date}`).toBeLessThanOrEqual(PLAUSIBLE[value][1]);
      }
    }
  }

  it('the recent file reaches three days ago', { retry: 0 }, async (ctx) => {
    const nowMs = Date.now();
    const endMs = Date.parse(utcDate(nowMs - 3 * DAY_MS));
    const yearStartMs = Date.UTC(new Date(nowMs).getUTCFullYear(), 0, 1);
    const startMs = Math.max(endMs - 9 * DAY_MS, yearStartMs);
    const rangeDays = Math.round((endMs - startMs) / DAY_MS) + 1;
    if (rangeDays < FEWEST_DAYS) {
      skipUnverified(ctx, 'MeteoSwiss: early January, too few days of this year for the recent file to show');
    }
    await checkRange(ctx, 'recent', utcDate(startMs), utcDate(endMs), rangeDays);
  });

  it('the historical file holds January 2010', { retry: 0 }, async (ctx) => {
    await checkRange(ctx, 'historical', '2010-01-01', '2010-01-10', 10);
  });
});
