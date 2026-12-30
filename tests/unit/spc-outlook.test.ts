/**
 * Unit tests for `src/utils/spcOutlook.ts`: the pure SPC categorical outlook
 * parser, point lookup, window and line rendering. No network, no clock read:
 * every time is an injected literal, and the four fixtures are byte-for-byte
 * captures from SPC's archive (2026-11-28). They carry no age-sensitive path
 * (G67): `spcDayInRange` takes `now`, and nothing here calls `Date.now()`.
 *
 * Fixture facts the point picks rest on (read off the rings by hand and
 * re-checked with an independent ray cast):
 *   2025-04-02 day 1 (compact `VALID` only, 2025-04-02T13:00Z to 04-03T12:00Z):
 *     HIGH ring runs lon -92.76..-87.72, lat 33.37..37.70; (36.0, -90.0) is inside
 *     its west edge (-91.17,35.92)->(-90.43,36.75) and east vertex (-88.47,35.98).
 *     MDT only: (33.2, -92.5) is south of HIGH's lowest vertex (lat 33.37).
 *     ENH only: (32.4, -95.0) is north of ENH's south edge and south of MDT (min lat 32.72).
 *     SLGT only: (34.5, -98.0) is below SLGT's edge (-99.09,34.58)->(-97.43,35.17) (lat 34.97
 *       at lon -98) and above ENH's edge (-99.66,33.61)->(-93.28,36.02) (lat 34.24 at lon -98).
 *     MRGL only: (44.0, -85.0) is north of SLGT (max lat 37.67) and south
 *       of MRGL's edge (-88.55,43.98)->(-84.16,45.19) (lat 44.98 at lon -85).
 *     TSTM only: (47.0, -88.0), Lake Superior, north of MRGL's top (45.2).
 *     Outside every feature: (25.0, -80.0), south of TSTM's lowest vertex (29.25).
 *   2026-04-28 day 1 (`VALID_ISO`, 2026-04-28T13:00Z to 04-29T12:00Z), TSTM then MRGL, SLGT, ENH:
 *     ENH: (33.0, -92.0) is inside ENH (south edge lat 31.76-32.0, west edge lon -98.1 at lat 33,
 *     east edge -88.6). SLGT only: (36.0, -95.0), north-west of ENH's edge
 *     (-98.2,33.28)->(-95.45,35.41)->(-94.44,36.52). TSTM only: (25.5, -81.0), the Keys polygon.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import {
  SPC_DOMAIN_BOX,
  SPC_MAX_RESPONSE_BYTES,
  SpcShapeError,
  formatSpcOutlookLine,
  isInSpcDomain,
  parseSpcCategoricalOutlook,
  spcCategoryAt,
  spcDayInRange,
  type SpcCategoryHit,
} from '../../src/utils/spcOutlook.js';

// The SPC day-1 body: DN is the category number; the window times are optional ISO strings.
type SpcFixture = { features: Array<{ properties: { DN: number; VALID_ISO?: string; EXPIRE_ISO?: string } }> };

function fixture(name: string): SpcFixture {
  return JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8'));
}
const day2025 = () => parseSpcCategoricalOutlook(fixture('spc-day1-20250402-1300-cat.json'));
const day2026 = () => parseSpcCategoricalOutlook(fixture('spc-day1-20260428-1300-cat.json'));

/** 2025-04-02T13:00Z and 2025-04-03T12:00Z as literals. */
const V2025 = 1743598800000;
const E2025 = 1743681600000;
/** 2026-04-28T13:00Z and 2026-04-29T12:00Z. */
const V2026 = 1777381200000;
const E2026 = 1777464000000;

function oneFeature(props: Record<string, unknown>, geometry: unknown): unknown {
  return {
    type: 'FeatureCollection',
    features: [{ type: 'Feature', geometry, properties: props }],
  };
}
const square = (s: number, w: number, n: number, e: number) => [
  [w, s], [e, s], [e, n], [w, n], [w, s],
];
const WINDOW = { VALID: '202604281300', EXPIRE: '202604291200' };

