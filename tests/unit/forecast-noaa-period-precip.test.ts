/**
 * Per-period liquid precipitation line on the NOAA daily forecast render
 * (T3 of .devdocs/plan-nws-period-rain-amounts-impl.md).
 *
 * Driven through `handleGetForecast` with its thirteenth argument (`periodPrecipitation`).
 * Assertions read each period's own block (G96) and the gridpoint call count. Absence
 * is every fixture's default (G95): QPF is passed explicitly, never by a helper default.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { ForecastPeriod, GridpointDataSeries, GridpointResponse } from '../../src/types/noaa.js';
import { logger } from '../../src/utils/logger.js';

const PHOENIX = { latitude: 33.45, longitude: -112.07 };
const ZONE = 'America/Phoenix';
const NOAA_FOOTER = '*Data source: NOAA National Weather Service (US)*';
const SEVERE_NOTE = '*Note: Severe weather probability data could not be retrieved right now; try again later. This is not an all-clear. Call get_alerts for official warnings.*';
const LINE = '**Precipitation:**';

/** Period k (0-based) spans 06:00 -07:00 + 12k h to +12 h, i.e. 13:00Z + 12k h. */
const PERIOD_NAMES = ['Wednesday', 'Wednesday Night', 'Thursday', 'Thursday Night', 'Friday', 'Friday Night'];

function periodAt(index: number, chance: number | null): ForecastPeriod {
  const startUtc = Date.UTC(2026, 6, 15, 13) + index * 12 * 3_600_000;
  const local = (ms: number) => {
    const d = new Date(ms - 7 * 3_600_000);
    return `${d.toISOString().slice(0, 19)}-07:00`;
  };
  return {
    number: index + 1,
    name: PERIOD_NAMES[index],
    startTime: local(startUtc),
    endTime: local(startUtc + 12 * 3_600_000),
    isDaytime: index % 2 === 0,
    temperature: 80,
    temperatureUnit: 'F',
    temperatureTrend: null,
    probabilityOfPrecipitation: { unitCode: 'wmoUnit:percent', value: chance },
    relativeHumidity: { unitCode: 'wmoUnit:percent', value: 20 },
    windSpeed: '5 mph',
    windDirection: 'S',
    icon: '',
    shortForecast: 'Sunny',
    detailedForecast: `${PERIOD_NAMES[index]} detail.`,
  } as ForecastPeriod;
}

const periods = (count: number, chance: number | null = 30) =>
  Array.from({ length: count }, (_, i) => periodAt(i, chance));

/** QPF with one PT12H entry per value, the first starting at period 0's start. */
function qpf(values: readonly number[], uom = 'wmoUnit:mm'): GridpointDataSeries {
  return {
    uom,
    values: values.map((value, i) => ({
      validTime: `${new Date(Date.UTC(2026, 6, 15, 13) + i * 12 * 3_600_000).toISOString().slice(0, 19)}+00:00/PT12H`,
      value,
    })),
  };
}

function gridpoint(extra: Record<string, unknown> = {}): GridpointResponse {
  return {
    properties: { gridId: 'PSR', gridX: 159, gridY: 57, ...extra },
  } as unknown as GridpointResponse /* partial fixture: only the series under test */;
}

/** Snowfall that passes the winter section's filter: an entry an hour from now. */
function snowGridpoint(): GridpointResponse {
  return gridpoint({
    snowfallAmount: {
      uom: 'wmoUnit:mm',
      values: [{ validTime: `${new Date(Date.now() + 3_600_000).toISOString().slice(0, 19)}+00:00/PT6H`, value: 60 }],
    },
  });
}

type GridpointFn = () => Promise<GridpointResponse>;

