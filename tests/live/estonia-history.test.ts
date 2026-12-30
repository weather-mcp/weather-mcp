/**
 * Live smoke test for the daily station values of the Estonian Environment Agency (GOTCHAS G9, G47, G72, G234).
 * Never in `npm test`; run with `npm run test:live` (read it with `--reporter=verbose --silent=false`, G175).
 *
 * The requests go through the service and the pure choice, one after the other. The newest days are the freshness check:
 * their dates come from the clock, so a feed that stopped fails. July 2010 in Tartu is pinned: the values were read on
 * 2026-12-30. Four requests in all.
 *
 * It skips (reported skipped, with the reason as its note) only on the service's own fixed transport messages. An
 * unusable body, a refused request and any other text fail.
 */
import { describe, it, expect, type TestContext } from 'vitest';
import { skipUnverified } from '../helpers/liveSkip.js';
import { EstonianDailyService } from '../../src/services/estonianDaily.js';
import { listEstonianCandidates, type EstonianDailyRequest } from '../../src/utils/estonianDaily.js';

const DAY_MS = 86_400_000;
const dateBefore = (days: number): string => new Date(Date.now() - days * DAY_MS).toISOString().slice(0, 10);

/** The service's fixed transport messages, matched exactly (G9). */
function isTransportFailure(error: unknown): error is Error {
  return (
    error instanceof Error &&
    ['Estonian daily station list', 'Estonian daily station values'].some(
      (label) =>
        [`${label} request timed out`, 'Unable to connect to the Estonian station history service', `${label} rate limit exceeded`].includes(error.message) ||
        (error.message.startsWith(`${label} server error (status 5`) && error.message.endsWith(')'))
    )
  );
}

async function answerOrSkip<T>(ctx: TestContext, request: Promise<T>): Promise<T> {
  try {
    return await request;
  } catch (error) {
    if (!isTransportFailure(error)) throw error;
    return skipUnverified(ctx, `station history: transport failure (${error.message})`);
  }
}

describe('Live Estonian daily station values (keskkonnaandmed.envir.ee)', () => {
  it('the stations, the last two weeks and July 2010 in Tartu', { retry: 0 }, async (ctx) => {
    const service = new EstonianDailyService();
    const [first, last] = [dateBefore(15), dateBefore(2)];
    const stations = await answerOrSkip(ctx, service.getStations());
    console.log(`Estonia live: ${stations.length} stations`);
    expect(stations.length).toBeGreaterThanOrEqual(20);
    expect(listEstonianCandidates(stations, 58.378, 26.729, first, last)[0]?.station.stationId).toBe('AJTART01');

    const ask = (product: EstonianDailyRequest['product'], startDate: string, endDate: string) =>
      answerOrSkip(ctx, service.getDays({ stationId: 'AJTART01', product, startDate, endDate }));
    const recent = await ask('temperature', first, last);
    console.log(recent.map(({ date, high, low }) => `${date} ${high} ${low}`).join('\n'));
    expect(recent.filter(({ high, low }) => high !== null && low !== null).length).toBeGreaterThanOrEqual(10);
    const july = await ask('precip', '2010-07-05', '2010-07-09');
    expect(july.map(({ precipMm }) => precipMm)).toEqual([0, 0, 6.5, 8.6, 0]);
  });
});
