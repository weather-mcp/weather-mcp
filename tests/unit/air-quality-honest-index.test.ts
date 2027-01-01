/**
 * What the air quality answer says about its index: the averaging time of the US AQI, the peak of a day with hours
 * missing, no index at all, and an AQHI below its scale (review findings D3, D4, D7 and D11).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetAirQuality } from '../../src/handlers/airQualityHandler.js';
import { assertAqhiObservationBody, parseAqhiObservation, parseAqhiPeriodForecast } from '../../src/utils/ecccAqhi.js';

type Values = Record<string, number | null | undefined>;

async function answer(
  current: Values,
  hourly?: Record<string, Array<number | null>>,
  place: [number, number] = [64.84, -147.72],
  clock = '2026-12-22T00:00'
): Promise<string> {
  const length = Object.values(hourly ?? {})[0]?.length ?? 0;
  const time = Array.from({ length }, (_, i) => `2026-12-${22 + Math.floor(i / 24)}T${String(i % 24).padStart(2, '0')}:00`);
  const service = {
    getAirQuality: vi.fn().mockResolvedValue({
      latitude: place[0],
      longitude: place[1],
      generationtime_ms: 0.5,
      utc_offset_seconds: 0,
      timezone: 'UTC',
      timezone_abbreviation: 'UTC',
      elevation: 130,
      current: { time: clock, interval: 3600, ...current },
      current_units: { pm2_5: 'μg/m³' },
      ...(hourly ? { hourly: { time, ...hourly } } : {})
    })
  };
  const result = await handleGetAirQuality(
    { latitude: place[0], longitude: place[1], forecast: hourly !== undefined },
    service as never, {} as never, {} as never
  );
  return result.content[0].text;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-22T00:10:00Z'));
});
afterEach(() => vi.useRealTimers());

const MEAN = '*The particle part of this index is a 24-hour mean, so it lags when smoke arrives or clears.';
const PARIS: [number, number] = [48.85, 2.35];

describe('the averaging time of the US AQI (D3)', () => {
  it('stands under a US AQI with a particle part', async () => {
    const text = await answer({ us_aqi: 82, us_aqi_pm2_5: 82, european_aqi: 59, pm2_5: 48.7 });
    expect(text).toContain(`${MEAN} The PM2.5 below is for this hour.*\n`);
    expect(text.indexOf(MEAN)).toBeLessThan(text.indexOf('**PM2.5'));
  });

  it('does not name a PM2.5 that is not shown', async () => {
    expect(await answer({ us_aqi: 82, us_aqi_pm2_5: 82, pm2_5: null })).toContain(`${MEAN}*\n`);
  });

  it.each<[string, Values, [number, number]?]>([
    ['no particle part', { us_aqi: 82, us_aqi_pm2_5: null, pm2_5: 48.7 }],
    ['a European index', { us_aqi: 82, us_aqi_pm2_5: 82, european_aqi: 59, pm2_5: 48.7 }, PARIS]
  ])('is absent with %s', async (_name, current, place) => {
    expect(await answer(current, undefined, place)).not.toContain('24-hour mean');
  });
});

describe('no index at all (D7)', () => {
  const NONE = '*No US or European air quality index is available for this point and hour. This says nothing about the air.*';

  it.each<[string, [number, number]]>([['US', [64.84, -147.72]], ['Europe', PARIS]])('is said: %s', async (_name, place) => {
    expect(await answer({ us_aqi: null, european_aqi: null, pm2_5: 3 }, undefined, place)).toContain(NONE);
  });

  it('is not said when either index is there', async () => {
    expect(await answer({ us_aqi: null, european_aqi: 20 })).not.toContain(NONE);
    expect(await answer({ us_aqi: 20, european_aqi: null })).not.toContain(NONE);
  });
});

describe('the peak of a day with hours missing (D4)', () => {
  const day = (from = 24, to = 24): Array<number | null> => Array.from({ length: 24 }, (_, h) => (h >= from && h < to ? null : 40));
  const headings = (text: string): string[] => text.split('\n').filter((line) => line.startsWith('### ') || line.includes('AQI peak is'));

  it('is a lower bound, also when the hours after the last known one are missing', async () => {
    expect(headings(await answer({ us_aqi: 40 }, { us_aqi: [...day(), ...day(2, 24)] }))).toEqual([
      '### Tuesday, Dec 22 — peak US AQI 40 (Good)',
      '### Wednesday, Dec 23 — peak US AQI 40 (Good) or higher (data incomplete)'
    ]);
  });

  it('is a lower bound with one hole in the day', async () => {
    expect(headings(await answer({ us_aqi: 40 }, { us_aqi: day(6, 7) }))).toEqual([
      '### Tuesday, Dec 22 — peak US AQI 40 (Good) or higher (data incomplete)'
    ]);
  });

  it('has a line of its own under a heading that already says it of the UV', async () => {
    const uv = [...day().map(() => 0), ...day().map(() => 0)];
    expect(headings(await answer({ us_aqi: 40 }, { us_aqi: [...day(), ...day(2, 24)], uv_index: uv })).slice(1)).toEqual([
      '### Wednesday, Dec 23 — peak US AQI 40 (Good) · UV not known (data incomplete)',
      '*The AQI peak is 40 or higher (data incomplete).*'
    ]);
  });

  it('hours that are over on the first day are not missing', async () => {
    vi.setSystemTime(new Date('2026-12-22T10:10:00Z'));
    const text = await answer({ us_aqi: 40 }, { us_aqi: day(0, 10) }, undefined, '2026-12-22T10:00');
    expect(headings(text)).toEqual(['### Tuesday, Dec 22 — peak US AQI 40 (Good)']);
  });
});

describe('an AQHI below its scale is no value (D11)', () => {
  const STAMP = '2026-12-22T00:00:00Z';
  const NOW = Date.parse('2026-12-22T00:10:00Z');
  const body = (properties: Record<string, unknown>): unknown => ({
    type: 'FeatureCollection', numberMatched: 1, numberReturned: 1,
    features: [{ type: 'Feature', properties: { location_id: 'ABCDE', ...properties } }]
  });
  const observed = (aqhi: number): unknown => body({ observation_datetime: STAMP, aqhi });
  const forecast = (aqhi: number): unknown => body({
    publication_datetime: STAMP, forecast_type: 'normal', forecast_period: { period_1: { forecast_period_en: 'Today', aqhi } }
  });

  it.each([-1, 0, 0.4])('%s is refused', (aqhi) => {
    expect(parseAqhiObservation(observed(aqhi), 'ABCDE', NOW)).toEqual({ state: 'failed' });
    expect(parseAqhiPeriodForecast(forecast(aqhi), 'ABCDE', NOW)).toEqual({ state: 'failed' });
    expect(() => assertAqhiObservationBody(observed(aqhi), 'ABCDE')).toThrow();
  });

  it.each([0.6, 1, 1.1, 11])('%s is read', (aqhi) => {
    expect(parseAqhiObservation(observed(aqhi), 'ABCDE', NOW).state).toBe('value');
    expect(parseAqhiPeriodForecast(forecast(aqhi), 'ABCDE', NOW).state).toBe('value');
  });
});
