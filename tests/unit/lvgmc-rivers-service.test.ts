/**
 * Unit tests for `LvgmcRiversService` (`src/services/lvgmcRivers.ts`): the two reads through the shared suite of the
 * garnish readers, then what is this service's own. The bodies were recorded on 2026-12-28.
 */

import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGet, mockCreate } = vi.hoisted(() => {
  const get = vi.fn();
  return { mockGet: get, mockCreate: vi.fn(() => ({ get })) };
});
vi.mock('axios', async (importOriginal) => {
  const actual = await importOriginal<typeof import('axios')>();
  return { ...actual, default: { ...actual.default, create: mockCreate } };
});

import { LvgmcObservationsService } from '../../src/services/lvgmcObservations.js';
import { LvgmcRiversService } from '../../src/services/lvgmcRivers.js';
import { Cache } from '../../src/utils/cache.js';
import { logger } from '../../src/utils/logger.js';
import {
  LVGMC_RIVER_READINGS_PARAMS,
  LVGMC_RIVER_STATIONS_PARAMS,
  parseLvgmcRiverReadings,
  parseLvgmcRiverStations
} from '../../src/utils/lvgmcRivers.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';
import { describeGarnishRead } from '../helpers/garnishReadContract.js';
import { LATVIAN_NOW as NOW } from '../helpers/nationalGaugeFixtures.js';

const text = (name: string): string => readFileSync(new URL(`../fixtures/lvgmc-rivers/${name}.json`, import.meta.url), 'utf8');
const fixture = (name: string): unknown => JSON.parse(text(name));
/** The list with its first `count` rows, consistent in itself, as while the portal fills the table. */
const listOf = (count: number): unknown => {
  const body = fixture('stations') as { result: { total: number; records: unknown[] } };
  body.result.records = body.result.records.slice(0, count);
  body.result.total = count;
  return body;
};
const URL_ = 'https://data.gov.lv/dati/api/3/action/datastore_search';

const shared = {
  service: 'LvgmcRivers',
  contact: 'the Latvian river gauge service',
  make: () => new LvgmcRiversService(),
  accept: 'application/json',
  maxBytes: 1_048_576,
  nowMs: NOW
} as const;
const secrets = () => ['data.gov.lv', 'HD073141', 'Daugavpils', '55.86', '26.52'];

describeGarnishRead<LvgmcRiversService>(mockGet, mockCreate, {
  ...shared,
  secrets: secrets(),
  operation: 'getStations',
  label: 'Latvian river station list',
  call: service => service.getStations(),
  body: () => fixture('stations'),
  client: 0,
  unusable: [['the readings', () => fixture('readings')], ['19 stations', () => listOf(19)]]
});

describeGarnishRead<LvgmcRiversService>(mockGet, mockCreate, {
  ...shared,
  secrets: secrets(),
  operation: 'getReadings',
  label: 'Latvian river readings',
  call: service => service.getReadings(),
  body: () => fixture('readings'),
  client: 1,
  unusable: [['the list', () => fixture('stations')], ['other quantities', () => fixture('other-quantities')]]
});

describe('LvgmcRiversService', () => {
  const ok = (data: unknown) => Promise.resolve({ data, status: 200 });
  const outcome = (call: Promise<unknown>): Promise<string> => call.then(() => 'an answer', (error: Error) => error.message);
  const down = () => Promise.reject(Object.assign(new Error('boom'), { code: 'ECONNABORTED' }));
  const isList = (options: { params: Record<string, unknown> }): boolean =>
    options.params.resource_id === LVGMC_RIVER_STATIONS_PARAMS.resource_id;

  beforeEach(() => {
    mockGet.mockReset();
    // The service and its cache move together (G306).
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    for (const level of ['warn', 'info', 'debug', 'error'] as const) vi.spyOn(logger, level).mockImplementation(() => undefined);
    mockGet.mockImplementation((_url: string, options: { params: Record<string, unknown> }) =>
      ok(fixture(isList(options) ? 'stations' : 'readings')));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('asks for the whole country, and keeps raw facts for 12 hours and 10 minutes', async () => {
    const set = vi.spyOn(Cache.prototype, 'set');
    const service = new LvgmcRiversService();
    const stations = await service.getStations();
    const readings = await service.getReadings();
    // No coordinate and no station goes out.
    expect(mockGet.mock.calls).toEqual([
      [URL_, { params: LVGMC_RIVER_STATIONS_PARAMS }],
      [URL_, { params: LVGMC_RIVER_READINGS_PARAMS }]
    ]);
    expect(stations).toEqual(parseLvgmcRiverStations(fixture('stations'), NOW));
    expect(readings).toEqual(parseLvgmcRiverReadings(fixture('readings')));
    expect(set.mock.calls).toEqual([
      ['lvgmc-river:stations', stations, 43_200_000],
      ['lvgmc-river:readings', readings, 600_000]
    ]);

    vi.setSystemTime(NOW + 600_000);
    await service.getReadings();
    expect(mockGet).toHaveBeenCalledTimes(2);
    vi.setSystemTime(NOW + 600_001);
    await service.getReadings();
    expect(mockGet).toHaveBeenCalledTimes(3);
    vi.setSystemTime(NOW + 43_200_000);
    await service.getStations();
    expect(mockGet).toHaveBeenCalledTimes(3);
    vi.setSystemTime(NOW + 43_200_001);
    await service.getStations();
    expect(mockGet).toHaveBeenCalledTimes(4);
  });

  it.each([[79, 600_000], [80, 43_200_000]])('a consistent list of %i stations is held for %i ms (G410)', async (count, ttl) => {
    mockGet.mockImplementation(() => ok(listOf(count)));
    const service = new LvgmcRiversService();
    expect(await service.getStations()).toHaveLength(count);
    vi.setSystemTime(NOW + ttl);
    await service.getStations();
    expect(mockGet).toHaveBeenCalledTimes(1);
    vi.setSystemTime(NOW + ttl + 1);
    await service.getStations();
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('one breaker for both reads, and none of the weather reader', async () => {
    const service = new LvgmcRiversService();
    const kept = await service.getReadings();
    mockGet.mockImplementation(down);
    await outcome(service.getStations());
    vi.setSystemTime(NOW + 600_001);
    await outcome(service.getReadings());
    await outcome(service.getStations());
    expect(mockGet).toHaveBeenCalledTimes(4);
    expect(await outcome(service.getStations())).toBe('Latvian river station list request skipped: the source is resting');
    expect(await outcome(service.getReadings())).toBe('Latvian river readings request skipped: the source is resting');
    expect(mockGet).toHaveBeenCalledTimes(4);
    expect(await outcome(new LvgmcObservationsService().getStations())).toBe('Latvian station list request timed out');
    expect(mockGet).toHaveBeenCalledTimes(5);
    expect(kept.size).toBe(74);
  });

  it('a spent tool budget is the timeout text, with no request (G249)', async () => {
    const service = new LvgmcRiversService();
    expect(await runWithToolBudget(0, () => outcome(service.getStations()))).toBe('Latvian river station list request timed out');
    expect(await runWithToolBudget(0, () => outcome(service.getReadings()))).toBe('Latvian river readings request timed out');
    expect(mockGet).not.toHaveBeenCalled();
  });
});
