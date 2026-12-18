/**
 * get_forecast's per-day `**Hours with Precipitation:**` line on the Open-Meteo daily path, driven
 * through the real handleGetForecast and handleGetWeatherSummary with service fakes (G70, G45).
 * Each day's block is extracted and asserted on its own (G96).
 */
import { describe, it, expect, vi } from 'vitest';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { OpenMeteoForecastResponse } from '../../src/types/openmeteo.js';
import type { ForecastPeriod } from '../../src/types/noaa.js';
import { textOf } from '../helpers/toolResult.js';

const LONDON = { latitude: 51.5074, longitude: -0.1278 };
const STORE = { get: () => undefined, getAll: () => ({}) } as unknown as LocationStore;
const GEOCODER = {} as unknown as GeocodingService;
const NCEI = { isAvailable: vi.fn().mockReturnValue(false) } as unknown as NCEIService;

const DAYS = ['2026-12-01', '2026-12-02', '2026-12-03'];
const HEADINGS = ['Tuesday', 'Wednesday', 'Thursday'];
const LABEL = '**Hours with Precipitation:**';

/** Three days; the sums and hours are passed explicitly (G95). `hours: undefined` omits the series. */
function body(sums: (number | null)[], hours: (number | null)[] | undefined): OpenMeteoForecastResponse {
  return {
    latitude: 51.5,
    longitude: -0.13,
    generationtime_ms: 0.1,
    utc_offset_seconds: 0,
    timezone: 'Europe/London',
    timezone_abbreviation: 'GMT',
    elevation: 11,
    daily: {
      time: DAYS,
      weather_code: [61, 63, 3],
      temperature_2m_max: [8, 9, 10],
      temperature_2m_min: [2, 3, 4],
      precipitation_sum: sums,
      wind_speed_10m_max: [10, 12, 8],
      ...(hours ? { precipitation_hours: hours } : {}),
    },
  } as OpenMeteoForecastResponse;
}

function omFake(response: OpenMeteoForecastResponse) {
  return {
    getForecast: vi.fn().mockResolvedValue(response),
    getCurrentConditions: vi.fn().mockResolvedValue(response),
    getWeatherDescription: vi.fn((code: number) => `WX-${code}`),
    getClimateNormals: vi.fn().mockRejectedValue(new Error('not configured')),
  };
}

function noaaFake() {
  const period = (n: number, name: string, isDaytime: boolean) =>
    ({
      number: n, name, startTime: '2026-12-01T06:00:00-06:00', endTime: '2026-12-01T18:00:00-06:00',
      isDaytime, temperature: 30, temperatureUnit: 'F', temperatureTrend: null,
      probabilityOfPrecipitation: { unitCode: 'wmoUnit:percent', value: null },
      dewpoint: { unitCode: 'wmoUnit:degC', value: 1 },
      relativeHumidity: { unitCode: 'wmoUnit:percent', value: 50 },
      windSpeed: '5 mph', windDirection: 'N', icon: '', shortForecast: 'Rain', detailedForecast: 'Rain.',
    }) as ForecastPeriod;
  const resp = {
    properties: {
      units: 'us', forecastGenerator: 't', generatedAt: '2026-12-01T00:00:00-06:00',
      updateTime: '2026-12-01T00:00:00-06:00', validTimes: '2026-12-01T00:00:00-06:00/P7D',
      elevation: { unitCode: 'wmoUnit:m', value: 10 },
      periods: [period(1, 'Today', true), period(2, 'Tonight', false)],
    },
  };
  return {
    getPointData: vi.fn().mockResolvedValue({ properties: { gridId: 'T', gridX: 1, gridY: 1, timeZone: 'America/Chicago' } }),
    getForecast: vi.fn().mockResolvedValue(resp),
    getHourlyForecast: vi.fn().mockResolvedValue(resp),
    getGridpointData: vi.fn().mockRejectedValue(new Error('not needed')),
    getGridpointDataByCoordinates: vi.fn().mockRejectedValue(new Error('not needed')),
    getAlerts: vi.fn().mockRejectedValue(new Error('not needed')),
  };
}

async function forecast(response: OpenMeteoForecastResponse, args: Record<string, unknown> = {}): Promise<string> {
  const result = await handleGetForecast(
    { ...LONDON, source: 'openmeteo', days: 3, ...args },
    noaaFake() as unknown as NOAAService,
    omFake(response) as unknown as OpenMeteoService,
    STORE,
    GEOCODER,
    NCEI
  );
  return textOf(result);
}

