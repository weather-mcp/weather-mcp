/**
 * The rain gauges of the Environment Agency: the pure module (`src/utils/eaRainfall.ts`) and the service
 * (`src/services/eaRainfall.ts`).
 *
 * The bodies in `tests/fixtures/ea-rainfall/` were recorded on 2026-12-27 (the list is cut to 26 stations). Limits
 * and texts are literals (G160). `vi.mock('axios')` exposes only `default.create`; no socket is opened.
 */

import { readFileSync } from 'node:fs';
import { describe, it, expect, beforeEach, afterEach, vi, type MockInstance } from 'vitest';

const { mockGet, mockCreate } = vi.hoisted(() => {
  const mockGet = vi.fn();
  return { mockGet, mockCreate: vi.fn(() => ({ get: (...args: unknown[]) => mockGet(...args) })) };
});
vi.mock('axios', () => ({ default: { create: mockCreate } }));

import { CacheConfig } from '../../src/config/cache.js';
import { IMPERIAL_PREFERENCES, METRIC_PREFERENCES } from '../../src/config/units.js';
import { EaRainfallService } from '../../src/services/eaRainfall.js';
import { Cache } from '../../src/utils/cache.js';
import {
  eaRainReadingParams,
  formatEaRainSection,
  isInEaRainBox,
  nearestRainGauges,
  parseEaRainReadings,
  parseEaRainStations,
  rainInLastDay,
  rangeReachesYesterday,
  type EaRainReading
} from '../../src/utils/eaRainfall.js';
import { wasLogged } from '../../src/utils/loggedFailure.js';
import { logger } from '../../src/utils/logger.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';

const NOW = Date.parse('2026-12-27T02:20:00Z');
const MIN = 60_000;
const QUARTER = 15 * MIN;
const HOUR = 60 * MIN;
const NEWEST = Date.parse('2026-12-27T02:15:00Z');
const MEASURES = 'http://environment.data.gov.uk/flood-monitoring/id/measures/';
const PLAIN = '-rainfall-tipping_bucket_raingauge-t-15_min-mm';

const capture = (name: string): { items: Array<Record<string, unknown>> } =>
  JSON.parse(readFileSync(new URL(`../fixtures/ea-rainfall/${name}.json`, import.meta.url), 'utf8'));
const LIST = capture('stations');
const READINGS = capture('readings-592860');
const MEASURE = `${MEASURES}592860${PLAIN}`;
const RECORDED = parseEaRainReadings(READINGS, MEASURE);
const UNUSABLE = 'Environment Agency rainfall response is not usable';

/** `count` quarter-hours of 0.2 mm that end at `newest`. */
const rows = (count: number, newest = NEWEST, value: EaRainReading['value'] = 0.2): EaRainReading[] =>
  Array.from({ length: count }, (_unused, i) => ({ timeMs: newest - i * QUARTER, value }));

