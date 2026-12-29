/**
 * Unit tests for `FoenRiversService` (`src/services/foenRivers.ts`). It POSTs and holds its answers with the cache off,
 * so the shared suite of the GET readers does not fit: the same rules are here. Bodies recorded on 2026-12-28.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGet, mockPost, mockCreate } = vi.hoisted(() => {
  const get = vi.fn();
  const post = vi.fn();
  return { mockGet: get, mockPost: post, mockCreate: vi.fn(() => ({ get, post })) };
});
vi.mock('axios', async (importOriginal) => {
  const actual = await importOriginal<typeof import('axios')>();
  return { ...actual, default: { ...actual.default, create: mockCreate } };
});

import { CacheConfig } from '../../src/config/cache.js';
import { CIRCUIT_BREAKER } from '../../src/config/circuitBreaker.js';
import { FoenRiversService } from '../../src/services/foenRivers.js';
import { Cache } from '../../src/utils/cache.js';
import { FOEN_STATIONS_QUERY, foenReadingsQuery, parseFoenReadings, parseFoenStations } from '../../src/utils/foenRivers.js';
import { wasLogged } from '../../src/utils/loggedFailure.js';
import { logger } from '../../src/utils/logger.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';
import { foenAnswer, foenList, foenListRows, foenReadings } from '../helpers/foenRiverFixtures.js';
import { SWISS_NOW as NOW } from '../helpers/nationalGaugeFixtures.js';

const URL_ = 'https://data.bafu.admin.ch/api';
const IDS = ['2135', '2500'];
const HOLD = 600_000;
const savedCache = CacheConfig.enabled;
const savedBreaker = CIRCUIT_BREAKER.enabled;
const setCache = (enabled: boolean): void => {
  (CacheConfig as { enabled: boolean }).enabled = enabled;
};
const ok = (data: unknown) => Promise.resolve({ data, status: 200 });
const answer = (_url: string, body: { query: string }): Promise<unknown> => ok(foenAnswer(body.query));
const failure = (props: { code?: string; message?: string; status?: number }): Error =>
  Object.assign(new Error(props.message ?? `boom ${URL_} 2135 Aare`), {
    code: props.code,
    response: props.status === undefined ? undefined : { status: props.status }
  });
const outcome = (call: Promise<unknown>): Promise<string> => call.then(() => 'an answer', (error: Error) => error.message);
/** `count` stations in service. */
const listOf = (count: number): unknown => {
  const row = foenListRows().find(({ status }) => status === 'Aufgebaut')!;
  return foenList(Array.from({ length: count }, (_, i) => ({ ...row, no: String(3000 + i) })));
};

type Read = [operation: string, label: string, call: (service: FoenRiversService) => Promise<unknown>, unusable: () => unknown];
const READS: Read[] = [
  ['getStations', 'Swiss river station list', (s: FoenRiversService) => s.getStations(), () => listOf(99)],
  ['getReadings', 'Swiss river readings', (s: FoenRiversService) => s.getReadings(IDS), () => ({ ...(foenReadings([]) as object), errors: [{ message: 'x' }] })]
];

