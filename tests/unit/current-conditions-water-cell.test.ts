/**
 * get_current_conditions with include_fire_weather on the Open-Meteo path: a water
 * or ice grid cell (both top soil layers exactly 0) states that in place of a
 * "very dry" topsoil value (plan-topsoil-water-ice-cell T2).
 *
 * Every fixture writes both soil layers explicitly, or leaves the key out on
 * purpose; no helper supplies a soil default (G95). Water values are JSON 0, the
 * live shape Open-Meteo returns for a water cell (G48).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { OpenMeteoCurrentWeather, OpenMeteoForecastResponse } from '../../src/types/openmeteo.js';

type OpenMeteoPrivate = {
  makeRequestToForecast: (...args: Parameters<OpenMeteoService['makeRequestToForecast']>) => Promise<unknown>;
};

/** Open Atlantic — water, outside the US routing boxes. */
const ATLANTIC = { latitude: 35, longitude: -40 };
/** Caspian Sea — water, outside the US routing boxes. */
const CASPIAN = { latitude: 42, longitude: 50 };
/** Sahara — land, outside the US routing boxes. */
const SAHARA = { latitude: 23, longitude: 12 };

const WATER_LINE =
  "- **Topsoil moisture (top 1 cm):** not shown: the model's grid cell at this point is water or ice.";
const VERY_DRY_ZERO_LINE = '- **Topsoil moisture (top 1 cm):** 0.00 m³/m³ (very dry)';
const FOOTER =
  '*Derived by this server from Open-Meteo model data — not an official fire-danger rating. Heed warnings from your national fire authority.*';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2024-01-01T12:30:00Z'));
});

afterEach(() => {
  vi.useRealTimers();
});

/**
 * Builds a response from the non-soil base plus exactly the fields given. The
 * soil and VPD fields have no default: a key the caller leaves out is absent.
 */
function buildResponse(fields: Partial<OpenMeteoCurrentWeather>): OpenMeteoForecastResponse {
  return {
    latitude: 35,
    longitude: -40,
    generationtime_ms: 0.1,
    utc_offset_seconds: 0,
    timezone: 'GMT',
    timezone_abbreviation: 'GMT',
    elevation: 0,
    current_units: {
      time: 'iso8601',
      interval: 'seconds',
      temperature_2m: '°F'
    },
    current: {
      time: '2024-01-01T12:00',
      interval: 900,
      temperature_2m: 60,
      relative_humidity_2m: 55,
      apparent_temperature: 60,
      dew_point_2m: 50,
      is_day: 1,
      precipitation: 0,
      rain: 0,
      showers: 0,
      snowfall: 0,
      weather_code: 3,
      cloud_cover: 40,
      pressure_msl: 1012,
      wind_speed_10m: 10,
      wind_direction_10m: 200,
      wind_gusts_10m: 10,
      ...fields
    },
    daily: {
      time: ['2024-01-01'],
      temperature_2m_max: [65],
      temperature_2m_min: [55]
    }
  };
}

async function render(
  point: { latitude: number; longitude: number },
  response: OpenMeteoForecastResponse,
  includeFireWeather = true
): Promise<string> {
  const openMeteo = {
    getCurrentConditions: vi.fn().mockResolvedValue(response),
    getWeatherDescription: vi.fn((code: number) => `TESTWX-${code}`)
  };
  const noaa = {
    getStations: vi.fn(),
    getLatestObservation: vi.fn(),
    getCurrentConditions: vi.fn(),
    getGridpointDataByCoordinates: vi.fn()
  };
  const result = await handleGetCurrentConditions(
    { ...point, include_fire_weather: includeFireWeather },
    noaa as unknown as NOAAService,
    openMeteo as unknown as OpenMeteoService,
    { isAvailable: vi.fn().mockReturnValue(false) } as unknown as NCEIService,
    {} as unknown as LocationStore,
    {} as unknown as GeocodingService
  );
  expect(noaa.getStations).not.toHaveBeenCalled();
  return result.content.map(b => b.text).join('\n');
}

