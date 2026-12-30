/**
 * Hourly Open-Meteo rain, its chance, snowfall, gusts and the word for rain or snow are for the hour before their
 * time. No number moves; one line says it, for the values the rows print.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import { hourEndingNote, isPrecipitationCode } from '../../src/utils/hourEnding.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { textOf } from '../helpers/toolResult.js';

const NONE = {} as never;
const START = '*For the hour that ends at the time shown: ';
type Series = (number | null)[];

const day = (date: string): string[] => Array.from({ length: 24 }, (_, h) => `${date}T${String(h).padStart(2, '0')}:00`);
const flat = (value: number): Series => new Array<number>(24).fill(value);
const at = (hour: number, value: number, rest = 0): Series => flat(rest).map((v, h) => (h === hour ? value : v));

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-01-10T20:20:00Z') }));
afterEach(() => vi.useRealTimers());

const service = (method: string, answer: unknown): OpenMeteoService =>
  ({ [method]: vi.fn().mockResolvedValue(answer), getWeatherDescription: (code: number) => `WX-${code}` }) as unknown as OpenMeteoService;

async function forecast(more: Record<string, Series>, args: Record<string, unknown> = {}): Promise<string> {
  const time = day('2026-01-10');
  const answer = { elevation: 577, timezone: 'America/Regina', daily: { time: ['2026-01-10'] }, hourly: { time, temperature_2m: flat(3), ...more } };
  return textOf(await handleGetForecast(
    { latitude: 50.4452, longitude: -104.6189, granularity: 'hourly', source: 'openmeteo', days: 1, ...args },
    NONE, service('getForecast', answer), NONE, NONE
  )).replace(/[\u202F\u00A0]/g, ' ');
}

async function past(more: Record<string, Series>): Promise<string> {
  const answer = { latitude: 48.85, longitude: 2.35, elevation: 40, utc_offset_seconds: 3600, timezone: 'Europe/Paris', hourly: { time: day('2025-12-01'), temperature_2m: flat(3), ...more } };
  return textOf(await handleGetHistoricalWeather(
    { latitude: 48.85, longitude: 2.35, start_date: '2025-12-01', end_date: '2025-12-01' },
    NONE, service('getHistoricalWeather', answer), NONE, NONE
  )).replace(/[\u202F\u00A0]/g, ' ');
}

describe('hourEndingNote', () => {
  it('names what is printed, in one line', () => {
    expect(hourEndingNote({})).toBe('');
    expect(hourEndingNote({ gusts: true })).toBe(`${START}wind gusts.*\n\n`);
    expect(hourEndingNote({ chance: true, precipitation: true, snowfall: true, gusts: true, wetConditions: true }))
      .toBe(`${START}precipitation chance, precipitation, snowfall, wind gusts and any precipitation or thunderstorm under Conditions.*\n\n`);
  });

  it.each([[0, false], [3, false], [45, false], [48, false], [51, true], [61, true], [86, true], [99, true], [100, false]])(
    'code %i', (code, wet) => expect(isPrecipitationCode(code)).toBe(wet)
  );
});

it('a code counts exactly when the server has words of precipitation or a storm for it', () => {
  const words = new OpenMeteoService();
  for (let code = -1; code <= 120; code++) {
    const named = /drizzle|rain|snow|thunderstorm/i.test(words.getWeatherDescription(code));
    expect([code, isPrecipitationCode(code)]).toEqual([code, named]);
  }
});

describe('the hourly forecast', () => {
  it('says it above the rows, and the numbers stay with their time', async () => {
    const text = await forecast({
      precipitation: at(14, 0.24), precipitation_probability: at(14, 95), wind_speed_10m: flat(10),
      wind_gusts_10m: at(14, 40, 10), weather_code: at(14, 63, 3)
    });
    expect(text).toContain(`${START}precipitation chance, precipitation, wind gusts and any precipitation or thunderstorm under Conditions.*\n\n## Jan 10, 2026, 2:00 PM\n`);
    expect(text).toMatch(/2:00 PM\n(?:.+\n)*\*\*Precipitation:\*\* 0\.24 in/);
  });

  it('names no value that is not shown', async () => {
    const dry = { precipitation: flat(0), wind_speed_10m: flat(10), wind_gusts_10m: flat(10), weather_code: flat(45) };
    expect(await forecast({ ...dry, precipitation_probability: flat(0) })).toContain(`${START}precipitation chance.*`);
    expect(await forecast({ ...dry, precipitation_probability: flat(0) }, { include_precipitation_probability: false })).not.toContain(START);
    // Over before the first row.
    expect(await forecast({ ...dry, precipitation: at(9, 1) })).not.toContain(START);
  });
});

describe('hourly past weather', () => {
  it('says it above the rows, snowfall too', async () => {
    const text = await past({ precipitation: at(0, 1.2), snowfall: at(0, 3), weather_code: at(0, 75, 0) });
    expect(text).toContain(`${START}precipitation, snowfall and any precipitation or thunderstorm under Conditions.*\n\n## Dec 1, 2025, 12:00 AM\n`);
    expect(await past({ precipitation: flat(0), weather_code: flat(3) })).not.toContain(START);
  });

  it('the strongest gust at midnight is not put into the day that begins then', async () => {
    const text = await past({ wind_speed_10m: flat(10), wind_gusts_10m: at(0, 60, 10) });
    expect(text).toContain('**Strongest gust:** 60 mph, in the hour to Dec 1, 2025, 12:00 AM (model value');
  });
});
