/**
 * The NOAA heat line from NWS's published WBGT (T3 of
 * .devdocs/plan-nws-heatrisk-published-wbgt-impl.md).
 *
 * Series are literals in the shapes measured 2026-12-04 (design plan § Problem): Miami
 * `wetBulbGlobeTemperature` at 1-5 h intervals in `wmoUnit:degC`, San Juan's fill of
 * `P7DT20H` then `PT5H`. The builders have no default for `wetBulbGlobeTemperature` or
 * `heatRisk`: absent means absent (G95). Published-versus-computed comparisons render the
 * same fixture with and without the WBGT series through the resolver (byte-identity, G10)
 * and assert the estimate really rendered on both sides.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { DateTime } from 'luxon';
import { resolveNoaaForecastThermalStress } from '../../src/handlers/forecastThermalStress.js';
import type { ForecastPeriod, GridpointDataSeries, GridpointResponse } from '../../src/types/noaa.js';
import { IMPERIAL_PREFERENCES } from '../../src/config/units.js';
import { logger } from '../../src/utils/logger.js';
import { celsiusToFahrenheit, fahrenheitToCelsius } from '../../src/utils/units.js';
import { displayValue } from '../../src/utils/displayBanding.js';
import { getWbgtCategory } from '../../src/utils/thermalStress.js';

const GRID = { gridId: 'MFL', gridX: 110, gridY: 50 };
const MIAMI = { lat: 25.7617, lon: -80.1918, zone: 'America/New_York' };
const SAN_JUAN = { lat: 18.4655, lon: -66.1057, zone: 'America/Puerto_Rico' };

const FULL_SUN_FRAGMENT = 'assuming full sun';
const NIGHT_FRAGMENT = 'the sun is down at that hour';
const OVERCAST_FRAGMENT = 'the sky is forecast to be overcast';
const ESTIMATED = 'estimated WBGT';

function period(name: string, startIso: string, endIso: string, temperature: number): ForecastPeriod {
  return {
    number: 1,
    name,
    startTime: startIso,
    endTime: endIso,
    isDaytime: true,
    temperature,
    temperatureUnit: 'F',
    windSpeed: '5 mph',
    windDirection: 'S',
    icon: '',
    shortForecast: 'Sunny',
    detailedForecast: '',
  } as ForecastPeriod;
}

/** One hot daytime period per date, 06:00-18:00 local. */
function hotPeriods(dates: readonly string[], zone: string): ForecastPeriod[] {
  return dates.map((date) => {
    const start = DateTime.fromISO(date, { zone }).set({ hour: 6 });
    return period(date, start.toISO() as string, start.plus({ hours: 12 }).toISO() as string, 88);
  });
}

function series(uom: string | undefined, ...runs: [string, number | null][]): GridpointDataSeries {
  return {
    ...(uom === undefined ? {} : { uom }),
    values: runs.map(([validTime, value]) => ({ validTime, value })),
  } as GridpointDataSeries;
}

/** Hourly literal-free builder for the inputs the computed estimate reads (two local days from `date`). */
function hourly(date: string, zone: string, days: number, at: (h: number) => number, uom: string): GridpointDataSeries {
  const start = DateTime.fromISO(date, { zone }).startOf('day');
  return {
    uom,
    values: Array.from({ length: days * 24 }, (_, i) => ({
      validTime: `${start.plus({ hours: i }).toUTC().toISO({ suppressMilliseconds: true })}/PT1H`,
      value: at(i % 24),
    })),
  };
}

/** The computed estimate's inputs: 33 C at 14:00 local, 28 C otherwise, RH 70, light wind, clear sky. */
function computedInputs(date: string, zone: string, days: number) {
  return {
    temperature: hourly(date, zone, days, (h) => (h === 14 ? 33 : 28), 'wmoUnit:degC'),
    relativeHumidity: hourly(date, zone, days, () => 70, 'wmoUnit:percent'),
    windSpeed: hourly(date, zone, days, () => 10, 'wmoUnit:km_h-1'),
    skyCover: hourly(date, zone, days, () => 10, 'wmoUnit:percent'),
  };
}

function gridpoint(spec: Record<string, GridpointDataSeries | undefined>): GridpointResponse {
  const present = Object.fromEntries(Object.entries(spec).filter(([, v]) => v !== undefined));
  return {
    properties: { gridId: GRID.gridId, gridX: GRID.gridX, gridY: GRID.gridY, ...present },
  } as unknown as GridpointResponse /* partial fixture: only the series under test */;
}

