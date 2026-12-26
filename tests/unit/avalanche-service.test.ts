/**
 * NVE's avalanche client (src/services/avalancheForecast.ts): what is asked, what is held, and one fixed error for
 * every failure. `axios.create` is mocked, so no test reaches the network. The system clock is faked before the
 * service is built, so the clock of the cache moves with it.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { mockGet, mockCreate } = vi.hoisted(() => {
  const get = vi.fn();
  return { mockGet: get, mockCreate: vi.fn<(config: Record<string, unknown>) => { get: typeof get }>(() => ({ get })) };
});
vi.mock('axios', () => ({ default: { create: mockCreate } }));

import {
  AvalancheForecastError,
  AvalancheForecastService,
  AVALANCHE_FORECAST_MAX_RESPONSE_BYTES,
  AVALANCHE_REGIONS_MAX_RESPONSE_BYTES
} from '../../src/services/avalancheForecast.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';
import { LONGYEARBYEN, OSLO, TROMSO, nveRegion, recordedNve, type NveRow } from '../helpers/avalancheFixture.js';

const NOON = Date.parse('2026-12-26T11:00:00Z');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const BASE = 'https://api01.nve.no/hydrology/forecast/avalanche/v6.3.2/api';
const REGIONS = `${BASE}/Region/0`;
const LAND_DAYS = `${BASE}/Warning/Region/3003/2/2026-12-26/2026-12-28`;

const failure = (reason: string): string =>
  `NVE's avalanche forecast could not be read (${reason}), so a warning may be in force. This is not an all-clear. ` +
  'Look here: https://www.varsom.no/en/avalanches/avalanche-warnings/';

/** What the two addresses answer. A function may throw. */
let regions: () => unknown;
let rows: (url: string) => unknown;
const asked = (): string[] => mockGet.mock.calls.map(([url]) => url as string);
const count = (part: string): number => asked().filter(url => url.includes(part)).length;
const wait = (ms: number): void => {
  vi.setSystemTime(Date.now() + ms);
};
const land = (service: AvalancheForecastService): ReturnType<AvalancheForecastService['getForecastAt']> =>
  service.getForecastAt(LONGYEARBYEN.latitude, LONGYEARBYEN.longitude);

const enabled = CacheConfig.enabled;
const setCaching = (on: boolean): void => {
  (CacheConfig as { enabled: boolean }).enabled = on;
};
let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.useFakeTimers({ now: NOON });
  regions = () => recordedNve().regions;
  rows = () => recordedNve().nordenskioldLand;
  mockCreate.mockClear();
  mockGet.mockReset();
  mockGet.mockImplementation(async (url: string) => ({ status: 200, data: url === REGIONS ? regions() : rows(url) }));
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  setCaching(enabled);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('the requests', () => {
  it('are the region list, then one region by its number and dates, with nothing of the point', async () => {
    const answer = await land(new AvalancheForecastService());
    expect(mockGet.mock.calls).toEqual([[REGIONS], [LAND_DAYS]]);
    expect(answer).toMatchObject({
      state: 'region',
      region: { id: 3003, name: 'Nordenskiöld Land', type: 'A' },
      days: [{ date: '2026-12-26', level: 3 }, { date: '2026-12-27', level: 3, outlook: true }, { date: '2026-12-28', state: 'none' }]
    });
    expect(answer).not.toHaveProperty('region.rings');
  });

  it('are bounded, follow no redirect, and name no person', () => {
    new AvalancheForecastService({ timeout: 1234 });
    const configs = mockCreate.mock.calls.map(([config]) => config);
    expect(configs.map(({ maxContentLength }) => maxContentLength)).toEqual([3 * 1024 * 1024, 1024 * 1024]);
    expect([AVALANCHE_REGIONS_MAX_RESPONSE_BYTES, AVALANCHE_FORECAST_MAX_RESPONSE_BYTES]).toEqual([3 * 1024 * 1024, 1024 * 1024]);
    for (const config of configs) {
      expect(config).toMatchObject({ timeout: 1234, maxRedirects: 0, headers: { Accept: 'application/json' } });
    }
  });

  it('a point outside all regions asks for no forecast', async () => {
    expect(await new AvalancheForecastService().getForecastAt(74.43, 19.03)).toEqual({ state: 'outside' });
    expect(asked()).toEqual([REGIONS]);
  });

  it('two calls at once make one request for each address', async () => {
    const service = new AvalancheForecastService();
    const [one, other] = await Promise.all([land(service), land(service)]);
    expect(one).toEqual(other);
    expect(asked()).toEqual([REGIONS, LAND_DAYS]);
  });

  it('getRegions and getRegionDays make one request each', async () => {
    const service = new AvalancheForecastService({ origin: 'http://127.0.0.1:1' });
    mockGet.mockResolvedValue({ status: 200, data: recordedNve().regions });
    await service.getRegions();
    mockGet.mockResolvedValue({ status: 200, data: recordedNve().oslo });
    await service.getRegionDays(3045, ['2026-12-26', '2026-12-27']);
    expect(asked()).toEqual([
      'http://127.0.0.1:1/hydrology/forecast/avalanche/v6.3.2/api/Region/0',
      'http://127.0.0.1:1/hydrology/forecast/avalanche/v6.3.2/api/Warning/Region/3045/2/2026-12-26/2026-12-27'
    ]);
  });
});

