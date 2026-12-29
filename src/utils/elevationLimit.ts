/**
 * The one test of "within N metres of the point's elevation" for the measured station sections. Pure.
 *
 * Heights have one or two decimals, and a binary difference of two such numbers is not exact:
 * 300.6 - 100.6 is 200.00000000000003. Without a margin a station at exactly the limit is lost or kept by
 * chance. The margin is far above that error and far below any published step, so 200.1 m stays out.
 */

/** The margin for the rounding error of a difference, in metres. */
const ROUNDING_MARGIN_M = 1e-6;

/** Whether two heights differ by at most `limitM` metres; the limit itself passes. A NaN never does. */
export function isWithinElevationLimit(stationElevationM: number, elevationM: number, limitM: number): boolean {
  return Math.abs(stationElevationM - elevationM) <= limitM + ROUNDING_MARGIN_M;
}