describe('the gauge list', () => {
  const stations = parseEaRainStations(LIST);

  it('keeps the gauges with a position and one plain measure', () => {
    expect(stations.map(({ ref }) => ref).sort()).toEqual([
      '1822SO', '254336TP', '256230TP', '263541TP', '559100R', '592464', '592848', '592850', '592860', '593321',
      '593362', '605324', '613467', 'E7190', 'E7190-anglian', 'E7190-southern', 'E7295'
    ]);
    expect(stations.find(({ ref }) => ref === '592860')).toEqual({
      ref: '592860', latitude: 54.56648, longitude: -3.063261, measureId: MEASURE
    });
  });

  it('knows a gauge by its notation: the three stations E7190 are three gauges', () => {
    const three = stations.filter(({ ref }) => ref.startsWith('E7190'));
    expect(three.map(({ ref, latitude, measureId }) => [ref, latitude, measureId])).toEqual([
      ['E7190', 50.811276, `${MEASURES}E7190${PLAIN}`],
      ['E7190-southern', 50.811276, `${MEASURES}E7190-southern${PLAIN}`],
      ['E7190-anglian', 53.37292, `${MEASURES}E7190-anglian${PLAIN}`]
    ]);
  });

  const good = LIST.items.find(({ notation }) => notation === '592860')!;
  const measure = (good.measures as Array<Record<string, unknown>>)[0];
  it.each<[string, Record<string, unknown>]>([
    ['no position', { lat: undefined }],
    ['a position that is text', { lat: '54.5' }],
    ['a list of positions', { long: [-3, -2] }],
    ['a position outside the globe', { lat: 91 }],
    ['an empty number', { notation: '' }],
    ['no number', { notation: undefined }],
    ['a number that is no safe path', { notation: '592860/../x' }],
    ['a measure of another station', { notation: '592861' }],
    ['another unit', { measures: [{ ...measure, unitName: '---' }] }],
    ['another period', { measures: [{ ...measure, period: 3600 }] }],
    ['two plain measures', { measures: [measure, measure] }],
    ['no measures', { measures: undefined }]
  ])('leaves out a station with %s', (_name, fields) => {
    const other = LIST.items.find(({ notation }) => notation === '593321')!;
    expect(parseEaRainStations({ items: [{ ...good, ...fields }, other] }).map(({ ref }) => ref)).toEqual(['593321']);
  });

  it('takes a single measure that is not in a list', () => {
    expect(parseEaRainStations({ items: [{ ...good, measures: measure }] })).toHaveLength(1);
  });

  it('leaves out both rows of one number', () => {
    const other = LIST.items.find(({ notation }) => notation === '593321')!;
    expect(parseEaRainStations({ items: [good, { ...good, lat: 51 }, other] }).map(({ ref }) => ref)).toEqual(['593321']);
  });

  it.each<[string, unknown]>([
    ['nothing', undefined], ['text', '<html>'], ['no items', {}], ['one object', { items: good }], ['an empty list', { items: [] }],
    ['no readable row', { items: [null, 7, {}] }],
    ['5,001 rows', { items: [good, ...Array.from({ length: 5000 }, () => ({}))] }]
  ])('is a failure for %s', (_name, body) => {
    expect(() => parseEaRainStations(body)).toThrow(UNUSABLE);
  });

  it('takes 5,000 rows', () => {
    expect(parseEaRainStations({ items: [good, ...Array.from({ length: 4999 }, () => ({}))] })).toHaveLength(1);
  });
});

describe('the nearest gauges', () => {
  const stations = parseEaRainStations(LIST);
  const near = (lat: number, lon: number) =>
    nearestRainGauges(stations, lat, lon).map(({ ref, distanceKm }) => [ref, Number(distanceKm.toFixed(1))]);

  it.each<[string, number, number, unknown[]]>([
    ['Keswick: the first three of six', 54.6013, -3.1347, [['593321', 1.7], ['593362', 2.0], ['592860', 6.0]]],
    ['Oxford', 51.752, -1.2577, [['256230TP', 1.0], ['254336TP', 7.3], ['263541TP', 9.5]]],
    ['Eastbourne, two at one place in the order of their numbers', 50.8113, 0.2193, [['1822SO', 0], ['E7190', 0], ['E7190-southern', 0]]],
    ['Gretna', 54.995, -3.067, [['613467', 4.4]]],
    ['Cardiff', 51.4816, -3.1791, []]
  ])('%s', (_name, lat, lon, expected) => {
    expect(near(lat, lon)).toEqual(expected);
  });

  it('are within 10 km', () => {
    // One degree of latitude is 111.195 km.
    const at = (km: number) => ({ ref: 'A', latitude: 52 + km / 111.195, longitude: 0, measureId: 'm' });
    expect(nearestRainGauges([at(9.99)], 52, 0)).toHaveLength(1);
    expect(nearestRainGauges([at(10.01)], 52, 0)).toHaveLength(0);
  });
});

