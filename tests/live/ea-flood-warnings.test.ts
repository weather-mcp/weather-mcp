/**
 * Live Environment Agency flood warnings (`/id/floods`). Reaches the real API; run by hand:
 * `npx vitest run --project live tests/live/ea-flood-warnings.test.ts --reporter=verbose --silent=false`
 * (G175: without those flags the console lines below are hidden).
 *
 * G9: a test skips (logs and passes) only on the service's own fixed transport strings or an
 * axios transport code; anything else is rethrown, and every `expect` runs after the try/catch.
 * An empty list is a valid answer and is reported, not failed.
 *
 * The national fetch is a "national shape sample": it checks that the whole national list still
 * parses (unreadable 0, every level 1-4). It is not a positive control for a point query.
 */
import { describe, it, expect } from 'vitest';
import axios from 'axios';
import { EnvironmentAgencyService } from '../../src/services/environmentAgency.js';
import { parseEaFloods, inForceFloods, type EaFloodList } from '../../src/utils/eaFloodWarnings.js';

const SERVICE_TRANSPORT_MESSAGES: ReadonlySet<string> = new Set([
  'Environment Agency flood-monitoring request timed out',
  'Unable to connect to the Environment Agency flood-monitoring API',
  'Environment Agency flood-monitoring rate limit exceeded'
]);
const SERVICE_SERVER_ERROR = /^Environment Agency flood-monitoring server error \(status 5\d\d\)$/;
const AXIOS_TRANSPORT_CODES: ReadonlySet<string> = new Set([
  'ECONNABORTED', 'ETIMEDOUT', 'ENOTFOUND', 'ECONNREFUSED', 'ECONNRESET', 'ERR_CANCELED'
]);

function isServiceTransportFailure(err: unknown): boolean {
  return err instanceof Error && (SERVICE_TRANSPORT_MESSAGES.has(err.message) || SERVICE_SERVER_ERROR.test(err.message));
}

function isAxiosTransportFailure(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  const status = (err as { response?: { status?: unknown } } | null)?.response?.status;
  return (typeof code === 'string' && AXIOS_TRANSPORT_CODES.has(code)) ||
    (typeof status === 'number' && (status === 429 || status >= 500));
}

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
        if (!isServiceTransportFailure(err)) throw err;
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
      if (!isAxiosTransportFailure(err)) throw err;
      console.log(`Live EA floods national: skipped, transport failure (${(err as { code?: string }).code ?? 'status'})`);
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
