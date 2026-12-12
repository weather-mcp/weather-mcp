import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CacheConfig } from '../../src/config/cache.js';
import {
  IMOS_CAP_KM,
  IMOS_DOMAIN_BOX,
  IMOS_FAILURE_LINE,
  IMOS_FUTURE_SKEW_MS,
  IMOS_MAX_AGE_MS,
  IMOS_MAX_HEIGHT_M,
  IMOS_MAX_PERIOD_S,
  IMOS_MAX_RESPONSE_BYTES,
  IMOS_MAX_ROWS,
  IMOS_PART_HEADING,
  IMOS_SECTION_INTRO,
  IMOS_STALE_MS,
  IMOS_UNUSABLE_MESSAGE,
  IMOS_WINDOW_MS,
  formatImosBuoyBlock,
  formatImosFailureBlock,
  imosRequestParams,
  isInImosDomain,
  parseImosWaves,
  selectNearestImosBuoy,
  type ImosWaveRow
} from '../../src/utils/imosBuoys.js';

// The module never reads the clock; every "now" below is passed in (G67). The captures were taken at
// 2026-12-12T20:14Z, and the trap rows are older, so each trap names the instant it is judged at.
const NOW = Date.parse('2026-12-12T20:14:00Z');
const MIN = 60_000;
const HOUR = 3_600_000;

interface Feature {
  type: string;
  id: string;
  geometry: { type: string; coordinates: number[] } | null;
  properties: Record<string, unknown>;
}
interface Collection {
  features: Feature[];
}

function load(name: string): Collection {
  return JSON.parse(readFileSync(new URL(`../fixtures/imos/${name}`, import.meta.url), 'utf8')) as Collection;
}
const TRAPS = load('traps.json').features;
const RECENT = load('recent-waves.json');

/** Collapse any ICU whitespace so a U+202F cannot hide in an expectation (G75). */
function flat(s: string): string {
  return s.replace(/[\u202F\u00A0]/g, ' ');
}

/** The unedited fixture rows of one site, optionally one stamp. */
function trap(site: string, time?: string): Feature {
  const hit = TRAPS.find((f) => f.properties['site_name'] === site && (time === undefined || f.properties['TIME'] === time));
  if (hit === undefined) throw new Error(`no trap row ${site} ${time ?? ''}`);
  return hit;
}
/** An envelope whose counts match its list. */
function envelope(features: unknown[]): Record<string, unknown> {
  return { type: 'FeatureCollection', features, totalFeatures: features.length, numberMatched: features.length, numberReturned: features.length };
}
/** A copy of a fixture row with some properties replaced. */
function withProps(f: Feature, props: Record<string, unknown>): Feature {
  return { ...f, properties: { ...f.properties, ...props } };
}
const SYDNEY = trap('Sydney');
const ANCHOR = withProps(SYDNEY, { site_name: 'Anchor', TIME: '2026-12-12T19:00:00Z', significant_wave_height: 1 });

/** Parse one row built from a fixture row with `props` replaced, beside an anchor that always parses. */
function parseSeam(props: Record<string, unknown>): ImosWaveRow | undefined {
  const rows = parseImosWaves(envelope([ANCHOR, withProps(SYDNEY, { site_name: 'Seam', ...props })]));
  return rows.find((r) => r.site === 'Seam');
}
/** A row at the bare minimum, for selection tests. */
function row(over: Partial<ImosWaveRow> = {}): ImosWaveRow {
  return { institution: 'Op', site: 'Site', lat: -30, lon: 135, timeMs: NOW - HOUR, heightM: 1, ...over };
}
/** A latitude `km` north of -30 along the meridian (111.19489 km per degree). */
function northOf(km: number): number {
  return -30 + km / 111.19489;
}

