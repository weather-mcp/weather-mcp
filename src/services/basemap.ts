/**
 * NASA GIBS (Global Imagery Browse Services) basemap client — the opaque
 * land/water base plus a transparent coastline/border outline layer, fetched
 * and stitched into one 512px composite for the radar-imagery overlay path.
 *
 * See `docs/plans/composited-imagery-plan.md` (D2, D6) and
 * `docs/plans/composited-imagery-implementation-plan.md` ("Findings that shape the
 * graph") for why this shape:
 *
 *   - **GIBS tile matrix sets are layer-specific.** The satellite rows in
 *     `src/services/gibs.ts` carry their own (Level7 for GOES GeoColor, Level6
 *     for Himawari-9), and neither applies here — a wrong matrix set
 *     returns HTTP 400 `InvalidParameterValue TILEMATRIXSET` (verified
 *     live). `OSM_Land_Water_Map` and `Reference_Features` both use
 *     `GoogleMapsCompatible_Level9`, which serves z <= 9. The radar outline tile
 *     zoom is 7 and the satellite one is 5, so Level9 covers every zoom used
 *     (verified live 2026-12-06: z3-z9 draw, z10 answers 400). `Reference_Features_15m`
 *     serves 334-byte transparent tiles and is not used. Each layer still carries
 *     its own matrix set constant below rather than sharing one.
 *   - **WMTS REST path order is `{z}/{row=y}/{col=x}`** — y before x — same
 *     convention as `gibs.ts`.
 *   - Output is a window **centered on the requested coordinates**, not a
 *     whole tile, so a location never lands against the edge of its own map.
 *     The covering 256px tiles at zoom `z+1` are assembled and cropped
 *     (`assembleTiles`/`cropTo`, from `src/utils/composite.ts`) — pixel-exact,
 *     no resampling, since zoom `z+1` at 256px is the same grid as zoom `z`
 *     at 512px.
 *   - The land/water layer is opaque (`flattenOpaque` forces alpha 255 after
 *     stitching, since GIBS occasionally emits antialiased seam pixels with
 *     alpha < 255); the features layer is intentionally transparent and is
 *     `blendOnto` the base afterward.
 *   - **Composite failures are garnish, not contract** (ACIS/NIFC
 *     precedent — see Findings): this service throws plain `Error`s, no
 *     retry ladder, no custom `ApiError` subclass. The imagery handler
 *     catches everything from this path and degrades to the normal
 *     URL-based text output. The outline layer is best-effort on both the
 *     radar and the satellite path, by one rule: an upstream failure (5xx,
 *     timeout, connection, a body that broke mid-transfer) drops the whole
 *     overlay, and the result carries the drop cause (G194). This service
 *     never logs a drop; the handler does, once the map is actually served.
 *
 *   - **Satellite layers are a third layer family** (`SATELLITE_LAYERS`, in `gibs.ts`):
 *     each row carries its own matrix set and `maxZoom` (GOES GeoColor
 *     `GoogleMapsCompatible_Level7`, zoom 0-7; Himawari-9 Band 13
 *     `GoogleMapsCompatible_Level6`, zoom 0-6), so the window's tile zoom `z + 1`
 *     must be <= the row's `maxZoom`. 256px tiles with source alpha kept (off-disk
 *     is transparent; never flattened). It is live imagery, so its tiles are cached at
 *     `CacheConfig.ttl.satelliteTiles` (10 min), not the near-static base-map TTL.
 *
 * Raw tile buffers are cached individually, keyed `layer/z/y/x`. Base-map and
 * outline layers use `CacheConfig.ttl.basemapTiles` — near-static reference
 * layers, so caching hard is safe and keeps repeat composites to zero
 * additional GIBS fetches. A layer marked `volatile` uses
 * `CacheConfig.ttl.satelliteTiles` instead.
 *
 * A satellite (`volatile`) tile keeps the `layer-time-actual` scan time of the
 * response it came on beside its buffer, in the same cache entry, so a cached
 * tile reports the scan it shows (G7); every other tile carries no time.
 *
 * Tile fetches never log. `getScanTime` is the one exception: a single-frame answer's scan
 * time is read with one HEAD on the frame's own tile URL (no retry, no cache, 5 s cap), and a
 * failure logs its own one line (status or code only, never the URL) and answers null.
 */

