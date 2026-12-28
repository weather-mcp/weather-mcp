/**
 * The builder behind scripts/generate-avalanche-regions.mjs (pure, I/O-free: no file, no clock).
 *
 * It codes the outlines of the EAWS micro-regions, joined to their English names. Nothing is simplified. It throws,
 * and names the region, on anything that the reader of the file does not expect: a point that a lost part of an
 * outline held would else read as "outside", and a region that is missing as "no level".
 *
 * Two faults of the source are harmless and are left out, each with a line to `report`: a part with an area of exactly 0
 * when the region has another part, and a hole under `MAX_HOLE_M2`. A point in such a hole counts as inside.
 *
 * COORDINATE ORDER. GeoJSON is `[lon, lat]`. Everything after `readRing` is `[lat, lon]`.
 */

/** Whole ten-thousandths of a degree (about 11 m), the precision of the source. */
export const COORD_SCALE = 10_000;

/** A larger hole can be a real place outside the region, so it throws. */
const MAX_HOLE_M2 = 1_000;
const METRES_PER_DEGREE = 111_195;

const samePosition = (a, b) => a[0] === b[0] && a[1] === b[1];

/** The closed GeoJSON ring as an open one, in whole numbers, with twice its area in them. */
function readRing(ring, id) {
  if (!Array.isArray(ring)) throw new Error(`Region ${id} has a ring that is not a list`);
  const points = ring.map((position) => {
    const [lon, lat] = Array.isArray(position) ? position : [];
    if (!(typeof lat === 'number' && typeof lon === 'number' && Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) {
      throw new Error(`Region ${id} has a position that cannot be used`);
    }
    return [Math.round(lat * COORD_SCALE), Math.round(lon * COORD_SCALE)];
  });
  if (points.length === 0 || !samePosition(points[0], points[points.length - 1])) {
    throw new Error(`Region ${id} has a ring that is not closed`);
  }
  // Only rounding could make a repeated position; the first one is the closing one.
  const open = points.filter((point, i) => i === 0 || !samePosition(point, points[i - 1]));
  if (open.length > 1) open.pop();
  let doubleArea = 0;
  open.forEach(([lat, lon], i) => {
    const [nextLat, nextLon] = open[(i + 1) % open.length];
    doubleArea += lon * nextLat - nextLon * lat;
  });
  return { open, doubleArea: Math.abs(doubleArea) };
}

function squareMetres({ open, doubleArea }) {
  const squareDegrees = doubleArea / 2 / COORD_SCALE ** 2;
  return squareDegrees * METRES_PER_DEGREE ** 2 * Math.cos(((open[0][0] / COORD_SCALE) * Math.PI) / 180);
}

/** A flat list: the first latitude and longitude, then each point's difference from the last one. */
export function encodeRing(ring) {
  const out = [];
  let [lat, lon] = [0, 0];
  for (const [nextLat, nextLon] of ring) {
    out.push(nextLat - lat, nextLon - lon);
    [lat, lon] = [nextLat, nextLon];
  }
  return out;
}

function readRings({ geometry }, id, report) {
  let polygons;
  if (geometry?.type === 'Polygon') polygons = [geometry.coordinates];
  else if (geometry?.type === 'MultiPolygon') polygons = geometry.coordinates;
  if (!Array.isArray(polygons) || polygons.length === 0) throw new Error(`Region ${id} has no usable outline`);
  const parts = polygons.map((rings) => {
    if (!Array.isArray(rings) || rings.length === 0) throw new Error(`Region ${id} has a polygon with ${rings?.length} rings`);
    const [outer, ...holes] = rings.map((ring) => readRing(ring, id));
    for (const hole of holes) {
      const size = squareMetres(hole);
      if (size >= MAX_HOLE_M2) {
        throw new Error(`Region ${id} has a polygon with ${rings.length} rings; a hole of ${Math.round(size)} m² is not read`);
      }
      report(`${id}: left out a hole of ${Math.round(size)} m²`);
    }
    return outer;
  });
  const real = parts.filter(({ doubleArea }) => doubleArea > 0);
  if (real.length === 0) throw new Error(`Region ${id} has a ring with no area`);
  if (real.length < parts.length) report(`${id}: left out ${parts.length - real.length} part(s) of ${parts.length} with an area of 0 m²`);
  return real.map(({ open }) => encodeRing(open));
}

/** `undefined` when absent or null; else a real `YYYY-MM-DD`. */
function readDate(value, id) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error(`Region ${id} has a date that cannot be read: ${value}`);
  return value;
}

