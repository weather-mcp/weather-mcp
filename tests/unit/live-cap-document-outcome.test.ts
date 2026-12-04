/**
 * Locks the verdict in `tests/helpers/liveCapDocumentOutcome.ts` (the national CAP live document
 * smoke). Every row writes its input in full; the helper has no defaults (G95).
 */

import { describe, it, expect } from 'vitest';
import { capDocumentSmokeVerdict } from '../helpers/liveCapDocumentOutcome.js';

describe('capDocumentSmokeVerdict', () => {
  it('is missing when the field is absent', () => {
    expect(capDocumentSmokeVerdict(undefined)).toBe('missing');
  });

  it('fails when every document is unusable', () => {
    expect(capDocumentSmokeVerdict({ loaded: 0, unusable: 3, unreachable: 0, unsettled: 0 })).toBe('fail-all-unusable');
  });

  it('is transport when every document is unreachable', () => {
    expect(capDocumentSmokeVerdict({ loaded: 0, unusable: 0, unreachable: 3, unsettled: 0 })).toBe('transport');
  });

  it('is transport when unusable documents mix with an unreachable one', () => {
    expect(capDocumentSmokeVerdict({ loaded: 0, unusable: 2, unreachable: 1, unsettled: 0 })).toBe('transport');
  });

  it('is transport when unusable documents mix with an unsettled one', () => {
    expect(capDocumentSmokeVerdict({ loaded: 0, unusable: 2, unreachable: 0, unsettled: 1 })).toBe('transport');
  });

  it('is transport when only unsettled documents remain', () => {
    expect(capDocumentSmokeVerdict({ loaded: 0, unusable: 0, unreachable: 0, unsettled: 2 })).toBe('transport');
  });

  it('passes an honest empty index', () => {
    expect(capDocumentSmokeVerdict({ loaded: 0, unusable: 0, unreachable: 0, unsettled: 0 })).toBe('pass');
  });

  it('passes a mixed refresh with some documents loaded', () => {
    expect(capDocumentSmokeVerdict({ loaded: 1, unusable: 5, unreachable: 0, unsettled: 0 })).toBe('pass');
  });

  it('passes when everything loaded', () => {
    expect(capDocumentSmokeVerdict({ loaded: 4, unusable: 0, unreachable: 0, unsettled: 0 })).toBe('pass');
  });
});
