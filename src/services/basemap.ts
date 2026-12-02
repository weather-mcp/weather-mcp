/**
 * NASA GIBS (Global Imagery Browse Services) basemap client — the opaque
 * land/water base plus a transparent coastline/border outline layer, fetched
 * and stitched into one 512px composite for the radar-imagery overlay path.
 *
 * See `docs/plans/composited-imagery-plan.md` (D2, D6) and
 * `docs/plans/composited-imagery-implementation-plan.md` ("Findings that shape the
 * graph") for why this shape:
 *
 *   - **GIBS tile matrix sets are layer-specific.** `src/services/gibs.ts`
 *     hardcodes `GoogleMapsCompatible_Level7` for the GeoColor satellite
 *     layer, but that constant does not apply here — a wrong matrix set
 *     returns HTTP 400 `InvalidParameterValue TILEMATRIXSET` (verified
 *     live). `OSM_Land_Water_Map` uses `GoogleMapsCompatible_Level9`;
 *     `Reference_Features_15m` uses `GoogleMapsCompatible_Level13`. Each
 *     layer therefore carries its own matrix set constant below rather than
 *     sharing one.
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
 *     URL-based text output. The outline layer is best-effort on the radar
 *     path: an upstream failure (5xx, timeout, connection) drops the whole
 *     overlay, and the base map is returned tagged `outlinesDropped` (G194).
 *
 *   - **GOES GeoColor is a third layer family** (`GEOCOLOR_LAYERS`): matrix set
 *     `GoogleMapsCompatible_Level7` (zoom 0-7, so the window's tile zoom `z + 1`
 *     must be <= 7), 256px tiles with source alpha kept (off-disk is transparent;
 *     never flattened). It is live imagery, so its tiles are cached at
 *     `CacheConfig.ttl.satelliteTiles` (10 min), not the near-static base-map TTL.
 *
 * Raw tile buffers are cached individually, keyed `layer/z/y/x`. Base-map and
 * outline layers use `CacheConfig.ttl.basemapTiles` — near-static reference
 * layers, so caching hard is safe and keeps repeat composites to zero
 * additional GIBS fetches. A layer marked `volatile` uses
 * `CacheConfig.ttl.satelliteTiles` instead.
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
  encodePng,
  planTileWindow,
  assertTileHeader,
  BASEMAP_TILE_MAX_BYTES,
  BASEMAP_TILE_CACHE_MAX_BYTES
} from '../utils/composite.js';
import { withRequestDeadline } from '../utils/httpDeadline.js';
import { isConnectionFailureCode } from '../utils/connectionFailure.js';
import { logger } from '../utils/logger.js';
import type { GoesSatellite } from './gibs.js';

/** WMTS REST base for EPSG:3857 "best" imagery — same endpoint family as `gibs.ts`. */
const GIBS_BASE = 'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best';

/** Descriptive User-Agent for this service only, per the METAR precedent — does not touch the shared `getUserAgent()`. */
const BASEMAP_USER_AGENT = `weather-mcp/${VERSION} (+https://github.com/weather-mcp/weather-mcp)`;

/** A GIBS layer's name and its (layer-specific) WMTS tile matrix set. */
interface GibsLayer {
  readonly name: string;
  readonly matrixSet: string;
  /**
   * When true, a **404** for one of this layer's tiles is treated as an empty
   * transparent tile instead of failing the composite — see
   * `MISSING_OPTIONAL_TILE`.
   */
  readonly optional?: boolean;
  /** When true, tiles are live imagery and are cached at `ttl.satelliteTiles`. */
  readonly volatile?: boolean;
}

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
 * On the radar path (`getBaseWindow`) an upstream failure — a 5xx, a timeout or
 * a connection failure — drops the whole outline layer instead. Any other 4xx
 * still fails loudly: a wrong tile matrix set returns 400, which must never
 * silently render a base-only map.
 */
export const FEATURES_LAYER: GibsLayer = {
  name: 'Reference_Features_15m',
  matrixSet: 'GoogleMapsCompatible_Level13',
  optional: true,
};

/**
 * GOES GeoColor layers, by satellite. Required (never `optional`): a 404 fails
 * the composite. Matrix set is the GeoColor one (Level7), not Level9/Level13.
 */
export const GEOCOLOR_LAYERS: Readonly<Record<GoesSatellite, GibsLayer>> = {
  'GOES-East': { name: 'GOES-East_ABI_GeoColor', matrixSet: 'GoogleMapsCompatible_Level7', volatile: true },
  'GOES-West': { name: 'GOES-West_ABI_GeoColor', matrixSet: 'GoogleMapsCompatible_Level7', volatile: true },
};

/** Highest tile zoom of the GeoColor matrix set (Level7). */
const GEOCOLOR_MAX_TILE_ZOOM = 7;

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
 * An upstream failure the outline layer may be dropped for: any 5xx, a body that broke
 * after a 2xx status, or no response with a timeout or connection-failure code. Everything else (other 4xx, 3xx, an
 * oversize answer, a cancel, an error this module did not classify) fails loudly.
 */
function isDroppableOutlineFailure(error: unknown): boolean {
  const cause = error instanceof Error ? tileFailureCauses.get(error) : undefined;
  if (cause === undefined) {
    return false;
  }
  if (cause.status !== undefined) {
    return cause.status >= 500 && cause.status <= 599;
  }
  return (
    cause.code === 'ECONNABORTED' ||
    cause.code === 'ETIMEDOUT' ||
    cause.code === BODY_ABORTED_CODE ||
    isConnectionFailureCode(cause.code)
  );
}

/** A base-map window; `outlinesDropped` is present only when the outline layer was dropped. */
export type BaseWindow = PNG & { readonly outlinesDropped?: true };

