/**
 * The NOAA path's per-day heat-stress and frostbite resolver
 * (`resolveNoaaForecastThermalStress`, `noaaThermalGateDates`).
 *
 * Every expected band and value comes from the real functions (G36), and each
 * rendered line is pinned whole (G65). The fixture builder has no default for
 * `windChill`: absent means absent (G95).
 */

import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { DateTime } from 'luxon';
import {
  noaaThermalGateDates,
  resolveNoaaForecastThermalStress,
} from '../../src/handlers/forecastThermalStress.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { ForecastPeriod, GridpointDataSeries, GridpointResponse } from '../../src/types/noaa.js';
import { IMPERIAL_PREFERENCES, METRIC_PREFERENCES, type UnitPreferences } from '../../src/config/units.js';
import {
  calculateSimplifiedWbgtF,
  calculateWindChillF,
  getFrostbiteRisk,
  getWbgtCategory,
} from '../../src/utils/thermalStress.js';
import { displayValue } from '../../src/utils/displayBanding.js';
import { celsiusToFahrenheit, fahrenheitToCelsius, kphToMph } from '../../src/utils/units.js';
import { formatLuxonTime } from '../../src/utils/unitFormat.js';
import { logger } from '../../src/utils/logger.js';
import { DataNotFoundError } from '../../src/errors/ApiError.js';
import { markLogged } from '../../src/utils/loggedFailure.js';

const GRID = { gridId: 'PSR', gridX: 159, gridY: 57 };
const PHOENIX = { lat: 33.45, lon: -112.07, zone: 'America/Phoenix' };
const CHICAGO = { lat: 41.88, lon: -87.63, zone: 'America/Chicago' };

const FULL_SUN =
  '*Estimated from forecast temperature and humidity assuming full sun; thresholds vary with acclimatization.*';
const NIGHT =
  '*Estimated from forecast temperature and humidity assuming full sun, but the sun is down at that hour, so actual heat stress is likely lower than estimated. Thresholds vary with acclimatization.*';
const OVERCAST =
  '*Estimated from forecast temperature and humidity assuming full sun, but the sky is forecast to be overcast at that hour, so actual heat stress is likely lower than estimated. Thresholds vary with acclimatization.*';

/** One series of PT1H intervals, one value per local hour from the date's local midnight. */
function hourly(date: string, zone: string, values: readonly (number | null)[], uom: string): GridpointDataSeries {
  const start = DateTime.fromISO(date, { zone }).startOf('day');
  return {
    uom,
    values: values.map((value, i) => ({
      validTime: `${start.plus({ hours: i }).toUTC().toISO({ suppressMilliseconds: true })}/PT1H`,
      value: value as number,
    })),
  };
}

interface GridSpec {
  temperature?: GridpointDataSeries;
  relativeHumidity?: GridpointDataSeries;
  windSpeed?: GridpointDataSeries;
  skyCover?: GridpointDataSeries;
  windChill?: GridpointDataSeries;
}

function gridpoint(spec: GridSpec): GridpointResponse {
  return {
    properties: {
      '@id': 'x',
      '@type': 'wx:Gridpoint',
      updateTime: '2026-07-15T00:00:00+00:00',
      validTimes: '2026-07-15T00:00:00+00:00/P7D',
      elevation: { value: 330, unitCode: 'wmoUnit:m' },
      forecastOffice: 'PSR',
      gridId: GRID.gridId,
      gridX: GRID.gridX,
      gridY: GRID.gridY,
      ...spec,
    },
  } as unknown as GridpointResponse /* partial fixture: only the series under test */;
}

function fakeNoaa(impl: () => Promise<GridpointResponse>) {
  return { getGridpointData: vi.fn(impl) };
}

function period(name: string, startIso: string, endIso: string, temperature: number, unit: 'F' | 'C', isDaytime = true): ForecastPeriod {
  return {
    number: 1,
    name,
    startTime: startIso,
    endTime: endIso,
    isDaytime,
    temperature,
    temperatureUnit: unit,
    windSpeed: '5 mph',
    windDirection: 'S',
    icon: '',
    shortForecast: 'Sunny',
    detailedForecast: '',
  } as ForecastPeriod;
}

function hourLabel(time: string, prefs: UnitPreferences): string {
  return formatLuxonTime(DateTime.fromISO(time, { zone: 'UTC' }), prefs).replace(/[\u202f\u00a0]/g, ' ');
}

