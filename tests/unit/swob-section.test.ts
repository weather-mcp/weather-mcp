/**
 * The Canadian station section (`src/handlers/swobSection.ts`): the routing order (box -> supplied
 * country -> readings -> country `ca`), the failure posture (never rejects, one warn for a failure
 * nobody logged, one info on expiry) and the bounded wait. A plain fake stands in for
 * `EcccSwobService` and for `NominatimService`; no axios.
 *
 * The captures in `tests/fixtures/eccc-swob/` carry their capture moment, so the clock is pinned
 * to it (G67): 2026-12-13T22:46:00Z. Ordinary rows fake `Date` only; deadline rows fake every
 * timer, after the fakes are built (G133).
 */

import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { readFileSync } from 'node:fs';
import { setImmediate as realHop } from 'node:timers/promises';
import { buildSwobSection, type SwobReadingsSource } from '../../src/handlers/swobSection.js';
import type { UnitPreferences } from '../../src/config/units.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import { formatSwobSection, parseSwobRows, selectSwobReading, type SwobRow } from '../../src/utils/swobReadings.js';
import { presentZone } from '../../src/utils/zoneRules.js';
import { markLogged } from '../../src/utils/loggedFailure.js';
import { logger } from '../../src/utils/logger.js';

const NOW = Date.parse('2026-12-13T22:46:00.000Z');

function rowsOf(name: string): SwobRow[] {
  const body = JSON.parse(
    readFileSync(new URL(`../fixtures/eccc-swob/${name}.json`, import.meta.url), 'utf8')
  ) as unknown;
  return parseSwobRows(body);
}

const METRIC: UnitPreferences = {
  temperature: 'C',
  windSpeed: 'kmh',
  precipitation: 'mm',
  pressure: 'hPa',
  distance: 'km',
  timeFormat: '12h',
};

type Point = { latitude: number; longitude: number };
const BANFF: Point = { latitude: 51.18, longitude: -115.57 };
const BLAINE: Point = { latitude: 48.99, longitude: -122.75 };
const DETROIT: Point = { latitude: 42.33, longitude: -83.05 };
const DENVER: Point = { latitude: 39.74, longitude: -104.99 };
const ISLE_AUX_GRUES: Point = { latitude: 47.07, longitude: -70.53 };

type ReadMock = MockInstance<(latitude: number, longitude: number) => Promise<SwobRow[]>>;
interface FakeNominatim {
  reverseCountry: MockInstance<(latitude: number, longitude: number) => Promise<string | null>>;
}

function fakeService(read: () => Promise<SwobRow[]>): { getReadingsNear: ReadMock } {
  return { getReadingsNear: vi.fn<(latitude: number, longitude: number) => Promise<SwobRow[]>>(read) };
}
function fakeNominatim(answer: () => Promise<string | null>): FakeNominatim {
  return { reverseCountry: vi.fn<(latitude: number, longitude: number) => Promise<string | null>>(answer) };
}

function build(
  service: { getReadingsNear: ReadMock },
  nominatim: FakeNominatim | undefined,
  point: Point,
  countryCode?: string
): Promise<string> {
  return buildSwobSection(
    service as unknown as SwobReadingsSource,
    nominatim as unknown as NominatimService | undefined,
    point.latitude,
    point.longitude,
    countryCode,
    METRIC
  );
}

