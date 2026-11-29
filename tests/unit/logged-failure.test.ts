import { describe, it, expect } from 'vitest';
import { markLogged, wasLogged } from '../../src/utils/loggedFailure.js';
import { ServiceUnavailableError } from '../../src/errors/ApiError.js';

describe('loggedFailure', () => {
  it('reads false for an unmarked error', () => {
    expect(wasLogged(new Error('x'))).toBe(false);
  });

  it('reads true after markLogged', () => {
    const e = new Error('x');
    markLogged(e);
    expect(wasLogged(e)).toBe(true);
  });

  it('tracks identity, not value', () => {
    const a = new Error('same');
    const b = new Error('same');
    markLogged(a);
    expect(wasLogged(b)).toBe(false);
  });

  it('ignores non-objects without throwing', () => {
    for (const v of [undefined, null, 'text', 42]) {
      expect(() => markLogged(v)).not.toThrow();
      expect(wasLogged(v)).toBe(false);
    }
  });

  it('leaves the error unchanged', () => {
    const e = new Error('boom');
    const keys = Object.keys(e);
    const json = JSON.stringify(e);
    markLogged(e);
    expect(Object.keys(e)).toEqual(keys);
    expect(JSON.stringify(e)).toBe(json);
    expect(e.message).toBe('boom');
  });

  it('marks an ApiError subclass instance', () => {
    const e = new ServiceUnavailableError('NOAA', 'down');
    markLogged(e);
    expect(wasLogged(e)).toBe(true);
  });
});
