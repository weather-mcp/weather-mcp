/**
 * The model comparison and the ensemble spread with a date that is no date: the day keeps its values under
 * `Date not given`, and no sentence names it.
 */
import { describe, it, expect, vi } from 'vitest';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { COMPARISON_MODELS } from '../../src/utils/modelComparison.js';
import { textOf } from '../helpers/toolResult.js';

const NONE = {} as never;
const DATES = ['2027-01-10', '2027-01-11', '2027-01-12'];
const BAD: unknown[] = ['2027-02-30', null, 5, 'soon'];

/** One series per source of every variable. `spread` is the width of the highs of a day. */
function daily(time: unknown[], names: string[], suffix: string, spreads: number[]): Record<string, unknown> {
  const out: Record<string, unknown> = { time };
  names.forEach((name, n) => {
    const all: Record<string, number[]> = {
      temperature_2m_max: spreads.map((spread, day) => 70 + day + (spread * n) / (names.length - 1)),
      temperature_2m_min: spreads.map(() => 50),
      precipitation_sum: spreads.map(() => 0),
      precipitation_probability_max: spreads.map(() => 5),
      wind_speed_10m_max: spreads.map(() => 9),
      weather_code: spreads.map(() => 2)
    };
    for (const [key, values] of Object.entries(all)) out[`${key}${name === '' ? '' : `_${suffix}${name}`}`] = values;
  });
  return out;
}

const MEMBERS = ['', ...Array.from({ length: 20 }, (_, i) => String(i + 1).padStart(2, '0'))];
const VIEWS = [
  { view: 'comparison', flag: 'compare_models', method: 'getModelComparison', names: [...COMPARISON_MODELS] as string[], suffix: '', run: 'Good through' },
  { view: 'ensemble', flag: 'ensemble_spread', method: 'getEnsembleSpread', names: MEMBERS, suffix: 'member', run: 'High through' }
];

describe.each(VIEWS)('$view', ({ flag, method, names, suffix, run }) => {
  async function render(time: unknown[], spreads: number[], detail: string): Promise<string> {
    const answer = {
      latitude: 45.46, longitude: 9.19, elevation: 120, timezone: 'Europe/Rome', utc_offset_seconds: 3600,
      daily: daily(time, names, suffix, spreads)
    };
    return textOf(await handleGetForecast(
      { latitude: 45.46, longitude: 9.19, days: time.length, [flag]: true, detail },
      NONE, { [method]: vi.fn().mockResolvedValue(answer), getWeatherDescription: () => 'clear' } as never, NONE, NONE
    ));
  }

  it.each(BAD)('%j has the label, in both forms, with the values of the day', async bad => {
    const damaged = [DATES[0], bad, DATES[2]];
    for (const [detail, good] of [['standard', '## Monday, January 11\n'], ['summary', '- **Mon:** ']]) {
      const expected = (await render(DATES, [0, 0, 0], detail)).replace(good, good.replace(/Monday, January 11|Mon/, 'Date not given'));
      expect(expected).toContain('Date not given');
      expect(await render(damaged, [0, 0, 0], detail)).toBe(expected);
    }
  });

  it('a good run does not end at such a day', async () => {
    const wide = 60;
    expect(await render(DATES, [0, 0, wide], 'standard')).toContain(`${run} Mon, then`);
    const last = await render([DATES[0], null, DATES[2]], [0, 0, wide], 'standard');
    expect(last).toContain(`${run} Sun, then`);
    const first = await render([null, DATES[1], DATES[2]], [0, 0, wide], 'standard');
    expect(first).toContain('Mixed across 3 days');
    expect(first + last).not.toContain('through Date');
  });
});
