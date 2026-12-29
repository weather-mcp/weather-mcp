/**
 * The client of MET Malaysia's warning list (src/services/metMalaysiaWarnings.ts): what is asked, how often, what is held,
 * and one fixed error for every failure. `axios.create` is mocked, so no test reaches the network. The clocks (`Date` and
 * `performance`) are faked before the service is built (G306).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGet, mockCreate } = vi.hoisted(() => {
  const get = vi.fn();
  return { mockGet: get, mockCreate: vi.fn<(config: Record<string, unknown>) => { get: typeof get }>(() => ({ get })) };
});
vi.mock('axios', () => ({ default: { create: mockCreate } }));

import { CacheConfig } from '../../src/config/cache.js';
import { MalaysiaWarningsError, MetMalaysiaWarningsService } from '../../src/services/metMalaysiaWarnings.js';
import { logger } from '../../src/utils/logger.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';
import { malaysiaRow, noAdvisory, recordedMalaysia, inMalaysia } from '../helpers/malaysiaWarningsFixture.js';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const BODY_WORDS = 'SECRET BODY WORDS';

let answer: () => unknown;
let warn: ReturnType<typeof vi.spyOn>;
const wait = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);
const requests = (): number => mockGet.mock.calls.length;
const status = (code: number) => (): never => {
  throw Object.assign(new Error('Request failed https://api.data.gov.my/weather/warning/'), { response: { status: code, data: BODY_WORDS } });
};
const code = (word: string, message = 'x') => (): never => {
  throw Object.assign(new Error(message), { code: word });
};
const reasonOf = (service: MetMalaysiaWarningsService): Promise<string> =>
  service.getWarnings().then(() => 'answered', (error: unknown) => (error instanceof MalaysiaWarningsError ? error.reason : String(error)));

const enabled = CacheConfig.enabled;
const setCaching = (on: boolean): void => {
  (CacheConfig as { enabled: boolean }).enabled = on;
};

beforeEach(() => {
  vi.useFakeTimers({ now: inMalaysia('2026-12-29T17:00:00') });
  answer = () => [malaysiaRow(), noAdvisory()];
  mockCreate.mockClear();
  mockGet.mockReset();
  mockGet.mockImplementation(async () => ({ status: 200, data: answer() }));
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  setCaching(enabled);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('the request', () => {
  it('is one for the whole country, with the final slash and no query', async () => {
    const list = await new MetMalaysiaWarningsService().getWarnings();
    expect(list).toMatchObject({ bulletins: [{ titleEn: 'Thunderstorms Warning' }, { titleEn: 'No Advisory' }], unreadable: 0, trimmed: false });
    expect(mockGet.mock.calls).toEqual([['https://api.data.gov.my/weather/warning/']]);
  });

  it('is bounded, follows no redirect and is never repeated', () => {
    new MetMalaysiaWarningsService();
    expect(mockCreate.mock.calls[0][0]).toEqual({
      timeout: 15_000,
      headers: { Accept: 'application/json', 'User-Agent': expect.stringContaining('weather-mcp') as unknown },
      maxRedirects: 0,
      maxContentLength: 512 * 1024,
      maxBodyLength: 512 * 1024,
      repeatOnReset: false,
      adapter: expect.any(Function) as unknown
    });
  });

  it('is one for calls at the same time', async () => {
    const service = new MetMalaysiaWarningsService();
    const lists = await Promise.all([service.getWarnings(), service.getWarnings(), service.getWarnings()]);
    expect(new Set(lists).size).toBe(1);
    expect(requests()).toBe(1);
  });
});

describe('a list is held', () => {
  const heldFor = async (ms: number): Promise<void> => {
    const service = new MetMalaysiaWarningsService();
    await service.getWarnings();
    await wait(ms);
    await service.getWarnings();
    expect(requests()).toBe(1);
    await wait(1);
    await service.getWarnings();
    expect(requests()).toBe(2);
  };

  it('for 5 minutes', () => heldFor(5 * MINUTE));

  it('until a warning in it ends', async () => {
    vi.setSystemTime(inMalaysia('2026-12-29T20:58:00'));
    await heldFor(2 * MINUTE);
  });

  it.each<[string, () => unknown]>([
    ['with a doubt', () => [malaysiaRow()]],
    ['with a bulletin that is over', () => [malaysiaRow({ valid_to: '2026-12-29T16:30:00' }), noAdvisory()]]
  ])('for 60 seconds %s', async (_name, body) => {
    answer = body;
    await heldFor(MINUTE);
  });

  it('for 60 seconds with the cache off', async () => {
    setCaching(false);
    await heldFor(MINUTE);
  });

  it('for 60 seconds from the answer, when a warning ends while the request runs', async () => {
    vi.setSystemTime(inMalaysia('2026-12-29T20:59:58'));
    answer = () => {
      vi.setSystemTime(inMalaysia('2026-12-29T21:00:03'));
      return [malaysiaRow(), noAdvisory()];
    };
    await heldFor(MINUTE);
  });

  it('with no state of the clock in it', async () => {
    const service = new MetMalaysiaWarningsService();
    const before = JSON.stringify(await service.getWarnings());
    await wait(MINUTE);
    expect(JSON.stringify(await service.getWarnings())).toBe(before);
    expect(Object.keys(JSON.parse(before) as object)).toEqual(['bulletins', 'unreadable', 'trimmed']);
  });
});

describe('a failure', () => {
  it.each<[string, () => unknown, string]>([
    ['a timeout', code('ECONNABORTED'), 'timed out'],
    ['no connection', code('ENOTFOUND'), 'could not connect'],
    ['a body over the limit', code('ERR_BAD_RESPONSE', 'maxContentLength size of 1 exceeded'), 'too large'],
    ['429', status(429), 'rate limit'],
    ['301', status(301), 'not available'],
    ['404', status(404), 'not available'],
    ['503', status(503), 'not available'],
    ['a page', () => `<html>${BODY_WORDS}</html>`, 'unreadable answer'],
    ['an empty body', () => '', 'unreadable answer'],
    ['an empty list', () => [], 'unreadable answer'],
    ['a list with no row that can be read', () => [null, { note: BODY_WORDS }], 'unreadable answer']
  ])('has a fixed text and one log line: %s', async (_name, body, reason) => {
    answer = body;
    const error = await new MetMalaysiaWarningsService().getWarnings().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(MalaysiaWarningsError);
    expect((error as Error).message).toBe(
      `MET Malaysia's warnings could not be read (${reason}), so a warning may be in force. This is not an all-clear. ` +
      'Look here: https://www.met.gov.my'
    );
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify([warn.mock.calls, (error as Error).message])).not.toMatch(/api\.data\.gov\.my|SECRET/);
  });

  it('is never held, and never answered from the list before it', async () => {
    const service = new MetMalaysiaWarningsService();
    await service.getWarnings();
    await wait(5 * MINUTE + 1);
    answer = status(503);
    expect(await reasonOf(service)).toBe('not available');
    answer = () => recordedMalaysia('2026-12-29T08:40Z');
    expect(await reasonOf(service)).toBe('answered');
    expect(requests()).toBe(3);
  });
});

describe('three requests a minute', () => {
  it.each([true, false])('are the most, with caching %s: the fourth call has the reason of the third', async caching => {
    setCaching(caching);
    const service = new MetMalaysiaWarningsService();
    answer = status(503);
    expect(await reasonOf(service)).toBe('not available');
    await wait(20 * SECOND);
    expect(await reasonOf(service)).toBe('not available');
    answer = status(429);
    expect(await reasonOf(service)).toBe('rate limit');
    answer = () => [malaysiaRow(), noAdvisory()];
    expect(await reasonOf(service)).toBe('rate limit');
    await wait(40 * SECOND - 1);
    expect(await reasonOf(service)).toBe('rate limit');
    expect(requests()).toBe(3);
    // The first one is 60 seconds old now
    await wait(1);
    expect(await reasonOf(service)).toBe('answered');
    expect(requests()).toBe(4);
  });

  it('are counted on a clock that nobody can set back', async () => {
    const service = new MetMalaysiaWarningsService();
    answer = status(503);
    for (let call = 0; call < 3; call++) await reasonOf(service);
    vi.setSystemTime(inMalaysia('2026-12-30T17:00:00'));
    expect(await reasonOf(service)).toBe('not available');
    expect(requests()).toBe(3);
  });

  it('give their reason, not that of a caller whose own time was over', async () => {
    const service = new MetMalaysiaWarningsService();
    answer = status(503);
    for (let call = 0; call < 3; call++) await reasonOf(service);
    const late = runWithToolBudget(1, async () => {
      await new Promise(resolve => setTimeout(resolve, 60_000));
      return reasonOf(service);
    });
    await wait(59_999);
    expect(await reasonOf(service)).toBe('not available');
    await wait(1);
    expect(await late).toBe('timed out');
    expect(requests()).toBe(3);
  });
});

it('a list over 200 rows is read to there, with one security line', async () => {
  answer = () => [malaysiaRow(), ...Array.from({ length: 200 }, () => noAdvisory())];
  expect(await new MetMalaysiaWarningsService().getWarnings()).toMatchObject({ trimmed: true });
  expect(warn.mock.calls).toEqual([
    ['MET Malaysia warning list exceeds max entries', { service: 'MetMalaysiaWarnings', maxEntries: 200, securityEvent: true }]
  ]);
});
