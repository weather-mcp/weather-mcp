/**
 * Types for the aviationweather.gov METAR API
 * (https://aviationweather.gov/api/data/metar) — decoded worldwide station
 * observations, keyless JSON, v4.
 *
 * Field presence and types for METAR are drawn from a live field survey
 * across 242 stations in one bbox response (2026-08-13) — see the "Verified
 * API contract" section of `docs/metar-plan.md`. Fields observed at 100%
 * presence are required; everything else is optional, matching what the API
 * actually returns rather than what the schema notionally promises.
 *
 * The same file also types the TAF, station info, PIREP, SIGMET and G-AIRMET
 * endpoints of `/api/data/`, read live on 2026-11-28. Those shapes are
 * third-party JSON: every field is optional, and every field observed as
 * `null` is typed `| null`. The SIGMET source is `/api/data/sigmet`, not the
 * deprecated `airsigmet`/`isigmet` pair (plan GD1,
 * `.devdocs/plan-aviation-weather-tool-impl.md`).
 */

/** Re-exported for METAR callers; the shape is already used by lightning geohashing. */
export type { BoundingBox } from '../utils/geohash.js';

/**
 * A single decoded METAR (or SPECI) station observation.
 *
 * Units, where not obvious from the field name, are noted per-field below —
 * METAR units differ from every other data path in this project (knots,
 * hPa, statute miles, metres/feet AGL), so callers must convert explicitly
 * rather than assume the project's usual imperial/metric defaults.
 */
export interface MetarObservation {
  /** ICAO station identifier, e.g. "KSEA". Always present. */
  icaoId: string;
  /** Station name, e.g. "Seattle-Tacoma Intl". Always present. */
  name: string;
  /** Station latitude, degrees. Always present. */
  lat: number;
  /** Station longitude, degrees. Always present. */
  lon: number;
  /** Station elevation, **metres**. Always present so far; typed for a `null` too. */
  elev: number | null;

  /**
   * Observation time as **epoch seconds** (a `number`) — NOT the same
   * format as `reportTime`/`receiptTime` below. This is the easiest field
   * in this type to get wrong: mixing it up with the ISO strings produces
   * a garbage "observed at" time. Always present.
   */
  obsTime: number;
  /**
   * Report time as an **ISO 8601 string** — a different time format from
   * `obsTime` above, in the same object. Always present.
   */
  reportTime: string;
  /**
   * Receipt time as an **ISO 8601 string** (same format as `reportTime`,
   * distinct from the epoch-seconds `obsTime`). Always present.
   */
  receiptTime: string;

  /** The raw METAR text, e.g. "METAR KSEA 131453Z 19006KT ...". Always present. */
  rawOb: string;
  /** Report type: "METAR" (routine) or "SPECI" (off-cycle special). Always present. */
  metarType: string;
  /** Quality-control bitfield, passed through as-is. Numeric, despite sitting beside the string fields. Always present. */
  qcField: number;

  /** Temperature, **°C**. ~99% presence. */
  temp?: number | null;
  /** Dew point, **°C**. ~99% presence. */
  dewp?: number | null;

  /** Wind direction, degrees, or `"VRB"` for variable. ~98% presence. */
  wdir?: number | string;
  /** Wind speed, **knots**. ~98% presence. */
  wspd?: number | null;
  /** Wind gust, **knots**. ~14% presence. */
  wgst?: number | null;

  /** Altimeter setting, **hPa**. ~97% presence. */
  altim?: number | null;
  /** Sea-level pressure, **hPa**. ~84% presence. */
  slp?: number | null;
  /** 3-hour pressure tendency, **hPa/3h**. ~76% presence. */
  presTend?: number;

  /**
   * Visibility in **statute miles**, or a string qualifier/fraction —
   * `"10+"` (majority case at good-visibility stations) or a fraction like
   * `"1/2"`. ~97% presence.
   */
  visib?: number | string;

  /**
   * Sky condition layers, low to high. `base` is **feet AGL** (verified:
   * `SCT110` → base `11000`, `BKN024` → base `2400`). ~96% presence.
   *
   * Present but **empty** for a clear sky (`CLR`, `SKC`, `CAVOK`, `NSC`, `NCD`), and for
   * `VV///`, a hidden sky. Which one it is stands only in `rawOb`.
   */
  clouds?: Array<{ cover: string; base?: number | null }>;

  /**
   * Summary sky cover for the report, duplicating the dominant `clouds[].cover`. ~96% presence.
   * Also `CLR` for a report that says `NCD` or `NSC`, so never read it as a clear sky.
   */
  cover?: string;

  /** Pre-computed flight category: VFR / MVFR / IFR / LIFR. ~96% presence. */
  fltCat?: string;

  /** Present-weather string, e.g. "FG", "FU". ~8% presence. */
  wxString?: string;

  /** 3-hour precipitation, **inches**. ~5-7% presence. */
  pcp3hr?: number;
  /** Precipitation (period per station practice), **inches**. ~5-7% presence. */
  precip?: number;
}

/**
 * A polygon vertex. `/sigmet` sends numbers; `gairmet` sends strings
 * (`'48.90'`), so read with `Number()` and check finite.
 */
