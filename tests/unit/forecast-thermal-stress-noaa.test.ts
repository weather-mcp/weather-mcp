/**
 * Per-day heat-stress and frostbite lines on the NOAA forecast render
 * (T4 of .devdocs/plan-noaa-forecast-thermal-stress-impl.md).
 *
 * Driven through `handleGetForecast` with the eleventh argument (`thermalStress`).
 * Assertions read each period's own block (G96) and the gridpoint call count, never
 * argument positions (G93).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { DateTime } from 'luxon';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { ForecastPeriod, GridpointDataSeries, GridpointResponse } from '../../src/types/noaa.js';
import { CacheConfig } from '../../src/config/cache.js';
import { DataNotFoundError } from '../../src/errors/ApiError.js';
import { logger } from '../../src/utils/logger.js';

const PHOENIX = { latitude: 33.45, longitude: -112.07 };
const ZONE = 'America/Phoenix';
const HEAT = '🥵 **Heat stress (';
const FALLBACK_NOTE = '*NOAA does not cover this location; showing Open-Meteo model data instead.*';
const NOAA_FOOTER = '*Data source: NOAA National Weather Service (US)*';

function hourly(date: string, values: readonly number[], uom: string): GridpointDataSeries {
  const start = DateTime.fromISO(date, { zone: ZONE }).startOf('day');
  return {
    uom,
    values: values.map((value, i) => ({
      validTime: `${start.plus({ hours: i }).toUTC().toISO({ suppressMilliseconds: true })}/PT1H`,
      value,
    })),
  };
}

/** Two hot Phoenix days from 2026-07-15: 30 °C, 42 °C at 15:00 local each day, RH 40. */
function hotGridpoint(): GridpointResponse {
  const temps = Array.from({ length: 48 }, (_, h) => (h % 24 === 15 ? 42 : 30));
  return {
    properties: {
      gridId: 'PSR',
      gridX: 159,
      gridY: 57,
      temperature: hourly('2026-07-15', temps, 'wmoUnit:degC'),
      relativeHumidity: hourly('2026-07-15', Array<number>(48).fill(40), 'wmoUnit:percent'),
      windSpeed: hourly('2026-07-15', Array<number>(48).fill(10), 'wmoUnit:km_h-1'),
      skyCover: hourly('2026-07-15', Array<number>(48).fill(10), 'wmoUnit:percent'),
    },
  } as unknown as GridpointResponse /* partial fixture: only the series under test */;
}

function period(name: string, start: string, end: string, temperature: number, isDaytime: boolean, unit: 'F' | 'C' = 'F'): ForecastPeriod {
  return {
    number: 1,
    name,
    startTime: start,
    endTime: end,
    isDaytime,
    temperature,
    temperatureUnit: unit,
    temperatureTrend: null,
    probabilityOfPrecipitation: { unitCode: 'wmoUnit:percent', value: null },
    relativeHumidity: { unitCode: 'wmoUnit:percent', value: 20 },
    windSpeed: '5 mph',
    windDirection: 'S',
    icon: '',
    shortForecast: 'Sunny',
    detailedForecast: `${name} detail.`,
  } as ForecastPeriod;
}

const day = (t: number, unit: 'F' | 'C' = 'F') => [
  period('Wednesday', '2026-07-15T06:00:00-07:00', '2026-07-15T18:00:00-07:00', t, true, unit),
  period('Wednesday Night', '2026-07-15T18:00:00-07:00', '2026-07-16T06:00:00-07:00', unit === 'F' ? 70 : 21, false, unit),
];

function hourlyPeriods(count: number, temperature: number): ForecastPeriod[] {
  const start = DateTime.fromISO('2026-07-15T00:00', { zone: ZONE });
  return Array.from({ length: count }, (_, i) =>
    period('', start.plus({ hours: i }).toISO() as string, start.plus({ hours: i + 1 }).toISO() as string, temperature, true)
  );
}

function forecastResponse(periods: ForecastPeriod[]) {
  return {
    properties: {
      units: 'us',
      forecastGenerator: 'test',
      generatedAt: '2026-07-15T00:00:00-07:00',
      updateTime: '2026-07-15T00:00:00-07:00',
      validTimes: '2026-07-15T00:00:00-07:00/P7D',
      elevation: { unitCode: 'wmoUnit:m', value: 330 },
      periods,
    },
  };
}

function fakeNoaa(periods: ForecastPeriod[], gridpoint: () => Promise<GridpointResponse>) {
  const response = forecastResponse(periods);
  return {
    getPointData: vi.fn().mockResolvedValue({ properties: { gridId: 'PSR', gridX: 159, gridY: 57, timeZone: ZONE } }),
    getForecast: vi.fn().mockResolvedValue(response),
    getHourlyForecast: vi.fn().mockResolvedValue(response),
    getGridpointData: vi.fn(gridpoint),
    getGridpointDataByCoordinates: vi.fn(gridpoint),
  };
}

function fakeOpenMeteo() {
  return { getForecast: vi.fn().mockRejectedValue(new Error('Open-Meteo must not be called')) };
}

async function render(
  noaa: unknown,
  args: Record<string, unknown>,
  flag: boolean | undefined,
  om = fakeOpenMeteo()
): Promise<string> {
  const result = await handleGetForecast(
    { ...PHOENIX, source: 'noaa', days: 1, ...args },
    noaa as NOAAService,
    om as unknown as OpenMeteoService,
    {} as LocationStore,
    {} as GeocodingService,
    { isAvailable: () => false } as unknown as NCEIService,
    undefined,
    undefined,
    undefined,
    undefined,
    flag
  );
  return result.content.map((c) => c.text).join('\n');
}

