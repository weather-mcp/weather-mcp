/** One row of Shom's tide gauge list (`/maregraphie/service/tidegauges`), read on 2027-01-01. Every field optional. */
export interface ShomTideGaugeRow {
  /** A number as text, such as `3` for Brest. */
  shom_id?: unknown;
  /** Upper case with `_` for a space, such as `NOUMEA_NUMBO`. */
  name?: unknown;
  latitude?: unknown;
  longitude?: unknown;
  /** `OK`, `ASYNC`, `OLD`, `KO`, `PB` or `HIDDEN`. Gauges in `ASYNC` and `KO` can be live. */
  state?: unknown;
  /** `RONIM` (Shom's own network), `REFMAR` (partners) or null. */
  reseau?: unknown;
}
