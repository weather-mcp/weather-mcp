/**
 * The dates beside a US snow or ice total end where the NWS series ends. Many offices publish snow
 * and ice for about three days; no grid goes past about seven. The dates are written out.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { extractIceAccumulation, extractSnowfallForecast } from '../../src/utils/snow.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';

const NOW = '2026-12-23T16:56:00Z';
const DETROIT = 'America/Detroit';
const DAY_MS = 86_400_000;

type Entry = { validTime: string; value: number | null };
/** One interval between two instants, as whole minutes. */
const span = (from: string, to: string, value: number | null): Entry =>
  ({ validTime: `${from}/PT${(Date.parse(to) - Date.parse(from)) / 60_000}M`, value });
/** 25.4 mm that falls from 17:00Z to 18:00Z on 23 December, then dry to `end`. */
const wetThenDry = (end: string): Entry[] => [
  span('2026-12-23T17:00:00Z', '2026-12-23T18:00:00Z', 25.4), span('2026-12-23T18:00:00Z', end, 0)
];
const grid = (snow: Entry[], ice: Entry[] = snow) => ({
  snowfallAmount: { uom: 'wmoUnit:mm', values: snow }, iceAccumulation: { uom: 'wmoUnit:mm', values: ice }
});
function read(properties: unknown, days: number, zone = DETROIT, now = NOW) {
  const start = new Date(now);
  const end = new Date(start.getTime() + days * DAY_MS);
  return {
    snow: extractSnowfallForecast(properties as never, start, end, zone),
    ice: extractIceAccumulation(properties as never, start, end, zone)
  };
}

afterEach(() => { vi.useRealTimers(); });

describe('the last date', () => {
  it.each([
    ['a last day covered in part', '2026-12-26T12:00:00Z', 7, DETROIT, 'Dec 23, 2026 - Dec 26, 2026'],
    ['the day before the UTC day', '2026-12-27T03:00:00Z', 7, DETROIT, 'Dec 23, 2026 - Dec 26, 2026'],
    ['the day after the UTC day', '2026-12-26T12:00:00Z', 7, 'Pacific/Auckland', 'Dec 24, 2026 - Dec 27, 2026'],
    ['an end at local midnight', '2026-12-26T05:00:00Z', 7, DETROIT, 'Dec 23, 2026 - Dec 25, 2026'],
    ['an end one hour after it', '2026-12-26T06:00:00Z', 7, DETROIT, 'Dec 23, 2026 - Dec 26, 2026'],
    ['an end at the end of the window', '2026-12-30T16:56:00Z', 7, DETROIT, 'Dec 23, 2026 - Dec 30, 2026'],
    ['an end after the window', '2027-01-02T00:00:00Z', 7, DETROIT, 'Dec 23, 2026 - Dec 30, 2026'],
    ['an end after a window of one day', '2026-12-26T12:00:00Z', 1, DETROIT, 'Dec 23, 2026 - Dec 24, 2026'],
    ['an end on the first day', '2026-12-24T02:00:00Z', 7, DETROIT, 'Dec 23, 2026 - Dec 23, 2026']
  ])('%s', (_label, end, days, zone, period) => {
    const { snow, ice } = read(grid(wetThenDry(end)), days, zone);
    expect(snow?.period).toBe(period);
    expect(ice?.period).toBe(period);
  });

  it('is the window end\'s own day when both end at the same local midnight', () => {
    const { snow, ice } = read(grid(wetThenDry('2026-12-30T05:00:00Z')), 7, DETROIT, '2026-12-23T05:00:00Z');
    expect(snow?.period).toBe('Dec 23, 2026 - Dec 30, 2026');
    expect(ice?.period).toBe('Dec 23, 2026 - Dec 30, 2026');
  });

  it('is not moved by a tail with no value', () => {
    const values = [...wetThenDry('2026-12-25T12:00:00Z'), span('2026-12-25T12:00:00Z', '2026-12-28T12:00:00Z', null)];
    const { snow, ice } = read(grid(values), 7);
    expect(snow?.period).toBe('Dec 23, 2026 - Dec 25, 2026');
    expect(ice?.period).toBe('Dec 23, 2026 - Dec 25, 2026');
  });

  it.each([
    ['2026-12-26T12:00:00Z', '2026-12-28T12:00:00Z', 'Dec 26', 'Dec 28'],
    ['2026-12-28T12:00:00Z', '2026-12-26T12:00:00Z', 'Dec 28', 'Dec 26']
  ])('is each series\' own: snow to %s, ice to %s', (snowEnd, iceEnd, snowDay, iceDay) => {
    const { snow, ice } = read(grid(wetThenDry(snowEnd), wetThenDry(iceEnd)), 7);
    expect(snow?.period).toBe(`Dec 23, 2026 - ${snowDay}, 2026`);
    expect(ice?.period).toBe(`Dec 23, 2026 - ${iceDay}, 2026`);
  });

  it('does not change the amount', () => {
    const short = read(grid(wetThenDry('2026-12-26T12:00:00Z')), 7);
    const full = read(grid(wetThenDry('2027-01-02T00:00:00Z')), 7);
    expect([short.snow?.mm, short.snow?.value, short.ice?.mm, short.ice?.value]).toEqual([25.4, 1, 25.4, 1]);
    expect([full.snow?.mm, full.snow?.value, full.ice?.mm, full.ice?.value]).toEqual([25.4, 1, 25.4, 1]);
  });
});

