/**
 * T3: the resolved country reaches the normals section and the records station
 * on all five render paths (design D3, D4).
 *
 * Driven through the real handlers (G45). The point is Windsor, Ontario, inside the
 * `isInUS` box, so the box never decides. The country arrives the way production
 * supplies it (G48): through `city_name` with a geocoder fake, and in one row through
 * a saved `location_name`. The contract is pinned as "the code is among the
 * arguments", never an index (G93). Helpers take the country explicitly (G95).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { clearCityGeocodeCache } from '../../src/utils/locationResolver.js';
import { DataNotFoundError } from '../../src/errors/ApiError.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { AcisService } from '../../src/services/acis.js';
import type { AviationWeatherService } from '../../src/services/aviationWeather.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { SavedLocation } from '../../src/types/savedLocations.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { OpenMeteoForecastResponse } from '../../src/types/openmeteo.js';
import type { ForecastPeriod } from '../../src/types/noaa.js';
import type { MetarObservation } from '../../src/types/aviationWeather.js';

const WINDSOR = { latitude: 42.3149, longitude: -83.0364 };

const OBSERVED_ISO = '2024-07-14T18:00:00Z';
const OBSERVED_MS = Date.parse(OBSERVED_ISO);

beforeEach(() => {
  clearCityGeocodeCache();
});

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

/** Every method resolves; the normals and records content is not under test. */
function buildAcisFake() {
  return {
    findRecordsStation: vi.fn().mockResolvedValue({ id: 'X', name: 'X', porStartYear: 1900 }),
    getDailyRecords: vi.fn().mockResolvedValue({ days: [] }),
    findNormalsStations: vi.fn().mockResolvedValue([]),
    getNormalsTable: vi.fn().mockResolvedValue({ days: [] }),
  };
}
type AcisFake = ReturnType<typeof buildAcisFake>;

function buildOpenMeteoFake(extra: Record<string, unknown> = {}) {
  return {
    getWeatherDescription: vi.fn((code: number) => `TESTWX-${code}`),
    getClimateNormals: vi.fn().mockResolvedValue({
      tempHigh: 70, tempLow: 50, precipitation: 0.1, source: 'Open-Meteo', month: 7, day: 14,
    }),
    ...extra,
  };
}

/** The line `formatNormals` renders for the Open-Meteo normals fake (`source: 'Open-Meteo'`). */
const OM_NORMALS_SOURCE = '*Source: Open-Meteo*';

const nceiFake = { isAvailable: vi.fn().mockReturnValue(false) };

/** How the place reaches the handler: its args plus the services that resolve it. */
interface Place {
  args: Record<string, unknown>;
  store: LocationStore;
  geocoder: GeocodingService;
}

const NO_STORE = {} as unknown as LocationStore;
const NO_GEOCODER = {} as unknown as GeocodingService;

/** A named place the geocoder resolves to `code`; each row names its own city (G189). */
function cityPlace(city: string, code: string): Place {
  return {
    args: { city_name: city },
    store: NO_STORE,
    geocoder: {
      geocode: vi.fn(() =>
        Promise.resolve([{ ...WINDSOR, display_name: 'Test Place', country_code: code }])),
    } as unknown as GeocodingService,
  };
}

function coordsPlace(): Place {
  return { args: { ...WINDSOR }, store: NO_STORE, geocoder: NO_GEOCODER };
}

function savedPlace(code: string): Place {
  const locations: Record<string, SavedLocation> = {
    windsor: {
      name: 'Windsor, ON',
      ...WINDSOR,
      country_code: code,
      saved_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
    } as SavedLocation,
  };
  return {
    args: { location_name: 'windsor' },
    store: {
      get: (alias: string) => locations[alias.toLowerCase().trim()],
      getAll: () => locations,
    } as unknown as LocationStore,
    geocoder: NO_GEOCODER,
  };
}

function buildMetar(): MetarObservation {
  return {
    icaoId: 'CYQG', name: 'Windsor', lat: WINDSOR.latitude + 0.01, lon: WINDSOR.longitude + 0.01, elev: 190,
    obsTime: Math.round(OBSERVED_MS / 1000), reportTime: OBSERVED_ISO, receiptTime: OBSERVED_ISO,
    rawOb: 'METAR CYQG 141800Z 19006KT 10SM FEW250 20/10 A3000', metarType: 'METAR', qcField: 0,
    temp: 20, dewp: 10, wdir: 190, wspd: 6, altim: 1015, visib: 10,
    clouds: [{ cover: 'FEW', base: 25000 }], fltCat: 'VFR',
  } as MetarObservation;
}

