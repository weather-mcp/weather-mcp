/**
 * The short day labels of the model comparison and the ensemble: the weekday alone up to seven listed days,
 * with the date above that, so no two lines have one label (D2 of .devdocs/plan-forecast-labels-and-empty-rows.md).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import { textOf } from '../helpers/toolResult.js';

const NONE = {} as never;
const REGINA = { latitude: 50.4452, longitude: -104.6189 };
const MODELS = ['best_match', 'gfs_seamless', 'ecmwf_ifs025', 'icon_seamless', 'gem_seamless', 'ukmo_seamless'];
type Block = Record<string, (string | number | null)[]>;

/** Dates from Thursday, 24 December 2026. */
const dates = (count: number): string[] =>
  Array.from({ length: count }, (_, i) => new Date(Date.UTC(2026, 11, 24 + i)).toISOString().slice(0, 10));

/** Highs of `count` days, with values in the first `withValues`. The spread is small up to day index 6, then wide. */
function highs(count: number, withValues: number, offset: number): (number | null)[] {
  return Array.from({ length: count }, (_, i) => (i < withValues ? 30 + offset * (i < 7 ? 0.5 : 4) : null));
}
const comparison = (count: number, withValues = count): Block => ({
  time: dates(count),
  ...Object.fromEntries(MODELS.map((m, i) => [`temperature_2m_max_${m}`, highs(count, withValues, i)])),
  ...Object.fromEntries(MODELS.map(m => [`precipitation_sum_${m}`, dates(count).map(() => 0)]))
});
const ensemble = (count: number, withValues = count): Block => ({
  time: dates(count),
  temperature_2m_max: highs(count, withValues, 2),
  ...Object.fromEntries([1, 2, 3, 4, 5].map(n => [`temperature_2m_max_member0${n}`, highs(count, withValues, n)])),
  ...Object.fromEntries([1, 2, 3, 4, 5].map(n => [`precipitation_sum_member0${n}`, dates(count).map(() => 0)]))
});

const VIEWS: [string, (count: number, withValues?: number) => Block, Record<string, unknown>, string][] = [
  ['compare_models', comparison, { compare_models: true }, 'Good'],
  ['ensemble_spread', ensemble, { ensemble_spread: true }, 'High']
];

async function render(daily: Block, days: number, args: Record<string, unknown>): Promise<string> {
  const body = { latitude: 50.45, longitude: -104.62, timezone: 'America/Regina', elevation: 577, daily };
  const service = {
    getModelComparison: vi.fn().mockResolvedValue(body),
    getEnsembleSpread: vi.fn().mockResolvedValue(body),
    getWeatherDescription: (code: number) => `WX-${code}`
  };
  return textOf(await handleGetForecast({ ...REGINA, days, ...args }, NONE, service as unknown as OpenMeteoService, NONE, NONE));
}
const labels = (text: string): string[] => [...text.matchAll(/^- \*\*(.+?):\*\*/gm)].map(m => m[1]);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-24T18:00:00Z') });
});
afterEach(() => {
  vi.useRealTimers();
});

describe.each(VIEWS)('%s', (_view, body, args, word) => {
  it('7 days: the weekday alone', async () => {
    const text = await render(body(7), 7, { ...args, detail: 'summary' });
    expect(labels(text)).toEqual(['Thu', 'Fri', 'Sat', 'Sun', 'Mon', 'Tue', 'Wed']);
  });

  it('8 days: every label has its date, across the end of the year', async () => {
    const text = await render(body(8), 8, { ...args, detail: 'summary' });
    expect(labels(text)).toEqual([
      'Thu, Dec 24', 'Fri, Dec 25', 'Sat, Dec 26', 'Sun, Dec 27', 'Mon, Dec 28', 'Tue, Dec 29', 'Wed, Dec 30', 'Thu, Dec 31'
    ]);
  });

  it('16 days: no two labels are the same', async () => {
    const found = labels(await render(body(16), 16, { ...args, detail: 'summary' }));
    expect(found).toHaveLength(16);
    expect(new Set(found).size).toBe(16);
    expect(found.slice(7, 9)).toEqual(['Thu, Dec 31', 'Fri, Jan 1']);
  });

  it.each(['summary', 'standard'])('the first line names the same date, detail %s', async detail => {
    expect(await render(body(16), 16, { ...args, detail })).toContain(`${word} through Wed, Dec 30, then `);
  });

  it('16 days asked for and 7 listed: the weekday alone', async () => {
    const text = await render(body(16, 7), 16, { ...args, detail: 'summary' });
    expect(labels(text)).toEqual(['Thu', 'Fri', 'Sat', 'Sun', 'Mon', 'Tue', 'Wed']);
    expect(text).toContain('9 further days beyond');
  });
});

