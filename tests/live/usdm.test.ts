/**
 * Live smoke test for the US Drought Monitor and Census county lookup (GOTCHAS G9).
 * Never in `npm test`; run with `npm run test:live`. Skips (logs and passes) only on
 * `isUsdmTransportFailure` (`tests/helpers/liveServiceTransport.ts`); anything else is rethrown.
 */
import { describe, it, expect } from 'vitest';
import { isUsdmTransportFailure } from '../helpers/liveServiceTransport.js';
import { UsdmService } from '../../src/services/usdm.js';
import { parseUsdmCountyRows } from '../../src/utils/droughtMonitor.js';

describe('Live US Drought Monitor', () => {
  it('Cook County type 1 returns rows the parser accepts', async () => {
    const service = new UsdmService();
    let rows: Awaited<ReturnType<UsdmService['getCountyRows']>> | undefined;
    try {
      rows = await service.getCountyRows('17031', Date.now());
    } catch (err) {
      if (!isUsdmTransportFailure(err)) throw err;
      console.warn('USDM live: transport failure, skipped:', (err as Error).message);
    }
    if (rows !== undefined) {
      expect(rows.length).toBeGreaterThan(0);
      expect(parseUsdmCountyRows(JSON.stringify(rows))).toHaveLength(rows.length);
      expect(rows[0]!.fips).toBe('17031');
    }
  });

  it('Chicago resolves to 17031 and Toronto to null', async () => {
    const service = new UsdmService();
    let chicago: string | null | undefined;
    let toronto: string | null | undefined;
    try {
      chicago = await service.getCountyFips(41.8781, -87.6298);
      toronto = await service.getCountyFips(43.6532, -79.3832);
    } catch (err) {
      if (!isUsdmTransportFailure(err)) throw err;
      console.warn('Census live: transport failure, skipped:', (err as Error).message);
    }
    if (chicago !== undefined) expect(chicago).toBe('17031');
    if (toronto !== undefined) expect(toronto).toBeNull();
  });
});