describe('what is held', () => {
  it('a forecast for 5 minutes, the regions for 24 hours', async () => {
    const service = new AvalancheForecastService();
    await land(service);
    wait(4.9 * MINUTE);
    await land(service);
    expect(asked()).toHaveLength(2);
    wait(0.2 * MINUTE);
    await land(service);
    expect([count('/Region/0'), count('/Warning/')]).toEqual([1, 2]);
    wait(24 * HOUR);
    await land(service);
    expect(count('/Region/0')).toBe(2);
  });

  it('the regions until 24 hours after they were read', async () => {
    const service = new AvalancheForecastService();
    await land(service);
    wait(24 * HOUR - MINUTE);
    await land(service);
    expect(count('/Region/0')).toBe(1);
    wait(2 * MINUTE);
    await land(service);
    expect(count('/Region/0')).toBe(2);
  });

  it('each region on its own', async () => {
    const service = new AvalancheForecastService();
    rows = url => (url.includes('/3011/') ? recordedNve().tromso : url.includes('/3045/') ? recordedNve().oslo : recordedNve().nordenskioldLand);
    const states: unknown[] = [];
    for (const { latitude, longitude } of [LONGYEARBYEN, TROMSO, OSLO]) {
      const answer = await service.getForecastAt(latitude, longitude);
      states.push(answer.state === 'region' && answer.days[0]);
    }
    expect(states).toMatchObject([{ level: 3 }, { level: 1 }, { state: 'none' }]);
    expect(count('/Region/0')).toBe(1);
  });

  it('an answer of yesterday is not used after midnight in Norway', async () => {
    vi.setSystemTime(Date.parse('2026-12-26T22:58:00Z'));
    const service = new AvalancheForecastService();
    await land(service);
    // Two minutes later it is the 27th there, and still the 26th in UTC. The held answer is 2 minutes old.
    wait(2 * MINUTE);
    const answer = await land(service);
    expect(asked()).toEqual([REGIONS, LAND_DAYS, `${BASE}/Warning/Region/3003/2/2026-12-27/2026-12-29`]);
    expect(answer).toMatchObject({ days: [{ date: '2026-12-27', level: 3 }, { state: 'none' }, { state: 'unreadable' }] });
  });

  it('nothing with caching off', async () => {
    setCaching(false);
    const service = new AvalancheForecastService();
    await land(service);
    await land(service);
    expect(asked()).toEqual([REGIONS, LAND_DAYS, REGIONS, LAND_DAYS]);
  });

  it('nothing of a call with caching off, once it is on', async () => {
    setCaching(false);
    const service = new AvalancheForecastService();
    await land(service);
    setCaching(true);
    await land(service);
    expect(asked()).toEqual([REGIONS, LAND_DAYS, REGIONS, LAND_DAYS]);
  });

  it('no list with an outline that was cut: a failure, then the region from a second request', async () => {
    const [outline] = nveRegion(3011).Polygon as string[];
    const cut = outline.split(' ').slice(0, 4).join(' ');
    regions = () => recordedNve().regions.map(region => (region.Id === 3011 ? { ...region, Polygon: [cut] } : region));
    rows = () => recordedNve().tromso;
    const service = new AvalancheForecastService();
    const tromso = (): ReturnType<typeof land> => service.getForecastAt(TROMSO.latitude, TROMSO.longitude);
    await expect(tromso()).rejects.toMatchObject({ reason: 'unreadable answer' });
    regions = () => recordedNve().regions;
    expect(await tromso()).toMatchObject({ state: 'region', region: { id: 3011 } });
    expect(count('/Region/0')).toBe(2);
  });

  it('no list with an outline that cannot be read, although it answers', async () => {
    regions = () => [nveRegion(3003), { ...nveRegion(3045), Polygon: ['x'] }];
    const service = new AvalancheForecastService();
    expect(await land(service)).toMatchObject({ state: 'region' });
    await land(service);
    expect([count('/Region/0'), count('/Warning/')]).toEqual([2, 1]);
  });

  it.each<[string, (rows: NveRow[]) => NveRow[]]>([
    ['is missing', all => all.slice(0, 2)],
    ['is damaged', ([one, two, three]) => [one, two, { ...three, DangerLevel: '7' }]],
    ['is a zero row of another region', ([one, two, three]) => [one, two, { ...three, RegionId: 3002 }]],
    ['is beside one that cannot be read', all => [...all, { ...all[0], DangerLevel: '' }]]
  ])('no forecast when a row %s', async (_, change) => {
    rows = () => change(recordedNve().nordenskioldLand);
    const service = new AvalancheForecastService();
    expect(await land(service)).toMatchObject({ days: [{ level: 3 }, { level: 3 }, {}] });
    await land(service);
    expect([count('/Region/0'), count('/Warning/')]).toEqual([1, 2]);
  });
});

