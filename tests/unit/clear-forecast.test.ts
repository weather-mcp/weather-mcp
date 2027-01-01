/**
 * Forecast answers that could mislead: today's values late in the day, models that differ on rain or snow, rain far
 * below freezing in the other views, and a day that ended while the answer was on its way. Only `Date` is faked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toolConfig } from '../../src/config/tools.js';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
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
/** `lateBy`: how long the answer is on its way. */
const list = (from: number, days: number, lateBy = 0, zone = 'Africa/Nairobi', offset = 10800): Service => ({
  getForecast: async () => {
    vi.setSystemTime(Date.now() + lateBy);
    return { elevation: 5, timezone: zone, utc_offset_seconds: offset, daily: daily(from, days) };
  }
});

describe('today in the daily list, late in the day', () => {
  const LINE = '*These values are for the whole day, and part of it is over. For the hours ahead, use `get_forecast` with `granularity: "hourly"`.*\n';

  it.each<[string, string, string, number]>([
    ['Nairobi', '2027-01-10T15:00:00Z', 'Africa/Nairobi', 10800],
    ['Delhi', '2027-01-10T12:30:00Z', 'Asia/Kolkata', 19800],
    ['Denver', '2027-01-11T01:00:00Z', 'America/Denver', -25200]
  ])('%s: from 18:00 on, under the heading of today only', async (_name, sixPm, zone, offset) => {
    at(sixPm);
    const text = await ask(list(10, 3, 0, zone, offset), { days: 3 });
    expect(text).toContain(`## Sunday, January 10\n${LINE}**Temperature:** High 10°C`);
    expect(text.split(LINE)).toHaveLength(2);
    at(new Date(Date.parse(sixPm) - 1).toISOString());
    expect(await ask(list(10, 3, 0, zone, offset), { days: 3 })).toBe(text.replace(LINE, ''));
  });

  it('names no tool that is off', async () => {
    vi.spyOn(toolConfig, 'isEnabled').mockReturnValue(false);
    at('2027-01-10T18:00:00Z');
    expect(await ask(list(10, 1), { days: 1 })).toContain('\n*These values are for the whole day, and part of it is over.*\n');
  });
});

