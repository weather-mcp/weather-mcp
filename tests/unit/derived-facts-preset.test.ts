import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { basicPresetNames, parseBasicPreset } from '../../scripts/lib/derived-facts.mjs';
import { PRESETS } from '../../src/config/tools.js';

const SOURCE = readFileSync(new URL('../../src/config/tools.ts', import.meta.url), 'utf8');

describe('derived-facts basic preset parse', () => {
  it('equals the declared basic preset, same names in the same order', () => {
    expect(basicPresetNames()).toEqual(PRESETS.basic);
  });

  it('parses a CRLF copy of the source the same way', () => {
    expect(parseBasicPreset(SOURCE.replace(/\r?\n/g, '\r\n'))).toEqual(PRESETS.basic);
  });

  it('throws when the block is missing', () => {
    expect(() => parseBasicPreset('export const X = 1;\n')).toThrow(/basic preset block not found/);
  });

  it('throws when the block is empty', () => {
    expect(() => parseBasicPreset('const P = {\n  basic: [\n  ],\n};\n')).toThrow(/empty/);
  });
});
