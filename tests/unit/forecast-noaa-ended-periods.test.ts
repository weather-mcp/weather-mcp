/**
 * A stored NOAA forecast starts at the running period, not at the hours that are over.
 *
 * The real `NOAAService` and its cache run behind a mocked axios seam, a fresh service for each test (G166).
 * Only `Date` is faked; it moves the cache clock too. The whole-answer literals were captured from v1.119.0,
 * with a 24-hour clock, because the space before PM depends on the Node version (G365).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));
vi.mock('axios', async importOriginal => {
  const actual = await importOriginal<typeof import('axios')>();
  return {
    ...actual,
    default: {
      ...actual.default,
      create: vi.fn(() => ({ get: mockGet, interceptors: { response: { use: vi.fn() } } })),
    },
  };
});

import { NOAAService } from '../../src/services/noaa.js';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { logger } from '../../src/utils/logger.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';

const BIRMINGHAM = { latitude: 33.52, longitude: -86.81 };
const HOUR = 3_600_000;
const SOURCE = '*Data source: NOAA National Weather Service (US)*';
const EMPTY = 'NOAA returned no forecast periods for this location.';

type Fields = Record<string, unknown>;

/** An instant as NWS writes it, with the offset of the place. */
const iso = (ms: number, offsetHours = -6): string =>
  `${new Date(ms + offsetHours * HOUR).toISOString().slice(0, 19)}-0${-offsetHours}:00`;

const base = (index: number): Fields => ({
  number: index + 1,
  temperature: 40 + index,
  temperatureUnit: 'F',
  temperatureTrend: null,
  probabilityOfPrecipitation: { unitCode: 'wmoUnit:percent', value: 10 },
  windSpeed: '5 mph',
  windDirection: 'N',
  icon: '',
});

/** 20:00 on 26 December at the place. */
const EIGHT_PM = Date.UTC(2026, 11, 27, 2);
/** `count` hours from `startMs`; each has its own temperature text. */
const hours = (count: number, startMs = EIGHT_PM, offset: (ms: number) => number = () => -6): Fields[] =>
  Array.from({ length: count }, (_, i) => {
    const start = startMs + i * HOUR;
    return {
      ...base(i), temperature: i % 100, name: '', isDaytime: true, shortForecast: `Hour ${i}`, detailedForecast: '',
      startTime: iso(start, offset(start)), endTime: iso(start + HOUR, offset(start + HOUR)),
    };
  });

/** 06:00 on 26 December at the place: `Today` ends at 18:00. */
const SIX_AM = Date.UTC(2026, 11, 26, 12);
const DAY_NAMES = ['Today', 'Tonight', 'Sunday', 'Sunday Night', 'Monday', 'Monday Night', 'Tuesday', 'Tuesday Night',
  'Wednesday', 'Wednesday Night', 'Thursday', 'Thursday Night', 'Friday', 'Friday Night'];
const halfDays = (count: number): Fields[] =>
  Array.from({ length: count }, (_, i) => ({
    ...base(i), name: DAY_NAMES[i], isDaytime: i % 2 === 0, shortForecast: 'Cloudy', detailedForecast: `${DAY_NAMES[i]} text.`,
    startTime: iso(SIX_AM + i * 12 * HOUR), endTime: iso(SIX_AM + (i + 1) * 12 * HOUR),
  }));

const POINT = { properties: { gridId: 'BMX', gridX: 59, gridY: 85, timeZone: 'America/Chicago' } };
const forecastBody = (periods: unknown[]) => ({
  properties: { units: 'us', updateTime: '2026-12-26T19:00:00-06:00', elevation: { unitCode: 'wmoUnit:m', value: 200 }, periods },
});

