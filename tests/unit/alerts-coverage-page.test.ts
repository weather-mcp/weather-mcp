/**
 * The not-covered answer links to the table of covered countries in docs/COVERAGE.md. That table must be whole, so it is
 * compared with the routing itself: every two-letter code goes through `handleGetAlerts`, and a code is covered when the
 * handler really called a method that reads warnings. An error before such a call fails the test.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { COUNTRY_FEEDS } from '../../src/services/meteoalarm.js';
import { NATIONAL_CAP_FEEDS } from '../../src/services/nationalCap.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import { logger } from '../../src/utils/logger.js';
import { NWS_CODE_ALONE, NWS_CODE_PLUS_BOX } from '../../src/utils/nwsJurisdiction.js';
import { COVERED_COUNTRIES_LINE, coverageOf, coveragePage, coverageRows, coverageRowsOf } from '../helpers/coverageDoc.js';
import { nominatimAnswering } from '../helpers/nominatimFakes.js';

const NOT_COVERED = 'Weather alerts are not yet available for ';
/** A point that the source serves: in the area of the feed for three states, and in a JMA warning area (Tokyo). */
const POINTS: Record<string, [number, number]> = {
  fr: [47, 2], nl: [52.1, 5.2], no: [60.5, 9], sj: [78.22, 15.65], jp: [35.68, 139.69]
};
/** Svalbard and Jan Mayen share one code. */
const PLACES_OF_CODE: Record<string, string[]> = { sj: ['Svalbard', 'Jan Mayen'] };

const NATIONAL_CAP_READ = 'nationalCap.getWarnings';
/** The call that reads the warnings of each service on the page. Every other service there is a national CAP feed. */
const READ_OF_SERVICE: Record<string, string> = {
  'NOAA National Weather Service': 'noaa.getAlerts',
  'Environment and Climate Change Canada': 'geoMet.getAlerts',
  'The national service, through EUMETNET MeteoAlarm': 'meteoAlarm.getWarnings',
  'MET Norway': 'metAlerts.getWarnings',
  'Japan Meteorological Agency': 'jma.getWarnings',
  'MET Malaysia, its national list': 'malaysia.getWarnings'
};
const WARNING_READS = new Set([NATIONAL_CAP_READ, ...Object.values(READ_OF_SERVICE)]);

/** Asks with every service there, and no Google key. Gives the warning reads that the handler entered; none is not covered. */
async function warningReadsOf(code: string): Promise<string[]> {
  const entered: string[] = [];
  /** A service whose every method notes its call and fails. */
  const failing = <T>(name: string): T => new Proxy({}, {
    get: (_target, key) => (key === 'then' ? undefined : () => {
      entered.push(`${name}.${String(key)}`);
      return Promise.reject(new Error('asked'));
    })
  }) as T;
  const reads = (): string[] => entered.filter(call => WARNING_READS.has(call));
  const [latitude, longitude] = POINTS[code] ?? [0, 0];
  let text: string;
  try {
    const result = await handleGetAlerts(
      { latitude, longitude },
      failing('noaa'),
      { get: () => undefined } as unknown as LocationStore,
      {} as GeocodingService,
      failing('meteoAlarm'), failing('geoMet'), nominatimAnswering(code), undefined,
      failing('nationalCap'), failing('jma'), undefined, failing('environmentAgency'),
      failing('metAlerts'), failing('avalanche'), failing('landslides'), failing('floods'),
      failing('slf'), failing('regionalAvalanche'), failing('malaysia')
    );
    text = result.content.map(block => block.text).join('');
  } catch (error) {
    // An error is the sign of a route only after a warning read was entered.
    if (reads().length === 0) {
      throw error;
    }
    return reads();
  }
  if (reads().length === 0) {
    expect(text, code).toContain(NOT_COVERED);
    expect(text).toContain(`\n\n${COVERED_COUNTRIES_LINE}`);
    expect(text).toContain('**This is not an all-clear.**');
    expect(text).not.toContain('✅');
  } else {
    expect(text, code).not.toContain(NOT_COVERED);
  }
  return reads();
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
    const readsOf = new Map<string, string[]>();
    for (const code of letters.flatMap(first => letters.map(second => first + second))) {
      const reads = await warningReadsOf(code);
      if (reads.length > 0) {
        readsOf.set(code, reads);
      }
    }
    const covered = [...readsOf.keys()];
    // Not vacuous: the routes that no table in the code names, and the feed tables whole.
    expect(covered).toEqual(expect.arrayContaining([
      'ca', 'jp', 'my', 'sj', ...NWS_CODE_ALONE, ...NWS_CODE_PLUS_BOX,
      ...Object.keys(COUNTRY_FEEDS), ...Object.keys(NATIONAL_CAP_FEEDS)
    ]));
    for (const code of ['mu', 'cl', 'pf', 're', 'au']) {
      expect(covered, code).not.toContain(code);
    }

    const placesOf = (code: string): string[] => PLACES_OF_CODE[code] ?? [nameOf(code)];
    const rows = coverageRows();
    expect(rows.map(row => row.country).sort()).toEqual(covered.flatMap(placesOf).sort());
    // And the service that the page names is the one that was read.
    for (const [code, reads] of readsOf) {
      for (const { country, service } of rows.filter(row => placesOf(code).includes(row.country))) {
        expect(reads, country).toContain(READ_OF_SERVICE[service] ?? NATIONAL_CAP_READ);
      }
    }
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

  it.each([
    ...['United States', 'Puerto Rico', 'Guam', 'Northern Mariana Islands', 'U.S. Virgin Islands', 'American Samoa']
      .map(name => [name, 'NOAA National Weather Service — to the point']),
    ['Canada', 'Environment and Climate Change Canada — to the point'],
    ['Japan', 'Japan Meteorological Agency — by warning area'],
    ['Malaysia', 'MET Malaysia, its national list — for the whole country'],
    ...['Svalbard', 'Jan Mayen'].map(name => [name, 'MET Norway — by drawn area'])
  ])('gives the service and the matching of %s', (name, expected) => {
    expect(coverageOf(name)).toBe(expected);
  });
});

describe('the reader of that table', () => {
  const HEADING = '### Countries with official warnings\n';
  const HEADER = '| Country or territory | Service | How warnings are matched |\n';
  const SEPARATOR = '|---|---|---|\n';
  const page = coveragePage();

  it('reads the page with either kind of line end', () => {
    const rows = coverageRowsOf(page);
    expect(rows.length).toBeGreaterThan(70);
    expect(coverageRowsOf(page.replace(/\n/g, '\r\n'))).toEqual(rows);
  });

  it.each([
    ['no separator', HEADER + SEPARATOR, HEADER, 'separator'],
    ['no header', HEADER + SEPARATOR, SEPARATOR, 'header'],
    ['a row cut off from it', '| Canada |', '\n| Canada |', 'one block'],
    ['no heading for the link', HEADING, '', 'and has 0'],
    ...['#', '##', '######'].map(level =>
      [`a second heading for the link (${level})`, HEADING, `${level} Countries with official warnings\n\n${HEADING}`, 'and has 2'])
  ])('refuses a page with %s', (_name, from, to, message) => {
    expect(page.split(from)).toHaveLength(2);
    expect(() => coverageRowsOf(page.replace(from, to))).toThrow(message);
  });
});