function expected(fixture: string, point: Point): string {
  const reading = selectSwobReading(rowsOf(fixture), point.latitude, point.longitude, NOW);
  if (reading === null) throw new Error('fixture has no reading at the point');
  return formatSwobSection(reading, METRIC, presentZone('America/Edmonton', NOW, process.versions.tz));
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

const SECTION_WARN = 'Canadian station section omitted';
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

describe('buildSwobSection: routing', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  });

  it('renders Banff after one lookup answering ca', async () => {
    const service = fakeService(async () => rowsOf('banff'));
    const nominatim = fakeNominatim(async () => 'ca');
    const section = await build(service, nominatim, BANFF);
    expect(section).toBe(expected('banff', BANFF));
    expect(section.startsWith('## Measured nearby (Environment Canada)\n\n- **Station:** BANFF CS')).toBe(true);
    expect(section.endsWith('\n')).toBe(false);
    expect(nominatim.reverseCountry).toHaveBeenCalledTimes(1);
    expect(service.getReadingsNear).toHaveBeenCalledTimes(1);
    expect(sectionWarns()).toHaveLength(0);
    expect(sectionInfos()).toHaveLength(0);
  });

  it.each(['CA', 'ca'])('a supplied %s makes no lookup', async (code) => {
    const nominatim = fakeNominatim(async () => 'us');
    const section = await build(fakeService(async () => rowsOf('banff')), nominatim, BANFF, code);
    expect(section).toBe(expected('banff', BANFF));
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
  });

  it('an empty supplied code goes on and makes one lookup', async () => {
    const nominatim = fakeNominatim(async () => 'ca');
    const section = await build(fakeService(async () => rowsOf('banff')), nominatim, BANFF, '');
    expect(section).not.toBe('');
    expect(nominatim.reverseCountry).toHaveBeenCalledTimes(1);
  });

  it('a null code from a careless caller is no code, and does not reject', async () => {
    const nominatim = fakeNominatim(async () => 'ca');
    const code = null as unknown as undefined;
    const section = await build(fakeService(async () => rowsOf('banff')), nominatim, BANFF, code);
    expect(section).toBe(expected('banff', BANFF));
    expect(nominatim.reverseCountry).toHaveBeenCalledTimes(1);
  });

  it('Blaine answering us: one request and one lookup, "" although a station is 4 km away', async () => {
    const service = fakeService(async () => rowsOf('blaine'));
    const nominatim = fakeNominatim(async () => 'us');
    expect(selectSwobReading(rowsOf('blaine'), BLAINE.latitude, BLAINE.longitude, NOW)).not.toBeNull();
    expect(await build(service, nominatim, BLAINE)).toBe('');
    expect(service.getReadingsNear).toHaveBeenCalledTimes(1);
    expect(nominatim.reverseCountry).toHaveBeenCalledTimes(1);
  });

  it.each(['US', 'us'])('a supplied %s at Blaine makes zero requests and zero lookups', async (code) => {
    vi.useFakeTimers({ now: NOW });
    const service = fakeService(async () => rowsOf('blaine'));
    const nominatim = fakeNominatim(async () => 'ca');
    const pending = build(service, nominatim, BLAINE, code);
    expect(vi.getTimerCount()).toBe(0);
    expect(await pending).toBe('');
    expect(service.getReadingsNear).not.toHaveBeenCalled();
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
    expect(infoSpy).not.toHaveBeenCalled();
  });

  it('at Banff a null lookup, a rejected lookup and no Nominatim service each give ""', async () => {
    expect(await build(fakeService(async () => rowsOf('banff')), fakeNominatim(async () => null), BANFF)).toBe('');
    expect(warnSpy).not.toHaveBeenCalled();

    const rejecting = fakeNominatim(async () => {
      throw new Error('Nominatim returned status 503');
    });
    expect(await build(fakeService(async () => rowsOf('banff')), rejecting, BANFF)).toBe('');
    expect(resolverWarns()).toHaveLength(1);
    expect(sectionWarns()).toHaveLength(0);

    expect(await build(fakeService(async () => rowsOf('banff')), undefined, BANFF)).toBe('');
  });

  it('a supplied ca at Denver (outside the box) makes zero calls, no timer and no log', async () => {
    vi.useFakeTimers({ now: NOW });
    const service = fakeService(async () => rowsOf('banff'));
    const nominatim = fakeNominatim(async () => 'ca');
    const pending = build(service, nominatim, DENVER, 'ca');
    expect(vi.getTimerCount()).toBe(0);
    expect(await pending).toBe('');
    expect(service.getReadingsNear).not.toHaveBeenCalled();
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
    expect(infoSpy).not.toHaveBeenCalled();
  });

  it('Detroit (the empty list) gives "" with no lookup and no log', async () => {
    const nominatim = fakeNominatim(async () => 'ca');
    expect(await build(fakeService(async () => rowsOf('detroit')), nominatim, DETROIT)).toBe('');
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
    expect(infoSpy).not.toHaveBeenCalled();
  });

  it('every row stale gives "" with no lookup and no log', async () => {
    vi.setSystemTime(NOW + 3 * 3_600_000);
    const nominatim = fakeNominatim(async () => 'ca');
    expect(await build(fakeService(async () => rowsOf('banff')), nominatim, BANFF)).toBe('');
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('rows read before they aged out but answered after: the clock is read after the answer', async () => {
    const service = fakeService(async () => {
      vi.setSystemTime(NOW + 3 * 3_600_000);
      return rowsOf('banff');
    });
    const nominatim = fakeNominatim(async () => 'ca');
    expect(await build(service, nominatim, BANFF)).toBe('');
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
  });

  it('no station with a temperature gives "" with no lookup and no log', async () => {
    const noTemperature = rowsOf('isle-aux-grues').map((row) => {
      const copy = { ...row };
      delete copy.temperatureC;
      return copy;
    });
    const nominatim = fakeNominatim(async () => 'ca');
    expect(await build(fakeService(async () => noTemperature), nominatim, ISLE_AUX_GRUES)).toBe('');
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });
});

