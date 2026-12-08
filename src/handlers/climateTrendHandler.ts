/**
 * Handler for get_climate_trend: the observed annual-mean temperature and annual-total
 * precipitation trend for the ERA5 grid cell at a point, from start_year (default 1950) to the
 * last complete UTC year, with a lag-1-adjusted 90 % range and fixed disclosures.
 *
 * Units and start_year are checked before the location is resolved, so a refused value makes no
 * geocode and no request. The archive table is contract: a rejection propagates and the dispatch
 * renders it with `isError`. The table is cached whole per cell and last year by the service and
 * sliced here at read time. A variable with fewer than 30 counted years gets the not-enough line,
 * which is an answer, not an error (no `isError` key, G45). This module writes no log line.
 */

import type { OpenMeteoService } from '../services/openmeteo.js';
import type { LocationStore } from '../services/locationStore.js';
import type { GeocodingService } from '../services/geocoding.js';
import { resolveLocationAsync, prependLocationLine, type LocationInput } from '../utils/locationResolver.js';
import { resolveUnitPreferences, type UnitArgs } from '../utils/unitPreferences.js';
import { validatePositiveInteger } from '../utils/validation.js';
import {
  CLIMATE_TREND_FIRST_YEAR,
  formatClimateTrendReport,
  lastCompleteYear,
  maxStartYear
} from '../utils/climateTrend.js';

export type ClimateTrendSource = Pick<OpenMeteoService, 'getClimateTrendTable'>;

/**
 * start_year: absent (missing key or `undefined`) means the first ERA5 year. Any value that is
 * present, `null` included, is validated, so `null` is refused rather than read as absent.
 */
function readStartYear(args: unknown, lastYear: number): number {
  const value = args !== null && typeof args === 'object'
    ? (args as { start_year?: unknown }).start_year
    : undefined;
  if (value === undefined) {
    return CLIMATE_TREND_FIRST_YEAR;
  }
  if (value === null) {
    throw new Error('Invalid start_year: must be a whole year, received null. Omit start_year to start at the first ERA5 year.');
  }
  return validatePositiveInteger(value, 'start_year', CLIMATE_TREND_FIRST_YEAR, maxStartYear(lastYear));
}

export async function handleGetClimateTrend(
  args: unknown,
  openMeteo: ClimateTrendSource,
  locationStore: LocationStore,
  geocodingService: GeocodingService,
  now: Date = new Date()
): Promise<{ content: Array<{ type: 'text'; text: string }> }> {
  const prefs = resolveUnitPreferences(args as UnitArgs | null | undefined);
  const lastYear = lastCompleteYear(now);
  const startYear = readStartYear(args, lastYear);

  const resolved = await resolveLocationAsync((args ?? {}) as LocationInput, locationStore, geocodingService);
  const { latitude, longitude } = resolved;

  const table = await openMeteo.getClimateTrendTable(latitude, longitude, lastYear);
  const rows = table.rows.filter(row => row.year >= startYear);

  const text = formatClimateTrendReport({
    rows,
    startYear,
    lastYear: table.lastYear,
    prefs,
    incompleteYears: table.incompleteYears
  });
  return prependLocationLine({ content: [{ type: 'text' as const, text }] }, resolved);
}
