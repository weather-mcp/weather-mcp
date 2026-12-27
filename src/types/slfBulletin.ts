/**
 * SLF's avalanche bulletin (`aws.slf.ch`, CAAML as GeoJSON, version 5). Only the fields that are read.
 *
 * Third-party JSON, so every field is optional and `unknown`, and `src/utils/slfBulletin.ts` tests each value before
 * it uses it. Shapes recorded 2026-12-27, for four moments of 2026.
 */

/** The whole answer: one feature for each warning region of Switzerland and Liechtenstein. */
export interface SlfCollection {
  /** `FeatureCollection`. */
  type?: unknown;
  features?: unknown;
}

export interface SlfFeature {
  /** The number of the region as a text, "5123". */
  id?: unknown;
  /** A `Polygon` with one closed ring, positions as `lon,lat`. */
  geometry?: unknown;
  properties?: unknown;
}

/** A region without a level has `regions` and an empty `fill` only: none of the other fields is there. */
export interface SlfProperties {
  bulletinID?: unknown;
  /** One entry: `{ regionID: "CH-5123", name: "Davos" }`. */
  regions?: unknown;
  /** `{ startTime, endTime }`, UTC with `Z`. */
  validTime?: unknown;
  nextUpdate?: unknown;
  publicationTime?: unknown;
  dangerRatings?: unknown;
  avalancheProblems?: unknown;
}

/** The first entry is not always the highest: on a spring day "moderate, all day" came before "considerable, later". */
export interface SlfRating {
  /** `low`, `moderate`, `considerable`, `high`, `very_high`, `no_rating` or `no_snow`. */
  mainValue?: unknown;
  /** `all_day`, `earlier` or `later`. */
  validTimePeriod?: unknown;
  /** `{ CH: { subdivision: "minus" | "neutral" | "plus" } }`. */
  customData?: unknown;
}

export interface SlfProblem {
  /** `wind_slab`, `wet_snow`, `no_distinct_avalanche_problem` and others. */
  problemType?: unknown;
  /** The level for this problem, with the words of `mainValue`. */
  dangerRatingValue?: unknown;
  validTimePeriod?: unknown;
  /** English, with `<br/>` in it. */
  comment?: unknown;
  /** `{ CH: { coreZoneText } }`: SLF's own sentence on slopes and heights. Wet snow problems have none. */
  customData?: unknown;
}
