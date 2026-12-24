/**
 * include_severe_weather prints the lightning activity level in NWS's own words, says when a
 * level could not be read, and does not print a chance that cannot be right. Driven through
 * handleGetForecast on the NOAA path. Every row sets every series and compares the whole text
 * after the data source line.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { ForecastPeriod } from '../../src/types/noaa.js';
import { logger } from '../../src/utils/logger.js';
import { textOf } from '../helpers/toolResult.js';

const US_COORDS = { latitude: 38.8951, longitude: -77.0364 };
const NOW = Date.UTC(2026, 9, 1, 12, 0);
const HOUR = 60 * 60 * 1000;
const SOURCE_LINE = '*Data source: NOAA National Weather Service (US)*\n';

/** The values of one series, in successive three-hour intervals from one hour from now. */
interface Series { values: unknown[]; uom?: string }

interface Grid {
  thunder: Series;
  gust30: Series;
  gust40: Series;
  gust50: Series;
  gust60: Series;
  tropical: Series;
  hurricane: Series;
  lightning: Series;
}

const KEYS: Record<keyof Grid, string> = {
  thunder: 'probabilityOfThunder',
  gust30: 'potentialOf30mphWindGusts',
  gust40: 'potentialOf40mphWindGusts',
  gust50: 'potentialOf50mphWindGusts',
  gust60: 'potentialOf60mphWindGusts',
  tropical: 'probabilityOfTropicalStormWinds',
  hurricane: 'probabilityOfHurricaneWinds',
  lightning: 'lightningActivityLevel',
};

const of = (...values: unknown[]): Series => ({ values });

function chancesAt(chance: Series, lightning: Series): Grid {
  return {
    thunder: chance, gust30: chance, gust40: chance, gust50: chance, gust60: chance,
    tropical: chance, hurricane: chance, lightning,
  };
}

const zeros = (lightning: Series): Grid => chancesAt(of(0), lightning);
const empties = (lightning: Series): Grid => chancesAt(of(), lightning);

function gridOf(grid: Grid) {
  const properties: Record<string, unknown> = {
    updateTime: '2026-10-01T12:00:00+00:00',
    validTimes: '2026-10-01T12:00:00+00:00/P7D',
  };
  for (const name of Object.keys(KEYS) as (keyof Grid)[]) {
    const { values, uom } = grid[name];
    properties[KEYS[name]] = {
      ...(uom === undefined ? {} : { uom }),
      values: values.map((value, i) => ({
        validTime: `${new Date(NOW + (1 + 3 * i) * HOUR).toISOString()}/PT3H`,
        value,
      })),
    };
  }
  return { properties };
}

const PERIOD = {
  number: 1,
  name: 'Day',
  startTime: '2026-10-01T06:00:00-07:00',
  endTime: '2026-10-01T18:00:00-07:00',
  isDaytime: true,
  temperature: 60,
  temperatureUnit: 'F',
  temperatureTrend: null,
  probabilityOfPrecipitation: { unitCode: 'wmoUnit:percent', value: null },
  dewpoint: { unitCode: 'wmoUnit:degC', value: 10 },
  relativeHumidity: { unitCode: 'wmoUnit:percent', value: 50 },
  windSpeed: '5 mph',
  windDirection: 'N',
  icon: '',
  shortForecast: 'Sunny',
  detailedForecast: 'Sunny throughout.',
} as ForecastPeriod;

async function answerOf(grid: Grid, granularity: 'daily' | 'hourly'): Promise<string> {
  const response = {
    properties: {
      units: 'us',
      updateTime: '2026-10-01T12:00:00+00:00',
      elevation: { unitCode: 'wmoUnit:m', value: 10 },
      periods: [PERIOD],
    },
  };
  const noaa = {
    getPointData: vi.fn().mockResolvedValue({
      properties: { gridId: 'TEST', gridX: 1, gridY: 1, timeZone: 'America/Los_Angeles' },
    }),
    getForecast: vi.fn().mockResolvedValue(response),
    getHourlyForecast: vi.fn().mockResolvedValue(response),
    getGridpointData: vi.fn().mockResolvedValue(gridOf(grid)),
    getGridpointDataByCoordinates: vi.fn().mockRejectedValue(new Error('not needed for this fixture')),
  };
  return textOf(await handleGetForecast(
    { ...US_COORDS, days: 1, include_severe_weather: true, granularity },
    noaa as unknown as NOAAService,
    {} as unknown as OpenMeteoService,
    {} as unknown as LocationStore,
    {} as unknown as GeocodingService,
    undefined,
    undefined
  ));
}

/** The text after the data source line. */
async function tailOf(grid: Grid, granularity: 'daily' | 'hourly' = 'daily'): Promise<string> {
  const parts = (await answerOf(grid, granularity)).split(SOURCE_LINE);
  expect(parts).toHaveLength(2);
  return parts[1];
}

const HEADING = '\n\n## ⚠️ Severe Weather Probabilities (Next 48 Hours)\n\n';
const LAST_NOTE =
  '\n*Note: These are probabilistic forecasts and may change. Always monitor local weather alerts for official warnings.*\n';
const NOTE_START = '\n*Note: No severe weather probability to show for the next 48 hours. This is not an all-clear. ';
const POINTER = 'See the wind in the forecast above, and call get_alerts for official warnings.';
const BAD_LEVEL = 'At least one NWS lightning activity level could not be read. ';

const LEVEL_2 = '⚡ **Lightning Activity:** Isolated thunderstorms (NWS level 2 of 6)\n';
const LEVEL_3 = '⚡ **Lightning Activity:** Scattered thunderstorms (NWS level 3 of 6)\n';
const LEVEL_4 = '⚡ **Lightning Activity:** Thunderstorms common (NWS level 4 of 6)\n';
const LEVEL_5 = '⚡ **Lightning Activity:** Numerous thunderstorms (NWS level 5 of 6)\n';
const LEVEL_6 = '⚡ **Dry Lightning:** Scattered thunderstorms without the rain (NWS level 6 of 6)\n';

