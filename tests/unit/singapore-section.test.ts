/**
 * The Singapore readings section (`src/handlers/singaporeSection.ts`): the routing order (box ->
 * readings -> country `sg`), the failure posture (never rejects, one warn for a failure nobody
 * logged, one info on expiry) and the bounded wait. A plain fake stands in for
 * `NeaSingaporeService` and for `NominatimService`; no axios.
 *
 * The four captures in `tests/fixtures/nea-singapore/` carry their capture moment, so the clock is
 * pinned to it (G67): 2026-12-12T22:14:00Z. Ordinary rows fake `Date` only; deadline rows fake
 * every timer, after the fakes are built (G133).
 */

import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { readFileSync } from 'node:fs';
import { setImmediate as realHop } from 'node:timers/promises';
import { buildSingaporeSection, type SingaporeReadingsSource } from '../../src/handlers/singaporeSection.js';
import type { UnitPreferences } from '../../src/config/units.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import {
  formatSingaporeSection,
  parseNeaStationFeed,
  parseNeaWbgt,
  selectNeaReading,
  type NeaFeed,
  type NeaProduct,
  type NeaReadings,
} from '../../src/utils/singaporeReadings.js';
import { markLogged } from '../../src/utils/loggedFailure.js';
import { logger } from '../../src/utils/logger.js';

const NOW = Date.parse('2026-12-12T22:14:00Z');

function raw(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`../fixtures/nea-singapore/${name}.json`, import.meta.url), 'utf8')) as unknown;
}

const FEEDS: Record<NeaProduct, NeaFeed> = {
  wbgt: parseNeaWbgt(raw('wbgt')),
  rainfall: parseNeaStationFeed('rainfall', raw('rainfall')),
  temperature: parseNeaStationFeed('temperature', raw('temperature')),
  humidity: parseNeaStationFeed('humidity', raw('humidity')),
};

const METRIC: UnitPreferences = {
  temperature: 'C',
  windSpeed: 'kmh',
  precipitation: 'mm',
  pressure: 'hPa',
  distance: 'km',
  timeFormat: '12h',
};
const IMPERIAL: UnitPreferences = {
  temperature: 'F',
  windSpeed: 'mph',
  precipitation: 'inch',
  pressure: 'inHg',
  distance: 'mi',
  timeFormat: '12h',
};

type Point = { latitude: number; longitude: number };
const CITY: Point = { latitude: 1.2897, longitude: 103.8501 };
const CHANGI: Point = { latitude: 1.3592, longitude: 103.9894 };
const JOHOR_INSIDE: Point = { latitude: 1.4627, longitude: 103.764 };
const JOHOR_CENTRE: Point = { latitude: 1.4927, longitude: 103.7414 };
const BATAM: Point = { latitude: 1.13, longitude: 104.05 };
const LONDON: Point = { latitude: 51.5074, longitude: -0.1278 };
const KUALA_LUMPUR: Point = { latitude: 3.139, longitude: 101.6869 };

const PRODUCT_METHODS: Record<NeaProduct, keyof SingaporeReadingsSource> = {
  wbgt: 'getWbgt',
  rainfall: 'getRainfall',
  temperature: 'getTemperature',
  humidity: 'getHumidity',
};

type FeedMock = MockInstance<() => Promise<NeaFeed>>;
interface FakeService {
  getWbgt: FeedMock;
  getRainfall: FeedMock;
  getTemperature: FeedMock;
  getHumidity: FeedMock;
}
interface FakeNominatim {
  reverseCountry: MockInstance<(latitude: number, longitude: number) => Promise<string | null>>;
}

function fakeService(overrides: Partial<Record<NeaProduct, () => Promise<NeaFeed>>> = {}): FakeService {
  const make = (product: NeaProduct): FeedMock =>
    vi.fn<() => Promise<NeaFeed>>(overrides[product] ?? (async () => FEEDS[product]));
  return {
    getWbgt: make('wbgt'),
    getRainfall: make('rainfall'),
    getTemperature: make('temperature'),
    getHumidity: make('humidity'),
  };
}
function fakeNominatim(answer: () => Promise<string | null>): FakeNominatim {
  return { reverseCountry: vi.fn<(latitude: number, longitude: number) => Promise<string | null>>(answer) };
}
const totalCalls = (service: FakeService): number =>
  service.getWbgt.mock.calls.length +
  service.getRainfall.mock.calls.length +
  service.getTemperature.mock.calls.length +
  service.getHumidity.mock.calls.length;

