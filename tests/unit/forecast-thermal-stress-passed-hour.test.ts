/**
 * The per-day heat and frostbite lines on the day that has begun: an hour that has passed gives way to the worst
 * hour still to come, and a line whose day has no such hour left stays, marked. Found by asking "do I need to worry
 * about the cold in Fairbanks" at 3:54 PM and reading "around 9:00 AM" under "This Afternoon".
 */
import { afterEach, describe, it, expect } from 'vitest';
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

const CAVEAT = '*Hours of this day are missing from the data, so a worse hour is possible.*';

/** An Open-Meteo day at any zone: 24 hours a day, labels as the source sends them (whole hours of the offset). */
async function placeLines(place: {
  zone: unknown; offset: number; day: string; days?: number; now: string; onListClock?: boolean; at?: [number, number];
  values?: Partial<Record<'temperature_2m' | 'relative_humidity_2m' | 'wind_speed_10m', (hour: number) => number | null>>;
}): Promise<string | undefined> {
  const count = place.days ?? 1;
  const dates = Array.from({ length: count }, (_, i) => DateTime.fromISO(place.day, { zone: 'UTC' }).plus({ days: i }).toISODate() as string);
  const time = dates.flatMap((date) => Array.from({ length: 24 }, (_, h) => `${date}T${String(h).padStart(2, '0')}:00`));
  const column = (name: 'temperature_2m' | 'relative_humidity_2m' | 'wind_speed_10m', usual: number) =>
    time.map((_, h) => (place.values?.[name] ? place.values[name](h) : usual));
  const answer = { timezone: place.zone, utc_offset_seconds: place.offset };
  const forecast = { ...answer, daily: { time: dates, temperature_2m_max: dates.map(() => 100), temperature_2m_min: dates.map(() => 60) } };
  const service = {
    getThermalStressHours: async () => ({
      ...answer,
      hourly: {
        time, temperature_2m: column('temperature_2m', 60), relative_humidity_2m: column('relative_humidity_2m', 60),
        wind_speed_10m: column('wind_speed_10m', 5), is_day: time.map(() => 1), cloud_cover: time.map(() => 0)
      }
    })
  };
  const [latitude, longitude] = place.at ?? [33.45, -112.07];
  const lines = await resolveForecastThermalStress(
    service as unknown as OpenMeteoService, latitude, longitude, count, forecast as unknown as OpenMeteoForecastResponse,
    IMPERIAL_PREFERENCES, place.onListClock ?? false, Date.parse(place.now)
  );
  return lines.get(place.day)?.replace(/[\u202f\u00a0]/g, ' ');
}
const hotAt = (...hot: number[]) => ({ temperature_2m: (h: number) => (hot.includes(h) ? 100 : 60) });

const HOST_ZONE = process.env.TZ;
const ZONE_DATA = Object.getOwnPropertyDescriptor(process.versions, 'tz') as PropertyDescriptor;
afterEach(() => {
  if (HOST_ZONE === undefined) delete process.env.TZ;
  else process.env.TZ = HOST_ZONE;
  Object.defineProperty(process.versions, 'tz', ZONE_DATA);
});

