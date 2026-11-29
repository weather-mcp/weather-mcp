/**
 * The SPC outlook line is skipped for a place whose country is known and is not
 * the US (plan-spc-country-gate-impl.md, T1; G48, G53, G54, G99).
 *
 * Drives the real `handleGetForecast` and the real location resolver. The country
 * code reaches the SPC function only through `resolveLocationAsync`, so the
 * call-site wiring is pinned too. The code is injected by a fake
 * `geocodingService.geocode` (`city_name`) or a fake `locationStore` (`location_name`).
 *
 * Casing (G48): the live providers emit uppercase. The Census provider hard-codes
 * `'US'` and the Nominatim provider calls `.toUpperCase()` (`src/services/geocoding.ts`,
 * `geocode` providers); Open-Meteo passes its value through. So `US` and `CA` are
 * the live casings and the lowercase rows cover the passthrough.
 *
 * Day 1 is `spc-day1-20250402-1300-cat.json` (window 2025-04-02 13:00Z to
 * 2025-04-03 12:00Z, compact UTC). Windsor, Sarnia and Detroit lie inside its
 * TSTM / MRGL / SLGT rings and outside ENH, so each renders the Slight line. Days 2
 * and 3 are the quiet-day fixture. The clock is frozen at 2025-04-02T14:00:00Z.
 * Every suppression row uses a point inside the domain box and inside a Slight
 * ring, so a deleted gate turns it red (G54).
 *
 * `cityGeocodeCache` is module-global and its key is lowercased, so each `city_name`
 * row uses a city string that stays unique after lowercasing.
 */

import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import type { SpcService } from '../../src/services/spc.js';
import { parseSpcCategoricalOutlook, type SpcDayOutlook } from '../../src/utils/spcOutlook.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { OpenMeteoForecastResponse } from '../../src/types/openmeteo.js';
import { logger } from '../../src/utils/logger.js';

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url)), 'utf8'));
}

const NOW = Date.UTC(2025, 3, 2, 14, 0);

const WINDSOR = { latitude: 42.3149, longitude: -83.0364 };
const SARNIA = { latitude: 42.9745, longitude: -82.4066 };
const DETROIT = { latitude: 42.3314, longitude: -83.0458 };
const HONOLULU = { latitude: 21.31, longitude: -157.86 };

const SPC_PREFIX = '⛈️ **SPC convective outlook:**';
const SLGT_LINE_PREFIX = `${SPC_PREFIX} Slight Risk (level 2 of 5)`;
const SPC_WARN = 'SPC outlook lookup failed; omitting the line';

function dayFiles(): Record<1 | 2 | 3, SpcDayOutlook> {
  return {
    1: parseSpcCategoricalOutlook(fixture('spc-day1-20250402-1300-cat.json')),
    2: parseSpcCategoricalOutlook(fixture('spc-day1-20260201-1300-cat.json')),
    3: parseSpcCategoricalOutlook(fixture('spc-day1-20260201-1300-cat.json')),
  };
}

function buildSpcFake() {
  const all = dayFiles();
  return {
    getDayOutlook: vi.fn((day: 1 | 2 | 3) => {
      return Promise.resolve(all[day]);
    }),
  };
}

function buildForecastBody(point: { latitude: number; longitude: number }): OpenMeteoForecastResponse {
  return {
    latitude: point.latitude,
    longitude: point.longitude,
    generationtime_ms: 0.1,
    utc_offset_seconds: -14400,
    timezone: 'America/Detroit',
    timezone_abbreviation: 'EDT',
    elevation: 190,
    daily: {
      time: ['2025-04-02', '2025-04-03', '2025-04-04'],
      temperature_2m_max: [78, 80, 75],
      temperature_2m_min: [60, 62, 58],
    },
  };
}

function buildFakes() {
  return {
    noaa: { getAlerts: vi.fn().mockRejectedValue(new Error('not exercised')) },
    openMeteo: {
      getForecast: vi.fn((lat: number, lon: number) => {
        return Promise.resolve(buildForecastBody({ latitude: lat, longitude: lon }));
      }),
      getWeatherDescription: vi.fn((code: number) => `TESTWX-${code}`),
    },
  };
}

const NCEI = { isAvailable: vi.fn().mockReturnValue(false) } as unknown as NCEIService;

type Entry = Record<string, unknown>;

function storeOf(entries: Record<string, Entry>): LocationStore {
  return {
    get: (alias: string) => entries[alias],
    getAll: () => entries,
  } as unknown as LocationStore;
}

function geocoderOf(point: { latitude: number; longitude: number }, countryCode?: string | null): GeocodingService {
  const result: Record<string, unknown> = {
    latitude: point.latitude,
    longitude: point.longitude,
    display_name: 'Test Place',
  };
  if (countryCode !== null) {
    result.country_code = countryCode;
  }
  return { geocode: vi.fn(() => Promise.resolve([result])) } as unknown as GeocodingService;
}

const NO_STORE = storeOf({});
const NO_GEOCODER = {} as unknown as GeocodingService;

function callForecast(
  args: Record<string, unknown>,
  point: { latitude: number; longitude: number },
  spc: ReturnType<typeof buildSpcFake>,
  store: LocationStore,
  geocoder: GeocodingService
) {
  const fakes = buildFakes();
  fakes.openMeteo.getForecast.mockImplementation((lat: number, lon: number) => {
    return Promise.resolve(buildForecastBody({ latitude: lat ?? point.latitude, longitude: lon ?? point.longitude }));
  });
  return handleGetForecast(
    { source: 'openmeteo', ...args },
    fakes.noaa as unknown as NOAAService,
    fakes.openMeteo as unknown as OpenMeteoService,
    store,
    geocoder,
    NCEI,
    undefined,
    undefined,
    undefined,
    spc as unknown as SpcService
  );
}

