/**
 * Heat-stress (WBGT) caveat qualified at night and under an overcast sky —
 * both render paths plus get_weather_summary.
 *
 * Design: .devdocs plan-wbgt-sun-qualifier.md (Dan, 2026-11-28: keep the
 * computed band, qualify the caveat). The band, number and action clause never
 * change; only the italic caveat is selected. An unknown signal renders the
 * unchanged caveat.
 *
 * Fixture patterns are copied (not imported) from thermal-stress-handler.test.ts
 * (NOAA) and current-conditions-global.test.ts (Open-Meteo). The Open-Meteo
 * builder takes `is_day` and `cloud_cover` with no defaults (G95); an absent
 * value is built by deleting the key. Fixture values pair what the live
 * upstreams produce together (G48).
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { isSunUp } from '../../src/utils/astronomy.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { ObservationResponse, StationCollectionResponse } from '../../src/types/noaa.js';
import type { OpenMeteoForecastResponse } from '../../src/types/openmeteo.js';

// ---------------------------------------------------------------------------
// The whole heat line, pinned (G65, G96)
// ---------------------------------------------------------------------------

const FULL_SUN =
  '*Estimated from temperature and humidity assuming full sun; thresholds vary with acclimatization.*';
const NIGHT =
  '*Estimated from temperature and humidity assuming full sun, but the sun was down at observation time, so actual heat stress is likely lower than estimated. Thresholds vary with acclimatization.*';
const OVERCAST =
  '*Estimated from temperature and humidity assuming full sun, but the sky was overcast at observation time, so actual heat stress is likely lower than estimated. Thresholds vary with acclimatization.*';

const EXTREME_HEAD_F =
  '🥵 **Heat stress (Extreme):** estimated WBGT 96°F — outdoor exertion is dangerous; rest often, hydrate, and seek shade.';
const EXTREME_HEAD_C =
  '🥵 **Heat stress (Extreme):** estimated WBGT 36°C — outdoor exertion is dangerous; rest often, hydrate, and seek shade.';

function heatLine(text: string): string {
  const line = text.split('\n').find(l => l.startsWith('🥵'));
  if (line === undefined) {
    throw new Error(`no heat-stress line rendered:\n${text}`);
  }
  return line;
}

function textOf(result: { content: Array<{ type: string; text: string }> }): string {
  return result.content.map(b => b.text).join('\n');
}

// ---------------------------------------------------------------------------
// NOAA path — New Orleans (inside the US routing boxes)
// ---------------------------------------------------------------------------

const NOLA = { latitude: 29.95, longitude: -90.07 };
const NOLA_NIGHT = '2026-08-18T03:45:00Z'; // 22:45 CDT
const NOLA_DAY = '2026-08-18T18:00:00Z'; // 13:00 CDT
const BASE = { unitCode: 'wmoUnit:m', value: 1500 };

function buildObservation(timestamp: unknown, overrides: Record<string, unknown> = {}): ObservationResponse {
  return {
    properties: {
      '@id': 'https://api.weather.gov/stations/KMSY/observations/latest',
      '@type': 'wx:ObservationStation',
      elevation: { unitCode: 'wmoUnit:m', value: 1 },
      station: 'https://api.weather.gov/stations/KMSY',
      timestamp,
      textDescription: 'Clear',
      // 90 °F, 70 % RH -> WBGT 95.74 °F -> 96 °F, Extreme (as the locks use).
      temperature: { unitCode: 'wmoUnit:degF', value: 90 },
      dewpoint: { unitCode: 'wmoUnit:degF', value: 79 },
      windDirection: { unitCode: 'wmoUnit:degree_(angle)', value: 180 },
      windSpeed: { unitCode: 'wmoUnit:km_h-1', value: 10 },
      relativeHumidity: { unitCode: 'wmoUnit:percent', value: 70 },
      ...overrides,
    },
  } as unknown as ObservationResponse;
}

function buildStations(): StationCollectionResponse {
  return {
    type: 'FeatureCollection',
    features: [
      {
        properties: {
          '@id': 'https://api.weather.gov/stations/KMSY',
          '@type': 'wx:ObservationStation',
          elevation: { unitCode: 'wmoUnit:m', value: 1 },
          stationIdentifier: 'KMSY',
          name: 'New Orleans Intl',
          timeZone: 'America/Chicago',
        },
      },
    ] as unknown as StationCollectionResponse['features'],
  };
}

async function callNoaa(
  observation: ObservationResponse,
  systemTime: string,
  units: 'imperial' | 'metric' = 'imperial'
): Promise<string> {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(systemTime));
  const noaa = {
    getStations: vi.fn().mockResolvedValue(buildStations()),
    getLatestObservation: vi.fn().mockResolvedValue(observation),
    getGridpointDataByCoordinates: vi.fn().mockResolvedValue({ properties: {} }),
  };
  const openMeteo = {
    getCurrentConditions: vi.fn(),
    getWeatherDescription: vi.fn((code: number) => `TESTWX-${code}`),
  };
  const result = await handleGetCurrentConditions(
    { ...NOLA, units },
    noaa as unknown as NOAAService,
    openMeteo as unknown as OpenMeteoService,
    { isAvailable: vi.fn().mockReturnValue(false) } as unknown as NCEIService,
    {} as unknown as LocationStore,
    {} as unknown as GeocodingService
  );
  return textOf(result);
}

/** System time ten minutes after an ISO instant (keeps the observation fresh). */
function tenMinAfter(iso: string): string {
  return new Date(Date.parse(iso) + 10 * 60_000).toISOString();
}

