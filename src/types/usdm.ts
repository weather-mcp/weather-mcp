/**
 * Response shapes for the US Drought Monitor county statistics API
 * (`usdmdataservices.unl.edu/api/CountyStatistics/GetDroughtSeverityStatisticsByAreaPercent`)
 * and the Census geographies coordinate lookup
 * (`geocoding.geo.census.gov/geocoder/geographies/coordinates`).
 *
 * Every field of an upstream shape is optional, per the project rule for
 * third-party JSON; `droughtMonitor.ts` narrows them.
 *
 * Verified live 2026-11-30 (see `.devdocs/plan-usdm-drought-impl.md` T1): with
 * `Accept: application/json` the USDM body is a JSON array whose `d0`..`d4`
 * are JSON numbers and whose `mapDate` is `YYYY-MM-DDT00:00:00`. `statisticsType=1`
 * is cumulative (`d0 >= d1 >= ... >= d4`; `none + d0 = 100`).
 */

/** One USDM map week for one county, as the API publishes it. */
export interface UsdmCountyRow {
  mapDate?: string | null;
  fips?: string | null;
  county?: string | null;
  state?: string | null;
  none?: number | null;
  d0?: number | null;
  d1?: number | null;
  d2?: number | null;
  d3?: number | null;
  d4?: number | null;
  validStart?: string | null;
  validEnd?: string | null;
  statisticFormatID?: number | null;
}

/** One entry of the Census `Counties` layer. Only `GEOID` is read. */
export interface CensusCounty {
  GEOID?: string | null;
  NAME?: string | null;
}

/** The Census geographies answer; `geographies` is `{}` outside coverage. */
export interface CensusGeographiesResponse {
  result?: {
    geographies?: {
      Counties?: CensusCounty[] | null;
    } | null;
  } | null;
}
