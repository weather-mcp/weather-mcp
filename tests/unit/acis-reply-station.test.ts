import { describe, it, expect } from 'vitest';
import { assertReplyStation } from '../../src/services/acis.js';

const reply = (sids: unknown): unknown => ({ meta: { sids } });

describe('assertReplyStation', () => {
  it('accepts an exact match', () => {
    expect(() => assertReplyStation(reply(['14819 1', 'USW00014819 6']), 'USW00014819 6')).not.toThrow();
  });

  it('ignores the type suffix on both sides', () => {
    expect(() => assertReplyStation(reply(['DCAthr 3']), 'DCAthr 9')).not.toThrow();
    expect(() => assertReplyStation(reply(['DCAthr']), 'DCAthr 9')).not.toThrow();
  });

  it('rejects with the fixed text and no sid', () => {
    expect(() => assertReplyStation(reply(['999999 2']), 'USW00014819')).toThrow(/^ACIS station mismatch$/);
  });

  it('rejects an empty array', () => {
    expect(() => assertReplyStation(reply([]), 'X 1')).toThrow('ACIS station mismatch');
  });

  it('ignores non-string entries', () => {
    expect(() => assertReplyStation(reply([42, null]), 'X')).toThrow('ACIS station mismatch');
    expect(() => assertReplyStation(reply([42, 'X 1']), 'X')).not.toThrow();
  });

  it('splits on the first space only', () => {
    expect(() => assertReplyStation(reply(['A B C']), 'A')).not.toThrow();
    expect(() => assertReplyStation(reply(['AB C']), 'A')).toThrow('ACIS station mismatch');
  });

  it.each([
    ['null', null],
    ['a string', 'text'],
    ['an array', []],
    ['no meta', {}],
    ['meta null', { meta: null }],
    ['meta an array', { meta: [] }],
    ['sids a string', { meta: { sids: 'Z 1' } }],
    ['sids an object', { meta: { sids: { a: 'Z 1' } } }]
  ])('accepts unreadable shape: %s', (_name, data) => {
    expect(() => assertReplyStation(data, 'X 1')).not.toThrow();
  });
});

describe('assertReplyStation empty requested id', () => {
  it('refuses an empty requested sid against an empty entry', () => {
    expect(() => assertReplyStation(reply(['']), '')).toThrow(/^ACIS station mismatch$/);
  });

  it('refuses a requested sid with a leading space (empty id part)', () => {
    expect(() => assertReplyStation(reply(['']), ' X')).toThrow(/^ACIS station mismatch$/);
    expect(() => assertReplyStation(reply([' Y']), ' X')).toThrow(/^ACIS station mismatch$/);
  });

  it('still accepts an unreadable shape for an empty requested sid', () => {
    expect(() => assertReplyStation({}, '')).not.toThrow();
    expect(() => assertReplyStation({ meta: { sids: 'x' } }, '')).not.toThrow();
  });
});
