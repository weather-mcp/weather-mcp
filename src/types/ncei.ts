/**
 * Type definitions for the NOAA NCEI Climate Data Online (CDO) API v2.
 *
 * Documentation: https://www.ncei.noaa.gov/support/access-data-service-api-user-documentation
 */

/**
 * Pagination/result metadata returned by CDO list endpoints.
 */
export interface NCEIResultMetadata {
  resultset?: {
    offset: number;
    count: number;
    limit: number;
  };
}

/**
 * A weather station as returned by the CDO /stations endpoint.
 *
 * Third-party JSON: the service narrows every field at the read site
 * (`findNearbyStations` in `src/services/ncei.ts`) and never trusts these types.
 * Live row, 2026-12-07: `{"elevation":1673,"elevationUnit":"METERS","name":"BOULDER, CO US",
 * "latitude":39.99282,"longitude":-105.26683,"id":"GHCND:USC00050848",…}`
 * (`tests/fixtures/ncei-stations-boulder-normal-dly.json`).
 */
export interface NCEIStation {
  id: string; // e.g. "GHCND:USW00024233"
  name: string; // e.g. "SEATTLE TACOMA AIRPORT, WA US"
  latitude: number;
  longitude: number;
  elevation?: number;
  elevationUnit?: string; // "METERS" in every row seen live
  datacoverage?: number; // 0..1 fraction of available data
  mindate?: string; // ISO date
  maxdate?: string; // ISO date
}

/**
 * Response from the CDO /stations endpoint.
 */
export interface NCEIStationsResponse {
  metadata?: NCEIResultMetadata;
  /** Each row is narrowed from `unknown` before use. */
  results?: unknown;
}

/**
 * A single climate-normals data value from the CDO /data endpoint.
 */
export interface NCEIDataPoint {
  date: string; // ISO datetime (reference year, e.g. "2010-07-15T00:00:00")
  datatype: string; // e.g. "DLY-TMAX-NORMAL"
  station: string;
  attributes?: string;
  value: number;
}

/**
 * Response from the CDO /data endpoint.
 */
export interface NCEIDataResponse {
  metadata?: NCEIResultMetadata;
  results?: NCEIDataPoint[];
}

/**
 * A `/stations` row after narrowing, annotated with its distance (km) from the
 * query point. `name`, `elevation` and `elevationUnit` stay `unknown` until the
 * station record is built.
 */
export interface NCEIStationWithDistance {
  id: string;
  latitude: number;
  longitude: number;
  name: unknown;
  elevation: unknown;
  elevationUnit: unknown;
  distanceKm: number;
}
