/**
 * The builder behind scripts/generate-malaysia-districts.mjs (pure, I/O-free: no file, no clock).
 *
 * It joins DOSM's district polygons to MET Malaysia's `Ds` forecast ids and simplifies the
 * polygons. It throws, and names the district, when either side holds something that the tables
 * below do not explain. A wrong join would put one district's forecast under another's name.
 *
 * COORDINATE ORDER. GeoJSON is `[lon, lat]`. Everything after `readPolygons` is `[lat, lon]`, the
 * order that `pointInRing` in src/utils/pointInPolygon.ts takes.
 *
 * SIMPLIFIER. Neighbouring districts share nearly all of their border vertices exactly. Each ring
 * is cut where three or more lines meet, and each piece is simplified in one fixed direction. Both
 * sides of a shared border therefore keep the same points. Every tie is broken by coordinate, so a
 * second run gives the same bytes. In a few places the source's own borders do not match, so narrow
 * gaps and overlaps remain there. The pick resolves both: the first district in file order takes an
 * overlap, and the nearest one takes a gap.
 */

/** Simplification tolerance in kilometres. */
export const TOLERANCE_KM = 0.2;

/** Output coordinates are whole thousandths of a degree (about 110 m). */
const COORD_SCALE = 1000;

const KM_PER_DEGREE = 111.195;

/**
 * A throttled or partial answer can still parse (G47). The real inputs hold 160 districts, 38,295
 * points and 168 ids.
 */
const DEFAULT_MINIMUMS = { districts: 150, points: 30_000, metIds: 150 };

/**
 * How the two name lists differ. `spelling` is DOSM name to MET id. `noMetDistrict` lists DOSM
 * districts for which MET Malaysia has no forecast. `separate` lists, by parent id, the MET
 * districts that have no DOSM polygon and lie inside another one. `retired` lists old MET names.
 */
export const MALAYSIA_TABLES = {
  spelling: {
    'Larut Dan Matang': 'Ds020',
    'Cameron Highlands': 'Ds038',
    'Ulu Selangor': 'Ds051',
    'W.P. Kuala Lumpur': 'Ds058',
    'W.P. Putrajaya': 'Ds062',
    'Ulu Langat': 'Ds063',
    Maradong: 'Ds519',
    'W.P. Labuan': 'Ds578',
  },
  noMetDistrict: ['Kecil Lojing'],
  separate: {
    Ds504: [{ id: 'Ds577', name: 'Siburan' }],
    Ds508: [
      { id: 'Ds574', name: 'Gedong' },
      { id: 'Ds573', name: 'Sebuyau' },
    ],
    Ds509: [
      { id: 'Ds576', name: 'Lingga' },
      { id: 'Ds575', name: 'Pantu' },
    ],
    Ds536: [{ id: 'Ds579', name: 'Bario' }],
    Ds537: [{ id: 'Ds579', name: 'Bario' }],
    Ds545: [{ id: 'Ds568', name: 'Membakut' }],
    Ds547: [{ id: 'Ds572', name: 'Sook' }],
  },
  retired: [{ id: 'Ds570', name: 'Labuk & Sugut' }],
};

const keyOf = (point) => `${point[0]},${point[1]}`;

/** Distance in kilometres from point `p` to the segment `a`-`b`, on a plane local to `p`. */
function segmentDistanceKm(p, a, b) {
  const lonScale = Math.cos((p[0] * Math.PI) / 180);
  const ax = (a[1] - p[1]) * lonScale;
  const ay = a[0] - p[0];
  const dx = (b[1] - p[1]) * lonScale - ax;
  const dy = b[0] - p[0] - ay;
  const lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / lengthSquared));
  return Math.hypot(ax + t * dx, ay + t * dy) * KM_PER_DEGREE;
}

/** One feature's polygons as `[outer, ...holes]`, with open `[lat, lon]` rings. */
function readPolygons(feature, name) {
  const geometry = feature.geometry;
  let polygons;
  if (geometry?.type === 'Polygon') polygons = [geometry.coordinates];
  else if (geometry?.type === 'MultiPolygon') polygons = geometry.coordinates;
  else throw new Error(`District "${name}" has an unexpected geometry type: ${geometry?.type}`);

  return polygons.map((rings) =>
    rings.map((ring) => {
      const points = ring.map(([lon, lat]) => {
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
          throw new Error(`District "${name}" has a coordinate that is not a number`);
        }
        return [lat, lon];
      });
      if (points.length > 1 && keyOf(points[0]) === keyOf(points[points.length - 1])) points.pop();
      return points;
    })
  );
}

/** Points where more than two border lines meet. A piece of border runs between two of them. */
function findJunctions(districts) {
  const neighbours = new Map();
  for (const { polygons } of districts) {
    for (const ring of polygons.flat()) {
      ring.forEach((point, i) => {
        const key = keyOf(point);
        const set = neighbours.get(key) ?? new Set();
        set.add(keyOf(ring[(i + 1) % ring.length]));
        set.add(keyOf(ring[(i + ring.length - 1) % ring.length]));
        neighbours.set(key, set);
      });
    }
  }
  return new Set([...neighbours].filter(([, set]) => set.size > 2).map(([key]) => key));
}

