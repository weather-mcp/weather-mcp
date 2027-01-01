import { describe, it, expect } from 'vitest';

import {
  fenceRawText,
  joinNames,
  singleLineText,
  UNSAFE_TEXT_CHAR_CLASS,
  UNSAFE_TEXT_CHARS
} from '../../src/utils/upstreamText.js';

describe('fenceRawText', () => {
  it('uses a three-backtick fence on its own lines for text with no backtick', () => {
    expect(fenceRawText('TAF KJFK 281720Z\n  FM290000 VRB05KT')).toBe('```\nTAF KJFK 281720Z\n  FM290000 VRB05KT\n```');
  });

  it('uses a fence one longer than the longest backtick run', () => {
    expect(fenceRawText('a ``` b')).toBe('````\na ``` b\n````');
    expect(fenceRawText('x `y` ````z')).toBe('`````\nx `y` ````z\n`````');
  });

  it('keeps a single backtick run at the three-backtick floor', () => {
    expect(fenceRawText('a ` b')).toBe('```\na ` b\n```');
  });

  it('adds no blank line when the text already ends in a newline (codex-MAJOR-1)', () => {
    expect(fenceRawText('RAW')).toBe('```\nRAW\n```');
    expect(fenceRawText('RAW\n')).toBe('```\nRAW\n```');
    expect(fenceRawText('RAW\n\n')).toBe('```\nRAW\n\n```');
  });
});

describe('singleLineText', () => {
  it('collapses a newline plus a heading to one line', () => {
    expect(singleLineText('Tornado Warning\n# Heading\n')).toBe('Tornado Warning # Heading');
  });

  it('collapses a CRLF run to one space', () => {
    expect(singleLineText('a\r\n\r\nb')).toBe('a b');
  });

  it('replaces a C0 control with a space, so two words cannot join', () => {
    expect(singleLineText('foo\u0007bar')).toBe('foo bar');
  });

  it('removes a C1 control', () => {
    expect(singleLineText('foo\u0085bar')).toBe('foo bar');
  });

  it('removes a zero-width space', () => {
    expect(singleLineText('foo\u200Bbar')).toBe('foo bar');
  });

  it('removes bidi override and isolate characters', () => {
    expect(singleLineText('a\u202Eb\u2066c')).toBe('a b c');
  });

  it('keeps a backtick', () => {
    expect(singleLineText('a `b` c')).toBe('a `b` c');
  });

  it('keeps ** as written', () => {
    expect(singleLineText('**Severe** storm')).toBe('**Severe** storm');
  });

  it('leaves a CJK name unchanged', () => {
    expect(singleLineText('東京都 大雨警報')).toBe('東京都 大雨警報');
  });

  it('returns undefined for empty, blank, whitespace-only and non-string input', () => {
    expect(singleLineText('')).toBeUndefined();
    expect(singleLineText('   ')).toBeUndefined();
    expect(singleLineText('\n\t')).toBeUndefined();
    expect(singleLineText(undefined)).toBeUndefined();
    expect(singleLineText(42)).toBeUndefined();
    expect(singleLineText(null)).toBeUndefined();
  });

  it('returns undefined for a string made only of control characters', () => {
    expect(singleLineText('\u0007\u0085\u200B\u202E\uFEFF')).toBeUndefined();
  });

  it('is repeatable on the shared global regex', () => {
    expect(singleLineText('a\u0007b')).toBe('a b');
    expect(singleLineText('a\u0007b')).toBe('a b');
  });
});

describe('UNSAFE_TEXT_CHAR_CLASS', () => {
  it('has no backtick and writes its characters as escapes', () => {
    expect(UNSAFE_TEXT_CHAR_CLASS).not.toContain('`');
    expect(/^[ -~]*$/.test(UNSAFE_TEXT_CHAR_CLASS)).toBe(true);
    expect(UNSAFE_TEXT_CHARS.global).toBe(true);
  });
});

describe('joinNames', () => {
  it.each([
    [[], ''],
    [['Texel'], 'Texel'],
    [['A & B', 'R&D', 'C&D Bay', 'E &', 'F'], 'A & B; R&D; C&D Bay; E &; F'],
    // The last one has no semicolon after it
    [['A', 'B &#9989'], 'A; B &#9989']
  ])('an ordinary list is the plain join: %j', (names, text) => {
    expect(joinNames(names)).toBe(text);
  });

  it.each(['#9989', '#x2705', '#X2705', 'check', 'mu', 'amp&#9989'])('the semicolon completes no entity &%s', open => {
    const text = joinNames([`A &${open}`, 'B']);
    expect(text).not.toMatch(/&#?\w+;/);
    expect(text.replaceAll('& ', '&')).toBe(`A &${open}; B`);
  });
});
