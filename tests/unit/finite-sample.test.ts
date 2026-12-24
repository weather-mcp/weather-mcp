import { describe, it, expect } from 'vitest';
import { finiteOrNull, finiteSampleAt } from '../../src/utils/finiteSample.js';

describe('finiteOrNull', () => {
  it.each([0, 1.5, -273.15, Number.MAX_VALUE, -Number.MAX_VALUE, Number.MIN_VALUE])('keeps the finite value %d', (value) => {
    expect(finiteOrNull(value)).toBe(value);
  });

  it('keeps -0 as -0', () => {
    expect(Object.is(finiteOrNull(-0), -0)).toBe(true);
  });

  it.each([Infinity, -Infinity, NaN])('maps %d to null', (value) => {
    expect(finiteOrNull(value)).toBeNull();
  });
});

describe('finiteSampleAt', () => {
  const series = [1.5, null, NaN, -4];

  it('returns a finite sample', () => {
    expect(finiteSampleAt(series, 0)).toBe(1.5);
    expect(finiteSampleAt(series, 3)).toBe(-4);
  });

  it('reads JSON null and NaN as no sample', () => {
    expect(finiteSampleAt(series, 1)).toBeUndefined();
    expect(finiteSampleAt(series, 2)).toBeUndefined();
  });

  it('reads an index past the end and a missing series as no sample', () => {
    expect(finiteSampleAt(series, 4)).toBeUndefined();
    expect(finiteSampleAt(undefined, 0)).toBeUndefined();
  });

  it.each<[string, unknown]>([
    ['an object with numeric keys', { 0: 0.41 }],
    ['an array-like object', { length: 1, 0: 0.41 }],
    ['a string', '5'],
  ])('reads %s as no sample', (_name, notAList) => {
    expect(finiteSampleAt(notAList as (number | null)[], 0)).toBeUndefined();
  });
});
