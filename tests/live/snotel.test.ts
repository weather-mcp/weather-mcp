/**
 * Live smoke test for USDA NRCS SNOTEL (GOTCHAS G9). Never in `npm test`; run with
 * `npm run test:live`. Skips (logs and passes) only on `isSnotelTransportFailure`
 * (`tests/helpers/liveServiceTransport.ts`); anything else is rethrown.
 */
import { describe, it, expect } from 'vitest';
import { isSnotelTransportFailure } from '../helpers/liveServiceTransport.js';
import { SnotelService } from '../../src/services/snotel.js';
import { inSnotelSupersetBox } from '../../src/utils/snowpack.js';

describe('Live SNOTEL', () => {
  it('the site list parses with no trim and every site is inside the superset box', async () => {
    const service = new SnotelService();
    let list: Awaited<ReturnType<SnotelService['getStations']>> | undefined;
    try {
      list = await service.getStations();
    } catch (err) {
      if (!isSnotelTransportFailure(err)) throw err;
      console.warn('SNOTEL live: transport failure, skipped:', (err as Error).message);
    }
    if (list !== undefined) {
      expect(list.trimmed).toBe(false);
      expect(list.stations.length).toBeGreaterThan(500);
      const outside = list.stations
        .filter((s) => !inSnotelSupersetBox(s.latitude, s.longitude))
        .map((s) => s.triplet);
      expect(outside).toEqual([]);
      console.warn(`SNOTEL live positive control: ${list.stations.length} sites, 0 outside the box`);
    }
  });

  it('Copper Mountain data parses a WTEQ element in inches', async () => {
    const service = new SnotelService();
    let data: Awaited<ReturnType<SnotelService['getSiteData']>> | undefined;
    let answered = false;
    try {
      data = await service.getSiteData('415:CO:SNTL');
      answered = true;
    } catch (err) {
      if (!isSnotelTransportFailure(err)) throw err;
      console.warn('SNOTEL live: transport failure, skipped:', (err as Error).message);
    }
    if (answered) {
      expect(data).toBeDefined();
      expect(data!.unknownUnit).toBe(false);
      expect(data!.swe).toBeDefined();
      expect(Number.isFinite(data!.swe!.value)).toBe(true);
      console.warn(`SNOTEL live positive control: Copper Mountain SWE ${data!.swe!.value} in on ${data!.swe!.date}`);
    }
  });
});