/** The text of one period's block: from its heading to the next heading or footer. */
function block(text: string, heading: string): string {
  const start = text.indexOf(`## ${heading}\n`);
  expect(start).toBeGreaterThanOrEqual(0);
  const rest = text.slice(start + heading.length + 4);
  const next = rest.search(/\n## |\n---\n/);
  return next === -1 ? rest : rest.slice(0, next);
}

beforeEach(() => {
  vi.spyOn(logger, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('NOAA forecast thermal-stress lines', () => {
  it.each([
    ['daily', 'imperial', day(72)],
    ['daily', 'metric', day(22, 'C')],
    ['hourly', 'imperial', hourlyPeriods(24, 72)],
    ['hourly', 'metric', hourlyPeriods(24, 22)],
  ] as const)('a mild forecast is byte-identical with and without the flag (%s, %s)', async (granularity, units, periods) => {
    const extra = { granularity, ...(units === 'metric' ? { units: 'metric' } : {}) };
    const off = fakeNoaa([...periods], () => Promise.resolve(hotGridpoint()));
    const on = fakeNoaa([...periods], () => Promise.resolve(hotGridpoint()));
    const without = await render(off, extra, undefined);
    const withFlag = await render(on, extra, true);
    expect(withFlag).toBe(without);
    expect(on.getGridpointData.mock.calls.length).toBe(off.getGridpointData.mock.calls.length + 1);
  });

  it('daily: the heat line sits after the date\'s first period and before its astronomy block', async () => {
    const noaa = fakeNoaa(day(108), () => Promise.resolve(hotGridpoint()));
    const text = await render(noaa, { include_astronomy: true }, true);
    const wed = block(text, 'Wednesday');
    const heatAt = wed.indexOf(HEAT);
    expect(heatAt).toBeGreaterThan(wed.indexOf('Wednesday detail.'));
    expect(wed.indexOf('**Moon:**')).toBeGreaterThan(heatAt);
    expect(text.split('\n').filter((l) => l.startsWith(HEAT))).toHaveLength(1);
    expect(block(text, 'Wednesday Night')).not.toContain(HEAT);
  });

  it('a "Tonight"-first response puts date D\'s line after "Tonight"', async () => {
    const periods = [
      period('Tonight', '2026-07-15T18:00:00-07:00', '2026-07-16T06:00:00-07:00', 92, false),
      period('Thursday', '2026-07-16T06:00:00-07:00', '2026-07-16T18:00:00-07:00', 108, true),
    ];
    const noaa = fakeNoaa(periods, () => Promise.resolve(hotGridpoint()));
    const text = await render(noaa, {}, true);
    expect(block(text, 'Tonight')).toContain(HEAT);
    expect(block(text, 'Thursday')).toContain(HEAT);
  });

  it('hourly: one block after the last row and before the footer, covering a date beyond the display cap (A1)', async () => {
    const noaa = fakeNoaa(hourlyPeriods(48, 100), () => Promise.resolve(hotGridpoint()));
    const text = await render(noaa, { granularity: 'hourly', days: 2, detail: 'summary' }, true);
    const blockAt = text.indexOf('**Heat and cold stress by day (estimates):**');
    expect(blockAt).toBeGreaterThan(text.lastIndexOf('\n## '));
    expect(text.indexOf(`---\n${NOAA_FOOTER}`)).toBeGreaterThan(blockAt);
    const rows = text.slice(blockAt).split('\n').filter((l) => l.startsWith('- **'));
    expect(rows).toHaveLength(2);
    expect(rows[1]).toContain('July 16');
  });

  it('an auto-routed hot forecast whose gridpoint fails stays the NOAA forecast, with no fallback note', async () => {
    const noaa = fakeNoaa(day(108), () => Promise.reject(new DataNotFoundError('NOAA', 'gridpoint gone')));
    const om = fakeOpenMeteo();
    const text = await render(noaa, { source: undefined }, true, om);
    expect(text).toContain(NOAA_FOOTER);
    expect(text).not.toContain(FALLBACK_NOTE);
    expect(text).not.toContain(HEAT);
    expect(om.getForecast).not.toHaveBeenCalled();
  });

  describe('request count on a real NOAAService', () => {
    let original: boolean;
    let requests: string[];

    function realService(): NOAAService {
      const service = new NOAAService();
      vi.spyOn(service, 'getPointData').mockResolvedValue({ properties: { gridId: 'PSR', gridX: 159, gridY: 57, timeZone: ZONE } } as never);
      vi.spyOn(service, 'getForecast').mockResolvedValue(forecastResponse(day(108)) as never);
      requests = [];
      vi.spyOn(service as unknown as { makeRequest: (url: string) => Promise<unknown> }, 'makeRequest').mockImplementation(
        (url: string) => {
          requests.push(url);
          return Promise.resolve(hotGridpoint());
        }
      );
      return service;
    }

    beforeEach(() => {
      original = CacheConfig.enabled;
    });

    afterEach(() => {
      (CacheConfig as { enabled: boolean }).enabled = original;
    });

    it('cache enabled: one /gridpoints/ request with the flag, one without', async () => {
      (CacheConfig as { enabled: boolean }).enabled = true;
      const withFlag = await render(realService(), {}, true);
      expect(withFlag).toContain(HEAT);
      expect(requests.filter((u) => u.startsWith('/gridpoints/'))).toHaveLength(1);
      await render(realService(), {}, undefined);
      expect(requests.filter((u) => u.startsWith('/gridpoints/'))).toHaveLength(1);
    });

    it('cache disabled: two /gridpoints/ requests with the flag (the accepted cost)', async () => {
      (CacheConfig as { enabled: boolean }).enabled = false;
      await render(realService(), {}, true);
      expect(requests.filter((u) => u.startsWith('/gridpoints/'))).toHaveLength(2);
    });
  });
});
