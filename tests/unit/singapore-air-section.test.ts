/**
 * The Singapore air quality section (`src/handlers/singaporeAirSection.ts`): the routing order
 * (box -> country code -> files -> something to show -> country `sg`), the failure posture (never
 * rejects, one warn for a failure nobody logged, one info on expiry) and the bounded wait. Plain
 * fakes stand in for `NeaSingaporeService` and `NominatimService`; no axios.
 *
 * The haze-day files carry their moment, so the clock is pinned to it (G67): 2026-09-15T15:51:00Z,
 * 51 minutes after the 23:00 item. Ordinary rows fake `Date` only; deadline rows fake every timer,
 * after the fakes are built (G133).
 */

import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { readFileSync } from 'node:fs';
import { setImmediate as realHop } from 'node:timers/promises';
import { buildSingaporeAirSection, type SingaporeAirSource } from '../../src/handlers/singaporeAirSection.js';
import type { UnitPreferences } from '../../src/config/units.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import {
  formatSingaporeAirSection,
  parseNeaRegionFile,
  selectNeaRegionReading,
  type NeaAirProduct,
  type NeaAirReadings,
  type NeaRegionFeed
} from '../../src/utils/singaporeAirQuality.js';
import { markLogged } from '../../src/utils/loggedFailure.js';
import { logger } from '../../src/utils/logger.js';

const NOW = Date.parse('2026-09-15T15:51:00Z');

function raw(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`../fixtures/nea-singapore/${name}.json`, import.meta.url), 'utf8')) as unknown;
}

const FEEDS: Record<NeaAirProduct, NeaRegionFeed> = {
  psi: parseNeaRegionFile('psi', raw('psi-haze')),
  pm25: parseNeaRegionFile('pm25', raw('pm25-haze'))
};
const METRIC: UnitPreferences = {
  temperature: 'C',
  windSpeed: 'kmh',
  precipitation: 'mm',
  pressure: 'hPa',
  distance: 'km',
  timeFormat: '12h'
};

type Point = { latitude: number; longitude: number };
const CITY: Point = { latitude: 1.2897, longitude: 103.8501 };
const JOHOR_INSIDE: Point = { latitude: 1.4627, longitude: 103.764 };
const JOHOR_CENTRE: Point = { latitude: 1.4927, longitude: 103.7414 };
const LONDON: Point = { latitude: 51.5074, longitude: -0.1278 };

type FeedMock = MockInstance<() => Promise<NeaRegionFeed>>;
interface FakeService {
  getPsi: FeedMock;
  getPm25: FeedMock;
}
interface FakeNominatim {
  reverseCountry: MockInstance<(latitude: number, longitude: number) => Promise<string | null>>;
}

function fakeService(overrides: Partial<Record<NeaAirProduct, () => Promise<NeaRegionFeed>>> = {}): FakeService {
  const make = (product: NeaAirProduct): FeedMock =>
    vi.fn<() => Promise<NeaRegionFeed>>(overrides[product] ?? (async () => FEEDS[product]));
  return { getPsi: make('psi'), getPm25: make('pm25') };
}
function fakeNominatim(answer: () => Promise<string | null>): FakeNominatim {
  return { reverseCountry: vi.fn<(latitude: number, longitude: number) => Promise<string | null>>(answer) };
}
const totalCalls = (service: FakeService): number =>
  service.getPsi.mock.calls.length + service.getPm25.mock.calls.length;

function build(
  service: FakeService,
  nominatim: FakeNominatim | undefined,
  point: Point,
  countryCode?: string,
  prefs: UnitPreferences = METRIC
): Promise<string> {
  return buildSingaporeAirSection(
    service as unknown as SingaporeAirSource,
    nominatim as unknown as NominatimService | undefined,
    point.latitude,
    point.longitude,
    countryCode,
    prefs
  );
}

