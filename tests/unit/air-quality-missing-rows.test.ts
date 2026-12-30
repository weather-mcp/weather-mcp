/**
 * An hour that is missing from the air quality answer as a whole row, in every series. Without a row there was no
 * index to look at, so the day read as complete. The rows keep one UTC offset, so a clock change is no gap there.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetAirQuality } from '../../src/handlers/airQualityHandler.js';

interface Place { zone: string; offsetHours: number; from: string; days: number }
const DETROIT: Place = { zone: 'America/Detroit', offsetHours: -5, from: '2026-12-22', days: 1 };

/** The forecast's lines. AQI 40; UV `peak` from noon to 4 PM of the source's clock. `gone` are the rows cut out. */
async function lines(
  gone: number[],
  { place = DETROIT, peak = 0, now, reading = 0, edit }: {
    place?: Place; peak?: number; now?: number; reading?: number;
    edit?: (hourly: { time: string[]; us_aqi: Array<number | null>; uv_index: number[] }) => void;
  } = {}
): Promise<string[]> {
  const midnight = Date.parse(`${place.from}T00:00Z`);
  const label = (row: number): string => new Date(midnight + row * 3_600_000).toISOString().slice(0, 16);
  const rows = Array.from({ length: place.days * 24 }, (_, i) => i).filter(i => !gone.includes(i));
  const hourly = {
    time: rows.map(label),
    us_aqi: rows.map((): number | null => 40),
    uv_index: rows.map(i => (i % 24 >= 12 && i % 24 <= 16 ? peak : 0))
  };
  edit?.(hourly);
  const before = structuredClone(hourly);
  vi.setSystemTime(midnight + ((now ?? 0) - place.offsetHours) * 3_600_000);
  const service = {
    getAirQuality: vi.fn().mockResolvedValue({
      latitude: 43.8195, longitude: -84.7686, elevation: 258,
      timezone: place.zone, utc_offset_seconds: place.offsetHours * 3600,
      current: { time: label(reading), interval: 3600, us_aqi: 40 },
      hourly
    })
  };
  const args = { latitude: 43.8195, longitude: -84.7686, forecast: true };
  const result = await handleGetAirQuality(args, service as never, {} as never, {} as never);
  expect(hourly).toEqual(before);
  return result.content[0].text.split('## Air Quality Forecast\n')[1].split('\n')
    .filter(line => /^(### |- |\*Forecast|\*No AQI)/.test(line))
    .map(line => line.replace(/ Each period's.*/, ''));
}

const range = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const DAY = '### Tuesday, Dec 22 — peak US AQI 40 (Good)';

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
afterEach(() => vi.useRealTimers());

describe('get_air_quality: a missing row', () => {
  it('one hour: the UV is not known and its period counts the gap', async () => {
    expect(await lines([14])).toEqual([
      `${DAY} · UV not known (data incomplete)`,
      '- **12 AM – 5 AM:** US AQI 40 (Good)',
      '- **6 AM – 11 AM:** US AQI 40 (Good)',
      '- **12 PM – 5 PM:** US AQI 40 (Good); 1 of 6 hours missing',
      '- **6 PM – 11 PM:** US AQI 40 (Good)',
      '*Forecast covers 23 hours across 1 day(s).'
    ]);
  });

  it('strong sun beside it: the peak is a lower bound and no range bridges the hour', async () => {
    const [heading, uv] = await lines([14], { peak: 7 });
    expect(heading).toBe(`${DAY} · UV 7 (High) or higher (data incomplete)`);
    expect(uv).toBe('- **UV 3 or higher:** hours not known (the UV data for this day is incomplete)');
  });

  it('a whole period is named', async () => {
    expect((await lines(range(12, 17))).slice(3)).toEqual([
      '- **12 PM – 5 PM:** not known (hours missing)',
      '- **6 PM – 11 PM:** US AQI 40 (Good)',
      '*Forecast covers 18 hours across 1 day(s).'
    ]);
  });

  it('a whole day is named', async () => {
    const found = await lines(range(24, 47), { place: { ...DETROIT, days: 3 } });
    expect(found.filter(line => line.startsWith('###'))).toEqual([
      `${DAY} · UV 0 (Low)`,
      '### Wednesday, Dec 23',
      '### Thursday, Dec 24 — peak US AQI 40 (Good) · UV 0 (Low)'
    ]);
    expect(found.at(-1)).toBe('*Forecast covers 48 hours across 3 day(s).');
  });

  it('missing hours at the start: the list begins at the first row that came, and the UV is not known', async () => {
    expect(await lines(range(9, 13), { now: 9, reading: 9 })).toEqual([
      `${DAY} · UV not known (data incomplete)`,
      '- **2 PM – 5 PM:** US AQI 40 (Good)',
      '- **6 PM – 11 PM:** US AQI 40 (Good)',
      '*Forecast covers 10 hours across 1 day(s).'
    ]);
  });

  it('the rest of today is missing: tomorrow is still a whole day', async () => {
    const found = await lines(range(20, 23), { place: { ...DETROIT, days: 2 }, now: 20, reading: 20 });
    expect(found[0]).toBe('### Wednesday, Dec 23 — peak US AQI 40 (Good) · UV 0 (Low)');
  });

  it('rows missing before the first hour shown change nothing', async () => {
    const at = { now: 12, reading: 12 };
    expect(await lines([5], at)).toEqual(await lines([], at));
  });

  it('rows missing after the last are the end of the data, as before', async () => {
    const found = await lines(range(20, 23));
    expect(found[0]).toBe(`${DAY} · UV 0 (Low)`);
    expect(found.slice(-2)).toEqual(['- **6 PM – 7 PM:** US AQI 40 (Good)', '*Forecast covers 20 hours across 1 day(s).']);
  });

  it('a time that is years ahead does not fill the answer', async () => {
    const found = await lines([], { edit: hourly => { hourly.time[23] = '2099-01-01T00:00'; } });
    expect(found.filter(line => line.startsWith('###'))).toHaveLength(2);
  });
});

describe.each([
  ['23', { zone: 'America/Detroit', offsetHours: -5, from: '2027-03-13', days: 3 }, 'Sunday, Mar 14'],
  ['25', { zone: 'America/Detroit', offsetHours: -4, from: '2026-10-31', days: 3 }, 'Sunday, Nov 1']
])('a day of %s hours', (_hours, place, label) => {
  const blockOf = (found: string[]): string[] => {
    const start = found.findIndex(line => line.startsWith(`### ${label}`));
    return found.slice(start, start + 6);
  };

  it('is whole with all its rows', async () => {
    const block = blockOf(await lines([], { place, peak: 7 }));
    expect(block[0]).toBe(`### ${label} — peak US AQI 40 (Good) · UV 7 (High)`);
    expect(block[1]).toMatch(/^- \*\*UV 3 or higher:\*\* \d+ [AP]M through \d+ PM$/);
    expect(block.join()).not.toContain('missing');
  });

  it('shows a row that is missing after the change', async () => {
    const block = blockOf(await lines([24 + 14], { place, peak: 7 }));
    expect(block[0]).toContain('UV 7 (High) or higher (data incomplete)');
    expect(block.filter(line => line.includes('hours missing'))).toEqual([
      '- **12 PM – 5 PM:** US AQI 40 (Good); 1 of 6 hours missing'
    ]);
  });
});
