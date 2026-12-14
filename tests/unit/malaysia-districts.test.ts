/**
 * Malaysian districts: the boundary builder, the committed file and the area pick.
 *
 * Offline. `points.json` was picked by script from the full boundary file, so it checks the
 * simplified file against its source. The hand-made squares lie near (4, 110).
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  buildMalaysiaDistricts,
  type BuildOptions,
  type MalaysiaTables
} from '../../scripts/lib/malaysia-districts.mjs';
import {
  MALAYSIA_DISTRICTS,
  MALAYSIA_RETIRED_IDS,
  MALAYSIA_SEPARATE_DISTRICTS,
  type MalaysiaDistrict
} from '../../src/data/malaysiaDistricts.js';
import {
  MALAYSIA_BOX,
  MALAYSIA_SHORELINE_KM,
  decodeMalaysiaDistricts,
  isInMalaysiaBox,
  pickMalaysiaDistrict
} from '../../src/utils/malaysiaForecast.js';
import { pointInAnyRing } from '../../src/utils/pointInPolygon.js';

type LatLon = readonly [number, number];

interface PointsFixture {
  points: Array<{ lat: number; lon: number; dosmName: string; metId: string | null }>;
}

const fixture = JSON.parse(
  readFileSync(new URL('../fixtures/met-malaysia/points.json', import.meta.url), 'utf8')
) as PointsFixture;

const committed = decodeMalaysiaDistricts(MALAYSIA_DISTRICTS);
const pick = (lat: number, lon: number) => pickMalaysiaDistrict(lat, lon, committed);

// --- hand-made input -------------------------------------------------------

/** An open `[lat, lon]` rectangle. */
const rect = (south: number, west: number, north: number, east: number): LatLon[] => [
  [south, west],
  [south, east],
  [north, east],
  [north, west]
];

/** A GeoJSON feature: rings are closed and turned to `[lon, lat]`. */
function feature(district: string, ...polygons: LatLon[][][]) {
  return {
    type: 'Feature',
    properties: { district },
    geometry: {
      type: 'MultiPolygon',
      coordinates: polygons.map((rings) =>
        rings.map((ring) => [...ring, ring[0]].map(([lat, lon]) => [lon, lat]))
      )
    }
  };
}

const collection = (...features: unknown[]) => ({ type: 'FeatureCollection', features });

const NO_TABLES: MalaysiaTables = { spelling: {}, noMetDistrict: [], separate: {}, retired: [] };

function build(
  features: unknown[],
  met: Array<[string, string]>,
  tables: Partial<MalaysiaTables> = {},
  options: BuildOptions = {}
) {
  return buildMalaysiaDistricts(
    collection(...features),
    met.map(([id, name]) => ({ id, name })),
    { minimums: { districts: 0, points: 0, metIds: 0 }, tables: { ...NO_TABLES, ...tables }, ...options }
  );
}

const ALPHA = feature('Alpha', [rect(4, 110, 4.1, 110.1)]);
const BETA = feature('Beta', [rect(4, 110.1, 4.1, 110.2)]);

/** A data-file record made by hand, for the pick. */
const record = (name: string, rings: LatLon[][], id?: string): MalaysiaDistrict => ({
  id,
  name,
  polygons: [
    rings.map((ring) =>
      ring.flatMap(([lat, lon], i) => {
        const [prevLat, prevLon] = i === 0 ? [0, 0] : ring[i - 1];
        return [Math.round((lat - prevLat) * 1000), Math.round((lon - prevLon) * 1000)];
      })
    )
  ]
});

const pickFrom = (lat: number, lon: number, ...records: MalaysiaDistrict[]) =>
  pickMalaysiaDistrict(lat, lon, decodeMalaysiaDistricts(records))?.name;

/** Ring points as sorted text, so two rings compare whatever their start and direction. */
const pointSet = (ring: ReadonlyArray<LatLon>) => ring.map(([lat, lon]) => `${lat},${lon}`).sort();

// ---------------------------------------------------------------------------

