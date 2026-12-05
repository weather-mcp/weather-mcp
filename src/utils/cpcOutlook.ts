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

/** The four layers of one point, in request and render order: window, then variable. */
export const CPC_OUTLOOK_LAYERS: readonly { readonly window: CpcOutlookWindowId; readonly variable: CpcOutlookVariableId }[] =
  CPC_OUTLOOK_WINDOWS.flatMap((w) => CPC_OUTLOOK_VARIABLES.map((v) => ({ window: w.id, variable: v.id })));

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

/** The Aleutians east of the antimeridian, where an empty answer claims nothing (M5). */
const CPC_EAST_ALEUTIANS_BOX: Box = { minLat: 51.0, maxLat: 53.1, minLon: 172.0, maxLon: 180.0 };

/**
 * The outlook domain: the contiguous US, Alaska and Hawaii. These boxes back a
 * rendered claim ("equal chances") together with the country, so they are the
 * jurisdiction's own extent, not a superset (G53). `isInUS` is not reused: it
 * includes Puerto Rico, which CPC does not cover (measured: `features: []`).
 *
 * Measured 2026-12-05: Adak (51.88, -176.66) answers a category; Attu
 * (52.93, 173.18) answers `[]` on all four layers, as does every probed point
 * on the date line. CPC's domain still names the Aleutians, so the east box
 * keeps them in: a category there renders. An empty answer there claims
 * nothing (`isInCpcEastAleutians`), because `[]` at every probed point east of
 * 180 fits polygons clipped at the antimeridian better than equal chances (G53).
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
  CPC_EAST_ALEUTIANS_BOX,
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

function inBox(b: Box, latitude: number, longitude: number): boolean {
  return latitude >= b.minLat && latitude <= b.maxLat && longitude >= b.minLon && longitude <= b.maxLon;
}

/**
 * True in the Aleutians east of 180 (lon 172 to 180), and on the date line spelled -180 at those
 * latitudes (G205). There a category renders but an empty answer claims nothing: CPC answered `[]`
 * at every point probed east of 180, so its coverage there is unverified (G53).
 */
