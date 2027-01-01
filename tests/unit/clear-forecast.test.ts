/**
 * Forecast answers that could mislead: today's values late in the day, models that differ on rain or snow, rain far
 * below freezing in the other views, and the last hour of a list over the autumn clock change. Only `Date` is faked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toolConfig } from '../../src/config/tools.js';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { COMPARISON_MODELS } from '../../src/utils/modelComparison.js';
import { endsBeforeLocalMidnight } from '../../src/utils/answerClock.js';
import { dailyDates, hourlyBlock } from '../helpers/oneOffsetAnswer.js';
import { textOf } from '../helpers/toolResult.js';

const NONE = {} as never;
const POINT = { latitude: -3.0674, longitude: 37.3556 };
const at = (now: string): void => { vi.setSystemTime(Date.parse(now)); };
const describeCode = (code: number): string => `WX-${code}`;
type Service = Record<string, unknown>;
const ask = async (service: Service, args: Record<string, unknown>): Promise<string> => textOf(await handleGetForecast(
  { ...POINT, source: 'openmeteo', units: 'metric', ...args }, NONE, { getWeatherDescription: describeCode, ...service } as never, NONE, NONE));

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const daily = (from: number, days: number): Record<string, unknown> => {
  const time = Array.from({ length: days }, (_, i) => `2027-01-${String(from + i).padStart(2, '0')}`);
  return { time, temperature_2m_max: time.map(date => Number(date.slice(8))), temperature_2m_min: time.map(() => 0) };
};
const list = (from: number, days: number, zone = 'Africa/Nairobi', offset = 10800): Service => ({
  getForecast: async () => ({ elevation: 5, timezone: zone, utc_offset_seconds: offset, daily: daily(from, days) })
});

describe('today in the daily list, late in the day', () => {
  const LINE = '*These values are for the whole day, and part of it is over. For the hours ahead, use `get_forecast` with `granularity: "hourly"`.*\n';

  it.each<[string, string, string, number]>([
    ['Nairobi', '2027-01-10T15:00:00Z', 'Africa/Nairobi', 10800],
    ['Delhi', '2027-01-10T12:30:00Z', 'Asia/Kolkata', 19800],
    ['Denver', '2027-01-11T01:00:00Z', 'America/Denver', -25200]
  ])('%s: from 18:00 on, under the heading of today only', async (_name, sixPm, zone, offset) => {
    at(sixPm);
    const text = await ask(list(10, 3, zone, offset), { days: 3 });
    expect(text).toContain(`## Sunday, January 10\n${LINE}**Temperature:** High 10°C`);
    expect(text.split(LINE)).toHaveLength(2);
    at(new Date(Date.parse(sixPm) - 1).toISOString());
    expect(await ask(list(10, 3, zone, offset), { days: 3 })).toBe(text.replace(LINE, ''));
  });

  it('names no tool that is off', async () => {
    vi.spyOn(toolConfig, 'isEnabled').mockReturnValue(false);
    at('2027-01-10T18:00:00Z');
    expect(await ask(list(10, 1), { days: 1 })).toContain('\n*These values are for the whole day, and part of it is over.*\n');
  });
});

/** One day; `codes`, `sums` and `highs` are for the five compared models. The blend has snow and the first high. */
const models = (codes: (number | null)[], sums: (number | null)[], highs: (number | null)[], blend: { code?: number; high?: number } = {}): Service => ({
  getModelComparison: async () => ({
    timezone: 'Africa/Nairobi', utc_offset_seconds: 10800,
    daily: Object.assign({ time: ['2027-01-10'] }, ...COMPARISON_MODELS.map((model, i) => {
      const n = Math.max(0, i - 1);
      const isBlend = i === 0;
      return {
        [`temperature_2m_max_${model}`]: [isBlend ? blend.high ?? highs[0] : highs[n]], [`temperature_2m_min_${model}`]: [-20],
        [`precipitation_sum_${model}`]: [sums[n]], [`weather_code_${model}`]: [isBlend ? blend.code ?? 73 : codes[n]], [`wind_speed_10m_max_${model}`]: [10]
      };
    }))
  })
});
const compare = (service: Service, detail = 'standard'): Promise<string> => ask(service, { compare_models: true, days: 1, detail });
const EVEN = [4, 4, 4, 4, 4];
const MILD = [1, 1, 1, 1, 1];

