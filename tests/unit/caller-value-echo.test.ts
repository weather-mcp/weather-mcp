import { describe, it, expect } from 'vitest';
import { CALLER_VALUE_ECHO_MAX_CHARS, quoteCallerValue } from '../../src/utils/validation.js';

const BS = '\\';
const UNSAFE_OUT = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/;
const hasLoneSurrogate = (s: string): boolean => !/^(?:[^\ud800-\udfff]|[\ud800-\udbff][\udc00-\udfff])*$/.test(s);

describe('quoteCallerValue', () => {
  it('caps at 64', () => {
    expect(CALLER_VALUE_ECHO_MAX_CHARS).toBe(64);
  });

  it.each([
    'nooa', 'NOAA', ' auto', '', '[object]', 'null', '123', '2024-02-30', ' 2024-07-04',
    '2024-07-04 ', 'bogus', 'nowhere', 'KJ-K', 'ABCDEFGHIJKLMNOP',
  ])('returns %j unchanged', (v) => {
    expect(quoteCallerValue(v)).toBe(v);
  });

  it('keeps exactly 64 characters without an ellipsis', () => {
    const v = 'x'.repeat(64);
    expect(quoteCallerValue(v)).toBe(v);
  });

  it('cuts 65 characters to 64 plus an ellipsis', () => {
    expect(quoteCallerValue('x'.repeat(65))).toBe('x'.repeat(64) + '\u2026');
  });

  it('bounds 5,000 characters to length 65', () => {
    expect(quoteCallerValue('x'.repeat(5000))).toHaveLength(65);
  });

  it('counts code points: 64 emoji get no ellipsis, 65 get one, never a lone surrogate', () => {
    const e = '\u{1F600}';
    const at64 = quoteCallerValue(e.repeat(64));
    expect(at64).toBe(e.repeat(64));
    expect(hasLoneSurrogate(at64)).toBe(false);
    const at65 = quoteCallerValue(e.repeat(65));
    expect(at65).toBe(e.repeat(64) + '\u2026');
    expect(hasLoneSurrogate(at65)).toBe(false);
  });

  it('escapes a trailing newline as backslash-n', () => {
    const out = quoteCallerValue('2024-07-04\n');
    expect(out).toBe('2024-07-04' + BS + 'n');
    expect(out).toHaveLength(12);
  });

  it('escapes CR LF and tab as two-character escapes', () => {
    expect(quoteCallerValue('a\r\nb')).toBe('a' + BS + 'r' + BS + 'nb');
    expect(quoteCallerValue('a\tb')).toBe('a' + BS + 'tb');
  });

  it.each([
    ['\u0000', '0000'],
    ['\u007f', '007f'],
    ['\u0085', '0085'],
    ['\u200b', '200b'],
    ['\u202e', '202e'],
    ['\u2066', '2066'],
    ['\ufeff', 'feff'],
    ['\u2028', '2028'],
    ['\u2029', '2029'],
  ])('escapes %j as a lowercase unicode escape', (ch, hex) => {
    const out = quoteCallerValue('a' + ch + 'b');
    expect(out).toBe('a' + BS + 'u' + hex + 'b');
    expect(out).not.toMatch(UNSAFE_OUT);
  });

  it('never leaves an unsafe character in the output', () => {
    const all = '\u0000\u001f\u007f\u009f\u200b\u200f\u202a\u202e\u2060\u2069\ufeff\u2028\u2029\n\r\t';
    expect(quoteCallerValue(all)).not.toMatch(UNSAFE_OUT);
  });

  it('gives the same result on two calls in a row', () => {
    const v = 'a\u202eb\nc';
    expect(quoteCallerValue(v)).toBe(quoteCallerValue(v));
    expect(quoteCallerValue(v)).toBe('a' + BS + 'u202eb' + BS + 'nc');
  });

  it('caps before escaping: 70 newlines give 64 escapes and an ellipsis', () => {
    const out = quoteCallerValue('\n'.repeat(70));
    expect(out).toBe((BS + 'n').repeat(64) + '\u2026');
  });

  it('does not trim and does not escape quotes or backslashes', () => {
    expect(quoteCallerValue('  "a" ' + BS + 'x  ')).toBe('  "a" ' + BS + 'x  ');
  });
});
