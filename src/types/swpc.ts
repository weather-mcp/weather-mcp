/**
 * Response shapes for the NOAA Space Weather Prediction Center files served from
 * `services.swpc.noaa.gov`: the OVATION aurora grid, the planetary Kp forecast and the
 * NOAA scales file.
 *
 * Every field of an upstream shape is optional, and numbers and strings are nullable,
 * per the project rule for third-party JSON; `utils/spaceWeather.ts` narrows them and
 * parses by field name, never by position or by object key.
 *
 * Verified live 2026-11-30 (see `.devdocs/plan-space-weather-impl.md`): the OVATION file
 * is an object with `"Observation Time"`, `"Forecast Time"`, `"Data Format"`,
 * `coordinates` (65,160 `[lon, lat, probability]` cells, lon 0..359, lat -90..90) and
 * `type`. The Kp file is an array of 81 rows whose `time_tag` carries no `Z`. The scales
 * file is an object keyed `-1,0,1,2,3`; the keys are never read.
 */

/** The OVATION aurora grid, `GET /json/ovation_aurora_latest.json`. */
export interface SwpcOvationResponse {
  'Observation Time'?: string | null;
  'Forecast Time'?: string | null;
  'Data Format'?: string | null;
  /** `[longitude, latitude, probability]`, all integers. */
  coordinates?: Array<Array<number | null> | null> | null;
  type?: string | null;
}

/** One row of `GET /products/noaa-planetary-k-index-forecast.json`. */
export interface SwpcKpRow {
  /** UTC block start, `YYYY-MM-DDTHH:MM:SS` with no zone suffix on the live file. */
  time_tag?: string | null;
  kp?: number | null;
  observed?: string | null;
  noaa_scale?: string | null;
}

/** One entry of `GET /products/noaa-scales.json` (the object's keys are not meaningful). */
export interface SwpcScalesEntry {
  DateStamp?: string | null;
  TimeStamp?: string | null;
  R?: { Scale?: string | null; Text?: string | null; MinorProb?: string | null; MajorProb?: string | null } | null;
  S?: { Scale?: string | null; Text?: string | null; Prob?: string | null } | null;
  G?: { Scale?: string | null; Text?: string | null } | null;
}

/**
 * One entry of `GET /products/alerts.json`: a 30-day log of every SWPC message, newest first.
 * Verified live 2026-12-05 (51 entries, `.devdocs/reports/row-185-swpc-probe-2026-12-04/`).
 * `message` is the whole bulletin, header lines CRLF and body LF; `utils/swpcAlerts.ts` reads
 * it by line name. `issue_datetime` is not read.
 */
export interface SwpcAlertEntry {
  product_id?: string | null;
  issue_datetime?: string | null;
  message?: string | null;
}
