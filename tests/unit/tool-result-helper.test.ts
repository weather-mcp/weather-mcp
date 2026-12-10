/**
 * The shared `textOf` test helper (`tests/helpers/toolResult.ts`) joins every block's `text`
 * with '\n'. The 53 importers pass single-block content only, so none of them can tell this
 * join from first-block extraction or a filter. These cases pin the separator and the
 * block-with-no-`text` rule (`join` renders `undefined` as empty).
 */

import { describe, it, expect } from 'vitest';
import { textOf } from '../helpers/toolResult.js';

describe('textOf', () => {
  it('returns an empty string for empty content', () => {
    expect(textOf({ content: [] })).toBe('');
  });

  it('returns the text of one text block', () => {
    expect(textOf({ content: [{ type: 'text', text: 'a' }] })).toBe('a');
  });

  it('joins two text blocks with a newline', () => {
    expect(
      textOf({ content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] })
    ).toBe('a\nb');
  });

  it('keeps an empty line for a block with no text between two text blocks', () => {
    expect(
      textOf({
        content: [{ type: 'text', text: 'a' }, { type: 'image' }, { type: 'text', text: 'b' }]
      })
    ).toBe('a\n\nb');
  });

  it('returns an empty string for a lone block with no text', () => {
    expect(textOf({ content: [{ type: 'image' }] })).toBe('');
  });
});