let clock: number;
beforeEach(() => {
  mockGet.mockReset();
  mockPost.mockReset().mockImplementation(answer);
  mockCreate.mockClear();
  setCache(true);
  // The service and its cache move together (G306); the breaker's clock is another one.
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  clock = 1_000;
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
  for (const level of ['warn', 'info', 'debug', 'error'] as const) vi.spyOn(logger, level).mockImplementation(() => undefined);
});
afterEach(() => {
  setCache(savedCache);
  CIRCUIT_BREAKER.enabled = savedBreaker;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe.each(READS)('%s', (operation, label, call, unusable) => {
  it('bounds its client: the byte limit both ways, no redirect, 15 seconds', () => {
    new FoenRiversService();
    const config = (mockCreate.mock.calls as unknown[][])[operation === 'getStations' ? 0 : 1]![0] as Record<string, unknown>;
    const bytes = operation === 'getStations' ? 2_097_152 : 1_048_576;
    expect(config).toMatchObject({ maxContentLength: bytes, maxBodyLength: bytes, maxRedirects: 0, timeout: 15_000 });
  });

  it.each<[string, Parameters<typeof failure>[0], string]>([
    ['429', { status: 429 }, `${label} rate limit exceeded`],
    ['403, the refusal of too many requests', { status: 403 }, `${label} returned status 403`],
    ['503', { status: 503 }, `${label} server error (status 503)`],
    ['301', { status: 301 }, `${label} returned status 301`],
    ['oversize', { code: 'ERR_BAD_RESPONSE', message: 'maxContentLength size of 1 exceeded' }, `${label} response too large`],
    ['timeout', { code: 'ECONNABORTED' }, `${label} request timed out`],
    ['refused', { code: 'ECONNREFUSED' }, 'Unable to connect to the Swiss river gauge service'],
    ['unknown', { code: 'EWHATEVER' }, 'Unknown error occurred while contacting the Swiss river gauge service']
  ])('maps %s to a fixed text: one request, one warn, marked logged, not held', async (_name, props, text) => {
    mockPost.mockImplementation(() => Promise.reject(failure(props)));
    const service = new FoenRiversService();
    const error = await call(service).catch((e: unknown) => e);
    expect((error as Error).message).toBe(text);
    expect(wasLogged(error)).toBe(true);
    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(vi.mocked(logger.warn).mock.calls).toEqual([
      [`${label} request failed`, { service: 'FoenRivers', operation, status: props.status, code: props.code }]
    ]);
    mockPost.mockImplementation(answer);
    await call(service);
    expect(mockPost).toHaveBeenCalledTimes(2);
  });

  it.each([['an empty body', () => ''], ['a refused body', unusable]] as Array<[string, () => unknown]>)('refuses %s with one warn and does not hold it', async (_name, body) => {
    mockPost.mockImplementation(() => ok(body()));
    const service = new FoenRiversService();
    expect(await outcome(call(service))).toBe(`${label} returned an unusable response`);
    expect(vi.mocked(logger.warn).mock.calls.map(([, fields]) => fields)).toEqual([expect.objectContaining({ code: 'UNUSABLE_BODY', status: 200 })]);
    await outcome(call(service));
    expect(mockPost).toHaveBeenCalledTimes(2);
  });

  it('holds its answer for ten minutes with the cache off too, as FOEN asks', async () => {
    setCache(false);
    const service = new FoenRiversService();
    const first = await call(service);
    vi.setSystemTime(NOW + HOLD);
    expect(await call(service)).toEqual(first);
    expect(mockPost).toHaveBeenCalledTimes(1);
    vi.setSystemTime(NOW + HOLD + 1);
    await call(service);
    expect(mockPost).toHaveBeenCalledTimes(2);
  });

  it('a spent tool budget is the timeout text, with no request (G249)', async () => {
    expect(await runWithToolBudget(0, () => outcome(call(new FoenRiversService())))).toBe(`${label} request timed out`);
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('a budget that ends in flight: that caller gets the timeout text, the other one the answer of the one request', async () => {
    let release!: () => void;
    mockPost.mockImplementation((url: string, body: { query: string }) => new Promise(resolve => { release = () => resolve(answer(url, body)); }));
    const service = new FoenRiversService();
    vi.useFakeTimers({ now: NOW });
    const budgetClock = { now: () => Date.now() };
    const short = outcome(runWithToolBudget(1_000, () => call(service), budgetClock));
    const long = runWithToolBudget(55_000, () => call(service), budgetClock);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await short).toBe(`${label} request timed out`);
    release();
    expect(await long).toBeDefined();
    expect(mockPost).toHaveBeenCalledTimes(1);
  });
});

describe('FoenRiversService', () => {
  it('posts the two queries; the numbers are the only sign of the place, sorted and once each', async () => {
    const set = vi.spyOn(Cache.prototype, 'set');
    const service = new FoenRiversService();
    const stations = await service.getStations();
    const readings = await service.getReadings(['2500', '2135', '2500']);
    expect(mockPost.mock.calls.map(args => (args as unknown[]).slice(0, 2))).toEqual([
      [URL_, { query: FOEN_STATIONS_QUERY }],
      [URL_, { query: foenReadingsQuery(IDS, NOW) }]
    ]);
    expect(mockGet).not.toHaveBeenCalled();
    expect(stations).toEqual(parseFoenStations(foenList()));
    expect(readings).toEqual(parseFoenReadings(foenAnswer(foenReadingsQuery(IDS, NOW)), IDS));
    // The recorded list is cut to 105 stations, so it is held as a short one.
    expect(set.mock.calls).toEqual([['foen-river:stations', stations, HOLD], ['foen-river:2135:2500', readings, HOLD]]);
    await service.getReadings(IDS);
    expect(mockPost).toHaveBeenCalledTimes(2);
    await service.getReadings(['2135']);
    expect(mockPost).toHaveBeenCalledTimes(3);
  });

  it.each([[239, true, HOLD], [240, true, 43_200_000], [240, false, HOLD]])('a list of %i stations, cache %s: %i ms', async (count, cache, ttl) => {
    setCache(cache);
    mockPost.mockImplementation(() => ok(listOf(count)));
    const service = new FoenRiversService();
    expect(await service.getStations()).toHaveLength(count);
    vi.setSystemTime(NOW + ttl);
    await service.getStations();
    expect(mockPost).toHaveBeenCalledTimes(1);
    vi.setSystemTime(NOW + ttl + 1);
    await service.getStations();
    expect(mockPost).toHaveBeenCalledTimes(2);
  });

  it('the window is that of the request, not of the start of the server', async () => {
    const service = new FoenRiversService();
    vi.setSystemTime(NOW + 3_600_000);
    await service.getReadings(IDS);
    expect((mockPost.mock.calls[0] as unknown[])[1]).toEqual({ query: foenReadingsQuery(IDS, NOW + 3_600_000) });
  });

  it.each([[[]], [['213']], [['2135', '"]}}}']], [['21350']]])('numbers %j: nothing is sent (G5)', async ids => {
    expect(await outcome(new FoenRiversService().getReadings(ids))).toBe('Swiss river station number is not usable');
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('one breaker for both reads: it rests after three failures, for 60 seconds; with its switch off it does not', async () => {
    mockPost.mockImplementation(() => Promise.reject(failure({ code: 'ECONNABORTED' })));
    const service = new FoenRiversService();
    await outcome(service.getStations());
    await outcome(service.getReadings(IDS));
    await outcome(service.getStations());
    expect(mockPost).toHaveBeenCalledTimes(3);
    expect(await outcome(service.getReadings(IDS))).toBe('Swiss river readings request skipped: the source is resting');
    expect(await outcome(service.getStations())).toBe('Swiss river station list request skipped: the source is resting');
    expect(mockPost).toHaveBeenCalledTimes(3);
    clock += 60_000;
    mockPost.mockImplementation(answer);
    expect(await outcome(service.getStations())).toBe('an answer');

    CIRCUIT_BREAKER.enabled = false;
    mockPost.mockReset().mockImplementation(() => Promise.reject(failure({ code: 'ECONNABORTED' })));
    const free = new FoenRiversService();
    for (let i = 0; i < 5; i++) await outcome(free.getStations());
    expect(mockPost).toHaveBeenCalledTimes(5);
  });

  it('puts no URL, station or river in a thrown text or a log argument (G123)', async () => {
    const service = new FoenRiversService();
    const thrown: string[] = [];
    mockPost.mockImplementation(() => ok(`<x>${URL_} 2135 Aare`));
    thrown.push(await outcome(service.getReadings(IDS)));
    mockPost.mockImplementation(() => Promise.reject(failure({ code: 'ECONNREFUSED' })));
    for (let i = 0; i < 4; i++) thrown.push(await outcome(service.getReadings(IDS)));
    const logged = [logger.warn, logger.info, logger.debug, logger.error].flatMap(spy => vi.mocked(spy).mock.calls as unknown[][]);
    const text = JSON.stringify([thrown, logged]);
    expect(text).toContain('"state":"opened"');
    for (const secret of ['http', 'bafu', '2135', '2500', 'Aare']) expect(text).not.toContain(secret);
  });
});
