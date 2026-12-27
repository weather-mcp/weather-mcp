/**
 * Type definitions for the UK Environment Agency (EA) flood-monitoring API
 * (https://environment.data.gov.uk/flood-monitoring/). Keyless, JSON.
 * Every field is optional — third-party response shapes are never trusted.
 *
 * Endpoints modelled here:
 *   1. GET /id/stations?lat&long&dist&parameter=level   — station list
 *   2. GET /id/stations/{ref}?_view=full                — single station detail
 *   3. GET /data/readings?latest&parameter=level         — national bulk latest readings
 *   4. GET /id/floods?lat&long&dist                     — flood warnings and alerts at a point
 *   5. GET /id/stations?parameter=rainfall               — national list of rain gauges
 *   6. GET /id/stations/{ref}/readings?parameter=rainfall&since&_limit — one gauge's rain readings
 */

/**
 * Flood-stage threshold fields, as returned on the per-station detail
 * endpoint (`/id/stations/{ref}?_view=full`). Not present on the station
 * list endpoint, where `stageScale` instead arrives as a URL string — see
 * `EAStation.stageScale`.
 */
export interface EAStageScale {
  '@id'?: string;
  datum?: number;
  highestRecent?: {
    '@id'?: string;
    dateTime?: string; // ISO 8601 datetime
    value?: number;
  };
  maxOnRecord?: {
    '@id'?: string;
    dateTime?: string; // ISO 8601 datetime
    value?: number;
  };
  minOnRecord?: {
    '@id'?: string;
    dateTime?: string; // ISO 8601 datetime
    value?: number;
  };
  scaleMax?: number;
  typicalRangeHigh?: number;
  typicalRangeLow?: number;
}

/**
 * A single reading, as returned inline on a measure's `latestReading` when
 * fetched via `/id/stations/{ref}?_view=full`. On the plain station-list
 * endpoint `latestReading` instead arrives as a URL string identifying this
 * resource, not the object itself — see `EAMeasure.latestReading`. This is
 * the same flat-typed-field trap as issue #84 on a second upstream: a field
 * typed flat but object on the wire, compared silently and never matching.
 * Consumers must narrow on `typeof === 'object'` before reading `value`.
 */
export interface EAReading {
  '@id'?: string;
  date?: string; // Calendar date, e.g. "2026-09-02"
  dateTime?: string; // ISO 8601 datetime
  measure?: string; // URL identifying the measure this reading belongs to
  value?: number;
}

/**
 * One measure (e.g. water level, or a specific sensor) published for a
 * station. `period` is the publication interval in seconds: 900 (15 minutes) for
 * every stage measure of a river gauge, and 3,600 for 492 other level measures,
 * boreholes among them (national list, 2026-12-24).
 */
export interface EAMeasure {
  '@id'?: string;
  parameter?: string; // e.g. "level"
  parameterName?: string; // e.g. "Water Level"
  qualifier?: string; // e.g. "Stage", "Downstream Stage"
  unitName?: string; // Live: "m", "mAOD", "mASD", and the placeholder "---"
  period?: number; // Publication interval, seconds (900, or 3600 at boreholes among others)
  /**
   * A union, never the object shape alone. On the station list endpoint this
   * arrives as a URL string; only `/id/stations/{ref}?_view=full` inlines the
   * object with `dateTime`/`value`. Narrow on `typeof === 'object'`.
   */
  latestReading?: string | EAReading;
}

/**
 * A monitoring station. Fetched either as a member of the station-list
 * endpoint's `items` array, or singly (with more detail) via
 * `/id/stations/{ref}?_view=full`.
 */
export interface EAStation {
  '@id'?: string;
  notation?: string; // Station reference, e.g. "L2402"
  stationReference?: string; // Same identifier, alternate field name observed live
  label?: string | string[]; // Usually a string; some stations publish an array of names
  /** A string at every live station (2026-12-24), `Groundwater Level` at a borehole, and `Tide`, a sea or a coast at 71 stations. Read it through `stationRiverName` (`src/utils/eaGauges.ts`). */
  riverName?: string | string[];
  catchmentName?: string;
  town?: string;
  /**
   * A number, or an array when one station record joins two sites (2 of 3,622 rows, 2026-12-23).
   * The arrays are sorted separately, so `lat[i]` and `long[i]` are not a pair. Read both through
   * `stationDistanceKm` (`src/utils/eaGauges.ts`).
   */
  lat?: number | number[];
  /** See `lat`. */
  long?: number | number[];
  easting?: number;
  northing?: number;
  gridReference?: string;
  /**
   * The station's class URLs, one or several. Read from `/id/stations/{ref}?_view=full` only, for one of them:
   * `…/def/core/Coastal`, a level that is coastal or substantially influenced by tides.
   */
  type?: string | string[];
  status?: string; // URL identifying operational status
  dateOpened?: string; // ISO 8601 date
  /** Height of the station's own zero above Ordnance Datum, in metres, where published. */
  datumOffset?: unknown;
  /**
   * A union, never the object shape alone. On the station-list endpoint this
   * arrives as a URL string; only `/id/stations/{ref}?_view=full` inlines the
   * object with `datum`/`typicalRangeHigh`/`typicalRangeLow`/etc. Narrow on
   * `typeof === 'object'`.
   */
  stageScale?: string | EAStageScale;
  measures?: EAMeasure | EAMeasure[];
}

