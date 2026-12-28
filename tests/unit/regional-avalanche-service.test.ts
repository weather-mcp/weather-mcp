/**
 * The client of the Austrian avalanche bulletins (src/services/regionalAvalanche.ts): what is asked, what is held, and
 * one fixed error for every failure. `axios.create` is mocked, so no test reaches the network. The system clock is faked
 * before the service is built, so the clock of the cache moves with it (G306).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { mockGet, mockCreate } = vi.hoisted(() => {
  const get = vi.fn();
  return { mockGet: get, mockCreate: vi.fn<(config: Record<string, unknown>) => { get: typeof get }>(() => ({ get })) };
});
vi.mock('axios', () => ({ default: { create: mockCreate } }));

import { CacheConfig } from '../../src/config/cache.js';
import { RegionalAvalancheError, RegionalAvalancheService, type ReadAvalancheServiceId } from '../../src/services/regionalAvalanche.js';
import { logger } from '../../src/utils/logger.js';
import { AVALANCHE_SERVICES, isReadService } from '../../src/utils/regionalAvalanche.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';
import { getUserAgent } from '../../src/utils/version.js';
import { DECEMBER, DECEMBER_END, changedCaaml, recordedCaaml } from '../helpers/regionalAvalancheFixture.js';

const SECOND = 1000;
const MINUTE = 60 * SECOND;

let answer: () => unknown;
const wait = (ms: number): void => {
  vi.setSystemTime(Date.now() + ms);
};
const tyrol = (service: RegionalAvalancheService) => service.getBulletin('AT-07');
const requests = (): number => mockGet.mock.calls.length;

const enabled = CacheConfig.enabled;
const setCaching = (on: boolean): void => {
  (CacheConfig as { enabled: boolean }).enabled = on;
};
let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.useFakeTimers({ now: DECEMBER });
  setCaching(true);
  answer = () => recordedCaaml();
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
  it.each<[ReadAvalancheServiceId, string]>([
    ['AT-02', 'https://avalanche.report/bulletins/latest/AT-02_en_CAAMLv6.json'],
    ['AT-03', 'https://static.at-03.lawinen-warnung.eu/bulletins/latest/AT-03_en_CAAMLv6.json'],
    ['AT-04', 'https://static.at-04.lawinen-warnung.eu/bulletins/latest/AT-04_en_CAAMLv6.json'],
    ['AT-05', 'https://static.at-05.lawinen-warnung.eu/bulletins/latest/AT-05_en_CAAMLv6.json'],
    ['AT-06', 'https://static.at-06.lawinen-warnung.eu/bulletins/latest/AT-06_en_CAAMLv6.json'],
    ['AT-07', 'https://avalanche.report/bulletins/latest/AT-07_en_CAAMLv6.json'],
    ['IT-32-BZ', 'https://avalanche.report/bulletins/latest/IT-32-BZ_en_CAAMLv6.json'],
    ['IT-32-TN', 'https://avalanche.report/bulletins/latest/IT-32-TN_en_CAAMLv6.json'],
    ['IT-21', 'https://bollettini.aineva.it/albina_files/latest/IT-21_en_CAAMLv6.json'],
    ['IT-23', 'https://bollettini.aineva.it/albina_files/latest/IT-23_en_CAAMLv6.json'],
    ['IT-25', 'https://bollettini.aineva.it/albina_files/latest/IT-25_en_CAAMLv6.json'],
    ['IT-34', 'https://bollettini.aineva.it/albina_files/latest/IT-34_en_CAAMLv6.json'],
    ['IT-36', 'https://bollettini.aineva.it/albina_files/latest/IT-36_en_CAAMLv6.json']
  ])('for %s is its one file, with nothing of the point', async (id, url) => {
    await new RegionalAvalancheService().getBulletin(id);
    expect(mockGet.mock.calls).toEqual([[url]]);
  });

  it('has an address for every service that is read', async () => {
    const service = new RegionalAvalancheService();
    for (const { id } of AVALANCHE_SERVICES.filter(isReadService)) await service.getBulletin(id as ReadAvalancheServiceId);
    expect(mockGet.mock.calls.every(([url]) => typeof url === 'string')).toBe(true);
    expect(requests()).toBe(13);
  });

  it('is bounded, follows no redirect, and names the program', () => {
    new RegionalAvalancheService({ timeout: 1234 });
    expect(mockCreate.mock.calls[0][0]).toEqual({
      timeout: 1234,
      headers: { Accept: 'application/json', 'User-Agent': getUserAgent() },
      maxRedirects: 0,
      maxContentLength: 1024 * 1024,
      maxBodyLength: 1024 * 1024,
      adapter: expect.any(Function) as unknown
    });
  });

  it.each([true, false])('is one for two calls at once, with caching %s', async caching => {
    setCaching(caching);
    const service = new RegionalAvalancheService();
    const [one, other] = await Promise.all([tyrol(service), tyrol(service)]);
    expect(one).toEqual(other);
    expect(requests()).toBe(1);
  });
});

describe('what is held', () => {
  it('is the file of each service, for 5 minutes', async () => {
    const service = new RegionalAvalancheService();
    await tyrol(service);
    await service.getBulletin('AT-02');
    expect(requests()).toBe(2);
    wait(5 * MINUTE);
    await tyrol(service);
    expect(requests()).toBe(2);
    wait(1);
    await tyrol(service);
    expect(requests()).toBe(3);
  });

  it('is never the file past its end of validity', async () => {
    vi.setSystemTime(DECEMBER_END - 2 * MINUTE);
    const service = new RegionalAvalancheService();
    await tyrol(service);
    wait(2 * MINUTE);
    await tyrol(service);
    expect(requests()).toBe(1);
    wait(1);
    await tyrol(service);
    expect(requests()).toBe(2);
  });

  it('is not a file whose validity ended while the request ran', async () => {
    vi.setSystemTime(DECEMBER_END - SECOND);
    answer = () => {
      wait(2 * SECOND);
      return recordedCaaml();
    };
    const service = new RegionalAvalancheService();
    await tyrol(service);
    await tyrol(service);
    expect(requests()).toBe(2);
  });

  it('is nothing with the cache off, and a file held before is not read', async () => {
    const service = new RegionalAvalancheService();
    await tyrol(service);
    setCaching(false);
    await tyrol(service);
    await tyrol(service);
    expect(requests()).toBe(3);
  });

  it('is nothing from a read with the cache off, when it is on again', async () => {
    const service = new RegionalAvalancheService();
    setCaching(false);
    await tyrol(service);
    setCaching(true);
    await tyrol(service);
    expect(requests()).toBe(2);
  });

  it.each<[string, () => unknown]>([
    ['a bulletin that cannot be read', () => changedCaaml({ validTime: null })],
    ['a lost region number', () => changedCaaml({ regions: [{ regionID: 'AT-07-21' }, null] })],
    ['a damaged region number', () => changedCaaml({ regions: [{ regionID: 'AT-07_21' }] })],
    ['a level that cannot be read', () => changedCaaml({ dangerRatings: [{ mainValue: 'low' }, { mainValue: 'extreme' }] })]
  ])('is not a file with %s, which is still an answer', async (_name, damaged) => {
    answer = damaged;
    const service = new RegionalAvalancheService();
    expect((await tyrol(service)).bulletins).toHaveLength(4);
    await tyrol(service);
    expect(requests()).toBe(2);
    expect(warn).toHaveBeenCalledWith('Avalanche bulletin has an entry that could not be read, so it is not held', { service: 'AT-07' });
  });

  it('is a file with a region that is not known here, and that is logged without its number', async () => {
    answer = () => changedCaaml({ regions: [{ regionID: 'AT-07-99' }] });
    const service = new RegionalAvalancheService();
    expect((await tyrol(service)).unknownRegion).toBe(true);
    await tyrol(service);
    expect(requests()).toBe(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('AT-07-');
  });

  it('is never an older file in place of a failure', async () => {
    const service = new RegionalAvalancheService();
    await tyrol(service);
    wait(6 * MINUTE);
    answer = () => {
      throw Object.assign(new Error('x'), { response: { status: 500 } });
    };
    await expect(tyrol(service)).rejects.toMatchObject({ reason: 'not available' });
    answer = () => recordedCaaml();
    await tyrol(service);
    expect(requests()).toBe(3);
  });
});

describe('a failure', () => {
  const rejection = (fields: object): (() => never) => () => {
    throw Object.assign(new Error('secret Gurgler https://x'), fields);
  };
  it.each<[string, () => unknown, string]>([
    ['404', rejection({ response: { status: 404 } }), 'not available'],
    ['500', rejection({ response: { status: 500 } }), 'not available'],
    ['302', rejection({ response: { status: 302 } }), 'not available'],
    ['429', rejection({ response: { status: 429 } }), 'rate limit'],
    ['a timeout', rejection({ code: 'ECONNABORTED' }), 'timed out'],
    ['an oversize', rejection({ code: 'ERR_BAD_RESPONSE', message: 'maxContentLength size of 1 exceeded' }), 'too large'],
    ['no connection', rejection({ code: 'ECONNREFUSED' }), 'could not connect'],
    ['an empty text', () => '', 'unreadable answer'],
    ['an empty list', () => ({ bulletins: [] }), 'unreadable answer']
  ])('%s: fixed text, asked again at the next call', async (_name, failing, reason) => {
    answer = failing;
    const service = new RegionalAvalancheService();
    const error = await service.getBulletin('AT-06').catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RegionalAvalancheError);
    expect(error).toMatchObject({
      serviceId: 'AT-06',
      reason,
      message:
        `The avalanche bulletin of the Avalanche Warning Service Styria could not be read (${reason}), so a warning may be in force. ` +
        'This is not an all-clear. Look here: https://lawine-steiermark.at'
    });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/secret|Gurgler|https/);
    answer = () => recordedCaaml('styria');
    expect((await service.getBulletin('AT-06')).whole).toBe(true);
    expect(requests()).toBe(2);
  });

  it('a spent budget is a timeout, with no request', async () => {
    await expect(runWithToolBudget(0, () => tyrol(new RegionalAvalancheService()))).rejects.toMatchObject({ reason: 'timed out' });
    expect(requests()).toBe(0);
  });

  it('a cut list is logged as a security event', async () => {
    const body = recordedCaaml();
    body.bulletins = Array.from({ length: 101 }, () => body.bulletins[0]);
    answer = () => body;
    await tyrol(new RegionalAvalancheService());
    expect(warn).toHaveBeenCalledWith('Avalanche bulletin exceeds max entries', { service: 'AT-07', maxEntries: 100, securityEvent: true });
  });
});
