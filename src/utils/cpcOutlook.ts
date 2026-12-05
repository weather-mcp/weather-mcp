/**
 * NOAA Climate Prediction Center 6-10 and 8-14 day outlooks: constants, domain
 * boxes, request parameters and the layer parse (pure — no I/O, no clock).
 *
 * The three-layer split: the service fetches and imports its constants from
 * here, this module computes, the section module renders.
 *
 * What the service says (verified live 2026-12-05, point queries):
 *   - one query per window and variable; layer 0 is temperature, 1 is
 *     precipitation; the answer is `features` of `{ attributes }` with
 *     `fcst_date`, `start_date`, `end_date` (epoch ms, 00:00 UTC), `prob`
 *     (a JSON number, 33-100) and `cat` (`Above`, `Below`, `Normal`);
 *   - a point with no shaded polygon answers `features: []`. Inside the domain
 *     that is "equal chances"; outside it, nothing at all. The two look the
 *     same on the wire, so `isInCpcDomain` and the country carry the claim;
 *   - an ArcGIS query error is HTTP 200 with `{"error":{…}}` and no `features`.
 */

/** The two outlook windows, by the id the render prints and the ArcGIS service name. */
export const CPC_OUTLOOK_WINDOWS = [
  { id: '6-10', service: 'cpc_6_10_day_outlk' },
  { id: '8-14', service: 'cpc_8_14_day_outlk' },
] as const;

/** The two variables, by id and ArcGIS layer. */
export const CPC_OUTLOOK_VARIABLES = [
  { id: 'temperature', layer: 0 },
  { id: 'precipitation', layer: 1 },
] as const;

export type CpcOutlookWindowId = (typeof CPC_OUTLOOK_WINDOWS)[number]['id'];
export type CpcOutlookVariableId = (typeof CPC_OUTLOOK_VARIABLES)[number]['id'];

export const CPC_OUTLOOK_OUT_FIELDS = 'fcst_date,start_date,end_date,prob,cat';

/** The measured answer is 692 B; 64 KiB is about 95x. */
export const CPC_OUTLOOK_MAX_RESPONSE_BYTES = 64 * 1024;

/** More features than this on one point refuses: the maximum is chosen across them (G8). */
export const CPC_OUTLOOK_MAX_FEATURES = 16;

/** Measured 0.12-0.32 s per request; the cap is generous and bounds the wait. */
export const CPC_OUTLOOK_REQUEST_TIMEOUT_MS = 5_000;

/** The 6-10 day window starts on day 6: a shorter requested range renders nothing. */
export const CPC_OUTLOOK_MIN_DAYS = 6;

interface Box {
  readonly minLat: number;
  readonly maxLat: number;
  readonly minLon: number;
  readonly maxLon: number;
}

/**
 * The outlook domain: the contiguous US, Alaska and Hawaii. These boxes back a
 * rendered claim ("equal chances") together with the country, so they are the
 * jurisdiction's own extent, not a superset (G53). `isInUS` is not reused: it
 * includes Puerto Rico, which CPC does not cover (measured: `features: []`).
 *
 * Measured 2026-12-05: Adak (51.88, -176.66) answers a category; Attu
 * (52.93, 173.18) answers `[]` on all four layers, as does every probed point
 * on the date line. CPC's domain still names the Aleutians, so the east box
 * keeps them in (an unshaded Aleutian point is equal chances).
 *
 * A point on the date line has two spellings (G205): 180 falls in the east
 * Aleutians box and -180 in the Alaska box.
 */
export const CPC_DOMAIN_BOXES: readonly Box[] = [
  // Contiguous US (Key West 24.55 N, Northwest Angle 49.38 N, Cape Alava -124.73, West Quoddy -66.95).
  { minLat: 24.4, maxLat: 49.5, minLon: -125.0, maxLon: -66.9 },
  // Alaska, west to the antimeridian (Adak -176.66; Utqiagvik 71.29 N).
  { minLat: 51.0, maxLat: 71.5, minLon: -180.0, maxLon: -129.9 },
  // The Aleutians east of the antimeridian (Attu 52.93 N, 173.18 E).
  { minLat: 51.0, maxLat: 53.1, minLon: 172.0, maxLon: 180.0 },
  // Hawaii (Lihue 21.98 N, Hilo 19.7 N, Ka Lae 18.91 N).
  { minLat: 18.9, maxLat: 22.3, minLon: -160.6, maxLon: -154.8 },
];

