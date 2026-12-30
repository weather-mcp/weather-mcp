/** compare_models and ensemble_spread: a value that no or few models gave never counts as agreement. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import { enoughToCompare } from '../../src/utils/modelComparison.js';
import { textOf } from '../helpers/toolResult.js';

const NONE = {} as never;
const MODELS = ['gfs_seamless', 'ecmwf_ifs025', 'icon_seamless', 'gem_seamless', 'ukmo_seamless'];
const MEMBERS = Array.from({ length: 10 }, (_, i) => `member${String(i + 1).padStart(2, '0')}`);
const TIME = ['2026-12-31', '2027-01-01'];
const FULL: Record<string, number> = {
  temperature_2m_max: 20, temperature_2m_min: 10, precipitation_sum: 0, wind_speed_10m_max: 12, weather_code: 3
};

/** Every value for each name, but the first `given[variable]` names only; `days` limits the cut to some days. */
function daily(names: string[], given: Record<string, number>, days = [0, 1]): Record<string, unknown> {
  const out: Record<string, unknown> = { time: TIME };
  for (const [variable, value] of Object.entries(FULL)) {
    names.forEach((name, i) => {
      out[`${variable}_${name}`] = TIME.map((_, d) => (days.includes(d) && i >= (given[variable] ?? names.length) ? null : value));
    });
  }
  return out;
}
async function render(kind: 'compare_models' | 'ensemble_spread', given: Record<string, number>, detail: string, days?: number[]): Promise<string> {
  const body = {
    latitude: 52, longitude: 13, timezone: 'Europe/Berlin', utc_offset_seconds: 3600, elevation: 40,
    daily: daily(kind === 'compare_models' ? MODELS : MEMBERS, given, days)
  };
  const service = {
    getModelComparison: () => Promise.resolve(body), getEnsembleSpread: () => Promise.resolve(body),
    getWeatherDescription: (code: number) => `WX-${code}`
  };
  return textOf(await handleGetForecast(
    { latitude: 52.5, longitude: 13.4, days: 2, units: 'metric', detail, [kind]: true },
    NONE, service as unknown as OpenMeteoService, NONE, NONE));
}

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-31T08:00:00Z') }); });
afterEach(() => { vi.useRealTimers(); });

it('enough is two, and more than half', () => {
  expect([[0, 5], [1, 1], [2, 5], [3, 5], [2, 2], [2, 4], [25, 50], [26, 50]].map(([a, b]) => enoughToCompare(a, b)))
    .toEqual([false, false, false, true, true, false, false, true]);
});

describe('all values given: the words are as before', () => {
  it.each([['compare_models', 'Good across all 2 days'], ['ensemble_spread', 'High across all 2 days']] as const)('%s', async (kind, words) => {
    const text = await render(kind, {}, 'standard');
    expect(text).toContain(words);
    expect(text).not.toMatch(/not known|not given|temperature only/);
  });
});

describe('precipitation from none or too few', () => {
  it.each([0, 1, 2])('compare_models, %s of 5 models', async (count) => {
    const text = await render('compare_models', { precipitation_sum: count }, 'standard');
    expect(text).toContain('**Model agreement:** Not known for the whole. Precipitation could not be compared on 2 of 2 days');
    expect(text).toContain(`**Agreement:** Good (temperature only; agreement on precipitation is not known, because ${count} of 5 models gave an amount)`);
    expect(text).not.toContain('Good across');
    expect(await render('compare_models', { precipitation_sum: count }, 'summary'))
      .toContain('— Good agreement on temperature only, precipitation not known (');
  });

  it.each([0, 1, 5])('ensemble_spread, %s of 10 members', async (count) => {
    const text = await render('ensemble_spread', { precipitation_sum: count }, 'standard');
    expect(text).toContain('**Forecast confidence:** Not known for the whole. Precipitation could not be compared on 2 of 2 days');
    expect(text).toContain(`**Confidence:** High (temperature only; confidence in precipitation is not known, because ${count} of 10 members gave an amount)`);
    expect(text).not.toContain('High across');
    expect(await render('ensemble_spread', { precipitation_sum: count }, 'summary'))
      .toContain('— High confidence on temperature only, precipitation not known (');
  });

  it('on one day only, the other day keeps its plain word', async () => {
    const text = await render('compare_models', { precipitation_sum: 0 }, 'standard', [1]);
    expect(text).toContain('on 1 of 2 days');
    expect(text).toContain('**Agreement:** Good\n');
  });

  it('three of five models are enough', async () => {
    expect(await render('compare_models', { precipitation_sum: 3 }, 'standard')).toContain('Good across all 2 days');
  });
});