function serve(periods: unknown[], gridpoint: Fields = {}): void {
  mockGet.mockImplementation((url: string) => {
    if (url.includes('/points/')) return Promise.resolve({ data: POINT });
    if (url.includes('/forecast')) return Promise.resolve({ data: forecastBody(periods) });
    if (url.includes('/gridpoints/')) return Promise.resolve({ data: { properties: gridpoint } });
    return Promise.reject(new Error(`unrouted ${url}`));
  });
}
/** Requests for the forecast itself; the gridpoint and the banner make their own. */
const forecastRequests = (): number => mockGet.mock.calls.filter(([url]) => String(url).includes('/forecast')).length;

const openMeteo = () => ({
  getForecast: vi.fn().mockResolvedValue({
    latitude: 33.52, longitude: -86.81, generationtime_ms: 0.1, utc_offset_seconds: -21600, timezone: 'America/Chicago',
    timezone_abbreviation: 'CST', elevation: 200,
    daily: { time: ['2026-12-26', '2026-12-27'], temperature_2m_max: [48, 47], temperature_2m_min: [39, 38] },
  }),
  // Normals are stored in °F and inches.
  getClimateNormals: vi.fn().mockResolvedValue({ tempHigh: 30, tempLow: 30, precipitation: 0.1, source: 'Open-Meteo', month: 12, day: 26 }),
  getWeatherDescription: vi.fn(() => 'TESTWX'),
});

