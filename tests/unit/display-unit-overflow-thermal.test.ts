/**
 * Display-unit overflow on the thermal-stress lines and the station measurement
 * lines (plan-display-unit-overflow T5, rev 1 codex-R3).
 *
 * A value that is finite in °F can overflow on the way to the caller's unit:
 * `(f − 32) × 5` passes `Number.MAX_VALUE` when |f| is above about 3.6e307.
 * Each case drives the real handler or resolver (G45) and checks that the line
 * whose display value overflows takes its existing absent form, while the
 * neighbouring finite lines still render (asserted on their own line, G96).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { DateTime } from 'luxon';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { resolveNoaaForecastThermalStress } from '../../src/handlers/forecastThermalStress.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { AcisService } from '../../src/services/acis.js';
import type { AviationWeatherService } from '../../src/services/aviationWeather.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type {
  ForecastPeriod,
  GridpointDataSeries,
  GridpointResponse,
  ObservationResponse,
  StationCollectionResponse,
} from '../../src/types/noaa.js';
import type { BoundingBox, MetarObservation } from '../../src/types/aviationWeather.js';
import type { OpenMeteoForecastResponse } from '../../src/types/openmeteo.js';
import { METRIC_PREFERENCES } from '../../src/config/units.js';
import { logger } from '../../src/utils/logger.js';

function expectNoOverflowText(text: string): void {
  expect(text).not.toContain('Infinity');
  expect(text).not.toContain('NaN');
}

function lineOf(text: string, prefix: string): string | undefined {
  return text.split('\n').find((l) => l.startsWith(prefix));
}

// --- Current conditions, NOAA path (harness copied from thermal-stress-handler.test.ts) ---

const US_COORDS = { latitude: 38.8951, longitude: -77.0364 };
const NOW = new Date('2026-08-18T12:00:00Z');
const FRESH_TIMESTAMP = new Date(NOW.getTime() - 30 * 60_000).toISOString();

function buildObservation(overrides: Record<string, unknown> = {}): ObservationResponse {
  return {
    properties: {
      '@id': 'https://api.weather.gov/stations/KAAA/observations/2026-08-18T11:30:00+00:00',
      '@type': 'wx:ObservationStation',
      elevation: { unitCode: 'wmoUnit:m', value: 10 },
      station: 'https://api.weather.gov/stations/KAAA',
      timestamp: FRESH_TIMESTAMP,
      textDescription: 'Clear',
      temperature: { unitCode: 'wmoUnit:degF', value: 68 },
      dewpoint: { unitCode: 'wmoUnit:degF', value: 50 },
      windDirection: { unitCode: 'wmoUnit:degree_(angle)', value: 270 },
      windSpeed: { unitCode: 'wmoUnit:km_h-1', value: 10 },
      relativeHumidity: { unitCode: 'wmoUnit:percent', value: 50 },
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
          '@id': 'https://api.weather.gov/stations/KAAA',
          '@type': 'wx:ObservationStation',
          elevation: { unitCode: 'wmoUnit:m', value: 10 },
          stationIdentifier: 'KAAA',
          name: 'Alpha Field',
          timeZone: 'America/New_York',
        },
      },
    ] as unknown as StationCollectionResponse['features'],
  };
}

async function renderNoaa(observation: ObservationResponse, units: 'imperial' | 'metric'): Promise<string> {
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
    { ...US_COORDS, units },
    noaa as unknown as NOAAService,
    openMeteo as unknown as OpenMeteoService,
    { isAvailable: vi.fn().mockReturnValue(false) } as unknown as NCEIService,
    {} as unknown as LocationStore,
    {} as unknown as GeocodingService
  );
  return result.content.map((b) => b.text).join('\n');
}

/** About -1e306 °F air in about 1e14 mph wind: the computed chill is about -7e307 °F, finite. */
const OVERFLOWING_CHILL_OBS = {
  temperature: { unitCode: 'wmoUnit:degF', value: -1e306 },
  windSpeed: { unitCode: 'wmoUnit:km_h-1', value: 1.609344e14 },
};

