/**
 * Type definitions for NOAA Weather API responses
 */

/**
 * Common properties in NOAA API responses
 */
export interface NOAAResponse<T> {
  '@context'?: unknown;
  type?: string;
  geometry?: {
    type: string;
    coordinates: number[];
  };
  properties: T;
}

/**
 * Response from /points/{lat},{lon} endpoint
 */
export interface PointsProperties {
  '@id': string;
  cwa: string; // Weather office ID
  forecastOffice: string;
  gridId: string;
  gridX: number;
  gridY: number;
  forecast: string; // URL to forecast
  forecastHourly: string; // URL to hourly forecast
  forecastGridData: string;
  observationStations: string; // URL to stations
  relativeLocation: {
    type: string;
    geometry: {
      type: string;
      coordinates: number[];
    };
    properties: {
      city: string;
      state: string;
      distance: {
        unitCode: string;
        value: number;
      };
      bearing: {
        unitCode: string;
        value: number;
      };
    };
  };
  forecastZone: string;
  county: string;
  fireWeatherZone: string;
  timeZone: string;
  radarStation: string;
  type?: string; // 'land' or 'marine'
}

export type PointsResponse = NOAAResponse<PointsProperties>;

/**
 * Forecast period from /gridpoints/{office}/{x},{y}/forecast
 */
export interface ForecastPeriod {
  number: number;
  name: string; // "Tonight", "Thursday", etc.
  startTime: string; // ISO 8601 datetime
  endTime: string; // ISO 8601 datetime
  isDaytime: boolean;
  temperature: number;
  temperatureUnit: 'F' | 'C';
  temperatureTrend?: string | null;
  probabilityOfPrecipitation: {
    unitCode: string;
    value: number | null;
  };
  dewpoint: {
    unitCode: string;
    value: number;
  };
  relativeHumidity: {
    unitCode: string;
    value: number;
  };
  windSpeed: string; // "10 to 15 mph"
  windDirection: string; // "N", "SW", etc.
  icon: string; // URL to icon
  shortForecast: string;
  detailedForecast: string;
}

/**
 * Response from forecast endpoints
 */
export interface ForecastProperties {
  updated?: string;
  units: string;
  forecastGenerator: string;
  generatedAt: string;
  updateTime?: string;
  validTimes: string;
  // NWS may omit the elevation, send null, or send a null value.
  elevation?: { unitCode?: string; value?: number | null } | null;
  periods: ForecastPeriod[];
}

export type ForecastResponse = NOAAResponse<ForecastProperties>;

/**
 * Quantitative value with unit
 */
export interface QuantitativeValue {
  unitCode: string;
  value: number | null;
  qualityControl?: string;
}

/**
 * Observation data from /stations/{id}/observations
 */
export interface ObservationProperties {
  '@id': string;
  '@type': string;
  elevation: QuantitativeValue;
  station: string;
  timestamp: string; // ISO 8601 datetime
  rawMessage?: string;
  textDescription?: string;
  icon?: string;
  presentWeather?: Array<{
    intensity?: string;
    modifier?: string;
    weather: string;
    rawString: string;
  }>;
  temperature?: QuantitativeValue;
  dewpoint?: QuantitativeValue;
  windDirection?: QuantitativeValue;
  windSpeed?: QuantitativeValue;
  windGust?: QuantitativeValue;
  barometricPressure?: QuantitativeValue;
  seaLevelPressure?: QuantitativeValue;
  visibility?: QuantitativeValue;
  maxTemperatureLast24Hours?: QuantitativeValue;
  minTemperatureLast24Hours?: QuantitativeValue;
  precipitationLastHour?: QuantitativeValue;
  precipitationLast3Hours?: QuantitativeValue;
  precipitationLast6Hours?: QuantitativeValue;
  relativeHumidity?: QuantitativeValue;
  windChill?: QuantitativeValue;
  heatIndex?: QuantitativeValue;
  cloudLayers?: Array<{
    base: QuantitativeValue;
    amount: string; // "FEW", "SCT", "BKN", "OVC"
  }>;
  // Winter weather observations (when available)
  snowDepth?: QuantitativeValue; // Current snow depth on ground
}

