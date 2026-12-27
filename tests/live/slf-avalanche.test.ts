/**
 * Live smoke test for SLF's avalanche bulletin (GOTCHAS G9, G234). Never in `npm test`; run this file alone with
 * `npx vitest run --project live tests/live/slf-avalanche.test.ts --reporter=verbose --silent=false`.
 *
 * One request through `SlfBulletinService`, so it asserts what production parses: over 100 regions, every one of them
 * read, each with a level and a validity or with neither. In summer no region has a level, which is right. It skips on
 * a transport failure only: "not available" can mean that the version in the address is gone, and that fails here.
 * SLF asks for little load, so there is no retry.
 */
import { describe, it, expect } from 'vitest';
import { skipUnverified } from '../helpers/liveSkip.js';
import { SlfBulletinError, SlfBulletinService } from '../../src/services/slfBulletin.js';

const TRANSPORT: readonly string[] = ['timed out', 'could not connect', 'rate limit'];

describe("Live SLF avalanche bulletin (aws.slf.ch)", () => {
  it('has over 100 regions, all of them read', { retry: 0 }, async (ctx) => {
    let list;
    try {
      list = await new SlfBulletinService().getBulletin();
    } catch (err) {
      if (!(err instanceof SlfBulletinError) || !TRANSPORT.includes(err.reason)) throw err;
      return skipUnverified(ctx, `SLF: transport failure (${err.reason})`);
    }

    const readings = list.entries.map(({ reading }) => reading);
    const rated = readings.flatMap((reading) => (reading.state === 'rated' ? [reading] : []));
    console.log(
      rated.length === 0
        ? `SLF: ${readings.length} regions, none with a level (no bulletin in force, as in summer)`
        : `SLF: ${rated.length} of ${readings.length} regions with a level, valid until ${new Date(rated[0].endMs).toISOString()}`
    );
    expect(readings.length).toBeGreaterThan(100);
    expect(list).toMatchObject({ whole: true, trimmed: false });
    expect(rated.filter(({ mayBeHigher }) => mayBeHigher)).toEqual([]);
    if (rated.length > 0) expect(list.boundariesMs.length).toBeGreaterThan(0);
  });
});
