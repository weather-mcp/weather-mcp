/**
 * Locks the verdict in `tests/helpers/liveCapDocumentOutcome.ts` (the national CAP live document
 * smoke). Every row writes its input in full, `unavailableCount` included; the helper has no
 * defaults (G95).
 */

import { describe, it, expect } from 'vitest';
import { capDocumentSmokeVerdict } from '../helpers/liveCapDocumentOutcome.js';

describe('capDocumentSmokeVerdict', () => {
  it('is missing when the field is absent', () => {
    expect(capDocumentSmokeVerdict(undefined, 0)).toBe('missing');
  });

  it('fails when every document is unusable', () => {
    expect(
      capDocumentSmokeVerdict({ loaded: 0, unusable: 3, refused: 0, unreachable: 0, unsettled: 0 }, 3)
    ).toBe('fail-all-unusable');
  });

  it('fails when every document was refused with a 404', () => {
    expect(
      capDocumentSmokeVerdict({ loaded: 0, unusable: 0, refused: 2, unreachable: 0, unsettled: 0 }, 2)
    ).toBe('fail-all-unusable');
  });

  it('fails when refused documents mix with unusable ones', () => {
    expect(
      capDocumentSmokeVerdict({ loaded: 0, unusable: 1, refused: 1, unreachable: 0, unsettled: 0 }, 2)
    ).toBe('fail-all-unusable');
  });

  it('fails when every index entry was dropped before the document stage', () => {
    expect(
      capDocumentSmokeVerdict({ loaded: 0, unusable: 0, refused: 0, unreachable: 0, unsettled: 0 }, 3)
    ).toBe('fail-index-dropped');
  });

  it('is transport when every document is unreachable', () => {
    expect(
      capDocumentSmokeVerdict({ loaded: 0, unusable: 0, refused: 0, unreachable: 3, unsettled: 0 }, 3)
    ).toBe('transport');
  });

  it('is transport when refused documents mix with an unreachable one', () => {
    expect(
      capDocumentSmokeVerdict({ loaded: 0, unusable: 0, refused: 2, unreachable: 1, unsettled: 0 }, 3)
    ).toBe('transport');
  });

  it('is transport when unusable documents mix with an unreachable one', () => {
    expect(
      capDocumentSmokeVerdict({ loaded: 0, unusable: 2, refused: 0, unreachable: 1, unsettled: 0 }, 3)
    ).toBe('transport');
  });

  it('is transport when unusable documents mix with an unsettled one', () => {
    expect(
      capDocumentSmokeVerdict({ loaded: 0, unusable: 2, refused: 0, unreachable: 0, unsettled: 1 }, 3)
    ).toBe('transport');
  });

  it('is transport when only unsettled documents remain', () => {
    expect(
      capDocumentSmokeVerdict({ loaded: 0, unusable: 0, refused: 0, unreachable: 0, unsettled: 2 }, 2)
    ).toBe('transport');
  });

  it('passes an honest empty index', () => {
    expect(
      capDocumentSmokeVerdict({ loaded: 0, unusable: 0, refused: 0, unreachable: 0, unsettled: 0 }, 0)
    ).toBe('pass');
  });

  it('passes a mixed refresh with some documents loaded', () => {
    expect(
      capDocumentSmokeVerdict({ loaded: 1, unusable: 5, refused: 2, unreachable: 0, unsettled: 0 }, 8)
    ).toBe('pass');
  });

  it('passes when everything loaded', () => {
    expect(
      capDocumentSmokeVerdict({ loaded: 4, unusable: 0, refused: 0, unreachable: 0, unsettled: 0 }, 0)
    ).toBe('pass');
  });
});
