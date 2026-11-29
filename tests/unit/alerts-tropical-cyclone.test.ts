/**
 * The tropical cyclone block on `get_alerts` (T8 of
 * .devdocs/plan-tropical-cyclones-impl.md; GD12, design §2).
 *
 * Drives the real `handleGetAlerts` with plain fake services (the idiom of
 * tests/unit/alerts-routing.test.ts and alerts-jma.test.ts): no HTTP, no mocked
 * axios. The NHC seam is a stub `nhcService` passed as the 12th argument, fed by
 * the real 2024-09-27 capture `tests/fixtures/nhc-current-storms-20240927.json`
 * and the three real cone KMZs it links, read through the real
 * `readFirstKmlEntry` and `parseConeKml`.
 *
 * Clock (G67): frozen at NOW = 2024-09-27T12:05:00Z, five minutes after the
 * capture's newest `lastUpdate`, so every record is fresh.
 *
 * Point: Knoxville TN (35.96, -83.92) — Helene's centre 213 km away and inside
 * Helene's cone. The block depends on coordinates only, and routing on the
 * country the Nominatim fake answers, so one point reaches all eight routes by
 * changing that answer: NOAA by country code, NOAA by the US box (no country),
 * GeoMet (`ca`), MeteoAlarm (`de`), national CAP (`ph`), JMA (`jp`), Google
 * (`au`, key available) and not-covered (`au`, no key).
 *
 * Pins:
 *   - Every route gains exactly `'\n' + block` at the end of its own output, and
 *     the route's own service was the one called.
 *   - Byte identity: `nhcService` absent, an empty feed and a rejecting feed each
 *     render exactly the ten-argument call (the dispatch's call before this task).
 *   - An invalid `detail` or `active_only` throws before any NHC call.
 *   - A route that throws propagates its own error; no unhandled rejection.
 *   - The `**Location:**` line stays first.
 * Lines are parsed out before asserting (G96).
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi, beforeEach, afterEach, type Mock, type MockInstance } from 'vitest';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { resolveTropicalCycloneLines } from '../../src/handlers/tropicalCycloneContext.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';
import type { NationalCapService } from '../../src/services/nationalCap.js';
import type { JmaService } from '../../src/services/jma.js';
import type { NhcService } from '../../src/services/nhc.js';
import type { SavedLocation } from '../../src/types/savedLocations.js';
import { readFirstKmlEntry } from '../../src/utils/kmz.js';
import { parseConeKml, parseCurrentStorms, type ParsedCurrentStorms } from '../../src/utils/tropicalCyclones.js';
import type { Ring } from '../../src/utils/pointInPolygon.js';
import { logger } from '../../src/utils/logger.js';

// ---------------------------------------------------------------------------
// Clock, point and fixtures
// ---------------------------------------------------------------------------

/** 2024-09-27T12:05:00Z: five minutes after the capture's newest lastUpdate. */
const NOW = Date.parse('2024-09-27T12:05:00.000Z');

const KNOXVILLE = { latitude: 35.96, longitude: -83.92 };
const ZONE = 'America/New_York';

const TROPICAL_PREFIX = '🌀 **Tropical cyclone:**';
const CONE_SENTENCE = 'This point is inside its 5-day forecast cone.';

function fixture(name: string): Buffer {
  return readFileSync(fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url)));
}

function feed(name = 'nhc-current-storms-20240927.json'): ParsedCurrentStorms {
  return parseCurrentStorms(JSON.parse(fixture(name).toString('utf8')));
}

const CONE_FILES: Record<string, string> = {
  'https://www.nhc.noaa.gov/storm_graphics/api/AL092024_016Aadv_CONE.kmz': 'nhc-cone-al092024-016Aadv.kmz',
  'https://www.nhc.noaa.gov/storm_graphics/api/AL102024_006adv_CONE.kmz': 'nhc-cone-al102024-006adv.kmz',
  'https://www.nhc.noaa.gov/storm_graphics/api/EP102024_018Aadv_CONE.kmz': 'nhc-cone-ep102024-018Aadv.kmz',
};

