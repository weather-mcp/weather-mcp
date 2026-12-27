/**
 * Response shapes for the USDA NRCS AWDB REST service
 * (`wcc.sc.egov.usda.gov/awdbRestApi/services/v1`): the SNOTEL station list and
 * the daily data call.
 *
 * Every field of an upstream shape is optional, and numbers are `number | null`,
 * per the project rule for third-party JSON; `utils/snowpack.ts` narrows them.
 *
 * Verified live 2026-11-30 (see `.devdocs/plan-snotel-snowpack-impl.md` T1):
 * the station list is a JSON array of 919 rows; the data call is an array with
 * one entry per requested triplet, each carrying `data[]` with one element per
 * `elementCode`, in no fixed order (SNWD came first). SNWD values carry no
 * `median`. A young site (begun 2024) returns WTEQ with no `median` and no
 * `timingCentralTendencies`. An unknown triplet answers 200 with `[]`.
 */

/** One row of `GET /stations?stationTriplets=*:*:SNTL&activeOnly=true`. */
export interface SnotelStationRow {
  stationTriplet?: string | null;
  stationId?: string | null;
  stateCode?: string | null;
  networkCode?: string | null;
  name?: string | null;
  /** Feet. */
  elevation?: number | null;
  latitude?: number | null;
  longitude?: number | null;
  beginDate?: string | null;
  endDate?: string | null;
}

export interface SnotelElementInfo {
  elementCode?: string | null;
  storedUnitCode?: string | null;
}

export interface SnotelValue {
  date?: string | null;
  value?: number | null;
  median?: number | null;
}

export interface SnotelMedianPeak {
  month?: number | null;
  day?: number | null;
  value?: number | null;
}

export interface SnotelDataElement {
  stationElement?: SnotelElementInfo | null;
  timingCentralTendencies?: {
    medianPeak?: SnotelMedianPeak | null;
    /** "Median month and day in which snow water equivalent meltout occurs" (AWDB). */
    medianMeltout?: { month?: number | null; day?: number | null } | null;
  } | null;
  values?: SnotelValue[] | null;
}

/** One entry of `GET /data`. */
export interface SnotelDataEntry {
  stationTriplet?: string | null;
  data?: SnotelDataElement[] | null;
}
