/**
 * The German gauge section (`src/handlers/germanGaugeSection.ts`): the routing
 * order (box -> gauge selection -> country `de`), the failure posture (never
 * rejects, one warn for a failure nobody logged, one info on expiry) and the
 * bounded wait. A plain fake stands in for `PegelonlineService` and for
 * `NominatimService`; no axios.
 *
 * The captures in `tests/fixtures/pegelonline/` carry their capture moment, so
 * the clock is pinned to it (G67): 2026-12-12T18:16:00Z, one minute after the
 * newest stamp. Ordinary rows fake `Date` only; deadline rows fake every timer,
 * after the fakes are built (G133).
 */

import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { readFileSync } from 'node:fs';
import { setImmediate as realHop } from 'node:timers/promises';
import { buildGermanGaugeSection } from '../../src/handlers/germanGaugeSection.js';
import type { UnitPreferences } from '../../src/config/units.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { PegelonlineService } from '../../src/services/pegelonline.js';
import {
  formatPegelSection,
  parsePegelStations,
  selectPegelGauges,
  type PegelStation,
} from '../../src/utils/pegelGauges.js';
import { markLogged } from '../../src/utils/loggedFailure.js';
import { logger } from '../../src/utils/logger.js';

const NOW = Date.parse('2026-12-12T18:16:00Z');

const fixture = (name: string): PegelStation[] =>
  parsePegelStations(
    JSON.parse(readFileSync(new URL(`../fixtures/pegelonline/${name}.json`, import.meta.url), 'utf8')) as unknown
  );

const DUISBURG_STATIONS = fixture('duisburg');
const STRASBOURG_STATIONS = fixture('strasbourg');
const BERLIN_STATIONS = fixture('berlin');