function realCone(url: string): Ring[] {
  const file = CONE_FILES[url];
  if (file === undefined) throw new Error('unexpected cone URL in test');
  return parseConeKml(readFirstKmlEntry(new Uint8Array(fixture(file))));
}

interface NhcStub {
  service: NhcService;
  getActiveStorms: Mock<() => Promise<ParsedCurrentStorms>>;
  getCone: Mock<(url: string) => Promise<Ring[]>>;
}

/** A stub `NhcService`: the real 2024 capture and the real cone files unless overridden. */
function nhcStub(storms: ParsedCurrentStorms = feed()): NhcStub {
  const getActiveStorms = vi.fn(() => Promise.resolve(storms));
  const getCone = vi.fn((url: string) => Promise.resolve(realCone(url)));
  return { service: { getActiveStorms, getCone } as unknown as NhcService, getActiveStorms, getCone };
}

function rejectingNhcStub(): NhcStub {
  const stub = nhcStub();
  stub.getActiveStorms.mockImplementation(() => Promise.reject(new Error('NHC storm feed is not available')));
  return stub;
}

// ---------------------------------------------------------------------------
// Alert-service fakes (precedent: alerts-jma.test.ts, alerts-national-cap.test.ts)
// ---------------------------------------------------------------------------

interface AlertFakes {
  noaa: { getStations: Mock; getAlerts: Mock };
  meteoAlarm: { getWarnings: Mock };
  geoMet: { getAlerts: Mock };
  nominatim: { reverseCountry: Mock };
  google: { isKeyAvailable: Mock; getPublicAlerts: Mock };
  nationalCap: { getWarnings: Mock };
  jma: { getWarnings: Mock };
  locationStore: LocationStore;
}

function buildFakes(country: string | null, googleKey = false, locations: Record<string, SavedLocation> = {}): AlertFakes {
  return {
    noaa: {
      getStations: vi.fn(async () => ({ features: [] })),
      getAlerts: vi.fn(async () => ({ updated: '2024-09-27T12:00:00Z', features: [] })),
    },
    meteoAlarm: { getWarnings: vi.fn(async () => []) },
    geoMet: { getAlerts: vi.fn(async () => []) },
    nominatim: { reverseCountry: vi.fn(async () => country) },
    google: {
      isKeyAvailable: vi.fn(() => googleKey),
      getPublicAlerts: vi.fn(async () => ({ alerts: [], covered: true })),
    },
    nationalCap: {
      getWarnings: vi.fn(async () => ({
        warnings: [],
        unavailableCount: 0,
        polygonUnavailableCount: 0,
        indexTrimmed: false,
      })),
    },
    jma: {
      getWarnings: vi.fn(async (officeCode: string) => ({
        officeCode,
        indexStale: false,
        indexClockUnknown: false,
        indexTrimmed: false,
        indexUnparsedEntries: 0,
      })),
    },
    locationStore: {
      get: (alias: string) => locations[alias.toLowerCase().trim()],
      getAll: () => locations,
    } as unknown as LocationStore,
  };
}

/**
 * `nhc` omitted → the ten-argument call, exactly as the dispatch made it before
 * this task. `nhc` given → `undefined` in the 11th slot and the service in the
 * 12th, as the dispatch makes it now.
 */
function callAlerts(
  args: Record<string, unknown>,
  fakes: AlertFakes,
  nhc?: NhcService
): ReturnType<typeof handleGetAlerts> {
  const fixed = [
    args,
    fakes.noaa as unknown as NOAAService,
    fakes.locationStore,
    { search: vi.fn(async () => []) } as unknown as GeocodingService,
    fakes.meteoAlarm as unknown as MeteoAlarmService,
    fakes.geoMet as unknown as GeoMetService,
    fakes.nominatim as unknown as NominatimService,
    fakes.google as unknown as GoogleWeatherService,
    fakes.nationalCap as unknown as NationalCapService,
    fakes.jma as unknown as JmaService,
  ] as const;
  return nhc === undefined ? handleGetAlerts(...fixed) : handleGetAlerts(...fixed, undefined, nhc);
}

