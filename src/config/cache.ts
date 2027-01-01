/**
 * Cache configuration for weather data
 *
 * TTL (Time To Live) values are set based on data volatility:
 * - Historical data: a range ending within the last 7 days refreshes hourly
 *   (today's archive slice is model data, recent days are revised); a range
 *   that ended earlier is finalized and cached indefinitely
 * - Geographic data: Static (grid coordinates, station locations)
 * - Forecasts: Updated approximately hourly
 * - Current conditions: Observations typically update every 20-60 minutes
 */

import { parseEnvBoolean } from '../utils/envBoolean.js';

// Time constants in milliseconds
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * Parse a boolean environment variable: true/false/1/0, trimmed, any case
 * (`parseEnvBoolean`). Any other value warns and takes the default — it says
 * nothing about the user's intent, so it must not silently mean "on".
 * @param key Environment variable key
 * @param defaultValue Default value if not set or unrecognized
 * @returns Boolean value
 */
function getEnvBoolean(key: string, defaultValue: boolean): boolean {
  const value = process.env[key];
  const parsed = parseEnvBoolean(value);
  if (parsed === undefined) return defaultValue;
  if (parsed === 'invalid') {
    console.warn(`Invalid ${key}: "${value}". Using default: ${defaultValue}`);
    return defaultValue;
  }
  return parsed;
}

/** A base-10 integer, optional sign, nothing else. Trailing text, decimals,
 *  exponents and hex are rejected rather than truncated by `parseInt`. */
const STRICT_INTEGER = /^[+-]?\d+$/;

/**
 * Parse a number environment variable with validation
 * @param key Environment variable key
 * @param defaultValue Default value if not set or invalid
 * @param min Minimum allowed value (optional)
 * @param max Maximum allowed value (optional)
 * @returns Validated number value
 */
function getEnvNumber(key: string, defaultValue: number, min?: number, max?: number): number {
  const value = process.env[key];
  if (value === undefined) return defaultValue;

  const trimmed = value.trim();
  const parsed = STRICT_INTEGER.test(trimmed) ? Number(trimmed) : NaN;
  if (isNaN(parsed)) {
    console.warn(`Invalid ${key}: "${value}". Using default: ${defaultValue}`);
    return defaultValue;
  }

  if (min !== undefined && parsed < min) {
    console.warn(`${key} too low: ${parsed}. Using minimum: ${min}`);
    return min;
  }

  if (max !== undefined && parsed > max) {
    console.warn(`${key} too high: ${parsed}. Using maximum: ${max}`);
    return max;
  }

  return parsed;
}

