import { describe, it, expect } from 'vitest';
import { SpcService } from '../../src/services/spc.js';
import { selectNearbyReports } from '../../src/utils/stormReports.js';

/**
 * Live SPC storm reports (never in `npm test`). Read with
 * `--reporter=verbose --silent=false` (G175) and require the POSITIVE CONTROL line.
 * Skips only on the service's own fixed transport strings; rethrows everything else (G9).
 */
const TRANSPORT = new Set([
  'SPC storm reports request timed out',
  'Unable to connect to the SPC',
  'SPC storm reports are not available'
]);

function isTransport(err: unknown): boolean {
  return err instanceof Error && TRANSPORT.has(err.message);
}

describe('Live SPC storm reports', () => {
  const spc = new SpcService();

  it('parses the real 2025-04-02 file and lists the Nevada, MO tornado', async () => {
    let result;
    try {
      result = await spc.getStormReports('2025-04-02');
    } catch (err) {
      if (!isTransport(err)) throw err;
      console.warn(`Live SPC storm reports: transport failure, skipped (${(err as Error).message})`);
      return;
    }
    expect(result).toBeDefined();
    expect(result.status).toBe('published');
    if (result.status !== 'published') return;
    const kinds = new Set(result.file.reports.map((r) => r.kind));
    expect(kinds).toEqual(new Set(['tornado', 'wind', 'hail']));
    const { listed } = selectNearbyReports(result.file, 37.8392, -94.3547, { distance: 'mi' } as never);
    const nevada = listed.find((r) => r.kind === 'tornado' && r.location === 'Nevada');
    expect(nevada).toBeDefined();
    expect(nevada!.distanceKm).toBeLessThan(1.6);
    console.log(
      `Live SPC storm reports POSITIVE CONTROL: ${result.file.reports.length} reports parsed, Nevada MO tornado at ${nevada!.distanceKm.toFixed(2)} km`
    );
  });

  it('answers not-published for a 2010 date', async () => {
    let result;
    try {
      result = await spc.getStormReports('2010-06-01');
    } catch (err) {
      if (!isTransport(err)) throw err;
      console.warn(`Live SPC storm reports: transport failure, skipped (${(err as Error).message})`);
      return;
    }
    expect(result).toEqual({ status: 'not-published' });
    console.log('Live SPC storm reports NOT-PUBLISHED CONTROL: 2010-06-01 answered 404');
  });
});
