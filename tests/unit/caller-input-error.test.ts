import { describe, it, expect } from 'vitest';
import {
  ApiError,
  CallerInputError,
  ValidationError,
  formatErrorForUser,
} from '../../src/errors/ApiError.js';

const SOURCE_TAIL = 'Valid sources for get_forecast: auto, noaa, openmeteo.';

describe('CallerInputError', () => {
  describe('formatErrorForUser leaves the words the caller sent alone', () => {
    const codes = ['ETIMEDOUT', 'ECONNREFUSED', 'ENOTFOUND'];

    it.each(codes)('a refusal quoting "%s" renders byte for byte', (code) => {
      const message = `Invalid source "${code}". ${SOURCE_TAIL}`;
      expect(formatErrorForUser(new CallerInputError(message))).toBe(`Error: ${message}`);
    });

    it('a refusal quoting all three codes renders byte for byte', () => {
      const message = `Invalid source "ETIMEDOUT ECONNREFUSED ENOTFOUND". ${SOURCE_TAIL}`;
      expect(formatErrorForUser(new CallerInputError(message))).toBe(`Error: ${message}`);
    });
  });

  describe('control: a plain Error with the same text is still rewritten (G41)', () => {
    it.each([
      ['ETIMEDOUT', 'Connection timed out'],
      ['ECONNREFUSED', 'Connection refused'],
      ['ENOTFOUND', 'Service not found'],
    ])('%s becomes %s', (code, replacement) => {
      const message = `Invalid source "${code}". ${SOURCE_TAIL}`;
      expect(formatErrorForUser(new Error(message))).toBe(`Error: Invalid source "${replacement}". ${SOURCE_TAIL}`);
    });

    it('all three codes in one plain Error message are rewritten', () => {
      const message = `Invalid source "ETIMEDOUT ECONNREFUSED ENOTFOUND". ${SOURCE_TAIL}`;
      expect(formatErrorForUser(new Error(message))).toBe(
        `Error: Invalid source "Connection timed out Connection refused Service not found". ${SOURCE_TAIL}`
      );
    });
  });

  describe('class shape', () => {
    const error = new CallerInputError('Invalid detail: "bogus".');

    it('is an Error, not a ValidationError or an ApiError', () => {
      expect(error).toBeInstanceOf(Error);
      expect(error).toBeInstanceOf(CallerInputError);
      expect(error).not.toBeInstanceOf(ValidationError);
      expect(error).not.toBeInstanceOf(ApiError);
    });

    it('keeps the inherited name, which the dispatch log and log-privacy lock read', () => {
      expect(error.name).toBe('Error');
    });

    it('carries the message as given', () => {
      expect(error.message).toBe('Invalid detail: "bogus".');
    });
  });
});
