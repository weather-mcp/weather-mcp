/** An amount above 0 never prints as 0: `under 0.01 in`. 0 itself, and every amount that prints, stay as they were. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import { ServiceUnavailableError } from '../../src/errors/ApiError.js';
import { formatAmount } from '../../src/utils/unitFormat.js';
import { IMPERIAL_PREFERENCES, METRIC_PREFERENCES, type UnitPreferences } from '../../src/config/units.js';
import { formatAgriculturalReport, resolveGddRule } from '../../src/utils/agriculture.js';
import { formatClimateTrendReport } from '../../src/utils/climateTrend.js';
import { textOf } from '../helpers/toolResult.js';

const NONE = {} as never;
const PLACE = { latitude: 48.85, longitude: 2.35 };
beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-01-10T00:20:00Z') }));
afterEach(() => vi.useRealTimers());

const lines = (result: Parameters<typeof textOf>[0], label: string): string[] =>
  textOf(result).split('\n').filter(l => l.includes(`**${label}:**`)).map(l => l.slice(l.indexOf(':** ') + 4));
const WORDS = { getWeatherDescription: (code: number) => `WX-${code}` };

describe('formatAmount', () => {
  it.each([
    [0, 'in', 2, '0.00 in'], [0.004, 'in', 2, 'under 0.01 in'], [0.006, 'in', 2, '0.01 in'], [0.04, 'mm', 2, '0.04 mm'],
    [0.04, 'in', 1, 'under 0.1 in'], [0.06, 'in', 1, '0.1 in'], [1.2, 'in', 2, '1.20 in']
  ])('%f %s to %i places: %s', (value, label, decimals, text) => expect(formatAmount(value, label, decimals)).toBe(text));
});

describe('the answers', () => {
  const hours = ['2026-01-10T01:00', '2026-01-10T02:00', '2026-01-10T03:00'];
  const forecastBody = {
    elevation: 40, timezone: 'Europe/Paris',
    hourly: { time: hours, temperature_2m: [3, 3, 3], precipitation: [0.004, 0, 0.2] },
    daily: { time: ['2026-01-10', '2026-01-11', '2026-01-12'], temperature_2m_max: [3, 3, 3], precipitation_sum: [0.004, 0, 0.2], precipitation_hours: [1, 0, 3] }
  };
  const forecast = (granularity: string) => handleGetForecast(
    { ...PLACE, source: 'openmeteo', granularity, days: 3 }, NONE,
    { getForecast: vi.fn().mockResolvedValue(forecastBody), ...WORDS } as never, NONE, NONE
  );
  it.each(['hourly', 'daily'])('%s forecast', async granularity => {
    expect(lines(await forecast(granularity), 'Precipitation')).toEqual(['under 0.01 in', '0.20 in']);
  });

  it('MET Norway, in both units', async () => {
    const day = (date: string, precipitationMm: number) =>
      ({ date, startsAt: `${date}T00:00:00.000+01:00`, hoursCovered: 24, complete: true, temperatureMaxC: 3, precipitationMm });
    const metno = async (args: Record<string, unknown>) => lines(await handleGetForecast(
      { ...PLACE, days: 3, ...args }, NONE,
      { getForecast: vi.fn().mockRejectedValue(new ServiceUnavailableError('OpenMeteo', new Error('down'))) } as never,
      NONE, NONE, undefined, undefined, undefined,
      { getForecast: vi.fn().mockResolvedValue({ timezone: 'Europe/Paris', days: [day('2026-01-10', 0.1), day('2026-01-11', 0), day('2026-01-12', 5)] }) } as never
    ), 'Precipitation');
    expect(await metno({ units: 'imperial' })).toEqual(['under 0.01 in', '0.20 in']);
    expect(await metno({ units: 'metric' })).toEqual(['0.1 mm', '5.0 mm']);
  });

  const past = (block: Record<string, unknown>, end_date: string) => handleGetHistoricalWeather(
    { ...PLACE, start_date: '2025-11-01', end_date }, NONE,
    { getHistoricalWeather: vi.fn().mockResolvedValue({ latitude: 48.85, longitude: 2.35, elevation: 40, utc_offset_seconds: 3600, timezone: 'Europe/Paris', ...block }), ...WORDS } as never,
    NONE, NONE
  );
  it('past weather by hour and by day; a dry day keeps its 0.00', async () => {
    const byHour = await past({ hourly: { time: ['2025-11-01T00:00', '2025-11-01T01:00'], precipitation: [0.004, 0], snowfall: [0.04, 0.3] } }, '2025-11-01');
    expect(lines(byHour, 'Precipitation')).toEqual(['under 0.01 in']);
    expect(lines(byHour, 'Snowfall')).toEqual(['under 0.1 in', '0.3 in']);
    const byDay = await past({ daily: { time: ['2025-11-01', '2025-11-02'], precipitation_sum: [0.004, 0], snowfall_sum: [0.04, 0] } }, '2025-12-20');
    expect(lines(byDay, 'Precipitation')).toEqual(['under 0.01 in', '0.00 in']);
    expect(lines(byDay, 'Snowfall')).toEqual(['under 0.1 in']);
  });

  it('agricultural table: the days and the total', () => {
    const forecast = {
      timezone: 'Europe/Paris', dates: ['2026-12-30', '2026-12-31'], tMaxC: [null, null], tMinC: [null, null], et0Mm: [0.1, 0], precipMm: [0.1, 0],
      soilTemperatureC: { '0cm': [null, null], '6cm': [null, null], '18cm': [null, null], '54cm': [null, null] },
      soilMoisture: { '0_to_1cm': [null, null], '1_to_3cm': [null, null], '3_to_9cm': [null, null], '9_to_27cm': [null, null], '27_to_81cm': [null, null] }
    };
    const rows = (prefs: UnitPreferences) => formatAgriculturalReport(
      { forecast, rule: resolveGddRule(undefined, undefined), prefs, season: { kind: 'none' } } as never
    ).split('\n').filter(l => /^\| (Wed|Thu|\*\*2-day)/.test(l)).map(l => l.split('|').slice(3, 5).map(c => c.trim()));
    expect(rows(IMPERIAL_PREFERENCES)).toEqual([['under 0.01', 'under 0.01'], ['0.00', '0.00'], ['under 0.01', 'under 0.01']]);
    expect(rows(METRIC_PREFERENCES)).toEqual([['0.1', '0.1'], ['0.0', '0.0'], ['0.1', '0.1']]);
  });

  it('model comparison: the list of the models', async () => {
    const day = (sum: number) => ({ daily: { time: ['2026-01-10'], temperature_2m_max: [60], temperature_2m_min: [40], precipitation_sum: [sum] } });
    const models: Record<string, number> = { gfs_seamless: 0.004, ecmwf_ifs025: 0, icon_seamless: 0.03 };
    const daily: Record<string, unknown> = { time: ['2026-01-10'] };
    for (const [model, sum] of [...Object.entries(models), ['best_match', 0.004] as const]) {
      for (const [name, values] of Object.entries(day(sum).daily)) if (name !== 'time') daily[`${name}_${model}`] = values;
    }
    const text = textOf(await handleGetForecast(
      { ...PLACE, compare_models: true, detail: 'full', days: 1, units: 'imperial' }, NONE,
      { getModelComparison: vi.fn().mockResolvedValue({ timezone: 'Europe/Paris', daily }), ...WORDS } as never, NONE, NONE
    ));
    expect(text).toMatch(/\*\*Per-model precipitation:\*\* .*under 0\.01, .* 0\.00, .* 0\.03 in/);
  });

  it('climate trend: the mean of a place with almost no rain', () => {
    const rows = Array.from({ length: 30 }, (_, i) => ({ year: 1990 + i, tempMeanC: 18, precipTotalMm: 0.4 }));
    const text = (prefs: UnitPreferences) => formatClimateTrendReport({
      rows, startYear: 1990, lastYear: 2019, prefs, incompleteYears: { temperature: [], precipitation: [] }
    });
    expect(text(IMPERIAL_PREFERENCES)).toContain('under 0.1 in');
    expect(text(METRIC_PREFERENCES)).toContain('under 1 mm');
  });
});
