/**
 * The Open-Meteo `## Fire Weather` section when the Fosberg index cannot be computed.
 *
 * The index and the dryness lines stand on their own inputs. A missing or non-finite
 * temperature, humidity or wind speed leaves the index out, states that, and still shows
 * any dryness lines and the derivation footer. With no dryness value either, the section
 * is the one unavailable line, as before.
 *
 * Driven through `handleGetCurrentConditions` at a non-US point with plain fakes (G45).
 * Every expected string is a literal (G160). The builder gives the dryness fields no
 * default (G95), and a missing input is JSON `null` (G48).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { OpenMeteoForecastResponse } from '../../src/types/openmeteo.js';

/** Sydney, Australia: outside the US routing boxes, so the Open-Meteo branch runs. */
const SYDNEY = { latitude: -33.8688, longitude: 151.2093 };

const NEW_LINE =
  "⚠️ Fosberg fire weather index unavailable — the model's current temperature, humidity or wind is missing or unusable at this location.";
const OLD_LINE = '⚠️ Fire weather inputs unavailable for this location.';
const VPD_LINE = '- **Vapour-pressure deficit:** 3.7 kPa (extreme drying power)';
const SOIL_LINE = '- **Topsoil moisture (top 1 cm):** 0.18 m³/m³ (dry)';
const WATER_LINE =
  "- **Topsoil moisture (top 1 cm):** not shown: the model's grid cell at this point is water or ice.";
const FOOTER =
  '*Derived by this server from Open-Meteo model data — not an official fire-danger rating. Heed warnings from your national fire authority.*';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2024-01-01T12:30:00Z'));
});

afterEach(() => {
  vi.useRealTimers();
});

/** Dryness fields are explicit at every call site: no default turns an absent value into a present one. */
function buildResponse(
  dryness: Record<string, unknown>,
  inputs: Record<string, unknown> = {}
): OpenMeteoForecastResponse {
  return {
    latitude: -33.87,
    longitude: 151.21,
    generationtime_ms: 0.1,
    utc_offset_seconds: 39600,
    timezone: 'Australia/Sydney',
    timezone_abbreviation: 'AEDT',
    elevation: 20,
    current_units: { time: 'iso8601', interval: 'seconds', temperature_2m: '°F' },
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
      ...inputs,
      ...dryness,
    },
    daily: {},
  } as unknown as OpenMeteoForecastResponse;
}

async function fireWeather(
  response: OpenMeteoForecastResponse,
  extra: Record<string, unknown> = {}
): Promise<string> {
  const noaa = { getStations: vi.fn(), getLatestObservation: vi.fn() };
  const openMeteo = {
    getCurrentConditions: vi.fn().mockResolvedValue(response),
    getWeatherDescription: vi.fn((code: number) => `TESTWX-${code}`),
  };
  const result = await handleGetCurrentConditions(
    { ...SYDNEY, include_fire_weather: true, ...extra },
    noaa as unknown as NOAAService,
    openMeteo as unknown as OpenMeteoService,
    { isAvailable: vi.fn().mockReturnValue(false) } as unknown as NCEIService,
    {} as unknown as LocationStore,
    {} as unknown as GeocodingService
  );
  expect(noaa.getStations).not.toHaveBeenCalled();
  expect(openMeteo.getCurrentConditions).toHaveBeenCalledTimes(1);
  const text = result.content.map((b) => b.text).join('\n');
  const start = text.indexOf('\n## Fire Weather\n');
  if (start === -1) {
    throw new Error(`No Fire Weather section in:\n${text}`);
  }
  const rest = text.slice(start + 1);
  const ends = [rest.indexOf('\n## ', 1), rest.indexOf('\n---\n')].filter((i) => i !== -1);
  return ends.length > 0 ? rest.slice(0, Math.min(...ends)) : rest;
}

const MISSING_INPUTS: Array<[string, Record<string, unknown>]> = [
  ['temperature', { temperature_2m: null }],
  ['humidity', { relative_humidity_2m: null }],
  ['wind', { wind_speed_10m: null }],
];

const DRYNESS_CASES: Array<[string, Record<string, unknown>, string]> = [
  [
    'VPD only',
    { vapour_pressure_deficit: 3.7, soil_moisture_0_to_1cm: null, soil_moisture_1_to_3cm: null },
    `${VPD_LINE}\n`,
  ],
  [
    'soil only',
    { vapour_pressure_deficit: null, soil_moisture_0_to_1cm: 0.18, soil_moisture_1_to_3cm: 0.18 },
    `${SOIL_LINE}\n`,
  ],
  [
    'both',
    { vapour_pressure_deficit: 3.7, soil_moisture_0_to_1cm: 0.18, soil_moisture_1_to_3cm: 0.18 },
    `${VPD_LINE}\n${SOIL_LINE}\n`,
  ],
  [
    'water cell',
    { vapour_pressure_deficit: 3.7, soil_moisture_0_to_1cm: 0, soil_moisture_1_to_3cm: 0 },
    `${VPD_LINE}\n${WATER_LINE}\n`,
  ],
  // A zero as the only present value: a falsy-zero guard would drop it (diff review gemini-m1).
  [
    'zero VPD only (saturated air)',
    { vapour_pressure_deficit: 0, soil_moisture_0_to_1cm: null, soil_moisture_1_to_3cm: null },
    '- **Vapour-pressure deficit:** 0.0 kPa (low drying power)\n',
  ],
  [
    'water cell with no VPD',
    { vapour_pressure_deficit: null, soil_moisture_0_to_1cm: 0, soil_moisture_1_to_3cm: 0 },
    `${WATER_LINE}\n`,
  ],
];

