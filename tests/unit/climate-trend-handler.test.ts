/**
 * get_climate_trend handler, driven through `handleGetClimateTrend` (G45) with a fake
 * `ClimateTrendSource` built from tests/fixtures/climate-trend/nyc-era5-annual.json (ERA5 annual
 * values, NYC cell, 1950-2025, captured 2026-12-06). The clock is fixed at 2026-12-07T12:00Z
 * (G67), so the last complete year is 2025, the fixture's last row, and the start_year maximum
 * is 1996.
 *
 * The table is contract and propagates; a refused start_year makes no request and no geocode.
 * Every expected block was derived by running the built handler in node and is written as a
 * literal, pinned whole (G62, G65, G96).
 */
import { describe, it, expect, beforeEach, afterEach, vi, type MockInstance } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  handleGetClimateTrend,
  type ClimateTrendSource
} from '../../src/handlers/climateTrendHandler.js';
import type { AnnualClimateRow, AnnualClimateTable } from '../../src/utils/climateTrend.js';
import { RateLimitError } from '../../src/errors/ApiError.js';
import { clearCityGeocodeCache } from '../../src/utils/locationResolver.js';
import { logger } from '../../src/utils/logger.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';

interface FixtureRow { year: number; temp_mean_c: number; precip_total_mm: number; days: number }
const fixture = JSON.parse(
  readFileSync(new URL('../fixtures/climate-trend/nyc-era5-annual.json', import.meta.url), 'utf8')
) as { rows: FixtureRow[] };
const NYC_ROWS: AnnualClimateRow[] = fixture.rows.map(r => ({
  year: r.year,
  tempMeanC: r.temp_mean_c,
  precipTotalMm: r.precip_total_mm
}));

/** 2026-12-07 noon UTC: the last complete year is 2025, the fixture's last row. */
const NOW = new Date(Date.UTC(2026, 11, 7, 12, 0, 0));
const LAT = 40.7128;
const LON = -74.006;
const PLACE = 'New York, New York';

function nycTable(): AnnualClimateTable {
  return {
    lastYear: 2025,
    rows: NYC_ROWS.map(r => ({ ...r })),
    incompleteYears: { temperature: [], precipitation: [] }
  };
}

function fakeSource(result: AnnualClimateTable | Error = nycTable()) {
  const getClimateTrendTable = vi.fn<(lat: number, lon: number, lastYear: number) => Promise<AnnualClimateTable>>(() =>
    result instanceof Error ? Promise.reject(result) : Promise.resolve(result)
  );
  return { getClimateTrendTable, source: { getClimateTrendTable } as unknown as ClimateTrendSource };
}

function store(entries: Record<string, unknown> = {}): LocationStore {
  return {
    get: (alias: string) => (Object.prototype.hasOwnProperty.call(entries, alias) ? entries[alias] : undefined),
    getAll: () => entries
  } as unknown as LocationStore;
}

function geocoder() {
  const geocode = vi.fn(() =>
    Promise.resolve([{ latitude: LAT, longitude: LON, display_name: PLACE, country_code: 'us' }])
  );
  return { geocode, service: { geocode } as unknown as GeocodingService };
}

async function run(args: unknown, source: ClimateTrendSource, geo = geocoder(), saved = store()) {
  const result = await handleGetClimateTrend(args, source, saved, geo.service, NOW);
  return { result, text: result.content[0].text };
}

const ABOUT = [
  '## About these numbers',
  '',
  '- **Source:** ERA5 reanalysis (ECMWF, Copernicus) through Open-Meteo, one grid cell of about 25-30 km. It is a model reconstruction, not a station record; a local station trend can differ (cities, coasts, terrain).',
  '- **Before 1979:** fewer observations constrain the reanalysis before the satellite era, and changes in the observing system can put steps in a reanalysis series.',
  '- **Precipitation:** trends in reanalysis precipitation are less reliable than temperature trends.',
  '- **Method:** ordinary least squares on annual values; the 90 % range allows for year-to-year persistence (lag-1 autocorrelation of the residuals).',
  '- **Not a projection:** a trend describes the past. It is not a forecast or a projection of future climate.',
  '',
  '**Data source:** Open-Meteo Historical Weather API (Reanalysis)'
].join('\n');