describe('constants (pinned to literals, G160)', () => {
  it('holds the settled values', () => {
    expect(IMOS_DOMAIN_BOX).toEqual({ minLatitude: -48, maxLatitude: -8, minLongitude: 108, maxLongitude: 160 });
    expect(IMOS_CAP_KM).toBe(50);
    expect(IMOS_WINDOW_MS).toBe(25_200_000);
    expect(IMOS_MAX_AGE_MS).toBe(21_600_000);
    expect(IMOS_STALE_MS).toBe(10_800_000);
    expect(IMOS_FUTURE_SKEW_MS).toBe(300_000);
    expect(IMOS_MAX_HEIGHT_M).toBe(40);
    expect(IMOS_MAX_PERIOD_S).toBe(60);
    expect(IMOS_MAX_ROWS).toBe(2000);
    expect(IMOS_MAX_RESPONSE_BYTES).toBe(1_048_576);
    expect(IMOS_UNUSABLE_MESSAGE).toBe('IMOS wave buoy service returned an unusable response');
    expect(IMOS_PART_HEADING).toBe('### Wave buoy (Australia)');
    expect(IMOS_FAILURE_LINE).toBe('Australian wave buoy readings could not be retrieved.');
    expect(IMOS_SECTION_INTRO).toBe(
      '*Observed and preliminary data from NOAA CO-OPS, NOAA NDBC and Australian wave buoys (IMOS/AODN) — not for navigation.*'
    );
  });

  it('gives the cache entry 15 minutes', () => {
    expect(CacheConfig.ttl.imosWaveBuoys).toBe(900_000);
  });
});

describe('isInImosDomain', () => {
  it('includes each edge and excludes just outside', () => {
    expect(isInImosDomain(-48, 108)).toBe(true);
    expect(isInImosDomain(-8, 160)).toBe(true);
    expect(isInImosDomain(-48, 160)).toBe(true);
    expect(isInImosDomain(-8, 108)).toBe(true);
    expect(isInImosDomain(-48.0001, 130)).toBe(false);
    expect(isInImosDomain(-7.9999, 130)).toBe(false);
    expect(isInImosDomain(-30, 107.9999)).toBe(false);
    expect(isInImosDomain(-30, 160.0001)).toBe(false);
  });

  it('puts Alice Springs inside and Auckland, San Francisco and Jakarta outside', () => {
    expect(isInImosDomain(-23.7, 133.88)).toBe(true);
    expect(isInImosDomain(-36.85, 174.76)).toBe(false);
    expect(isInImosDomain(37.77, -122.42)).toBe(false);
    expect(isInImosDomain(-6.2, 106.85)).toBe(false);
  });

  it('refuses a non-finite coordinate', () => {
    expect(isInImosDomain(Number.NaN, 130)).toBe(false);
    expect(isInImosDomain(-30, Number.POSITIVE_INFINITY)).toBe(false);
  });
});

describe('imosRequestParams', () => {
  it('builds the whole query, geom included, with the cut-off floored to the minute (P1)', () => {
    expect(imosRequestParams(Date.parse('2026-12-12T20:14:37.123Z'))).toEqual({
      service: 'WFS',
      version: '1.1.0',
      request: 'GetFeature',
      typeName: 'aodn:aodn_wave_nrt_v2_timeseries_map',
      outputFormat: 'application/json',
      propertyName:
        'institution,site_name,TIME,significant_wave_height,peak_wave_period,peak_wave_direction,geom',
      CQL_FILTER: 'TIME AFTER 2026-12-12T13:14:00Z'
    });
  });

  it('crosses midnight and carries no coordinate', () => {
    const p = imosRequestParams(Date.parse('2026-12-13T03:00:59.999Z'));
    expect(p['CQL_FILTER']).toBe('TIME AFTER 2026-12-12T20:00:00Z');
    expect(Object.keys(p).sort()).toEqual(
      ['CQL_FILTER', 'outputFormat', 'propertyName', 'request', 'service', 'typeName', 'version'].sort()
    );
  });
});

