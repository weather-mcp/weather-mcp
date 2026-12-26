/**
 * include_severe_weather names each chance that NWS does not give, as unknown
 * and not zero, and says when there is nothing to show. Driven through
 * handleGetForecast on the NOAA path. Every row compares the whole text after
 * the data source line, and sets every series, so none is absent by accident.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { ForecastPeriod } from '../../src/types/noaa.js';
import { textOf } from '../helpers/toolResult.js';

const US_COORDS = { latitude: 38.8951, longitude: -77.0364 };
const NOW = Date.UTC(2026, 9, 1, 12, 0);
const HOUR = 60 * 60 * 1000;
const SOURCE_LINE = '*Data source: NOAA National Weather Service (US)*\n';

type Values = { validTime: string; value: number | null }[];

/** One chance series as NWS could send it. 'absent' leaves the key out of the grid. */
type Chance = number | 'absent' | 'empty' | 'null' | 'before' | 'after' | 'malformed';

interface Chances {
  thunder: Chance;
  gust30: Chance;
  gust40: Chance;
  gust50: Chance;
  gust60: Chance;
  tropical: Chance;
  hurricane: Chance;
  lightning: Chance;
}

const KEYS: Record<keyof Chances, string> = {
  thunder: 'probabilityOfThunder',
  gust30: 'potentialOf30mphWindGusts',
  gust40: 'potentialOf40mphWindGusts',
  gust50: 'potentialOf50mphWindGusts',
  gust60: 'potentialOf60mphWindGusts',
  tropical: 'probabilityOfTropicalStormWinds',
  hurricane: 'probabilityOfHurricaneWinds',
  lightning: 'lightningActivityLevel',
};

function at(offsetHours: number, value: number | null): Values {
  return [{ validTime: `${new Date(NOW + offsetHours * HOUR).toISOString()}/PT3H`, value }];
}

function seriesOf(chance: Exclude<Chance, 'absent'>): { values: unknown } {
  switch (chance) {
    case 'empty': return { values: [] };
    case 'null': return { values: at(1, null) };
    case 'before': return { values: at(-6, 90) };
    case 'after': return { values: at(49, 90) };
    case 'malformed': return { values: {} };
    default: return { values: at(1, chance) };
  }
}

function gridOf(chances: Chances) {
  const properties: Record<string, unknown> = {
    updateTime: '2026-10-01T12:00:00+00:00',
    validTimes: '2026-10-01T12:00:00+00:00/P7D',
  };
  for (const name of Object.keys(KEYS) as (keyof Chances)[]) {
    const chance = chances[name];
    if (chance !== 'absent') {
      properties[KEYS[name]] = seriesOf(chance);
    }
  }
  return { properties };
}

function every(chance: Chance): Chances {
  return {
    thunder: chance, gust30: chance, gust40: chance, gust50: chance, gust60: chance,
    tropical: chance, hurricane: chance, lightning: chance,
  };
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

interface Request { include_severe_weather: boolean; granularity: 'daily' | 'hourly' }

const DAILY: Request = { include_severe_weather: true, granularity: 'daily' };
const HOURLY: Request = { include_severe_weather: true, granularity: 'hourly' };

/** The text after the data source line. 'rejects' fails every grid read. */
async function tailOf(chances: Chances | 'rejects', request: Request): Promise<string> {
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
    getGridpointData: chances === 'rejects'
      ? vi.fn().mockRejectedValue(new Error('grid down'))
      : vi.fn().mockResolvedValue(gridOf(chances)),
    getGridpointDataByCoordinates: vi.fn().mockRejectedValue(new Error('not needed for this fixture')),
  };
  const text = textOf(await handleGetForecast(
    { ...US_COORDS, days: 1, ...request },
    noaa as unknown as NOAAService,
    {} as unknown as OpenMeteoService,
    {} as unknown as LocationStore,
    {} as unknown as GeocodingService,
    undefined,
    undefined
  ));
  const parts = text.split(SOURCE_LINE);
  expect(parts).toHaveLength(2);
  return parts[1];
}

const POINTER = 'See the wind in the forecast above, and call get_alerts for official warnings.';

/** A section with lines. `list` is the unknown chances, or null when none is unknown. */
function section(lines: string[], list: string | null): string {
  const unknown = list === null
    ? ''
    : `\n*NWS gives no usable probability here for: ${list}. That means unknown, not zero. ${POINTER}*\n`;
  return '\n\n## ⚠️ Severe Weather Probabilities (Next 48 Hours)\n\n'
    + lines.map((line) => `${line}\n`).join('\n')
    + unknown
    + '\n*Note: These are probabilistic forecasts and may change. Always monitor local weather alerts for official warnings.*\n';
}

/** The note alone, when no line can be shown. */
function noteOnly(list: string): string {
  return '\n*Note: No severe weather probability to show for the next 48 hours. This is not an all-clear. '
    + `NWS gives no usable probability here for: ${list}. That means unknown, not zero. ${POINTER}*\n`;
}

const NOTHING_TO_SHOW =
  '\n*Note: No severe weather probability to show for the next 48 hours. This is not an all-clear. See the wind in the forecast above, and call get_alerts for official warnings.*\n';