const run = (
  gp: GridpointResponse,
  periods: readonly ForecastPeriod[],
  where: { lat: number; lon: number; zone: string } = MIAMI
) =>
  resolveNoaaForecastThermalStress(
    { getGridpointData: vi.fn(() => Promise.resolve(gp)) },
    GRID,
    where.lat,
    where.lon,
    where.zone,
    periods,
    IMPERIAL_PREFERENCES
  );

/**
 * Miami (MFL 110,50), measured 2026-12-04 (design plan § Problem): 1-5 h intervals in
 * `wmoUnit:degC`, peak in the early afternoon. Placed on 2026-12-05 (EST, midnight = 05Z);
 * the 13:00 local peak is 28 C = 82.4 F.
 */
const MIAMI_WBGT = series(
  'wmoUnit:degC',
  ['2026-12-05T05:00:00+00:00/PT5H', 24],
  ['2026-12-05T10:00:00+00:00/PT3H', 24.5],
  ['2026-12-05T13:00:00+00:00/PT2H', 26],
  ['2026-12-05T15:00:00+00:00/PT3H', 27],
  ['2026-12-05T18:00:00+00:00/PT1H', 28],
  ['2026-12-05T19:00:00+00:00/PT2H', 27],
  ['2026-12-05T21:00:00+00:00/PT3H', 25.5],
  ['2026-12-06T00:00:00+00:00/PT5H', 24.5]
);

const MIAMI_LINE =
  '🥵 **Heat stress (Elevated):** WBGT 82°F around 1:00 PM (NWS forecast) — use caution during prolonged outdoor exertion; take breaks and hydrate. *Thresholds vary with acclimatization.*\n';

