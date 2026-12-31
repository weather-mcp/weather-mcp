/** compare_models and ensemble_spread: a day without a comparison is not counted in "all", and no model's weather is left out. */
import { it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import { textOf } from '../helpers/toolResult.js';

const NONE = {} as never;
const MODELS = ['gfs_seamless', 'ecmwf_ifs025', 'icon_seamless', 'gem_seamless', 'ukmo_seamless'];
const MEMBERS = Array.from({ length: 10 }, (_, i) => `member${String(i + 1).padStart(2, '0')}`);

/** Three days; on the middle one only the first `middle` names give a high. */
async function render(kind: 'compare_models' | 'ensemble_spread', middle: number, codes: number[] = []): Promise<string> {
  const names = kind === 'compare_models' ? MODELS : MEMBERS;
  const daily: Record<string, unknown> = { time: ['2027-01-10', '2027-01-11', '2027-01-12'] };
  names.forEach((name, i) => {
    daily[`temperature_2m_max_${name}`] = [20, i < middle ? 20 : null, 20];
    daily[`temperature_2m_min_${name}`] = [10, 10, 10];
    daily[`precipitation_sum_${name}`] = [0, 0, 0];
    daily[`wind_speed_10m_max_${name}`] = [12, 12, 12];
    daily[`weather_code_${name}`] = [codes[i] ?? 3, 3, 3];
  });
  const body = { latitude: 52, longitude: 13, timezone: 'Europe/Berlin', utc_offset_seconds: 3600, daily };
  const service = {
    getModelComparison: () => Promise.resolve(body), getEnsembleSpread: () => Promise.resolve(body),
    getWeatherDescription: (code: number) => `WX-${code}`
  };
  return textOf(await handleGetForecast({ latitude: 52.5, longitude: 13.4, days: 3, units: 'metric', [kind]: true },
    NONE, service as unknown as OpenMeteoService, NONE, NONE));
}

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-10T08:00:00Z') }); });
afterEach(() => { vi.useRealTimers(); });

it.each([['compare_models', 'Good'], ['ensemble_spread', 'High']] as const)('%s counts the day that it could not compare', async (kind, word) => {
  const text = await render(kind, 1);
  expect(text).toContain(`:** ${word} on the 2 of 3 days that could be compared (`);
  expect(text).not.toContain('across all');
  expect(await render(kind, 99)).toContain(`:** ${word} across all 3 days (`);
});

it('names every model that differs in the weather, a thunderstorm too', async () => {
  expect(await render('compare_models', 99, [61, 73, 95])).toContain(
    '**Conditions:** 2 of 5 models cloudy; GFS: WX-61; ECMWF: WX-73; ICON: WX-95\n');
});
