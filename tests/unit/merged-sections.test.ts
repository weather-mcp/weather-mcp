/**
 * Features that were built apart and meet in one answer: the airport section beside the stations of Trentino, Niue and
 * Tokelau, its place in the waits, the answer for a place with no source of warnings, and the French tide gauge
 * beside an airport report of the same place. Plain fakes, no network.
 */

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.WEATHER_DEFAULT_LOCATION = '';
  process.env.CACHE_ENABLED = 'false';
});

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import { clearServiceCaches, createWeatherServer } from '../../src/server/weatherServer.js';
import { AviationWeatherService } from '../../src/services/aviationWeather.js';
import { CoopsService } from '../../src/services/coops.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { NdbcService } from '../../src/services/ndbc.js';
import { NOAAService } from '../../src/services/noaa.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { ShomService } from '../../src/services/shom.js';
import { Wis2ObservationsService } from '../../src/services/wis2Observations.js';
import type { OpenMeteoForecastResponse, OpenMeteoMarineResponse } from '../../src/types/openmeteo.js';
import type { SavedLocation } from '../../src/types/savedLocations.js';
import { readAirportRow, type AirportRow } from '../../src/utils/airportReport.js';
import { logger } from '../../src/utils/logger.js';
import { parseShomGauges, parseShomReadings } from '../../src/utils/shomTideGauges.js';
import { nominatimWithMock } from '../helpers/nominatimFakes.js';

const NOW = Date.parse('2027-01-01T07:33:00Z');
const SEVEN = Date.parse('2027-01-01T07:00:00Z');
const AIRPORT = '## Measured nearby (airport report)';

interface Point { latitude: number; longitude: number }
const TRENTO: Point = { latitude: 46.0679, longitude: 11.1211 };
const ALOFI: Point = { latitude: -19.055, longitude: -169.918 };
const NUKUNONU: Point = { latitude: -9.2, longitude: -171.848 };

const model = (timezone: string): OpenMeteoForecastResponse => ({
  latitude: 0, longitude: 0, utc_offset_seconds: 0, timezone, timezone_abbreviation: 'GMT', elevation: 10,
  current_units: { time: 'iso8601', interval: 'seconds', temperature_2m: '°C' },
  current: {
    time: '2027-01-01T07:30', interval: 900, temperature_2m: 20, relative_humidity_2m: 90, apparent_temperature: 20, dew_point_2m: 18,
    is_day: 1, precipitation: 0, weather_code: 3, cloud_cover: 90, pressure_msl: 1010, wind_speed_10m: 5, wind_direction_10m: 90, wind_gusts_10m: 8
  }
} as unknown as OpenMeteoForecastResponse);

const airportAt = (point: Point): AirportRow[] => [readAirportRow({
  icaoId: 'TEST', name: 'Near Airport', lat: point.latitude, lon: point.longitude, elev: 6, obsTime: SEVEN / 1000,
  reportTime: '', receiptTime: '', rawOb: 'METAR TEST 010700Z 07004KT 21/19 Q1012', metarType: 'METAR', qcField: 0,
  temp: 21, dewp: 19, wdir: 70, wspd: 4, wgst: null, wxString: '-RA'
})].flatMap((row) => row ?? []);

type Read = Mock<(...args: unknown[]) => Promise<unknown[]>>;
const reader = (read: () => Promise<unknown[]>): Read => vi.fn(read);
const later = (ms: number, rows: unknown[]) => async (): Promise<unknown[]> => {
  await new Promise((resolve) => setTimeout(resolve, ms));
  return rows;
};

/** One call by coordinates, with the country found by lookup, or of a saved place whose country is known. */
async function conditions(
  point: Point, code: string, saved: boolean, from: { airport?: Read; trentino?: Read; wis2?: Read }
): Promise<{ text: string; lookups: number }> {
  const country = nominatimWithMock(async () => code);
  const optional: unknown[] = Array(11).fill(undefined);
  optional[6] = country.service;
  optional[8] = from.trentino && { trentino: { getReadingsNear: from.trentino } };
  optional[10] = from.wis2 && { getReadingsNear: from.wis2 };
  const all: unknown[] = [
    { units: 'metric', ...(saved ? { location_name: 'here' } : point) },
    {},
    { getCurrentConditions: async () => model('Europe/Rome'), getWeatherDescription: () => 'TESTWX' },
    { isAvailable: () => false },
    { get: () => ({ name: 'Here', ...point, country_code: code, saved_at: '', updated_at: '' }) },
    {},
    ...optional,
    from.airport && { getAirportReportsNear: from.airport }
  ];
  const answer = await handleGetCurrentConditions(...(all as unknown as Parameters<typeof handleGetCurrentConditions>));
  return { text: answer.content.map((block) => block.text).join('\n'), lookups: country.reverseCountry.mock.calls.length };
}