function block(text: string, weekday: string): string {
  const m = new RegExp(`^## ${weekday}[^\\n]*\\n[\\s\\S]*?(?=^## |(?![\\s\\S]))`, 'm').exec(text);
  if (!m) throw new Error(`no block for ${weekday}`);
  return m[0];
}

function dayLines(text: string, i: number): string[] {
  return block(text, HEADINGS[i]!).split('\n');
}

const hasLine = (ls: string[]) => ls.some((l) => l.startsWith(LABEL));

describe('get_forecast hours-with-precipitation line (Open-Meteo daily)', () => {
  it('(a) wet day prints the whole-hour count directly after the Precipitation line', async () => {
    const text = await forecast(body([3.4, 1.2, 0.5], [7, 13, 2]));
    const d0 = dayLines(text, 0);
    expect(d0).toContain(`${LABEL} 7`);
    expect(d0.indexOf(`${LABEL} 7`)).toBe(d0.findIndex((l) => l.startsWith('**Precipitation:**')) + 1);
    expect(dayLines(text, 1)).toContain(`${LABEL} 13`);
    expect(dayLines(text, 2)).toContain(`${LABEL} 2`);
  });

  it('(a) a fractional value rounds to whole hours; metric prints the same count', async () => {
    const imperial = await forecast(body([3.4, 1.2, 0.5], [6.6, 1.4, 2]));
    expect(dayLines(imperial, 0)).toContain(`${LABEL} 7`);
    expect(dayLines(imperial, 1)).toContain(`${LABEL} 1`);
    const metric = await forecast(body([3.4, 1.2, 0.5], [6.6, 1.4, 2]), { units: 'metric' });
    expect(dayLines(metric, 0)).toContain(`${LABEL} 7`);
    expect(dayLines(metric, 1)).toContain(`${LABEL} 1`);
  });

  it('(b) hours 0, null, a value rounding to 0, and an absent series print no line', async () => {
    const text = await forecast(body([3.4, 1.2, 0.5], [0, null, 0.4]));
    for (const i of [0, 1, 2]) expect(hasLine(dayLines(text, i))).toBe(false);
    const absent = await forecast(body([3.4, 1.2, 0.5], undefined));
    for (const i of [0, 1, 2]) expect(hasLine(dayLines(absent, i))).toBe(false);
    expect(text).not.toContain('Hours with Precipitation:** 0');
  });

  it('(b) NaN and Infinity hours print no line', async () => {
    // JSON cannot carry NaN or Infinity, but a transformed body can; the render must not print them.
    const text = await forecast(body([3.4, 1.2, 0.5], [NaN, Infinity, -Infinity]));
    for (const i of [0, 1, 2]) expect(hasLine(dayLines(text, i))).toBe(false);
    expect(text).not.toMatch(/NaN|Infinity/);
  });

  it('(c) sum null or 0 with hours 13 prints no line', async () => {
    const text = await forecast(body([null, 0, 0.5], [13, 13, 13]));
    expect(hasLine(dayLines(text, 0))).toBe(false);
    expect(hasLine(dayLines(text, 1))).toBe(false);
    expect(dayLines(text, 2)).toContain(`${LABEL} 13`);
  });

  it('(d) a fixture without the field renders identically to one whose hours never print', async () => {
    const without = await forecast(body([3.4, 1.2, 0], undefined));
    const silent = await forecast(body([3.4, 1.2, 0], [0, null, 13]));
    expect(silent).toBe(without);
    expect(without.includes(LABEL)).toBe(false);
  });

  it('(e) get_weather_summary shows the line inside its forecast section (non-US point)', async () => {
    const result = await handleGetWeatherSummary(
      { ...LONDON, include: ['forecast'], days: 3 },
      noaaFake() as unknown as NOAAService,
      omFake(body([3.4, 1.2, 0.5], [7, 13, 2])) as unknown as OpenMeteoService,
      NCEI,
      STORE,
      GEOCODER
    );
    const d0 = dayLines(textOf(result), 0);
    expect(d0).toContain(`${LABEL} 7`);
    expect(d0.indexOf(`${LABEL} 7`)).toBe(d0.findIndex((l) => l.startsWith('**Precipitation:**')) + 1);
  });
});
