/**
 * The snow and freezing level block of the Open-Meteo hourly forecast, through the handler. The clock is 14:20
 * in Regina, so the first row is index 14. A series that is absent is stated at the call (G95).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { CacheConfig } from '../../src/config/cache.js';
import { textOf } from '../helpers/toolResult.js';

const NONE = {} as never;
const HEADER = '**Snow and freezing level by day:**\n';
const NOTE =
  '*Values of the forecast model for its grid cell. Snow depth and freezing level change fast with height. ' +
  'A day or a part with no line has no usable value here or is outside the limits this server sets, ' +
  'so a missing line does not mean no snow.*\n\n';
const SAT = '- **Saturday, January 10:** ';
const SUN = '- **Sunday, January 11:** ';
const MON = '- **Monday, January 12:** ';

type Values = (number | null)[];
interface Body {
  elevation?: number;
  timezone: string;
  hourly_units?: Record<string, string>;
  daily: Record<string, (string | number)[]>;
  hourly: Record<string, (string | number | null)[]>;
}

const METRES = { snow_depth: 'm', freezing_level_height: 'm', snowfall_height: 'm' };

/** Each day of `days` holds one value of each series, so a day read from the wrong hours shows. */
function body(days: number, more: { snow?: Values; level?: Values; snowLine?: Values }): Body {
  const time = Array.from({ length: days * 24 }, (_, i) => new Date(Date.UTC(2026, 0, 10, i)).toISOString().slice(0, 16));
  const byDay = (values: Values): Values => time.map((_, i) => values[Math.floor(i / 24)]);
  return {
    elevation: 500,
    timezone: 'America/Regina',
    hourly_units: METRES,
    daily: { time: [...new Set(time.map(t => t.slice(0, 10)))], temperature_2m_max: Array<number>(days).fill(20) },
    hourly: {
      time,
      temperature_2m: time.map(() => 20),
      ...(more.snow ? { snow_depth: byDay(more.snow) } : {}),
      ...(more.level ? { freezing_level_height: byDay(more.level) } : {}),
      ...(more.snowLine ? { snowfall_height: byDay(more.snowLine) } : {})
    }
  };
}

async function forecast(service: unknown, args: Record<string, unknown>, thermal?: boolean): Promise<string> {
  const result = await handleGetForecast(
    { latitude: 50.4452, longitude: -104.6189, granularity: 'hourly', source: 'openmeteo', units: 'metric', ...args },
    NONE, service as OpenMeteoService, NONE, NONE,
    undefined, undefined, undefined, undefined, undefined, thermal
  );
  return textOf(result).replace(/[\u202F\u00A0]/g, ' ');
}
const ask = (answer: unknown, args: Record<string, unknown>, more: object = {}, thermal?: boolean): Promise<string> =>
  forecast({ getForecast: vi.fn().mockResolvedValue(answer), getWeatherDescription: () => 'WX', ...more }, args, thermal);

/** The block's day lines; none when there is no block. */
const lines = (text: string): string[] => text.match(/^- \*\*\w+day, \w+ \d+:\*\* .*$/gm) ?? [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-01-10T20:20:00Z'));
});
afterEach(() => vi.useRealTimers());

const LAST_ROW = '## Jan 10, 2026, 23:00\n**Temperature:** 20°C\n\n';
const BLOCK = `${HEADER}${SAT}snow on the ground 30 cm · freezing level 900 m above sea level, any precipitation falls as snow above 700 m\n\n${NOTE}`;

it('stands between the last row and the footer', async () => {
  const text = await ask(body(1, { snow: [0.3], level: [900], snowLine: [700] }), { days: 1 });
  expect(text).toContain(`${LAST_ROW}${BLOCK}---\n`);
});

it('stands above the heat and cold block', async () => {
  const answer = body(1, { snow: [0.3], level: [900], snowLine: [700] });
  answer.daily = { ...answer.daily, temperature_2m_min: [-40], temperature_2m_max: [-30] };
  const time = answer.hourly['time'];
  const hours = {
    timezone: 'America/Regina',
    hourly: {
      time, temperature_2m: time.map(() => -30), relative_humidity_2m: time.map(() => 70),
      wind_speed_10m: time.map(() => 20), is_day: time.map(() => 0), cloud_cover: time.map(() => 10)
    }
  };
  const text = await ask(answer, { days: 1 }, { getThermalStressHours: vi.fn().mockResolvedValue(hours) }, true);
  expect(text).toContain(`${LAST_ROW}${BLOCK}**Heat and cold stress by day`);
});

