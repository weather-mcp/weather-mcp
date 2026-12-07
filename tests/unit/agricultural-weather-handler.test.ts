/**
 * get_agricultural_weather handler, driven through `handleGetAgriculturalWeather` (G45) with a
 * fake `AgricultureSource` fed from the live captures in
 * tests/fixtures/open-meteo-agriculture/ (2026-12-07). The clock is fixed at 2026-12-07T18:00Z,
 * the day of the captures' first `daily.time` entry (G67), so a start_date check never drifts.
 *
 * The forecast is contract and propagates; the archive season total is a part that fails to one
 * fixed line with no error text and no `isError` key. Every rendered line is pinned whole
 * (G62, G65, G96).
 */
import { describe, it, expect, beforeEach, afterEach, vi, type MockInstance } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  handleGetAgriculturalWeather,
  type AgricultureSource
} from '../../src/handlers/agriculturalWeatherHandler.js';
import {
  parseAgriculturalForecast,
  seasonDaysFromArchive,
  type AgriculturalForecast
} from '../../src/utils/agriculture.js';
import type { DegreeDayInput } from '../../src/utils/degreeDays.js';
import { DataNotFoundError, InvalidLocationError } from '../../src/errors/ApiError.js';
import { markLogged } from '../../src/utils/loggedFailure.js';
import { clearCityGeocodeCache } from '../../src/utils/locationResolver.js';
import { logger } from '../../src/utils/logger.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';

type Json = Record<string, unknown>;

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'open-meteo-agriculture');
const raw = (name: string): Json => JSON.parse(readFileSync(join(dir, `${name}.json`), 'utf8')) as Json;
const IOWA = parseAgriculturalForecast(raw('iowa'));
const ATLANTIC = parseAgriculturalForecast(raw('atlantic'));

/** The fixtures' first daily.time is 2026-12-07; the clock is that day's afternoon UTC. */
const NOW = new Date(Date.UTC(2026, 11, 7, 18, 0, 0));
const FIRST_DATE = '2026-12-07';
const YESTERDAY = '2026-12-06';
const PLACE = 'Ankeny, Iowa';
const LAT = 41.6;
const LON = -93.6;

/** São Paulo with the null tail the design saw on 2026-12-06: the last 2 hours of every
 * hourly series null, so day 7's daily aggregates are null too. */
function saoPauloNullTail(): AgriculturalForecast {
  const body = raw('sao-paulo');
  const daily = body['daily'] as Json;
  for (const key of ['temperature_2m_max', 'temperature_2m_min', 'et0_fao_evapotranspiration', 'precipitation_sum']) {
    (daily[key] as (number | null)[])[6] = null;
  }
  const hourly = body['hourly'] as Json;
  for (const key of Object.keys(hourly)) {
    if (key === 'time') continue;
    const series = hourly[key] as (number | null)[];
    series[series.length - 1] = null;
    series[series.length - 2] = null;
  }
  return parseAgriculturalForecast(body);
}

/** A Nairobi-shaped body: Iowa's axes with constant warm values. */
function nairobiLike(): AgriculturalForecast {
  const body = raw('iowa');
  body['latitude'] = -1.25;
  body['longitude'] = 36.75;
  body['timezone'] = 'Africa/Nairobi';
  body['utc_offset_seconds'] = 10800;
  const daily = body['daily'] as Json;
  const fill = (n: number, v: number): number[] => Array.from({ length: n }, () => v);
  daily['temperature_2m_max'] = fill(7, 25);
  daily['temperature_2m_min'] = fill(7, 13);
  daily['et0_fao_evapotranspiration'] = fill(7, 4.2);
  daily['precipitation_sum'] = fill(7, 1.5);
  const hourly = body['hourly'] as Json;
  const hours = (hourly['time'] as string[]).length;
  ['0cm', '6cm', '18cm', '54cm'].forEach((d, i) => {
    hourly[`soil_temperature_${d}`] = fill(hours, 22 - i);
  });
  ['0_to_1cm', '1_to_3cm', '3_to_9cm', '9_to_27cm', '27_to_81cm'].forEach((l, i) => {
    hourly[`soil_moisture_${l}`] = fill(hours, 0.2 + i * 0.02);
  });
  return parseAgriculturalForecast(body);
}