describe('the box', () => {
  it.each<[string, number, number, boolean]>([
    ['Penzance', 50.1186, -5.537, true], ['Lowestoft', 52.4811, 1.7534, true], ['Berwick', 55.7702, -2.0054, true],
    ['Keswick', 54.6013, -3.1347, true], ['Edinburgh', 55.95, -3.19, true],
    ['Dublin', 53.3498, -6.2603, false], ['Belfast', 54.5973, -5.9301, false], ['Scilly', 49.9136, -6.3158, false],
    ['Aberdeen', 57.1497, -2.0943, false], ['Jersey', 49.21, -2.13, false], ['Bruges', 51.2093, 3.2247, false]
  ])('%s', (_name, lat, lon, inside) => {
    expect(isInEaRainBox(lat, lon)).toBe(inside);
  });
});

describe('the range', () => {
  it.each<[string, string, string, boolean]>([
    ['today', '2027-01-01', '2027-01-01', true],
    ['yesterday, over the new year', '2026-12-31', '2026-12-31', true],
    ['a long range that ends yesterday', '2026-01-01', '2026-12-31', true],
    ['a range that goes past today', '2026-12-01', '2027-01-03', true],
    ['the day before yesterday', '2026-12-30', '2026-12-30', false],
    ['a week in November', '2026-11-01', '2026-11-07', false],
    ['tomorrow', '2027-01-02', '2027-01-02', false],
    ['no date', 'yesterday', '2027-01-01', false],
    ['a date that does not exist', '2026-12-01', '2026-12-32', false],
    ['a range from its end to its start', '2027-01-01', '2026-12-31', false]
  ])('%s', (_name, start, end, reaches) => {
    expect(rangeReachesYesterday(start, end, '2027-01-01')).toBe(reaches);
  });
});

describe('the readings', () => {
  const item = (fields: Record<string, unknown> = {}) => ({ measure: MEASURE, dateTime: '2026-12-27T02:15:00Z', value: 0.4, ...fields });

  it('reads the recorded answer', () => {
    expect(RECORDED).toHaveLength(121);
    expect(RECORDED[0]).toEqual({ timeMs: Date.parse('2026-12-25T20:15:00Z'), value: 0.4 });
  });

  it.each<[string, unknown, EaRainReading['value']]>([
    ['a number', 0.4, 0.4], ['zero', 0, 0], ['null', null, null], ['nothing', undefined, null], ['text', '0.4', 'unreadable'], ['a list', [0.4], 'unreadable']
  ])('keeps %s', (_name, value, kept) => {
    const rows = parseEaRainReadings({ items: [item({ value }), item({ dateTime: '2026-12-27T02:00:00Z' })] }, MEASURE);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({ timeMs: NEWEST, value: kept });
  });

  it.each<[string, unknown, boolean]>([
    ['20,000,000', 20_000_000, false], ['60.1', 60.1, false], ['-0.1', -0.1, false], ['text', '0.4', false],
    ['60', 60, true], ['nothing', undefined, true], ['null', null, true]
  ])('looks at the amount of a row whose time cannot be read, first and last: %s', (_name, value, used) => {
    const bad = item({ dateTime: '2026-02-30T02:00:00Z', value });
    for (const items of [[bad, ...READINGS.items], [...READINGS.items, bad]]) {
      const read = () => parseEaRainReadings({ items }, MEASURE);
      if (used) expect(read()).toEqual(RECORDED);
      else expect(read).toThrow(UNUSABLE);
    }
  });

  it('takes a list in which no amount was sent', () => {
    expect(parseEaRainReadings({ items: [item({ value: null }), item({ value: undefined })] }, MEASURE)).toHaveLength(2);
  });

  it('leaves out a row whose time names no moment', () => {
    const items = [item(), item({ dateTime: '2026-12-27T02:00:00' }), item({ dateTime: '2026-02-30T02:00:00Z' }), item({ dateTime: 7 })];
    expect(parseEaRainReadings({ items }, MEASURE)).toHaveLength(1);
  });

  it('an empty list is a silent gauge', () => {
    expect(parseEaRainReadings({ items: [] }, MEASURE)).toEqual([]);
  });

  it.each<[string, unknown]>([
    ['nothing', ''], ['no items', {}], ['one object', { items: item() }],
    ['one row of another gauge', { items: [item(), item({ measure: `${MEASURES}593321${PLAIN}` })] }],
    ['a row that names no measure', { items: [item(), item({ measure: undefined })] }],
    ['a row that is no object', { items: [item(), null] }],
    ['no row with a time', { items: [item({ dateTime: null })] }],
    ['only amounts that are text', { items: [item({ value: '0.4' }), item({ value: '0.2' })] }],
    ['text, and a good amount with no time', { items: [item({ value: '0.4' }), item({ dateTime: null })] }],
    ['500 rows, which can be a cut list', { items: Array.from({ length: 500 }, () => item()) }]
  ])('is a failure for %s', (_name, body) => {
    expect(() => parseEaRainReadings(body, MEASURE)).toThrow(UNUSABLE);
  });

  it('takes 499 rows', () => {
    expect(parseEaRainReadings({ items: Array.from({ length: 499 }, () => item()) }, MEASURE)).toHaveLength(499);
  });
});

