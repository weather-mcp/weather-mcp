/**
 * Live smoke test for NVE's landslide warnings (GOTCHAS G9, G234). Never in `npm test`; run this file alone with
 * `npx vitest run --project live tests/live/nve-landslide.test.ts --reporter=verbose --silent=false`.
 *
 * Two requests through `LandslideWarningsService`, for dates that are past, so the answer does not depend on the
 * weather of the day: the feed of 23 to 26 October 2025 and one of its two documents. It skips on a transport failure
 * only. A deleted version of the interface answers with a status ("not available"), and that fails here.
 */
import { describe, it, expect } from 'vitest';
import { skipUnverified } from '../helpers/liveSkip.js';
import { LandslideWarningsError, LandslideWarningsService } from '../../src/services/landslideWarnings.js';
import { groupLandslides } from '../../src/utils/landslideWarnings.js';

const TRANSPORT: readonly string[] = ['timed out', 'could not connect', 'rate limit'];
const ORANGE = '2.49.0.1.578.1.251024151227.584701';

describe('Live NVE landslide warnings (api01.nve.no)', () => {
  it('has the two warnings of 24 October 2025, one of them orange over Dokka', { retry: 0 }, async (ctx) => {
    const service = new LandslideWarningsService();
    let feed, document;
    try {
      feed = await service.getFeed({ from: '2025-10-23', to: '2025-10-26' });
      document = await service.getDocument({ identifier: ORANGE });
    } catch (err) {
      if (!(err instanceof LandslideWarningsError) || !TRANSPORT.includes(err.reason)) throw err;
      return skipUnverified(ctx, `NVE: transport failure (${err.reason})`);
    }
    console.log(`NVE live: ${feed.items.map(({ title }) => title).join(' | ')}`);
    expect(feed.items.map(({ identifier }) => identifier)).toContain(ORANGE);
    expect(feed.items).toHaveLength(2);
    if (document === 'notCounted') throw new Error('the document is not a warning');
    expect(document).toMatchObject({ colour: 'orange', outlineComplete: true, norwegianOnly: false });
    // Both languages are there: `norwegianOnly` alone says nothing about a missing Norwegian block.
    expect(document.descriptionNorwegian).toMatch(/\S/);
    expect(groupLandslides([document], 60.835, 10.071, 5).over).toHaveLength(1);
  });
});
