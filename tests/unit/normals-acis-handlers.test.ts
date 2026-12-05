/**
 * T4: the five handler paths hand the ACIS service to the normals section.
 *
 * Driven through the real handlers (G45). Each path, at a US point with
 * `include_normals`, renders the `**Normals station:**` line from an ACIS fake and
 * calls its two normals methods once; at a non-US point the fake is never touched.
 * The contract is pinned (line present, method called), never an argument position (G93).
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import { parseNormalsStationList, parseNormalsTable } from '../../src/utils/acisNormals.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { AcisService } from '../../src/services/acis.js';
import type { AviationWeatherService } from '../../src/services/aviationWeather.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { OpenMeteoForecastResponse } from '../../src/types/openmeteo.js';
import type { ForecastPeriod } from '../../src/types/noaa.js';
import type { MetarObservation } from '../../src/types/aviationWeather.js';

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8'));
const STATIONS = parseNormalsStationList(fixture('acis-multistn-boulder-normals.json'));
const TABLE = parseNormalsTable(fixture('acis-stndata-boulder-normals-2024.json'));

/** Beside the BOULDER station. */
const BOULDER = { latitude: 40.015, longitude: -105.27 };
const LONDON = { latitude: 51.5074, longitude: -0.1278 };
const STATION_LINE = '**Normals station:** BOULDER';

const OBSERVED_ISO = '2024-07-14T18:00:00Z';
const OBSERVED_MS = Date.parse(OBSERVED_ISO);

afterEach(() => {
  vi.useRealTimers();
});

function pinClock(): void {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(OBSERVED_MS + 20 * 60000));
}

function textOf(result: { content: Array<{ type: string; text: string }> }): string {
  return result.content.map(b => b.text).join('\n');
}

function buildAcisFake() {
  return {
    findRecordsStation: vi.fn().mockRejectedValue(new Error('records not under test')),
    getDailyRecords: vi.fn().mockRejectedValue(new Error('records not under test')),
    findNormalsStations: vi.fn().mockResolvedValue(STATIONS),
    getNormalsTable: vi.fn().mockResolvedValue(TABLE),
  };
}

function buildOpenMeteoFake(extra: Record<string, unknown> = {}) {
  return {
    getWeatherDescription: vi.fn((code: number) => `TESTWX-${code}`),
    getClimateNormals: vi.fn().mockResolvedValue({
      tempHigh: 70, tempLow: 50, precipitation: 0.1, source: 'Open-Meteo', month: 7, day: 14,
    }),
    ...extra,
  };
}

const nceiFake = { isAvailable: vi.fn().mockReturnValue(false) };
const store = {} as unknown as LocationStore;
const geocoder = {} as unknown as GeocodingService;

function buildMetar(point: { latitude: number; longitude: number }): MetarObservation {
  return {
    icaoId: 'KBDU', name: 'Boulder', lat: point.latitude + 0.01, lon: point.longitude + 0.01, elev: 1600,
    obsTime: Math.round(OBSERVED_MS / 1000), reportTime: OBSERVED_ISO, receiptTime: OBSERVED_ISO,
    rawOb: 'METAR KBDU 141800Z 19006KT 10SM FEW250 20/10 A3000', metarType: 'METAR', qcField: 0,
    temp: 20, dewp: 10, wdir: 190, wspd: 6, altim: 1015, visib: 10,
    clouds: [{ cover: 'FEW', base: 25000 }], fltCat: 'VFR',
  } as MetarObservation;
}

async function metar(point: typeof BOULDER, acis: ReturnType<typeof buildAcisFake>) {
  const aviation = { getMetarsInBoundingBox: vi.fn().mockResolvedValue([buildMetar(point)]) };
  const result = await handleGetCurrentConditions(
    { ...point, source: 'metar', include_normals: true },
    {} as unknown as NOAAService,
    buildOpenMeteoFake() as unknown as OpenMeteoService,
    nceiFake as unknown as NCEIService,
    store, geocoder,
    acis as unknown as AcisService,
    aviation as unknown as AviationWeatherService
  );
  return textOf(result);
}

async function noaaCurrent(point: typeof BOULDER, acis: ReturnType<typeof buildAcisFake>) {
  const noaa = {
    getStations: vi.fn().mockResolvedValue({
      type: 'FeatureCollection',
      features: [{
        properties: {
          '@id': 'https://api.weather.gov/stations/KBDU',
          elevation: { unitCode: 'wmoUnit:m', value: 1600 },
          stationIdentifier: 'KBDU', name: 'Boulder', timeZone: 'America/Denver',
        },
      }],
    }),
    getLatestObservation: vi.fn().mockResolvedValue({
      properties: {
        '@id': `https://api.weather.gov/stations/KBDU/observations/${OBSERVED_ISO}`,
        elevation: { unitCode: 'wmoUnit:m', value: 1600 },
        station: 'https://api.weather.gov/stations/KBDU',
        timestamp: '2024-07-14T18:00:00+00:00',
        textDescription: 'Clear',
        temperature: { unitCode: 'wmoUnit:degC', value: 20 },
        dewpoint: { unitCode: 'wmoUnit:degC', value: 10 },
        windDirection: { unitCode: 'wmoUnit:degree_(angle)', value: 270 },
        windSpeed: { unitCode: 'wmoUnit:km_h-1', value: 10 },
        relativeHumidity: { unitCode: 'wmoUnit:percent', value: 50 },
      },
    }),
    getGridpointDataByCoordinates: vi.fn().mockRejectedValue(new Error('not requested')),
  };
  const result = await handleGetCurrentConditions(
    { ...point, source: 'noaa', include_normals: true },
    noaa as unknown as NOAAService,
    buildOpenMeteoFake() as unknown as OpenMeteoService,
    nceiFake as unknown as NCEIService,
    store, geocoder,
    acis as unknown as AcisService
  );
  return textOf(result);
}