export interface AwcCoordinate {
  lat?: number | string | null;
  lon?: number | string | null;
}

/** One entry of `/api/data/stationinfo`. */
export interface AwcStationInfo {
  icaoId?: string | null;
  site?: string | null;
  lat?: number | null;
  lon?: number | null;
  /** Elevation, metres. */
  elev?: number | null;
  state?: string | null;
  country?: string | null;
  /** Products the station issues, e.g. `["METAR"]`, with `"TAF"` where one is issued. */
  siteType?: string[] | null;
}

/** One forecast group of a TAF (`fcsts[]`). Times are epoch seconds. */
export interface TafForecastGroup {
  timeFrom?: number | null;
  timeTo?: number | null;
  timeBec?: number | null;
  /** Observed `null`, `FM`, `TEMPO`, `BECMG`, `PROB`. */
  fcstChange?: string | null;
  probability?: number | null;
  /** Degrees, or `"VRB"`. */
  wdir?: number | string | null;
  /** Knots. */
  wspd?: number | null;
  /** Knots. */
  wgst?: number | null;
  /** Statute miles; observed `"6+"`, integers and floats. */
  visib?: number | string | null;
  vertVis?: number | null;
  /** A mixed group arrives in parts: `-SNRA` as `-SN -RA`, `RASN` as `RA SN`. */
  wxString?: string | null;
  /** Low-level wind shear (`WS020/12020KT`): feet AGL, degrees, knots. */
  wshearHgt?: number | null;
  wshearDir?: number | string | null;
  wshearSpd?: number | null;
  /** `base` is feet AGL. `type` is `TCU`, `CB` or null. */
  clouds?: Array<{ cover?: string | null; base?: number | null; type?: string | null }> | null;
}

/** One entry of `/api/data/taf`. */
export interface TafForecast {
  icaoId?: string | null;
  name?: string | null;
  lat?: number | null;
  lon?: number | null;
  /** Elevation, metres. */
  elev?: number | null;
  rawTAF?: string | null;
  /** ISO 8601 string. */
  issueTime?: string | null;
  /** Epoch seconds. */
  validTimeFrom?: number | null;
  /** Epoch seconds. */
  validTimeTo?: number | null;
  mostRecent?: number | null;
  remarks?: string | null;
  fcsts?: TafForecastGroup[] | null;
}

/** One entry of `/api/data/pirep`. */
export interface PilotReport {
  /** Epoch seconds. */
  obsTime?: number | null;
  lat?: number | null;
  lon?: number | null;
  /** Flight level, hundreds of feet. */
  fltLvl?: number | string | null;
  fltLvlType?: string | null;
  acType?: string | null;
  /** Observed `PIREP`, `Urgent PIREP`, `AIREP`. */
  pirepType?: string | null;
  rawOb?: string | null;
  tbInt1?: string | null;
  tbType1?: string | null;
  tbFreq1?: string | null;
  /** A second layer or value of the same report (`LGT CHOP OCNL MOD CHOP`). */
  tbInt2?: string | null;
  tbType2?: string | null;
  icgInt1?: string | null;
  /** Empty string when absent. */
  icgType1?: string | null;
  /** The second value (`LGT - MOD RIME`); `NEGclr` is the decoder's own word for a clear sky. */
  icgInt2?: string | null;
  icgType2?: string | null;
}

/** One entry of `/api/data/sigmet` (US domestic and international share this shape). */
export interface SigmetAdvisory {
  icaoId?: string | null;
  firId?: string | null;
  firName?: string | null;
  seriesId?: string | null;
  /** `OBS` or `FCST`. */
  sigmetType?: string | null;
  /** TS, TURB, VA, ICE, MTW, CONV. */
  hazard?: string | null;
  qualifier?: string | null;
  /** Feet; `null` when not given. */
  base?: number | null;
  /** Feet; `null` when not given. */
  top?: number | null;
  /** Epoch seconds. */
  validTimeFrom?: number | null;
  /** Epoch seconds. */
  validTimeTo?: number | null;
  /** `AREA` (one ring) or `AREAS` (a list of rings). */
  geom?: string | null;
  /** A ring, or a list of rings for `AREAS`. */
  coords?: AwcCoordinate[] | AwcCoordinate[][] | null;
  rawSigmet?: string | null;
  receiptTime?: string | null;
}

/** One entry of `/api/data/gairmet`. */
export interface GAirmetAdvisory {
  /** `SIERRA`, `TANGO`, `ZULU`. */
  product?: string | null;
  hazard?: string | null;
  tag?: string | null;
  forecastHour?: number | null;
  /** ISO 8601 string with `Z`. */
  validTime?: string | null;
  /** Epoch seconds. */
  issueTime?: number | null;
  /** Epoch seconds. */
  expireTime?: number | null;
  /** `AREA` or `LINE` (freezing-level contours). */
  geometryType?: string | null;
  severity?: string | null;
  /** `NRML` or `AMD`. */
  status?: string | null;
  due_to?: string | null;
  /** Strings: hundreds of feet such as `"180"`, or `SFC`, `FZL`. */
  base?: string | null;
  top?: string | null;
  fzlbase?: string | null;
  fzltop?: string | null;
  level?: string | null;
  coords?: AwcCoordinate[] | null;
}