export type ObservationResponse = NOAAResponse<ObservationProperties>;

/**
 * Collection of observations
 */
export interface ObservationCollectionResponse {
  '@context'?: unknown;
  type: string;
  features: ObservationResponse[];
}

/**
 * Weather station information
 */
export interface StationProperties {
  '@id': string;
  '@type': string;
  elevation: QuantitativeValue;
  stationIdentifier: string;
  name: string;
  timeZone: string;
  forecast?: string;
  county?: string;
  fireWeatherZone?: string;
}

export type StationResponse = NOAAResponse<StationProperties>;

/** The part of a station that the readers use. Every `StationResponse` is one. */
export interface ListedStation {
  geometry?: StationResponse['geometry'];
  properties: Pick<StationProperties, 'stationIdentifier' | 'name' | 'timeZone'> & Partial<Pick<StationProperties, 'elevation'>>;
}

/**
 * Collection of stations
 */
export interface StationCollectionResponse {
  '@context'?: unknown;
  type: string;
  features: StationResponse[];
  observationStations?: string[];
  /** Set by this server, not by NWS: the first entry was unusable and is left out, so `features[0]` is not the nearest. */
  nearestUnusable?: boolean;
}

/**
 * Error response from NOAA API
 */
export interface NOAAErrorResponse {
  correlationId: string;
  title: string;
  type: string;
  status: number;
  detail: string;
  instance?: string;
}

/**
 * Weather alert properties from /alerts endpoint
 */
export interface AlertProperties {
  '@id': string;
  '@type': string;
  id: string;
  areaDesc: string; // Affected area description
  geocode: {
    SAME?: string[]; // SAME (Specific Area Message Encoding) codes
    UGC?: string[]; // Universal Geographic Code
  };
  affectedZones: string[]; // URLs to affected zones
  references: Array<{
    '@id': string;
    identifier: string;
    sender: string;
    sent: string;
  }>;
  sent: string; // ISO 8601 datetime
  effective: string; // ISO 8601 datetime
  onset: string | null; // ISO 8601 datetime
  expires: string; // ISO 8601 datetime
  ends: string | null; // ISO 8601 datetime
  status: 'Actual' | 'Exercise' | 'System' | 'Test' | 'Draft';
  messageType: 'Alert' | 'Update' | 'Cancel' | 'Ack' | 'Error';
  category: 'Met' | 'Geo' | 'Safety' | 'Security' | 'Rescue' | 'Fire' | 'Health' | 'Env' | 'Transport' | 'Infra' | 'CBRNE' | 'Other';
  severity: 'Extreme' | 'Severe' | 'Moderate' | 'Minor' | 'Unknown';
  certainty: 'Observed' | 'Likely' | 'Possible' | 'Unlikely' | 'Unknown';
  urgency: 'Immediate' | 'Expected' | 'Future' | 'Past' | 'Unknown';
  event: string; // Event type (e.g., "Tornado Warning", "Winter Storm Watch")
  sender: string;
  senderName: string;
  headline: string | null;
  description: string;
  instruction: string | null;
  response: 'Shelter' | 'Evacuate' | 'Prepare' | 'Execute' | 'Avoid' | 'Monitor' | 'Assess' | 'AllClear' | 'None';
  parameters: {
    [key: string]: string[];
  };
}

export type AlertResponse = NOAAResponse<AlertProperties>;

/**
 * Collection of alerts from /alerts endpoint
 */
export interface AlertCollectionResponse {
  '@context'?: unknown;
  type: string;
  features: AlertResponse[];
  title?: string;
  updated?: string;
}

/**
 * Helper type for converting units
 */
export type TemperatureUnit = 'F' | 'C' | 'K';
export type SpeedUnit = 'mph' | 'kph' | 'mps' | 'knots';
export type DistanceUnit = 'miles' | 'km' | 'meters' | 'feet';
export type PressureUnit = 'mb' | 'hPa' | 'inHg' | 'Pa';

