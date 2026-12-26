/**
 * NVE's avalanche forecast (`api01.nve.no`, version 6.3.2), as JSON. Only the fields that are read.
 *
 * Third-party JSON, so every field is optional and `unknown`, and `src/utils/avalancheForecast.ts` tests each
 * value before it uses it. Shapes recorded 2026-12-26.
 */

/** One row of `/Region/0`. */
export interface NveRegion {
  Id?: unknown;
  Name?: unknown;
  /** `A` is rated every day in winter, `B` only when level 4 or 5 is expected. */
  TypeName?: unknown;
  /** One text with "lat,lon lat,lon …", in a list. */
  Polygon?: unknown;
}

/** One row of `/Warning/Region/{id}/2/{from}/{to}`: one region on one day. A day with no rating has a row too. */
export interface NveWarning {
  /** 0 on a day with no rating. */
  RegId?: unknown;
  RegionId?: unknown;
  /** A text: "0" (not rated) to "5". */
  DangerLevel?: unknown;
  /** "3 Considerable", or `null` with no rating. */
  DangerLevelName?: unknown;
  /** "2026-12-26T00:00:00", with no zone. */
  ValidFrom?: unknown;
  /** The short outlook: a level and a main text only. */
  IsTendency?: unknown;
  MainText?: unknown;
  /** With fractions of a second and no zone. On a day with no rating it is the start of the day, which is no time of issue. */
  PublishTime?: unknown;
  /** "Not given", or for example "Large natural avalanches". */
  EmergencyWarning?: unknown;
  AvalancheProblems?: unknown;
  AvalancheAdvices?: unknown;
  MountainWeather?: unknown;
  /** The five texts below are Norwegian, also when English is asked for. */
  AvalancheDanger?: unknown;
  SnowSurface?: unknown;
  CurrentWeaklayers?: unknown;
  LatestAvalancheActivity?: unknown;
  LatestObservations?: unknown;
}

export interface NveProblem {
  AvalancheProblemTypeName?: unknown;
  /** The name is spelt this way by NVE. */
  TriggerSenitivityPropagationDestuctiveSizeText?: unknown;
  /** Slope directions: eight characters of 0 and 1, clockwise from north. "11110001" is N, NE, E, SE and NW. */
  ValidExpositions?: unknown;
  /** The upper height in metres, or the only one. */
  ExposedHeight1?: unknown;
  /** The lower height in metres with codes 3 and 4. With 1 and 2 it is 0 or a leftover. */
  ExposedHeight2?: unknown;
  /** 0 not given, 1 above, 2 below, 3 above the one and below the other, 4 between. */
  ExposedHeightFill?: unknown;
}