describe('the other values', () => {
  it('a low, a wind or a code that nobody gave is named', async () => {
    const none = { temperature_2m_min: 0, wind_speed_10m_max: 0, weather_code: 0 };
    for (const kind of ['compare_models', 'ensemble_spread'] as const) {
      const text = await render(kind, none, 'standard');
      expect(text).toContain('low not given');
      expect(text).toContain('**Wind:** not given');
      const short = await render(kind, none, 'summary');
      expect(short).toMatch(/conditions not given/i);
      expect(short).not.toMatch(/clear|mixed/i);
    }
  });

  it('a low and a wind from fewer models have their own count', async () => {
    const text = await render('compare_models', { temperature_2m_min: 1, wind_speed_10m_max: 2 }, 'standard');
    expect(text).toContain('low 10°C (1 model)');
    expect(text).toMatch(/\*\*Wind:\*\* max 12 km\/h \(2 models\)/);
  });

  it('a temperature from two of five models has the count in the short list too', async () => {
    expect(await render('compare_models', { temperature_2m_max: 2, precipitation_sum: 2 }, 'summary')).toContain('high 20°C (2 models) — Good');
  });

  it('a temperature from too few members gives no word of confidence', async () => {
    const text = await render('ensemble_spread', { temperature_2m_max: 5 }, 'standard');
    expect(text).toContain('**Confidence:** Not known (only 5 of 10 members gave a temperature for this day)');
    expect(text).toContain('**Forecast confidence:** Not assessable');
    expect(await render('ensemble_spread', { temperature_2m_max: 5 }, 'summary')).toContain('confidence not known, only 5 of 10 members gave a temperature');
  });
});

// ---------------------------------------------------------------------------
// Each day on its own: the first has a gap, the second is whole or the other way round.
// ---------------------------------------------------------------------------

type Row = Record<string, (number | null | undefined)[]>;
const NAMES = { compare_models: MODELS, ensemble_spread: MEMBERS } as const;
type Kind = keyof typeof NAMES;
const KINDS: [Kind, string, string][] = [['compare_models', 'agreement', 'Good'], ['ensemble_spread', 'confidence', 'High']];