describe('the boundary builder', () => {
  it('joins by exact name, codes rings as differences and sorts by id', () => {
    const built = build([BETA, ALPHA], [['Ds002', 'Beta'], ['Ds001', 'Alpha']]);
    // Alpha's ring starts at its first shared corner, which is where the builder cuts it.
    expect(built).toEqual({
      districts: [
        { id: 'Ds001', name: 'Alpha', polygons: [[[4000, 110100, 100, 0, 0, -100, -100, 0]]] },
        { id: 'Ds002', name: 'Beta', polygons: [[[4000, 110100, 0, 100, 100, 0, 0, -100]]] }
      ],
      separateDistricts: {},
      retiredIds: []
    });
  });

  it('takes the MET name through the spelling table, and puts a district with no id last', () => {
    const built = build([ALPHA, BETA], [['Ds009', 'Bravo']], {
      spelling: { Beta: 'Ds009' },
      noMetDistrict: ['Alpha']
    });
    expect(built.districts.map(({ id, name }) => [id, name])).toEqual([
      ['Ds009', 'Bravo'],
      [undefined, 'Alpha']
    ]);
    expect('id' in built.districts[1]).toBe(false);
  });

  it.each<[string, unknown[], Array<[string, string]>, Partial<MalaysiaTables>, RegExp]>([
    [
      'a DOSM name with no MET name',
      [ALPHA, BETA],
      [['Ds001', 'Alpha']],
      {},
      /^DOSM district "Beta" has no MET district and is in no table$/
    ],
    [
      'a MET district with no polygon',
      [ALPHA],
      [['Ds001', 'Alpha'], ['Ds002', 'Beta']],
      {},
      /^MET district Ds002 "Beta" has no DOSM polygon and is in no table$/
    ],
    [
      'a spelling entry whose DOSM name is gone',
      [ALPHA],
      [['Ds001', 'Alpha']],
      { spelling: { Gamma: 'Ds001' } },
      /^Spelling table: DOSM no longer has "Gamma"$/
    ],
    [
      'a spelling entry whose MET id is gone',
      [ALPHA],
      [['Ds001', 'Alef']],
      { spelling: { Alpha: 'Ds007' } },
      /^Spelling table: MET no longer has Ds007 \(for "Alpha"\)$/
    ],
    [
      'a spelling entry that MET made unnecessary',
      [ALPHA],
      [['Ds001', 'Alpha']],
      { spelling: { Alpha: 'Ds001' } },
      /^Spelling table: MET now has "Alpha" by that exact name$/
    ],
    [
      'a no-MET entry that DOSM no longer has',
      [ALPHA],
      [['Ds001', 'Alpha']],
      { noMetDistrict: ['Gamma'] },
      /^No-MET table: DOSM no longer has "Gamma"$/
    ],
    [
      'a no-MET entry that MET now forecasts',
      [ALPHA],
      [['Ds001', 'Alpha']],
      { noMetDistrict: ['Alpha'] },
      /^No-MET table: MET now has "Alpha"$/
    ],
    [
      'a separate district that MET no longer has',
      [ALPHA],
      [['Ds001', 'Alpha']],
      { separate: { Ds001: [{ id: 'Ds005', name: 'Gamma' }] } },
      /^MET-only table: MET no longer has Ds005 "Gamma"$/
    ],
    [
      'a retired id whose name changed',
      [ALPHA],
      [['Ds001', 'Alpha'], ['Ds005', 'Delta']],
      { retired: [{ id: 'Ds005', name: 'Gamma' }] },
      /^MET-only table: MET no longer has Ds005 "Gamma"$/
    ],
    [
      'a separate district that now has a polygon',
      [ALPHA, BETA],
      [['Ds001', 'Alpha'], ['Ds002', 'Beta']],
      { separate: { Ds001: [{ id: 'Ds002', name: 'Beta' }] } },
      /^MET-only table: Ds002 \("Beta"\) now has a DOSM polygon$/
    ],
    [
      'a separate district whose parent has no polygon',
      [ALPHA],
      [['Ds001', 'Alpha'], ['Ds002', 'Beta']],
      { separate: { Ds003: [{ id: 'Ds002', name: 'Beta' }] } },
      /^Separate-district table: parent Ds003 has no DOSM polygon$/
    ],
    [
      'two DOSM features for one MET id',
      [ALPHA, BETA],
      [['Ds001', 'Alpha']],
      { spelling: { Beta: 'Ds001' } },
      /^DOSM districts "Alpha" and "Beta" both map to Ds001$/
    ],
    [
      'two DOSM features with one name',
      [ALPHA, feature('Alpha', [rect(5, 110, 5.1, 110.1)])],
      [['Ds001', 'Alpha']],
      {},
      /^DOSM districts "Alpha" and "Alpha" both map to Ds001$/
    ],
    [
      'two MET ids with one name',
      [ALPHA],
      [['Ds001', 'Alpha'], ['Ds002', 'Alpha']],
      {},
      /^MET district name "Alpha" has two ids$/
    ]
  ])('throws on %s', (_label, features, met, tables, message) => {
    expect(() => build(features, met, tables)).toThrow(message);
  });

  it('keeps both islands of a two-island district under one id', () => {
    const islands = feature('Alpha', [rect(4, 110, 4.1, 110.1)], [rect(4.5, 110.5, 4.6, 110.6)]);
    const { districts } = build([islands], [['Ds001', 'Alpha']]);
    expect(districts).toHaveLength(1);
    expect(districts[0].polygons).toEqual([
      [[4000, 110000, 0, 100, 100, 0, 0, -100]],
      [[4500, 110500, 0, 100, 100, 0, 0, -100]]
    ]);
  });

  it.each([
    [{ districts: 2, points: 0, metIds: 0 }, /^Only 1 districts, expected at least 2$/],
    [{ districts: 0, points: 5, metIds: 0 }, /^Only 4 boundary points, expected at least 5$/],
    [{ districts: 0, points: 0, metIds: 2 }, /^Only 1 MET ids, expected at least 2$/]
  ])('refuses an input under the positive control %o', (minimums, message) => {
    expect(() => build([ALPHA], [['Ds001', 'Alpha']], {}, { minimums })).toThrow(message);
  });

  it('applies the positive control and the real tables when no options are given', () => {
    expect(() => buildMalaysiaDistricts(collection(ALPHA), [{ id: 'Ds001', name: 'Alpha' }])).toThrow(
      /^Only 1 districts, expected at least 150$/
    );
  });

  it('refuses a body that is not a FeatureCollection', () => {
    for (const body of [{ message: 'Not Found' }, { ...collection(ALPHA), type: 'Feature' }]) {
      expect(() => buildMalaysiaDistricts(body, [])).toThrow(/^The boundary file is not a GeoJSON FeatureCollection$/);
    }
  });

  // The two middle points of this border are equally far from its straight line, and either one
  // makes the other unnecessary. Only a fixed direction makes both districts keep the same one.
  const border: LatLon[] = [
    [4.1, 110],
    [4.103, 110.04],
    [4.103, 110.06],
    [4.1, 110.1]
  ];
  const south = feature('South', [[[4, 110], [4, 110.1], ...[...border].reverse()]]);
  const north = feature('North', [[...border, [4.2, 110.1], [4.2, 110]]]);
  const pair: Array<[string, string]> = [['Ds001', 'South'], ['Ds002', 'North']];

  it('keeps a shared border equal on both sides', () => {
    const [a, b] = decodeMalaysiaDistricts(build([south, north], pair).districts);
    const onBorder = (ring: ReadonlyArray<LatLon>) =>
      pointSet(ring.filter(([lat]) => lat >= 4.1 && lat <= 4.11));
    expect(onBorder(a.polygons[0].outer)).toHaveLength(3);
    expect(onBorder(a.polygons[0].outer)).toEqual(onBorder(b.polygons[0].outer));
  });

  it('keeps a hole, and gives it the same points as the district that fills it', () => {
    // A 24-sided ring that no third line touches, given from another start and in the other direction.
    const circle: LatLon[] = Array.from({ length: 24 }, (_, i) => [
      4.05 + 0.02 * Math.sin((i * Math.PI) / 12),
      110.05 + 0.02 * Math.cos((i * Math.PI) / 12)
    ]);
    const turned = [...circle.slice(6), ...circle.slice(0, 6)].reverse();
    const outer = feature('Outer', [rect(4, 110, 4.1, 110.1), circle]);
    const inner = feature('Inner', [turned]);
    const [a, b] = decodeMalaysiaDistricts(
      build([outer, inner], [['Ds001', 'Outer'], ['Ds002', 'Inner']]).districts
    );
    expect(a.polygons[0].holes).toHaveLength(1);
    expect(a.polygons[0].holes[0].length).toBeLessThan(24);
    expect(pointSet(a.polygons[0].holes[0])).toEqual(pointSet(b.polygons[0].outer));
  });

  it('keeps the points of an island that the tolerance would flatten, and drops one below the grid', () => {
    const small = feature('Alpha', [rect(4, 110, 4.001, 110.001)], [rect(5, 110, 5.0001, 110.0001)]);
    expect(build([small], [['Ds001', 'Alpha']]).districts[0].polygons).toEqual([
      [[4000, 110000, 0, 1, 1, 0, 0, -1]]
    ]);
  });

  it('gives equal output on a second run and for another feature order', () => {
    const first = JSON.stringify(build([south, north], pair));
    expect(JSON.stringify(build([south, north], pair))).toBe(first);
    expect(JSON.stringify(build([north, south], pair))).toBe(first);
  });
});

