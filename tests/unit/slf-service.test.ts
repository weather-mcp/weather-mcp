/**
 * SLF's avalanche client (src/services/slfBulletin.ts): what is asked, what is held, and one fixed error for every
 * failure. `axios.create` is mocked, so no test reaches the network. The system clock is faked before the service is
 * built, so the clock of the cache moves with it (G306).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { mockGet, mockCreate } = vi.hoisted(() => {
  const get = vi.fn();
  return { mockGet: get, mockCreate: vi.fn<(config: Record<string, unknown>) => { get: typeof get }>(() => ({ get })) };
});
vi.mock('axios', () => ({ default: { create: mockCreate } }));

import { SlfBulletinError, SlfBulletinService, SLF_BULLETIN_MAX_RESPONSE_BYTES } from '../../src/services/slfBulletin.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';
import { DAVOS, DAVOS_ID, ZERMATT, ZERMATT_ID, recordedSlf, rowOf, type SlfBody } from '../helpers/slfFixture.js';

const START = Date.parse('2026-12-27T17:44:00Z');
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const URL_ASKED = 'https://aws.slf.ch/api/bulletin/caaml/v5/en/geojson';

let answer: () => unknown;
const wait = (ms: number): void => {
  vi.setSystemTime(Date.now() + ms);
};
const davos = (service: SlfBulletinService): ReturnType<SlfBulletinService['getBulletinAt']> =>
  service.getBulletinAt(DAVOS.latitude, DAVOS.longitude);
const requests = (): number => mockGet.mock.calls.length;
const changed = (id: string, properties: Record<string, unknown>): SlfBody => {
  const body = recordedSlf();
  Object.assign(rowOf(body, id).properties, properties);
  return body;
};

const enabled = CacheConfig.enabled;
const setCaching = (on: boolean): void => {
  (CacheConfig as { enabled: boolean }).enabled = on;
};
let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.useFakeTimers({ now: START });
  answer = () => recordedSlf();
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
  it('is one for the whole country, with nothing of the point', async () => {
    const service = new SlfBulletinService();
    expect(await davos(service)).toMatchObject({ state: 'rated', region: 'Davos', levels: [{ level: 2 }] });
    expect(await service.getBulletinAt(ZERMATT.latitude, ZERMATT.longitude)).toMatchObject({ region: 'Zermatt' });
    expect(mockGet.mock.calls).toEqual([[URL_ASKED]]);
  });

  it('is bounded, follows no redirect, and names no person', () => {
    new SlfBulletinService({ timeout: 1234 });
    expect(mockCreate.mock.calls[0][0]).toEqual({
      timeout: 1234,
      headers: { Accept: 'application/json' },
      maxRedirects: 0,
      maxContentLength: 20 * 1024 * 1024,
      maxBodyLength: 20 * 1024 * 1024,
      adapter: expect.any(Function) as unknown
    });
    expect(SLF_BULLETIN_MAX_RESPONSE_BYTES).toBe(20 * 1024 * 1024);
  });

  it('is one for two calls at once', async () => {
    const service = new SlfBulletinService();
    const [one, other] = await Promise.all([davos(service), davos(service)]);
    expect(one).toEqual(other);
    expect(requests()).toBe(1);
  });
});

describe.each([true, false])('what is held, with caching %s', caching => {
  beforeEach(() => setCaching(caching));

  it('is the list, for 15 minutes', async () => {
    const service = new SlfBulletinService();
    await davos(service);
    wait(15 * MINUTE);
    await davos(service);
    expect(requests()).toBe(1);
    wait(1);
    await davos(service);
    expect(requests()).toBe(2);
  });

  it.each([['the next update, 08:00', '2026-12-28T07:00:00Z'], ['the end of validity, 17:00', '2026-12-28T16:00:00Z']])(
    'is never the list past %s',
    async (_name, boundary) => {
      vi.setSystemTime(Date.parse(boundary) - 2 * MINUTE);
      const service = new SlfBulletinService();
      await davos(service);
      wait(2 * MINUTE);
      await davos(service);
      expect(requests()).toBe(1);
      wait(1);
      await davos(service);
      expect(requests()).toBe(2);
    }
  );

  it('is not a list whose boundary passed while the request ran', async () => {
    vi.setSystemTime(Date.parse('2026-12-28T15:59:59Z'));
    answer = () => {
      wait(2 * SECOND);
      return recordedSlf();
    };
    const service = new SlfBulletinService();
    await davos(service);
    await davos(service);
    expect(requests()).toBe(2);
  });

  it.each<[string, Record<string, unknown>]>([
    ['cannot be read', { validTime: null }],
    ['may have a higher level', { dangerRatings: [{ mainValue: 'low' }, { mainValue: 'extreme' }] }]
  ])('is a list with an entry that %s, for 5 minutes', async (_name, properties) => {
    answer = () => changed(ZERMATT_ID, properties);
    const service = new SlfBulletinService();
    expect(await davos(service)).toMatchObject({ state: 'rated' });
    wait(5 * MINUTE);
    await davos(service);
    expect(requests()).toBe(1);
    wait(1);
    await davos(service);
    expect(requests()).toBe(2);
    expect(warn).toHaveBeenCalledWith('SLF avalanche bulletin has an entry that could not be read, so it is held for a short time only', { service: 'SLF' });
  });

  it('is such a list never past the next update, and it says the same as before', async () => {
    vi.setSystemTime(Date.parse('2026-12-28T06:58:00Z'));
    answer = () => changed(DAVOS_ID, { validTime: null });
    const service = new SlfBulletinService();
    await expect(davos(service)).rejects.toMatchObject({ reason: 'unreadable answer' });
    answer = () => recordedSlf();
    wait(2 * MINUTE);
    await expect(davos(service)).rejects.toMatchObject({ reason: 'unreadable answer' });
    expect(await service.getBulletinAt(ZERMATT.latitude, ZERMATT.longitude)).toMatchObject({ state: 'rated' });
    expect(requests()).toBe(1);
    wait(1);
    expect(await davos(service)).toMatchObject({ state: 'rated' });
    expect(requests()).toBe(2);
  });

  it('is never an older list in place of a failure', async () => {
    const service = new SlfBulletinService();
    await davos(service);
    wait(16 * MINUTE);
    answer = () => {
      throw Object.assign(new Error('x'), { response: { status: 500 } });
    };
    await expect(davos(service)).rejects.toMatchObject({ reason: 'not available' });
    answer = () => recordedSlf();
    expect(await davos(service)).toMatchObject({ state: 'rated' });
    expect(requests()).toBe(3);
  });
});

describe('a failure', () => {
  const rejection = (fields: object): (() => never) => () => {
    throw Object.assign(new Error('secret 46.8 Davos'), fields);
  };
  it.each<[string, () => unknown, string]>([
    ['500', rejection({ response: { status: 500 } }), 'not available'],
    ['404', rejection({ response: { status: 404 } }), 'not available'],
    ['302', rejection({ response: { status: 302 } }), 'not available'],
    ['429', rejection({ response: { status: 429 } }), 'rate limit'],
    ['a timeout', rejection({ code: 'ECONNABORTED' }), 'timed out'],
    ['an oversize', rejection({ code: 'ERR_BAD_RESPONSE', message: 'maxContentLength size of 1 exceeded' }), 'too large'],
    ['a refused connection', rejection({ code: 'ECONNREFUSED' }), 'could not connect'],
    ['an empty text', () => '', 'unreadable answer'],
    ['no features', () => ({ type: 'FeatureCollection', features: [] }), 'unreadable answer']
  ])('%s: fixed text, asked again at the next call', async (_name, failing, reason) => {
    answer = failing;
    const service = new SlfBulletinService();
    const error = await davos(service).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SlfBulletinError);
    expect(error).toMatchObject({
      reason,
      message:
        `SLF's avalanche bulletin could not be read (${reason}), so a warning may be in force. This is not an all-clear. ` +
        'Look here: https://www.slf.ch/en/avalanche-bulletin-and-snow-situation/'
    });
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/secret|Davos|46\.8|https/);
    answer = () => recordedSlf();
    expect(await davos(service)).toMatchObject({ state: 'rated' });
    expect(requests()).toBe(2);
  });

  it('a spent budget is a timeout, with no request', async () => {
    await expect(runWithToolBudget(0, () => davos(new SlfBulletinService()))).rejects.toMatchObject({ reason: 'timed out' });
    expect(requests()).toBe(0);
  });

  it('a cut list is logged as a security event', async () => {
    answer = () => {
      const body = recordedSlf();
      while (body.features.length <= 400) body.features.push(rowOf(body, ZERMATT_ID));
      return body;
    };
    await davos(new SlfBulletinService());
    expect(warn).toHaveBeenCalledWith('SLF avalanche region list exceeds max entries', { service: 'SLF', maxEntries: 400, securityEvent: true });
  });
});
