import { isConnectionFailureCode } from './connectionFailure.js';

/**
 * The shape of an axios failure that the mapper reads. Structural on purpose:
 * unit tests mock axios down to `default.create`, and several reject with plain
 * objects. This module imports nothing from `axios`.
 */
export interface AxiosLikeError {
  response?: { status: number; data?: unknown };
  code?: string;
  message?: string;
}

export function isAxiosLikeError(error: unknown): error is AxiosLikeError {
  return typeof error === 'object' && error !== null;
}

/** One service's fixed texts. No text is ever taken from the error itself. */
export interface FixedFailureTexts {
  tooLarge: string;
  redirected?: string;                 // absent → a 3xx goes to status()
  status: (status: number) => string;  // every other response status, the service's own rules
  timedOut: string;
  connect: string;
  unexpected: string;                  // the fallthrough
}

/**
 * Map a request failure to a fixed-text plain Error. Branch order is fixed:
 * oversize, response, timeout, connection, fallthrough. No `cause`, no logging.
 */
export function mapRequestFailure(error: unknown, texts: FixedFailureTexts): Error {
  if (isAxiosLikeError(error)) {
    // Before `response`: an oversize rejection carries no response.
    if (error.code === 'ERR_BAD_RESPONSE' && /maxContentLength/.test(error.message ?? '')) {
      return new Error(texts.tooLarge);
    }
    if (error.response) {
      const status = error.response.status;
      if (texts.redirected !== undefined && status >= 300 && status < 400) {
        return new Error(texts.redirected);
      }
      return new Error(texts.status(status));
    }
    // G138: timeouts first; the shared connection set excludes them.
    if (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT' || error.code === 'ERR_CANCELED') {
      return new Error(texts.timedOut);
    }
    if (isConnectionFailureCode(error.code)) {
      return new Error(texts.connect);
    }
  }
  return new Error(texts.unexpected);
}