/** Douglas-Peucker on an open line. Both ends are kept. */
function simplifyLine(line, toleranceKm) {
  const keep = new Uint8Array(line.length);
  keep[0] = 1;
  keep[line.length - 1] = 1;
  const stack = [[0, line.length - 1]];
  while (stack.length > 0) {
    const [from, to] = stack.pop();
    let farthest = -1;
    let distance = 0;
    for (let k = from + 1; k < to; k++) {
      const d = segmentDistanceKm(line[k], line[from], line[to]);
      if (d > distance) {
        distance = d;
        farthest = k;
      }
    }
    if (distance > toleranceKm) {
      keep[farthest] = 1;
      stack.push([from, farthest], [farthest, to]);
    }
  }
  return line.filter((_, i) => keep[i]);
}

/**
 * Whether a piece must be turned round to reach its one fixed direction. A piece that starts and
 * ends at the same junction is decided by its inner points.
 */
function runsBackwards(line) {
  for (let i = 0, j = line.length - 1; i < j; i++, j--) {
    const a = keyOf(line[i]);
    const b = keyOf(line[j]);
    if (a !== b) return a > b;
  }
  return false;
}

/** Ring indexes to cut at: the junctions, or two points fixed by coordinate when there are fewer. */
function cutIndexes(ring, junctions) {
  const cuts = [];
  ring.forEach((point, i) => {
    if (junctions.has(keyOf(point))) cuts.push(i);
  });
  if (cuts.length >= 2) return cuts;

  let start = cuts[0];
  if (start === undefined) {
    start = 0;
    ring.forEach((point, i) => {
      if (keyOf(point) < keyOf(ring[start])) start = i;
    });
  }
  let far = start;
  let distance = -1;
  ring.forEach((point, i) => {
    if (i === start) return;
    const d = segmentDistanceKm(point, ring[start], ring[start]);
    if (d > distance || (d === distance && keyOf(point) < keyOf(ring[far]))) {
      distance = d;
      far = i;
    }
  });
  return [start, far].sort((a, b) => a - b);
}

function simplifyRing(ring, junctions, toleranceKm) {
  if (ring.length < 3) return ring;
  const cuts = cutIndexes(ring, junctions);
  const out = [];
  cuts.forEach((from, c) => {
    const to = cuts[(c + 1) % cuts.length];
    const line = [ring[from]];
    for (let k = (from + 1) % ring.length; ; k = (k + 1) % ring.length) {
      line.push(ring[k]);
      if (k === to) break;
    }
    const backwards = runsBackwards(line);
    if (backwards) line.reverse();
    const kept = simplifyLine(line, toleranceKm);
    if (backwards) kept.reverse();
    out.push(...kept.slice(0, -1));
  });
  return out;
}

/** Round to the output grid. Repeated points that rounding makes are dropped; the ring stays open. */
function roundRing(ring) {
  const out = [];
  for (const [lat, lon] of ring) {
    const point = [Math.round(lat * COORD_SCALE), Math.round(lon * COORD_SCALE)];
    if (out.length === 0 || keyOf(out[out.length - 1]) !== keyOf(point)) out.push(point);
  }
  while (out.length > 1 && keyOf(out[0]) === keyOf(out[out.length - 1])) out.pop();
  return out;
}

/** Fewer than three different points enclose nothing. */
const enclosesArea = (ring) => new Set(ring.map(keyOf)).size >= 3;

/**
 * The output ring, or undefined when it is too small for the grid. A ring that the simplifier
 * flattens keeps its own rounded points instead, so small islands stay in the file.
 */
function outputRing(ring, junctions, toleranceKm) {
  const simplified = roundRing(simplifyRing(ring, junctions, toleranceKm));
  if (enclosesArea(simplified)) return simplified;
  const rounded = roundRing(ring);
  return enclosesArea(rounded) ? rounded : undefined;
}

/** A flat list: the first latitude and longitude, then each point's difference from the last one. */
function encodeRing(ring) {
  const out = [];
  let lat = 0;
  let lon = 0;
  for (const [nextLat, nextLon] of ring) {
    out.push(nextLat - lat, nextLon - lon);
    lat = nextLat;
    lon = nextLon;
  }
  return out;
}

function simplifyDistrict(polygons, junctions, toleranceKm) {
  const out = [];
  for (const [outer, ...holes] of polygons) {
    const outerRing = outputRing(outer, junctions, toleranceKm);
    // An islet under about 100 m is dropped here. The shoreline rule in the area pick covers it.
    if (outerRing === undefined) continue;
    const holeRings = holes.map((hole) => outputRing(hole, junctions, toleranceKm)).filter(Boolean);
    out.push([outerRing, ...holeRings].map(encodeRing));
  }
  return out;
}

