/**
 * NASA FIRMS hotspot parsing, region selection, and clustering — pure
 * functions, no I/O. Mirrors the `metarStation.ts`/`composite.ts` precedent:
 * fetching (the Area API bbox call, the regional flat-file GET) is the
 * service's job; every judgement call about what the rows mean lives here,
 * unit-tested without HTTP.
 *
 * See `docs/plans/global-wildfire-plan.md` D4 (parsing) and D5 (output framing —
 * clustering is the load-bearing decision that keeps hundreds of raw
 * detections from a large fire unreadable).
 *
 * ## Why parse by header name
 *
 * FIRMS' two ingestion paths emit different CSV shapes (live-verified
 * 2026-08-14, see the plan's "Live re-verification notes"):
 *
 * - Area API (keyed): 14 columns, includes `instrument`, abbreviates
 *   `confidence` to `l`/`n`/`h`, unpadded `acq_time` (`215`).
 * - Flat files (keyless): 13 columns, no `instrument`, spells confidence
 *   out (`low`/`nominal`/`high`), zero-pads `acq_time` (`0048`).
 *
 * Column *positions* differ between the two paths, so indexing by position
 * would silently misalign fields on whichever shape wasn't tested last.
 * FIRMS CSV is unquoted (no embedded commas), so a per-line `split(',')` is
 * safe — the header row is what's authoritative, not position.
 */

import { calculateDistance, bearingDegrees } from './distance.js';
import { windDirectionFromDegrees } from './units.js';
import { KM_PER_ARC_DEGREE, sphericalCapBoxes } from './tafForecast.js';
import type { BoundingBox } from './geohash.js';
import type {
  FIRMSDetection,
  FIRMSConfidence,
  FIRMSDayNight,
  FIRMSCluster,
  FIRMSRegionFile,
  FIRMSRegionDefinition,
  FIRMSBoundingBox
} from '../types/firms.js';

// ---------------------------------------------------------------------------
// CSV parsing
// ---------------------------------------------------------------------------

/** Normalize a raw `confidence` field to the project's enum. */
function normalizeConfidence(raw: string | undefined): FIRMSConfidence {
  const value = (raw ?? '').trim().toLowerCase();
  switch (value) {
    case 'l':
    case 'low':
      return 'low';
    case 'n':
    case 'nominal':
      return 'nominal';
    case 'h':
    case 'high':
      return 'high';
    default:
      return 'unknown';
  }
}

/** Normalize a raw `daynight` field. Live data only ever emits `D`/`N`; anything else is defensive. */
function normalizeDayNight(raw: string | undefined): FIRMSDayNight {
  const value = (raw ?? '').trim().toUpperCase();
  if (value === 'D') return 'D';
  if (value === 'N') return 'N';
  return 'unknown';
}

/**
 * Parse `frp` defensively: a non-numeric, negative or missing value keeps the row
 * (a hotspot detection is still meaningful without a usable FRP — dropping
 * it would discard real satellite data over one malformed field) but
 * reports `frp: 0` rather than `NaN`, so downstream max/sort logic never
 * has to special-case a non-finite number. `frpMissing` marks it, so that
 * the 0 is never printed as a reading.
 */
function parseFrpDefensive(raw: string | undefined): Pick<FIRMSDetection, 'frp' | 'frpMissing'> {
  const value = parseRequiredNumber(raw);
  return value === undefined || value < 0 ? { frp: 0, frpMissing: true } : { frp: value };
}

/** Parse a required numeric field strictly; `undefined` signals "drop this row". */
function parseRequiredNumber(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return undefined;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : undefined;
}

/**
 * Assemble `acq_date` (`YYYY-MM-DD`) + `acq_time` (unpadded like `215` or
 * zero-padded like `0048`, both UTC) into an ISO 8601 timestamp. Padding to
 * 4 digits before slicing is what makes both shapes parse identically:
 * `"215"` -> `"0215"` -> hour `02`, minute `15`.
 *
 * Returns `undefined` for anything that doesn't match the expected shapes,
 * signaling the row should be dropped — a hotspot with no usable timestamp
 * can't be aged, sorted, or clustered by recency.
 */