function textOf(result: { content: Array<{ type: string; text: string }> }): string {
  return result.content.map(b => b.text).join('\n');
}

/** The block exactly as the context module renders it at this point and clock. */
async function expectedBlock(stub: NhcStub): Promise<string> {
  return resolveTropicalCycloneLines(stub.service, KNOXVILLE.latitude, KNOXVILLE.longitude, ZONE, '12h', NOW);
}

/**
 * The 🌀 lines parsed out of a report, each checked against the whole line shape
 * (G96) before anything else is asserted.
 */
function tropicalLines(text: string): string[] {
  const lines = text.split('\n').filter(line => line.startsWith(TROPICAL_PREFIX));
  for (const line of lines) {
    if (!/^🌀 \*\*Tropical cyclone:\*\* [^\n]+ NHC advisory [^\n]+\.$/.test(line)) {
      throw new Error(`tropical line did not parse: ${JSON.stringify(line)}`);
    }
  }
  return lines;
}

// ---------------------------------------------------------------------------
// The eight routes. Each names the country the reverse lookup answers, whether
// a Google key is configured, the service call that proves the route was taken,
// and a heading only that route renders.
// ---------------------------------------------------------------------------

interface Route {
  label: string;
  country: string | null;
  googleKey: boolean;
  /** Asserts the route's own service answered. */
  taken: (f: AlertFakes) => void;
  marker: string;
}

const ROUTES: Route[] = [
  {
    label: 'NOAA by country code',
    country: 'us',
    googleKey: false,
    taken: f => expect(f.noaa.getAlerts).toHaveBeenCalledTimes(1),
    marker: '*Data source: NOAA National Weather Service*',
  },
  {
    label: 'NOAA by the US box (no country)',
    country: null,
    googleKey: false,
    taken: f => expect(f.noaa.getAlerts).toHaveBeenCalledTimes(1),
    marker: '*Data source: NOAA National Weather Service*',
  },
  {
    label: 'GeoMet',
    country: 'ca',
    googleKey: false,
    taken: f => expect(f.geoMet.getAlerts).toHaveBeenCalledTimes(1),
    marker: '# Weather Alerts — Canada',
  },
  {
    label: 'MeteoAlarm',
    country: 'de',
    googleKey: false,
    taken: f => expect(f.meteoAlarm.getWarnings).toHaveBeenCalledWith('de'),
    marker: '# Weather Alerts — Germany',
  },
  {
    label: 'national CAP',
    country: 'ph',
    googleKey: false,
    taken: f => expect(f.nationalCap.getWarnings).toHaveBeenCalledWith('ph'),
    marker: '# Weather Alerts — Philippines',
  },
  {
    // Knoxville is in no class10 area, so the JMA branch answers without a
    // feed request; the marker is that branch's own sentence.
    label: 'JMA',
    country: 'jp',
    googleKey: false,
    taken: f => expect(f.google.isKeyAvailable).not.toHaveBeenCalled(),
    marker: 'This point is not inside any JMA warning area.',
  },
  {
    label: 'Google',
    country: 'au',
    googleKey: true,
    taken: f => expect(f.google.getPublicAlerts).toHaveBeenCalledTimes(1),
    marker: 'via the Google Weather API',
  },
  {
    label: 'not covered',
    country: 'au',
    googleKey: false,
    taken: f => expect(f.google.getPublicAlerts).not.toHaveBeenCalled(),
    marker: 'Weather alerts are not yet available for Australia.',
  },
];

// ---------------------------------------------------------------------------