const METRIC: UnitPreferences = {
  temperature: 'C',
  windSpeed: 'kmh',
  precipitation: 'mm',
  pressure: 'hPa',
  distance: 'km',
  timeFormat: '24h',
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
const DUISBURG: Point = { latitude: 51.43, longitude: 6.76 };
const STRASBOURG: Point = { latitude: 48.58, longitude: 7.75 };
const MUNICH: Point = { latitude: 48.14, longitude: 11.58 };
const BERLIN: Point = { latitude: 52.52, longitude: 13.405 };
const PARIS: Point = { latitude: 48.8566, longitude: 2.3522 };
const LONDON: Point = { latitude: 51.5074, longitude: -0.1278 };
// Just outside each edge of the box (47.2 to 55.1, 5.8 to 15.1).
const EDGES: Point[] = [
  { latitude: 47.19, longitude: 10 },
  { latitude: 55.11, longitude: 10 },
  { latitude: 51, longitude: 5.79 },
  { latitude: 51, longitude: 15.11 },
];

interface FakeService {
  getStationsNear: MockInstance<(latitude: number, longitude: number) => Promise<PegelStation[]>>;
}
interface FakeNominatim {
  reverseCountry: MockInstance<(latitude: number, longitude: number) => Promise<string | null>>;
}

function fakeService(answer: () => Promise<PegelStation[]> = async () => DUISBURG_STATIONS): FakeService {
  return { getStationsNear: vi.fn<(latitude: number, longitude: number) => Promise<PegelStation[]>>(answer) };
}
function fakeNominatim(answer: () => Promise<string | null>): FakeNominatim {
  return { reverseCountry: vi.fn<(latitude: number, longitude: number) => Promise<string | null>>(answer) };
}

function build(
  service: FakeService,
  nominatim: FakeNominatim | undefined,
  point: Point,
  countryCode?: string,
  prefs: UnitPreferences = METRIC,
  detail = 'standard'
): Promise<string> {
  return buildGermanGaugeSection(
    service as unknown as PegelonlineService,
    nominatim as unknown as NominatimService | undefined,
    point.latitude,
    point.longitude,
    countryCode,
    prefs,
    detail
  );
}

function expected(stations: PegelStation[], point: Point, prefs: UnitPreferences, detail: string): string {
  const max = detail === 'full' ? 6 : 3;
  return formatPegelSection(selectPegelGauges(stations, point.latitude, point.longitude, max, NOW), prefs, detail) ?? '';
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

const SECTION_WARN = 'German river gauge section omitted';
const sectionWarns = (): unknown[][] => warnSpy.mock.calls.filter(call => call[0] === SECTION_WARN);
const sectionInfos = (): unknown[][] =>
  infoSpy.mock.calls.filter(call => typeof call[0] === 'string' && call[0].startsWith(SECTION_WARN));
const resolverWarns = (): unknown[][] =>
  warnSpy.mock.calls.filter(call => call[0] === 'Reverse country lookup failed; falling back to coordinate routing');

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

describe('buildGermanGaugeSection: routing', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  });

  it('renders the Duisburg section after one lookup answering de, metric and imperial, standard and full', async () => {
    for (const prefs of [METRIC, IMPERIAL]) {
      for (const detail of ['standard', 'full']) {
        const nominatim = fakeNominatim(async () => 'de');
        const section = await build(fakeService(), nominatim, DUISBURG, undefined, prefs, detail);
        expect(section).toBe(expected(DUISBURG_STATIONS, DUISBURG, prefs, detail));
        expect(section.startsWith('## Measured River Gauges (Germany)\n\n### ')).toBe(true);
        expect(section.endsWith('\n')).toBe(false);
        expect(nominatim.reverseCountry).toHaveBeenCalledTimes(1);
      }
    }
    expect(sectionWarns()).toHaveLength(0);
    expect(sectionInfos()).toHaveLength(0);
  });

  it('shows at most 3 gauges at standard and up to 6 at full (Berlin)', async () => {
    const standard = await build(fakeService(async () => BERLIN_STATIONS), undefined, BERLIN, 'de', METRIC, 'standard');
    const full = await build(fakeService(async () => BERLIN_STATIONS), undefined, BERLIN, 'de', METRIC, 'full');
    expect(standard.match(/^### /gm)).toHaveLength(3);
    expect(full.match(/^### /gm)).toHaveLength(6);
  });

  it.each(['DE', 'de'])('a supplied %s makes no lookup', async code => {
    const nominatim = fakeNominatim(async () => 'fr');
    const section = await build(fakeService(), nominatim, DUISBURG, code);
    expect(section).toBe(expected(DUISBURG_STATIONS, DUISBURG, METRIC, 'standard'));
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
  });

  it('Munich (an empty list) makes no lookup and no log', async () => {
    const nominatim = fakeNominatim(async () => 'de');
    expect(await build(fakeService(async () => []), nominatim, MUNICH)).toBe('');
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
    expect(infoSpy).not.toHaveBeenCalled();
  });

  it('only withheld gauges (every reading older than 24 h) make no lookup', async () => {
    vi.setSystemTime(NOW + 48 * 3_600_000);
    const nominatim = fakeNominatim(async () => 'de');
    expect(await build(fakeService(), nominatim, DUISBURG)).toBe('');
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('reads the clock after the answer: a list that arrives after the readings aged out gives no section', async () => {
    const service = fakeService(async () => {
      vi.setSystemTime(NOW + 48 * 3_600_000);
      return DUISBURG_STATIONS;
    });
    const nominatim = fakeNominatim(async () => 'de');
    expect(await build(service, nominatim, DUISBURG)).toBe('');
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
  });

  it('Strasbourg: gauges exist, the lookup answers fr, so no section', async () => {
    const nominatim = fakeNominatim(async () => 'fr');
    const service = fakeService(async () => STRASBOURG_STATIONS);
    expect(await build(service, nominatim, STRASBOURG)).toBe('');
    expect(nominatim.reverseCountry).toHaveBeenCalledTimes(1);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('a supplied fr at Strasbourg gives no section either', async () => {
    expect(await build(fakeService(async () => STRASBOURG_STATIONS), undefined, STRASBOURG, 'FR')).toBe('');
  });

  it('a lookup answering null, one that rejects and no Nominatim service each give no section', async () => {
    expect(await build(fakeService(), fakeNominatim(async () => null), DUISBURG)).toBe('');
    expect(warnSpy).not.toHaveBeenCalled();

    const rejecting = fakeNominatim(async () => {
      throw new Error('Nominatim returned status 503');
    });
    expect(await build(fakeService(), rejecting, DUISBURG)).toBe('');
    // The resolver's own warning, and nothing from the section.
    expect(resolverWarns()).toHaveLength(1);
    expect(sectionWarns()).toHaveLength(0);

    expect(await build(fakeService(), undefined, DUISBURG)).toBe('');
  });

  it.each([
    ['Paris', PARIS],
    ['London', LONDON],
    ['just south of the box', EDGES[0] as Point],
    ['just north of the box', EDGES[1] as Point],
    ['just west of the box', EDGES[2] as Point],
    ['just east of the box', EDGES[3] as Point],
  ])('%s (outside the box): a supplied de makes zero calls, no timer and no log', async (_name, point) => {
    vi.useFakeTimers({ now: NOW });
    const service = fakeService();
    const nominatim = fakeNominatim(async () => 'de');
    const pending = build(service, nominatim, point, 'de');
    expect(vi.getTimerCount()).toBe(0);
    expect(await pending).toBe('');
    expect(service.getStationsNear).not.toHaveBeenCalled();
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
    expect(infoSpy).not.toHaveBeenCalled();
  });
});

describe('buildGermanGaugeSection: a known country', () => {
  it.each(['ch', 'CH', 'FR'])(
    'a supplied %s inside the box makes zero calls, no timer and no log',
    async code => {
      vi.useFakeTimers({ now: NOW });
      const service = fakeService();
      const nominatim = fakeNominatim(async () => 'de');
      const pending = build(service, nominatim, DUISBURG, code);
      expect(vi.getTimerCount()).toBe(0);
      expect(await pending).toBe('');
      expect(service.getStationsNear).not.toHaveBeenCalled();
      expect(nominatim.reverseCountry).not.toHaveBeenCalled();
      expect(warnSpy).not.toHaveBeenCalled();
      expect(infoSpy).not.toHaveBeenCalled();
    }
  );

  it.each(['de', 'DE'])('a supplied %s makes one request and renders the section', async code => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    const service = fakeService();
    const section = await build(service, undefined, DUISBURG, code);
    expect(section).toBe(expected(DUISBURG_STATIONS, DUISBURG, METRIC, 'standard'));
    expect(service.getStationsNear).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['an empty string', ''],
    ['undefined', undefined],
    ['null', null as unknown as string],
  ])('%s is an unknown country: one request, one lookup, and the section only for de', async (_name, code) => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    for (const answer of ['de', 'ch']) {
      const service = fakeService();
      const nominatim = fakeNominatim(async () => answer);
      const section = await build(service, nominatim, DUISBURG, code);
      expect(section).toBe(answer === 'de' ? expected(DUISBURG_STATIONS, DUISBURG, METRIC, 'standard') : '');
      expect(service.getStationsNear).toHaveBeenCalledTimes(1);
      expect(nominatim.reverseCountry).toHaveBeenCalledTimes(1);
    }
  });
});

describe('buildGermanGaugeSection: failure posture', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  });

  it('a service failure the service logged: zero section warns', async () => {
    const error = new Error('PEGELONLINE request timed out');
    markLogged(error);
    const service = fakeService(async () => {
      throw error;
    });
    expect(await build(service, undefined, DUISBURG, 'de')).toBe('');
    expect(sectionWarns()).toHaveLength(0);
  });

  it('a service failure nobody logged: one warn with class and code only', async () => {
    const service = fakeService(async () => {
      throw Object.assign(new Error('boom near 51.43,6.76'), { code: 'EFAIL' });
    });
    expect(await build(service, undefined, DUISBURG, 'de')).toBe('');
    expect(sectionWarns()).toEqual([
      [SECTION_WARN, { service: 'PEGELONLINE', reason: 'section', errorClass: 'Error', code: 'EFAIL' }],
    ]);
  });

  it('a synchronous throw from the service: one warn, and the call resolves', async () => {
    const service = {
      getStationsNear: vi.fn(() => {
        throw new Error('sync');
      }),
    };
    const result = await buildGermanGaugeSection(
      service as unknown as PegelonlineService,
      undefined,
      DUISBURG.latitude,
      DUISBURG.longitude,
      'de',
      METRIC,
      'standard'
    );
    expect(result).toBe('');
    expect(sectionWarns()).toHaveLength(1);
  });

  it('no logged argument carries a coordinate, a station, a waterway or a notice', async () => {
    const service = fakeService(async () => {
      throw Object.assign(new Error('failed near 51.43,6.76 RUHRORT RHEIN'), { code: 'EFAIL' });
    });
    expect(await build(service, undefined, DUISBURG, 'de')).toBe('');
    const text = JSON.stringify([warnSpy, infoSpy].flatMap(spy => spy.mock.calls));
    expect(text.length).toBeGreaterThan(10);
    for (const needle of ['51.43', '6.76', 'RUHRORT', 'RHEIN', 'DUISBURG']) {
      expect(text).not.toContain(needle);
    }
  });
});

describe('buildGermanGaugeSection: the wait', () => {
  it('a parked service: unsettled at 5,999 ms, "" and one info at 6,000 ms; a late rejection is silent', async () => {
    const answer = parked<PegelStation[]>();
    const service = fakeService(() => answer.promise);
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      vi.useFakeTimers({ now: NOW });
      let settled: string | undefined;
      const pending = build(service, undefined, DUISBURG, 'de').then(value => {
        settled = value;
        return value;
      });
      expect(vi.getTimerCount()).toBe(1);
      await vi.advanceTimersByTimeAsync(5_999);
      expect(settled).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      expect(await pending).toBe('');
      expect(infoSpy.mock.calls).toEqual([[`${SECTION_WARN}: wait expired`, { service: 'PEGELONLINE' }]]);

      answer.reject(new Error('PEGELONLINE request timed out'));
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
      const pending = build(fakeService(), nominatim, DUISBURG);
      await vi.advanceTimersByTimeAsync(0);
      // The parked lookup was entered.
      expect(nominatim.reverseCountry).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(6_000);
      expect(await pending).toBe('');
      expect(infoSpy.mock.calls).toEqual([[`${SECTION_WARN}: wait expired`, { service: 'PEGELONLINE' }]]);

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

  it('a parked lookup that answers de late: the work finishes silently and no timer is left', async () => {
    const lookup = parked<string | null>();
    const nominatim = fakeNominatim(() => lookup.promise);
    vi.useFakeTimers({ now: NOW });
    const pending = build(fakeService(), nominatim, DUISBURG);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(await pending).toBe('');
    lookup.resolve('de');
    await vi.advanceTimersByTimeAsync(0);
    await realHop();
    expect(sectionWarns()).toHaveLength(0);
    expect(sectionInfos()).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a section that settles at 100 ms renders and leaves no pending timer (G114)', async () => {
    const service = fakeService(
      () => new Promise(resolve => setTimeout(() => resolve(DUISBURG_STATIONS), 100))
    );
    vi.useFakeTimers({ now: NOW });
    const pending = build(service, undefined, DUISBURG, 'de');
    expect(vi.getTimerCount()).toBe(2);
    await vi.advanceTimersByTimeAsync(100);
    const section = await pending;
    expect(section.startsWith('## Measured River Gauges (Germany)\n')).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(sectionInfos()).toHaveLength(0);
  });
});
