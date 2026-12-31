/** compare_models and ensemble_spread: amounts far apart are never `Good`, and light rain is named beside a dry count. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import { amountsDifferWidely, countLightPrecipitation } from '../../src/utils/modelComparison.js';
import { textOf } from '../helpers/toolResult.js';

const NONE = {} as never;
const MODELS = ['gfs_seamless', 'ecmwf_ifs025', 'icon_seamless', 'gem_seamless', 'ukmo_seamless'];
const MEMBERS = Array.from({ length: 20 }, (_, i) => `member${String(i + 1).padStart(2, '0')}`);

interface Values { amounts: (number | null)[]; codes?: (number | null)[]; highs?: (number | null)[] }

/** One day; a name past the end of a list takes its last value. */
async function render(
  kind: 'compare_models' | 'ensemble_spread',
  { amounts, codes = [3], highs = [20] }: Values,
  detail = 'standard',
  units = 'metric'
): Promise<string> {
  const names = kind === 'compare_models' ? MODELS : MEMBERS;
  const daily: Record<string, unknown> = { time: ['2026-12-31'] };
  const lists: Record<string, (number | null)[]> = {
    temperature_2m_max: highs, temperature_2m_min: [10], precipitation_sum: amounts, wind_speed_10m_max: [12], weather_code: codes
  };
  for (const [variable, list] of Object.entries(lists)) {
    names.forEach((name, i) => { daily[`${variable}_${name}`] = [list[Math.min(i, list.length - 1)]]; });
  }
  const body = { latitude: 52, longitude: 13, timezone: 'Europe/Berlin', utc_offset_seconds: 3600, elevation: 40, daily };
  const service = {
    getModelComparison: () => Promise.resolve(body), getEnsembleSpread: () => Promise.resolve(body),
    getWeatherDescription: (code: number) => `WX-${code}`
  };
  return textOf(await handleGetForecast(
    { latitude: 52.5, longitude: 13.4, days: 1, units: units as 'metric', detail: detail as 'standard', [kind]: true },
    NONE, service as unknown as OpenMeteoService, NONE, NONE));
}

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-31T08:00:00Z') }); });
afterEach(() => { vi.useRealTimers(); });

describe('amountsDifferWidely', () => {
  it.each([
    [[1.3, 21.2], 'mm', true],
    [[2.5, 7.5], 'mm', true],
    [[2.51, 7.51], 'mm', false], // under three times
    [[2.4, 7.39], 'mm', false],  // under 5 mm
    [[0.3, 0.9], 'mm', false],
    [[40, 46], 'mm', false],
    [[0.1, 0.3], 'inch', true],
    [[0.09, 0.28], 'inch', false],
    [[21.2], 'mm', false],
    [[], 'mm', false]
  ] as const)('%j %s: %s', (amounts, unit, expected) => {
    expect(amountsDifferWidely(amounts, unit)).toBe(expected);
  });
});

it('counts light rain, drizzle, snow and storms only, and only with a code and an amount', () => {
  const light = (code: number | null, amount: number | null): number => countLightPrecipitation([{ code, amount }], 'mm');
  expect([51, 61, 71, 80, 85, 95].map(code => light(code, 0.1))).toEqual([1, 1, 1, 1, 1, 1]);
  expect([0, 3, 45].map(code => light(code, 0.1))).toEqual([0, 0, 0]);
  expect([light(51, 0), light(51, 0.24), light(51, 0.25), light(null, 0.1), light(51, null)]).toEqual([1, 1, 0, 0, 0]);
});

describe('compare_models: the agreement word', () => {
  const wide = { amounts: [1.3, 4, 8, 12, 21.2], codes: [61] };

  it('is Moderate with the reason when all models are wet and the amounts are far apart', async () => {
    const text = await render('compare_models', wide);
    expect(text).toContain('**Agreement:** Moderate — precipitation amounts differ widely\n');
    expect(text).toContain('5 of 5 models predict measurable precipitation (1.30–21.20 mm)');
    expect(text).toContain('0 good, 1 moderate, 0 low');
    expect(await render('compare_models', wide, 'summary')).toContain('— Moderate agreement, precipitation amounts differ widely\n');
  });

  it('stays Good, with no added words, when the amounts are near each other or all are dry', async () => {
    for (const amounts of [[4, 5, 6, 7, 8], [0]]) {
      expect(await render('compare_models', { amounts })).toContain('**Agreement:** Good\n');
    }
  });

  it('stays Low on a wide temperature spread, and gives both reasons', async () => {
    expect(await render('compare_models', { ...wide, highs: [20, 20, 20, 20, 32] }))
      .toContain('**Agreement:** Low — driven by UKMO; precipitation amounts differ widely\n');
    expect(await render('compare_models', { ...wide, highs: [10, 15, 20, 25, 30] }))
      .toContain('**Agreement:** Low — models broadly split; precipitation amounts differ widely\n');
  });

  it('says nothing about amounts when one model is dry or too few gave one', async () => {
    expect(await render('compare_models', { amounts: [0, 4, 8, 12, 21.2] })).not.toContain('differ widely');
    const few = await render('compare_models', { amounts: [1.3, 21.2, null] });
    expect(few).toContain('**Agreement:** Good (temperature only;');
    expect(few).not.toContain('differ widely');
  });
});

describe('light rain beside the count of wet models or members', () => {
  it('ensemble_spread names it, in the unit of the call', async () => {
    const amounts = [...Array<number>(8).fill(0.1), 0];
    const codes = [...Array<number>(8).fill(51), 1];
    const text = await render('ensemble_spread', { amounts, codes });
    expect(text).toContain('0 of 20 members (0%) produce measurable precipitation; 8 show rain or snow of less than 0.25 mm, not counted here\n');
    expect(text).toContain('40% rain');
    expect(await render('ensemble_spread', { amounts: amounts.map(a => a / 25), codes }, 'standard', 'imperial'))
      .toContain('; 8 show rain or snow of less than 0.01 in, not counted here\n');
  });

  it('starts at a tenth of the members', async () => {
    const some = (n: number): Values => ({ amounts: [...Array<number>(n).fill(0.1), 0], codes: [...Array<number>(n).fill(51), 1] });
    expect(await render('ensemble_spread', some(1))).toContain('produce measurable precipitation\n');
    expect(await render('ensemble_spread', some(2))).toContain('; 2 show rain');
  });

  it('comes after the amounts of the wet ones', async () => {
    const text = await render('ensemble_spread', { amounts: [1, 2, 0.1, 0.1, 0], codes: [61, 61, 51, 51, 1] });
    expect(text).toContain('2 of 20 members (10%) produce measurable precipitation; 1.00–2.00 mm among those; 2 show rain or snow of less than 0.25 mm, not counted here\n');
  });

  it('compare_models names it for one model', async () => {
    expect(await render('compare_models', { amounts: [0.1, 0], codes: [51, 1] }))
      .toContain('0 of 5 models predict measurable precipitation; 1 shows rain or snow of less than 0.25 mm, not counted here\n');
  });
});
