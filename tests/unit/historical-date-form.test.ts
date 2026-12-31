/**
 * Past weather and the air-quality observation time name the month, in the clock the reader asked for,
 * whatever language this computer is set to. Driven through the handlers.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import { formatNamedDate, formatNamedDateTime } from '../../src/utils/timezone.js';
import { DateTime } from 'luxon';
import { textOf } from '../helpers/toolResult.js';

const plain = (text: string): string => text.replace(/[\u202F\u00A0]/g, ' ');
const linesWith = (text: string, start: string): string[] => plain(text).split('\n').filter(l => l.startsWith(start));

const LONDON = { latitude: 51.5074, longitude: -0.1278 };
const REYKJAVIK = { latitude: 64.1466, longitude: -21.9426 }; // no clock change, so the range is in one offset
const SEATTLE = { latitude: 47.6062, longitude: -122.3321 };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-04-05T12:00:00Z'));
});
afterEach(() => vi.useRealTimers());

function archive(block: Record<string, unknown>): never {
  return {
    getHistoricalWeather: vi.fn().mockResolvedValue({
      ...LONDON, elevation: 20, timezone: 'Europe/London', ...block
    }),
    getWeatherDescription: () => 'Clear sky'
  } as never;
}

async function past(args: Record<string, unknown>, noaa: unknown, openMeteo: unknown): Promise<string> {
  return textOf(await handleGetHistoricalWeather(args, noaa as never, openMeteo as never, {} as never, {} as never));
}

describe('past weather from the archive', () => {
  const hourly = { hourly: { time: ['2024-04-03T05:00', '2024-04-03T17:00'], temperature_2m: [9, 12], wind_speed_10m: [5, 9], wind_gusts_10m: [10, 42] } };
  const range = { ...LONDON, start_date: '2024-04-03', end_date: '2024-04-03' };

  it.each([
    ['12h', '## Apr 3, 2024, 5:00 AM', 'Apr 3, 2024, 5:00 PM'],
    ['24h', '## Apr 3, 2024, 05:00', 'Apr 3, 2024, 17:00']
  ])('by hour, %s clock: headings and the strongest gust', async (clock, first, gust) => {
    const text = await past({ ...range, time_format: clock }, {}, archive(hourly));
    expect(linesWith(text, '## ')).toEqual([first, `## ${gust}`]);
    expect(linesWith(text, '- **Strongest gust:**')[0]).toContain(gust);
  });

  it('by day', async () => {
    const text = await past(
      { ...REYKJAVIK, start_date: '2024-03-04', end_date: '2024-04-10' },
      {},
      archive({ daily: { time: ['2024-03-04', '2024-04-03'], temperature_2m_max: [9, 12], temperature_2m_min: [1, 2], wind_gusts_10m_max: [10, 42] } })
    );
    expect(linesWith(text, '## ')).toEqual(['## Mar 4, 2024', '## Apr 3, 2024']);
    expect(linesWith(text, '- **Strongest gust:**')[0]).toContain('Apr 3, 2024');
  });
});

describe('past weather from a US station', () => {
  const at = (timestamp: string): unknown => ({ properties: { timestamp, temperature: { unitCode: 'wmoUnit:degC', value: 20 } } });

  // The hour is built from the zone's own rules, which a time zone database can change (G259).
  const local = DateTime.fromISO('2026-04-03T23:53:00Z', { zone: 'America/Los_Angeles' });

  it.each([
    ['12h', `Apr 3, 2026, ${local.toFormat('h')}:53 ${local.toFormat('a')}`],
    ['24h', `Apr 3, 2026, ${local.toFormat('HH')}:53`]
  ])('%s clock: the heading keeps its minutes, and the end note has the same form', async (clock, time) => {
    const noaa = { getHistoricalObservations: vi.fn().mockResolvedValue({ features: [at('2026-04-03T23:53:00+00:00')] }) };
    const text = await past({ ...SEATTLE, start_date: '2026-04-03', end_date: '2026-04-04', time_format: clock }, noaa, {});
    expect(linesWith(text, '## ')[0]).toBe(`## ${time}`);
    expect(linesWith(text, '*Observations end')[0]).toContain(`*Observations end ${time};`);
  });
});

describe('the air-quality observation time', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it.each([
    ['12h', '2026-04-03T17:00', 'Apr 3, 2026, 5:00 PM'],
    ['24h', '2026-04-03T17:00', 'Apr 3, 2026, 17:00'],
    ['12h', '2026-03-04T05:00', 'Mar 4, 2026, 5:00 AM']
  ])('follows the clock setting of the server: %s, %s', async (clock, time, expected) => {
    // The setting is read once, when its module loads (G21).
    vi.resetModules();
    vi.stubEnv('WEATHER_TIME_FORMAT', clock);
    const { handleGetAirQuality } = await import('../../src/handlers/airQualityHandler.js');
    const service = {
      getAirQuality: vi.fn().mockResolvedValue({
        ...LONDON, elevation: 20, timezone: 'Europe/London', current: { time, interval: 3600, us_aqi: 55, european_aqi: 40 }
      })
    };
    const text = textOf(await handleGetAirQuality({ ...LONDON }, service as never, {} as never, {} as never));
    expect(linesWith(text, '**Modelled Values For:**')).toEqual([`**Modelled Values For:** ${expected}`]);
  });
});

describe('the air-quality time inside a weather summary', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it.each([
    ['24h', { time_format: '12h' }, 'Apr 3, 2026, 5:05 PM'],
    ['12h', { time_format: '24h' }, 'Apr 3, 2026, 17:05'],
    ['12h', { units: 'metric' }, 'Apr 3, 2026, 17:05'],
    ['24h', {}, 'Apr 3, 2026, 17:05']
  ])('server %s, call %j', async (server, args, expected) => {
    vi.resetModules();
    vi.stubEnv('WEATHER_TIME_FORMAT', server);
    const { handleGetWeatherSummary } = await import('../../src/handlers/weatherSummaryHandler.js');
    const service = {
      getAirQuality: vi.fn().mockResolvedValue({
        ...LONDON, elevation: 20, timezone: 'Europe/London', current: { time: '2026-04-03T17:05', interval: 3600, us_aqi: 55, european_aqi: 40 }
      })
    };
    const text = textOf(await handleGetWeatherSummary(
      { ...LONDON, include: ['air_quality'], ...args }, {} as never, service as never, {} as never, {} as never, {} as never
    ));
    expect(linesWith(text, '**Modelled Values For:**')).toEqual([`**Modelled Values For:** ${expected}`]);
  });
});

describe('the language of this computer', () => {
  it('does not reach the text: each date call names its own', () => {
    const at = new Date('2026-04-03T11:00:00Z');
    const day = vi.spyOn(Date.prototype, 'toLocaleDateString');
    const time = vi.spyOn(Date.prototype, 'toLocaleString');
    try {
      expect(formatNamedDate(at, 'UTC')).toBe('Apr 3, 2026');
      expect(formatNamedDateTime(at, '24h', 'UTC')).toBe('Apr 3, 2026, 11:00');
      expect(day.mock.calls.map(c => c[0])).toEqual(['en-US']);
      expect(time.mock.calls.map(c => c[0])).toEqual(['en-US']);
    } finally {
      day.mockRestore();
      time.mockRestore();
    }
  });
});
