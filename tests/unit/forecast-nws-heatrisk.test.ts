/**
 * The NWS HeatRisk line on the NOAA forecast path (T3 of
 * .devdocs/plan-nws-heatrisk-published-wbgt-impl.md).
 *
 * Fixtures are literals in the shapes measured 2026-12-04 from
 * `/gridpoints/{wfo}/{x},{y}`: `heatRisk` has no `uom`, integer values and long
 * run-length intervals whose boundaries fall at 06Z or on a short sliver. The
 * builders have no default for `heatRisk`: absent means absent (G95). Every line
 * is pinned whole from literals (G160), not rebuilt from the module under test.
 * Handler cases read each period's own block (G96).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { DateTime } from 'luxon';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { resolveNoaaForecastThermalStress } from '../../src/handlers/forecastThermalStress.js';
import { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { ForecastPeriod, GridpointDataSeries, GridpointResponse } from '../../src/types/noaa.js';
import { IMPERIAL_PREFERENCES } from '../../src/config/units.js';
import { CacheConfig } from '../../src/config/cache.js';
import { DataNotFoundError } from '../../src/errors/ApiError.js';
import { logger } from '../../src/utils/logger.js';
import { heatRiskLine } from '../../src/utils/nwsHeatRisk.js';

const KEY_WEST = { lat: 24.5551, lon: -81.78, zone: 'America/New_York' };
const SAN_DIEGO = { lat: 32.7157, lon: -117.1611, zone: 'America/Los_Angeles' };
const PHOENIX = { lat: 33.45, lon: -112.07, zone: 'America/Phoenix' };
const GRID = { gridId: 'KEY', gridX: 62, gridY: 48 };

const MODERATE =
  '🌡️ **NWS HeatRisk (Moderate, level 2 of 4):** Affects those who are sensitive to heat, especially those without cooling/hydration, and some health systems and industries.\n';
const MINOR =
  '🌡️ **NWS HeatRisk (Minor, level 1 of 4):** Primarily affects those who are extremely sensitive to heat and without cooling/hydration.\n';
const HEAT = '🥵 **Heat stress (';
const COLD = '🥶 **Frostbite risk (';
const RISK = '🌡️ **NWS HeatRisk (';
const NOAA_FOOTER = '*Data source: NOAA National Weather Service (US)*';

/** A heatRisk series as NWS returns it: no `uom`, integer values, run-length intervals. */
function heatRisk(...runs: [string, unknown][]): GridpointDataSeries {
  return { values: runs.map(([validTime, value]) => ({ validTime, value })) } as GridpointDataSeries;
}

/**
 * Key West (KEY), measured 2026-12-04 (design plan § Problem): `…T06:00:00+00:00/P5DT18H` → 2,
 * then `/P2D` → 1. Shifted to start on the first displayed date; the shape is unchanged.
 */
const KEY_WEST_HEATRISK = heatRisk(
  ['2026-12-05T06:00:00+00:00/P5DT18H', 2],
  ['2026-12-11T00:00:00+00:00/P2D', 1]
);

