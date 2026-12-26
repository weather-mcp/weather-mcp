/**
 * The AQHI section (`src/handlers/aqhiSection.ts`): the routing order (box →
 * nearest community within 25 km → country `ca`), the two parts and their
 * failure posture (never rejects, one warn for a failure nobody logged, one
 * info otherwise), and the bounded wait (S10). A plain fake stands in for
 * `EcccAqhiService` and for `NominatimService`; no axios.
 *
 * Bodies are the captured T2 fixtures; the Barrie (FAFFD) bodies are relabelled
 * to the community the case routes to, because the classifier checks the
 * `location_id` against the one requested. The clock is pinned 42 minutes after
 * the observation stamp (2026-12-07T03:00Z), so both parts are fresh.
 */

import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setImmediate as realHop } from 'node:timers/promises';
import { buildAqhiSection } from '../../src/handlers/aqhiSection.js';
import type { EcccAqhiService, AqhiStationList } from '../../src/services/ecccAqhi.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import { AQHI_SECTION_WAIT_MS, parseAqhiStations } from '../../src/utils/ecccAqhi.js';
import { markLogged } from '../../src/utils/loggedFailure.js';
import { logger } from '../../src/utils/logger.js';

const FIXTURES = join(__dirname, '..', 'fixtures');
const raw = (name: string): string => readFileSync(join(FIXTURES, name), 'utf8');

const STATIONS: AqhiStationList = parseAqhiStations(JSON.parse(raw('eccc-aqhi-stations.json')));
const OBS_BARRIE = raw('eccc-aqhi-observation-FAFFD.json');
const FCST_BARRIE = raw('eccc-aqhi-forecast-FAFFD.json');
const OBS_MONTREAL_EMPTY: unknown = JSON.parse(raw('eccc-aqhi-observation-EHHUN.json'));

/** A Barrie body relabelled to another community id. */
const relabel = (body: string, id: string): unknown => JSON.parse(body.replaceAll('FAFFD', id));

/** 42 minutes after the observation stamp; the forecast was issued 5 h 42 min earlier. */
const NOW = Date.parse('2026-12-07T03:42:07Z');

// Toronto Downtown (FCWYG) from the stations fixture.
const TORONTO = { latitude: 43.6758333, longitude: -79.3969444 };
const MONTREAL = { latitude: 45.5166666666667, longitude: -73.65 };
const DETROIT = { latitude: 42.3314, longitude: -83.0458 };
const BANFF = { latitude: 51.1784, longitude: -115.5708 };
const SEATTLE = { latitude: 47.6062, longitude: -122.3321 };
const CHICAGO = { latitude: 41.8781, longitude: -87.6298 };
const PARIS = { latitude: 48.8566, longitude: 2.3522 };
const DENVER = { latitude: 39.7392, longitude: -104.9903 };
const MEXICO_CITY = { latitude: 19.4326, longitude: -99.1332 };

type Point = { latitude: number; longitude: number };

interface FakeService {
  getStations: MockInstance<() => Promise<AqhiStationList>>;
  getLatestObservation: MockInstance<(id: string) => Promise<unknown>>;
  getLatestPeriodForecast: MockInstance<(id: string) => Promise<unknown>>;
}

interface FakeNominatim {
  reverseCountry: MockInstance<(latitude: number, longitude: number) => Promise<string | null>>;
}

function fakeService(
  parts: {
    stations?: () => Promise<AqhiStationList>;
    observation?: (id: string) => Promise<unknown>;
    forecast?: (id: string) => Promise<unknown>;
  } = {}
): FakeService {
  return {
    getStations: vi.fn<() => Promise<AqhiStationList>>(parts.stations ?? (async () => STATIONS)),
    getLatestObservation: vi.fn<(id: string) => Promise<unknown>>(
      parts.observation ?? (async id => relabel(OBS_BARRIE, id))
    ),
    getLatestPeriodForecast: vi.fn<(id: string) => Promise<unknown>>(
      parts.forecast ?? (async id => relabel(FCST_BARRIE, id))
    ),
  };
}