const NYC_IMPERIAL = [
  '# Climate Trend',
  '',
  '*Observed trend for the ERA5 grid cell at this point, from annual values over 1950–2025.*',
  '',
  '## Temperature (annual mean)',
  '',
  '- **Trend:** +0.40 °F per decade (90 % range +0.28 to +0.51): warming.',
  '- **Change along the fitted line:** +2.98 °F over 1950–2025.',
  '- **Period mean:** 53.8 °F.',
  '- **Years counted:** 76 complete years.',
  '',
  '## Precipitation (annual total)',
  '',
  '- **Trend:** +0.39 in per decade, +0.9 % of the period mean (90 % range -0.23 to +1.02 in): no clear trend.',
  '- **Change along the fitted line:** +2.96 in over 1950–2025.',
  '- **Period mean:** 43.4 in.',
  '- **Years counted:** 76 complete years.',
  '',
  ABOUT
].join('\n');

const NYC_1979 = [
  '# Climate Trend',
  '',
  '*Observed trend for the ERA5 grid cell at this point, from annual values over 1979–2025.*',
  '',
  '## Temperature (annual mean)',
  '',
  '- **Trend:** +0.57 °F per decade (90 % range +0.38 to +0.76): warming.',
  '- **Change along the fitted line:** +2.62 °F over 1979–2025.',
  '- **Period mean:** 54.4 °F.',
  '- **Years counted:** 47 complete years.',
  '',
  '## Precipitation (annual total)',
  '',
  '- **Trend:** +0.48 in per decade, +1.1 % of the period mean (90 % range -0.76 to +1.72 in): no clear trend.',
  '- **Change along the fitted line:** +2.21 in over 1979–2025.',
  '- **Period mean:** 43.8 in.',
  '- **Years counted:** 47 complete years.',
  '',
  ABOUT
].join('\n');

const PRECIP_1996 = [
  '## Precipitation (annual total)',
  '',
  '- **Trend:** +0.79 in per decade, +1.8 % of the period mean (90 % range -1.88 to +3.45 in): no clear trend.',
  '- **Change along the fitted line:** +2.29 in over 1996–2025.',
  '- **Period mean:** 44.1 in.',
  '- **Years counted:** 30 complete years.'
].join('\n');

const NYC_1996 = [
  '# Climate Trend',
  '',
  '*Observed trend for the ERA5 grid cell at this point, from annual values over 1996–2025.*',
  '',
  '## Temperature (annual mean)',
  '',
  '- **Trend:** +0.74 °F per decade (90 % range +0.33 to +1.16): warming.',
  '- **Change along the fitted line:** +2.16 °F over 1996–2025.',
  '- **Period mean:** 54.8 °F.',
  '- **Years counted:** 30 complete years.',
  '',
  PRECIP_1996,
  '',
  ABOUT
].join('\n');

const NYC_1996_TEMP_GAP = [
  '# Climate Trend',
  '',
  '*Observed trend for the ERA5 grid cell at this point, from annual values over 1996–2025.*',
  '',
  '## Temperature (annual mean)',
  '',
  '- **Not enough complete years:** 1 of the 30 needed for a trend.',
  '- **Excluded (incomplete data):** 1997, 1998, 1999, 2000, 2001, 2002, 2003, 2004, 2005, 2006 and 19 more.',
  '',
  PRECIP_1996,
  '',
  ABOUT
].join('\n');

let logSpies: MockInstance[];