describe('the committed district file', () => {
  const ids = MALAYSIA_DISTRICTS.flatMap(({ id }) => (id === undefined ? [] : [id]));
  const separate = Object.values(MALAYSIA_SEPARATE_DISTRICTS).flat();

  it('holds 160 districts, and the one without an id is Kecil Lojing', () => {
    expect(MALAYSIA_DISTRICTS).toHaveLength(160);
    expect(new Set(ids).size).toBe(159);
    expect(MALAYSIA_DISTRICTS.filter(({ id }) => id === undefined).map(({ name }) => name)).toEqual([
      'Kecil Lojing'
    ]);
  });

  it('explains every one of the 168 MET ids once', () => {
    const separateIds = new Set(separate.map(({ id }) => id));
    expect(separateIds.size).toBe(8);
    expect(MALAYSIA_RETIRED_IDS).toEqual(['Ds570']);
    // Disjoint sets: the union is as large as the three sizes together.
    expect(new Set([...ids, ...separateIds, ...MALAYSIA_RETIRED_IDS]).size).toBe(168);
    for (const id of [...ids, ...separateIds]) expect(id).toMatch(/^Ds\d{3}$/);
  });

  it('lists each separate district under its parent, and only Bario under two', () => {
    expect(MALAYSIA_SEPARATE_DISTRICTS).toEqual({
      Ds504: [{ id: 'Ds577', name: 'Siburan' }],
      Ds508: [{ id: 'Ds574', name: 'Gedong' }, { id: 'Ds573', name: 'Sebuyau' }],
      Ds509: [{ id: 'Ds576', name: 'Lingga' }, { id: 'Ds575', name: 'Pantu' }],
      Ds536: [{ id: 'Ds579', name: 'Bario' }],
      Ds537: [{ id: 'Ds579', name: 'Bario' }],
      Ds545: [{ id: 'Ds568', name: 'Membakut' }],
      Ds547: [{ id: 'Ds572', name: 'Sook' }]
    });
    const parentNames = Object.keys(MALAYSIA_SEPARATE_DISTRICTS).map(
      (parent) => MALAYSIA_DISTRICTS.find(({ id }) => id === parent)?.name
    );
    expect(parentNames).toEqual([
      'Kuching', 'Simunjan', 'Sri Aman', 'Telang Usan', 'Miri', 'Beaufort', 'Keningau'
    ]);
  });

  it.each([
    ['Larut Dan Matang', 'Ds020', 'Larut, Matang Dan Selama'],
    ['Cameron Highlands', 'Ds038', 'Tanah Tinggi Cameron'],
    ['Ulu Selangor', 'Ds051', 'Hulu Selangor'],
    ['W.P. Kuala Lumpur', 'Ds058', 'Kuala Lumpur'],
    ['W.P. Putrajaya', 'Ds062', 'Putrajaya'],
    ['Ulu Langat', 'Ds063', 'Hulu Langat'],
    ['Maradong', 'Ds519', 'Meradong'],
    ['W.P. Labuan', 'Ds578', 'Labuan']
  ])('gives the polygon of DOSM "%s" to %s, named "%s"', (dosmName, id, name) => {
    expect(MALAYSIA_DISTRICTS.some((district) => district.name === dosmName)).toBe(false);
    const inside = fixture.points.filter((point) => point.dosmName === dosmName);
    expect(inside.length).toBeGreaterThan(0);
    for (const { lat, lon } of inside) expect(pick(lat, lon)).toEqual({ id, name });
  });

  it('is at most 200 KB', () => {
    const bytes = readFileSync(new URL('../../src/data/malaysiaDistricts.ts', import.meta.url)).length;
    expect(bytes).toBeLessThanOrEqual(204_800);
  });

  it('has three or more different points in every ring, and keeps the holes', () => {
    const holes: Record<string, number> = {};
    for (const { name, polygons } of committed) {
      for (const polygon of polygons) {
        for (const ring of [polygon.outer, ...polygon.holes]) {
          expect(new Set(ring.map(String)).size).toBeGreaterThanOrEqual(3);
        }
        if (polygon.holes.length > 0) holes[name] = (holes[name] ?? 0) + polygon.holes.length;
      }
    }
    expect(holes).toEqual({ Sepang: 1, Sandakan: 3 });
  });

  it('lies inside MALAYSIA_BOX with 2 km to spare', () => {
    expect(MALAYSIA_BOX).toEqual({ minLat: 0.83, maxLat: 7.39, minLon: 99.61, maxLon: 119.3 });
    // 2 km is 0.0180 degrees of latitude, and at most 0.0182 degrees of longitude at 7.4 N.
    const polygons = committed.flatMap((district) => district.polygons);
    expect(Math.min(...polygons.map((p) => p.minLat)) - 0.018).toBeGreaterThan(0.83);
    expect(Math.max(...polygons.map((p) => p.maxLat)) + 0.018).toBeLessThan(7.39);
    expect(Math.min(...polygons.map((p) => p.minLon)) - 0.0182).toBeGreaterThan(99.61);
    expect(Math.max(...polygons.map((p) => p.maxLon)) + 0.0182).toBeLessThan(119.3);
  });

  it('agrees with the full boundary file at every fixture point', () => {
    expect(fixture.points.length).toBeGreaterThanOrEqual(300);
    expect(new Set(fixture.points.map(({ dosmName }) => dosmName)).size).toBe(160);
    const wrong = fixture.points.filter(({ lat, lon, metId }) => (pick(lat, lon)?.id ?? null) !== metId);
    expect(wrong).toEqual([]);
  });
});