function fakeNominatim(answer: () => Promise<string | null>): FakeNominatim {
  return {
    reverseCountry: vi.fn<(latitude: number, longitude: number) => Promise<string | null>>(answer),
  };
}

function build(
  service: FakeService,
  nominatim: FakeNominatim | undefined,
  point: Point,
  countryCode?: string
): Promise<string> {
  return buildAqhiSection(
    service as unknown as EcccAqhiService,
    nominatim as unknown as NominatimService | undefined,
    point.latitude,
    point.longitude,
    countryCode
  );
}

function partCalls(service: FakeService): number {
  return service.getLatestObservation.mock.calls.length + service.getLatestPeriodForecast.mock.calls.length;
}

/** A promise the test settles by hand. */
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

const sectionWarns = (): unknown[][] => warnSpy.mock.calls.filter(call => call[0] === 'AQHI section omitted');
const sectionInfos = (): unknown[][] =>
  infoSpy.mock.calls.filter(call => typeof call[0] === 'string' && call[0].startsWith('AQHI section omitted'));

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

describe('buildAqhiSection — routing', () => {
  beforeEach(() => {
    vi.spyOn(Date, 'now').mockReturnValue(NOW);
  });

  it.each([
    ['Paris', PARIS],
    ['Denver', DENVER],
    ['Mexico City', MEXICO_CITY],
  ])('%s (outside the box): zero service calls, zero lookups', async (_name, point) => {
    const service = fakeService();
    const nominatim = fakeNominatim(async () => 'ca');
    expect(await build(service, nominatim, point)).toBe('');
    expect(service.getStations).not.toHaveBeenCalled();
    expect(partCalls(service)).toBe(0);
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
  });

  it.each([
    ['Seattle', SEATTLE],
    ['Chicago', CHICAGO],
    ['Banff', BANFF],
  ])('%s (inside the box, no community within 25 km): one list read, zero lookups', async (_name, point) => {
    const service = fakeService();
    const nominatim = fakeNominatim(async () => 'ca');
    expect(await build(service, nominatim, point)).toBe('');
    expect(service.getStations).toHaveBeenCalledTimes(1);
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
    expect(partCalls(service)).toBe(0);
    expect(sectionWarns()).toHaveLength(0);
    expect(sectionInfos()).toHaveLength(0);
  });

  it('a saved country_code CA at Banff (no community): no section and zero lookups', async () => {
    const service = fakeService();
    const nominatim = fakeNominatim(async () => 'ca');
    expect(await build(service, nominatim, BANFF, 'CA')).toBe('');
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
    expect(partCalls(service)).toBe(0);
  });

  it('Detroit (near Windsor) with a us lookup: one lookup, zero part requests, no section', async () => {
    const service = fakeService();
    const nominatim = fakeNominatim(async () => 'us');
    expect(await build(service, nominatim, DETROIT)).toBe('');
    expect(nominatim.reverseCountry).toHaveBeenCalledTimes(1);
    expect(nominatim.reverseCountry).toHaveBeenCalledWith(DETROIT.latitude, DETROIT.longitude);
    expect(partCalls(service)).toBe(0);
    expect(sectionWarns()).toHaveLength(0);
  });

  it.each(['us', 'US'])('Detroit with a supplied %s: no ECCC request, no lookup, no log line', async (code) => {
    const service = fakeService();
    const nominatim = fakeNominatim(async () => 'ca');
    expect(await build(service, nominatim, DETROIT, code)).toBe('');
    expect(service.getStations).not.toHaveBeenCalled();
    expect(partCalls(service)).toBe(0);
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
    expect(sectionWarns()).toHaveLength(0);
    expect(sectionInfos()).toHaveLength(0);
  });

  it.each([['null', null], ['an empty text', '']])('Detroit with %s for a code: one list read and one lookup', async (_name, code) => {
    const service = fakeService();
    const nominatim = fakeNominatim(async () => 'us');
    expect(await build(service, nominatim, DETROIT, code as string | undefined)).toBe('');
    expect(service.getStations).toHaveBeenCalledTimes(1);
    expect(nominatim.reverseCountry).toHaveBeenCalledTimes(1);
    expect(partCalls(service)).toBe(0);
  });

  it('a lookup answering null or another code gives no section', async () => {
    for (const code of [null, 'fr']) {
      const service = fakeService();
      expect(await build(service, fakeNominatim(async () => code), TORONTO)).toBe('');
      expect(partCalls(service)).toBe(0);
    }
  });

  it('Toronto with a ca lookup: the section, from the Toronto Downtown community', async () => {
    const service = fakeService();
    const nominatim = fakeNominatim(async () => 'ca');
    const section = await build(service, nominatim, TORONTO);
    const lines = section.split('\n');
    expect(lines[0]).toBe('## Air Quality Health Index (Canada)');
    expect(lines[1]).toMatch(/^\*\*Community:\*\* Toronto Downtown \(0\.0 (mi|km) away\)$/);
    expect(lines[2]).toMatch(/^\*\*Observed:\*\* 1 — Low Health Risk \(/);
    expect(section).toContain('**Forecast** (issued ');
    expect(section).toContain('- **Tonight (Sun Dec 6):** 2 — Low Health Risk');
    expect(lines.at(-1)).toBe(
      'Contains information licenced under the Data Server End-use Licence of Environment and Climate Change Canada.'
    );
    expect(service.getLatestObservation).toHaveBeenCalledWith('FCWYG');
    expect(service.getLatestPeriodForecast).toHaveBeenCalledWith('FCWYG');
    expect(nominatim.reverseCountry).toHaveBeenCalledTimes(1);
    expect(sectionWarns()).toHaveLength(0);
    expect(sectionInfos()).toHaveLength(0);
  });

  it('Toronto with no Nominatim service and no code: no section, no part request', async () => {
    const service = fakeService();
    expect(await build(service, undefined, TORONTO)).toBe('');
    expect(partCalls(service)).toBe(0);
  });

  it('Toronto with a rejecting lookup: no section, no part request, no section warn', async () => {
    const service = fakeService();
    const nominatim = fakeNominatim(async () => {
      throw new Error('lookup down');
    });
    expect(await build(service, nominatim, TORONTO)).toBe('');
    expect(nominatim.reverseCountry).toHaveBeenCalledTimes(1);
    expect(partCalls(service)).toBe(0);
    expect(sectionWarns()).toHaveLength(0);
  });

  it('Toronto with CA uppercase from a saved location: the section, zero lookups', async () => {
    const service = fakeService();
    const nominatim = fakeNominatim(async () => 'us');
    const section = await build(service, nominatim, TORONTO, 'CA');
    expect(section.startsWith('## Air Quality Health Index (Canada)\n')).toBe(true);
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
  });
});

describe('buildAqhiSection — parts', () => {
  beforeEach(() => {
    vi.spyOn(Date, 'now').mockReturnValue(NOW);
  });

  it('Montréal: observation none + forecast value renders', async () => {
    const service = fakeService({
      observation: async () => OBS_MONTREAL_EMPTY,
      forecast: async id => relabel(FCST_BARRIE, id),
    });
    const section = await build(service, undefined, MONTREAL, 'ca');
    expect(service.getLatestObservation).toHaveBeenCalledWith('EHHUN');
    expect(section).toContain('**Community:** Montréal (');
    expect(section).toContain('**Observed:** no observation is published for this community.');
    expect(section).toContain('**Forecast** (issued ');
    expect(sectionWarns()).toHaveLength(0);
    expect(sectionInfos()).toHaveLength(0);
  });

  it('after local midnight the forecast line says from which day the names count; the labels stay', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-07T06:00:00Z'));
    const section = await build(fakeService(), undefined, TORONTO, 'ca');
    const line = section.split('\n').find(l => l.startsWith('**Forecast**'));
    expect(line?.endsWith('; the day names count from Sun Dec 6, and today is Mon Dec 7):')).toBe(true);
    expect(section).toContain('- **Tonight (Sun Dec 6):** 2 — Low Health Risk');
  });

  it('a rejected observation + forecast value renders with "not available"', async () => {
    const service = fakeService({
      observation: async () => {
        throw new Error('ECCC AQHI request timed out');
      },
    });
    const section = await build(service, undefined, TORONTO, 'ca');
    expect(section).toContain('**Observed:** not available.');
    expect(section).toContain('- **Tonight (Sun Dec 6):** 2 — Low Health Risk');
    expect(sectionWarns()).toHaveLength(0);
  });

  it('R1: an observation page with zero features and numberMatched 1 renders "not available"', async () => {
    const contradicted = { ...(OBS_MONTREAL_EMPTY as Record<string, unknown>), numberMatched: 1 };
    const service = fakeService({ observation: async () => contradicted });
    const section = await build(service, undefined, TORONTO, 'ca');
    expect(section).toContain('**Observed:** not available.');
    expect(section).not.toContain('no observation is published');
    expect(section).toContain('**Forecast** (issued ');
  });

  it('both parts rejected (unlogged): no section and exactly one warn, class and code only', async () => {
    const timeout = Object.assign(new Error('ECCC AQHI request timed out'), { code: 'ECONNABORTED' });
    const service = fakeService({
      observation: async () => {
        throw timeout;
      },
      forecast: async () => {
        throw new Error('ECCC AQHI returned status 500');
      },
    });
    expect(await build(service, undefined, TORONTO, 'ca')).toBe('');
    expect(sectionWarns()).toEqual([
      ['AQHI section omitted', { service: 'EcccAqhi', reason: 'parts', errorClass: 'Error', code: 'ECONNABORTED' }],
    ]);
    expect(sectionInfos()).toHaveLength(0);
  });

  it('both parts refused by the classifier: no section and exactly one warn', async () => {
    const service = fakeService({
      observation: async () => ({ type: 'Error' }),
      forecast: async () => ({ type: 'Error' }),
    });
    expect(await build(service, undefined, TORONTO, 'ca')).toBe('');
    expect(sectionWarns()).toEqual([
      ['AQHI section omitted', { service: 'EcccAqhi', reason: 'parts', errorClass: 'unusable' }],
    ]);
  });

  it('failures the service already logged: zero section warns, one info', async () => {
    const service = fakeService({
      observation: async () => {
        const error = new Error('ECCC AQHI request timed out');
        markLogged(error);
        throw error;
      },
      forecast: async () => {
        const error = new Error('ECCC AQHI request timed out');
        markLogged(error);
        throw error;
      },
    });
    expect(await build(service, undefined, TORONTO, 'ca')).toBe('');
    expect(sectionWarns()).toHaveLength(0);
    expect(sectionInfos()).toEqual([
      [
        'AQHI section omitted: no current content',
        { service: 'EcccAqhi', observation: 'failed', forecast: 'failed' },
      ],
    ]);
  });

  it('both parts none: no section, one info, zero warns', async () => {
    const emptyForecast = { type: 'FeatureCollection', features: [], numberMatched: 0, numberReturned: 0 };
    const service = fakeService({
      observation: async () => OBS_MONTREAL_EMPTY,
      forecast: async () => emptyForecast,
    });
    expect(await build(service, undefined, MONTREAL, 'ca')).toBe('');
    expect(sectionWarns()).toHaveLength(0);
    expect(sectionInfos()).toHaveLength(1);
  });

  it('list rejects (unlogged): no section, one warn, no part request, no lookup', async () => {
    const service = fakeService({
      stations: async () => {
        throw new Error('ECCC AQHI returned an unusable response');
      },
    });
    const nominatim = fakeNominatim(async () => 'ca');
    expect(await build(service, nominatim, TORONTO)).toBe('');
    expect(sectionWarns()).toEqual([
      ['AQHI section omitted', { service: 'EcccAqhi', reason: 'list', errorClass: 'Error' }],
    ]);
    expect(partCalls(service)).toBe(0);
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
  });

  it('list rejects (already logged): no section, zero section warns', async () => {
    const service = fakeService({
      stations: async () => {
        const error = new Error('ECCC AQHI request timed out');
        markLogged(error);
        throw error;
      },
    });
    expect(await build(service, undefined, TORONTO, 'ca')).toBe('');
    expect(sectionWarns()).toHaveLength(0);
  });
});

