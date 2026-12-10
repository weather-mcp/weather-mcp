import { describe, it, expect } from 'vitest';
import { oneLine } from '../../src/utils/stormReports.js';
import { parseEnsoStatus } from '../../src/utils/ensoStatus.js';
import { UNSAFE_TEXT_CHAR_CLASS } from '../../src/utils/upstreamText.js';

const c = (code: number): string => String.fromCharCode(code);
const ZWSP = c(0x200b);
const RLO = c(0x202e);
const ALM = c(0x061c);
const LRI = c(0x2066);
const PDI = c(0x2069);
const BOM = c(0xfeff);

function page(synopsis: string): string {
  return `<html><body><p><strong>ENSO Alert System Status:</strong> Not Active</p>
<p><b>Synopsis:</b> ${synopsis}</p>
<p>Next paragraph.</p></body></html>`;
}

function synopsisOf(text: string): string | undefined {
  const parsed = parseEnsoStatus(page(text));
  if ('reason' in parsed) throw new Error(`unexpected reason ${parsed.reason}`);
  return parsed.synopsis;
}

describe('oneLine folds the shared unsafe class', () => {
  it('folds zero-width and bidi characters to one space', () => {
    expect(oneLine(`a${ZWSP}b`, 50)).toBe('a b');
    expect(oneLine(`a${RLO}b`, 50)).toBe('a b');
    expect(oneLine(`a${ALM}b`, 50)).toBe('a b');
    expect(oneLine(`a${LRI}b${PDI}c`, 50)).toBe('a b c');
    expect(oneLine(`${BOM}x`, 50)).toBe('x');
    expect(oneLine(`a ${ZWSP} b`, 50)).toBe('a b');
    expect(oneLine(`${ZWSP}${RLO}${BOM}`, 50)).toBe('');
  });

  it('cuts the folded string and does not re-trim', () => {
    expect(oneLine(`ab${ZWSP}cd`, 4)).toBe('ab …');
  });

  it('keeps plain text unchanged', () => {
    // A lowercase s, a double space and a no-break space: a regex that lost the
    // backslash of its \s would fold the s and keep the runs (codex-m1).
    expect(oneLine(`gusts  to 60 mph${String.fromCharCode(0xa0)}near s`, 50)).toBe('gusts to 60 mph near s');
  });
});

describe('ENSO synopsis removes the shared unsafe class', () => {
  it('removes zero-width and bidi characters', () => {
    expect(synopsisOf(`El${ZWSP} Ni${RLO}no strong`)).toBe('El Nino strong');
  });

  it('leaves a plain synopsis as it was', () => {
    expect(synopsisOf('El Nino continues')).toBe('El Nino continues');
  });
});

describe('every character of the shared class, both cleaners', () => {
  const member = new RegExp(`^[${UNSAFE_TEXT_CHAR_CLASS}]$`);
  const chars: string[] = [];
  for (let code = 0; code <= 0xffff; code++) {
    if (member.test(c(code))) chars.push(c(code));
  }

  it('selects a real list (positive control)', () => {
    expect(chars.length).toBeGreaterThanOrEqual(70);
    expect(chars).toContain(c(0x200b));
    expect(chars).toContain(c(0x202e));
    expect(chars).toContain(c(0x061c));
  });

  it('oneLine leaves none of them', () => {
    const left = chars.filter((ch) => oneLine(`a${ch}b`, 50).includes(ch));
    expect(left.map((ch) => ch.charCodeAt(0).toString(16))).toEqual([]);
  });

  it('the ENSO synopsis leaves none of them', () => {
    // A whitespace member is folded to a space by the page-to-text step first;
    // every other member is removed, U+FEFF included (JS \s, but not whitespace).
    // An absent synopsis fails (codex-M2).
    const wrong = chars.filter((ch) => {
      const expected = /[^\S\uFEFF]/.test(ch) ? 'a b' : 'ab';
      return synopsisOf(`a${ch}b`) !== expected;
    });
    expect(wrong.map((ch) => ch.charCodeAt(0).toString(16))).toEqual([]);
  });
});
