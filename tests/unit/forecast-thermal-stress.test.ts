/**
 * get_forecast's per-day heat-stress / frostbite lines (plan-forecast-thermal-stress T3), driven
 * through the real handleGetForecast with fakes, `thermalStress: true` as the eleventh argument.
 * Expected values come from the real functions (G36); each construct is asserted on its own line (G96).
 */
import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { OpenMeteoForecastResponse } from '../../src/types/openmeteo.js';
import { CacheConfig } from '../../src/config/cache.js';
import { calculateSimplifiedWbgtF, calculateWindChillF, getWbgtCategory, getFrostbiteRisk } from '../../src/utils/thermalStress.js';
import { displayValue } from '../../src/utils/displayBanding.js';
import { logger } from '../../src/utils/logger.js';
import { DataNotFoundError } from '../../src/errors/ApiError.js';

const ZONE = 'America/Phoenix';
const NCEI = { isAvailable: vi.fn().mockReturnValue(false) } as unknown as NCEIService;
const STORE = { get: () => undefined, getAll: () => ({}) } as unknown as LocationStore;
const GEOCODER = {} as unknown as GeocodingService;
const NOAA = {
  getPointData: vi.fn().mockRejectedValue(new Error('not exercised')),
  getAlerts: vi.fn().mockRejectedValue(new Error('not exercised')),
} as unknown as NOAAService;

type Daily = { max: number[]; min: number[] };

function forecastBody(daily: Daily, timezone = ZONE, hourly?: Record<string, unknown>): OpenMeteoForecastResponse {
  return {
    latitude: 33.45,
    longitude: -112.07,
    generationtime_ms: 0.1,
    utc_offset_seconds: -25200,
    timezone,
    timezone_abbreviation: 'MST',
    elevation: 330,
    daily: {
      time: ['2026-07-01', '2026-07-02'].slice(0, daily.max.length),
      temperature_2m_max: daily.max,
      temperature_2m_min: daily.min,
    },
    ...(hourly ? { hourly: hourly as unknown as OpenMeteoForecastResponse['hourly'] /* partial fixture: only the series under test */ } : {}),
  } as OpenMeteoForecastResponse;
}

type Hour = { t: string; temp: number | null; rh: number | null; wind: number | null; day: number | null; cloud: number | null };

