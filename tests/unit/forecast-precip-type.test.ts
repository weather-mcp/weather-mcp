/**
 * get_forecast's per-day precipitation-type line on the Open-Meteo path, driven through the real
 * handleGetForecast and handleGetWeatherSummary with service fakes (G70, G45). Each day's block is
 * extracted and asserted on its own (G96); no assertion runs over the whole report.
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

const LONDON = { latitude: 51.5074, longitude: -0.1278 };
const MEMPHIS = { latitude: 35.1495, longitude: -90.049 };
const STORE = { get: () => undefined, getAll: () => ({}) } as unknown as LocationStore;
const GEOCODER = {} as unknown as GeocodingService;
const NCEI = { isAvailable: vi.fn().mockReturnValue(false) } as unknown as NCEIService;

const DAYS = ['2026-12-01', '2026-12-02', '2026-12-03'];
const HEADINGS = ['Tuesday', 'Wednesday', 'Thursday'];

function textOf(result: { content: Array<{ type: string; text: string }> }): string {
  return result.content.map((c) => c.text).join('\n');
}

interface Sums {
  snow: (number | null)[];
  rain: (number | null)[];
  showers: (number | null)[];
}

/** Three days: snowy (73), freezing rain (67), dry (3). Sums are passed explicitly (G95). */
function body(sums: Sums | undefined, withHourly: boolean, codes: number[]): OpenMeteoForecastResponse {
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
      weather_code: codes,
      temperature_2m_max: [1, 0, 8],
      temperature_2m_min: [-3, -2, 2],
      precipitation_sum: [3.4, 0.2, 0],
      wind_speed_10m_max: [10, 12, 8],
      ...(sums ? { snowfall_sum: sums.snow, rain_sum: sums.rain, showers_sum: sums.showers } : {}),
    },
    ...(withHourly
      ? {
          hourly: {
            time: ['2026-12-01T00:00', '2026-12-01T01:00'],
            temperature_2m: [0, 0],
            weather_code: [73, 73],
            precipitation: [0.1, 0.1],
          },
        }
      : {}),
  } as OpenMeteoForecastResponse;
}

const MIXED = [73, 67, 3];
const WET = [61, 63, 3];
const SNOWY: Sums = { snow: [2.3, 0, 0], rain: [0.06, 0.2, 0], showers: [0.04, null, null] };
const SNOWY_METRIC: Sums = { snow: [5.2, 0, 0], rain: [1.2, 0.5, 0], showers: [null, null, null] };
/** Rain-only and dry days with every type field present. */
const RAINY: Sums = { snow: [0, 0, 0], rain: [3, 1, 0], showers: [0.5, null, 0] };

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
      windSpeed: '5 mph', windDirection: 'N', icon: '', shortForecast: 'Snow', detailedForecast: 'Snow.',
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

async function forecast(response: OpenMeteoForecastResponse, args: Record<string, unknown>): Promise<string> {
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

/** The text of one day's block: from its `## <weekday>` heading to the next heading (or the end). */
function block(text: string, weekday: string): string {
  const m = new RegExp(`^## ${weekday}[^\\n]*\\n[\\s\\S]*?(?=^## |(?![\\s\\S]))`, 'm').exec(text);
  if (!m) throw new Error(`no block for ${weekday}`);
  return m[0];
}

/** Lines of a block, so position is asserted by line index. */
function lines(b: string): string[] {
  return b.split('\n');
}

function indexOfPrefix(ls: string[], prefix: string): number {
  return ls.findIndex((l) => l.startsWith(prefix));
}

const EM = '—';

describe('get_forecast precipitation-type line (Open-Meteo daily)', () => {
  it('imperial: each day carries its own line, between Precipitation and Wind', async () => {
    const text = await forecast(body(SNOWY, false, MIXED), {});
    const [d0, d1, d2] = HEADINGS.map((h) => lines(block(text, h)));

    expect(d0).toContain('**Precipitation Type:** snow 2.3 in, rain 0.10 in');
    expect(d1).toContain(`**Precipitation Type:** rain 0.20 in ${EM} freezing rain possible`);
    expect(d2.some((l) => l.startsWith('**Precipitation Type:**'))).toBe(false);

    for (const ls of [d0, d1]) {
      const t = indexOfPrefix(ls, '**Precipitation Type:**');
      expect(t).toBe(indexOfPrefix(ls, '**Precipitation:**') + 1);
      expect(t).toBe(indexOfPrefix(ls, '**Wind:**') - 1);
    }
  });

  it('metric: snow reads cm as returned, rain mm', async () => {
    const text = await forecast(body(SNOWY_METRIC, false, MIXED), { units: 'metric' });
    const [d0, d1, d2] = HEADINGS.map((h) => lines(block(text, h)));

    expect(d0).toContain('**Precipitation Type:** snow 5.2 cm, rain 1.20 mm');
    expect(d1).toContain(`**Precipitation Type:** rain 0.50 mm ${EM} freezing rain possible`);
    expect(d2.some((l) => l.startsWith('**Precipitation Type:**'))).toBe(false);
  });

  it('byte identity: a rain-only and dry fixture equals the same fixture without the type fields', async () => {
    const withFields = await forecast(body(RAINY, false, WET), {});
    const without = await forecast(body(undefined, false, WET), {});
    expect(withFields).toBe(without);
    expect(withFields.includes('**Precipitation Type:**')).toBe(false);
  });

  it('hourly granularity renders no Precipitation Type line even with a snowy daily block', async () => {
    const text = await forecast(body(SNOWY, true, MIXED), { granularity: 'hourly' });
    expect(text).toContain('# Weather Forecast (Hourly)');
    expect(text.includes('**Precipitation Type:**')).toBe(false);
  });

  it('the NOAA path for a US point renders no Precipitation Type line', async () => {
    const result = await handleGetForecast(
      { ...MEMPHIS, source: 'noaa', days: 1 },
      noaaFake() as unknown as NOAAService,
      omFake(body(SNOWY, false, MIXED)) as unknown as OpenMeteoService,
      STORE,
      GEOCODER,
      NCEI
    );
    const text = textOf(result);
    expect(text).toContain('Snow');
    expect(text.includes('**Precipitation Type:**')).toBe(false);
  });

  it('get_weather_summary renders the line inside its forecast section (non-US point)', async () => {
    const result = await handleGetWeatherSummary(
      { ...LONDON, include: ['forecast'], days: 3 },
      noaaFake() as unknown as NOAAService,
      omFake(body(SNOWY, false, MIXED)) as unknown as OpenMeteoService,
      NCEI,
      STORE,
      GEOCODER
    );
    const text = textOf(result);
    const d0 = lines(block(text, 'Tuesday'));
    const d1 = lines(block(text, 'Wednesday'));
    expect(d0).toContain('**Precipitation Type:** snow 2.3 in, rain 0.10 in');
    expect(d1).toContain(`**Precipitation Type:** rain 0.20 in ${EM} freezing rain possible`);
    expect(indexOfPrefix(d0, '**Precipitation Type:**')).toBe(indexOfPrefix(d0, '**Precipitation:**') + 1);
  });
});
