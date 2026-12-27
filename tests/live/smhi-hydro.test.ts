/**
 * Live SMHI river flow, the national file (never in `npm test`). Read with `--reporter=verbose --silent=false` (G175).
 *
 * One request through the service, so the test asserts what production parses. A parsed file alone does not prove
 * that the feed still moves, so at least one station must also have a reading that the section would show at that
 * station's own place. No exact value and no fixed station: any station can be silent.
 *
 * It skips only on the service's own fixed transport messages (G9). No retry of the test (G234): the request is
 * counted.
 */
import { describe, it, expect } from 'vitest';
import { skipUnverified } from '../helpers/liveSkip.js';
import { SmhiHydroService } from '../../src/services/smhiHydro.js';
import { selectSmhiFlowStations, type SmhiFlowStation } from '../../src/utils/smhiFlow.js';

const TRANSPORT_MESSAGES: ReadonlySet<string> = new Set([
  'SMHI river flow request timed out',
  'Unable to connect to the SMHI river flow service',
  'SMHI river flow returned status 429'
]);
const SERVER_ERROR = /^SMHI river flow returned status 5\d\d$/;

describe('Live SMHI river flow', () => {
  it('the national file, and recent readings that the section would show', { retry: 0 }, async (ctx) => {
    const started = performance.now();
    let stations: SmhiFlowStation[];
    try {
      stations = await new SmhiHydroService().getLatestFlow();
    } catch (err) {
      const message = err instanceof Error ? err.message : '';
      if (!TRANSPORT_MESSAGES.has(message) && !SERVER_ERROR.test(message)) throw err;
      skipUnverified(ctx, `SMHI river flow: transport failure (${message})`);
    }
    const ms = Math.round(performance.now() - started);
    const now = Date.now();
    const shown = stations.filter(({ id, latitude, longitude }) =>
      selectSmhiFlowStations(stations, latitude, longitude, 6, now).some((reading) => reading.id === id)
    );
    const letters = [...new Set(stations.flatMap(({ rows }) => rows.map(({ letter }) => letter)))];
    console.log(
      `POSITIVE CONTROL SMHI river flow: ${stations.length} stations in ${ms} ms, ${shown.length} with a reading to show, ` +
        `letters ${JSON.stringify(letters)}, one of them ${JSON.stringify(shown[0])}`
    );
    expect(stations.length).toBeGreaterThan(100);
    expect(shown.length).toBeGreaterThan(0);
    expect(stations.some(({ basin, basinKm2 }) => basin !== null && basinKm2 !== null)).toBe(true);
  });
});
