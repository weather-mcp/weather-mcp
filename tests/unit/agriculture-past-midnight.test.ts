/**
 * A stored agricultural forecast read after local midnight does not show the day
 * that ended, and its season total counts each day once.
 * Only `Date` is faked; the clients are stubbed, so no row takes a retry wait.
 */
import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { CacheConfig } from '../../src/config/cache.js';
import { handleGetAgriculturalWeather } from '../../src/handlers/agriculturalWeatherHandler.js';
import {
  dropForecastDates,
  parseAgriculturalForecast,
  SOIL_MOISTURE_LAYERS,
  SOIL_TEMPERATURE_DEPTHS,
  type AgriculturalForecast,
} from '../../src/utils/agriculture.js';
import { addCalendarDays } from '../../src/utils/pastDays.js';
import { logger } from '../../src/utils/logger.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';

interface Body {
  timezone?: string;
  daily_units: Record<string, string>;
  daily: Record<string, (string | number)[]>;
  hourly_units?: Record<string, string>;
  hourly?: Record<string, (string | number)[]>;
}
type Params = Record<string, string | number>;
type Get = Mock<(url: string, config: { params: Params }) => Promise<{ data: Body }>>;
type Internals = Record<'forecastClient' | 'client', { get: Get }> & {
  cache: { cache: Map<string, { value: AgriculturalForecast }> };
};

const REGINA = 'America/Regina'; // UTC-6 all year
const D1 = '2025-01-10';
const D2 = '2025-01-11';
const AT_2330 = '2025-01-11T05:30:00Z'; // 23:30 on D1 in Regina
const AT_2355 = '2025-01-11T05:55:00Z';
const AT_0005 = '2025-01-11T06:05:00Z'; // 00:05 on D2
const AT_0030 = '2025-01-11T06:30:00Z';

const at = (iso: string): void => {
  vi.setSystemTime(new Date(iso));
};

function datesFrom(first: string, count: number): string[] {
  return Array.from({ length: count }, (_, i) => addCalendarDays(first, i) as string);
}

function hoursOf(date: string): string[] {
  return Array.from({ length: 24 }, (_, h) => `${date}T${String(h).padStart(2, '0')}:00`);
}

/**
 * Degree days of a date, in °C-days over the default base of 10 °C: 1 on
 * Jan 8, 2 on Jan 9, 4 on Jan 10 and so on. Powers of two, not real
 * temperatures, so a total shows which days are in it.
 */
const gddOf = (date: string): number => 2 ** (Number(date.slice(8, 10)) - 8);
const sumGdd = (dates: string[]): number => dates.reduce((sum, d) => sum + gddOf(d), 0);

function temperatures(dates: string[]): Pick<Body, 'daily' | 'daily_units'> {
  return {
    daily_units: { temperature_2m_max: '°C', temperature_2m_min: '°C' },
    daily: {
      time: [...dates],
      temperature_2m_max: dates.map(d => 10 + gddOf(d) + 5),
      temperature_2m_min: dates.map(d => 10 + gddOf(d) - 5),
    },
  };
}

const HOURLY_NAMES = [
  ...SOIL_TEMPERATURE_DEPTHS.map(d => `soil_temperature_${d}`),
  ...SOIL_MOISTURE_LAYERS.map(l => `soil_moisture_${l}`),
];

/** Every soil value is its own, so a wrong cut of one series shows. */
function forecastBody(first: string, timezone: string | undefined, firstDayHours = hoursOf(first)): Body {
  const dates = datesFrom(first, 7);
  const { daily, daily_units } = temperatures(dates);
  const time = [...firstDayHours, ...dates.slice(1).flatMap(hoursOf)];
  return {
    ...(timezone === undefined ? {} : { timezone }),
    daily_units: { ...daily_units, et0_fao_evapotranspiration: 'mm', precipitation_sum: 'mm' },
    daily: {
      ...daily,
      et0_fao_evapotranspiration: dates.map((_, i) => 1 + i),
      precipitation_sum: dates.map((_, i) => 10 * (1 + i)),
    },
    hourly_units: Object.fromEntries(
      HOURLY_NAMES.map(n => [n, n.startsWith('soil_moisture') ? 'm³/m³' : '°C'])
    ),
    hourly: {
      time,
      ...Object.fromEntries(HOURLY_NAMES.map((name, n) => [name, time.map((_, i) => (n + 1) * 1000 + i)])),
    },
  };
}

