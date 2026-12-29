/**
 * Why an answer of NVE could not be read, in the six fixed words that the avalanche, landslide and flood sections print.
 * SLF's avalanche service (`slfBulletin.ts`) and the regional ones (`regionalAvalanche.ts`) use the same six,
 * and so does MET Malaysia's warning list (`metMalaysiaWarnings.ts`).
 * Pure: a request failure goes in and one word comes out, never a text of the error itself.
 */

import { mapRequestFailure } from './fixedTextErrorMapper.js';

export type NveFailureReason =
  | 'timed out'
  | 'could not connect'
  | 'too large'
  | 'rate limit'
  | 'not available'
  | 'unreadable answer';

export function nveFailureReason(error: unknown): NveFailureReason {
  const texts = {
    tooLarge: 'too large',
    timedOut: 'timed out',
    connect: 'could not connect',
    unexpected: 'not available'
  } as const satisfies Record<string, NveFailureReason>;
  // The mapper decides the branch and gives back one of the texts it was handed.
  return mapRequestFailure(error, {
    ...texts,
    status: code => (code === 429 ? 'rate limit' : 'not available') satisfies NveFailureReason
  }).message as NveFailureReason;
}