describe('compare_models: rain against snow', () => {
  it('is named beside the agreement word, which is then not Good', async () => {
    at('2027-01-10T09:00Z');
    const service = models([61, 61, 73, 61, 61], EVEN, MILD);
    expect(await compare(service)).toContain('**Agreement:** Moderate — some models give rain and others snow\n');
    const short = await compare(service, 'summary');
    expect(short).toContain('— Moderate agreement, some models give rain and others snow\n');
    expect(short).not.toContain('Good across all');
  });

  it('with amounts far apart both are named', async () => {
    at('2027-01-10T09:00Z');
    expect(await compare(models([61, 61, 73, 61, 61], [1, 1, 20, 1, 1], MILD)))
      .toContain('**Agreement:** Moderate — precipitation amounts differ widely; some models give rain and others snow\n');
  });

  it('counts a model without a high: its snow is named under Conditions', async () => {
    at('2027-01-10T09:00Z');
    const service = models([61, 61, 73, 61, 61], EVEN, [1, 1, null, 1, 1]);
    const text = await compare(service);
    expect(text).toContain('**Agreement:** Moderate — some models give rain and others snow\n');
    expect(text).toContain('**Conditions:** 4 of 5 models rain; ICON: WX-73\n');
    expect(text).not.toContain('Good');
    expect(await compare(service, 'summary')).toContain('— Moderate agreement, some models give rain and others snow\n');
  });

  it('counts models without an amount, and then the word is not for the temperature only', async () => {
    at('2027-01-10T09:00Z');
    const service = models([61, 61, 73, 61, 61], [4, null, null, null, 4], MILD);
    const text = await compare(service);
    expect(text).toContain('**Agreement:** Moderate — some models give rain and others snow (agreement on the amounts is not known, because 2 of 5 models gave an amount)\n');
    expect(text).toContain('gave an amount; there the word does not count the amounts. By day: 0 good, 1 moderate, 0 low');
    expect(await compare(service, 'summary')).toContain(
      '— Moderate agreement, some models give rain and others snow; amounts not known (2 of 5 models gave an amount)\n');
    const oneKind = await compare(models([61, 61, 61, 61, 61], [4, null, null, null, 4], MILD));
    expect(oneKind).toContain('**Agreement:** Good (temperature only; agreement on precipitation is not known, because 2 of 5 models gave an amount)\n');
    expect(oneKind).toContain('there the word is for temperature only. By day:');
  });

  it.each<[string, (number | null)[], number[]]>([
    ['one kind', [61, 63, 80, 51, 61], EVEN],
    ['a thunderstorm names no kind', [61, 95, 61, 61, 61], EVEN],
    ['a model without a code', [61, null, 61, 61, 61], EVEN],
    ['snow too light to count, as all amounts are', [61, 71, 61, 61, 61], [0.2, 0.2, 0.2, 0.2, 0.2]]
  ])('%s: Good stays alone', async (_name, codes, sums) => {
    at('2027-01-10T09:00Z');
    expect(await compare(models(codes, sums, MILD))).toContain('**Agreement:** Good\n');
  });
});

const SPREAD_LINE = '**Rain Below Freezing:** The forecast names rain, but every high is at -2°C or colder (a limit set by this server): expect snow or ice.\n';

