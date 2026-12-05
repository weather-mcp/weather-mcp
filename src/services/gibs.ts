/**
 * NASA GIBS (Global Imagery Browse Services) client for satellite imagery.
 *
 * Serves NOAA GOES-East / GOES-West ABI GeoColor as WMTS XYZ tiles in Web
 * Mercator (EPSG:3857), with Western-Hemisphere coverage and no authentication.
 * `SATELLITE_LAYERS` holds each layer's name, matrix set and max zoom; the
 * frame URL and the composite both read it.
 *
 * GeoColor is a multispectral blend (true color by day, IR cloud-top imagery at
 * night), so it is useful 24/7. Tile URLs are constructed directly (no network
 * call needed); the caller's renderer fetches the tiles.
 *
 * Only the latest frame is served (via the WMTS "default" time). GIBS sub-daily
 * GeoColor snapshots are published at irregular timestamps, so guessing fixed
 * intervals for animation produces missing (404) tiles — animation is therefore
 * intentionally not supported for satellite (radar animates via RainViewer).
 *
 * @see https://nasa-gibs.github.io/gibs-api-docs/
 */

import { ImageryFrame } from '../types/imagery.js';
import { webMercatorTileIndex } from '../utils/webMercator.js';

/** WMTS REST base for EPSG:3857 "best" imagery. */
const GIBS_BASE = 'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best';

/** Regional default zoom for a satellite view centered on the coordinate. */
export const SATELLITE_TILE_ZOOM = 5;
const DEFAULT_ZOOM = SATELLITE_TILE_ZOOM;

/** A GIBS layer's name and its (layer-specific) WMTS tile matrix set. */
export interface GibsLayer {
  readonly name: string;
  readonly matrixSet: string;
  /**
   * When true, a **404** for one of this layer's tiles is treated as an empty
   * transparent tile instead of failing the composite (see `basemap.ts`).
   */
  readonly optional?: boolean;
  /** When true, tiles are live imagery and are cached at `ttl.satelliteTiles`. */
  readonly volatile?: boolean;
}

/** A satellite layer: a GIBS layer plus the highest tile zoom of its matrix set. */
export type SatelliteLayer = GibsLayer & { readonly maxZoom: number };

/** The satellites served; GOES-West covers longitude <= -115. */
export type GibsSatellite = 'GOES-East' | 'GOES-West';

/**
 * Satellite layers, by satellite. Required (never `optional`): a 404 fails the
 * composite. Matrix set is the GeoColor one (Level7, zoom 0-7).
 */
export const SATELLITE_LAYERS: Readonly<Record<GibsSatellite, SatelliteLayer>> = {
  'GOES-East': { name: 'GOES-East_ABI_GeoColor', matrixSet: 'GoogleMapsCompatible_Level7', maxZoom: 7, volatile: true },
  'GOES-West': { name: 'GOES-West_ABI_GeoColor', matrixSet: 'GoogleMapsCompatible_Level7', maxZoom: 7, volatile: true },
};

/** The one satellite choice, shared by the frame URL and the composite image. */
export function satelliteFor(longitude: number): GibsSatellite {
  return longitude <= -115 ? 'GOES-West' : 'GOES-East';
}

export class GibsService {
  /**
   * Choose the GOES satellite whose disk best covers the longitude.
   * GOES-West (~137°W) favors the Pacific/Alaska/Hawaii/far west; GOES-East
   * (~75°W) covers the rest of the Americas.
   */
  private selectSatellite(longitude: number): GibsSatellite {
    return satelliteFor(longitude);
  }

  /**
   * Build a WMTS tile URL for the latest available frame (WMTS "default" time).
   * WMTS REST order is {z}/{row=y}/{col=x}.
   */
  buildTileUrl(layer: SatelliteLayer, latitude: number, longitude: number, zoom: number): string {
    const z = Math.max(0, Math.min(layer.maxZoom, zoom));
    const { x, y } = webMercatorTileIndex(latitude, longitude, z);
    return `${GIBS_BASE}/${layer.name}/default/${layer.matrixSet}/${z}/${y}/${x}.png`;
  }

  /**
   * Get the latest GOES GeoColor satellite frame for a location.
   * Returns a single frame (satellite animation is not supported — see file header).
   */
  getSatelliteImagery(latitude: number, longitude: number): ImageryFrame[] {
    const sat = this.selectSatellite(longitude);
    const layer = SATELLITE_LAYERS[sat];

    return [
      {
        url: this.buildTileUrl(layer, latitude, longitude, DEFAULT_ZOOM),
        timestamp: new Date(),
        description: `${sat} GeoColor satellite (latest)`
      }
    ];
  }
}

// Singleton instance
export const gibsService = new GibsService();
