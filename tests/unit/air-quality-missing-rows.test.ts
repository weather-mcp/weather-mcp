/**
 * An air quality answer whose hour list is damaged. Open-Meteo sends every hour of whole days in one UTC offset, so
 * any other list has lost something. It is not stored, no row is made up, no peak reads as complete, and an hour
 * that has ended is not shown.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetAirQuality } from '../../src/handlers/airQualityHandler.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { isWholeHourlyAxis } from '../../src/utils/answerClock.js';
import { hourlyLabels } from '../helpers/oneOffsetAnswer.js';

interface Place { zone: string; offsetHours: number; from: string; days: number }
const DETROIT: Place = { zone: 'America/Detroit', offsetHours: -5, from: '2026-12-22', days: 2 };
const POINT = { latitude: 43.8195, longitude: -84.7686 };
const HOUR = 3_600_000;

interface Row { time: string; aqi: number; uv: number }
interface Options {
  /** Hours from midnight of the first day: the reading and the clock of each call. */
  reading?: number;
  clock?: number[];
  place?: Place;
  change?: (rows: Row[]) => Row[];
}

const range = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const without = (...gone: number[]) => (rows: Row[]): Row[] => rows.filter((_, i) => !gone.includes(i));

/** The forecast of each call through the real service, and the number of requests. AQI 40 and UV 0 unless changed. */
async function forecasts({ reading = 0, clock = [reading], place = DETROIT, change = rows => rows }: Options) {
  const labels = hourlyLabels(place);
  const rows = change(labels.map(time => ({ time, aqi: 40, uv: 0 })));
  const body = {
    ...POINT, elevation: 258, timezone: place.zone, utc_offset_seconds: place.offsetHours * 3600,
    current: { time: labels[Math.floor(reading)], interval: 3600, us_aqi: 40 },
    hourly: { time: rows.map(r => r.time), us_aqi: rows.map(r => r.aqi), uv_index: rows.map(r => r.uv) }
  };
  const service = new OpenMeteoService();
  const request = vi.spyOn(service as unknown as { makeRequestToAirQuality: () => Promise<unknown> }, 'makeRequestToAirQuality')
    .mockImplementation(() => Promise.resolve(structuredClone(body)));
  const texts: string[] = [];
  for (const hour of clock) {
    vi.setSystemTime(Date.parse(`${place.from}T00:00Z`) + (hour - place.offsetHours) * HOUR);
    const result = await handleGetAirQuality({ ...POINT, forecast: true, forecast_days: place.days }, service, {} as never, {} as never);
    texts.push(result.content[0].text.split('## Air Quality Forecast\n\n')[1]);
  }
  return { texts, requests: request.mock.calls.length };
}