describe('the rain of the last 24 hours', () => {
  it('of the recorded gauge', () => {
    const day = rainInLastDay(RECORDED, NOW);
    expect(day).toEqual({ totalMm: expect.closeTo(37.6, 9), readings: 96, newestMs: NEWEST });
    expect(rainInLastDay([...RECORDED].reverse(), NOW)).toEqual({ ...day, totalMm: expect.closeTo(37.6, 9) });
  });

  it('ends at the newest reading, not at the clock', () => {
    // 5 hours later the same 96 quarter-hours count.
    expect(rainInLastDay(RECORDED, NOW + 5 * HOUR)).toEqual({ totalMm: expect.closeTo(37.6, 9), readings: 96, newestMs: NEWEST });
    // The quarter-hour just before the window does not.
    expect(rainInLastDay([...rows(96), { timeMs: NEWEST - 96 * QUARTER, value: 50 }], NOW)?.totalMm).toBeCloseTo(19.2, 9);
  });

  it.each([[87, 87], [86, null]])('with %d of 96', (count, readings) => {
    expect(rainInLastDay(rows(count), NOW)?.readings ?? null).toBe(readings);
  });

  it('counts by time: rows before the window do not fill it', () => {
    const early = Array.from({ length: 25 }, (_unused, i) => ({ timeMs: NEWEST - (96 + i) * QUARTER, value: 0.2 }));
    expect(rainInLastDay([...rows(80), ...early], NOW)).toBeNull();
  });

  it.each<[string, number, boolean]>([
    ['6 hours old', NEWEST + 6 * HOUR, true], ['6 hours and 1 minute old', NEWEST + 6 * HOUR + MIN, false],
    ['5 minutes ahead', NEWEST - 5 * MIN, true], ['5 minutes and 1 second ahead', NEWEST - 5 * MIN - 1000, false]
  ])('newest reading %s', (_name, now, used) => {
    expect(rainInLastDay(rows(96), now) !== null).toBe(used);
  });

  it('takes no older reading in the place of one far ahead of the clock', () => {
    expect(rainInLastDay([...rows(96), { timeMs: NEWEST + 4 * HOUR, value: 0 }], NOW)).toBeNull();
  });

  it.each<[string, EaRainReading['value'], boolean]>([
    ['60 mm', 60, true], ['60.1 mm', 60.1, false], ['-0.1 mm', -0.1, false], ['20,000,000 mm', 20_000_000, false],
    ['not a number', NaN, false], ['text', 'unreadable', false]
  ])('a quarter-hour of %s, in the window and before it', (_name, value, used) => {
    const inside = rows(96);
    inside[10] = { ...inside[10], value };
    expect(rainInLastDay(inside, NOW) !== null).toBe(used);
    expect(rainInLastDay([...rows(96), { timeMs: NEWEST - 110 * QUARTER, value }], NOW) !== null).toBe(used);
  });

  it('counts a value that was not sent as missing', () => {
    const some = rows(96);
    some[3] = { ...some[3], value: null };
    some[4] = { ...some[4], value: null };
    expect(rainInLastDay(some, NOW)).toEqual({ totalMm: expect.closeTo(18.8, 9), readings: 94, newestMs: NEWEST });
    // The newest reading is the newest one with a value.
    some[0] = { ...some[0], value: null };
    expect(rainInLastDay(some, NOW)?.newestMs).toBe(NEWEST - QUARTER);
  });

  it('counts one time once, and refuses two values for it', () => {
    expect(rainInLastDay([...rows(96), rows(1)[0]], NOW)).toEqual({ totalMm: expect.closeTo(19.2, 9), readings: 96, newestMs: NEWEST });
    expect(rainInLastDay([...rows(96), { timeMs: NEWEST - 120 * QUARTER, value: 1 }, { timeMs: NEWEST - 120 * QUARTER, value: 2 }], NOW)).toBeNull();
  });

  it('refuses a time that is not on a quarter-hour', () => {
    expect(rainInLastDay([...rows(96), { timeMs: NEWEST - 7 * MIN, value: 0 }], NOW)).toBeNull();
  });

  it('is none for a silent gauge', () => {
    expect(rainInLastDay([], NOW)).toBeNull();
    expect(rainInLastDay(rows(96, NEWEST, null), NOW)).toBeNull();
  });
});

