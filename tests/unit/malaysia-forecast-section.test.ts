/**
 * The Malaysian district forecast section (`src/handlers/malaysiaForecastSection.ts`): the routing
 * order (box -> district -> supplied country -> forecast -> days -> country `my`), the failure
 * posture (never rejects, one warn for a failure nobody logged, one info on expiry), the lazy
 * geometry load and the bounded wait. A plain fake stands in for `MetMalaysiaService` and
 * `NominatimService`; no axios.
 *
 * The fixture is the captured feed. The clock is pinned to 2026-12-14T02:00:00Z (G67), which is
 * 10:00 on Dec 14 in Malaysia. Ordinary rows fake `Date` only; deadline rows fake every timer,
 * after the fakes are built (G133).
 */

import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { readFileSync } from 'node:fs';
import { setImmediate as realHop } from 'node:timers/promises';
import type { UnitPreferences } from '../../src/config/units.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { MalaysiaForecastDeps } from '../../src/handlers/malaysiaForecastSection.js';
import {
  MALAYSIA_SECTION_WAIT_MS,
  formatMalaysiaSection,
  parseMalaysiaForecast,
  selectMalaysiaDays,
  type MalaysiaForecastRow
} from '../../src/utils/malaysiaForecast.js';
import type { logger as LoggerType } from '../../src/utils/logger.js';
import { MALAYSIA_DISTRICTS } from '../../src/data/malaysiaDistricts.js';

const NOW = Date.parse('2026-12-14T02:00:00.000Z');

const ROWS: MalaysiaForecastRow[] = parseMalaysiaForecast(
  JSON.parse(readFileSync(new URL('../fixtures/met-malaysia/forecast.json', import.meta.url), 'utf8')) as unknown
);

const METRIC: UnitPreferences = {
  temperature: 'C',
  windSpeed: 'kmh',
  precipitation: 'mm',
  pressure: 'hPa',
  distance: 'km',
  timeFormat: '12h'
};

type Point = { latitude: number; longitude: number };
const KUCHING: Point = { latitude: 1.553, longitude: 110.359 };
const BARIO: Point = { latitude: 3.735, longitude: 115.479 };
const PADANG_BESAR_THAI: Point = { latitude: 6.665, longitude: 100.32 };
const SINGAPORE: Point = { latitude: 1.3521, longitude: 103.8198 };
const HAT_YAI: Point = { latitude: 7.0086, longitude: 100.4747 };
const BRUNEI: Point = { latitude: 4.9, longitude: 114.94 };
const SIPADAN: Point = { latitude: 4.115, longitude: 118.629 };
const KECIL_LOJING: Point = { latitude: 4.65, longitude: 101.5 };
const DENVER: Point = { latitude: 39.74, longitude: -104.99 };
const LONDON: Point = { latitude: 51.5, longitude: -0.12 };

type ReadMock = MockInstance<() => Promise<MalaysiaForecastRow[]>>;
interface FakeNominatim {
  reverseCountry: MockInstance<(latitude: number, longitude: number) => Promise<string | null>>;
}

