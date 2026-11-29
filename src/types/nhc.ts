/**
 * Response shapes for the National Hurricane Center's `CurrentStorms.json`
 * (`www.nhc.noaa.gov/CurrentStorms.json`), the active-storm index.
 *
 * Every field of an upstream shape is optional, per the project rule for
 * third-party JSON: the parser's job is to narrow, and a required field here
 * would be a promise about someone else's server.
 *
 * Verified 2026-11-29 against the live (empty) feed, NHC's official 2023 sample
 * (`/productexamples/NHC_JSON_Sample.json`) and a real Wayback capture
 * (20240927130457). `intensity` and `pressure` are **strings** upstream, and
 * `movementSpeed` is in **mph** while `intensity` is in knots, so units mix
 * within one record. The nested products carry URLs only, never geometry.
 */

/** The envelope. `activeStorms` is `unknown` until the parser has checked it is an array. */
export interface NhcCurrentStorms {
  activeStorms?: unknown;
}

/** A nested advisory product reference. */
export interface NhcAdvisoryRef {
  advNum?: string;
  issuance?: string;
  url?: string;
}

/** The forecast-cone product reference; the whole object is `null` for a post-tropical or potential cyclone. */
export interface NhcTrackCone {
  advNum?: string;
  issuance?: string;
  kmzFile?: string;
}

/** One raw storm record as the feed publishes it. */
export interface NhcRawStorm {
  id?: string;
  binNumber?: string;
  name?: string;
  classification?: string;
  intensity?: string | number;
  pressure?: string | number;
  latitudeNumeric?: number;
  longitudeNumeric?: number;
  movementDir?: string | number;
  movementSpeed?: string | number;
  lastUpdate?: string;
  publicAdvisory?: NhcAdvisoryRef | null;
  trackCone?: NhcTrackCone | null;
}

/**
 * One storm after parsing: numbers are numbers, an absent or unusable field is
 * `undefined`, and nothing here has been checked for freshness or distance.
 */
export interface NhcStorm {
  id: string;
  name?: string;
  classification?: string;
  /** Maximum sustained wind, knots as published. */
  intensityKt?: number;
  /** Minimum central pressure, millibars as published. */
  pressureMb?: number;
  /** Centre latitude, degrees; south negative. */
  latitude: number;
  /** Centre longitude, degrees; west negative. */
  longitude: number;
  /** Direction of movement, degrees. */
  movementDir?: number;
  /** Speed of movement, **mph** as published. */
  movementSpeedMph?: number;
  /** Record time, as published (ISO string; not yet validated). */
  lastUpdate?: string;
  advisoryNumber?: string;
  advisoryIssued?: string;
  /** The cone KMZ URL as published; not yet checked against the allowlist. */
  coneUrl?: string;
}