const NOT_RETRIEVED =
  '\n*Note: Severe weather probability data could not be retrieved right now; try again later. This is not an all-clear. Call get_alerts for official warnings.*\n';

const ALL_FOUR = 'thunderstorms; wind gusts; tropical storm winds; hurricane-force winds';
const THUNDER_8 = '🌤️ **Thunderstorms:** 8% chance';
const THUNDER_30 = '⚡ **Thunderstorms:** 30% chance';

const THUNDER_ONLY: Chances = { ...every('empty'), thunder: 8 };
const ALL_FULL: Chances = {
  thunder: 30, gust30: 95, gust40: 70, gust50: 10, gust60: 1,
  tropical: 80, hurricane: 1, lightning: 'empty',
};

describe('get_forecast include_severe_weather: chances that NWS does not give', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('names the wind chances as unknown below a thunder line', async () => {
    const tail = await tailOf(THUNDER_ONLY, DAILY);
    expect(tail).toBe(section([THUNDER_8], 'wind gusts; tropical storm winds; hurricane-force winds'));
    // The same block written out once, so the builder above is itself checked.
    expect(tail).toBe(
      '\n\n## ⚠️ Severe Weather Probabilities (Next 48 Hours)\n\n' +
      '🌤️ **Thunderstorms:** 8% chance\n' +
      '\n*NWS gives no usable probability here for: wind gusts; tropical storm winds; hurricane-force winds. That means unknown, not zero. See the wind in the forecast above, and call get_alerts for official warnings.*\n' +
      '\n*Note: These are probabilistic forecasts and may change. Always monitor local weather alerts for official warnings.*\n'
    );
  });

  it('says there is nothing to show when thunder is 0 and the wind series are empty', async () => {
    expect(await tailOf({ ...every('empty'), thunder: 0 }, DAILY))
      .toBe(noteOnly('wind gusts; tropical storm winds; hurricane-force winds'));
  });

  it.each<Chance>(['absent', 'empty', 'null', 'before', 'after'])(
    'names all four chances when every series is %s', async (chance) => {
      expect(await tailOf(every(chance), DAILY)).toBe(noteOnly(ALL_FOUR));
    });

  it('shows every chance, each a paragraph, and names nothing when every chance has a value', async () => {
    expect(await tailOf(ALL_FULL, DAILY)).toBe(
      '\n\n## ⚠️ Severe Weather Probabilities (Next 48 Hours)\n\n' +
      '⚡ **Thunderstorms:** 30% chance\n\n' +
      '💨 **Very High Wind Gusts (60+ mph):** 1% chance\n\n' +
      '💨 **High Wind Gusts (50+ mph):** 10% chance\n\n' +
      '💨 **Strong Wind Gusts (40+ mph):** 70% chance\n\n' +
      '💨 **Moderate Wind Gusts (30+ mph):** 95% chance\n\n' +
      '🌀 **Hurricane-Force Winds (74+ mph):** 1% chance\n\n' +
      '🌀 **Tropical Storm Winds (39-73 mph):** 80% chance\n' +
      '\n*Note: These are probabilistic forecasts and may change. Always monitor local weather alerts for official warnings.*\n'
    );
  });

  it('names nothing as unknown when every chance is 0', async () => {
    expect(await tailOf(every(0), DAILY)).toBe(NOTHING_TO_SHOW);
  });

  it('names 30 mph gusts at 20 % in the note when nothing else has a chance', async () => {
    expect(await tailOf({ ...every(0), gust30: 20 }, DAILY)).toBe(
      '\n*Note: No severe weather probability to show for the next 48 hours, except a 20% chance of wind gusts of 30+ mph. This is not an all-clear. See the wind in the forecast above, and call get_alerts for official warnings.*\n'
    );
  });

  it('shows the 30 mph line at 21 %', async () => {
    expect(await tailOf({ ...every(0), gust30: 21 }, DAILY))
      .toBe(section(['💨 **Moderate Wind Gusts (30+ mph):** 21% chance'], null));
  });

  it('names the missing gust tiers when another tier prints a line', async () => {
    expect(await tailOf({ ...every('empty'), thunder: 30, gust40: 70 }, DAILY)).toBe(section(
      [THUNDER_30, '💨 **Strong Wind Gusts (40+ mph):** 70% chance'],
      'wind gusts of 30+, 50+, 60+ mph; tropical storm winds; hurricane-force winds'
    ));
  });

  it('does not name a gust tier at 0', async () => {
    expect(await tailOf({ ...every('empty'), gust60: 0 }, DAILY)).toBe(noteOnly(
      'thunderstorms; wind gusts of 30+, 40+, 50+ mph; tropical storm winds; hurricane-force winds'
    ));
  });

  it('names one missing gust tier', async () => {
    expect(await tailOf({ ...ALL_FULL, gust60: 'empty' }, DAILY)).toBe(section(
      [
        THUNDER_30,
        '💨 **High Wind Gusts (50+ mph):** 10% chance',
        '💨 **Strong Wind Gusts (40+ mph):** 70% chance',
        '💨 **Moderate Wind Gusts (30+ mph):** 95% chance',
        '🌀 **Hurricane-Force Winds (74+ mph):** 1% chance',
        '🌀 **Tropical Storm Winds (39-73 mph):** 80% chance',
      ],
      'wind gusts of 60+ mph'
    ));

    // The 30+ and 50+ labels each follow their own series.
    expect(await tailOf({ ...ALL_FULL, gust30: 'empty' }, DAILY)).toBe(section(
      [
        THUNDER_30,
        '💨 **Very High Wind Gusts (60+ mph):** 1% chance',
        '💨 **High Wind Gusts (50+ mph):** 10% chance',
        '💨 **Strong Wind Gusts (40+ mph):** 70% chance',
        '🌀 **Hurricane-Force Winds (74+ mph):** 1% chance',
        '🌀 **Tropical Storm Winds (39-73 mph):** 80% chance',
      ],
      'wind gusts of 30+ mph'
    ));
  });

  it('names only the tropical chances when the gust tiers are full', async () => {
    expect(await tailOf({ ...ALL_FULL, tropical: 'empty', hurricane: 'empty' }, DAILY)).toBe(section(
      [
        THUNDER_30,
        '💨 **Very High Wind Gusts (60+ mph):** 1% chance',
        '💨 **High Wind Gusts (50+ mph):** 10% chance',
        '💨 **Strong Wind Gusts (40+ mph):** 70% chance',
        '💨 **Moderate Wind Gusts (30+ mph):** 95% chance',
      ],
      'tropical storm winds; hurricane-force winds'
    ));
  });

  it('names the hurricane chance beside a tropical storm line', async () => {
    expect(await tailOf({ ...every(0), tropical: 35, hurricane: 'empty' }, DAILY)).toBe(section(
      ['🌀 **Tropical Storm Winds (39-73 mph):** 35% chance'], 'hurricane-force winds'
    ));
  });

  it('names the tropical storm chance beside a hurricane line', async () => {
    expect(await tailOf({ ...every(0), tropical: 'empty', hurricane: 35 }, DAILY)).toBe(section(
      ['🌀 **Hurricane-Force Winds (74+ mph):** 35% chance'], 'tropical storm winds'
    ));
  });

  it('names only thunderstorms when the wind chances are full', async () => {
    expect(await tailOf({ ...ALL_FULL, thunder: 'empty' }, DAILY)).toBe(section(
      [
        '💨 **Very High Wind Gusts (60+ mph):** 1% chance',
        '💨 **High Wind Gusts (50+ mph):** 10% chance',
        '💨 **Strong Wind Gusts (40+ mph):** 70% chance',
        '💨 **Moderate Wind Gusts (30+ mph):** 95% chance',
        '🌀 **Hurricane-Force Winds (74+ mph):** 1% chance',
        '🌀 **Tropical Storm Winds (39-73 mph):** 80% chance',
      ],
      'thunderstorms'
    ));
  });

  it('names all four chances below a lightning line', async () => {
    expect(await tailOf({ ...every('empty'), lightning: 2 }, DAILY))
      .toBe(section(['⚡ **Lightning Activity:** Isolated thunderstorms (NWS level 2 of 6)'], ALL_FOUR));
  });

  it('does not name a missing lightning level', async () => {
    expect(await tailOf({ ...every(0), lightning: 'empty' }, DAILY)).toBe(NOTHING_TO_SHOW);
    expect(await tailOf({ ...ALL_FULL, lightning: 'absent' }, DAILY)).toBe(section(
      [
        THUNDER_30,
        '💨 **Very High Wind Gusts (60+ mph):** 1% chance',
        '💨 **High Wind Gusts (50+ mph):** 10% chance',
        '💨 **Strong Wind Gusts (40+ mph):** 70% chance',
        '💨 **Moderate Wind Gusts (30+ mph):** 95% chance',
        '🌀 **Hurricane-Force Winds (74+ mph):** 1% chance',
        '🌀 **Tropical Storm Winds (39-73 mph):** 80% chance',
      ],
      null
    ));
  });

  it('keeps the could-not-be-retrieved note for a malformed series', async () => {
    expect(await tailOf({ ...every('empty'), gust50: 'malformed' }, DAILY)).toBe(NOT_RETRIEVED);
  });

  it('keeps the could-not-be-retrieved note for a failed grid read', async () => {
    expect(await tailOf('rejects', DAILY)).toBe(NOT_RETRIEVED);
  });

  it('gives the same texts on the hourly forecast', async () => {
    expect(await tailOf(THUNDER_ONLY, HOURLY))
      .toBe(section([THUNDER_8], 'wind gusts; tropical storm winds; hurricane-force winds'));
    expect(await tailOf(every('empty'), HOURLY)).toBe(noteOnly(ALL_FOUR));
  });

  it.each(['daily', 'hourly'] as const)('adds nothing to a %s forecast without the option', async (granularity) => {
    expect(await tailOf(every('empty'), { include_severe_weather: false, granularity })).toBe('');
  });
});