afterEach(() => {
  vi.useRealTimers();
});

describe('WBGT caveat — NOAA path', () => {
  it('1. names night for an observation taken after sunset (imperial and metric)', async () => {
    const obs = buildObservation(NOLA_NIGHT);
    expect(heatLine(await callNoaa(obs, tenMinAfter(NOLA_NIGHT)))).toBe(`${EXTREME_HEAD_F} ${NIGHT}`);
    expect(heatLine(await callNoaa(obs, tenMinAfter(NOLA_NIGHT), 'metric'))).toBe(`${EXTREME_HEAD_C} ${NIGHT}`);
  });

  it('2. decides night at the observation time, not the clock', async () => {
    const observed = '2026-08-18T10:00:00Z'; // 05:00 CDT, before sunrise
    const clock = '2026-08-18T12:30:00Z'; // 07:30 CDT, sun up
    // Positive control: the fixture cannot pass vacuously.
    expect(isSunUp(NOLA.latitude, NOLA.longitude, new Date(observed))).toBe(false);
    expect(isSunUp(NOLA.latitude, NOLA.longitude, new Date(clock))).toBe(true);
    const text = await callNoaa(buildObservation(observed), clock);
    expect(heatLine(text)).toBe(`${EXTREME_HEAD_F} ${NIGHT}`);
  });

  it('3. names overcast by day when any layer is OVC', async () => {
    const obs = buildObservation(NOLA_DAY, {
      cloudLayers: [
        { base: BASE, amount: 'BKN' },
        { base: BASE, amount: 'OVC' },
      ],
    });
    expect(heatLine(await callNoaa(obs, tenMinAfter(NOLA_DAY)))).toBe(`${EXTREME_HEAD_F} ${OVERCAST}`);
  });

  it('4. does not treat BKN as overcast', async () => {
    const obs = buildObservation(NOLA_DAY, { cloudLayers: [{ base: BASE, amount: 'BKN' }] });
    expect(heatLine(await callNoaa(obs, tenMinAfter(NOLA_DAY)))).toBe(`${EXTREME_HEAD_F} ${FULL_SUN}`);
  });

  it('5. night wins over overcast', async () => {
    const obs = buildObservation(NOLA_NIGHT, { cloudLayers: [{ base: BASE, amount: 'OVC' }] });
    expect(heatLine(await callNoaa(obs, tenMinAfter(NOLA_NIGHT)))).toBe(`${EXTREME_HEAD_F} ${NIGHT}`);
  });

  it.each([
    ['cloudLayers absent', NOLA_DAY, {}],
    ['cloudLayers empty', NOLA_DAY, { cloudLayers: [] }],
    ['cloudLayers with blank amount', NOLA_DAY, { cloudLayers: [{ base: BASE, amount: '' }] }],
    ['unparseable timestamp, no layers', 'not-a-date', {}],
  ])('6. unknowns render the unchanged caveat by day: %s', async (_name, timestamp, overrides) => {
    const text = await callNoaa(buildObservation(timestamp, overrides), tenMinAfter(NOLA_DAY));
    expect(heatLine(text)).toBe(`${EXTREME_HEAD_F} ${FULL_SUN}`);
  });

  it('6b. an unparseable timestamp with an OVC layer still names overcast (unknown sun × known sky)', async () => {
    const obs = buildObservation('not-a-date', { cloudLayers: [{ base: BASE, amount: 'OVC' }] });
    expect(heatLine(await callNoaa(obs, tenMinAfter(NOLA_DAY)))).toBe(`${EXTREME_HEAD_F} ${OVERCAST}`);
  });
});

