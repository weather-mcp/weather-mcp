import { describe, it, expect } from 'vitest';
import {
  NAMED_REPORT_MIN_ACRES,
  normalizeIrwinId,
  selectReportedFires,
  parseContainment,
  parseOrigin,
  parseAcres,
  parseDiscoveryDate,
  LONG_UNREPORTED_MIN_DAYS,
  LONG_UNREPORTED_MAX_ACRES,
  wholeDaysSince,
  largestAcres,
  isLongUnreported,
  joinOutlinePages,
  joinIncidentPages,
  incidentCategoriesById,
  outlineFireType
} from '../../src/utils/nifcIncidents.js';
import type { FirePerimeterFeature, IncidentLocationFeature } from '../../src/types/wildfire.js';

// Request point 40 N, 105 W. Fixtures sit off that meridian on purpose (G269); the
// distances below are literals, computed once with calculateDistance.
const LAT = 40;
const LON = -105;
const RADIUS = 100;

// 0.5 degrees of longitude east at 40 N.
const EAST = { x: -104.5, y: 40 };
const EAST_KM = 42.59;
// 0.5 degrees north.
const NORTH = { x: -105, y: 40.5 };
const NORTH_KM = 55.6;
// 1 degree south and 1 degree east: about 140 km, outside the radius.
const FAR = { x: -104, y: 39 };

function incident(
  attributes: Record<string, unknown> | undefined,
  geometry?: { x?: number | null; y?: number | null }
): IncidentLocationFeature {
  return { attributes, geometry } as unknown as IncidentLocationFeature;
}

function outline(attributes: Record<string, unknown>): FirePerimeterFeature {
  return { attributes } as unknown as FirePerimeterFeature;
}

function select(incidents: IncidentLocationFeature[], outlines: FirePerimeterFeature[] = []) {
  return selectReportedFires({ latitude: LAT, longitude: LON, radius: RADIUS, outlines, incidents });
}

describe('NAMED_REPORT_MIN_ACRES', () => {
  it('is the settled literal', () => {
    expect(NAMED_REPORT_MIN_ACRES).toBe(10);
  });
});

describe('normalizeIrwinId', () => {
  it('trims, strips braces and lowercases', () => {
    expect(normalizeIrwinId('  {ABCD-1234} ')).toBe('abcd-1234');
    expect(normalizeIrwinId('AbCd')).toBe('abcd');
  });
  it('gives null for empty, brace-only and non-string input', () => {
    expect(normalizeIrwinId('')).toBeNull();
    expect(normalizeIrwinId('  ')).toBeNull();
    expect(normalizeIrwinId('{}')).toBeNull();
    expect(normalizeIrwinId(undefined)).toBeNull();
    expect(normalizeIrwinId(12)).toBeNull();
  });
});

describe('moved parsers keep their behaviour', () => {
  it('parseContainment: 0 is a reading, out of range is absent', () => {
    expect(parseContainment(0)).toBe(0);
    expect(parseContainment(100)).toBe(100);
    expect(parseContainment(150)).toBeNull();
    expect(parseContainment(null)).toBeNull();
  });
  it('parseOrigin: zero and out-of-range are absent', () => {
    expect(parseOrigin(0, -100)).toBeNull();
    expect(parseOrigin(40, 0)).toBeNull();
    expect(parseOrigin(91, -100)).toBeNull();
    expect(parseOrigin(40, -100)).toEqual({ latitude: 40, longitude: -100 });
  });
  it('parseAcres: zero is absent, first usable wins', () => {
    expect(parseAcres([0, null, 5])).toBe(5);
    expect(parseAcres([0])).toBeNull();
  });
  it('parseDiscoveryDate: epoch 0 is absent', () => {
    expect(parseDiscoveryDate(0)).toBeNull();
    expect(parseDiscoveryDate(1_700_000_000_000)?.getTime()).toBe(1_700_000_000_000);
  });
});

