import { describe, it, expect } from 'vitest';
import { nwsMessageTypeLabel } from '../../src/utils/nwsMessageType.js';

describe('nwsMessageTypeLabel', () => {
  it('labels Cancel as cancel', () => {
    expect(nwsMessageTypeLabel('Cancel')).toBe('cancel');
  });

  it('labels Update as update', () => {
    expect(nwsMessageTypeLabel('Update')).toBe('update');
  });

  it.each(['Alert', 'Ack', 'Error'])('gives %j no label', (value) => {
    expect(nwsMessageTypeLabel(value)).toBeUndefined();
  });

  it.each([undefined, null, 0, {}, ['Cancel']])('gives non-string %j no label', (value) => {
    expect(nwsMessageTypeLabel(value)).toBeUndefined();
  });

  it.each(['cancel', 'CANCEL', ' Cancel', 'Cancel ', 'update', 'UPDATE', ' Update'])(
    'requires the exact string, so %j has no label',
    (value) => {
      expect(nwsMessageTypeLabel(value)).toBeUndefined();
    },
  );

  it('never throws', () => {
    const hostile = { toString() { throw new Error('boom'); } };
    for (const value of [hostile, Symbol('x'), 1n, NaN, () => 'Cancel']) {
      expect(() => nwsMessageTypeLabel(value)).not.toThrow();
    }
  });
});
