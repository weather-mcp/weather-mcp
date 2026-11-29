/**
 * Response shapes for the NOAA Storm Prediction Center convective-outlook
 * GeoJSON layers (`spc.noaa.gov/products/outlook/day{1,2,3}otlk_cat.lyr.geojson`).
 *
 * Every field of an upstream shape is optional, per the project rule for
 * third-party JSON: the parser's job is to narrow, and a required field here
 * would be a promise about someone else's server. `coordinates` and
 * `geometries` stay `unknown` because their depth depends on the geometry
 * type; `spcOutlook.ts` walks them with explicit guards.
 *
 * Verified against SPC's archive 2026-11-28 (day 1, 2025-04-02, 2026-04-28,
 * 2025-12-15, 2026-02-01) and the live day 1/2/3 files; see
 * `.devdocs/plan-nws-discussion-spc-outlook-impl.md` GD3 and GD4.
 */

/** A GeoJSON geometry as SPC publishes it (`[lon, lat]` positions). */
export interface SpcGeometry {
  type?: string;
  coordinates?: unknown;
  geometries?: unknown;
}

/**
 * Feature properties. `DN` is SPC's own category number (TSTM 2, MRGL 3,
 * SLGT 4, ENH 5, MDT 6, HIGH 8; 0 on the quiet-day placeholder). `VALID` and
 * `EXPIRE` are compact UTC `YYYYMMDDHHMM`; the `_ISO` twins carry an offset
 * and are absent from archive files up to at least 2025-12-15.
 */
export interface SpcFeatureProperties {
  DN?: number;
  LABEL?: string;
  LABEL2?: string;
  VALID?: string;
  EXPIRE?: string;
  ISSUE?: string;
  VALID_ISO?: string;
  EXPIRE_ISO?: string;
  ISSUE_ISO?: string;
}

export interface SpcFeature {
  type?: string;
  geometry?: SpcGeometry | null;
  properties?: SpcFeatureProperties | null;
}

export interface SpcFeatureCollection {
  type?: string;
  features?: SpcFeature[];
}
