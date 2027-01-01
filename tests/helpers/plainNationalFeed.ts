/**
 * For tests of rules that hold on every national CAP feed and use one as an example: its entry without
 * `withholdAllClear` and `scopeEmptyAnswerToFeed`, so a full and empty list gives the usual ✅ again and a test
 * can show what takes it away. What the shipped entry says is in the test file of its country.
 */
import { afterEach, beforeEach } from 'vitest';
import { NATIONAL_CAP_FEEDS } from '../../src/services/nationalCap.js';

/** The shipped entry of `code` without the two fields. */
export function plainEntry(code: string): (typeof NATIONAL_CAP_FEEDS)[string] {
  const plain = { ...NATIONAL_CAP_FEEDS[code] };
  delete plain.withholdAllClear;
  delete plain.scopeEmptyAnswerToFeed;
  return plain;
}

/** Call it once at the top of a file or in a `describe`. */
export function usePlainFeeds(...codes: string[]): void {
  const shipped = Object.fromEntries(codes.map(code => [code, NATIONAL_CAP_FEEDS[code]]));
  const feeds = NATIONAL_CAP_FEEDS as Record<string, (typeof shipped)[string]>;
  beforeEach(() => {
    for (const code of codes) feeds[code] = plainEntry(code);
  });
  afterEach(() => {
    Object.assign(feeds, shipped);
  });
}

export const usePlainPhilippineFeed = (): void => usePlainFeeds('ph');
