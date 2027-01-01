/**
 * What the tool descriptions and schemas say, held against what the handlers do.
 *
 * An assistant reads only `tools/list`. Each case first shows the behaviour with a fake service
 * (or the pure validator), then that the text says the same. No request is made.
 */

import { describe, it, expect, vi } from 'vitest';

// Set before the static imports below evaluate (see tests/unit/tools-list-budget.test.ts).
vi.hoisted(() => {
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'tool-schema-truth-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
});

import { TOOL_DEFINITIONS } from '../../src/server/weatherServer.js';
import { systemPreferences } from '../../src/config/units.js';
import { handleGetAirQuality } from '../../src/handlers/airQualityHandler.js';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import { formatLightningActivityResponse } from '../../src/handlers/lightningHandler.js';
import { handleGetMarineConditions } from '../../src/handlers/marineConditionsHandler.js';
import { handleGetRiverConditions } from '../../src/handlers/riverConditionsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { getWeatherImagery } from '../../src/handlers/weatherImageryHandler.js';
import { validateAgriculturalWeatherParams } from '../../src/utils/validation.js';

type SchemaProperty = { type?: string; description?: string; minimum?: number; maximum?: number };
type Definition = { description: string; inputSchema: { properties: Record<string, SchemaProperty> } };
const DEFS = TOOL_DEFINITIONS as unknown as Record<string, Definition>;

function property(tool: string, name: string): SchemaProperty {
  const found = DEFS[tool]?.inputSchema.properties[name];
  if (found === undefined) throw new Error(`${tool} has no ${name}`);
  return found;
}

const REACHED = 'a service was asked';

/** A service whose every method rejects, so a call that passes validation ends there. */
function fake(): never {
  return new Proxy({}, {
    get: (_target, key) => (key === 'then' ? undefined : () => Promise.reject(new Error(REACHED)))
  }) as never;
}

const PARIS = { latitude: 48.85, longitude: 2.35 };
const KANSAS = { latitude: 39, longitude: -98 };

const forecast = (args: object) => handleGetForecast(args, fake(), fake(), fake(), fake());

describe('whole-number parameters are declared as integers, with the bounds of the validator', () => {
  const cases: Array<[string, string, (args: object) => Promise<unknown>]> = [
    ['get_forecast', 'days', forecast],
    ['get_weather_summary', 'days', args => handleGetWeatherSummary(args, fake(), fake(), fake(), fake(), fake())],
    ['get_historical_weather', 'limit', args =>
      handleGetHistoricalWeather({ start_date: '2024-01-01', end_date: '2024-01-02', ...args }, fake(), fake(), fake(), fake())],
    ['get_air_quality', 'forecast_days', args => handleGetAirQuality({ forecast: true, ...args }, fake(), fake(), fake())],
    ['get_marine_conditions', 'forecast_days', args => handleGetMarineConditions({ forecast: true, ...args }, fake(), fake(), fake(), fake())],
    ['get_river_conditions', 'forecast_days', args =>
      handleGetRiverConditions({ source: 'openmeteo', ...args }, fake(), fake(), fake(), fake())],
  ];

  /** The refusal of the validator, or undefined when the call got past it. */
  async function refusal(call: Promise<unknown>): Promise<string | undefined> {
    const message = await call.then(() => '', (error: unknown) => (error as Error).message);
    return message.startsWith('Invalid') ? message : undefined;
  }

  it.each(cases)('%s %s', async (tool, name, call) => {
    const { type, minimum, maximum } = property(tool, name);
    const min = minimum as number;
    const max = maximum as number;
    expect(await refusal(call({ ...PARIS, [name]: min }))).toBeUndefined();
    expect(await refusal(call({ ...PARIS, [name]: max }))).toBeUndefined();
    expect(await refusal(call({ ...PARIS, [name]: min - 1 }))).toContain('Must be between');
    expect(await refusal(call({ ...PARIS, [name]: max + 1 }))).toContain('Must be between');
    expect(await refusal(call({ ...PARIS, [name]: 2.5 }))).toContain('must be an integer');
    expect(type).toBe('integer');
  });
});

describe('get_weather_summary detail', () => {
  it('names the default that the handler uses', async () => {
    const noaa = {
      getAlerts: () => Promise.resolve({
        type: 'FeatureCollection',
        features: [{
          id: 'a', type: 'Feature', geometry: null,
          properties: {
            id: 'a', event: 'Wind Advisory', headline: 'Wind Advisory for Kansas', severity: 'Moderate',
            urgency: 'Expected', certainty: 'Likely', status: 'Actual', messageType: 'Alert', areaDesc: 'Saline',
            effective: '2099-01-01T00:00:00Z', onset: '2099-01-01T00:00:00Z', expires: '2099-01-02T00:00:00Z',
            instruction: 'SECURE LOOSE OBJECTS'
          }
        }]
      })
    };
    const text = async (args: object): Promise<string> =>
      (await handleGetWeatherSummary({ ...KANSAS, include: ['alerts'], ...args }, noaa as never, fake(), fake(), fake(), fake()))
        .content[0].text;

    expect(await text({ detail: 'standard' })).toContain('SECURE LOOSE OBJECTS');
    const absent = await text({});
    expect(absent).toContain('Wind Advisory');
    expect(absent).not.toContain('SECURE LOOSE OBJECTS');

    const description = property('get_weather_summary', 'detail').description ?? '';
    expect(description).toContain('"summary" (default');
    expect(description).not.toContain('"standard" (default');
    // The other tools keep "standard".
    expect(property('get_forecast', 'detail').description).toContain('"standard" (default');
  });
});

