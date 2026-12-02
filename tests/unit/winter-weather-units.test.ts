/**
 * The NOAA `## Winter Weather` block follows the caller's precipitation unit,
 * on both public paths: get_forecast / get_current_conditions and the
 * get_weather_summary that reaches them (G19). Imperial expectations are
 * derived from the src functions with no prefs (G75), never pasted; U+202F /
 * U+00A0 are normalised on both sides. Only Date is faked (G133). The fakes
 * replace the services' real seam (getGridpointData, getLatestObservation).
 *
 * The server-wide unit default is read from the environment once, when
 * src/config/units.ts is first imported. So the handlers are imported here
 * under a stubbed environment (every WEATHER_* unit variable unset, or
 * WEATHER_UNITS=metric for the env-default rows) after vi.resetModules(): an
 * ambient WEATHER_UNITS in the shell never reaches the implicit-imperial rows.
 */
import { describe, it, expect, vi, afterEach, beforeAll, afterAll } from 'vitest';
import {
  extractSnowfallForecast,
  extractIceAccumulation,
  extractSnowDepth,
  formatSnowData,
} from '../../src/utils/snow.js';
import { FormatConstants } from '../../src/config/displayThresholds.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type {
  ForecastPeriod,
  GridpointProperties,
  ObservationResponse,
  StationCollectionResponse,
} from '../../src/types/noaa.js';

afterEach(() => {
  vi.useRealTimers();
});

const UNIT_ENV = [
  'WEATHER_UNITS',
  'WEATHER_TEMPERATURE_UNIT',
  'WEATHER_WIND_SPEED_UNIT',
  'WEATHER_PRECIPITATION_UNIT',
  'WEATHER_PRESSURE_UNIT',
  'WEATHER_DISTANCE_UNIT',
  'WEATHER_TIME_FORMAT',
] as const;

interface Handlers {
  handleGetForecast: typeof import('../../src/handlers/forecastHandler.js').handleGetForecast;
  handleGetCurrentConditions: typeof import('../../src/handlers/currentConditionsHandler.js').handleGetCurrentConditions;
  handleGetWeatherSummary: typeof import('../../src/handlers/weatherSummaryHandler.js').handleGetWeatherSummary;
}

/** Import the three handlers fresh, with every unit variable unset except `WEATHER_UNITS=system`. */
async function loadHandlers(system?: 'metric'): Promise<Handlers> {
  for (const key of UNIT_ENV) {
    vi.stubEnv(key, undefined);
  }
  if (system) {
    vi.stubEnv('WEATHER_UNITS', system);
  }
  vi.resetModules();
  const [f, c, s] = await Promise.all([
    import('../../src/handlers/forecastHandler.js'),
    import('../../src/handlers/currentConditionsHandler.js'),
    import('../../src/handlers/weatherSummaryHandler.js'),
  ]);
  vi.unstubAllEnvs();
  return {
    handleGetForecast: f.handleGetForecast,
    handleGetCurrentConditions: c.handleGetCurrentConditions,
    handleGetWeatherSummary: s.handleGetWeatherSummary,
  };
}

let H: Handlers;
beforeAll(async () => {
  H = await loadHandlers();
});
afterAll(() => {
  vi.resetModules();
});

const LOCATION_ZONE = 'America/Los_Angeles';
const SEATTLE = { latitude: 47.6062, longitude: -122.3321 };
const START = '2025-11-08T03:00:00Z';
const DAY_MS = 24 * 60 * 60 * 1000;
const DAYS = FormatConstants.defaultForecastDays;

const norm = (s: string): string => s.replace(/[\u202f\u00a0]/g, ' ');
const textOf = (r: { content: Array<{ type: string; text: string }> }): string =>
  norm(r.content.map(b => b.text).join('\n'));

// ---- gridpoint + forecast fakes (copied from winter-period-zone.test.ts) ----

function gridpoint(snowUom = 'wmoUnit:mm', snowValues?: unknown) {
  const validTime = `${new Date(new Date(START).getTime() + 60 * 60 * 1000).toISOString()}/PT6H`;
  return {
    properties: {
      snowfallAmount: {
        uom: snowUom,
        values: snowValues === undefined ? [{ validTime, value: 128.0 }] : snowValues,
      },
      iceAccumulation: { uom: 'wmoUnit:mm', values: [{ validTime, value: 6.0 }] },
    },
  };
}

function forecastPeriod(): ForecastPeriod {
  return {
    number: 1, name: 'Day',
    startTime: '2025-11-08T06:00:00-08:00', endTime: '2025-11-08T18:00:00-08:00',
    isDaytime: true, temperature: 40, temperatureUnit: 'F', temperatureTrend: null,
    probabilityOfPrecipitation: { unitCode: 'wmoUnit:percent', value: null },
    dewpoint: { unitCode: 'wmoUnit:degC', value: 1 },
    relativeHumidity: { unitCode: 'wmoUnit:percent', value: 50 },
    windSpeed: '5 mph', windDirection: 'N', icon: '',
    shortForecast: 'Snow', detailedForecast: 'Snow.',
  } as ForecastPeriod;
}