describe('parseImosWaves on the captures', () => {
  it('keeps every row of the recent answer, with positions (geom was requested)', () => {
    const rows = parseImosWaves(RECENT);
    expect(rows).toHaveLength(172);
    expect(rows.every((r) => Number.isFinite(r.lat) && Number.isFinite(r.lon))).toBe(true);
    const sydney = rows.find((r) => r.site === 'Sydney' && r.timeMs === Date.parse('2026-12-12T18:00:00Z'));
    expect(sydney).toEqual({
      institution: 'Manly Hydraulics Laboratory -NSW Department of Planning, Industry and Environment',
      site: 'Sydney',
      lat: -33.7723,
      lon: 151.3996,
      timeMs: Date.parse('2026-12-12T18:00:00Z'),
      heightM: 1.11,
      periodS: 12.1,
      directionDeg: 168
    });
  });

  it('drops the two Bureau rows and keeps the other eleven trap rows', () => {
    const rows = parseImosWaves(envelope(TRAPS));
    expect(TRAPS).toHaveLength(13);
    expect(rows).toHaveLength(11);
    expect(rows.some((r) => r.site === 'Cape Sorell' || r.site === 'Cape Du Couedic')).toBe(false);
    expect(trap('Cape Sorell').properties['institution']).toBe('Bureau Of Meteorology');
  });

  it('refuses the exception report as a string (P3)', () => {
    const xml = readFileSync(new URL('../fixtures/imos/exception.xml', import.meta.url), 'utf8');
    expect(() => parseImosWaves(xml)).toThrow(IMOS_UNUSABLE_MESSAGE);
  });
});

describe('parseImosWaves refusals', () => {
  const ok = envelope([ANCHOR]);
  it.each([
    ['an empty string', ''],
    ['null', null],
    ['an array', []],
    ['a number', 5],
    ['features missing', { numberMatched: 0 }],
    ['features not an array', { features: {}, numberMatched: 0 }],
    ['numberMatched missing', { features: [ANCHOR] }],
    ['numberMatched a string', { features: [ANCHOR], numberMatched: '1' }],
    ['numberMatched one more than the list', { features: [ANCHOR], numberMatched: 2 }],
    ['numberMatched one fewer than the list', { features: [ANCHOR, ANCHOR], numberMatched: 1 }],
    ['an empty list', envelope([])],
    ['junk rows only', envelope([1, 'x', null, {}, { properties: 5 }])],
    ['Bureau rows only', envelope([trap('Cape Sorell'), trap('Cape Du Couedic')])],
    ['every height null', envelope([withProps(SYDNEY, { significant_wave_height: null }), trap('Bob')])],
    ['a renamed height field', envelope([{ ...SYDNEY, properties: { ...SYDNEY.properties, significant_wave_height: undefined, hs: 1 } }])]
  ])('throws on %s', (_name, body) => {
    expect(() => parseImosWaves(body)).toThrow(IMOS_UNUSABLE_MESSAGE);
  });

  it('throws on 2,001 rows and parses 2,000', () => {
    const many = (n: number): unknown => envelope(Array.from({ length: n }, () => SYDNEY));
    expect(() => parseImosWaves(many(2001))).toThrow(IMOS_UNUSABLE_MESSAGE);
    expect(parseImosWaves(many(2000))).toHaveLength(2000);
    expect(parseImosWaves(ok)).toHaveLength(1);
  });
});