interface Call {
  om?: ReturnType<typeof openMeteo>;
  thermal?: boolean;
}
async function ask(noaa: NOAAService, args: Fields, { om = openMeteo(), thermal }: Call = {}): Promise<string> {
  const result = await handleGetForecast(
    { ...BIRMINGHAM, source: 'noaa', time_format: '24h', ...args },
    noaa,
    om as unknown as OpenMeteoService,
    {} as LocationStore,
    {} as GeocodingService,
    { isAvailable: () => false } as unknown as NCEIService,
    undefined, undefined, undefined, undefined, thermal, undefined,
    true // the period amounts, as the dispatch passes it
  );
  return result.content.map(c => c.text).join('\n');
}
const service = (): NOAAService => new NOAAService({ maxRetries: 0 });
const headings = (text: string): string[] => text.split('\n').filter(line => line.startsWith('## ')).map(line => line.slice(3));
const at = (utc: string): void => {
  vi.setSystemTime(new Date(utc));
};
/** The text of one period's block. */
const block = (text: string, name: string): string => {
  const rest = text.slice(text.indexOf(`## ${name}\n`) + name.length + 4);
  return rest.slice(0, rest.search(/\n## |\n---\n/));
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  mockGet.mockReset();
  vi.spyOn(logger, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a stored NOAA forecast starts at the running period', () => {
  it.each(['summary', 'standard', 'full'])('1. hourly, one day, detail %s: asked again two hours later', async detail => {
    serve(hours(156));
    const noaa = service();
    const args = { granularity: 'hourly', days: 1, detail };
    at('2026-12-27T02:08:00Z'); // 20:08 at the place
    const first = headings(await ask(noaa, args));
    at('2026-12-27T04:03:00Z'); // 22:03
    const text = await ask(noaa, args);
    const second = headings(text);
    expect(forecastRequests()).toBe(1);
    expect(first[0]).toBe('Dec 26, 2026, 20:00');
    expect(second[0]).toBe('Dec 26, 2026, 22:00');
    expect(second).toHaveLength(first.length);
    expect(second).toHaveLength(24);
    expect(second[23]).toBe('Dec 27, 2026, 21:00');
    expect(text).toContain('**Showing:** 24 hours\n');
  });

  it('1b. the heading in the 12-hour clock', async () => {
    serve(hours(156));
    at('2026-12-27T04:03:00Z');
    const text = await ask(service(), { granularity: 'hourly', days: 1, time_format: '12h' });
    expect(headings(text)[0]).toMatch(/^Dec 26, 2026, 10:00[\s\u202f]PM$/);
  });

  it('2. hourly, seven days: the horizon counts what NOAA published, the cap note what is still ahead', async () => {
    serve(hours(156));
    const noaa = service();
    at('2026-12-27T04:03:00Z');
    const full = await ask(noaa, { granularity: 'hourly', days: 7, detail: 'full' });
    expect(headings(full)).toHaveLength(154);
    expect(full).toContain('*NOAA publishes 156 hours (about 6.5 days) of hourly forecast; showing 154 of the 168 hours requested.');
    const standard = await ask(noaa, { granularity: 'hourly', days: 7 });
    expect(standard).toContain('*NOAA publishes 156 hours (about 6.5 days) of hourly forecast; showing 48 of the 168 hours requested.');
    expect(standard).toContain('Use detail="full" for all 154 hours still ahead.*');
    at('2026-12-27T02:08:00Z'); // no hour has ended
    expect(await ask(noaa, { granularity: 'hourly', days: 7 })).toContain('Use detail="full" for all 156 hours NOAA published.*');
  });

  it('2c. an entry that `full` leaves out is named in the cap note after an hour turn too', async () => {
    const list = hours(100);
    list[60] = { number: 61 };
    serve(list);
    at('2026-12-27T04:03:00Z');
    const noaa = service();
    expect(headings(await ask(noaa, { granularity: 'hourly', days: 7, detail: 'full' }))).toHaveLength(97);
    expect(await ask(noaa, { granularity: 'hourly', days: 7 })).toContain('Use detail="full" for 97 of the 98 hours still ahead.*');
  });

  it('2d. an hour that ended is not promised when NOAA published as many hours as were asked for', async () => {
    serve(hours(72));
    at('2026-12-27T04:03:00Z');
    const text = await ask(service(), { granularity: 'hourly', days: 3 });
    expect(text).not.toContain('NOAA publishes');
    expect(text).toContain('Use detail="full" for all 70 hours still ahead.*');
  });

  it('2b. no cap note when `full` would list no more hours', async () => {
    serve(hours(49)); // 47 are left, and `standard` shows 48
    at('2026-12-27T04:03:00Z');
    const text = await ask(service(), { granularity: 'hourly', days: 7 });
    expect(headings(text)).toHaveLength(47);
    expect(text).not.toContain('Hourly output capped');
  });

  it('3. daily, one day, in the evening: tonight and tomorrow, each with its own rain', async () => {
    const mm = (index: number, value: number) => ({ validTime: `${iso(SIX_AM + index * 12 * HOUR)}/PT12H`, value });
    serve(halfDays(14), {
      quantitativePrecipitation: { uom: 'wmoUnit:mm', values: [mm(0, 25.4), mm(1, 50.8), mm(2, 76.2), mm(3, 0)] },
    });
    at('2026-12-27T01:45:00Z'); // 19:45
    const text = await ask(service(), { days: 1 });
    expect(headings(text)).toEqual(['Tonight', 'Sunday']);
    expect(text).toContain('**Showing:** 2 periods\n');
    expect(block(text, 'Tonight')).toContain('**Precipitation:** 2.00 in\n');
    expect(block(text, 'Sunday')).toContain('**Precipitation:** 3.00 in\n');
  });

  it('3b. the heat line stands under the period of its own date', async () => {
    const hot = halfDays(14).map((period, i) => ({ ...period, temperature: i % 2 === 0 ? 108 : 65 }));
    const degrees = (index: number, value: number) => ({ validTime: `${iso(Date.UTC(2026, 11, 26 + index, 6))}/P1D`, value });
    serve(hot, {
      wetBulbGlobeTemperature: { uom: 'wmoUnit:degC', values: [degrees(0, 33), degrees(1, 35)] },
    });
    const noaa = service();
    at('2026-12-27T01:45:00Z');
    const text = await ask(noaa, { days: 1 }, { thermal: true });
    expect(headings(text)).toEqual(['Tonight', 'Sunday']);
    expect(block(text, 'Sunday')).toMatch(/WBGT\D*95/); // 35 °C, the value of Sunday's own date
    expect(block(text, 'Tonight')).not.toMatch(/WBGT\D*95/);
  });

  it('4. daily, seven days, in the evening: 13 periods, and no line says that NOAA publishes less', async () => {
    serve(halfDays(14));
    const noaa = service();
    at('2026-12-27T01:45:00Z');
    const text = await ask(noaa, {});
    expect(headings(text)).toEqual(DAY_NAMES.slice(1));
    expect(text).not.toContain('NOAA publishes a');
    expect(await ask(noaa, { days: 10 })).toContain(
      '*NOAA publishes a 7-day forecast; showing 6 of the 10 days requested. For a longer horizon use source: "openmeteo".*'
    );
  });

  it('4b. with nothing over, or only a night over, the line has its old words', async () => {
    serve(halfDays(14));
    at('2026-12-26T23:30:00Z'); // 17:30, `Today` still runs
    const old = '*NOAA publishes a 7-day forecast; showing all 7 of the 10 days requested.';
    expect(await ask(service(), { days: 10 })).toContain(old);
    serve([{ ...halfDays(1)[0], name: 'Overnight', isDaytime: false, startTime: iso(SIX_AM - 4 * HOUR), endTime: iso(SIX_AM) }, ...halfDays(14)]);
    at('2026-12-26T12:30:00Z');
    const text = await ask(service(), { days: 10 });
    expect(headings(text)[0]).toBe('Today');
    expect(text).toContain(old);
  });

  it('5. the night of the clock change: the second 1 AM hour is the first row', async () => {
    const back = Date.UTC(2026, 10, 1, 7); // 02:00 CDT becomes 01:00 CST
    serve(hours(156, Date.UTC(2026, 10, 1, 5), ms => (ms < back ? -5 : -6)));
    at('2026-11-01T07:20:00Z');
    const text = await ask(service(), { granularity: 'hourly', days: 1 });
    expect(headings(text).slice(0, 2)).toEqual(['Nov 1, 2026, 01:00', 'Nov 1, 2026, 02:00']);
    expect(block(text, 'Nov 1, 2026, 01:00')).toContain('**Forecast:** Hour 2');
  });

  it('6. the normals: no high of the day that is over, and the low of tonight', async () => {
    serve(halfDays(14));
    const noaa = service();
    at('2026-12-26T23:30:00Z'); // 17:30: the day still runs
    const before = await ask(noaa, { include_normals: true });
    expect(before).toContain('**High Departure:** +10°F');
    expect(before).toContain('**Low Departure:** +11°F');
    at('2026-12-27T01:15:00Z');
    const after = await ask(noaa, { include_normals: true });
    expect(forecastRequests()).toBe(1);
    expect(after).toContain('**Low Departure:** +11°F');
    expect(after).not.toContain('**High Departure:**');
  });

  it('7. get_weather_summary starts at the same period', async () => {
    serve(halfDays(14));
    at('2026-12-27T01:45:00Z');
    const noaa = service();
    const result = await handleGetWeatherSummary(
      { ...BIRMINGHAM, source: 'noaa', include: ['forecast'], days: 1 },
      noaa,
      openMeteo() as unknown as OpenMeteoService,
      { isAvailable: () => false } as unknown as NCEIService,
      {} as LocationStore,
      {} as GeocodingService
    );
    const text = result.content.map(c => c.text).join('\n');
    // The names of the periods, at whatever heading level the summary gives them
    const names = text.split('\n').map(line => line.replace(/^#+ /, '')).filter(line => DAY_NAMES.includes(line));
    expect(names).toEqual(['Tonight', 'Sunday']);
    expect(headings(await ask(noaa, { days: 1 }))).toEqual(['Tonight', 'Sunday']);
  });

  const DAILY_LITERAL = [
    '# Weather Forecast (Daily)',
    '',
    '**Location:** 33.5200, -86.8100',
    '**Elevation:** 656ft',
    '**Timezone:** America/Chicago',
    '**Updated:** Dec 26, 2026, 19:00',
    '**Showing:** 2 periods',
    '',
    '## Today',
    '**Temperature:** 40°F',
    '**Precipitation Chance:** 10%',
    '**Wind:** 5 mph N',
    '**Forecast:** Cloudy',
    '',
    'Today text.',
    '',
    '## Tonight',
    '**Temperature:** 41°F',
    '**Precipitation Chance:** 10%',
    '**Wind:** 5 mph N',
    '**Forecast:** Cloudy',
    '',
    'Tonight text.',
    '',
    '---',
    '*Data source: NOAA National Weather Service (US)*',
    '',
  ].join('\n');
  const HOURLY_LITERAL = [
    '# Weather Forecast (Hourly)',
    '',
    '**Location:** 33.5200, -86.8100',
    '**Elevation:** 656ft',
    '**Timezone:** America/Chicago',
    '**Updated:** Dec 26, 2026, 19:00',
    '**Showing:** 2 hours',
    '',
    `*NOAA's hourly forecast is a human-adjusted grid product: its precipitation probability is a chance over the whole grid box, republished on the forecaster's cadence rather than the model's. For a faster-cadence model view use source: "openmeteo".*`,
    '',
    '*NOAA publishes 2 hours (about 0.1 days) of hourly forecast; showing 2 of the 24 hours requested. For a longer horizon use source: "openmeteo".*',
    '',
    '## Dec 26, 2026, 20:00',
    '**Temperature:** 0°F',
    '**Precipitation Chance:** 10%',
    '**Wind:** 5 mph N',
    '**Forecast:** Hour 0',
    '',
    '## Dec 26, 2026, 21:00',
    '**Temperature:** 1°F',
    '**Precipitation Chance:** 10%',
    '**Wind:** 5 mph N',
    '**Forecast:** Hour 1',
    '',
    '---',
    '*Data source: NOAA National Weather Service (US)*',
    '',
  ].join('\n');

  it.each([
    ['8. all have ended', '2027-01-20T00:00:00Z'],
    ['10. none has ended', '2026-12-26T13:00:00Z'],
  ])('%s: the whole answer of v1.119.0', async (_name, now) => {
    at(now);
    serve(halfDays(2));
    expect(await ask(service(), { days: 1 })).toBe(DAILY_LITERAL);
    serve(hours(2));
    expect(await ask(service(), { days: 1, granularity: 'hourly' })).toBe(HOURLY_LITERAL);
  });

  describe('9. only the period that is over held a value', () => {
    // The service keeps a body that has one temperature with its unit.
    const [today, tonight] = halfDays(2) as [Fields, Fields];
    const blank = { name: tonight.name, startTime: tonight.startTime, endTime: tonight.endTime, isDaytime: false };
    const rain = (value: number): Fields => ({
      quantitativePrecipitation: { uom: 'wmoUnit:mm', values: [{ validTime: `${String(tonight.startTime)}/PT12H`, value }] },
    });
    beforeEach(() => at('2026-12-27T01:45:00Z'));

    it('no rain either: the forecast is empty, and another source answers on auto', async () => {
      serve([today, blank], rain(0));
      await expect(ask(service(), { days: 1 })).rejects.toThrow(EMPTY);
      const om = openMeteo();
      const text = await ask(service(), { days: 1, source: 'auto' }, { om });
      expect(om.getForecast).toHaveBeenCalled();
      expect(text).not.toContain(SOURCE);
    });

    it('rain in the period that is left: the answer stays with NOAA', async () => {
      serve([today, blank], rain(5));
      const om = openMeteo();
      const text = await ask(service(), { days: 1, source: 'auto' }, { om });
      expect(text).toContain(SOURCE);
      expect(headings(text)).toEqual(['Tonight']);
      expect(block(text, 'Tonight')).toContain('**Precipitation:** 0.20 in');
      expect(om.getForecast).not.toHaveBeenCalled();
    });
  });
});