beforeEach(() => {
  vi.spyOn(logger, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('published WBGT on a heat-gate date', () => {
  it('Miami shape: the line is the published peak, banded on its display value, with no estimate beside it', async () => {
    const lines = await run(
      gridpoint({ ...computedInputs('2026-12-05', MIAMI.zone, 1), wetBulbGlobeTemperature: MIAMI_WBGT }),
      hotPeriods(['2026-12-05'], MIAMI.zone)
    );
    const text = lines.get('2026-12-05') ?? '';
    expect(text).toBe(MIAMI_LINE);
    expect(text).toContain('(NWS forecast)');
    for (const fragment of [FULL_SUN_FRAGMENT, NIGHT_FRAGMENT, OVERCAST_FRAGMENT, ESTIMATED]) {
      expect(text).not.toContain(fragment);
    }
    expect(text.split('\n').filter((l) => l.length > 0)).toHaveLength(1);
  });

  it('the computed line really renders from the same fixture without a WBGT series', async () => {
    const lines = await run(gridpoint(computedInputs('2026-12-05', MIAMI.zone, 1)), hotPeriods(['2026-12-05'], MIAMI.zone));
    expect(lines.get('2026-12-05')).toContain(ESTIMATED);
  });

  it('San Juan shape (P7DT20H then PT5H, one value): the heat line equals the computed line', async () => {
    // SJU measured 2026-12-04: 2 values, `P7DT20H` → 23.9 C, then `PT5H` → 23.9 C. A fill, not a forecast.
    const fill = series(
      'wmoUnit:degC',
      ['2026-12-05T04:00:00+00:00/P7DT20H', 23.9],
      ['2026-12-13T00:00:00+00:00/PT5H', 23.9]
    );
    const inputs = computedInputs('2026-12-05', SAN_JUAN.zone, 1);
    const periods = hotPeriods(['2026-12-05'], SAN_JUAN.zone);
    const withFill = await run(gridpoint({ ...inputs, wetBulbGlobeTemperature: fill }), periods, SAN_JUAN);
    const without = await run(gridpoint(inputs), periods, SAN_JUAN);
    expect(without.get('2026-12-05')).toContain(ESTIMATED);
    expect(withFill.get('2026-12-05')).toBe(without.get('2026-12-05'));
  });

  it('a wmoUnit:degF series is refused: the heat line equals the computed line', async () => {
    const degF = series(
      'wmoUnit:degF',
      ['2026-12-05T05:00:00+00:00/PT5H', 84],
      ['2026-12-05T10:00:00+00:00/PT14H', 86],
      ['2026-12-06T00:00:00+00:00/PT5H', 84]
    );
    const inputs = computedInputs('2026-12-05', MIAMI.zone, 1);
    const periods = hotPeriods(['2026-12-05'], MIAMI.zone);
    const withDegF = await run(gridpoint({ ...inputs, wetBulbGlobeTemperature: degF }), periods);
    const without = await run(gridpoint(inputs), periods);
    expect(without.get('2026-12-05')).toContain(ESTIMATED);
    expect(withDegF.get('2026-12-05')).toBe(without.get('2026-12-05'));
  });

  it('an interval of exactly P1D at the peak is published; P1DT1M is computed', async () => {
    const inputs = computedInputs('2026-12-05', MIAMI.zone, 1);
    const periods = hotPeriods(['2026-12-05'], MIAMI.zone);
    const exact = await run(
      gridpoint({ ...inputs, wetBulbGlobeTemperature: series('wmoUnit:degC', ['2026-12-05T05:00:00+00:00/P1D', 28]) }),
      periods
    );
    expect(exact.get('2026-12-05')).toContain('(NWS forecast)');
    expect(exact.get('2026-12-05')).toContain('WBGT 82°F around');
    const over = await run(
      gridpoint({ ...inputs, wetBulbGlobeTemperature: series('wmoUnit:degC', ['2026-12-05T05:00:00+00:00/P1DT1M', 28]) }),
      periods
    );
    const without = await run(gridpoint(inputs), periods);
    expect(without.get('2026-12-05')).toContain(ESTIMATED);
    expect(over.get('2026-12-05')).toBe(without.get('2026-12-05'));
  });

  it('a published peak below the showing threshold renders no heat line, though the estimate would show one', async () => {
    // 25 C = 77 F, under showWbgtF (80); the published value still decides the day.
    const cool = series('wmoUnit:degC', ['2026-12-05T05:00:00+00:00/P1D', 25]);
    const inputs = computedInputs('2026-12-05', MIAMI.zone, 1);
    const periods = hotPeriods(['2026-12-05'], MIAMI.zone);
    const withCool = await run(gridpoint({ ...inputs, wetBulbGlobeTemperature: cool }), periods);
    const without = await run(gridpoint(inputs), periods);
    expect(without.get('2026-12-05')).toContain(ESTIMATED);
    expect(withCool.size).toBe(0);
  });

  it('a series covering date 1 only: date 1 is published, date 2 is computed', async () => {
    // Both inputs supplied (G59): a published day and a day with no published sample.
    const dates = ['2026-12-05', '2026-12-06'];
    const inputs = computedInputs('2026-12-05', MIAMI.zone, 2);
    const periods = hotPeriods(dates, MIAMI.zone);
    const day1Only = series('wmoUnit:degC', ['2026-12-05T05:00:00+00:00/P1D', 28]);
    const lines = await run(gridpoint({ ...inputs, wetBulbGlobeTemperature: day1Only }), periods);
    const computed = await run(gridpoint(inputs), periods);
    expect(computed.get('2026-12-06')).toContain(ESTIMATED);
    expect(lines.get('2026-12-05')).toContain('(NWS forecast)');
    expect(lines.get('2026-12-06')).toBe(computed.get('2026-12-06'));
  });

  it('bands on the display value, not the raw one (79.7 F shows as 80; 84.4 F shows as 84)', async () => {
    // Offset from the exact half on purpose (G36); the expected bands come from the real functions.
    const periods = hotPeriods(['2026-12-05'], MIAMI.zone);
    for (const f of [79.7, 84.4]) {
      const c = fahrenheitToCelsius(f);
      expect(displayValue(celsiusToFahrenheit(c), 0)).toBe(Math.round(f));
      const lines = await run(
        gridpoint({ wetBulbGlobeTemperature: series('wmoUnit:degC', ['2026-12-05T05:00:00+00:00/P1D', c]) }),
        periods
      );
      const level = getWbgtCategory(Math.round(f))?.level;
      expect(level).toBeDefined();
      expect(lines.get('2026-12-05')).toContain(`**Heat stress (${level}):** WBGT ${Math.round(f)}°F`);
    }
    expect(getWbgtCategory(79.7)).toBeNull(); // the raw value would have shown nothing
    expect(getWbgtCategory(84.4)?.level).not.toBe(getWbgtCategory(84)?.level); // raw 84.4 would band High, shown 84 bands Elevated
  });
});
