/**
 * No answer prints a month as a number (`3/4/2026`), in either unit system. The first group reads whole
 * answers from the handlers. The second reads the source, so a new date call cannot bring the form back.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetAirQuality } from '../../src/handlers/airQualityHandler.js';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import { handleGetSavedLocation, handleListSavedLocations } from '../../src/handlers/savedLocationsHandler.js';
import { handleGetWildfireInfo } from '../../src/handlers/wildfireHandler.js';
import { textOf } from '../helpers/toolResult.js';

const NUMERIC_DATE = /\d{1,2}\/\d{1,2}\/\d{4}/;
const none = {} as never;
const LONDON = { latitude: 51.5074, longitude: -0.1278 };
const DENVER = { latitude: 39.74, longitude: -104.99 };
const place = { ...LONDON, elevation: 20, timezone: 'Europe/London' };

const openMeteo = {
  getForecast: vi.fn().mockResolvedValue({
    ...place,
    daily: { time: ['2026-04-03'], temperature_2m_max: [31], temperature_2m_min: [20] },
    hourly: { time: ['2026-04-03T11:00'], temperature_2m: [25] }
  }),
  getAirQuality: vi.fn().mockResolvedValue({ ...place, current: { time: '2026-04-03T11:00', interval: 3600, us_aqi: 55, european_aqi: 40 } }),
  getWeatherDescription: () => 'Clear sky'
} as never;

const archive = (block: Record<string, unknown>): never =>
  ({ getHistoricalWeather: vi.fn().mockResolvedValue({ ...place, ...block }), getWeatherDescription: () => 'Clear sky' }) as never;

/** Periods start now and the snow an hour later, because the snow window starts at the call. */
function noaa(): never {
  const start = new Date();
  const later = new Date(start.getTime() + 6 * 3_600_000);
  const period = {
    number: 1, name: 'Today', startTime: start.toISOString(), endTime: later.toISOString(), isDaytime: true, temperature: 30,
    temperatureUnit: 'F', windSpeed: '5 mph', windDirection: 'N', shortForecast: 'Snow', detailedForecast: 'Snow.'
  };
  const forecast = { properties: { elevation: { unitCode: 'wmoUnit:m', value: 10 }, updateTime: start.toISOString(), periods: [period] } };
  const gridpoint = {
    properties: { snowfallAmount: { uom: 'wmoUnit:mm', values: [{ validTime: `${new Date(start.getTime() + 3_600_000).toISOString()}/PT6H`, value: 50.8 }] } }
  };
  return {
    getPointData: vi.fn().mockResolvedValue({ properties: { gridId: 'BOU', gridX: 1, gridY: 1, timeZone: 'America/Denver' } }),
    getForecast: vi.fn().mockResolvedValue(forecast),
    getHourlyForecast: vi.fn().mockResolvedValue({ properties: { ...forecast.properties, periods: [{ ...period, name: '' }] } }),
    getGridpointData: vi.fn().mockResolvedValue(gridpoint),
    getGridpointDataByCoordinates: vi.fn().mockResolvedValue(gridpoint),
    getAlerts: vi.fn().mockResolvedValue({ features: [] }),
    getHistoricalObservations: vi.fn().mockResolvedValue({
      features: [{ properties: { timestamp: start.toISOString(), temperature: { unitCode: 'wmoUnit:degC', value: 20 } } }]
    })
  } as never;
}

const REYKJAVIK = { latitude: 64.1466, longitude: -21.9426 }; // no clock change, so the range is in one offset

/** Yesterday's UTC date: it has begun in Denver at any hour, today's has not in the evening there. */
const yesterday = (): string => new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
const entry = { name: 'Seattle, WA', latitude: 47.6, longitude: -122.3, saved_at: new Date(2026, 3, 3, 12).toISOString(), updated_at: new Date(2026, 2, 4, 12).toISOString() };
const store = { getAll: () => ({ home: entry }), get: () => entry, has: () => true, getStorePath: () => '/x/locations.json' } as never;
const hourlyBlock = { hourly: { time: ['2024-04-03T05:00'], temperature_2m: [9] } };
const dailyBlock = { daily: { time: ['2024-04-03'], temperature_2m_max: [9], temperature_2m_min: [1] } };
const NAMED = '[A-Z][a-z]{2} \\d{1,2}, \\d{4}';

