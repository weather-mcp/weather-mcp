/**
 * Unit tests for `ChmiRiversService` (`src/services/chmiRivers.ts`): the two reads through the shared suite of the
 * garnish readers, then what is this service's own. The bodies are CHMI's, recorded on 2026-12-28.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGet, mockCreate } = vi.hoisted(() => {
  const get = vi.fn();
  return { mockGet: get, mockCreate: vi.fn(() => ({ get })) };
});
vi.mock('axios', async (importOriginal) => {
  const actual = await importOriginal<typeof import('axios')>();
  return { ...actual, default: { ...actual.default, create: mockCreate } };
});

import { ChmiObservationsService } from '../../src/services/chmiObservations.js';
import { ChmiRiversService } from '../../src/services/chmiRivers.js';
import { Cache } from '../../src/utils/cache.js';
import { parseChmiRiverFile, parseChmiRiverStations } from '../../src/utils/chmiRivers.js';
import { logger } from '../../src/utils/logger.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';
import { CHMI_RIVER_NOW as NOW, levelFile, riverFixture, riverId } from '../helpers/chmiRiverFixtures.js';
import { describeGarnishRead } from '../helpers/garnishReadContract.js';

const NUSLE = riverId('200600');
const VYTON = riverId('200700');
const BASE = 'https://opendata.chmi.cz/hydrology/now';
const SECRETS = ['chmi.cz', '200600', 'Nusle', 'Botič', '50.0', '14.4'];

const shared = {
  service: 'ChmiRivers',
  contact: 'the Czech river gauge service',
  make: () => new ChmiRiversService(),
  accept: 'application/json',
  secrets: SECRETS
} as const;

describeGarnishRead<ChmiRiversService>(mockGet, mockCreate, {
  ...shared,
  secrets: [...SECRETS],
  operation: 'getStations',
  label: 'Czech river station list',
  call: service => service.getStations(),
  body: () => riverFixture('stations-cut'),
  client: 0,
  maxBytes: 1_048_576,
  unusable: [
    ['an empty list', () => ({ data: { data: { header: 'objID,STATION_NAME,STREAM_NAME,GEOGR1,GEOGR2', values: [] } } })],
    ['a station file', () => riverFixture('200600')]
  ]
});

describeGarnishRead<ChmiRiversService>(mockGet, mockCreate, {
  ...shared,
  secrets: [...SECRETS],
  operation: 'getReadings',
  label: 'Czech river readings',
  call: service => service.getReadings(NUSLE),
  body: () => riverFixture('200600'),
  client: 1,
  maxBytes: 524_288,
  unusable: [
    ['the file of another station', () => riverFixture('200700')],
    ['the list', () => riverFixture('stations-cut')]
  ]
});

describe('ChmiRiversService', () => {
  const ok = (data: unknown) => Promise.resolve({ data, status: 200 });
  const text = (call: Promise<unknown>): Promise<string> => call.then(() => 'an answer', (error: Error) => error.message);
  const down = () => Promise.reject(Object.assign(new Error('boom'), { code: 'ECONNABORTED' }));

  beforeEach(() => {
    mockGet.mockReset();
    // The service and its cache move together (G306).
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    for (const level of ['warn', 'info', 'debug', 'error'] as const) vi.spyOn(logger, level).mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('asks for the two files by address alone, and keeps raw facts for 12 hours and 10 minutes', async () => {
    const set = vi.spyOn(Cache.prototype, 'set');
    mockGet.mockImplementation((url: string) => ok(riverFixture(url.includes('meta1') ? 'stations-cut' : '200600')));
    const service = new ChmiRiversService();
    const stations = await service.getStations();
    const file = await service.getReadings(NUSLE);
    expect(mockGet.mock.calls).toEqual([
      [`${BASE}/metadata/meta1.json`, { params: {} }],
      [`${BASE}/data/0-203-1-200600.json`, { params: {} }]
    ]);
    // No age and no choice in either.
    expect(stations).toEqual(parseChmiRiverStations(riverFixture('stations-cut')));
    expect(file).toEqual(parseChmiRiverFile(riverFixture('200600'), NUSLE));
    expect(set.mock.calls).toEqual([
      ['chmi-river:stations', stations, 43_200_000],
      ['chmi-river:0-203-1-200600', file, 600_000]
    ]);

    vi.setSystemTime(NOW + 599_999);
    await service.getReadings(NUSLE);
    expect(mockGet).toHaveBeenCalledTimes(2);
    vi.setSystemTime(NOW + 600_001);
    await service.getReadings(NUSLE);
    expect(mockGet).toHaveBeenCalledTimes(3);
    vi.setSystemTime(NOW + 43_199_999);
    await service.getStations();
    expect(mockGet).toHaveBeenCalledTimes(3);
    vi.setSystemTime(NOW + 43_200_001);
    await service.getStations();
    expect(mockGet).toHaveBeenCalledTimes(4);
  });

  it('two stations at once are two requests, each with its own file', async () => {
    mockGet.mockImplementation((url: string) => ok(riverFixture(/(\d{6})\.json$/.exec(url)![1]!)));
    const service = new ChmiRiversService();
    const [nusle, vyton, again] = await Promise.all([
      service.getReadings(NUSLE), service.getReadings(VYTON), service.getReadings(NUSLE)
    ]);
    expect(Object.keys(nusle)).toEqual(['level', 'discharge']);
    expect(Object.keys(vyton)).toEqual(['level']);
    expect(again).toBe(nusle);
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it.each(['0-203-1-200600/..', '../metadata/meta1', '', 'chmi-river:x', '0-203-1-200600\n'])(
    'station number %j: refused before any request, with fixed text (G5)',
    async id => {
      expect(await text(new ChmiRiversService().getReadings(id))).toBe('Czech river station number is not usable');
      expect(mockGet).not.toHaveBeenCalled();
    }
  );

  it('one breaker for the list and the files, and none of the weather reader', async () => {
    mockGet.mockImplementation((url: string) => ok(riverFixture(url.includes('meta1') ? 'stations-cut' : '200600')));
    const service = new ChmiRiversService();
    const kept = await service.getReadings(NUSLE);
    mockGet.mockImplementation(down);
    await text(service.getStations());
    await text(service.getReadings(VYTON));
    await text(service.getStations());
    expect(mockGet).toHaveBeenCalledTimes(4);
    expect(await text(service.getStations())).toBe('Czech river station list request skipped: the source is resting');
    expect(await text(service.getReadings(VYTON))).toBe('Czech river readings request skipped: the source is resting');
    expect(mockGet).toHaveBeenCalledTimes(4);
    // A kept file is still given, and the weather reader still asks.
    expect(await service.getReadings(NUSLE)).toBe(kept);
    expect(await text(new ChmiObservationsService().getStations())).toBe('Czech station list request timed out');
    expect(mockGet).toHaveBeenCalledTimes(5);
  });

  it('a spent tool budget is the timeout text, with no request (G249)', async () => {
    const service = new ChmiRiversService();
    expect(await runWithToolBudget(0, () => text(service.getStations()))).toBe('Czech river station list request timed out');
    expect(await runWithToolBudget(0, () => text(service.getReadings(NUSLE)))).toBe('Czech river readings request timed out');
    expect(mockGet).not.toHaveBeenCalled();
  });

  it('a file that fails is asked for again, and the next good one is kept', async () => {
    const service = new ChmiRiversService();
    mockGet.mockImplementation(down);
    await text(service.getReadings(NUSLE));
    mockGet.mockImplementation(() => ok(levelFile('200600', 50)));
    expect((await service.getReadings(NUSLE)).level?.rows[0]?.value).toBe(50);
    await service.getReadings(NUSLE);
    expect(mockGet).toHaveBeenCalledTimes(2);
  });
});