describe('get_forecast include_severe_weather: lightning words and bad values', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each([[2, LEVEL_2], [3, LEVEL_3], [4, LEVEL_4], [5, LEVEL_5], [6, LEVEL_6]])(
    'prints level %d in the words of NWS', async (level, line) => {
      expect(await tailOf(zeros(of(level)))).toBe(HEADING + line + LAST_NOTE);
    });

  it.each([['5 then 6', of(5, 6)], ['6 then 5', of(6, 5)]])(
    'prints level 5 and then dry lightning, each a paragraph, for %s', async (_label, lightning) => {
      expect(await tailOf(zeros(lightning))).toBe(HEADING + LEVEL_5 + '\n' + LEVEL_6 + LAST_NOTE);
    });

  it('puts an empty line between a chance and the first lightning line', async () => {
    expect(await tailOf({ ...zeros(of(3)), thunder: of(40) })).toBe(
      HEADING + '⚡ **Thunderstorms:** 40% chance\n' + '\n' + LEVEL_3 + LAST_NOTE);
    expect(await tailOf({ ...zeros(of(6)), thunder: of(40) })).toBe(
      HEADING + '⚡ **Thunderstorms:** 40% chance\n' + '\n' + LEVEL_6 + LAST_NOTE);
  });

  it('prints no line for level 1, and says there is nothing to show', async () => {
    expect(await tailOf(zeros(of(1)))).toBe(`${NOTE_START}${POINTER}*\n`);
    expect(await tailOf(empties(of(1)))).toBe(
      NOTE_START
      + 'NWS gives no usable probability here for: thunderstorms; wind gusts; tropical storm winds; hurricane-force winds. That means unknown, not zero. '
      + `${POINTER}*\n`);
  });

  it('takes the highest ordinary level, not the last', async () => {
    expect(await tailOf(zeros(of(1, 2)))).toBe(HEADING + LEVEL_2 + LAST_NOTE);
    expect(await tailOf({ ...zeros(of(2, 5, 5, 3, 6)), thunder: of(130) })).toBe(
      HEADING + LEVEL_5 + '\n' + LEVEL_6
      + `\n*NWS gives no usable probability here for: thunderstorms. That means unknown, not zero. ${POINTER}*\n`
      + LAST_NOTE);
  });

  it('says a level could not be read, and does not call it a probability', async () => {
    expect(await tailOf(zeros(of(7)))).toBe(`${NOTE_START}${BAD_LEVEL}${POINTER}*\n`);
    // The readable level still prints.
    expect(await tailOf(zeros(of(3, 2.5)))).toBe(
      HEADING + LEVEL_3 + `\n*${BAD_LEVEL}${POINTER}*\n` + LAST_NOTE);
  });

  it.each([[[6, 7]], [[7, 6]], [[6, 7, 2.5]]])(
    'keeps dry lightning beside an unreadable level, and warns once, for %j', async (levels) => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      expect(await tailOf(zeros(of(...levels)))).toBe(
        HEADING + LEVEL_6 + `\n*${BAD_LEVEL}${POINTER}*\n` + LAST_NOTE);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][1]).toEqual({ field: 'lightningActivityLevel', uom: null });
    });

  it('puts the level sentence after the unknown chances', async () => {
    expect(await tailOf(empties(of(7)))).toBe(
      NOTE_START
      + 'NWS gives no usable probability here for: thunderstorms; wind gusts; tropical storm winds; hurricane-force winds. That means unknown, not zero. '
      + `${BAD_LEVEL}${POINTER}*\n`);
  });

  it.each([['alone', of(130)], ['beside a 40', of(40, 130)]])(
    'names thunderstorms as unknown for a chance of 130 %s', async (_label, thunder) => {
      const text = await answerOf({ ...zeros(of()), thunder }, 'daily');
      expect(text.split(SOURCE_LINE)[1]).toBe(
        `${NOTE_START}NWS gives no usable probability here for: thunderstorms. That means unknown, not zero. ${POINTER}*\n`);
      expect(text).not.toContain('130');
    });

  it('prints the 50 mph line and names the 60 mph chance when that one is bad', async () => {
    expect(await tailOf({ ...zeros(of()), gust60: of(130), gust50: of(10) })).toBe(
      HEADING + '💨 **High Wind Gusts (50+ mph):** 10% chance\n'
      + `\n*NWS gives no usable probability here for: wind gusts of 60+ mph. That means unknown, not zero. ${POINTER}*\n`
      + LAST_NOTE);
  });

  it('refuses a chance in another unit, with one warn that names the series only', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    expect(await tailOf({ ...zeros(of()), tropical: { values: [35], uom: 'wmoUnit:m_s-1' } })).toBe(
      `${NOTE_START}NWS gives no usable probability here for: tropical storm winds. That means unknown, not zero. ${POINTER}*\n`);
    expect(warn.mock.calls).toEqual([
      ['Unrecognised gridpoint unit; line omitted', { field: 'probabilityOfTropicalStormWinds', uom: 'wmoUnit:m_s-1' }],
    ]);
  });

  it('gives the same texts on the hourly forecast', async () => {
    expect(await tailOf(zeros(of(3)), 'hourly')).toBe(HEADING + LEVEL_3 + LAST_NOTE);
    expect(await tailOf({ ...zeros(of()), thunder: of(130) }, 'hourly')).toBe(
      `${NOTE_START}NWS gives no usable probability here for: thunderstorms. That means unknown, not zero. ${POINTER}*\n`);
  });
});