type Answer = Promise<{ content: Array<{ type: string; text?: string }> }>;

/** 23:00 on Jun 28 in Denver, so the named day is the day before the UTC day. */
const DISCOVERED = Date.parse('2026-06-29T05:00:00Z');
const AT_DENVER = { x: DENVER.longitude, y: DENVER.latitude + 0.05 };
const fireOutline = {
  attributes: { poly_IncidentName: 'Ridge', attr_IncidentTypeCategory: 'WF', poly_GISAcres: 1200, attr_PercentContained: 20, attr_FireDiscoveryDateTime: DISCOVERED },
  geometry: { rings: [[[AT_DENVER.x, AT_DENVER.y]]] }
};
const fireReport = {
  attributes: { IrwinID: null, IncidentName: 'Border', IncidentTypeCategory: 'WF', IncidentSize: 1200, PercentContained: 20, FireDiscoveryDateTime: DISCOVERED },
  geometry: AT_DENVER
};
const wildfire = (outlines: unknown[], incidents: unknown[]): Answer =>
  handleGetWildfireInfo(
    { ...DENVER },
    { queryFirePerimeters: async () => ({ features: outlines }), queryIncidentLocations: async () => ({ features: incidents }) } as never,
    none, none, undefined,
    { reverseCountry: async () => 'us' } as never
  ) as Answer;
const ANSWERS: Array<[string, RegExp, (units: string) => Answer]> = [
  ['hourly forecast, Open-Meteo', /^## Apr 3, 2026, /m, units =>
    handleGetForecast({ ...LONDON, days: 1, source: 'openmeteo', granularity: 'hourly', units }, none, openMeteo, none, none) as Answer],
  ['hourly forecast, NOAA', new RegExp(`^## ${NAMED}, `, 'm'), units =>
    handleGetForecast({ ...DENVER, days: 1, source: 'noaa', granularity: 'hourly', units }, noaa(), none, none, none) as Answer],
  ['NOAA forecast with snow', new RegExp(`Snowfall.*\\(${NAMED} - ${NAMED}\\)`), units =>
    handleGetForecast({ ...DENVER, days: 7, source: 'noaa', units }, noaa(), none, none, none) as Answer],
  ['past weather by hour', /^## Apr 3, 2024, /m, units =>
    handleGetHistoricalWeather({ ...LONDON, start_date: '2024-04-03', end_date: '2024-04-03', units }, none, archive(hourlyBlock), none, none) as Answer],
  ['past weather by day', /^## Apr 3, 2024$/m, units =>
    handleGetHistoricalWeather({ ...REYKJAVIK, start_date: '2024-03-01', end_date: '2024-04-10', units }, none, archive(dailyBlock), none, none) as Answer],
  ['past weather from a US station', new RegExp(`^## ${NAMED}, `, 'm'), units =>
    handleGetHistoricalWeather({ ...DENVER, start_date: yesterday(), end_date: yesterday(), units }, noaa(), none, none, none) as Answer],
  ['air quality', /^\*\*Modelled Values For:\*\* Apr 3, 2026, /m, () => handleGetAirQuality({ ...LONDON }, openMeteo, none, none) as Answer],
  ['saved locations, the list', /^\*\*Saved:\*\* Apr 3, 2026$/m, () => handleListSavedLocations(store) as Answer],
  ['one saved location', /^\*\*Saved:\*\* Apr 3, 2026, /m, () => handleGetSavedLocation({ alias: 'home' }, store) as Answer],
  ['wildfire, a mapped outline', /^\*\*Discovery Date:\*\* Jun 28, 2026$/m, () => wildfire([fireOutline], [])],
  ['wildfire, a named report', /^- \*\*Border\*\* .*, discovered Jun 28, 2026$/m, () => wildfire([], [fireReport])]
];

