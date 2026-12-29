/**
 * Live smoke test for the daily station files of DWD and GeoSphere Austria (GOTCHAS G9, G47, G72, G234).
 * Never in `npm test`; run with `npm run test:live` (read it with `--reporter=verbose --silent=false`, G175).
 *
 * The requests go through the two services and the pure choice, one after the other, so it asserts what production
 * parses and shows at Berlin-Tempelhof and at Wien Hohe Warte. The last two weeks are the freshness check: their dates
 * come from the clock, so a feed that stopped fails. Seven requests in all.
 *
 * DWD rewrites its historical files once a year, so only values that were read by hand are pinned: 21 December 2025 in
 * Berlin and 2 January 2025 in Vienna.
 *
 * GeoSphere Austria limits requests to 240 an hour, so nothing here retries. It skips (reported skipped, with the reason
 * as its note) only on the services' own fixed transport messages. An unusable body, a 404 and any other text fail.
 */
import { describe, it, expect, type TestContext } from 'vitest';
import { skipUnverified } from '../helpers/liveSkip.js';
import { DwdDailyService } from '../../src/services/dwdDaily.js';
import { GeosphereDailyService } from '../../src/services/geosphereDaily.js';
import { expectedDates } from '../../src/utils/acisObserved.js';
import { dwdProduct, limitDwdCandidates, listDwdStations, needsDwdIndex, withDwdFiles, type DwdStationFiles } from '../../src/utils/dwdDaily.js';
import { limitGeosphereCandidates, listGeosphereCandidates } from '../../src/utils/geosphereDaily.js';

const BERLIN = { latitude: 52.4676, longitude: 13.402, elevationM: 48 };
const VIENNA = { latitude: 48.2486, longitude: 16.3564, elevationM: 198 };
const DAY_MS = 86_400_000;
const PLAUSIBLE = { high: [-30, 45], precip: [0, 200] } as const;
/** Literals, not the modules' constants, so a changed constant cannot move the expectation. */
const FEWEST_OF_14 = 12;