describe('selectReportedFires: outline matching (D2)', () => {
  const report = { IrwinID: '{ABC-123}', IncidentName: 'Alpha', IncidentSize: 50 };

  it('keeps a report when no outline carries its id', () => {
    const { named } = select([incident(report, EAST)], [outline({ attr_IrwinID: 'zzz' })]);
    expect(named.map(r => r.name)).toEqual(['Alpha']);
  });

  it('drops a report matched through attr_IrwinID, ignoring braces and case', () => {
    const { named, small } = select([incident(report, EAST)], [outline({ attr_IrwinID: 'abc-123' })]);
    expect(named).toEqual([]);
    expect(small).toEqual([]);
  });

  it('drops a report matched through poly_IRWINID, ignoring braces and case', () => {
    const { named } = select(
      [incident({ ...report, IrwinID: 'abc-123' }, EAST)],
      [outline({ poly_IRWINID: '{ABC-123}' })]
    );
    expect(named).toEqual([]);
  });

  it('does not match by name', () => {
    const { named } = select(
      [incident({ IrwinID: 'one', IncidentName: 'Same Name', IncidentSize: 40 }, EAST)],
      [outline({ attr_IrwinID: 'two', poly_IncidentName: 'Same Name', attr_IncidentName: 'Same Name' })]
    );
    expect(named).toHaveLength(1);
  });

  it('an outline beyond the radius still removes its report', () => {
    // The outline's own origin is about 140 km away, past the 100 km radius; the id set is built before any radius test.
    const { named } = select(
      [incident(report, EAST)],
      [outline({ attr_IrwinID: 'ABC-123', attr_InitialLatitude: 39, attr_InitialLongitude: -104 })]
    );
    expect(named).toEqual([]);
  });

  it('keeps a report with no usable id', () => {
    const { named } = select(
      [incident({ IncidentName: 'No Id', IncidentSize: 20 }, EAST), incident({ IrwinID: '{}', IncidentName: 'Braces', IncidentSize: 20 }, NORTH)],
      [outline({ attr_IrwinID: '' })]
    );
    expect(named.map(r => r.name)).toEqual(['No Id', 'Braces']);
  });
});

describe('selectReportedFires: rows and defaults', () => {
  it('keeps a row with no category, no size and no point as an unsized, unlocated report', () => {
    const { named, small } = select([incident({ IncidentName: 'Bare' })]);
    expect(named).toEqual([]);
    expect(small).toEqual([
      {
        name: 'Bare',
        distance: null,
        acres: null,
        containment: null,
        discoveryDate: null,
        isComplex: false,
        typeReported: false
      }
    ]);
  });

  it('survives attributes missing, null or not an object, and geometry that is not an object', () => {
    const rows = [
      incident(undefined),
      { attributes: null } as unknown as IncidentLocationFeature,
      { attributes: 'text', geometry: 7 } as unknown as IncidentLocationFeature,
      { attributes: [1, 2] } as unknown as IncidentLocationFeature
    ];
    const { named, small } = select(rows);
    expect(named).toEqual([]);
    expect(small).toHaveLength(4);
    for (const r of small) {
      expect(r.name).toBe('Unknown Fire');
      expect(r.distance).toBeNull();
      expect(r.acres).toBeNull();
    }
  });

  it('does not throw on null rows in either list', () => {
    const none = null as unknown as IncidentLocationFeature;
    const noneOutline = null as unknown as FirePerimeterFeature;
    expect(() => select([none], [noneOutline])).not.toThrow();
    expect(select([none], [noneOutline]).small).toHaveLength(1);
  });

  it('cleans the name to one line and falls back when it is blank', () => {
    const { named, small } = select([
      incident({ IncidentName: 'Big\n# Fire', IncidentSize: 30 }, EAST),
      incident({ IncidentName: '  ', IncidentSize: 30 }, NORTH)
    ]);
    expect(named[0]?.name).toBe('Big # Fire');
    expect(named[1]?.name).toBe('Unknown Fire');
    expect(small).toEqual([]);
  });

  it('carries containment and discovery date through their parsers', () => {
    const { named } = select([
      incident({ IncidentName: 'A', IncidentSize: 20, PercentContained: 0, FireDiscoveryDateTime: 1_700_000_000_000 }, EAST),
      incident({ IncidentName: 'B', IncidentSize: 20, PercentContained: 150, FireDiscoveryDateTime: 0 }, NORTH)
    ]);
    expect(named[0]?.containment).toBe(0);
    expect(named[0]?.discoveryDate?.getTime()).toBe(1_700_000_000_000);
    expect(named[1]?.containment).toBeNull();
    expect(named[1]?.discoveryDate).toBeNull();
  });
});

