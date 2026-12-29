/**
 * AINEVA's two files in the evening through the real client with its real deadline (src/services/regionalAvalanche.ts). Only
 * the transport under the deadline is false, so a file can hang and no test reaches the network.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AxiosAdapter, AxiosResponse, InternalAxiosRequestConfig } from 'axios';

const { transport } = vi.hoisted(() => ({ transport: { answer: undefined as undefined | ((url: string) => Promise<unknown>) } }));
vi.mock('axios', async importOriginal => {
  const actual = await importOriginal<typeof import('axios')>();
  const { withRequestDeadline } = await import('../../src/utils/httpDeadline.js');
  const create = (config?: Record<string, unknown>) => actual.default.create({
    ...config,
    adapter: withRequestDeadline((async (request: InternalAxiosRequestConfig) =>
      ({ status: 200, statusText: '', headers: {}, config: request, data: await transport.answer!(request.url!) }) as AxiosResponse) as AxiosAdapter)
  });
  return { ...actual, default: Object.assign(Object.create(null), actual.default, { create }) };
});

import { RegionalAvalancheService } from '../../src/services/regionalAvalanche.js';
import { logger } from '../../src/utils/logger.js';
import { ITALY_EVENING, recordedCaaml } from '../helpers/regionalAvalancheFixture.js';

const never = () => new Promise<never>(() => undefined);
const isLatest = (url: string): boolean => url.includes('/latest/');

beforeEach(() => {
  vi.useFakeTimers({ now: ITALY_EVENING });
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a file that hangs', () => {
  it("is given up after 3 seconds when it is today's, and the latest one is the answer", async () => {
    transport.answer = async url => (isLatest(url) ? recordedCaaml('venetoLatest') : never());
    let list: unknown;
    const pending = new RegionalAvalancheService().getBulletin('IT-34').then(value => { list = value; });
    await vi.advanceTimersByTimeAsync(2_999);
    expect(list).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(list).toMatchObject({ todayUnread: 'timed out', whole: true });
  });

  it('is waited for as long as before when it is the latest one', async () => {
    transport.answer = never;
    let failure: unknown;
    const pending = new RegionalAvalancheService({ timeout: 20_000 }).getBulletin('IT-34').catch((error: unknown) => { failure = error; });
    await vi.advanceTimersByTimeAsync(19_999);
    expect(failure).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(failure).toMatchObject({ reason: 'timed out' });
  });
});