describe('Open-Meteo fire weather with no usable Fosberg index', () => {
  for (const [inputName, input] of MISSING_INPUTS) {
    for (const [drynessName, dryness, lines] of DRYNESS_CASES) {
      it(`${inputName} null with ${drynessName}: states the index is unavailable, keeps the dryness lines`, async () => {
        const section = await fireWeather(buildResponse(dryness, input));
        expect(section).toBe(
          `## Fire Weather\n\n${NEW_LINE}\n\n**Dryness context:**\n${lines}\n${FOOTER}\n`
        );
      });
    }

    it(`${inputName} null with null dryness: the one unavailable line, no footer`, async () => {
      const section = await fireWeather(
        buildResponse(
          { vapour_pressure_deficit: null, soil_moisture_0_to_1cm: null, soil_moisture_1_to_3cm: null },
          input
        )
      );
      expect(section).toBe(`## Fire Weather\n\n${OLD_LINE}\n`);
    });
  }

  it('keys absent (the 400-retry shape): the one unavailable line', async () => {
    const response = buildResponse({}, { relative_humidity_2m: null });
    const current = response.current as unknown as Record<string, unknown>;
    delete current['vapour_pressure_deficit'];
    delete current['soil_moisture_0_to_1cm'];
    delete current['soil_moisture_1_to_3cm'];
    const section = await fireWeather(response);
    expect(section).toBe(`## Fire Weather\n\n${OLD_LINE}\n`);
  });

  it('NaN dryness values with a null input: the one unavailable line', async () => {
    const section = await fireWeather(
      buildResponse(
        { vapour_pressure_deficit: NaN, soil_moisture_0_to_1cm: NaN, soil_moisture_1_to_3cm: NaN },
        { relative_humidity_2m: null }
      )
    );
    expect(section).toBe(`## Fire Weather\n\n${OLD_LINE}\n`);
  });

  it('infinite wind with both dryness values: the new section', async () => {
    const section = await fireWeather(
      buildResponse(
        { vapour_pressure_deficit: 3.7, soil_moisture_0_to_1cm: 0.18, soil_moisture_1_to_3cm: 0.18 },
        { wind_speed_10m: Infinity }
      )
    );
    expect(section).toBe(
      `## Fire Weather\n\n${NEW_LINE}\n\n**Dryness context:**\n${VPD_LINE}\n${SOIL_LINE}\n\n${FOOTER}\n`
    );
  });

  it('finite inputs that compute NaN (humidity 150, wind 1e200): the new section', async () => {
    const section = await fireWeather(
      buildResponse(
        { vapour_pressure_deficit: 3.7, soil_moisture_0_to_1cm: 0.18, soil_moisture_1_to_3cm: 0.18 },
        { relative_humidity_2m: 150, wind_speed_10m: 1e200 }
      ),
      { units: 'imperial' }
    );
    expect(section).toBe(
      `## Fire Weather\n\n${NEW_LINE}\n\n**Dryness context:**\n${VPD_LINE}\n${SOIL_LINE}\n\n${FOOTER}\n`
    );
  });

  it('metric units with null humidity and both values: the same section text', async () => {
    const section = await fireWeather(
      buildResponse(
        { vapour_pressure_deficit: 3.7, soil_moisture_0_to_1cm: 0.18, soil_moisture_1_to_3cm: 0.18 },
        { relative_humidity_2m: null }
      ),
      { units: 'metric' }
    );
    expect(section).toBe(
      `## Fire Weather\n\n${NEW_LINE}\n\n**Dryness context:**\n${VPD_LINE}\n${SOIL_LINE}\n\n${FOOTER}\n`
    );
  });

  it('control: index present with both values renders the unchanged section', async () => {
    const section = await fireWeather(
      buildResponse({
        vapour_pressure_deficit: 3.7,
        soil_moisture_0_to_1cm: 0.18,
        soil_moisture_1_to_3cm: 0.18,
      })
    );
    expect(section).toBe(
      '## Fire Weather\n\n' +
        '**🟢 Fosberg Fire Weather Index:** 16 (Low)\n' +
        'Computed from current temperature, humidity, and sustained wind. Higher values mean faster potential fire spread in fine fuels.\n\n' +
        `**Dryness context:**\n${VPD_LINE}\n${SOIL_LINE}\n\n${FOOTER}\n`
    );
  });
});
