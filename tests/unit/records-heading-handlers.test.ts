/**
 * The records line never lands under another section's heading (records-heading T2).
 *
 * Driven through the real handlers (G45), one row per call site of
 * `renderNormalsSection` (S1-S5). With every normals line overflowing, the
 * normals section is empty; the records line must then carry its own
 * `## 📊 Climate Context` heading, and the slice between heading and records
 * must hold no other heading (G96).
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import { dayOfYearIndex } from '../../src/services/acis.js';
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
import type { DailyRecords, DailyRecordSlot } from '../../src/types/acis.js';

afterEach(() => {
  vi.useRealTimers();
});

const SEATTLE = { latitude: 47.6062, longitude: -122.3321 };
const OBSERVED_ISO = '2024-07-15T03:00:00Z';
const OBSERVED_MS = Date.parse(OBSERVED_ISO);

function pinClock(): void {
  // Fake Date only; 20 minutes after the observation, so it is fresh.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(OBSERVED_MS + 20 * 60000));
}

function textOf(result: { content: Array<{ type: string; text: string }> }): string {
  return result.content.map(b => b.text).join('\n');
}

const OVERFLOW = { tempHigh: Number.MAX_VALUE, tempLow: -Number.MAX_VALUE, precipitation: 1e306 };
const ORDINARY = { tempHigh: 70, tempLow: 50, precipitation: 0.1 };
type NormalsFixture = typeof OVERFLOW;

function buildOpenMeteoFake(normals: NormalsFixture, extra: Record<string, unknown> = {}) {
  return {
    getWeatherDescription: vi.fn((code: number) => `TESTWX-${code}`),
    getClimateNormals: vi.fn().mockResolvedValue({ ...normals, source: 'Open-Meteo', month: 7, day: 14 }),
    ...extra,
  };
}

const nceiFake = { isAvailable: vi.fn().mockReturnValue(false) };

function buildAcisFake(working: boolean) {
  if (!working) {
    return {
      findRecordsStation: vi.fn().mockRejectedValue(new Error('acis down')),
      getDailyRecords: vi.fn().mockRejectedValue(new Error('acis down')),
    };
  }
  const days: DailyRecordSlot[] = Array.from({ length: 366 }, () => ({}));
  days[dayOfYearIndex(7, 14)] = { high: { value: 99, year: 1977 }, low: { value: 41, year: 1953 } };
  const records: DailyRecords = { stationName: 'Test Station', porStartYear: 1945, days };
  return {
    findRecordsStation: vi.fn().mockResolvedValue({ id: 'TESTthr', name: records.stationName, porStartYear: 1945 }),
    getDailyRecords: vi.fn().mockResolvedValue(records),
  };
}

function buildMetarObservation(): MetarObservation {
  return {
    icaoId: 'KSEA',
    name: 'Seattle-Tacoma Intl',
    lat: SEATTLE.latitude + 0.01,
    lon: SEATTLE.longitude + 0.01,
    elev: 130,
    obsTime: Math.round(OBSERVED_MS / 1000),
    reportTime: OBSERVED_ISO,
    receiptTime: OBSERVED_ISO,
    rawOb: 'METAR KSEA 150300Z 19006KT 10SM FEW250 20/10 A3000',
    metarType: 'METAR',
    qcField: 0,
    temp: 20,
    dewp: 10,
    wdir: 190,
    wspd: 6,
    altim: 1015,
    visib: 10,
    clouds: [{ cover: 'FEW', base: 25000 }],
    fltCat: 'VFR',
  } as MetarObservation;
}

function buildPeriod(): ForecastPeriod {
  return {
    number: 1,
    name: 'Tonight',
    startTime: '2024-07-14T18:00:00-07:00',
    endTime: '2024-07-15T06:00:00-07:00',
    isDaytime: false,
    temperature: 58,
    temperatureUnit: 'F',
    temperatureTrend: null,
    probabilityOfPrecipitation: { unitCode: 'wmoUnit:percent', value: null },
    dewpoint: { unitCode: 'wmoUnit:degC', value: 10 },
    relativeHumidity: { unitCode: 'wmoUnit:percent', value: 50 },
    windSpeed: '5 mph',
    windDirection: 'N',
    icon: '',
    shortForecast: 'Clear',
    detailedForecast: 'Clear.',
  } as ForecastPeriod;
}


const STORE = {} as unknown as LocationStore;
const GEO = {} as unknown as GeocodingService;

interface Fixture { normals: NormalsFixture; acisWorks: boolean }

// --- S1: forecast, NOAA ------------------------------------------------------

async function runS1({ normals, acisWorks }: Fixture): Promise<string> {
  pinClock();
  const forecast = {
    properties: {
      units: 'us',
      forecastGenerator: 'test',
      generatedAt: '2024-07-14T17:00:00-07:00',
      updateTime: '2024-07-14T17:00:00-07:00',
      validTimes: '2024-07-14T17:00:00-07:00/P7D',
      elevation: { unitCode: 'wmoUnit:m', value: 10 },
      periods: [buildPeriod()],
    },
  };
  const noaa = {
    getPointData: vi.fn().mockResolvedValue({
      properties: { gridId: 'SEW', gridX: 1, gridY: 1, timeZone: 'America/Los_Angeles' },
    }),
    getForecast: vi.fn().mockResolvedValue(forecast),
    getHourlyForecast: vi.fn().mockResolvedValue(forecast),
    getGridpointData: vi.fn().mockRejectedValue(new Error('not needed')),
    getGridpointDataByCoordinates: vi.fn().mockRejectedValue(new Error('not needed')),
  };
  const result = await handleGetForecast(
    { ...SEATTLE, include_normals: true, units: 'metric' },
    noaa as unknown as NOAAService,
    buildOpenMeteoFake(normals) as unknown as OpenMeteoService,
    STORE,
    GEO,
    nceiFake as unknown as NCEIService,
    buildAcisFake(acisWorks) as unknown as AcisService
  );
  return textOf(result);
}

// --- S2: forecast, Open-Meteo ------------------------------------------------

async function runS2({ normals, acisWorks }: Fixture): Promise<string> {
  const response: OpenMeteoForecastResponse = {
    latitude: SEATTLE.latitude,
    longitude: SEATTLE.longitude,
    generationtime_ms: 0.1,
    utc_offset_seconds: -25200,
    timezone: 'America/Los_Angeles',
    timezone_abbreviation: 'PDT',
    elevation: 35,
    daily: {
      time: ['2024-07-14', '2024-07-15'],
      temperature_2m_max: [25, 26],
      temperature_2m_min: [12, 13],
    },
  };
  const openMeteo = buildOpenMeteoFake(normals, { getForecast: vi.fn().mockResolvedValue(response) });
  const result = await handleGetForecast(
    { ...SEATTLE, source: 'openmeteo', include_normals: true, units: 'metric' },
    {} as unknown as NOAAService,
    openMeteo as unknown as OpenMeteoService,
    STORE,
    GEO,
    nceiFake as unknown as NCEIService,
    buildAcisFake(acisWorks) as unknown as AcisService
  );
  return textOf(result);
}

// --- S3: current, NOAA -------------------------------------------------------

async function runS3({ normals, acisWorks }: Fixture): Promise<string> {
  pinClock();
  const observation = {
    properties: {
      '@id': `https://api.weather.gov/stations/KSEA/observations/${OBSERVED_ISO}`,
      elevation: { unitCode: 'wmoUnit:m', value: 130 },
      station: 'https://api.weather.gov/stations/KSEA',
      timestamp: '2024-07-15T03:00:00+00:00',
      textDescription: 'Clear',
      temperature: { unitCode: 'wmoUnit:degC', value: 20 },
      dewpoint: { unitCode: 'wmoUnit:degC', value: 10 },
      windDirection: { unitCode: 'wmoUnit:degree_(angle)', value: 270 },
      windSpeed: { unitCode: 'wmoUnit:km_h-1', value: 10 },
      relativeHumidity: { unitCode: 'wmoUnit:percent', value: 50 },
    },
  };
  const noaa = {
    getStations: vi.fn().mockResolvedValue({
      type: 'FeatureCollection',
      features: [{
        properties: {
          '@id': 'https://api.weather.gov/stations/KSEA',
          elevation: { unitCode: 'wmoUnit:m', value: 130 },
          stationIdentifier: 'KSEA',
          name: 'Seattle',
          timeZone: 'America/Los_Angeles',
        },
      }],
    }),
    getLatestObservation: vi.fn().mockResolvedValue(observation),
    getGridpointDataByCoordinates: vi.fn().mockRejectedValue(new Error('not requested')),
  };
  const result = await handleGetCurrentConditions(
    { ...SEATTLE, include_normals: true, units: 'metric' },
    noaa as unknown as NOAAService,
    buildOpenMeteoFake(normals) as unknown as OpenMeteoService,
    nceiFake as unknown as NCEIService,
    STORE,
    GEO,
    buildAcisFake(acisWorks) as unknown as AcisService
  );
  return textOf(result);
}

// --- S4: current, Open-Meteo -------------------------------------------------

async function runS4({ normals, acisWorks }: Fixture): Promise<string> {
  const response = {
    latitude: SEATTLE.latitude,
    longitude: SEATTLE.longitude,
    utc_offset_seconds: -25200,
    timezone: 'America/Los_Angeles',
    timezone_abbreviation: 'PDT',
    elevation: 35,
    current: { time: '2024-07-14T20:00', temperature_2m: 20, weather_code: 0 },
    daily: { time: ['2024-07-14'], temperature_2m_max: [25], temperature_2m_min: [12] },
  };
  const openMeteo = buildOpenMeteoFake(normals, { getCurrentConditions: vi.fn().mockResolvedValue(response) });
  const result = await handleGetCurrentConditions(
    { ...SEATTLE, source: 'openmeteo', include_normals: true, units: 'metric' },
    {} as unknown as NOAAService,
    openMeteo as unknown as OpenMeteoService,
    nceiFake as unknown as NCEIService,
    STORE,
    GEO,
    buildAcisFake(acisWorks) as unknown as AcisService
  );
  return textOf(result);
}

// --- S5: current, METAR ------------------------------------------------------

async function runS5({ normals, acisWorks }: Fixture): Promise<string> {
  pinClock();
  const aviation = { getMetarsInBoundingBox: vi.fn().mockResolvedValue([buildMetarObservation()]) };
  const noaa = {
    getStations: vi.fn().mockRejectedValue(new Error('not expected')),
    getLatestObservation: vi.fn().mockRejectedValue(new Error('not expected')),
  };
  const result = await handleGetCurrentConditions(
    { ...SEATTLE, source: 'metar', include_normals: true, units: 'metric' },
    noaa as unknown as NOAAService,
    buildOpenMeteoFake(normals) as unknown as OpenMeteoService,
    nceiFake as unknown as NCEIService,
    STORE,
    GEO,
    buildAcisFake(acisWorks) as unknown as AcisService,
    aviation as unknown as AviationWeatherService
  );
  return textOf(result);
}

const SITES: Array<[string, (f: Fixture) => Promise<string>]> = [
  ['S1 forecast, NOAA', runS1],
  ['S2 forecast, Open-Meteo', runS2],
  ['S3 current, NOAA', runS3],
  ['S4 current, Open-Meteo', runS4],
  ['S5 current, METAR', runS5],
];

const HEADING = '## 📊 Climate Context';

// Headings and the records line are matched at a line start (G96): an
// indented heading is a code block, not a section.
const HEADING_LINE = /^## 📊 Climate Context$/gm;
const RECORDS_LINE = /^\*\*Records for /m;

function headingCount(text: string): number {
  return (text.match(HEADING_LINE) ?? []).length;
}

function headingIndex(text: string): number {
  return text.search(/^## 📊 Climate Context$/m);
}

describe.each(SITES)('%s', (_name, run) => {
  it('overflowing normals + working records: the records line gets its own heading', async () => {
    const text = await run({ normals: OVERFLOW, acisWorks: true });
    expect(text).not.toContain('**Normal ');
    expect(headingCount(text)).toBe(1);
    const h = headingIndex(text);
    const r = text.search(RECORDS_LINE);
    expect(h).toBeGreaterThanOrEqual(0);
    expect(r).toBeGreaterThan(h);
    const between = text.slice(h + HEADING.length, r);
    expect(between).not.toMatch(/^#{1,6} /m);
  });

  it('ordinary normals: heading, then the normals, then the records', async () => {
    const text = await run({ normals: ORDINARY, acisWorks: true });
    expect(headingCount(text)).toBe(1);
    const h = headingIndex(text);
    const n = text.search(/^\*\*Normal High:\*\*/m);
    const r = text.search(RECORDS_LINE);
    expect(h).toBeGreaterThanOrEqual(0);
    expect(n).toBeGreaterThan(h);
    expect(r).toBeGreaterThan(n);
  });

  it('overflowing normals + failing records: no heading, no records line', async () => {
    const text = await run({ normals: OVERFLOW, acisWorks: false });
    expect(text).not.toContain('Climate Context');
    expect(text).not.toContain('**Records for');
    // The rest of the answer is intact: it is exactly the working-records
    // answer with its climate block removed, not an empty or truncated body.
    const withRecords = await run({ normals: OVERFLOW, acisWorks: true });
    const h = headingIndex(withRecords);
    const block = withRecords.slice(h - 1).match(/^\n## 📊 Climate Context\n\n[^\n]*\n\n[^\n]*\n\n[^\n]*\n/);
    expect(block).not.toBeNull();
    expect(text).toBe(withRecords.slice(0, h - 1) + withRecords.slice(h - 1 + (block?.[0].length ?? 0)));
    expect(text.length).toBeGreaterThan(100);
  });

  it('ordinary normals + failing records: heading and normals stay, no records line', async () => {
    const text = await run({ normals: ORDINARY, acisWorks: false });
    expect(headingCount(text)).toBe(1);
    expect(text.search(/^\*\*Normal High:\*\*/m)).toBeGreaterThan(headingIndex(text));
    expect(text).not.toContain('**Records for');
  });
});
