/**
 * NEA's two-hour forecast section (`src/handlers/singaporeForecastSection.ts`): the routing order (box ->
 * supplied country -> file -> choice -> country `sg` -> choice again), the failure posture (never rejects, one
 * line at most) and the bounded wait.
 *
 * The capture is of 2026-12-27T15:50Z and the clock is pinned to it (G67). Ordinary rows fake `Date` only; the
 * rows on the wait fake every timer. Plain fakes stand in for the services, but for the last row, which runs the real
 * reader on a stubbed axios.
 */

import { readFileSync } from 'node:fs';
import { setImmediate as realHop } from 'node:timers/promises';
import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));
vi.mock('axios', () => ({ default: { create: () => ({ get: (...args: unknown[]) => mockGet(...args) }) } }));

import { buildSingaporeForecastSection, type SingaporeForecastDeps } from '../../src/handlers/singaporeForecastSection.js';
import { CacheConfig } from '../../src/config/cache.js';
import { METRIC_PREFERENCES } from '../../src/config/units.js';
import { NeaTwoHourForecastService } from '../../src/services/neaTwoHourForecast.js';
import { parseNeaTwoHourForecast, type NeaTwoHourForecast } from '../../src/utils/singaporeForecast.js';
import { markLogged } from '../../src/utils/loggedFailure.js';
import { logger } from '../../src/utils/logger.js';
import { nominatimWithMock, type ReverseCountry } from '../helpers/nominatimFakes.js';

const NOW = Date.parse('2026-12-27T15:50:00Z');
const PERIOD_END = Date.parse('2026-12-27T17:30:00Z');
const BODY: unknown = JSON.parse(
  readFileSync(new URL('../fixtures/nea-singapore/two-hour-forecast.json', import.meta.url), 'utf8')
);
const FILE = parseNeaTwoHourForecast(BODY);

type Point = { latitude: number; longitude: number };
const BEDOK: Point = { latitude: 1.325, longitude: 103.9289 };
/** In the box, about 4 km from the Woodlands label. */
const JOHOR_INSIDE: Point = { latitude: 1.4627, longitude: 103.764 };
const JOHOR_CENTRE: Point = { latitude: 1.4927, longitude: 103.7414 };
/** In the box; the nearest label is over 20 km away. */
const BATAM_NORTH: Point = { latitude: 1.19, longitude: 104.1 };
const KUALA_LUMPUR: Point = { latitude: 3.139, longitude: 101.6869 };

type Read = () => Promise<NeaTwoHourForecast>;
const reader = (read: Read = async () => FILE) => ({ getForecast: vi.fn(read) });
const lookupOf = (impl: ReverseCountry = async () => 'sg') => nominatimWithMock(impl);

function build(
  service: SingaporeForecastDeps['service'],
  lookup: ReturnType<typeof lookupOf>,
  point: Point = BEDOK,
  countryCode?: string
): Promise<string> {
  return buildSingaporeForecastSection(
    { service, nominatimService: lookup.service }, point.latitude, point.longitude, countryCode, METRIC_PREFERENCES
  );
}

const HEADING = '## NEA two-hour forecast (Singapore): Bedok area\n';
const SECTION_LINE = 'Singapore two-hour forecast section omitted';
let warn: MockInstance<typeof logger.warn>;
let info: MockInstance<typeof logger.info>;
/** The section's own lines, apart from the resolver's (G244). */
const sectionLines = (): unknown[][] =>
  [...warn.mock.calls, ...info.mock.calls].filter((call) => String(call[0]).startsWith(SECTION_LINE));