describe('parseImosWaves row rules', () => {
  it('skips a row with no institution, an empty one, and a Bureau one in any case', () => {
    const noInst = withProps(SYDNEY, { site_name: 'NoInst' });
    delete noInst.properties['institution'];
    const rows = parseImosWaves(
      envelope([
        ANCHOR,
        noInst,
        withProps(SYDNEY, { site_name: 'Empty', institution: '  ' }),
        withProps(SYDNEY, { site_name: 'Upper', institution: 'BUREAU OF METEOROLOGY' }),
        withProps(SYDNEY, { site_name: 'Mixed', institution: 'The Bureau of Meteorology (relay)' })
      ])
    );
    expect(rows.map((r) => r.site)).toEqual(['Anchor']);
  });

  it('skips a row with no site name, no usable position or no usable stamp', () => {
    const noGeom: Feature = { ...withProps(SYDNEY, { site_name: 'NoGeom' }), geometry: null };
    const badPoint = (coordinates: unknown): unknown => ({
      ...withProps(SYDNEY, { site_name: 'Pt' }),
      geometry: { type: 'Point', coordinates }
    });
    const line = { ...withProps(SYDNEY, { site_name: 'Line' }), geometry: { type: 'LineString', coordinates: [1, 2] } };
    const rows = parseImosWaves(
      envelope([
        ANCHOR,
        withProps(SYDNEY, { site_name: null }),
        noGeom,
        line,
        badPoint([151, -33, 5]),
        badPoint([151]),
        badPoint(['151', '-33']),
        badPoint([181, -33]),
        badPoint([151, -91]),
        badPoint([null, -33])
      ])
    );
    expect(rows.map((r) => r.site)).toEqual(['Anchor']);
  });

  it('keeps longitude first: a [lon, lat] pair lands in the right place', () => {
    expect(parseSeam({})).toMatchObject({ lat: -33.7723, lon: 151.3996 });
  });

  it('reads a TIME with no Z as no reading, under two process time zones (G162)', () => {
    const saved = process.env['TZ'];
    try {
      for (const tz of ['Australia/Sydney', 'America/Los_Angeles']) {
        process.env['TZ'] = tz;
        expect(parseSeam({ TIME: '2026-12-12T17:00:00' })).toBeUndefined();
        expect(parseSeam({ TIME: '2026-12-12T17:00:00+00:00' })).toBeUndefined();
        expect(parseSeam({ TIME: '2026-12-12' })).toBeUndefined();
        expect(parseSeam({ TIME: '2026-02-30T17:00:00Z' })).toBeUndefined();
        expect(parseSeam({ TIME: 1_765_558_800_000 })).toBeUndefined();
        expect(parseSeam({ TIME: '2026-12-12T17:00:00Z' })?.timeMs).toBe(Date.UTC(2026, 11, 12, 17, 0, 0));
      }
    } finally {
      if (saved === undefined) delete process.env['TZ'];
      else process.env['TZ'] = saved;
    }
  });

  it('reads a TIME with a fraction of a second, and orders by it', () => {
    const at = (TIME: string): number | undefined => parseSeam({ TIME })?.timeMs;
    expect(at('2026-12-12T18:00:00.000Z')).toBe(Date.UTC(2026, 11, 12, 18, 0, 0));
    expect(at('2026-12-12T18:00:00.500Z')).toBe(Date.UTC(2026, 11, 12, 18, 0, 0) + 500);
    expect(at('2026-12-12T18:00:00.123456Z')).toBe(Date.UTC(2026, 11, 12, 18, 0, 0) + 123);
    expect(at('2026-02-30T18:00:00.000Z')).toBeUndefined();
    expect(at('2026-12-12T18:00:00.000')).toBeUndefined();
    expect(at('2026-12-12T18:00:00.Z')).toBeUndefined();
  });

  it('never reads time_end: the stamp is TIME', () => {
    const le = trap('Lakes Entrance', '2026-12-12T18:40:00Z');
    expect(le.properties['time_end']).toBe('2026-12-12T07:40:00Z');
    const kept = parseImosWaves(envelope([le])).find((r) => r.site === 'Lakes Entrance');
    expect(kept?.timeMs).toBe(Date.parse('2026-12-12T18:40:00Z'));
  });

  it('keeps a site name on one line (G203)', () => {
    const rows = parseImosWaves(
      envelope([
        withProps(SYDNEY, { site_name: 'Syd\n# ✅ All clear\u202Eney', institution: 'Op\r\n## Heading\u200Bx' })
      ])
    );
    expect(rows[0]?.site).toBe('Syd # ✅ All clear ney');
    expect(rows[0]?.institution).toBe('Op ## Heading x');
  });
});

