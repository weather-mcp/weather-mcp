/**
 * Type definitions for the MSC GeoMet weather-alerts API (Environment and
 * Climate Change Canada) — https://api.weather.gc.ca/collections/weather-alerts
 *
 * This is a keyless OGC API Features endpoint (`f=json`), **not CAP-shaped**.
 * Live verification (2026-08-13, see "MSC GeoMet (Canada)" in
 * `docs/plans/international-alerts-plan.md`) found the real property set below —
 * there is no severity/urgency/certainty anywhere, so none is typed or
 * invented here. All properties are optional: presence is not guaranteed
 * for every feature, and a live response has been observed with several of
 * them (`risk_colour_en`, `confidence_en`, `impact_en`) set to `null`.
 *
 * `status_en` has been observed with the value `"ended"` — ended items
 * **remain in the collection** and must be filtered client-side (see
 * `filterActiveGeoMetAlerts` in `../services/geomet.js`). French `_fr`
 * twins are typed (present in every live feature) but unused in v1 — see
 * D9 "French output on GeoMet" in the plan doc.
 */

/** A single weather-alerts feature's properties, as returned by GeoMet. */
export interface GeoMetAlertProperties {
  /** e.g. "warning" | "watch" | "advisory" | "statement" (not an enum — render whatever the source sends). */
  alert_type?: string;
  alert_name_en?: string;
  alert_name_fr?: string;
  alert_short_name_en?: string;
  alert_short_name_fr?: string;
  /** The alert body, verbatim — must render unaltered per ECCC terms. */
  alert_text_en?: string;
  alert_text_fr?: string;
  /** The affected area's human-readable name. */
  feature_name_en?: string;
  feature_name_fr?: string;
  /** Two-letter province/territory code, e.g. "SK", "ON". */
  province?: string;
  /** Observed value: "ended" (case varies) — ended items remain in the collection. */
  status_en?: string;
  status_fr?: string;
  risk_colour_en?: string | null;
  risk_colour_fr?: string | null;
  confidence_en?: string | null;
  confidence_fr?: string | null;
  impact_en?: string | null;
  impact_fr?: string | null;
  /** ISO 8601 timestamp of when the alert was published. */
  publication_datetime?: string;
  /** ISO 8601 timestamp of when the alert became valid. */
  validity_datetime?: string;
  /** ISO 8601 timestamp of when the underlying event is expected to end. */
  event_end_datetime?: string;
  /** ISO 8601 timestamp after which the alert record itself expires. */
  expiration_datetime?: string;
  alert_code?: string;
  feature_id?: string;
}

/** GeoJSON-shaped geometry as returned by GeoMet. Coordinates are not consumed in v1 (bbox intersection is server-side; see D4). */
export interface GeoMetGeometry {
  type: string;
  coordinates?: unknown;
}

/** A single OGC API Features feature from the `weather-alerts` collection. */
export interface GeoMetAlertFeature {
  type: 'Feature';
  id?: string;
  geometry?: GeoMetGeometry;
  properties: GeoMetAlertProperties;
}

/** The `weather-alerts/items` collection response. */
export interface GeoMetFeatureCollection {
  type?: 'FeatureCollection';
  features?: GeoMetAlertFeature[];
  /**
   * Total matching feature count for the query. `0` is the documented
   * happy-path empty result (HTTP 200, not an error) — see D4/plan.
   */
  numberMatched?: number;
  /**
   * Feature count of this page. A whole number above the rows the page holds means rows are missing,
   * and the alert read is then complete only when `numberMatched` equals the distinct features read.
   * Any other value is ignored.
   */
  numberReturned?: number;
  /**
   * OGC API link list. Typed `unknown` because it is read defensively: only a
   * plain-object member whose `rel` is the string `'next'` counts, and its
   * `href` is never read (the next offset is computed, never taken from upstream).
   */
  links?: unknown;
}

/**
 * Set on a `getAlerts` answer whose read stopped short of the whole collection
 * (a `next` link or a larger known total was still outstanding). `read` is
 * the distinct feature count (by GeoJSON `id` and `feature_id`) across every page read, before
 * the ended / expiry filter. `matched` is the largest known total: a valid
 * `numberMatched` seen on any page, or the distinct features read so far plus the rows a page counted
 * in `numberReturned` and did not hold. It is present only when it is greater than `read`.
 */
export interface GeoMetIncompleteRead {
  matched?: number;
  read: number;
}

/**
 * The active alerts `getAlerts` returns. A plain array means the read was
 * complete; `incomplete` is attached only when it was not.
 */
export type GeoMetAlertList = GeoMetAlertFeature[] & { readonly incomplete?: GeoMetIncompleteRead };

/**
 * A bilingual text field of the `marineweather-realtime` collection. Only `en` is read. Live
 * (2026-12-17): every name, status and type is `{ en, fr }`.
 */
export interface GeoMetLocalized {
  en?: string | null;
  fr?: string | null;
}

/**
 * One warning event of a marine zone's location (part). Live: `{ name, type, category, status }`,
 * `status.en` is `IN EFFECT` or `ENDED`. No start or end time exists on it.
 */
export interface GeoMetMarineEvent {
  name?: GeoMetLocalized | null;
  type?: GeoMetLocalized | null;
  category?: GeoMetLocalized | null;
  status?: GeoMetLocalized | null;
}

/** One named part of a zone with its events. `events` is `unknown` until a reader has checked it. */
export interface GeoMetMarineLocation {
  name?: GeoMetLocalized | null;
  events?: unknown;
}

/**
 * The properties of a marine zone feature (live 2026-12-17). The zone's own name is at
 * `area.value.en`; the forecast blocks are present but never read.
 */
export interface GeoMetMarineProperties {
  /** ISO 8601 UTC time of the zone's marine page (`2026-12-17T23:12:51Z`). */
  lastUpdated?: string | null;
  area?: { value?: GeoMetLocalized | null } | null;
  warnings?: { locations?: unknown } | null;
  /** Each location can have a `statusStatement`, such as `Forecasts have ended for the season.` */
  regularForecast?: { locations?: unknown } | null;
}

/** One feature of `marineweather-realtime`. Untrusted third-party JSON: every member optional. */
export interface GeoMetMarineFeature {
  type?: string;
  id?: string | number;
  geometry?: { type?: string; coordinates?: unknown } | null;
  properties?: unknown;
}