describe('the clock that says an hour has passed', () => {
  it.each([undefined, null, 'local', 'system', 'default', 'Not/AZone'])('never this computer\'s: with the zone %s no hour has passed', async (zone) => {
    // 1 AM in Phoenix, and 10 PM of the same day on a computer in Kiritimati.
    process.env.TZ = 'Pacific/Kiritimati';
    const text = await placeLines({ zone, offset: -25200, day: DAY, now: `${DAY}T08:00:00Z`, values: hotAt(16) });
    expect(text).toContain('around 4:00 PM');
    expect(text).not.toContain(PASSED);
  });

  it.each<[string, string, number, string, string, number[], string]>([
    // Old rules: UTC+1 in winter. Present ones: UTC+0. At 13:30Z it is 1:30 PM there and not 2:30 PM.
    ['Casablanca', 'Africa/Casablanca', 0, '2027-01-15', '2027-01-15T13:30:00Z', [13], '1:00 PM'],
    // Old rules: UTC-8 in winter. Present ones: UTC-7. At 20:30Z it is 1:30 PM there and not 12:30 PM.
    ['Vancouver', 'America/Vancouver', -25200, '2027-01-15', '2027-01-15T20:30:00Z', [12, 17], '5:00 PM']
  ])('%s with old zone data: the running hour has the present rules', async (_name, zone, offset, day, now, hot, shown) => {
    Object.defineProperty(process.versions, 'tz', { ...ZONE_DATA, value: '2026a' });
    for (const onListClock of [false, true]) {
      const text = await placeLines({ zone, offset, day, now, onListClock, values: hotAt(...hot) });
      expect(text).toContain(`around ${shown}`);
      expect(text).not.toContain(PASSED);
    }
  });

  it('a zone of UTC+5:30: rows at half past, and the one that began before this clock hour has passed', async () => {
    const india = { zone: 'Asia/Kolkata', offset: 19800, day: '2026-07-15', at: [28.6, 77.2] as [number, number], values: hotAt(12, 16) };
    // The source labels rows by the 5 whole hours: its 12:00 is 12:30 there.
    expect(await placeLines({ ...india, now: '2026-07-15T07:25:00Z' })).toContain('around 12:30 PM');
    expect(await placeLines({ ...india, now: '2026-07-15T07:35:00Z' })).toContain('around 4:30 PM');
    const late = await placeLines({ ...india, now: '2026-07-15T12:05:00Z' });
    expect(late).toContain('around 12:30 PM');
    expect(late).toContain(PASSED);
  });

  it('the day on which the clocks go forward, asked before the change: the hours move with the clock', async () => {
    // The answer has the winter offset, so its 14:00 is 3 PM there.
    const denver = { zone: 'America/Denver', offset: -25200, day: '2027-03-14', at: [39.74, -104.99] as [number, number], values: hotAt(14, 18) };
    expect(await placeLines({ ...denver, now: '2027-03-14T21:50:00Z' })).toContain('around 3:00 PM');
    expect(await placeLines({ ...denver, now: '2027-03-14T22:10:00Z' })).toContain('around 7:00 PM');
  });

  it('the day on which the clocks go back: 1 AM comes twice, and neither has passed while the second one runs', async () => {
    const denver = { zone: 'America/Denver', offset: -21600, day: '2027-11-07', at: [39.74, -104.99] as [number, number], values: hotAt(1, 2) };
    expect(await placeLines({ ...denver, now: '2027-11-07T08:30:00Z' })).not.toContain(PASSED);
    const later = await placeLines({ ...denver, now: '2027-11-07T09:10:00Z' });
    expect(later).toContain('around 1:00 AM');
    expect(later).toContain(PASSED);
  });
});

describe('an hour still to come with no input', () => {
  const base = { zone: ZONE, offset: -25200, day: DAY, now: `${DAY}T22:00:00Z` }; // 3 PM
  it.each<[string, (h: number) => number | null, (h: number) => number | null]>([
    ['temperature', (h) => (h > 16 ? null : h === 13 ? 100 : 60), () => 60],
    ['humidity in a hot hour', (h) => (h === 13 || h === 17 ? 100 : 60), (h) => (h === 17 ? null : 60)]
  ])('no %s: "passed" stands with the caveat', async (_name, temperature_2m, relative_humidity_2m) => {
    expect(await placeLines({ ...base, values: { temperature_2m, relative_humidity_2m } })).toMatch(
      /around 1:00 PM .*\*That hour has passed\.\*\n\*Hours of this day are missing from the data, so a worse hour is possible\.\*\n$/
    );
  });

  it('an hour ahead in a band beside one without input has the caveat too', async () => {
    const text = await placeLines({ ...base, values: { temperature_2m: (h) => (h === 13 ? 100 : h === 16 ? 97 : h === 18 ? null : 60) } });
    expect(text).toContain('around 4:00 PM');
    expect(text).toContain(CAVEAT);
  });

  it.each<[string, number, (h: number) => number | null, (h: number) => number | null]>([
    ['humidity in a cool hour', 13, () => 60, (h) => (h === 17 ? null : 60)],
    ['humidity in an hour that has passed', 13, () => 60, (h) => (h === 10 ? null : 60)],
    ['temperature, but the worst hour is ahead', 17, (h) => (h === 20 ? null : 60), () => 60]
  ])('no caveat for a missing %s', async (_name, hot, temperature, relative_humidity_2m) => {
    const text = await placeLines({ ...base, values: { temperature_2m: (h) => (h === hot ? 100 : temperature(h)), relative_humidity_2m } });
    expect(text).toContain('Heat stress');
    expect(text).not.toContain(CAVEAT);
  });

  it('NOAA: a series that ends before the day does', async () => {
    const cut = (values: number[]) => ({ ...series(values.slice(0, 18), 'wmoUnit:degC') });
    const windChill = cut(hours(-20, { 9: -35 }));
    const text = (await noaaLines({ windChill }, -12, at(`${DAY}T15:54`))).get(DAY);
    expect(text).toMatch(/around 9:00 AM .*\*That hour has passed\.\*\n/);
    expect(text).toContain(CAVEAT);
    const wbgt = (await noaaLines({ wetBulbGlobeTemperature: cut(hours(15, { 14: 33 })) }, 105, at(`${DAY}T16:00`))).get(DAY);
    expect(wbgt).toContain(PASSED);
    expect(wbgt).toContain(CAVEAT);
    const whole = (await noaaLines({ wetBulbGlobeTemperature: series(hours(15, { 14: 33 }), 'wmoUnit:degC') }, 105, at(`${DAY}T16:00`))).get(DAY);
    expect(whole).toContain(PASSED);
    expect(whole).not.toContain(CAVEAT);
  });
});