describe('the area pick on the committed file', () => {
  it.each<[string, number, number, string, string]>([
    ['Kuala Lumpur', 3.139, 101.687, 'Ds058', 'Kuala Lumpur'],
    ['Putrajaya, not Sepang', 2.926, 101.696, 'Ds062', 'Putrajaya'],
    ['Labuan', 5.28, 115.24, 'Ds578', 'Labuan'],
    ['Kuah', 6.326, 99.843, 'Ds001', 'Langkawi'],
    ['Pantai Cenang', 6.294, 99.728, 'Ds001', 'Langkawi'],
    ['George Town', 5.414, 100.329, 'Ds012', 'Timur Laut'],
    ['Tioman', 2.818, 104.16, 'Ds080', 'Rompin'],
    ['Cameron Highlands', 4.47, 101.38, 'Ds038', 'Tanah Tinggi Cameron'],
    ['Kuching', 1.553, 110.359, 'Ds504', 'Kuching'],
    ['Kota Kinabalu', 5.98, 116.073, 'Ds554', 'Kota Kinabalu'],
    ['Bario', 3.735, 115.479, 'Ds537', 'Miri']
  ])('%s', (_place, lat, lon, id, name) => {
    expect(pick(lat, lon)).toEqual({ id, name });
  });

  it('gives Putrajaya its own district whatever the file order, because it is a hole in Sepang', () => {
    const reversed = [...committed].reverse();
    expect(pickMalaysiaDistrict(2.926, 101.696, reversed)?.name).toBe('Putrajaya');
    expect(pickMalaysiaDistrict(2.926, 101.696, committed)?.name).toBe('Putrajaya');
  });

  it.each<[string, number, number, string, string]>([
    ['Perhentian', 5.92, 102.73, 'Ds037', 'Besut'],
    ['Mabul', 4.245, 118.631, 'Ds559', 'Semporna']
  ])('%s, by the shoreline rule', (_place, lat, lon, id, name) => {
    const outers = committed.flatMap((d) => d.polygons.map((p) => p.outer));
    expect(pointInAnyRing(lat, lon, outers)).toBe(false);
    expect(pick(lat, lon)).toEqual({ id, name });
  });

  it.each<[string, number, number]>([
    ['Sipadan', 4.115, 118.629],
    ['Woodlands', 1.437, 103.786],
    ['Singapore city', 1.29, 103.85],
    ['Hat Yai', 7.008, 100.474],
    ['Brunei', 4.9, 114.94],
    ['open sea', 5, 105],
    ['Kecil Lojing', 4.65, 101.5]
  ])('none at %s', (_place, lat, lon) => {
    // In the box, so the geometry decides and not the request filter.
    expect(isInMalaysiaBox(lat, lon)).toBe(true);
    expect(pick(lat, lon)).toBeUndefined();
  });
});

