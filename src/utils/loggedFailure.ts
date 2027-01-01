/**
 * Logged-failure mark: one log line per upstream failure.
 *
 * The first layer to log a failure owns it. A service that logs a failure
 * marks the error it throws (`markLogged`). A degrading handler (the
 * critical-alert banner, the SPC outlook line, the forecast discussion) reads
 * the mark (`wasLogged`) and writes its own warning only for a failure nobody
 * logged.
 *
 * The mark is NOT a field on the error. It lives in a WeakSet keyed by object
 * identity, so `formatErrorForUser`, `errorTextForCaller`, `Object.keys` and
 * serialization cannot see it, and it never keeps an error alive.
 *
 * Only the degrading handlers may read the mark: the critical-alert banner, the
 * SPC line, the forecast discussion, the forecast thermal-stress lines, the
 * historical storm-report section, the historical observed station-days section,
 * the historical Swedish station section, the historical Swiss station section,
 * the historical English rain section, the historical station history sections of Germany, Austria, Belgium, Czechia, Finland,
 * Denmark with Greenland, Slovenia, Estonia, Canada and Japan,
 * the forecast CPC 6-10 / 8-14 day outlook section,
 * the forecast MET Malaysia district section,
 * the forecast Environment Canada city section,
 * the forecast radar nowcast step (its failure is stated in the answer too),
 * the current-conditions drought line, the current-conditions drought outlook line, the
 * current-conditions snowpack section, the current-conditions Singapore
 * readings section, the get_air_quality Singapore air quality section, the
 * get_air_quality smoke forecast section, the
 * current-conditions Canadian station section, the current-conditions
 * measured station section (Finland, Denmark, Greenland, Faroe Islands, Austria, Sweden, Switzerland,
 * Germany, Slovenia, Czechia, Latvia, Belgium, the Netherlands, Norway), the
 * current-conditions airport report section, the
 * get_space_weather sections, the
 * get_alerts Environment Agency flood warnings section, the get_air_quality
 * ECCC AQHI section, the get_wildfire_info EFFIS fire danger section, the
 * get_river_conditions German gauge section, the get_river_conditions French
 * gauge section, the get_river_conditions Swedish flow section, the get_river_conditions Czech
 * gauge section, the get_river_conditions Swiss and Latvian gauge section, the get_agricultural_weather
 * season total, the get_marine_conditions Australian wave buoy part, the
 * get_marine_conditions rip current section, the get_alerts answer in which Google's
 * alerts stand in for an unread national feed and the office station step
 * (`NOAAService.getOfficeStations`). A
 * contract path never does: it propagates the error whatever the mark says.
 */

const logged = new WeakSet<object>();

/** Record that `error` has already been logged. A non-object is a no-op. Never throws. */
export function markLogged(error: unknown): void {
  if ((typeof error === 'object' && error !== null) || typeof error === 'function') {
    logged.add(error);
  }
}

/** True when `error` was passed to `markLogged`. False for any non-object. */
export function wasLogged(error: unknown): boolean {
  if ((typeof error === 'object' && error !== null) || typeof error === 'function') {
    return logged.has(error);
  }
  return false;
}
