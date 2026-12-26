/**
 * MET Norway's MetAlerts 2.0 list as GeoJSON (`current.json?lang=en`). Only the fields that are read.
 *
 * Third-party JSON, so every field is optional and nullable, and `src/utils/metAlertsMatch.ts` tests the
 * type of each value before it uses it. Shape recorded 2026-12-25: the interval is on the feature and
 * not in `properties`, its times end in `+00:00`, and no field holds the time of issue.
 */

export interface MetAlertsProperties {
  /** The CAP identifier. MeteoAlarm's copy of the same message has the same one. */
  id?: string | null;
  area?: string | null;
  event?: string | null;
  eventAwarenessName?: string | null;
  /** "2; yellow; Moderate". */
  awareness_level?: string | null;
  /** "Yellow", with a capital. */
  riskMatrixColor?: string | null;
  severity?: string | null;
  certainty?: string | null;
  title?: string | null;
  description?: string | null;
  instruction?: string | null;
  consequences?: string | null;
  status?: string | null;
  /** "Alert", "Update" or "Cancel". An end arrives as a green "Update". */
  type?: string | null;
}

export interface MetAlertsFeature {
  /** `Polygon` or `MultiPolygon`; positions are `[lon, lat]`. */
  geometry?: { type?: string | null; coordinates?: unknown } | null;
  properties?: MetAlertsProperties | null;
  when?: { interval?: (string | null)[] | null } | null;
}

export interface MetAlertsResponse {
  features?: (MetAlertsFeature | null)[] | null;
  /** When the list was made. Not the time of the last change to a warning. */
  lastChange?: string | null;
}
