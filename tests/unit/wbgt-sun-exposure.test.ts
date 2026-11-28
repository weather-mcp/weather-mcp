import { describe, it, expect } from 'vitest';
import { wbgtSunExposure } from '../../src/utils/thermalStress.js';

type Tri = boolean | null;

describe('wbgtSunExposure', () => {
  const rows: Array<[Tri, Tri, 'night' | 'overcast' | null]> = [
    [false, true, 'night'], // night wins over overcast (precedence)
    [false, false, 'night'],
    [false, null, 'night'],
    [true, true, 'overcast'],
    [true, false, null],
    [true, null, null],
    [null, true, 'overcast'], // known overcast needs no sun reading
    [null, false, null],
    [null, null, null],
  ];

  it.each(rows)('sunUp=%s overcast=%s -> %s', (sunUp, overcast, expected) => {
    expect(wbgtSunExposure({ sunUp, overcast })).toBe(expected);
  });
});
