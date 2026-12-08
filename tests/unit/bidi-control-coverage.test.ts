import { describe, it, expect } from 'vitest';

import { singleLineText, UNSAFE_TEXT_CHARS } from '../../src/utils/upstreamText.js';

// Every character the Unicode Bidi_Control property names must fall inside the shared class.
// The walk is the lock: a later Unicode that adds one turns it red until the class follows.
describe('UNSAFE_TEXT_CHARS covers every Bidi_Control character', () => {
  it('strips each code point with the Bidi_Control property', () => {
    const recorded: number[] = [];
    const missing: string[] = [];
    for (let cp = 0; cp <= 0x10ffff; cp += 1) {
      const s = String.fromCodePoint(cp);
      if (/^\p{Bidi_Control}$/u.test(s)) {
        recorded.push(cp);
        if (s.replace(UNSAFE_TEXT_CHARS, '') !== '') {
          missing.push('U+' + cp.toString(16).toUpperCase().padStart(4, '0'));
        }
      }
    }
    expect(recorded.length).toBeGreaterThanOrEqual(12);
    expect(recorded).toContain(0x061c);
    expect(recorded).toContain(0x200f);
    expect(recorded).toContain(0x2069);
    expect(missing).toEqual([]);
  });
});

describe('singleLineText and U+061C', () => {
  it('replaces the mark with a space', () => {
    expect(singleLineText('a\u061Cb')).toBe('a b');
  });

  it('returns undefined for the mark alone', () => {
    expect(singleLineText('\u061C')).toBeUndefined();
  });

  it('collapses the spaces around the mark', () => {
    expect(singleLineText('a \u061C b')).toBe('a b');
  });
});
