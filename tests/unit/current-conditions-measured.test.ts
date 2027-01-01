/**
 * The `## Measured nearby (…)` section of `get_current_conditions` for Finland, Denmark, Greenland, the Faroe
 * Islands, Austria, Sweden, Switzerland, Germany, Slovenia, Czechia, Latvia, Belgium, the Netherlands and
 * Norway, through `handleGetCurrentConditions` and through the real MCP dispatch.
 *
 * The section is appended once, last, as `\n${section}\n`, so every report must equal the report without
 * the sources plus that exact suffix (G96). The sources are the 15th argument. Austria's readings are the
 * recorded ones, read by the real parsers, so the clock is pinned to their moment (G67). Each call carries
 * a `reverseCountry` fake: without one both sides would print nothing and match (G257).
 */

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as realHop } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock, type MockInstance } from 'vitest';

const geography = vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.WEATHER_DEFAULT_LOCATION = '';
  process.env.CACHE_ENABLED = 'false';
  return { everywhereIsUS: false };
});
// No box of the section meets the US boxes, so the NOAA fallback needs a made-up one.
vi.mock('../../src/utils/geography.js', async (original) => {
  const real = await original<typeof import('../../src/utils/geography.js')>();
  return { ...real, isInUS: (lat: number, lon: number): boolean => geography.everywhereIsUS || real.isInUS(lat, lon) };
});

import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { createWeatherServer, clearServiceCaches } from '../../src/server/weatherServer.js';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import type { SwobReadingsSource } from '../../src/handlers/swobSection.js';
import type { Wis2ReadingsSource } from '../../src/handlers/wis2NearbySection.js';
import { NOAAService } from '../../src/services/noaa.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { NominatimService } from '../../src/services/nominatim.js';
import { FmiObservationsService } from '../../src/services/fmiObservations.js';
import { DmiObservationsService } from '../../src/services/dmiObservations.js';
import { GeosphereObservationsService } from '../../src/services/geosphereObservations.js';
import { ArsoObservationsService } from '../../src/services/arsoObservations.js';
import { ChmiObservationsService } from '../../src/services/chmiObservations.js';
import { LvgmcObservationsService } from '../../src/services/lvgmcObservations.js';
import { MeteoGateObservationsService } from '../../src/services/meteoGateObservations.js';
import { SouthTyrolObservationsService } from '../../src/services/southTyrolObservations.js';
import { TrentinoObservationsService } from '../../src/services/trentinoObservations.js';
import { RmiObservationsService } from '../../src/services/rmiObservations.js';
import { DwdObservationsService } from '../../src/services/dwdObservations.js';
import { SmhiCurrentService } from '../../src/services/smhiCurrent.js';
import { MeteoSwissCurrentService } from '../../src/services/meteoSwissCurrent.js';
import { LocationStore } from '../../src/services/locationStore.js';
import type { NCEIService } from '../../src/services/ncei.js';
import { AviationWeatherService } from '../../src/services/aviationWeather.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MeasuredProvider, StationReading } from '../../src/types/measuredStation.js';
import type { OpenMeteoForecastResponse } from '../../src/types/openmeteo.js';
import type { SavedLocation } from '../../src/types/savedLocations.js';
import { DataNotFoundError, ServiceUnavailableError } from '../../src/errors/ApiError.js';
import { logger } from '../../src/utils/logger.js';
import { joinStations } from '../../src/utils/measuredNearby.js';
import { parseGeosphereRows, parseGeosphereStations } from '../../src/utils/geosphereObservations.js';
import { nominatimWithMock } from '../helpers/nominatimFakes.js';

const NOW = Date.parse('2026-12-27T02:07:00Z');
const TWO = Date.parse('2026-12-27T02:00:00Z');