/**
 * The regions of all services, by service in the order given and then by id.
 *
 * @param files  one `{ service, collection }` for each outline file
 * @param names  the content of `micro-regions_names/en.json`
 * @param today  `YYYY-MM-DD`: a region that ended before it is left out, and one that has not begun throws
 * @param report  gets one line for each harmless fault that is left out
 */
export function buildAvalancheRegions(files, names, today, report = () => undefined) {
  const seen = new Set();
  return files.flatMap(({ service, collection }) => {
    const features = collection?.type === 'FeatureCollection' ? collection.features : undefined;
    if (!Array.isArray(features) || features.length === 0) throw new Error(`The outline file of ${service} has no regions`);
    const regions = features.flatMap((feature) => {
      const id = feature?.properties?.id;
      if (typeof id !== 'string' || !id.startsWith(`${service}-`)) throw new Error(`The outline file of ${service} has a region with the id ${id}`);
      const [start, end] = [readDate(feature.properties.start_date, id), readDate(feature.properties.end_date, id)];
      if (end !== undefined && end < today) return [];
      if (start !== undefined && start > today) throw new Error(`Region ${id} begins on ${start}: decide by hand which outlines hold now`);
      if (seen.has(id)) throw new Error(`Region ${id} is there twice`);
      seen.add(id);
      const name = Object.hasOwn(names, id) && typeof names[id] === 'string' ? names[id].trim() : '';
      if (name === '') throw new Error(`Region ${id} has no name`);
      return [{ id, name, rings: readRings(feature, id, report) }];
    });
    if (regions.length === 0) throw new Error(`Every region of ${service} has ended`);
    return regions.sort((a, b) => (a.id < b.id ? -1 : 1));
  });
}

/** The text of src/data/avalancheRegions.ts. */
export function renderAvalancheRegions(regions, services, today) {
  return [
    '/**',
    ' * Outlines and English names of avalanche warning regions (EAWS micro-regions): generated, do not hand-edit.',
    ' *',
    ' * Generated by `scripts/generate-avalanche-regions.mjs`. **Run it each November**, because regions are split between',
    ' * seasons and then get new numbers:',
    ' *   npm run generate:avalanche-regions',
    ' *',
    ' * Sources:',
    ' *   - https://regions.avalanches.org/micro-regions/latest/<service>_micro-regions.geojson.json',
    ` *     for ${services.join(', ')}`,
    ' *   - https://regions.avalanches.org/micro-regions_names/en.json',
    ` * Generated: ${today}`,
    ' *',
    ' * Licence: CC0 1.0 (https://gitlab.com/eaws/eaws-regions).',
    ' *',
    " * RING CODING. Each entry of `rings` is the one ring of a part of the region; a hole under 1,000 m² in the source is left",
    ' * out, and a larger one stops the script. It is a flat list of',
    ' * whole numbers: latitude then longitude, in ten-thousandths of a degree. The first pair is absolute, and each later',
    ' * pair is the difference from the pair before it. The ring is open: its first point is not repeated at the end.',
    ' * Nothing is simplified. Decoded in `src/utils/regionalAvalanche.ts`.',
    ' */',
    '',
    'export interface AvalancheRegionData {',
    '  /** The number of its warning service, a hyphen and more, "AT-07-14-01". */',
    '  readonly id: string;',
    '  readonly name: string;',
    '  readonly rings: ReadonlyArray<readonly number[]>;',
    '}',
    '',
    'export const AVALANCHE_REGIONS: readonly AvalancheRegionData[] = [',
    ...regions.map(({ id, name, rings }) => `  { id: ${JSON.stringify(id)}, name: ${JSON.stringify(name)}, rings: ${JSON.stringify(rings)} },`),
    '];',
    ''
  ].join('\n');
}