function fakeService(read: () => Promise<MalaysiaForecastRow[]>): { getDistrictForecasts: ReadMock } {
  return { getDistrictForecasts: vi.fn<() => Promise<MalaysiaForecastRow[]>>(read) };
}
function fakeNominatim(answer: () => Promise<string | null>): FakeNominatim {
  return { reverseCountry: vi.fn<(latitude: number, longitude: number) => Promise<string | null>>(answer) };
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

type SectionModule = typeof import('../../src/handlers/malaysiaForecastSection.js');
type GeometryMode = 'real' | 'throw' | 'empty';

/** A fresh module registry, so each test gets its own geometry memo and counters. */
async function freshSection(initial: GeometryMode = 'real'): Promise<{
  module: SectionModule;
  setMode: (mode: GeometryMode) => void;
  geometryFactoryCalls: () => number;
  decodeCalls: () => number;
  markLogged: (error: object) => void;
}> {
  vi.resetModules();
  let mode = initial;
  let factoryCalls = 0;
  let decodes = 0;
  vi.doMock('../../src/data/malaysiaDistricts.js', async () => {
    factoryCalls += 1;
    if (mode === 'throw') throw new Error('boom at /secret/path/malaysiaDistricts.js');
    const actual = await vi.importActual<typeof import('../../src/data/malaysiaDistricts.js')>(
      '../../src/data/malaysiaDistricts.js'
    );
    return mode === 'empty' ? { ...actual, MALAYSIA_DISTRICTS: [] } : actual;
  });
  vi.doMock('../../src/utils/malaysiaForecast.js', async () => {
    const actual = await vi.importActual<typeof import('../../src/utils/malaysiaForecast.js')>(
      '../../src/utils/malaysiaForecast.js'
    );
    return {
      ...actual,
      decodeMalaysiaDistricts: (...args: Parameters<typeof actual.decodeMalaysiaDistricts>) => {
        decodes += 1;
        return actual.decodeMalaysiaDistricts(...args);
      }
    };
  });
  const module = await import('../../src/handlers/malaysiaForecastSection.js');
  // The fresh registry has its own logger and its own logged-failure set; spy on those.
  const { logger } = await import('../../src/utils/logger.js');
  const logged = await import('../../src/utils/loggedFailure.js');
  warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  infoSpy = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
  vi.spyOn(logger, 'error').mockImplementation(() => undefined);
  return {
    module,
    markLogged: logged.markLogged,
    setMode: (next) => {
      mode = next;
    },
    geometryFactoryCalls: () => factoryCalls,
    decodeCalls: () => decodes
  };
}

function build(
  module: SectionModule,
  service: { getDistrictForecasts: ReadMock },
  nominatim: FakeNominatim,
  point: Point,
  countryCode?: string,
  days = 7,
  prefs: UnitPreferences = METRIC
): Promise<string> {
  const deps = {
    service,
    nominatimService: nominatim as unknown as NominatimService
  } as unknown as MalaysiaForecastDeps;
  return module.buildMalaysiaForecastSection(deps, point.latitude, point.longitude, countryCode, days, prefs);
}

/** Load the geometry on real timers: a dynamic import is real I/O that fake timers cannot advance. */
async function warm(module: SectionModule): Promise<void> {
  await build(module, fakeService(async () => []), fakeNominatim(async () => 'my'), KUCHING);
}

function expected(districtId: string, name: string, separate: string[], days = 7): string {
  const shown = selectMalaysiaDays(ROWS, districtId, days, NOW);
  if (shown.length === 0) throw new Error('fixture has no days for the district');
  return formatMalaysiaSection(name, separate, shown, METRIC);
}

let warnSpy: MockInstance<typeof LoggerType.warn>;
let infoSpy: MockInstance<typeof LoggerType.info>;

const SECTION_WARN = 'Malaysian forecast section omitted';
const sectionWarns = (): unknown[][] => warnSpy.mock.calls.filter((call) => call[0] === SECTION_WARN);
const sectionInfos = (): unknown[][] =>
  infoSpy.mock.calls.filter((call) => typeof call[0] === 'string' && call[0].startsWith(SECTION_WARN));
const resolverWarns = (): unknown[][] =>
  warnSpy.mock.calls.filter((call) => call[0] === 'Reverse country lookup failed; falling back to coordinate routing');

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.doUnmock('../../src/data/malaysiaDistricts.js');
  vi.doUnmock('../../src/utils/malaysiaForecast.js');
});