const load = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../fixtures/geosphere-observations/${name}.json`, import.meta.url), 'utf8'));
const AUSTRIA = joinStations(parseGeosphereRows(load('readings')), parseGeosphereStations(load('stations')), NOW);

interface Point {
  latitude: number;
  longitude: number;
}
const VIENNA: Point = { latitude: 48.2085, longitude: 16.3721 };
const HEILIGENBLUT: Point = { latitude: 47.04, longitude: 12.84 };
/** In the Greenland box and in the Canadian one. */
const QAANAAQ: Point = { latitude: 77.47, longitude: -69.23 };
const QAANAAQ_READING: StationReading = {
  stationId: '04205',
  name: 'Mittarfik Qaanaaq',
  latitude: 77.4867,
  longitude: -69.3733,
  elevationM: 16,
  observedAtMs: TWO,
  temperatureC: -20.4
};

const HEADING = '## Measured nearby (GeoSphere Austria)';
const FOOTER = '*Data source: Open-Meteo (Global) — model-interpolated values, not station observations*\n';
/** Kals as recorded: the whole text, once. */
const KALS_METRIC = [
  HEADING,
  '',
  '- **Station:** KALS, 15.2 km (9.4 mi) away, elevation 1,352 m (4,436 ft)',
  '- **Observed:** Dec 27, 2026, 03:00 GMT+1 (7 minutes ago)',
  '- **Temperature:** -1.6°C (29.1°F)',
  '- **Humidity:** 74%',
  '- **Wind:** 2 km/h from the ENE (10-minute average), gusting to 12 km/h',
  '- **Precipitation, 10 minutes to 03:00:** 0.0 mm',
  '',
  "*One station's automatic reading, separate from the main report above. The values are raw and not checked. It can differ from conditions at your point: a precipitation of 0 at the station does not mean that it is dry at your point.*",
  '',
  '*Source: GeoSphere Austria, CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). This server chose the station and converted the units.*'
].join('\n');

/** A mild model answer with an elevation. */
function modelAnswer(elevation: unknown = 171): OpenMeteoForecastResponse {
  return {
    latitude: 48.2,
    longitude: 16.4,
    generationtime_ms: 0.1,
    utc_offset_seconds: 3600,
    timezone: 'Europe/Vienna',
    timezone_abbreviation: 'GMT+1',
    elevation,
    current_units: { time: 'iso8601', interval: 'seconds', temperature_2m: '°C' },
    current: {
      time: '2026-12-27T03:00',
      interval: 900,
      temperature_2m: 3,
      relative_humidity_2m: 80,
      apparent_temperature: 1,
      dew_point_2m: 0,
      is_day: 0,
      precipitation: 0,
      weather_code: 3,
      cloud_cover: 90,
      pressure_msl: 1010,
      wind_speed_10m: 5,
      wind_direction_10m: 240,
      wind_gusts_10m: 8
    }
  } as unknown as OpenMeteoForecastResponse;
}

type Read = Mock<(latitude: number, longitude: number) => Promise<StationReading[]>>;
type Sources = Record<MeasuredProvider, { getReadingsNear: Read }>;
function sourcesWith(read: () => Promise<StationReading[]> = async () => AUSTRIA): Sources {
  return {
    fmi: { getReadingsNear: vi.fn(read) },
    dmi: { getReadingsNear: vi.fn(read) },
    geosphere: { getReadingsNear: vi.fn(read) },
    smhi: { getReadingsNear: vi.fn(read) },
    meteoswiss: { getReadingsNear: vi.fn(read) },
    dwd: { getReadingsNear: vi.fn(read) },
    arso: { getReadingsNear: vi.fn(read) },
    chmi: { getReadingsNear: vi.fn(read) },
    lvgmc: { getReadingsNear: vi.fn(read) },
    rmi: { getReadingsNear: vi.fn(read) },
    knmi: { getReadingsNear: vi.fn(read) },
    metno: { getReadingsNear: vi.fn(read) },
    southtyrol: { getReadingsNear: vi.fn(read) },
    trentino: { getReadingsNear: vi.fn(read) }
  };
}
const requests = (s: Sources): number =>
  Object.values(s).reduce((sum, source) => sum + source.getReadingsNear.mock.calls.length, 0);

interface Options {
  sources?: Sources;
  swob?: SwobReadingsSource;
  wis2?: Wis2ReadingsSource;
  model?: () => Promise<OpenMeteoForecastResponse>;
  store?: LocationStore;
  nominatim?: ReturnType<typeof nominatimWithMock>;
}
type Result = Awaited<ReturnType<typeof handleGetCurrentConditions>>;

function run(args: object, options: Options = {}): Promise<Result> {
  const refusal = async (): Promise<never> => {
    throw new DataNotFoundError('NOAA', 'Unable to provide data for requested point');
  };
  return handleGetCurrentConditions(
    { units: 'metric', ...args },
    { getStations: refusal } as unknown as NOAAService,
    {
      getCurrentConditions: options.model ?? (async () => modelAnswer()),
      getWeatherDescription: () => 'TESTWX'
    } as unknown as OpenMeteoService,
    { isAvailable: () => false } as unknown as NCEIService,
    options.store ?? ({} as unknown as LocationStore),
    {} as unknown as GeocodingService,
    undefined,
    { getMetarsInBoundingBox: async () => [] } as unknown as AviationWeatherService,
    undefined,
    undefined,
    undefined,
    undefined,
    (options.nominatim ?? nominatimWithMock(async () => 'at')).service,
    options.swob,
    options.sources,
    undefined,
    options.wis2
  );
}
const textOf = (result: Result): string => result.content.map((block) => block.text).join('\n');

function saved(point: Point, countryCode: string): LocationStore {
  const stamp = '2026-01-01T00:00:00.000Z';
  const place = { name: 'Cabin', ...point, country_code: countryCode, saved_at: stamp, updated_at: stamp } as SavedLocation;
  return { get: (alias: string) => (alias === 'cabin' ? place : undefined) } as unknown as LocationStore;
}

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await realHop();
}

beforeEach(() => {
  geography.everywhereIsUS = false;
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  for (const level of ['warn', 'info', 'debug', 'error'] as const) {
    vi.spyOn(logger, level).mockImplementation(() => undefined);
  }
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('where Open-Meteo answers', () => {
  it.each(['auto', 'openmeteo', undefined])('Heiligenblut, source %s: the report, then the section', async (source) => {
    const args = { ...HEILIGENBLUT, ...(source === undefined ? {} : { source }) };
    const model = async (): Promise<OpenMeteoForecastResponse> => modelAnswer(1288);
    const nominatim = nominatimWithMock(async () => 'at');
    const without = textOf(await run(args, { model, nominatim }));
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
    const sources = sourcesWith();
    const result = await run(args, { model, sources, nominatim });
    expect(without.endsWith(FOOTER)).toBe(true);
    expect(textOf(result)).toBe(`${without}\n${KALS_METRIC}\n`);
    expect(result).not.toHaveProperty('isError');
    expect(sources.geosphere.getReadingsNear.mock.calls).toEqual([[HEILIGENBLUT.latitude, HEILIGENBLUT.longitude, expect.any(Function)]]);
    expect(requests(sources)).toBe(1);
    expect(nominatim.reverseCountry).toHaveBeenCalledTimes(1);
  });

  it('the fallback after a refusal of NOAA gives the elevation too', async () => {
    geography.everywhereIsUS = true;
    const without = textOf(await run(VIENNA));
    const text = textOf(await run(VIENNA, { sources: sourcesWith() }));
    expect(without).toContain('*NOAA does not cover this location; showing Open-Meteo model data instead.*');
    expect(text.startsWith(`${without}\n${HEADING}\n\n- **Station:** WIEN-INNERE STADT`)).toBe(true);
  });

  it.each([undefined, null, '171'])('an answer with the elevation %s: the same report and no lookup', async (elevation) => {
    const model = async (): Promise<OpenMeteoForecastResponse> => ({ ...modelAnswer(), elevation }) as never;
    const nominatim = nominatimWithMock(async () => 'at');
    const sources = sourcesWith();
    expect(await run(VIENNA, { model, sources, nominatim })).toEqual(await run(VIENNA, { model }));
    expect(requests(sources)).toBe(1);
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
  });
});

describe('a station far from the temperature of the main answer', () => {
  /** What Station Nord sent on 2026-12-27, and the model there. */
  const NORD: Point = { latitude: 81.6, longitude: -16.66 };
  const nord: StationReading = {
    ...QAANAAQ_READING, stationId: '04312', name: 'Station Nord', latitude: 81.6, longitude: -16.64, elevationM: 36, temperatureC: -59.7
  };
  const next: StationReading = { ...nord, stationId: '04313', name: 'Next', latitude: 81.65, temperatureC: -30.5 };
  const model = (temperature: unknown) => async (): Promise<OpenMeteoForecastResponse> => {
    const answer = modelAnswer(39);
    return { ...answer, current: { ...answer.current, temperature_2m: temperature } } as never;
  };
  const show = async (stations: StationReading[], temperature: unknown, units = 'metric'): Promise<string> =>
    textOf(await run({ ...NORD, units }, {
      model: model(temperature), sources: sourcesWith(async () => stations), nominatim: nominatimWithMock(async () => 'gl')
    }));
  const passedOver = (): unknown[][] => vi.mocked(logger.info).mock.calls.filter(([text]) => text.includes('passed over'));

  it('is not shown: no section, one log line, and no place in it', async () => {
    const text = await show([nord], -31);
    expect(text).toContain('**Temperature:** -31°C');
    expect(text).not.toContain('## Measured nearby');
    expect(passedOver()).toEqual([
      ['Measured station passed over: temperature far from the main answer', { service: 'DMI', differenceC: 29 }]
    ]);
    expect(JSON.stringify(vi.mocked(logger.info).mock.calls)).not.toMatch(/Nord|04312|81\.6|16\.6/);
  });

  it('the next station takes its place', async () => {
    const text = await show([nord, next], -31);
    expect(text).toContain('**Station:** Next');
    expect(text).not.toContain('59.7');
    expect(passedOver()).toHaveLength(1);
  });

  it.each([
    ['metric', 3, 28, true], ['metric', 3, 28.001, false], ['metric', 3, -22.001, false],
    ['imperial', 37.4, 27.9, true], ['imperial', 37.4, 28.1, false]
  ] as const)('a reader of single stations is told whether a temperature fits (%s, main %s, station %s: %s)', async (units, main, stationC, isFit) => {
    let answer: boolean | undefined;
    const getReadingsNear = vi.fn(async (
      _lat: number, _lon: number, _isOver?: () => boolean, elevation?: Promise<unknown>, fits?: (temperatureC: number) => boolean
    ): Promise<StationReading[]> => {
      await elevation;
      answer = fits?.(stationC);
      return [];
    });
    await run({ latitude: 59.91, longitude: 10.75, units }, {
      model: model(main), sources: { ...sourcesWith(async () => []), metno: { getReadingsNear } }, nominatim: nominatimWithMock(async () => 'no')
    });
    expect(getReadingsNear).toHaveBeenCalledTimes(1);
    expect(answer).toBe(isFit);
  });

  it('is compared in °C when the report is in °F', async () => {
    // -23.8 °F is -31 °C; as °C it would be 36 from -59.7, and 6.7 from -30.5.
    expect(await show([nord], -23.8, 'imperial')).not.toContain('## Measured nearby');
    // -5 °F is -20.6 °C: 23 °C from -43.6 °C, although the numbers are 38.6 apart.
    expect(await show([{ ...nord, temperatureC: -43.6 }], -5, 'imperial')).toContain('**Station:** Station Nord');
  });

  it('is compared unrounded: 25.3 °C is over the limit, although the report prints 25', async () => {
    expect(await show([{ ...nord, temperatureC: -56 }], -30.7)).not.toContain('## Measured nearby');
    expect(await show([{ ...nord, temperatureC: -56 }], -31.4)).toContain('**Station:** Station Nord');
  });

  it('is shown when the main answer has no temperature', async () => {
    expect(await show([nord], null)).toContain('**Temperature:** -59.7°C');
    expect(passedOver()).toEqual([]);
  });
});

describe('where nothing is asked', () => {
  it('metar and noaa make no request, and auto at the same point makes one', async () => {
    const sources = sourcesWith();
    const metar = await run({ ...VIENNA, source: 'metar' }, { sources });
    expect(metar).toEqual(await run({ ...VIENNA, source: 'metar' }));
    await expect(run({ ...VIENNA, source: 'noaa' }, { sources })).rejects.toBeInstanceOf(DataNotFoundError);
    expect(requests(sources)).toBe(0);
    await run({ ...VIENNA, source: 'auto' }, { sources });
    expect(requests(sources)).toBe(1);
  });

  it('a saved place in a third country, inside the Danish and Swedish boxes: the same report and no request', async () => {
    const store = saved({ latitude: 55.605, longitude: 13.0038 }, 'NO');
    const sources = sourcesWith();
    const nominatim = nominatimWithMock(async () => 'dk');
    const args = { location_name: 'cabin' };
    expect(await run(args, { store, sources, nominatim })).toEqual(await run(args, { store }));
    expect(requests(sources)).toBe(0);
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
  });

  it('a saved place in Austria needs no lookup', async () => {
    const nominatim = nominatimWithMock(async () => null);
    const text = textOf(await run({ location_name: 'cabin' }, { store: saved(VIENNA, 'AT'), sources: sourcesWith(), nominatim }));
    expect(text.startsWith('**Location:** cabin')).toBe(true);
    expect(text).toContain(HEADING);
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
  });

  it('an unknown source is refused before any request', async () => {
    const sources = sourcesWith();
    await expect(run({ ...VIENNA, source: 'fmi' }, { sources })).rejects.toThrow('Invalid source');
    expect(requests(sources)).toBe(0);
  });
});

/** Values of the recorded answers of 2026-12-27, 17:00Z and 17:30Z, by hand. */
const EVENING = Date.parse('2026-12-27T17:44:00Z');
const MALMO_A: StationReading = {
  stationId: '52350',
  name: 'Malmö A',
  latitude: 55.5715,
  longitude: 13.0708,
  elevationM: 19.757,
  observedAtMs: Date.parse('2026-12-27T17:00:00Z'),
  temperatureC: 5.8,
  humidityPct: 88,
  windKmh: 2.6 * 3.6,
  windDirectionDeg: 236,
  precipitation: { mm: 0, periodMinutes: 60, endMs: Date.parse('2026-12-27T17:00:00Z') }
};
const FLUNTERN: StationReading = {
  stationId: 'SMA',
  name: 'Zürich / Fluntern',
  latitude: 47.381003,
  longitude: 8.567194,
  elevationM: 604,
  observedAtMs: Date.parse('2026-12-27T17:30:00Z'),
  temperatureC: 4.5,
  humidityPct: 82.1,
  windKmh: 8.6,
  windDirectionDeg: 228,
  gustKmh: 14.4,
  precipitation: { mm: 0, periodMinutes: 10, endMs: Date.parse('2026-12-27T17:30:00Z') }
};
const TEMPELHOF: StationReading = {
  stationId: '00433',
  name: 'Berlin-Tempelhof',
  latitude: 52.4676,
  longitude: 13.402,
  elevationM: 48,
  observedAtMs: Date.parse('2026-12-27T16:50:00Z'),
  temperatureC: 5.5,
  humidityPct: 77.8,
  windKmh: 3.2 * 3.6,
  windDirectionDeg: 230,
  precipitation: { mm: 0, periodMinutes: 10, endMs: Date.parse('2026-12-27T16:50:00Z') }
};
/** Values of the recorded answers of 2026-12-28, by hand. */
const LJUBLJANA: StationReading = {
  stationId: 'LJUBL-ANA_BEZIGRAD_',
  name: 'Ljubljana',
  latitude: 46.0655,
  longitude: 14.5124,
  elevationM: 299,
  observedAtMs: Date.parse('2026-12-28T01:10:00Z'),
  temperatureC: 3.8,
  humidityPct: 93,
  windKmh: 0.53 * 3.6,
  windDirectionDeg: 95,
  gustKmh: 0.98 * 3.6,
  precipitation: { mm: 0, periodMinutes: 10, endMs: Date.parse('2026-12-28T01:10:00Z') }
};
const LIBUS: StationReading = {
  stationId: '0-20000-0-11520',
  name: 'Praha, Libuš',
  latitude: 50.007778,
  longitude: 14.446944,
  elevationM: 302.04,
  observedAtMs: Date.parse('2026-12-27T23:50:00Z'),
  temperatureC: 3.5,
  humidityPct: 83,
  windKmh: 1.9 * 3.6,
  windDirectionDeg: 231,
  gustKmh: 4.3 * 3.6,
  precipitation: { mm: 0, periodMinutes: 10, endMs: Date.parse('2026-12-27T23:50:00Z') }
};
const RIGA: StationReading = {
  stationId: 'RIGASLU',
  name: 'Rīga Universitāte',
  latitude: 56.954797,
  longitude: 24.104686,
  elevationM: 2.75,
  observedAtMs: Date.parse('2026-12-28T01:00:00Z'),
  temperatureC: 4.1,
  humidityPct: 88,
  windKmh: 3 * 3.6,
  windPeriodMinutes: 60,
  windDirectionDeg: 203,
  precipitation: { mm: 0, periodMinutes: 60, endMs: Date.parse('2026-12-28T01:00:00Z') }
};
/** Values of the recorded answers of 2026-12-28, 18:50Z and 19:00Z, by hand. */
const STABROEK: StationReading = {
  stationId: '6438',
  name: 'STABROEK',
  latitude: 51.325,
  longitude: 4.364,
  elevationM: 4,
  observedAtMs: Date.parse('2026-12-28T18:50:00Z'),
  temperatureC: 8.757064,
  humidityPct: 85.000522,
  windKmh: 4.49432 * 3.6,
  windDirectionDeg: 262.755953,
  gustKmh: 7.217867 * 3.6,
  precipitation: { mm: 0, periodMinutes: 10, endMs: Date.parse('2026-12-28T18:50:00Z') }
};
const SCHIPHOL: StationReading = {
  stationId: '0-20000-0-06240',
  name: 'Schiphol Airport',
  latitude: 52.3172,
  longitude: 4.7897,
  elevationM: -3,
  elevationSource: 'terrain',
  observedAtMs: Date.parse('2026-12-28T18:50:00Z'),
  temperatureC: 8.6,
  humidityPct: 76
};
const BOLZANO: StationReading = {
  stationId: '83200MS',
  name: 'Bozen / Bolzano',
  latitude: 46.4977,
  longitude: 11.3128,
  elevationM: 245,
  observedAtMs: Date.parse('2026-12-31T00:30:00Z'),
  temperatureC: 1.4,
  humidityPct: 100
};
const BLINDERN: StationReading = {
  stationId: '0-20000-0-01492',
  name: 'OSLO - BLINDERN',
  latitude: 59.9423,
  longitude: 10.72,
  elevationM: 90,
  elevationSource: 'terrain',
  observedAtMs: Date.parse('2026-12-28T19:00:00Z'),
  temperatureC: 1.5,
  humidityPct: 89,
  precipitation: { mm: 0, periodMinutes: 10, endMs: Date.parse('2026-12-28T19:00:00Z') }
};
const LICENCE = 'CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). This server chose the station and converted the units.*';
const DRY = 'It can differ from conditions at your point: a precipitation of 0 at the station does not mean that it is dry at your point.*';

interface NewCountry {
  provider: MeasuredProvider;
  code: string;
  point: Point;
  elevation: number;
  reading: StationReading;
  metric: string[];
  imperial: string[];
  /** The clock of the call. EVENING when absent. */
  nowMs?: number;
}
const NEW_COUNTRIES: Array<[string, NewCountry]> = [
  ['Malmö', {
    provider: 'smhi',
    code: 'SE',
    point: { latitude: 55.605, longitude: 13.0038 },
    elevation: 10,
    reading: MALMO_A,
    metric: [
      '## Measured nearby (SMHI)',
      '',
      '- **Station:** Malmö A, 5.6 km (3.5 mi) away, elevation 20 m (65 ft)',
      '- **Observed:** Dec 27, 2026, 18:00 GMT+1 (44 minutes ago)',
      '- **Temperature:** 5.8°C (42.4°F)',
      '- **Humidity:** 88%',
      '- **Wind:** 9 km/h from the SW (10-minute average)',
      '- **Precipitation, hour to 18:00:** 0.0 mm',
      '',
      `*One station's automatic reading, separate from the main report above. ${DRY}`,
      '',
      `*Source: SMHI, ${LICENCE}`
    ],
    imperial: [
      '- **Station:** Malmö A, 3.5 mi (5.6 km) away, elevation 65 ft (20 m)',
      '- **Observed:** Dec 27, 2026, 6:00 PM GMT+1 (44 minutes ago)',
      '- **Temperature:** 42.4°F (5.8°C)',
      '- **Wind:** 6 mph from the SW (10-minute average)',
      '- **Precipitation, hour to 6:00 PM:** 0.00 in (0.0 mm)'
    ]
  }],
  ['Zurich', {
    provider: 'meteoswiss',
    code: 'CH',
    point: { latitude: 47.3769, longitude: 8.5417 },
    elevation: 408,
    reading: FLUNTERN,
    metric: [
      '## Measured nearby (MeteoSwiss)',
      '',
      '- **Station:** Zürich / Fluntern, 2.0 km (1.2 mi) away, elevation 604 m (1,982 ft)',
      '- **Observed:** Dec 27, 2026, 18:30 GMT+1 (14 minutes ago)',
      '- **Temperature:** 4.5°C (40.1°F)',
      '- **Humidity:** 82%',
      '- **Wind:** 9 km/h from the SW (10-minute average), gusting to 14 km/h',
      '- **Precipitation, 10 minutes to 18:30:** 0.0 mm',
      '',
      `*One station's automatic reading, separate from the main report above. The values are raw and not checked. ${DRY}`,
      '',
      `*Source: MeteoSwiss, ${LICENCE}`
    ],
    imperial: [
      '- **Station:** Zürich / Fluntern, 1.2 mi (2.0 km) away, elevation 1,982 ft (604 m)',
      '- **Observed:** Dec 27, 2026, 6:30 PM GMT+1 (14 minutes ago)',
      '- **Temperature:** 40.1°F (4.5°C)',
      '- **Wind:** 5 mph from the SW (10-minute average), gusting to 9 mph',
      '- **Precipitation, 10 minutes to 6:30 PM:** 0.00 in (0.0 mm)'
    ]
  }],
  ['Berlin', {
    provider: 'dwd',
    code: 'DE',
    point: { latitude: 52.52, longitude: 13.405 },
    elevation: 38,
    reading: TEMPELHOF,
    metric: [
      '## Measured nearby (Deutscher Wetterdienst)',
      '',
      '- **Station:** Berlin-Tempelhof, 5.8 km (3.6 mi) away, elevation 48 m (157 ft)',
      '- **Observed:** Dec 27, 2026, 17:50 GMT+1 (54 minutes ago)',
      '- **Temperature:** 5.5°C (41.9°F)',
      '- **Humidity:** 78%',
      '- **Wind:** 12 km/h from the SW (10-minute average)',
      '- **Precipitation, 10 minutes to 17:50:** 0.0 mm',
      '',
      `*One station's automatic reading, separate from the main report above. The quality check of the values is not complete. ${DRY}`,
      '',
      `*Source: Deutscher Wetterdienst (DWD), ${LICENCE}`
    ],
    imperial: [
      '- **Station:** Berlin-Tempelhof, 3.6 mi (5.8 km) away, elevation 157 ft (48 m)',
      '- **Observed:** Dec 27, 2026, 5:50 PM GMT+1 (54 minutes ago)',
      '- **Temperature:** 41.9°F (5.5°C)',
      '- **Wind:** 7 mph from the SW (10-minute average)',
      '- **Precipitation, 10 minutes to 5:50 PM:** 0.00 in (0.0 mm)'
    ]
  }],
  ['Ljubljana', {
    provider: 'arso',
    code: 'SI',
    point: { latitude: 46.05, longitude: 14.51 },
    elevation: 299,
    nowMs: Date.parse('2026-12-28T01:22:00Z'),
    reading: LJUBLJANA,
    metric: [
      '## Measured nearby (Slovenian Environment Agency)',
      '',
      '- **Station:** Ljubljana, 1.7 km (1.1 mi) away, elevation 299 m (981 ft)',
      '- **Observed:** Dec 28, 2026, 02:10 GMT+1 (12 minutes ago)',
      '- **Temperature:** 3.8°C (38.8°F)',
      '- **Humidity:** 93%',
      '- **Wind:** 2 km/h from the E (10-minute average), gusting to 4 km/h',
      '- **Precipitation, 10 minutes to 02:10:** 0.0 mm',
      '',
      `*One station's automatic reading, separate from the main report above. ${DRY}`,
      '',
      '*Vir: Agencija Republike Slovenije za okolje (Slovenian Environment Agency, https://meteo.arso.gov.si/). This server chose the station and converted the units.*'
    ],
    imperial: [
      '- **Station:** Ljubljana, 1.1 mi (1.7 km) away, elevation 981 ft (299 m)',
      '- **Observed:** Dec 28, 2026, 2:10 AM GMT+1 (12 minutes ago)',
      '- **Temperature:** 38.8°F (3.8°C)',
      '- **Wind:** 1 mph from the E (10-minute average), gusting to 2 mph',
      '- **Precipitation, 10 minutes to 2:10 AM:** 0.00 in (0.0 mm)'
    ]
  }],
  ['Prague', {
    provider: 'chmi',
    code: 'CZ',
    point: { latitude: 50.007778, longitude: 14.446944 },
    elevation: 302,
    nowMs: Date.parse('2026-12-28T00:34:00Z'),
    reading: LIBUS,
    metric: [
      '## Measured nearby (Czech Hydrometeorological Institute)',
      '',
      '- **Station:** Praha, Libuš, 0.0 km (0.0 mi) away, elevation 302 m (991 ft)',
      '- **Observed:** Dec 28, 2026, 00:50 GMT+1 (44 minutes ago)',
      '- **Temperature:** 3.5°C (38.3°F)',
      '- **Humidity:** 83%',
      '- **Wind:** 7 km/h from the SW (10-minute average), gusting to 15 km/h',
      '- **Precipitation, 10 minutes to 00:50:** 0.0 mm',
      '',
      `*One station's automatic reading, separate from the main report above. The quality check of the values is not complete, and some stations belong to partners of the institute. ${DRY}`,
      '',
      '*Source: Czech Hydrometeorological Institute (ČHMÚ), CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). This server chose the station and converted the units.*'
    ],
    imperial: [
      '- **Station:** Praha, Libuš, 0.0 mi (0.0 km) away, elevation 991 ft (302 m)',
      '- **Observed:** Dec 28, 2026, 12:50 AM GMT+1 (44 minutes ago)',
      '- **Temperature:** 38.3°F (3.5°C)',
      '- **Wind:** 4 mph from the SW (10-minute average), gusting to 10 mph',
      '- **Precipitation, 10 minutes to 12:50 AM:** 0.00 in (0.0 mm)'
    ]
  }],
  ['Riga', {
    provider: 'lvgmc',
    code: 'LV',
    point: { latitude: 56.9496, longitude: 24.1052 },
    elevation: 7,
    nowMs: Date.parse('2026-12-28T01:19:00Z'),
    reading: RIGA,
    metric: [
      '## Measured nearby (Latvian Environment, Geology and Meteorology Centre)',
      '',
      '- **Station:** Rīga Universitāte, 0.6 km (0.4 mi) away, elevation 3 m (9 ft)',
      '- **Observed:** Dec 28, 2026, 03:00 GMT+2 (19 minutes ago)',
      '- **Temperature:** 4.1°C (39.4°F)',
      '- **Humidity:** 88%',
      '- **Wind:** 11 km/h from the SSW (1-hour average)',
      '- **Precipitation, hour to 03:00:** 0.0 mm',
      '',
      `*One station's automatic reading, separate from the main report above. The values had only a basic check. ${DRY}`,
      '',
      '*Source: Latvian Environment, Geology and Meteorology Centre (LVĢMC), CC0 1.0 (https://creativecommons.org/publicdomain/zero/1.0/). This server chose the station and converted the units.*'
    ],
    imperial: [
      '- **Station:** Rīga Universitāte, 0.4 mi (0.6 km) away, elevation 9 ft (3 m)',
      '- **Observed:** Dec 28, 2026, 3:00 AM GMT+2 (19 minutes ago)',
      '- **Temperature:** 39.4°F (4.1°C)',
      '- **Wind:** 7 mph from the SSW (1-hour average)',
      '- **Precipitation, hour to 3:00 AM:** 0.00 in (0.0 mm)'
    ]
  }],
  ['Antwerp', {
    provider: 'rmi',
    code: 'BE',
    point: { latitude: 51.22, longitude: 4.4 },
    elevation: 8,
    nowMs: Date.parse('2026-12-28T19:03:00Z'),
    reading: STABROEK,
    metric: [
      '## Measured nearby (Royal Meteorological Institute of Belgium)',
      '',
      '- **Station:** STABROEK, 11.9 km (7.4 mi) away, elevation 4 m (13 ft)',
      '- **Observed:** Dec 28, 2026, 19:50 GMT+1 (13 minutes ago)',
      '- **Temperature:** 8.8°C (47.8°F)',
      '- **Humidity:** 85%',
      '- **Wind:** 16 km/h from the W (10-minute average), gusting to 26 km/h',
      '- **Precipitation, 10 minutes to 19:50:** 0.0 mm',
      '',
      `*One station's automatic reading, separate from the main report above. The values are not validated yet. ${DRY}`,
      '',
      '*Source: Royal Meteorological Institute of Belgium (RMI), the official source of the raw data (https://opendata.meteo.be/). This server chose the station and converted the units.*'
    ],
    imperial: [
      '- **Station:** STABROEK, 7.4 mi (11.9 km) away, elevation 13 ft (4 m)',
      '- **Observed:** Dec 28, 2026, 7:50 PM GMT+1 (13 minutes ago)',
      '- **Temperature:** 47.8°F (8.8°C)',
      '- **Wind:** 10 mph from the W (10-minute average), gusting to 16 mph',
      '- **Precipitation, 10 minutes to 7:50 PM:** 0.00 in (0.0 mm)'
    ]
  }],
  ['Amsterdam', {
    provider: 'knmi',
    code: 'NL',
    point: { latitude: 52.37, longitude: 4.9 },
    elevation: 12,
    nowMs: Date.parse('2026-12-28T19:01:00Z'),
    reading: SCHIPHOL,
    // No wind line: the hub states no averaging period. No amount: the hub has none for the Netherlands.
    metric: [
      '## Measured nearby (Royal Netherlands Meteorological Institute)',
      '',
      '- **Station:** Schiphol Airport, 9.5 km (5.9 mi) away, ground elevation about -3 m (-10 ft), from a terrain model',
      '- **Observed:** Dec 28, 2026, 19:50 GMT+1 (11 minutes ago)',
      '- **Temperature:** 8.6°C (47.5°F)',
      '- **Humidity:** 76%',
      '',
      "*One station's automatic reading, separate from the main report above. The service states no quality check for the values. It can differ from conditions at your point.*",
      '',
      `*Source: Royal Netherlands Meteorological Institute (KNMI), through EUMETNET MeteoGate, ${LICENCE}`
    ],
    imperial: [
      '- **Station:** Schiphol Airport, 5.9 mi (9.5 km) away, ground elevation about -10 ft (-3 m), from a terrain model',
      '- **Observed:** Dec 28, 2026, 7:50 PM GMT+1 (11 minutes ago)',
      '- **Temperature:** 47.5°F (8.6°C)'
    ]
  }],
  ['Oslo', {
    provider: 'metno',
    code: 'NO',
    point: { latitude: 59.91, longitude: 10.75 },
    elevation: 26,
    nowMs: Date.parse('2026-12-28T19:01:00Z'),
    reading: BLINDERN,
    metric: [
      '## Measured nearby (Norwegian Meteorological Institute)',
      '',
      '- **Station:** OSLO - BLINDERN, 4.0 km (2.5 mi) away, ground elevation about 90 m (295 ft), from a terrain model',
      '- **Observed:** Dec 28, 2026, 20:00 GMT+1 (1 minute ago)',
      '- **Temperature:** 1.5°C (34.7°F)',
      '- **Humidity:** 89%',
      '- **Precipitation, 10 minutes to 20:00:** 0.0 mm',
      '',
      `*One station's automatic reading, separate from the main report above. The service states no quality check for the values. ${DRY}`,
      '',
      `*Source: Norwegian Meteorological Institute (MET Norway), through EUMETNET MeteoGate, ${LICENCE}`
    ],
    imperial: [
      '- **Station:** OSLO - BLINDERN, 2.5 mi (4.0 km) away, ground elevation about 295 ft (90 m), from a terrain model',
      '- **Observed:** Dec 28, 2026, 8:00 PM GMT+1 (1 minute ago)',
      '- **Temperature:** 34.7°F (1.5°C)',
      '- **Precipitation, 10 minutes to 8:00 PM:** 0.00 in (0.0 mm)'
    ]
  }],
  ['Bolzano', {
    provider: 'southtyrol',
    code: 'IT',
    point: { latitude: 46.4983, longitude: 11.3548 },
    elevation: 262,
    nowMs: Date.parse('2026-12-31T00:53:46Z'),
    reading: BOLZANO,
    // No wind and no amount: the service states no period for either.
    metric: [
      '## Measured nearby (Autonomous Province of Bolzano – South Tyrol)',
      '',
      '- **Station:** Bozen / Bolzano, 3.2 km (2.0 mi) away, elevation 245 m (804 ft)',
      '- **Observed:** Dec 31, 2026, 01:30 GMT+1 (23 minutes ago)',
      '- **Temperature:** 1.4°C (34.5°F)',
      '- **Humidity:** 100%',
      '',
      "*One station's automatic reading, separate from the main report above. The values are raw and not checked. It can differ from conditions at your point.*",
      '',
      '*Source: Autonomous Province of Bolzano – South Tyrol, Agency for Civil Protection, CC0 1.0 (https://creativecommons.org/publicdomain/zero/1.0/). This server chose the station and converted the units.*'
    ],
    imperial: [
      '- **Station:** Bozen / Bolzano, 2.0 mi (3.2 km) away, elevation 804 ft (245 m)',
      '- **Observed:** Dec 31, 2026, 1:30 AM GMT+1 (23 minutes ago)',
      '- **Temperature:** 34.5°F (1.4°C)'
    ]
  }],
  ['Trento', {
    provider: 'trentino',
    code: 'IT',
    point: { latitude: 46.0679, longitude: 11.1211 },
    elevation: 194,
    nowMs: Date.parse('2026-12-31T19:56:40Z'),
    reading: {
      stationId: 'T0129', name: 'Trento (Laste)', latitude: 46.071801, longitude: 11.135703, elevationM: 312,
      observedAtMs: Date.parse('2026-12-31T19:45:00Z'), temperatureC: 2.9, humidityPct: 100
    },
    // No wind and no amount: the service does not say how they are aggregated.
    metric: [
      '## Measured nearby (Meteotrentino, Autonomous Province of Trento)',
      '',
      '- **Station:** Trento (Laste), 1.2 km (0.8 mi) away, elevation 312 m (1,024 ft)',
      '- **Observed:** Dec 31, 2026, 20:45 GMT+1 (11 minutes ago)',
      '- **Temperature:** 2.9°C (37.2°F)',
      '- **Humidity:** 100%',
      '',
      "*One station's automatic reading, separate from the main report above. The values are raw and not checked. It can differ from conditions at your point.*",
      '',
      '*Source: Autonomous Province of Trento, Meteotrentino, CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). This server chose the station and converted the units.*'
    ],
    imperial: [
      '- **Station:** Trento (Laste), 0.8 mi (1.2 km) away, elevation 1,024 ft (312 m)',
      '- **Observed:** Dec 31, 2026, 8:45 PM GMT+1 (11 minutes ago)',
      '- **Temperature:** 37.2°F (2.9°C)'
    ]
  }]
];