describe('the area pick on hand-made squares', () => {
  const west = record('West', [rect(4, 110, 4.1, 110.1)], 'Ds001');
  const east = record('East', [rect(4, 110.1, 4.1, 110.2)], 'Ds002');

  it('takes the nearest district up to 2 km from the line and no farther', () => {
    expect(MALAYSIA_SHORELINE_KM).toBe(2);
    // North of the square: 1.9993 km, then 2.0015 km.
    expect(pickFrom(4.11798, 110.05, west)).toBe('West');
    expect(pickFrom(4.118, 110.05, west)).toBeUndefined();
    // East of it, where a degree is 0.9975 as long: 1.9965 km, then 2.0076 km.
    expect(pickFrom(4.05, 110.118, west)).toBe('West');
    expect(pickFrom(4.05, 110.1181, west)).toBeUndefined();
  });

  it('takes the nearer of two districts in reach, and the first on a tie', () => {
    const far = record('Far', [rect(4.12, 110, 4.2, 110.1)], 'Ds003');
    expect(pickFrom(4.105, 110.05, far, west)).toBe('West');
    expect(pickFrom(4.115, 110.05, west, far)).toBe('Far');
    const twin = { ...west, id: 'Ds009', name: 'Twin' };
    expect(pickFrom(4.105, 110.05, west, twin)).toBe('West');
    expect(pickFrom(4.105, 110.05, twin, west)).toBe('Twin');
  });

  it('gives no district inside a polygon that has no id, even 100 m from a neighbour', () => {
    const nameless = record('Nameless', [rect(4, 110.1, 4.1, 110.2)]);
    expect(pickFrom(4.05, 110.1009, west, nameless)).toBeUndefined();
    expect(pickFrom(4.05, 110.0991, west, nameless)).toBe('West');
  });

  it('gives no district offshore of a polygon that has no id', () => {
    const nameless = record('Nameless', [rect(4, 110.1, 4.1, 110.2)]);
    expect(pickFrom(4.105, 110.105, west, nameless)).toBeUndefined();
  });

  it('gives a point on a shared edge to the first record', () => {
    expect(pickFrom(4.05, 110.1, west, east)).toBe('West');
    expect(pickFrom(4.05, 110.1, east, west)).toBe('East');
  });

  it('gives a hole and its edge to the district inside it, in both orders', () => {
    const inside = rect(4.04, 110.04, 4.06, 110.06);
    const outer = record('Outer', [rect(4, 110, 4.1, 110.1), inside], 'Ds001');
    const inner = record('Inner', [inside], 'Ds002');
    for (const records of [[outer, inner], [inner, outer]]) {
      expect(pickFrom(4.05, 110.05, ...records)).toBe('Inner');
      expect(pickFrom(4.04, 110.05, ...records)).toBe('Inner');
      expect(pickFrom(4.02, 110.05, ...records)).toBe('Outer');
    }
  });

  it('answers none outside the box without reading a polygon', () => {
    const abroad = record('Abroad', [rect(10, 110, 10.1, 110.1)], 'Ds001');
    expect(pickFrom(10.05, 110.05, abroad)).toBeUndefined();
  });
});

describe('isInMalaysiaBox', () => {
  it('includes its edges', () => {
    expect(isInMalaysiaBox(0.83, 99.61)).toBe(true);
    expect(isInMalaysiaBox(7.39, 119.3)).toBe(true);
    expect(isInMalaysiaBox(0.829, 105)).toBe(false);
    expect(isInMalaysiaBox(7.391, 105)).toBe(false);
    expect(isInMalaysiaBox(5, 99.609)).toBe(false);
    expect(isInMalaysiaBox(5, 119.301)).toBe(false);
  });
});