import axios, { AxiosInstance } from 'axios';
import { Cache } from '../utils/cache.js';
import { CacheConfig } from '../config/cache.js';
import { VERSION } from '../utils/version.js';
import {
  PNG,
  assembleTiles,
  cropTo,
  flattenOpaque,
  blendOnto,
  hasVisiblePixels,
  encodePng,
  planTileWindow,
  assertTileHeader,
  BASEMAP_TILE_MAX_BYTES,
  BASEMAP_TILE_CACHE_MAX_BYTES
} from '../utils/composite.js';
import { logger } from '../utils/logger.js';
import { withRequestDeadline } from '../utils/httpDeadline.js';
import { isConnectionFailureCode } from '../utils/connectionFailure.js';
import { GIBS_SCAN_TIME_HEADER, parseLayerTimeActual, summarizeScanTimes } from '../utils/gibsScanTime.js';
import type { ScanTimeSummary } from '../utils/gibsScanTime.js';
import type { GibsLayer, SatelliteLayer } from './gibs.js';

/** WMTS REST base for EPSG:3857 "best" imagery — same endpoint family as `gibs.ts`. */
const GIBS_BASE = 'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best';

/** Cap on the one HEAD that reads a satellite frame's scan time (the deadline adapter clamps it to the tool budget). */
export const GIBS_SCAN_TIME_TIMEOUT_MS = 5_000;

/** Descriptive User-Agent for this service only, per the METAR precedent — does not touch the shared `getUserAgent()`. */
const BASEMAP_USER_AGENT = `weather-mcp/${VERSION} (+https://github.com/weather-mcp/weather-mcp)`;

/** Opaque land/water base layer — required; without it there is no map. */
export const BASE_LAYER: GibsLayer = {
  name: 'OSM_Land_Water_Map',
  matrixSet: 'GoogleMapsCompatible_Level9',
};

/**
 * Transparent coastline/border outline layer, blended over the base.
 *
 * Marked optional because GIBS does not serve a tile everywhere: at extreme
 * polar rows there is no coastline or border to draw and the tile 404s
 * (observed live at `7/1/63` and `7/126/63`). Losing decorative outlines is
 * not a reason to lose the whole map, so a 404 here degrades to a blank tile.
 * On both composite paths (`getBaseWindow`, `getSatelliteWindow`) an upstream
 * failure — a 5xx, a timeout or a connection failure — drops the whole outline
 * layer instead. Any other failure still fails loudly: a wrong tile matrix set
 * returns 400, which must never silently render a map without its outlines.
 */
export const FEATURES_LAYER: GibsLayer = {
  name: 'Reference_Features',
  matrixSet: 'GoogleMapsCompatible_Level9',
  optional: true,
};

/** A fully transparent 256px tile, standing in for an absent optional tile. */
const MISSING_OPTIONAL_TILE = encodePng(new PNG({ width: 256, height: 256 }));

/**
 * Build a WMTS REST tile URL for a specific layer/matrix set and address.
 * Path order is `{z}/{row=y}/{col=x}` (see module doc comment).
 */
function buildTileUrl(layer: GibsLayer, z: number, x: number, y: number): string {
  return `${GIBS_BASE}/${layer.name}/default/${layer.matrixSet}/${z}/${y}/${x}.png`;
}

/**
 * GIBS serves these layers as 256px tiles addressed at zoom `z + 1`, which is
 * the same grid as the 512px radar tiles at zoom `z` (see `worldPixelSize` in
 * `src/utils/composite.ts`) — so the base layers are always fetched one zoom
 * level in from the radar frame's own zoom.
 */
const BASE_TILE_PIXELS = 256;

/** Fixed text for a failed tile fetch (garnish: plain Error, no caught message, no URL). */
function tileFailureText(layerName: string, error: unknown): string {
  const e = error as { code?: unknown; message?: unknown; response?: { status?: unknown } } | null;
  const code = e?.code;
  const message = e?.message;
  if (code === 'ERR_BAD_RESPONSE' && typeof message === 'string' && /maxContentLength/.test(message)) {
    return `GIBS basemap tile too large (${layerName})`;
  }
  const status = e?.response?.status;
  if (typeof status === 'number' && status >= 300 && status <= 399) {
    return `GIBS basemap tile returned status ${status} (${layerName})`;
  }
  if (typeof status === 'number') {
    return `GIBS basemap tile returned status ${status} (${layerName})`;
  }
  if (typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,39}$/.test(code)) {
    return `GIBS basemap tile fetch failed (${layerName}): ${code}`;
  }
  return `GIBS basemap tile fetch failed (${layerName})`;
}