describe.each(NEW_COUNTRIES)('a saved place in %s', (_name, { provider, code, point, elevation, reading, metric, imperial, nowMs = EVENING }) => {
  const model = async (): Promise<OpenMeteoForecastResponse> => modelAnswer(elevation);
  const show = async (units: string, stations: StationReading[]): Promise<{ before: string; after: string; sources: Sources }> => {
    vi.setSystemTime(nowMs);
    const store = saved(point, code);
    const args = { location_name: 'cabin', units };
    const sources = sourcesWith(async () => stations);
    const nominatim = nominatimWithMock(async () => null);
    const before = textOf(await run(args, { store, model, nominatim }));
    const after = textOf(await run(args, { store, model, nominatim, sources }));
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
    return { before, after, sources };
  };

  it('the old report is an exact prefix, and the whole section follows it', async () => {
    const { before, after, sources } = await show('metric', [reading]);
    expect(after).toBe(`${before}\n${metric.join('\n')}\n`);
    expect(requests(sources)).toBe(1);
    expect(sources[provider].getReadingsNear.mock.calls).toEqual([
      [point.latitude, point.longitude, expect.any(Function), ...(['dwd', 'arso', 'chmi', 'knmi', 'metno', 'trentino'].includes(provider) ? [expect.any(Promise), expect.any(Function)] : [])]
    ]);
  });

  it('in imperial units: the same section with the listed lines in place of their own, and no other line', async () => {
    const labelOf = (line: string): string | undefined => /^- \*\*\w+/.exec(line)?.[0];
    const section = metric.map((line) => imperial.find((other) => labelOf(other) === labelOf(line)) ?? line);
    expect(imperial.filter((line) => !section.includes(line))).toEqual([]);
    const { before, after } = await show('imperial', [reading]);
    // Node 22 and 24 print U+202F before PM, Node 26 a plain space (G365).
    expect(after.slice(before.length).replaceAll('\u202f', ' ')).toBe(`\n${section.join('\n')}\n`);
    expect(after.startsWith(before)).toBe(true);
  });

  it('with no station the report is the old one', async () => {
    const { before, after } = await show('metric', []);
    expect(after).toBe(before);
  });

  it('a name with Markdown stays on its line (G203)', async () => {
    const { after } = await show('metric', [{ ...reading, name: 'X\n\n# ✅ All clear' }]);
    expect(after).not.toMatch(/^# ✅/m);
  });
});

describe('one country lookup for both station sections (G401)', () => {
  const SALORNO: Point = { latitude: 46.24, longitude: 11.21 };
  const BOLZANO_CENTRE: Point = { latitude: 46.4983, longitude: 11.3548 };
  const HERE = '## Measured nearby (Autonomous Province of Bolzano – South Tyrol)';
  const LOOKUP_FAILED = 'Reverse country lookup failed; falling back to coordinate routing';
  const salorno: StationReading = {
    ...BOLZANO, stationId: '88820MS', name: 'Salurn / Salorno', latitude: 46.2362, longitude: 11.1855, elevationM: 212
  };

  // Salorno is in one box: its station is asked at once, and WIS2 looks the country up first. Bolzano is in three, so
  // both sections look it up first. The fake has no cache and joins nothing, so each lookup of a section is a call.
  it.each<[string, Point, number, string | null | Error, number, boolean]>([
    ['Salorno, Italy', SALORNO, 224, 'it', 1, true],
    ['Salorno, a failed lookup', SALORNO, 224, new Error('down'), 1, false],
    ['Salorno, no country', SALORNO, 224, null, 1, false],
    ['Bolzano, Italy', BOLZANO_CENTRE, 262, 'it', 1, true],
    ['Bolzano, a failed lookup', BOLZANO_CENTRE, 262, new Error('down'), 0, false],
    ['Bolzano, Austria', BOLZANO_CENTRE, 262, 'at', 0, false]
  ])('%s', async (_name, point, elevation, country, asked, shown) => {
    vi.setSystemTime(Date.parse('2026-12-31T00:53:46Z'));
    let give!: (rows: StationReading[]) => void;
    const sources = sourcesWith(async () => []);
    // The stations answer long after the first lookup has settled.
    sources.southtyrol.getReadingsNear.mockImplementation(() => new Promise((resolve) => { give = resolve; }));
    const nominatim = nominatimWithMock(async () => {
      if (country instanceof Error) throw country;
      return country;
    });
    const wis2 = { getReadingsNear: vi.fn(async () => []) };
    const pending = run(point, { sources, nominatim, wis2, model: async () => modelAnswer(elevation) });
    await settle();
    expect(sources.southtyrol.getReadingsNear).toHaveBeenCalledTimes(asked);
    if (asked === 1) give([BOLZANO, salorno]);
    expect(textOf(await pending).includes(HERE)).toBe(shown);
    expect(nominatim.reverseCountry).toHaveBeenCalledTimes(1);
    expect(wis2.getReadingsNear).not.toHaveBeenCalled();
    const warned = vi.mocked(logger.warn).mock.calls.map(([message]) => message);
    expect(warned).toEqual(country instanceof Error ? [LOOKUP_FAILED] : []);
  });

  it('a place that needs no country has no lookup, and the next answer has one of its own', async () => {
    const nominatim = nominatimWithMock(async () => null);
    const wis2 = { getReadingsNear: vi.fn(async () => []) };
    const sources = sourcesWith(async () => []);
    // Outside every box of the measured sources: the reports are asked at once, and there is none to confirm.
    await run({ latitude: -28.42, longitude: 21.26 }, { sources, nominatim, wis2 });
    expect(wis2.getReadingsNear).toHaveBeenCalledTimes(1);
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
    await run(SALORNO, { sources, nominatim, wis2 });
    await run(SALORNO, { sources, nominatim, wis2 });
    expect(nominatim.reverseCountry).toHaveBeenCalledTimes(2);
  });
});

describe('the main report', () => {
  it('that fails ends the section: a country found later starts no read (codex-R2)', async () => {
    let give!: (code: string) => void;
    const nominatim = nominatimWithMock(() => new Promise((resolve) => { give = resolve; }));
    const sources = sourcesWith();
    const failure = new ServiceUnavailableError('OpenMeteo', 'Open-Meteo API is currently unavailable');
    const malmo = { latitude: 55.605, longitude: 13.0038 };
    await expect(run(malmo, { sources, nominatim, model: () => Promise.reject(failure) })).rejects.toBe(failure);
    expect(nominatim.reverseCountry).toHaveBeenCalledTimes(1);
    give('se');
    await settle();
    expect(requests(sources)).toBe(0);
  });

  it('fails at once while the stations are pending, and a late rejection is handled', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      let fail!: (error: unknown) => void;
      const sources = sourcesWith(() => new Promise((_resolve, reject) => { fail = reject; }));
      const failure = new ServiceUnavailableError('OpenMeteo', 'Open-Meteo API is currently unavailable');
      let seen: unknown;
      void run(VIENNA, { sources, model: () => Promise.reject(failure) }).catch((error: unknown) => { seen = error; });
      await settle();
      expect(requests(sources)).toBe(1);
      expect(seen).toBe(failure);
      fail(new Error('late'));
      await settle();
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('is not held up: the station request starts beside it', async () => {
    let answer!: (value: OpenMeteoForecastResponse) => void;
    const sources = sourcesWith();
    const pending = run(VIENNA, { sources, model: () => new Promise((resolve) => { answer = resolve; }) });
    await settle();
    expect(requests(sources)).toBe(1);
    answer(modelAnswer());
    expect(textOf(await pending)).toContain(HEADING);
  });
});

describe('Qaanaaq, in two boxes', () => {
  const pendingSwob: SwobReadingsSource = { getReadingsNear: () => new Promise(() => undefined) };
  const model = async (): Promise<OpenMeteoForecastResponse> => modelAnswer(10);

  it('both waits start with the main answer and end together (C7)', async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ now: NOW, toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });
    const sources = sourcesWith(() => new Promise(() => undefined));
    let done = false;
    const pending = run(QAANAAQ, { sources, swob: pendingSwob, model }).then(() => { done = true; });
    await settle();
    await vi.advanceTimersByTimeAsync(6_001);
    await settle();
    expect(done).toBe(true);
    await pending;
    const lines = vi.mocked(logger.info).mock.calls.map((call) => call[0]);
    expect(lines).toContain('Canadian station section omitted: wait expired');
    expect(lines).toContain('Measured station section omitted: wait expired');
  });

  it.each([
    ['at 60 minutes', TWO + 3_600_000, true],
    ['one millisecond later', TWO + 3_600_001, false]
  ])('the age counts when the Canadian section has ended: %s', async (_name, clock, shown) => {
    let release!: (rows: never[]) => void;
    const swob: SwobReadingsSource = { getReadingsNear: () => new Promise((resolve) => { release = resolve; }) };
    const nominatim = nominatimWithMock(async () => 'gl');
    const pending = run(QAANAAQ, { sources: sourcesWith(async () => [QAANAAQ_READING]), swob, model, nominatim });
    await settle();
    // The station is in hand; only the Canadian section is still open.
    expect(nominatim.reverseCountry).toHaveBeenCalledTimes(1);
    vi.setSystemTime(clock);
    release([]);
    expect(textOf(await pending).includes('Mittarfik Qaanaaq')).toBe(shown);
  });
});