const savedTz = process.env.TZ;
afterEach(() => {
  if (savedTz === undefined) delete process.env.TZ;
  else process.env.TZ = savedTz;
});

describe('constants and domain box (literals, G160)', () => {
  it('pins the byte cap and the box to the design numbers', () => {
    expect(SPC_MAX_RESPONSE_BYTES).toBe(1048576);
    expect({ ...SPC_DOMAIN_BOX }).toEqual({ minLat: 24.0, maxLat: 50.0, minLon: -126.0, maxLon: -66.0 });
  });

  it('accepts each edge and rejects just past it', () => {
    expect(isInSpcDomain(24.0, -126.0)).toBe(true);
    expect(isInSpcDomain(50.0, -66.0)).toBe(true);
    expect(isInSpcDomain(23.99, -100)).toBe(false);
    expect(isInSpcDomain(50.01, -100)).toBe(false);
    expect(isInSpcDomain(40, -126.01)).toBe(false);
    expect(isInSpcDomain(40, -65.99)).toBe(false);
    expect(isInSpcDomain(NaN, -100)).toBe(false);
    expect(isInSpcDomain(40, Infinity)).toBe(false);
    expect(isInSpcDomain(34.6, -92.3)).toBe(true); // Arkansas
    expect(isInSpcDomain(21.3, -157.8)).toBe(false); // Honolulu
  });
});

describe('parseSpcCategoricalOutlook', () => {
  it.each([
    ['null', null],
    ['an array', []],
    ['a string', '{"type":"FeatureCollection","features":[]}'],
    ['a Feature', { type: 'Feature', features: [] }],
    ['no type', { features: [] }],
    ['no features', { type: 'FeatureCollection' }],
    ['features not an array', { type: 'FeatureCollection', features: 'x' }],
    ['features an object', { type: 'FeatureCollection', features: {} }],
  ])('throws on %s', (_n, body) => {
    expect(() => parseSpcCategoricalOutlook(body)).toThrow(SpcShapeError);
  });

  it('accepts features: [] and answers null (control for the throwing rows)', () => {
    const o = parseSpcCategoricalOutlook({ type: 'FeatureCollection', features: [] });
    expect(spcCategoryAt(o, 36, -90)).toBeNull();
  });
});

describe('spcCategoryAt on the 2025-04-02 archive file (all categories)', () => {
  const cases: Array<[string, number, number, string, string]> = [
    ['HIGH (DN 8)', 36.0, -90.0, 'HIGH', 'High Risk (level 5 of 5)'],
    ['MDT', 33.2, -92.5, 'MDT', 'Moderate Risk (level 4 of 5)'],
    ['ENH', 32.4, -95.0, 'ENH', 'Enhanced Risk (level 3 of 5)'],
    ['SLGT', 34.5, -98.0, 'SLGT', 'Slight Risk (level 2 of 5)'],
    ['MRGL inside TSTM', 44.0, -85.0, 'MRGL', 'Marginal Risk (level 1 of 5)'],
  ];
  it.each(cases)('%s reads the maximum nested category', (_n, lat, lon, label, description) => {
    const hit = spcCategoryAt(day2025(), lat, lon);
    expect(hit).toEqual({ label, description, validMs: V2025, expireMs: E2025 });
  });

  it('TSTM-only is below Marginal: null', () => {
    expect(spcCategoryAt(day2025(), 47.0, -88.0)).toBeNull();
  });

  it('outside every feature is null', () => {
    expect(spcCategoryAt(day2025(), 25.0, -80.0)).toBeNull();
  });

  it('the fixture really holds DN 8 for HIGH and no DN 7 (the level is never DN arithmetic)', () => {
    const dns = fixture('spc-day1-20250402-1300-cat.json').features.map((f) => f.properties.DN);
    expect(dns).toEqual([2, 3, 4, 5, 6, 8]);
  });
});