describe('control: 7 days, as the code before this change wrote it', () => {
  it('compare_models', async () => {
    // The third day is wide, so the first line names a day
    const block = comparison(7);
    MODELS.forEach((m, i) => { block[`temperature_2m_max_${m}`][2] = 30 + i * 4; });
    expect(await render(block, 7, { compare_models: true, detail: 'summary' })).toMatchInlineSnapshot(`
      "# Weather Forecast (Model Comparison)

      **Location:** 50.4452, -104.6189
      **Timezone:** America/Regina
      **Forecast Days:** 7
      **Models compared:** GFS (NOAA), ECMWF IFS, ICON (DWD), GEM (Canada), UKMO (UK Met Office)
      **Reference:** Open-Meteo best_match blend

      **Model agreement:** Good through Fri, then diverging — 1 low-agreement day (temperature spread up to 16°F).

      - **Thu:** conditions not given, high 31–33°F — Good agreement
      - **Fri:** conditions not given, high 31–33°F — Good agreement
      - **Sat:** conditions not given, high 34–50°F — Low agreement
      - **Sun:** conditions not given, high 31–33°F — Good agreement
      - **Mon:** conditions not given, high 31–33°F — Good agreement
      - **Tue:** conditions not given, high 31–33°F — Good agreement
      - **Wed:** conditions not given, high 31–33°F — Good agreement

      *Not every model publishes a precipitation probability (UKMO does not), so probability counts can be lower than the model count.*

      ---
      *Data source: Open-Meteo (Global). Compared models: GFS, ECMWF, ICON, GEM, UKMO; reference line is Open-Meteo's best_match blend (not counted in spreads). Forecast spread across models is a proxy for uncertainty, not a guarantee — a tight spread can still be wrong. Model run times differ and are not shown.*
      "
    `);
  });

  it('ensemble_spread', async () => {
    const block = ensemble(7);
    [1, 2, 3, 4, 5].forEach(n => { block[`temperature_2m_max_member0${n}`][2] = 30 + n * 5; });
    expect(await render(block, 7, { ensemble_spread: true, detail: 'summary' })).toMatchInlineSnapshot(`
      "# Weather Forecast (Ensemble Spread)

      **Location:** 50.4452, -104.6189
      **Timezone:** America/Regina
      **Forecast Days:** 7
      **Model:** ECMWF IFS 0.25° ensemble (ENS) — 5 perturbed members + control run

      **Forecast confidence:** High through Fri, then decreasing — 1 low-confidence day (temperature spread up to 10°F).

      - **Thu:** Conditions not given, high 31–32°F — High confidence
      - **Fri:** Conditions not given, high 31–32°F — High confidence
      - **Sat:** Conditions not given, high 40–50°F — Low confidence
      - **Sun:** Conditions not given, high 31–32°F — High confidence
      - **Mon:** Conditions not given, high 31–32°F — High confidence
      - **Tue:** Conditions not given, high 31–32°F — High confidence
      - **Wed:** Conditions not given, high 31–32°F — High confidence

      ---
      *Data source: Open-Meteo (Ensemble API). Single-model spread: ECMWF IFS 0.25° ensemble (ENS), 5 perturbed members; the control run is shown as reference and not counted in spreads. Member fractions are raw model output, not calibrated probabilities — a confident ensemble can still be wrong. Confidence labels and spread bands are project heuristics.*
      "
    `);
  });
});