function shown(shownF: number, prefs: UnitPreferences): string {
  const value = prefs.temperature === 'C' ? Math.round(fahrenheitToCelsius(shownF)) : shownF;
  return `${value}°${prefs.temperature}`;
}

function heatExpected(wbgtF: number, time: string, caveat: string, prefs: UnitPreferences = IMPERIAL_PREFERENCES): string {
  const s = displayValue(wbgtF, 0);
  const cat = getWbgtCategory(s);
  if (!cat) throw new Error('fixture does not band');
  const desc = cat.description[0].toLowerCase() + cat.description.slice(1);
  return `🥵 **Heat stress (${cat.level}):** estimated WBGT ${shown(s, prefs)} around ${hourLabel(time, prefs)} — ${desc} ${caveat}`;
}

function coldExpected(effectiveF: number, time: string, what: 'wind chill' | 'air temperature', prefs: UnitPreferences = IMPERIAL_PREFERENCES): string {
  const s = displayValue(effectiveF, 0);
  const risk = getFrostbiteRisk(s);
  if (!risk) throw new Error('fixture does not band');
  const calm = what === 'air temperature' ? ' in calm air' : '';
  return (
    `🥶 **Frostbite risk (${risk.level}):** ${what} ${shown(s, prefs)}${calm} around ` +
    `${hourLabel(time, prefs)} — exposed skin can freeze in ${risk.timeToFrostbite}. Cover all skin and limit time outdoors.`
  );
}

/** A hot Phoenix day: 30 °C all day except `peakC` at local hour `peakHour`; RH 40. */
function hotDay(peakHour: number, peakC = 42, sky: (number | null)[] = Array<number>(24).fill(10)): GridSpec {
  const temps = Array.from({ length: 24 }, (_, h) => (h === peakHour ? peakC : 30));
  return {
    temperature: hourly('2026-07-15', PHOENIX.zone, temps, 'wmoUnit:degC'),
    relativeHumidity: hourly('2026-07-15', PHOENIX.zone, Array<number>(24).fill(40), 'wmoUnit:percent'),
    windSpeed: hourly('2026-07-15', PHOENIX.zone, Array<number>(24).fill(10), 'wmoUnit:km_h-1'),
    skyCover: hourly('2026-07-15', PHOENIX.zone, sky, 'wmoUnit:percent'),
  };
}

const HOT_PERIODS = [period('Wednesday', '2026-07-15T06:00:00-07:00', '2026-07-15T18:00:00-07:00', 108, 'F')];

let warn: MockInstance<typeof logger.warn>;

