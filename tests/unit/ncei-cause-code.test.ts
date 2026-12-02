/**
 * The NCEI mapper keeps the checked transport code as `causeCode` on the
 * ServiceUnavailableError it throws, and chains nothing else from the axios
 * error: its text and config can carry request details — the URL, and the
 * `token` request header that carries the CDO token. The synthetic error text
 * below carries both, so the assertions catch either leaking.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { mockUse, mockCreate } = vi.hoisted(() => {
  const mockUse = vi.fn();
  const mockCreate = vi.fn((...config: [Record<string, unknown>?]) => {
    void config;
    return {
      get: vi.fn(),
      defaults: { headers: { common: {} as Record<string, string> } },
      interceptors: { response: { use: mockUse } }
    };
  });
  return { mockUse, mockCreate };
});

vi.mock('axios', () => ({ default: { create: mockCreate } }));

import { NCEIService } from '../../src/services/ncei.js';
import { ServiceUnavailableError } from '../../src/errors/ApiError.js';

const FIXTURE_TOKEN = 'tk-ncei-hyg-7731';
const REQUEST_TEXT = `GET https://www.ncei.noaa.gov/cdo-web/api/v2/data (header token: ${FIXTURE_TOKEN})`;

type Interceptor = (error: unknown) => Promise<never>;

beforeEach(() => {
  mockUse.mockClear();
});

async function mapped(code: string): Promise<ServiceUnavailableError> {
  new NCEIService({ token: FIXTURE_TOKEN });
  const onRejected = mockUse.mock.calls[mockUse.mock.calls.length - 1][1] as Interceptor;
  const axiosShaped = Object.assign(new Error(`${code} ${REQUEST_TEXT}`), { code });
  return onRejected(axiosShaped).then(
    () => { throw new Error('expected a rejection'); },
    (error: unknown) => error as ServiceUnavailableError
  );
}

describe('NCEI mapper keeps the transport code as causeCode', () => {
  it.each([
    ['ECONNABORTED', 'Request timed out'],
    ['ETIMEDOUT', 'Request timed out'],
    ['ECONNREFUSED', 'Unable to connect to NCEI API']
  ])('%s -> causeCode, same user message, no axios text', async (code, userMessage) => {
    const error = await mapped(code);
    expect(error).toBeInstanceOf(ServiceUnavailableError);
    expect(error.causeCode).toBe(code);
    expect(error.userMessage).toBe(userMessage);
    const everything = `${error.message}\n${error.userMessage}\n${error.stack ?? ''}`;
    expect(everything).not.toContain(FIXTURE_TOKEN);
    expect(everything).not.toContain('ncei.noaa.gov');
    expect(everything).not.toContain('https://');
  });
});