/** What a failed tile fetch was, for the outline-layer drop decision. Read only in this module. */
interface TileFailureCause {
  status?: number;
  code?: string;
}

/** The cause behind each fixed-text tile `Error` this module threw (keyed by the thrown error). */
const tileFailureCauses = new WeakMap<Error, TileFailureCause>();

/**
 * The cause recorded for a fetch that failed after a 2xx status: the connection closed or the
 * stream errored mid-body (axios attaches the 200 `response` to that error). It is a transport
 * failure, not an answer, so it is droppable like a reset. An oversize body carries no response.
 */
const BODY_ABORTED_CODE = 'ERR_BODY_ABORTED';

function tileFailureCause(error: unknown): TileFailureCause {
  const e = error as { code?: unknown; response?: { status?: unknown } } | null;
  const cause: TileFailureCause = {};
  const status = e?.response?.status;
  if (typeof status === 'number' && status >= 200 && status <= 299) {
    return { code: BODY_ABORTED_CODE };
  }
  if (typeof status === 'number') {
    cause.status = status;
  }
  const code = e?.code;
  if (typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,39}$/.test(code)) {
    cause.code = code;
  }
  return cause;
}

/**
 * Why the outline layer was dropped, for the handler's one drop warn: the layer name and the
 * upstream status, or the constant-shaped transport code. Carries no URL, tile address or
 * caught message.
 */
export type OutlineDropCause =
  | { readonly layer: string; readonly status: number }
  | { readonly layer: string; readonly code: string };

/**
 * The drop cause for an upstream failure the outline layer may be dropped for: any 5xx, a body
 * that broke after a 2xx status, or no response with a timeout or connection-failure code.
 * `undefined` for everything else (other 4xx, 3xx, an oversize answer, an undecodable tile, a
 * cancel, an error this module did not classify), which fails loudly.
 */
function droppableOutlineCause(error: unknown, layerName: string): OutlineDropCause | undefined {
  const cause = error instanceof Error ? tileFailureCauses.get(error) : undefined;
  if (cause === undefined) {
    return undefined;
  }
  if (cause.status !== undefined) {
    return cause.status >= 500 && cause.status <= 599 ? { layer: layerName, status: cause.status } : undefined;
  }
  const code = cause.code;
  if (
    code !== undefined &&
    (code === 'ECONNABORTED' || code === 'ETIMEDOUT' || code === BODY_ABORTED_CODE || isConnectionFailureCode(code))
  ) {
    return { layer: layerName, code };
  }
  return undefined;
}

/**
 * A base-map window. `outlinesDropped` and `outlineDropCause` are present only when the outline
 * layer was dropped; the flag is kept beside the cause for callers that read only the flag.
 * `outlinesNotInView` is present only when the outline layer was fetched and has no pixel with
 * alpha > 0 inside the cropped window, so the map draws no outline (G53); it is never present
 * with `outlinesDropped`.
 */
export type BaseWindow = PNG & {
  readonly outlinesDropped?: true;
  readonly outlineDropCause?: OutlineDropCause;
  readonly outlinesNotInView?: true;
};

/**
 * A satellite window. `features` is `null` when the outline layer is absent, and then exactly one
 * of the two keys says why: `outlineDropCause` for an upstream failure (render without outlines),
 * `outlineError` for any other failure (the fixed-text `Error`; the caller decides whether to
 * fail, after testing coverage). Neither key is present when `features` is an image.
 * `outlinesNotInView` is present only when `features` is an image with no pixel whose alpha is
 * above 0 (the outline layer drew nothing in this window, G53); never with the other two keys.
 */
export interface SatelliteWindow {
  readonly satellite: PNG;
  readonly features: PNG | null;
  readonly outlineDropCause?: OutlineDropCause;
  readonly outlineError?: Error;
  readonly outlinesNotInView?: true;
  /**
   * The summary of the satellite tiles' `layer-time-actual` values, one per tile, each from the
   * response that tile came on, cached or not. Outline tiles never contribute. Absent reads as
   * `none`.
   */
  readonly scanTime?: ScanTimeSummary;
}

/** One cached tile: the raw buffer and the scan time of the response it came on (`volatile` layers only). */
interface TileRecord {
  buffer: Buffer;
  scanTime: Date | null;
}