describe('spcCategoryAt on the 2026-04-28 archive file (ISO window)', () => {
  it('reads ENH inside the nested set and carries the ISO window', () => {
    expect(spcCategoryAt(day2026(), 33.0, -92.0)).toEqual({
      label: 'ENH',
      description: 'Enhanced Risk (level 3 of 5)',
      validMs: V2026,
      expireMs: E2026,
    });
  });
  it('reads SLGT where ENH does not reach, and null for TSTM-only', () => {
    expect(spcCategoryAt(day2026(), 36.0, -95.0)?.label).toBe('SLGT');
    expect(spcCategoryAt(day2026(), 25.5, -81.0)).toBeNull();
  });
  it('the compact-only twin renders the same window as its ISO original', () => {
    const body = fixture('spc-day1-20260428-1300-cat.json');
    for (const f of body.features) {
      delete f.properties.VALID_ISO;
      delete f.properties.EXPIRE_ISO;
    }
    const twin = spcCategoryAt(parseSpcCategoricalOutlook(body), 33.0, -92.0);
    expect(twin).toEqual(spcCategoryAt(day2026(), 33.0, -92.0));
    expect(twin?.validMs).toBe(V2026);
  });
});

describe('quiet-day placeholders (DN 0, empty GeometryCollection): honest empty, no throw', () => {
  it.each([
    ['2026-02-01 (ISO)', 'spc-day1-20260201-1300-cat.json'],
    ['2025-12-15 (no ISO)', 'spc-day1-20251215-1300-cat.json'],
  ])('%s', (_n, file) => {
    const o = parseSpcCategoricalOutlook(fixture(file));
    expect(o.features).toHaveLength(1);
    expect(() => spcCategoryAt(o, 36, -90)).not.toThrow();
    expect(spcCategoryAt(o, 36, -90)).toBeNull();
  });
});

describe('containment semantics', () => {
  // Outer square lat 30..40, lon -100..-90; hole lat 34..36, lon -96..-94.
  const holed = (extra: unknown[] = []) =>
    parseSpcCategoricalOutlook(
      oneFeature(
        { DN: 4, LABEL: 'SLGT', ...WINDOW },
        {
          type: 'MultiPolygon',
          coordinates: [[square(30, -100, 40, -90), square(34, -96, 36, -94)], ...extra],
        },
      ),
    );

  it('inside the outer ring and outside the hole is a hit', () => {
    expect(spcCategoryAt(holed(), 32.0, -98.0)?.label).toBe('SLGT');
  });
  it('inside the hole is excluded', () => {
    expect(spcCategoryAt(holed(), 35.0, -95.0)).toBeNull();
  });
  it('a hole excludes only its own polygon: a second polygon covering the hole still hits', () => {
    const second = [square(34.5, -95.5, 35.5, -94.5)];
    expect(spcCategoryAt(holed([second]), 35.0, -95.0)?.label).toBe('SLGT');
  });
  it('rings are [lon, lat]: a swapped point does not match', () => {
    // (lat -98, lon 32) is not a place; the same numbers read as [lat, lon] must miss.
    expect(spcCategoryAt(holed(), -98.0, 32.0)).toBeNull();
  });
  it('a plain Polygon works too', () => {
    const o = parseSpcCategoricalOutlook(
      oneFeature({ DN: 3, LABEL: 'MRGL', ...WINDOW }, { type: 'Polygon', coordinates: [square(30, -100, 40, -90)] }),
    );
    expect(spcCategoryAt(o, 35, -95)?.description).toBe('Marginal Risk (level 1 of 5)');
  });
  it('the maximum DN wins over the order of features', () => {
    const f = (dn: number, label: string) => ({
      type: 'Feature',
      geometry: { type: 'Polygon', coordinates: [square(30, -100, 40, -90)] },
      properties: { DN: dn, LABEL: label, ...WINDOW },
    });
    const o = parseSpcCategoricalOutlook({ type: 'FeatureCollection', features: [f(5, 'ENH'), f(3, 'MRGL')] });
    expect(spcCategoryAt(o, 35, -95)?.label).toBe('ENH');
  });
});

