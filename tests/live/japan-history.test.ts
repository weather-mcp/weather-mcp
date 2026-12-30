/**
 * Live smoke test for the daily station values of the Japan Meteorological Agency (GOTCHAS G9, G47, G72, G234).
 * Never in `npm test`; run with `npm run test:live` (read it with `--reporter=verbose --silent=false`, G175).
 *
 * The requests go through the service, one a second. The page of the running month is the freshness check: its dates come
 * from the clock, so a page that stopped fails. Tokyo in November 2026 is pinned: its total and its mean high are those
 * of JMA's own English tables, read on 2026-12-30. An AMeDAS station checks the other page form. Four requests at most.
 *
 * It skips (reported skipped, with the reason as its note) only on the service's own fixed transport messages. An
 * unusable page, a refused request and any other text fail.
 */
import { describe, it, expect, type TestContext } from 'vitest';
import { skipUnverified } from '../helpers/liveSkip.js';
import { JmaDailyService } from '../../src/services/jmaDaily.js';
import { jmaMonths } from '../../src/utils/jmaDaily.js';

/** The date in Japan, some days ago. */
const dateBefore = (days: number): string => new Date(Date.now() + 9 * 3_600_000 - days * 86_400_000).toISOString().slice(0, 10);
const LABEL = 'Japanese daily station values';

/** The service's fixed transport messages, matched exactly (G9). */
function isTransportFailure(error: unknown): error is Error {
  return (
    error instanceof Error &&
    ([`${LABEL} request timed out`, 'Unable to connect to the Japanese station history service', `${LABEL} rate limit exceeded`].includes(error.message) ||
      (error.message.startsWith(`${LABEL} server error (status 5`) && error.message.endsWith(')')))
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

describe('Live Japanese daily station values (www.data.jma.go.jp)', () => {
  it('Tokyo in the last week and in November 2026, and an AMeDAS station', { retry: 0 }, async (ctx) => {
    const service = new JmaDailyService();
    const ask = (stationId: string, area: string, month: string) => answerOrSkip(ctx, service.getMonth({ stationId, area, month }));

    const [first, last] = [dateBefore(7), dateBefore(2)];
    const recent = [];
    for (const month of jmaMonths(first, last)) recent.push(...await ask('47662', '44', month));
    const week = recent.filter(({ date }) => date >= first && date <= last);
    console.log(week.map(({ date, high, low, precipMm }) => `${date} ${high} ${low} ${precipMm}`).join('\n'));
    expect(week.filter(({ high, low, precipMm }) => high !== null && low !== null && precipMm !== null).length).toBeGreaterThanOrEqual(5);

    const november = await ask('47662', '44', '2026-11');
    expect(november).toHaveLength(30);
    expect(november.reduce((sum, { precipMm }) => sum + precipMm!, 0)).toBeCloseTo(157.5, 5);
    expect(november.reduce((sum, { high }) => sum + high!, 0) / 30).toBeCloseTo(17.4, 1);

    const hakone = await ask('0390', '46', '2019-10');
    expect(hakone[11]).toMatchObject({ date: '2019-10-12', high: null, precipMm: 922.5 });
  });
});