/**
 * One item from the national bulk latest-readings pull
 * (`/data/readings?latest&parameter=level`). Unlike the inline reading on a
 * station-detail measure, this shape always carries `measure` as a URL
 * string identifying which measure the reading belongs to — there is no
 * object-vs-string ambiguity here, because this endpoint has no nested
 * station/measure context to inline into.
 */
export interface EABulkReadingItem {
  '@id'?: string;
  date?: string; // Calendar date, e.g. "2026-09-02"
  dateTime?: string; // ISO 8601 datetime
  measure?: string; // URL identifying the measure this reading belongs to
  value?: number | string | unknown[] | null; // A number; two boreholes send a list (2026-12-25)
}

/**
 * Envelope common to every flood-monitoring API response. `items` is the
 * payload; on a single-resource fetch (e.g. one station by reference) the
 * API has been observed to return a single object rather than a one-element
 * array. This type documents the shape only: a 200 can carry a maintenance
 * page, so the service reads the body as `unknown` and refuses one with no
 * usable `items`. It never reads a missing `items` as an empty list.
 */
export interface EAResponse<T> {
  '@context'?: string;
  meta?: {
    publisher?: string;
    licence?: string;
    documentation?: string;
    version?: string;
    comment?: string;
    hasFormat?: string[];
  };
  items?: T | T[];
}

/** Response from `/id/stations?lat&long&dist&parameter=level`. */
export type EAStationListResponse = EAResponse<EAStation>;

/** Response from `/id/stations/{ref}?_view=full`. */
export type EAStationDetailResponse = EAResponse<EAStation>;

/** Response from `/data/readings?latest&parameter=level`. */
export type EABulkReadingsResponse = EAResponse<EABulkReadingItem>;

/**
 * The `floodArea` object inlined on a flood-warning item (`/id/floods`). Only the fields the
 * server reads are modelled; `@id`, `polygon` (a URL to a 0.1-1.2 MB GeoJSON) and `envelope` are
 * deliberately left out. Captured 2026-12-04 (`tests/fixtures/ea-floods-*-20261204.json`).
 */
export interface EAFloodArea {
  notation?: string | null;
  county?: string | null;
  riverOrSea?: string | null;
}

/**
 * One item of `/id/floods`. `severityLevel` is 1 Severe Flood Warning, 2 Flood Warning, 3 Flood
 * Alert, 4 Warning no longer in force. Every time is a wall-clock string with no zone
 * (`2026-12-04T09:07:00`); EA's reference does not state the zone. The parser
 * (`src/utils/eaFloodWarnings.ts`) reads the body as `unknown` and narrows each field; this type
 * documents the shape only.
 */
export interface EAFloodItem {
  description?: string | null;
  eaAreaName?: string | null;
  severity?: string | null;
  message?: string | null;
  floodAreaID?: string | null;
  timeRaised?: string | null;
  timeMessageChanged?: string | null;
  timeSeverityChanged?: string | null;
  severityLevel?: number | null;
  isTidal?: boolean | null;
  floodArea?: EAFloodArea | null;
}

/**
 * One item of the national rain gauge list. `stationReference` is not unique (`E7190` names three stations), so the
 * gauge is known by `notation` alone. The parser (`src/utils/eaRainfall.ts`) reads the body as `unknown` and narrows
 * each field; this type documents the shape only.
 */
export interface EARainStationItem {
  '@id'?: string;
  notation?: string | null;
  stationReference?: string | null;
  lat?: number | null;
  long?: number | null;
  measures?: EAMeasure | EAMeasure[];
}

/** One item of a gauge's rain readings: the rain of one quarter-hour, in the unit of its measure. */
export interface EARainReadingItem {
  '@id'?: string;
  dateTime?: string | null; // ISO 8601 with `Z`; the Agency does not say whether it marks the start or the end
  measure?: string | null;
  value?: number | string | unknown[] | null;
}