const PLACE = { latitude: 46.5436, longitude: -87.3954 };

function noaaFake(end: string): NOAAService {
  const forecast = {
    properties: {
      units: 'us', forecastGenerator: 'test', generatedAt: NOW, updateTime: NOW, validTimes: `${NOW}/P7D`,
      elevation: { unitCode: 'wmoUnit:m', value: 10 },
      periods: [{
        number: 1, name: 'Today', startTime: '2026-12-23T12:00:00-05:00', endTime: '2026-12-23T18:00:00-05:00',
        isDaytime: true, temperature: 30, temperatureUnit: 'F', temperatureTrend: null,
        probabilityOfPrecipitation: { unitCode: 'wmoUnit:percent', value: null },
        dewpoint: { unitCode: 'wmoUnit:degC', value: -3 }, relativeHumidity: { unitCode: 'wmoUnit:percent', value: 80 },
        windSpeed: '5 mph', windDirection: 'N', icon: '', shortForecast: 'Snow', detailedForecast: 'Snow.'
      }]
    }
  };
  const gridpoint = { properties: grid(wetThenDry(end), wetThenDry('2026-12-28T12:00:00Z')) };
  return {
    getPointData: vi.fn().mockResolvedValue({ properties: { gridId: 'TEST', gridX: 1, gridY: 1, timeZone: DETROIT } }),
    getForecast: vi.fn().mockResolvedValue(forecast),
    getHourlyForecast: vi.fn().mockResolvedValue(forecast),
    getGridpointData: vi.fn().mockResolvedValue(gridpoint),
    getGridpointDataByCoordinates: vi.fn().mockResolvedValue(gridpoint)
  } as unknown as NOAAService;
}
const openMeteo = { getForecast: vi.fn(), getWeatherDescription: vi.fn() } as unknown as OpenMeteoService;
const store = {} as unknown as LocationStore;
const geocoding = {} as unknown as GeocodingService;
const winterLines = (result: { content: Array<{ text: string }> }): string[] =>
  result.content.map(b => b.text).join('\n').split('\n').filter(l => /^\*\*(Snowfall Forecast|Ice Accumulation):/.test(l));

describe('the line in the answer', () => {
  function freeze(): void {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(NOW));
  }

  it.each([7, 16].flatMap(days => (['daily', 'hourly'] as const).flatMap(granularity => [
    { days, granularity, units: 'imperial', snow: '1in', ice: '1in' },
    { days, granularity, units: 'metric', snow: '2.5 cm', ice: '25.4 mm' }
  ])))('get_forecast, $days days, $granularity, $units', async ({ days, granularity, units, snow, ice }) => {
    freeze();
    const result = await handleGetForecast(
      { ...PLACE, days, granularity, units, source: 'noaa' }, noaaFake('2026-12-26T12:00:00Z'), openMeteo, store, geocoding
    );
    expect(winterLines(result)).toEqual([
      `**Snowfall Forecast:** ${snow} (Dec 23, 2026 - Dec 26, 2026)`, `**Ice Accumulation:** ${ice} (Dec 23, 2026 - Dec 28, 2026)`
    ]);
  });

  it('16 days end at the last day of a full grid', async () => {
    freeze();
    const result = await handleGetForecast(
      { ...PLACE, days: 16, source: 'noaa' }, noaaFake('2026-12-31T00:00:00Z'), openMeteo, store, geocoding
    );
    expect(winterLines(result)[0]).toBe('**Snowfall Forecast:** 1in (Dec 23, 2026 - Dec 30, 2026)');
  });

  it('get_weather_summary has the same dates', async () => {
    freeze();
    const result = await handleGetWeatherSummary(
      { ...PLACE, include: ['forecast'] }, noaaFake('2026-12-26T12:00:00Z'), openMeteo,
      { isAvailable: vi.fn().mockReturnValue(false) } as unknown as NCEIService, store, geocoding
    );
    expect(winterLines(result)).toEqual([
      '**Snowfall Forecast:** 1in (Dec 23, 2026 - Dec 26, 2026)', '**Ice Accumulation:** 1in (Dec 23, 2026 - Dec 28, 2026)'
    ]);
  });
});
