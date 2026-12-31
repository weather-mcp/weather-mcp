/** compare_models and ensemble_spread: a day without a comparison is not counted in "all", and no model's weather is left out. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import { textOf } from '../helpers/toolResult.js';

const NONE = {} as never;
const MODELS = ['gfs_seamless', 'ecmwf_ifs025', 'icon_seamless', 'gem_seamless', 'ukmo_seamless'];
const MEMBERS = Array.from({ length: 10 }, (_, i) => `member${String(i + 1).padStart(2, '0')}`);

/** On the days of `gaps` only the first model or member gives a high. */
async function render(kind: 'compare_models' | 'ensemble_spread', gaps: number[], codes: number[] = [], days = 3): Promise<string> {
  const names = kind === 'compare_models' ? MODELS : MEMBERS;
  const each = <T>(value: (day: number) => T): T[] => Array.from({ length: days }, (_, day) => value(day));
  const daily: Record<string, unknown> = { time: each(day => `2027-01-${10 + day}`) };
  names.forEach((name, i) => {
    daily[`temperature_2m_max_${name}`] = each(day => (i > 0 && gaps.includes(day) ? null : 20));
    daily[`temperature_2m_min_${name}`] = each(() => 10);
    daily[`precipitation_sum_${name}`] = each(() => 0);
    daily[`wind_speed_10m_max_${name}`] = each(() => 12);
    daily[`weather_code_${name}`] = each(day => (day === 0 ? codes[i] ?? 3 : 3));
  });
  const body = { latitude: 52, longitude: 13, timezone: 'Europe/Berlin', utc_offset_seconds: 3600, daily };
  const service = {
    getModelComparison: () => Promise.resolve(body), getEnsembleSpread: () => Promise.resolve(body),
    getWeatherDescription: (code: number) => `WX-${code}`
  };
  return textOf(await handleGetForecast({ latitude: 52.5, longitude: 13.4, days, units: 'metric', [kind]: true },
    NONE, service as unknown as OpenMeteoService, NONE, NONE));
}

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-10T08:00:00Z') }); });
afterEach(() => { vi.useRealTimers(); });

describe.each([['compare_models', 'Good'], ['ensemble_spread', 'High']] as const)('%s', (kind, word) => {
  it.each([
    ['first', [0], 3, '2 of 3'], ['middle', [1], 3, '2 of 3'], ['last', [2], 3, '2 of 3'], ['middle and last', [1, 3], 4, '2 of 4'],
  ] as const)('counts a day that it could not compare: %s', async (_name, gaps, days, count) => {
    const text = await render(kind, [...gaps], [], days);
    expect(text).toContain(`**Forecast Days:** ${days}\n`);
    expect(text).toContain(`:** ${word} on the ${count} days that could be compared (`);
    expect(text).not.toContain('across all');
    expect(text.includes('*Note: 1 further day beyond')).toBe(gaps.some(day => day === days - 1));
  });

  it('says "all" when every day was compared', async () => {
    expect(await render(kind, [])).toContain(`:** ${word} across all 3 days (`);
  });
});

it.each([
  [[61, 73, 95], '2 of 5 models cloudy; GFS: WX-61; ECMWF: WX-73; ICON: WX-95'],
  [[3, 0, 61, 73, 95], '1 of 5 models cloudy; ECMWF: WX-0; ICON: WX-61; GEM: WX-73; UKMO: WX-95'],
])('names every model that differs in the weather, a thunderstorm too: %j', async (codes, line) => {
  expect(await render('compare_models', [], codes)).toContain(`**Conditions:** ${line}\n`);
});