function fakeNoaa(periodList: ForecastPeriod[], grid: GridpointFn) {
  const response = {
    properties: {
      units: 'us',
      forecastGenerator: 'test',
      generatedAt: '2026-07-15T00:00:00-07:00',
      updateTime: '2026-07-15T00:00:00-07:00',
      validTimes: '2026-07-15T00:00:00-07:00/P7D',
      elevation: { unitCode: 'wmoUnit:m', value: 330 },
      periods: periodList,
    },
  };
  return {
    getPointData: vi.fn().mockResolvedValue({ properties: { gridId: 'PSR', gridX: 159, gridY: 57, timeZone: ZONE } }),
    getForecast: vi.fn().mockResolvedValue(response),
    getHourlyForecast: vi.fn().mockResolvedValue(response),
    getGridpointData: vi.fn(grid),
    getGridpointDataByCoordinates: vi.fn(grid),
    getAlerts: vi.fn().mockRejectedValue(new Error('no alerts in this fixture')),
  };
}

const fakeOpenMeteo = () => ({ getForecast: vi.fn().mockRejectedValue(new Error('Open-Meteo must not be called')) });

async function render(
  noaa: unknown,
  args: Record<string, unknown>,
  flag: boolean | undefined = true,
  om = fakeOpenMeteo()
): Promise<string> {
  const result = await handleGetForecast(
    { ...PHOENIX, source: 'noaa', days: 1, ...args },
    noaa as NOAAService,
    om as unknown as OpenMeteoService,
    {} as LocationStore,
    {} as GeocodingService,
    { isAvailable: () => false } as unknown as NCEIService,
    undefined, undefined, undefined, undefined, undefined, undefined,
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

const lineCount = (text: string) => text.split('\n').filter((l) => l.startsWith(LINE)).length;

beforeEach(() => {
  vi.spyOn(logger, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('NOAA daily period precipitation amount', () => {
  it('1. a wet period renders its amount in both units, inside its own block, between chance and wind', async () => {
    const grid = gridpoint({ quantitativePrecipitation: qpf([7.62, 0]) });
    const imperial = await render(fakeNoaa(periods(2), () => Promise.resolve(grid)), {});
    const metric = await render(fakeNoaa(periods(2), () => Promise.resolve(grid)), { units: 'metric' });

    const wedImperial = block(imperial, 'Wednesday');
    expect(wedImperial).toContain(`${LINE} 0.30 in\n`);
    expect(wedImperial.indexOf(LINE)).toBeGreaterThan(wedImperial.indexOf('**Precipitation Chance:**'));
    expect(wedImperial.indexOf(LINE)).toBeLessThan(wedImperial.indexOf('**Wind:**'));
    expect(block(metric, 'Wednesday')).toContain(`${LINE} 7.6 mm\n`);
    expect(block(imperial, 'Wednesday Night')).not.toContain(LINE);
    expect(lineCount(imperial)).toBe(1);
    expect(lineCount(metric)).toBe(1);
  });

  it('2. the display-zero gate: 0.12 mm is silent in inches, 0.1 mm in metric, 0 mm silent in both', async () => {
    const trace = gridpoint({ quantitativePrecipitation: qpf([0.12, 0]) });
    const imperial = await render(fakeNoaa(periods(2), () => Promise.resolve(trace)), {});
    const metric = await render(fakeNoaa(periods(2), () => Promise.resolve(trace)), { units: 'metric' });
    expect(block(imperial, 'Wednesday')).not.toContain(LINE);
    expect(block(metric, 'Wednesday')).toContain(`${LINE} 0.1 mm\n`);
    expect(block(metric, 'Wednesday Night')).not.toContain(LINE);
    expect(block(imperial, 'Wednesday Night')).not.toContain(LINE);
  });

  it('3. the line does not depend on the probability flag', async () => {
    const grid = gridpoint({ quantitativePrecipitation: qpf([7.62, 0]) });
    const text = await render(fakeNoaa(periods(2), () => Promise.resolve(grid)), { include_precipitation_probability: false });
    const wed = block(text, 'Wednesday');
    expect(wed).not.toContain('**Precipitation Chance:**');
    expect(wed).toContain(`${LINE} 0.30 in\n`);
    expect(wed.indexOf(LINE)).toBeGreaterThan(wed.indexOf('**Temperature:**'));
    expect(wed.indexOf(LINE)).toBeLessThan(wed.indexOf('**Wind:**'));
  });

  it.each([['imperial', {}], ['metric', { units: 'metric' }]] as const)(
    '4. dry byte-identity (%s): no key, all-zero QPF and a wrong uom render identically',
    async (_label, extra) => {
      const bodies = [
        gridpoint(),
        gridpoint({ quantitativePrecipitation: qpf([0, 0]) }),
        gridpoint({ quantitativePrecipitation: qpf([7.62, 7.62], 'wmoUnit:in') }),
      ];
      const texts: string[] = [];
      for (const body of bodies) {
        texts.push(await render(fakeNoaa(periods(2), () => Promise.resolve(body)), extra));
      }
      expect(texts[0]).toContain('**Precipitation Chance:** 30%');
      expect(texts[0]).not.toContain(LINE);
      expect(texts[1]).toBe(texts[0]);
      expect(texts[2]).toBe(texts[0]);
    }
  );

  it('5. hourly output is identical with and without wet QPF, and has no amount line', async () => {
    const wet = gridpoint({ quantitativePrecipitation: qpf([7.62, 7.62]) });
    const dry = gridpoint();
    const withQpf = await render(fakeNoaa(periods(6), () => Promise.resolve(wet)), { granularity: 'hourly' });
    const without = await render(fakeNoaa(periods(6), () => Promise.resolve(dry)), { granularity: 'hourly' });
    expect(withQpf).toContain('**Precipitation Chance:** 30%');
    expect(withQpf).not.toContain(LINE);
    expect(withQpf).toBe(without);
  });

  it('6. the summary gate: nine positionals render no amount line; the same fixture does through get_forecast', async () => {
    const wet = gridpoint({ quantitativePrecipitation: qpf([7.62, 0]) });
    const grid = () => Promise.resolve(wet);
    const args = { ...PHOENIX, source: 'noaa', days: 1 };

    // The fixture would render the line through get_forecast's own argument shape.
    expect(lineCount(await render(fakeNoaa(periods(2), grid), {}))).toBe(1);

    const summaryShaped = await handleGetForecast(
      args,
      fakeNoaa(periods(2), grid) as unknown as NOAAService,
      fakeOpenMeteo() as unknown as OpenMeteoService,
      {} as LocationStore,
      {} as GeocodingService,
      { isAvailable: () => false } as unknown as NCEIService,
      undefined, undefined, undefined
    );
    const dry = await handleGetForecast(
      args,
      fakeNoaa(periods(2), () => Promise.resolve(gridpoint())) as unknown as NOAAService,
      fakeOpenMeteo() as unknown as OpenMeteoService,
      {} as LocationStore,
      {} as GeocodingService,
      { isAvailable: () => false } as unknown as NCEIService,
      undefined, undefined, undefined
    );
    const wetText = summaryShaped.content.map((c) => c.text).join('\n');
    const dryText = dry.content.map((c) => c.text).join('\n');
    expect(wetText).toContain('**Precipitation Chance:** 30%');
    expect(wetText).not.toContain(LINE);
    expect(wetText).toBe(dryText);
  });

  describe('6b. get_weather_summary', () => {
    const summary = async (noaa: ReturnType<typeof fakeNoaa>, extra: Record<string, unknown> = {}): Promise<string> => {
      const result = await handleGetWeatherSummary(
        { ...PHOENIX, source: 'noaa', include: ['forecast'], days: 1, ...extra },
        noaa as unknown as NOAAService,
        fakeOpenMeteo() as unknown as OpenMeteoService,
        { isAvailable: () => false } as unknown as NCEIService,
        {} as LocationStore,
        {} as GeocodingService
      );
      return result.content.map((c) => c.text).join('\n');
    };
    const wet = gridpoint({ quantitativePrecipitation: qpf([7.62, 0]) });

    it.each([
      { units: {}, values: [7.62, 0], wetPeriod: 'Wednesday', dryPeriod: 'Wednesday Night', amount: '0.30 in' },
      { units: {}, values: [0, 7.62], wetPeriod: 'Wednesday Night', dryPeriod: 'Wednesday', amount: '0.30 in' },
      { units: { precipitation_unit: 'mm' }, values: [7.62, 0], wetPeriod: 'Wednesday', dryPeriod: 'Wednesday Night', amount: '7.6 mm' },
      { units: { precipitation_unit: 'mm' }, values: [0, 7.62], wetPeriod: 'Wednesday Night', dryPeriod: 'Wednesday', amount: '7.6 mm' }
    ])('prints the amount of get_forecast under its own period, with one read ($amount, $wetPeriod)', async ({ units, values, wetPeriod, dryPeriod, amount }) => {
      const grid = () => Promise.resolve(gridpoint({ quantitativePrecipitation: qpf(values) }));
      const noaa = fakeNoaa(periods(2), grid);
      for (const text of [await summary(noaa, units), await render(fakeNoaa(periods(2), grid), units)]) {
        expect(block(text, wetPeriod)).toContain(`${LINE} ${amount}\n`);
        expect(block(text, dryPeriod)).not.toContain(LINE);
      }
      expect(noaa.getGridpointData).toHaveBeenCalledTimes(1);
      expect(noaa.getGridpointDataByCoordinates).not.toHaveBeenCalled();
    });

    it('a failed read leaves the summary without a line, an error or a word', async () => {
      const failed = fakeNoaa(periods(2), () => Promise.reject(new Error('down')));
      const text = await summary(failed);
      expect(text).toContain('**Precipitation Chance:** 30%');
      expect(text).not.toContain(LINE);
      expect(text).toBe(await summary(fakeNoaa(periods(2), () => Promise.resolve(gridpoint()))));
      expect(failed.getGridpointData).toHaveBeenCalledTimes(1);
    });

    it('never waits for the amounts of a forecast that prints nothing else, as get_forecast does', async () => {
      const bare = (): ForecastPeriod[] =>
        periods(2).map(({ number, name, startTime, endTime, isDaytime }) =>
          ({ number, name, startTime, endTime, isDaytime }) as ForecastPeriod);
      const own = fakeNoaa(bare(), () => Promise.resolve(wet));
      expect(lineCount(await render(own, {}))).toBe(1);
      const noaa = fakeNoaa(bare(), () => Promise.resolve(wet));
      expect(await summary(noaa)).toContain('## forecast (unavailable)');
      expect(noaa.getGridpointData).not.toHaveBeenCalled();
    });
  });

  it('7. severe on, first read rejects, second returns snowfall: winter renders, two reads, no amount line', async () => {
    const reads = vi
      .fn<GridpointFn>()
      .mockRejectedValueOnce(new Error('transient'))
      .mockResolvedValue(snowGridpoint());
    const noaa = fakeNoaa(periods(2), reads);
    const om = fakeOpenMeteo();
    const text = await render(noaa, { include_severe_weather: true }, true, om);
    expect(text).toContain(NOAA_FOOTER);
    expect(text.split(SEVERE_NOTE)).toHaveLength(2);
    expect(text).toContain('Winter Weather');
    expect(text).toContain('**Snowfall Forecast:**');
    expect(noaa.getGridpointData).toHaveBeenCalledTimes(2);
    expect(text).not.toContain(LINE);
    expect(om.getForecast).not.toHaveBeenCalled();
  });

  it('7b. a permanent gridpoint failure with severe on keeps the NOAA forecast, notes once, no false fallback', async () => {
    const noaa = fakeNoaa(periods(2), () => Promise.reject(new Error('down')));
    const om = fakeOpenMeteo();
    const text = await render(noaa, { include_severe_weather: true }, true, om);
    expect(text).toContain(NOAA_FOOTER);
    expect(text.split(SEVERE_NOTE)).toHaveLength(2);
    expect(text).not.toContain(LINE);
    expect(om.getForecast).not.toHaveBeenCalled();
  });

  it('7c. the same permanent failure without severe has no note', async () => {
    const noaa = fakeNoaa(periods(2), () => Promise.reject(new Error('down')));
    const om = fakeOpenMeteo();
    const text = await render(noaa, {}, true, om);
    expect(text).toContain(NOAA_FOOTER);
    expect(text).not.toContain(SEVERE_NOTE);
    expect(text).not.toContain(LINE);
    expect(om.getForecast).not.toHaveBeenCalled();
  });

  it('8. the handler read count: severe on with a resolving gridpoint reads once', async () => {
    const noaa = fakeNoaa(periods(2), () => Promise.resolve(gridpoint({ quantitativePrecipitation: qpf([7.62, 0]) })));
    const text = await render(noaa, { include_severe_weather: true });
    expect(noaa.getGridpointData).toHaveBeenCalledTimes(1);
    expect(text).toContain(`${LINE} 0.30 in`);
  });

  it('9. a partly covered horizon: lines on periods 1-3, none after the series ends in period 4', async () => {
    // Three wet 12 h entries, then one 6 h entry covering half of period 4.
    const series = qpf([7.62, 7.62, 7.62]);
    series.values.push({ validTime: '2026-07-17T01:00:00+00:00/PT6H', value: 7.62 });
    const grid = gridpoint({ quantitativePrecipitation: series });
    const text = await render(fakeNoaa(periods(6), () => Promise.resolve(grid)), { days: 3 });
    for (const name of PERIOD_NAMES.slice(0, 3)) {
      expect(block(text, name)).toContain(`${LINE} 0.30 in\n`);
    }
    for (const name of PERIOD_NAMES.slice(3)) {
      expect(block(text, name)).not.toContain(LINE);
    }
    expect(lineCount(text)).toBe(3);
  });
});

describe('NOAA severe section: a present series with non-array values (codex-B1)', () => {
  const SEVERE_HEADING = 'Severe Weather Probabilities';

  it('10. probabilityOfThunder { values: {} } renders the unavailable note once, no section', async () => {
    const grid = gridpoint({ probabilityOfThunder: { uom: 'wmoUnit:percent', values: {} } });
    const noaa = fakeNoaa(periods(2), () => Promise.resolve(grid));
    const text = await render(noaa, { include_severe_weather: true });
    expect(text).toContain(NOAA_FOOTER);
    expect(text.split(SEVERE_NOTE)).toHaveLength(2);
    expect(text).not.toContain(SEVERE_HEADING);
    expect(noaa.getGridpointData).toHaveBeenCalledTimes(1);
  });

  it('10b. probabilityOfThunder { values: [] } is no data: no note, no section', async () => {
    const grid = gridpoint({ probabilityOfThunder: { uom: 'wmoUnit:percent', values: [] } });
    const noaa = fakeNoaa(periods(2), () => Promise.resolve(grid));
    const text = await render(noaa, { include_severe_weather: true });
    expect(text).toContain(NOAA_FOOTER);
    expect(text).not.toContain(SEVERE_NOTE);
    expect(text).not.toContain(SEVERE_HEADING);
  });

  it('10c. the last series the formatter reads (lightningActivityLevel) with a string values also notes', async () => {
    const grid = gridpoint({ lightningActivityLevel: { values: 'x' } });
    const noaa = fakeNoaa(periods(2), () => Promise.resolve(grid));
    const text = await render(noaa, { include_severe_weather: true });
    expect(text.split(SEVERE_NOTE)).toHaveLength(2);
    expect(text).not.toContain(SEVERE_HEADING);
  });

  it('10d. a non-array values on a series the formatter does not read changes nothing', async () => {
    const grid = gridpoint({ potentialOf15mphWinds: { values: {} } });
    const noaa = fakeNoaa(periods(2), () => Promise.resolve(grid));
    const text = await render(noaa, { include_severe_weather: true });
    expect(text).not.toContain(SEVERE_NOTE);
    expect(text).not.toContain(SEVERE_HEADING);
  });
});