describe('the section text', () => {
  const [gauge] = nearestRainGauges(parseEaRainStations(LIST).filter(({ ref }) => ref === '592860'), 54.6013, -3.1347);
  const NOTES = [
    '',
    '*This is not the total for the dates asked for. This gauge measures rain over a rolling 24 hours. The model reports hourly values or daily summaries for a grid cell. The periods and amounts can differ. Rain can differ greatly over a few kilometres. A blocked or frozen gauge can read too low or zero, and snow is not measured well.*',
    '*This uses Environment Agency rainfall data from the real-time data API (Beta). Open Government Licence v3.0.*'
  ];
  const line = (total: string) => `- **24 hours to about 02:15 UTC on 27 December 2026:** ${total} at rain gauge 592860, 6.0 km (3.7 mi) away`;
  const text = (totalMm: number, readings: number, prefs = METRIC_PREFERENCES) =>
    formatEaRainSection({ totalMm, readings, newestMs: NEWEST }, gauge, prefs).split('\n');

  it.each([
    ['metric', METRIC_PREFERENCES, '37.6 mm'],
    ['imperial', IMPERIAL_PREFERENCES, '1.48 in']
  ] as const)('with every reading, %s', (_name, prefs, total) => {
    expect(formatEaRainSection(rainInLastDay(RECORDED, NOW)!, gauge, prefs).split('\n')).toEqual([
      '## Measured rain nearby (Environment Agency, England)', '', line(total), '- **Readings:** 96 of 96 quarter-hours', ...NOTES
    ]);
  });

  it('with readings missing', () => {
    expect(text(9.4, 94)).toEqual([
      '## Measured rain nearby (Environment Agency, England)', '', line('at least 9.4 mm'),
      '- **Readings:** 94 of 96 quarter-hours. A missing one is not counted as dry', ...NOTES
    ]);
  });

  const INCH = { ...METRIC_PREFERENCES, precipitation: 'inch' as const };
  it.each([
    [0, 96, METRIC_PREFERENCES, '0.0 mm'],
    [0, 90, METRIC_PREFERENCES, 'at least 0.0 mm'],
    [0.04, 96, METRIC_PREFERENCES, '<0.1 mm'],
    [0.04, 90, METRIC_PREFERENCES, 'at least 0.0 mm'],
    [0.1, 96, INCH, '<0.01 in'],
    [0.1, 95, INCH, 'at least 0.00 in']
  ])('%d mm with %d readings', (total, readings, prefs, shown) => {
    expect(text(total, readings, prefs)[2]).toBe(line(shown));
  });
});