function build(
  service: FakeService,
  nominatim: FakeNominatim | undefined,
  point: Point,
  countryCode?: string,
  prefs: UnitPreferences = METRIC
): Promise<string> {
  return buildSingaporeSection(
    service as unknown as SingaporeReadingsSource,
    nominatim as unknown as NominatimService | undefined,
    point.latitude,
    point.longitude,
    countryCode,
    prefs
  );
}

function expected(point: Point, prefs: UnitPreferences, skip: NeaProduct[] = []): string {
  const readings: NeaReadings = {};
  for (const product of Object.keys(FEEDS) as NeaProduct[]) {
    if (skip.includes(product)) continue;
    readings[product] = selectNeaReading(FEEDS[product], point.latitude, point.longitude, NOW);
  }
  return formatSingaporeSection(readings, prefs, NOW) ?? '';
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

const SECTION_WARN = 'Singapore readings section omitted';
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

describe('buildSingaporeSection: routing', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  });

  it('renders four lines for the city after one lookup answering sg, metric and imperial', async () => {
    for (const prefs of [METRIC, IMPERIAL]) {
      const nominatim = fakeNominatim(async () => 'sg');
      const section = await build(fakeService(), nominatim, CITY, undefined, prefs);
      expect(section).toBe(expected(CITY, prefs));
      expect(section.startsWith('## Measured in Singapore (NEA)\n\n- **Heat stress (WBGT):**')).toBe(true);
      expect(section.match(/^- \*\*/gm)).toHaveLength(4);
      expect(section.endsWith('\n')).toBe(false);
      expect(nominatim.reverseCountry).toHaveBeenCalledTimes(1);
    }
    expect(sectionWarns()).toHaveLength(0);
    expect(sectionInfos()).toHaveLength(0);
  });

  it.each(['SG', 'sg'])('a supplied %s makes no lookup', async (code) => {
    const nominatim = fakeNominatim(async () => 'my');
    const section = await build(fakeService(), nominatim, CHANGI, code);
    expect(section).toBe(expected(CHANGI, METRIC));
    expect(section).not.toBe('');
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
  });

  it('no supplied code makes exactly one lookup', async () => {
    const nominatim = fakeNominatim(async () => 'sg');
    await build(fakeService(), nominatim, CITY);
    expect(nominatim.reverseCountry).toHaveBeenCalledTimes(1);
  });

  it('Johor Bahru inside the box: stations answer, but a lookup of my, null, a rejection or no service gives ""', async () => {
    const service = fakeService();
    expect(await build(service, fakeNominatim(async () => 'my'), JOHOR_INSIDE)).toBe('');
    // All four files had readings there: the section is withheld by the country alone.
    for (const product of Object.keys(FEEDS) as NeaProduct[]) {
      expect(selectNeaReading(FEEDS[product], JOHOR_INSIDE.latitude, JOHOR_INSIDE.longitude, NOW)).not.toBeNull();
    }
    expect(await build(fakeService(), fakeNominatim(async () => null), JOHOR_INSIDE)).toBe('');
    expect(warnSpy).not.toHaveBeenCalled();

    const rejecting = fakeNominatim(async () => {
      throw new Error('Nominatim returned status 503');
    });
    expect(await build(fakeService(), rejecting, JOHOR_INSIDE)).toBe('');
    expect(resolverWarns()).toHaveLength(1);
    expect(sectionWarns()).toHaveLength(0);

    expect(await build(fakeService(), undefined, JOHOR_INSIDE)).toBe('');
  });

  it.each([
    ['MY', JOHOR_INSIDE],
    ['my', CITY],
    ['id', CITY],
  ])('a supplied %s inside the box gives "" with zero calls, no timer and no log', async (code, point) => {
    vi.useFakeTimers({ now: NOW });
    const service = fakeService();
    const nominatim = fakeNominatim(async () => 'sg');
    const pending = build(service, nominatim, point, code);
    expect(vi.getTimerCount()).toBe(0);
    expect(await pending).toBe('');
    expect(totalCalls(service)).toBe(0);
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
    expect(infoSpy).not.toHaveBeenCalled();
  });

  it.each([
    ['an empty code', ''],
    ['a null that got past the type', null as unknown as undefined],
  ])('%s is no code: the files are read and the country is looked up', async (_name, code) => {
    const service = fakeService();
    const nominatim = fakeNominatim(async () => 'sg');
    expect(await build(service, nominatim, CITY, code)).not.toBe('');
    expect(totalCalls(service)).toBe(4);
    expect(nominatim.reverseCountry).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['London', LONDON],
    ['Kuala Lumpur', KUALA_LUMPUR],
    ['Johor Bahru centre (above 1.49 N)', JOHOR_CENTRE],
  ])('%s (outside the box): a supplied sg makes zero calls, no timer and no log', async (_name, point) => {
    vi.useFakeTimers({ now: NOW });
    const service = fakeService();
    const nominatim = fakeNominatim(async () => 'sg');
    const pending = build(service, nominatim, point, 'sg');
    expect(vi.getTimerCount()).toBe(0);
    expect(await pending).toBe('');
    expect(totalCalls(service)).toBe(0);
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
    expect(infoSpy).not.toHaveBeenCalled();
  });

  it('a point in the box with no station in range makes no lookup and no log', async () => {
    const nominatim = fakeNominatim(async () => 'sg');
    expect(await build(fakeService(), nominatim, BATAM)).toBe('');
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
    expect(infoSpy).not.toHaveBeenCalled();
  });

  it('all four files stale makes no lookup and no log', async () => {
    vi.setSystemTime(NOW + 3 * 3_600_000);
    const nominatim = fakeNominatim(async () => 'sg');
    expect(await build(fakeService(), nominatim, CITY)).toBe('');
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('reads the clock after the answers: files that arrive after their readings aged out give no section', async () => {
    const aged = async (product: NeaProduct): Promise<NeaFeed> => {
      vi.setSystemTime(NOW + 3 * 3_600_000);
      return FEEDS[product];
    };
    const service = fakeService({
      wbgt: () => aged('wbgt'),
      rainfall: () => aged('rainfall'),
      temperature: () => aged('temperature'),
      humidity: () => aged('humidity'),
    });
    const nominatim = fakeNominatim(async () => 'sg');
    expect(await build(service, nominatim, CITY)).toBe('');
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
  });

  it('the four calls all start before any settles', async () => {
    const gates = (Object.keys(FEEDS) as NeaProduct[]).map(() => parked<NeaFeed>());
    const products = Object.keys(FEEDS) as NeaProduct[];
    const overrides: Partial<Record<NeaProduct, () => Promise<NeaFeed>>> = {};
    products.forEach((product, index) => {
      overrides[product] = () => (gates[index] as ReturnType<typeof parked<NeaFeed>>).promise;
    });
    const service = fakeService(overrides);
    const pending = build(service, undefined, CITY, 'sg');
    expect(totalCalls(service)).toBe(4);
    products.forEach((product, index) => (gates[index] as ReturnType<typeof parked<NeaFeed>>).resolve(FEEDS[product]));
    expect(await pending).toBe(expected(CITY, METRIC));
  });
});