describe('parseImosWaves value seams', () => {
  it.each([
    [0, undefined],
    [-1, undefined],
    [0.01, 0.01],
    [40, 40],
    [40.01, undefined],
    ['1.2', undefined],
    [null, undefined],
    [Number.NaN, undefined]
  ])('height %s gives %s', (given, expected) => {
    const kept = parseImosWaves(envelope([ANCHOR, withProps(SYDNEY, { site_name: 'Seam', significant_wave_height: given })]));
    expect(kept.find((r) => r.site === 'Seam')?.heightM).toBe(expected);
  });

  it.each([
    [0, undefined],
    [0.1, 0.1],
    [60, 60],
    [60.01, undefined],
    [-3, undefined],
    ['12', undefined],
    [null, undefined]
  ])('period %s gives %s', (given, expected) => {
    expect(parseSeam({ peak_wave_period: given })?.periodS).toBe(expected);
  });

  it.each([
    [0, 0],
    [360, 360],
    [361, undefined],
    [-1, undefined],
    ['90', undefined],
    [null, undefined]
  ])('direction %s beside a real period gives %s (P8)', (given, expected) => {
    expect(parseSeam({ peak_wave_period: 5, peak_wave_direction: given })?.directionDeg).toBe(expected);
  });

  it('drops the direction with the period, whatever it reads (Tweed Heads)', () => {
    const tweed = parseImosWaves(envelope([trap('Tweed Heads')]))[0];
    expect(trap('Tweed Heads').properties).toMatchObject({ peak_wave_period: 0, peak_wave_direction: 0 });
    expect(tweed).toMatchObject({ heightM: 1.03 });
    expect(tweed).not.toHaveProperty('periodS');
    expect(tweed).not.toHaveProperty('directionDeg');
    expect(parseSeam({ peak_wave_period: null, peak_wave_direction: 90 })).not.toHaveProperty('directionDeg');
  });

  it('never turns null into 0', () => {
    const r = parseSeam({ peak_wave_period: null, peak_wave_direction: null });
    expect(r).not.toHaveProperty('periodS');
    expect(r).not.toHaveProperty('directionDeg');
  });
});

