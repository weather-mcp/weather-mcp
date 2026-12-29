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
import {
  DECEMBER, DECEMBER_END, ITALY_EVENING, ITALY_MIDNIGHT, bulletinOf, changedCaaml, recordedCaaml, type CaamlBody
} from '../helpers/regionalAvalancheFixture.js';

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

describe("today's file of AINEVA", () => {
  const LATEST = 'https://bollettini.aineva.it/albina_files/latest/IT-34_en_CAAMLv6.json';
  const dated = (date: string, id = 'IT-34') => `https://bollettini.aineva.it/albina_files/${date}/${date}_${id}_en_CAAMLv6.json`;
  const LIMIT = { timeout: 3000 };
  const veneto = (service: RegionalAvalancheService) => service.getBulletin('IT-34');
  let latest: () => unknown;
  let today: () => unknown;
  const refused = (fields: object) => (): never => {
    throw Object.assign(new Error('secret Ampezzo https://x'), fields);
  };

  beforeEach(() => {
    vi.setSystemTime(ITALY_EVENING);
    latest = () => recordedCaaml('venetoLatest');
    today = () => recordedCaaml('venetoDecember28');
    mockGet.mockImplementation(async (url: string) => ({ status: 200, data: url.includes('/latest/') ? latest() : today() }));
  });

  it('is asked in the evening, with a limit of its own, and the latest file is its next one', async () => {
    const list = await veneto(new RegionalAvalancheService());
    expect(mockGet.mock.calls).toEqual([[LATEST], [dated('2026-12-28'), LIMIT]]);
    expect(list.bulletins[0]).toMatchObject({ endMs: ITALY_MIDNIGHT, levels: [{ level: 3, heights: { from: 'treeline' } }, { level: 2 }] });
    expect(list.next?.bulletins[0]).toMatchObject({ startMs: ITALY_MIDNIGHT, levels: [{ level: 3, heights: { from: 2200 } }, { level: 2 }] });
    expect(list).not.toHaveProperty('todayUnread');
    expect(list.boundariesMs).toEqual([ITALY_MIDNIGHT, ITALY_MIDNIGHT + 24 * 60 * MINUTE]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('has no longer limit than the client itself', async () => {
    await veneto(new RegionalAvalancheService({ timeout: 1500 }));
    expect(mockGet.mock.calls[1]).toEqual([dated('2026-12-28'), { timeout: 1500 }]);
  });

  it.each(['IT-21', 'IT-23', 'IT-25', 'IT-34', 'IT-36'] as const)('has an address for %s', async id => {
    await new RegionalAvalancheService().getBulletin(id);
    expect(mockGet.mock.calls[1]).toEqual([dated('2026-12-28', id), LIMIT]);
  });

  const moved = (body: CaamlBody, startTime: string, endTime: string): CaamlBody => {
    for (const row of body.bulletins) row.validTime = { startTime, endTime };
    return body;
  };
  it.each<[string, () => void]>([
    ['the latest file is in force at noon', () => {
      vi.setSystemTime(Date.parse('2026-12-28T12:00:00Z'));
      latest = () => recordedCaaml('venetoDecember28');
    }],
    ['the latest file has begun at midnight', () => void vi.setSystemTime(Date.parse('2026-12-28T23:30:00Z'))],
    ['the latest file is over', () => void vi.setSystemTime(Date.parse('2026-12-30T08:00:00Z'))],
    ['one bulletin of the latest file is in force', () => {
      latest = () => {
        const body = recordedCaaml('venetoLatest');
        body.bulletins[1].validTime = recordedCaaml('venetoDecember28').bulletins[1].validTime;
        return body;
      };
    }],
    ['no validity can be read', () => { latest = () => moved(recordedCaaml('venetoLatest'), 'x', 'y'); }]
  ])('is not asked when %s', async (_, given) => {
    given();
    const list = await veneto(new RegionalAvalancheService());
    expect(mockGet.mock.calls).toEqual([[LATEST]]);
    expect(list).not.toHaveProperty('next');
    expect(list).not.toHaveProperty('todayUnread');
  });

  it('is not asked of Tyrol, whose bulletin has not begun', async () => {
    vi.setSystemTime(DECEMBER - 3 * 60 * MINUTE);
    latest = () => recordedCaaml();
    await tyrol(new RegionalAvalancheService());
    expect(requests()).toBe(1);
  });

  it.each([
    // The clocks go back on 25 October 2026 and ahead on 28 March 2027.
    ['2026-10-24T21:30:00Z', '2026-10-24'], ['2026-10-24T22:30:00Z', '2026-10-25'],
    ['2026-10-25T21:30:00Z', '2026-10-25'], ['2026-10-25T22:30:00Z', '2026-10-25'], ['2026-10-25T23:30:00Z', '2026-10-26'],
    ['2027-03-27T22:30:00Z', '2027-03-27'], ['2027-03-27T23:30:00Z', '2027-03-28'],
    ['2027-03-28T21:30:00Z', '2027-03-28'], ['2027-03-28T22:30:00Z', '2027-03-29'], ['2027-03-28T23:30:00Z', '2027-03-29'],
    ['2026-12-31T23:30:00Z', '2027-01-01']
  ])('at %s is that of %s', async (now, date) => {
    vi.setSystemTime(Date.parse(now));
    latest = () => moved(recordedCaaml('venetoLatest'), '2027-06-01T22:00:00Z', '2027-06-02T22:00:00Z');
    await veneto(new RegionalAvalancheService());
    expect(mockGet.mock.calls[1][0]).toBe(dated(date));
  });

  it.each<[string, () => unknown, string]>([
    ['404', refused({ response: { status: 404 } }), 'not available'],
    ['500', refused({ response: { status: 500 } }), 'not available'],
    ['429', refused({ response: { status: 429 } }), 'rate limit'],
    ['a timeout', refused({ code: 'ECONNABORTED' }), 'timed out'],
    ['HTML', () => '<!DOCTYPE html><html></html>', 'unreadable answer'],
    ['an empty text', () => '', 'unreadable answer'],
    ['an empty list', () => ({ bulletins: [] }), 'unreadable answer'],
    ['a file that is over', () => moved(recordedCaaml('venetoDecember28'), '2026-12-26T23:00:00Z', '2026-12-27T23:00:00Z'), 'unreadable answer'],
    ['the file of tomorrow again', () => recordedCaaml('venetoLatest'), 'unreadable answer']
  ])('with %s leaves the latest one, which says why, and is asked again', async (_, answered, reason) => {
    today = answered;
    const service = new RegionalAvalancheService();
    const list = await veneto(service);
    expect(list).toMatchObject({ todayUnread: reason, whole: true, bulletins: [{ startMs: ITALY_MIDNIGHT }, { startMs: ITALY_MIDNIGHT }] });
    expect(list).not.toHaveProperty('next');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]).toEqual(["Today's avalanche bulletin not read", expect.objectContaining({ service: 'IT-34', reason })]);
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/secret|Ampezzo|https|2026/);
    today = () => recordedCaaml('venetoDecember28');
    expect((await veneto(service)).next).toBeDefined();
    expect(requests()).toBe(4);
  });

  it('is held with the latest one for 5 minutes, and never past midnight', async () => {
    vi.setSystemTime(ITALY_MIDNIGHT - 7 * MINUTE);
    const service = new RegionalAvalancheService();
    await veneto(service);
    wait(5 * MINUTE);
    await veneto(service);
    expect(requests()).toBe(2);
    wait(1);
    await veneto(service);
    expect(requests()).toBe(4);
    // Two minutes are left.
    wait(2 * MINUTE - 2);
    expect((await veneto(service)).next).toBeDefined();
    expect(requests()).toBe(4);
    wait(2);
    expect(await veneto(service)).not.toHaveProperty('next');
    expect(requests()).toBe(5);
  });

  it.each<[string, () => void]>([
    ["today's", () => { today = () => changedCaaml({ dangerRatings: [{ mainValue: 'low' }, { mainValue: '?' }] }, 'IT-34-BL-02', 'venetoDecember28'); }],
    ["tomorrow's", () => { latest = () => changedCaaml({ dangerRatings: 'x' }, 'IT-34-BL-02', 'venetoLatest'); }]
  ])('is not held when %s is damaged', async (_, given) => {
    given();
    const service = new RegionalAvalancheService();
    expect((await veneto(service)).next).toBeDefined();
    await veneto(service);
    expect(requests()).toBe(4);
  });

  it('is asked for when the levels of the only bulletin of tomorrow cannot be read', async () => {
    // Friuli has one bulletin. Today's file is an edited copy of it, one day earlier and with level 1.
    latest = () => changedCaaml({ dangerRatings: [] }, 'IT-36-UD-03', 'friuliLatest');
    today = () => {
      const body = moved(recordedCaaml('friuliLatest'), '2026-12-27T23:00:00Z', '2026-12-28T23:00:00Z');
      bulletinOf(body, 'IT-36-UD-03').dangerRatings = [{ mainValue: 'low', validTimePeriod: 'all_day' }];
      return body;
    };
    const list = await new RegionalAvalancheService().getBulletin('IT-36');
    expect(requests()).toBe(2);
    expect(list).toMatchObject({ bulletins: [{ state: 'rated', levels: [{ level: 1 }] }], next: { bulletins: [{ state: 'unreadable' }] } });
  });

  it.each([true, false])('is one pair for two calls at once, with caching %s, and not held with it off', async caching => {
    setCaching(caching);
    const service = new RegionalAvalancheService();
    await Promise.all([veneto(service), veneto(service)]);
    expect(requests()).toBe(2);
    await veneto(service);
    expect(requests()).toBe(caching ? 2 : 4);
  });

  it.each<[string, () => unknown]>([['comes', () => recordedCaaml('venetoDecember28')], ['fails', refused({ code: 'ECONNABORTED' })]])(
    'is not used when it %s after midnight', async (_, answered) => {
      vi.setSystemTime(ITALY_MIDNIGHT - 1);
      today = () => {
        wait(2 * SECOND);
        return answered();
      };
      const list = await veneto(new RegionalAvalancheService());
      expect(list.bulletins[0]).toMatchObject({ startMs: ITALY_MIDNIGHT });
      expect(list).not.toHaveProperty('next');
      expect(list).not.toHaveProperty('todayUnread');
      expect(warn).not.toHaveBeenCalled();
    }
  );
});