function assembleAcquiredAt(acqDate: string | undefined, acqTime: string | undefined): string | undefined {
  if (acqDate === undefined || acqTime === undefined) return undefined;

  const date = acqDate.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return undefined;

  const paddedTime = acqTime.trim().padStart(4, '0');
  if (!/^\d{4}$/.test(paddedTime)) return undefined;

  const hours = paddedTime.slice(0, 2);
  const minutes = paddedTime.slice(2, 4);
  if (Number(hours) > 23 || Number(minutes) > 59) return undefined;

  const iso = `${date}T${hours}:${minutes}:00.000Z`;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return undefined;

  return iso;
}

/** Split CSV text into non-empty lines, tolerating CRLF and trailing blank lines. */
function splitCsvLines(csv: string): string[] {
  return csv
    .split(/\r\n|\n/)
    .map(line => line.trim())
    .filter(line => line.length > 0);
}

/** Columns every FIRMS CSV answer must carry; `instrument` is absent from the flat file, so it is not listed. */
export const FIRMS_REQUIRED_COLUMNS = ['latitude', 'longitude', 'acq_date', 'acq_time'] as const;

/** Read a CSV header line the way the parser and the envelope predicate both do (trimmed, lower-cased). */
function readCsvHeader(line: string): string[] {
  return line.split(',').map(h => h.trim().toLowerCase());
}

/**
 * Parse a FIRMS CSV payload (either the Area API or a flat-file shape) into
 * normalized detections, resolving every field by header name.
 *
 * Rows with a missing/non-numeric latitude or longitude, or an unparseable
 * acquisition timestamp, are dropped — those fields are load-bearing for
 * every downstream use (radius filtering, clustering, display) and a
 * detection without them isn't usable. `frp` is the one field parsed
 * defensively (see `parseFrpDefensive`): a bad FRP still leaves a real
 * detection worth showing.
 */
export function parseFIRMSCsv(csv: string): FIRMSDetection[] {
  const lines = splitCsvLines(csv);
  if (lines.length === 0) return [];

  const headers = readCsvHeader(lines[0]);
  const indexOf = (name: string): number => headers.indexOf(name);

  const idx = {
    latitude: indexOf('latitude'),
    longitude: indexOf('longitude'),
    frp: indexOf('frp'),
    acqDate: indexOf('acq_date'),
    acqTime: indexOf('acq_time'),
    satellite: indexOf('satellite'),
    instrument: indexOf('instrument'),
    confidence: indexOf('confidence'),
    daynight: indexOf('daynight')
  };

  const field = (cols: string[], index: number): string | undefined =>
    index >= 0 && index < cols.length ? cols[index] : undefined;

  const detections: FIRMSDetection[] = [];

  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(',');

    const latitude = parseRequiredNumber(field(cols, idx.latitude));
    const longitude = parseRequiredNumber(field(cols, idx.longitude));
    if (latitude === undefined || longitude === undefined) continue;

    const acquiredAt = assembleAcquiredAt(field(cols, idx.acqDate), field(cols, idx.acqTime));
    if (acquiredAt === undefined) continue;

    const instrument = field(cols, idx.instrument);

    detections.push({
      latitude,
      longitude,
      ...parseFrpDefensive(field(cols, idx.frp)),
      confidence: normalizeConfidence(field(cols, idx.confidence)),
      acquiredAt,
      daynight: normalizeDayNight(field(cols, idx.daynight)),
      satellite: (field(cols, idx.satellite) ?? '').trim(),
      ...(instrument !== undefined && instrument.trim().length > 0
        ? { instrument: instrument.trim() }
        : {})
    });
  }

  return detections;
}

/** What a FIRMS 200 body is: see `classifyFIRMSCsvEnvelope`. */
export type FIRMSCsvEnvelope = 'usable' | 'no-header' | 'no-usable-rows';