// ---------------------------------------------------------------------------
// Open-Meteo path — Singapore (outside the US routing boxes)
// ---------------------------------------------------------------------------

const SINGAPORE = { latitude: 1.29, longitude: 103.85 };

type Maybe = number | null | 'absent';

function buildOpenMeteo(
  isDay: Maybe,
  cloudCover: Maybe,
  weatherCode: number,
  temperature: number
): OpenMeteoForecastResponse {
  const current: Record<string, unknown> = {
    time: '2026-11-29T02:45',
    interval: 900,
    temperature_2m: temperature,
    relative_humidity_2m: 70,
    apparent_temperature: temperature,
    dew_point_2m: temperature - 5,
    is_day: isDay,
    precipitation: 0,
    rain: 0,
    showers: 0,
    snowfall: 0,
    weather_code: weatherCode,
    cloud_cover: cloudCover,
    pressure_msl: 1010,
    wind_speed_10m: 5,
    wind_direction_10m: 200,
    wind_gusts_10m: 5,
  };
  if (isDay === 'absent') delete current.is_day;
  if (cloudCover === 'absent') delete current.cloud_cover;
  return {
    latitude: 1.29,
    longitude: 103.85,
    generationtime_ms: 0.1,
    utc_offset_seconds: 28800,
    timezone: 'Asia/Singapore',
    timezone_abbreviation: 'GMT+8',
    elevation: 15,
    current_units: { time: 'iso8601', interval: 'seconds' },
    current,
    daily: {
      time: ['2026-11-29'],
      temperature_2m_max: [temperature + 2],
      temperature_2m_min: [temperature - 6],
    },
  } as unknown as OpenMeteoForecastResponse;
}

function openMeteoFakes(response: OpenMeteoForecastResponse) {
  return {
    noaa: {
      getStations: vi.fn(),
      getLatestObservation: vi.fn(),
      getGridpointDataByCoordinates: vi.fn(),
    },
    openMeteo: {
      getCurrentConditions: vi.fn().mockResolvedValue(response),
      getWeatherDescription: vi.fn((code: number) => `TESTWX-${code}`),
      getClimateNormals: vi.fn().mockResolvedValue(null),
    },
    ncei: { isAvailable: vi.fn().mockReturnValue(false) },
  };
}

