/**
 * Live smoke test for the daily station values of RMI and CHMI (GOTCHAS G9, G47, G72, G234).
 * Never in `npm test`; run with `npm run test:live` (read it with `--reporter=verbose --silent=false`, G175).
 *
 * The requests go through the two services and the pure choice, one after the other, so it asserts what production
 * parses at Uccle and at Prague-Libuš. The newest days are the freshness check: their dates come from the clock, so a
 * feed that stopped fails. Seven requests in all, two to RMI and five to CHMI.
 *
 * The amounts of Prague-Libuš from 1 to 10 June 2025 were read by hand. CHMI rewrites the files of past years once a
 * year, so nothing newer is pinned.
 *
 * It skips (reported skipped, with the reason as its note) only on the services' own fixed transport messages. An
 * unusable body, a 404 and any other text fail.
 */
import { describe, it, expect, type TestContext } from 'vitest';
import { skipUnverified } from '../helpers/liveSkip.js';
import { ChmiDailyService } from '../../src/services/chmiDaily.js';
import { RmiDailyService } from '../../src/services/rmiDaily.js';
import { expectedDates } from '../../src/utils/acisObserved.js';
import { chmiMonthFolder, chmiProduct, limitChmiCandidates, listChmiStations, needsChmiMonthPage } from '../../src/utils/chmiDaily.js';
import { limitRmiCandidates, listRmiCandidates } from '../../src/utils/rmiDaily.js';

const UCCLE = { latitude: 50.797, longitude: 4.358, elevationM: 100 };
const LIBUS = { latitude: 50.0077, longitude: 14.4467, elevationM: 302 };
const LIBUS_ID = '0-20000-0-11520';
const DAY_MS = 86_400_000;
const PLAUSIBLE = { high: [-30, 45], precip: [0, 250] } as const;
/** Literals, not the modules' constants, so a changed constant cannot move the expectation. */
const FEWEST_OF_14 = 12;
const FEWEST_BELGIAN_STATIONS = 10;

/** The services' fixed transport messages, matched exactly (G9). */
const SOURCES = [
  ['Belgian daily station list', 'the Belgian station history service'],
  ['Belgian daily station values', 'the Belgian station history service'],
  ['Czech daily station places', 'the Czech station history service'],
  ['Czech daily temperature file list', 'the Czech station history service'],
  ['Czech daily precipitation file list', 'the Czech station history service'],
  ['Czech daily month file list', 'the Czech station history service'],
  ['Czech daily month file', 'the Czech station history service'],
  ['Czech daily history file', 'the Czech station history service']
] as const;

