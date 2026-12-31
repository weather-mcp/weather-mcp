/**
 * The per-day heat and frostbite lines on the day that has begun: an hour that has passed gives way to the worst
 * hour still to come, and a line whose day has no such hour left stays, marked. Found by asking "do I need to worry
 * about the cold in Fairbanks" at 3:54 PM and reading "around 9:00 AM" under "This Afternoon".
 */
import { describe, it, expect } from 'vitest';
import { DateTime } from 'luxon';
import { resolveForecastThermalStress, resolveNoaaForecastThermalStress } from '../../src/handlers/forecastThermalStress.js';
import { IMPERIAL_PREFERENCES } from '../../src/config/units.js';
import type { ForecastPeriod, GridpointDataSeries, GridpointResponse } from '../../src/types/noaa.js';
import type { OpenMeteoForecastResponse } from '../../src/types/openmeteo.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';

const ZONE = 'America/Phoenix';
const DAY = '2026-07-15';
const NEXT = '2026-07-16';
const PASSED = '*That hour has passed.*';
const at = (time: string): number => DateTime.fromISO(time, { zone: ZONE }).toMillis();

/** 48 hours from midnight of `DAY`. */
const TIMES = Array.from({ length: 48 }, (_, h) => `${h < 24 ? DAY : NEXT}T${String(h % 24).padStart(2, '0')}:00`);

async function openMeteoLines(temps: number[], humidity: number, wind: number, nowMs: number): Promise<Map<string, string>> {
  const answer = { timezone: ZONE, utc_offset_seconds: -25200 };
  const forecast = {
    ...answer,
    daily: { time: [DAY, NEXT], temperature_2m_max: [Math.max(...temps), Math.max(...temps)], temperature_2m_min: [Math.min(...temps), Math.min(...temps)] },
  } as unknown as OpenMeteoForecastResponse;
  const service = {
    getThermalStressHours: async () => ({
      ...answer,
      hourly: {
        time: TIMES,
        temperature_2m: temps,
        relative_humidity_2m: temps.map(() => humidity),
        wind_speed_10m: temps.map(() => wind),
        is_day: temps.map(() => 1),
        cloud_cover: temps.map(() => 0),
      },
    }),
  } as unknown as OpenMeteoService;
  return resolveForecastThermalStress(service, 33.45, -112.07, 2, forecast, IMPERIAL_PREFERENCES, false, nowMs);
}

function series(values: number[], uom: string): GridpointDataSeries {
  const start = DateTime.fromISO(DAY, { zone: ZONE });
  return {
    uom,
    values: values.map((value, h) => ({
      validTime: `${start.plus({ hours: h }).toUTC().toISO({ suppressMilliseconds: true })}/PT1H`,
      value,
    })),
  };
}

async function noaaLines(spec: Record<string, GridpointDataSeries>, high: number, nowMs: number): Promise<Map<string, string>> {
  const periods = [DAY, NEXT].map((date) => ({
    startTime: `${date}T06:00:00-07:00`,
    endTime: `${date}T18:00:00-07:00`,
    isDaytime: true,
    temperature: high,
    temperatureUnit: 'F',
  })) as unknown as ForecastPeriod[];
  const service = { getGridpointData: async () => ({ properties: spec }) as unknown as GridpointResponse };
  return resolveNoaaForecastThermalStress(
    service, { gridId: 'PSR', gridX: 1, gridY: 1 }, 33.45, -112.07, ZONE, periods, IMPERIAL_PREFERENCES, nowMs
  );
}

/** One value for each of the 48 hours, with some hours of the first day changed. */
const hours = (usual: number, changed: Record<number, number>): number[] =>
  TIMES.map((_, h) => changed[h] ?? usual);

describe('per-day thermal lines after the worst hour has passed', () => {
  it('Open-Meteo: names the worst hour still to come, not the one at 2 AM', async () => {
    const temps = hours(90, { 2: 100, 17: 95 });
    const before = await openMeteoLines(temps, 60, 5, at(`${DAY}T01:30`));
    expect(before.get(DAY)).toContain('around 2:00 AM');

    const after = await openMeteoLines(temps, 60, 5, at(`${DAY}T13:45`));
    expect(after.get(DAY)).toContain('around 5:00 PM');
    expect(after.get(DAY)).not.toContain('2:00 AM');
    expect(after.get(DAY)).not.toContain(PASSED);
    expect(after.get(NEXT)).toBe(before.get(NEXT));
  });

  it('Open-Meteo: the running hour still counts', async () => {
    const lines = await openMeteoLines(hours(60, { 13: 100 }), 60, 5, at(`${DAY}T13:59`));
    expect(lines.get(DAY)).toContain('around 1:00 PM');
    expect(lines.get(DAY)).not.toContain(PASSED);
  });

  it('Open-Meteo: a day with no hour left in a band keeps its line, marked', async () => {
    const lines = await openMeteoLines(hours(60, { 13: 100 }), 60, 5, at(`${DAY}T20:10`));
    expect(lines.get(DAY)).toMatch(/around 1:00 PM .*\*That hour has passed\.\*\n$/);
  });

  it('Open-Meteo: frostbite follows the same rule', async () => {
    const temps = hours(20, { 6: -30, 22: -20 });
    expect((await openMeteoLines(temps, 60, 10, at(`${DAY}T09:00`))).get(DAY)).toContain('around 10:00 PM');
    expect((await openMeteoLines(temps, 60, 10, at(`${DAY}T23:00`))).get(DAY)).toContain(PASSED);
  });

  it('NOAA: published wind chill of a passed hour gives way to a later one', async () => {
    const spec = { windChill: series(hours(-20, { 9: -35, 21: -31 }), 'wmoUnit:degC') };
    expect((await noaaLines(spec, -12, at(`${DAY}T08:00`))).get(DAY)).toContain('around 9:00 AM');
    const after = (await noaaLines(spec, -12, at(`${DAY}T15:54`))).get(DAY);
    expect(after).toContain('around 9:00 PM');
    expect(after).not.toContain(PASSED);
  });

  it('NOAA: published WBGT that has passed is marked when no later hour passes a band', async () => {
    const spec = { wetBulbGlobeTemperature: series(hours(15, { 14: 33 }), 'wmoUnit:degC') };
    const text = (await noaaLines(spec, 105, at(`${DAY}T19:00`))).get(DAY);
    expect(text).toContain('around 2:00 PM (NWS forecast)');
    expect(text).toContain(PASSED);
  });
});