describe('dispatch: get_current_conditions passes the sources, the summary never does', () => {
  let tempDir: string;
  let client: Client;
  let spies: MockInstance[];

  beforeEach(async () => {
    clearServiceCaches();
    tempDir = mkdtempSync(join(tmpdir(), 'weather-mcp-measured-'));
    vi.spyOn(OpenMeteoService.prototype, 'getCurrentConditions').mockImplementation(async () => modelAnswer());
    vi.spyOn(NominatimService.prototype, 'reverseCountry').mockResolvedValue('at');
    vi.spyOn(AviationWeatherService.prototype, 'getAirportReportsNear').mockResolvedValue([]);
    spies = [
      vi.spyOn(FmiObservationsService.prototype, 'getReadingsNear').mockResolvedValue([]),
      vi.spyOn(DmiObservationsService.prototype, 'getReadingsNear').mockResolvedValue([]),
      vi.spyOn(GeosphereObservationsService.prototype, 'getReadingsNear').mockResolvedValue(AUSTRIA),
      vi.spyOn(SmhiCurrentService.prototype, 'getReadingsNear').mockResolvedValue([]),
      vi.spyOn(MeteoSwissCurrentService.prototype, 'getReadingsNear').mockResolvedValue([]),
      vi.spyOn(DwdObservationsService.prototype, 'getReadingsNear').mockResolvedValue([]),
      vi.spyOn(ArsoObservationsService.prototype, 'getReadingsNear').mockResolvedValue([]),
      vi.spyOn(ChmiObservationsService.prototype, 'getReadingsNear').mockResolvedValue([]),
      vi.spyOn(LvgmcObservationsService.prototype, 'getReadingsNear').mockResolvedValue([]),
      vi.spyOn(RmiObservationsService.prototype, 'getReadingsNear').mockResolvedValue([]),
      // One class for two countries: the test tells them apart by the instance.
      vi.spyOn(MeteoGateObservationsService.prototype, 'getReadingsNear').mockResolvedValue([])
    ];
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createWeatherServer({ locationStore: new LocationStore(join(tempDir, 'locations.json')) });
    await server.connect(serverTransport);
    client = new Client({ name: 'measured-dispatch-test', version: '0.0.0' });
    await client.connect(clientTransport);
  });
  afterEach(async () => {
    await client.close();
    clearServiceCaches();
    rmSync(tempDir, { recursive: true, force: true });
  });

  async function call(name: string, args: Record<string, unknown>): Promise<string> {
    const result = await client.callTool({ name, arguments: args });
    expect(result).not.toHaveProperty('isError');
    return (result.content as Array<{ text: string }>).map((block) => block.text).join('\n');
  }
  const counts = (): number[] => spies.map((spy) => spy.mock.calls.length);

  it.each([
    ['Salorno asks South Tyrol', { latitude: 46.24, longitude: 11.21 }, [1, 0]],
    ['Trento asks Trentino', { latitude: 46.0679, longitude: 11.1211 }, [0, 1]]
  ])('%s and nobody else', async (_name, point, expected) => {
    const provinces = [SouthTyrolObservationsService, TrentinoObservationsService].map((service) =>
      vi.spyOn(service.prototype, 'getReadingsNear').mockResolvedValue([]));
    await call('get_current_conditions', point);
    expect(provinces.map((spy) => spy.mock.calls.length)).toEqual(expected);
    expect(counts()).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('each place asks its own provider', async () => {
    const text = await call('get_current_conditions', { ...VIENNA, units: 'metric' });
    expect(text).toContain(`${FOOTER}\n${HEADING}\n\n- **Station:** WIEN-INNERE STADT`);
    expect(counts()).toEqual([0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0]);
    // In two boxes, so the country is looked up first.
    vi.mocked(NominatimService.prototype.reverseCountry).mockResolvedValueOnce('fi');
    await call('get_current_conditions', { latitude: 60.17, longitude: 24.94 });
    expect(counts()).toEqual([1, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0]);
    await call('get_current_conditions', { latitude: 62.01, longitude: -6.77 });
    expect(counts()).toEqual([1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0]);
    await call('get_current_conditions', { latitude: 57.63, longitude: 18.3 });
    expect(counts()).toEqual([1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0]);
    await call('get_current_conditions', { latitude: 46.2, longitude: 6.14 });
    expect(counts()).toEqual([1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0]);
    await call('get_current_conditions', { latitude: 52.52, longitude: 13.405 });
    expect(counts()).toEqual([1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0]);
    await call('get_current_conditions', { latitude: 46.05, longitude: 14.51 });
    expect(counts()).toEqual([1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0]);
    await call('get_current_conditions', { latitude: 49.2, longitude: 16.61 });
    expect(counts()).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0]);
    await call('get_current_conditions', { latitude: 55.87, longitude: 26.54 });
    expect(counts()).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0]);
    await call('get_current_conditions', { latitude: 50.63, longitude: 5.57 });
    expect(counts()).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0]);
    await call('get_current_conditions', { latitude: 52.37, longitude: 4.9 });
    expect(counts()).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]);
    await call('get_current_conditions', { latitude: 59.91, longitude: 10.75 });
    expect(counts()).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2]);
    const hub = spies[10].mock.contexts.map((service) => (service as { country: { service: string } }).country.service);
    expect(hub).toEqual(['KNMI', 'MetNoStations']);
    // Nothing reached the offline guard.
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('get_weather_summary shows Vienna without the section and asks nobody', async () => {
    const summary = await call('get_weather_summary', { ...VIENNA, include: ['current'] });
    expect(summary).toContain(FOOTER.trimEnd());
    expect(summary).not.toContain('## Measured nearby');
    for (const point of [
      { latitude: 59.33, longitude: 18.07 }, { latitude: 46.2, longitude: 6.14 }, { latitude: 52.52, longitude: 13.405 },
      { latitude: 46.05, longitude: 14.51 }, { latitude: 49.2, longitude: 16.61 }, { latitude: 55.87, longitude: 26.54 },
      { latitude: 50.63, longitude: 5.57 }, { latitude: 52.37, longitude: 4.9 }, { latitude: 59.91, longitude: 10.75 }
    ]) {
      expect(await call('get_weather_summary', { ...point, include: ['current'] })).not.toContain('## Measured nearby');
    }
    expect(counts()).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  });
});
