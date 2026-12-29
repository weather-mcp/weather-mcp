/**
 * Live Swiss and Latvian river gauges (never in `npm test`). Read with `--reporter=verbose --silent=false` (G175).
 *
 * Four requests through the services, so the test asserts what production parses: each list, then the Swiss values of
 * four fixed stations and the Latvian levels of the country. A Swiss station may be silent, or send rows with no value,
 * and that is only reported: the count is of stations with a number. A series that is there must have
 * readable times.
 *
 * **FOEN asks that the same data be loaded at most every 10 minutes.** Do not run this file, the whole live suite
 * included, sooner than 10 minutes after a request to `data.bafu.admin.ch`, its own last run included.
 *
 * It skips only on the services' own fixed transport messages (G9). No retry of the test (G234): the requests are
 * counted.
 */
import { describe, it, expect, type TestContext } from 'vitest';
import { skipUnverified } from '../helpers/liveSkip.js';
import { FoenRiversService } from '../../src/services/foenRivers.js';
import { LvgmcRiversService } from '../../src/services/lvgmcRivers.js';
import { FOEN_MIN_STATIONS } from '../../src/utils/foenRivers.js';
import { LVGMC_RIVER_MIN_STATIONS } from '../../src/utils/lvgmcRivers.js';
import type { NationalReadings } from '../../src/utils/nationalGauges.js';

const TRANSPORT =
  /^(?:(?:Swiss|Latvian) river (?:station list|readings) (?:request timed out|rate limit exceeded|returned status 40[34]|server error \(status 5\d\d\))|Unable to connect to the (?:Swiss|Latvian) river gauge service)$/;

async function timed<T>(ctx: TestContext, label: string, read: () => Promise<T>): Promise<T> {
  const from = performance.now();
  try {
    const value = await read();
    console.log(`${label}: ${Math.round(performance.now() - from)} ms`);
    return value;
  } catch (err) {
    const message = err instanceof Error ? err.message : '';
    if (!TRANSPORT.test(message)) throw err;
    return skipUnverified(ctx, `${label}: transport failure (${message}) after ${Math.round(performance.now() - from)} ms`);
  }
}

const newest = (readings: NationalReadings): string =>
  JSON.stringify(
    [...readings].slice(0, 6).map(([id, { level, flow }]) => {
      const last = [level, flow].map((series) => series?.rows.reduce((a, b) => (b.atMs > a.atMs ? b : a)));
      return [id, ...last.map((row) => row && `${row.value} at ${new Date(row.atMs).toISOString()}`)];
    })
  );

const readable = (readings: NationalReadings): boolean =>
  [...readings.values()].every(({ level, flow }) =>
    [level, flow].every((series) => series === undefined || (!series.timeUnreadable && series.rows.length > 0))
  );

/** How many stations have at least one number. Rows with only nulls prove nothing about the unit or the series. */
const withNumber = (readings: NationalReadings): number =>
  [...readings.values()].filter(({ level, flow }) =>
    [level, flow].some((series) => series?.rows.some(({ value }) => value !== null))
  ).length;

describe('Live national river gauges', () => {
  it('Switzerland: the station list and the values of four stations', { retry: 0 }, async (ctx) => {
    const service = new FoenRiversService();
    // Aare at Bern, Sihl and Lake Zurich at Zurich, and Grossbach at Einsiedeln, whose zero was once wrong.
    const asked = ['2135', '2176', '2209', '2635'];
    const stations = await timed(ctx, 'FOEN station list', () => service.getStations());
    const readings = await timed(ctx, 'FOEN values', () => service.getReadings(asked));
    console.log(`POSITIVE CONTROL FOEN: ${stations.length} stations in service, ${withNumber(readings)} of 4 with values, newest ${newest(readings)}`);
    if (withNumber(readings) === 0) console.log('FOEN: all four stations are quiet, so no reading was proved');
    expect(stations.length).toBeGreaterThanOrEqual(FOEN_MIN_STATIONS);
    expect(stations.some(({ id }) => id === '2135')).toBe(true);
    expect([...readings.keys()].every((id) => asked.includes(id))).toBe(true);
    expect(readable(readings)).toBe(true);
  });

  it('Latvia: the station list and the newest levels', { retry: 0 }, async (ctx) => {
    const service = new LvgmcRiversService();
    const stations = await timed(ctx, 'LVĢMC station list', () => service.getStations());
    const readings = await timed(ctx, 'LVĢMC levels', () => service.getReadings());
    console.log(`POSITIVE CONTROL LVĢMC: ${stations.length} stations, ${withNumber(readings)} with levels, newest ${newest(readings)}`);
    expect(stations.length).toBeGreaterThanOrEqual(LVGMC_RIVER_MIN_STATIONS);
    expect(withNumber(readings)).toBeGreaterThanOrEqual(LVGMC_RIVER_MIN_STATIONS);
    expect(readable(readings)).toBe(true);
  });
});