function isTransportFailure(error: unknown): error is Error {
  return (
    error instanceof Error &&
    SOURCES.some(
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

const utcDate = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

function expectPlausible(label: string, values: ReadonlyArray<number | null>, [low, high]: readonly [number, number]): void {
  for (const value of values.filter((each) => each !== null)) {
    expect(value, label).toBeGreaterThanOrEqual(low);
    expect(value, label).toBeLessThanOrEqual(high);
  }
}

describe('Live RMI daily station values (opendata.meteo.be)', () => {
  it('the last two weeks reach two days ago', { retry: 0 }, async (ctx) => {
    const service = new RmiDailyService();
    const nowMs = Date.now();
    const [first, last] = [utcDate(nowMs - 15 * DAY_MS), utcDate(nowMs - 2 * DAY_MS)];
    const stations = await answerOrSkip(ctx, service.getStations());
    const [near] = limitRmiCandidates(listRmiCandidates(stations, UCCLE.latitude, UCCLE.longitude), UCCLE.elevationM);
    expect(near?.station.stationId).toBe('6447');
    const byStation = await answerOrSkip(ctx, service.getDays(first, last));
    const days = (byStation.get('6447') ?? []).filter(({ date }) => date >= first && date <= last);
    console.log(`RMI live: ${stations.length} stations in the list, ${byStation.size} with values; Uccle ${first} to ${last}`);
    console.log(days.map(({ date, high, low, precipMm }) => `${date} ${high} ${low} ${precipMm}`).join('\n'));
    expect(byStation.size).toBeGreaterThanOrEqual(FEWEST_BELGIAN_STATIONS);
    expect(days.filter(({ high }) => high !== null).length).toBeGreaterThanOrEqual(FEWEST_OF_14);
    expect(days.at(-1)).toMatchObject({ date: last, high: expect.any(Number), low: expect.any(Number) });
    expectPlausible('highs', days.map(({ high }) => high), PLAUSIBLE.high);
    expectPlausible('amounts', days.map(({ precipMm }) => precipMm), PLAUSIBLE.precip);
  });
});

describe('Live CHMI daily station files (opendata.chmi.cz)', () => {
  it('the lists, the newest month and June 2025 at Prague-Libuš', { retry: 0 }, async (ctx) => {
    const service = new ChmiDailyService();
    const nowMs = Date.now();
    // Values come about two days late, and once a day.
    const last = utcDate(nowMs - 4 * DAY_MS);
    const month = last.slice(0, 7).replace('-', '');
    const { latitude, longitude, elevationM } = LIBUS;

    const places = await answerOrSkip(ctx, service.getPlaces());
    const inReach = listChmiStations(places, latitude, longitude, '2025-06-01', '2025-06-10');
    const precipStations = await answerOrSkip(ctx, service.getPrecipitationStations());
    const [near] = limitChmiCandidates(inReach, precipStations, elevationM);
    console.log(`CHMI live: ${places.stations.size} stations with places, ${precipStations.size} with files of precipitation`);
    if (near === undefined) throw new Error('no CHMI station in reach');
    expect(near.station.stationId).toBe(LIBUS_ID);

    // On the first days of a month the page of the month files takes the place of the temperature page: seven in all.
    let page: ReadonlySet<string> | undefined;
    if (needsChmiMonthPage([month], nowMs)) {
      page = await answerOrSkip(ctx, service.getMonthFiles());
      expect(page.size).toBeGreaterThan(0);
    } else {
      expect((await answerOrSkip(ctx, service.getTemperatureStations())).has(LIBUS_ID)).toBe(true);
    }

    const newest = await answerOrSkip(ctx, service.getMonth(LIBUS_ID, month, chmiMonthFolder(LIBUS_ID, month, nowMs, page)));
    const monthDates = expectedDates(`${last.slice(0, 8)}01`, last);
    const newestRange = { latitude, longitude, tableDates: monthDates, requestedDays: monthDates.length, nowMs };
    const warm = chmiProduct('temperature', { csv: [], months: [newest] }, near.station, newestRange, elevationM)?.days ?? [];
    console.log(`Prague-Libuš, highs from ${monthDates[0]} to ${last}: ${warm.map(({ high }) => high).join(', ')}`);
    expect(warm.at(-1)).toMatchObject({ date: last, high: expect.any(Number), low: expect.any(Number) });
    expectPlausible('highs', warm.map(({ high }) => high), PLAUSIBLE.high);

    const history = await answerOrSkip(ctx, service.getHistory(LIBUS_ID, 'SRA'));
    const juneDates = expectedDates('2025-06-01', '2025-06-10');
    const juneRange = { latitude, longitude, tableDates: juneDates, requestedDays: 10, nowMs };
    const june = chmiProduct('precip', { csv: [history], months: [] }, near.station, juneRange, elevationM)?.days ?? [];
    console.log(`Prague-Libuš, amounts from 1 to 10 June 2025: ${june.map(({ precipMm, trace }) => (trace ? 'trace' : precipMm)).join(', ')}`);
    expect(june.map(({ precipMm }) => precipMm)).toEqual([11.1, 0.7, 0, 8.3, 1.5, 2.4, 6.3, 1.3, 0, 0]);
    expect(june.map(({ trace }) => trace)).toEqual([...Array(9).fill(false), true]);
  });
});
