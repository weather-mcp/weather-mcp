/**
 * Live control: each region's boxes lie inside that region's keyless FIRMS file.
 *
 * **This file makes live network calls** and runs only under `npm run test:live`. It needs no key.
 *
 * `pickRegionFile` reads a regional file in place of `Global` when one of the region's boxes holds
 * the search circle. NASA does not publish the edges of the files, so a box that reaches past its
 * file would hide fires with no sign. Here every `Global` row inside a region's boxes must also be
 * in that region's file.
 *
 * The files are made at different times (G168), so only the rows that both should hold are compared
 * (`rowsToCompare`). A region with no row to compare is printed as not tested, never as good.
 *
 * Skipped as unverified (G9) only for a transport failure, after every answered leg is asserted,
 * or when no region had a row to compare. `retry: 0`: a second attempt must not hide a missing row.
 */

import { describe, it, expect } from 'vitest';
import { FIRMSService } from '../../src/services/firms.js';
import { FIRMS_PRODUCTS } from '../../src/utils/firmsProducts.js';
import { REGION_DEFINITIONS } from '../../src/utils/firmsHotspots.js';
import type { FIRMSDetection, FIRMSProduct } from '../../src/types/firms.js';
import { isFirmsTransportFailure } from '../helpers/liveServiceTransport.js';
import { skipUnverified } from '../helpers/liveSkip.js';
import { rowsToCompare } from '../helpers/firmsRegionCoverage.js';

const REGIONS_AT_ONCE = 3;

const rowKey = (d: FIRMSDetection): string => `${d.latitude},${d.longitude},${d.acquiredAt}`;

describe('FIRMS regional files hold every row of their boxes (live)', () => {
  it.for(FIRMS_PRODUCTS.map((product): [string, FIRMSProduct] => [product.displayName, product]))(
    '%s',
    { timeout: 180_000, retry: 0 },
    async ([name, product], ctx) => {
      const service = new FIRMSService({ mapKey: '' });
      const unverified: string[] = [];
      const read = async (file: Parameters<FIRMSService['getDetectionsByRegion']>[0]) => {
        try {
          return await service.getDetectionsByRegion(file, product);
        } catch (error) {
          if (!isFirmsTransportFailure(error)) throw error;
          unverified.push(`${name} ${file}: no answer`);
          return undefined;
        }
      };

      const global = await read('Global');
      if (!global) skipUnverified(ctx, unverified.join('; '));

      let compared = 0;
      const missing: string[] = [];
      for (let i = 0; i < REGION_DEFINITIONS.length; i += REGIONS_AT_ONCE) {
        const group = REGION_DEFINITIONS.slice(i, i + REGIONS_AT_ONCE);
        const files = await Promise.all(group.map((region) => read(region.file)));
        group.forEach((region, g) => {
          const regional = files[g];
          if (!regional) return;
          const rows = rowsToCompare(region, global, regional);
          const held = new Set(regional.detections.map(rowKey));
          const absent = rows.filter((d) => !held.has(rowKey(d)));
          compared += rows.length;
          missing.push(...absent.map((d) => `${region.file}: ${rowKey(d)}`));
          console.log(
            `${name} ${region.file}: ${rows.length === 0 ? 'not tested, no rows' : `${rows.length} compared, ${absent.length} missing`}`
          );
        });
      }

      expect(missing.slice(0, 10), `${missing.length} Global rows are not in their regional file`).toEqual([]);
      if (unverified.length > 0) skipUnverified(ctx, unverified.join('; '));
      if (compared === 0) skipUnverified(ctx, `${name}: no region had a row to compare`);
    }
  );
});