/**
 * Is a FIRMS 200 body a FIRMS answer? (G4) `parsedRowCount` is
 * `parseFIRMSCsv(csv).length` for the same text.
 *
 * Three outcomes:
 * - `usable`: a header with every required column and either no data lines
 *   (the honest empty) or at least one parsed row.
 * - `no-header`: an empty body, or a first line that lacks a required column
 *   (HTML, JSON, a truncated header).
 * - `no-usable-rows`: a valid header and data lines, but the parser dropped
 *   every one.
 *
 * `instrument` is not required: the keyless flat file omits it. A partial
 * drop is `usable`: one bad row must not knock out a whole satellite. A row
 * that parses but is old is also `usable`; the window filter is the
 * handler's job.
 */
export function classifyFIRMSCsvEnvelope(csv: string, parsedRowCount: number): FIRMSCsvEnvelope {
  const lines = splitCsvLines(csv);
  if (lines.length === 0) return 'no-header';

  const headers = readCsvHeader(lines[0]);
  if (FIRMS_REQUIRED_COLUMNS.some(column => !headers.includes(column))) return 'no-header';

  if (lines.length - 1 >= 1 && parsedRowCount === 0) return 'no-usable-rows';
  return 'usable';
}

// ---------------------------------------------------------------------------
// Region selection
// ---------------------------------------------------------------------------

/**
 * Bounding boxes for the 12 FIRMS regional flat files. A region's file is
 * read in place of the larger `Global` file only when one of its boxes holds
 * the whole search circle (`pickRegionFile`).
 *
 * **An answer is correct only while each box lies inside its file.** A box
 * that reaches past its file hides fires with no sign. NASA does not publish
 * the edges of the files, so the boxes stay inside the area the files were
 * seen to cover, and `tests/live/firms-region-coverage.test.ts` checks that
 * every `Global` row inside a box is also in that region's file. Never widen
 * a box without that check.
 *
 * Boxes are checked in array order and the first match wins; the boxes of
 * two regions do not overlap. The US–Canada border band (roughly 47–50°N in
 * the west, 41–50°N around the Great Lakes and east) belongs to no box, so it
 * takes Global.
 */
export const REGION_DEFINITIONS: FIRMSRegionDefinition[] = [
  {
    file: 'Alaska',
    // The file's eastern edge was measured at about 139°W (2026-12-22).
    boxes: [{ west: -165, south: 55, east: -140, north: 70 }]
  },
  {
    // South bound sits at 50°N so the whole US–Canada border band —
    // including southern Ontario/Quebec (Toronto, Montreal), where the
    // border dips to ~42°N — falls to Global rather than risking the wrong
    // regional cut. Border cities pay a bandwidth cost, never a data cost.
    file: 'Canada',
    boxes: [{ west: -128, south: 50, east: -55, north: 72 }]
  },
  {
    file: 'USA_contiguous_and_Hawaii',
    boxes: [
      // CONUS west of the Great Lakes: the border is a clean 49°N line, so
      // the box can rise to 47°N with margin.
      { west: -124, south: 27, east: -95, north: 47 },
      // CONUS east of -95°: the border dips to ~41.7°N at Lake Erie, and
      // southern Ontario interleaves with US states — cap at 41°N and let
      // the Great Lakes / Northeast band fall to Global.
      { west: -95, south: 27, east: -70, north: 41 },
      // Hawaii
      { west: -159, south: 19, east: -155, north: 22 }
    ]
  },
  {
    file: 'Central_America',
    boxes: [{ west: -103, south: 8, east: -78, north: 22 }]
  },
  {
    file: 'South_America',
    boxes: [{ west: -78, south: -50, east: -38, north: 5 }]
  },
  {
    file: 'Europe',
    // The easternmost row seen in the file was at 34.98°E, so 34°E leaves a
    // margin. The Middle East and western Russia fall to Global.
    boxes: [{ west: -12, south: 36, east: 34, north: 70 }]
  },
  {
    file: 'Northern_and_Central_Africa',
    boxes: [{ west: -15, south: 0, east: 45, north: 35 }]
  },
  {
    file: 'Southern_Africa',
    boxes: [{ west: 12, south: -33, east: 40, north: -8 }]
  },
  {
    file: 'Russia_Asia',
    // Inset well short of the antimeridian (Chukotka) to keep this a
    // simple non-wrapping rectangle; that sliver falls to Global.
    boxes: [{ west: 50, south: 40, east: 179, north: 75 }]
  },
  {
    file: 'South_Asia',
    boxes: [{ west: 65, south: 7, east: 90, north: 33 }]
  },
  {
    file: 'SouthEast_Asia',
    boxes: [{ west: 95, south: -8, east: 138, north: 22 }]
  },
  {
    file: 'Australia_NewZealand',
    boxes: [{ west: 113, south: -45, east: 177, north: -12 }]
  }
];

