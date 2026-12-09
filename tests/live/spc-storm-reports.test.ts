import { describe, it, expect } from 'vitest';
import { isSpcTransportFailure } from '../helpers/liveServiceTransport.js';
import { skipUnverified } from '../helpers/liveSkip.js';
import { SpcService } from '../../src/services/spc.js';
import { selectNearbyReports } from '../../src/utils/stormReports.js';

/**
 * Live SPC storm reports (never in `npm test`). Read with
 * `--reporter=verbose --silent=false` (G175) and require the POSITIVE CONTROL line.
 * Skips only on `isSpcTransportFailure` (`tests/helpers/liveServiceTransport.ts`); rethrows everything else (G9).
 */

describe('Live SPC storm reports', () => {
  const spc = new SpcService();

  it('parses the real 2025-04-02 file and lists the Nevada, MO tornado', async (ctx) => {
    let result;
    try {
      result = await spc.getStormReports('2025-04-02');
    } catch (err) {
      if (!isSpcTransportFailure(err)) throw err;
      skipUnverified(ctx, `SPC storm reports 2025-04-02: transport failure (${(err as Error).message})`);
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

  it('answers not-published for a 2010 date', async (ctx) => {
    let result;
    try {
      result = await spc.getStormReports('2010-06-01');
    } catch (err) {
      if (!isSpcTransportFailure(err)) throw err;
      skipUnverified(ctx, `SPC storm reports 2010-06-01: transport failure (${(err as Error).message})`);
    }
    expect(result).toEqual({ status: 'not-published' });
    console.log('Live SPC storm reports NOT-PUBLISHED CONTROL: 2010-06-01 answered 404');
  });
});