const station = (point: Point, centre?: string): object => ({
  stationId: '1', name: 'NATIONAL', ...point, elevationM: 10, observedAtMs: NOW - 600_000, temperatureC: 19, humidityPct: 80,
  ...(centre === undefined ? {} : { centre })
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  for (const level of ['debug', 'info', 'warn', 'error'] as const) vi.spyOn(logger, level).mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe.each([['by coordinates', false], ['a saved place', true]])('the airport beside a new station source, %s', (_name, saved) => {
  it('Trentino: no request and the same answer with a station, one request without', async () => {
    const airport = reader(async () => airportAt(TRENTO));
    const trentino = (): Read => reader(async () => [station(TRENTO)]);
    const without = await conditions(TRENTO, 'it', saved, { trentino: trentino() });
    expect(without.text).toContain('## Measured nearby (Meteotrentino, Autonomous Province of Trento)');
    expect(await conditions(TRENTO, 'it', saved, { trentino: trentino(), airport })).toEqual(without);
    expect(airport).not.toHaveBeenCalled();

    const { text } = await conditions(TRENTO, 'it', saved, { trentino: reader(async () => []), airport });
    expect(text.match(/## Measured nearby.*/g)).toEqual([AIRPORT]);
    expect(airport).toHaveBeenCalledTimes(1);
  });

  // WIS2 countries have few stations, so there the request starts beside the main one; only its text gives way.
  it.each([['Niue', ALOFI, 'nu'], ['Tokelau', NUKUNONU, 'tk']] as const)('%s: the same answer with a station, the airport without', async (name, point, code) => {
    const airport = reader(async () => airportAt(point));
    const wis2 = (): Read => reader(async () => [station(point, `${code}-metservice`)]);
    const without = await conditions(point, code, saved, { wis2: wis2() });
    expect(without.text).toContain(`## Measured nearby (MetService (NZ), ${name})`);
    expect(await conditions(point, code, saved, { wis2: wis2(), airport })).toEqual(without);
    expect(airport).toHaveBeenCalledTimes(1);

    const { text } = await conditions(point, code, saved, { wis2: reader(async () => []), airport });
    expect(text.match(/## Measured nearby.*/g)).toEqual([AIRPORT]);
  });
});

describe('the waits do not add up', () => {
  // The longest wait of a station section is 6 s after the main answer, and the airport's ends with it.
  it.each([
    ['Trentino hangs', 60_000, 60_000, 6_000, 0, false],
    ['Trentino has nothing after 5 s, and the airport hangs', 5_000, 60_000, 6_000, 1, false],
    ['Trentino has nothing after 5 s, and the airport takes 0.9 s', 5_000, 900, 5_900, 1, true]
  ])('%s', async (_name, trentinoMs, airportMs, endMs, requests, shown) => {
    vi.useRealTimers();
    vi.useFakeTimers({ now: NOW });
    const airport = reader(later(airportMs, airportAt(TRENTO)));
    let text: string | undefined;
    void conditions(TRENTO, 'it', true, { trentino: reader(later(trentinoMs, [])), airport }).then((answer) => { text = answer.text; });
    await vi.advanceTimersByTimeAsync(endMs - 1);
    expect(text).toBeUndefined();
    await vi.advanceTimersByTimeAsync(2);
    expect(text).toContain('TESTWX');
    expect(text?.includes(AIRPORT)).toBe(shown);
    expect(airport).toHaveBeenCalledTimes(requests);
  });

  it('Niue: WIS2 and the airport both hang, side by side', async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ now: NOW });
    let text: string | undefined;
    const hang = later(60_000, []);
    void conditions(ALOFI, 'nu', true, { wis2: reader(hang), airport: reader(hang) }).then((answer) => { text = answer.text; });
    await vi.advanceTimersByTimeAsync(5_999);
    expect(text).toBeUndefined();
    await vi.advanceTimersByTimeAsync(2);
    expect(text).toContain('TESTWX');
    expect(text).not.toContain('## Measured nearby');
  });
});

describe('through the dispatch', () => {
  const fixture = (name: string): string => readFileSync(new URL(`../fixtures/shom/${name}`, import.meta.url), 'utf8');
  const PAPEETE: Point = { latitude: -17.535, longitude: -149.57 };
  const BREST: Point = { latitude: 48.39, longitude: -4.486 };

  async function withClient(ask: (call: (name: string, args: object) => Promise<string>) => Promise<void>): Promise<void> {
    clearServiceCaches();
    const dir = mkdtempSync(join(tmpdir(), 'weather-mcp-merged-'));
    const store = new LocationStore(join(dir, 'locations.json'));
    const stamp = '2026-01-01T00:00:00.000Z';
    store.set('papeete', { name: 'Papeete', ...PAPEETE, country_code: 'PF', saved_at: stamp, updated_at: stamp } as SavedLocation);
    store.set('brest', { name: 'Brest', ...BREST, country_code: 'FR', saved_at: stamp, updated_at: stamp } as SavedLocation);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await createWeatherServer({ locationStore: store }).connect(serverTransport);
    const client = new Client({ name: 'merged-sections-test', version: '0.0.0' });
    await client.connect(clientTransport);
    try {
      await ask(async (name, args) =>
        ((await client.callTool({ name, arguments: { ...args } })).content as Array<{ text: string }>).map((block) => block.text).join('\n'));
    } finally {
      await client.close();
      clearServiceCaches();
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it('a place with no source of warnings: the airport report does not touch what the alerts say', async () => {
    vi.spyOn(OpenMeteoService.prototype, 'getCurrentConditions').mockResolvedValue(model('Pacific/Tahiti'));
    vi.spyOn(Wis2ObservationsService.prototype, 'getReadingsNear').mockResolvedValue([]);
    const airport = vi.spyOn(AviationWeatherService.prototype, 'getAirportReportsNear').mockResolvedValue(airportAt(PAPEETE));
    await withClient(async (call) => {
      const current = await call('get_current_conditions', { location_name: 'papeete', units: 'metric' });
      expect(current).toContain(AIRPORT);
      expect(current).not.toMatch(/all-clear|no (?:active )?(?:warnings|alerts)/i);
      expect(airport).toHaveBeenCalledTimes(1);
      const notRead = 'so no warnings were checked here. **This is not an all-clear.**';
      const alerts = await call('get_alerts', { location_name: 'papeete' });
      expect(alerts).toContain(notRead);
      expect(alerts).toContain('The countries whose official warnings this server reads are listed here:');
      const summary = await call('get_weather_summary', { location_name: 'papeete', include: ['current', 'alerts'] });
      expect(summary).toContain('not an all-clear');
      for (const text of [alerts, summary]) expect(text).not.toMatch(/airport|✅/i);
      expect(airport).toHaveBeenCalledTimes(1);
    });
  });

  /** The marine answer's sources off Brest: no US station, a French gauge, and the given model values. */
  function marineAtBrest(waves: object, sea: object): void {
    vi.spyOn(OpenMeteoService.prototype, 'getSeaLevelAndTemperature').mockResolvedValue(sea);
    vi.spyOn(OpenMeteoService.prototype, 'getMarine').mockResolvedValue({
      ...BREST, utc_offset_seconds: 3600, timezone: 'Europe/Paris',
      current: { time: '2027-01-01T08:00', interval: 3600, ...waves }
    } as OpenMeteoMarineResponse);
    vi.spyOn(NOAAService.prototype, 'getStations').mockRejectedValue(new Error('not US'));
    for (const index of ['getTideStations', 'getWaterLevelStations', 'getWaterTempStations'] as const) {
      vi.spyOn(CoopsService.prototype, index).mockResolvedValue({ stations: [], trimmed: false });
    }
    vi.spyOn(NdbcService.prototype, 'getLatestObservations').mockResolvedValue({ rows: [], trimmed: false });
    vi.spyOn(ShomService.prototype, 'getGauges').mockResolvedValue(parseShomGauges(JSON.parse(fixture('tidegauges.json'))).gauges);
    vi.spyOn(ShomService.prototype, 'getReadings').mockResolvedValue(parseShomReadings(fixture('brest.txt'), NOW));
  }

  it('a French port: the gauge names Shom in the marine answer, the airport its own source in the other one', async () => {
    vi.spyOn(OpenMeteoService.prototype, 'getCurrentConditions').mockResolvedValue(model('Europe/Paris'));
    marineAtBrest({ wave_height: 1.4, wave_direction: 160, wave_period: 9 }, {});
    vi.spyOn(Wis2ObservationsService.prototype, 'getReadingsNear').mockResolvedValue([]);
    const airport = vi.spyOn(AviationWeatherService.prototype, 'getAirportReportsNear').mockResolvedValue(airportAt(BREST));
    await withClient(async (call) => {
      const marine = await call('get_marine_conditions', { location_name: 'brest' });
      expect(marine).toContain('from NOAA CO-OPS, NOAA NDBC and French tide gauges (Shom, REFMAR) — not for navigation');
      expect(marine).toContain('*Source: REFMAR. http://dx.doi.org/10.17183/REFMAR#RONIM (Shom; Licence Ouverte 2.0)*');
      // Each credit once, and that of the model above the measured section, so that "not observations" is not said of it.
      const [model, measured, ...more] = marine.split('## 🌊 Observed Water Levels, Tides and Buoys');
      expect(more).toEqual([]);
      expect(model.match(/Data source: .*/g)).toEqual(['Data source: Open-Meteo Marine — model values, not observations*']);
      expect(model).not.toMatch(/Shom|REFMAR/);
      expect(measured.match(/\*Source: /g)).toHaveLength(1);
      expect(measured).not.toMatch(/Open-Meteo|model values/);
      expect(marine).not.toMatch(/airport|aviationweather|US-centred/i);
      expect(airport).not.toHaveBeenCalled();
      const current = await call('get_current_conditions', { location_name: 'brest', units: 'metric' });
      expect(current).toContain('*Source: NOAA Aviation Weather Center (aviationweather.gov).');
      expect(current).not.toMatch(/Shom|tide/i);
    });
  });

  it('a French port with no wave from the model: the gauge keeps its own clock, and the noisy tide and the unit their lines', async () => {
    const noisy = JSON.parse(readFileSync(new URL('../fixtures/open-meteo-sea-level/raw-no-clear-tide.json', import.meta.url), 'utf8')) as { hourly: { time: string[]; sea_level_height_msl: Array<number | null> } };
    // Saved a few hours after the clock of this file.
    noisy.hourly.time = noisy.hourly.time.map((time) => new Date(Date.parse(`${time}Z`) - 3 * 3_600_000).toISOString().slice(0, 16));
    // An hour without a value has a line of its own below a list, and there is none here.
    noisy.hourly.sea_level_height_msl[20] = null;
    marineAtBrest({}, noisy);
    await withClient(async (call) => {
      const marine = (await call('get_marine_conditions', { location_name: 'brest', units: 'metric' })).replace(/\u202f/g, ' ');
      // No model value above, so the source line of the report is not there; the modelled section has its own.
      expect(marine).not.toMatch(/Data source: Open-Meteo Marine|NaN|Invalid/);
      const [, measured] = marine.split('## 🌊 Observed Water Levels, Tides and Buoys');
      const [gauge, modelled] = measured.split('## 🌊 Modelled Tide and Sea Temperature');
      expect(gauge).toContain('REFMAR');
      expect(gauge).toMatch(/ GMT\+1|CET/);
      expect(modelled.match(/Modelled by Open-Meteo Marine/g)).toHaveLength(1);
      expect(modelled).toContain('**Sea surface temperature (modelled):** 6.2°C (43.2°F)');
      expect(modelled).toMatch(/shows no clear tide here: it gives \d+ highs and lows/);
      expect(marine.match(/official tide table/g)).toHaveLength(1);
      expect(marine).not.toContain('Some hours have no value');
    });
  });
});
