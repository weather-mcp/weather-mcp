/**
 * NASA GIBS (Global Imagery Browse Services) client for satellite imagery.
 *
 * Serves three geostationary satellites as WMTS XYZ tiles in Web Mercator
 * (EPSG:3857), with no authentication: NOAA GOES-East and GOES-West ABI
 * GeoColor (the Americas and the eastern Pacific) and JMA Himawari-9 AHI clean
 * infrared, Band 13 (East Asia, Australia and the western Pacific).
 * `SATELLITE_LAYERS` holds each layer's name, matrix set and max zoom; the
 * frame URL and the composite both read it, and `satelliteFor` is the one
 * choice between them.
 *
 * GeoColor is a multispectral blend (true color by day, IR cloud-top imagery at
 * night). Himawari has no GeoColor on GIBS; Band 13 is the one Himawari layer
 * with data day and night, so it is served at every hour. Tile URLs are
 * constructed directly (no network call needed); the caller's renderer fetches
 * the tiles. The handler asks `BasemapService.getScanTime` for the frame's
 * `layer-time-actual` scan time with one HEAD per answer; this module stays
 * free of any network client.
 *
 * Only the latest frame is served (via the WMTS "default" time). GIBS sub-daily
 * snapshots are published at irregular timestamps, so guessing fixed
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

/** The satellites served; `satelliteFor` picks one by longitude. */
export type GibsSatellite = 'GOES-East' | 'GOES-West' | 'Himawari-9';

/**
 * Satellite layers, by satellite. Required (never `optional`): a 404 fails the
 * composite. Matrix sets are layer-specific: GOES GeoColor is on Level7 (zoom
 * 0-7); Himawari Band 13 is on Level6 (zoom 0-6), and its tile at a Level7
 * address answers HTTP 400 `TILEMATRIXSET` (both measured live 2026-12-05).
 */
export const SATELLITE_LAYERS: Readonly<Record<GibsSatellite, SatelliteLayer>> = {
  'GOES-East': { name: 'GOES-East_ABI_GeoColor', matrixSet: 'GoogleMapsCompatible_Level7', maxZoom: 7, volatile: true },
  'GOES-West': { name: 'GOES-West_ABI_GeoColor', matrixSet: 'GoogleMapsCompatible_Level7', maxZoom: 7, volatile: true },
  'Himawari-9': { name: 'Himawari_AHI_Band13_Clean_Infrared', matrixSet: 'GoogleMapsCompatible_Level6', maxZoom: 6, volatile: true },
};

/**
 * Sub-satellite longitudes (degrees east), in tie-break order: a point on a seam
 * goes to the earlier entry.
 */
export const SATELLITE_SUB_LONGITUDES: Readonly<Record<GibsSatellite, number>> = {
  'GOES-East': -75.2,
  'GOES-West': -137.2,
  'Himawari-9': 140.7,
};

/**
 * The seams of the nearest-sub-point rule: the midpoint between each adjacent
 * pair of sub-points in `SATELLITE_SUB_LONGITUDES`. They are written as
 * literals, and the pick compares against them, because the distance formula
 * does not tie exactly on a seam in floating point (at 32.75 it gives GOES-East
 * 107.95000000000005 and Himawari-9 107.94999999999999, so a computed nearest
 * would hand the seam to the later entry). A test holds each literal to its
 * midpoint and the pick to the distance formula off the seams.
 */
export const SATELLITE_SEAMS = {
  /** GOES-East | GOES-West: (-75.2 + -137.2) / 2. */
  goesEastWest: -106.2,
  /** GOES-West | Himawari-9, 1.75 degrees east of the antimeridian: (-137.2 + 140.7 - 360) / 2. */
  goesWestHimawari: -178.25,
  /** GOES-East | Himawari-9, through 0 degrees: (-75.2 + 140.7) / 2. */
  goesEastHimawari: 32.75,
} as const;

/**
 * The one satellite choice, shared by the frame URL and the composite image:
 * the satellite whose sub-point is nearest the longitude, a seam going to the
 * earlier entry of `SATELLITE_SUB_LONGITUDES`. Both spellings of 180 pick
 * Himawari-9. The longitude is validated to [-180, 180] before it gets here.
 */
export function satelliteFor(longitude: number): GibsSatellite {
  if (longitude < SATELLITE_SEAMS.goesWestHimawari) return 'Himawari-9';
  if (longitude < SATELLITE_SEAMS.goesEastWest) return 'GOES-West';
  if (longitude <= SATELLITE_SEAMS.goesEastHimawari) return 'GOES-East';
  return 'Himawari-9';
}

/**
 * How far from the sub-satellite point a place can be and still be on the picture, in degrees of arc. From 42,164 km
 * (geostationary radius) the edge of an Earth of 6,378.137 km is acos(6378.137 / 42164) = 81.3° away. The limit is 82°
 * because the grid of GOES-East is drawn for 75.0°W, 0.2° from the longitude above: a place that is on the picture must
 * never lose it. Near the edge a tile can still be blank.
 */
export const SATELLITE_VIEW_LIMIT_DEGREES = 82;

/** False when the place is beyond the edge of the Earth as the nearest satellite sees it. */
export function isInSatelliteView(latitude: number, longitude: number): boolean {
  const radians = Math.PI / 180;
  const fromSubPoint = (longitude - SATELLITE_SUB_LONGITUDES[satelliteFor(longitude)]) * radians;
  const arcCosine = Math.cos(latitude * radians) * Math.cos(fromSubPoint);
  return arcCosine >= Math.cos(SATELLITE_VIEW_LIMIT_DEGREES * radians);
}

export class GibsService {
  /** Choose the satellite whose sub-point is nearest the longitude (`satelliteFor`). */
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
   * Get the latest satellite frame for a location: GOES GeoColor, or Himawari-9
   * clean infrared (Band 13).
   * Returns a single frame (satellite animation is not supported — see file header).
   */
  getSatelliteImagery(latitude: number, longitude: number): ImageryFrame[] {
    const sat = this.selectSatellite(longitude);
    const layer = SATELLITE_LAYERS[sat];

    return [
      {
        url: this.buildTileUrl(layer, latitude, longitude, DEFAULT_ZOOM),
        // Request time, kept for the ImageryFrame type; never printed for satellite.
        timestamp: new Date(),
        description: sat === 'Himawari-9'
          ? 'Himawari-9 clean infrared (Band 13) satellite (latest)'
          : `${sat} GeoColor satellite (latest)`
      }
    ];
  }
}

// Singleton instance
export const gibsService = new GibsService();
