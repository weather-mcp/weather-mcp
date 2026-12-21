/**
 * The Environment Canada city forecast section (`src/handlers/cityForecastSection.ts`): the
 * routing order (box -> supplied country -> places -> selection -> country `ca`), the failure
 * posture (never rejects, one warn for a failure nobody logged, one info on expiry) and the
 * bounded wait. A plain fake stands in for `EcccCityForecastService` and for `NominatimService`;
 * no axios.
 *
 * The captures in `tests/fixtures/eccc-city-forecast/` carry their capture moment, so the clock
 * is pinned to it (G67): 2026-12-21T16:01:30Z. Ordinary rows fake `Date` only; deadline rows
 * fake every timer, after the fakes are built (G133).
 */

import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { readFileSync } from 'node:fs';
import { setImmediate as realHop } from 'node:timers/promises';
import { buildCityForecastSection, type CityForecastDeps } from '../../src/handlers/cityForecastSection.js';
import type { UnitPreferences } from '../../src/config/units.js';
import {
  formatCityForecastSection,
  parseCityForecasts,
  selectCityForecast,
  type CityForecastPlace
} from '../../src/utils/cityForecast.js';
import { markLogged } from '../../src/utils/loggedFailure.js';
import { logger } from '../../src/utils/logger.js';
import { nominatimWithMock, type ReverseCountry } from '../helpers/nominatimFakes.js';

const NOW = Date.parse('2026-12-21T16:01:30.000Z');
const DAYS = 2;

function placesOf(name: string): CityForecastPlace[] {
  return parseCityForecasts(
    JSON.parse(readFileSync(new URL(`../fixtures/eccc-city-forecast/${name}.json`, import.meta.url), 'utf8')) as unknown
  );
}

const METRIC: UnitPreferences = {
  temperature: 'C',
  windSpeed: 'kmh',
  precipitation: 'mm',
  pressure: 'hPa',
  distance: 'km',
  timeFormat: '12h'
};

type Point = { latitude: number; longitude: number };
const OTTAWA: Point = { latitude: 45.4215, longitude: -75.6972 };
const DETROIT: Point = { latitude: 42.3314, longitude: -83.0458 };
const KANANASKIS: Point = { latitude: 51.04, longitude: -115.26 };
const DENVER: Point = { latitude: 39.74, longitude: -104.99 };
const LONDON: Point = { latitude: 51.51, longitude: -0.13 };
const HONOLULU: Point = { latitude: 21.31, longitude: -157.86 };

type ReadMock = MockInstance<(latitude: number, longitude: number) => Promise<CityForecastPlace[]>>;
type Lookup = ReturnType<typeof nominatimWithMock>;

function fakeService(read: () => Promise<CityForecastPlace[]>): { getForecastsNear: ReadMock } {
  return { getForecastsNear: vi.fn<(latitude: number, longitude: number) => Promise<CityForecastPlace[]>>(read) };
}
function lookupOf(impl: ReverseCountry): Lookup {
  return nominatimWithMock(impl);
}

function build(
  service: { getForecastsNear: ReadMock },
  lookup: Lookup,
  point: Point,
  countryCode?: string,
  days = DAYS
): Promise<string> {
  const deps = { service, nominatimService: lookup.service } as unknown as CityForecastDeps;
  return buildCityForecastSection(deps, point.latitude, point.longitude, countryCode, days, METRIC);
}

function expected(fixture: string, point: Point, zone = 'America/Toronto'): string {
  const selected = selectCityForecast(placesOf(fixture), point.latitude, point.longitude, NOW, DAYS);
  if (selected === null) throw new Error('fixture has no place at the point');
  return formatCityForecastSection(selected, METRIC, zone);
}

