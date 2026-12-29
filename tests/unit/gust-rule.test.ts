/**
 * The gust on the wind line of `get_current_conditions` and of the NOAA answer of `get_marine_conditions`: from 1.2 times the wind on, an exact tie included. With a
 * bare `>` on binary numbers the wind speed alone decided whether a tie was printed (12 and 14.4: yes, 10 and 12: no).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import { handleGetMarineConditions } from '../../src/handlers/marineConditionsHandler.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import { isSignificantGust } from '../../src/utils/gustRule.js';
import { textOf } from '../helpers/toolResult.js';

/** The old rule, on the numbers as the two paths handed them over. */
const before = (gust: number, wind: number): boolean => gust > wind * 1.2;

/** Metres per second in tenths, as a station reports whole knots, and the km/h that NWS publishes for them. */
const tenthsOf = (knots: number): number => Math.round(knots * 0.514444 * 10);
const published = (knots: number): number => Number((tenthsOf(knots) / 10 * 3.6).toFixed(2));
const fromText = (knots: number): number => tenthsOf(knots) / 10 * 3.6;
const MPH = 0.621371;

describe('isSignificantGust', () => {
  it.each<[string, (knots: number) => number]>([
    ['decoded gust', published],
    ['gust from the raw text', fromText]
  ])('whole knots 1 to 120, %s: only the exact ties change, and all to a printed gust', (_name, gustOf) => {
    const changes: string[] = [];
    for (let wind = 1; wind <= 120; wind++) {
      for (let gust = 1; gust <= 120; gust++) {
        const [g, w] = [gustOf(gust) * MPH, published(wind) * MPH];
        const now = isSignificantGust(g, w);
        expect(now).toBe(tenthsOf(gust) * 5 >= tenthsOf(wind) * 6);
        if (now !== before(g, w)) changes.push(`${wind}G${gust} ${String(now)}`);
      }
    }
    expect(changes).toEqual(['35G42 true', '70G84 true']);
  });

  it('tenths, wind to 200 and gust to 250: every tie is printed, 94 were before, and nothing else changes', () => {
    let [ties, printedBefore, otherChanges, wrong] = [0, 0, 0, 0];
    for (let wind = 1; wind <= 2_000; wind++) {
      for (let gust = 1; gust <= 2_500; gust++) {
        const now = isSignificantGust(gust / 10, wind / 10);
        const old = before(gust / 10, wind / 10);
        if (now !== gust * 5 >= wind * 6) wrong++;
        if (gust * 5 === wind * 6) {
          ties++;
          if (old) printedBefore++;
        } else if (now !== old) otherChanges++;
      }
    }
    expect({ ties, printedBefore, otherChanges, wrong }).toEqual({ ties: 400, printedBefore: 94, otherChanges: 0, wrong: 0 });
  });

  it('a calm with no gust is no gust, and a gust in a calm is one', () => {
    expect([isSignificantGust(0, 0), isSignificantGust(5, 0), isSignificantGust(NaN, 5), isSignificantGust(5, NaN)]).toEqual([false, true, false, false]);
  });
});

const PLACE = { latitude: 42.55, longitude: -92.4 };
const quantity = (unitCode: string, value: number | null, qualityControl = 'V') => ({ unitCode: `wmoUnit:${unitCode}`, value, qualityControl });
const windLine = (text: string): string | undefined => text.split('\n').find((line) => line.startsWith('**Wind:**'));

