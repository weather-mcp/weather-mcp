/**
 * Live Hub'Eau river gauges at Paris (never in `npm test`). Read with `--reporter=verbose --silent=false` (G175).
 *
 * Two requests through the service, so the test asserts what production parses: the station list, then the last
 * 6 hours of the nearest stations. A wrong field name gives a good empty answer (G285), and a parsed list alone
 * does not prove that the feed still moves, so one reading must also be one that the section would show. No exact
 * value and no fixed station: any station can be silent.
 *
 * It skips only on the service's own fixed transport messages (G9). No retry of the test (G234): the two
 * requests are counted.
 */
import { describe, it, expect } from 'vitest';
import { skipUnverified } from '../helpers/liveSkip.js';
import { HubeauService } from '../../src/services/hubeau.js';
import { nearestStationCodes, selectHubeauGauges, type HubeauReadings, type HubeauStation } from '../../src/utils/hubeauGauges.js';

const PARIS = { latitude: 48.86, longitude: 2.35 };

const TRANSPORT_MESSAGES: ReadonlySet<string> = new Set([
  "Hub'Eau request timed out",
  "Unable to connect to the Hub'Eau service",
  "Hub'Eau rate limit exceeded"
]);
const SERVER_ERROR = /^Hub'Eau server error \(status 5\d\d\)$/;

describe("Live Hub'Eau river gauges", () => {
  it('Paris: a station list, and a recent reading that the section would show', { retry: 0 }, async (ctx) => {
    const service = new HubeauService();
    let stations: HubeauStation[];
    let readings: HubeauReadings;
    try {
      stations = await service.getStationsNear(PARIS.latitude, PARIS.longitude);
      readings = await service.getLatestReadings(PARIS.latitude, PARIS.longitude, nearestStationCodes(stations, PARIS));
    } catch (err) {
      const message = err instanceof Error ? err.message : '';
      if (!TRANSPORT_MESSAGES.has(message) && !SERVER_ERROR.test(message)) throw err;
      skipUnverified(ctx, `Hub'Eau Paris: transport failure (${message})`);
    }
    const gauges = selectHubeauGauges(stations, readings, PARIS.latitude, PARIS.longitude, 6, Date.now());
    console.log(
      `POSITIVE CONTROL Hub'Eau Paris: ${stations.length} stations, ${readings.size} with readings, ` +
        `${gauges.length} rivers, nearest ${JSON.stringify(gauges[0])}`
    );
    expect(stations.length).toBeGreaterThan(20);
    expect(stations.some((station) => station.river === 'La Seine')).toBe(true);
    expect(readings.size).toBeGreaterThan(0);
    expect(readings.size).toBeLessThanOrEqual(40);
    // Both quantities are still published under these names.
    const rows = [...readings.values()];
    expect(rows.some((row) => row.H?.value !== undefined && row.H.quality !== undefined && row.H.method !== undefined)).toBe(true);
    expect(rows.some((row) => row.Q?.value !== undefined)).toBe(true);
    expect(gauges.length).toBeGreaterThan(0);
  });
});