describe('buildMalaysiaForecastSection: routing', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  });

  it('renders Kuching with its separate district note after one lookup answering my', async () => {
    const { module } = await freshSection();
    const service = fakeService(async () => ROWS);
    const nominatim = fakeNominatim(async () => 'my');
    const section = await build(module, service, nominatim, KUCHING);
    expect(section).toBe(expected('Ds504', 'Kuching', ['Siburan']));
    expect(section.startsWith('## MET Malaysia district forecast\n\n**District:** Kuching')).toBe(true);
    expect(section).toContain('MET Malaysia also forecasts Siburan separately.');
    expect(section.endsWith('\n')).toBe(false);
    expect(nominatim.reverseCountry).toHaveBeenCalledTimes(1);
    expect(service.getDistrictForecasts).toHaveBeenCalledTimes(1);
    expect(sectionWarns()).toHaveLength(0);
    expect(sectionInfos()).toHaveLength(0);
  });

  it.each(['MY', 'my'])('a supplied %s makes no lookup; no code makes exactly one', async (code) => {
    const { module } = await freshSection();
    const supplied = fakeNominatim(async () => 'my');
    const section = await build(module, fakeService(async () => ROWS), supplied, KUCHING, code);
    expect(section).toBe(expected('Ds504', 'Kuching', ['Siburan']));
    expect(supplied.reverseCountry).not.toHaveBeenCalled();

    const none = fakeNominatim(async () => 'my');
    await build(module, fakeService(async () => ROWS), none, KUCHING);
    expect(none.reverseCountry).toHaveBeenCalledTimes(1);
  });

  it('an empty supplied code is no code', async () => {
    const { module } = await freshSection();
    const nominatim = fakeNominatim(async () => 'my');
    const section = await build(module, fakeService(async () => ROWS), nominatim, KUCHING, '');
    expect(section).not.toBe('');
    expect(nominatim.reverseCountry).toHaveBeenCalledTimes(1);
  });

  it('a null code from a careless caller is no code, and does not reject', async () => {
    const { module } = await freshSection();
    const nominatim = fakeNominatim(async () => 'my');
    const code = null as unknown as undefined;
    const section = await build(module, fakeService(async () => ROWS), nominatim, KUCHING, code);
    expect(section).toBe(expected('Ds504', 'Kuching', ['Siburan']));
    expect(nominatim.reverseCountry).toHaveBeenCalledTimes(1);
  });

  it('a day with only an impossible temperature pair is no day: no lookup and no section', async () => {
    const { module } = await freshSection();
    const location = { location_id: 'Ds504', location_name: 'Kuching' };
    const other = { location: { location_id: 'Ds001', location_name: 'Langkawi' }, date: '2026-12-14', morning_forecast: 'Hujan' };
    const rows = parseMalaysiaForecast([other, { location, date: '2026-12-14', min_temp: 33, max_temp: 22 }]);
    const nominatim = fakeNominatim(async () => 'my');
    expect(await build(module, fakeService(async () => rows), nominatim, KUCHING)).toBe('');
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
  });

  it('Bario renders Miri with the Bario line', async () => {
    const { module } = await freshSection();
    const section = await build(module, fakeService(async () => ROWS), fakeNominatim(async () => 'my'), BARIO);
    expect(section).toBe(expected('Ds537', 'Miri', ['Bario']));
    expect(section).toContain('**District:** Miri');
    expect(section).toContain('MET Malaysia also forecasts Bario separately.');
  });

  it('Padang Besar on the Thai side: a lookup answering th gives "" after one request and one lookup', async () => {
    const { module } = await freshSection();
    const service = fakeService(async () => ROWS);
    const nominatim = fakeNominatim(async () => 'th');
    expect(await build(module, service, nominatim, PADANG_BESAR_THAI)).toBe('');
    expect(service.getDistrictForecasts).toHaveBeenCalledTimes(1);
    expect(nominatim.reverseCountry).toHaveBeenCalledTimes(1);
    expect(sectionWarns()).toHaveLength(0);
  });

  it.each(['TH', 'th'])('a supplied %s at Padang Besar makes zero requests and zero lookups', async (code) => {
    const { module } = await freshSection();
    const service = fakeService(async () => ROWS);
    const nominatim = fakeNominatim(async () => 'my');
    expect(await build(module, service, nominatim, PADANG_BESAR_THAI, code)).toBe('');
    expect(service.getDistrictForecasts).not.toHaveBeenCalled();
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
    expect(infoSpy).not.toHaveBeenCalled();
  });

  it.each([
    ['Singapore', SINGAPORE],
    ['Hat Yai', HAT_YAI],
    ['Brunei', BRUNEI],
    ['Sipadan', SIPADAN],
    ['Kecil Lojing', KECIL_LOJING]
  ] as const)('%s has no district: zero requests, zero lookups, zero logs, no timer', async (_name, point) => {
    const { module } = await freshSection();
    vi.useFakeTimers({ now: NOW });
    const service = fakeService(async () => ROWS);
    const nominatim = fakeNominatim(async () => 'my');
    const pending = build(module, service, nominatim, point, 'my');
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(await pending).toBe('');
    expect(service.getDistrictForecasts).not.toHaveBeenCalled();
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
    expect(infoSpy).not.toHaveBeenCalled();
  });

  it.each([
    ['Denver', DENVER],
    ['London', LONDON]
  ] as const)('%s is outside the box: the data module is not imported, no timer, no log', async (_name, point) => {
    const { module, geometryFactoryCalls } = await freshSection();
    vi.useFakeTimers({ now: NOW });
    const service = fakeService(async () => ROWS);
    const nominatim = fakeNominatim(async () => 'my');
    const pending = build(module, service, nominatim, point, 'my');
    expect(vi.getTimerCount()).toBe(0);
    expect(await pending).toBe('');
    expect(geometryFactoryCalls()).toBe(0);
    expect(service.getDistrictForecasts).not.toHaveBeenCalled();
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
    expect(infoSpy).not.toHaveBeenCalled();
  });

  it('at Kuching a null lookup and a rejected lookup each give ""', async () => {
    const { module } = await freshSection();
    expect(await build(module, fakeService(async () => ROWS), fakeNominatim(async () => null), KUCHING)).toBe('');
    expect(warnSpy).not.toHaveBeenCalled();

    const rejecting = fakeNominatim(async () => {
      throw new Error('Nominatim returned status 503');
    });
    expect(await build(module, fakeService(async () => ROWS), rejecting, KUCHING)).toBe('');
    expect(resolverWarns()).toHaveLength(1);
    expect(sectionWarns()).toHaveLength(0);
  });

  it('all rows past, and a district with no row in the feed, give "" with no lookup and no log', async () => {
    const { module } = await freshSection();
    const nominatim = fakeNominatim(async () => 'my');
    // 00:00 on Dec 21 in Malaysia, one day after the last captured row.
    vi.setSystemTime(Date.parse('2026-12-20T16:00:00.000Z'));
    expect(ROWS.filter((row) => row.districtId === 'Ds504')).toHaveLength(7);
    expect(await build(module, fakeService(async () => ROWS), nominatim, KUCHING)).toBe('');
    vi.setSystemTime(NOW);
    const absent = ROWS.filter((row) => row.districtId !== 'Ds504');
    expect(await build(module, fakeService(async () => absent), nominatim, KUCHING)).toBe('');
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
    expect(infoSpy).not.toHaveBeenCalled();
  });
});

