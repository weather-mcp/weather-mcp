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
      .toContain('— Good agreement on temperature only, precipitation not known');
  });

  it.each([0, 1, 5])('ensemble_spread, %s of 10 members', async (count) => {
    const text = await render('ensemble_spread', { precipitation_sum: count }, 'standard');
    expect(text).toContain('**Forecast confidence:** Not known for the whole. Precipitation could not be compared on 2 of 2 days');
    expect(text).toContain(`**Confidence:** High (temperature only; confidence in precipitation is not known, because ${count} member${count === 1 ? '' : 's'} gave an amount)`);
    expect(text).not.toContain('High across');
    expect(await render('ensemble_spread', { precipitation_sum: count }, 'summary'))
      .toContain('— High confidence on temperature only, precipitation not known');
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
    expect(text).toContain('**Confidence:** Not known (only 5 members gave a temperature for this day)');
    expect(text).toContain('**Forecast confidence:** Not assessable');
    expect(await render('ensemble_spread', { temperature_2m_max: 5 }, 'summary')).toContain('confidence not known, only 5 members gave a temperature');
  });
});