export function isInCpcDomain(latitude: number, longitude: number): boolean {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return false;
  return CPC_DOMAIN_BOXES.some(
    (b) =>
      latitude >= b.minLat &&
      latitude <= b.maxLat &&
      longitude >= b.minLon &&
      longitude <= b.maxLon
  );
}

/** A coordinate at 2 dp, as the request carries it and the cache keys it. No "-0.00". */
export function roundCpcCoordinate(value: number): string {
  const s = value.toFixed(2);
  return s === '-0.00' ? '0.00' : s;
}

/** The query parameters (axios `params`, never string concatenation). Throws on a non-finite coordinate. */
export function cpcOutlookQueryParams(latitude: number, longitude: number): Record<string, string> {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    throw new Error('Invalid CPC outlook coordinate');
  }
  return {
    geometry: `${roundCpcCoordinate(longitude)},${roundCpcCoordinate(latitude)}`,
    geometryType: 'esriGeometryPoint',
    inSR: '4326',
    spatialRel: 'esriSpatialRelIntersects',
    outFields: CPC_OUTLOOK_OUT_FIELDS,
    returnGeometry: 'false',
    f: 'json',
  };
}

export type CpcCategory = 'Above' | 'Below' | 'Normal';

export type CpcOutlookLayer =
  | { readonly kind: 'empty' }
  | {
      readonly kind: 'category';
      readonly cat: CpcCategory;
      /** CPC's published probability, as sent (33-100 once rounded). */
      readonly prob: number;
      readonly startMs: number;
      readonly endMs: number;
      /** `fcst_date`: the issue day, 00:00 UTC. */
      readonly issuedMs: number;
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function readUsable(feature: unknown): Extract<CpcOutlookLayer, { kind: 'category' }> | undefined {
  if (!isRecord(feature) || !isRecord(feature.attributes)) return undefined;
  const a = feature.attributes;
  const cat = a.cat;
  if (cat !== 'Above' && cat !== 'Below' && cat !== 'Normal') return undefined;
  const prob = finiteNumber(a.prob);
  if (prob === undefined) return undefined;
  const shown = Math.round(prob);
  if (shown < 33 || shown > 100) return undefined;
  const startMs = finiteNumber(a.start_date);
  const endMs = finiteNumber(a.end_date);
  const issuedMs = finiteNumber(a.fcst_date);
  if (startMs === undefined || endMs === undefined || issuedMs === undefined) return undefined;
  if (startMs > endMs) return undefined;
  return { kind: 'category', cat, prob, startMs, endMs, issuedMs };
}

/**
 * One layer's answer. `features: []` is an honest empty; a missing envelope, an
 * ArcGIS `error` body, more than `CPC_OUTLOOK_MAX_FEATURES` features, or a
 * non-empty list with no usable feature throws a fixed message (G4, G8). The
 * highest `prob` wins across usable features; a tie keeps the first.
 */
export function parseCpcOutlookLayer(body: unknown): CpcOutlookLayer {
  if (!isRecord(body) || Object.hasOwn(body, 'error') || !Array.isArray(body.features)) {
    throw new Error('Malformed CPC outlook response');
  }
  const features: unknown[] = body.features;
  if (features.length > CPC_OUTLOOK_MAX_FEATURES) {
    throw new Error('Malformed CPC outlook response');
  }
  if (features.length === 0) return { kind: 'empty' };
  let best: Extract<CpcOutlookLayer, { kind: 'category' }> | undefined;
  for (const feature of features) {
    const usable = readUsable(feature);
    if (usable && (best === undefined || usable.prob > best.prob)) best = usable;
  }
  if (best === undefined) throw new Error('Unusable CPC outlook response');
  return best;
}