describe('no answer prints a month as a number', () => {
  // In summer time, as the past dates asked for.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-07-15T18:00:00Z') });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(ANSWERS)('%s', async (_name, ownDate, ask) => {
    for (const units of ['imperial', 'metric']) {
      const text = textOf(await ask(units) as never);
      expect(text).toMatch(ownDate); // an empty or failed answer must not pass (G10)
      expect(text).not.toMatch(NUMERIC_DATE);
    }
  });
});

const SRC = fileURLToPath(new URL('../../src', import.meta.url));

/** Files with a flagged call, how many, and why each may stay. The list shrinks; it does not grow. */
const ALLOWED: Record<string, { calls: number; reason: string }> = {
  'handlers/locationHandler.ts': { calls: 1, reason: 'a population, not a date' },
  'handlers/aviationWeatherHandler.ts': { calls: 2, reason: 'feet and nautical miles' },
  'handlers/stormReportsSection.ts': { calls: 2, reason: 'a row limit' },
  'utils/riverDischarge.ts': { calls: 1, reason: 'a discharge' }
};

/**
 * Calls that would print a numeric month if the value is a date: no argument, an `undefined` locale,
 * or a locale without `month: 'short'` or `'long'` among its options. Reads the raw text, so a call inside `${…}` counts.
 * A Luxon call has an object first and is not flagged; its short styles are matched by name.
 */
function flaggedCalls(source: string): string[] {
  const code = source.replace(/^\s*(\/\/|\/?\*).*$/gm, '');
  const found: string[] = code.match(/\b(DATE|DATETIME)_SHORT\w*/g) ?? [];
  for (const call of code.matchAll(/\.toLocale(?:Date)?String\(/g)) {
    const from = call.index + call[0].length;
    let depth = 1;
    let to = from;
    while (to < code.length && depth > 0) {
      if (code[to] === '(') depth++;
      if (code[to] === ')') depth--;
      to++;
    }
    const args = code.slice(from, to - 1).trim();
    if (args === '' || args.startsWith('undefined') || (/^['"]/.test(args) && !/\bmonth: '(short|long)'/.test(args))) found.push(call[0] + args);
  }
  return found;
}

describe('the source', () => {
  it('the scan sees each shape, also inside a template literal', () => {
    expect(flaggedCalls('`a ${d.toLocaleString()} b`')).toHaveLength(1);
    expect(flaggedCalls('x = d.toLocaleDateString(undefined, { timeZone });')).toHaveLength(1);
    expect(flaggedCalls("`${d.toLocaleString('en-US', { timeZone: zoneOf(p) })}`")).toHaveLength(1);
    expect(flaggedCalls("d.toLocaleString('en-US', { month: 'numeric' })")).toHaveLength(1);
    expect(flaggedCalls("d.toLocaleString('en-US', { month: '2-digit' })")).toHaveLength(1);
    expect(flaggedCalls('dt.toLocaleString(DateTime.DATETIME_SHORT)')).toHaveLength(1);
    expect(flaggedCalls("d.toLocaleString('en-US', {\r\n  month: 'short' })")).toEqual([]);
    expect(flaggedCalls('dt.toLocaleString({ ...DateTime.TIME_SIMPLE })')).toEqual([]);
    expect(flaggedCalls('  // d.toLocaleString() is wrong here')).toEqual([]);
  });

  it('holds only the listed calls', () => {
    const found: Record<string, number> = {};
    for (const file of readdirSync(SRC, { recursive: true, encoding: 'utf8' })) {
      if (!file.endsWith('.ts')) continue;
      const calls = flaggedCalls(readFileSync(join(SRC, file), 'utf8'));
      if (calls.length > 0) found[relative(SRC, join(SRC, file)).replaceAll('\\', '/')] = calls.length;
    }
    expect(found).toEqual(Object.fromEntries(Object.entries(ALLOWED).map(([file, { calls }]) => [file, calls])));
  });
});