function buildOmResponse(time: string, daily: string): OpenMeteoForecastResponse {
  return {
    latitude: WINDSOR.latitude, longitude: WINDSOR.longitude, generationtime_ms: 0.1, utc_offset_seconds: -14400,
    timezone: 'America/Toronto', timezone_abbreviation: 'EDT', elevation: 190,
    current: {
      time, interval: 900, temperature_2m: 70, relative_humidity_2m: 55, apparent_temperature: 70,
      dew_point_2m: 50, is_day: 1, precipitation: 0, rain: 0, showers: 0, snowfall: 0,
      weather_code: 3, cloud_cover: 40, pressure_msl: 1012, wind_speed_10m: 10,
      wind_direction_10m: 200, wind_gusts_10m: 10,
    },
    daily: { time: [daily, '2024-07-15'], temperature_2m_max: [80, 81], temperature_2m_min: [50, 51] },
  } as OpenMeteoForecastResponse;
}

function buildPeriod(): ForecastPeriod {
  return {
    number: 1, name: 'Today',
    startTime: '2024-07-14T06:00:00-04:00', endTime: '2024-07-14T18:00:00-04:00',
    isDaytime: true, temperature: 80, temperatureUnit: 'F', temperatureTrend: null,
    probabilityOfPrecipitation: { unitCode: 'wmoUnit:percent', value: null },
    dewpoint: { unitCode: 'wmoUnit:degC', value: 10 },
    relativeHumidity: { unitCode: 'wmoUnit:percent', value: 50 },
    windSpeed: '5 mph', windDirection: 'N', icon: '', shortForecast: 'Clear', detailedForecast: 'Clear.',
  } as ForecastPeriod;
}

function buildNoaaStations() {
  return {
    type: 'FeatureCollection',
    features: [{
      properties: {
        '@id': 'https://api.weather.gov/stations/KDTW',
        elevation: { unitCode: 'wmoUnit:m', value: 190 },
        stationIdentifier: 'KDTW', name: 'Detroit', timeZone: 'America/Detroit',
      },
    }],
  };
}