function fakeSource(
  forecast: AgriculturalForecast | Error = IOWA,
  season: (start: string, end: string) => Promise<DegreeDayInput[]> = () =>
    Promise.resolve([{ max: 20, min: 10 }, { max: 15, min: 5 }])
) {
  const fns = {
    getAgriculturalForecast: vi.fn(() =>
      forecast instanceof Error ? Promise.reject(forecast) : Promise.resolve(forecast)
    ),
    getAgriculturalSeasonDays: vi.fn((_lat: number, _lon: number, start: string, end: string) => season(start, end))
  };
  return { fns, source: fns as unknown as AgricultureSource };
}

const store = { get: () => undefined, getAll: () => ({}) } as unknown as LocationStore;

function geocoder() {
  const geocode = vi.fn(() =>
    Promise.resolve([{ latitude: LAT, longitude: LON, display_name: PLACE, country_code: 'us' }])
  );
  return { geocode, service: { geocode } as unknown as GeocodingService };
}

async function run(args: Json, source: AgricultureSource, geo = geocoder()) {
  const result = await handleGetAgriculturalWeather(args, source, store, geo.service, NOW);
  return { result, text: result.content[0].text };
}

/** One `## ` section of the rendered text, up to the next `## ` heading or the ET0 note. */
function section(text: string, heading: string): string {
  const start = text.indexOf(`## ${heading}`);
  expect(start, `missing section ${heading}`).toBeGreaterThanOrEqual(0);
  const rest = text.slice(start);
  const ends = [rest.indexOf('\n\n## ', 1), rest.indexOf('\n\n*ET0 is')].filter(i => i > 0);
  return ends.length === 0 ? rest : rest.slice(0, Math.min(...ends));
}

const IOWA_CORN = [
  `**Location:** ${PLACE} (41.6000, -93.6000)`,
  '',
  '# Agricultural Weather',
  '',
  '*Modelled by DWD ICON via Open-Meteo for the grid cell at this point, not measured in the field; next 7 days.*',
  '',
  '## Daily',
  '',
  '| Date | GDD (°F-days) | ET0 (in) | Precipitation (in) |',
  '|---|---|---|---|',
  '| Mon Dec 7 | 0.0 | 0.04 | 0.00 |',
  '| Tue Dec 8 | 0.0 | 0.03 | 0.00 |',
  '| Wed Dec 9 | 0.0 | 0.03 | 0.00 |',
  '| Thu Dec 10 | 0.0 | 0.02 | 0.09 |',
  '| Fri Dec 11 | 0.0 | 0.03 | 0.00 |',
  '| Sat Dec 12 | 0.0 | 0.02 | 0.11 |',
  '| Sun Dec 13 | 0.0 | 0.05 | 0.00 |',
  '| **7-day total** | 0 | 0.23 | 0.20 |',
  '',
  '## Growing Degree Days',
  '',
  '- **Base:** 50 °F, upper cap 86 °F (corn; modified method: daily high and low held between base and cap). Crop bases and caps are project heuristics from common published conventions, not an official rating.',
  '- **Next 7 days:** 0 °F-days (7 of 7 days).',
  '',
  '## Soil Temperature (daily mean)',
  '',
  '| Date | 0 cm (surface) | 6 cm (2 in) | 18 cm (7 in) | 54 cm (21 in) |',
  '|---|---|---|---|---|',
  '| Mon Dec 7 | 36°F | 38°F | 42°F | 48°F |',
  '| Tue Dec 8 | 35°F | 37°F | 40°F | 47°F |',
  '| Wed Dec 9 | 35°F | 37°F | 39°F | 46°F |',
  '| Thu Dec 10 | 35°F | 37°F | 39°F | 46°F |',
  '| Fri Dec 11 | 35°F | 36°F | 38°F | 45°F |',
  '| Sat Dec 12 | 37°F | 38°F | 41°F | 45°F |',
  '| Sun Dec 13 | 32°F | 35°F | 38°F | 44°F |',
  '',
  '## Soil Moisture (daily mean, % water by volume)',
  '',
  '| Date | 0–1 cm | 1–3 cm | 3–9 cm | 9–27 cm | 27–81 cm |',
  '|---|---|---|---|---|---|',
  '| Mon Dec 7 | 31% | 31% | 31% | 31% | 27% |',
  '| Tue Dec 8 | 29% | 30% | 30% | 30% | 27% |',
  '| Wed Dec 9 | 29% | 29% | 29% | 29% | 27% |',
  '| Thu Dec 10 | 29% | 29% | 29% | 29% | 28% |',
  '| Fri Dec 11 | 29% | 29% | 29% | 29% | 28% |',
  '| Sat Dec 12 | 29% | 29% | 29% | 28% | 28% |',
  '| Sun Dec 13 | 28% | 28% | 28% | 28% | 28% |',
  '',
  "*ET0 is the FAO-56 reference evapotranspiration of a well-watered grass surface. A crop's water use is ET0 × that crop's coefficient, which is not computed here.*",
  '',
  '*Source: Open-Meteo (DWD ICON model)*'
].join('\n');