describe('the daily list when midnight passes on the way', () => {
  it('the day that ended is left out, and a line says that one day less is shown', async () => {
    at('2027-01-10T20:59:59Z');
    const text = await ask(list(10, 3, 2000), { days: 3 });
    expect(text.match(/^## .*$/gm)).toEqual(['## Monday, January 11', '## Tuesday, January 12']);
    expect(text).toContain('High 11°C');
    expect(text).not.toContain('High 10°C');
    expect(text).toContain('**Forecast Days:** 2\n\n*This forecast was loaded before midnight local time, so it covers 2 of the 3 days requested.*\n\n');
  });

  it('one day: nothing is left, and the line says so', async () => {
    at('2027-01-10T20:59:59Z');
    const text = await ask(list(10, 1, 2000), { days: 1 });
    expect(text).not.toMatch(/^## /m);
    expect(text).toContain('so it covers 0 of the 1 days requested.*');
    expect(text).not.toContain('has no values');
  });

  it('an answer that the source made after midnight, and one with no midnight, stay whole', async () => {
    at('2027-01-10T20:59:59Z');
    expect((await ask(list(11, 3, 2000), { days: 3 })).match(/^## /gm)).toHaveLength(3);
    at('2027-01-10T20:00:00Z');
    expect((await ask(list(10, 3, 2000), { days: 3 })).match(/^## /gm)).toHaveLength(3);
  });
});

/** One day; `codes`, `sums` and `highs` are for the five compared models, the first also for the blend. */
const models = (codes: (number | null)[], sums: number[], highs: number[]): Service => ({
  getModelComparison: async () => ({
    timezone: 'Africa/Nairobi', utc_offset_seconds: 10800,
    daily: Object.assign({ time: ['2027-01-10'] }, ...COMPARISON_MODELS.map((model, i) => {
      const n = Math.max(0, i - 1);
      return {
        [`temperature_2m_max_${model}`]: [highs[n]], [`temperature_2m_min_${model}`]: [-20],
        [`precipitation_sum_${model}`]: [sums[n]], [`weather_code_${model}`]: [codes[n]], [`wind_speed_10m_max_${model}`]: [10]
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

  it.each<[string, (number | null)[], number[]]>([
    ['one kind', [61, 63, 80, 51, 61], EVEN],
    ['a thunderstorm names no kind', [61, 95, 61, 61, 61], EVEN],
    ['a model without a code', [61, null, 61, 61, 61], EVEN],
    ['snow too light to count, as all amounts are', [61, 71, 61, 61, 61], [0, 0, 0, 0, 0]]
  ])('%s: Good stays alone', async (_name, codes, sums) => {
    at('2027-01-10T09:00Z');
    expect(await compare(models(codes, sums, MILD))).toContain('**Agreement:** Good\n');
  });
});

const SPREAD_LINE = '**Rain Below Freezing:** The forecast names rain, but every high is at -2°C or colder (a limit set by this server): expect snow or ice.\n';

describe('rain far below freezing in the other views', () => {
  it.each<[string, (number | null)[], number[], boolean]>([
    ['all highs cold', [61, 73, 73, 73, 73], [-5, -4, -6, -5, -4], true],
    ['one model has a mild day', [61, 61, 61, 61, 61], [-5, -4, -1, -5, -4], false],
    ['snow only', [73, 73, 73, 73, 73], [-5, -5, -5, -5, -5], false],
    ['freezing rain says it itself', [66, 66, 66, 66, 66], [-5, -5, -5, -5, -5], false]
  ])('compare_models, %s', async (_name, codes, highs, expected) => {
    at('2027-01-10T09:00Z');
    expect((await compare(models(codes, EVEN, highs))).includes(SPREAD_LINE)).toBe(expected);
  });

  const ensemble = (rainOf20: number, control: number, high: number): Service => ({
    getEnsembleSpread: async () => ({
      timezone: 'Africa/Nairobi', utc_offset_seconds: 10800,
      daily: Object.assign(
        { time: ['2027-01-10'], temperature_2m_max: [high], temperature_2m_min: [-20], weather_code: [control] },
        ...Array.from({ length: 20 }, (_, i) => {
          const key = `_member${String(i + 1).padStart(2, '0')}`;
          return {
            [`temperature_2m_max${key}`]: [high], [`temperature_2m_min${key}`]: [-20], [`precipitation_sum${key}`]: [4],
            [`weather_code${key}`]: [i < rainOf20 ? 61 : 73], [`wind_speed_10m_max${key}`]: [10]
          };
        })
      )
    })
  });
  it.each([[5, 73, -5, true], [4, 73, -5, false], [0, 61, -5, true], [20, 61, -1, false]])(
    'ensemble, %i of 20 members with rain, control %i, high %i: %s', async (members, control, high, expected) => {
      at('2027-01-10T09:00Z');
      expect((await ask(ensemble(members, control, high), { ensemble_spread: true, days: 1 })).includes(SPREAD_LINE)).toBe(expected);
    }
  );

  const past = async (body: Service, args: Record<string, unknown>): Promise<string> => textOf(await handleGetHistoricalWeather(
    { ...POINT, units: 'metric', ...args }, NONE,
    { getWeatherDescription: describeCode, getHistoricalWeather: async () => ({ ...POINT, elevation: 5828, timezone: 'Africa/Nairobi', utc_offset_seconds: 10800, ...body }) } as never,
    NONE, NONE
  ));

  it('past weather by day', async () => {
    at('2027-01-10T09:00Z');
    const time = Array.from({ length: 40 }, (_, i) => new Date(Date.UTC(2026, 9, 1 + i)).toISOString().slice(0, 10));
    const text = await past(
      { daily: { time, temperature_2m_max: time.map((_, i) => (i === 3 ? -6 : 3)), weather_code: time.map(() => 61), precipitation_sum: time.map(() => 9) } },
      { start_date: time[0], end_date: time[39] }
    );
    expect(text.match(/Rain Below Freezing/g)).toHaveLength(1);
    expect(text).toContain('- **High Temperature:** -6°C\n- **Conditions:** WX-61\n- **Rain Below Freezing:** The model gives rain, but the whole day was at -2°C or colder (a limit set by this server): snow or ice is more likely.\n- **Precipitation:** 9.00 mm\n');
  });

  it('past weather by hour: one line counts the shown hours', async () => {
    at('2027-01-10T09:00Z');
    const time = Array.from({ length: 24 }, (_, i) => `2026-10-01T${String(i).padStart(2, '0')}:00`);
    const text = await past(
      { hourly: { time, temperature_2m: time.map((_, i) => (i % 2 ? -6 : 3)), weather_code: time.map(() => 61), precipitation: time.map(() => 1) } },
      { start_date: '2026-10-01', end_date: '2026-10-01', limit: 10 }
    );
    expect(text.split('\n## ')[0]).toContain('\n\n*The model gives rain at -2°C or colder (a limit set by this server) in 5 of these hours: snow or ice is more likely then.*\n\n');
  });
});

it.each([
  ['America/Denver', '2026-10-30T12:00Z', 3], ['Europe/London', '2026-10-24T12:00Z', 2], ['America/Denver', '2026-11-01T06:10Z', 1],
  ['America/Denver', '2026-11-01T20:00Z', 1],  ['America/Denver', '2026-11-02T12:00Z', 0], ['America/Denver', '2027-03-12T12:00Z', 0], ['Africa/Nairobi', '2026-10-30T12:00Z', 0],
  ['America/St_Johns', '2026-03-08T09:00Z', 1]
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