describe('buildMalaysiaForecastSection: failures', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  });

  it('a marked failure writes no section warn; an unmarked one writes exactly one', async () => {
    const { module, markLogged } = await freshSection();
    const marked = new Error('MET Malaysia server error (status 503)');
    markLogged(marked);
    expect(
      await build(module, fakeService(async () => Promise.reject(marked)), fakeNominatim(async () => 'my'), KUCHING)
    ).toBe('');
    expect(sectionWarns()).toHaveLength(0);

    const unmarked = new Error('MET Malaysia request timed out');
    expect(
      await build(module, fakeService(async () => Promise.reject(unmarked)), fakeNominatim(async () => 'my'), KUCHING)
    ).toBe('');
    expect(sectionWarns()).toEqual([
      [SECTION_WARN, { service: 'MetMalaysia', reason: 'section', errorClass: 'Error' }]
    ]);
  });

  it('a synchronous throw does not reject', async () => {
    const { module } = await freshSection();
    const service = {
      getDistrictForecasts: vi.fn<() => Promise<MalaysiaForecastRow[]>>(() => {
        throw new Error('sync');
      })
    };
    await expect(build(module, service, fakeNominatim(async () => 'my'), KUCHING)).resolves.toBe('');
    expect(sectionWarns()).toHaveLength(1);
  });

  it('a geometry load that rejects gives one warn and "", and the next call tries again', async () => {
    const { module, setMode, geometryFactoryCalls } = await freshSection('throw');
    const service = fakeService(async () => ROWS);
    const nominatim = fakeNominatim(async () => 'my');
    expect(await build(module, service, nominatim, KUCHING)).toBe('');
    expect(sectionWarns()).toHaveLength(1);
    expect(JSON.stringify(warnSpy.mock.calls)).not.toContain('/secret/path');
    expect(service.getDistrictForecasts).not.toHaveBeenCalled();
    expect(geometryFactoryCalls()).toBe(1);

    setMode('real');
    expect(await build(module, service, nominatim, KUCHING)).toBe(expected('Ds504', 'Kuching', ['Siburan']));
    expect(geometryFactoryCalls()).toBe(2);
    expect(sectionWarns()).toHaveLength(1);
  });

  it('a geometry load that answers an empty list gives one warn and "" on each call: it is not memoised', async () => {
    const { module } = await freshSection('empty');
    const service = fakeService(async () => ROWS);
    const nominatim = fakeNominatim(async () => 'my');
    expect(await build(module, service, nominatim, KUCHING)).toBe('');
    expect(sectionWarns()).toHaveLength(1);
    // The second call tries again: it warns again rather than reading a remembered empty answer.
    expect(await build(module, service, nominatim, KUCHING)).toBe('');
    expect(sectionWarns()).toHaveLength(2);
    expect(service.getDistrictForecasts).not.toHaveBeenCalled();
  });

  it('two concurrent first calls load and decode the geometry once (G17)', async () => {
    const { module, geometryFactoryCalls, decodeCalls } = await freshSection();
    const service = fakeService(async () => ROWS);
    const nominatim = fakeNominatim(async () => 'my');
    const [first, second] = await Promise.all([
      build(module, service, nominatim, KUCHING),
      build(module, service, nominatim, KUCHING)
    ]);
    expect(first).not.toBe('');
    expect(second).toBe(first);
    expect(geometryFactoryCalls()).toBe(1);
    expect(decodeCalls()).toBe(1);
    // A later call reuses it too.
    await build(module, service, nominatim, KUCHING);
    expect(decodeCalls()).toBe(1);
  });

  it('no logger argument holds a coordinate or a district name', async () => {
    const { module } = await freshSection();
    await build(
      module,
      fakeService(async () => Promise.reject(new Error('MET Malaysia request timed out'))),
      fakeNominatim(async () => 'my'),
      KUCHING
    );
    const logged = JSON.stringify([...warnSpy.mock.calls, ...infoSpy.mock.calls]);
    expect(logged).not.toMatch(/Kuching|Siburan|110\.3|1\.55/);
  });
});