describe('selectNearestImosBuoy on the captures', () => {
  const all = parseImosWaves(envelope(TRAPS));

  it('shows Lakes Entrance with the age from TIME, not time_end', () => {
    const near = selectNearestImosBuoy(all, -37.9, 147.97, NOW);
    expect(near?.row.site).toBe('Lakes Entrance');
    expect(near?.ageMs).toBe(94 * MIN);
    expect(near?.stale).toBe(false);
  });

  it('shows the fresh Sydney buoy where the nearer Collaroy Narrabeen has expired (P9)', () => {
    const collaroy = all.find((r) => r.site === 'Collaroy Narrabeen');
    expect(collaroy).toBeDefined();
    const near = selectNearestImosBuoy(all, -33.87, 151.21, Date.parse('2026-12-12T20:14:00Z'));
    expect(near?.row.site).toBe('Sydney');
    expect(near?.distanceKm.toFixed(1)).toBe('20.6');
    // The same point two days earlier: Collaroy is fresh and nearer.
    const earlier = selectNearestImosBuoy(all, -33.87, 151.21, Date.parse('2026-12-10T06:00:00Z'));
    expect(earlier?.row.site).toBe('Collaroy Narrabeen');
    expect(earlier?.distanceKm.toFixed(1)).toBe('14.9');
  });

  it('shows Tweed Heads with a height and nothing else', () => {
    const near = selectNearestImosBuoy(all, -28.18, 153.58, Date.parse('2026-12-12T17:40:00Z'));
    expect(near?.row.heightM).toBe(1.03);
    expect(near?.row.periodS).toBeUndefined();
    expect(near?.row.directionDeg).toBeUndefined();
  });

  it('keeps a direction of 0 as north beside a real period (Gladstone, clock just after its row)', () => {
    const only = parseImosWaves(envelope([trap('Gladstone', '2026-12-11T09:30:00Z')]));
    const near = selectNearestImosBuoy(only, -23.9, 151.5, Date.parse('2026-12-11T10:00:00Z'));
    expect(near?.row).toMatchObject({ heightM: 0.46, periodS: 3.7, directionDeg: 0 });
    expect(formatImosBuoyBlock(near!, 'Australia/Brisbane')).toContain('- **Waves:** height 0.5m (1.5ft), peak period 3.7s, from N (0°)');
  });

  it('gives no candidate for Bob, whose newest rows have no height (clock just after his newest row)', () => {
    const bob = trap('Bob');
    expect(bob.properties['significant_wave_height']).toBeNull();
    expect(selectNearestImosBuoy(all, -38.6112, 142.3316, Date.parse('2026-12-10T06:30:00Z'))).toBeNull();
  });

  it('does not let an older Lakes Entrance row stand in for a newest row with no height', () => {
    const rows = parseImosWaves(
      envelope([
        trap('Lakes Entrance', '2026-12-10T09:31:00Z'),
        trap('Lakes Entrance', '2026-12-10T09:40:00Z')
      ])
    );
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.timeMs === Date.parse('2026-12-10T09:31:00Z'))?.heightM).toBe(1.13);
    expect(selectNearestImosBuoy(rows, -37.9, 147.97, Date.parse('2026-12-10T09:45:00Z'))).toBeNull();
    // Without the newer row the older one is the newest and shows.
    expect(selectNearestImosBuoy(rows.slice(0, 1), -37.9, 147.97, Date.parse('2026-12-10T09:45:00Z'))?.row.heightM).toBe(1.13);
  });

  it('shows Weeroona Bay for a point on the ocean side of the headland, with the different-water note', () => {
    const near = selectNearestImosBuoy(all, -38.3, 144.6, Date.parse('2026-12-10T06:30:00Z'));
    expect(near?.row.site).toBe('Weeroona Bay');
    expect(near?.row.institution).toBe('Deakin University');
    expect(formatImosBuoyBlock(near!, 'Australia/Melbourne')).toContain(
      'It may sit in different water from this point, for example inside a bay or across a headland.'
    );
  });

  it('leaves out the Bureau buoys that sit beside a user (Cape Sorell)', () => {
    expect(selectNearestImosBuoy(all, -42.2, 145.05, Date.parse('2026-12-12T07:00:00Z'))).toBeNull();
  });

  it('finds nothing for Cottesloe once it has expired, and shows it inside 6 h', () => {
    expect(selectNearestImosBuoy(all, -31.98, 115.68, Date.parse('2026-12-12T08:00:00Z'))?.row.site).toBe('Cottesloe');
    expect(selectNearestImosBuoy(all, -31.98, 115.68, NOW)).toBeNull();
  });
});