function observation(): ObservationResponse {
  return {
    properties: {
      '@id': 'https://api.weather.gov/stations/KSEA/observations/x',
      '@type': 'wx:ObservationStation',
      elevation: { unitCode: 'wmoUnit:m', value: 10 },
      station: 'https://api.weather.gov/stations/KSEA',
      timestamp: new Date(new Date(START).getTime() - 30 * 60_000).toISOString(),
      textDescription: 'Snow',
      temperature: { unitCode: 'wmoUnit:degC', value: -2 },
      dewpoint: { unitCode: 'wmoUnit:degC', value: -4 },
      windDirection: { unitCode: 'wmoUnit:degree_(angle)', value: 270 },
      windSpeed: { unitCode: 'wmoUnit:km_h-1', value: 10 },
      relativeHumidity: { unitCode: 'wmoUnit:percent', value: 50 },
      snowDepth: { unitCode: 'wmoUnit:cm', value: 32.5 },
    },
  } as unknown as ObservationResponse;
}

function stations(): StationCollectionResponse {
  return {
    type: 'FeatureCollection',
    features: [
      {
        properties: {
          '@id': 'https://api.weather.gov/stations/KSEA',
          '@type': 'wx:ObservationStation',
          elevation: { unitCode: 'wmoUnit:m', value: 10 },
          stationIdentifier: 'KSEA',
          name: 'Seattle',
          timeZone: LOCATION_ZONE,
        },
      },
    ] as unknown as StationCollectionResponse['features'],
  };
}

function noaaFake(snowUom = 'wmoUnit:mm', snowValues?: unknown) {
  const response = {
    properties: {
      units: 'us', forecastGenerator: 'test',
      generatedAt: '2025-11-08T00:00:00-08:00', updateTime: '2025-11-08T00:00:00-08:00',
      validTimes: '2025-11-08T00:00:00-08:00/P7D',
      elevation: { unitCode: 'wmoUnit:m', value: 10 },
      periods: [forecastPeriod()],
    },
  };
  return {
    getPointData: vi.fn().mockResolvedValue({
      properties: { gridId: 'TEST', gridX: 1, gridY: 1, timeZone: LOCATION_ZONE },
    }),
    getForecast: vi.fn().mockResolvedValue(response),
    getHourlyForecast: vi.fn().mockResolvedValue(response),
    getGridpointData: vi.fn().mockResolvedValue(gridpoint(snowUom, snowValues)),
    getGridpointDataByCoordinates: vi.fn().mockResolvedValue(gridpoint(snowUom, snowValues)),
    getStations: vi.fn().mockResolvedValue(stations()),
    getLatestObservation: vi.fn().mockResolvedValue(observation()),
    getAlerts: vi.fn().mockResolvedValue({ type: 'FeatureCollection', features: [] }),
  };
}

const openMeteoFake = () => ({
  getForecast: vi.fn(),
  getCurrentConditions: vi.fn(),
  getWeatherDescription: vi.fn(),
});
const ncei = { isAvailable: vi.fn().mockReturnValue(false) } as unknown as NCEIService;

function freezeDate(): void {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(START));
}

async function forecast(
  args: Record<string, unknown>,
  snowUom?: string,
  snowValues?: unknown,
  handlers: Handlers = H
) {
  freezeDate();
  const result = await handlers.handleGetForecast(
    { ...SEATTLE, ...args },
    noaaFake(snowUom, snowValues) as unknown as NOAAService,
    openMeteoFake() as unknown as OpenMeteoService,
    {} as unknown as LocationStore,
    {} as unknown as GeocodingService
  );
  return { result, text: textOf(result) };
}

/** The imperial lines, from the src functions with no prefs (G75). */
function imperialLines(): { snow: string; ice: string } {
  const now = new Date(START);
  const end = new Date(now.getTime() + DAYS * DAY_MS);
  const gp = gridpoint().properties as unknown as GridpointProperties;
  const snowfallAmount = extractSnowfallForecast(gp, now, end, LOCATION_ZONE);
  const iceAccumulation = extractIceAccumulation(gp, now, end, LOCATION_ZONE);
  const block = norm(formatSnowData({ snowfallAmount, iceAccumulation }));
  const pick = (label: string): string => {
    const line = block.split('\n').find(l => l.includes(`**${label}:**`));
    if (!line) throw new Error(`no ${label} line in ${block}`);
    return line;
  };
  return { snow: pick('Snowfall Forecast'), ice: pick('Ice Accumulation') };
}

const lineOf = (text: string, label: string): string | undefined =>
  text.split('\n').find(l => l.includes(`**${label}:**`));

