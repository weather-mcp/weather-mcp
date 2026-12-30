/**
 * Live smoke test for the Canadian daily station values (GOTCHAS G9, G47, G72, G234).
 * Never in `npm test`; run with `npm run test:live` (read it with `--reporter=verbose --silent=false`, G175).
 *
 * The newest days are the freshness check: their dates come from the clock, so a feed that stopped fails. July 1985 at
 * Midhurst is pinned: the station closed in 1996. Three requests in all.
 *
 * It skips (reported skipped, with the reason as its note) only on the service's own fixed transport messages. An
 * unusable body, a refused request and any other text fail.
 */
import { describe, it, expect, type TestContext } from 'vitest';
import { skipUnverified } from '../helpers/liveSkip.js';
import { EcccDailyService } from '../../src/services/ecccDaily.js';
import { ecccDaysParser } from '../../src/utils/ecccDaily.js';
import { ecccDays } from '../helpers/ecccDailyFixture.js';

const dateBefore = (days: number): string => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
const LABELS = ['Canadian daily station list', 'Canadian daily station values'];

/** The service's fixed transport messages, matched exactly (G9). */
function isTransportFailure(error: unknown): error is Error {
  return (
    error instanceof Error &&
    LABELS.some(
      (label) =>
        [`${label} request timed out`, 'Unable to connect to the Canadian station history service', `${label} rate limit exceeded`].includes(error.message) ||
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

describe('Live ECCC daily station values (api.weather.gc.ca)', () => {
  it('the stations, the last two weeks in Toronto and July 1985 at Midhurst', { retry: 0 }, async (ctx) => {
    const service = new EcccDailyService();
    const stations = await answerOrSkip(ctx, service.getStations());
    console.log(`ECCC live: ${stations.length} stations`);
    expect(stations.length).toBeGreaterThanOrEqual(8_000);
    expect(stations.filter(({ lastDay }) => lastDay * 86_400_000 > Date.now() - 7 * 86_400_000).length).toBeGreaterThanOrEqual(500);

    const recent = await answerOrSkip(ctx, service.getDays({ stationId: '6158355', startDate: dateBefore(16), endDate: dateBefore(3) }));
    console.log(recent.map(({ date, high, low, precipMm }) => `${date} ${high} ${low} ${precipMm}`).join('\n'));
    expect(recent.filter(({ high, low }) => high !== null && low !== null).length).toBeGreaterThanOrEqual(10);

    const july = { stationId: '6115099', startDate: '1985-07-01', endDate: '1985-07-31' };
    expect(await answerOrSkip(ctx, service.getDays(july))).toEqual(ecccDaysParser(july, Date.now)(ecccDays('midhurst-1985-07')));
  });
});
