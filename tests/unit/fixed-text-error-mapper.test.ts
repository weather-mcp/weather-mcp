import { describe, it, expect } from 'vitest';
import {
  isAxiosLikeError,
  mapRequestFailure,
  type FixedFailureTexts
} from '../../src/utils/fixedTextErrorMapper.js';
import { CONNECTION_FAILURE_CODES } from '../../src/utils/connectionFailure.js';

const texts: FixedFailureTexts = {
  tooLarge: 'TOO_LARGE',
  redirected: 'REDIRECTED',
  status: (s: number) => 'STATUS ' + s,
  timedOut: 'TIMED_OUT',
  connect: 'CONNECT',
  unexpected: 'UNEXPECTED'
};
const noRedirect: FixedFailureTexts = { ...texts, redirected: undefined };

const OVERSIZE = 'maxContentLength size of 1000 exceeded';

function expectMessage(error: unknown, message: string, t: FixedFailureTexts = texts): void {
  const result = mapRequestFailure(error, t);
  expect(result).toBeInstanceOf(Error);
  // A plain Error, never a subclass, and no cause that could carry raw axios detail
  expect(Object.getPrototypeOf(result)).toBe(Error.prototype);
  expect(Object.hasOwn(result, 'cause')).toBe(false);
  expect(result.message).toBe(message);
}

describe('mapRequestFailure', () => {
  it('maps an oversize rejection to tooLarge', () => {
    expectMessage({ code: 'ERR_BAD_RESPONSE', message: OVERSIZE }, 'TOO_LARGE');
  });

  it('maps an oversize rejection that also carries response.status 500 to tooLarge', () => {
    expectMessage(
      { code: 'ERR_BAD_RESPONSE', message: OVERSIZE, response: { status: 500 } },
      'TOO_LARGE'
    );
  });

  it('does not treat a near-miss oversize message as oversize', () => {
    expectMessage({ code: 'ERR_BAD_RESPONSE', message: 'maxContentLen exceeded' }, 'UNEXPECTED');
    expectMessage({ code: 'ERR_OTHER', message: OVERSIZE }, 'UNEXPECTED');
  });

  it('maps a 301 to redirected when the service defines it', () => {
    expectMessage({ response: { status: 301 } }, 'REDIRECTED');
  });

  it('sends a 301 to status() when the service has no redirected text', () => {
    expectMessage({ response: { status: 301 } }, 'STATUS 301', noRedirect);
  });

  it('treats 300 as redirected when the service defines it, else as a status', () => {
    expectMessage({ response: { status: 300 } }, 'REDIRECTED');
    expectMessage({ response: { status: 300 } }, 'STATUS 300', noRedirect);
  });

  it('treats 399 as redirected and 400 as a status', () => {
    expectMessage({ response: { status: 399 } }, 'REDIRECTED');
    expectMessage({ response: { status: 400 } }, 'STATUS 400');
    expectMessage({ response: { status: 299 } }, 'STATUS 299');
  });

  it.each([403, 404, 429, 500])('hands status %i to status()', (s) => {
    expectMessage({ response: { status: s } }, 'STATUS ' + s);
  });

  it('lets a response win over a timeout code', () => {
    expectMessage({ response: { status: 500 }, code: 'ECONNABORTED' }, 'STATUS 500');
  });

  it('lets a response win over a connection code', () => {
    expectMessage({ response: { status: 500 }, code: 'ECONNREFUSED' }, 'STATUS 500');
  });

  it.each(['ECONNABORTED', 'ETIMEDOUT', 'ERR_CANCELED'])('maps %s to timedOut', (code) => {
    expectMessage({ code }, 'TIMED_OUT');
  });

  it('knows exactly seven connection failure codes', () => {
    expect(CONNECTION_FAILURE_CODES.size).toBe(7);
  });

  it('maps every shared connection failure code to connect', () => {
    for (const code of CONNECTION_FAILURE_CODES) {
      expectMessage({ code }, 'CONNECT');
    }
  });

  it('maps an unknown code to unexpected', () => {
    expectMessage({ code: 'EWHATEVER' }, 'UNEXPECTED');
  });

  it('maps an empty object to unexpected', () => {
    expectMessage({}, 'UNEXPECTED');
  });

  it('maps non-objects to unexpected', () => {
    expectMessage('boom', 'UNEXPECTED');
    expectMessage(null, 'UNEXPECTED');
    expectMessage(undefined, 'UNEXPECTED');
  });
});

describe('isAxiosLikeError', () => {
  it('accepts any non-null object', () => {
    expect(isAxiosLikeError({})).toBe(true);
  });

  it('rejects null, a string and undefined', () => {
    expect(isAxiosLikeError(null)).toBe(false);
    expect(isAxiosLikeError('x')).toBe(false);
    expect(isAxiosLikeError(undefined)).toBe(false);
  });
});