/**
 * Gridpoint data value with time range
 */
export interface GridpointValue {
  validTime: string; // ISO 8601 time interval (e.g., "2025-11-06T06:00:00+00:00/PT12H")
  value: number | null;
}

/**
 * Gridpoint data series
 */
export interface GridpointDataSeries {
  uom?: string; // Unit of measure
  values: GridpointValue[];
}

/**
 * Fire weather properties from gridpoint data
 */
export interface GridpointFireWeather {
  grasslandFireDangerIndex?: GridpointDataSeries;
  hainesIndex?: GridpointDataSeries;
  redFlagThreatIndex?: GridpointDataSeries;
  atmosphericDispersionIndex?: GridpointDataSeries;
  mixingHeight?: GridpointDataSeries;
  transportWindSpeed?: GridpointDataSeries;
  transportWindDirection?: GridpointDataSeries;
  twentyFootWindSpeed?: GridpointDataSeries;
  twentyFootWindDirection?: GridpointDataSeries;
}

/**
 * Severe weather properties from gridpoint data
 */
export interface GridpointSevereWeather {
  probabilityOfThunder?: GridpointDataSeries;
  probabilityOfTropicalStormWinds?: GridpointDataSeries;
  probabilityOfHurricaneWinds?: GridpointDataSeries;
  potentialOf15mphWinds?: GridpointDataSeries;
  potentialOf20mphWindGusts?: GridpointDataSeries;
  potentialOf25mphWinds?: GridpointDataSeries;
  potentialOf30mphWindGusts?: GridpointDataSeries;
  potentialOf35mphWinds?: GridpointDataSeries;
  potentialOf40mphWindGusts?: GridpointDataSeries;
  potentialOf45mphWinds?: GridpointDataSeries;
  potentialOf50mphWindGusts?: GridpointDataSeries;
  potentialOf60mphWindGusts?: GridpointDataSeries;
  lightningActivityLevel?: GridpointDataSeries;
}

/**
 * Marine forecast properties from gridpoint data (Great Lakes and coastal areas)
 */
export interface GridpointMarineForecast {
  waveHeight?: GridpointDataSeries; // Significant wave height (m)
  wavePeriod?: GridpointDataSeries; // Primary period: that of the main waves, not the mean of all (seconds)
  wavePeriod2?: GridpointDataSeries; // Secondary wave period (seconds)
  waveDirection?: GridpointDataSeries; // Wave direction (degrees)
  windWaveHeight?: GridpointDataSeries; // Wind-generated wave height (m)
  primarySwellHeight?: GridpointDataSeries; // Primary swell height (m)
  primarySwellDirection?: GridpointDataSeries; // Primary swell direction (degrees)
  secondarySwellHeight?: GridpointDataSeries; // Secondary swell height (m)
  secondarySwellDirection?: GridpointDataSeries; // Secondary swell direction (degrees)
}

/**
 * Gridpoint properties from /gridpoints/{office}/{gridX},{gridY} endpoint
 * Contains detailed forecast data including fire weather indices, severe weather, and marine conditions
 */