describe('selectReportedFires: the point and the radius (D2)', () => {
  it('measures to the geometry, as a literal distance', () => {
    const { named } = select([incident({ IncidentName: 'E', IncidentSize: 30 }, EAST)]);
    expect(named[0]?.distance).toBeCloseTo(EAST_KM, 1);
  });

  it('prefers the geometry over the initial point', () => {
    const { named } = select([
      incident({ IncidentName: 'G', IncidentSize: 30, InitialLatitude: 40.5, InitialLongitude: -105 }, EAST)
    ]);
    expect(named[0]?.distance).toBeCloseTo(EAST_KM, 1);
  });

  it('falls back to the initial point when the geometry is missing or unusable', () => {
    const attrs = { IncidentName: 'F', IncidentSize: 30, InitialLatitude: 40.5, InitialLongitude: -105 };
    for (const geometry of [undefined, { x: null, y: null }, { x: 0, y: 40 }, { x: -105 }]) {
      const { named } = select([incident(attrs, geometry)]);
      expect(named[0]?.distance).toBeCloseTo(NORTH_KM, 1);
    }
  });

  it('drops a located row beyond the radius and keeps an unlocated one', () => {
    const { named } = select([
      incident({ IncidentName: 'Far', IncidentSize: 30 }, FAR),
      incident({ IncidentName: 'Nowhere', IncidentSize: 30 })
    ]);
    expect(named.map(r => r.name)).toEqual(['Nowhere']);
    expect(named[0]?.distance).toBeNull();
  });

  it('orders nearest first with unlocated rows last, in upstream order', () => {
    const { named } = select([
      incident({ IncidentName: 'U1', IncidentSize: 30 }),
      incident({ IncidentName: 'North', IncidentSize: 30 }, NORTH),
      incident({ IncidentName: 'U2', IncidentSize: 30 }),
      incident({ IncidentName: 'East', IncidentSize: 30 }, EAST)
    ]);
    expect(named.map(r => r.name)).toEqual(['East', 'North', 'U1', 'U2']);
  });
});

describe('selectReportedFires: size band (I4)', () => {
  // Derived by running toFixed(1): 9.9 -> "9.9", 9.94 -> "9.9", 9.96 -> "10.0", 10 -> "10.0".
  // 9.95 is not used: it is an exact half at one decimal and rounds down by binary accident (G36).
  const sized = (acres: number | null) =>
    select([incident({ IncidentName: 'S', IncidentSize: acres }, EAST)]);

  it.each([
    [0, 'small'],
    [9.9, 'small'],
    [9.94, 'small'],
    [9.96, 'named'],
    [10, 'named']
  ] as const)('%s acres is %s', (acres, where) => {
    const { named, small } = sized(acres);
    expect(where === 'named' ? named : small).toHaveLength(1);
    expect(where === 'named' ? small : named).toHaveLength(0);
  });

  it('keeps the size unrounded on the report', () => {
    expect(sized(9.96).named[0]?.acres).toBe(9.96);
    expect(sized(0).small[0]?.acres).toBeNull();
  });

  it('uses IncidentSize only, never DiscoveryAcres', () => {
    const { named, small } = select([
      incident({ IncidentName: 'Grew', DiscoveryAcres: 500, IncidentSize: null }, EAST)
    ]);
    expect(named).toEqual([]);
    expect(small[0]?.acres).toBeNull();
  });
});

describe('selectReportedFires: category (I2, I3)', () => {
  const withCategory = (category: unknown) =>
    select([incident({ IncidentName: 'C', IncidentSize: 30, IncidentTypeCategory: category }, EAST)]);

  it('leaves out RX', () => {
    expect(withCategory('RX').named).toEqual([]);
    expect(withCategory(' rx ').named).toEqual([]);
  });

  it('flags a complex', () => {
    const r = withCategory('CX').named[0];
    expect(r?.isComplex).toBe(true);
    expect(r?.typeReported).toBe(true);
  });

  it('a wildfire is reported and not a complex', () => {
    const r = withCategory('WF').named[0];
    expect(r?.isComplex).toBe(false);
    expect(r?.typeReported).toBe(true);
  });

  it('a missing or unknown category counts as a wildfire with the type not reported', () => {
    for (const category of [null, undefined, '', 'ZZ', 5]) {
      const r = withCategory(category).named[0];
      expect(r?.isComplex).toBe(false);
      expect(r?.typeReported).toBe(false);
    }
  });
});