/** The soil series of a forecast that starts `hours` positions into the first one. */
function expectHoursFrom(forecast: AgriculturalForecast, hours: number): void {
  const expected = (n: number): number[] =>
    Array.from({ length: forecast.hourlyTime.length }, (_, i) => (n + 1) * 1000 + hours + i);
  SOIL_TEMPERATURE_DEPTHS.forEach((depth, n) => {
    expect(forecast.soilTemperatureC[depth]).toEqual(expected(n));
  });
  SOIL_MOISTURE_LAYERS.forEach((layer, n) => {
    expect(forecast.soilMoisture[layer]).toEqual(expected(SOIL_TEMPERATURE_DEPTHS.length + n));
  });
}

describe('dropForecastDates', () => {
  it.each([0, -1, 1.5, NaN])('gives the same object for a count of %s', count => {
    const forecast = parseAgriculturalForecast(forecastBody(D1, REGINA));
    expect(dropForecastDates(forecast, count)).toBe(forecast);
  });

  it.each([1, 2, 6])('removes %s leading dates from every series and leaves the input alone', count => {
    const forecast = parseAgriculturalForecast(forecastBody(D1, REGINA));
    const whole = structuredClone(forecast);
    const cut = dropForecastDates(forecast, count) as AgriculturalForecast;
    expect(forecast).toEqual(whole);
    expect(cut.dates).toEqual(datesFrom(D1, 7).slice(count));
    expect(cut.tMaxC).toEqual(whole.tMaxC.slice(count));
    expect(cut.tMinC).toEqual(whole.tMinC.slice(count));
    expect(cut.et0Mm).toEqual([1, 2, 3, 4, 5, 6, 7].slice(count));
    expect(cut.precipMm).toEqual([10, 20, 30, 40, 50, 60, 70].slice(count));
    expect(cut.hourlyTime).toEqual(datesFrom(D1, 7).slice(count).flatMap(hoursOf));
    expectHoursFrom(cut, count * 24);
    expect(cut.pastDaysDropped).toBe(count);
  });

  it.each([7, 8])('gives undefined for a count of %s: no date is left', count => {
    expect(dropForecastDates(parseAgriculturalForecast(forecastBody(D1, REGINA)), count)).toBeUndefined();
  });

  it.each([
    {
      name: 'a fall-back day (01:00 twice)',
      day: '2024-11-03',
      hours: hoursOf('2024-11-03').flatMap(t => (t.endsWith('T01:00') ? [t, t] : [t])),
      count: 25,
    },
    {
      name: 'a spring-forward day (no 02:00)',
      day: '2024-03-10',
      hours: hoursOf('2024-03-10').filter(t => !t.endsWith('T02:00')),
      count: 23,
    },
  ])('removes exactly the hours of $name', ({ day, hours, count }) => {
    expect(hours).toHaveLength(count);
    const forecast = parseAgriculturalForecast(forecastBody(day, 'America/New_York', hours));
    const cut = dropForecastDates(forecast, 1) as AgriculturalForecast;
    expect(cut.hourlyTime).toEqual(datesFrom(day, 7).slice(1).flatMap(hoursOf));
    expectHoursFrom(cut, count);
  });
});