describe('rain far below freezing in the other views', () => {
  it.each<[string, (number | null)[], number[], boolean, { code?: number; high?: number }?]>([
    ['only one model has rain', [73, 61, 73, 73, 73], [-5, -4, -6, -5, -4], true],
    ['only the blend has rain', [73, 73, 73, 73, 73], [-5, -4, -6, -5, -4], true, { code: 61 }],
    ['only the high of the blend is mild', [61, 61, 61, 61, 61], [-5, -4, -6, -5, -4], false, { high: -1 }],
    ['one model has a mild day', [61, 61, 61, 61, 61], [-5, -4, -1, -5, -4], false],
    ['snow only', [73, 73, 73, 73, 73], [-5, -5, -5, -5, -5], false],
    ['freezing rain says it itself', [66, 66, 66, 66, 66], [-5, -5, -5, -5, -5], false]
  ])('compare_models, %s', async (_name, codes, highs, expected, blend) => {
    at('2027-01-10T09:00Z');
    expect((await compare(models(codes, EVEN, highs, blend))).includes(SPREAD_LINE)).toBe(expected);
  });

  it.each([[null, false], [0, false], [0.2, false], [0.25, true]])('compare_models with amounts of %s mm: %s', async (amount, expected) => {
    at('2027-01-10T09:00Z');
    const text = await compare(models([61, 61, 61, 61, 61], Array(5).fill(amount), [-5, -5, -5, -5, -5]));
    expect(text).toContain('5 of 5 models rain');
    expect(text.includes(SPREAD_LINE)).toBe(expected);
  });

  /** The weather codes of the members in order, as often as the number beside each says. */
  const ensemble = (kinds: [code: number, count: number][], control: number, high: number, amount: number | null = 4): Service => ({
    getEnsembleSpread: async () => ({
      timezone: 'Africa/Nairobi', utc_offset_seconds: 10800,
      daily: Object.assign(
        { time: ['2027-01-10'], temperature_2m_max: [high], temperature_2m_min: [-20], weather_code: [control] },
        ...kinds.flatMap(([code, count]) => Array<number>(count).fill(code)).map((code, i) => {
          const key = `_member${String(i + 1).padStart(2, '0')}`;
          return {
            [`temperature_2m_max${key}`]: [high], [`temperature_2m_min${key}`]: [-20], [`precipitation_sum${key}`]: [amount],
            [`weather_code${key}`]: [code], [`wind_speed_10m_max${key}`]: [10]
          };
        })
      )
    })
  });
  it.each<[string, [number, number][], number, number, boolean, (number | null)?]>([
    ['rain is the second kind', [[73, 15], [61, 5]], 73, -5, true],
    ['rain is too few to be printed', [[73, 16], [61, 4]], 73, -5, false],
    ['rain is the first kind with a fifth of the members', [[61, 4], [73, 4], [3, 3], [0, 3], [45, 3], [95, 3]], 73, -5, true],
    ['rain has a quarter, but is the third kind', [[73, 8], [3, 7], [61, 5]], 73, -5, false],
    ['the kind rain is part freezing rain', [[73, 12], [61, 4], [66, 4]], 73, -5, true],
    ['freezing rain only', [[73, 12], [66, 8]], 73, -5, false],
    ['only the control run has rain', [[73, 20]], 61, -5, true],
    ['a high above the limit', [[61, 20]], 61, -1, false],
    ['no amount', [[61, 20]], 61, -5, false, null],
    ['amounts of zero', [[61, 20]], 61, -5, false, 0]
  ])('ensemble, %s', async (_name, kinds, control, high, expected, amount) => {
    at('2027-01-10T09:00Z');
    expect((await ask(ensemble(kinds, control, high, amount), { ensemble_spread: true, days: 1 })).includes(SPREAD_LINE)).toBe(expected);
  });

  const past = async (body: Service, args: Record<string, unknown>): Promise<string> => textOf(await handleGetHistoricalWeather(
    { ...POINT, units: 'metric', ...args }, NONE,
    { getWeatherDescription: describeCode, getHistoricalWeather: async () => ({ ...POINT, elevation: 5828, timezone: 'Africa/Nairobi', utc_offset_seconds: 10800, ...body }) } as never,
    NONE, NONE
  ));

  it('past weather by day', async () => {
    at('2027-01-10T09:00Z');
    const time = Array.from({ length: 40 }, (_, i) => new Date(Date.UTC(2026, 9, 1 + i)).toISOString().slice(0, 10));
    const text = await past(
      { daily: {
        time, temperature_2m_max: time.map((_, i) => (i >= 3 && i <= 5 ? -6 : 3)), weather_code: time.map(() => 61),
        // The same cold on the next two days, with no amount and with none given.
        precipitation_sum: time.map((_, i) => (i === 4 ? 0 : i === 5 ? null : 9))
      } },
      { start_date: time[0], end_date: time[39] }
    );
    expect(text.match(/Rain Below Freezing/g)).toHaveLength(1);
    expect(text).toContain('- **High Temperature:** -6°C\n- **Conditions:** WX-61\n- **Rain Below Freezing:** The model gives rain, but the whole day was at -2°C or colder (a limit set by this server): snow or ice is more likely.\n- **Precipitation:** 9.00 mm\n');
  });

  it('past weather by hour: one line counts the shown hours', async () => {
    at('2027-01-10T09:00Z');
    const time = Array.from({ length: 24 }, (_, i) => `2026-10-01T${String(i).padStart(2, '0')}:00`);
    const text = await past(
      { hourly: { time, temperature_2m: time.map((_, i) => (i % 2 ? -6 : 3)), weather_code: time.map(() => 61), precipitation: time.map((_, i) => (i === 1 ? 0 : i === 3 ? null : 1)) } },
      { start_date: '2026-10-01', end_date: '2026-10-01', limit: 10 }
    );
    expect(text.split('\n## ')[0]).toContain('\n\n*The model gives rain at -2°C or colder (a limit set by this server) in 3 of these hours: snow or ice is more likely then.*\n\n');
  });
});