describe('buildSingaporeSection: failure posture', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  });

  it.each(Object.keys(PRODUCT_METHODS) as NeaProduct[])('a failed %s file drops only its own line', async (product) => {
    const markedError = new Error('NEA Singapore request timed out');
    markLogged(markedError);
    const service = fakeService({
      [product]: async () => {
        throw markedError;
      },
    });
    const section = await build(service, undefined, CITY, 'sg');
    expect(section).toBe(expected(CITY, METRIC, [product]));
    expect(section.match(/^- \*\*/gm)).toHaveLength(3);
    expect(sectionWarns()).toHaveLength(0);
  });

  it('three files failing leave one line', async () => {
    const fail = async (): Promise<NeaFeed> => {
      throw markLogged_('x');
    };
    const service = fakeService({ wbgt: fail, rainfall: fail, temperature: fail });
    const section = await build(service, undefined, CITY, 'sg');
    expect(section).toBe(expected(CITY, METRIC, ['wbgt', 'rainfall', 'temperature']));
    expect(section.match(/^- \*\*/gm)).toHaveLength(1);
    expect(section).toContain('**Humidity:**');
  });

  it('four files failing give "" with no lookup', async () => {
    const fail = async (): Promise<NeaFeed> => {
      throw markLogged_('x');
    };
    const service = fakeService({ wbgt: fail, rainfall: fail, temperature: fail, humidity: fail });
    const nominatim = fakeNominatim(async () => 'sg');
    expect(await build(service, nominatim, CITY)).toBe('');
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
    expect(sectionWarns()).toHaveLength(0);
  });

  it('failures the service logged: zero section warns; unmarked ones: one warn each, class and code only', async () => {
    const unmarked = async (): Promise<NeaFeed> => {
      throw Object.assign(new Error('boom near 1.2897,103.8501'), { code: 'EFAIL' });
    };
    const service = fakeService({ wbgt: unmarked, rainfall: unmarked });
    expect(await build(service, undefined, CITY, 'sg')).toBe(expected(CITY, METRIC, ['wbgt', 'rainfall']));
    expect(sectionWarns()).toEqual([
      [SECTION_WARN, { service: 'NEA', reason: 'section', errorClass: 'Error', code: 'EFAIL' }],
      [SECTION_WARN, { service: 'NEA', reason: 'section', errorClass: 'Error', code: 'EFAIL' }],
    ]);
  });

  it('a synchronous throw from a service method: one warn, and the call resolves', async () => {
    const service = fakeService();
    service.getHumidity.mockImplementation(() => {
      throw new Error('sync');
    });
    const result = await build(service, undefined, CITY, 'sg');
    expect(result).toBe(expected(CITY, METRIC, ['humidity']));
    expect(sectionWarns()).toHaveLength(1);
  });

  it('no logged argument carries a coordinate, a station or a URL', async () => {
    const failing = async (): Promise<NeaFeed> => {
      throw Object.assign(new Error('failed near 1.2897,103.8501 Upper Pickering Street https://api-open.data.gov.sg'), {
        code: 'EFAIL',
      });
    };
    const service = fakeService({ wbgt: failing, rainfall: failing, temperature: failing, humidity: failing });
    expect(await build(service, undefined, CITY, 'sg')).toBe('');
    const text = JSON.stringify([warnSpy, infoSpy].flatMap((spy) => spy.mock.calls));
    expect(text.length).toBeGreaterThan(10);
    for (const needle of ['1.2897', '103.8501', 'Pickering', 'data.gov.sg', 'https']) {
      expect(text).not.toContain(needle);
    }
  });
});

