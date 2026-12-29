/**
 * Live smoke test for the daily station values of FMI (GOTCHAS G9, G47, G72, G234).
 * Never in `npm test`; run with `npm run test:live` (read it with `--reporter=verbose --silent=false`, G175).
 *
 * The requests go through the service and the pure choice, one after the other, so it asserts what production parses at
 * Helsinki-Vantaa airport. The newest days are the freshness check: their dates come from the clock, so a feed that
 * stopped fails. June 1995 is pinned: the values were read on 2026-12-29. Three requests in all.
 *
 * It skips (reported skipped, with the reason as its note) only on the service's own fixed transport messages. An
 * unusable body, a refused request and any other text fail.
 */
import { describe, it, expect, type TestContext } from 'vitest';
import { skipUnverified } from '../helpers/liveSkip.js';
import { FmiDailyService } from '../../src/services/fmiDaily.js';
import { fmiPresentDate, isWholeFmiNationalDay, limitFmiCandidates, listFmiCandidates } from '../../src/utils/fmiDaily.js';

const VANTAA = { latitude: 60.34, longitude: 24.9, elevationM: 45 };
const VANTAA_ID = '100968';
const DAY_MS = 86_400_000;
/** Literals, not the module's constants, so a changed constant cannot move the expectation. */
const FEWEST_OF_14 = 12;
const FEWEST_STATIONS = 150;

/** The service's fixed transport messages, matched exactly (G9). */
function isTransportFailure(error: unknown): error is Error {
  return (
    error instanceof Error &&
    ['Finnish daily station list', 'Finnish daily station values'].some(
      (label) =>
        [`${label} request timed out`, 'Unable to connect to the Finnish station history service', `${label} rate limit exceeded`].includes(error.message) ||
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

describe('Live FMI daily station values (opendata.fmi.fi)', () => {
  it('the newest national day, the last two weeks and June 1995 at Helsinki-Vantaa airport', { retry: 0 }, async (ctx) => {
    const service = new FmiDailyService();
    const nowMs = Date.now();
    const last = fmiPresentDate(nowMs);
    const first = new Date(Date.parse(last) - 13 * DAY_MS).toISOString().slice(0, 10);

    const national = await answerOrSkip(ctx, service.getStations(last));
    console.log(`FMI live: ${last}, ${national.stations.length} stations, ${national.withTemperature} with a high, ${national.withAmount} with an amount`);
    expect(national.stations.length).toBeGreaterThanOrEqual(FEWEST_STATIONS);
    expect(isWholeFmiNationalDay(national, nowMs)).toBe(true);
    const tries = limitFmiCandidates(listFmiCandidates(national.stations, VANTAA.latitude, VANTAA.longitude), VANTAA.elevationM);
    expect(tries.temperature[0]).toBe(VANTAA_ID);
    expect(tries.precip[0]).toBe(VANTAA_ID);

    // The numbers of both products in one request, as the section sends them.
    const ids = [...new Set([...tries.temperature, ...tries.precip])];
    const days = (await answerOrSkip(ctx, service.getDays(ids, first, last))).get(VANTAA_ID) ?? [];
    console.log(days.map(({ date, high, low, precipMm, trace }) => `${date} ${high} ${low} ${trace ? 'trace' : precipMm}`).join('\n'));
    expect(days.filter(({ high, low }) => high !== null && low !== null).length).toBeGreaterThanOrEqual(FEWEST_OF_14);
    expect(days.filter(({ precipMm }) => precipMm !== null).length).toBeGreaterThanOrEqual(FEWEST_OF_14);
    expect(days.at(-1)).toMatchObject({ date: last, high: expect.any(Number), low: expect.any(Number) });
    for (const { high, low, precipMm } of days) {
      if (high !== null) expect(high).toBeLessThanOrEqual(40);
      if (low !== null) expect(low).toBeGreaterThanOrEqual(-45);
      if (precipMm !== null) expect(precipMm).toBeLessThanOrEqual(200);
    }

    const june = (await answerOrSkip(ctx, service.getDays([VANTAA_ID], '1995-06-01', '1995-06-10'))).get(VANTAA_ID) ?? [];
    expect(june.map(({ precipMm }) => precipMm)).toEqual([0, 0, 0, 0.2, 2.7, 0, 0, 1, 0, 0.6]);
    expect(june.map(({ trace }) => trace)).toEqual([...Array(6).fill(false), true, false, false, false]);
    expect(june[0]).toMatchObject({ date: '1995-06-01', high: expect.any(Number), low: expect.any(Number) });
  });
});