/** Two days from one row per day: the values by name, in order. `undefined` on both days leaves the series out. */
async function twoDays(kind: Kind, rows: [Row, Row], detail: string, more: Record<string, unknown> = {}): Promise<{ first: string; days: [string, string]; all: string }> {
  const block: Record<string, unknown> = { time: TIME, ...more };
  for (const variable of Object.keys(FULL)) {
    NAMES[kind].forEach((name, i) => {
      const cells = rows.map(row => (variable in row ? row[variable][i] : FULL[variable]));
      if (cells.some(cell => cell !== undefined)) block[`${variable}_${name}`] = cells.map(cell => cell ?? null);
    });
  }
  const body = { latitude: 52, longitude: 13, timezone: 'Europe/Berlin', utc_offset_seconds: 3600, elevation: 40, daily: block };
  const service = {
    getModelComparison: () => Promise.resolve(body), getEnsembleSpread: () => Promise.resolve(body),
    getWeatherDescription: (code: number) => `WX-${code}`
  };
  const all = textOf(await handleGetForecast(
    { latitude: 52.5, longitude: 13.4, days: 2, units: 'metric', detail, [kind]: true },
    NONE, service as unknown as OpenMeteoService, NONE, NONE));
  const parts = detail === 'summary' ? all.split(/^- \*\*/m) : all.split(/^## /m);
  return { first: parts[0], days: [parts[1], parts[2].split('\n---')[0]], all };
}
const only = (...values: (number | null)[]): (number | null)[] => [...values, ...Array.from({ length: 10 }, () => null)];

describe.each(KINDS)('%s: each day has its own word, basis and count', (kind, noun, best) => {
  const of = NAMES[kind].length;
  const who = kind === 'compare_models' ? 'models' : 'members';

  it.each([0, 1])('a split among two amounts on day %s never moves the word of either day', async (gap) => {
    const rows: [Row, Row] = [{}, {}];
    rows[gap] = { precipitation_sum: only(8, 0) };
    const long = await twoDays(kind, rows, 'standard');
    expect(long.days[gap]).toContain(`because 2 of ${of} ${who} gave an amount)`);
    expect(long.days[gap]).toContain(`:** ${best} (temperature only;`);
    expect(long.days[1 - gap]).toContain(`:** ${best}\n`);
    expect(long.first).toContain('could not be compared on 1 of 2 days');
    expect(long.first).toContain(`By day: 2 ${best.toLowerCase()}, 0 moderate, 0 low`);
    const short = await twoDays(kind, rows, 'summary');
    expect(short.days[gap]).toContain(`— ${best} ${noun} on temperature only, precipitation not known (2 of ${of} ${who} gave an amount)\n`);
    expect(short.days[1 - gap]).toMatch(new RegExp(`— ${best} ${noun}\\n`));
  });

  it('a split among enough amounts does move the word, on its own day only', async () => {
    const split = Array.from({ length: of }, (_, i) => (i % 2 ? 8 : 0));
    const long = await twoDays(kind, [{}, { precipitation_sum: split }], 'standard');
    expect(long.days[0]).toContain(`:** ${best}\n`);
    expect(long.days[1]).toContain(':** Low\n');
    expect(long.all).not.toContain('temperature only');
  });

  it.each(['standard', 'full'])('%s names missing conditions on the day without a code only', async (detail) => {
    const { days } = await twoDays(kind, [{ weather_code: only() }, {}], detail);
    expect(days[0]).toContain('**Conditions:** not given\n');
    expect(days[1]).not.toContain('not given');
  });
});

describe('compare_models: like is compared with like', () => {
  const _ = null;
  const ask = (temperature_2m_max: Row[string], precipitation_sum: Row[string], detail: string): ReturnType<typeof twoDays> =>
    twoDays('compare_models', [{ temperature_2m_max, precipitation_sum }, {}], detail);

  it.each([
    ['two others gave the amounts', [_, _, 0, 0, _], '0 of the 2'], ['four amounts, one of them from a high', [_, 0, 0, 0, 0], '1 of the 2']
  ])('%s: the word is for temperature only', async (_name, amounts, count) => {
    const reason = `${count} models with a daily high gave an amount)`;
    const long = await ask([20, 20, _, _, _], amounts, 'full');
    expect(long.first).toContain('could not be compared on 1 of 2 days');
    expect(long.days[0]).toContain(`**Agreement:** Good (temperature only; agreement on precipitation is not known, because ${reason}`);
    expect((await ask([20, 20, _, _, _], amounts, 'summary')).days[0]).toContain(`Good agreement on temperature only, precipitation not known (${reason}`);
  });

  it('the same two models gave both: the word is for both, and an amount without a high does not move it', async () => {
    for (const amounts of [[0, 0, _, _, _], [0, 0, 8, 8, _]]) {
      const { days } = await ask([20, 20, _, _, _], amounts, 'full');
      expect(days[0]).toContain('**Agreement:** Good\n');
      expect(days[0]).toContain(`**Precipitation:** ${amounts[2] === _ ? '0 of 2' : '2 of 4'} models`);
    }
    expect((await ask([20, 20, _, _, _], [0, 8, 0, 0, 0], 'full')).days[0]).toContain('**Agreement:** Moderate\n');
  });

  it('a code of the blend alone is not given as the conditions of the models', async () => {
    const row: Row = { weather_code: only() };
    const blend = { temperature_2m_max_best_match: [20, 20], weather_code_best_match: [0, 0] };
    const short = await twoDays('compare_models', [row, {}], 'summary', blend);
    expect(short.days[0]).toContain('conditions not given, high 20°C');
    expect(short.days[1]).toContain('WX-0, high 20°C');
    const long = await twoDays('compare_models', [row, {}], 'standard', blend);
    expect(long.days[0]).toContain('**Best match:** High 20°C — WX-0\n');
    expect(long.days[0]).toContain('**Conditions:** not given\n');
  });
});

describe('ensemble_spread: one set of members for the whole answer', () => {
  const highs = (cell: (n: number) => number | null | undefined): Row => ({ temperature_2m_max: MEMBERS.map((_, i) => cell(i + 1)) });
  const both = (row: Row, detail = 'standard'): ReturnType<typeof twoDays> => twoDays('ensemble_spread', [row, row], detail);

  it('eight highs left out read as eight empty highs', async () => {
    const left = await both(highs(n => (n <= 2 ? 20 : undefined)));
    expect(left.all).toBe((await both(highs(n => (n <= 2 ? 20 : null)))).all);
    expect(left.first).toContain('10 perturbed members');
    expect(left.first).toContain('Not assessable');
    for (const day of left.days) expect(day).toContain('Not known (only 2 of 10 members gave a temperature for this day)');
  });

  it('a hole in the numbers hides no later member', async () => {
    const { days } = await both(highs(n => (n === 3 ? undefined : n < 3 ? 20 : 35)));
    for (const day of days) {
      expect(day).toContain('**Temperature (9 members):**');
      expect(day).toContain('median 35°C');
    }
    expect((await both(highs(n => (n === 3 ? undefined : 20)), 'summary')).days[0]).toContain('high 20°C (9 members) — High confidence');
  });

  it('a share of codes from some of the members says from whom, on its own day', async () => {
    const rows: [Row, Row] = [{ weather_code: only(0) }, {}];
    const long = await twoDays('ensemble_spread', rows, 'standard');
    expect(long.days[0]).toContain('**Conditions:** 100% of the 1 of 10 members with a weather code clear\n');
    expect(long.days[1]).toContain('**Conditions:** 100% of members cloudy\n');
    const short = await twoDays('ensemble_spread', rows, 'summary');
    expect(short.days[0]).toContain('Clear (100% of the 1 of 10 members with a weather code)');
    expect(short.days[1]).toContain('Cloudy (100% of members)');
  });
});