describe('get_forecast NOAA winter block follows the precipitation unit', () => {
  it('1: imperial keeps today\'s strings', async () => {
    const { text } = await forecast({});
    const ref = imperialLines();
    expect(ref.snow).toContain('**Snowfall Forecast:** 5in (');
    expect(ref.ice).toContain('**Ice Accumulation:** 0.24in (');
    expect(text).toContain(ref.snow);
    expect(text).toContain(ref.ice);
  });

  it.each([
    ['units metric', { units: 'metric' }],
    ['precipitation_unit mm', { precipitation_unit: 'mm' }],
  ])('2: %s prints cm and mm', async (_name, args) => {
    const { text } = await forecast(args);
    expect(text).toContain('**Snowfall Forecast:** 12.8 cm (');
    expect(text).toContain('**Ice Accumulation:** 6.0 mm (');
    for (const label of ['Snowfall Forecast', 'Ice Accumulation']) {
      expect(lineOf(text, label)).not.toMatch(/\d\s?in\b/);
    }
  });

  it('3: metric preset with precipitation_unit inch gives the imperial lines', async () => {
    const { text } = await forecast({ units: 'metric', precipitation_unit: 'inch' });
    const ref = imperialLines();
    expect(text).toContain(ref.snow);
    expect(text).toContain(ref.ice);
  });

  it('6: a wrong snowfall uom drops that line only, no isError', async () => {
    const { result, text } = await forecast({ units: 'metric' }, 'wmoUnit:cm');
    expect(text).toContain('**Ice Accumulation:** 6.0 mm (');
    expect(text).not.toContain('**Snowfall Forecast:**');
    expect((result as { isError?: boolean }).isError).toBeUndefined();
  });

  it('7: a wrong snowfall uom with values: null keeps the ice line (G197)', async () => {
    const { result, text } = await forecast({ units: 'metric' }, 'wmoUnit:cm', null);
    expect(text).toContain('**Ice Accumulation:** 6.0 mm (');
    expect(text).not.toContain('**Snowfall Forecast:**');
    expect((result as { isError?: boolean }).isError).toBeUndefined();
  });

  it('9: WEATHER_UNITS=metric as the server default, no unit args, prints cm and mm', async () => {
    const metricDefault = await loadHandlers('metric');
    const { text } = await forecast({}, undefined, undefined, metricDefault);
    expect(text).toContain('**Snowfall Forecast:** 12.8 cm (');
    expect(text).toContain('**Ice Accumulation:** 6.0 mm (');
    for (const label of ['Snowfall Forecast', 'Ice Accumulation']) {
      expect(lineOf(text, label)).not.toMatch(/\d\s?in\b/);
    }
  });
});

describe('get_current_conditions NOAA snow depth follows the precipitation unit', () => {
  async function current(args: Record<string, unknown>, handlers: Handlers = H): Promise<string> {
    freezeDate();
    const result = await handlers.handleGetCurrentConditions(
      { ...SEATTLE, source: 'noaa', ...args },
      noaaFake() as unknown as NOAAService,
      openMeteoFake() as unknown as OpenMeteoService,
      ncei,
      {} as unknown as LocationStore,
      {} as unknown as GeocodingService
    );
    return textOf(result);
  }

  it('4: imperial and metric', async () => {
    const depth = extractSnowDepth(observation().properties as never);
    const imperial = norm(formatSnowData({ snowDepth: depth }));
    expect(imperial).toContain('**Snow Depth:** 12.8in on ground');
    expect(await current({})).toContain(imperial);
    expect(await current({ units: 'metric' })).toContain('**Snow Depth:** 32.5 cm on ground');
  });

  it('8: WEATHER_UNITS=metric as the server default, no unit args, prints cm', async () => {
    const metricDefault = await loadHandlers('metric');
    const text = await current({}, metricDefault);
    expect(text).toContain('**Snow Depth:** 32.5 cm on ground');
    expect(lineOf(text, 'Snow Depth')).not.toMatch(/\d\s?in\b/);
  });
});

describe('get_weather_summary reaches both lines (G19)', () => {
  async function summary(args: Record<string, unknown>): Promise<string> {
    freezeDate();
    const result = await H.handleGetWeatherSummary(
      { ...SEATTLE, include: ['current', 'forecast'], source: 'noaa', ...args },
      noaaFake() as unknown as NOAAService,
      openMeteoFake() as unknown as OpenMeteoService,
      ncei,
      {} as unknown as LocationStore,
      {} as unknown as GeocodingService
    );
    return textOf(result);
  }

  it('5: metric carries cm / mm; precipitation_unit inch carries the imperial lines', async () => {
    const metric = await summary({ units: 'metric' });
    expect(metric).toContain('**Snowfall Forecast:** 12.8 cm (');
    expect(metric).toContain('**Ice Accumulation:** 6.0 mm (');
    expect(metric).toContain('**Snow Depth:** 32.5 cm on ground');

    const inch = await summary({ units: 'metric', precipitation_unit: 'inch' });
    const ref = imperialLines();
    expect(inch).toContain(ref.snow);
    expect(inch).toContain(ref.ice);
    expect(inch).toContain('**Snow Depth:** 12.8in on ground');
  });
});
