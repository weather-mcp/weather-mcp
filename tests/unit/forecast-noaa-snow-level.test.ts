/**
 * The snow level line in the wet periods of the NOAA daily forecast, and its note.
 *
 * Driven through `handleGetForecast` with its thirteenth argument (`periodPrecipitation`). The clock is set
 * (`Date` only), because the line reads only what is still ahead. Each period is read from its own block
 * (G96), and no helper has a default for the snow level (G95).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { ForecastPeriod, GridpointResponse } from '../../src/types/noaa.js';
import { logger } from '../../src/utils/logger.js';

const TAHOE = { latitude: 38.94, longitude: -119.98 };
const ZONE = 'America/Los_Angeles';
const TAHOE_M = 1898;
const STEVENS_M = 1487;
const HOUR = 3_600_000;
/** 06:00 at the place, the start of the first period. */
const START = Date.UTC(2026, 11, 27, 14);
const NAMES = ['Sunday', 'Sunday Night', 'Monday', 'Monday Night'];
const LINE = '**Snow Level:**';
const AMOUNT = '**Precipitation:**';
const SOURCE = '*Data source: NOAA National Weather Service (US)*';
const NOTE =
  '*Snow level is the lowest height at which NWS expects the precipitation to be snow; rain and snow can mix near it. A range is how the level changes while it is wet, not a band where it snows. The forecast text of each period says what to expect at this point. A period with no snow level line can still have snow.*';

const zulu = (ms: number): string => `${new Date(ms).toISOString().slice(0, 19)}+00:00`;
const local = (ms: number): string => `${new Date(ms - 8 * HOUR).toISOString().slice(0, 19)}-08:00`;

/** Period k spans START + 12k h to +12 h. */
function periodAt(index: number, extra: Partial<ForecastPeriod> = {}): ForecastPeriod {
  return {
    number: index + 1,
    name: NAMES[index],
    startTime: local(START + index * 12 * HOUR),
    endTime: local(START + (index + 1) * 12 * HOUR),
    isDaytime: index % 2 === 0,
    temperature: 30,
    temperatureUnit: 'F',
    temperatureTrend: null,
    probabilityOfPrecipitation: { unitCode: 'wmoUnit:percent', value: 60 },
    windSpeed: '5 mph',
    windDirection: 'W',
    icon: '',
    shortForecast: 'Chance Snow Showers',
    detailedForecast: `${NAMES[index]} detail.`,
    ...extra,
  } as ForecastPeriod;
}
const periods = (count: number): ForecastPeriod[] => Array.from({ length: count }, (_, i) => periodAt(i));

/** `[hours after START, length in hours, value]` per entry. */
type Entry = readonly [number, number, number | null];
const series = (uom: string | undefined, entries: readonly Entry[]) => ({
  uom,
  values: entries.map(([hour, hours, value]) => ({ validTime: `${zulu(START + hour * HOUR)}/PT${hours}H`, value })),
});
const mm = (...entries: Entry[]) => series('wmoUnit:mm', entries);
const metres = (...entries: Entry[]) => series('wmoUnit:m', entries);

const gridpoint = (properties: Record<string, unknown>): GridpointResponse =>
  ({ properties: { gridId: 'REV', gridX: 33, gridY: 87, ...properties } }) as unknown as GridpointResponse;

function fakeNoaa(
  periodList: ForecastPeriod[],
  grid: () => Promise<GridpointResponse>,
  elevation: number | null,
  elevationUnit: string | undefined = 'wmoUnit:m'
) {
  const response = {
    properties: {
      units: 'us',
      forecastGenerator: 'test',
      generatedAt: zulu(START),
      updateTime: zulu(START),
      validTimes: `${zulu(START)}/P7D`,
      elevation: { unitCode: elevationUnit === 'none' ? undefined : elevationUnit, value: elevation },
      periods: periodList,
    },
  };
  return {
    getPointData: vi.fn().mockResolvedValue({ properties: { gridId: 'REV', gridX: 33, gridY: 87, timeZone: ZONE } }),
    getForecast: vi.fn().mockResolvedValue(response),
    getHourlyForecast: vi.fn().mockResolvedValue(response),
    getGridpointData: vi.fn(grid),
    getGridpointDataByCoordinates: vi.fn(grid),
    getAlerts: vi.fn().mockRejectedValue(new Error('no alerts in this fixture')),
  };
}
const fakeOpenMeteo = () => ({ getForecast: vi.fn().mockRejectedValue(new Error('Open-Meteo must not be called')) });

interface Scene {
  grid: Record<string, unknown> | (() => Promise<GridpointResponse>);
  list?: ForecastPeriod[];
  elevation?: number | null;
  /** The unit of the point's height; `none` leaves it out. */
  elevationUnit?: string;
  args?: Record<string, unknown>;
  om?: ReturnType<typeof fakeOpenMeteo>;
}

