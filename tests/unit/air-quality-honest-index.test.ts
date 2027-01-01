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
    ['a European index alone', { european_aqi: 59, pm2_5: 48.7 }, PARIS],
    ['no particle part beside a European index', { us_aqi: 82, us_aqi_pm2_5: null, european_aqi: 59, pm2_5: 48.7 }, PARIS]
  ])('is absent with %s', async (_name, current, place) => {
    expect(await answer(current, undefined, place)).not.toContain('24-hour mean');
  });
});

describe('the averaging time of a US AQI on the second line (D3)', () => {
  const SECOND = '*US AQI: 82 (Moderate)*\n\n*The particle part of the US index is a 24-hour mean, so it lags when smoke arrives or clears.';

  it('stands under that line, once', async () => {
    const text = await answer({ us_aqi: 82, us_aqi_pm2_5: 70, european_aqi: 40, pm2_5: 48.7 }, undefined, PARIS);
    expect(text).toContain(`${SECOND} The PM2.5 above is for this hour.*\n\n`);
    expect(text.split('24-hour mean')).toHaveLength(2);
    expect(await answer({ us_aqi: 82, us_aqi_pm2_5: 70, european_aqi: 40, pm2_5: null }, undefined, PARIS)).toContain(`${SECOND}*\n\n`);
  });

  it('a US AQI that stands in for the European one has the note of the main index', async () => {
    const text = await answer({ us_aqi: 82, us_aqi_pm2_5: 82, european_aqi: null, pm2_5: 48.7 }, undefined, PARIS);
    expect(text).toContain(MEAN);
    expect(text.split('24-hour mean')).toHaveLength(2);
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

describe('the peak of a last day that ends early (D4)', () => {
  /** `rows` hours of index 40 from 00:00 of `from` on the labels of the source, asked in the first hour. */
  const headings = async (rows: number, from: string, timezone: string, offsetHours: number): Promise<string[]> => {
    const start = Date.parse(`${from}T00:00Z`);
    const label = (i: number): string => new Date(start + i * 3_600_000).toISOString().slice(0, 16);
    vi.setSystemTime(start - offsetHours * 3_600_000 + 600_000);
    const service = {
      getAirQuality: vi.fn().mockResolvedValue({
        latitude: 64.84, longitude: -147.72, generationtime_ms: 0.5, elevation: 130,
        utc_offset_seconds: offsetHours * 3600, timezone, timezone_abbreviation: timezone,
        current: { time: label(0), interval: 3600, us_aqi: 40 },
        current_units: {},
        hourly: { time: Array.from({ length: rows }, (_, i) => label(i)), us_aqi: Array.from({ length: rows }, () => 40) }
      })
    };
    const result = await handleGetAirQuality(
      { latitude: 64.84, longitude: -147.72, forecast: true, forecast_days: 7 }, service as never, {} as never, {} as never
    );
    return result.content[0].text.split('\n').filter((line) => line.startsWith('### ') || line.startsWith('*The data end'));
  };
  const PEAK = 'peak US AQI 40 (Good)';
  const SHORT = '*The data end before this day does, so its AQI peak can be higher than 40.*';

  it.each<[string, number, string, string, number, string[]]>([
    ['26 hours', 26, '2027-01-10', 'UTC', 0, [`Sunday, Jan 10 — ${PEAK}`, `Monday, Jan 11 — ${PEAK}`, SHORT]],
    ['23 hours', 23, '2027-01-10', 'UTC', 0, [`Sunday, Jan 10 — ${PEAK}`, SHORT]],
    ['48 hours', 48, '2027-01-10', 'UTC', 0, [`Sunday, Jan 10 — ${PEAK}`, `Monday, Jan 11 — ${PEAK}`]],
    ['whole days of India', 48, '2027-01-10', 'Asia/Kolkata', 5.5, [`Sunday, Jan 10 — ${PEAK}`, `Monday, Jan 11 — ${PEAK}`]],
    ['a last day of 23 hours', 48, '2027-03-13', 'America/Detroit', -5, [`Saturday, Mar 13 — ${PEAK}`, `Sunday, Mar 14 — ${PEAK}`]],
    ['a last day of 25 hours, whose last has no row', 48, '2026-10-31', 'America/Detroit', -4, [`Saturday, Oct 31 — ${PEAK}`, `Sunday, Nov 1 — ${PEAK}`, SHORT]],
    ['a day of 25 hours before the last', 72, '2026-10-31', 'America/Detroit', -4,
      [`Saturday, Oct 31 — ${PEAK}`, `Sunday, Nov 1 — ${PEAK}`, `Monday, Nov 2 — ${PEAK}`, SHORT]]
  ])('%s', async (_name, rows, from, zone, offset, expected) => {
    expect(await headings(rows, from, zone, offset)).toEqual(expected.map((text) => (text === SHORT ? text : `### ${text}`)));
  });

  it('the part hour of Newfoundland', async () => {
    expect((await headings(168, '2027-01-10', 'America/St_Johns', -3.5)).slice(-3)).toEqual([
      `### Friday, Jan 15 — ${PEAK}`, `### Saturday, Jan 16 — ${PEAK}`, SHORT
    ]);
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

  it.each([-1, 0, 0.4, 0.6, 0.999])('%s is refused', (aqhi) => {
    expect(parseAqhiObservation(observed(aqhi), 'ABCDE', NOW)).toEqual({ state: 'failed' });
    expect(parseAqhiPeriodForecast(forecast(aqhi), 'ABCDE', NOW)).toEqual({ state: 'failed' });
    expect(() => assertAqhiObservationBody(observed(aqhi), 'ABCDE')).toThrow();
  });

  it.each([1, 1.1, 11])('%s is read', (aqhi) => {
    expect(parseAqhiObservation(observed(aqhi), 'ABCDE', NOW).state).toBe('value');
    expect(parseAqhiPeriodForecast(forecast(aqhi), 'ABCDE', NOW).state).toBe('value');
  });
});
