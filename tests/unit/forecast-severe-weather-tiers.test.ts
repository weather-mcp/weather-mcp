/**
 * include_severe_weather prints every wind chance above 0, strongest first, each a paragraph:
 * a small chance of a rare wind must not hide a likely weaker one. A 30+ mph chance of 20 % or
 * less that would stand alone is named in the note. Driven through handleGetForecast on the
 * NOAA path. Every row sets every series and compares the whole text after the data source line.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { ForecastPeriod } from '../../src/types/noaa.js';
import { textOf } from '../helpers/toolResult.js';

// The texts name get_alerts only when that tool is on (G360).
vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all';
});

const US_COORDS = { latitude: 38.8951, longitude: -77.0364 };
const NOW = Date.UTC(2026, 9, 1, 12, 0);
const HOUR = 60 * 60 * 1000;
const SOURCE_LINE = '*Data source: NOAA National Weather Service (US)*\n';

/** The values of one series, in successive three-hour intervals from one hour from now. */
type Series = readonly number[];

const KEYS = {
  thunder: 'probabilityOfThunder',
  gust60: 'potentialOf60mphWindGusts',
  gust50: 'potentialOf50mphWindGusts',
  gust40: 'potentialOf40mphWindGusts',
  gust30: 'potentialOf30mphWindGusts',
  hurricane: 'probabilityOfHurricaneWinds',
  tropical: 'probabilityOfTropicalStormWinds',
  lightning: 'lightningActivityLevel',
} as const;

type Name = keyof typeof KEYS;
type Grid = Record<Name, Series>;

/** Every series the same, then the ones a row sets. */
function every(base: Series, set: Partial<Grid> = {}): Grid {
  return {
    thunder: base, gust60: base, gust50: base, gust40: base, gust30: base,
    hurricane: base, tropical: base, lightning: base, ...set,
  };
}
const zeros = (set: Partial<Grid> = {}): Grid => every([0], { lightning: [1], ...set });