function period(
  name: string,
  startIso: string,
  endIso: string,
  temperature: number,
  isDaytime = true,
  unit: 'F' | 'C' = 'F'
): ForecastPeriod {
  return {
    number: 1,
    name,
    startTime: startIso,
    endTime: endIso,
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

/** One 06:00-18:00 local daytime period per date. */
function dayPeriods(dates: readonly string[], zone: string, highF: number): ForecastPeriod[] {
  return dates.map((date) => {
    const start = DateTime.fromISO(date, { zone }).set({ hour: 6 });
    return period(date, start.toISO() as string, start.plus({ hours: 12 }).toISO() as string, highF);
  });
}

const DEC_5_TO_11 = ['2026-12-05', '2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11'];

function gridpoint(spec: Partial<Record<'heatRisk' | 'temperature' | 'relativeHumidity' | 'windSpeed' | 'skyCover' | 'windChill', GridpointDataSeries>>): GridpointResponse {
  return {
    properties: { gridId: GRID.gridId, gridX: GRID.gridX, gridY: GRID.gridY, ...spec },
  } as unknown as GridpointResponse /* partial fixture: only the series under test */;
}

function fakeGrid(impl: () => Promise<GridpointResponse>) {
  return { getGridpointData: vi.fn(impl) };
}

const run = (
  noaa: ReturnType<typeof fakeGrid>,
  periods: readonly ForecastPeriod[],
  where: { lat: number; lon: number; zone: string } = KEY_WEST
) => resolveNoaaForecastThermalStress(noaa, GRID, where.lat, where.lon, where.zone, periods, IMPERIAL_PREFERENCES);

beforeEach(() => {
  vi.spyOn(logger, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('NWS HeatRisk: the level at local noon', () => {
  it('Key West shape: each date gets the level holding at its local noon, with NWS wording', async () => {
    const noaa = fakeGrid(() => Promise.resolve(gridpoint({ heatRisk: KEY_WEST_HEATRISK })));
    const lines = await run(noaa, dayPeriods(DEC_5_TO_11, KEY_WEST.zone, 72));
    expect([...lines.keys()]).toEqual(DEC_5_TO_11);
    for (const date of DEC_5_TO_11.slice(0, 6)) expect(lines.get(date)).toBe(MODERATE);
    expect(lines.get('2026-12-11')).toBe(MINOR);
  });

  it('a date whose 00:00-01:00 local sliver belongs to the previous interval gets the noon level', async () => {
    // Synthetic, in the Key West shape: level 2 ends at 06Z Dec 10 (01:00 EST), then level 1.
    // Dec 10's first local hour is level 2; its noon is level 1. Max-overlapping would say 2.
    const series = heatRisk(
      ['2026-12-05T05:00:00+00:00/P5DT1H', 2],
      ['2026-12-10T06:00:00+00:00/P3D', 1]
    );
    const noaa = fakeGrid(() => Promise.resolve(gridpoint({ heatRisk: series })));
    const lines = await run(noaa, dayPeriods(['2026-12-09', '2026-12-10'], KEY_WEST.zone, 72));
    expect(lines.get('2026-12-09')).toBe(MODERATE);
    expect(lines.get('2026-12-10')).toBe(MINOR);
  });

  it('San Diego shape: a PT4H level-1 sliver at local midnight does not give its date a line', async () => {
    // SGX measured 2026-12-04: `/PT4H` → 1, `/P5D` → 0, `/P3D` → 1. Dec 5's noon is in the level-0 run.
    const series = heatRisk(
      ['2026-12-05T08:00:00+00:00/PT4H', 1],
      ['2026-12-05T12:00:00+00:00/P5D', 0],
      ['2026-12-10T12:00:00+00:00/P3D', 1]
    );
    const noaa = fakeGrid(() => Promise.resolve(gridpoint({ heatRisk: series })));
    const lines = await run(noaa, dayPeriods(DEC_5_TO_11, SAN_DIEGO.zone, 72), SAN_DIEGO);
    expect([...lines.keys()]).toEqual(['2026-12-10', '2026-12-11']);
    expect(lines.get('2026-12-10')).toBe(MINOR);
  });

  it('samples at local noon, not 12Z: a level change between them picks the noon level', async () => {
    // Synthetic. Key West is UTC-5: 12Z is 07:00 local, noon is 17Z. Level 1 covers 12Z, level 3 covers 17Z.
    const series = heatRisk(
      ['2026-12-06T05:00:00+00:00/PT9H', 1],
      ['2026-12-06T14:00:00+00:00/PT10H', 3]
    );
    const noaa = fakeGrid(() => Promise.resolve(gridpoint({ heatRisk: series })));
    const lines = await run(noaa, dayPeriods(['2026-12-06'], KEY_WEST.zone, 72));
    expect(lines.get('2026-12-06')).toBe(`${heatRiskLine(3)}\n`);
  });

  it('a null or scalar entry in the series is skipped, not thrown on', async () => {
    const series = {
      values: [null, 7, { validTime: '2026-12-05T05:00:00+00:00/P3D', value: 2 }]
    } as unknown as GridpointDataSeries;
    const noaa = fakeGrid(() => Promise.resolve(gridpoint({ heatRisk: series })));
    const lines = await run(noaa, dayPeriods(['2026-12-05'], KEY_WEST.zone, 72));
    expect(lines.get('2026-12-05')).toBe(MODERATE);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it.each([
    ['level 0', heatRisk(['2026-12-05T05:00:00+00:00/P3D', 0])],
    ['an empty series', { values: [] } as GridpointDataSeries],
    ['no heatRisk field at all', undefined],
    ['1.5', heatRisk(['2026-12-05T05:00:00+00:00/P3D', 1.5])],
    ['5', heatRisk(['2026-12-05T05:00:00+00:00/P3D', 5])],
    ['-1', heatRisk(['2026-12-05T05:00:00+00:00/P3D', -1])],
    ['null', heatRisk(['2026-12-05T05:00:00+00:00/P3D', null])],
  ])('%s renders no line, no error and no warn', async (_label, series) => {
    const noaa = fakeGrid(() => Promise.resolve(gridpoint(series ? { heatRisk: series } : {})));
    const lines = await run(noaa, dayPeriods(['2026-12-05', '2026-12-06'], KEY_WEST.zone, 72));
    expect(lines.size).toBe(0);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('a date past the end of the series gets no line', async () => {
    const series = heatRisk(['2026-12-05T05:00:00+00:00/P1D', 2]);
    const noaa = fakeGrid(() => Promise.resolve(gridpoint({ heatRisk: series })));
    const lines = await run(noaa, dayPeriods(['2026-12-05', '2026-12-06'], KEY_WEST.zone, 72));
    expect([...lines.keys()]).toEqual(['2026-12-05']);
  });
});

describe('NWS HeatRisk: ungated by temperature', () => {
  it('a mild day (high 72 F) with level 2 renders the line', async () => {
    const noaa = fakeGrid(() => Promise.resolve(gridpoint({ heatRisk: KEY_WEST_HEATRISK })));
    const lines = await run(noaa, dayPeriods(['2026-12-05'], KEY_WEST.zone, 72));
    expect(lines.get('2026-12-05')).toBe(MODERATE);
    expect(noaa.getGridpointData).toHaveBeenCalledWith('KEY', 62, 48, 0);
  });

  it('a mild forecast whose gridpoint read rejects renders no line, no error and one warn', async () => {
    // The winter section reads the same gridpoint on its own and retries independently;
    // that read is not under test here. This resolver has maxRetries 0 and never rejects.
    const noaa = fakeGrid(() => Promise.reject(new DataNotFoundError('NOAA', 'gridpoint gone')));
    const lines = await run(noaa, dayPeriods(['2026-12-05'], KEY_WEST.zone, 72));
    expect(lines.size).toBe(0);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith('Forecast thermal-stress gridpoint unavailable; lines omitted', {
      service: 'NOAA',
      errorClass: 'DataNotFoundError',
    });
  });
});

describe('NWS HeatRisk: order on one date', () => {
  it('is cold, then HeatRisk, then heat', async () => {
    // Synthetic, not a measured gridpoint: a -40 C published wind-chill hour at 06:00 and a hot
    // 42 C afternoon on one Phoenix date, so all three lines exist for 2026-07-15.
    const start = DateTime.fromISO('2026-07-15', { zone: PHOENIX.zone }).startOf('day');
    const hourly = (values: number[], uom: string): GridpointDataSeries => ({
      uom,
      values: values.map((value, i) => ({
        validTime: `${start.plus({ hours: i }).toUTC().toISO({ suppressMilliseconds: true })}/PT1H`,
        value,
      })),
    });
    const noaa = fakeGrid(() =>
      Promise.resolve(
        gridpoint({
          heatRisk: heatRisk(['2026-07-15T07:00:00+00:00/P3D', 1]),
          temperature: hourly(Array.from({ length: 24 }, (_, h) => (h === 15 ? 42 : 30)), 'wmoUnit:degC'),
          relativeHumidity: hourly(Array<number>(24).fill(40), 'wmoUnit:percent'),
          windSpeed: hourly(Array<number>(24).fill(10), 'wmoUnit:km_h-1'),
          skyCover: hourly(Array<number>(24).fill(10), 'wmoUnit:percent'),
          windChill: hourly(Array.from({ length: 24 }, (_, h) => (h === 6 ? -40 : 30)), 'wmoUnit:degC'),
        })
      )
    );
    const periods = [
      period('Day', '2026-07-15T06:00:00-07:00', '2026-07-15T18:00:00-07:00', 108),
      period('Evening', '2026-07-15T18:00:00-07:00', '2026-07-15T23:59:00-07:00', 0, false),
    ];
    const lines = await run(noaa, periods, PHOENIX);
    const text = lines.get('2026-07-15') ?? '';
    expect(text).toContain(COLD);
    expect(text).toContain(RISK);
    expect(text).toContain(HEAT);
    expect(text.indexOf(COLD)).toBeLessThan(text.indexOf(RISK));
    expect(text.indexOf(RISK)).toBeLessThan(text.indexOf(HEAT));
    expect(text.split('\n').filter((l) => l.length > 0)).toHaveLength(3);
  });
});

// ---- Through handleGetForecast (eleventh argument true) ----

function forecastResponse(periods: ForecastPeriod[]) {
  return {
    properties: {
      units: 'us',
      forecastGenerator: 'test',
      generatedAt: '2026-12-05T00:00:00-05:00',
      updateTime: '2026-12-05T00:00:00-05:00',
      validTimes: '2026-12-05T00:00:00-05:00/P7D',
      elevation: { unitCode: 'wmoUnit:m', value: 2 },
      periods,
    },
  };
}

function fakeNoaa(periods: ForecastPeriod[], zone: string, gp: () => Promise<GridpointResponse>) {
  const response = forecastResponse(periods);
  return {
    getPointData: vi.fn().mockResolvedValue({ properties: { gridId: 'KEY', gridX: 62, gridY: 48, timeZone: zone } }),
    getForecast: vi.fn().mockResolvedValue(response),
    getHourlyForecast: vi.fn().mockResolvedValue(response),
    getGridpointData: vi.fn(gp),
    getGridpointDataByCoordinates: vi.fn(gp),
  };
}

async function render(noaa: unknown, args: Record<string, unknown>, where = KEY_WEST): Promise<string> {
  const om = { getForecast: vi.fn().mockRejectedValue(new Error('Open-Meteo must not be called')) };
  const result = await handleGetForecast(
    { latitude: where.lat, longitude: where.lon, source: 'noaa', days: 3, ...args },
    noaa as NOAAService,
    om as unknown as OpenMeteoService,
    {} as LocationStore,
    {} as GeocodingService,
    { isAvailable: () => false } as unknown as NCEIService,
    undefined,
    undefined,
    undefined,
    undefined,
    true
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

function dayAndNight(date: string, zone: string, name: string, high: number, unit: 'F' | 'C' = 'F'): ForecastPeriod[] {
  const start = DateTime.fromISO(date, { zone }).set({ hour: 6 });
  const night = unit === 'F' ? 66 : 19;
  return [
    period(name, start.toISO() as string, start.plus({ hours: 12 }).toISO() as string, high, true, unit),
    period(`${name} Night`, start.plus({ hours: 12 }).toISO() as string, start.plus({ hours: 24 }).toISO() as string, night, false, unit),
  ];
}

const TWO_DAY_RISK = heatRisk(['2026-12-05T05:00:00+00:00/P1D', 2], ['2026-12-06T05:00:00+00:00/P1D', 1]);

describe('NWS HeatRisk through handleGetForecast', () => {
  it('daily: the line sits after the date\'s first period, inside that period\'s block only', async () => {
    const periods = [...dayAndNight('2026-12-05', KEY_WEST.zone, 'Saturday', 72), ...dayAndNight('2026-12-06', KEY_WEST.zone, 'Sunday', 72)];
    const noaa = fakeNoaa(periods, KEY_WEST.zone, () => Promise.resolve(gridpoint({ heatRisk: TWO_DAY_RISK })));
    const text = await render(noaa, {});
    const sat = block(text, 'Saturday');
    expect(sat.indexOf(MODERATE.trimEnd())).toBeGreaterThan(sat.indexOf('Saturday detail.'));
    expect(block(text, 'Saturday Night')).not.toContain(RISK);
    const sun = block(text, 'Sunday');
    expect(sun).toContain(MINOR.trimEnd());
    expect(block(text, 'Sunday Night')).not.toContain(RISK);
    expect(text.split('\n').filter((l) => l.startsWith(RISK))).toHaveLength(2);
  });

  it('a "Tonight"-first response puts date D\'s line after "Tonight"', async () => {
    const periods = [
      period('Tonight', '2026-12-05T18:00:00-05:00', '2026-12-06T06:00:00-05:00', 66, false),
      period('Sunday', '2026-12-06T06:00:00-05:00', '2026-12-06T18:00:00-05:00', 72, true),
    ];
    const noaa = fakeNoaa(periods, KEY_WEST.zone, () => Promise.resolve(gridpoint({ heatRisk: TWO_DAY_RISK })));
    const text = await render(noaa, {});
    expect(block(text, 'Tonight')).toContain(MODERATE.trimEnd());
    expect(block(text, 'Tonight')).not.toContain(MINOR.trimEnd());
    expect(block(text, 'Sunday')).toContain(MINOR.trimEnd());
  });

  it('metric renders the same HeatRisk text', async () => {
    const periods = dayAndNight('2026-12-05', KEY_WEST.zone, 'Saturday', 22, 'C');
    const noaa = fakeNoaa(periods, KEY_WEST.zone, () => Promise.resolve(gridpoint({ heatRisk: TWO_DAY_RISK })));
    const text = await render(noaa, { units: 'metric' });
    expect(block(text, 'Saturday')).toContain(MODERATE.trimEnd());
  });

  it('hourly: one block, headed "Heat and cold stress by day:" when a line is NWS-sourced', async () => {
    const start = DateTime.fromISO('2026-12-05T00:00', { zone: KEY_WEST.zone });
    const periods = Array.from({ length: 24 }, (_, i) =>
      period('', start.plus({ hours: i }).toISO() as string, start.plus({ hours: i + 1 }).toISO() as string, 72)
    );
    const noaa = fakeNoaa(periods, KEY_WEST.zone, () => Promise.resolve(gridpoint({ heatRisk: TWO_DAY_RISK })));
    const text = await render(noaa, { granularity: 'hourly', days: 1, detail: 'summary' });
    const at = text.indexOf('**Heat and cold stress by day:**\n');
    expect(at).toBeGreaterThan(text.lastIndexOf('\n## '));
    expect(text).not.toContain('(estimates)');
    expect(text.indexOf(`---\n${NOAA_FOOTER}`)).toBeGreaterThan(at);
    const rows = text.slice(at).split('\n').filter((l) => l.startsWith('- **'));
    expect(rows).toEqual([`- **Saturday, December 5:** ${MODERATE.trimEnd()}`]);
  });

  it('hourly: with no NWS line the old "(estimates)" header stays', async () => {
    // Hot Phoenix hourly day, no heatRisk series: the computed heat line alone.
    const start = DateTime.fromISO('2026-07-15T00:00', { zone: PHOENIX.zone });
    const periods = Array.from({ length: 24 }, (_, i) =>
      period('', start.plus({ hours: i }).toISO() as string, start.plus({ hours: i + 1 }).toISO() as string, 100)
    );
    const series = (values: number[], uom: string): GridpointDataSeries => ({
      uom,
      values: values.map((value, i) => ({
        validTime: `${start.plus({ hours: i }).toUTC().toISO({ suppressMilliseconds: true })}/PT1H`,
        value,
      })),
    });
    const gp = gridpoint({
      temperature: series(Array.from({ length: 24 }, (_, h) => (h === 15 ? 42 : 30)), 'wmoUnit:degC'),
      relativeHumidity: series(Array<number>(24).fill(40), 'wmoUnit:percent'),
      windSpeed: series(Array<number>(24).fill(10), 'wmoUnit:km_h-1'),
      skyCover: series(Array<number>(24).fill(10), 'wmoUnit:percent'),
    });
    const noaa = fakeNoaa(periods, PHOENIX.zone, () => Promise.resolve(gp));
    const text = await render(noaa, { granularity: 'hourly', days: 1, detail: 'summary' }, PHOENIX);
    expect(text).toContain('**Heat and cold stress by day (estimates):**\n');
    expect(text).not.toContain('**Heat and cold stress by day:**');
    expect(text).toContain('estimated WBGT');
  });

  describe('request count on a real NOAAService', () => {
    let original: boolean;
    beforeEach(() => {
      original = CacheConfig.enabled;
    });
    afterEach(() => {
      (CacheConfig as { enabled: boolean }).enabled = original;
    });

    it('cache enabled, mild day, flag on: exactly one /gridpoints/ request', async () => {
      (CacheConfig as { enabled: boolean }).enabled = true;
      const service = new NOAAService();
      const periods = dayAndNight('2026-12-05', KEY_WEST.zone, 'Saturday', 72);
      vi.spyOn(service, 'getPointData').mockResolvedValue({
        properties: { gridId: 'KEY', gridX: 62, gridY: 48, timeZone: KEY_WEST.zone },
      } as never);
      vi.spyOn(service, 'getForecast').mockResolvedValue(forecastResponse(periods) as never);
      const requests: string[] = [];
      vi.spyOn(service as unknown as { makeRequest: (url: string) => Promise<unknown> }, 'makeRequest').mockImplementation(
        (url: string) => {
          requests.push(url);
          return Promise.resolve(gridpoint({ heatRisk: TWO_DAY_RISK }));
        }
      );
      const text = await render(service, { days: 1 });
      expect(text).toContain(MODERATE.trimEnd());
      expect(requests.filter((u) => u.startsWith('/gridpoints/'))).toHaveLength(1);
    });
  });
});