describe('a failure', () => {
  const rejection = (fields: object): (() => never) => () => {
    throw Object.assign(new Error('secret 78.2232 Nordenskiöld'), fields);
  };
  const FAILURES: Array<[string, () => unknown, string]> = [
    ['500', rejection({ response: { status: 500, data: { Message: 'An error has occurred.' } } }), 'not available'],
    ['404', rejection({ response: { status: 404 } }), 'not available'],
    ['302', rejection({ response: { status: 302 } }), 'not available'],
    ['429', rejection({ response: { status: 429 } }), 'rate limit'],
    ['a timeout', rejection({ code: 'ECONNABORTED' }), 'timed out'],
    ['an oversize', rejection({ code: 'ERR_BAD_RESPONSE', message: 'maxContentLength size of 1 exceeded' }), 'too large'],
    ['a refused connection', rejection({ code: 'ECONNREFUSED' }), 'could not connect'],
    ['another error', rejection({}), 'not available'],
    ['null', () => null, 'unreadable answer'],
    ['an object', () => ({}), 'unreadable answer'],
    ['a page', () => '<html></html>', 'unreadable answer']
  ];

  it.each(FAILURES)('of the regions, %s: fixed text, asked again at the next call', async (_, answer, reason) => {
    regions = answer;
    const service = new AvalancheForecastService();
    const error = await land(service).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AvalancheForecastError);
    expect(error).toMatchObject({ reason, message: failure(reason) });
    regions = () => recordedNve().regions;
    expect(await land(service)).toMatchObject({ state: 'region' });
    expect(count('/Region/0')).toBe(2);
  });

  it.each(FAILURES)('of the forecast, %s: the same, and the regions are kept', async (_, answer, reason) => {
    rows = answer;
    const service = new AvalancheForecastService();
    await expect(land(service)).rejects.toMatchObject({ reason, message: failure(reason) });
    rows = () => recordedNve().nordenskioldLand;
    expect(await land(service)).toMatchObject({ days: [{ level: 3 }, {}, {}] });
    expect([count('/Region/0'), count('/Warning/')]).toEqual([1, 2]);
  });

  it('an empty region list, and a point in no region while an outline cannot be read', async () => {
    regions = () => [];
    await expect(land(new AvalancheForecastService())).rejects.toMatchObject({ reason: 'unreadable answer' });
    regions = () => [nveRegion(3045), { ...nveRegion(3003), Polygon: [] }];
    await expect(land(new AvalancheForecastService())).rejects.toMatchObject({ reason: 'unreadable answer' });
    expect(count('/Warning/')).toBe(0);
  });

  it('a spent budget is a timeout, with no request', async () => {
    const service = new AvalancheForecastService();
    await expect(runWithToolBudget(0, () => land(service))).rejects.toMatchObject({ reason: 'timed out' });
    expect(mockGet).not.toHaveBeenCalled();
  });
});

it('no log line holds a coordinate, a region or an address', async () => {
  const run = async (): Promise<void> => {
    await land(new AvalancheForecastService()).catch(() => undefined);
  };
  regions = () => [nveRegion(3045), null];
  await run();
  regions = () => Array.from({ length: 201 }, () => nveRegion(3003));
  rows = () => [];
  await run();
  rows = () => null;
  await run();
  rows = () => {
    throw Object.assign(new Error(LAND_DAYS), { response: { status: 500 }, config: { url: LAND_DAYS } });
  };
  await run();
  expect(warn.mock.calls).toEqual([
    ['NVE avalanche region not known', { service: 'NVE' }],
    ['NVE avalanche region list exceeds max entries', { service: 'NVE', maxEntries: 200, securityEvent: true }],
    ['NVE avalanche forecast has a day that could not be read', { service: 'NVE' }],
    ['NVE avalanche region list exceeds max entries', { service: 'NVE', maxEntries: 200, securityEvent: true }],
    ['NVE avalanche answer not usable', { service: 'NVE', status: 200 }],
    ['NVE avalanche region list exceeds max entries', { service: 'NVE', maxEntries: 200, securityEvent: true }],
    ['NVE avalanche request failed', { service: 'NVE', status: 500 }]
  ]);
});