/** The services' fixed transport messages, matched exactly (G9). */
const SOURCES = [
  ['German daily station list', 'the German station history service'],
  ['German daily file index', 'the German station history service'],
  ['German daily station file (recent)', 'the German station history service'],
  ['German daily station file (historical)', 'the German station history service'],
  ['Austrian daily station list', 'the Austrian station history service'],
  ['Austrian daily station values', 'the Austrian station history service']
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
/** The 14 days that end three days ago. */
const lastTwoWeeks = (nowMs: number): [string, string] => [utcDate(nowMs - 16 * DAY_MS), utcDate(nowMs - 3 * DAY_MS)];

/** `days` hold the values by date; the last day asked for must have one, so a feed that stopped cannot pass. */
function checkPlausible(
  label: string, days: ReadonlyArray<{ date: string }>, values: Array<number | null>, lastDate: string, [low, high]: readonly [number, number]
): void {
  const present = values.filter((value) => value !== null);
  console.log(`${label}: ${values.join(', ')}`);
  expect(present.length, `${label}: days with a value`).toBeGreaterThanOrEqual(FEWEST_OF_14);
  const last = days.findIndex(({ date }) => date === lastDate);
  expect(values[last], `${label}: ${lastDate}`).toEqual(expect.any(Number));
  for (const value of present) {
    expect(value, label).toBeGreaterThanOrEqual(low);
    expect(value, label).toBeLessThanOrEqual(high);
  }
}

describe('Live DWD daily station files (opendata.dwd.de)', () => {
  const service = new DwdDailyService();
  const { latitude, longitude, elevationM } = BERLIN;

  /** The nearest station with its files of the range, and what production would show of them. */
  async function nearest(ctx: TestContext, startDate: string, endDate: string) {
    const nowMs = Date.now();
    const { stations, readable } = await answerOrSkip(ctx, service.getStations());
    const index = needsDwdIndex(startDate, nowMs) ? await answerOrSkip(ctx, service.getIndex()) : undefined;
    console.log(`DWD live: ${readable} stations, ${index?.readable ?? 'no'} historical files`);
    const inReach = listDwdStations(stations, latitude, longitude, startDate, endDate, nowMs);
    const [first] = limitDwdCandidates(withDwdFiles(inReach, index, startDate, endDate, nowMs), elevationM);
    if (first === undefined) throw new Error('no DWD station in reach');
    const files: DwdStationFiles = {};
    if (first.files.historical) files.historical = await answerOrSkip(ctx, service.getHistorical(first.files.historical));
    if (first.files.recent) files.recent = await answerOrSkip(ctx, service.getRecent(first.station.stationId));
    const tableDates = expectedDates(startDate, endDate);
    const range = { latitude, longitude, tableDates, requestedDays: tableDates.length, nowMs };
    console.log(`DWD live ${startDate} to ${endDate}: station ${first.station.stationId}, files ${Object.keys(files).join(' and ')}`);
    return { files, temperature: dwdProduct('temperature', files, range, elevationM), precip: dwdProduct('precip', files, range, elevationM) };
  }

  it('the recent file reaches three days ago', { retry: 0 }, async (ctx) => {
    const [first, last] = lastTwoWeeks(Date.now());
    const { temperature, precip } = await nearest(ctx, first, last);
    const [warm, wet] = [temperature?.days ?? [], precip?.days ?? []];
    checkPlausible('Berlin highs', warm, warm.map(({ high }) => high), last, PLAUSIBLE.high);
    checkPlausible('Berlin amounts', wet, wet.map(({ precipMm }) => precipMm), last, PLAUSIBLE.precip);
  });

  it('the historical file holds 21 December 2025', { retry: 0 }, async (ctx) => {
    const { files, temperature, precip } = await nearest(ctx, '2025-08-01', '2025-12-31');
    expect(files.historical).toBeDefined();
    const onThatDay = ({ date }: { date: string }): boolean => date === '2025-12-21';
    const [warm, wet] = [temperature?.days.find(onThatDay), precip?.days.find(onThatDay)];
    console.log(`DWD live 2025-12-21: ${[warm?.high, warm?.low, wet?.precipMm].join(', ')}`);
    expect(warm).toMatchObject({ high: 6.8, low: 4.3 });
    expect(wet).toMatchObject({ precipMm: 0.5 });
  });
});

describe('Live GeoSphere Austria daily station values (dataset.api.hub.geosphere.at)', () => {
  const service = new GeosphereDailyService();
  const { latitude, longitude, elevationM } = VIENNA;

  async function values(ctx: TestContext, startDate: string, endDate: string) {
    const { stations, readable } = await answerOrSkip(ctx, service.getStations());
    const chosen = limitGeosphereCandidates(listGeosphereCandidates(stations, latitude, longitude, startDate, endDate), elevationM);
    const ids = chosen.map(({ station }) => station.stationId);
    console.log(`GeoSphere live ${startDate} to ${endDate}: ${readable} readable entries, stations ${ids.join(', ')}`);
    const [first] = ids;
    if (first === undefined) throw new Error('no GeoSphere station in reach');
    const days = (await answerOrSkip(ctx, service.getDays(ids, startDate, endDate))).get(first);
    if (days === undefined) throw new Error('no values for the nearest station');
    return days;
  }

  it('the last two weeks reach three days ago', { retry: 0 }, async (ctx) => {
    const [first, last] = lastTwoWeeks(Date.now());
    const days = await values(ctx, first, last);
    checkPlausible('Vienna highs', days, days.map(({ high }) => high), last, PLAUSIBLE.high);
    checkPlausible('Vienna amounts', days, days.map(({ precipMm }) => precipMm), last, PLAUSIBLE.precip);
  });

  it('January 2025 holds the values that were read by hand', { retry: 0 }, async (ctx) => {
    const days = await values(ctx, '2025-01-01', '2025-01-10');
    const day = days.find(({ date }) => date === '2025-01-02');
    console.log(`Vienna, 2 January 2025: ${JSON.stringify(day)}`);
    expect(day).toMatchObject({ precipMm: 3.3 });
  });
});