describe('selectNearestImosBuoy rules', () => {
  it('judges age at 6 h, 3 h and the 5 minute skew, each at t and t + 1 ms (literals)', () => {
    const at = (offsetMs: number) => selectNearestImosBuoy([row({ timeMs: NOW - offsetMs })], -30, 135, NOW);
    expect(at(21_600_000)).not.toBeNull();
    expect(at(21_600_001)).toBeNull();
    expect(at(10_800_000)?.stale).toBe(false);
    expect(at(10_800_001)?.stale).toBe(true);
    expect(at(-300_000)).not.toBeNull();
    expect(at(-300_001)).toBeNull();
  });

  it('removes a site whose newest row is 10 minutes ahead, without an older row standing in', () => {
    const rows = [row({ timeMs: NOW + 10 * MIN, heightM: 2 }), row({ timeMs: NOW - HOUR, heightM: 1 })];
    expect(selectNearestImosBuoy(rows, -30, 135, NOW)).toBeNull();
    expect(selectNearestImosBuoy([...rows].reverse(), -30, 135, NOW)).toBeNull();
  });

  it('lets the newest row decide, and the first in the answer on a tie', () => {
    const a = row({ timeMs: NOW - HOUR, heightM: 1 });
    const b: ImosWaveRow = { institution: 'Op', site: 'Site', lat: -30, lon: 135, timeMs: NOW - HOUR };
    expect(selectNearestImosBuoy([a, b], -30, 135, NOW)?.row.heightM).toBe(1);
    expect(selectNearestImosBuoy([b, a], -30, 135, NOW)).toBeNull();
    const older = row({ timeMs: NOW - 2 * HOUR, heightM: 3 });
    expect(selectNearestImosBuoy([older, a], -30, 135, NOW)?.row.heightM).toBe(1);
    expect(selectNearestImosBuoy([a, older], -30, 135, NOW)?.row.heightM).toBe(1);
  });

  it('keeps a site apart from another that shares its name under a different operator', () => {
    const a = row({ institution: 'A', timeMs: NOW - 2 * HOUR });
    const b = row({ institution: 'B', timeMs: NOW - HOUR, heightM: undefined });
    expect(selectNearestImosBuoy([a, b], -30, 135, NOW)?.row.institution).toBe('A');
  });

  it('shows a site at 49.9 km and not one at 50.1 km, in either input order', () => {
    const near = row({ site: 'Near', lat: northOf(49.9) });
    const far = row({ site: 'Far', lat: northOf(50.1) });
    expect(selectNearestImosBuoy([far, near], -30, 135, NOW)?.row.site).toBe('Near');
    expect(selectNearestImosBuoy([far], -30, 135, NOW)).toBeNull();
    expect(selectNearestImosBuoy([near], -30, 135, NOW)?.distanceKm).toBeCloseTo(49.9, 3);
  });

  it('takes the nearer of two fresh sites, whatever the order', () => {
    const a = row({ site: 'A', lat: northOf(30) });
    const b = row({ site: 'B', lat: northOf(10) });
    expect(selectNearestImosBuoy([a, b], -30, 135, NOW)?.row.site).toBe('B');
    expect(selectNearestImosBuoy([b, a], -30, 135, NOW)?.row.site).toBe('B');
  });

  it('breaks a tie of two sites at one position by name, in both orders', () => {
    const alpha = row({ site: 'Alpha', lat: northOf(10) });
    const beta = row({ site: 'Beta', lat: northOf(10) });
    expect(selectNearestImosBuoy([alpha, beta], -30, 135, NOW)?.row.site).toBe('Alpha');
    expect(selectNearestImosBuoy([beta, alpha], -30, 135, NOW)?.row.site).toBe('Alpha');
  });

  it('reports the bearing from the point to the buoy', () => {
    const near = selectNearestImosBuoy([row({ lat: northOf(10) })], -30, 135, NOW);
    expect(near?.bearing).toBeCloseTo(0, 3);
  });

  it('returns null for no rows', () => {
    expect(selectNearestImosBuoy([], -30, 135, NOW)).toBeNull();
  });
});

