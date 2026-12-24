/**
 * `isKnownOtherCountry` (`src/utils/locationResolver.ts`): only a non-empty text that names another
 * country is a known other country. Anything else is no code, and the test never throws (G261).
 */
import { describe, it, expect } from 'vitest';
import { isKnownOtherCountry } from '../../src/utils/locationResolver.js';

describe('isKnownOtherCountry, for ca', () => {
  it.each([[undefined], [null], [''], [5], [{}], ['ca'], ['CA']])('%j is not a known other country', (code) => {
    expect(isKnownOtherCountry(code, 'ca')).toBe(false);
  });

  it.each([['us'], ['US'], [' ca ']])('%j is a known other country', (code) => {
    expect(isKnownOtherCountry(code, 'ca')).toBe(true);
  });
});