function buildOmResponse(time: string, daily: string): OpenMeteoForecastResponse {
  return {
    latitude: 40.01, longitude: -105.27, generationtime_ms: 0.1, utc_offset_seconds: -21600,
    timezone: 'America/Denver', timezone_abbreviation: 'MDT', elevation: 1600,
    current: {
      time, interval: 900, temperature_2m: 70, relative_humidity_2m: 55, apparent_temperature: 70,
      dew_point_2m: 50, is_day: 1, precipitation: 0, rain: 0, showers: 0, snowfall: 0,
      weather_code: 3, cloud_cover: 40, pressure_msl: 1012, wind_speed_10m: 10,
      wind_direction_10m: 200, wind_gusts_10m: 10,
    },
    daily: { time: [daily, '2024-07-15'], temperature_2m_max: [80, 81], temperature_2m_min: [50, 51] },
  } as OpenMeteoForecastResponse;
}

async function openMeteoCurrent(point: typeof BOULDER, acis: ReturnType<typeof buildAcisFake>) {
  const om = buildOpenMeteoFake({
    getCurrentConditions: vi.fn().mockResolvedValue(buildOmResponse('2024-07-14T12:00', '2024-07-14')),
  });
  const result = await handleGetCurrentConditions(
    { ...point, source: 'openmeteo', include_normals: true },
    {} as unknown as NOAAService,
    om as unknown as OpenMeteoService,
    nceiFake as unknown as NCEIService,
    store, geocoder,
    acis as unknown as AcisService
  );
  return textOf(result);
}

function buildPeriod(): ForecastPeriod {
  return {
    number: 1, name: 'Today',
    startTime: '2024-07-14T06:00:00-06:00', endTime: '2024-07-14T18:00:00-06:00',
    isDaytime: true, temperature: 80, temperatureUnit: 'F', temperatureTrend: null,
    probabilityOfPrecipitation: { unitCode: 'wmoUnit:percent', value: null },
    dewpoint: { unitCode: 'wmoUnit:degC', value: 10 },
    relativeHumidity: { unitCode: 'wmoUnit:percent', value: 50 },
    windSpeed: '5 mph', windDirection: 'N', icon: '', shortForecast: 'Clear', detailedForecast: 'Clear.',
  } as ForecastPeriod;
}

async function noaaForecast(point: typeof BOULDER, acis: ReturnType<typeof buildAcisFake>) {
  const forecast = {
    properties: {
      units: 'us', forecastGenerator: 'test',
      generatedAt: '2024-07-14T06:00:00-06:00', updateTime: '2024-07-14T06:00:00-06:00',
      validTimes: '2024-07-14T06:00:00-06:00/P7D',
      elevation: { unitCode: 'wmoUnit:m', value: 10 },
      periods: [buildPeriod()],
    },
  };
  const noaa = {
    getPointData: vi.fn().mockResolvedValue({
      properties: { gridId: 'BOU', gridX: 1, gridY: 1, timeZone: 'America/Denver' },
    }),
    getForecast: vi.fn().mockResolvedValue(forecast),
    getHourlyForecast: vi.fn().mockResolvedValue(forecast),
    getGridpointData: vi.fn().mockRejectedValue(new Error('not needed')),
    getGridpointDataByCoordinates: vi.fn().mockRejectedValue(new Error('not needed')),
  };
  const result = await handleGetForecast(
    { ...point, source: 'noaa', include_normals: true },
    noaa as unknown as NOAAService,
    buildOpenMeteoFake() as unknown as OpenMeteoService,
    store, geocoder,
    nceiFake as unknown as NCEIService,
    acis as unknown as AcisService
  );
  return textOf(result);
}

async function openMeteoForecast(point: typeof BOULDER, acis: ReturnType<typeof buildAcisFake>) {
  const om = buildOpenMeteoFake({
    getForecast: vi.fn().mockResolvedValue(buildOmResponse('2024-07-14T12:00', '2024-07-14')),
  });
  const result = await handleGetForecast(
    { ...point, source: 'openmeteo', include_normals: true },
    {} as unknown as NOAAService,
    om as unknown as OpenMeteoService,
    store, geocoder,
    nceiFake as unknown as NCEIService,
    acis as unknown as AcisService
  );
  return textOf(result);
}

const PATHS = [
  ['get_forecast NOAA', noaaForecast],
  ['get_forecast Open-Meteo', openMeteoForecast],
  ['get_current_conditions NOAA', noaaCurrent],
  ['get_current_conditions Open-Meteo', openMeteoCurrent],
  ['get_current_conditions METAR', metar],
] as const;

describe.each(PATHS)('%s', (_name, run) => {
  it('renders the ACIS station line at a US point and calls the normals methods once', async () => {
    pinClock();
    const acis = buildAcisFake();
    const text = await run(BOULDER, acis);
    expect(text).toContain(STATION_LINE);
    expect(text).toContain('via RCC ACIS');
    expect(acis.findNormalsStations).toHaveBeenCalledTimes(1);
    expect(acis.getNormalsTable).toHaveBeenCalledTimes(1);
  });

  it('never calls the ACIS normals methods at a non-US point', async () => {
    pinClock();
    const acis = buildAcisFake();
    const text = await run(LONDON, acis);
    expect(text).not.toContain(STATION_LINE);
    expect(acis.findNormalsStations).not.toHaveBeenCalled();
    expect(acis.getNormalsTable).not.toHaveBeenCalled();
  });
});