/** 90 °F imperial; 32.2 °C metric (89.96 °F) — both band to WBGT 96 °F / 36 °C. */
async function callOpenMeteo(
  isDay: Maybe,
  cloudCover: Maybe,
  weatherCode: number,
  units: 'imperial' | 'metric' = 'imperial'
): Promise<string> {
  const response = buildOpenMeteo(isDay, cloudCover, weatherCode, units === 'metric' ? 32.2 : 90);
  const fakes = openMeteoFakes(response);
  const result = await handleGetCurrentConditions(
    { ...SINGAPORE, units },
    fakes.noaa as unknown as NOAAService,
    fakes.openMeteo as unknown as OpenMeteoService,
    fakes.ncei as unknown as NCEIService,
    {} as unknown as LocationStore,
    {} as unknown as GeocodingService
  );
  return textOf(result);
}

describe('WBGT caveat — Open-Meteo path', () => {
  it('7. names night when is_day is 0 (imperial and metric)', async () => {
    expect(heatLine(await callOpenMeteo(0, 88, 51))).toBe(`${EXTREME_HEAD_F} ${NIGHT}`);
    expect(heatLine(await callOpenMeteo(0, 88, 51, 'metric'))).toBe(`${EXTREME_HEAD_C} ${NIGHT}`);
  });

  it.each([
    [94, OVERCAST],
    [93, FULL_SUN],
    [100, OVERCAST],
  ])('8. overcast boundary by day: cloud_cover %i', async (cover, caveat) => {
    expect(heatLine(await callOpenMeteo(1, cover, 3))).toBe(`${EXTREME_HEAD_F} ${caveat}`);
  });

  it('9. weather_code 3 alone is not overcast', async () => {
    expect(heatLine(await callOpenMeteo(1, 40, 3))).toBe(`${EXTREME_HEAD_F} ${FULL_SUN}`);
  });

  it.each<[string, Maybe, Maybe, number, string]>([
    ['cloud_cover null by day', 1, null, 2, FULL_SUN],
    ['cloud_cover absent by day', 1, 'absent', 2, FULL_SUN],
    ['is_day null, partly cloudy', null, 40, 2, FULL_SUN],
    ['is_day absent, partly cloudy', 'absent', 40, 2, FULL_SUN],
    ['is_day null, overcast sky', null, 100, 3, OVERCAST],
  ])('10. unknowns: %s', async (_name, isDay, cover, code, caveat) => {
    expect(heatLine(await callOpenMeteo(isDay, cover, code))).toBe(`${EXTREME_HEAD_F} ${caveat}`);
  });
});

// ---------------------------------------------------------------------------
// 11. The band is untouched; 12. the summary carries it once
// ---------------------------------------------------------------------------

describe('WBGT caveat — band untouched', () => {
  it('11. the qualified line differs from the daytime-clear line only in its caveat (both paths)', async () => {
    const noaaNight = heatLine(await callNoaa(buildObservation(NOLA_NIGHT), tenMinAfter(NOLA_NIGHT)));
    const noaaDay = heatLine(await callNoaa(buildObservation(NOLA_DAY), tenMinAfter(NOLA_DAY)));
    expect(noaaNight.replace(NIGHT, FULL_SUN)).toBe(noaaDay);

    const omNight = heatLine(await callOpenMeteo(0, 88, 51));
    const omClear = heatLine(await callOpenMeteo(1, 10, 1));
    expect(omNight.replace(NIGHT, FULL_SUN)).toBe(omClear);
  });
});

describe('WBGT caveat — get_weather_summary', () => {
  it('12. renders the night caveat exactly once', async () => {
    const fakes = openMeteoFakes(buildOpenMeteo(0, 88, 51, 90));
    const result = await handleGetWeatherSummary(
      { ...SINGAPORE, units: 'imperial', include: ['current'] },
      fakes.noaa as unknown as NOAAService,
      fakes.openMeteo as unknown as OpenMeteoService,
      fakes.ncei as unknown as NCEIService,
      {} as unknown as LocationStore,
      {} as unknown as GeocodingService
    );
    const text = textOf(result);
    expect(text.split(NIGHT).length - 1).toBe(1);
  });
});