describe('a stored agricultural forecast after local midnight', () => {
  const originalEnabled = CacheConfig.enabled;
  let service: OpenMeteoService;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    (CacheConfig as { enabled: boolean }).enabled = true;
    service = new OpenMeteoService();
  });

  afterEach(() => {
    (CacheConfig as { enabled: boolean }).enabled = originalEnabled;
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const internals = (): Internals => service as unknown as Internals;
  const read = (): Promise<AgriculturalForecast> => service.getAgriculturalForecast(50, -104);

  function stubForecast(...bodies: Body[]): Get {
    const get: Get = vi.fn();
    for (const data of bodies) get.mockResolvedValueOnce({ data });
    get.mockRejectedValue(new Error('one request too many'));
    internals().forecastClient.get = get;
    return get;
  }

  function onlyEntry(): AgriculturalForecast {
    const entries = [...internals().cache.cache.values()];
    expect(entries).toHaveLength(1);
    return entries[0].value;
  }

  describe('getAgriculturalForecast', () => {
    it('gives the same object before midnight, with one request', async () => {
      const get = stubForecast(forecastBody(D1, REGINA));
      at(AT_2330);
      const first = await read();
      at(AT_2355);
      expect(await read()).toBe(first);
      expect(first).not.toHaveProperty('pastDaysDropped');
      expect(get).toHaveBeenCalledTimes(1);
    });

    it('starts with today after midnight, and keeps the stored forecast whole', async () => {
      const get = stubForecast(forecastBody(D1, REGINA));
      at(AT_2355);
      const whole = structuredClone(await read());
      expect(whole.received).toEqual({ at: Date.parse(AT_2355), timezone: REGINA });
      at(AT_0005);
      const second = await read();
      expect(second.dates).toEqual(datesFrom(D2, 6));
      expectHoursFrom(second, 24);
      expect(second.pastDaysDropped).toBe(1);
      expect(onlyEntry()).toEqual(whole);
      expect(onlyEntry().dates).toHaveLength(7);
      expect(onlyEntry()).not.toHaveProperty('pastDaysDropped');
      at(AT_0030);
      expect(await read()).toEqual(second);
      expect(get).toHaveBeenCalledTimes(1);
    });

    it('returns an answer that was on its way over midnight, and does not store it', async () => {
      const get = stubForecast();
      get.mockImplementationOnce(() => {
        at('2025-01-11T06:00:01Z'); // sent at 23:59:59, received at 00:00:01
        return Promise.resolve({ data: forecastBody(D1, REGINA) });
      });
      get.mockResolvedValueOnce({ data: forecastBody(D2, REGINA) });
      at('2025-01-11T05:59:59Z');
      expect((await read()).dates[0]).toBe(D1);
      expect(internals().cache.cache.size).toBe(0);
      at(AT_0005);
      const fresh = await read();
      expect(fresh.dates).toEqual(datesFrom(D2, 7));
      expect(onlyEntry()).toBe(fresh);
      expect(get).toHaveBeenCalledTimes(2);
    });

    it('never cuts a forecast whose body names no time zone', async () => {
      const get = stubForecast(forecastBody(D1, undefined));
      at(AT_2355);
      const first = await read();
      at(AT_0030);
      expect(await read()).toBe(first);
      expect(get).toHaveBeenCalledTimes(1);
    });

    it('asks again for a stored value with no time of receipt', async () => {
      const get = stubForecast(forecastBody(D1, REGINA), forecastBody(D1, REGINA));
      at(AT_2330);
      await read();
      delete onlyEntry().received;
      const again = await read();
      expect(get).toHaveBeenCalledTimes(2);
      expect(onlyEntry()).toBe(again);
    });

    it('asks again when no day is left', async () => {
      const get = stubForecast(forecastBody(D1, REGINA), forecastBody('2025-01-17', REGINA));
      at(AT_2355);
      await read();
      (onlyEntry().received as { at: number }).at -= 6 * 86_400_000; // seven midnights, inside the entry's lifetime
      at(AT_0005);
      expect((await read()).dates[0]).toBe('2025-01-17');
      expect(get).toHaveBeenCalledTimes(2);
    });

    it.each([
      [REGINA, AT_2355, AT_0005],
      ['Asia/Tokyo', '2025-01-10T14:55:00Z', '2025-01-10T15:05:00Z'],
      ['Asia/Kolkata', '2025-01-10T18:25:00Z', '2025-01-10T18:35:00Z'],
    ])('counts the midnight of the forecast place: %s', async (zone, before, after) => {
      const get = stubForecast(forecastBody(D1, zone));
      at(before);
      expect((await read()).dates[0]).toBe(D1);
      at(after);
      expect((await read()).dates).toEqual(datesFrom(D2, 6));
      expect(get).toHaveBeenCalledTimes(1);
    });
  });

  describe('get_agricultural_weather', () => {
    /** Answers any archive range with the same degree days per date as the forecast. */
    function stubArchive(): Get {
      const get: Get = vi.fn((_url, { params }) => {
        const start = String(params['start_date']);
        const end = String(params['end_date']);
        const dates = datesFrom(start, 60);
        return Promise.resolve({ data: temperatures(dates.slice(0, dates.indexOf(end) + 1)) });
      });
      internals().client.get = get;
      return get;
    }

    const ranges = (get: Get): unknown[][] =>
      get.mock.calls.map(([, { params }]) => [params['start_date'], params['end_date']]);

    async function report(startDate?: string): Promise<string> {
      const result = await handleGetAgriculturalWeather(
        { latitude: 50, longitude: -104, units: 'metric', ...(startDate ? { start_date: startDate } : {}) },
        service,
        {} as LocationStore,
        {} as GeocodingService
      );
      expect(result).not.toHaveProperty('isError');
      return result.content[0].text;
    }

    const seasonLines = (text: string): string[] =>
      text.split('\n').filter(l => /^- \*\*(Next|Since|Projected)/.test(l));

    it('counts each day of the season once when the start is before the day that ended', async () => {
      const forecast = stubForecast(forecastBody(D1, REGINA));
      const archive = stubArchive();
      // Jan 8 to Jan 16, each day once.
      const season = 1 + 2 + 4 + 8 + 16 + 32 + 64 + 128 + 256;
      at(AT_2330);
      expect(seasonLines(await report('2025-01-08'))).toEqual([
        `- **Next 7 days:** ${season - 1 - 2} °C-days (7 of 7 days).`,
        '- **Since Jan 8 (through Jan 9, Open-Meteo archive):** 3 °C-days (2 of 2 days).',
        `- **Projected through Jan 16:** ${season} °C-days.`,
      ]);
      at(AT_0030);
      expect(seasonLines(await report('2025-01-08'))).toEqual([
        `- **Next 6 days:** ${season - 1 - 2 - 4} °C-days (6 of 6 days).`,
        '- **Since Jan 8 (through Jan 10, Open-Meteo archive):** 7 °C-days (3 of 3 days).',
        `- **Projected through Jan 16:** ${season} °C-days.`,
      ]);
      expect(ranges(archive)).toEqual([['2025-01-08', '2025-01-09'], ['2025-01-08', D1]]);
      expect(forecast).toHaveBeenCalledTimes(1);
    });

    it('reads one archive day when the start is the day that ended', async () => {
      stubForecast(forecastBody(D1, REGINA));
      const archive = stubArchive();
      const total = sumGdd(datesFrom(D1, 7));
      at(AT_2330);
      expect(seasonLines(await report(D1))).toEqual([
        `- **Next 7 days:** ${total} °C-days (7 of 7 days).`,
        `- **Since Jan 10 (forecast days only):** ${total} °C-days through Jan 16 (7 of 7 days).`,
      ]);
      expect(archive).not.toHaveBeenCalled();
      at(AT_0030);
      expect(seasonLines(await report(D1))).toEqual([
        `- **Next 6 days:** ${total - 4} °C-days (6 of 6 days).`,
        '- **Since Jan 10 (through Jan 10, Open-Meteo archive):** 4 °C-days (1 of 1 days).',
        `- **Projected through Jan 16:** ${total} °C-days.`,
      ]);
      expect(ranges(archive)).toEqual([[D1, D1]]);
    });

    it('keeps the total and asks no archive when the start is after the day that ended', async () => {
      stubForecast(forecastBody(D1, REGINA));
      const archive = stubArchive();
      const line = `- **Since Jan 11 (forecast days only):** ${sumGdd(datesFrom(D2, 6))} °C-days through Jan 16 (6 of 6 days).`;
      at(AT_2330);
      expect(seasonLines(await report(D2))[1]).toBe(line);
      at(AT_0030);
      expect(seasonLines(await report(D2))[1]).toBe(line);
      expect(archive).not.toHaveBeenCalled();
    });

    it('names the 6-day total when the archive fails', async () => {
      stubForecast(forecastBody(D1, REGINA));
      const archive: Get = vi.fn().mockRejectedValue(new Error('archive down'));
      internals().client.get = archive;
      at(AT_2330);
      await report();
      at(AT_0030);
      expect(seasonLines(await report('2025-01-08'))[1]).toBe(
        '- **Since Jan 8:** could not be retrieved from the Open-Meteo archive; the 6-day total above still stands.'
      );
      expect(archive).toHaveBeenCalled();
    });

    it('says that the forecast is short, and counts the days that are left', async () => {
      stubForecast(forecastBody(D1, REGINA));
      at(AT_2330);
      const before = await report();
      expect(before).toContain('not measured in the field; next 7 days.*\n\n## Daily\n');
      expect(before).toContain('| **7-day total** |');
      at(AT_0030);
      const text = await report();
      expect(text.slice(0, text.indexOf('\n\n## Growing Degree Days'))).toBe(
        [
          '# Agricultural Weather',
          '',
          '*Modelled by DWD ICON via Open-Meteo for the grid cell at this point, not measured in the field; next 6 days.*',
          '',
          '*This forecast was loaded before midnight local time, so it covers 6 of the 7 days requested.*',
          '',
          '## Daily',
          '',
          '| Date | GDD (°C-days) | ET0 (mm) | Precipitation (mm) |',
          '|---|---|---|---|',
          '| Sat Jan 11 | 8.0 | 2.0 | 20.0 |',
          '| Sun Jan 12 | 16.0 | 3.0 | 30.0 |',
          '| Mon Jan 13 | 32.0 | 4.0 | 40.0 |',
          '| Tue Jan 14 | 64.0 | 5.0 | 50.0 |',
          '| Wed Jan 15 | 128.0 | 6.0 | 60.0 |',
          '| Thu Jan 16 | 256.0 | 7.0 | 70.0 |',
          '| **6-day total** | 504 | 27.0 | 270.0 |',
        ].join('\n')
      );
      expect(text).toContain('\n- **Next 6 days:** 504 °C-days (6 of 6 days).\n');
      expect(text).not.toContain('7-day');
      expect(text).not.toContain('Fri Jan 10');
    });
  });
});