function parked<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void } {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

let warnSpy: MockInstance<typeof logger.warn>;
let infoSpy: MockInstance<typeof logger.info>;

const SECTION_WARN = 'Canadian city forecast section omitted';
const sectionWarns = (): unknown[][] => warnSpy.mock.calls.filter((call) => call[0] === SECTION_WARN);
const sectionInfos = (): unknown[][] =>
  infoSpy.mock.calls.filter((call) => typeof call[0] === 'string' && call[0].startsWith(SECTION_WARN));
const resolverWarns = (): unknown[][] =>
  warnSpy.mock.calls.filter((call) => call[0] === 'Reverse country lookup failed; falling back to coordinate routing');

beforeEach(() => {
  warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  infoSpy = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
  vi.spyOn(logger, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('buildCityForecastSection: routing', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  });

  it('renders Ottawa after one lookup answering ca', async () => {
    const service = fakeService(async () => placesOf('ottawa'));
    const lookup = lookupOf(async () => 'ca');
    const section = await build(service, lookup, OTTAWA);
    expect(section).toBe(expected('ottawa', OTTAWA));
    expect(section.startsWith('## Environment Canada forecast: Ottawa (2.5 km away)\n\n')).toBe(true);
    expect(section.endsWith('\n')).toBe(false);
    expect(lookup.reverseCountry).toHaveBeenCalledTimes(1);
    expect(service.getForecastsNear).toHaveBeenCalledTimes(1);
    expect(sectionWarns()).toHaveLength(0);
    expect(sectionInfos()).toHaveLength(0);
  });

  it('carries only the days asked for', async () => {
    const one = await build(fakeService(async () => placesOf('ottawa')), lookupOf(async () => 'ca'), OTTAWA, 'ca', 1);
    const two = await build(fakeService(async () => placesOf('ottawa')), lookupOf(async () => 'ca'), OTTAWA, 'ca', 2);
    expect(one.split('\n').filter((line) => line.startsWith('- ')).length).toBeLessThan(
      two.split('\n').filter((line) => line.startsWith('- ')).length
    );
  });

  it.each(['CA', 'ca'])('a supplied %s makes no lookup', async (code) => {
    const lookup = lookupOf(async () => 'us');
    const section = await build(fakeService(async () => placesOf('ottawa')), lookup, OTTAWA, code);
    expect(section).toBe(expected('ottawa', OTTAWA));
    expect(lookup.reverseCountry).not.toHaveBeenCalled();
  });

  it.each([undefined, '', null as unknown as undefined])('a code of %j makes exactly one lookup', async (code) => {
    const lookup = lookupOf(async () => 'ca');
    const section = await build(fakeService(async () => placesOf('ottawa')), lookup, OTTAWA, code);
    expect(section).toBe(expected('ottawa', OTTAWA));
    expect(lookup.reverseCountry).toHaveBeenCalledTimes(1);
  });

  it('Detroit answering us: one request and one lookup, "" although Windsor is 4.6 km away', async () => {
    const service = fakeService(async () => placesOf('detroit'));
    const lookup = lookupOf(async () => 'us');
    expect(selectCityForecast(placesOf('detroit'), DETROIT.latitude, DETROIT.longitude, NOW, DAYS)).not.toBeNull();
    expect(await build(service, lookup, DETROIT)).toBe('');
    expect(service.getForecastsNear).toHaveBeenCalledTimes(1);
    expect(lookup.reverseCountry).toHaveBeenCalledTimes(1);
  });

  it.each(['US', 'us'])('a supplied %s at Detroit makes zero requests and zero lookups', async (code) => {
    vi.useFakeTimers({ now: NOW });
    const service = fakeService(async () => placesOf('detroit'));
    const lookup = lookupOf(async () => 'ca');
    const pending = build(service, lookup, DETROIT, code);
    expect(vi.getTimerCount()).toBe(0);
    expect(await pending).toBe('');
    expect(service.getForecastsNear).not.toHaveBeenCalled();
    expect(lookup.reverseCountry).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
    expect(infoSpy).not.toHaveBeenCalled();
  });

  it.each([
    ['Denver', DENVER],
    ['London', LONDON],
    ['Honolulu', HONOLULU]
  ])('%s, outside the box: zero requests, lookups, logs and timers', async (_name, point) => {
    vi.useFakeTimers({ now: NOW });
    const service = fakeService(async () => placesOf('ottawa'));
    const lookup = lookupOf(async () => 'ca');
    const pending = build(service, lookup, point, 'ca');
    expect(vi.getTimerCount()).toBe(0);
    expect(await pending).toBe('');
    expect(service.getForecastsNear).not.toHaveBeenCalled();
    expect(lookup.reverseCountry).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
    expect(infoSpy).not.toHaveBeenCalled();
  });

  it('at Ottawa a null lookup and a rejected lookup each give ""', async () => {
    expect(await build(fakeService(async () => placesOf('ottawa')), lookupOf(async () => null), OTTAWA)).toBe('');
    expect(warnSpy).not.toHaveBeenCalled();

    const rejecting = lookupOf(async () => {
      throw new Error('Nominatim returned status 503');
    });
    expect(await build(fakeService(async () => placesOf('ottawa')), rejecting, OTTAWA)).toBe('');
    expect(resolverWarns()).toHaveLength(1);
    expect(sectionWarns()).toHaveLength(0);
  });

  it('Kananaskis (stale only) gives "" with no lookup and no log', async () => {
    const lookup = lookupOf(async () => 'ca');
    expect(await build(fakeService(async () => placesOf('kananaskis')), lookup, KANANASKIS)).toBe('');
    expect(lookup.reverseCountry).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
    expect(infoSpy).not.toHaveBeenCalled();
  });

  it('the empty answer gives "" with no lookup and no log', async () => {
    const lookup = lookupOf(async () => 'ca');
    expect(await build(fakeService(async () => placesOf('empty')), lookup, OTTAWA)).toBe('');
    expect(lookup.reverseCountry).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
    expect(infoSpy).not.toHaveBeenCalled();
  });

  it('places read fresh but answered after they aged out: the clock is read after the answer', async () => {
    const service = fakeService(async () => {
      vi.setSystemTime(NOW + 20 * 3_600_000);
      return placesOf('ottawa');
    });
    const lookup = lookupOf(async () => 'ca');
    expect(await build(service, lookup, OTTAWA)).toBe('');
    expect(lookup.reverseCountry).not.toHaveBeenCalled();
  });
});

describe('buildCityForecastSection: failure posture', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  });

  it('a failure the service logged gives "" and zero section warns', async () => {
    const marked = new Error('ECCC city forecast request timed out');
    markLogged(marked);
    const service = fakeService(async () => {
      throw marked;
    });
    expect(await build(service, lookupOf(async () => 'ca'), OTTAWA, 'ca')).toBe('');
    expect(sectionWarns()).toHaveLength(0);
  });

  it('an unmarked failure gives "" and one warn with class and code only', async () => {
    const service = fakeService(async () => {
      throw Object.assign(new Error('boom near 45.42,-75.69 Ottawa'), { code: 'EFAIL' });
    });
    expect(await build(service, lookupOf(async () => 'ca'), OTTAWA, 'ca')).toBe('');
    expect(sectionWarns()).toEqual([
      [SECTION_WARN, { service: 'EcccCityForecast', reason: 'section', errorClass: 'Error', code: 'EFAIL' }]
    ]);
  });

  it('a synchronous throw from the service does not reject', async () => {
    const service = fakeService(async () => placesOf('ottawa'));
    service.getForecastsNear.mockImplementation(() => {
      throw new Error('sync');
    });
    await expect(build(service, lookupOf(async () => 'ca'), OTTAWA, 'ca')).resolves.toBe('');
    expect(sectionWarns()).toHaveLength(1);
  });

  it('no logged argument carries a coordinate, a place, a region or a URL', async () => {
    const service = fakeService(async () => {
      throw Object.assign(
        new Error('failed near 45.4215,-75.6972 Ottawa Kanata https://api.weather.gc.ca'),
        { code: 'EFAIL' }
      );
    });
    expect(await build(service, lookupOf(async () => 'ca'), OTTAWA, 'ca')).toBe('');
    const text = JSON.stringify([warnSpy, infoSpy].flatMap((spy) => spy.mock.calls));
    expect(text.length).toBeGreaterThan(10);
    for (const needle of ['45.42', '75.69', 'Ottawa', 'Kanata', 'weather.gc.ca', 'https']) {
      expect(text).not.toContain(needle);
    }
  });
});