beforeEach(() => {
  clearCityGeocodeCache();
  logSpies = [
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined),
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

describe('get_climate_trend handler', () => {
  it('renders NYC in imperial with the default start_year, whole, with no isError key', async () => {
    const { getClimateTrendTable, source } = fakeSource();
    const { result, text } = await run({ latitude: LAT, longitude: LON }, source);
    expect(text).toBe(NYC_IMPERIAL);
    expect(Object.keys(result)).toEqual(['content']);
    expect(getClimateTrendTable).toHaveBeenCalledTimes(1);
    expect(getClimateTrendTable).toHaveBeenCalledWith(LAT, LON, 2025);
  });

  it('start_year 1979 asks for the same table once and slices it at read time', async () => {
    const { getClimateTrendTable, source } = fakeSource();
    const { result, text } = await run({ latitude: LAT, longitude: LON, start_year: 1979 }, source);
    expect(getClimateTrendTable).toHaveBeenCalledTimes(1);
    expect(getClimateTrendTable).toHaveBeenCalledWith(LAT, LON, 2025);
    expect(text).toBe(NYC_1979);
    expect(Object.keys(result)).toEqual(['content']);
  });

  it('accepts start_year 1996, the last year with 30 years to 2025', async () => {
    const { getClimateTrendTable, source } = fakeSource();
    const { text } = await run({ latitude: LAT, longitude: LON, start_year: 1996 }, source);
    expect(text).toBe(NYC_1996);
    expect(getClimateTrendTable).toHaveBeenCalledTimes(1);
  });

  describe('a refused start_year makes no request and no geocode', () => {
    const cases: Array<[string, unknown, string]> = [
      ['1997 (past the maximum)', 1997, 'Invalid start_year: 1997. Must be between 1950 and 1996.'],
      ['1949 (before ERA5)', 1949, 'Invalid start_year: 1949. Must be between 1950 and 1996.'],
      ['1950.5 (not an integer)', 1950.5, 'Invalid start_year: must be an integer, received 1950.5'],
      ['"1980" (a string)', '1980', 'Invalid start_year: must be a finite number, received string'],
      ['null (present, not absent)', null, 'Invalid start_year: must be a whole year, received null. Omit start_year to start at the first ERA5 year.']
    ];
    for (const [label, value, message] of cases) {
      it(label, async () => {
        const { getClimateTrendTable, source } = fakeSource();
        const geo = geocoder();
        await expect(run({ city_name: PLACE, start_year: value }, source, geo)).rejects.toThrow(message);
        expect(getClimateTrendTable).not.toHaveBeenCalled();
        expect(geo.geocode).not.toHaveBeenCalled();
      });
    }
  });

  it('a table missing 1997-2025 temperature gives the temperature not-enough line, precipitation still fitted', async () => {
    const table = nycTable();
    table.rows = table.rows.map(r => (r.year >= 1997 ? { ...r, tempMeanC: null } : r));
    table.incompleteYears.temperature = Array.from({ length: 29 }, (_, i) => 1997 + i);
    const { source } = fakeSource(table);
    const { result, text } = await run({ latitude: LAT, longitude: LON, start_year: 1996 }, source);
    expect(text).toBe(NYC_1996_TEMP_GAP);
    expect(Object.keys(result)).toEqual(['content']);
  });

  it('propagates a RateLimitError from the table (contract)', async () => {
    const error = new RateLimitError('OpenMeteo', 'rate limit reached');
    const { source } = fakeSource(error);
    await expect(run({ latitude: LAT, longitude: LON }, source)).rejects.toBe(error);
  });

  it('a city_name puts the location line on top', async () => {
    const { getClimateTrendTable, source } = fakeSource();
    const geo = geocoder();
    const { result, text } = await run({ city_name: PLACE }, source, geo);
    expect(text).toBe(`**Location:** ${PLACE} (40.7128, -74.0060)\n\n${NYC_IMPERIAL}`);
    expect(Object.keys(result)).toEqual(['content']);
    expect(geo.geocode).toHaveBeenCalledTimes(1);
    expect(getClimateTrendTable).toHaveBeenCalledWith(LAT, LON, 2025);
  });

  it('a saved location_name puts the location line on top', async () => {
    const { getClimateTrendTable, source } = fakeSource();
    const geo = geocoder();
    const saved = store({
      home: { name: PLACE, latitude: LAT, longitude: LON, saved_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z' }
    });
    const { text } = await run({ location_name: 'home' }, source, geo, saved);
    expect(text).toBe(`**Location:** home (40.7128, -74.0060)\n\n${NYC_IMPERIAL}`);
    expect(geo.geocode).not.toHaveBeenCalled();
    expect(getClimateTrendTable).toHaveBeenCalledWith(LAT, LON, 2025);
  });

  it('carries no coordinate finer than 2 dp and no place in any logger argument', async () => {
    const { source } = fakeSource();
    await run({ city_name: PLACE }, source);
    await run({ city_name: PLACE, start_year: 1979 }, source);
    await expect(run({ city_name: PLACE }, fakeSource(new RateLimitError('OpenMeteo', 'rate limit reached')).source))
      .rejects.toThrow();
    const logged = loggedText();
    expect(logged).not.toMatch(/40[.,]71\d|74[.,]00\d|74[.,]006/);
    expect(logged).not.toContain('New York');
  });
});