async function render({ grid, list = periods(2), elevation = TAHOE_M, elevationUnit, args = {}, om = fakeOpenMeteo() }: Scene): Promise<string> {
  const read = typeof grid === 'function' ? grid : () => Promise.resolve(gridpoint(grid));
  const result = await handleGetForecast(
    { ...TAHOE, source: 'noaa', days: 2, ...args },
    fakeNoaa(list, read, elevation, elevationUnit) as unknown as NOAAService,
    om as unknown as OpenMeteoService,
    {} as LocationStore,
    {} as GeocodingService,
    { isAvailable: () => false } as unknown as NCEIService,
    undefined, undefined, undefined, undefined, undefined, undefined,
    true
  );
  return result.content.map(c => c.text).join('\n');
}

/** The text of one period's block: from its heading to the next heading or the footer. */
function block(text: string, heading: string): string {
  const start = text.indexOf(`## ${heading}\n`);
  expect(start).toBeGreaterThanOrEqual(0);
  const rest = text.slice(start + heading.length + 4);
  const next = rest.search(/\n## |\n---\n/);
  return next === -1 ? rest : rest.slice(0, next);
}
const count = (text: string, part: string): number => text.split(part).length - 1;
const levelsOf = (text: string): string[] => text.split('\n').filter(line => line.startsWith(LINE));

/** 5 mm in the first period, none in the second. */
const WET_FIRST = mm([0, 12, 5], [12, 12, 0]);
const TAHOE_LEVELS = metres([0, 6, 1859], [6, 6, 1463], [12, 12, 2400]);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: START - HOUR });
  vi.spyOn(logger, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('snow level in the NOAA daily forecast', () => {
  it.each<[string, Record<string, unknown>, number, ReturnType<typeof metres>, string]>([
    ['imperial range', {}, TAHOE_M, TAHOE_LEVELS,
      '**Snow Level:** 4,800 to 6,100 ft above sea level (this point: 6,227 ft)'],
    ['one height', {}, STEVENS_M, metres([0, 12, 701], [12, 12, 2400]),
      '**Snow Level:** 2,300 ft above sea level (this point: 4,879 ft)'],
    ['metric range', { units: 'metric' }, TAHOE_M, TAHOE_LEVELS,
      '**Snow Level:** 1,450 to 1,850 m above sea level (this point: 1,898 m)'],
    ['metric with °F', { units: 'metric', temperature_unit: 'F' }, TAHOE_M, TAHOE_LEVELS,
      '**Snow Level:** 1,450 to 1,850 m above sea level (this point: 1,898 m)'],
  ])('1. %s: the line stands between the amount and the wind, the note once under the source', async (_name, args, elevation, snowLevel, line) => {
    const text = await render({ grid: { quantitativePrecipitation: WET_FIRST, snowLevel }, elevation, args });
    const lines = block(text, 'Sunday').split('\n');
    const index = lines.indexOf(line);
    expect(index).toBeGreaterThan(0);
    expect(lines[index - 1]).toMatch(/^\*\*Precipitation:\*\* /);
    expect(lines[index + 1]).toMatch(/^\*\*Wind:\*\* /);
    expect(levelsOf(text)).toEqual([line]);
    expect(count(text, NOTE)).toBe(1);
    expect(text).toContain(`${SOURCE}\n${NOTE}\n`);
  });

  it.each(['wmoUnit:ft', 'none'])('1a. a point height in the unit %s: the answer without the series', async elevationUnit => {
    const withLevels = { quantitativePrecipitation: WET_FIRST, snowLevel: TAHOE_LEVELS };
    expect(levelsOf(await render({ grid: withLevels }))).toHaveLength(1);
    const text = await render({ grid: withLevels, elevationUnit });
    expect(text).toBe(await render({ grid: { quantitativePrecipitation: WET_FIRST }, elevationUnit }));
    expect(text).toContain('**Elevation:** 6227ft');
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('1b. the note stands before the severe and winter parts', async () => {
    const text = await render({
      grid: {
        quantitativePrecipitation: WET_FIRST,
        snowLevel: TAHOE_LEVELS,
        snowfallAmount: mm([0, 12, 60]),
        probabilityOfThunder: series('wmoUnit:percent', [[0, 24, 40]]),
      },
      args: { include_severe_weather: true },
    });
    expect(text).toContain(`${SOURCE}\n${NOTE}\n\n`);
    expect(count(text, NOTE)).toBe(1);
    expect(text.indexOf('Severe Weather Probabilities')).toBeGreaterThan(text.indexOf(NOTE));
    expect(text.indexOf('Winter Weather')).toBeGreaterThan(text.indexOf(NOTE));
  });

  it.each<[string, Record<string, unknown>, ReturnType<typeof mm>]>([
    ['a dry forecast', { snowLevel: TAHOE_LEVELS }, mm([0, 24, 0])],
    ['an empty series', { snowLevel: { values: [] } }, WET_FIRST],
    ['a level more than 1,000 m above the point', { snowLevel: metres([0, 12, 2899], [12, 12, 2400]) }, WET_FIRST],
    ['a gap in the wet part', { snowLevel: metres([0, 5, 1463], [6, 6, 1463], [12, 12, 2400]) }, WET_FIRST],
    ['a series of zeros', { snowLevel: metres([0, 12, 0], [12, 12, 0]) }, WET_FIRST],
  ])('2. %s: the answer is the one without the series', async (_name, extra, quantitativePrecipitation) => {
    const without = await render({ grid: { quantitativePrecipitation } });
    expect(without).toContain(SOURCE);
    expect(await render({ grid: { quantitativePrecipitation, ...extra } })).toBe(without);
    expect(without).not.toContain(NOTE);
  });

  it('3. two wet periods have their own level; snow in words with an amount of 0 has none', async () => {
    const text = await render({
      list: periods(3),
      grid: {
        quantitativePrecipitation: mm([0, 12, 5], [12, 12, 0.01], [24, 12, 3]),
        snowLevel: metres([0, 12, 1463], [12, 12, 1000], [24, 12, 1859]),
      },
    });
    expect(block(text, 'Sunday')).toContain(`${LINE} 4,800 ft above`);
    expect(block(text, 'Sunday Night')).toContain('Chance Snow Showers');
    expect(block(text, 'Sunday Night')).not.toContain(LINE);
    expect(block(text, 'Monday')).toContain(`${LINE} 6,100 ft above`);
    expect(count(text, NOTE)).toBe(1);
  });

  describe('4. only what is still ahead', () => {
    // Wet from hour 0 to 6, with another level in each half; the period goes on to hour 12.
    const grid = {
      quantitativePrecipitation: mm([0, 6, 5], [6, 18, 0]),
      snowLevel: metres([0, 3, 1463], [3, 3, 1859], [6, 18, 2400]),
    };
    it.each<[string, number, string | undefined]>([
      ['the period starts in one second', -1 / 3600, '4,800 to 6,100 ft'],
      ['half of the wet part is over', 3, '6,100 ft'],
      ['the wet part is over and the period is not', 7, undefined],
    ])('%s', async (_name, hour, expected) => {
      vi.setSystemTime(START + hour * HOUR);
      const text = await render({ grid });
      const sunday = block(text, 'Sunday');
      expect(sunday).toContain(`${AMOUNT} 0.20 in\n`);
      expect(levelsOf(sunday)).toEqual(
        expected ? [`${LINE} ${expected} above sea level (this point: 6,227 ft)`] : []
      );
      expect(count(text, NOTE)).toBe(expected ? 1 : 0);
    });

    it('5. the clock is read after the wait for the gridpoint', async () => {
      vi.setSystemTime(START + 5 * HOUR);
      const text = await render({
        grid: () => {
          vi.setSystemTime(START + 6 * HOUR + 1000);
          return Promise.resolve(gridpoint(grid));
        },
      });
      expect(block(text, 'Sunday')).toContain(`${AMOUNT} 0.20 in\n`);
      expect(text).not.toContain(LINE);
      expect(text).not.toContain(NOTE);
    });
  });

  it('6. a wrong unit warns once for three wet periods, and the rest stands', async () => {
    const quantitativePrecipitation = mm([0, 36, 15]);
    const list = periods(3);
    const without = await render({ list, grid: { quantitativePrecipitation } });
    expect(count(without, AMOUNT)).toBe(3);
    const warn = vi.mocked(logger.warn);
    warn.mockClear();
    const text = await render({ list, grid: { quantitativePrecipitation, snowLevel: series('wmoUnit:ft', [[0, 36, 4800]]) } });
    expect(text).toBe(without);
    expect(warn.mock.calls.filter(([, meta]) => (meta as { field?: string } | undefined)?.field === 'snowLevel')).toEqual([
      ['Unrecognised gridpoint unit; line omitted', { field: 'snowLevel', uom: 'wmoUnit:ft' }],
    ]);
  });

  it('6b. without the height of the point there is no level, and a point at sea level has one', async () => {
    // 701 m is inside the 1,000 m limit above sea level, so the limit cannot hide a missing height read as 0
    const withLevels = { quantitativePrecipitation: WET_FIRST, snowLevel: metres([0, 12, 701], [12, 12, 2400]) };
    expect(levelsOf(await render({ grid: withLevels, elevation: 0 }))).toHaveLength(1);
    const without = await render({ grid: { quantitativePrecipitation: WET_FIRST }, elevation: null });
    expect(without).not.toContain('**Elevation:**');
    expect(await render({ grid: withLevels, elevation: null })).toBe(without);
  });

  it('7. a series that throws costs only the line, never the NOAA answer', async () => {
    const reads = vi.fn(() => {
      throw new Error('broken series');
    });
    const grid = gridpoint({ quantitativePrecipitation: WET_FIRST });
    // Put on after the object is built: a spread would read it (codex-R5).
    Object.defineProperty(grid.properties, 'snowLevel', { get: reads, enumerable: true });
    const om = fakeOpenMeteo();
    const text = await render({ grid: () => Promise.resolve(grid), args: { source: 'auto' }, om });
    expect(reads).toHaveBeenCalled();
    expect(text).toContain(SOURCE);
    expect(block(text, 'Sunday')).toContain(`${AMOUNT} 0.20 in\n`);
    expect(text).not.toContain(LINE);
    expect(text).not.toContain(NOTE);
    expect(om.getForecast).not.toHaveBeenCalled();
  });

  it.each(['Snow. Snow level 3500 feet.', 'Rain. Snow levels near 4000 feet rising.'])(
    '8. NWS names the level itself (%s): its text wins where it is printed',
    async detailedForecast => {
      const scene = {
        list: [periodAt(0, { detailedForecast }), periodAt(1)],
        grid: { quantitativePrecipitation: WET_FIRST, snowLevel: TAHOE_LEVELS },
      };
      const standard = await render(scene);
      expect(standard).toContain(detailedForecast);
      expect(block(standard, 'Sunday')).toContain(AMOUNT);
      expect(standard).not.toContain(LINE);
      expect(standard).not.toContain(NOTE);
      const summary = await render({ ...scene, args: { detail: 'summary' } });
      expect(summary).not.toContain(detailedForecast);
      expect(block(summary, 'Sunday')).toContain(`${LINE} 4,800 to 6,100 ft above`);
      expect(count(summary, NOTE)).toBe(1);
    }
  );

  describe('9. the outputs that do not show it', () => {
    const wet = { quantitativePrecipitation: WET_FIRST, snowLevel: TAHOE_LEVELS };
    const dry = { quantitativePrecipitation: WET_FIRST };

    it('hourly is equal with and without the series', async () => {
      const args = { granularity: 'hourly' };
      const text = await render({ grid: wet, args });
      expect(text).toContain(SOURCE);
      expect(text).toBe(await render({ grid: dry, args }));
      expect(text).not.toContain(LINE);
    });

    it('the summary is equal with and without it, where get_forecast prints the line', async () => {
      expect(levelsOf(await render({ grid: wet }))).toHaveLength(1);
      const nine = async (grid: Record<string, unknown>): Promise<string> => {
        const result = await handleGetForecast(
          { ...TAHOE, source: 'noaa', days: 2 },
          fakeNoaa(periods(2), () => Promise.resolve(gridpoint(grid)), TAHOE_M) as unknown as NOAAService,
          fakeOpenMeteo() as unknown as OpenMeteoService,
          {} as LocationStore,
          {} as GeocodingService,
          { isAvailable: () => false } as unknown as NCEIService,
          undefined, undefined, undefined
        );
        return result.content.map(c => c.text).join('\n');
      };
      const summary = async (grid: Record<string, unknown>): Promise<string> => {
        const result = await handleGetWeatherSummary(
          { ...TAHOE, source: 'noaa', include: ['forecast'], days: 2 },
          fakeNoaa(periods(2), () => Promise.resolve(gridpoint(grid)), TAHOE_M) as unknown as NOAAService,
          fakeOpenMeteo() as unknown as OpenMeteoService,
          { isAvailable: () => false } as unknown as NCEIService,
          {} as LocationStore,
          {} as GeocodingService
        );
        return result.content.map(c => c.text).join('\n');
      };
      for (const call of [nine, summary]) {
        const text = await call(wet);
        expect(text).toContain('Chance Snow Showers');
        expect(text).toBe(await call(dry));
        expect(text).not.toContain(LINE);
        expect(text).not.toContain(NOTE);
      }
    });

    it('a snow level is no value: a forecast that prints nothing else is refused as before', async () => {
      const prose = periodAt(0, {
        temperatureUnit: undefined, windSpeed: undefined, shortForecast: undefined, probabilityOfPrecipitation: undefined,
      } as unknown as Partial<ForecastPeriod>);
      const scene = (rain: number): Scene => ({
        list: [prose],
        args: { detail: 'summary' },
        grid: { quantitativePrecipitation: mm([0, 12, rain]), snowLevel: metres([0, 6, 1859], [6, 6, 1463]) },
      });
      expect(levelsOf(await render(scene(5)))).toHaveLength(1);
      await expect(render(scene(0))).rejects.toThrow('NOAA returned no forecast periods for this location.');
    });
  });
});
