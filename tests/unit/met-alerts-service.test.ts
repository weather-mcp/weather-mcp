/**
 * MET Norway's MetAlerts client (src/services/metAlerts.ts): one list, how long it is held, and a fixed
 * error for every failure. `axios.create` is mocked, so the request options are seen and no test reaches
 * the network. The injected clock (freshness) and the system clock (the cache) are moved together.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { mockGet, mockCreate } = vi.hoisted(() => {
  const get = vi.fn();
  return { mockGet: get, mockCreate: vi.fn<(config: Record<string, unknown>) => { get: typeof get }>(() => ({ get })) };
});
vi.mock('axios', () => ({ default: { create: mockCreate } }));

import { MetAlertsService, METALERTS_MAX_RESPONSE_BYTES } from '../../src/services/metAlerts.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';
import { recordedMetAlertsBody } from '../helpers/metAlertsFixture.js';

const START = Date.parse('2026-12-25T21:38:01Z');
const MINUTE = 60_000;
const LIST_TIME = 'Fri, 25 Dec 2026 21:37:29 GMT';

const failure = (reason: string): string =>
  `MET Norway's warning list could not be read (${reason}). This is not an all-clear. Official warnings: https://www.yr.no/en/weather-warnings`;

const feature = (area: string): object => ({ properties: { area, awareness_level: '2; yellow; Moderate' }, geometry: null });

/** An answer sent now; `minutes` is how far `Expires` lies after `Date`. */
function answer(data: unknown, { status = 200, minutes = 1, lastModified = LIST_TIME }: { status?: number; minutes?: number; lastModified?: string | null } = {}): object {
  return {
    status,
    data,
    headers: {
      date: new Date(Date.now()).toUTCString(),
      expires: new Date(Date.now() + minutes * MINUTE).toUTCString(),
      ...(lastModified === null ? {} : { 'last-modified': lastModified })
    }
  };
}
const list = (...names: string[]): object => ({ lastChange: '2026-12-25T21:37:29+00:00', features: names.map(feature) });

const wait = (minutes: number): void => {
  vi.setSystemTime(Date.now() + minutes * MINUTE);
};
const service = (): MetAlertsService => new MetAlertsService({ now: () => Date.now() });
const names = async (from: MetAlertsService): Promise<unknown[]> => (await from.getWarnings()).entries.map(entry => entry.area);

const enabled = CacheConfig.enabled;
const setCaching = (on: boolean): void => {
  (CacheConfig as { enabled: boolean }).enabled = on;
};

