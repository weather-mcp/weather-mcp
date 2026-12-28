/**
 * Live CHMI river gauges (never in `npm test`), by its path only. Read with `--reporter=verbose --silent=false` (G175).
 *
 * Two requests through the service, so the test asserts what production parses: the national list, then the file of one
 * station. The station is Praha - Nusle, and it may be silent: a
 * file with no level or no discharge is honest and only reported. A series that is there must have readable times.
 *
 * It skips only on the service's own fixed transport messages (G9). No retry of the test (G234): the requests are
 * counted.
 */
import { describe, it, expect } from 'vitest';
import { skipUnverified } from '../helpers/liveSkip.js';
import { ChmiRiversService } from '../../src/services/chmiRivers.js';
import { CHMI_RIVER_MIN_STATIONS, hasChmiReading, type ChmiRiverFile, type ChmiRiverStation } from '../../src/utils/chmiRivers.js';

const TRANSPORT =
  /^(?:Czech river (?:station list|readings) (?:request timed out|rate limit exceeded|server error \(status 5\d\d\))|Unable to connect to the Czech river gauge service)$/;

describe('Live CHMI river gauges', () => {
  it('the national list and the file of one station', { retry: 0 }, async (ctx) => {
    const service = new ChmiRiversService();
    let stations: ChmiRiverStation[];
    let file: ChmiRiverFile;
    try {
      stations = await service.getStations();
      await new Promise((resolve) => setTimeout(resolve, 1_100));
      file = await service.getReadings('0-203-1-200600');
    } catch (err) {
      const message = err instanceof Error ? err.message : '';
      if (!TRANSPORT.test(message)) throw err;
      skipUnverified(ctx, `CHMI river gauges: transport failure (${message})`);
    }
    console.log(
      `POSITIVE CONTROL CHMI river gauges: ${stations.length} stations, ${stations.filter(({ river }) => river === null).length} ` +
        `with no river name; the file has ${Object.keys(file).join(' and ')}, a reading to show: ${hasChmiReading(file, Date.now())}, ` +
        `newest level ${JSON.stringify(file.level?.rows.at(-1))}`
    );
    if (!hasChmiReading(file, Date.now())) console.log('CHMI river gauges: the station is quiet, so no reading was proved');
    // The parser accepts 100 stations; about 550 were listed on 2026-12-28.
    expect(stations.length).toBeGreaterThanOrEqual(CHMI_RIVER_MIN_STATIONS);
    expect(stations.some(({ id }) => id === '0-203-1-200600')).toBe(true);
    for (const series of [file.level, file.discharge]) {
      if (series === undefined) continue;
      expect(series.timeUnreadable).toBe(false);
      expect(series.rows.length).toBeGreaterThan(0);
    }
  });
});
