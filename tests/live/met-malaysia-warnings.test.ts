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

const TRANSPORT: readonly string[] = ['timed out', 'could not connect', 'rate limit'];

/** The last "until [6:00 PM; ]Friday, 16 October 2026" of a text; without an hour, the start of that day. */
function untilMs(text: unknown): number | undefined {
  const found = [...String(text).matchAll(/until\s+(?:(\d{1,2}):(\d{2})\s*([AP])M[;,]?\s*)?(?:on\s+)?(?:\w+day,?\s+)?(\d{1,2}\s+\w+\s+\d{4})/gi)];
  const ends = found.map(([, hour, minute, half, date]) => {
    const hours = hour === undefined ? 0 : (Number(hour) % 12) + (half.toUpperCase() === 'P' ? 12 : 0);
    return Date.parse(`${date} 00:00 GMT+0800`) + (hours * 60 + Number(minute ?? 0)) * 60_000;
  });
  return ends.length > 0 ? Math.max(...ends) : undefined;
}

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
    expect(doubts).toMatchObject({ unreadable: 0, trimmed: false, noCycloneRow: false });
    const ends = [
      ...warnings.flatMap(({ bulletin, end }) => (end.state === 'certain' ? [{ bulletin, ms: end.ms }] : [])),
      ...over.map(({ bulletin, end }) => ({ bulletin, ms: end.ms }))
    ];
    for (const { bulletin, ms } of ends) {
      expect(ms, String(bulletin.headingEn)).toBeGreaterThanOrEqual(untilMs(bulletin.textEn) ?? -Infinity);
    }
  });
});