/** An error already marked as logged by the service. */
function markLogged_(message: string): Error {
  const error = new Error(message);
  markLogged(error);
  return error;
}

describe('buildSingaporeSection: the wait', () => {
  it('a parked file: unsettled at 5,999 ms, "" and one info at 6,000 ms; the other three do not rescue it; a late rejection is silent', async () => {
    const answer = parked<NeaFeed>();
    const service = fakeService({ wbgt: () => answer.promise });
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      vi.useFakeTimers({ now: NOW });
      let settled: string | undefined;
      const pending = build(service, undefined, CITY, 'sg').then((value) => {
        settled = value;
        return value;
      });
      expect(vi.getTimerCount()).toBe(1);
      await vi.advanceTimersByTimeAsync(5_999);
      expect(settled).toBeUndefined();
      // The parked call was entered.
      expect(service.getWbgt).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(await pending).toBe('');
      expect(infoSpy.mock.calls).toEqual([[`${SECTION_WARN}: wait expired`, { service: 'NEA' }]]);

      answer.reject(new Error('NEA Singapore request timed out'));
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
    const lookup = parked<string | null>();
    const nominatim = fakeNominatim(() => lookup.promise);
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      vi.useFakeTimers({ now: NOW });
      const pending = build(fakeService(), nominatim, CITY);
      await vi.advanceTimersByTimeAsync(0);
      expect(nominatim.reverseCountry).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(6_000);
      expect(await pending).toBe('');
      expect(infoSpy.mock.calls).toEqual([[`${SECTION_WARN}: wait expired`, { service: 'NEA' }]]);

      lookup.reject(new Error('Nominatim returned status 503'));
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

  it('a parked lookup that answers sg late: the work finishes silently and no timer is left', async () => {
    const lookup = parked<string | null>();
    const nominatim = fakeNominatim(() => lookup.promise);
    vi.useFakeTimers({ now: NOW });
    const pending = build(fakeService(), nominatim, CITY);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(await pending).toBe('');
    lookup.resolve('sg');
    await vi.advanceTimersByTimeAsync(0);
    await realHop();
    expect(sectionWarns()).toHaveLength(0);
    expect(sectionInfos()).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a section that settles at 100 ms renders and leaves no pending timer (G114)', async () => {
    const slow = (product: NeaProduct) => () =>
      new Promise<NeaFeed>((resolve) => setTimeout(() => resolve(FEEDS[product]), 100));
    const service = fakeService({
      wbgt: slow('wbgt'),
      rainfall: slow('rainfall'),
      temperature: slow('temperature'),
      humidity: slow('humidity'),
    });
    vi.useFakeTimers({ now: NOW });
    const pending = build(service, undefined, CITY, 'sg');
    expect(vi.getTimerCount()).toBe(5);
    await vi.advanceTimersByTimeAsync(100);
    const section = await pending;
    expect(section.startsWith('## Measured in Singapore (NEA)\n')).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(sectionInfos()).toHaveLength(0);
  });
});
