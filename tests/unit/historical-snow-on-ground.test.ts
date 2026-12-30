/**
 * Snow on the ground in get_historical_weather: the header line of both Open-Meteo branches and the daily row line.
 * The series and its unit are named at every call. The header (before the first `## `) and the rows are read apart.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import { DataNotFoundError } from '../../src/errors/ApiError.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';

type Series = (number | null)[] | undefined;
type Body = Record<string, unknown>;
const HELSINKI = { latitude: 60.17, longitude: 24.94 };
// In winter, as the dates asked for, and far from a clock change for "two days ago".
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-01-15T18:00:00Z') });
});
afterEach(() => {
  vi.useRealTimers();
});

const HOURLY = { ...HELSINKI, start_date: '2010-12-24', end_date: '2010-12-26' };
const DAILY = { ...HELSINKI, start_date: '2010-12-01', end_date: '2011-01-10' };
const US = { units: 'imperial' };
const SI = { units: 'metric' };
const MODEL = ' (model value for the grid cell, not a measured depth)';

const base = { latitude: 60.2, longitude: 24.9, elevation: 11, timezone: 'Europe/Helsinki' };
const pad = (n: number): string => String(n).padStart(2, '0');

function hourly(depth: Series, unit: string | undefined, hours: number): Body {
  const time = Array.from({ length: hours }, (_, h) => `2010-12-${24 + Math.floor(h / 24)}T${pad(h % 24)}:00`);
  return {
    ...base,
    hourly_units: { snow_depth: unit },
    hourly: { time, temperature_2m: time.map(() => 20), wind_gusts_10m: time.map(() => 30), ...(depth && { snow_depth: depth }) }
  };
}
function daily(depth: Series, unit: string | undefined, days: number, snowfall: Series): Body {
  const time = Array.from({ length: days }, (_, d) => `2010-12-${pad(d + 1)}`);
  return {
    ...base,
    daily_units: { snow_depth_max: unit },
    daily: {
      time,
      temperature_2m_max: time.map(() => 20),
      temperature_2m_min: time.map(() => 10),
      wind_speed_10m_max: time.map(() => 12),
      wind_gusts_10m_max: time.map(() => 30),
      ...(snowfall && { snowfall_sum: snowfall }),
      ...(depth && { snow_depth_max: depth })
    }
  };
}

async function ask(args: Body, body: Body, noaa: () => Promise<unknown> = async () => ({ features: [] })): Promise<string> {
  const result = await handleGetHistoricalWeather(
    args,
    { getHistoricalObservations: vi.fn(noaa) } as unknown as NOAAService,
    { getHistoricalWeather: vi.fn().mockResolvedValue(body), getWeatherDescription: () => 'x' } as unknown as OpenMeteoService,
    {} as LocationStore,
    {} as GeocodingService
  );
  return result.content.map(block => block.text).join('\n');
}
const header = (text: string): string[] => text.slice(0, text.indexOf('\n## ')).split('\n');
const snowHeader = (text: string): string[] => header(text).filter(l => l.startsWith('- **Snow on the ground:**'));
const sections = (text: string): string[][] => text.split(/^## /m).slice(1).map(s => s.trimEnd().split('\n').slice(1));
const without = (text: string): string => text.replace(/^- \*\*Snow (on the ground|on Ground):\*\*.*\n/gm, '');

describe.each([
  ['by hour', HOURLY, 'hours', (s: Series, u: string | undefined) => hourly(s, u, 4)],
  ['by day', DAILY, 'days', (s: Series, u: string | undefined) => daily(s, u, 4, undefined)]
] as const)('%s: the header line', (_name, range, noun, body) => {
  it.each<[string, (number | null)[], string, string]>([
    ['a range', [0.36, 0.4, 0.38, 0.4], `14 to 16 in${MODEL}`, `36 to 40 cm${MODEL}`],
    ['no snow', [0, 0, 0, 0], 'none (model value for the grid cell)', 'none (model value for the grid cell)'],
    ['no value', [null, null, null, null], 'no value for these dates', 'no value for these dates'],
    ['some missing', [null, null, 0.36, 0.4], `14 to 16 in; 2 of 4 ${noun} have a value${MODEL}`, `36 to 40 cm; 2 of 4 ${noun} have a value${MODEL}`],
    ['ice', [33.33, 33.33, 33.33, 33.33], '10 m (33 ft) or more in the model, as on permanent ice; not shown as a depth', '10 m (33 ft) or more in the model, as on permanent ice; not shown as a depth']
  ])('%s', async (_case, series, inches, centimetres) => {
    expect(snowHeader(await ask({ ...range, ...US }, body(series, 'm')))).toEqual([`- **Snow on the ground:** ${inches}`]);
    expect(snowHeader(await ask({ ...range, ...SI }, body(series, 'm')))).toEqual([`- **Snow on the ground:** ${centimetres}`]);
  });

  it('reads the unit from the answer, and prints by the precipitation unit', async () => {
    const text = await ask({ ...range, ...US, precipitation_unit: 'mm' }, body([1.345, 1.345, 1.345, 1.345], 'ft'));
    expect(snowHeader(text)).toEqual([`- **Snow on the ground:** 41 cm${MODEL}`]);
  });

  it('stands between the gust line and the source, with or without a gust', async () => {
    const labels = (text: string): string[] => header(text).map(l => l.split(':**')[0]).slice(-4).filter(Boolean);
    const withGust = body([0.4, 0.4, 0.4, 0.4], 'm');
    expect(labels(await ask({ ...range, ...US }, withGust)).slice(-3)).toEqual(['- **Strongest gust', '- **Snow on the ground', '- **Data source']);
    const block = (withGust.hourly ?? withGust.daily) as Body;
    delete block.wind_gusts_10m;
    delete block.wind_gusts_10m_max;
    expect(labels(await ask({ ...range, ...US }, withGust)).slice(-2)).toEqual(['- **Snow on the ground', '- **Data source']);
  });

  it('adds nothing else: the text without the new lines is the text without the series', async () => {
    const before = await ask({ ...range, ...US }, body(undefined, undefined));
    // These lists are far shorter than the range, and the line that says so by hour names the snow too.
    expect(before.replace(/^- \*\*Hours missing:\*\*.*\n/m, '').toLowerCase()).not.toContain('snow on');
    expect(without(await ask({ ...range, ...US }, body([0.4, 0.4, null, 0.3], 'm')))).toBe(before);
  });
});

it.each([
  [
    'by hour',
    HOURLY,
    hourly(undefined, undefined, 2),
    [
      '# Historical Weather Observations (Hourly)',
      '',
      '- **Period:** 2010-12-24 to 2010-12-26',
      '- **Location:** 60.2000°N, 24.9000°E (36ft elevation)',
      '- **Number of observations:** 2',
      '- **Hours missing:** some hours are missing from the answer of the source, so a stronger gust, or less or more snow on the ground, is possible',
      '- **Strongest gust:** 30 mph, in the hour to Dec 24, 2010, 12:00 AM (model value for the grid cell, not a measured peak)',
      '- **Data source:** Open-Meteo Historical Weather API (Reanalysis)',
      '',
      '## Dec 24, 2010, 12:00 AM',
      '- **Temperature:** 20°F',
      '',
      '## Dec 24, 2010, 1:00 AM',
      '- **Temperature:** 20°F',
      '',
      ''
    ]
  ],
  [
    'by day',
    DAILY,
    daily(undefined, undefined, 2, undefined),
    [
      '# Historical Weather Data (Daily Summaries)',
      '',
      '- **Period:** 2010-12-01 to 2011-01-10',
      '- **Location:** 60.2000°N, 24.9000°E (36ft elevation)',
      '- **Number of days:** 2',
      '- **Degree days (base 65°F, from daily high and low):** 100 heating · 0 cooling over 2 days',
      '- **Strongest gust:** 30 mph, Dec 1, 2010 (model value for the grid cell, not a measured peak)',
      '- **Data source:** Open-Meteo Historical Weather API (Reanalysis)',
      '',
      '## Dec 1, 2010',
      '- **High Temperature:** 20°F',
      '- **Low Temperature:** 10°F',
      '- **Max Wind Speed:** 12 mph',
      '- **Max Wind Gust:** 30 mph',
      '',
      '## Dec 2, 2010',
      '- **High Temperature:** 20°F',
      '- **Low Temperature:** 10°F',
      '- **Max Wind Speed:** 12 mph',
      '- **Max Wind Gust:** 30 mph',
      '',
      ''
    ]
  ]
])('%s: an answer without the series reads as it did in v1.99.0', async (_name, range, body, lines) => {
  expect((await ask({ ...range, ...US }, body)).split('\n')).toEqual(lines);
});

it('by hour: the header has the hours that `limit` cuts, and no row has a depth', async () => {
  const series = Array.from({ length: 72 }, (_, h) => (h === 40 ? 0.1 : h === 60 ? 0.9 : 0.4));
  const text = await ask({ ...HOURLY, ...SI, limit: 10 }, hourly(series, 'm', 72));
  expect(snowHeader(text)).toEqual([`- **Snow on the ground:** 10 to 90 cm${MODEL}`]);
  expect(sections(text)).toHaveLength(10);
  expect(text).not.toContain('Snow on Ground');
});

it('by day: the row has the depth between the snowfall and the wind, and only for a day with snow', async () => {
  const text = await ask({ ...DAILY, ...US }, daily([0.41, 0.41, 0, null, 12], 'm', 5, [1, 0, 0, 0, 0]));
  const tail = sections(text).slice(0, 5).map(lines => lines.filter(l => /Snow|Max Wind Speed/.test(l)));
  const wind = '- **Max Wind Speed:** 12 mph';
  expect(tail).toEqual([
    ['- **Snowfall:** 1.0 in', '- **Snow on Ground:** 16.1 in', wind],
    ['- **Snow on Ground:** 16.1 in', wind],
    [wind],
    [wind],
    [wind]
  ]);
});

it.each([
  ['imperial', US, '16.1 in', '11.8 in'],
  ['metric', SI, '41.0 cm', '30.0 cm'],
  ['millimetres only', { ...US, precipitation_unit: 'mm' }, '41.0 cm', '30.0 cm']
])('by day: each row has its own depth, from feet to the reader\'s unit: %s', async (_name, units, first, third) => {
  const text = await ask({ ...DAILY, ...units }, daily([1.345, null, 0.984], 'ft', 3, undefined));
  expect(sections(text).slice(0, 3).map(lines => lines.filter(l => l.includes('Snow on Ground')))).toEqual([
    [`- **Snow on Ground:** ${first}`],
    [],
    [`- **Snow on Ground:** ${third}`]
  ]);
});

describe('recent US dates', () => {
  const day = (back: number): string => new Date(Date.now() - back * 86_400_000).toISOString().slice(0, 10);
  const args = () => ({ latitude: 41.88, longitude: -87.63, start_date: day(2), end_date: day(1), ...US });
  const archive = hourly([0.4, 0.4], 'm', 2);

  it('the NOAA answer has no line', async () => {
    const reading = { properties: { timestamp: `${day(1)}T12:00:00+00:00`, temperature: { value: 1, unitCode: 'wmoUnit:degC' } } };
    const text = await ask(args(), archive, async () => ({ features: [reading] }));
    expect(text).toContain('NOAA');
    expect(snowHeader(text)).toEqual([]);
  });

  it('the archive answer that replaces a failed NOAA read has it', async () => {
    const text = await ask(args(), archive, async () => { throw new DataNotFoundError('NOAA', 'no stations'); });
    expect(snowHeader(text)).toEqual([`- **Snow on the ground:** 16 in${MODEL}`]);
  });
});