/** An assembled layer window and its tiles' scan times, in address order. */
interface LayerWindow {
  image: PNG;
  scanTimes: (Date | null)[];
}

type OutlineWindow = { features: PNG } | { features: null; cause: OutlineDropCause };

export class BasemapService {
  private client: AxiosInstance;
  private cache: Cache<TileRecord>;

  constructor() {
    this.cache = new Cache(CacheConfig.maxSize);
    this.client = axios.create({
      timeout: CacheConfig.apiTimeoutMs,
      maxRedirects: 0,
      maxContentLength: BASEMAP_TILE_MAX_BYTES,
      headers: {
        'User-Agent': BASEMAP_USER_AGENT,
      },
      adapter: withRequestDeadline(),
    });
  }

  /**
   * Read a satellite frame's `layer-time-actual` scan time with one HEAD on its tile URL.
   * Never rejects: no retry, no cache. A URL outside GIBS makes no request. A present but
   * unreadable header logs one info line (no header text); any rejection logs one warn
   * carrying a status or a code only (never the URL), and the answer is null.
   */
  async getScanTime(url: string): Promise<Date | null> {
    if (typeof url !== 'string' || !url.startsWith(`${GIBS_BASE}/`)) {
      return null;
    }
    try {
      const response = await this.client.head(url, { timeout: GIBS_SCAN_TIME_TIMEOUT_MS });
      const headers = (response as { headers?: Record<string, unknown> } | null)?.headers;
      const raw = headers?.[GIBS_SCAN_TIME_HEADER];
      const parsed = parseLayerTimeActual(raw, Date.now());
      if (parsed === null && raw !== undefined && raw !== null && raw !== '') {
        logger.info('GIBS scan time unreadable', { service: 'GIBS' });
      }
      return parsed;
    } catch (error) {
      const e = error as { code?: unknown; response?: { status?: unknown } } | null;
      const status = e?.response?.status;
      const code = e?.code;
      if (typeof status === 'number') {
        logger.warn('GIBS scan time unavailable', { service: 'GIBS', status });
      } else if (typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,39}$/.test(code)) {
        logger.warn('GIBS scan time unavailable', { service: 'GIBS', code });
      } else {
        logger.warn('GIBS scan time unavailable', { service: 'GIBS' });
      }
      return null;
    }
  }

  /**
   * Fetch one raw tile buffer, serving from cache when available. Any
   * network/HTTP failure is rethrown as a plain `Error` (garnish precedent —
   * see module doc comment); there is no retry ladder. Every tile's PNG
   * header is checked and its body decoded before it is cached, so a bad tile is never held. Tiles above
   * `BASEMAP_TILE_CACHE_MAX_BYTES` are used but not cached. A `volatile` layer's tile carries the
   * response's `layer-time-actual` time (null when absent or unreadable, silently), stored with
   * the buffer so a cache hit returns the time of the response that filled it; every other tile,
   * and the 404 blank tile, carries null.
   * @private
   */
  private async fetchTile(layer: GibsLayer, z: number, x: number, y: number): Promise<TileRecord> {
    const cacheKey = `${layer.name}/${z}/${y}/${x}`;

    if (CacheConfig.enabled) {
      const cached = this.cache.get(cacheKey);
      if (cached) {
        return cached;
      }
    }

    const url = buildTileUrl(layer, z, x, y);
    let buffer: Buffer;
    let scanTime: Date | null = null;
    try {
      const response = await this.client.get<ArrayBuffer>(url, { responseType: 'arraybuffer' });
      buffer = Buffer.from(response.data);
      if (layer.volatile) {
        const headers = response.headers as Record<string, unknown> | undefined;
        scanTime = parseLayerTimeActual(headers?.[GIBS_SCAN_TIME_HEADER], Date.now());
      }
    } catch (error) {
      if (layer.optional && axios.isAxiosError(error) && error.response?.status === 404) {
        // Nothing to draw here (see FEATURES_LAYER) — carry on with a blank
        // tile, and cache it so the known-absent tile isn't re-requested.
        buffer = MISSING_OPTIONAL_TILE;
      } else {
        // Fixed text only: the layer name is a constant; the tile address and the caught message
        // never leave this catch. The cause (status or constant-shaped code) is kept beside it for
        // the outline-layer drop decision.
        const failure = new Error(tileFailureText(layer.name, error));
        tileFailureCauses.set(failure, tileFailureCause(error));
        throw failure;
      }
    }

    // Outside the catch above, so the optional-layer 404 tolerance never swallows it.
    assertTileHeader(buffer, BASE_TILE_PIXELS);

    // The header check does not prove the body decodes. Decode a network-fetched tile once, so an
    // undecodable one is refused here and never cached; the 404 placeholder is our own encoding.
    // Fixed text, layer name only, and no recorded cause: the outline-drop rule reads that as not
    // droppable, so a corrupt outline tile fails loudly. The decoded image is not kept.
    if (buffer !== MISSING_OPTIONAL_TILE) {
      try {
        PNG.sync.read(buffer);
      } catch {
        throw new Error(`GIBS basemap tile undecodable (${layer.name})`);
      }
    }

    if (CacheConfig.enabled && buffer.length <= BASEMAP_TILE_CACHE_MAX_BYTES) {
      this.cache.set(
        cacheKey,
        { buffer, scanTime },
        layer.volatile ? CacheConfig.ttl.satelliteTiles : CacheConfig.ttl.basemapTiles
      );
    }

    return { buffer, scanTime };
  }

  /**
   * Fetch a single layer's tiles covering `window` and assemble them into one
   * image (uncropped — the caller crops once, after blending), with each tile's
   * scan time in address order.
   * @private
   */
  private async fetchLayerWindow(
    layer: GibsLayer,
    tileZ: number,
    window: ReturnType<typeof planTileWindow>
  ): Promise<LayerWindow> {
    const addresses = window.tileYs.flatMap((ty) => window.tileXs.map((tx) => [tx, ty] as const));
    const tiles = await Promise.all(
      addresses.map(([tx, ty]) => this.fetchTile(layer, tileZ, tx, ty))
    );

    const image = assembleTiles(
      tiles.map((t) => t.buffer),
      window.tileXs.length,
      window.tileYs.length,
      BASE_TILE_PIXELS
    );
    return { image, scanTimes: tiles.map((t) => t.scanTime) };
  }

  /**
   * Build the base map for a `size`×`size` window whose top-left corner sits
   * at global pixel `(gx0, gy0)` in the zoom-`z` pixel space (see
   * `worldPixelSize` in `src/utils/composite.ts`).
   *
   * Fetches the covering tiles of `BASE_LAYER` and `FEATURES_LAYER` at zoom
   * `z + 1` (2x2 to 3x3 per layer depending on how the window straddles tile
   * boundaries — individually cached, so neighbouring requests and repeat
   * calls mostly hit cache), assembles each layer, flattens the land/water
   * base opaque, blends the outline layer over it, and crops to the window.
   *
   * Both layers' fetches run concurrently. A failed base tile rejects the whole
   * call. A failed outline tile rejects it too, unless every outline failure is
   * upstream (5xx, timeout, connection): then the whole overlay is dropped and the
   * base map is returned tagged `outlinesDropped` with its `outlineDropCause`. No
   * log line here: the handler logs the drop once the composite is served.
   *
   * When the outline layer was fetched but draws no pixel inside the cropped window (open
   * ocean, a polar row of 404 blank tiles), the result is tagged `outlinesNotInView`. The test
   * reads the crop, not the assembled tiles: a stroke outside the window draws nothing on the map.
   */
  async getBaseWindow(z: number, gx0: number, gy0: number, size: number): Promise<BaseWindow> {
    const tileZ = z + 1;
    const window = planTileWindow(gx0, gy0, size, BASE_TILE_PIXELS, z);

    const [{ image: base }, outline] = await Promise.all([
      this.fetchLayerWindow(BASE_LAYER, tileZ, window),
      this.fetchOutlineWindow(tileZ, window),
    ]);

    flattenOpaque(base);
    if (outline.features === null) {
      const cropped = cropTo(base, window.offsetX, window.offsetY, size, size);
      return Object.assign(cropped, { outlinesDropped: true as const, outlineDropCause: outline.cause });
    }
    // Test before blending (blendOnto mutates only the base); the returned pixels are unchanged.
    const outlinesInView = hasVisiblePixels(cropTo(outline.features, window.offsetX, window.offsetY, size, size));
    blendOnto(base, outline.features);

    const cropped = cropTo(base, window.offsetX, window.offsetY, size, size);
    return outlinesInView ? cropped : Object.assign(cropped, { outlinesNotInView: true as const });
  }

  /**
   * The outline layer for a radar or satellite window. Every tile settles before deciding:
   * the first non-droppable rejection (address order) is rethrown as-is, so a 400 beside a
   * 503 still fails loudly whatever the timing. With only droppable rejections, the
   * fulfilled tiles are still validated and decoded (a corrupt tile rejects before any
   * drop), then the whole overlay is dropped with the first droppable cause.
   * @private
   */
  private async fetchOutlineWindow(
    tileZ: number,
    window: ReturnType<typeof planTileWindow>
  ): Promise<OutlineWindow> {
    const addresses = window.tileYs.flatMap((ty) => window.tileXs.map((tx) => [tx, ty] as const));
    const settled = await Promise.allSettled(
      addresses.map(([tx, ty]) => this.fetchTile(FEATURES_LAYER, tileZ, tx, ty))
    );

    let firstCause: OutlineDropCause | undefined;
    for (const result of settled) {
      if (result.status === 'rejected') {
        const cause = droppableOutlineCause(result.reason, FEATURES_LAYER.name);
        if (cause === undefined) {
          throw result.reason;
        }
        firstCause ??= cause;
      }
    }

    const buffers = settled.map((r) => (r.status === 'fulfilled' ? r.value.buffer : MISSING_OPTIONAL_TILE));
    const features = assembleTiles(buffers, window.tileXs.length, window.tileYs.length, BASE_TILE_PIXELS);
    return firstCause === undefined ? { features } : { features: null, cause: firstCause };
  }

  /**
   * Fetch a satellite window (GOES GeoColor or Himawari-9 infrared) and the
   * coastline/border outline layer for the same `size`×`size` window (zoom-`z`
   * pixel space, tile zoom `z + 1`, at most the layer's `maxZoom`). Source
   * alpha is kept on both images — no flatten, no blend; the caller composes.
   * Any satellite tile failure rejects the whole call. The outline layer follows
   * the radar drop rule (`fetchOutlineWindow`): an upstream failure gives
   * `features: null` with `outlineDropCause`; any other outline failure gives
   * `features: null` with `outlineError` and does not reject, so the caller can
   * test coverage before deciding to fail. When the cropped outline window has no pixel with
   * alpha above 0, the result carries `outlinesNotInView` beside the (blank) `features` image.
   * `scanTime` summarizes the satellite tiles' scan times on every return (outline tiles never
   * contribute). Nothing is logged here.
   */
  async getSatelliteWindow(
    layer: SatelliteLayer,
    z: number,
    gx0: number,
    gy0: number,
    size: number
  ): Promise<SatelliteWindow> {
    const tileZ = z + 1;
    if (tileZ > layer.maxZoom) {
      throw new Error(`Satellite tile zoom out of range (${layer.name})`);
    }
    const window = planTileWindow(gx0, gy0, size, BASE_TILE_PIXELS, z);

    // The coastline overlay is best-effort here: GIBS answers intermittent 5xx for
    // its outline layer at this zoom (2026-11-30, then Reference_Features_15m: most of nine tiles failing at once), and
    // the GeoColor scan is the answer, the outlines only orientation. A GeoColor failure still
    // rejects the whole call. A loud outline failure is carried, not thrown: an off-disk point
    // gets its no-coverage note whatever the outline layer did.
    const [{ image: satellite, scanTimes }, outline] = await Promise.all([
      this.fetchLayerWindow(layer, tileZ, window),
      this.fetchOutlineWindow(tileZ, window).then(
        (result): OutlineWindow | { features: null; error: Error } => result,
        (error: unknown) => ({
          features: null,
          error: error instanceof Error ? error : new Error(`GIBS basemap tile fetch failed (${FEATURES_LAYER.name})`),
        })
      ),
    ]);

    const croppedSatellite = cropTo(satellite, window.offsetX, window.offsetY, size, size);
    const scanTime = summarizeScanTimes(scanTimes);
    if (outline.features !== null) {
      const features = cropTo(outline.features, window.offsetX, window.offsetY, size, size);
      return hasVisiblePixels(features)
        ? { satellite: croppedSatellite, features, scanTime }
        : { satellite: croppedSatellite, features, outlinesNotInView: true, scanTime };
    }
    return 'error' in outline
      ? { satellite: croppedSatellite, features: null, outlineError: outline.error, scanTime }
      : { satellite: croppedSatellite, features: null, outlineDropCause: outline.cause, scanTime };
  }
}

// Singleton instance
export const basemapService = new BasemapService();