function expected(skip: NeaAirProduct[] = []): string {
  const readings: NeaAirReadings = {};
  for (const product of Object.keys(FEEDS) as NeaAirProduct[]) {
    if (skip.includes(product)) continue;
    readings[product] = selectNeaRegionReading(FEEDS[product], NOW);
  }
  return formatSingaporeAirSection(readings, METRIC, NOW) ?? '';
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

function markedError(message: string): Error {
  const error = new Error(message);
  markLogged(error);
  return error;
}

let warnSpy: MockInstance<typeof logger.warn>;
let infoSpy: MockInstance<typeof logger.info>;

const SECTION_WARN = 'Singapore air quality section omitted';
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

describe('buildSingaporeAirSection: routing', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  });

  it('renders both columns for the city after one lookup answering sg', async () => {
    const nominatim = fakeNominatim(async () => 'sg');
    const service = fakeService();
    const section = await build(service, nominatim, CITY);
    expect(section).toBe(expected());
    expect(section.startsWith('## Air Quality Measured in Singapore (NEA)\n\n| Region | 24-hour PSI | 1-hour PM2.5 |')).toBe(true);
    expect(section.endsWith('\n')).toBe(false);
    expect(totalCalls(service)).toBe(2);
    expect(nominatim.reverseCountry).toHaveBeenCalledTimes(1);
    expect(sectionWarns()).toHaveLength(0);
    expect(sectionInfos()).toHaveLength(0);
  });

  it.each(['SG', 'sg'])('a supplied %s makes no lookup', async (code) => {
    const nominatim = fakeNominatim(async () => 'my');
    expect(await build(fakeService(), nominatim, CITY, code)).toBe(expected());
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
  });

  it('Johor Bahru inside the box: a supplied my makes zero requests', async () => {
    const service = fakeService();
    const nominatim = fakeNominatim(async () => 'sg');
    expect(await build(service, nominatim, JOHOR_INSIDE, 'my')).toBe('');
    expect(totalCalls(service)).toBe(0);
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
  });

  it('Johor Bahru inside the box: a my lookup gives "" after two requests and one lookup', async () => {
    const service = fakeService();
    const nominatim = fakeNominatim(async () => 'my');
    expect(await build(service, nominatim, JOHOR_INSIDE)).toBe('');
    expect(totalCalls(service)).toBe(2);
    expect(nominatim.reverseCountry).toHaveBeenCalledTimes(1);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('a null answer, a failed lookup and no Nominatim service give ""', async () => {
    expect(await build(fakeService(), fakeNominatim(async () => null), CITY)).toBe('');
    expect(warnSpy).not.toHaveBeenCalled();
    const rejecting = fakeNominatim(async () => {
      throw new Error('Nominatim returned status 503');
    });
    expect(await build(fakeService(), rejecting, CITY)).toBe('');
    expect(resolverWarns()).toHaveLength(1);
    expect(sectionWarns()).toHaveLength(0);
    expect(await build(fakeService(), undefined, CITY)).toBe('');
  });

  it.each([
    ['null', null],
    ['an empty string', '']
  ])('a supplied %s is no code: the files are read and the country is looked up (G261)', async (_name, code) => {
    const service = fakeService();
    const nominatim = fakeNominatim(async () => 'sg');
    expect(await build(service, nominatim, CITY, code as unknown as string | undefined)).toBe(expected());
    expect(totalCalls(service)).toBe(2);
    expect(nominatim.reverseCountry).toHaveBeenCalledTimes(1);
  });

  it('a supplied number does not reject (G261)', async () => {
    const result = await build(fakeService(), fakeNominatim(async () => 'sg'), CITY, 5 as unknown as string);
    expect(typeof result).toBe('string');
  });

  it.each([
    ['London', LONDON],
    ['Johor Bahru centre (above 1.49 N)', JOHOR_CENTRE]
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

  it('both calls start before either settles', async () => {
    const gates = { psi: parked<NeaRegionFeed>(), pm25: parked<NeaRegionFeed>() };
    const service = fakeService({ psi: () => gates.psi.promise, pm25: () => gates.pm25.promise });
    const pending = build(service, undefined, CITY, 'sg');
    expect(totalCalls(service)).toBe(2);
    gates.psi.resolve(FEEDS.psi);
    gates.pm25.resolve(FEEDS.pm25);
    expect(await pending).toBe(expected());
  });

  it('both stale or all regions unusable: "" with no lookup and no log', async () => {
    const nominatim = fakeNominatim(async () => 'sg');
    vi.setSystemTime(NOW + 3 * 3_600_000);
    expect(await build(fakeService(), nominatim, CITY)).toBe('');
    vi.setSystemTime(NOW);
    const empty = async (): Promise<NeaRegionFeed> => ({ observedAtMs: NOW, regions: {} });
    expect(await build(fakeService({ psi: empty, pm25: empty }), nominatim, CITY)).toBe('');
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('reads the clock after the answers: files that arrive after their readings aged out give no section', async () => {
    const aged = (product: NeaAirProduct) => async (): Promise<NeaRegionFeed> => {
      vi.setSystemTime(NOW + 3 * 3_600_000);
      return FEEDS[product];
    };
    const nominatim = fakeNominatim(async () => 'sg');
    expect(await build(fakeService({ psi: aged('psi'), pm25: aged('pm25') }), nominatim, CITY)).toBe('');
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
  });
});

describe('buildSingaporeAirSection: failure posture', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  });

  it.each(['psi', 'pm25'] as const)('a failed %s file keeps the other column and its time line', async (product) => {
    const service = fakeService({
      [product]: async () => {
        throw markedError('NEA Singapore request timed out');
      }
    });
    const section = await build(service, undefined, CITY, 'sg');
    expect(section).toBe(expected([product]));
    expect(section.match(/^- \*\*/gm)).toHaveLength(1);
    expect(sectionWarns()).toHaveLength(0);
  });

  it('both failing give "" with no lookup', async () => {
    const fail = async (): Promise<NeaRegionFeed> => {
      throw markedError('x');
    };
    const nominatim = fakeNominatim(async () => 'sg');
    expect(await build(fakeService({ psi: fail, pm25: fail }), nominatim, CITY)).toBe('');
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
    expect(sectionWarns()).toHaveLength(0);
  });

  it('failures the service logged add no warn; an unmarked one adds one, class and code only', async () => {
    const unmarked = async (): Promise<NeaRegionFeed> => {
      throw Object.assign(new Error('boom near 1.2897,103.8501'), { code: 'EFAIL' });
    };
    expect(await build(fakeService({ psi: unmarked }), undefined, CITY, 'sg')).toBe(expected(['psi']));
    expect(sectionWarns()).toEqual([
      [SECTION_WARN, { service: 'NEA', reason: 'section', errorClass: 'Error', code: 'EFAIL' }]
    ]);
  });

  it('a synchronous throw from a service method: one warn, and the call resolves', async () => {
    const service = fakeService();
    service.getPm25.mockImplementation(() => {
      throw new Error('sync');
    });
    expect(await build(service, undefined, CITY, 'sg')).toBe(expected(['pm25']));
    expect(sectionWarns()).toHaveLength(1);
  });

  it('no logged argument carries a coordinate or a URL', async () => {
    const failing = async (): Promise<NeaRegionFeed> => {
      throw Object.assign(new Error('failed near 1.2897,103.8501 https://api-open.data.gov.sg'), { code: 'EFAIL' });
    };
    expect(await build(fakeService({ psi: failing, pm25: failing }), undefined, CITY, 'sg')).toBe('');
    const text = JSON.stringify([warnSpy, infoSpy].flatMap((spy) => spy.mock.calls));
    expect(text.length).toBeGreaterThan(10);
    for (const needle of ['1.2897', '103.8501', 'data.gov.sg', 'https']) {
      expect(text).not.toContain(needle);
    }
  });
});

describe('buildSingaporeAirSection: the wait', () => {
  async function lateRejection(answer: ReturnType<typeof parked<NeaRegionFeed>>, service: FakeService): Promise<void> {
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
  }

  it('a parked file: unsettled at 5,999 ms, "" and one info at 6,000 ms; a late rejection is silent', async () => {
    const answer = parked<NeaRegionFeed>();
    await lateRejection(answer, fakeService({ psi: () => answer.promise }));
  });

  it('a parked lookup: "" and one info at 6,000 ms; a late rejection leaves the resolver warning only', async () => {
    const lookup = parked<string | null>();
    const nominatim = fakeNominatim(() => lookup.promise);
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      vi.useFakeTimers({ now: NOW });
      let settled: string | undefined;
      const pending = build(fakeService(), nominatim, CITY).then((value) => {
        settled = value;
        return value;
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(nominatim.reverseCountry).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(5_999);
      expect(settled).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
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

  it('a section that settles at once renders and leaves no pending timer (G114)', async () => {
    vi.useFakeTimers({ now: NOW });
    const pending = build(fakeService(), undefined, CITY, 'sg');
    expect(vi.getTimerCount()).toBe(1);
    expect(await pending).toBe(expected());
    expect(vi.getTimerCount()).toBe(0);
    expect(sectionInfos()).toHaveLength(0);
  });
});