export function isInCpcEastAleutians(latitude: number, longitude: number): boolean {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return false;
  const lon = longitude === -180 ? 180 : longitude;
  return inBox(CPC_EAST_ALEUTIANS_BOX, latitude, lon);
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

/** An epoch value `new Date()` can represent (finite, within ±8.64e15 ms). */
function representableMs(value: unknown): number | undefined {
  const n = finiteNumber(value);
  if (n === undefined || Number.isNaN(new Date(n).getTime())) return undefined;
  return n;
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
  const startMs = representableMs(a.start_date);
  const endMs = representableMs(a.end_date);
  const issuedMs = representableMs(a.fcst_date);
  if (startMs === undefined || endMs === undefined || issuedMs === undefined) return undefined;
  if (startMs > endMs) return undefined;
  return { kind: 'category', cat, prob, startMs, endMs, issuedMs };
}

/**
 * One layer's answer. `features: []` is an honest empty; a missing envelope, an
 * ArcGIS `error` body, `exceededTransferLimit: true` (a partial answer, G8), more than `CPC_OUTLOOK_MAX_FEATURES` features, or a
 * non-empty list with no usable feature throws a fixed message (G4, G8). The
 * highest `prob` wins across usable features; a tie keeps the first.
 */
export function parseCpcOutlookLayer(body: unknown): CpcOutlookLayer {
  if (!isRecord(body) || Object.hasOwn(body, 'error') || !Array.isArray(body.features)) {
    throw new Error('Malformed CPC outlook response');
  }
  // A transfer-limited answer is partial, and may be empty: never "equal chances" (G8).
  if (body.exceededTransferLimit === true) {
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

// ---------------------------------------------------------------------------
// Render (pure; the caller passes the clock)
// ---------------------------------------------------------------------------

const DAY_MS = 86_400_000;

/** A category more than this many UTC days after its issue is a frozen layer (G72). */
export const CPC_OUTLOOK_MAX_ISSUE_AGE_DAYS = 2;

export const CPC_OUTLOOK_HEADING = '## NOAA 6-10 and 8-14 Day Outlooks (CPC)';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

const CATEGORY_WORDS: Readonly<Record<CpcCategory, string>> = {
  Above: 'above normal',
  Below: 'below normal',
  Normal: 'near normal',
};

/** `Dec 4`: a UTC calendar day from an epoch value (G162: never the process or point zone). */
export function formatUtcDay(ms: number): string {
  const d = new Date(ms);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

/** `Dec 10-14`, `Dec 29-Jan 2` (years are not printed). A one-day range prints one day. */
export function formatUtcDayRange(startMs: number, endMs: number): string {
  const s = new Date(startMs);
  const e = new Date(endMs);
  const first = formatUtcDay(startMs);
  if (s.getUTCFullYear() === e.getUTCFullYear() && s.getUTCMonth() === e.getUTCMonth()) {
    if (s.getUTCDate() === e.getUTCDate()) return first;
    return `${first}-${e.getUTCDate()}`;
  }
  return `${first}-${formatUtcDay(endMs)}`;
}

/** One variable's outcome for one window, as the section module hands it in. */
export type CpcOutlookOutcome = CpcOutlookLayer | { readonly kind: 'failed' };

export interface CpcOutlookResultEntry {
  readonly window: CpcOutlookWindowId;
  readonly variable: CpcOutlookVariableId;
  readonly outcome: CpcOutlookOutcome;
}

/** `'equal-chances'`: an empty variable is a claim (US country known). `'nothing'`: it says nothing. */
export type CpcEmptyMeans = 'equal-chances' | 'nothing';

export interface CpcOutlookRender {
  /** The section, starting with `\n` and ending with `\n`; `''` when there is nothing to say. */
  readonly text: string;
  /**
   * Categories dropped as stale: end date passed, issue more than 2 UTC days old, or issue
   * after today's UTC day (a future issue is refused here, the one place with a clock).
   */
  readonly stale: readonly { readonly window: CpcOutlookWindowId; readonly variable: CpcOutlookVariableId }[];
  /** Categories dropped because a newer issue is present in the same answer set. */
  readonly superseded: readonly { readonly window: CpcOutlookWindowId; readonly variable: CpcOutlookVariableId }[];
  /** Categories dropped because their start or end differs from the window's dates. */
  readonly misdated: readonly { readonly window: CpcOutlookWindowId; readonly variable: CpcOutlookVariableId }[];
}

type Category = Extract<CpcOutlookLayer, { kind: 'category' }>;

function utcDayStart(ms: number): number {
  return Math.floor(ms / DAY_MS) * DAY_MS;
}

/**
 * The section text. Per category: stale ones (end day before today, issued more than
 * 2 UTC days ago, or issued after today) become "not available" and are listed; of the
 * rest the newest `issuedMs` stands and an older issue is "not available" (never mixed
 * under one "Issued" date). A window's dates come from its first surviving category; a
 * later one whose start or end differs is "not available" and listed. A window with
 * no category and no equal-chances claim renders no line; no line, no section.
 *
 * The caller hands in the four answers of one pull (the service caches them as one
 * entry); the newest-issue rule is defence in depth for a pull that straddles an issue.
 */
export function formatCpcOutlookSection(
  results: readonly CpcOutlookResultEntry[],
  emptyMeans: CpcEmptyMeans,
  todayUtcMs: number
): CpcOutlookRender {
  const today = utcDayStart(todayUtcMs);
  const stale: { window: CpcOutlookWindowId; variable: CpcOutlookVariableId }[] = [];
  const superseded: { window: CpcOutlookWindowId; variable: CpcOutlookVariableId }[] = [];
  const misdated: { window: CpcOutlookWindowId; variable: CpcOutlookVariableId }[] = [];

  // Pass 1: staleness.
  const live = new Map<CpcOutlookResultEntry, CpcOutlookOutcome>();
  for (const r of results) {
    if (r.outcome.kind === 'category') {
      const issuedDay = utcDayStart(r.outcome.issuedMs);
      const isStale =
        utcDayStart(r.outcome.endMs) < today ||
        today - issuedDay > CPC_OUTLOOK_MAX_ISSUE_AGE_DAYS * DAY_MS ||
        issuedDay > today;
      if (isStale) {
        stale.push({ window: r.window, variable: r.variable });
        live.set(r, { kind: 'failed' });
        continue;
      }
    }
    live.set(r, r.outcome);
  }

  // Pass 2: newest issue among survivors.
  let newest: number | undefined;
  for (const o of live.values()) {
    if (o.kind === 'category' && (newest === undefined || o.issuedMs > newest)) newest = o.issuedMs;
  }
  const final = new Map<CpcOutlookResultEntry, CpcOutlookOutcome>();
  for (const r of results) {
    const o = live.get(r) as CpcOutlookOutcome;
    if (o.kind === 'category' && o.issuedMs !== newest) {
      superseded.push({ window: r.window, variable: r.variable });
      final.set(r, { kind: 'failed' });
    } else {
      final.set(r, o);
    }
  }

  const lines: string[] = [];
  for (const w of CPC_OUTLOOK_WINDOWS) {
    const parts: string[] = [];
    let hasContent = false;
    let dates: Category | undefined;
    for (const v of CPC_OUTLOOK_VARIABLES) {
      const entry = results.find((r) => r.window === w.id && r.variable === v.id);
      if (entry === undefined) continue;
      const o = final.get(entry) as CpcOutlookOutcome;
      if (o.kind === 'category') {
        if (dates !== undefined && (o.startMs !== dates.startMs || o.endMs !== dates.endMs)) {
          misdated.push({ window: w.id, variable: v.id });
          parts.push(`${v.id} not available`);
          continue;
        }
        hasContent = true;
        dates ??= o;
        parts.push(`${v.id} ${Math.round(o.prob)}% chance ${CATEGORY_WORDS[o.cat]}`);
      } else if (o.kind === 'empty') {
        if (emptyMeans === 'equal-chances') {
          hasContent = true;
          parts.push(`${v.id} equal chances`);
        }
      } else {
        parts.push(`${v.id} not available`);
      }
    }
    if (!hasContent) continue;
    const label = dates ? `${formatUtcDayRange(dates.startMs, dates.endMs)} (${w.id} day)` : `${w.id} day`;
    lines.push(`- **${label}:** ${parts.join(' · ')}`);
  }

  if (lines.length === 0) return { text: '', stale, superseded, misdated };

  const issued = newest === undefined ? '' : `Issued ${formatUtcDay(newest)}. `;
  const footer = `*${issued}Probabilities of the most likely category against the 1991-2020 normal; "equal chances" means no tilt.*`;
  return {
    text: `\n${CPC_OUTLOOK_HEADING}\n${lines.join('\n')}\n${footer}\n`,
    stale,
    superseded,
    misdated,
  };
}
