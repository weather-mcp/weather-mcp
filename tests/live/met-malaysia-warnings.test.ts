/**
 * Live smoke test for MET Malaysia's warning list (GOTCHAS G9, G234). Never in `npm test`; run this file alone with
 * `npx vitest run --project live tests/live/met-malaysia-warnings.test.ts --reporter=verbose --silent=false`.
 *
 * One request through `MetMalaysiaWarningsService`, so it asserts what production parses: every row read, the entry on
 * tropical cyclones there, and no end of ours before the one that the English text gives. It skips on a transport failure
 * only: "not available" can mean that the address is gone, and that fails here. The source allows four requests a minute,
 * so there is no retry.
 */
import { describe, it, expect } from 'vitest';
import { skipUnverified } from '../helpers/liveSkip.js';
import { MalaysiaWarningsError, MetMalaysiaWarningsService } from '../../src/services/metMalaysiaWarnings.js';
import { malaysiaWarningsAt } from '../../src/utils/malaysiaWarnings.js';
import { endsInText } from '../helpers/malaysiaTextEnds.js';

const TRANSPORT: readonly string[] = ['timed out', 'could not connect', 'rate limit'];

describe("Live MET Malaysia warning list (api.data.gov.my)", () => {
  it('has the entry on tropical cyclones, every row read, and ends that fit the texts', { retry: 0 }, async (ctx) => {
    let list;
    try {
      list = await new MetMalaysiaWarningsService().getWarnings();
    } catch (err) {
      if (!(err instanceof MalaysiaWarningsError) || !TRANSPORT.includes(err.reason)) throw err;
      return skipUnverified(ctx, `MET Malaysia: transport failure (${err.reason})`);
    }

    const { warnings, terminations, over, doubts } = malaysiaWarningsAt(list, Date.now());
    console.log(
      `MET Malaysia: ${list.bulletins.length} bulletins, ${warnings.length} in force or announced, ${terminations.length} terminations, ${over.length} over\n` +
      warnings.map(({ bulletin, end }) => `  ${String(bulletin.headingEn)}, issued ${String(bulletin.issued)}, end ${JSON.stringify(end)}`).join('\n')
    );
    expect(doubts).toMatchObject({ unreadable: 0, trimmed: false, noCycloneRow: false, damaged: 0 });
    for (const { bulletin, end } of [...warnings, ...over.map(({ bulletin, end: past }) => ({ bulletin, end: { state: 'certain', ...past } as const }))]) {
      const { latestMs, unread } = endsInText(String(bulletin.textEn));
      if (unread.length > 0) {
        console.log(`  ${String(bulletin.headingEn)}: not compared: ${JSON.stringify(unread)}`);
      }
      if (end.state === 'certain' && latestMs !== undefined) {
        // Our own reader would set `ms` from the text, so it must not have had to
        expect(end, String(bulletin.headingEn)).not.toHaveProperty('textSays');
        expect(end.ms, String(bulletin.headingEn)).toBeGreaterThanOrEqual(latestMs);
      }
    }
  });
});