beforeEach(() => {
  vi.useFakeTimers({ now: START });
  mockGet.mockReset();
  mockCreate.mockClear();
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  setCaching(enabled);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('the request', () => {
  it('names the client with a contact link, sends no coordinate, and is bounded', async () => {
    mockGet.mockResolvedValue(answer(list()));
    await service().getWarnings();
    expect(mockGet.mock.calls).toEqual([
      ['https://api.met.no/weatherapi/metalerts/2.0/current.json', { params: { lang: 'en' } }]
    ]);
    const config = mockCreate.mock.calls[0][0] as { headers: Record<string, string>; validateStatus: (status: number) => boolean };
    expect(config.headers['User-Agent']).toMatch(/^weather-mcp\/\S+ \(\+https:\/\/github\.com\/weather-mcp\/weather-mcp\)$/);
    expect(config).toMatchObject({ maxRedirects: 0, maxContentLength: 4 * 1024 * 1024 });
    expect(METALERTS_MAX_RESPONSE_BYTES).toBe(4 * 1024 * 1024);
    expect([200, 304, 301, 403, 500].map(status => config.validateStatus(status))).toEqual([true, true, false, false, false]);
  });

  it('two calls at once make one request', async () => {
    mockGet.mockResolvedValue(answer(list('A4')));
    const one = service();
    expect(await Promise.all([names(one), names(one)])).toEqual([['A4'], ['A4']]);
    expect(mockGet).toHaveBeenCalledTimes(1);
  });
});

describe('how long a list is held', () => {
  it.each([true, false])('5 minutes, with caching %s', async caching => {
    setCaching(caching);
    mockGet.mockImplementation(async () => answer(list('A4')));
    const one = service();
    await names(one);
    wait(4.9);
    expect(await names(one)).toEqual(['A4']);
    expect(mockGet).toHaveBeenCalledTimes(1);
    wait(0.2);
    await names(one);
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it.each([true, false])('until a later Expires, with caching %s', async caching => {
    setCaching(caching);
    mockGet.mockImplementation(async () => answer(list('A4'), { minutes: 20 }));
    const one = service();
    await names(one);
    wait(19);
    await names(one);
    expect(mockGet).toHaveBeenCalledTimes(1);
    wait(2);
    await names(one);
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('30 minutes at most, whatever Expires says', async () => {
    mockGet.mockImplementation(async () => answer(list('A4'), { minutes: 24 * 60 }));
    const one = service();
    await names(one);
    wait(29);
    await names(one);
    expect(mockGet).toHaveBeenCalledTimes(1);
    wait(2);
    await names(one);
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('an empty list is held too', async () => {
    mockGet.mockResolvedValue(answer(list()));
    const one = service();
    expect([await names(one), await names(one)]).toEqual([[], []]);
    expect(mockGet).toHaveBeenCalledTimes(1);
  });
});

describe('a conditional request', () => {
  it('sends Last-Modified back as it came, and a 304 renews the list with its own time', async () => {
    mockGet.mockResolvedValueOnce(answer(list('A4')));
    const one = service();
    await names(one);
    wait(6);
    mockGet.mockResolvedValueOnce(answer('', { status: 304 }));
    expect(await one.getWarnings()).toMatchObject({ entries: [{ area: 'A4' }], updated: '2026-12-25T21:37:29+00:00' });
    expect(mockGet.mock.calls[1][1]).toEqual({ params: { lang: 'en' }, headers: { 'If-Modified-Since': LIST_TIME } });

    wait(4);
    expect(await names(one)).toEqual(['A4']);
    expect(mockGet).toHaveBeenCalledTimes(2);

    // The renewed entry still has its validator.
    wait(2);
    mockGet.mockResolvedValueOnce(answer(list('B4')));
    expect(await names(one)).toEqual(['B4']);
    expect(mockGet.mock.calls[2][1]).toMatchObject({ headers: { 'If-Modified-Since': LIST_TIME } });
  });

  it('with caching off, the next request is a plain one', async () => {
    setCaching(false);
    mockGet.mockImplementation(async () => answer(list('A4')));
    const one = service();
    await names(one);
    wait(6);
    await names(one);
    expect(mockGet.mock.calls[1][1]).toEqual({ params: { lang: 'en' } });
  });

  it.each([1, 20])('with caching off, not even at the very end of the fresh time (Expires after %s min)', async minutes => {
    setCaching(false);
    mockGet.mockImplementation(async () => answer(list('A4'), { minutes }));
    for (const [past, requests] of [[-1, 1], [0, 2], [1, 2]]) {
      vi.setSystemTime(START);
      mockGet.mockClear();
      const one = service();
      await names(one);
      vi.setSystemTime(START + Math.max(5, minutes) * MINUTE + past);
      await names(one);
      expect(mockGet.mock.calls, `${past} ms`).toEqual(
        Array.from({ length: requests }, () => [expect.any(String), { params: { lang: 'en' } }])
      );
    }
  });

  it.each([['a warning', ['A4']], ['nothing', []]])(
    'a 304 to a request that sent no validator does not renew a held list with %s',
    async (_name, held) => {
      mockGet.mockResolvedValueOnce(answer(list(...held), { lastModified: null }));
      const one = service();
      await names(one);
      wait(6);
      // Twice: the first failure left the list as stale as it was.
      for (const requests of [2, 3]) {
        mockGet.mockResolvedValueOnce(answer('', { status: 304 }));
        await expect(one.getWarnings()).rejects.toThrow(failure('unreadable answer'));
        expect(mockGet).toHaveBeenCalledTimes(requests);
        expect(mockGet.mock.calls[requests - 1][1]).toEqual({ params: { lang: 'en' } });
        wait(1);
      }
      mockGet.mockResolvedValueOnce(answer(list('B4')));
      expect(await names(one)).toEqual(['B4']);
    }
  );

  it('a 304 with nothing held is a failure, not an empty list', async () => {
    mockGet.mockResolvedValue(answer(list('sentinel'), { status: 304 }));
    await expect(service().getWarnings()).rejects.toThrow(failure('unreadable answer'));
  });
});

describe('a failure', () => {
  const http = (status: number): object => ({ response: { status, data: 'sentinel-body' }, message: 'sentinel-message' });
  const rows: Array<[string, () => Promise<unknown>, string]> = [
    ['403', () => Promise.reject(http(403)), 'not available'],
    ['404', () => Promise.reject(http(404)), 'not available'],
    ['302', () => Promise.reject(http(302)), 'not available'],
    ['429', () => Promise.reject(http(429)), 'rate limit'],
    ['500', () => Promise.reject(http(500)), 'not available'],
    ['a timeout', () => Promise.reject({ code: 'ECONNABORTED', message: 'timeout of 30000ms exceeded' }), 'timed out'],
    ['no connection', () => Promise.reject({ code: 'ENOTFOUND', message: 'sentinel-host' }), 'could not connect'],
    ['too large', () => Promise.reject({ code: 'ERR_BAD_RESPONSE', message: 'maxContentLength size of 4194304 exceeded' }), 'too large'],
    ['anything else', () => Promise.reject(new TypeError('sentinel-type')), 'not available'],
    ['an empty object', async () => answer({}), 'unreadable answer'],
    ['features null', async () => answer({ features: null }), 'unreadable answer'],
    ['text', async () => answer('<html>sentinel</html>'), 'unreadable answer'],
    ['no body', async () => answer(''), 'unreadable answer']
  ];

  it.each(rows)('%s: its fixed text, nothing held, and the next call asks again', async (_name, fail, reason) => {
    mockGet.mockImplementationOnce(fail);
    const one = service();
    const error: unknown = await one.getWarnings().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(failure(reason));
    expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain('sentinel');

    mockGet.mockResolvedValueOnce(answer(list('A4')));
    expect(await names(one)).toEqual(['A4']);
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('after the held list is no longer fresh: the error, never the old list', async () => {
    mockGet.mockResolvedValueOnce(answer(list('A4')));
    const one = service();
    await names(one);
    wait(6);
    mockGet.mockRejectedValueOnce(http(500));
    await expect(one.getWarnings()).rejects.toThrow(failure('not available'));
  });

  it('a 403 is a security event in the log', async () => {
    mockGet.mockRejectedValueOnce(http(403));
    await service().getWarnings().catch(() => undefined);
    expect(vi.mocked(logger.warn).mock.calls).toEqual([
      ['MET Norway warning list request failed', { service: 'MetAlerts', status: 403, securityEvent: true }]
    ]);
  });

  it('a call whose budget ends while the list is on its way: the timeout text', async () => {
    mockGet.mockReturnValue(new Promise(() => undefined));
    const settled = runWithToolBudget(1000, () => service().getWarnings()).then(
      () => 'answered',
      (error: unknown) => (error as Error).message
    );
    await vi.advanceTimersByTimeAsync(2000);
    expect(await settled).toBe(failure('timed out'));
  });
});

it('one whole answer as MET Norway served it', async () => {
  mockGet.mockResolvedValue(answer(recordedMetAlertsBody()));
  const read = await service().getWarnings();
  expect([read.entries.length, read.trimmed, read.updated]).toEqual([21, false, '2026-12-25T21:37:29+00:00']);
  expect(read.entries.map(entry => entry.area)).toEqual(expect.arrayContaining(['A4', 'A5', 'B4', 'Forties']));
});

it('5001 entries: 5000 kept, the flag set, and one security event', async () => {
  mockGet.mockResolvedValue(answer(list(...Array.from({ length: 5001 }, (_value, index) => `area ${index}`))));
  const read = await service().getWarnings();
  expect([read.entries.length, read.trimmed]).toEqual([5000, true]);
  expect(vi.mocked(logger.warn).mock.calls).toEqual([
    ['MET Norway warning list exceeds max entries', { service: 'MetAlerts', maxEntries: 5000, securityEvent: true }]
  ]);
});