const BASE_LINE =
  '- **Base:** 50 °F, upper cap 86 °F (corn; modified method: daily high and low held between base and cap). Crop bases and caps are project heuristics from common published conventions, not an official rating.';
const NEXT_7_LINE = '- **Next 7 days:** 0 °F-days (7 of 7 days).';
const FAILED_LINE =
  '- **Since Dec 1:** could not be retrieved from the Open-Meteo archive; the 7-day total above still stands.';
/** The Iowa GDD section with a start_date of Dec 1 whose season part failed. */
const GDD_FAILED = ['## Growing Degree Days', '', BASE_LINE, NEXT_7_LINE, FAILED_LINE].join('\n');

let logSpies: MockInstance[];
let warn: MockInstance<typeof logger.warn>;

beforeEach(() => {
  clearCityGeocodeCache();
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  logSpies = [
    warn,
    vi.spyOn(logger, 'info').mockImplementation(() => undefined),
    vi.spyOn(logger, 'debug').mockImplementation(() => undefined),
    vi.spyOn(logger, 'error').mockImplementation(() => undefined)
  ];
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** Every argument of every logger call, serialised. */
function loggedText(): string {
  return logSpies
    .flatMap(spy => spy.mock.calls)
    .map(call => call.map(arg => (arg instanceof Error ? `${arg.name} ${arg.message}` : JSON.stringify(arg))).join(' '))
    .join('\n');
}

describe('get_agricultural_weather handler', () => {
  it('renders Iowa corn in imperial whole, with the location line and no isError key', async () => {
    const { fns, source } = fakeSource();
    const { result, text } = await run({ city_name: PLACE, crop: 'corn' }, source);
    expect(text).toBe(IOWA_CORN);
    expect(Object.keys(result)).toEqual(['content']);
    expect(fns.getAgriculturalForecast).toHaveBeenCalledTimes(1);
    expect(fns.getAgriculturalForecast).toHaveBeenCalledWith(LAT, LON);
    expect(fns.getAgriculturalSeasonDays).not.toHaveBeenCalled();
  });

  it('asks the archive for start_date through the day before the first forecast date, after the forecast resolved', async () => {
    let resolveForecast: (f: AgriculturalForecast) => void = () => undefined;
    const forecastPromise = new Promise<AgriculturalForecast>(resolve => {
      resolveForecast = resolve;
    });
    const fns = {
      getAgriculturalForecast: vi.fn(() => forecastPromise),
      getAgriculturalSeasonDays: vi.fn(() =>
        Promise.resolve<DegreeDayInput[]>([{ max: 20, min: 10 }, { max: 15, min: 5 }])
      )
    };
    const pending = handleGetAgriculturalWeather(
      { latitude: LAT, longitude: LON, crop: 'corn', start_date: '2026-12-05' },
      fns as unknown as AgricultureSource,
      store,
      geocoder().service,
      NOW
    );
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(fns.getAgriculturalForecast).toHaveBeenCalledTimes(1);
    expect(fns.getAgriculturalSeasonDays).not.toHaveBeenCalled();
    resolveForecast(IOWA);
    const result = await pending;
    expect(fns.getAgriculturalSeasonDays).toHaveBeenCalledTimes(1);
    expect(fns.getAgriculturalSeasonDays).toHaveBeenCalledWith(LAT, LON, '2026-12-05', YESTERDAY);

    // Corn: (20, 10) → 5 °C-days; (15, 5) clamps the low to 10 → 2.5; 7.5 × 1.8 = 13.5 → 14.
    expect(section(result.content[0].text, 'Growing Degree Days')).toBe(
      [
        '## Growing Degree Days',
        '',
        BASE_LINE,
        NEXT_7_LINE,
        '- **Since Dec 5 (through Dec 6, Open-Meteo archive):** 14 °F-days (2 of 2 days).',
        '- **Projected through Dec 13:** 14 °F-days.'
      ].join('\n')
    );
    expect(Object.keys(result)).toEqual(['content']);
  });

  it('makes no archive call for a start_date equal to the first forecast date', async () => {
    const { fns, source } = fakeSource();
    const { text } = await run({ latitude: LAT, longitude: LON, crop: 'corn', start_date: FIRST_DATE }, source);
    expect(fns.getAgriculturalSeasonDays).not.toHaveBeenCalled();
    expect(section(text, 'Growing Degree Days')).toBe(
      [
        '## Growing Degree Days',
        '',
        BASE_LINE,
        NEXT_7_LINE,
        '- **Since Dec 7 (forecast days only):** 0 °F-days through Dec 13 (7 of 7 days).'
      ].join('\n')
    );
  });

  describe('the archive rejecting', () => {
    const MESSAGE = `Archive failed for ${PLACE} at ${LAT}, ${LON}`;

    it('renders the fixed line, leaves the rest intact, warns once with class and code only', async () => {
      const error = Object.assign(new Error(MESSAGE), { code: 'ECONNRESET' });
      const { fns, source } = fakeSource(IOWA, () => Promise.reject(error));
      const { result, text } = await run({ city_name: PLACE, crop: 'corn', start_date: '2026-12-01' }, source);

      expect(fns.getAgriculturalSeasonDays).toHaveBeenCalledWith(LAT, LON, '2026-12-01', YESTERDAY);
      expect(section(text, 'Growing Degree Days')).toBe(GDD_FAILED);
      // Everything but the failure line is the no-start_date answer.
      expect(text.replace(`\n${FAILED_LINE}`, '')).toBe(IOWA_CORN);
      expect(Object.keys(result)).toEqual(['content']);

      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith('Agricultural season total unavailable', {
        service: 'OpenMeteo',
        errorClass: 'Error',
        code: 'ECONNRESET'
      });
    });

    it('carries no coordinate, place or error message in any logger argument', async () => {
      const error = new Error(MESSAGE);
      const { source } = fakeSource(IOWA, () => Promise.reject(error));
      await run({ city_name: PLACE, crop: 'corn', start_date: '2026-12-01' }, source);
      expect(warn).toHaveBeenCalledWith('Agricultural season total unavailable', {
        service: 'OpenMeteo',
        errorClass: 'Error'
      });
      const logged = loggedText();
      expect(logged).not.toMatch(/41[.,]\d|93[.,]\d|-1\.2|36\.7/);
      expect(logged).not.toContain('Ankeny');
      expect(logged).not.toContain('Archive failed');
    });

    it('writes no warn of its own when the service already logged the failure', async () => {
      const error = new Error(MESSAGE);
      markLogged(error);
      const { source } = fakeSource(IOWA, () => Promise.reject(error));
      const { text } = await run({ city_name: PLACE, crop: 'corn', start_date: '2026-12-01' }, source);
      expect(section(text, 'Growing Degree Days')).toBe(GDD_FAILED);
      expect(warn).not.toHaveBeenCalled();
    });

    it('renders the one fixed line for a multiline InvalidLocationError (the archive 400 shape)', async () => {
      const error = new InvalidLocationError('OpenMeteo', 'Invalid request\nstart_date is out of range\n## Injected', LAT, LON);
      const { source } = fakeSource(IOWA, () => Promise.reject(error));
      const { text } = await run({ city_name: PLACE, crop: 'corn', start_date: '2026-12-01' }, source);
      expect(section(text, 'Growing Degree Days')).toBe(GDD_FAILED);
      expect(text.replace(`\n${FAILED_LINE}`, '')).toBe(IOWA_CORN);
    });

    it('renders the one fixed line for a plain multiline Error', async () => {
      const error = new Error('line one\nline two\n- **Since Dec 1:** 999 °F-days');
      const { source } = fakeSource(IOWA, () => Promise.reject(error));
      const { text } = await run({ city_name: PLACE, crop: 'corn', start_date: '2026-12-01' }, source);
      expect(section(text, 'Growing Degree Days')).toBe(GDD_FAILED);
      expect(text.replace(`\n${FAILED_LINE}`, '')).toBe(IOWA_CORN);
    });

    it('renders the fixed line when the archive answer omits yesterday (the real parse refuses it)', async () => {
      // One row per date from Dec 1 through Dec 5: yesterday (Dec 6) is missing.
      const short = {
        daily_units: { time: 'iso8601', temperature_2m_max: '°C', temperature_2m_min: '°C' },
        daily: {
          time: ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05'],
          temperature_2m_max: [20, 20, 20, 20, 20],
          temperature_2m_min: [10, 10, 10, 10, 10]
        }
      };
      const { source } = fakeSource(IOWA, (start, end) =>
        Promise.resolve().then(() => seasonDaysFromArchive(short, start, end))
      );
      const { text } = await run({ city_name: PLACE, crop: 'corn', start_date: '2026-12-01' }, source);
      expect(section(text, 'Growing Degree Days')).toBe(GDD_FAILED);
    });

    it('renders the fixed line for the service mapping of that refusal (DataNotFoundError)', async () => {
      const error = new DataNotFoundError('OpenMeteo', 'Agricultural archive data is not usable at this location');
      const { source } = fakeSource(IOWA, () => Promise.reject(error));
      const { text } = await run({ city_name: PLACE, crop: 'corn', start_date: '2026-12-01' }, source);
      expect(section(text, 'Growing Degree Days')).toBe(GDD_FAILED);
      expect(warn).toHaveBeenCalledWith('Agricultural season total unavailable', {
        service: 'OpenMeteo',
        errorClass: 'DataNotFoundError'
      });
    });
  });

  it('rejects when the forecast rejects (contract)', async () => {
    const error = new DataNotFoundError('OpenMeteo', 'Agricultural forecast data is not usable at this location');
    const { fns, source } = fakeSource(error);
    await expect(run({ latitude: LAT, longitude: LON, crop: 'corn', start_date: '2026-12-01' }, source)).rejects.toBe(
      error
    );
    expect(fns.getAgriculturalSeasonDays).not.toHaveBeenCalled();
  });

  describe('a refused parameter makes no geocode and no request', () => {
    it.each([
      ['crop', { crop: 'rice' }],
      ['base_temperature out of range', { base_temperature: 200 }],
      ['base_temperature not a number', { base_temperature: '50' }],
      ['start_date not a date', { start_date: '2026-13-01' }],
      ['start_date in the future', { start_date: '2026-12-20' }],
      ['start_date more than 366 days ago', { start_date: '2025-12-01' }]
    ])('%s', async (_name, extra) => {
      const { fns, source } = fakeSource();
      const geo = geocoder();
      await expect(run({ city_name: PLACE, ...extra }, source, geo)).rejects.toThrow();
      expect(geo.geocode).not.toHaveBeenCalled();
      expect(fns.getAgriculturalForecast).not.toHaveBeenCalled();
      expect(fns.getAgriculturalSeasonDays).not.toHaveBeenCalled();
    });
  });

  it('renders the custom base as the caller sent it, in the call unit', async () => {
    const { source } = fakeSource();
    const { text } = await run({ latitude: LAT, longitude: LON, base_temperature: 41 }, source);
    expect(section(text, 'Growing Degree Days')).toBe(
      [
        '## Growing Degree Days',
        '',
        '- **Base:** 41 °F (custom base; simple average).',
        '- **Next 7 days:** 0 °F-days (7 of 7 days).'
      ].join('\n')
    );
  });

  it('Atlantic: one water-or-ice Soil section; GDD and ET0 still render', async () => {
    const { source } = fakeSource(ATLANTIC);
    const { text } = await run({ latitude: 35, longitude: -40, crop: 'wheat' }, source);
    expect(section(text, 'Soil')).toBe(
      "## Soil\n\nNo soil data: the model's grid cell at this point is water or ice. Soil temperatures are not shown, because they would be water-surface or ice temperatures."
    );
    expect(text).not.toContain('## Soil Temperature (daily mean)');
    expect(text).not.toContain('## Soil Moisture (daily mean, % water by volume)');
    const daily = section(text, 'Daily');
    expect(daily.split('\n').slice(0, 4)).toEqual([
      '## Daily',
      '',
      '| Date | GDD (°F-days) | ET0 (in) | Precipitation (in) |',
      '|---|---|---|---|'
    ]);
    expect(daily).toMatch(/^\| \*\*7-day total\*\* \| \d+ \| \d+\.\d\d \| \d+\.\d\d \|$/m);
    expect(section(text, 'Growing Degree Days')).toMatch(
      /^- \*\*Next 7 days:\*\* \d+ °F-days \(7 of 7 days\)\.$/m
    );
  });

  it('São Paulo null tail: day 7 prints dashes and the 6 of 7 days counts', async () => {
    const { source } = fakeSource(saoPauloNullTail());
    const { text } = await run({ latitude: -23.55, longitude: -46.63, crop: 'soybean' }, source);
    const daily = section(text, 'Daily');
    expect(daily).toContain('\n| Sun Dec 13 | — | — | — |\n');
    expect(daily).toMatch(
      /\n\| \*\*7-day total\*\* \| \d+ \(6 of 7 days\) \| \d+\.\d\d \(6 of 7 days\) \| \d+\.\d\d \(6 of 7 days\) \|$/
    );
    expect(section(text, 'Growing Degree Days')).toMatch(/^- \*\*Next 7 days:\*\* \d+ °F-days \(6 of 7 days\)\.$/m);
    expect(section(text, 'Soil Temperature (daily mean)')).toMatch(/\n\| Sun Dec 13 \| — \| — \| — \| — \|$/);
    expect(section(text, 'Soil Moisture (daily mean, % water by volume)')).toMatch(
      /\n\| Sun Dec 13 \| — \| — \| — \| — \| — \|$/
    );
  });

  it('metric (Nairobi-shaped): °C-days, mm and °C', async () => {
    const { source } = fakeSource(nairobiLike());
    const { text } = await run({ latitude: -1.25, longitude: 36.75, units: 'metric' }, source);
    // Default base 10 °C, no cap: (25 + 13) / 2 − 10 = 9 °C-days a day, 63 over 7.
    expect(section(text, 'Daily')).toBe(
      [
        '## Daily',
        '',
        '| Date | GDD (°C-days) | ET0 (mm) | Precipitation (mm) |',
        '|---|---|---|---|',
        '| Mon Dec 7 | 9.0 | 4.2 | 1.5 |',
        '| Tue Dec 8 | 9.0 | 4.2 | 1.5 |',
        '| Wed Dec 9 | 9.0 | 4.2 | 1.5 |',
        '| Thu Dec 10 | 9.0 | 4.2 | 1.5 |',
        '| Fri Dec 11 | 9.0 | 4.2 | 1.5 |',
        '| Sat Dec 12 | 9.0 | 4.2 | 1.5 |',
        '| Sun Dec 13 | 9.0 | 4.2 | 1.5 |',
        '| **7-day total** | 63 | 29.4 | 10.5 |'
      ].join('\n')
    );
    expect(section(text, 'Growing Degree Days')).toBe(
      [
        '## Growing Degree Days',
        '',
        '- **Base:** 10 °C (default base; simple average). Crop bases and caps are project heuristics from common published conventions, not an official rating.',
        '- **Next 7 days:** 63 °C-days (7 of 7 days).'
      ].join('\n')
    );
    expect(section(text, 'Soil Temperature (daily mean)').split('\n').slice(2, 5)).toEqual([
      '| Date | 0 cm (surface) | 6 cm | 18 cm | 54 cm |',
      '|---|---|---|---|---|',
      '| Mon Dec 7 | 22°C | 21°C | 20°C | 19°C |'
    ]);
  });
});
