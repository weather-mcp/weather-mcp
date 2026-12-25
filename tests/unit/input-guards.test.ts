/**
 * Values that no real source has sent: a number too large to hold in a station report, which JSON reads as
 * Infinity, and an hour of an Open-Meteo forecast whose time is no date.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import { logger } from '../../src/utils/logger.js';
import { textOf } from '../helpers/toolResult.js';

const NONE = {} as never;
type Fields = Record<string, unknown>;
// ICU can put a special space before AM and PM (G75).
const plain = (text: string): string => text.replace(/[\u202F\u00A0]/g, ' ');

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-08-13T12:00:00Z') }));
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a station report with a number that is not finite', () => {
  const DC = { latitude: 38.8951, longitude: -77.0364 };
  const UNITS: Record<string, string> = {
    temperature: 'wmoUnit:degC', dewpoint: 'wmoUnit:degC', windSpeed: 'wmoUnit:km_h-1', windGust: 'wmoUnit:km_h-1',
    barometricPressure: 'wmoUnit:Pa', seaLevelPressure: 'wmoUnit:Pa', visibility: 'wmoUnit:m', relativeHumidity: 'wmoUnit:percent'
  };
  const GOOD: Record<string, number> = {
    temperature: 21, dewpoint: 15, windSpeed: 18, windGust: 45, barometricPressure: 101500, seaLevelPressure: 101600, visibility: 16090, relativeHumidity: 70
  };
  const quantity = (name: string, value: unknown): Fields => ({ unitCode: UNITS[name], value });
  const report = (timestamp: string, more: Fields = {}, base: unknown = 1500): Fields => ({
    properties: {
      timestamp, station: 'https://api.weather.gov/stations/KAAA', textDescription: 'Sunny',
      ...Object.fromEntries(Object.entries(GOOD).map(([name, value]) => [name, quantity(name, value)])),
      cloudLayers: [{ amount: 'OVC', base: { unitCode: 'wmoUnit:m', value: base } }],
      ...more
    }
  });

  async function current(more: Fields, base?: unknown): Promise<string> {
    const station = { stationIdentifier: 'KAAA', name: 'Alpha Field', timeZone: 'America/New_York' };
    const noaa = {
      getStations: async () => ({ features: [{ properties: station }] }),
      getLatestObservation: async () => report('2026-08-13T11:50:00Z', more, base),
      getObservations: async () => ({ features: [] })
    };
    return plain(textOf(await handleGetCurrentConditions(DC, noaa as never, NONE, NONE, NONE, NONE)));
  }

  async function past(more: Fields): Promise<string> {
    const noaa = { getHistoricalObservations: async () => ({ features: [report('2026-08-12T15:00:00Z', more), report('2026-08-12T16:00:00Z')] }) };
    return plain(textOf(await handleGetHistoricalWeather({ ...DC, start_date: '2026-08-11', end_date: '2026-08-12' }, noaa as never, NONE, NONE, NONE)));
  }

  // As it comes over the wire: no writer prints Infinity, but a parser makes it.
  const HUGE = ['1e400', '-1e400'].map(text => [text, (JSON.parse(`{"value":${text}}`) as { value: number }).value] as const);

  describe.each(HUGE)('%s', (_text, value) => {
    it.each(['temperature', 'dewpoint', 'windSpeed', 'windGust', 'barometricPressure', 'visibility'])('%s reads as no value, and the log names it', async name => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const text = await current({ [name]: quantity(name, value) });
      expect(text).not.toMatch(/Infinity|∞|NaN/);
      expect(JSON.stringify(warn.mock.calls)).toContain(name);
      expect(text).toBe(await current({ [name]: quantity(name, null) }));
      expect(text).not.toBe(await current({}));
    });

    it('a cloud base', async () => {
      const text = await current({}, value);
      expect(text).toBe(await current({}, null));
      expect(text).not.toBe(await current({}));
    });

    it.each(['temperature', 'windSpeed'])('%s in past weather', async name => {
      const text = await past({ [name]: quantity(name, value) });
      expect(text).toBe(await past({ [name]: quantity(name, null) }));
      expect(text).not.toBe(await past({}));
    });
  });

  it('with no core value left, the list of the station is asked for once and answers', async () => {
    const [, value] = HUGE[0];
    const empty = Object.fromEntries(['temperature', 'dewpoint', 'windSpeed', 'barometricPressure'].map(name => [name, quantity(name, value)]));
    const getObservations = vi.fn(async () => ({ features: [report('2026-08-13T11:20:00Z', { temperature: quantity('temperature', 10) })] }));
    const noaa = {
      getStations: async () => ({ features: [{ properties: { stationIdentifier: 'KAAA', name: 'Alpha Field', timeZone: 'America/New_York' } }] }),
      getLatestObservation: async () => report('2026-08-13T11:50:00Z', empty),
      getObservations
    };
    const text = plain(textOf(await handleGetCurrentConditions(DC, noaa as never, NONE, NONE, NONE, NONE)));
    expect(getObservations).toHaveBeenCalledTimes(1);
    expect(text).toContain('50°F');
  });

  it('0 is a reading', async () => {
    expect(await current({ temperature: quantity('temperature', 0) })).toContain('32°F');
  });
});

describe('an hour whose time is no date', () => {
  const HOURS = Array.from({ length: 5 }, (_, i) => `2026-08-13T${String(i + 6).padStart(2, '0')}:00`);

  async function hourly(bad: unknown, timezone: unknown = 'America/Regina'): Promise<string> {
    const time: unknown[] = [...HOURS];
    if (bad === 'missing') delete time[3];
    else time[3] = bad;
    const body = {
      latitude: 50.45, longitude: -104.62, utc_offset_seconds: -21600, timezone, elevation: 577,
      daily: { time: ['2026-08-13'], temperature_2m_max: [80], temperature_2m_min: [55] },
      hourly: { time, temperature_2m: [61, 62, 63, 64, 65] }
    };
    const service = { getForecast: async () => body, getWeatherDescription: () => '' };
    return plain(textOf(await handleGetForecast(
      { latitude: 50.4452, longitude: -104.6189, source: 'openmeteo', granularity: 'hourly', days: 1 }, NONE, service as never, NONE, NONE
    )));
  }

  it.each([
    ['a date that the calendar does not have', '2026-11-31T00:00'],
    ['null', null],
    ['a word', 'soon'],
    ['a missing entry', 'missing']
  ])('%s: "Time not given", with its values, and its neighbours stay', async (_name, bad) => {
    const text = await hourly(bad);
    expect(text).toContain('## Aug 13, 2026, 8:00 AM\n**Temperature:** 63°F');
    expect(text).toContain('## Time not given\n**Temperature:** 64°F');
    expect(text).toContain('## Aug 13, 2026, 10:00 AM\n**Temperature:** 65°F');
    expect(text).not.toMatch(/1969|1970|Invalid|Nov 30|Dec 1/);
  });

  it('the same where the zone name cannot be read', async () => {
    const text = await hourly(null, 'Not/A_Zone');
    expect(text).toContain('## Time not given\n**Temperature:** 64°F');
    expect(text).not.toMatch(/1969|1970|Invalid/);
  });

  it.each([
    ['2026-11-31T00:00', false], ['2026-12-01T00:00', true]
  ])('%s, a day after the start: the pressure line and the snow of its day need a real date', async (last, isDate) => {
    vi.setSystemTime(new Date('2026-11-30T06:10:00Z'));
    const time = [...Array.from({ length: 24 }, (_, i) => `2026-11-30T${String(i).padStart(2, '0')}:00`), last];
    const body = {
      latitude: 50.45, longitude: -104.62, utc_offset_seconds: -21600, timezone: 'America/Regina', elevation: 577,
      daily: { time: ['2026-11-30', '2026-12-01'], temperature_2m_max: [30, 30], temperature_2m_min: [20, 20] },
      hourly_units: { snow_depth: 'm' },
      hourly: { time, temperature_2m: time.map(() => 25), pressure_msl: time.map((_, i) => 1000 + i), snow_depth: time.map((_, i) => (i === 24 ? 0.3 : 0.1)) }
    };
    const service = { getForecast: async () => body, getWeatherDescription: () => '' };
    const text = plain(textOf(await handleGetForecast(
      { latitude: 50.4452, longitude: -104.6189, source: 'openmeteo', granularity: 'hourly', days: 2, detail: 'full', units: 'metric' }, NONE, service as never, NONE, NONE
    )));
    expect(text.includes('Sea-Level Pressure')).toBe(isDate);
    expect(text).toContain('- **Monday, November 30:** snow on the ground 10 cm');
    expect([...text.matchAll(/^- \*\*(.*?):\*\* snow/gm)].map(m => m[1])).toEqual(isDate ? ['Monday, November 30', 'Tuesday, December 1'] : ['Monday, November 30']);
    expect(text).not.toContain('Invalid');
  });

  it('every heading is a time when every time is one', async () => {
    expect(await hourly('2026-08-13T09:00')).not.toContain('Time not given');
  });
});
