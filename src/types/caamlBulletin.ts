/**
 * An avalanche bulletin file in CAAML v6 (JSON), as the warning services of Austria and the Italian Alps publish
 * it. Only the fields that are read.
 *
 * Third-party JSON, so every field is optional and `unknown`, and `src/utils/regionalAvalanche.ts` tests each value
 * before it uses it. Shapes recorded 2026-12-27, for five moments of 2026.
 */

/** One file. A service with nothing to say was never seen; an empty list is a failure here. */
export interface CaamlBulletins {
  bulletins?: unknown;
}

/** One bulletin is for many regions, also of other services. A region with no level is in no bulletin. */
export interface CaamlBulletin {
  publicationTime?: unknown;
  /** `{ startTime, endTime }`, UTC with `Z`: 16:00 to 16:00, and in AINEVA's files from midnight to midnight in Italy. */
  validTime?: unknown;
  /** `{ name, regionID: "AT-07-21" }` each. The names in AINEVA's files are not those of the numbers, so `name` is not read. */
  regions?: unknown;
  dangerRatings?: unknown;
  avalancheProblems?: unknown;
  /** `{ highlights, comment }`, English, with `<br/>` in it. */
  avalancheActivity?: unknown;
}

/** The first entry is often not the highest. */
export interface CaamlRating {
  /** `low`, `moderate`, `considerable`, `high`, `very_high`, `no_rating` or `no_snow`. */
  mainValue?: unknown;
  /** `{ lowerBound, upperBound }`, each a text: metres, or `treeline`. `{}` occurs. */
  elevation?: unknown;
  /** `all_day`, `earlier` or `later`. */
  validTimePeriod?: unknown;
}

export interface CaamlProblem {
  /** `wind_slab`, `persistent_weak_layers` and others. */
  problemType?: unknown;
  elevation?: unknown;
  validTimePeriod?: unknown;
  /** The level for this problem. The files of April 2026 have none. */
  dangerRatingValue?: unknown;
  /** `N`, `NE` and so on, in no fixed order. */
  aspects?: unknown;
}