describe('get_current_conditions (NOAA): a display value that overflows', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('metric: a computed wind chill whose °C value overflows gives no frostbite line', async () => {
    const text = await renderNoaa(buildObservation(OVERFLOWING_CHILL_OBS), 'metric');
    expect(text).not.toContain('Frostbite risk');
    expectNoOverflowText(text);
  });

  it('imperial control: the same observation renders a frostbite line', async () => {
    const text = await renderNoaa(buildObservation(OVERFLOWING_CHILL_OBS), 'imperial');
    expect(lineOf(text, '🥶 **Frostbite risk')).toBeDefined();
  });

  it('metric: a published wmoUnit:degF wind chill of -1e308 gives no Feels Like and no frostbite line', async () => {
    const obs = buildObservation({
      temperature: { unitCode: 'wmoUnit:degF', value: 10 },
      windChill: { unitCode: 'wmoUnit:degF', value: -1e308 },
    });
    const text = await renderNoaa(obs, 'metric');
    expect(lineOf(text, '**Temperature:**')).toBe('**Temperature:** -12°C');
    expect(text).not.toContain('Feels Like');
    expect(text).not.toContain('Frostbite risk');
    expectNoOverflowText(text);
  });

  it('metric: a Temperature of 1e308 wmoUnit:degF renders N/A', async () => {
    const obs = buildObservation({ temperature: { unitCode: 'wmoUnit:degF', value: 1e308 } });
    const text = await renderNoaa(obs, 'metric');
    expect(lineOf(text, '**Temperature:**')).toBe('**Temperature:** N/A');
    expect(lineOf(text, '**Dewpoint:**')).toBe('**Dewpoint:** 10°C');
    expectNoOverflowText(text);
  });

  it('metric: a heat index of 1e308 wmoUnit:degF gives no Feels Like line', async () => {
    const obs = buildObservation({
      temperature: { unitCode: 'wmoUnit:degF', value: 95 },
      heatIndex: { unitCode: 'wmoUnit:degF', value: 1e308 },
    });
    const text = await renderNoaa(obs, 'metric');
    expect(lineOf(text, '**Temperature:**')).toBe('**Temperature:** 35°C');
    expect(text).not.toContain('Feels Like');
    expectNoOverflowText(text);
  });
});

// --- Current conditions, METAR path (harness copied from derived-finiteness-thermal.test.ts) ---

const SEATTLE = { latitude: 47.6062, longitude: -122.3321 };

function metar(overrides: Partial<MetarObservation>): MetarObservation {
  const nowIso = new Date().toISOString();
  return {
    icaoId: 'KSEA',
    name: 'Seattle-Tacoma Intl',
    lat: SEATTLE.latitude + 0.01,
    lon: SEATTLE.longitude + 0.01,
    elev: 130,
    obsTime: Math.round((Date.now() - 20 * 60000) / 1000),
    reportTime: nowIso,
    receiptTime: nowIso,
    rawOb: 'METAR KSEA 131453Z',
    metarType: 'METAR',
    qcField: 0,
    temp: 20,
    dewp: 10,
    wdir: 190,
    wspd: 6,
    altim: 1015,
    slp: 1016,
    visib: 10,
    clouds: [{ cover: 'FEW', base: 25000 }],
    fltCat: 'VFR',
    ...overrides,
  } as MetarObservation;
}

async function renderMetar(obs: MetarObservation, units: 'imperial' | 'metric'): Promise<string> {
  const fn = vi.fn<(box: BoundingBox) => Promise<MetarObservation[]>>();
  fn.mockResolvedValueOnce([obs]);
  fn.mockResolvedValue([]);
  const rejecting = () => vi.fn().mockRejectedValue(new Error('not expected on the METAR path'));
  const result = await handleGetCurrentConditions(
    { ...SEATTLE, source: 'metar', units },
    { getCurrentConditions: rejecting(), getStations: rejecting(), getLatestObservation: rejecting(), getGridpointDataByCoordinates: rejecting() } as unknown as NOAAService,
    { getCurrentConditions: rejecting(), getWeatherDescription: vi.fn(() => 'x'), getClimateNormals: rejecting() } as unknown as OpenMeteoService,
    { isAvailable: vi.fn().mockReturnValue(false) } as unknown as NCEIService,
    {} as unknown as LocationStore,
    {} as unknown as GeocodingService,
    undefined as unknown as AcisService | undefined,
    { getMetarsInBoundingBox: fn } as unknown as AviationWeatherService
  );
  return result.content.map((b) => b.text).join('\n');
}

/** About -5.6e305 °C (-1e306 °F) in about 1e14 mph (8.7e13 kt): the chill is finite in °F only. */
const OVERFLOWING_CHILL_METAR = { temp: -1e306 / 1.8, dewp: null as unknown as number, wspd: 1e14 / 1.150779 };

