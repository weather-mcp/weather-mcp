/**
 * Live smoke test for the daily station values of DMI and ARSO (GOTCHAS G9, G47, G72, G234).
 * Never in `npm test`; run with `npm run test:live` (read it with `--reporter=verbose --silent=false`, G175).
 *
 * The requests go through the services and the pure choice, one after the other. The newest days are the freshness check:
 * their dates come from the clock, so a feed that stopped fails. December 2026 (DMI) and the leap day of 2024 (ARSO) are
 * pinned: the values were read on 2026-12-30. Eight requests in all.
 *
 * It skips (reported skipped, with the reason as its note) only on the services' own fixed transport messages. An
 * unusable body, a refused request and any other text fail.
 */
import { describe, it, expect, type TestContext } from 'vitest';
import { skipUnverified } from '../helpers/liveSkip.js';
import { ArsoDailyService } from '../../src/services/arsoDaily.js';
import { DmiDailyService } from '../../src/services/dmiDaily.js';
import { listArsoCandidates } from '../../src/utils/arsoDaily.js';
import { confirmedDmiDays, listDmiCandidates, type DmiDailyRequest, type DmiDayValue } from '../../src/utils/dmiDaily.js';

const DAY_MS = 86_400_000;
const dateBefore = (days: number): string => new Date(Date.now() - days * DAY_MS).toISOString().slice(0, 10);

const LABELS: ReadonlyArray<readonly [string, string]> = [
  ['Danish daily station list', 'the Danish station history service'],
  ['Danish daily station values', 'the Danish station history service'],
  ['Danish hourly station values', 'the Danish station history service'],
  ['Slovenian daily station list', 'the Slovenian station history service'],
  ['Slovenian daily station values', 'the Slovenian station history service']
];

/** The services' fixed transport messages, matched exactly (G9). */
function isTransportFailure(error: unknown): error is Error {
  return (
    error instanceof Error &&
    LABELS.some(
      ([label, contact]) =>
        [`${label} request timed out`, `Unable to connect to ${contact}`, `${label} rate limit exceeded`].includes(error.message) ||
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

describe('Live DMI daily station values (opendataapi.dmi.dk)', () => {
  it('the stations, the last two weeks and December 2026 at Landbohøjskolen', { retry: 0 }, async (ctx) => {
    const service = new DmiDailyService();
    const [first, last] = [dateBefore(15), dateBefore(2)];
    const stations = await answerOrSkip(ctx, service.getStations(first, last));
    console.log(`DMI live: ${stations.length} stations`);
    expect(stations.length).toBeGreaterThanOrEqual(80);
    expect(listDmiCandidates(stations, 55.68, 12.57).map(({ station }) => station.stationId)).toContain('06186');

    const confirmed = async (startDate: string, endDate: string): Promise<Map<string, DmiDayValue>> => {
      const request: DmiDailyRequest = { stationId: '06186', country: 'DNK', element: 'high', startDate, endDate };
      const hours = await answerOrSkip(ctx, service.getHours(request));
      return confirmedDmiDays(await answerOrSkip(ctx, service.getDays(request)), hours);
    };
    const recent = await confirmed(first, last);
    console.log([...recent].map(([date, day]) => `${date} ${day.value}`).join('\n'));
    expect(recent.size).toBeGreaterThanOrEqual(10);
    const pinned = await confirmed('2026-12-20', '2026-12-29');
    expect([...pinned].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, { value }]) => value)).toEqual([5.8, 5.7, 6.2, 6.2, 6.4, 8.3, 9.2, 7.7, 8.3, 7.2]);
  });
});

describe('Live ARSO daily station values (meteo.arso.gov.si)', () => {
  it('the stations, the last two weeks and the leap day of 2024 in Ljubljana', { retry: 0 }, async (ctx) => {
    const service = new ArsoDailyService();
    const [first, last] = [dateBefore(17), dateBefore(4)];
    const stations = await answerOrSkip(ctx, service.getStations(first, last));
    console.log(`ARSO live: ${stations.length} stations`);
    expect(stations.length).toBeGreaterThanOrEqual(200);
    expect(listArsoCandidates(stations, 46.05, 14.51)[0]?.station.stationId).toBe('1895');

    const recent = (await answerOrSkip(ctx, service.getDays(['1895'], first, last))).get('1895') ?? [];
    console.log(recent.map(({ date, high, low, precipMm }) => `${date} ${high} ${low} ${precipMm}`).join('\n'));
    expect(recent.filter(({ high, low }) => high !== null && low !== null).length).toBeGreaterThanOrEqual(10);
    const leap = (await answerOrSkip(ctx, service.getDays(['1895'], '2024-02-28', '2024-03-01'))).get('1895') ?? [];
    expect(leap).toEqual([
      { date: '2024-02-28', high: 13.2, low: 6.6, precipMm: 4.3, trace: false },
      { date: '2024-02-29', high: 12.1, low: 6, precipMm: 0.1, trace: false },
      { date: '2024-03-01', high: 10.6, low: 7.6, precipMm: 0.3, trace: false }
    ]);
  });
});
