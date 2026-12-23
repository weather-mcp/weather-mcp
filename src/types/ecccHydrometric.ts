/**
 * Type definitions for the ECCC MSC GeoMet OGC API hydrometric collections
 * (https://api.weather.gc.ca/collections/). Keyless, GeoJSON.
 * Every field is optional — third-party response shapes are never trusted.
 *
 * Collections modelled here:
 *   1. hydrometric-stations  — the national station list, one request (`properties=` cut)
 *   2. hydrometric-realtime  — readings per station (newest first by DATETIME)
 *
 * Neither collection carries a flood stage or typical range.
 */

/** GeoJSON `Point`: coordinates are [longitude, latitude]. */
export interface EcccPointGeometry {
  type?: string;
  coordinates?: [number, number];
}

/** GeoJSON FeatureCollection envelope common to both collections. */
export interface EcccFeatureCollection<T> {
  type?: string;
  features?: T[];
  numberMatched?: number;
  numberReturned?: number;
  /** OGC page links; an entry with `rel` `next` says that more rows follow. Read by `rel` only. */
  links?: unknown;
}

export interface EcccStationProperties {
  STATION_NUMBER?: string; // e.g. "05BH004"
  IDENTIFIER?: string; // Same value as STATION_NUMBER
  STATION_NAME?: string;
  PROV_TERR_STATE_LOC?: string;
  STATUS_EN?: string; // "Active" | "Discontinued"
  REAL_TIME?: number | string; // A JSON number live (0 | 1, 2026-12-03); the string form is tolerated
}

export interface EcccStationFeature {
  type?: string;
  id?: string;
  geometry?: EcccPointGeometry;
  properties?: EcccStationProperties;
}

export interface EcccRealtimeProperties {
  STATION_NUMBER?: string;
  DATETIME?: string; // UTC ISO 8601
  LEVEL?: number | null;
  DISCHARGE?: number | null;
  LEVEL_SYMBOL_EN?: string | null; // "None", or a qualifier such as ice or estimated
  DISCHARGE_SYMBOL_EN?: string | null;
}

export interface EcccRealtimeFeature {
  type?: string;
  id?: string;
  geometry?: EcccPointGeometry | null;
  properties?: EcccRealtimeProperties;
}

/** Response from `hydrometric-stations/items`. */
export type EcccStationCollection = EcccFeatureCollection<EcccStationFeature>;

/** Response from `hydrometric-realtime/items`. */
export type EcccRealtimeCollection = EcccFeatureCollection<EcccRealtimeFeature>;
