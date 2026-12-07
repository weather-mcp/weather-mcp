/**
 * Response shapes for NOAA CO-OPS (Tides & Currents), as measured live 2026-11-29.
 *
 * Every field of a third-party response is optional: the parser in
 * `src/utils/tides.ts` narrows, and a required field here would be a promise about
 * someone else's server. Every datagetter value is a **string**, including numbers.
 *
 * Index: `api.tidesandcurrents.noaa.gov/mdapi/prod/webapi/stations.json?type=waterlevels|tidepredictions`
 * Data:  `api.tidesandcurrents.noaa.gov/api/prod/datagetter` (`product=predictions|water_level`)
 */

/** One row of a station index. `greatlakes` is on the water-level list only. */
export interface CoopsStation {
  id?: string;
  name?: string;
  lat?: number;
  lng?: number;
  state?: string;
  greatlakes?: boolean;
  /** Tide-prediction list only: "R" reference or "S" subordinate. */
  type?: string;
  reference_id?: string;
  /** Present as an object only on the `expand=sensors` index; its `sensors` is an array, `null`, or absent. */
  sensors?: unknown;
}

/** The index envelope. `stations` stays `unknown` until the parser has checked it. */
export interface CoopsStationsResponse {
  count?: number;
  stations?: unknown;
}

/** One high or low tide: `t` is a UTC wall clock `YYYY-MM-DD HH:MM` (time_zone=gmt), no zone marker. */
export interface CoopsPredictionEntry {
  t?: string;
  v?: string;
  /** "H" or "L" for `interval=hilo`. */
  type?: string;
}

export interface CoopsPredictionsResponse {
  predictions?: unknown;
}

/** One water-level reading. `q` is "p" preliminary, "v" verified. */
export interface CoopsWaterLevelEntry {
  t?: string;
  v?: string;
  s?: string;
  f?: string;
  q?: string;
}

export interface CoopsWaterLevelResponse {
  metadata?: { id?: string; name?: string; lat?: string; lon?: string };
  data?: unknown;
}

/** An error answer. It arrives as HTTP 200 as well as 400, so it is never assumed to be a failure status. */
export interface CoopsErrorResponse {
  error?: { message?: string };
}

/** One sensor of an `expand=sensors` index row. `status` is the number 1 (active) or 0; the parser narrows both. */
export interface CoopsSensor {
  name?: unknown;
  status?: unknown;
  message?: unknown;
}

/** One `product=water_temperature` reading. `t` is a UTC wall clock, `v` degrees C (metric), `f` comma-separated 0/1 flags. */
export interface CoopsWaterTempEntry {
  t?: string;
  v?: string;
  f?: string;
}