export interface GridpointProperties extends GridpointFireWeather, GridpointSevereWeather, GridpointMarineForecast {
  '@id': string;
  '@type': string;
  updateTime: string;
  validTimes: string;
  elevation: QuantitativeValue;
  forecastOffice: string;
  gridId: string;
  gridX: number;
  gridY: number;
  temperature?: GridpointDataSeries;
  dewpoint?: GridpointDataSeries;
  relativeHumidity?: GridpointDataSeries;
  apparentTemperature?: GridpointDataSeries;
  heatIndex?: GridpointDataSeries;
  windChill?: GridpointDataSeries;
  heatRisk?: GridpointDataSeries; // NWS HeatRisk 0-4; no `uom` key on the series; CONUS only
  wetBulbGlobeTemperature?: GridpointDataSeries; // published WBGT, `wmoUnit:degC`; multi-hour intervals (PT1H-PT4H seen)
  skyCover?: GridpointDataSeries;
  windDirection?: GridpointDataSeries;
  windSpeed?: GridpointDataSeries;
  windGust?: GridpointDataSeries;
  // Winter weather fields
  snowfallAmount?: GridpointDataSeries; // Quantitative snowfall forecast (mm)
  iceAccumulation?: GridpointDataSeries; // Ice accumulation forecast (mm)
  snowLevel?: GridpointDataSeries; // Lowest height above sea level where precipitation is expected as snow, `wmoUnit:m`; all zeros = not forecast
  quantitativePrecipitation?: GridpointDataSeries; // NWS liquid QPF, `wmoUnit:mm`; mostly PT6H intervals on synoptic hours
  weather?: {
    values: Array<{
      validTime: string;
      value: Array<{
        coverage: string | null;
        weather: string | null;
        intensity: string | null;
        visibility: QuantitativeValue | null;
        attributes: string[];
      }>;
    }>;
  };
  hazards?: {
    values: Array<{
      validTime: string;
      value: Array<{
        phenomenon: string;
        significance: string;
        event_number: number | null;
      }>;
    }>;
  };
}

export type GridpointResponse = NOAAResponse<GridpointProperties>;

/**
 * NWPS (National Water Prediction Service) River Gauge Types
 */

/**
 * One flood-category threshold, as published on the per-gauge detail endpoint.
 * NWPS emits -9999 for "not published" rather than omitting the field, so
 * presence of a key says nothing — `isRealValue` on the number is the guard.
 */
export interface FloodThreshold {
  stage?: number; // Stage, in the enclosing flood.stageUnits
  flow?: number; // Flow, in the enclosing flood.flowUnits
}

/**
 * Flood category thresholds for a river gauge. All four keys are present on every
 * gauge sampled live, but a gauge may publish thresholds for only some levels
 * (3 of 14 sampled publish action+minor only, 2 publish none).
 */
export interface FloodCategories {
  action?: FloodThreshold;
  minor?: FloodThreshold;
  moderate?: FloodThreshold;
  major?: FloodThreshold;
}

/**
 * Historical crest data for a river gauge, as returned by NWPS. There is no
 * impact-description field on this shape; `preliminary` is "O" (observed) or
 * "R" (recorded).
 */
export interface HistoricCrest {
  occurredTime?: string; // ISO 8601 datetime
  stage?: number; // Stage, in flood.stageUnits; -9999, -1 and -0.999 mean "not recorded" (`crestText`)
  flow?: number; // Flow, in flood.flowUnits; -9999, 0 and -1 mean "not recorded"
  preliminary?: string; // "O" observed | "R" recorded
  olddatum?: boolean;
}

/**
 * Current status for a river gauge (observed or forecast)
 */
export interface GaugeStatus {
  // The unit decides what each number is, never its position: `primary` is the stage in feet at most gauges, and the
  // flow in kcfs (thousand cubic feet per second) at about 1 % of them. The observation and the forecast of one gauge
  // can differ in this. Read both through `readNwps` (`src/utils/nwpsReading.ts`).
  primary: number | null;
  secondary: number | null;
  // NWPS returns underscore-delimited categories. Live values (2026-11-11, all
  // 12,970 gauges): no_flooding, not_defined, obs_not_current, out_of_service,
  // low_threshold, action, minor, moderate, major; forecasts also carry
  // fcst_not_current. The list is not closed — third-party data, so any string.
  // not_defined (or absent/null/empty) means NOAA published no category.
  floodCategory?: string | null;
  validTime: string; // ISO 8601 datetime
  primaryUnit?: string; // "ft" or "kcfs"; "" on a placeholder
  secondaryUnit?: string; // "kcfs" or "ft"; "" on a placeholder
}

/**
 * River gauge metadata and current status from NWPS API
 */
/**
 * Office reference returned by the NWPS API (state, WFO, RFC).
 */
export interface NWPSOfficeRef {
  abbreviation: string;
  name: string;
}