describe('buildAqhiSection — the wait (S10)', () => {
  it('a parked lookup: unsettled at 5,999 ms, "" and one info at 6,000 ms; no timer left after the drain', async () => {
    const lookup = parked<string | null>();
    const service = fakeService();
    const nominatim = fakeNominatim(() => lookup.promise);
    // Fakes first, fake timers after (G133).
    vi.useFakeTimers({ now: NOW });

    let settled: string | undefined;
    const pending = build(service, nominatim, TORONTO).then(value => {
      settled = value;
      return value;
    });

    await vi.advanceTimersByTimeAsync(AQHI_SECTION_WAIT_MS - 1);
    expect(settled).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toBe('');
    expect(infoSpy.mock.calls).toEqual([['AQHI section omitted: wait expired', { service: 'EcccAqhi' }]]);

    // Release the parked lookup and drain the late work before counting timers (G222).
    lookup.resolve('ca');
    await vi.advanceTimersByTimeAsync(0);
    await realHop();
    expect(partCalls(service)).toBe(2);
    expect(vi.getTimerCount()).toBe(0);
    expect(sectionWarns()).toHaveLength(0);
    expect(sectionInfos()).toHaveLength(1);
  });

  it('parked parts that reject after expiry: no unhandled rejection, no late section log', async () => {
    const observation = parked<unknown>();
    const forecast = parked<unknown>();
    const service = fakeService({ observation: () => observation.promise, forecast: () => forecast.promise });
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      vi.useFakeTimers({ now: NOW });
      const pending = build(service, undefined, TORONTO, 'ca');
      await vi.advanceTimersByTimeAsync(AQHI_SECTION_WAIT_MS);
      expect(await pending).toBe('');

      observation.reject(new Error('ECCC AQHI request timed out'));
      forecast.reject(new Error('ECCC AQHI request timed out'));
      await vi.advanceTimersByTimeAsync(0);
      await realHop();
      await realHop();

      expect(unhandled).toEqual([]);
      expect(sectionWarns()).toHaveLength(0);
      expect(sectionInfos()).toEqual([['AQHI section omitted: wait expired', { service: 'EcccAqhi' }]]);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('a section that settles at 100 ms renders and leaves no pending timer (G114)', async () => {
    const service = fakeService({
      stations: () => new Promise(resolve => setTimeout(() => resolve(STATIONS), 100)),
    });
    vi.useFakeTimers({ now: NOW });
    const pending = build(service, undefined, TORONTO, 'ca');
    expect(vi.getTimerCount()).toBe(2);
    await vi.advanceTimersByTimeAsync(100);
    const section = await pending;
    expect(section.startsWith('## Air Quality Health Index (Canada)\n')).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(sectionInfos()).toHaveLength(0);
  });
});

describe('buildAqhiSection — log privacy', () => {
  it('no logged argument carries a coordinate, a community name or a community id', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(NOW);
    const timeout = Object.assign(new Error('ECCC AQHI request timed out near Toronto 43.67,-79.39 FCWYG'), {
      code: 'ECONNABORTED',
    });
    const service = fakeService({
      observation: async () => {
        throw timeout;
      },
      forecast: async () => {
        throw new Error('ECCC AQHI returned status 500');
      },
    });
    expect(await build(service, undefined, TORONTO, 'ca')).toBe('');
    expect(sectionWarns()).toHaveLength(1);
    const own = [warnSpy, infoSpy].flatMap(spy => spy.mock.calls);
    expect(own.length).toBeGreaterThan(0);
    const text = JSON.stringify(own);
    for (const needle of ['43.67', '-79.39', '45.51', '-73.65', 'Toronto', 'Montr', 'FCWYG', 'EHHUN']) {
      expect(text).not.toContain(needle);
    }
  });
});