describe('unexpected shapes throw SpcShapeError', () => {
  const poly = { type: 'Polygon', coordinates: [square(30, -100, 40, -90)] };
  it('DN 4 with an unknown label', () => {
    const o = parseSpcCategoricalOutlook(oneFeature({ DN: 4, LABEL: 'XYZ', ...WINDOW }, poly));
    expect(() => spcCategoryAt(o, 35, -95)).toThrow(SpcShapeError);
  });
  it('an unknown label elsewhere does not throw when it does not contain the point', () => {
    const o = parseSpcCategoricalOutlook(oneFeature({ DN: 4, LABEL: 'XYZ', ...WINDOW }, poly));
    expect(spcCategoryAt(o, 45, -95)).toBeNull();
  });
  it.each([
    ['a Point', { type: 'Point', coordinates: [-95, 35] }],
    ['a non-empty GeometryCollection', { type: 'GeometryCollection', geometries: [poly] }],
    ['no geometry', null],
  ])('DN 4 with %s', (_n, geometry) => {
    const o = parseSpcCategoricalOutlook(oneFeature({ DN: 4, LABEL: 'SLGT', ...WINDOW }, geometry));
    expect(() => spcCategoryAt(o, 35, -95)).toThrow(SpcShapeError);
  });
  it('a non-numeric coordinate', () => {
    const o = parseSpcCategoricalOutlook(
      oneFeature({ DN: 4, LABEL: 'SLGT', ...WINDOW }, { type: 'Polygon', coordinates: [[[-100, 'x'], [-90, 30], [-90, 40]]] }),
    );
    expect(() => spcCategoryAt(o, 35, -95)).toThrow(SpcShapeError);
  });
  it.each([
    ['no window at all', {}],
    ['a malformed compact VALID', { VALID: '2026042813', EXPIRE: '202604291200' }],
    ['an impossible compact date', { VALID: '202613281300', EXPIRE: '202604291200' }],
    ['a window that ends before it starts', { VALID: '202604291200', EXPIRE: '202604281300' }],
    ['a zoneless ISO (a wall clock) and no compact', { VALID_ISO: '2026-04-28T13:00:00', EXPIRE_ISO: '2026-04-29T12:00:00' }],
    ['only one ISO and no compact', { VALID_ISO: '2026-04-28T13:00:00+00:00' }],
  ])('a containing feature with %s', (_n, window) => {
    const o = parseSpcCategoricalOutlook(oneFeature({ DN: 4, LABEL: 'SLGT', ...window }, poly));
    expect(() => spcCategoryAt(o, 35, -95)).toThrow(SpcShapeError);
  });
  it('a feature with no numeric DN', () => {
    const o = parseSpcCategoricalOutlook(oneFeature({ LABEL: 'SLGT', ...WINDOW }, poly));
    expect(() => spcCategoryAt(o, 35, -95)).toThrow(SpcShapeError);
  });
  it('a TSTM feature (DN 2) with an odd geometry cannot change the answer and is skipped', () => {
    const o = parseSpcCategoricalOutlook(oneFeature({ DN: 2, LABEL: 'TSTM', ...WINDOW }, { type: 'Point', coordinates: [0, 0] }));
    expect(spcCategoryAt(o, 35, -95)).toBeNull();
  });
});