it.each([
  ['America/Denver', '2026-10-30T12:00Z', 3], ['Europe/London', '2026-10-24T12:00Z', 2], ['America/Denver', '2026-11-01T06:10Z', 1],
  ['America/Denver', '2026-11-01T20:00Z', 1],  ['America/Denver', '2026-11-02T12:00Z', 0], ['America/Denver', '2027-03-12T12:00Z', 0], ['Africa/Nairobi', '2026-10-30T12:00Z', 0],
  ['America/St_Johns', '2026-03-08T09:00Z', 1],
  // Midnight comes twice in the Azores: before the change, at it, in the second first hour, and later.
  ['Atlantic/Azores', '2026-10-25T00:59:59Z', 1], ['Atlantic/Azores', '2026-10-25T01:00Z', 1],
  ['Atlantic/Azores', '2026-10-25T01:30Z', 1], ['Atlantic/Azores', '2026-10-25T12:00Z', 1],
  ['Atlantic/Azores', '2026-10-24T12:00Z', 2], ['Atlantic/Azores', '2026-10-26T12:00Z', 0]
])('%s at %s: from %i days on (0: never) the zone needs the day more', (zone, now, first) => {
  for (let days = 1; days <= 16; days++) {
    expect(endsBeforeLocalMidnight(zone, Date.parse(now), days, process.versions.tz)).toBe(first > 0 && days >= first);
  }
});

it('a list over the autumn change ends with the last hour; the request is for one day more, and with 16 days a line says what is missing', async () => {
  at('2027-11-06T17:10:00Z');
  const asked: number[] = [];
  const service: Service = {
    getForecast: async (_lat: number, _lon: number, days: number) => {
      asked.push(days);
      const range = { zone: 'America/Denver', offsetSeconds: -21600, from: '2027-11-06', days };
      return { elevation: 5, timezone: range.zone, utc_offset_seconds: range.offsetSeconds, daily: { time: dailyDates(range) }, hourly: hourlyBlock(range, ['temperature_2m']) };
    }
  };
  const denver = { latitude: 39.7392, longitude: -104.9903, granularity: 'hourly', detail: 'full', time_format: '24h' };
  const two = await ask(service, { ...denver, days: 2 });
  expect(two.match(/^## .*$/gm)).toHaveLength(13 + 25);
  expect(two.match(/^## .*\n.*$/gm)?.at(-1)).toBe('## Nov 7, 2027, 23:00\n**Temperature:** 6°C');
  const most = await ask(service, { ...denver, days: 16 });
  expect(most.match(/^## .*$/gm)?.at(-1)).toBe('## Nov 21, 2027, 22:00');
  expect(most).toContain('for the last hour, so it is left out.*');
  expect(asked).toEqual([3, 16]);
});

it.each([1, 2])('the Azores, %i day(s) asked for before the second midnight: two days after it end with the last hour', async first => {
  const service = new OpenMeteoService();
  const asked: number[] = [];
  vi.spyOn(service as unknown as { makeRequestToForecast: (path: string, params: { forecast_days: number }) => Promise<unknown> }, 'makeRequestToForecast')
    .mockImplementation(async (_path, { forecast_days: days }) => {
      asked.push(days);
      const range = { zone: 'Atlantic/Azores', offsetSeconds: Date.now() < Date.parse('2026-10-25T01:00Z') ? 0 : -3600, from: '2026-10-25', days };
      return { elevation: 20, timezone: range.zone, utc_offset_seconds: range.offsetSeconds, daily: { time: dailyDates(range) }, hourly: hourlyBlock(range, ['temperature_2m']) };
    });
  const list = async (days: number): Promise<string> => textOf(await handleGetForecast(
    { latitude: 37.74, longitude: -25.67, source: 'openmeteo', units: 'metric', granularity: 'hourly', detail: 'full', time_format: '24h', days },
    NONE, service as never, NONE, NONE));
  at('2026-10-25T00:59:59Z');
  await list(first);
  at('2026-10-25T01:00:01Z');
  expect((await list(2)).match(/^## .*$/gm)?.at(-1)).toBe('## Oct 26, 2026, 23:00');
  // The same call again is answered from the cache.
  expect(asked).toEqual(first === 2 ? [3] : [2, 3]);
});
