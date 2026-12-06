/**
 * Live Environment Agency flood warnings (`/id/floods`). Reaches the real API; run by hand:
 * `npx vitest run --project live tests/live/ea-flood-warnings.test.ts --reporter=verbose --silent=false`
 * (G175: without those flags the console lines below are hidden).
 *
 * G9: a test skips (logs and passes) only on `isEnvironmentAgencyFloodTransportFailure` (the service)
 * or `isDirectAxiosTransportFailure` (the direct national request), both in
 * `tests/helpers/liveServiceTransport.ts`; anything else is rethrown, and every `expect` runs after the try/catch.
 * An empty list is a valid answer and is reported, not failed.
 *
 * The national fetch is a "national shape sample": it checks that the whole national list still
 * parses (unreadable 0, every level 1-4). It is not a positive control for a point query.
 */
import { describe, it, expect } from 'vitest';
import axios from 'axios';
import {
  isDirectAxiosTransportFailure,
  isEnvironmentAgencyFloodTransportFailure
} from '../helpers/liveServiceTransport.js';
import { EnvironmentAgencyService } from '../../src/services/environmentAgency.js';
import { parseEaFloods, inForceFloods, type EaFloodList } from '../../src/utils/eaFloodWarnings.js';

const POINTS: ReadonlyArray<[string, number, number]> = [
  ['London', 51.5074, -0.1278],
  ['Tetbury', 51.638, -2.159]
];

function summarise(list: EaFloodList): string {
  const unknown = list.items.filter(i => i.level === 'unknown').length;
  return `${list.items.length} item(s), ${inForceFloods(list).length} in force, ${unknown} unknown-level, ${list.unreadable} unreadable`;
}

describe('Live Environment Agency flood warnings', () => {
  for (const [name, lat, lon] of POINTS) {
    it(`getFloodWarnings resolves to a list at ${name}`, async () => {
      const service = new EnvironmentAgencyService();
      let list: EaFloodList | undefined;
      try {
        list = await service.getFloodWarnings(lat, lon);
      } catch (err) {
        if (!isEnvironmentAgencyFloodTransportFailure(err)) throw err;
        console.log(`Live EA floods ${name}: skipped, transport failure (${(err as Error).message})`);
      }
      if (list !== undefined) {
        console.log(`Live EA floods ${name}: ${summarise(list)}`);
        expect(Array.isArray(list.items)).toBe(true);
        expect(list.unreadable).toBe(0);
        for (const item of list.items) {
          expect([1, 2, 3, 4]).toContain(item.level);
        }
      }
    }, 60_000);
  }

  it('national shape sample: the whole /id/floods list parses, unreadable 0, every level 1-4', async () => {
    let list: EaFloodList | undefined;
    try {
      const response = await axios.get('https://environment.data.gov.uk/flood-monitoring/id/floods', {
        timeout: 30_000,
        maxRedirects: 0,
        headers: { Accept: 'application/json' }
      });
      list = parseEaFloods(response.data);
    } catch (err) {
      if (!isDirectAxiosTransportFailure(err)) throw err;
      const e = err as { response?: { status?: number }; code?: string; message?: string };
      console.log(
        `Live EA floods national: skipped, transport failure (${e.response?.status ?? e.code ?? 'no code'}): ${e.message ?? ''}`
      );
    }
    if (list !== undefined) {
      console.log(`Live EA floods national shape sample: ${summarise(list)}`);
      expect(list.unreadable).toBe(0);
      for (const item of list.items) {
        expect([1, 2, 3, 4]).toContain(item.level);
      }
    }
  }, 60_000);
});
