/**
 * Live smoke test for the Copernicus EFFIS fire danger answer (GOTCHAS G9, G47, G72).
 * Never in `npm test`; run with `npm run test:live` (read it with `--reporter=verbose --silent=false`, G175).
 *
 * Every request goes through `EffisService`, so the URL is the one production builds and the body
 * is the one production parses. Seville is the positive control: northern and mountain points can be
 * `masked` in winter, so they cannot show that the feed still publishes values.
 *
 * Skips (reported skipped, with the reason as its note) only on the service's own fixed transport
 * messages. An unusable body is a failure, never a skip. Every `expect` sits after its `try/catch`.
 */
import { describe, it, expect } from 'vitest';
import { skipUnverified } from '../helpers/liveSkip.js';
import { EffisService } from '../../src/services/effis.js';
import type { EffisParsed } from '../../src/utils/effisFireDanger.js';

const SEVILLE = { latitude: 37.39, longitude: -5.99 };
const BISCAY = { latitude: 45, longitude: -5 };
/** Well past the forecast horizon, which was 8 days ahead when measured. */
const BEYOND_HORIZON_DAYS = 20;

/** The service's fixed transport messages, matched exactly (G9). */
const EFFIS_TRANSPORT_MESSAGES: ReadonlySet<string> = new Set([
  'EFFIS request timed out',
  'Unable to connect to the EFFIS service',
  'EFFIS rate limit exceeded',
]);
const EFFIS_SERVER_ERROR = /^EFFIS server error \(status 5\d\d\)$/;

function isEffisTransportFailure(err: unknown): err is Error {
  return (
    err instanceof Error &&
    (EFFIS_TRANSPORT_MESSAGES.has(err.message) || EFFIS_SERVER_ERROR.test(err.message))
  );
}

/** Today's UTC date plus `days`, as `YYYY-MM-DD`. */
function utcDate(days = 0): string {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}

describe('Live EFFIS fire danger', () => {
  it('Seville has a value for today (the control)', async (ctx) => {
    const date = utcDate();
    let parsed: EffisParsed;
    try {
      parsed = await new EffisService().getFireDanger(SEVILLE.latitude, SEVILLE.longitude, date);
    } catch (err) {
      if (!isEffisTransportFailure(err)) throw err;
      skipUnverified(ctx, `EFFIS Seville: transport failure (${err.message})`);
    }
    console.log(`EFFIS live: Seville ${date}`, JSON.stringify(parsed));
    expect(parsed.state).toBe('value');
    if (parsed.state === 'value') {
      expect(Number.isFinite(parsed.fwi)).toBe(true);
      expect(parsed.fwi).toBeGreaterThanOrEqual(0);
    }
  });

  it('open sea in the Bay of Biscay is masked', async (ctx) => {
    const date = utcDate();
    let parsed: EffisParsed;
    try {
      parsed = await new EffisService().getFireDanger(BISCAY.latitude, BISCAY.longitude, date);
    } catch (err) {
      if (!isEffisTransportFailure(err)) throw err;
      skipUnverified(ctx, `EFFIS Biscay: transport failure (${err.message})`);
    }
    console.log(`EFFIS live: Biscay ${date}`, JSON.stringify(parsed));
    expect(parsed).toEqual({ state: 'masked' });
  });

  it('a date past the forecast horizon is absent', async (ctx) => {
    const date = utcDate(BEYOND_HORIZON_DAYS);
    let parsed: EffisParsed;
    try {
      parsed = await new EffisService().getFireDanger(SEVILLE.latitude, SEVILLE.longitude, date);
    } catch (err) {
      if (!isEffisTransportFailure(err)) throw err;
      skipUnverified(ctx, `EFFIS beyond the horizon: transport failure (${err.message})`);
    }
    console.log(`EFFIS live: Seville ${date}`, JSON.stringify(parsed));
    expect(parsed).toEqual({ state: 'absent' });
  });
});