export interface NWPSGauge {
  lid: string; // NWSLI (5-character identifier)
  usgsId?: string; // USGS site number (only on the per-gauge detail endpoint)
  name: string; // Gauge name (e.g., "Mississippi River at St. Louis")
  latitude: number;
  longitude: number;
  state: NWPSOfficeRef;
  county?: string;
  timeZone?: string; // IANA timezone (e.g., "America/Chicago")
  wfo?: NWPSOfficeRef; // Weather Forecast Office
  rfc?: NWPSOfficeRef; // River Forecast Center
  status: {
    observed?: GaugeStatus;
    forecast?: GaugeStatus;
  };
  // Detailed flood/crest data is only present on the per-gauge detail endpoint,
  // not on the bounding-box list response.
  flood?: {
    stageUnits?: string; // e.g. "ft"
    flowUnits?: string; // e.g. "cfs"
    categories?: FloodCategories;
    crests?: {
      historic?: HistoricCrest[];
      recent?: HistoricCrest[];
    };
  };
  // Detail endpoint only (GET /gauges/{lid}); live it is an object, e.g.
  // { enabled: false, message: "Gage is currently out of service." }. Not read by
  // the handler: that entry is cached 24h, so the Status line reads the list's
  // observed category instead (RF-27 D4).
  inService?: { enabled?: boolean; message?: string };
  upstreamLid?: string;
  downstreamLid?: string;
}

/**
 * The gauges of one NWPS list that can be used. `unusable` is there only when the list also held
 * entries that cannot be: one item for each, with its place when that can be read, else null.
 */
export interface NWPSGaugeList extends Array<NWPSGauge> {
  unusable?: ReadonlyArray<{ latitude: number; longitude: number } | null>;
}

/**
 * Response wrapper for the NWPS /gauges endpoint.
 */
export interface NWPSGaugesResponse {
  gauges: NWPSGauge[];
}

/**
 * Stage/flow time series data point from NWPS stageflow endpoint.
 * primary/secondary may be null OR a -999-style sentinel — filter every
 * point through the river handler's isRealValue guard before use.
 */
export interface StageFlowDataPoint {
  validTime: string; // ISO 8601 datetime
  generatedTime: string; // ISO 8601 datetime
  primary: number | null; // In the `primaryUnits` of the series: a stage, or at about 1 % of the gauges a flow
  secondary: number | null; // In the `secondaryUnits` of the series
}

/**
 * One series (observed or forecast) from the NWPS stageflow endpoint.
 * Shape verified live 2026-07-17 against /gauges/{lid}/stageflow.
 */
export interface StageFlowSeries {
  pedts?: string;
  issuedTime?: string; // ISO 8601 datetime
  wfo?: string;
  timeZone?: string;
  primaryName?: string; // e.g. "Stage", "Tide Height"
  primaryUnits?: string; // "ft" or "kcfs". It decides what `primary` is in every point (`readSeriesPoint`)
  secondaryName?: string; // e.g. "Flow", "Stage"
  secondaryUnits?: string; // "kcfs" or "ft"
  data?: StageFlowDataPoint[];
}

/**
 * Stage/flow time series response from NWPS. Either series may be absent or
 * empty — most small-river gauges carry an observed series but no forecast.
 */
export interface NWPSStageFlowResponse {
  observed?: StageFlowSeries;
  forecast?: StageFlowSeries;
}

/**
 * One member of the `/products/types/<type>/locations/<cwa>` list. Every field optional: third-party
 * JSON (shape verified live 2026-11-28 with `Accept: application/geo+json`).
 */
export interface NwsProductListItem {
  id?: string;
  issuanceTime?: string; // ISO 8601 datetime
  productCode?: string;
}

/** The product list for one text-product type and one forecast office. */
export interface NwsProductListResponse {
  '@graph'?: NwsProductListItem[];
}

/** One text product (`/products/<id>`). */
export interface NwsProductResponse {
  id?: string;
  issuanceTime?: string; // ISO 8601 datetime
  productText?: string;
}

/** The newest text product of one type for one office, as the service resolves it. */
export interface NwsTextProduct {
  id: string;
  issuanceTime: string;
  productText: string;
}