/** True when `region` holds all of `area`, edges inclusive. */
function holdsBox(region: FIRMSBoundingBox, area: BoundingBox): boolean {
  return (
    area.minLat >= region.south && area.maxLat <= region.north &&
    area.minLon >= region.west && area.maxLon <= region.east
  );
}

/**
 * Choose the flat file that covers the whole search circle: a regional file
 * when one of its boxes holds all of the circle, else `Global`. A circle that
 * crosses ±180° or reaches a pole, or that only fits in two boxes of a region
 * together, takes `Global`. The centre alone never decides (G308): a fire
 * inside the circle but outside the file would be missed. `sphericalCapBoxes`
 * gives the circle's true width (G283).
 */
export function pickRegionFile(lat: number, lon: number, radiusKm: number): FIRMSRegionFile {
  const areas = sphericalCapBoxes(lat, lon, radiusKm / KM_PER_ARC_DEGREE);
  if (areas.length !== 1) {
    return 'Global';
  }
  const [area] = areas;
  for (const region of REGION_DEFINITIONS) {
    if (region.boxes.some(box => holdsBox(box, area))) {
      return region.file;
    }
  }
  return 'Global';
}

// ---------------------------------------------------------------------------
// Radius filtering
// ---------------------------------------------------------------------------

/** Row cap applied to in-radius results — defense-in-depth against the ~10 MB Global-file worst case. */
export const MAX_RADIUS_DETECTIONS = 5000;

export interface RadiusFilterResult {
  detections: FIRMSDetection[];
  /** True when more than `MAX_RADIUS_DETECTIONS` fell within the radius and the result was capped. */
  truncated: boolean;
}

/**
 * Filter detections to those within `radiusKm` of `(lat, lon)` (haversine,
 * via `calculateDistance`), then cap the result at `MAX_RADIUS_DETECTIONS`.
 *
 * When capping, the nearest detections are kept — sorted by distance
 * ascending before the slice — since proximity is what the caller actually
 * cares about, and this module's job is a deterministic, useful truncation.
 * The truncation *caveat* and any `securityEvent` warn log are the caller's
 * job (this module has no I/O and does no logging).
 */
export function filterByRadius(
  detections: FIRMSDetection[],
  lat: number,
  lon: number,
  radiusKm: number
): RadiusFilterResult {
  const withinRadius = detections
    .map(detection => ({
      detection,
      distanceKm: calculateDistance(lat, lon, detection.latitude, detection.longitude)
    }))
    .filter(({ distanceKm }) => distanceKm <= radiusKm)
    .sort((a, b) => a.distanceKm - b.distanceKm)
    .map(({ detection }) => detection);

  const truncated = withinRadius.length > MAX_RADIUS_DETECTIONS;

  return {
    detections: truncated ? withinRadius.slice(0, MAX_RADIUS_DETECTIONS) : withinRadius,
    truncated
  };
}

/** The detections inside the radius that the time window left out: how many, and when the newest was acquired. */
export interface OlderDetections {
  count: number;
  newestAcquiredAt: string;
}