describe('buildCityForecastSection: the wait', () => {
  it('a parked request: unsettled at 5,999 ms, "" and one info at 6,000 ms; a late rejection is silent', async () => {
    const answer = parked<CityForecastPlace[]>();
    const service = fakeService(() => answer.promise);
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      vi.useFakeTimers({ now: NOW });
      let settled: string | undefined;
      const pending = build(service, lookupOf(async () => 'ca'), OTTAWA, 'ca').then((value) => {
        settled = value;
        return value;
      });
      expect(vi.getTimerCount()).toBe(1);
      await vi.advanceTimersByTimeAsync(5_999);
      expect(settled).toBeUndefined();
      // The parked call was entered.
      expect(service.getForecastsNear).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(await pending).toBe('');
      expect(infoSpy.mock.calls).toEqual([[`${SECTION_WARN}: wait expired`, { service: 'EcccCityForecast' }]]);

      answer.reject(new Error('ECCC city forecast request timed out'));
      await vi.advanceTimersByTimeAsync(0);
      await realHop();
      await realHop();
      expect(unhandled).toEqual([]);
      expect(sectionWarns()).toHaveLength(0);
      expect(sectionInfos()).toHaveLength(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('a parked lookup: "" and one info at 6,000 ms; a late rejection leaves the resolver warning and nothing else', async () => {
    const answer = parked<string | null>();
    const lookup = lookupOf(() => answer.promise);
    const service = fakeService(async () => placesOf('ottawa'));
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      vi.useFakeTimers({ now: NOW });
      let settled: string | undefined;
      const pending = build(service, lookup, OTTAWA).then((value) => {
        settled = value;
        return value;
      });
      await vi.advanceTimersByTimeAsync(5_999);
      expect(settled).toBeUndefined();
      // The parked lookup was entered.
      expect(lookup.reverseCountry).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(await pending).toBe('');
      expect(infoSpy.mock.calls).toEqual([[`${SECTION_WARN}: wait expired`, { service: 'EcccCityForecast' }]]);

      answer.reject(new Error('Nominatim returned status 503'));
      await vi.advanceTimersByTimeAsync(0);
      await realHop();
      await realHop();
      expect(unhandled).toEqual([]);
      expect(resolverWarns()).toHaveLength(1);
      expect(sectionWarns()).toHaveLength(0);
      expect(sectionInfos()).toHaveLength(1);
      expect(warnSpy.mock.calls).toHaveLength(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('a section that settles at 100 ms renders and leaves no pending timer (G114)', async () => {
    const service = fakeService(
      () => new Promise<CityForecastPlace[]>((resolve) => setTimeout(() => resolve(placesOf('ottawa')), 100))
    );
    vi.useFakeTimers({ now: NOW });
    const pending = build(service, lookupOf(async () => 'ca'), OTTAWA, 'ca');
    expect(vi.getTimerCount()).toBe(2);
    await vi.advanceTimersByTimeAsync(100);
    expect(await pending).toBe(expected('ottawa', OTTAWA));
    expect(vi.getTimerCount()).toBe(0);
    expect(sectionInfos()).toHaveLength(0);
  });
});

describe('buildCityForecastSection: the wait follows the clock, not the timer (G293)', () => {
  let clock: number;

  beforeEach(() => {
    clock = 5_000;
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
  });

  it('the limit passes inside the service answer: no lookup and ""', async () => {
    const service = fakeService(async () => {
      clock += 6_000;
      return placesOf('ottawa');
    });
    const lookup = lookupOf(async () => 'ca');
    expect(await build(service, lookup, OTTAWA)).toBe('');
    expect(lookup.reverseCountry).not.toHaveBeenCalled();
    expect(infoSpy.mock.calls).toEqual([[`${SECTION_WARN}: wait expired`, { service: 'EcccCityForecast' }]]);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('the limit passes inside the lookup: "" although it answered ca', async () => {
    const lookup = lookupOf(async () => {
      clock += 6_000;
      return 'ca';
    });
    expect(await build(fakeService(async () => placesOf('ottawa')), lookup, OTTAWA)).toBe('');
    expect(lookup.reverseCountry).toHaveBeenCalledTimes(1);
    expect(infoSpy.mock.calls).toEqual([[`${SECTION_WARN}: wait expired`, { service: 'EcccCityForecast' }]]);
  });

  it('a failure that lands past the limit writes the info line alone', async () => {
    const service = fakeService(async () => {
      clock += 6_000;
      throw new Error('late');
    });
    expect(await build(service, lookupOf(async () => 'ca'), OTTAWA)).toBe('');
    expect(infoSpy.mock.calls).toEqual([[`${SECTION_WARN}: wait expired`, { service: 'EcccCityForecast' }]]);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('5,999 ms is still in time', async () => {
    const lookup = lookupOf(async () => {
      clock += 5_999;
      return 'ca';
    });
    expect(await build(fakeService(async () => placesOf('ottawa')), lookup, OTTAWA)).toBe(expected('ottawa', OTTAWA));
    expect(infoSpy).not.toHaveBeenCalled();
  });
});