describe('get_current_conditions (METAR): a display value that overflows', () => {
  it('metric: a computed wind chill whose °C value overflows gives no frostbite line', async () => {
    const text = await renderMetar(metar(OVERFLOWING_CHILL_METAR), 'metric');
    expect(text).not.toContain('Frostbite risk');
    expectNoOverflowText(text);
  });

  it('imperial control: the same observation renders a frostbite line', async () => {
    const text = await renderMetar(metar(OVERFLOWING_CHILL_METAR), 'imperial');
    expect(lineOf(text, '🥶 **Frostbite risk')).toBeDefined();
  });

  it('imperial: a temp of 1e308 is absent and the dew point still renders', async () => {
    const text = await renderMetar(metar({ temp: 1e308, dewp: 10 }), 'imperial');
    expect(text).not.toContain('**Temperature:**');
    expect(lineOf(text, '**Dew Point:**')).toBe('**Dew Point:** 50°F');
    expectNoOverflowText(text);
  });

  it('imperial: a dewp of 1e308 is absent and the temperature still renders', async () => {
    const text = await renderMetar(metar({ temp: 20, dewp: 1e308 }), 'imperial');
    expect(lineOf(text, '**Temperature:**')).toMatch(/^\*\*Temperature:\*\* 68°F( \(|$)/);
    expect(text).not.toContain('dew point');
    expect(text).not.toContain('**Dew Point:**');
    expectNoOverflowText(text);
  });
});

// --- Forecast, Open-Meteo path (harness copied from forecast-thermal-stress.test.ts) ---

const ZONE = 'America/Phoenix';

function forecastBody(min: number[], max: number[]): OpenMeteoForecastResponse {
  return {
    latitude: 33.45,
    longitude: -112.07,
    generationtime_ms: 0.1,
    utc_offset_seconds: -25200,
    timezone: ZONE,
    timezone_abbreviation: 'MST',
    elevation: 330,
    daily: {
      time: ['2026-07-01', '2026-07-02'].slice(0, max.length),
      temperature_2m_max: max,
      temperature_2m_min: min,
    },
  } as OpenMeteoForecastResponse;
}

type Hour = { t: string; temp: number; rh: number; wind: number; day: number; cloud: number };

function hoursBody(hours: Hour[]): OpenMeteoForecastResponse {
  return {
    latitude: 33.45,
    longitude: -112.07,
    generationtime_ms: 0.1,
    utc_offset_seconds: -25200,
    timezone: ZONE,
    timezone_abbreviation: 'MST',
    elevation: 330,
    hourly: {
      time: hours.map((h) => h.t),
      temperature_2m: hours.map((h) => h.temp),
      relative_humidity_2m: hours.map((h) => h.rh),
      wind_speed_10m: hours.map((h) => h.wind),
      is_day: hours.map((h) => h.day),
      cloud_cover: hours.map((h) => h.cloud),
    },
  } as unknown as OpenMeteoForecastResponse;
}

async function renderForecast(hours: Hour[]): Promise<string> {
  const om = {
    getForecast: vi.fn().mockResolvedValue(forecastBody([-30, -30], [-20, -20])),
    getThermalStressHours: vi.fn().mockResolvedValue(hoursBody(hours)),
    getWeatherDescription: vi.fn((code: number) => `WX-${code}`),
  };
  const noaa = {
    getPointData: vi.fn().mockRejectedValue(new Error('not exercised')),
    getAlerts: vi.fn().mockRejectedValue(new Error('not exercised')),
  };
  const result = await handleGetForecast(
    { latitude: 33.45, longitude: -112.07, source: 'openmeteo', days: 2, temperature_unit: 'C' },
    noaa as unknown as NOAAService,
    om as unknown as OpenMeteoService,
    { get: () => undefined, getAll: () => ({}) } as unknown as LocationStore,
    {} as unknown as GeocodingService,
    { isAvailable: vi.fn().mockReturnValue(false) } as unknown as NCEIService,
    undefined,
    undefined,
    undefined,
    undefined,
    true
  );
  return result.content.map((c) => c.text).join('\n');
}

/** The rendered lines of one day's block: from the heading naming the date to the next heading. */
function dayBlock(text: string, heading: string): string {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => l.startsWith('#') && l.includes(heading));
  if (start < 0) return '';
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => l.startsWith('#'));
  return [lines[start], ...(end < 0 ? rest : rest.slice(0, end))].join('\n');
}