describe('buildMalaysiaForecastSection: the wait', () => {
  it('a parked request: unsettled at 6,999 ms, "" and one info at 7,000 ms; a late rejection is silent', async () => {
    expect(MALAYSIA_SECTION_WAIT_MS).toBe(7_000);
    const { module } = await freshSection();
    await warm(module);
    const answer = parked<MalaysiaForecastRow[]>();
    const service = fakeService(() => answer.promise);
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      vi.useFakeTimers({ now: NOW });
      let settled: string | undefined;
      const pending = build(module, service, fakeNominatim(async () => 'my'), KUCHING).then((value) => {
        settled = value;
        return value;
      });
      await vi.advanceTimersByTimeAsync(6_999);
      expect(settled).toBeUndefined();
      // The parked call was entered.
      expect(service.getDistrictForecasts).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(await pending).toBe('');
      expect(infoSpy.mock.calls).toEqual([[`${SECTION_WARN}: wait expired`, { service: 'MetMalaysia' }]]);

      answer.reject(new Error('MET Malaysia request timed out'));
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

  it('a parked lookup: "" and one info at 7,000 ms; a late rejection leaves the resolver warning and nothing else', async () => {
    const { module } = await freshSection();
    await warm(module);
    const lookup = parked<string | null>();
    const nominatim = fakeNominatim(() => lookup.promise);
    const service = fakeService(async () => ROWS);
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      vi.useFakeTimers({ now: NOW });
      let settled: string | undefined;
      const pending = build(module, service, nominatim, KUCHING).then((value) => {
        settled = value;
        return value;
      });
      await vi.advanceTimersByTimeAsync(6_999);
      expect(settled).toBeUndefined();
      // The parked lookup was entered.
      expect(nominatim.reverseCountry).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(await pending).toBe('');
      expect(infoSpy.mock.calls).toEqual([[`${SECTION_WARN}: wait expired`, { service: 'MetMalaysia' }]]);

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

  it('a section that settles at 100 ms renders and leaves no pending timer (G114)', async () => {
    const { module } = await freshSection();
    await warm(module);
    const service = fakeService(() => new Promise<MalaysiaForecastRow[]>((resolve) => setTimeout(() => resolve(ROWS), 100)));
    vi.useFakeTimers({ now: NOW });
    const pending = build(module, service, fakeNominatim(async () => 'my'), KUCHING, 'my');
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(2);
    await vi.advanceTimersByTimeAsync(100);
    expect(await pending).toBe(expected('Ds504', 'Kuching', ['Siburan']));
    expect(vi.getTimerCount()).toBe(0);
    expect(sectionInfos()).toHaveLength(0);
  });
});

describe('the committed geometry', () => {
  it('is non-empty, so the section tests above are not vacuous (G65)', () => {
    expect(MALAYSIA_DISTRICTS.length).toBe(160);
  });
});
