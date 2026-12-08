/**
 * A NOAA refusal reaches a get_weather_summary section as this server's fixed text, never as NWS's
 * own `detail` (T3 of .devdocs/plan-caller-error-text-impl.md).
 *
 * A real `NOAAService` (`maxRetries: 0`) answers through a stubbed axios adapter, so the real
 * response interceptor builds the error classes; the real current-conditions and forecast
 * handlers run behind the real summary handler. Every refusal call passes `source: 'noaa'`:
 * in `auto`, a NOAA DataNotFoundError / InvalidLocationError falls back to Open-Meteo and the
 * refusal never renders. Expected strings are literals (G160).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { AxiosInstance } from 'axios';
import settle from 'axios/unsafe/core/settle.js';
import { NOAAService } from '../../src/services/noaa.js';
import { CacheConfig } from '../../src/config/cache.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { logger } from '../../src/utils/logger.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';

const SEATTLE = { latitude: 47.6062, longitude: -122.3321 };
const FIXED_NOW = new Date('2026-12-02T18:00:00Z');
const DETAIL = 'zq-nws-detail-5518';
const TITLE = 'zq-nws-title-5518';

const OBS_URL = /\/stations\/KSEA\/observations\/latest$/;

type Route = { status: number; data?: unknown };

function forecastBody(): unknown {
  const periods = Array.from({ length: 4 }, (_, i) => {
    const start = Date.UTC(2026, 11, 2, 18) + i * 12 * 3_600_000;
    const iso = (ms: number) => `${new Date(ms).toISOString().slice(0, 19)}+00:00`;
    return {
      number: i + 1,
      name: ['This Afternoon', 'Tonight', 'Thursday', 'Thursday Night'][i],
      startTime: iso(start),
      endTime: iso(start + 12 * 3_600_000),
      isDaytime: i % 2 === 0,
      temperature: 48 - (i % 2) * 8,
      temperatureUnit: 'F',
      temperatureTrend: null,
      probabilityOfPrecipitation: { unitCode: 'wmoUnit:percent', value: 20 },
      relativeHumidity: { unitCode: 'wmoUnit:percent', value: 70 },
      windSpeed: '5 mph',
      windDirection: 'S',
      icon: '',
      shortForecast: 'Mostly Cloudy',
      detailedForecast: 'Mostly cloudy.'
    };
  });
  return {
    properties: {
      units: 'us',
      forecastGenerator: 'test',
      generatedAt: '2026-12-02T17:00:00+00:00',
      updateTime: '2026-12-02T17:00:00+00:00',
      validTimes: '2026-12-02T17:00:00+00:00/P7D',
      elevation: { unitCode: 'wmoUnit:m', value: 50 },
      periods
    }
  };
}

const q = (value: number, unitCode: string) => ({ unitCode, value });

/** The whole NOAA chain for a covered Seattle point. */
function successRoute(url: string): Route {
  if (/\/points\//.test(url)) {
    return {
      status: 200,
      data: { properties: { gridId: 'SEW', gridX: 124, gridY: 67, timeZone: 'America/Los_Angeles' } }
    };
  }
  if (/\/stations$/.test(url)) {
    return {
      status: 200,
      data: {
        features: [
          {
            properties: { stationIdentifier: 'KSEA', name: 'Seattle-Tacoma Intl' },
            geometry: { type: 'Point', coordinates: [-122.3088, 47.4447] }
          }
        ]
      }
    };
  }
  if (OBS_URL.test(url)) {
    return {
      status: 200,
      data: {
        properties: {
          timestamp: '2026-12-02T17:53:00+00:00',
          textDescription: 'Mostly Cloudy',
          temperature: q(8.9, 'wmoUnit:degC'),
          dewpoint: q(5, 'wmoUnit:degC'),
          windSpeed: q(10, 'wmoUnit:km_h-1'),
          windDirection: q(180, 'wmoUnit:degree_(angle)'),
          barometricPressure: q(101500, 'wmoUnit:Pa'),
          relativeHumidity: q(75, 'wmoUnit:percent')
        }
      }
    };
  }
  if (/\/forecast\/hourly/.test(url) || /\/forecast(\?.*)?$/.test(url)) {
    return { status: 200, data: forecastBody() };
  }
  if (/\/gridpoints\/SEW\/124,67(\?.*)?$/.test(url)) {
    return { status: 200, data: { properties: { gridId: 'SEW', gridX: 124, gridY: 67 } } };
  }
  return { status: 404, data: {} };
}