// The rule for an old fire with no containment figure. Time is a literal, never the clock.
describe('long-unreported rule', () => {
  const DAY = 86_400_000;
  const NOW = Date.UTC(2026, 11, 18, 12, 0, 0);
  const ago = (ms: number) => new Date(NOW - ms);
  const old = (over: Partial<{ containment: number | null; discoveryDate: Date | null; acres: number | null }> = {}) => ({
    containment: null as number | null,
    discoveryDate: ago(60 * DAY) as Date | null,
    acres: 100 as number | null,
    ...over
  });

  it('holds the two limits as literals', () => {
    expect(LONG_UNREPORTED_MIN_DAYS).toBe(30);
    expect(LONG_UNREPORTED_MAX_ACRES).toBe(1000);
  });

  it('counts whole elapsed days, rounding down, and goes negative for a future date', () => {
    expect(wholeDaysSince(ago(31 * DAY), NOW)).toBe(31);
    expect(wholeDaysSince(ago(31 * DAY - 1), NOW)).toBe(30);
    expect(wholeDaysSince(new Date(NOW + 2 * DAY), NOW)).toBeLessThan(0);
  });

  it('needs more than 30 whole days: 30 days no, 31 days less 1 ms no, exactly 31 days yes', () => {
    expect(isLongUnreported(old({ discoveryDate: ago(30 * DAY) }), NOW)).toBe(false);
    expect(isLongUnreported(old({ discoveryDate: ago(31 * DAY - 1) }), NOW)).toBe(false);
    expect(isLongUnreported(old({ discoveryDate: ago(31 * DAY) }), NOW)).toBe(true);
  });

  it('reads the size as it displays: 999.4 yes, 999.5 no, 1,000 no, unknown no', () => {
    expect(isLongUnreported(old({ acres: 999.4 }), NOW)).toBe(true);
    expect(isLongUnreported(old({ acres: 999.5 }), NOW)).toBe(false);
    expect(isLongUnreported(old({ acres: 1000 }), NOW)).toBe(false);
    expect(isLongUnreported(old({ acres: null }), NOW)).toBe(false);
  });

  it('applies only with no containment figure: null yes, 0 no, 99 no', () => {
    expect(isLongUnreported(old({ containment: null }), NOW)).toBe(true);
    expect(isLongUnreported(old({ containment: 0 }), NOW)).toBe(false);
    expect(isLongUnreported(old({ containment: 99 }), NOW)).toBe(false);
  });

  it('needs a usable discovery date that is not in the future', () => {
    expect(isLongUnreported(old({ discoveryDate: null }), NOW)).toBe(false);
    expect(isLongUnreported(old({ discoveryDate: new Date(NOW + 60 * DAY) }), NOW)).toBe(false);
  });

  it('largestAcres takes the largest usable value from any position', () => {
    expect(largestAcres([5, 300, 20])).toBe(300);
    expect(largestAcres([300, 5, 20])).toBe(300);
    expect(largestAcres([5, 20, 300])).toBe(300);
  });

  it('largestAcres ignores zero, negative, NaN, Infinity, strings and null', () => {
    expect(largestAcres([0, -50, NaN, Infinity, -Infinity, '9000', null, undefined, 12])).toBe(12);
    expect(largestAcres([0, -50, NaN, Infinity, '9000', null, undefined])).toBeNull();
    expect(largestAcres([])).toBeNull();
  });
});