function textOf(result: { content: Array<{ type: string; text: string }> }): string {
  return result.content.map(b => b.text).join('\n');
}

function spcLines(text: string): string[] {
  return text.split('\n').filter(line => line.startsWith(SPC_PREFIX));
}

describe('get_forecast SPC line: a known non-US country code suppresses it', () => {
  let warnSpy: MockInstance<typeof logger.warn>;

  function spcWarns(): unknown[][] {
    return warnSpy.mock.calls.filter(call => call[0] === SPC_WARN);
  }

  function expectSuppressed(text: string, spc: ReturnType<typeof buildSpcFake>): void {
    expect(text).toContain('High 78°F / Low 60°F');
    expect(text).not.toContain(SPC_PREFIX);
    expect(spc.getDayOutlook).toHaveBeenCalledTimes(0);
    expect(spcWarns()).toHaveLength(0);
  }

  function expectLine(text: string, spc: ReturnType<typeof buildSpcFake>): void {
    expect(text).toContain('High 78°F / Low 60°F');
    const lines = spcLines(text);
    expect(lines).toHaveLength(1);
    expect(lines[0].startsWith(SLGT_LINE_PREFIX)).toBe(true);
    expect(spc.getDayOutlook).toHaveBeenCalledTimes(3);
    expect(spcWarns()).toHaveLength(0);
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('row 1: city_name, geocoder code CA, Windsor', async () => {
    const spc = buildSpcFake();
    const text = textOf(await callForecast({ city_name: 'Gate Row 1 Windsor' }, WINDSOR, spc, NO_STORE, geocoderOf(WINDSOR, 'CA')));
    expectSuppressed(text, spc);
  });

  it('row 2: city_name, geocoder code ca (lowercase), Sarnia', async () => {
    const spc = buildSpcFake();
    const text = textOf(await callForecast({ city_name: 'Gate Row 2 Sarnia' }, SARNIA, spc, NO_STORE, geocoderOf(SARNIA, 'ca')));
    expectSuppressed(text, spc);
  });

  it('row 3: saved location with country_code CA, Windsor', async () => {
    const spc = buildSpcFake();
    const store = storeOf({ windsor: { ...WINDSOR, name: 'Windsor', country_code: 'CA' } });
    const text = textOf(await callForecast({ location_name: 'windsor' }, WINDSOR, spc, store, NO_GEOCODER));
    expectSuppressed(text, spc);
  });

  it('row 4: city_name, geocoder code MX, Windsor (the rule is "not us")', async () => {
    const spc = buildSpcFake();
    const text = textOf(await callForecast({ city_name: 'Gate Row 4 Windsor' }, WINDSOR, spc, NO_STORE, geocoderOf(WINDSOR, 'MX')));
    expectSuppressed(text, spc);
  });

  it.each([
    ['US', 'a'],
    ['us', 'b'],
    ['Us', 'c'],
  ])('row 5: city_name, geocoder code %s, Detroit renders the Slight line', async (code, tag) => {
    const spc = buildSpcFake();
    const text = textOf(await callForecast({ city_name: `Gate Row 5 Detroit ${tag}` }, DETROIT, spc, NO_STORE, geocoderOf(DETROIT, code)));
    expectLine(text, spc);

    const rawSpc = buildSpcFake();
    const rawText = textOf(await callForecast({ ...DETROIT }, DETROIT, rawSpc, NO_STORE, NO_GEOCODER));
    expect(spcLines(text)).toEqual(spcLines(rawText));
  });

  it('row 6: raw coordinates at Windsor still render the line (the deliberate residual)', async () => {
    const spc = buildSpcFake();
    const text = textOf(await callForecast({ ...WINDSOR }, WINDSOR, spc, NO_STORE, NO_GEOCODER));
    expectLine(text, spc);
  });

  it('row 7: saved location with no country_code, Windsor, renders the line', async () => {
    const spc = buildSpcFake();
    const store = storeOf({ windsor: { ...WINDSOR, name: 'Windsor' } });
    const text = textOf(await callForecast({ location_name: 'windsor' }, WINDSOR, spc, store, NO_GEOCODER));
    expectLine(text, spc);
  });

  it('row 8: city_name, geocoder code absent, Windsor, renders the line', async () => {
    const spc = buildSpcFake();
    const text = textOf(await callForecast({ city_name: 'Gate Row 8 Windsor' }, WINDSOR, spc, NO_STORE, geocoderOf(WINDSOR, null)));
    expectLine(text, spc);
  });

  it('row 9: city_name, geocoder code empty string, Windsor, renders the line', async () => {
    const spc = buildSpcFake();
    const text = textOf(await callForecast({ city_name: 'Gate Row 9 Windsor' }, WINDSOR, spc, NO_STORE, geocoderOf(WINDSOR, '')));
    expectLine(text, spc);
  });

  it('row 10: city_name, geocoder code US, Honolulu: the box still applies to us', async () => {
    const spc = buildSpcFake();
    const text = textOf(await callForecast({ city_name: 'Gate Row 10 Honolulu' }, HONOLULU, spc, NO_STORE, geocoderOf(HONOLULU, 'US')));
    expectSuppressed(text, spc);
  });
});