describe('EaRainfallService', () => {
  let warn: MockInstance;
  let error: MockInstance;
  let set: MockInstance;
  const savedEnabled = CacheConfig.enabled;
  const enable = (on: boolean): void => {
    (CacheConfig as { enabled: boolean }).enabled = on;
  };
  const GAUGE = { ref: '592860', measureId: MEASURE };
  const ok = (data: unknown) => Promise.resolve({ data, status: 200 });
  const axiosErr = (props: { code?: string; message?: string; status?: number }) =>
    Object.assign(new Error(props.message ?? 'boom https://environment.data.gov.uk/x/592860?lat=54.56'), {
      code: props.code,
      response: props.status === undefined ? undefined : { status: props.status }
    });

  type Call = (service: EaRainfallService) => Promise<unknown>;
  const BOTH: Array<[string, Call, unknown, string, number]> = [
    ['getStations', service => service.getStations(), LIST, 'ea-rain:stations', 86_400_000],
    ['getReadings', service => service.getReadings(GAUGE), READINGS, 'ea-rain:readings:592860', 900_000]
  ];

  beforeEach(() => {
    mockGet.mockReset();
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    set = vi.spyOn(Cache.prototype, 'set');
    enable(true);
  });
  afterEach(() => {
    enable(savedEnabled);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('builds two clients: one limit each, 30 s, no redirect', () => {
    mockCreate.mockClear();
    new EaRainfallService();
    const configs = (mockCreate.mock.calls as unknown as Array<[Record<string, unknown>]>).map(([c]) => c);
    expect(configs.map(c => [c.maxContentLength, c.maxBodyLength, c.maxRedirects, c.timeout])).toEqual([
      [8_388_608, 8_388_608, 0, 30_000],
      [1_048_576, 1_048_576, 0, 30_000]
    ]);
  });

  it('asks for the national list with no coordinate, and for a gauge by its number', async () => {
    mockGet.mockImplementation((url: string) => ok(url.endsWith('/readings') ? READINGS : LIST));
    const service = new EaRainfallService();
    expect(await service.getStations()).toHaveLength(17);
    expect(await service.getReadings(GAUGE)).toHaveLength(121);
    expect(mockGet.mock.calls).toEqual([
      ['https://environment.data.gov.uk/flood-monitoring/id/stations', { params: { parameter: 'rainfall' } }],
      [
        'https://environment.data.gov.uk/flood-monitoring/id/stations/592860/readings',
        { params: { parameter: 'rainfall', since: '2026-12-25T20:00:00Z', _limit: 500 } }
      ]
    ]);
  });

  it('starts the readings on a whole hour, 30 hours back', () => {
    expect(eaRainReadingParams(Date.parse('2026-12-27T02:59:59Z')).since).toBe('2026-12-25T20:00:00Z');
    expect(eaRainReadingParams(Date.parse('2026-12-27T03:00:00Z')).since).toBe('2026-12-25T21:00:00Z');
  });

  it.each(['', '592860/x', '..', 'a:b', 'x'.repeat(41)])('sends nothing for the number "%s"', async (ref) => {
    await expect(new EaRainfallService().getReadings({ ref, measureId: MEASURE })).rejects.toThrow(UNUSABLE);
    expect(mockGet).not.toHaveBeenCalled();
  });

  describe.each(BOTH)('%s', (operation, call, good, key, ttl) => {
    it.each<[string, () => Promise<unknown>, string, number | undefined, string | undefined]>([
      ['429', () => Promise.reject(axiosErr({ status: 429 })), 'Environment Agency rainfall rate limit exceeded', 429, undefined],
      ['500', () => Promise.reject(axiosErr({ status: 500 })), 'Environment Agency rainfall server error (status 500)', 500, undefined],
      ['404', () => Promise.reject(axiosErr({ status: 404 })), 'Environment Agency rainfall returned status 404', 404, undefined],
      ['a timeout', () => Promise.reject(axiosErr({ code: 'ECONNABORTED' })), 'Environment Agency rainfall request timed out', undefined, 'ECONNABORTED'],
      ['oversize', () => Promise.reject(axiosErr({ code: 'ERR_BAD_RESPONSE', message: 'maxContentLength size of 1 exceeded' })), 'Environment Agency rainfall response too large', undefined, 'ERR_BAD_RESPONSE'],
      ['refused', () => Promise.reject(axiosErr({ code: 'ECONNREFUSED' })), 'Unable to connect to the Environment Agency rainfall service', undefined, 'ECONNREFUSED'],
      ['unknown', () => Promise.reject(axiosErr({ code: 'EWHATEVER' })), 'Unknown error occurred while contacting the Environment Agency rainfall service', undefined, 'EWHATEVER'],
      ['a wrong shape', () => ok({ rows: [] }), UNUSABLE, 200, 'UNUSABLE_BODY']
    ])('%s: fixed text, one warn, nothing kept, asked again next time', async (_name, answer, text, status, code) => {
      mockGet.mockImplementation(answer);
      const service = new EaRainfallService();
      const thrown = await call(service).catch((e: unknown) => e);
      expect((thrown as Error).message).toBe(text);
      expect(wasLogged(thrown)).toBe(true);
      expect(warn.mock.calls).toEqual([
        ['Environment Agency rainfall request failed', { service: 'EnvironmentAgencyRain', operation, status, code }]
      ]);
      expect(set).not.toHaveBeenCalled();
      mockGet.mockImplementation(() => ok(good));
      await call(service);
      expect(mockGet).toHaveBeenCalledTimes(2);
      const said = JSON.stringify([(thrown as Error).message, warn.mock.calls, error.mock.calls]);
      for (const needle of ['http', 'data.gov', '592860', '54.5', '-3.0', 'mm']) {
        expect(said).not.toContain(needle);
      }
    });

    it('writes one entry under a literal key, and the second call sends nothing', async () => {
      mockGet.mockImplementation(() => ok(good));
      const service = new EaRainfallService();
      const first = await call(service);
      expect(await call(service)).toBe(first);
      expect(mockGet).toHaveBeenCalledTimes(1);
      expect(set.mock.calls).toEqual([[key, first, ttl]]);
    });

    it('two calls at once send one request', async () => {
      mockGet.mockImplementation(() => ok(good));
      const service = new EaRainfallService();
      const [a, b] = await Promise.all([call(service), call(service)]);
      expect(a).toBe(b);
      expect(mockGet).toHaveBeenCalledTimes(1);
    });

    it('CACHE_ENABLED=false keeps nothing and reads nothing that is held (G169)', async () => {
      mockGet.mockImplementation(() => ok(good));
      const service = new EaRainfallService();
      await call(service);
      set.mockClear();
      enable(false);
      await call(service);
      await call(service);
      expect(mockGet).toHaveBeenCalledTimes(3);
      expect(set).not.toHaveBeenCalled();
    });

    it('a spent tool budget is the timeout text, with no request (G249)', async () => {
      const thrown = await runWithToolBudget(0, () => call(new EaRainfallService())).catch((e: unknown) => e);
      expect((thrown as Error).message).toBe('Environment Agency rainfall request timed out');
      expect(wasLogged(thrown)).toBe(true);
      expect(mockGet).not.toHaveBeenCalled();
    });
  });

  describe('one breaker for both kinds of request', () => {
    const down = () => Promise.reject(axiosErr({ code: 'ECONNABORTED' }));
    const SKIPPED = 'Environment Agency rainfall request skipped: the source is resting';
    const TIMED_OUT = 'Environment Agency rainfall request timed out';
    const list: Call = service => service.getStations();
    const readings: Call = service => service.getReadings(GAUGE);
    const text = (call: Promise<unknown>): Promise<string> => call.then(() => 'an answer', (e: Error) => e.message);
    let clock: number;
    beforeEach(() => {
      clock = 1_000;
      vi.spyOn(performance, 'now').mockImplementation(() => clock);
      vi.spyOn(logger, 'info').mockImplementation(() => undefined);
      vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
    });

    it('three failures in a row, of either kind, rest both; after 60 s one request asks again', async () => {
      mockGet.mockImplementation(down);
      const service = new EaRainfallService();
      for (const call of [list, readings, list]) expect(await text(call(service))).toBe(TIMED_OUT);
      const skipped = await readings(service).catch((e: unknown) => e);
      expect((skipped as Error).message).toBe(SKIPPED);
      expect(wasLogged(skipped)).toBe(true);
      expect(await text(list(service))).toBe(SKIPPED);
      expect(mockGet).toHaveBeenCalledTimes(3);

      mockGet.mockImplementation((url: string) => ok(url.endsWith('/readings') ? READINGS : LIST));
      clock += 59_999;
      expect(await text(list(service))).toBe(SKIPPED);
      clock += 1;
      expect(await text(list(service))).toBe('an answer');
      expect(await text(readings(service))).toBe('an answer');
      expect(mockGet).toHaveBeenCalledTimes(5);
    });

    it('an answer after 16 s is a success: it ends the row of failures', async () => {
      mockGet.mockImplementation(down);
      const service = new EaRainfallService();
      await text(list(service));
      await text(list(service));
      mockGet.mockImplementationOnce(() => { clock += 16_000; return ok(LIST); });
      expect(await text(list(service))).toBe('an answer');
      expect(await text(readings(service))).toBe(TIMED_OUT);
      expect(await text(readings(service))).toBe(TIMED_OUT);
      expect(mockGet).toHaveBeenCalledTimes(5);
    });

    it('is not the breaker of the river levels, which have none', async () => {
      const { EnvironmentAgencyService } = await import('../../src/services/environmentAgency.js');
      mockGet.mockImplementation(down);
      const service = new EaRainfallService();
      for (let i = 0; i < 4; i++) await text(list(service));
      expect(await text(list(service))).toBe(SKIPPED);
      mockGet.mockClear();
      for (let i = 0; i < 5; i++) await text(new EnvironmentAgencyService().getStationDetail('L2407'));
      expect(mockGet).toHaveBeenCalledTimes(5);
    });
  });

  it('keeps the empty answer of a silent gauge', async () => {
    mockGet.mockImplementation(() => ok({ items: [] }));
    const service = new EaRainfallService();
    expect(await service.getReadings(GAUGE)).toEqual([]);
    await service.getReadings(GAUGE);
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it('does not keep an answer in which every amount is text: it is logged, and the next call asks again', async () => {
    mockGet.mockImplementationOnce(() => ok({ items: READINGS.items.map(row => ({ ...row, value: String(row.value) })) }));
    mockGet.mockImplementation(() => ok(READINGS));
    const service = new EaRainfallService();
    const thrown = await service.getReadings(GAUGE).catch((e: unknown) => e);
    expect((thrown as Error).message).toBe(UNUSABLE);
    expect(wasLogged(thrown)).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(set).not.toHaveBeenCalled();
    expect(rainInLastDay(await service.getReadings(GAUGE), NOW)?.totalMm).toBeCloseTo(37.6, 9);
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('checks each of two answers at once against its own gauge, and asks again for the wrong one', async () => {
    const other = { ref: '593321', measureId: `${MEASURES}593321${PLAIN}` };
    const release = new Map<string, (v: unknown) => void>();
    mockGet.mockImplementation((url: string) => new Promise(resolve => release.set(url.split('/').at(-2)!, resolve)));
    const service = new EaRainfallService();
    const first = service.getReadings(GAUGE);
    const second = service.getReadings(other).catch((e: unknown) => e);
    // Both get the rows of 592860; the later request is answered first.
    release.get('593321')!({ data: READINGS, status: 200 });
    expect(((await second) as Error).message).toBe(UNUSABLE);
    release.get('592860')!({ data: READINGS, status: 200 });
    expect(await first).toHaveLength(121);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(set).toHaveBeenCalledTimes(1);

    mockGet.mockImplementation(() => ok({ items: [] }));
    expect(await service.getReadings(other)).toEqual([]);
    expect(await service.getReadings(GAUGE)).toHaveLength(121);
    expect(mockGet).toHaveBeenCalledTimes(3);
  });

  it('asks for a gauge with a suffix by its whole number', async () => {
    mockGet.mockImplementation(() => ok({ items: [] }));
    const service = new EaRainfallService();
    for (const { ref, measureId } of parseEaRainStations(LIST).filter(({ ref }) => /^E7190-/.test(ref))) {
      await service.getReadings({ ref, measureId });
    }
    expect(mockGet.mock.calls.map(([url]) => String(url).split('/').at(-2))).toEqual(['E7190-southern', 'E7190-anglian']);
  });
});