describe('joinOutlinePages', () => {
  const row = (attrs: Record<string, unknown>): FirePerimeterFeature => outline(attrs);
  const A = { OBJECTID: 7, poly_IncidentName: 'Ridge', attr_IrwinID: '{AB-1}' };

  it('returns a single page itself, repeats and all', () => {
    const page = { features: [row(A), row(A)], exceededTransferLimit: true, objectIdFieldName: 'OBJECTID' };
    expect(joinOutlinePages([page])).toBe(page);
  });

  it('drops a repeat on a later page only, and keeps page order', () => {
    const first = row(A);
    const other = row({ OBJECTID: 8, poly_IncidentName: 'Creek' });
    const repeat = row({ ...A });
    const joined = joinOutlinePages([{ features: [first] }, { features: [repeat, other] }]);
    expect(joined.features).toEqual([first, other]);
    expect(joined.features[0]).toBe(first);
    // Two equal rows inside one page stay, on the first page and on the second.
    expect(joinOutlinePages([{ features: [row(A), row(A)] }, { features: [] }]).features).toHaveLength(2);
    expect(joinOutlinePages([{ features: [] }, { features: [row(A), row(A)] }]).features).toHaveLength(2);
  });

  it.each<[string, Record<string, unknown>]>([
    ['another name', { ...A, poly_IncidentName: 'Creek' }],
    ['another IRWIN id', { ...A, attr_IrwinID: '{CD-2}' }],
    ['no IRWIN id', { OBJECTID: 7, poly_IncidentName: 'Ridge' }],
    ['another OBJECTID', { ...A, OBJECTID: 8 }],
    ['another size', { ...A, poly_GISAcres: 900 }]
  ])('keeps a later row with %s', (_label, attrs) => {
    expect(joinOutlinePages([{ features: [row(A)] }, { features: [row(attrs)] }]).features).toHaveLength(2);
  });

  it('keeps a later row whose outline has changed', () => {
    const before = { ...row(A), geometry: { rings: [[[179.9, 52], [180, 52], [180, 52.1], [179.9, 52]]] } };
    const after = { ...row(A), geometry: { rings: [[[179.9, 51.9], [180, 51.9], [180, 52.1], [179.9, 51.9]]] } };
    expect(joinOutlinePages([{ features: [before] }, { features: [after] }]).features).toEqual([before, after]);
    expect(joinOutlinePages([{ features: [before] }, { features: [structuredClone(before)] }]).features).toEqual([before]);
  });

  it('keeps every row with no usable OBJECTID or no attributes, and never throws', () => {
    const odd = [
      row({ poly_IncidentName: 'Ridge' }), row({ OBJECTID: null }), row({ OBJECTID: '7' }), row({ OBJECTID: NaN }),
      {}, { attributes: null }, { attributes: 'text' }, null
    ] as unknown as FirePerimeterFeature[];
    expect(joinOutlinePages([{ features: odd }, { features: odd }]).features).toEqual([...odd, ...odd]);
  });
});

describe('joinIncidentPages', () => {
  const A = { IrwinID: '{AB-1}', IncidentName: 'Ridge', IncidentSize: 50 };

  it('returns a single page itself', () => {
    const page = { features: [incident(A), incident(A)] };
    expect(joinIncidentPages([page])).toBe(page);
  });

  it('drops a later row with the same id and content, once per page', () => {
    const joined = joinIncidentPages([
      { features: [incident(A, EAST)] },
      { features: [incident({ ...A }, { ...EAST }), incident({ ...A, IrwinID: '{CD-2}' }, EAST)] }
    ]);
    expect(joined.features.map(f => f.attributes?.IrwinID)).toEqual(['{AB-1}', '{CD-2}']);
    expect(joinIncidentPages([{ features: [] }, { features: [incident(A), incident(A)] }]).features).toHaveLength(2);
  });

  it('keeps a later row with the same id and another size or point', () => {
    const base = { features: [incident(A, EAST)] };
    expect(joinIncidentPages([base, { features: [incident({ ...A, IncidentSize: 900 }, EAST)] }]).features).toHaveLength(2);
    expect(joinIncidentPages([base, { features: [incident(A, NORTH)] }]).features).toHaveLength(2);
  });

  it('keeps every row with no usable id or no attributes, and never throws', () => {
    const odd = [
      incident({ IncidentName: 'Ridge' }), incident({ IrwinID: '{}' }), incident({ IrwinID: 12 }), incident(undefined), null
    ] as unknown as IncidentLocationFeature[];
    expect(joinIncidentPages([{ features: odd }, { features: odd }]).features).toEqual([...odd, ...odd]);
  });
});