beforeEach(() => {
  mockGet.mockReset();
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('routing', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  });

  it('Bedok after one request and one lookup that answers sg', async () => {
    const service = reader();
    const lookup = lookupOf();
    const text = await build(service, lookup);
    expect(text.startsWith(HEADING)).toBe(true);
    expect(text).toContain('Singapore time:** Cloudy\n');
    expect(text.endsWith('\n')).toBe(false);
    expect(service.getForecast.mock.calls).toEqual([[]]);
    expect(lookup.reverseCountry).toHaveBeenCalledTimes(1);
    expect(sectionLines()).toEqual([]);
  });

  it.each(['SG', 'sg'])('a supplied %s needs no lookup', async (code) => {
    const lookup = lookupOf(async () => 'my');
    expect((await build(reader(), lookup, BEDOK, code)).startsWith(HEADING)).toBe(true);
    expect(lookup.reverseCountry).not.toHaveBeenCalled();
  });

  it.each([undefined, '', null as unknown as undefined])('a code of %j goes on to one lookup', async (code) => {
    const lookup = lookupOf();
    expect((await build(reader(), lookup, BEDOK, code)).startsWith(HEADING)).toBe(true);
    expect(lookup.reverseCountry).toHaveBeenCalledTimes(1);
  });

  it.each<[string, Point, string | undefined]>([
    ['Kuala Lumpur', KUALA_LUMPUR, undefined],
    ['the centre of Johor Bahru', JOHOR_CENTRE, undefined],
    ['a point outside the box with sg', KUALA_LUMPUR, 'sg'],
    ['a known my in the box', JOHOR_INSIDE, 'my'],
    ['a known ID in the box', BATAM_NORTH, 'ID'],
    ['a known MY at Bedok', BEDOK, 'MY']
  ])('%s: no request, lookup, line or timer', async (_name, point, code) => {
    vi.useFakeTimers({ now: NOW });
    const service = reader();
    const lookup = lookupOf();
    const pending = build(service, lookup, point, code);
    expect(vi.getTimerCount()).toBe(0);
    expect(await pending).toBe('');
    expect(service.getForecast).not.toHaveBeenCalled();
    expect(lookup.reverseCountry).not.toHaveBeenCalled();
    expect([...warn.mock.calls, ...info.mock.calls]).toEqual([]);
  });

  it('Johor inside the box: one request, one lookup, nothing shown; the same point with sg shows Woodlands', async () => {
    const service = reader();
    const lookup = lookupOf(async () => 'my');
    expect(await build(service, lookup, JOHOR_INSIDE)).toBe('');
    expect(service.getForecast).toHaveBeenCalledTimes(1);
    expect(lookup.reverseCountry).toHaveBeenCalledTimes(1);
    expect(await build(reader(), lookupOf(), JOHOR_INSIDE)).toContain('(Singapore): Woodlands area');
  });

  it('northern Batam: one request, no area near, so no lookup', async () => {
    const service = reader();
    const lookup = lookupOf();
    expect(await build(service, lookup, BATAM_NORTH)).toBe('');
    expect(service.getForecast).toHaveBeenCalledTimes(1);
    expect(lookup.reverseCountry).not.toHaveBeenCalled();
  });

  it('a null country and a failed lookup show nothing; only the resolver writes', async () => {
    expect(await build(reader(), lookupOf(async () => null))).toBe('');
    expect(warn).not.toHaveBeenCalled();
    const rejecting = lookupOf(async () => {
      throw new Error('Nominatim returned status 503');
    });
    expect(await build(reader(), rejecting)).toBe('');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(sectionLines()).toEqual([]);
  });

  it('the nearest area without a word: nothing and no lookup, although neighbours have one', async () => {
    const areas = FILE.areas.map(({ word, ...area }) => (area.name === 'Bedok' ? area : { ...area, word }));
    const lookup = lookupOf();
    expect(await build(reader(async () => ({ ...FILE, areas })), lookup)).toBe('');
    expect(lookup.reverseCountry).not.toHaveBeenCalled();
  });

  it('a period that ends while the file is on its way needs no lookup', async () => {
    const lookup = lookupOf();
    const service = reader(async () => {
      vi.setSystemTime(PERIOD_END);
      return FILE;
    });
    expect(await build(service, lookup)).toBe('');
    expect(lookup.reverseCountry).not.toHaveBeenCalled();
  });

  it('a period that ends during the lookup is not shown; one ms before its end it is', async () => {
    const endingAt = (ms: number) => lookupOf(async () => {
      vi.setSystemTime(ms);
      return 'sg';
    });
    expect(await build(reader(), endingAt(PERIOD_END))).toBe('');
    vi.setSystemTime(NOW);
    expect((await build(reader(), endingAt(PERIOD_END - 1))).startsWith(HEADING)).toBe(true);
  });
});

