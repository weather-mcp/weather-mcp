/**
 * Live smoke test for the avalanche bulletins of Austria and Italy (GOTCHAS G9, G234). Never in
 * `npm test`; run this file alone with
 * `npx vitest run --project live tests/live/regional-avalanche.test.ts --reporter=verbose --silent=false`.
 *
 * One request for each of the thirteen files, and in the evening in Italy one more for each of AINEVA's five, through
 * `RegionalAvalancheService`, so it asserts what production parses: the file is whole, and it names no region of its
 * service that the committed outlines lack. **A new number fails here: then run `npm run generate:avalanche-regions`.** It
 * skips on a transport failure only. Whether a service takes its file away in summer is not known, so "not available"
 * fails and a person looks. There is no retry.
 *
 * AINEVA's file of today is an address that its open-data page does not name. So a reason that is no transport failure
 * fails here too.
 */
import { describe, it, expect } from 'vitest';
import { skipUnverified } from '../helpers/liveSkip.js';
import { RegionalAvalancheError, RegionalAvalancheService } from '../../src/services/regionalAvalanche.js';
import { AVALANCHE_SERVICES, isReadService } from '../../src/utils/regionalAvalanche.js';

const TRANSPORT: readonly string[] = ['timed out', 'could not connect', 'rate limit'];

describe('Live avalanche bulletins of Austria and Italy', () => {
  it.for(AVALANCHE_SERVICES.filter(isReadService))('$area ($id) is read whole, with known regions', { retry: 0 }, async ({ id, area }, ctx) => {
    let list;
    try {
      list = await new RegionalAvalancheService().getBulletin(id);
    } catch (err) {
      if (!(err instanceof RegionalAvalancheError) || !TRANSPORT.includes(err.reason)) throw err;
      return skipUnverified(ctx, `${id}: transport failure (${err.reason})`);
    }
    for (const [name, one] of [['the file in force', list], ['the next one', list.next]] as const) {
      if (one === undefined) continue;
      const levels = one.bulletins.flatMap(row => (row.state === 'rated' ? row.levels : []));
      const regions = one.bulletins.flatMap(({ regionIds }) => regionIds);
      console.log(
        `${area}, ${name}: ${one.bulletins.length} bulletins for ${regions.length} regions, ${regions.length - new Set(regions).size} of them twice, ` +
        `highest level ${Math.max(0, ...levels.map(({ level }) => level))}, ends ${one.boundariesMs.map(ms => new Date(ms).toISOString()).join(', ')}`
      );
      expect(one).toMatchObject({ whole: true, trimmed: false, unknownRegion: false });
      expect(one.bulletins.filter(row => row.state === 'rated' && row.mayBeHigher)).toEqual([]);
    }
    if (list.todayUnread !== undefined) {
      expect(TRANSPORT).toContain(list.todayUnread);
      return skipUnverified(ctx, `${id}: today's file, transport failure (${list.todayUnread})`);
    }
  });
});
