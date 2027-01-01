/**
 * The not-covered answer links to the table of covered countries in docs/COVERAGE.md. That table must be whole, so it is
 * compared with the routing itself: every two-letter code goes through `handleGetAlerts`, and a code is covered when its
 * answer is not the not-covered one.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { COUNTRY_FEEDS } from '../../src/services/meteoalarm.js';
import { NATIONAL_CAP_FEEDS } from '../../src/services/nationalCap.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import { logger } from '../../src/utils/logger.js';
import { NWS_CODE_ALONE, NWS_CODE_PLUS_BOX } from '../../src/utils/nwsJurisdiction.js';
import { COVERED_COUNTRIES_LINE, coverageOf, coverageRows } from '../helpers/coverageDoc.js';
import { nominatimAnswering } from '../helpers/nominatimFakes.js';

const NOT_COVERED = 'Weather alerts are not yet available for ';
/** A point in the area of the feed, for the three feeds that do not cover the whole state. */
const POINTS: Record<string, [number, number]> = { fr: [47, 2], nl: [52.1, 5.2], no: [60.5, 9], sj: [78.22, 15.65] };
/** Svalbard and Jan Mayen share one code. */
const PLACES_OF_CODE: Record<string, string[]> = { sj: ['Svalbard', 'Jan Mayen'] };

/** A service whose every method fails: a route that reads it cannot give the not-covered answer. */
function failing<T>(): T {
  return new Proxy({}, {
    get: (_target, key) => (key === 'then' ? undefined : () => Promise.reject(new Error('asked')))
  }) as T;
}

/** Asks with every service there, and no Google key. */
async function isCovered(code: string): Promise<boolean> {
  const [latitude, longitude] = POINTS[code] ?? [0, 0];
  try {
    const result = await handleGetAlerts(
      { latitude, longitude },
      failing(),
      { get: () => undefined } as unknown as LocationStore,
      {} as GeocodingService,
      failing(), failing(), nominatimAnswering(code), undefined, failing(), failing(), undefined,
      failing(), failing(), failing(), failing(), failing(), failing(), failing(), failing()
    );
    const text = result.content.map(block => block.text).join('');
    if (!text.includes(NOT_COVERED)) {
      return true;
    }
    expect(text).toContain(`\n\n${COVERED_COUNTRIES_LINE}`);
    expect(text).toContain('**This is not an all-clear.**');
    expect(text).not.toContain('✅');
    return false;
  } catch (error) {
    // The assertions above are not a sign of a route.
    if (error instanceof Error && error.name === 'AssertionError') {
      throw error;
    }
    return true;
  }
}

beforeEach(() => {
  for (const level of ['info', 'warn', 'error'] as const) {
    vi.spyOn(logger, level).mockImplementation(() => undefined);
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

const nameOf = (code: string): string =>
  (COUNTRY_FEEDS[code] ?? NATIONAL_CAP_FEEDS[code])?.name ??
  new Intl.DisplayNames(['en'], { type: 'region' }).of(code.toUpperCase()) ??
  code;

describe('the table of covered countries in docs/COVERAGE.md', () => {
  it('names every country that get_alerts routes to a source, and no other', async () => {
    const letters = 'abcdefghijklmnopqrstuvwxyz'.split('');
    const covered: string[] = [];
    for (const code of letters.flatMap(first => letters.map(second => first + second))) {
      if (await isCovered(code)) {
        covered.push(code);
      }
    }
    // Not vacuous: the routes that no table in the code names, and the feed tables whole.
    expect(covered).toEqual(expect.arrayContaining([
      'ca', 'jp', 'my', 'sj', ...NWS_CODE_ALONE, ...NWS_CODE_PLUS_BOX,
      ...Object.keys(COUNTRY_FEEDS), ...Object.keys(NATIONAL_CAP_FEEDS)
    ]));
    for (const code of ['mu', 'cl', 'pf', 're', 'au']) {
      expect(covered, code).not.toContain(code);
    }

    const names = covered.flatMap(code => PLACES_OF_CODE[code] ?? [nameOf(code)]);
    expect(coverageRows().map(row => row.country).sort()).toEqual(names.sort());
  });

  it.each(Object.values(NATIONAL_CAP_FEEDS))('gives the publisher and the matching of $name', feed => {
    const matched = {
      inline: 'by drawn area',
      'linked-parameter': 'by drawn area, where it can be loaded',
      none: 'for the whole country'
    }[feed.polygonSource];
    expect(coverageOf(feed.name)).toBe(`${feed.publisher} — ${matched}`);
  });

  it.each(Object.values(COUNTRY_FEEDS))('gives the matching of $name', feed => {
    const first = feed.readsOutlines ? ', those for the point first' : '';
    expect(coverageOf(feed.name)).toBe(
      `The national service, through EUMETNET MeteoAlarm — for the whole country${first}`
    );
  });

  it('gives the service and the matching of the others', () => {
    expect(coverageOf('United States')).toBe('NOAA National Weather Service — to the point');
    expect(coverageOf('Canada')).toBe('Environment and Climate Change Canada — to the point');
    expect(coverageOf('Japan')).toBe('Japan Meteorological Agency — by warning area');
    expect(coverageOf('Malaysia')).toBe('MET Malaysia, its national list — for the whole country');
    expect(coverageOf('Svalbard')).toBe('MET Norway — by drawn area');
  });
});