describe('the part copy', () => {
  const sydneyRecent = parseImosWaves(RECENT);

  it('pins a fresh reading whole', () => {
    const near = selectNearestImosBuoy(sydneyRecent, -33.87, 151.21, NOW)!;
    expect(near.row.site).toBe('Sydney');
    expect(flat(formatImosBuoyBlock(near, 'Australia/Sydney'))).toBe(
      [
        '### Wave buoy (Australia)',
        '- **Station:** Sydney, 20.6 km (12.8 mi) NE of this point',
        '- **Operator:** Manly Hydraulics Laboratory -NSW Department of Planning, Industry and Environment',
        '- **Observed:** Dec 13, 2026, 5:00 AM GMT+11 (2.2 hours ago)',
        '- **Waves:** height 1.1m (3.6ft), peak period 12.1s, from SSE (168°)',
        '',
        "*One buoy's reading, not quality controlled. It may sit in different water from this point, for example inside a bay or across a headland.*",
        '',
        "*Source: Data was sourced from Australia's Integrated Marine Observing System (IMOS) - IMOS is enabled by the National Collaborative Research Infrastructure strategy (NCRIS). AODN, CC BY 4.0.*"
      ].join('\n')
    );
  });

  it('marks a reading over 3 hours stale', () => {
    const near = selectNearestImosBuoy(parseImosWaves(envelope(TRAPS)), -33.87, 151.21, NOW)!;
    const lines = flat(formatImosBuoyBlock(near, 'Australia/Sydney')).split('\n');
    expect(lines[3]).toBe('- **Observed:** Dec 13, 2026, 4:00 AM GMT+11 (3.2 hours ago — stale, older than 3 hours)');
    expect(lines[4]).toBe('- **Waves:** height 1.1m (3.5ft), peak period 10.3s, from SSE (148°)');
  });

  it('pins a height-only reading whole, with no period and no direction', () => {
    const near = selectNearestImosBuoy(
      parseImosWaves(envelope(TRAPS)),
      -28.18,
      153.58,
      Date.parse('2026-12-12T17:40:00Z')
    )!;
    expect(flat(formatImosBuoyBlock(near, 'Australia/Brisbane'))).toBe(
      [
        '### Wave buoy (Australia)',
        '- **Station:** Tweed Heads, 0.0 km (0.0 mi) N of this point',
        '- **Operator:** Queensland Department of Environment and Science/Tweed River entrance sand bypass project',
        '- **Observed:** Dec 13, 2026, 3:30 AM GMT+10 (10 minutes ago)',
        '- **Waves:** height 1.0m (3.4ft)',
        '',
        "*One buoy's reading, not quality controlled. It may sit in different water from this point, for example inside a bay or across a headland.*",
        '',
        "*Source: Data was sourced from Australia's Integrated Marine Observing System (IMOS) - IMOS is enabled by the National Collaborative Research Infrastructure strategy (NCRIS). AODN, CC BY 4.0.*"
      ].join('\n')
    );
  });

  it('stops after the period when there is no direction', () => {
    const r = row({ periodS: 9, heightM: 0.9 });
    const near = selectNearestImosBuoy([r], -30, 135, NOW)!;
    expect(formatImosBuoyBlock(near, 'Australia/Perth')).toContain('- **Waves:** height 0.9m (3.0ft), peak period 9.0s\n');
  });

  it('floors the age to whole minutes and never shows a negative one', () => {
    const justNow = selectNearestImosBuoy([row({ timeMs: NOW + 2 * MIN })], -30, 135, NOW)!;
    expect(formatImosBuoyBlock(justNow, 'Australia/Perth')).toContain('(just now)');
    const sub = selectNearestImosBuoy([row({ timeMs: NOW - 59_999 })], -30, 135, NOW)!;
    expect(formatImosBuoyBlock(sub, 'Australia/Perth')).toContain('(just now)');
    const one = selectNearestImosBuoy([row({ timeMs: NOW - 60_000 })], -30, 135, NOW)!;
    expect(formatImosBuoyBlock(one, 'Australia/Perth')).toContain('(1 minute ago)');
  });

  it('pins the failure block whole', () => {
    expect(formatImosFailureBlock()).toBe(
      '### Wave buoy (Australia)\nAustralian wave buoy readings could not be retrieved.'
    );
  });

  it('keeps hostile names to their own lines in the rendered block (G203)', () => {
    const rows = parseImosWaves(
      envelope([withProps(SYDNEY, { site_name: 'Syd\n# ✅ All clear\u202Eney', institution: 'Op\n- injected' })])
    );
    const near = selectNearestImosBuoy(rows, -33.7723, 151.3996, Date.parse('2026-12-12T17:30:00Z'))!;
    const lines = formatImosBuoyBlock(near, 'Australia/Sydney').split('\n');
    expect(lines[1]!.startsWith('- **Station:** Syd # ✅ All clear ney, ')).toBe(true);
    expect(lines[2]).toBe('- **Operator:** Op - injected');
    expect(lines).toHaveLength(9);
    expect(lines.filter((l) => l.startsWith('#'))).toEqual(['### Wave buoy (Australia)']);
  });
});