describe('get_forecast combinations that are refused are named', () => {
  it('compare_models with ensemble_spread', async () => {
    await expect(forecast({ ...KANSAS, compare_models: true, ensemble_spread: true })).rejects.toThrow('mutually exclusive');
    expect(property('get_forecast', 'ensemble_spread').description).toContain('not with compare_models');
  });

  it.each(['minutely', 'seasonal'])('source "noaa" with granularity %s', async (granularity) => {
    await expect(forecast({ ...KANSAS, granularity, source: 'noaa' })).rejects.toThrow('use source "auto" or "openmeteo"');
    expect(property('get_forecast', 'source').description).toContain('"noaa" (US only; daily or hourly)');
  });
});

describe('claims about coverage', () => {
  it('get_river_conditions says how far the gauges in Great Britain reach', async () => {
    const ea = {
      getStationsNear: () => Promise.resolve({ stations: [], truncated: false }),
      getLatestLevelReadings: () => Promise.resolve({ readings: new Map(), truncated: false })
    };
    const nominatim = { reverseCountry: () => Promise.resolve('gb') };
    const inverness = { latitude: 57.48, longitude: -4.22 };
    const result = await handleGetRiverConditions(
      inverness, fake(), fake(), fake(), fake(), nominatim as never, ea as never
    );
    expect(result.content[0].text).toContain('No Environment Agency monitoring stations were found');
    expect(DEFS.get_river_conditions.description).toContain('Environment Agency gauge observations (England and near its border)');
    // The dispatch passes the services for these six; each section has its own test file.
    expect(DEFS.get_river_conditions.description).toContain(
      'Nearby measured gauges can be added in Germany, France, Sweden, Czechia, Switzerland and Latvia.'
    );
  });

  it('get_lightning_activity names the answer without live data, and claims no history', () => {
    const now = new Date();
    const text = formatLightningActivityResponse({
      location: PARIS, searchRadius: 100, timeWindow: 60, searchPeriod: { start: now, end: now }, strikes: [],
      statistics: {
        totalStrikes: 0, cloudToGroundStrikes: 0, intraCloudStrikes: 0, averageDistance: 0,
        nearestDistance: 0, strikesPerMinute: 0, densityPerSqKm: 0
      },
      safety: {
        level: 'safe', message: '', recommendations: [], nearestStrikeDistance: null,
        nearestStrikeTime: null, isActiveThunderstorm: false
      },
      coverage: { monitoringSince: null, coverageMinutes: 0, isComplete: false, feedUnavailable: true },
      source: 'Blitzortung.org', generatedAt: now
    });
    expect(text).toContain('Safety Status: UNKNOWN');
    expect(text).toContain('**Monitoring Coverage:** 0.0 of 60 minutes');
    expect(DEFS.get_lightning_activity.description).toContain('or unknown when the live feed is down or silent or the server has only just begun to watch');
    expect(property('get_lightning_activity', 'timeWindow').description).toContain('only since the server began watching the area');
  });

  it('get_wildfire_info sends a question about smoke to the tool that has smoke data', () => {
    expect(DEFS.get_wildfire_info.description).not.toContain('"wildfire smoke"');
    expect(DEFS.get_wildfire_info.description).toContain('For smoke, use get_air_quality.');
    expect(DEFS.get_air_quality.description).toContain('smoke');
  });

  it('get_marine_conditions says where the daily forecast is missing', async () => {
    const start = new Date(Date.now() - 3_600_000).toISOString();
    const noaa = {
      getStations: () => Promise.reject(new Error(REACHED)),
      getGridpointDataByCoordinates: () => Promise.resolve({
        properties: {
          updateTime: start,
          waveHeight: { uom: 'wmoUnit:m', values: [{ validTime: `${start}/PT6H`, value: 0.9 }] }
        }
      })
    };
    const lakeErie = { latitude: 42, longitude: -81, forecast: true, forecast_days: 5 };
    const result = await handleGetMarineConditions(lakeErie, noaa as never, fake(), fake(), fake());
    expect(result.content[0].text).toContain('NOAA gridpoint data provides current conditions.');
    expect(property('get_marine_conditions', 'forecast').description).toContain('NOAA answers (Great Lakes, some US bays) have none');
  });

  it('get_weather_imagery says that only the radar is animated', async () => {
    const satellite = await getWeatherImagery({ latitude: 40, longitude: -100, type: 'satellite', animated: true });
    expect(satellite.animated).toBe(false);
    expect(satellite.frames).toHaveLength(1);
    expect(property('get_weather_imagery', 'animated').description).toContain('satellite is always one image');
  });

  it('search_location names every source that it asks', () => {
    // The order for a US place, as src/services/geocoding.ts builds it: Census, Nominatim, Open-Meteo.
    expect(DEFS.search_location.description).toContain('(US Census, Nominatim, Open-Meteo)');
  });
});

describe('get_agricultural_weather base_temperature', () => {
  it('is read in the unit of the call, so the text asks for both', () => {
    const now = new Date('2026-06-01T00:00:00Z');
    const base = (system: 'imperial' | 'metric') =>
      validateAgriculturalWeatherParams({ base_temperature: 10 }, systemPreferences(system), now).baseTemperatureC;
    expect(base('metric')).toBe(10);
    expect(base('imperial')).toBeCloseTo(-12.2, 1);
    expect(property('get_agricultural_weather', 'base_temperature').description).toContain('in temperature_unit (send both)');
  });
});