/** The note, the headings and the periods. */
const linesOf = (text: string): string[] => text.split('\n').filter(line => /^(### |- |\*Hours are|\*No AQI)/.test(line));

const NOTE = '*Hours are missing from this forecast, so a peak below can be too low.*';
const TODAY = '### Tuesday, Dec 22 — peak US AQI';
const TOMORROW = '### Wednesday, Dec 23 — peak US AQI';
const LOW = '40 (Good) or higher (data incomplete) · UV not known (data incomplete)';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('a damaged hour list', () => {
  it('one hour is missing: the note, and every peak of the answer is a lower bound', async () => {
    const { texts: [text] } = await forecasts({ change: without(14) });
    expect(linesOf(text)).toEqual([
      NOTE,
      `${TODAY} ${LOW}`,
      '- **12 AM – 5 AM:** US AQI 40 (Good) or higher',
      '- **6 AM – 11 AM:** US AQI 40 (Good) or higher',
      '- **12 PM – 5 PM:** US AQI 40 (Good) or higher',
      '- **6 PM – 11 PM:** US AQI 40 (Good) or higher',
      `${TOMORROW} ${LOW}`,
      '- **12 AM – 5 AM:** US AQI 40 (Good) or higher',
      '- **6 AM – 11 AM:** US AQI 40 (Good) or higher',
      '- **12 PM – 5 PM:** US AQI 40 (Good) or higher',
      '- **6 PM – 11 PM:** US AQI 40 (Good) or higher'
    ]);
    expect(text).toContain('*Forecast covers 47 hours across 2 day(s).');
  });

  it('a high AQI and a strong UV that came stay', async () => {
    const { texts: [text] } = await forecasts({
      change: rows => without(14)(rows.map((r, i) => (i === 13 ? { ...r, aqi: 320, uv: 9 } : r)))
    });
    expect(linesOf(text).slice(1, 3)).toEqual([
      `${TODAY} 320 (Hazardous) or higher (data incomplete) · UV 9 (Very High) or higher (data incomplete)`,
      '- **UV 3 or higher:** hours not known (the UV data for this day is incomplete)'
    ]);
    expect(text).toContain('- **12 PM – 5 PM:** US AQI 40-320 (Hazardous) or higher\n');
  });

  it('the first hours of tomorrow are missing: a call after midnight asks again and still says so', async () => {
    const { texts, requests } = await forecasts({ reading: 23, clock: [23.9, 24.1], change: without(...range(24, 40)) });
    expect(requests).toBe(2);
    expect(linesOf(texts[1])).toEqual([
      NOTE,
      `${TOMORROW} ${LOW}`,
      '- **5 PM – 5 PM:** US AQI 40 (Good) or higher',
      '- **6 PM – 11 PM:** US AQI 40 (Good) or higher'
    ]);
  });

  it('the running hours are missing: the list starts at the next one that came, under the note', async () => {
    const { texts: [text] } = await forecasts({ reading: 6, change: without(...range(6, 11)) });
    expect(linesOf(text).slice(0, 3)).toEqual([NOTE, `${TODAY} ${LOW}`, '- **12 PM – 5 PM:** US AQI 40 (Good) or higher']);
  });

  it('the running hour is missing: the hour before it has ended and sets no peak', async () => {
    const change = (rows: Row[]): Row[] => without(14)(rows.map((r, i) => (i === 13 ? { ...r, aqi: 320, uv: 9 } : r)));
    const { texts, requests } = await forecasts({ reading: 13, clock: [13.9, 14.1], change });
    expect(requests).toBe(2);
    expect(linesOf(texts[0])[1]).toContain('320 (Hazardous)');
    expect(linesOf(texts[1]).slice(1, 3)).toEqual([`${TODAY} ${LOW}`, '- **3 PM – 5 PM:** US AQI 40 (Good) or higher']);
  });

  it('the list does not start at midnight', async () => {
    const { texts: [text], requests } = await forecasts({ reading: 17, clock: [17, 17.1], change: rows => rows.slice(17) });
    expect(linesOf(text).slice(0, 2)).toEqual([NOTE, `${TODAY} ${LOW}`]);
    expect(requests).toBe(2);
  });

  it('a time off the hour adds no hour', async () => {
    const { texts: [text] } = await forecasts({ change: rows => rows.map((r, i) => (i === 14 ? { ...r, time: '2026-12-22T14:01' } : r)) });
    expect(linesOf(text).slice(0, 2)).toEqual([NOTE, `${TODAY} ${LOW}`]);
    expect(text).toContain('- **12 PM – 5 PM:** US AQI 40 (Good) or higher\n');
    expect(text).toContain('*Forecast covers 48 hours across 2 day(s).');
  });

  it('rows out of order are read in the order of time, and an ended one is not shown', async () => {
    const { texts: [text] } = await forecasts({
      reading: 12,
      change: rows => [...rows.slice(24), ...rows.slice(0, 24).map((r, i) => (i === 3 ? { ...r, aqi: 320 } : r))]
    });
    expect(linesOf(text).slice(0, 3)).toEqual([NOTE, `${TODAY} ${LOW}`, '- **12 PM – 5 PM:** US AQI 40 (Good) or higher']);
    expect(text).not.toContain('Hazardous');
  });
});

describe('a whole hour list', () => {
  it('is stored, has no note, and may claim a low peak', async () => {
    const { texts, requests } = await forecasts({ reading: 23, clock: [23.9, 24.1] });
    expect(requests).toBe(1);
    expect(linesOf(texts[1])[0]).toBe(`${TOMORROW} 40 (Good) · UV 0 (Low)`);
  });

  it.each([
    ['23', { zone: 'America/Detroit', offsetHours: -5, from: '2027-03-13', days: 3 }, 'Sunday, Mar 14'],
    ['25', { zone: 'America/Detroit', offsetHours: -4, from: '2026-10-31', days: 3 }, 'Sunday, Nov 1']
  ])('a day of %s hours is whole', async (_hours, place, label) => {
    const { texts: [text], requests } = await forecasts({ place, clock: [0, 0.5] });
    expect(requests).toBe(1);
    expect(text).toContain(`### ${label} — peak US AQI 40 (Good) · UV 0 (Low)\n`);
    expect(text).not.toMatch(/missing|or higher/);
  });
});

it.each([
  [[], false],
  [['2026-12-22T00:00'], true],
  [['2026-12-22T00:00', '2026-12-22T01:00', '2026-12-22T02:00'], true],
  [['2026-12-22T23:00', '2026-12-23T00:00'], false],
  [['2026-12-22T00:30', '2026-12-22T01:30'], false],
  [['2026-12-22T00:00', '2026-12-22T00:00'], false],
  [['2026-12-22T00:00', '2026-12-22T02:00'], false],
  [['2026-12-22T00:00', '2026-12-22T01:01'], false],
  [['2026-12-22T00:00', null], false],
  [[null, '2026-12-22T01:00'], false]
])('isWholeHourlyAxis(%j) is %s', (time, whole) => {
  expect(isWholeHourlyAxis(time)).toBe(whole);
});