function gridOf(grid: Grid) {
  const properties: Record<string, unknown> = {
    updateTime: '2026-10-01T12:00:00+00:00',
    validTimes: '2026-10-01T12:00:00+00:00/P7D',
  };
  for (const name of Object.keys(KEYS) as Name[]) {
    properties[KEYS[name]] = {
      values: grid[name].map((value, i) => ({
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

type WindUnit = 'mph' | 'kmh' | 'ms' | 'kn';

/** The text after the data source line. */
async function tailOf(grid: Grid, unit: WindUnit = 'mph', granularity: 'daily' | 'hourly' = 'daily'): Promise<string> {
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
  const text = textOf(await handleGetForecast(
    { ...US_COORDS, days: 1, include_severe_weather: true, granularity, wind_speed_unit: unit },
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

const HEADING = '\n\n## ⚠️ Severe Weather Probabilities (Next 48 Hours)\n\n';
const LAST_NOTE =
  '\n*Note: These are probabilistic forecasts and may change. Always monitor local weather alerts for official warnings.*\n';
const POINTER = 'See the wind in the forecast above, and call get_alerts for official warnings.';

/** A section with these lines and nothing unknown. */
const section = (...lines: string[]): string => HEADING + lines.join('\n\n') + '\n' + LAST_NOTE;
/** The note alone. `except` starts with a comma, or is empty. */
const noteOnly = (except: string, unknown = ''): string =>
  `\n*Note: No severe weather probability to show for the next 48 hours${except}. This is not an all-clear. ${unknown}${POINTER}*\n`;

const G60 = '💨 **Very High Wind Gusts (60+ mph):**';
const G50 = '💨 **High Wind Gusts (50+ mph):**';
const G40 = '💨 **Strong Wind Gusts (40+ mph):**';
const G30 = '💨 **Moderate Wind Gusts (30+ mph):**';
const HURRICANE = '🌀 **Hurricane-Force Winds (74+ mph):**';
const TROPICAL = '🌀 **Tropical Storm Winds (39-73 mph):**';

/** The wind series in printed order, with the text of an mph answer. */
const WIND = [
  ['gust60', G60], ['gust50', G50], ['gust40', G40], ['gust30', G30], ['hurricane', HURRICANE], ['tropical', TROPICAL],
] as const;

describe('get_forecast include_severe_weather: every wind chance above 0', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each(['daily', 'hourly'] as const)('prints every tier, strongest first, each a paragraph (%s)', async (granularity) => {
    expect(await tailOf({
      thunder: [30], gust60: [1], gust50: [10], gust40: [70], gust30: [95], hurricane: [1], tropical: [85], lightning: [],
    }, 'mph', granularity)).toBe(
      '\n\n## ⚠️ Severe Weather Probabilities (Next 48 Hours)\n\n' +
      '⚡ **Thunderstorms:** 30% chance\n\n' +
      '💨 **Very High Wind Gusts (60+ mph):** 1% chance\n\n' +
      '💨 **High Wind Gusts (50+ mph):** 10% chance\n\n' +
      '💨 **Strong Wind Gusts (40+ mph):** 70% chance\n\n' +
      '💨 **Moderate Wind Gusts (30+ mph):** 95% chance\n\n' +
      '🌀 **Hurricane-Force Winds (74+ mph):** 1% chance\n\n' +
      '🌀 **Tropical Storm Winds (39-73 mph):** 85% chance\n' +
      '\n*Note: These are probabilistic forecasts and may change. Always monitor local weather alerts for official warnings.*\n'
    );
  });

  it('prints a lower tier with a smaller chance than the higher one', async () => {
    expect(await tailOf(zeros({ gust60: [40], gust40: [5] })))
      .toBe(section(`${G60} 40% chance`, `${G40} 5% chance`));
  });

  it('prints every tier when the chances are equal', async () => {
    expect(await tailOf(zeros({
      gust60: [30], gust50: [30], gust40: [30], gust30: [30], hurricane: [30], tropical: [30],
    }))).toBe(section(...WIND.map(([, label]) => `${label} 30% chance`)));
    // A chance below 1 % is a chance too.
    expect(await tailOf(zeros({
      gust60: [0.5], gust50: [0.5], gust40: [0.5], gust30: [0.5], hurricane: [0.5], tropical: [0.5],
    }))).toBe(section(...WIND.map(([, label]) => `${label} 0.5% chance`)));
  });

  it('prints the hurricane chance and then the tropical storm chance', async () => {
    expect(await tailOf(zeros({ hurricane: [1], tropical: [85] })))
      .toBe(section(`${HURRICANE} 1% chance`, `${TROPICAL} 85% chance`));
  });

  it('prints no line for a 0 between two chances, and does not call it unknown', async () => {
    expect(await tailOf(zeros({ gust60: [10], gust50: [0], gust40: [30] })))
      .toBe(section(`${G60} 10% chance`, `${G40} 30% chance`));
  });

  it('names a 30+ mph chance of 20 % alone in the note, and prints a line at 21 %', async () => {
    expect(await tailOf(zeros({ gust30: [20] }))).toBe(noteOnly(', except a 20% chance of wind gusts of 30+ mph'));
    expect(await tailOf(zeros({ gust30: [21] }))).toBe(section(`${G30} 21% chance`));
    expect(await tailOf(zeros({ gust30: [0.5] }))).toBe(noteOnly(', except a 0.5% chance of wind gusts of 30+ mph'));
    expect(await tailOf(zeros({ gust30: [20.5] }))).toBe(section(`${G30} 20.5% chance`));
  });

  it.each<[string, Partial<Grid>, string[]]>([
    ['thunder', { thunder: [8] }, ['🌤️ **Thunderstorms:** 8% chance', `${G30} 20% chance`]],
    ['a lightning level', { lightning: [2] },
      [`${G30} 20% chance`, '⚡ **Lightning Activity:** Isolated thunderstorms (NWS level 2 of 6)']],
    ['dry lightning', { lightning: [6] },
      [`${G30} 20% chance`, '⚡ **Dry Lightning:** Scattered thunderstorms without the rain (NWS level 6 of 6)']],
    ['a hurricane chance', { hurricane: [1] }, [`${G30} 20% chance`, `${HURRICANE} 1% chance`]],
    ['a 40+ mph chance', { gust40: [1] }, [`${G40} 1% chance`, `${G30} 20% chance`]],
  ])('prints a low 30+ mph chance as a line beside %s', async (_label, set, lines) => {
    expect(await tailOf(zeros({ gust30: [20], ...set }))).toBe(section(...lines));
  });

  it('keeps the unknown chances in the note that names a low 30+ mph chance', async () => {
    expect(await tailOf(every([], { gust30: [20] }))).toBe(noteOnly(
      ', except a 20% chance of wind gusts of 30+ mph',
      'NWS gives no usable probability here for: thunderstorms; wind gusts of 40+, 50+, 60+ mph; tropical storm winds; hurricane-force winds. That means unknown, not zero. '
    ));
  });

  it('prints a low lower bound for 30+ mph as a line', async () => {
    expect(await tailOf(zeros({ gust30: [10, 130] }))).toBe(
      `${HEADING}${G30} at least 10% chance\n`
      + `\n*Where it says "at least", one or more NWS values could not be read, so the chance can be higher. ${POINTER}*\n`
      + LAST_NOTE);
  });

  it.each([[1, 'a'], [8, 'an'], [10, 'a'], [11, 'an'], [18, 'an'], [20, 'a']])(
    'writes the article that %d takes', async (percent, article) => {
      expect(await tailOf(zeros({ gust30: [percent] })))
        .toBe(noteOnly(`, except ${article} ${percent}% chance of wind gusts of 30+ mph`));
    });

  it.each<[WindUnit, string[]]>([
    ['mph', ['60+ mph', '50+ mph', '40+ mph', '30+ mph', '74+ mph', '39-73 mph']],
    ['kmh', ['60+ mph, 97+ km/h', '50+ mph, 80+ km/h', '40+ mph, 64+ km/h', '30+ mph, 48+ km/h',
      '74+ mph, 119+ km/h', '39-73 mph, 63 to 117 km/h']],
    ['ms', ['60+ mph, 26.8+ m/s', '50+ mph, 22.4+ m/s', '40+ mph, 17.9+ m/s', '30+ mph, 13.4+ m/s',
      '74+ mph, 33.1+ m/s', '39-73 mph, 17.4 to 32.6 m/s']],
    ['kn', ['60+ mph, 52+ kn', '50+ mph, 43+ kn', '40+ mph, 35+ kn', '30+ mph, 26+ kn',
      '74+ mph, 64+ kn', '39-73 mph, 34 to 63 kn']],
  ])('gives each limit in mph, then in the unit of the caller: %s', async (unit, limits) => {
    const [g60, g50, g40, g30, hurricane, tropical] = limits;
    expect(await tailOf(zeros({
      gust60: [1], gust50: [2], gust40: [3], gust30: [4], hurricane: [5], tropical: [6],
    }), unit)).toBe(section(
      `💨 **Very High Wind Gusts (${g60}):** 1% chance`,
      `💨 **High Wind Gusts (${g50}):** 2% chance`,
      `💨 **Strong Wind Gusts (${g40}):** 3% chance`,
      `💨 **Moderate Wind Gusts (${g30}):** 4% chance`,
      `🌀 **Hurricane-Force Winds (${hurricane}):** 5% chance`,
      `🌀 **Tropical Storm Winds (${tropical}):** 6% chance`));
  });

  it('gives both units in the note, and the unknown chances in mph', async () => {
    expect(await tailOf(zeros({ gust30: [20], gust40: [] }), 'kmh')).toBe(noteOnly(
      ', except a 20% chance of wind gusts of 30+ mph, 48+ km/h',
      'NWS gives no usable probability here for: wind gusts of 40+ mph. That means unknown, not zero. '
    ));
  });

  it('keeps every line of the rule before it, and hides no chance above 0', async () => {
    // Mulberry32 with a fixed seed: the same grids on every run.
    let state = 20261225;
    const random = (): number => {
      state = (state + 0x6d2b79f5) | 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    interface Chance { series: Series; percent: number; atLeast: boolean }
    const chance = (): Chance => {
      const kind = random();
      const whole = 1 + Math.floor(random() * (random() < 0.5 ? 25 : 99));
      const percent = random() < 0.2 ? whole - 0.5 : whole;
      if (kind < 0.15) return { series: [], percent: 0, atLeast: false };
      if (kind < 0.35) return { series: [0], percent: 0, atLeast: false };
      if (kind < 0.45) return { series: [130], percent: 0, atLeast: false };
      if (kind < 0.6) return { series: [percent, 130], percent, atLeast: true };
      return { series: [0, percent], percent, atLeast: false };
    };
    const words = ({ percent, atLeast }: Chance): string => `${atLeast ? 'at least ' : ''}${percent}% chance`;

    let withHidden = 0;
    let notes = 0;
    for (let i = 0; i < 500; i++) {
      // Some grids have few chances, so that the note of the low 30+ mph chance is met too.
      const sparse = i % 5 === 0;
      const quiet: Chance = { series: [0], percent: 0, atLeast: false };
      const c = {
        gust60: sparse ? quiet : chance(), gust50: sparse ? quiet : chance(), gust40: sparse ? quiet : chance(),
        gust30: chance(), hurricane: sparse ? quiet : chance(), tropical: sparse ? quiet : chance(),
      };
      const grid = zeros(Object.fromEntries(WIND.map(([name]) => [name, c[name].series])));
      const tail = await tailOf(grid);

      // The rule before this one: the highest sure gust tier, 30+ only above 20 %; the higher
      // sure tropical chance; and every lower bound.
      const sure = (name: keyof typeof c): number => c[name].atLeast ? 0 : c[name].percent;
      const gust = sure('gust60') > 0 ? 'gust60' : sure('gust50') > 0 ? 'gust50' : sure('gust40') > 0 ? 'gust40'
        : sure('gust30') > 20 ? 'gust30' : null;
      const tropical = sure('hurricane') > 0 ? 'hurricane' : sure('tropical') > 0 ? 'tropical' : null;
      let hidden = false;
      for (const [name, label] of WIND) {
        const line = `${label} ${words(c[name])}\n`;
        if (name === gust || name === tropical || c[name].atLeast) {
          expect(tail).toContain(line);
        } else if (c[name].percent > 0) {
          hidden = true;
          if (!tail.includes(line)) {
            notes++;
            expect(name).toBe('gust30');
            expect(tail).toContain(` ${words(c[name])} of wind gusts of 30+ mph. This is not an all-clear. `);
          }
        }
      }
      withHidden += hidden ? 1 : 0;
    }
    // The grids do hold what the old rule hid, and the note is met.
    expect(withHidden).toBeGreaterThan(200);
    expect(notes).toBeGreaterThan(5);
  });
});