function countOf(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

describe('get_current_conditions — water-cell topsoil line (Open-Meteo path)', () => {
  it('states the water-cell line once when both top layers are 0', async () => {
    const text = await render(
      ATLANTIC,
      buildResponse({ vapour_pressure_deficit: 0.3, soil_moisture_0_to_1cm: 0, soil_moisture_1_to_3cm: 0 })
    );

    expect(countOf(text, WATER_LINE)).toBe(1);
    expect(text).toContain('**Dryness context:**');
    expect(text).toContain('- **Vapour-pressure deficit:** 0.3 kPa (');
    expect(text).not.toMatch(/Topsoil moisture \(top 1 cm\):\*\* 0\.00 m³\/m³/);
    expect(text).toMatch(/\*\*.. Fosberg Fire Weather Index:\*\* \d+ \(/);
    expect(text).toContain(FOOTER);
  });

  it('states the water-cell line at a Caspian point with no VPD, block still rendered', async () => {
    const text = await render(
      CASPIAN,
      buildResponse({ vapour_pressure_deficit: null, soil_moisture_0_to_1cm: 0, soil_moisture_1_to_3cm: 0 })
    );

    expect(text).toContain('**Dryness context:**');
    expect(countOf(text, WATER_LINE)).toBe(1);
    expect(text).not.toContain('Vapour-pressure deficit');
    expect(text).not.toMatch(/Topsoil moisture \(top 1 cm\):\*\* 0\.00 m³\/m³/);
  });

  it('keeps the value line for dry land (0.01 / 0.01)', async () => {
    const text = await render(
      SAHARA,
      buildResponse({ vapour_pressure_deficit: 3.7, soil_moisture_0_to_1cm: 0.01, soil_moisture_1_to_3cm: 0.01 })
    );

    expect(text).toContain('- **Topsoil moisture (top 1 cm):** 0.01 m³/m³ (very dry)');
    expect(text).not.toContain(WATER_LINE);
  });

  it('keeps the value line when only the top layer is 0 (land)', async () => {
    const text = await render(
      SAHARA,
      buildResponse({ vapour_pressure_deficit: 3.7, soil_moisture_0_to_1cm: 0, soil_moisture_1_to_3cm: 0.074 })
    );

    expect(text).toContain(VERY_DRY_ZERO_LINE);
    expect(text).not.toContain(WATER_LINE);
  });

  describe('passes the raw layer values to the water-cell test (no pre-rounding)', () => {
    const cases: Array<[string, number, number]> = [
      ['top 0.004 / second 0', 0.004, 0],
      ['top 0 / second 0.004', 0, 0.004]
    ];

    for (const [label, top, second] of cases) {
      it(`keeps the value line for ${label}`, async () => {
        const text = await render(
          SAHARA,
          buildResponse({ vapour_pressure_deficit: 3.7, soil_moisture_0_to_1cm: top, soil_moisture_1_to_3cm: second })
        );

        expect(text).toContain(VERY_DRY_ZERO_LINE);
        expect(text).not.toContain(WATER_LINE);
      });
    }
  });

  describe('fails open when the second layer is unusable', () => {
    const cases: Array<[string, Partial<OpenMeteoCurrentWeather>]> = [
      ['absent', {}],
      ['null', { soil_moisture_1_to_3cm: null }],
      ['NaN', { soil_moisture_1_to_3cm: NaN }]
    ];

    for (const [label, second] of cases) {
      it(`renders as today when the 1-3 cm layer is ${label}`, async () => {
        const baseline = await render(
          ATLANTIC,
          buildResponse({ vapour_pressure_deficit: 0.3, soil_moisture_0_to_1cm: 0 })
        );
        const withSecond = await render(
          ATLANTIC,
          buildResponse({ vapour_pressure_deficit: 0.3, soil_moisture_0_to_1cm: 0, ...second })
        );

        // Construct check on both sides, so the equality is not vacuous (G10).
        expect(baseline).toContain(VERY_DRY_ZERO_LINE);
        expect(withSecond).toContain(VERY_DRY_ZERO_LINE);
        expect(withSecond).toBe(baseline);
      });
    }
  });

  it('renders no Fire Weather section and no topsoil text without the flag', async () => {
    // Live shape: without the flag the request names no soil variable, so none returns.
    const text = await render(ATLANTIC, buildResponse({}), false);

    expect(text).toContain('TESTWX-3');
    expect(text).not.toContain('## Fire Weather');
    expect(text).not.toContain('Topsoil');
  });
});

describe('OpenMeteoService.getCurrentConditions() — second soil layer through the cache', () => {
  let service: OpenMeteoService;

  beforeEach(() => {
    service = new OpenMeteoService();
    service.clearCache();
  });

  it('carries soil_moisture_1_to_3cm on the flag-keyed entry across two calls, one request', async () => {
    const spy = vi
      .spyOn(service as unknown as OpenMeteoPrivate, 'makeRequestToForecast')
      .mockResolvedValue(
        buildResponse({ vapour_pressure_deficit: 0.3, soil_moisture_0_to_1cm: 0, soil_moisture_1_to_3cm: 0 })
      );

    const first = await service.getCurrentConditions(ATLANTIC.latitude, ATLANTIC.longitude, undefined, true);
    const second = await service.getCurrentConditions(ATLANTIC.latitude, ATLANTIC.longitude, undefined, true);

    expect(first.current?.soil_moisture_1_to_3cm).toBe(0);
    expect(second.current?.soil_moisture_1_to_3cm).toBe(0);
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
