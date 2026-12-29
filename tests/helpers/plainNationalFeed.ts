/**
 * For tests of rules that hold on every national CAP feed and use the Philippine one as an example: the entry
 * without `withholdAllClear` and `scopeEmptyAnswerToFeed`, so a full and empty list gives the usual ✅ again
 * and a test can show what takes it away. What the shipped entry says is in `national-cap-philippines-feed.test.ts`.
 */
import { afterEach, beforeEach } from 'vitest';
import { NATIONAL_CAP_FEEDS } from '../../src/services/nationalCap.js';

/** Call it once at the top of a file or in a `describe`. */
export function usePlainPhilippineFeed(): void {
  const shipped = NATIONAL_CAP_FEEDS.ph;
  beforeEach(() => {
    const plain = { ...shipped };
    delete plain.withholdAllClear;
    delete plain.scopeEmptyAnswerToFeed;
    (NATIONAL_CAP_FEEDS as Record<string, typeof shipped>).ph = plain;
  });
  afterEach(() => {
    (NATIONAL_CAP_FEEDS as Record<string, typeof shipped>).ph = shipped;
  });
}
