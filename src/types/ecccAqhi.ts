/**
 * Type definitions for the ECCC MSC GeoMet OGC API AQHI collections
 * (https://api.weather.gc.ca/collections/). Keyless, GeoJSON.
 * Every field is optional — third-party response shapes are never trusted.
 * Leaf values are `unknown`: the parser decides what each one is.
 *
 * Collections modelled here:
 *   1. aqhi-stations            — the national AQHI community list
 *   2. aqhi-observations-realtime — latest hourly AQHI observation per community
 *   3. aqhi-forecasts-realtime  — latest public period forecast per community
 */

/** A GeoJSON FeatureCollection as the OGC API returns it. */
export interface EcccAqhiFeatureCollection<F> {
  type?: string;
  features?: (F | null)[];
  numberMatched?: number;
  numberReturned?: number;
}

/** One community in `aqhi-stations`. */
export interface EcccAqhiStationFeature {
  id?: unknown;
  geometry?: {
    type?: string;
    coordinates?: unknown;
  } | null;
  properties?: {
    location_id?: unknown;
    location_name_en?: unknown;
  } | null;
}

/** One community's latest hourly reading in `aqhi-observations-realtime`. */
export interface EcccAqhiObservationFeature {
  properties?: {
    location_id?: unknown;
    location_name_en?: unknown;
    observation_datetime?: unknown;
    aqhi?: unknown;
    special_notes_en?: unknown;
    latest?: unknown;
  } | null;
}

/** One period of a public forecast, keyed by the period name in `forecast_period`. */
export interface EcccAqhiForecastPeriod {
  forecast_period_en?: unknown;
  aqhi?: unknown;
}

/** One community's latest public period forecast in `aqhi-forecasts-realtime`. */
export interface EcccAqhiForecastFeature {
  properties?: {
    aqhi_type?: unknown;
    forecast_type?: unknown;
    location_id?: unknown;
    location_name_en?: unknown;
    publication_datetime?: unknown;
    forecast_period?: Record<string, EcccAqhiForecastPeriod | null | undefined> | null;
  } | null;
}