describe('buildSwobSection: failure posture', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  });

  it('a failure the service logged gives "" and zero section warns', async () => {
    const marked = new Error('ECCC station readings request timed out');
    markLogged(marked);
    const service = fakeService(async () => {
      throw marked;
    });
    expect(await build(service, undefined, BANFF, 'ca')).toBe('');
    expect(sectionWarns()).toHaveLength(0);
  });

  it('an unmarked failure gives "" and one warn with class and code only', async () => {
    const service = fakeService(async () => {
      throw Object.assign(new Error('boom near 51.18,-115.57 BANFF CS'), { code: 'EFAIL' });
    });
    expect(await build(service, undefined, BANFF, 'ca')).toBe('');
    expect(sectionWarns()).toEqual([
      [SECTION_WARN, { service: 'EcccSwob', reason: 'section', errorClass: 'Error', code: 'EFAIL' }],
    ]);
  });

  it('a synchronous throw from the service does not reject', async () => {
    const service = fakeService(async () => rowsOf('banff'));
    service.getReadingsNear.mockImplementation(() => {
      throw new Error('sync');
    });
    await expect(build(service, undefined, BANFF, 'ca')).resolves.toBe('');
    expect(sectionWarns()).toHaveLength(1);
  });

  it('no logged argument carries a coordinate, a station or a URL', async () => {
    const service = fakeService(async () => {
      throw Object.assign(new Error('failed near 51.18,-115.57 BANFF CS https://api.weather.gc.ca'), {
        code: 'EFAIL',
      });
    });
    expect(await build(service, undefined, BANFF, 'ca')).toBe('');
    const text = JSON.stringify([warnSpy, infoSpy].flatMap((spy) => spy.mock.calls));
    expect(text.length).toBeGreaterThan(10);
    for (const needle of ['51.18', '115.57', 'BANFF', 'weather.gc.ca', 'https']) {
      expect(text).not.toContain(needle);
    }
  });
});

describe('buildSwobSection: the wait', () => {
  it('a parked request: unsettled at 5,999 ms, "" and one info at 6,000 ms; a late rejection is silent', async () => {
    const answer = parked<SwobRow[]>();
    const service = fakeService(() => answer.promise);
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      vi.useFakeTimers({ now: NOW });
      let settled: string | undefined;
      const pending = build(service, undefined, BANFF, 'ca').then((value) => {
        settled = value;
        return value;
      });
      expect(vi.getTimerCount()).toBe(1);
      await vi.advanceTimersByTimeAsync(5_999);
      expect(settled).toBeUndefined();
      // The parked call was entered.
      expect(service.getReadingsNear).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(await pending).toBe('');
      expect(infoSpy.mock.calls).toEqual([[`${SECTION_WARN}: wait expired`, { service: 'EcccSwob' }]]);

      answer.reject(new Error('ECCC station readings request timed out'));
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
    const service = fakeService(async () => rowsOf('banff'));
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      vi.useFakeTimers({ now: NOW });
      let settled: string | undefined;
      const pending = build(service, nominatim, BANFF).then((value) => {
        settled = value;
        return value;
      });
      await vi.advanceTimersByTimeAsync(5_999);
      expect(settled).toBeUndefined();
      // The parked lookup was entered.
      expect(nominatim.reverseCountry).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(await pending).toBe('');
      expect(infoSpy.mock.calls).toEqual([[`${SECTION_WARN}: wait expired`, { service: 'EcccSwob' }]]);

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
    const service = fakeService(
      () => new Promise<SwobRow[]>((resolve) => setTimeout(() => resolve(rowsOf('banff')), 100))
    );
    vi.useFakeTimers({ now: NOW });
    const pending = build(service, undefined, BANFF, 'ca');
    expect(vi.getTimerCount()).toBe(2);
    await vi.advanceTimersByTimeAsync(100);
    expect(await pending).toBe(expected('banff', BANFF));
    expect(vi.getTimerCount()).toBe(0);
    expect(sectionInfos()).toHaveLength(0);
  });
});