describe('the joined page is cut when any page is', () => {
  it.each<[string, boolean | undefined, boolean | undefined, boolean]>([
    ['neither', undefined, false, false],
    ['the first', true, undefined, true],
    ['the second', undefined, true, true]
  ])('%s', (_label, first, second, cut) => {
    const pages = [first, second].map(exceededTransferLimit => ({ features: [], exceededTransferLimit }));
    expect(joinOutlinePages(pages).exceededTransferLimit).toBe(cut);
    expect(joinIncidentPages(pages).exceededTransferLimit).toBe(cut);
  });
});

describe('incidentCategoriesById', () => {
  it('joins the rows of one id, whatever its braces and case, in row order', () => {
    const byId = incidentCategoriesById([
      incident({ IrwinID: '{ABC-1}', IncidentTypeCategory: ' wf ' }),
      incident({ IrwinID: 'def-2', IncidentTypeCategory: 'RX' }),
      incident({ IrwinID: 'abc-1', IncidentTypeCategory: 'CX' })
    ]);
    expect([...byId]).toEqual([['abc-1', ['WF', 'CX']], ['def-2', ['RX']]]);
  });

  it('skips a row with no usable id, no usable category or no readable attributes, and never throws', () => {
    const byId = incidentCategoriesById([
      incident({ IncidentTypeCategory: 'WF' }),
      incident({ IrwinID: '{}', IncidentTypeCategory: 'WF' }),
      incident({ IrwinID: 'abc-1', IncidentTypeCategory: null }),
      incident({ IrwinID: 'abc-1' }),
      incident(undefined),
      null as unknown as IncidentLocationFeature
    ]);
    expect(byId.size).toBe(0);
  });
});

describe('outlineFireType', () => {
  const WILDFIRE = { type: 'Wildfire', isComplex: false, overridesBurn: false };
  const COMPLEX = { type: 'Wildfire', isComplex: true, overridesBurn: false };
  const BURN = { type: 'Prescribed Fire', isComplex: false, overridesBurn: false };
  const UNKNOWN = { type: 'Unknown', isComplex: false, overridesBurn: false };

  it.each([[[]], [['WF']], [['CX']], [['RX']], [['ZZ']]])('believes WF and CX whatever the rows say: %j', rows => {
    expect(outlineFireType('WF', rows)).toEqual(WILDFIRE);
    expect(outlineFireType(' wf ', rows)).toEqual(WILDFIRE);
    expect(outlineFireType('CX', rows)).toEqual(COMPLEX);
  });

  it.each<[string[], boolean]>([
    [['WF'], false],
    [['WF', 'ZZ'], false],
    [['ZZ', 'WF'], false],
    [['RX', 'WF'], false],
    [['CX'], true],
    [['WF', 'CX'], true],
    [['CX', 'WF'], true]
  ])('a burn is overridden by a wildfire or complex in any row: %j', (rows, isComplex) => {
    expect(outlineFireType('RX', rows)).toEqual({ type: 'Wildfire', isComplex, overridesBurn: true });
  });

  it.each([[[]], [['RX']], [['ZZ']]])('a burn stays a burn with no known wildfire row: %j', rows => {
    expect(outlineFireType('RX', rows)).toEqual(BURN);
  });

  describe.each<[string, unknown]>([
    ['a missing key', ({} as { category?: string }).category],
    ['null', null],
    ['an empty string', ''],
    ['an unknown code', 'ZZ'],
    ['a number', 5]
  ])('%s', (_label, category) => {
    it('takes the type from a wildfire or complex in any row', () => {
      expect(outlineFireType(category, ['WF'])).toEqual(WILDFIRE);
      expect(outlineFireType(category, ['WF', 'ZZ'])).toEqual(WILDFIRE);
      expect(outlineFireType(category, ['ZZ', 'WF'])).toEqual(WILDFIRE);
      expect(outlineFireType(category, ['CX'])).toEqual(COMPLEX);
      expect(outlineFireType(category, ['WF', 'CX'])).toEqual(COMPLEX);
    });

    it('is unknown otherwise, and never a burn', () => {
      expect(outlineFireType(category, [])).toEqual(UNKNOWN);
      expect(outlineFireType(category, ['ZZ'])).toEqual(UNKNOWN);
      expect(outlineFireType(category, ['RX'])).toEqual(UNKNOWN);
    });
  });
});