/**
 * The detections within `radiusKm` of `(lat, lon)` that were acquired before `cutoffMs`, or `undefined` for none.
 * A satellite passes at about the same time each day and its data arrive about 3 hours later, so for a while
 * yesterday's pass is over 24 hours old and today's is not in the file yet. They are named, never counted or banded.
 */
export function olderDetections(
  detections: readonly FIRMSDetection[],
  cutoffMs: number,
  lat: number,
  lon: number,
  radiusKm: number
): OlderDetections | undefined {
  let older: OlderDetections | undefined;
  for (const { acquiredAt, latitude, longitude } of detections) {
    if (new Date(acquiredAt).getTime() >= cutoffMs || calculateDistance(lat, lon, latitude, longitude) > radiusKm) continue;
    // ISO 8601 UTC strings of one shape compare as times.
    const newestAcquiredAt = older && older.newestAcquiredAt > acquiredAt ? older.newestAcquiredAt : acquiredAt;
    older = { count: (older?.count ?? 0) + 1, newestAcquiredAt };
  }
  return older;
}

// ---------------------------------------------------------------------------
// Clustering
// ---------------------------------------------------------------------------

/** Default clustering radius, km — see D5. */
export const DEFAULT_CLUSTER_RADIUS_KM = 2;

interface MutableCluster {
  count: number;
  centroidLat: number;
  centroidLon: number;
  /** The member nearest to the requested point: the first one processed on a tie. */
  nearestKm: number;
  nearestLat: number;
  nearestLon: number;
  maxFrp: number;
  /** No member so far has a usable FRP. */
  frpMissing: boolean;
  newestAcquiredAt: string;
  dayCount: number;
  nightCount: number;
  confidenceCounts: Record<FIRMSConfidence, number>;
  /** Every non-empty satellite code seen in the cluster (founder and merged members). */
  satellites: Set<string>;
}

/**
 * The running mean of longitude after one more member. When the member and the
 * mean lie on two sides of ±180°, the member is first moved by 360° to the
 * mean's side, and the result is brought back to −180…180 (G205).
 */
function nextMeanLongitude(mean: number, count: number, longitude: number): number {
  let member = longitude;
  if (member - mean > 180) member -= 360;
  else if (member - mean < -180) member += 360;
  const next = (mean * count + member) / (count + 1);
  if (next > 180) return next - 360;
  if (next < -180) return next + 360;
  return next;
}

function emptyConfidenceCounts(): Record<FIRMSConfidence, number> {
  return { low: 0, nominal: 0, high: 0, unknown: 0 };
}

/**
 * Cluster nearby detections into groups a reader can actually parse — a
 * single large fire produces dozens-to-hundreds of raw rows, which are
 * unreadable one-by-one (D5).
 *
 * **Algorithm (deterministic by construction):**
 * 1. Sort a *copy* of `detections` by FRP descending (ties keep original
 *    array order — `Array.prototype.sort` is stable in the runtimes this
 *    project targets).
 * 2. Walk the sorted list. For each detection, find the nearest *existing*
 *    cluster centroid within `radiusKm`; if one qualifies, assign to it and
 *    recompute the centroid as the running mean (`nextMeanLongitude` handles
 *    ±180°). Otherwise start a new cluster with this detection as its founder. Ties in distance-to-
 *    centroid resolve to whichever cluster was created first.
 * 3. Because detections are processed FRP-descending, a cluster's founder
 *    always holds the cluster's `maxFrp`; every member adds its code to `satellites`.
 * 4. Each cluster keeps its member nearest to `(lat, lon)`, and `distanceKm`
 *    and `bearing` come from that member. The centroid would put a fire
 *    farther away than its nearest detection. A tie keeps the member
 *    processed first.
 * 5. Return clusters **sorted nearest-first** by `distanceKm`, so the first
 *    one holds the nearest detection of all and drives the safety assessment.
 *
 * `(lat, lon)` is the point the caller queried around; it is only used to
 * compute `distanceKm`/`bearing` on the output, not for clustering itself.
 */