/** MET districts by id and by name. An id or a name that is used twice cannot be joined. */
function indexMetDistricts(metDistricts) {
  const nameById = new Map();
  const idByName = new Map();
  for (const { id, name } of metDistricts) {
    if (nameById.has(id)) throw new Error(`MET id ${id} ("${name}") is listed twice`);
    if (idByName.has(name)) throw new Error(`MET district name "${name}" has two ids`);
    nameById.set(id, name);
    idByName.set(name, id);
  }
  return { nameById, idByName };
}

/** A table entry that names a district its source no longer has is out of date. */
function assertTablesCurrent(tables, dosmNames, nameById, idByName) {
  for (const [name, id] of Object.entries(tables.spelling)) {
    if (!dosmNames.has(name)) throw new Error(`Spelling table: DOSM no longer has "${name}"`);
    if (!nameById.has(id)) throw new Error(`Spelling table: MET no longer has ${id} (for "${name}")`);
    if (idByName.has(name)) throw new Error(`Spelling table: MET now has "${name}" by that exact name`);
  }
  for (const name of tables.noMetDistrict) {
    if (!dosmNames.has(name)) throw new Error(`No-MET table: DOSM no longer has "${name}"`);
    if (idByName.has(name)) throw new Error(`No-MET table: MET now has "${name}"`);
  }
  for (const { id, name } of [...Object.values(tables.separate).flat(), ...tables.retired]) {
    if (nameById.get(id) !== name) throw new Error(`MET-only table: MET no longer has ${id} "${name}"`);
  }
}

/**
 * Join, check and simplify. Returns the three values of src/data/malaysiaDistricts.ts, or throws.
 *
 * `options` exists for tests, which use small hand-made squares: other tables, other minimums and
 * another tolerance. The generator passes none.
 */
export function buildMalaysiaDistricts(featureCollection, metDistricts, options = {}) {
  const tables = options.tables ?? MALAYSIA_TABLES;
  const minimums = options.minimums ?? DEFAULT_MINIMUMS;
  const toleranceKm = options.toleranceKm ?? TOLERANCE_KM;

  if (featureCollection?.type !== 'FeatureCollection' || !Array.isArray(featureCollection.features)) {
    throw new Error('The boundary file is not a GeoJSON FeatureCollection');
  }
  const source = featureCollection.features.map((feature, i) => {
    const name = feature?.properties?.district;
    if (typeof name !== 'string' || name === '') throw new Error(`Boundary feature ${i} has no district name`);
    return { name, polygons: readPolygons(feature, name) };
  });

  const points = source.reduce((sum, d) => sum + d.polygons.flat().reduce((n, r) => n + r.length, 0), 0);
  for (const [label, found, minimum] of [
    ['districts', source.length, minimums.districts],
    ['boundary points', points, minimums.points],
    ['MET ids', metDistricts.length, minimums.metIds],
  ]) {
    if (found < minimum) throw new Error(`Only ${found} ${label}, expected at least ${minimum}`);
  }

  const { nameById, idByName } = indexMetDistricts(metDistricts);
  assertTablesCurrent(tables, new Set(source.map((d) => d.name)), nameById, idByName);

  const spelling = new Map(Object.entries(tables.spelling));
  const noMetDistrict = new Set(tables.noMetDistrict);
  const dosmNameById = new Map();
  const junctions = findJunctions(source);

  const districts = source.map(({ name, polygons }) => {
    const id = spelling.get(name) ?? idByName.get(name);
    if (id === undefined && !noMetDistrict.has(name)) {
      throw new Error(`DOSM district "${name}" has no MET district and is in no table`);
    }
    if (id !== undefined) {
      // Two features, not two polygons: one district is often many islands.
      if (dosmNameById.has(id)) {
        throw new Error(`DOSM districts "${dosmNameById.get(id)}" and "${name}" both map to ${id}`);
      }
      dosmNameById.set(id, name);
    }
    const simplified = simplifyDistrict(polygons, junctions, toleranceKm);
    if (simplified.length === 0) throw new Error(`District "${name}" has no polygon left`);
    return id === undefined
      ? { name, polygons: simplified }
      : { id, name: nameById.get(id), polygons: simplified };
  });

  const metOnly = new Set([...Object.values(tables.separate).flat(), ...tables.retired].map((d) => d.id));
  for (const id of metOnly) {
    if (dosmNameById.has(id)) throw new Error(`MET-only table: ${id} ("${nameById.get(id)}") now has a DOSM polygon`);
  }
  for (const parent of Object.keys(tables.separate)) {
    if (!dosmNameById.has(parent)) throw new Error(`Separate-district table: parent ${parent} has no DOSM polygon`);
  }
  for (const [id, name] of nameById) {
    if (!dosmNameById.has(id) && !metOnly.has(id)) {
      throw new Error(`MET district ${id} "${name}" has no DOSM polygon and is in no table`);
    }
  }

  // By id, with the districts that have none last.
  const sortKey = (d) => (d.id === undefined ? `~${d.name}` : d.id);
  districts.sort((a, b) => (sortKey(a) < sortKey(b) ? -1 : 1));

  return {
    districts,
    separateDistricts: tables.separate,
    retiredIds: tables.retired.map((d) => d.id),
  };
}