describe('window precedence', () => {
  it('prefers the ISO instants over compact when both exist', () => {
    const o = parseSpcCategoricalOutlook(
      oneFeature(
        { DN: 3, LABEL: 'MRGL', VALID_ISO: '2026-04-28T13:00:00+00:00', EXPIRE_ISO: '2026-04-29T12:00:00+00:00', VALID: '200001010000', EXPIRE: '200001020000' },
        { type: 'Polygon', coordinates: [square(30, -100, 40, -90)] },
      ),
    );
    expect(spcCategoryAt(o, 35, -95)).toMatchObject({ validMs: V2026, expireMs: E2026 });
  });
  it('reads a numeric-offset ISO as the instant it names', () => {
    const o = parseSpcCategoricalOutlook(
      oneFeature(
        { DN: 3, LABEL: 'MRGL', VALID_ISO: '2026-04-28T08:00:00-05:00', EXPIRE_ISO: '2026-04-29T07:00:00-05:00' },
        { type: 'Polygon', coordinates: [square(30, -100, 40, -90)] },
      ),
    );
    expect(spcCategoryAt(o, 35, -95)).toMatchObject({ validMs: V2026, expireMs: E2026 });
  });
});

describe('formatSpcOutlookLine', () => {
  const slight = (validMs: number, expireMs: number): SpcCategoryHit => ({
    label: 'SLGT',
    description: 'Slight Risk (level 2 of 5)',
    validMs,
    expireMs,
  });
  // 2026-01-04T13:00Z (a Sunday) to 2026-01-05T12:00Z.
  const JAN = slight(1767531600000, 1767614400000);

  it('renders the design line exactly (12 h, Chicago, CST)', () => {
    expect(formatSpcOutlookLine(JAN, 'America/Chicago', '12h')).toBe(
      '⛈️ **SPC convective outlook:** Slight Risk (level 2 of 5), 7 AM Sun – 6 AM Mon CST',
    );
  });
  it('renders 24 h', () => {
    expect(formatSpcOutlookLine(JAN, 'America/Chicago', '24h')).toBe(
      '⛈️ **SPC convective outlook:** Slight Risk (level 2 of 5), 07:00 Sun – 06:00 Mon CST',
    );
  });
  it('places the same instants in New York (EST)', () => {
    expect(formatSpcOutlookLine(JAN, 'America/New_York', '12h')).toMatch(/, 8 AM Sun – 7 AM Mon EST$/);
  });
  it('prints one label per end when a DST change falls inside the window (2026-03-08)', () => {
    // 2026-03-07T13:00Z (7 AM Sat CST) to 2026-03-08T12:00Z (7 AM Sun CDT).
    const dst = slight(Date.UTC(2026, 2, 7, 13), Date.UTC(2026, 2, 8, 12));
    expect(formatSpcOutlookLine(dst, 'America/Chicago', '12h')).toBe(
      '⛈️ **SPC convective outlook:** Slight Risk (level 2 of 5), 7 AM Sat CST – 7 AM Sun CDT',
    );
    expect(formatSpcOutlookLine(dst, 'America/Chicago', '24h')).toMatch(/, 07:00 Sat CST – 07:00 Sun CDT$/);
  });
  it('keeps the minutes of the 1630Z issue', () => {
    const hit = slight(Date.parse('2026-05-06T16:30:00Z'), Date.parse('2026-05-07T12:00:00Z'));
    expect(formatSpcOutlookLine(hit, 'America/Chicago', '12h')).toMatch(/, 11:30 AM Wed – 7 AM Thu CDT$/);
    expect(formatSpcOutlookLine(hit, 'America/Chicago', '24h')).toMatch(/, 11:30 Wed – 07:00 Thu CDT$/);
  });
  it('renders the 2025 archive window in Chicago and New York (CDT/EDT)', () => {
    const hit = spcCategoryAt(day2025(), 36.0, -90.0)!;
    expect(formatSpcOutlookLine(hit, 'America/Chicago', '12h')).toBe(
      '⛈️ **SPC convective outlook:** High Risk (level 5 of 5), 8 AM Wed – 7 AM Thu CDT',
    );
    expect(formatSpcOutlookLine(hit, 'America/New_York', '24h')).toMatch(/, 09:00 Wed – 08:00 Thu EDT$/);
  });
  it('uses offsetNameShort: an offset label where ICU has no short name (G130)', () => {
    expect(formatSpcOutlookLine(JAN, 'Europe/Berlin', '12h')).toMatch(/, 2 PM Sun – 1 PM Mon GMT\+1$/);
  });
  it('never emits a narrow no-break or no-break space (G75), also in UTC', () => {
    for (const zone of ['UTC', 'America/Detroit', 'Europe/London']) {
      const line = formatSpcOutlookLine(JAN, zone, '12h');
      expect(line).not.toMatch(/[   ]/);
      expect(line).toMatch(/\d (AM|PM) [A-Z][a-z]{2} – \d+ (AM|PM) [A-Z][a-z]{2} /);
    }
  });
  it('compact-only and ISO twins render identical text', () => {
    const iso = spcCategoryAt(day2026(), 33.0, -92.0)!;
    const body = fixture('spc-day1-20260428-1300-cat.json');
    for (const f of body.features) {
      delete f.properties.VALID_ISO;
      delete f.properties.EXPIRE_ISO;
    }
    const compact = spcCategoryAt(parseSpcCategoricalOutlook(body), 33.0, -92.0)!;
    expect(formatSpcOutlookLine(compact, 'America/Chicago', '12h')).toBe(formatSpcOutlookLine(iso, 'America/Chicago', '12h'));
    expect(formatSpcOutlookLine(iso, 'America/Chicago', '12h')).toMatch(/Enhanced Risk \(level 3 of 5\), 8 AM Tue – 7 AM Wed CDT$/);
  });
  it('throws SpcShapeError for an unknown zone', () => {
    expect(() => formatSpcOutlookLine(JAN, 'Not/AZone', '12h')).toThrow(SpcShapeError);
  });

  describe('is independent of the process time zone (G162)', () => {
    it.each([
      ['America/New_York', 4, 19],
      ['Pacific/Kiritimati', 5, 14],
    ])('TZ=%s', (tz, sentinelDate, sentinelHour) => {
      process.env.TZ = tz;
      // Sentinel: 2024-03-05T00:00Z is the 4th, 19:00 in New York and the 5th, 14:00 in
      // Kiritimati (+14). A switch that silently failed, or a server-zone read, shows here.
      expect(new Date('2024-03-05').getDate()).toBe(sentinelDate);
      expect(new Date('2024-03-05T00:00:00Z').getHours()).toBe(sentinelHour);
      const compactOnly = spcCategoryAt(day2025(), 36.0, -90.0)!;
      expect(compactOnly).toMatchObject({ validMs: V2025, expireMs: E2025 });
      expect(formatSpcOutlookLine(compactOnly, 'America/Chicago', '12h')).toMatch(/, 8 AM Wed – 7 AM Thu CDT$/);
    });
  });
});

describe('spcDayInRange (literal boundaries, G160)', () => {
  const hit: SpcCategoryHit = { label: 'MRGL', description: 'Marginal Risk (level 1 of 5)', validMs: 1000, expireMs: 2000 };
  it('an expired window never qualifies: EXPIRE == now is out, EXPIRE > now is in', () => {
    expect(spcDayInRange(hit, 2000, 5000)).toBe(false);
    expect(spcDayInRange(hit, 2001, 5000)).toBe(false);
    expect(spcDayInRange(hit, 1999, 5000)).toBe(true);
  });
  it('the range end is exclusive: a window starting at rangeEnd is out, one ms earlier is in', () => {
    expect(spcDayInRange(hit, 0, 1000)).toBe(false);
    expect(spcDayInRange(hit, 0, 1001)).toBe(true);
  });
  it('a window that began before now still qualifies while it has not expired', () => {
    expect(spcDayInRange(hit, 1500, 1600)).toBe(true);
  });
  it('a day beyond a short range is out', () => {
    expect(spcDayInRange(hit, 0, 500)).toBe(false);
  });
});