function hoursBody(hours: Hour[], timezone = ZONE): OpenMeteoForecastResponse {
  return {
    latitude: 33.45,
    longitude: -112.07,
    generationtime_ms: 0.1,
    utc_offset_seconds: -25200,
    timezone,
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

function fakeOpenMeteo(main: OpenMeteoForecastResponse, hours: () => Promise<OpenMeteoForecastResponse>) {
  return {
    getForecast: vi.fn().mockResolvedValue(main),
    getThermalStressHours: vi.fn(hours),
    getWeatherDescription: vi.fn((code: number) => `WX-${code}`),
  };
}

async function render(om: ReturnType<typeof fakeOpenMeteo>, args: Record<string, unknown>, flag: boolean | undefined): Promise<string> {
  const result = await handleGetForecast(
    { latitude: 33.45, longitude: -112.07, source: 'openmeteo', days: 2, ...args },
    NOAA,
    om as unknown as OpenMeteoService,
    STORE,
    GEOCODER,
    NCEI,
    undefined,
    undefined,
    undefined,
    undefined,
    flag
  );
  return result.content.map((c) => c.text).join('\n');
}

function line(text: string, prefix: string): string | undefined {
  return text.split('\n').find((l) => l.startsWith(prefix));
}

const HOT = { t: '2026-07-01T15:00', temp: 95, rh: 60, wind: 5, day: 1, cloud: 10 };
const COLD = { t: '2026-07-01T06:00', temp: -10, rh: 70, wind: 25, day: 0, cloud: 10 };

describe('get_forecast per-day thermal-stress lines (Open-Meteo path)', () => {
  let warnSpy: MockInstance<typeof logger.warn>;

  beforeEach(() => {
    warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(['imperial', 'metric'])('a mild forecast makes no hourly request and renders as without the flag (%s)', async (units) => {
    // The fake answers in the requested units, as Open-Meteo does: 21-22 °C is 70-72 °F.
    const mild = units === 'metric' ? forecastBody({ max: [21, 22], min: [10, 11] }) : forecastBody({ max: [70, 72], min: [50, 52] });
    const om = fakeOpenMeteo(mild, () => Promise.resolve(hoursBody([HOT])));
    const unitArgs = units === 'metric' ? { temperature_unit: 'C' } : {};
    const withFlag = await render(om, unitArgs, true);
    const withoutFlag = await render(fakeOpenMeteo(mild, () => Promise.resolve(hoursBody([HOT]))), unitArgs, undefined);
    expect(om.getThermalStressHours).not.toHaveBeenCalled();
    expect(withFlag).toBe(withoutFlag);
  });

  it('a hot humid day renders one heat line, banded on the displayed estimate', async () => {
    const om = fakeOpenMeteo(forecastBody({ max: [95], min: [75] }), () => Promise.resolve(hoursBody([HOT])));
    const text = await render(om, { days: 1 }, true);
    const shown = displayValue(calculateSimplifiedWbgtF(95, 60) as number, 0);
    const category = getWbgtCategory(shown);
    expect(category).not.toBeNull();
    const desc = category!.description;
    expect(line(text, '🥵')).toBe(
      `🥵 **Heat stress (${category!.level}):** estimated WBGT ${shown}°F around 3:00 PM — ` +
        `${desc[0].toLowerCase()}${desc.slice(1)} ` +
        '*Estimated from forecast temperature and humidity assuming full sun; thresholds vary with acclimatization.*'
    );
    expect(line(text, '🥵')).not.toMatch(/[\u202f\u00a0]/);
  });

  it('a night-time peak and an overcast peak carry their caveats', async () => {
    const night = fakeOpenMeteo(forecastBody({ max: [95], min: [80] }), () =>
      Promise.resolve(hoursBody([{ ...HOT, t: '2026-07-01T22:00', day: 0 }]))
    );
    expect(line(await render(night, { days: 1 }, true), '🥵')).toContain('but the sun is down at that hour');
    const overcast = fakeOpenMeteo(forecastBody({ max: [95], min: [80] }), () =>
      Promise.resolve(hoursBody([{ ...HOT, cloud: 95 }]))
    );
    expect(line(await render(overcast, { days: 1 }, true), '🥵')).toContain('forecast to be overcast at that hour');
  });

  it('a cold windy day renders one frostbite line', async () => {
    const om = fakeOpenMeteo(forecastBody({ max: [5], min: [-10] }), () => Promise.resolve(hoursBody([COLD])));
    const text = await render(om, { days: 1 }, true);
    const shown = displayValue(calculateWindChillF(-10, 25) as number, 0);
    const risk = getFrostbiteRisk(shown)!;
    expect(line(text, '🥶')).toBe(
      `🥶 **Frostbite risk (${risk.level}):** wind chill ${shown}°F around 6:00 AM — exposed skin can freeze in ` +
        `${risk.timeToFrostbite}. Cover all skin and limit time outdoors.`
    );
  });

  it('a calm cold hour renders the calm-air copy', async () => {
    const om = fakeOpenMeteo(forecastBody({ max: [0], min: [-25] }), () =>
      Promise.resolve(hoursBody([{ ...COLD, temp: -25, wind: 2 }]))
    );
    const risk = getFrostbiteRisk(-25)!;
    expect(line(await render(om, { days: 1 }, true), '🥶')).toBe(
      `🥶 **Frostbite risk (${risk.level}):** air temperature -25°F in calm air around 6:00 AM — exposed skin can ` +
        `freeze in ${risk.timeToFrostbite}. Cover all skin and limit time outdoors.`
    );
  });

  it('metric shows °C from the rounded °F value, with the band unchanged', async () => {
    const om = fakeOpenMeteo(forecastBody({ max: [35], min: [24] }), () => Promise.resolve(hoursBody([HOT])));
    const text = await render(om, { days: 1, temperature_unit: 'C' }, true);
    const shownF = displayValue(calculateSimplifiedWbgtF(95, 60) as number, 0);
    const shownC = Math.round(((shownF - 32) * 5) / 9);
    const heat = line(text, '🥵')!;
    expect(heat).toContain(`(${getWbgtCategory(shownF)!.level})`);
    expect(heat).toContain(`estimated WBGT ${shownC}°C`);
  });

  it('hourly granularity puts the block after the last hourly row and before the rule', async () => {
    const main = forecastBody({ max: [95], min: [75] }, ZONE, {
      time: ['2026-07-01T00:00'],
      temperature_2m: [80],
    });
    const om = fakeOpenMeteo(main, () => Promise.resolve(hoursBody([HOT])));
    const text = await render(om, { days: 1, granularity: 'hourly' }, true);
    const blockAt = text.indexOf('**Heat and cold stress by day (estimates):**');
    expect(blockAt).toBeGreaterThan(text.indexOf('**Temperature:**'));
    expect(blockAt).toBeLessThan(text.indexOf('---'));
    expect(text).toContain('- **Wednesday, July 1:** 🥵 **Heat stress');
  });

  it('a failed hourly fetch renders the forecast as without the flag, with one warn and no coordinate', async () => {
    const main = forecastBody({ max: [95], min: [75] });
    const om = fakeOpenMeteo(main, () => Promise.reject(new Error('boom')));
    const text = await render(om, { days: 1 }, true);
    const plain = await render(fakeOpenMeteo(main, () => Promise.resolve(hoursBody([HOT]))), { days: 1 }, undefined);
    expect(text).toBe(plain);
    const warns = warnSpy.mock.calls.filter((c) => String(c[0]).startsWith('Forecast thermal-stress'));
    expect(warns).toHaveLength(1);
    expect(JSON.stringify(warns[0])).not.toMatch(/33\.45|112\.07|boom|http/);
  });

  it('a timezone mismatch between the two responses renders no lines and no warn', async () => {
    const om = fakeOpenMeteo(forecastBody({ max: [95], min: [75] }), () => Promise.resolve(hoursBody([HOT], 'UTC')));
    const text = await render(om, { days: 1 }, true);
    expect(line(text, '🥵')).toBeUndefined();
    expect(warnSpy.mock.calls.filter((c) => String(c[0]).startsWith('Forecast thermal-stress'))).toHaveLength(0);
  });

  it('the hour label does not move with the process time zone (G162)', async () => {
    const original = process.env.TZ;
    try {
      process.env.TZ = 'Pacific/Kiritimati';
      const om = fakeOpenMeteo(forecastBody({ max: [95], min: [75] }), () => Promise.resolve(hoursBody([HOT])));
      expect(line(await render(om, { days: 1 }, true), '🥵')).toContain('around 3:00 PM');
    } finally {
      process.env.TZ = original;
    }
  });

  it('the NOAA -> Open-Meteo fallback (a rejected auto-routed US point) renders the lines', async () => {
    const noaa = {
      getPointData: vi.fn().mockRejectedValue(new DataNotFoundError('NOAA', 'out of coverage')),
      getAlerts: vi.fn().mockRejectedValue(new Error('not exercised')),
    } as unknown as NOAAService;
    const om = fakeOpenMeteo(forecastBody({ max: [95], min: [75] }), () => Promise.resolve(hoursBody([HOT])));
    const result = await handleGetForecast(
      { latitude: 33.45, longitude: -112.07, days: 1 },
      noaa, om as unknown as OpenMeteoService, STORE, GEOCODER, NCEI,
      undefined, undefined, undefined, undefined, true
    );
    const text = result.content.map((c) => c.text).join('\n');
    expect(line(text, '🥵')).toBeDefined();
  });

  it.each([
    ['compare_models', { compare_models: true }],
    ['minutely', { granularity: 'minutely' }],
  ])('%s never calls the hourly thermal fetch', async (_name, extra) => {
    const om = fakeOpenMeteo(forecastBody({ max: [95], min: [75] }), () => Promise.resolve(hoursBody([HOT])));
    await render(om, { days: 1, ...extra }, true).catch(() => undefined);
    expect(om.getThermalStressHours).not.toHaveBeenCalled();
  });

  it('composed: a real Open-Meteo 429 on the hourly fetch writes one warn in total (rev 1, codex R3)', async () => {
    const cacheWas = CacheConfig.enabled;
    (CacheConfig as { enabled: boolean }).enabled = false;
    try {
      const real = new OpenMeteoService();
      const client = (real as unknown as { forecastClient: { defaults: { adapter?: unknown } } }).forecastClient;
      client.defaults.adapter = (config: InternalAxiosRequestConfig) => {
        const response: AxiosResponse = { data: {}, status: 429, statusText: '429', headers: {}, config };
        return Promise.reject(
          new AxiosError('Request failed with status code 429', AxiosError.ERR_BAD_REQUEST, config, {}, response)
        );
      };
      const om = {
        getForecast: vi.fn().mockResolvedValue(forecastBody({ max: [95], min: [75] })),
        getThermalStressHours: real.getThermalStressHours.bind(real),
        getWeatherDescription: vi.fn(() => 'WX'),
      };
      await render(om as unknown as ReturnType<typeof fakeOpenMeteo>, { days: 1 }, true);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy.mock.calls[0][0]).not.toMatch(/^Forecast thermal-stress/);
    } finally {
      (CacheConfig as { enabled: boolean }).enabled = cacheWas;
    }
  });
});
