/**
 * NOAA Climate Prediction Center 6-10 and 8-14 day outlook, as the ArcGIS
 * point query answers it (mapservices.weather.noaa.gov, verified live
 * 2026-12-05). Every field of third-party JSON is optional, and each is read
 * from `unknown` by `parseCpcOutlookLayer`.
 *
 * Measured types: `prob` is a JSON number (esriFieldTypeDouble), the three
 * dates are epoch-ms numbers at 00:00 UTC, `cat` is a string.
 */
export interface CpcOutlookAttributes {
  fcst_date?: number;
  start_date?: number;
  end_date?: number;
  prob?: number;
  cat?: string;
}

export interface CpcOutlookFeature {
  attributes?: CpcOutlookAttributes;
}

export interface CpcOutlookResponse {
  features?: CpcOutlookFeature[];
  error?: { code?: number; message?: string };
}