beforeEach(() => {
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('noaaThermalGateDates', () => {
  const day = (t: number, unit: 'F' | 'C') => period('Today', '2026-07-15T06:00:00-07:00', '2026-07-15T18:00:00-07:00', t, unit);

  it('passes 79 °F and not 78 °F; passes 19 °F and not 20 °F', () => {
    expect(noaaThermalGateDates([day(79, 'F')], PHOENIX.zone)).toEqual(['2026-07-15']);
    expect(noaaThermalGateDates([day(78, 'F')], PHOENIX.zone)).toEqual([]);
    expect(noaaThermalGateDates([day(19, 'F')], PHOENIX.zone)).toEqual(['2026-07-15']);
    expect(noaaThermalGateDates([day(20, 'F')], PHOENIX.zone)).toEqual([]);
  });

  it('metric uses the rounding bound: 26 °C passes heat, −7 °C passes cold (G69)', () => {
    expect(celsiusToFahrenheit(26)).toBeLessThan(79);
    expect(noaaThermalGateDates([day(26, 'C')], PHOENIX.zone)).toEqual(['2026-07-15']);
    expect(celsiusToFahrenheit(-7)).toBeGreaterThan(19);
    expect(noaaThermalGateDates([day(-7, 'C')], PHOENIX.zone)).toEqual(['2026-07-15']);
    expect(noaaThermalGateDates([day(25, 'C')], PHOENIX.zone)).toEqual([]);
  });

  it('a cold night period marks its start date and its end date (A2)', () => {
    const tonight = period('Tonight', '2026-01-15T18:00:00-06:00', '2026-01-16T06:00:00-06:00', 5, 'F', false);
    expect(noaaThermalGateDates([tonight], CHICAGO.zone)).toEqual(['2026-01-15', '2026-01-16']);
  });

  it('hourly periods mark their own date', () => {
    const hour = period('', '2026-07-15T14:00:00-07:00', '2026-07-15T15:00:00-07:00', 105, 'F');
    expect(noaaThermalGateDates([hour], PHOENIX.zone)).toEqual(['2026-07-15']);
  });

  it('a non-finite temperature or unknown unit fails both sides', () => {
    expect(noaaThermalGateDates([day(Number.NaN, 'F')], PHOENIX.zone)).toEqual([]);
    expect(noaaThermalGateDates([{ ...day(120, 'F'), temperatureUnit: 'K' as 'F' }], PHOENIX.zone)).toEqual([]);
  });
});

describe('resolveNoaaForecastThermalStress', () => {
  const run = (noaa: ReturnType<typeof fakeNoaa>, periods: readonly ForecastPeriod[], where = PHOENIX, prefs = IMPERIAL_PREFERENCES) =>
    resolveNoaaForecastThermalStress(noaa as unknown as NOAAService, GRID, where.lat, where.lon, where.zone, periods, prefs);

  it('a mild forecast returns no lines and makes no gridpoint call', async () => {
    const noaa = fakeNoaa(() => Promise.resolve(gridpoint(hotDay(15))));
    const mild = [period('Wednesday', '2026-07-15T06:00:00-07:00', '2026-07-15T18:00:00-07:00', 72, 'F')];
    const lines = await run(noaa, mild);
    expect(lines.size).toBe(0);
    expect(noaa.getGridpointData).not.toHaveBeenCalled();
  });

  it('a hot, humid afternoon renders one heat line at the peak hour, full sun', async () => {
    const noaa = fakeNoaa(() => Promise.resolve(gridpoint(hotDay(15))));
    const lines = await run(noaa, HOT_PERIODS);
    const wbgt = calculateSimplifiedWbgtF(celsiusToFahrenheit(42), 40);
    expect(wbgt).not.toBeNull();
    expect(lines.get('2026-07-15')).toBe(`${heatExpected(wbgt as number, '2026-07-15T15:00', FULL_SUN)}\n`);
    expect(noaa.getGridpointData).toHaveBeenCalledWith('PSR', 159, 57, 0);
  });

  it('metric renders the same peak converted for a metric reader', async () => {
    const noaa = fakeNoaa(() => Promise.resolve(gridpoint(hotDay(15))));
    const metricPeriods = [period('Wednesday', '2026-07-15T06:00:00-07:00', '2026-07-15T18:00:00-07:00', 42, 'C')];
    const lines = await run(noaa, metricPeriods, PHOENIX, METRIC_PREFERENCES);
    const wbgt = calculateSimplifiedWbgtF(celsiusToFahrenheit(42), 40) as number;
    expect(lines.get('2026-07-15')).toBe(`${heatExpected(wbgt, '2026-07-15T15:00', FULL_SUN, METRIC_PREFERENCES)}\n`);
  });

  it('a night-time peak carries the night caveat', async () => {
    const noaa = fakeNoaa(() => Promise.resolve(gridpoint(hotDay(2))));
    const lines = await run(noaa, HOT_PERIODS);
    const wbgt = calculateSimplifiedWbgtF(celsiusToFahrenheit(42), 40) as number;
    expect(lines.get('2026-07-15')).toBe(`${heatExpected(wbgt, '2026-07-15T02:00', NIGHT)}\n`);
  });

  it('a daytime overcast peak carries the overcast caveat; overcast at night is still night (G59)', async () => {
    const overcastAt15 = Array.from({ length: 24 }, (_, h) => (h === 15 ? 100 : 10));
    const day = await run(fakeNoaa(() => Promise.resolve(gridpoint(hotDay(15, 42, overcastAt15)))), HOT_PERIODS);
    const wbgt = calculateSimplifiedWbgtF(celsiusToFahrenheit(42), 40) as number;
    expect(day.get('2026-07-15')).toBe(`${heatExpected(wbgt, '2026-07-15T15:00', OVERCAST)}\n`);

    const overcastAt2 = Array.from({ length: 24 }, (_, h) => (h === 2 ? 100 : 10));
    const night = await run(fakeNoaa(() => Promise.resolve(gridpoint(hotDay(2, 42, overcastAt2)))), HOT_PERIODS);
    expect(night.get('2026-07-15')).toBe(`${heatExpected(wbgt, '2026-07-15T02:00', NIGHT)}\n`);
  });

  describe('cold', () => {
    const COLD_PERIODS = [period('Thursday', '2026-01-15T06:00:00-06:00', '2026-01-15T18:00:00-06:00', -4, 'F')];
    const coldSpec = (windChill?: GridpointDataSeries, wind = 30): GridSpec => ({
      temperature: hourly('2026-01-15', CHICAGO.zone, Array<number>(24).fill(-20), 'wmoUnit:degC'),
      relativeHumidity: hourly('2026-01-15', CHICAGO.zone, Array<number>(24).fill(70), 'wmoUnit:percent'),
      windSpeed: hourly('2026-01-15', CHICAGO.zone, Array<number>(24).fill(wind), 'wmoUnit:km_h-1'),
      skyCover: hourly('2026-01-15', CHICAGO.zone, Array<number>(24).fill(50), 'wmoUnit:percent'),
      ...(windChill ? { windChill } : {}),
    });

    it('a published wind chill is the value printed and banded, not the computed one', async () => {
      const published = Array.from({ length: 24 }, (_, h) => (h === 6 ? -40 : -28));
      const spec = coldSpec(hourly('2026-01-15', CHICAGO.zone, published, 'wmoUnit:degC'));
      const lines = await run(fakeNoaa(() => Promise.resolve(gridpoint(spec))), COLD_PERIODS, CHICAGO);
      const computed = calculateWindChillF(celsiusToFahrenheit(-20), kphToMph(30)) as number;
      const publishedF = celsiusToFahrenheit(-40);
      expect(Math.abs(computed - publishedF)).toBeGreaterThanOrEqual(5);
      expect(lines.get('2026-01-15')).toBe(`${coldExpected(publishedF, '2026-01-15T06:00', 'wind chill')}\n`);
    });

    it('with no published series the computed wind chill carries the wind chill basis', async () => {
      const lines = await run(fakeNoaa(() => Promise.resolve(gridpoint(coldSpec()))), COLD_PERIODS, CHICAGO);
      const computed = calculateWindChillF(celsiusToFahrenheit(-20), kphToMph(30)) as number;
      expect(lines.get('2026-01-15')).toBe(`${coldExpected(computed, '2026-01-15T00:00', 'wind chill')}\n`);
    });

    it('a sub-3 mph hour carries the calm copy', async () => {
      const spec: GridSpec = {
        ...coldSpec(undefined, 3),
        temperature: hourly('2026-01-15', CHICAGO.zone, Array<number>(24).fill(-35), 'wmoUnit:degC'),
      };
      const lines = await run(fakeNoaa(() => Promise.resolve(gridpoint(spec))), COLD_PERIODS, CHICAGO);
      expect(calculateWindChillF(celsiusToFahrenheit(-35), kphToMph(3))).toBeNull();
      expect(lines.get('2026-01-15')).toBe(`${coldExpected(celsiusToFahrenheit(-35), '2026-01-15T00:00', 'air temperature')}\n`);
    });

    it('a published series covering date 1 only: date 1 bands off published, date 2 off computed (A3)', async () => {
      const two = (v: number) => Array<number>(48).fill(v);
      const published = [...Array<number>(24).fill(-35), ...Array<null>(24).fill(null)];
      const spec: GridSpec = {
        temperature: hourly('2026-01-15', CHICAGO.zone, two(-20), 'wmoUnit:degC'),
        relativeHumidity: hourly('2026-01-15', CHICAGO.zone, two(70), 'wmoUnit:percent'),
        windSpeed: hourly('2026-01-15', CHICAGO.zone, two(30), 'wmoUnit:km_h-1'),
        skyCover: hourly('2026-01-15', CHICAGO.zone, two(50), 'wmoUnit:percent'),
        windChill: hourly('2026-01-15', CHICAGO.zone, published, 'wmoUnit:degC'),
      };
      const periods = [
        period('Thursday', '2026-01-15T06:00:00-06:00', '2026-01-15T18:00:00-06:00', -4, 'F'),
        period('Friday', '2026-01-16T06:00:00-06:00', '2026-01-16T18:00:00-06:00', -4, 'F'),
      ];
      const lines = await run(fakeNoaa(() => Promise.resolve(gridpoint(spec))), periods, CHICAGO);
      const computed = calculateWindChillF(celsiusToFahrenheit(-20), kphToMph(30)) as number;
      expect(lines.get('2026-01-15')).toBe(`${coldExpected(celsiusToFahrenheit(-35), '2026-01-15T00:00', 'wind chill')}\n`);
      expect(lines.get('2026-01-16')).toBe(`${coldExpected(computed, '2026-01-16T00:00', 'wind chill')}\n`);
    });

    it('a windSpeed series in m/s gives no computed cold line and one warn', async () => {
      const spec: GridSpec = { ...coldSpec(), windSpeed: hourly('2026-01-15', CHICAGO.zone, Array<number>(24).fill(8), 'wmoUnit:m_s-1') };
      const lines = await run(fakeNoaa(() => Promise.resolve(gridpoint(spec))), COLD_PERIODS, CHICAGO);
      expect(lines.size).toBe(0);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith('Unrecognised gridpoint unit; line omitted', { field: 'windSpeed', uom: 'wmoUnit:m_s-1' });
    });

    it('a temperature series in degF gives no line at all', async () => {
      const spec: GridSpec = { ...coldSpec(), temperature: hourly('2026-01-15', CHICAGO.zone, Array<number>(24).fill(-4), 'wmoUnit:degF') };
      const lines = await run(fakeNoaa(() => Promise.resolve(gridpoint(spec))), COLD_PERIODS, CHICAGO);
      expect(lines.size).toBe(0);
    });

    it('an all-zero windSpeed series is a fill value: no computed cold line (A4)', async () => {
      const lines = await run(fakeNoaa(() => Promise.resolve(gridpoint(coldSpec(undefined, 0)))), COLD_PERIODS, CHICAGO);
      expect(lines.size).toBe(0);
    });

    it('a fall-back day has 25 hours and the repeated hour can be the peak, with no throw (G182)', async () => {
      const values = Array.from({ length: 25 }, (_, i) => (i === 2 ? -36 : -28));
      const spec: GridSpec = {
        temperature: hourly('2026-11-01', CHICAGO.zone, Array<number>(25).fill(-20), 'wmoUnit:degC'),
        relativeHumidity: hourly('2026-11-01', CHICAGO.zone, Array<number>(25).fill(70), 'wmoUnit:percent'),
        windSpeed: hourly('2026-11-01', CHICAGO.zone, Array<number>(25).fill(30), 'wmoUnit:km_h-1'),
        windChill: hourly('2026-11-01', CHICAGO.zone, values, 'wmoUnit:degC'),
      };
      const periods = [period('Sunday', '2026-11-01T06:00:00-06:00', '2026-11-01T18:00:00-06:00', -4, 'F')];
      const lines = await run(fakeNoaa(() => Promise.resolve(gridpoint(spec))), periods, CHICAGO);
      // Index 2 is the second 01:00 (CST) on the fall-back date.
      expect(lines.get('2026-11-01')).toBe(`${coldExpected(celsiusToFahrenheit(-36), '2026-11-01T01:00', 'wind chill')}\n`);
    });
  });

  it('the hour label does not move with the process zone (G162)', async () => {
    const original = process.env.TZ;
    try {
      process.env.TZ = 'UTC';
      const utc = await run(fakeNoaa(() => Promise.resolve(gridpoint(hotDay(15)))), HOT_PERIODS);
      process.env.TZ = 'America/New_York';
      const ny = await run(fakeNoaa(() => Promise.resolve(gridpoint(hotDay(15)))), HOT_PERIODS);
      expect(ny.get('2026-07-15')).toBe(utc.get('2026-07-15'));
      expect(utc.size).toBe(1);
    } finally {
      if (original === undefined) delete process.env.TZ;
      else process.env.TZ = original;
    }
  });

  it('never reads heatIndex or apparentTemperature (G180)', async () => {
    const gp = gridpoint(hotDay(15));
    for (const field of ['heatIndex', 'apparentTemperature']) {
      Object.defineProperty(gp.properties, field, {
        get() {
          throw new Error(`${field} was read`);
        },
      });
    }
    const lines = await run(fakeNoaa(() => Promise.resolve(gp)), HOT_PERIODS);
    expect(lines.get('2026-07-15')).toMatch(/^🥵 \*\*Heat stress/);
  });

  it('a rejected gridpoint resolves to an empty map with one warn and no coordinate or message', async () => {
    const noaa = fakeNoaa(() => Promise.reject(new DataNotFoundError('NOAA', 'Gridpoint not found at 33.45,-112.07')));
    const lines = await run(noaa, HOT_PERIODS);
    expect(lines.size).toBe(0);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith('Forecast thermal-stress gridpoint unavailable; lines omitted', {
      service: 'NOAA',
      errorClass: 'DataNotFoundError',
    });
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/33\.45|112\.07|not found/);
  });

  it('an error the service already logged is not warned again', async () => {
    const error = new DataNotFoundError('NOAA', 'gone');
    markLogged(error);
    const lines = await run(fakeNoaa(() => Promise.reject(error)), HOT_PERIODS);
    expect(lines.size).toBe(0);
    expect(warn).not.toHaveBeenCalled();
  });
});
