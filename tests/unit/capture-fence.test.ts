/**
 * The fence length for an example capture (scripts/lib/captureFence.mjs). Same rule as
 * fenceRawText with a floor of 4, so every capture already in examples/ is unchanged (G192).
 */

import { describe, it, expect } from 'vitest';
import { captureFence } from '../../scripts/lib/captureFence.mjs';

describe('captureFence', () => {
  it('floors at 4 for empty text and text with no backtick', () => {
    expect(captureFence('')).toBe('````');
    expect(captureFence('no ticks')).toBe('````');
  });

  it('is 4 for a run of 3', () => {
    expect(captureFence('a ``` b')).toBe('````');
  });

  it('is 5 for a run of 4', () => {
    expect(captureFence('a ```` b')).toBe('`````');
  });

  it('is 8 for runs of 2 and 7 in one text', () => {
    expect(captureFence('`` and ``````` end')).toBe('````````');
  });

  it('is longer than every run in the text', () => {
    for (const text of ['`', '``', '```', '````', '`````', 'x`` y ````` z ``']) {
      const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((r) => r.length));
      expect(captureFence(text).length).toBeGreaterThan(longest);
    }
  });
});