describe('handleGetAlerts — the tropical cyclone block (T8)', () => {
  let warnSpy: MockInstance<typeof logger.warn>;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('every route gains the block at the end', () => {
    it.each(ROUTES.map(r => [r.label, r] as const))('%s', async (_label, route) => {
      const stub = nhcStub();
      const block = await expectedBlock(nhcStub());
      // The fixture discriminates: exactly Helene, with the cone sentence.
      expect(tropicalLines(block)).toHaveLength(1);
      expect(block).toMatch(/^🌀 \*\*Tropical cyclone:\*\* Tropical Storm Helene \(TS\) — /);
      expect(block).toContain(CONE_SENTENCE);
      expect(block.endsWith('\n')).toBe(true);

      const tenFakes = buildFakes(route.country, route.googleKey);
      const ten = textOf(await callAlerts(KNOXVILLE, tenFakes));
      const fakes = buildFakes(route.country, route.googleKey);
      const result = await callAlerts(KNOXVILLE, fakes, stub.service);
      const text = textOf(result);

      // The route really answered: its own service was called and its own text rendered.
      route.taken(fakes);
      expect(ten).toContain(route.marker);
      expect(stub.getActiveStorms).toHaveBeenCalledTimes(1);

      expect(tropicalLines(text)).toEqual([block.slice(0, -1)]);
      expect(tropicalLines(ten)).toEqual([]);
      // Appended once, to the first content block, after everything the route rendered.
      expect(result.content).toHaveLength(1);
      expect(text).toBe(ten + '\n' + block);
    });

    it('the routes render eight distinct answers (the table discriminates)', async () => {
      const texts = new Set<string>();
      for (const route of ROUTES.filter(r => r.country !== null)) {
        texts.add(textOf(await callAlerts(KNOXVILLE, buildFakes(route.country, route.googleKey))));
      }
      expect(texts.size).toBe(ROUTES.length - 1);
    });
  });

  describe('byte identity with the ten-argument call', () => {
    const variants: Array<[string, () => NhcService | undefined]> = [
      ['nhcService absent (explicit undefined 12th argument)', () => undefined],
      ['an empty feed', () => nhcStub(feed('nhc-current-storms-empty.json')).service],
      ['a rejecting feed', () => rejectingNhcStub().service],
    ];

    it.each(variants)('%s, on every route', async (_label, make) => {
      for (const route of ROUTES) {
        const ten = textOf(await callAlerts(KNOXVILLE, buildFakes(route.country, route.googleKey)));
        const fakes = buildFakes(route.country, route.googleKey);
        const twelve = textOf(
          await handleGetAlerts(
            KNOXVILLE,
            fakes.noaa as unknown as NOAAService,
            fakes.locationStore,
            { search: vi.fn(async () => []) } as unknown as GeocodingService,
            fakes.meteoAlarm as unknown as MeteoAlarmService,
            fakes.geoMet as unknown as GeoMetService,
            fakes.nominatim as unknown as NominatimService,
            fakes.google as unknown as GoogleWeatherService,
            fakes.nationalCap as unknown as NationalCapService,
            fakes.jma as unknown as JmaService,
            undefined,
            make()
          )
        );
        expect(ten).toContain(route.marker);
        expect(twelve).toBe(ten);
        expect(twelve).not.toContain('🌀');
      }
    });

    it('the rejecting feed logs its one warn; the empty feed and the absent service log none', async () => {
      const nhcWarns = () => warnSpy.mock.calls.filter(call => String(call[0]).startsWith('NHC '));

      await callAlerts(KNOXVILLE, buildFakes('us'));
      await callAlerts(KNOXVILLE, buildFakes('us'), nhcStub(feed('nhc-current-storms-empty.json')).service);
      expect(nhcWarns()).toHaveLength(0);

      await callAlerts(KNOXVILLE, buildFakes('us'), rejectingNhcStub().service);
      expect(nhcWarns().map(call => call[0])).toEqual([
        'NHC storm feed lookup failed; omitting tropical cyclone context',
      ]);
    });
  });

  describe('validation runs before any NHC request', () => {
    const invalid: Array<[string, Record<string, unknown>]> = [
      ['detail', { ...KNOXVILLE, detail: 'everything' }],
      ['active_only', { ...KNOXVILLE, active_only: 'yes' }],
    ];

    it.each(invalid)('an invalid %s throws and the feed is never asked', async (_label, args) => {
      const stub = nhcStub();
      const fakes = buildFakes('us');
      await expect(callAlerts(args, fakes, stub.service)).rejects.toThrow();
      expect(stub.getActiveStorms).not.toHaveBeenCalled();
      expect(stub.getCone).not.toHaveBeenCalled();
      expect(fakes.noaa.getAlerts).not.toHaveBeenCalled();
    });

    it('the same call with a valid detail does ask the feed (control)', async () => {
      const stub = nhcStub();
      await callAlerts({ ...KNOXVILLE, detail: 'full', active_only: false }, buildFakes('us'), stub.service);
      expect(stub.getActiveStorms).toHaveBeenCalledTimes(1);
    });
  });

  describe('a route that throws', () => {
    it.each([
      ['NOAA', 'us', (f: AlertFakes, e: Error) => f.noaa.getAlerts.mockRejectedValue(e)],
      ['MeteoAlarm', 'de', (f: AlertFakes, e: Error) => f.meteoAlarm.getWarnings.mockRejectedValue(e)],
    ] as const)('%s: propagates the original error and leaves no unhandled rejection', async (_label, country, fail) => {
      const unhandled: unknown[] = [];
      const onUnhandled = (reason: unknown) => {
        unhandled.push(reason);
      };
      process.on('unhandledRejection', onUnhandled);
      try {
        const failure = new Error('alerts route failed');
        const fakes = buildFakes(country);
        fail(fakes, failure);

        // The block's feed rejects too, after the route has failed.
        const stub = nhcStub();
        stub.getActiveStorms.mockImplementation(
          () => new Promise((_resolve, reject) => setTimeout(() => reject(new Error('late feed failure')), 5))
        );

        await expect(callAlerts(KNOXVILLE, fakes, stub.service)).rejects.toBe(failure);

        // Let the dropped block settle, then a macrotask for the rejection tracker.
        await new Promise(resolve => setTimeout(resolve, 20));
        await new Promise(resolve => setImmediate(resolve));
        expect(stub.getActiveStorms).toHaveBeenCalledTimes(1);
        expect(unhandled).toEqual([]);
      } finally {
        process.off('unhandledRejection', onUnhandled);
      }
    });
  });

  describe('the location line stays first', () => {
    it('**Location:**, then the route body, then the block', async () => {
      const saved = {
        name: 'Knoxville, Tennessee',
        latitude: KNOXVILLE.latitude,
        longitude: KNOXVILLE.longitude,
        country_code: 'US',
        saved_at: '2024-01-01T00:00:00.000Z',
        updated_at: '2024-01-01T00:00:00.000Z',
      } as SavedLocation;
      const stub = nhcStub();
      const block = await expectedBlock(nhcStub());
      const fakes = buildFakes(null, false, { home: saved });

      const ten = textOf(await callAlerts({ location_name: 'home' }, buildFakes(null, false, { home: saved })));
      const text = textOf(await callAlerts({ location_name: 'home' }, fakes, stub.service));

      expect(text.startsWith('**Location:**')).toBe(true);
      expect(tropicalLines(text)).toHaveLength(1);
      expect(text).toBe(ten + '\n' + block);
      // The saved country routed it: the reverse lookup was never asked.
      expect(fakes.nominatim.reverseCountry).not.toHaveBeenCalled();
      expect(fakes.noaa.getAlerts).toHaveBeenCalled();
    });
  });
});