it('counts today from the first row', async () => {
  const answer = body(1, { snow: [0.3], level: [900] });
  answer.hourly['snow_depth'][13] = 2;
  answer.hourly['freezing_level_height'][13] = 100;
  expect(lines(await ask(answer, { days: 1 }))).toEqual([`${SAT}snow on the ground 30 cm · freezing level 900 m above sea level`]);
  const cold = await ask(body(1, { level: [100] }), { days: 1 });
  expect(lines(cold)).toEqual([`${SAT}freezing level at or below the ground for the rest of the day`]);
});

it('covers every requested day at any detail', async () => {
  const text = await ask(body(3, { snow: [0.3, 0.4, 0.5] }), { days: 3, detail: 'summary' });
  expect(text.match(/^## /gm)).toHaveLength(24);
  expect(lines(text)).toEqual([`${SAT}snow on the ground 30 cm`, `${SUN}snow on the ground 40 cm`, `${MON}snow on the ground 50 cm`]);
});

it('has one row and one line late in the evening', async () => {
  vi.setSystemTime(new Date('2026-01-11T05:40:00Z'));
  const text = await ask(body(1, { snow: [0.3] }), { days: 1 });
  expect(text.match(/^## /gm)).toHaveLength(1);
  expect(lines(text)).toEqual([`${SAT}snow on the ground 30 cm`]);
});

describe('units', () => {
  const answer = body(1, { snow: [0.3], level: [900] });
  it.each<[string, Record<string, unknown>, string]>([
    ['imperial', { units: 'imperial' }, 'snow on the ground 12 in · freezing level 3,000 ft above sea level'],
    ['metric', {}, 'snow on the ground 30 cm · freezing level 900 m above sea level'],
    ['precipitation alone', { precipitation_unit: 'inch' }, 'snow on the ground 12 in · freezing level 900 m above sea level'],
    ['distance alone', { distance_unit: 'mi' }, 'snow on the ground 30 cm · freezing level 3,000 ft above sea level']
  ])('%s', async (_name, args, text) => {
    expect(lines(await ask(answer, { days: 1, ...args }))).toEqual([SAT + text]);
  });

  it('come from the answer, not from the reader', async () => {
    const feet = { ...body(1, { snow: [1], level: [3000] }), hourly_units: { snow_depth: 'ft', freezing_level_height: 'ft' } };
    expect(lines(await ask(feet, { days: 1 }))).toEqual([`${SAT}snow on the ground 30 cm · freezing level 900 m above sea level`]);
  });
});

describe('a field that is absent', () => {
  it('no units: no block', async () => {
    const answer = body(1, { snow: [0.3], level: [900] });
    delete answer.hourly_units;
    expect(await ask(answer, { days: 1 })).toContain(`${LAST_ROW}---\n`);
  });

  it('no elevation: the snow part only', async () => {
    const answer = body(1, { snow: [0.3], level: [900] });
    delete answer.elevation;
    expect(lines(await ask(answer, { days: 1 }))).toEqual([`${SAT}snow on the ground 30 cm`]);
  });

  it('none of the series, and a daily forecast that has them: no block', async () => {
    expect(await ask(body(1, {}), { days: 1 })).toContain(`${LAST_ROW}---\n`);
    const daily = await ask(body(1, { snow: [0.3], level: [900] }), { days: 1, granularity: 'daily' });
    expect(daily).toContain('**Temperature:** High 20°C');
    expect(daily).not.toContain('now');
  });
});

it('one stored body gives a new range for today as the hour moves', async () => {
  const enabled = CacheConfig.enabled;
  (CacheConfig as { enabled: boolean }).enabled = true;
  try {
    const answer = body(1, { snow: [0.3] });
    answer.hourly['snow_depth'][14] = 0.5;
    const service = new OpenMeteoService();
    const get = vi.fn().mockResolvedValue({ data: answer });
    (service as unknown as { forecastClient: { get: unknown } }).forecastClient.get = get;
    expect(lines(await forecast(service, { days: 1 }))).toEqual([`${SAT}snow on the ground 30 to 50 cm`]);
    vi.setSystemTime(new Date('2026-01-10T21:20:00Z'));
    expect(lines(await forecast(service, { days: 1 }))).toEqual([`${SAT}snow on the ground 30 cm`]);
    expect(get).toHaveBeenCalledTimes(1);
  } finally {
    (CacheConfig as { enabled: boolean }).enabled = enabled;
  }
});