function buildNoaaCurrentFake(stations: unknown) {
  return {
    getStations: stations,
    getLatestObservation: vi.fn().mockResolvedValue({
      properties: {
        '@id': `https://api.weather.gov/stations/KDTW/observations/${OBSERVED_ISO}`,
        elevation: { unitCode: 'wmoUnit:m', value: 190 },
        station: 'https://api.weather.gov/stations/KDTW',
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
}

type OmFake = ReturnType<typeof buildOpenMeteoFake>;
type RunResult = { text: string; om: OmFake };
type Runner = (place: Place, acis: AcisFake) => Promise<RunResult>;

const metar: Runner = async (place, acis) => {
  const om = buildOpenMeteoFake();
  const aviation = { getMetarsInBoundingBox: vi.fn().mockResolvedValue([buildMetar()]) };
  const result = await handleGetCurrentConditions(
    { ...place.args, source: 'metar', include_normals: true },
    {} as unknown as NOAAService,
    om as unknown as OpenMeteoService,
    nceiFake as unknown as NCEIService,
    place.store, place.geocoder,
    acis as unknown as AcisService,
    aviation as unknown as AviationWeatherService
  );
  return { text: textOf(result), om };
};

const noaaCurrent: Runner = async (place, acis) => {
  const om = buildOpenMeteoFake();
  const noaa = buildNoaaCurrentFake(vi.fn().mockResolvedValue(buildNoaaStations()));
  const result = await handleGetCurrentConditions(
    { ...place.args, source: 'noaa', include_normals: true },
    noaa as unknown as NOAAService,
    om as unknown as OpenMeteoService,
    nceiFake as unknown as NCEIService,
    place.store, place.geocoder,
    acis as unknown as AcisService
  );
  return { text: textOf(result), om };
};

const openMeteoCurrent: Runner = async (place, acis) => {
  const om = buildOpenMeteoFake({
    getCurrentConditions: vi.fn().mockResolvedValue(buildOmResponse('2024-07-14T12:00', '2024-07-14')),
  });
  const result = await handleGetCurrentConditions(
    { ...place.args, source: 'openmeteo', include_normals: true },
    {} as unknown as NOAAService,
    om as unknown as OpenMeteoService,
    nceiFake as unknown as NCEIService,
    place.store, place.geocoder,
    acis as unknown as AcisService
  );
  return { text: textOf(result), om };
};

/** `source: 'auto'` with NOAA refusing the point: the `:299` Open-Meteo fallback arm. */
const noaaRejectCurrent: Runner = async (place, acis) => {
  const noaa = buildNoaaCurrentFake(
    vi.fn().mockRejectedValue(new DataNotFoundError('NOAA', 'Unable to provide data for requested point'))
  );
  const om = buildOpenMeteoFake({
    getCurrentConditions: vi.fn().mockResolvedValue(buildOmResponse('2024-07-14T12:00', '2024-07-14')),
  });
  const result = await handleGetCurrentConditions(
    { ...place.args, source: 'auto', include_normals: true },
    noaa as unknown as NOAAService,
    om as unknown as OpenMeteoService,
    nceiFake as unknown as NCEIService,
    place.store, place.geocoder,
    acis as unknown as AcisService
  );
  return { text: textOf(result), om };
};

function buildNoaaForecastFake(pointData: unknown) {
  const forecast = {
    properties: {
      units: 'us', forecastGenerator: 'test',
      generatedAt: '2024-07-14T06:00:00-04:00', updateTime: '2024-07-14T06:00:00-04:00',
      validTimes: '2024-07-14T06:00:00-04:00/P7D',
      elevation: { unitCode: 'wmoUnit:m', value: 10 },
      periods: [buildPeriod()],
    },
  };
  return {
    getPointData: pointData,
    getForecast: vi.fn().mockResolvedValue(forecast),
    getHourlyForecast: vi.fn().mockResolvedValue(forecast),
    getGridpointData: vi.fn().mockRejectedValue(new Error('not needed')),
    getGridpointDataByCoordinates: vi.fn().mockRejectedValue(new Error('not needed')),
  };
}

/** `source: 'auto'` at a US-box point: NOAA serves it. */
const noaaForecast: Runner = async (place, acis) => {
  const om = buildOpenMeteoFake();
  const noaa = buildNoaaForecastFake(vi.fn().mockResolvedValue({
    properties: { gridId: 'DTX', gridX: 1, gridY: 1, timeZone: 'America/Detroit' },
  }));
  const result = await handleGetForecast(
    { ...place.args, source: 'auto', include_normals: true },
    noaa as unknown as NOAAService,
    om as unknown as OpenMeteoService,
    place.store, place.geocoder,
    nceiFake as unknown as NCEIService,
    acis as unknown as AcisService
  );
  return { text: textOf(result), om };
};

const openMeteoForecast: Runner = async (place, acis) => {
  const om = buildOpenMeteoFake({
    getForecast: vi.fn().mockResolvedValue(buildOmResponse('2024-07-14T12:00', '2024-07-14')),
  });
  const result = await handleGetForecast(
    { ...place.args, source: 'openmeteo', include_normals: true },
    {} as unknown as NOAAService,
    om as unknown as OpenMeteoService,
    place.store, place.geocoder,
    nceiFake as unknown as NCEIService,
    acis as unknown as AcisService
  );
  return { text: textOf(result), om };
};

/** `source: 'auto'`, NOAA refusing the point (the `:790` literal in `handleGetForecast`). */
const noaaRejectForecast: Runner = async (place, acis) => {
  const noaa = buildNoaaForecastFake(
    vi.fn().mockRejectedValue(new DataNotFoundError('NOAA', 'Unable to provide data for requested point'))
  );
  const om = buildOpenMeteoFake({
    getForecast: vi.fn().mockResolvedValue(buildOmResponse('2024-07-14T12:00', '2024-07-14')),
  });
  const result = await handleGetForecast(
    { ...place.args, source: 'auto', include_normals: true },
    noaa as unknown as NOAAService,
    om as unknown as OpenMeteoService,
    place.store, place.geocoder,
    nceiFake as unknown as NCEIService,
    acis as unknown as AcisService
  );
  return { text: textOf(result), om };
};

const PATHS = [
  ['get_forecast NOAA', noaaForecast],
  ['get_forecast Open-Meteo', openMeteoForecast],
  ['get_current_conditions NOAA', noaaCurrent],
  ['get_current_conditions Open-Meteo', openMeteoCurrent],
  ['get_current_conditions METAR', metar],
] as const;

describe.each(PATHS)('%s', (name, run) => {
  const city = (code: string) => `Windsor ${name} ${code}`;

  it("'ca': Open-Meteo normals, and 'ca' reaches the records station", async () => {
    pinClock();
    const acis = buildAcisFake();
    const { text, om } = await run(cityPlace(city('ca'), 'ca'), acis);
    expect(om.getClimateNormals).toHaveBeenCalledTimes(1);
    expect(text).toContain(OM_NORMALS_SOURCE);
    expect(acis.findNormalsStations).not.toHaveBeenCalled();
    expect(acis.findRecordsStation).toHaveBeenCalledTimes(1);
    expect(acis.findRecordsStation.mock.calls[0]).toContain('ca');
  });

  it("'us': ACIS normals, and 'us' reaches the records station", async () => {
    pinClock();
    const acis = buildAcisFake();
    await run(cityPlace(city('us'), 'us'), acis);
    expect(acis.findNormalsStations).toHaveBeenCalled();
    expect(acis.findRecordsStation).toHaveBeenCalledTimes(1);
    expect(acis.findRecordsStation.mock.calls[0]).toContain('us');
  });

  it('raw coordinates: ACIS normals, and no country string reaches the records station', async () => {
    pinClock();
    const acis = buildAcisFake();
    await run(coordsPlace(), acis);
    expect(acis.findNormalsStations).toHaveBeenCalled();
    expect(acis.findRecordsStation).toHaveBeenCalledTimes(1);
    const args = acis.findRecordsStation.mock.calls[0] as unknown[];
    expect(args.some(a => typeof a === 'string')).toBe(false);
  });
});

describe('a saved location carrying country_code CA', () => {
  it("get_current_conditions Open-Meteo: 'CA' skips ACIS normals and reaches the records station", async () => {
    pinClock();
    const acis = buildAcisFake();
    const { text, om } = await openMeteoCurrent(savedPlace('CA'), acis);
    expect(om.getClimateNormals).toHaveBeenCalledTimes(1);
    expect(text).toContain(OM_NORMALS_SOURCE);
    expect(acis.findNormalsStations).not.toHaveBeenCalled();
    expect(acis.findRecordsStation).toHaveBeenCalledTimes(1);
    expect(acis.findRecordsStation.mock.calls[0]).toContainEqual(expect.stringMatching(/^ca$/i));
  });
});

describe('the Open-Meteo fallback arms after NOAA refuses the point', () => {
  it("get_current_conditions (:299 arm): 'ca' reaches ACIS", async () => {
    pinClock();
    const acis = buildAcisFake();
    const { text, om } = await noaaRejectCurrent(cityPlace('Windsor current reject ca', 'ca'), acis);
    expect(text).toContain('NOAA does not cover this location');
    expect(om.getClimateNormals).toHaveBeenCalledTimes(1);
    expect(text).toContain(OM_NORMALS_SOURCE);
    expect(acis.findNormalsStations).not.toHaveBeenCalled();
    expect(acis.findRecordsStation).toHaveBeenCalledTimes(1);
    expect(acis.findRecordsStation.mock.calls[0]).toContain('ca');
  });

  it("get_forecast (:790 literal): 'ca' reaches ACIS", async () => {
    pinClock();
    const acis = buildAcisFake();
    const { text, om } = await noaaRejectForecast(cityPlace('Windsor forecast reject ca', 'ca'), acis);
    expect(text).toContain('NOAA does not cover this location');
    expect(om.getClimateNormals).toHaveBeenCalledTimes(1);
    expect(text).toContain(OM_NORMALS_SOURCE);
    expect(acis.findNormalsStations).not.toHaveBeenCalled();
    expect(acis.findRecordsStation).toHaveBeenCalledTimes(1);
    expect(acis.findRecordsStation.mock.calls[0]).toContain('ca');
  });
});

describe('get_weather_summary (G19)', () => {
  it('forwards no include_normals: no normals section and no Open-Meteo normals request', async () => {
    pinClock();
    const place = cityPlace('Windsor summary ca', 'ca');
    const om = buildOpenMeteoFake({
      getCurrentConditions: vi.fn().mockResolvedValue(buildOmResponse('2024-07-14T12:00', '2024-07-14')),
      getForecast: vi.fn().mockResolvedValue(buildOmResponse('2024-07-14T12:00', '2024-07-14')),
    });
    const result = await handleGetWeatherSummary(
      { ...place.args, include: ['current', 'forecast'], source: 'openmeteo' },
      {} as unknown as NOAAService,
      om as unknown as OpenMeteoService,
      nceiFake as unknown as NCEIService,
      place.store,
      place.geocoder
    );
    const text = textOf(result);
    expect(text).toContain('TESTWX-3');
    expect(text).not.toContain('Normals');
    expect(om.getClimateNormals).not.toHaveBeenCalled();
  });
});