describe('the wind line at exactly 1.2 times', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-23T21:09:00Z') });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  async function noaa(gust: ReturnType<typeof quantity>, wind = 64.8, text = 'KALO 232054Z AUTO 32035G42KT 6SM OVC024 M06/M08 A2938'): Promise<string | undefined> {
    const body = {
      properties: {
        station: 'https://api.weather.gov/stations/KALO', timestamp: '2026-12-23T20:54:00+00:00', rawMessage: text, textDescription: 'Cloudy',
        temperature: quantity('degC', -6), dewpoint: quantity('degC', -8), relativeHumidity: quantity('percent', 85),
        windDirection: quantity('degree_(angle)', 320), windSpeed: quantity('km_h-1', wind), windGust: gust,
        barometricPressure: quantity('Pa', 99_490), visibility: quantity('m', 9_660), cloudLayers: []
      }
    };
    const station = {
      geometry: { type: 'Point', coordinates: [PLACE.longitude, PLACE.latitude + 0.05] },
      properties: { stationIdentifier: 'KALO', name: 'Alpha Field', timeZone: 'America/Chicago' }
    };
    const service = {
      getStations: vi.fn().mockResolvedValue({ type: 'FeatureCollection', features: [station] }),
      getLatestObservation: vi.fn().mockResolvedValue(body),
      getObservations: vi.fn().mockResolvedValue({ type: 'FeatureCollection', features: [body] }),
      getGridpointDataByCoordinates: vi.fn().mockResolvedValue({ properties: {} })
    };
    return windLine(await run({ source: 'noaa', units: 'metric' }, service, {}));
  }

  async function openMeteo(wind: number, gust: number): Promise<string | undefined> {
    const answer = {
      latitude: 51.5, longitude: -0.13, generationtime_ms: 0.1, utc_offset_seconds: 0, timezone: 'Europe/London', timezone_abbreviation: 'GMT', elevation: 11,
      current: { time: '2026-12-23T21:00', interval: 900, temperature_2m: 10, relative_humidity_2m: 55, weather_code: 3, wind_speed_10m: wind, wind_direction_10m: 270, wind_gusts_10m: gust }
    };
    return windLine(await run({ source: 'openmeteo', units: 'metric' }, {}, {
      getCurrentConditions: vi.fn().mockResolvedValue(answer), getWeatherDescription: () => 'Overcast'
    }));
  }

  async function run(extra: object, noaaService: object, openMeteoService: object): Promise<string> {
    return textOf(await handleGetCurrentConditions(
      { ...PLACE, ...extra },
      noaaService as unknown as NOAAService,
      openMeteoService as unknown as OpenMeteoService,
      { isAvailable: () => false } as unknown as NCEIService,
      {} as unknown as LocationStore,
      {} as unknown as GeocodingService
    ));
  }

  it('32035G42KT, the gust decoded by NWS (64.8 and 77.76 km/h)', async () => {
    expect(await noaa(quantity('km_h-1', 77.76))).toBe('**Wind:** 65 km/h from 320°, gusting to 78 km/h');
  });

  it('32035G42KT, the gust from the raw text', async () => {
    expect(await noaa(quantity('km_h-1', null, 'Z'))).toBe('**Wind:** 65 km/h from 320°, gusting to 78 km/h (gust read from the raw text of the same report)');
  });

  it('a gust just below it is not named (77.75 km/h)', async () => {
    expect(await noaa(quantity('km_h-1', 77.75))).toBe('**Wind:** 65 km/h from 320°');
  });

  it.each([[64.8, 77.76, 78], [54, 64.8, 65], [12, 14.4, 14], [10, 12, 12]])('Open-Meteo: %f and %f km/h', async (wind, gust, shown) => {
    expect(await openMeteo(wind, gust)).toBe(`**Wind:** ${Math.round(wind)} km/h from 270°, gusting to ${shown} km/h`);
  });

  it.each([[54, 64.7], [12, 14.3], [10, 11.9], [0, 0]])('Open-Meteo: %f and %f km/h name no gust', async (wind, gust) => {
    expect(await openMeteo(wind, gust)).toBe(`**Wind:** ${wind} km/h from 270°`);
  });
});

describe('get_marine_conditions, NOAA gridpoint', () => {
  const START = Date.UTC(2026, 10, 24, 12, 0, 0);
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: START }); });
  afterEach(() => { vi.useRealTimers(); });

  /** The gust line of the answer, for speeds in km/h. */
  const marineGustLine = async (wind: number | undefined, gust: number): Promise<boolean> => {
    const series = (uom: string, value: number) => ({ uom, values: [{ validTime: `${new Date(START - 3_600_000).toISOString()}/PT3H`, value }] });
    const gridpoint = {
      properties: {
        waveHeight: series('wmoUnit:m', 1),
        ...(wind === undefined ? {} : { windSpeed: series('wmoUnit:km_h-1', wind) }),
        windGust: series('wmoUnit:km_h-1', gust)
      }
    };
    const noaa = { getGridpointDataByCoordinates: () => Promise.resolve(gridpoint) } as unknown as NOAAService;
    const openMeteo = { getMarine: () => Promise.reject(new Error('not asked')) } as unknown as OpenMeteoService;
    const result = await handleGetMarineConditions({ latitude: 43, longitude: -86 }, noaa, openMeteo, {} as LocationStore, {} as GeocodingService);
    const text = textOf(result);
    expect(text).toContain('**Significant Wave Height:**');
    return text.includes('**Wind Gusts:**');
  };

  it('prints a gust of exactly 1.2 times the wind, whatever the rounding error', async () => {
    expect(12 > 10 * 1.2).toBe(false);
    expect(14.4 > 12 * 1.2).toBe(true);
    expect(await marineGustLine(10, 12)).toBe(true);
    expect(await marineGustLine(12, 14.4)).toBe(true);
    expect(await marineGustLine(10, 11.9)).toBe(false);
  });

  it('prints no gust when the wind is not given', async () => {
    expect(await marineGustLine(undefined, 30)).toBe(false);
  });
});
