/**
 * Live smoke test for the US Drought Monitor and Census county lookup (GOTCHAS G9).
 * Never in `npm test`; run with `npm run test:live`. Skips (logs and passes) only on
 * the service's own fixed transport texts; anything else is rethrown.
 */
import { describe, it, expect } from 'vitest';
import { UsdmService } from '../../src/services/usdm.js';
import { parseUsdmCountyRows } from '../../src/utils/droughtMonitor.js';

const TRANSPORT_TEXTS: ReadonlySet<string> = new Set([
  'Census county lookup request timed out',
  'Unable to connect to Census county lookup',
  'Census county lookup is not available',
  'US Drought Monitor request timed out',
  'Unable to connect to US Drought Monitor',
  'US Drought Monitor is not available'
]);

function isTransport(err: unknown): boolean {
  return err instanceof Error && TRANSPORT_TEXTS.has(err.message);
}

describe('Live US Drought Monitor', () => {
  it('Cook County type 1 returns rows the parser accepts', async () => {
    const service = new UsdmService();
    let rows: Awaited<ReturnType<UsdmService['getCountyRows']>> | undefined;
    try {
      rows = await service.getCountyRows('17031', Date.now());
    } catch (err) {
      if (!isTransport(err)) throw err;
      console.warn('USDM live: transport failure, skipped');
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
      if (!isTransport(err)) throw err;
      console.warn('Census live: transport failure, skipped');
    }
    if (chicago !== undefined) expect(chicago).toBe('17031');
    if (toronto !== undefined) expect(toronto).toBeNull();
  });
});