describe('failures', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  });

  it('one that the service logged writes no second line', async () => {
    const marked = new Error('NEA two-hour forecast request timed out');
    markLogged(marked);
    expect(await build(reader(async () => { throw marked; }), lookupOf())).toBe('');
    expect(warn).not.toHaveBeenCalled();
  });

  it('an unmarked one writes one line with class and code, and no place or address', async () => {
    const service = reader(async () => {
      throw Object.assign(new Error('boom at 1.325,103.9289 Bedok https://api.data.gov.sg'), { code: 'EFAIL' });
    });
    expect(await build(service, lookupOf())).toBe('');
    expect(warn.mock.calls).toEqual([
      [SECTION_LINE, { service: 'NeaTwoHour', reason: 'section', errorClass: 'Error', code: 'EFAIL' }]
    ]);
    expect(info).not.toHaveBeenCalled();
  });

  it('a synchronous throw does not reject', async () => {
    const service = reader();
    service.getForecast.mockImplementation(() => {
      throw new Error('sync');
    });
    await expect(build(service, lookupOf())).resolves.toBe('');
    expect(sectionLines()).toHaveLength(1);
  });
});

describe('the wait', () => {
  const savedEnabled = CacheConfig.enabled;
  beforeEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = true;
  });
  afterEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = savedEnabled;
  });

  it('a text that is finished after the limit, before the timer could run, is not shown', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    let clock = 1_000;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    const late = lookupOf(async () => {
      clock += 4_000;
      return 'sg';
    });
    expect(await build(reader(), late)).toBe('');
    expect(info.mock.calls).toEqual([[`${SECTION_LINE}: wait expired`, { service: 'NeaTwoHour' }]]);

    const lookup = lookupOf();
    expect(await build(reader(async () => { clock += 4_000; return FILE; }), lookup)).toBe('');
    expect(lookup.reverseCountry).not.toHaveBeenCalled();
  });

  it('ends at 4,000 ms and not at 3,999, and the late answer of the real reader serves the next call', async () => {
    const service = new NeaTwoHourForecastService();
    let answer: (value: unknown) => void = () => undefined;
    mockGet.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    vi.useFakeTimers({ now: NOW });
    let settled: string | undefined;
    void build(service, lookupOf(), BEDOK, 'sg').then((text) => { settled = text; });
    await vi.advanceTimersByTimeAsync(3_999);
    expect(settled).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe('');
    expect(sectionLines()).toEqual([[`${SECTION_LINE}: wait expired`, { service: 'NeaTwoHour' }]]);

    answer({ data: BODY, status: 200 });
    await vi.advanceTimersByTimeAsync(0);
    await realHop();
    expect((await build(service, lookupOf(), BEDOK, 'sg')).startsWith(HEADING)).toBe(true);
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(sectionLines()).toHaveLength(1);
  });

  it('a request that fails after the limit is silent and never unhandled', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      let fail: (error: Error) => void = () => undefined;
      const service = reader(() => new Promise((_, reject) => { fail = reject; }));
      vi.useFakeTimers({ now: NOW });
      const pending = build(service, lookupOf(), BEDOK, 'sg');
      await vi.advanceTimersByTimeAsync(4_000);
      expect(await pending).toBe('');
      fail(new Error('late'));
      await vi.advanceTimersByTimeAsync(0);
      await realHop();
      await realHop();
      expect(unhandled).not.toHaveBeenCalled();
      expect(sectionLines()).toHaveLength(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('a country lookup that fails after the limit leaves the resolver warning and nothing else', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      let fail: (error: Error) => void = () => undefined;
      const lookup = lookupOf(() => new Promise((_, reject) => { fail = reject; }));
      vi.useFakeTimers({ now: NOW });
      const pending = build(reader(), lookup);
      await vi.advanceTimersByTimeAsync(0);
      expect(lookup.reverseCountry).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(4_000);
      expect(await pending).toBe('');
      expect(info.mock.calls).toEqual([[`${SECTION_LINE}: wait expired`, { service: 'NeaTwoHour' }]]);
      expect(warn).not.toHaveBeenCalled();

      fail(new Error('Nominatim returned status 503'));
      await vi.advanceTimersByTimeAsync(0);
      await realHop();
      await realHop();
      expect(unhandled).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]?.[0])).toContain('Reverse country lookup failed');
      expect(sectionLines()).toHaveLength(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });
});