export function clusterDetections(
  detections: FIRMSDetection[],
  lat: number,
  lon: number,
  radiusKm: number = DEFAULT_CLUSTER_RADIUS_KM
): FIRMSCluster[] {
  if (detections.length === 0) return [];

  const sorted = [...detections].sort((a, b) => b.frp - a.frp);
  const clusters: MutableCluster[] = [];

  for (const detection of sorted) {
    const fromPointKm = calculateDistance(lat, lon, detection.latitude, detection.longitude);
    let nearestIndex = -1;
    let nearestDistance = Infinity;

    for (let i = 0; i < clusters.length; i++) {
      const cluster = clusters[i];
      const distance = calculateDistance(
        detection.latitude,
        detection.longitude,
        cluster.centroidLat,
        cluster.centroidLon
      );
      if (distance <= radiusKm && distance < nearestDistance) {
        nearestDistance = distance;
        nearestIndex = i;
      }
    }

    if (nearestIndex === -1) {
      // New cluster; this detection is its founder (highest FRP seen so far
      // in FRP-descending order, so it's the cluster's max by construction).
      const confidenceCounts = emptyConfidenceCounts();
      confidenceCounts[detection.confidence] += 1;

      clusters.push({
        count: 1,
        centroidLat: detection.latitude,
        centroidLon: detection.longitude,
        nearestKm: fromPointKm,
        nearestLat: detection.latitude,
        nearestLon: detection.longitude,
        maxFrp: detection.frp,
        frpMissing: detection.frpMissing === true,
        newestAcquiredAt: detection.acquiredAt,
        dayCount: detection.daynight === 'D' ? 1 : 0,
        nightCount: detection.daynight === 'N' ? 1 : 0,
        confidenceCounts,
        satellites: new Set(detection.satellite ? [detection.satellite] : [])
      });
      continue;
    }

    const cluster = clusters[nearestIndex];
    const newCount = cluster.count + 1;
    cluster.centroidLat = (cluster.centroidLat * cluster.count + detection.latitude) / newCount;
    cluster.centroidLon = nextMeanLongitude(cluster.centroidLon, cluster.count, detection.longitude);
    cluster.count = newCount;
    if (fromPointKm < cluster.nearestKm) {
      cluster.nearestKm = fromPointKm;
      cluster.nearestLat = detection.latitude;
      cluster.nearestLon = detection.longitude;
    }
    // ISO 8601 UTC strings of this fixed shape compare lexicographically
    // the same as chronologically.
    if (detection.acquiredAt > cluster.newestAcquiredAt) {
      cluster.newestAcquiredAt = detection.acquiredAt;
    }
    if (!detection.frpMissing) cluster.frpMissing = false;
    if (detection.daynight === 'D') cluster.dayCount += 1;
    if (detection.daynight === 'N') cluster.nightCount += 1;
    cluster.confidenceCounts[detection.confidence] += 1;
    if (detection.satellite) cluster.satellites.add(detection.satellite);
    // maxFrp stays the founder's — FRP-descending processing guarantees no
    // later member exceeds the founder's FRP.
  }

  const results: FIRMSCluster[] = clusters.map(cluster => {
    const bearing = windDirectionFromDegrees(
      bearingDegrees(lat, lon, cluster.nearestLat, cluster.nearestLon)
    );

    return {
      count: cluster.count,
      centroid: { latitude: cluster.centroidLat, longitude: cluster.centroidLon },
      distanceKm: cluster.nearestKm,
      bearing,
      maxFrp: cluster.maxFrp,
      ...(cluster.frpMissing ? { frpMissing: true as const } : {}),
      newestAcquiredAt: cluster.newestAcquiredAt,
      dayCount: cluster.dayCount,
      nightCount: cluster.nightCount,
      confidenceCounts: cluster.confidenceCounts,
      satellites: [...cluster.satellites].sort()
    };
  });

  return results.sort((a, b) => a.distanceKm - b.distanceKm);
}