describe('get_forecast (Open-Meteo): a frostbite value that overflows in °C', () => {
  beforeEach(() => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('metric: the overflowing day has no frostbite line; the ordinary day keeps its own', async () => {
    const text = await renderForecast([
      { t: '2026-07-01T06:00', temp: -1e306, rh: 70, wind: 1e14, day: 0, cloud: 10 },
      { t: '2026-07-02T06:00', temp: -10, rh: 70, wind: 25, day: 0, cloud: 10 },
    ]);
    expectNoOverflowText(text);
    expect(dayBlock(text, 'July 1')).not.toBe('');
    expect(dayBlock(text, 'July 1')).not.toContain('Frostbite risk');
    expect(dayBlock(text, 'July 2')).toContain('🥶 **Frostbite risk');
  });
});

// --- Forecast, NOAA path (resolver; fixtures copied from forecast-thermal-stress-noaa-resolver.test.ts) ---

const CHICAGO = { lat: 41.88, lon: -87.63, zone: 'America/Chicago' };
const GRID = { gridId: 'LOT', gridX: 76, gridY: 73 };

function hourly(date: string, values: readonly (number | null)[], uom: string): GridpointDataSeries {
  const start = DateTime.fromISO(date, { zone: CHICAGO.zone }).startOf('day');
  return {
    uom,
    values: values.map((value, i) => ({
      validTime: `${start.plus({ hours: i }).toUTC().toISO({ suppressMilliseconds: true })}/PT1H`,
      value,
    })),
  };
}

function coldPeriod(name: string, date: string): ForecastPeriod {
  return {
    number: 1,
    name,
    startTime: `${date}T06:00:00-06:00`,
    endTime: `${date}T18:00:00-06:00`,
    isDaytime: true,
    temperature: -4,
    temperatureUnit: 'F',
    windSpeed: '5 mph',
    windDirection: 'S',
    icon: '',
    shortForecast: 'Cold',
    detailedForecast: '',
  } as ForecastPeriod;
}

describe('get_forecast (NOAA resolver): a computed wind chill that overflows in °C', () => {
  beforeEach(() => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('metric: the overflowing date has no line; the ordinary date keeps its own', async () => {
    // A published °C wind chill cannot overflow on the way back to °C (plan fact 5: c × 9
    // would already overflow in celsiusToFahrenheit), so the fixture drives the computed chill:
    // date 1 is about -1e306 °F in about 1e14 mph, a chill near -7e307 °F, finite in °F only.
    const day = (date1: number, date2: number) => [...Array<number>(24).fill(date1), ...Array<number>(24).fill(date2)];
    const gridpoint = {
      properties: {
        '@id': 'x',
        '@type': 'wx:Gridpoint',
        updateTime: '2026-01-15T00:00:00+00:00',
        validTimes: '2026-01-15T00:00:00+00:00/P7D',
        elevation: { value: 200, unitCode: 'wmoUnit:m' },
        forecastOffice: 'LOT',
        gridId: GRID.gridId,
        gridX: GRID.gridX,
        gridY: GRID.gridY,
        temperature: hourly('2026-01-15', day(-1e306 / 1.8, -20), 'wmoUnit:degC'),
        relativeHumidity: hourly('2026-01-15', day(70, 70), 'wmoUnit:percent'),
        windSpeed: hourly('2026-01-15', day(1.609344e14, 30), 'wmoUnit:km_h-1'),
        skyCover: hourly('2026-01-15', day(50, 50), 'wmoUnit:percent'),
      },
    } satisfies GridpointResponse;
    const noaa = { getGridpointData: vi.fn().mockResolvedValue(gridpoint) };
    const lines = await resolveNoaaForecastThermalStress(
      noaa,
      GRID,
      CHICAGO.lat,
      CHICAGO.lon,
      CHICAGO.zone,
      [coldPeriod('Thursday', '2026-01-15'), coldPeriod('Friday', '2026-01-16')],
      METRIC_PREFERENCES
    );
    const all = [...lines.values()].join('');
    expectNoOverflowText(all);
    expect(lines.has('2026-01-15')).toBe(false);
    expect(lines.get('2026-01-16')).toContain('🥶 **Frostbite risk');
  });
});
