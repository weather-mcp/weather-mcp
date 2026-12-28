/**
 * Live smoke test for the avalanche bulletins of Austria, South Tyrol and Trentino (GOTCHAS G9, G234). Never in
 * `npm test`; run this file alone with
 * `npx vitest run --project live tests/live/regional-avalanche.test.ts --reporter=verbose --silent=false`.
 *
 * One request for each of the eight files through `RegionalAvalancheService`, so it asserts what production parses: the
 * file is whole, and it names no region of its service that the committed outlines lack. **A new number fails here: then
 * run `npm run generate:avalanche-regions`.** It skips on a transport failure only. Whether a service takes its file away
 * in summer is not known, so "not available" fails and a person looks. There is no retry.
 */
import { describe, it, expect } from 'vitest';
import { skipUnverified } from '../helpers/liveSkip.js';
import { RegionalAvalancheError, RegionalAvalancheService } from '../../src/services/regionalAvalanche.js';
import { AVALANCHE_SERVICES, isReadService } from '../../src/utils/regionalAvalanche.js';

const TRANSPORT: readonly string[] = ['timed out', 'could not connect', 'rate limit'];

describe('Live avalanche bulletins of Austria, South Tyrol and Trentino', () => {
  it.for(AVALANCHE_SERVICES.filter(isReadService))('$area ($id) is read whole, with known regions', { retry: 0 }, async ({ id, area }, ctx) => {
    let list;
    try {
      list = await new RegionalAvalancheService().getBulletin(id);
    } catch (err) {
      if (!(err instanceof RegionalAvalancheError) || !TRANSPORT.includes(err.reason)) throw err;
      return skipUnverified(ctx, `${id}: transport failure (${err.reason})`);
    }
    const levels = list.bulletins.flatMap(one => (one.state === 'rated' ? one.levels : []));
    const regions = list.bulletins.flatMap(({ regionIds }) => regionIds);
    console.log(
      `${area}: ${list.bulletins.length} bulletins for ${regions.length} regions, highest level ${Math.max(0, ...levels.map(({ level }) => level))}, ` +
      `ends ${list.boundariesMs.map(ms => new Date(ms).toISOString()).join(', ')}`
    );
    expect(list).toMatchObject({ whole: true, trimmed: false, unknownRegion: false });
    expect(list.bulletins.filter(one => one.state === 'rated' && one.mayBeHigher)).toEqual([]);
    expect(new Set(regions).size).toBe(regions.length);
  });
});
