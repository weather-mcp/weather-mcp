/**
 * Live smoke test for USDA NRCS SNOTEL (GOTCHAS G9). Never in `npm test`; run with
 * `npm run test:live`. Skips (logs and passes) only on the service's own fixed
 * transport texts; anything else is rethrown.
 */
import { describe, it, expect } from 'vitest';
import { SnotelService } from '../../src/services/snotel.js';
import { inSnotelSupersetBox } from '../../src/utils/snowpack.js';

const TRANSPORT_TEXTS: ReadonlySet<string> = new Set([
  'SNOTEL request timed out',
  'Unable to connect to SNOTEL',
  'SNOTEL is not available'
]);

function isTransport(err: unknown): boolean {
  return err instanceof Error && TRANSPORT_TEXTS.has(err.message);
}

describe('Live SNOTEL', () => {
  it('the site list parses with no trim and every site is inside the superset box', async () => {
    const service = new SnotelService();
    try {
      const list = await service.getStations();
      expect(list.trimmed).toBe(false);
      expect(list.stations.length).toBeGreaterThan(500);
      const outside = list.stations
        .filter((s) => !inSnotelSupersetBox(s.latitude, s.longitude))
        .map((s) => s.triplet);
      expect(outside).toEqual([]);
      console.warn(`SNOTEL live positive control: ${list.stations.length} sites, 0 outside the box`);
    } catch (err) {
      if (!isTransport(err)) throw err;
      console.warn('SNOTEL live: transport failure, skipped');
    }
  });

  it('Copper Mountain data parses a WTEQ element in inches', async () => {
    const service = new SnotelService();
    try {
      const data = await service.getSiteData('415:CO:SNTL');
      expect(data).toBeDefined();
      expect(data!.unknownUnit).toBe(false);
      expect(data!.swe).toBeDefined();
      expect(Number.isFinite(data!.swe!.value)).toBe(true);
      console.warn(`SNOTEL live positive control: Copper Mountain SWE ${data!.swe!.value} in on ${data!.swe!.date}`);
    } catch (err) {
      if (!isTransport(err)) throw err;
      console.warn('SNOTEL live: transport failure, skipped');
    }
  });
});