type OutlineWindow = { features: PNG } | { features: null; cause: TileFailureCause };

export class BasemapService {
  private client: AxiosInstance;
  private cache: Cache<Buffer>;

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
   * Fetch one raw tile buffer, serving from cache when available. Any
   * network/HTTP failure is rethrown as a plain `Error` (garnish precedent —
   * see module doc comment); there is no retry ladder. Every tile's PNG
   * header is checked and its body decoded before it is cached, so a bad tile is never held. Tiles above
   * `BASEMAP_TILE_CACHE_MAX_BYTES` are used but not cached.
   * @private
   */
  private async fetchTile(layer: GibsLayer, z: number, x: number, y: number): Promise<Buffer> {
    const cacheKey = `${layer.name}/${z}/${y}/${x}`;

    if (CacheConfig.enabled) {
      const cached = this.cache.get(cacheKey);
      if (cached) {
        return cached;
      }
    }

    const url = buildTileUrl(layer, z, x, y);
    let buffer: Buffer;
    try {
      const response = await this.client.get<ArrayBuffer>(url, { responseType: 'arraybuffer' });
      buffer = Buffer.from(response.data);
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
        buffer,
        layer.volatile ? CacheConfig.ttl.satelliteTiles : CacheConfig.ttl.basemapTiles
      );
    }

    return buffer;
  }

  /**
   * Fetch a single layer's tiles covering `window` and assemble them into one
   * image (uncropped — the caller crops once, after blending).
   * @private
   */
  private async fetchLayerWindow(
    layer: GibsLayer,
    tileZ: number,
    window: ReturnType<typeof planTileWindow>
  ): Promise<PNG> {
    const addresses = window.tileYs.flatMap((ty) => window.tileXs.map((tx) => [tx, ty] as const));
    const buffers = await Promise.all(
      addresses.map(([tx, ty]) => this.fetchTile(layer, tileZ, tx, ty))
    );

    return assembleTiles(buffers, window.tileXs.length, window.tileYs.length, BASE_TILE_PIXELS);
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
   * upstream (5xx, timeout, connection): then the whole overlay is dropped, the
   * base map is returned tagged `outlinesDropped`, and one warn names the layer.
   */
  async getBaseWindow(z: number, gx0: number, gy0: number, size: number): Promise<BaseWindow> {
    const tileZ = z + 1;
    const window = planTileWindow(gx0, gy0, size, BASE_TILE_PIXELS, z);

    const [base, outline] = await Promise.all([
      this.fetchLayerWindow(BASE_LAYER, tileZ, window),
      this.fetchOutlineWindow(tileZ, window),
    ]);

    flattenOpaque(base);
    if (outline.features === null) {
      const cropped = cropTo(base, window.offsetX, window.offsetY, size, size);
      // After the join and the base crop: a rejected base or outline window never logs a drop.
      logger.warn('GIBS outline layer unavailable; base map rendered without it', {
        service: 'GIBS',
        layer: FEATURES_LAYER.name,
        ...(outline.cause.status !== undefined ? { status: outline.cause.status } : { code: outline.cause.code }),
      });
      return Object.assign(cropped, { outlinesDropped: true as const });
    }
    blendOnto(base, outline.features);

    return cropTo(base, window.offsetX, window.offsetY, size, size);
  }

  /**
   * The outline layer for a radar base window. Every tile settles before deciding: the
   * first non-droppable rejection (address order) is rethrown as-is, so a 400 beside a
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

    const rejected = settled.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    const loud = rejected.find((r) => !isDroppableOutlineFailure(r.reason));
    if (loud !== undefined) {
      throw loud.reason;
    }

    const buffers = settled.map((r) => (r.status === 'fulfilled' ? r.value : MISSING_OPTIONAL_TILE));
    const features = assembleTiles(buffers, window.tileXs.length, window.tileYs.length, BASE_TILE_PIXELS);
    const first = rejected[0];
    if (first === undefined) {
      return { features };
    }
    const cause = (first.reason instanceof Error ? tileFailureCauses.get(first.reason) : undefined) ?? {};
    return { features: null, cause };
  }

  /**
   * Fetch a GOES GeoColor window and the coastline/border outline layer for the
   * same `size`×`size` window (zoom-`z` pixel space, tile zoom `z + 1`). Source
   * alpha is kept on both images — no flatten, no blend; the caller composes.
   * Any tile failure rejects the whole call.
   */
  async getSatelliteWindow(
    layer: GibsLayer,
    z: number,
    gx0: number,
    gy0: number,
    size: number
  ): Promise<{ satellite: PNG; features: PNG | null }> {
    const tileZ = z + 1;
    if (tileZ > GEOCOLOR_MAX_TILE_ZOOM) {
      throw new Error('GOES GeoColor tile zoom out of range');
    }
    const window = planTileWindow(gx0, gy0, size, BASE_TILE_PIXELS, z);

    // The coastline overlay is best-effort here: GIBS answers intermittent 5xx for
    // Reference_Features_15m at this zoom (2026-11-30: most of nine tiles failing at once), and
    // the GeoColor scan is the answer, the outlines only orientation. A GeoColor failure still
    // rejects the whole call.
    const [satellite, features] = await Promise.all([
      this.fetchLayerWindow(layer, tileZ, window),
      this.fetchLayerWindow(FEATURES_LAYER, tileZ, window).catch((): null => null),
    ]);

    return {
      satellite: cropTo(satellite, window.offsetX, window.offsetY, size, size),
      features: features ? cropTo(features, window.offsetX, window.offsetY, size, size) : null,
    };
  }
}

// Singleton instance
export const basemapService = new BasemapService();