export const CacheConfig = {
  // Enable/disable caching globally
  enabled: getEnvBoolean('CACHE_ENABLED', true),

  // Keep closed-period archive tables (the climate normals table) on disk under
  // ~/.weather-mcp/archive-cache, so a second process reads them instead of re-pulling.
  // Default on; the entries attach the store only when this and `enabled` are both true,
  // so CACHE_ENABLED=false also bypasses the disk. Set false/0 to opt out.
  diskEnabled: getEnvBoolean('WEATHER_ARCHIVE_DISK_CACHE', true),

  // Maximum number of entries in cache before LRU eviction
  // Min: 100, Max: 10000, Default: 1000
  maxSize: getEnvNumber('CACHE_MAX_SIZE', 1000, 100, 10000),

  // API timeout configuration
  // Min: 5000ms (5 seconds), Max: 120000ms (2 minutes), Default: 30000ms (30 seconds)
  apiTimeoutMs: getEnvNumber('API_TIMEOUT_MS', 30000, 5000, 120000),

  // How long after a historical range ends its data may still change. A range
  // whose end lies inside this window takes ttl.recentHistorical; one that
  // ended earlier takes ttl.historicalData. This is a window, not a TTL, and it
  // is deliberately independent of ApiConstants.historicalDataThresholdDays,
  // which decides NOAA-vs-archive routing, not mutability.
  historicalCorrectionWindow: 7 * DAY,

  // TTL values for different data types
  ttl: {
    // Grid coordinate lookups (lat/lon -> grid mapping)
    // These are geographic and never change
    gridCoordinates: Infinity,

    // City name -> coordinates geocoding lookups
    // A place's coordinates are effectively static
    geocoding: Infinity,

    // Weather station lists
    // Stations rarely change
    stations: 24 * HOUR,

    // 7-day forecasts
    // NOAA updates forecasts approximately hourly
    forecast: 2 * HOUR,

    // Current weather conditions
    // Observations typically update every 20-60 minutes
    currentConditions: 15 * MINUTE,

    // SPC storm report day files (spc.ts getStormReports), a day that closed
    // (12:00 UTC the next date) more than 48 h ago. SPC revises a file for months
    // (last-modified of a 2025 file was months later), so not Infinity.
    stormReportsFinal: 24 * HOUR,

    // SPC storm report day files still filling or inside the 48 h correction
    // window after the 12Z close. The live file answers cache-control max-age=300.
    stormReportsFilling: 5 * MINUTE,

    // Weather alerts
    // Alerts can change rapidly, cache for shorter period
    alerts: 5 * MINUTE,

    // Historical range ending within historicalCorrectionWindow (7 days)
    // Recent data may still be updated/corrected (getHistoricalDataTTL)
    recentHistorical: 1 * HOUR,

    // Historical range that ended more than historicalCorrectionWindow ago
    // Finalized; never refetched (getHistoricalDataTTL)
    historicalData: Infinity,

    // Climate normals (1991–2020 baseline)
    // Climate normals are static reference data that never change; the cached
    // value is one full-year 366-slot table per location
    normals: Infinity,

    // Open-Meteo air-quality forecast (openmeteo.ts getAirQuality).
    // The air-quality model updates hourly.
    airQuality: 1 * HOUR,

    // Open-Meteo marine forecast (openmeteo.ts getMarine).
    // Marine conditions update hourly.
    marine: 1 * HOUR,

    // Service health check status
    // Check freshness periodically
    serviceStatus: 5 * MINUTE,

    // River discharge (Open-Meteo Flood API / GloFAS v4)
    // GloFAS updates once daily; 6h balances freshness against the cost of
    // the 9-point channel-snapping probe (a single lookup fans out to 9
    // grid cells in one request, so caching keeps repeat queries cheap).
    floodDischarge: 6 * HOUR,

    // NWPS per-gauge detail (GET /gauges/{lid}) — read only for its flood-stage
    // thresholds and crests, which are gauge metadata NOAA revises on the order
    // of once a year. 24h keeps the ~31 KB mean payload a cold-start cost rather
    // than an hourly one. The per-refresh status on the same payload is
    // deliberately not read (see riverConditionsHandler's fresh-copy merge).
    nwpsGaugeDetail: 24 * HOUR,

    // NWPS gauge status — the bounding-box list (each gauge's live observed and
    // forecast stage, flow and flood category) and the per-gauge stage/flow series.
    // NWPS observations are roughly hourly; 30 minutes adds at most half a period.
    // Per-refresh state: never reuse this for the 24 h gauge-detail entry (G7).
    nwpsGaugeStatus: 30 * MINUTE,

    // Google Pollen API (optional global pollen fallback)
    // Pollen models update ~daily; 6h matches the daily-model posture and
    // shields the 5,000/month free-tier quota once the 1h air-quality cache
    // expires. In-memory only — nothing is persisted per Google Maps Platform ToS.
    googlePollen: 6 * HOUR,

    // US daily temperature records (RCC ACIS) — the full 366-slot per-station
    // table. ACIS publishes no rate limits or ToS, so be a good citizen and
    // cache hard: a record changes at most when it is broken, so a stale
    // week is acceptable for trivia context.
    records: 7 * DAY,

    // US daily temperature records — station selection (RCC ACIS StnMeta).
    // A location's nearest qualifying station essentially never changes.
    recordsStation: 30 * DAY,

    // Worldwide METAR station observations (aviationweather.gov). METARs are
    // issued hourly near :53, with SPECIs between; 10 minutes collapses a
    // burst of calls into one fetch without ever serving a response across a
    // reporting cycle.
    metarObservations: 10 * MINUTE,

    // Aviation TAFs (aviationweather.gov), by station and by bounding box.
    // Routine TAFs are issued every six hours and amended at any time, so
    // the entry is short: 10 minutes collapses a burst of calls without
    // holding an amendment back for long. A "this station has no TAF"
    // answer is cached for the same time.
    aviationTaf: 10 * MINUTE,

    // Aviation station metadata (aviationweather.gov stationinfo): name,
    // coordinates and the products a station issues. It carries no reading,
    // so a day freezes nothing that changes per refresh (G7). A station that
    // is not found is never cached.
    aviationStationInfo: 24 * HOUR,

    // NASA GIBS basemap tiles (OSM_Land_Water_Map, Reference_Features),
    // cached individually by raw tile buffer. These are near-static
    // reference layers — land/water boundaries and coastline/border outlines
    // don't move on any timescale that matters to a weather query — so cache
    // aggressively; 24h balances that staticness against not holding stale
    // tiles indefinitely if a layer is ever revised upstream.
    basemapTiles: 24 * HOUR,

    // Composited radar-on-basemap output, keyed on frame path + tile +
    // marker pixel. Radar frames are immutable once published under their
    // timestamp, so this isn't about staleness — it's about not re-fetching
    // and re-compositing on every call within a feed cycle; RainViewer's
    // nowcast cadence is ~10 minutes, so a repeat call inside that window is
    // still looking at the same latest frame.
    compositeImage: 10 * MINUTE,

    // NOAA GOES GeoColor and JMA Himawari-9 infrared tiles from NASA GIBS (get_weather_imagery satellite
    // composite). The WMTS `default` time is the latest scan, republished about
    // every 10 minutes; tiles carry `Cache-Control: no-store` and no
    // `Last-Modified` (measured 2026-11-30), so the age is ours to bound. The
    // satellite composite cache entry reuses this TTL: it is derived from
    // these tiles and goes stale at the same rate.
    satelliteTiles: 10 * MINUTE,

    // Nominatim reverse geocoding — country resolution only (zoom=3). Keyed
    // on, and requested at, the coordinates rounded to 4 dp (~11 m); countries
    // don't move, so once resolved (including a "no country" open-ocean
    // result) it's permanent.
    reverseCountry: Infinity,

    // NIFC WFIGS current fire perimeters and incident locations (nifc.ts queryFirePerimeters,
    // queryIncidentLocations; one entry for both layers, one cache key namespace each).
    // WFIGS refreshes the perimeter layer about every 30 minutes.
    firePerimeters: 30 * MINUTE,

    // NASA FIRMS Area API bbox query (keyed path). NRT detections land
    // within ~3 h of overpass; 30 min is the same value as firePerimeters,
    // set on its own so tuning one never moves the other.
    firmsAreaQuery: 30 * MINUTE,

    // NASA FIRMS regional flat-file fetch (keyless path). Caches the parsed
    // rows per region file (not per request), so repeated queries anywhere
    // in a region cost one fetch per half hour.
    firmsRegionalFile: 30 * MINUTE,

    // NASA FIRMS data_availability (keyed path): each product's max_date.
    // Read at request time against the clock, so the entry never freezes a
    // stale/current verdict; a failed check is never cached (retried next call).
    firmsDataAvailability: 3 * HOUR,

    // National CAP documents and polygon documents, keyed on (index identifier,
    // index published stamp). SACHET re-serves a thread's latest version under
    // one GUID, so the stamp is part of the key. The key names the index entry;
    // each entry also records the URL its body came from, and a read for another
    // URL is a miss. A named 24h entry rather than Infinity so a long-running
    // server's LRU is not pinned with dead alerts. An entry with no stamp takes
    // `alerts` instead, because a changed document cannot be told from the old
    // one; a feed with `utcStampedAs` keeps this TTL (`documentTtl` in
    // nationalCap.ts says why).
    capDocument: 24 * HOUR,

    // JMA Atom index (feed/extra_l.xml) — **retention**, not freshness.
    //
    // These are two different clocks and the entry needs both. Freshness is how
    // long the server will answer without asking JMA at all, and that reuses
    // `alerts` (5 minutes) as an interval checked *inside* the entry. Retention
    // is how long the parsed index is kept so that a conditional revalidation
    // has something to reuse — because a 304 carries zero bytes, and reusing a
    // cached parse is the entire point of sending `If-None-Match`. Holding both
    // on one 5-minute TTL would discard the parse at exactly the moment the
    // ETag became useful, so the revalidation could never fire.
    //
    // An hour is safe at any age: a 304 means JMA itself says the parse is
    // current. It bounds the LRU instead — the parsed index is ~8,600 small
    // entry objects covering seven days of bulletins.
    jmaIndex: 1 * HOUR,

    // UK Environment Agency bulk latest-readings pull (GET /data/readings?latest&
    // parameter=level). Every EA gauge measure publishes on a 15-minute period
    // (period: 900), so a shorter TTL buys nothing real — the value cannot
    // change between now and the next 15-minute tick.
    eaLatestReadings: 15 * MINUTE,

    // EA per-station detail (GET /id/stations/{ref}?_view=full) — mirrors
    // nwpsGaugeDetail: read only for its stageScale threshold fields
    // (datum, typicalRangeHigh/Low, scaleMax), the highest level on record (a
    // past extreme with its own date) and the station's class
    // `Coastal`, which are gauge metadata revised on the order of years. This
    // entry MUST carry these fields only and never a reading — the same response body also
    // carries each measure's 15-minute-volatile latestReading, and caching
    // that whole would serve a day-old river level as current on a
    // safety-critical output surface (see G7). The service builds a fresh
    // copy each refresh and merges the volatile reading into that copy;
    // only the projection of thresholds, record and class is cached at this TTL.
    eaStationDetail: 24 * HOUR,

    // ECCC hydrometric station list (GeoMet hydrometric-stations, every active
    // real-time station nationally, cached whole). Stations are commissioned and
    // retired on the order of months. This entry carries station metadata
    // only (number, name, province, position) and never a reading (G7): the
    // latest reading is fetched per station and cached at ecccReading. A list
    // with unreadable or missing stations is cached at ecccReading too.
    ecccStations: 24 * HOUR,

    // ECCC latest reading per station (GeoMet hydrometric-realtime). ECCC
    // publishes at 5-minute steps, but transmissions arrive in batches, so a
    // reading is up to an hour old at the source anyway; 15 minutes adds
    // little to that and still collapses repeat calls.
    ecccReading: 15 * MINUTE,

    // ECCC AQHI community list (GeoMet aqhi-stations, every AQHI community
    // nationally, cached whole under one key). Communities are added or renamed
    // on the order of years. This entry carries community metadata only and
    // never a reading (G7): the latest observation and the forecast are fetched
    // and cached at their own entries.
    aqhiStations: 24 * HOUR,

    // ECCC latest hourly AQHI observation per community (GeoMet
    // aqhi-observations-realtime). ECCC publishes one reading an hour, so a
    // 15-minute entry keeps repeat calls cheap without serving a stale hour. The
    // "none published" null shares this key and TTL.
    aqhiObservation: 15 * MINUTE,

    // ECCC latest public period forecast per community (GeoMet
    // aqhi-forecasts-realtime). Forecasts issue twice a day, with amendments in
    // between; 30 minutes is well inside one issue. The not-published null
    // shares this key and TTL.
    aqhiForecast: 30 * MINUTE,

    // met.no Locationforecast parse (GET /locationforecast/2.0/complete) —
    // **retention**, not freshness, mirroring jmaIndex above.
    //
    // met.no's ToS mandates conditional requests, and the response carries
    // `Last-Modified`/`Expires` but no `ETag` — an `If-Modified-Since` replay
    // returns 304 with zero bytes. Freshness (how long the server answers
    // without asking met.no at all) and retention (how long the parsed
    // timeseries is kept so a 304 has something to reuse) are two different
    // clocks; collapsing them onto one short TTL would evict the parse at
    // exactly the moment the validator became useful, so the conditional
    // request could never fire. Twelve hours is safe at any age — a 304
    // means met.no itself says the parse is current — and bounds the LRU
    // against a series that runs to ~9-10 days per point (D3).
    //
    // It also caps the `Expires` time that met.no sends.
    metnoForecast: 12 * HOUR,

    // MET Norway freshness: the shortest time between two requests for one
    // point. Its Locationforecast page asks for "every 30 mins for the Nordic
    // region, or every 3rd hour for the rest of the world", and its terms forbid
    // a repeat before `Expires`. One number, the longer one, is used everywhere;
    // a later `Expires` extends it. It holds with CACHE_ENABLED=false too (Dan,
    // 2026-12-18), as the warning list below does.
    metnoRepeat: 3 * HOUR,

    // MET Norway's warning list (MetAlerts, Norway). It is fresh
    // for `alerts`, or until a later `Expires`, but never for longer than
    // `metAlertsFreshMax`, with CACHE_ENABLED=false too. `metAlerts` is how long
    // it is kept so that `If-Modified-Since` has a list to renew; it must be the
    // longer of the two, and an old list is never an answer to a failure.
    metAlertsFreshMax: 30 * MINUTE,
    metAlerts: 1 * HOUR,

    // MET Norway's radar nowcast for one 4 dp point (Norway, Sweden, Finland, Denmark). It is fresh
    // until its `Expires`, about 3 minutes after it was made: `metnoNowcastDefault` when that header is
    // missing or not usable, `metnoNowcastFreshMax` at most, with CACHE_ENABLED=false too (its terms).
    // `metnoNowcast` is how long it is kept so that `If-Modified-Since` has a series to renew. Ended steps
    // and the age are tested on each call; a failure is never written, and an old series never answers one.
    metnoNowcastDefault: 3 * MINUTE,
    metnoNowcastFreshMax: 15 * MINUTE,
    metnoNowcast: 30 * MINUTE,

    // NVE's avalanche regions with their outlines (Norway and Svalbard), the
    // whole parsed list under one key. An outline or a region's type can change
    // between winters. A list with an entry that could not be read is never
    // written. A region's forecast shares `alerts`: 161 of 4,383 ratings of the
    // season 2025/26 were changed during their own day.
    avalancheRegions: 24 * HOUR,

    // SLF's avalanche bulletin for Switzerland, the whole parsed list under one
    // key. Held with CACHE_ENABLED=false too, because SLF's terms forbid needless
    // load. Never past the next end of validity or time of the next update in the
    // list (17:00 and 08:00 Swiss time). A list with an entry that could not be
    // read has the time of `alerts` instead, with the same two limits.
    slfBulletin: 15 * MINUTE,

    // 15-minute nowcast coverage (HRRR / ICON-D2) at a point — the
    // not-covered null sentinel only. Model domains are a slow-changing fact,
    // so a point found outside one is not re-probed for a day. The covered
    // series itself is NOT cached at this TTL: it expires at the next quarter
    // boundary (`msUntilNextQuarter`), because its window is anchored at the
    // request's current quarter and goes stale within fifteen minutes.
    nowcastCoverage: 24 * HOUR,

    // NOAA CO-OPS station indexes (stations.json?type=tidepredictions and
    // ?type=waterlevels) — the whole parsed index, station identity only:
    // id, name, position, the Great Lakes flag. No field the render reads is
    // a reading (G7), and the list changes when a gauge is commissioned or
    // retired, so a day matches `stations`.
    tideStationIndex: 24 * HOUR,

    // CO-OPS high/low tide predictions for one station, keyed by the UTC hour
    // the 48 h window starts at. Predictions are harmonic and fixed in
    // advance; the key moves every hour, so six hours bounds only how long an
    // old window is retained, never its freshness. A "no data" answer for the
    // station is cached for the same time (not-covered is not re-probed).
    tidePredictions: 6 * HOUR,

    // CO-OPS latest observed water level (`date=latest`). Stations publish a
    // reading every 6 minutes, so this is the reading's own clock (G7). A
    // datum refusal or "no data" answer is cached for the same time.
    waterLevelLatest: 6 * MINUTE,

    // NOAA NDBC `latest_obs.txt` — the parsed rows of the whole file, the
    // newest observation of every reporting station. Its own `cache-control`
    // is `max-age=600`, so ten minutes is the file's clock (G7). Row age is
    // never baked in: the selector judges each row against `now` per call.
    ndbcLatestObs: 10 * MINUTE,

    // ECMWF SEAS5 monthly anomalies (Open-Meteo seasonal API), and the stored
    // null for an all-null answer (same key, same TTL: G7). The model runs
    // monthly; half a day bounds the lag after a new run.
    seasonal: 12 * HOUR,

    // NHC 5-day forecast-cone KMZ, as parsed rings, keyed by file name. A cone
    // file is immutable — its name carries the advisory number — but the TTL
    // wiring refuses `Infinity`, and a storm's advisories turn over every 3-6
    // hours, so a day bounds memory without a refetch in practice.
    tropicalConeFile: 24 * HOUR,

    // USDA NRCS SNOTEL active-site list, cached whole. The list changes a few
    // times a season; 919 rows measured 2026-11-29.
    snotelStations: 24 * HOUR,

    // One SNOTEL site's 8-day daily values (WTEQ, SNWD, medians). The latest day
    // lands during the station's morning and often lags a day.
    snotelData: 3 * HOUR,

    // Census geographies county lookup: a coordinate (4 dp) to a county FIPS,
    // or the not-covered `null`. County lines change rarely but do (Connecticut
    // moved to planning regions in 2022), and `Infinity` is refused by the TTL
    // wiring, so thirty days bounds a stale boundary.
    countyLookup: 30 * DAY,

    // US Drought Monitor county rows, keyed by FIPS and the UTC date. The map
    // is weekly (released Thursday) and the key moves daily; six hours bounds
    // how long a fresh release waits to be seen.
    droughtMonitor: 6 * HOUR,

    // NOAA CPC ENSO discussion page, raw HTML cached whole (cpc.ts). CPC updates it
    // monthly, on the second Thursday; six hours bounds the lag after an update.
    ensoStatus: 6 * HOUR,

    // NOAA CPC 6-10 and 8-14 day outlooks (cpcOutlook.ts), the four parsed layers of one 2 dp point as
    // one entry, written only when all four parse. CPC issues daily at about 1500 ET; three hours bounds how long a new
    // issue waits, and the render prints the issue date so a held map is visible.
    cpcOutlook: 3 * HOUR,

    // NOAA CPC drought outlooks (cpcDroughtOutlook.ts): one parsed map, monthly or seasonal, at one 2 dp
    // point, a gap included. The maps change once a month; six hours bounds how long a new issue waits, as
    // for the Drought Monitor. The age of a map is tested on each call; a failure is never written.
    cpcDroughtOutlook: 6 * HOUR,

    // NOAA SWPC (swpc.ts), the parsed values cached whole. Upstream sends max-age=60. OVATION
    // advances every few minutes and the render labels its own Forecast Time, so a 5-minute-old
    // grid never claims freshness it lacks; the 3-hour Kp blocks and the scales file change far
    // less often.
    swpcAurora: 5 * MINUTE,
    swpcKp: 15 * MINUTE,
    swpcScales: 15 * MINUTE,
    // The message log: a warning is issued minutes before onset; upstream max-age is 60.
    swpcAlerts: 5 * MINUTE,
    // EFFIS fire danger (FWI): one parsed day per 2 dp point and date. The ECMWF runs behind it are at
    // most a few a day. An absent answer and a failure are never written.
    effisFireDanger: 3 * HOUR,
    // PEGELONLINE gauges: the parsed stations near one 2 dp point, an empty list included. Levels are
    // published every 15 minutes. Ages are computed at read time; a failure is never written.
    pegelGauges: 10 * MINUTE,
    // Hub'Eau stations: the parsed list near one 2 dp point, an empty list included. Station metadata only,
    // never a reading. A failure is never written.
    hubeauStations: 24 * HOUR,
    // Hub'Eau readings: the newest row per station and quantity near one 2 dp point, an empty answer
    // included. Most stations are published 25 minutes to an hour late. Ages are computed at read time; a
    // failure is never written.
    hubeauReadings: 10 * MINUTE,
    // SMHI river flow (Sweden): the parsed national file of the last hour under one key. SMHI's own max-age is
    // 10 minutes. Age and selection are computed at read time; a failure is never written.
    smhiFlow: 10 * MINUTE,
    // FOEN river and lake gauges (Switzerland): the 10-minute means, one key for each station, one with no rows too.
    // FOEN's conditions ask for current data to be loaded at most every 10 minutes, so these are held with the cache off
    // too, and so is the station list then or when it is short. Age and choice at read time; a failure is never written.
    foenRivers: 10 * MINUTE,
    // Australian wave buoys (IMOS/AODN): the national last-7-hours rows under one key. The feed refreshes
    // hourly. Age and selection are computed at read time; a failure is never written.
    imosWaveBuoys: 15 * MINUTE,
    // French tide gauges (Shom): the national gauge list, metadata only. A list that is short or has a
    // damaged row is held for minutes, so that a whole one is seen soon. A failure is never written.
    shomGauges: 24 * HOUR,
    shomShortList: 10 * MINUTE,
    // The last 4 hours of one French tide gauge, one with no rows too. Values come each minute and most arrive 2 to 40
    // minutes late. Age and choice are worked out at read time; a failure is never written.
    shomReadings: 5 * MINUTE,
    // NEA Singapore readings: each parsed national file under its own key. WBGT is published every 15 minutes,
    // rain every 5 and air temperature and humidity about every minute. The regional PSI and PM2.5 files
    // are hourly, but an item can appear at any minute after the hour, so they share this entry rather
    // than an hourly one. The two-hour forecast file shares it too, because an extra issue can appear at any
    // minute. Age and selection are computed at read time; a failure is never written.
    singaporeReadings: 5 * MINUTE,
    // ECCC SWOB station rows: the parsed rows near one 2 dp point, an empty list included. Stations report
    // hourly. Age and selection are computed at read time; a failure is never written.
    swobReadings: 10 * MINUTE,
    // Measured station readings of the Measured nearby section: the parsed readings or rows near one 2 dp point
    // (FMI, DMI), of the whole country (GeoSphere, MeteoSwiss, LVĢMC, RMI and South Tyrol under one key, SMHI under one for each
    // quantity) or of one station (DWD, one key for each quantity and number; ARSO, KNMI, MET Norway and Trentino, one for each
    // station; CHMI, one for each station and day), an empty list included. The stations report every 10 minutes, those of SMHI and
    // LVĢMC every hour. Age, choice and elevation are applied at read time; a failure
    // is never written. CHMI's river gauges share it: the level and discharge of one station, one key for each. So do
    // LVĢMC's river levels: the newest rows of the country under one key.
    measuredReadings: 10 * MINUTE,
    // The parsed station lists of DMI, GeoSphere Austria, DWD, ARSO, CHMI (two), LVĢMC, RMI, KNMI, MET Norway, South Tyrol and Trentino, one key each: number, name, place and height, never a
    // reading. 12 hours and not 24, because the GeoSphere reading request is built from its list, and the answer to
    // a retired number is not known. ARSO's, South Tyrol's and Trentino's lists are held as long as a reading when stations are missing from them. A
    // failure is never written. The river station lists of CHMI, LVĢMC and FOEN share it (a short one of the last two is held for 10 minutes), and so do the terrain heights at the KNMI and
    // MET Norway stations near a point, keyed by those stations. The station lists of the daily history of DWD (with its file
    // index), GeoSphere Austria, RMI and CHMI (its places and two folder pages) share it too, and a list that lacks many
    // entries is held as long as a reading, and so is CHMI's page of the month files, which move during a day. FMI's list
    // is one day of the whole country under a key with its date, and a recent one that lacks many values is held as long as a reading.
    // DMI's and ARSO's daily lists have the dates of the range in the key; the Estonian list and ECCC's list of climate stations have one key each.
    measuredStations: 12 * HOUR,
    // NWS smoke forecast: the parsed hours of one 2 dp point and sector, all zeros included. One run a day was
    // seen. Age, days and the display limit are applied at read time; a failure is never written.
    smokeForecast: HOUR,
    // MET Malaysia district forecast: the parsed national list under one key. The source updates daily and
    // allows four requests a minute. The dates shown are picked at read time; a failure is never written.
    malaysiaForecast: 60 * MINUTE,
    // MET Malaysia's warning list has the time of `alerts`, cut at the next end of a warning in it. This is the least time,
    // also for a list in doubt or with a bulletin that is over, and with CACHE_ENABLED=false too, because the source
    // allows four requests a minute. What is in force is worked out at read time; a failure is never written.
    malaysiaWarningsHold: MINUTE,
    // ECCC city forecast: the parsed places near one 2 dp point, an empty list included. Age, choice and days are
    // applied at read time; a failure is never written.
    cityForecast: 30 * MINUTE,
    // SMHI station lists: the parsed list of one parameter. Stations open and close a few times a year.
    // A failure is never written.
    smhiStations: 24 * HOUR,
    // SMHI station files, latest-months period: a file is rebuilt about hourly. A 404 shares the entry.
    // A failure is never written.
    smhiRecent: 1 * HOUR,
    // SMHI station files, corrected-archive period: the archive gains a month at a time and the latest-months
    // file overlaps it by as little as about a week, so a week-old copy cannot leave a gap. A 404 shares the
    // entry. A failure is never written.
    smhiArchive: 7 * DAY,
    // MeteoSwiss station list and data inventory: the parsed list under its own key. Stations open and close
    // a few times a year. A failure is never written.
    meteoSwissLists: 24 * HOUR,
    // MeteoSwiss daily files, current calendar year (in January last year can still be in them): rewritten
    // daily, so an hour is the freshest worth asking for. A failure is never written, and there is no "no such file" entry.
    meteoSwissRecent: 1 * HOUR,
    // MeteoSwiss daily files, earlier years: rewritten once a year. A failure is never written.
    meteoSwissHistorical: 24 * HOUR,
    // Daily station values that still change: one DWD `recent` file (rewritten once a day), a GeoSphere Austria
    // answer whose range ends in the last 183 days (its check takes up to 6 months), an RMI, FMI, DMI, ARSO, Estonian or ECCC answer, or a JMA month page, whose range ends in
    // the last 60 days, and a CHMI month file of the running or the last month. RMI's parser drops the days that are not over at receipt. A failure is never written.
    stationHistoryRecent: 1 * HOUR,
    // Daily station values that are settled: one DWD `historical` file, a GeoSphere Austria, RMI, FMI, DMI, ARSO, Estonian or ECCC answer or a JMA month page for an
    // older range, and a CHMI CSV file or month file of an older month. A day and not longer, so that a yearly rewrite is seen within a day. A failure is never written.
    stationHistoryClosed: 24 * HOUR,
  },
} as const;

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Determine the cache TTL for a historical response from the END of its range.
 *
 * A range whose end lies within `CacheConfig.historicalCorrectionWindow` of now
 * takes `ttl.recentHistorical`; one that ended earlier takes `ttl.historicalData`.
 * The start never matters: it cannot make a range more mutable than its end does.
 *
 * - A `Date`, or a string naming an instant, is that instant.
 * - A date-only `YYYY-MM-DD` is a calendar date in the location's zone, which
 *   this layer does not know. Its last instant is taken as the latest local
 *   midnight anywhere (`D+1 00:00` at UTC-12), so the window can only err toward
 *   refreshing. It is read from its components with `Date.UTC`, never through a
 *   process-zone calendar read (GOTCHAS G162).
 * - An end that cannot be read returns `ttl.recentHistorical`: a value the
 *   server cannot interpret is never cached forever.
 *
 * @param rangeEnd End of the historical query range
 * @returns TTL in milliseconds
 */
export function getHistoricalDataTTL(rangeEnd: string | Date): number {
  let endMs: number;
  if (typeof rangeEnd === 'string') {
    const m = DATE_ONLY.exec(rangeEnd);
    if (m) {
      const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
      const day = new Date(Date.UTC(y, mo - 1, d));
      // Date.UTC normalizes an impossible date (2024-02-31 → 2024-03-02), so
      // round-trip the components: one that does not survive is unreadable.
      endMs = day.getUTCFullYear() === y && day.getUTCMonth() === mo - 1 && day.getUTCDate() === d
        ? Date.UTC(y, mo - 1, d + 1) + 12 * HOUR
        : NaN;
    } else {
      endMs = new Date(rangeEnd).getTime();
    }
  } else {
    endMs = rangeEnd.getTime();
  }

  if (!Number.isFinite(endMs)) {
    return CacheConfig.ttl.recentHistorical;
  }

  const age = Date.now() - endMs;
  return age < CacheConfig.historicalCorrectionWindow
    ? CacheConfig.ttl.recentHistorical
    : CacheConfig.ttl.historicalData;
}
