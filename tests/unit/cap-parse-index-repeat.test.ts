import { describe, it, expect } from 'vitest';
import { normalizeIndexEntries } from '../../src/utils/capParse.js';

/**
 * A repeated index identifier keeps the first entry. A repeat naming a different link is a
 * document never read, so it is counted in `dropped` (G8); a repeat naming the same link loses
 * nothing and is a silent dedupe. The comparison is against the first-seen link, trimmed.
 */
const X = 'https://feed.example/cap/x.xml';
const Y = 'https://feed.example/cap/y.xml';

describe('normalizeIndexEntries — repeated identifier', () => {
  it('counts a repeat whose link differs and keeps the first entry', () => {
    expect(
      normalizeIndexEntries([
        { identifier: 'A', documentUrl: X },
        { identifier: 'A', documentUrl: Y }
      ])
    ).toEqual({
      entries: [{ identifier: 'A', documentUrl: X, published: undefined, author: undefined }],
      dropped: 1
    });
  });

  it('does not count a repeat with the same link', () => {
    expect(
      normalizeIndexEntries([
        { identifier: 'A', documentUrl: X },
        { identifier: 'A', documentUrl: X }
      ])
    ).toEqual({
      entries: [{ identifier: 'A', documentUrl: X, published: undefined, author: undefined }],
      dropped: 0
    });
  });

  it('trims the links before comparing them', () => {
    expect(
      normalizeIndexEntries([
        { identifier: 'A', documentUrl: X },
        { identifier: 'A', documentUrl: `  ${X}\n` }
      ])
    ).toEqual({
      entries: [{ identifier: 'A', documentUrl: X, published: undefined, author: undefined }],
      dropped: 0
    });
  });

  it('compares each repeat with the first-seen link (A→x, A→y, A→y counts 2)', () => {
    expect(
      normalizeIndexEntries([
        { identifier: 'A', documentUrl: X },
        { identifier: 'A', documentUrl: Y },
        { identifier: 'A', documentUrl: Y }
      ])
    ).toEqual({
      entries: [{ identifier: 'A', documentUrl: X, published: undefined, author: undefined }],
      dropped: 2
    });
  });

  it('counts a repeat with another stamp and another link', () => {
    expect(
      normalizeIndexEntries([
        { identifier: 'A', documentUrl: X, published: '2026-12-01T00:00:00Z' },
        { identifier: 'A', documentUrl: Y, published: '2026-12-02T00:00:00Z' }
      ])
    ).toEqual({
      entries: [
        { identifier: 'A', documentUrl: X, published: '2026-12-01T00:00:00Z', author: undefined }
      ],
      dropped: 1
    });
  });

  it('does not count a repeat with another stamp and the same link', () => {
    expect(
      normalizeIndexEntries([
        { identifier: 'A', documentUrl: X, published: '2026-12-01T00:00:00Z' },
        { identifier: 'A', documentUrl: X, published: '2026-12-02T00:00:00Z' }
      ])
    ).toEqual({
      entries: [
        { identifier: 'A', documentUrl: X, published: '2026-12-01T00:00:00Z', author: undefined }
      ],
      dropped: 0
    });
  });

  it('counts a missing-link entry once and keeps the later valid entry of that identifier', () => {
    expect(
      normalizeIndexEntries([
        { identifier: 'A' },
        { identifier: 'A', documentUrl: X }
      ])
    ).toEqual({
      entries: [{ identifier: 'A', documentUrl: X, published: undefined, author: undefined }],
      dropped: 1
    });
  });

  it('treats an identifier that differs only by surrounding whitespace as the same identifier', () => {
    expect(
      normalizeIndexEntries([
        { identifier: 'A', documentUrl: X },
        { identifier: ' A\t', documentUrl: Y }
      ])
    ).toEqual({
      entries: [{ identifier: 'A', documentUrl: X, published: undefined, author: undefined }],
      dropped: 1
    });
  });
});
