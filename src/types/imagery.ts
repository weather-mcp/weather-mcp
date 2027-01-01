/**
 * Type definitions for weather imagery data
 * Supports NOAA radar/satellite and RainViewer precipitation radar
 */

/**
 * Weather imagery type
 */
export type ImageryType = 'radar' | 'satellite' | 'precipitation';

/**
 * Satellite imagery layer options
 */
export type SatelliteLayer = 'visible' | 'infrared' | 'water_vapor' | 'shortwave_infrared';

/**
 * Radar layer options
 */
export type RadarLayer = 'base_reflectivity' | 'composite_reflectivity' | 'precipitation';

/**
 * Weather imagery request parameters
 */
export interface WeatherImageryParams {
  latitude: number;
  longitude: number;
  type: ImageryType;
  animated?: boolean;
  /**
   * Opt in to a finished picture, returned as an MCP image content block
   * alongside the text: for radar/precipitation, the radar overlay composited
   * onto a NASA GIBS base map; for satellite, the latest GOES GeoColor scan
   * (Americas, eastern Pacific) or Himawari-9 infrared scan (East Asia,
   * Australia, western Pacific), outlines drawn where they show (elsewhere a
   * no-coverage note and no image). Either way a location marker, latest
   * frame only — see docs/plans/composited-imagery-plan.md (D1, D3) and
   * .devdocs/plan-satellite-composite.md.
   */
  composite?: boolean;
}

/**
 * A content block in a get_weather_imagery result.
 *
 * MCP allows mixed content arrays, so a composited request returns
 * `[text, image]`: clients that render images show the finished map, and
 * text-only clients ignore the image block per protocol and still get the
 * complete URL-based answer (D4).
 */
export type ImageryContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string };

/**
 * Single imagery frame
 */
export interface ImageryFrame {
  url: string;
  timestamp: Date;
  description?: string;
  /** Set on RainViewer forecast (nowcast) frames only. */
  forecast?: true;
  /**
   * Satellite frames only: the `layer-time-actual` instant from one HEAD made
   * for this answer on the frame's own URL, or `null` when the tile service did
   * not report one (or the HEAD failed). Absent on radar frames and on a
   * satellite frame no handler asked about; the formatter then says the time was
   * not reported. It labels that response only — a later fetch of the same
   * `default` URL may show a different scan.
   */
  scanTime?: Date | null;
}

/**
 * Weather imagery response
 */
export interface WeatherImageryResponse {
  type: ImageryType;
  location: {
    latitude: number;
    longitude: number;
  };
  coverage: string;
  resolution?: string;
  source: string;
  animated: boolean;
  frames: ImageryFrame[];
  /** Radar only: the newest observed frame (`newestRadarFrame`), chosen once for the text and the map. */
  newestFrame?: ImageryFrame;
  generatedAt: Date;
  disclaimer?: string;
  /** Why there is no frame, where that is known: the place is out of the satellites' view. */
  noFrameReason?: string;
}

/**
 * RainViewer API response types
 */
export interface RainViewerFrame {
  time: number;  // Unix timestamp
  path: string;  // Relative path to tile
}

export interface RainViewerResponse {
  version: string;
  generated: number;  // Unix timestamp
  host: string;
  radar: {
    past: RainViewerFrame[];
    // Live checks (2026-07-16) found this empty and it may be absent
    // entirely — treat missing/empty as the normal case, not an error.
    nowcast?: RainViewerFrame[];
  };
  satellite?: {
    infrared: RainViewerFrame[];
  };
}

/**
 * NOAA radar station information
 */
export interface NOAARadarStation {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
  elevation: number;
  distance?: number;  // Distance from query point in km
}
