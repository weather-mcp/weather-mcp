/**
 * Live NOAA drought outlooks (never in `npm test`). Read with `--reporter=verbose --silent=false` (G175).
 *
 * Denver, through the service, one test for each map, so the test asserts what production parses: a word of the
 * closed list and a map in use today. A map that has stopped still answers 200, so only its dates show it
 * (G72). It says nothing about which word: each new issue can change it.
 *
 * Two requests in a normal run, four at most. It skips only on the service's own fixed transport messages (G9). The
 * map server sometimes answers HTTP 200 with an error body, and a wrong query gets the same body. So an unusable
 * answer is asked once more after a pause and is then red; and after one, a transport failure is red too, not a skip.
 * No retry of the test itself, which would start the count again (G234).
 */
import { describe, it, expect } from 'vitest';
import { isDroughtOutlookTransportFailure } from '../helpers/liveServiceTransport.js';
import { skipUnverified } from '../helpers/liveSkip.js';
import { CpcDroughtOutlookService } from '../../src/services/cpcDroughtOutlook.js';
import { isDroughtMapCurrent, type MonthlyDroughtOutlook, type SeasonalDroughtOutlook } from '../../src/utils/cpcDroughtOutlook.js';

const DENVER = [39.7392, -104.9903] as const;
/** Literals, not the module's own list. */
const WORDS = ['No_Drought', 'Persistence', 'Improvement', 'Removal', 'Development', 'Worsens'];
const WAIT_MS = 3_000;

describe('Live NOAA drought outlook, Denver', () => {
  for (const map of ['monthly', 'seasonal'] as const) it(`the ${map} map is readable and in use`, { retry: 0 }, async (ctx) => {
    const service = new CpcDroughtOutlookService();
    const ask = (): Promise<MonthlyDroughtOutlook | SeasonalDroughtOutlook> =>
      map === 'monthly' ? service.getMonthly(...DENVER) : service.getSeasonal(...DENVER);
    let answer: MonthlyDroughtOutlook | SeasonalDroughtOutlook;
    let unusable = 0;
    try {
      answer = await ask();
    } catch (err) {
      if (isDroughtOutlookTransportFailure(err)) {
        return skipUnverified(ctx, `NOAA drought outlook, ${map}: transport failure (${(err as Error).message})`);
      }
      if (!(err instanceof Error) || err.message !== `NOAA ${map} drought outlook returned an unusable response`) throw err;
      unusable = 1;
      await new Promise((resolve) => setTimeout(resolve, WAIT_MS));
      answer = await ask();
    }
    console.log(`POSITIVE CONTROL drought outlook, ${map}: ${JSON.stringify(answer)}, ${unusable} unusable answers before`);
    // Denver is far inside the mapped area, so a gap there would be a change of the map.
    expect(answer.kind).toBe('area');
    if (answer.kind !== 'area') return;
    expect(WORDS).toContain(answer.word);
    expect(isDroughtMapCurrent(answer, map, Date.now())).toBe(true);
  });
});
