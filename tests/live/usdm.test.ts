/**
 * Live smoke test for the US Drought Monitor and Census county lookup (GOTCHAS G9).
 * Never in `npm test`; run with `npm run test:live`. Skips (reported skipped, with a note) only on
 * `isUsdmTransportFailure` (`tests/helpers/liveServiceTransport.ts`); anything else is rethrown.
 */
import { describe, it, expect } from 'vitest';
import { isUsdmTransportFailure } from '../helpers/liveServiceTransport.js';
import { skipUnverified } from '../helpers/liveSkip.js';
import { UsdmService } from '../../src/services/usdm.js';
import { parseUsdmCountyRows } from '../../src/utils/droughtMonitor.js';

describe('Live US Drought Monitor', () => {
  it('Cook County type 1 returns rows the parser accepts', async (ctx) => {
    const service = new UsdmService();
    let rows: Awaited<ReturnType<UsdmService['getCountyRows']>>;
    try {
      rows = await service.getCountyRows('17031', Date.now());
    } catch (err) {
      if (!isUsdmTransportFailure(err)) throw err;
      skipUnverified(ctx, `USDM Cook County rows: transport failure (${(err as Error).message})`);
    }
    expect(rows.length).toBeGreaterThan(0);
    expect(parseUsdmCountyRows(JSON.stringify(rows))).toHaveLength(rows.length);
    expect(rows[0]!.fips).toBe('17031');
  });

  it('Chicago resolves to 17031 and Toronto to null', async (ctx) => {
    const service = new UsdmService();
    // Two independent Census calls (D3): each is asserted when it answered, then the test skips
    // naming the ones that did not.
    const unverified: string[] = [];
    let chicago: string | null | undefined;
    let toronto: string | null | undefined;
    try {
      chicago = await service.getCountyFips(41.8781, -87.6298);
    } catch (err) {
      if (!isUsdmTransportFailure(err)) throw err;
      unverified.push(`Census Chicago: transport failure (${(err as Error).message})`);
    }
    try {
      toronto = await service.getCountyFips(43.6532, -79.3832);
    } catch (err) {
      if (!isUsdmTransportFailure(err)) throw err;
      unverified.push(`Census Toronto: transport failure (${(err as Error).message})`);
    }
    if (chicago !== undefined) expect(chicago).toBe('17031');
    if (toronto !== undefined) expect(toronto).toBeNull();
    if (unverified.length > 0) skipUnverified(ctx, unverified.join('; '));
  });
});