/** `/points/` is refused with the given answer; nothing else is served. */
function refusalRoute(status: number, data: unknown): (url: string) => Route {
  return (url) => (/\/points\//.test(url) ? { status, data } : { status: 500, data: {} });
}

function stubClient(client: AxiosInstance, route: (url: string) => Route, seen: string[]): void {
  client.defaults.adapter = (config) =>
    new Promise((resolve, reject) => {
      const url = String(config.url);
      seen.push(url);
      const answer = route(url);
      settle(resolve, reject, {
        status: answer.status,
        statusText: '',
        headers: {},
        data: answer.data,
        config,
        request: {}
      });
    });
}

async function summary(route: (url: string) => Route): Promise<{ text: string; seen: string[] }> {
  const noaa = new NOAAService({ maxRetries: 0 });
  const seen: string[] = [];
  stubClient((noaa as unknown as { client: AxiosInstance }).client, route, seen);
  const openMeteo = {
    getForecast: vi.fn().mockRejectedValue(new Error('Open-Meteo must not be called')),
    getCurrentConditions: vi.fn().mockRejectedValue(new Error('Open-Meteo must not be called'))
  };
  const result = await handleGetWeatherSummary(
    { ...SEATTLE, include: ['current', 'forecast'], source: 'noaa' },
    noaa,
    openMeteo as unknown as OpenMeteoService,
    { isAvailable: () => false } as unknown as NCEIService,
    {} as LocationStore,
    {} as GeocodingService
  );
  return { text: result.content.map((c) => c.text).join('\n'), seen };
}

describe('get_weather_summary: a NOAA refusal is fixed text', () => {
  let priorEnabled: boolean;
  const spies = () => ({
    warn: vi.spyOn(logger, 'warn').mockImplementation(() => undefined),
    info: vi.spyOn(logger, 'info').mockImplementation(() => undefined),
    error: vi.spyOn(logger, 'error').mockImplementation(() => undefined),
    debug: vi.spyOn(logger, 'debug').mockImplementation(() => undefined)
  });

  beforeEach(() => {
    priorEnabled = CacheConfig.enabled;
    (CacheConfig as { enabled: boolean }).enabled = false;
    vi.stubEnv('LOG_PII', '');
    vi.useFakeTimers({ toFake: ['Date'], now: FIXED_NOW });
  });

  afterEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = priorEnabled;
    vi.unstubAllEnvs();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('control: NOAA answering renders both sections and no failure heading', async () => {
    const { text, seen } = await summary(successRoute);
    expect(seen.some((u) => /\/points\//.test(u))).toBe(true);
    expect(text).toContain('# Current Weather Conditions');
    expect(text).toContain('# Weather Forecast');
    expect(text).not.toContain('(unavailable)');
    expect(text).not.toContain('Could not retrieve');
  });

  it.each([
    ['detail', { detail: DETAIL }],
    ['title', { title: TITLE }],
    ['detail and title', { detail: DETAIL, title: TITLE }],
    ['empty body', '']
  ])('404 with %s shows the coverage text in both sections', async (_label, body) => {
    const s = spies();
    const { text, seen } = await summary(refusalRoute(404, body));
    expect(seen.filter((u) => /\/points\//.test(u)).length).toBeGreaterThanOrEqual(2);
    expect(text).toContain('## current (unavailable)');
    expect(text).toContain('## forecast (unavailable)');
    expect(text.match(/⚠️ Could not retrieve (current|forecast) data for this location: Location not found/g)).toHaveLength(2);
    expect(text.match(/outside NOAA's coverage area \(US only\)\./g)).toHaveLength(2);
    expect(text).not.toContain(DETAIL);
    expect(text).not.toContain(TITLE);
    const logged = JSON.stringify([s.warn, s.info, s.error, s.debug].map((m) => m.mock.calls));
    expect(logged).not.toContain(DETAIL);
    expect(logged).not.toContain(TITLE);
    expect(s.warn).toHaveBeenCalledWith('Weather summary section failed', expect.objectContaining({ section: 'current' }));
  });

  it('400 shows Invalid request and no sentinel anywhere', async () => {
    const s = spies();
    const { text } = await summary(refusalRoute(400, { detail: DETAIL, title: TITLE }));
    expect(text.match(/⚠️ Could not retrieve (current|forecast) data for this location: Invalid request\n/g)).toHaveLength(2);
    expect(text).not.toContain(DETAIL);
    expect(text).not.toContain(TITLE);
    const logged = JSON.stringify([s.warn, s.info, s.error, s.debug].map((m) => m.mock.calls));
    expect(logged).not.toContain(DETAIL);
    expect(logged).not.toContain(TITLE);
  });

  it('429 shows the rate-limit userMessage, not the developer message', async () => {
    const s = spies();
    const { text } = await summary(refusalRoute(429, { detail: DETAIL }));
    expect(text.match(/⚠️ Could not retrieve (current|forecast) data for this location: Rate limit exceeded\. Please retry in a few seconds\./g)).toHaveLength(2);
    expect(text).not.toContain('Rate limit exceeded for NOAA');
    expect(text).not.toContain(DETAIL);
    const logged = JSON.stringify([s.warn, s.info, s.error, s.debug].map((m) => m.mock.calls));
    expect(logged).not.toContain(DETAIL);
  });

  it('with LOG_PII set, only the 404 info line carries the detail; the thrown text and summary stay clean', async () => {
    vi.stubEnv('LOG_PII', 'true');
    const s = spies();
    const { text } = await summary(refusalRoute(404, { detail: DETAIL }));
    expect(text).not.toContain(DETAIL);
    expect(s.info).toHaveBeenCalledWith(
      'NOAA answered not found',
      expect.objectContaining({ service: 'NOAA', status: 404, detail: DETAIL })
    );
  });
});

