/**
 * The answer of the NWS image service `ndgd_smoke_sfc_1hr_avg_time` to an `identify` request with
 * `returnCatalogItems=true` (mapservices.weather.noaa.gov, read live on 2026-12-26).
 *
 * `properties.Values[i]` belongs to `catalogItems.features[i]`, and the order is not by time. The values are
 * strings in kg/m³ (`"1.1124e-09"`), whatever the service's own unit text says. A point outside the grid gives
 * `0`, and a point outside every raster gives an empty list. An error can arrive with HTTP 200.
 *
 * Third-party JSON: every field is optional and `unknown`.
 */
export interface SmokeIdentifyResponse {
  error?: unknown;
  properties?: { Values?: unknown } | null;
  catalogItems?: { features?: unknown } | null;
}

/** The fields read of `catalogItems.features[i].attributes`. Both times are epoch milliseconds. */
export interface SmokeCatalogAttributes {
  idp_subset?: unknown;
  idp_issueddate?: unknown;
  idp_validtime?: unknown;
}
