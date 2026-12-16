# Architecture Map

The annotated `src/` tree: one row per module, with what it does and the rules it must keep.
The conventions and design patterns behind it are in [CLAUDE.md](../CLAUDE.md).

Find a module with `grep -n '<module>.ts' docs/ARCHITECTURE.md`. A row can continue on the lines
below it.

A new module needs a row here. `./scripts/check-doc-versions.sh` reads the fenced block below, and
fails when a file or directory under `src/` is missing from it (`types/` and `analytics/` need only
their directory row). Keep one fenced block that opens with `src/`.

```
src/
├── index.ts                 # Stdio entry point: explicit `.env` loader (first import), LocationStore, lightning pre-warm wiring, main(), shutdown triggers (stdin EOF, transport close, signals), process guards
├── http.ts                  # Streamable HTTP entry (weather-mcp-http): explicit `.env` loader (first import), WebCrypto floor, config + issuer discovery (refuse to start), JWKS, LocationStore, listen, pre-warm, SIGTERM/SIGINT-only shutdown, process guards; marks its callers remote
├── server/prompts.ts        # MCP prompts (severe-weather briefing, trip, compare places) and the server `instructions` text; argument validation; pure, never calls a tool
├── server/weatherServer.ts  # createWeatherServer() factory: services, schema fragments, TOOL_DEFINITIONS, dispatch
├── server/lightningPrewarm.ts  # Saved-location lightning pre-warm: gate, guarded store read, refresh timer (never evicts)
├── server/shutdown.ts        # Shutdown coordinator: run-once, ordered steps, one ref'd deadline that bounds teardown, stderr only
├── server/processGuards.ts   # unhandledRejection (log, continue) and uncaughtException (log, then the entry's bounded shutdown, exit 1); class and code only, stderr only
├── server/tokenVerifier.ts  # OAuth resource server: jose JWT verification (issuer, audience = public URL, exp, asymmetric algs) → AuthInfo; fixed SDK errors
├── server/oauthDiscovery.ts  # Issuer metadata (RFC 8414 / OIDC) via the SDK; exact-issuer and jwks_uri checks; never throws
├── server/httpApp.ts       # createHttpApp(): healthz → host validation → RFC 9728 metadata → bearer auth → body limit → stateless transport; side-effect-free
├── handlers/                # One handler per MCP tool (saved locations share one file)
│   ├── forecastHandler.ts           # get_forecast (+ compare_models, ensemble_spread, normals, astronomy)
│   ├── currentConditionsHandler.ts  # get_current_conditions (NOAA / Open-Meteo / METAR; fire weather, thermal stress)
│   ├── alertsHandler.ts             # get_alerts — routed by country (NOAA / GeoMet / MeteoAlarm / national CAP IN-PH-ID / JMA / Google fallback); GB: + EA flood warnings section
│   ├── historicalWeatherHandler.ts
│   ├── weatherSummaryHandler.ts     # get_weather_summary — composite, fans out to the others
│   ├── statusHandler.ts
│   ├── locationHandler.ts           # search_location
│   ├── airQualityHandler.ts         # get_air_quality (+ CAMS pollen, Google pollen fallback, ECCC AQHI section, NEA Singapore PSI and PM2.5 section; primary scale by country in the US–Canada overlap, box elsewhere)
│   ├── aqhiSection.ts               # get_air_quality's ECCC AQHI section: Canada box → nearest community within 25 km (none → no
│   │                                #   country lookup) → country `ca` (positive test) → observation + forecast concurrently; garnish,
│   │                                #   never rejects, one warn per failure nobody logged; one ref'd 6 s wait, expiry → one info and no section
│   ├── marineConditionsHandler.ts
│   ├── observedWaterSection.ts      # get_marine_conditions observed tides, water level, water temperature, buoy and Australian wave buoy: five parts
│   │                                #   fetched concurrently (water temperature only when the dispatch passes its source; the wave buoy only with its source and
│   │                                #   inside the IMOS request box), never rejects; per-part failure line; coverage line only when the four NOAA parts read
│   │                                #   their lists and found nothing; the wave buoy states a failure, never an absence, and is rendered last
│   ├── modelledWaterSection.ts      # get_marine_conditions modelled SST and high/low tide windows (Open-Meteo Marine), below the observed section on both
│   │                                #   paths; garnish, never rejects, one warn per failure; tide list omitted when the CO-OPS list renders
│   ├── weatherImageryHandler.ts     # get_weather_imagery (+ composite radar maps; satellite composites: GOES GeoColor or Himawari-9
│   │                                #   clean infrared + outlines, no-coverage note off every disk; outlines best-effort on radar and satellite)
│   ├── lightningHandler.ts
│   ├── riverConditionsHandler.ts    # NOAA NWPS (US) / Environment Agency (GB) / ECCC hydrometric (CA; box + country 'ca', ahead of the US box) / Open-Meteo Flood (elsewhere); on `auto` the German gauge section is started beside the
│   │                                #   model request and appended below the complete model answer (a supplement, not a route)
│   ├── wildfireHandler.ts           # NIFC (US, PR, VI, GU) / NASA FIRMS (elsewhere); EFFIS fire danger section started beside FIRMS, appended only when FIRMS succeeded
│   ├── aviationWeatherHandler.ts    # get_aviation_weather — station or point; hazards first (SIGMET / G-AIRMET at the
│   │                                #   point, every not-an-all-clear state), TAF (own or nearest, tiered search), TAF
│   │                                #   airport METAR, PIREPs; Zulu times, aviation units, the one raw-text fence (fenceRawText, in utils/upstreamText.ts)
│   ├── criticalAlertBanner.ts       # Life-threatening NWS alert banner — NWS-jurisdiction pre-filter, one
│   │                                #   getAlerts call, silent-omit failure posture in one place
│   ├── forecastDiscussion.ts        # get_forecast include_discussion: the NWS office's latest AFD + HWO, fenced verbatim;
│   │                                #   office-candidate pre-filter, one note per failed product, never rejects
│   ├── spcOutlookLine.ts            # get_forecast's automatic SPC line (Marginal or above, in range); positive-assertion-only,
│   │                                #   silent omit + one log line per failed day (the SPC client's when it logged it), never rejects; not in the summary
│   ├── cpcOutlookSection.ts         # get_forecast's NOAA CPC 6-10 / 8-14 day outlook section: country not-us or outside the CPC boxes → no request;
│   │                                #   "equal chances" only with country us, never east of 180; four layers from one pull, a failed one "not available"; budget skip at 10 s; never rejects
│   ├── malaysiaForecastSection.ts   # get_forecast's MET Malaysia district forecast section: Malaysia box gate (no geometry load, timer, request or log outside), one lazy geometry load (a failed one is not memoised: one warn, retried next call), a point in no named district ends it, a supplied non-`my` country code ends it before the timer, one national forecast request, days from the clock after the answer, country `my` (positive test, only after days exist), one 7 s wait; silent omit + one warn unless the service logged; never rejects; not in the summary
│   ├── stormReportsSection.ts       # get_historical_weather's SPC storm-report section (US, ≤ 7 report days, 25 mi): per-day failure /
│   │                                #   not-published lines, never rejects
│   ├── observedDaysSection.ts       # get_historical_weather's RCC ACIS observed station-days section (isInUS and an NWS country code or none):
│   │                                #   garnish, silent omit + one warn (class only), budget skips at 15 s / 10 s left with one info, never rejects
│   ├── forecastThermalStress.ts     # get_forecast's per-day heat-stress / frostbite lines, both paths: day gate; Open-Meteo: one garnish
│   │                                #   hourly fetch; NOAA: the gridpoint the forecast already reads (every call), published wind chill where
│   │                                #   present, NWS WBGT where usable (else estimated), ungated NWS HeatRisk line at local noon;
│   │                                #   banded on the display value; never rejects
│   ├── solarSection.ts              # get_forecast include_solar: one getSolarDaily call, never rejects; failure → one stated line, one warn unless the service logged it
│   ├── seasonalOutlookSection.ts    # get_forecast granularity "seasonal": SEAS5 anomalies (contract, propagates) + ENSO line (garnish, never rejects; one warn unless the service logged it)
│   ├── tropicalCycloneContext.ts    # NHC tropical cyclone lines for a point (centre within 1,000 km or inside the 5-day cone);
│   │                                #   positive-assertion-only, silent omit + one warn per failure, never rejects; unwired
│   ├── droughtMonitorLine.ts        # get_current_conditions include_fire_weather: the US Drought Monitor county line on all three paths; NWS-candidate
│   │                                #   pre-filter, Census county gate, garnish (never rejects, one warn per failure), started before the source arms
│   ├── snowpackSection.ts           # get_current_conditions' SNOTEL section: box gate, nearest site within 25 km, season gate; silent omit + one warn
│   │                                #   per failure (the service's when it logged), never rejects; appended below the footer on every path; not in the summary
│   ├── singaporeSection.ts          # get_current_conditions' NEA Singapore section: box gate (no timer, request or log outside), a supplied non-`sg` country code ends it before the timer, four national files at once, nearest station with a value per product within 10 km,
│   │                                #   country `sg` (positive test, only after a reading exists), one 6 s wait; each failed file drops its one line, one warn unless the service logged; never rejects; not in the summary
│   ├── singaporeAirSection.ts       # get_air_quality's NEA Singapore air quality section: box gate (no timer, request or log outside), a supplied non-`sg` country code ends it before the timer (`typeof` test, so a `null` does not reject), the PSI and PM2.5 files at once, a reading per file by age, country `sg` (positive test, only after a reading exists), one 6 s wait,
│   │                                #   each failed file drops its column, one warn unless the service logged; never rejects; not in the summary
│   ├── swobSection.ts               # get_current_conditions' Canadian station section: Canada box gate (no timer, request or log outside), a supplied non-`ca` country code ends it before the timer, one SWOB request, nearest station with a usable temperature within 25 km, country `ca` (positive test, only after a reading exists), one 6 s wait; silent omit + one warn unless the service logged; never rejects; not in the summary
│   ├── fireDangerSection.ts         # get_wildfire_info's EFFIS fire danger section: EFFIS box gate (no request, no log outside), local dates, three single-day pulls
│   │                                #   at once, never rejects; one warn unless the service logged a failed day; appended after a successful FIRMS render only
│   ├── germanGaugeSection.ts        # get_river_conditions' German gauge section: Germany box gate (no timer, request or log outside), nearest gauge per waterway within 25 km
│   │                                #   (none → no country lookup), country `de` (positive test), one 6 s wait; silent omit + one warn unless the service logged; never rejects; not in the summary
│   ├── spaceWeatherHandler.ts       # get_space_weather: Kp now + NOAA G, R and S scales, SWPC watches and warnings in effect, complete-day Kp outlook
│   │                                #   with R/S chances, OVATION overhead probability at the nearest cell + darkness;
│   │                                #   four fetches concurrent, each failure one not-an-all-clear line; isError only when all four fail
│   ├── agriculturalWeatherHandler.ts  # get_agricultural_weather: validate before any request; ICON forecast (contract, propagates) → daily GDD/ET0/precip
│   │                                #   table, GDD summary, soil temperature and moisture by depth (water/ice cell → one line); start_date before the local
│   │                                #   today → archive season total after the forecast (failure = one line, no isError)
│   ├── climateTrendHandler.ts       # get_climate_trend: start_year validated before any request; one ERA5 archive table (contract, propagates; cached
│   │                                #   per cell and year), sliced at read time; per-variable trend or not-enough line; fixed disclosures
│   └── savedLocationsHandler.ts     # save/list/get/remove_saved_location
├── services/                # External API clients (one per upstream)
│   ├── noaa.ts              # NOAA Weather API (forecast, observations, alerts, NWPS rivers); an alerts point NWS refuses as out of bounds → not covered (cached on the alerts TTL); the nulled-latest fallback list (no range) on its own key and the current-conditions TTL
│   ├── openmeteo.ts         # Open-Meteo (forecast, archive, AQ, marine, marine sea level + SST (garnish, no retry), flood, model comparison, ensemble, seasonal, agriculture (ICON soil + ET0, contract; archive season days, parsed before caching), climate trend (ERA5 1950→last year, two daily variables, one attempt, waits up to the tool budget, parsed annual table cached)); normals and climate-trend tables persisted through an attached ArchiveTableStore (normals: complete 1991-2020 bodies only; climate trend: every year complete and the last year past the 7-day correction window)
│   ├── nominatim.ts         # Nominatim/OSM country-level reverseCountry (forward geocoding is geocoding.ts)
│   ├── geocoding.ts         # Multi-provider geocoding with automatic fallback
│   ├── meteoalarm.ts        # EUMETNET MeteoAlarm — European national warnings; copies of one CAP message (same sender, identifier, sent) merged before caching when their lifecycle fields agree, areas unioned; `responseType` parsed; green or `AllClear` entries named by `isMeteoAlarmNonWarning`, never listed or counted, one disclosure line
│   ├── geomet.ts            # MSC GeoMet — Canadian alerts; reads to the last page (offset paging, at most 5 pages, never the `next` href); a read that stops short is marked incomplete, cached as incomplete, and never rendered as an all-clear
│   ├── nationalCap.ts       # National CAP feeds — NDMA SACHET (IN), PAGASA (PH), BMKG (ID), SMN-CONAGUA (MX), INMET (BR), SMN (AR), TMD (TH), IDEAM (CO), NCM (SA), MetService (NZ), Solomon Islands Meteorological Service (SB), TCI Emergency Alerts (TC); per-feed index age window ahead of the item cap; per-feed ring and size bounds and document fan-out; opt-in strict index shape; an empty active view of a checked index needs the quiet envelope (refused at read time in `readView`, never cached); an unrecognised structured envelope member of a checked index counts as one unavailable alert (the service always asks the parser via `reportUnknownMembers`; counted in `refresh` and `getIndex`'s dropped total, warn reason `unknown-envelope-member`); opt-in https upgrade of a feed's own links (AR); `polygonSource: 'none'` (read no geometry, so every warning is listed at country level: PH, SB, TC, whose drawn areas leave out places the warnings name); two opt-in per-feed settings for a bucket shared by many publishers: `omitSenderName` (leave `senderName` out of the parsed warning, so no render prints it: TC, whose sender field names an individual) and `checkQuietLinkPath` (an empty list is believed only when the feed's own channel link lies under the feed's `allowedPathPrefixes`, passed to the parser as `quietLinkPathPrefixes`: SB, TC; a sibling publisher's folder, or a `%2e%2e` form, is refused); per-feed link host alias to a listed host (AR: `forms.` → `ssl.smn.gob.ar`), the allowlist still the only gate; copies of one CAP message (same sender, identifier, sent) merged when their lifecycle fields agree, areas and rings unioned; a linked polygon fetched once per message and URL, its rings copied to every copy; first XML upstream; HTML index fallback (IN)
│   ├── googleWeather.ts     # Google Weather publicAlerts — optional keyed global alerts fallback
│   ├── googlePollen.ts      # Google Pollen API — optional keyed global pollen fallback
│   ├── environmentAgency.ts # EA flood-monitoring — GB river gauges, levels, typical ranges (station detail on its own 30 s cap; a failed fetch is stated on its gauge); flood warnings at a point (`/id/floods`, EA's own 1 km area filter, `alerts` TTL, parsed projection cached) (keyless, OGL v3)
│   ├── ecccHydrometric.ts   # ECCC hydrometric (GeoMet OGC API) — the national active real-time station list in one request (`properties=` cut to the parsed fields) and the latest reading per station; contract, no retry; station list cached whole under one key (never a reading), readings on their own clock, fan-out 4; keyless
│   ├── ecccAqhi.ts          # ECCC Air Quality Health Index (GeoMet OGC API) — the community list in one request (cached parsed and unfiltered), the latest observation and the latest period forecast per community (validated raw body cached, age classified at read time); garnish, no retry; a malformed or contradicted-empty body throws and is never cached; keyless
│   ├── ecccSwob.ts          # ECCC real-time surface observations (SWOB, GeoMet OGC API `swob-realtime`) — the hourly `MSC` station rows in a box around one 2 dp point, one request (request shape and parse in utils/swobReadings.ts), read through utils/garnishJsonReader.ts; garnish: no retry, fixed messages, logs { service, operation, status, code }; parsed rows cached per 2 dp point on `ttl.swobReadings`, `[]` included, no clock stored, age and selection at read time, parse before the cache write, failures never; 5 s cap; keyless; one circuit breaker per instance (`CIRCUIT_BREAKER`), for this product and not the host
│   ├── jma.ts               # JMA disaster-prevention XML — Japanese warnings; conditional index revalidation
│   ├── spc.ts               # NOAA Storm Prediction Center categorical day 1-3 outlook files and daily storm-report CSVs (whole file cached; no
│   │                        #   coordinate sent — containment is tested locally); never retried
│   ├── nhc.ts               # NOAA National Hurricane Center — CurrentStorms.json and 5-day cone KMZs (allowlisted path,
│   │                        #   no coordinate sent; whole parsed feed cached); never retried; unwired
│   ├── metno.ts             # MET Norway Locationforecast — Open-Meteo outage fallback for get_forecast;
│   │                        #   If-Modified-Since revalidation, contact-bearing UA, 4-decimal coords
│   ├── metMalaysia.ts       # MET Malaysia district forecasts (data.gov.my) — the national list (about 1,200 rows) in one request, no coordinate or district sent (request shape and parse in utils/malaysiaForecast.ts); garnish: no retry (a 429 included), fixed messages, logs { service, operation, status, code }; the parsed list cached whole under one key on `ttl.malaysiaForecast`, day choice at read time, parse before the cache write, failures never; 6 s cap; keyless
│   ├── nifc.ts              # NIFC wildfire incidents (US)
│   ├── coops.ts             # NOAA CO-OPS — tide and water-level station indexes, hi/lo predictions, latest water level;
│   │                        #   the water-temperature index (`expand=sensors`, cached whole with a per-row sensor state, filtered at
│   │                        #   selection) and the `water_temperature` `date=latest` product (own 2,000-row cap, no datum);
│   │                        #   requests name a station id, never a coordinate; no retry; 403 is a throttle
│   ├── ndbc.ts              # NOAA NDBC — the national latest_obs.txt buoy file, fetched whole; no retry
│   ├── imos.ts              # IMOS / AODN wave buoys (GeoServer WFS) — the national last-7-hours wave rows in one JSON request (`geom` named, no coordinate sent); garnish: no retry, fixed messages, logs { service, status, code } (+ `securityEvent` over the row cap); parsed rows cached under one clockless key on `ttl.imosWaveBuoys`, parse before the cache write, failures never; keyless
│   ├── cpc.ts               # NOAA Climate Prediction Center — the ENSO diagnostic discussion page, raw HTML cached whole (parsed by utils/ensoStatus.ts); never retried; garnish
│   ├── cpcOutlook.ts        # NOAA CPC 6-10 and 8-14 day outlooks — ArcGIS point query per window and variable on mapservices.weather.noaa.gov (request shape and parse in utils/cpcOutlook.ts); the four parsed layers of a 2 dp point cached as one entry, only when all four parse; a parse failure warns once inside the shared pull; never retried; garnish
│   ├── usdm.ts              # US Drought Monitor county statistics (cumulative, 35-day window, FIPS only) and the Census geographies county lookup (coordinate at 4 dp); garnish: no retry, fixed messages, logs { service, status, code }; parsed rows and the not-covered null cached
│   ├── snotel.ts            # USDA NRCS AWDB — SNOTEL active-site list (whole, cached) and one site's 8-day WTEQ/SNWD with medians; only the station triplet is sent, never a coordinate; never retried
│   ├── swpc.ts              # NOAA Space Weather Prediction Center — OVATION aurora grid, planetary Kp (observed/estimated/predicted), NOAA scales and the message log (alerts.json, the parsed 30-day log cached whole); four global files, no coordinate sent; parsed values cached; never retried
│   ├── effis.ts             # Copernicus EFFIS fire danger (WMS GetFeatureInfo HTML, one Fire Weather Index per 2 dp point and local date); garnish: no retry, fixed messages, logs { service, status, code }; `value` and `masked` cached, `absent` and failures never; parse before the cache write; keyless
│   ├── pegelonline.ts       # PEGELONLINE river gauges (German federal waterways) — the stations near one 2 dp point with their current readings in one JSON request (26 km), read through utils/garnishJsonReader.ts; garnish: no retry, fixed messages, logs { service, status, code }; every parsed list cached, `[]` included, failures never; parse before the cache write; keyless
│   ├── neaSingapore.ts      # NEA Singapore real-time readings on data.gov.sg (WBGT, rainfall, air temperature, relative humidity, and the regional 24-hour PSI and one-hour PM2.5) — six national JSON files, one request each, no coordinate or date sent; garnish: no retry (a 429 included), fixed messages, logs { service, product, status, code }; each parsed file cached under its own key on `ttl.singaporeReadings`, age and selection at read time, parse before the cache write, failures never; keyless
│   ├── firms.ts             # NASA FIRMS satellite fire detections (global)
│   ├── acis.ts              # RCC ACIS — US daily temperature records and NCEI 1991-2020 daily station normals (station list per
│   │                        #   place, table per station, both on `ttl.normals`, single-flight; no retry);
│   │                        #   observed station days (coverage list per place and range, days per station, both on
│   │                        #   `getHistoricalDataTTL(end)`, single-flight; no retry); the two `/MultiStnData` station lists take
│   │                        #   a cap from the caller (5-20 s, what the tool budget spares above the steps after it; a joiner
│   │                        #   waits no longer than its own cap), the one-station `/StnData` requests 5 s; the normals list asks
│   │                        #   for the two temperature normals only; the records-station key carries the
│   │                        #   country class (`us` / `other`) only when a country is known
│   ├── ncei.ts              # NCEI 1981-2010 climate normals (CDO; optional token, US)
│   ├── aviationWeather.ts   # aviationweather.gov data API — METAR by box (worldwide station obs) and by station, TAF by
│   │                        #   station and box, stationinfo, PIREP by box, SIGMET and G-AIRMET (fore 0/3/6) world feeds;
│   │                        #   garnish calls (station METAR, PIREP) never retried
│   ├── blitzortung.ts       # Blitzortung MQTT lightning
│   ├── rainviewer.ts        # RainViewer radar tiles
│   ├── gibs.ts / basemap.ts # NASA GIBS tiles; `gibs.ts` owns the shared satellite selector (`satelliteFor`, nearest sub-point: GOES-East, GOES-West, Himawari-9) and layer table (`SATELLITE_LAYERS`, each row with its matrix set and max zoom); base-map and satellite window fetch + stitch for composites; scan time from `layer-time-actual`, one HEAD for the single frame, stored with each satellite tile and composite
│   ├── locationStore.ts     # Saved locations persistence (~/.weather-mcp/locations.json)
│   └── archiveTableStore.ts # Closed-period archive tables on disk (~/.weather-mcp/archive-cache/): one hashed file per entry, enveloped; O_NOFOLLOW read, validated by the kind on read and write; wx 0600 temp + write loop + fsync + rename; fresh dirs 0700; unreadable never replaced; 500 entries / 256 KiB; never throws, logs { kind, reason, code } only; built only by the entries
├── types/                   # One file per upstream response shape (all optional fields for 3rd-party JSON)
│   ├── jma.ts               # JMA Atom index + VPWW53 warning document (JMA H27 schema, not CAP)
│   ├── snotel.ts            # SNOTEL station-list row and daily data entry (USDA NRCS AWDB)
│   └── usdm.ts              # USDM county statistics row + Census geographies (Counties layer)
├── data/                    # Generated, committed data artifacts — never hand-edited
│   ├── jmaAreas.ts          # JMA class10 warning-area geometry (143 areas), from scripts/generate-jma-areas.mjs
│   └── malaysiaDistricts.ts # Malaysian district boundaries (DOSM, 160 districts, delta-coded integer rings with holes) joined to MET Malaysia `Ds` ids, the districts MET forecasts separately by parent, and the retired ids, from scripts/generate-malaysia-districts.mjs; `Kecil Lojing` has no id and stays in on purpose
├── utils/                   # Shared utilities — prefer pure, I/O-free modules here
│   ├── cache.ts             # LRU cache with TTL
│   ├── validation.ts        # Input validation (all user inputs go through here)
│   ├── units.ts / unitPreferences.ts / unitFormat.ts / temperatureConversion.ts
│   ├── upstreamText.ts      # Upstream text in Markdown: fenceRawText (verbatim fence, longest backtick run + 1), singleLineText (control/bidi class → space, whitespace collapsed, backticks kept), the shared control/bidi class (pure)
│   ├── criticalAlert.ts     # Life-threatening-alert gate, selection, banner copy (pure)
│   ├── nwsGenericAlert.ts   # NWS generic alert events (closed list of six): the hazard line below full detail — NWSheadline, else the description's first sentence (200-code-point bound, labelled excerpt), else none (pure)
│   ├── nwsMessageType.ts    # NWS alert messageType → 'cancel' | 'update' label (exact CAP strings; anything else none); a cancellation re-uses its event name (G77) (pure)
│   ├── nwsJurisdiction.ts   # NWS alert-authority country codes: code-alone and code-plus-territory-box sets; isNwsOfficeCandidate,
│   │                        #   the deliberately wide pre-filter behind the discussion's "outside the area" sentence; isUsStationPoint
│   │                        #   (isInUS and an NWS country code or none), shared by the normals cascade and the observed-days section (pure)
│   ├── nwsOutOfBounds.ts    # NWS alerts refusal: an /alerts request answered 400 InvalidParameter "point … out of bounds" (exact type, exact detail; anything else fails closed to the old path) and the not-covered copy (pure)
│   ├── cpcOutlook.ts        # CPC 6-10 / 8-14 day outlooks: window and variable tables, the CONUS / Alaska / Aleutians / Hawaii domain boxes (the jurisdiction's own extent; both ±180 spellings), 2 dp point-query params, layer parse by field name (error body, `exceededTransferLimit`, non-array features, > 16 features and a non-empty list with no usable feature refuse; a date `Date` cannot represent is unusable; highest prob wins, first on a tie); render drops a future issue as stale and a variable whose dates differ from its window (pure)
│   ├── spcOutlook.ts        # SPC categorical outlook: envelope parse, max-DN category at a point (label table, holes),
│   │                        #   VALID_ISO / compact-UTC window, range test, line format; domain superset box (pure)
│   ├── stormReports.ts      # SPC storm reports: one day file parsed by section header name (tornado / wind / hail), row cap returns no reports + trim flag (G8),
│   │                        #   US gate (isInUS or western Aleutians), 7-day / 2011-10-01 day list, 12Z report instant, display-rounded radius selection (G69), TTL pick, oneLine (pure)
│   ├── displayBanding.ts    # displayValue — round to the render site's precision before banding (pure)
│   ├── observationCore.ts   # NOAA observation core (temperature, dewpoint, wind speed, pressure): all-null predicate for a nulled `latest` body, newest usable pick from the observation list, readable-time test (`isUsableObservationMember`), per-field type check that returns the same object or a copy with the unreadable fields removed (`readableObservation`) (pure)
│   ├── degreeDays.ts        # Heating / cooling degree days: (high + low) / 2 per day against 65°F / 18°C, hourly → complete local-date extremes (24 distinct hours, no repeated stamp, string-sliced), N-of-M usable days, totals rounded once at render (pure)
│   ├── climateTrend.ts      # get_climate_trend: ERA5 archive daily parse by field name (cap refuses, G8; exact units), complete-year annual table, OLS with lag-1-adjusted 90 % range (Student t, real df), cache key, `CLIMATE_TREND_TABLE_KIND` + `isAnnualClimateTable` (the archive-store kind; exact fields, one row per year from 1950, incompleteYears exactly the null years) (pure)
│   ├── agriculture.ts       # get_agricultural_weather: Open-Meteo ICON forecast parse by field name (exact units, caps refuse, G8), GDD on degreeDays.ts (crop table: corn/soybean modified 10-30 °C, wheat 0, cotton 15.6, custom base uncapped; °F-days × 1.8), soil daily means from complete days (24 distinct hours), all-layer-zero moisture = water or ice, report copy (pure)
│   ├── solarRadiation.ts    # get_forecast include_solar section: MJ/m² ÷ 3.6 → kWh/m² (= peak sun hours), sunshine of daylight hours, null day "irradiation unavailable", all-null "not covered" text, rows bounded by days (pure)
│   ├── envBoolean.ts        # parseEnvBoolean — true/false/1/0, any case, else 'invalid'; returns, never warns (pure)
│   ├── nowcast.ts           # minutely_15 nowcast: model superset boxes, 3-state response classification, quarter bands, hourly-probability pick (pure)
│   ├── finiteSample.ts      # finiteSampleAt — one series sample, or undefined when null/non-finite; finiteOrNull — a derived result, or null when non-finite (pure)
│   ├── precipType.ts        # Open-Meteo daily precipitation-type line: snow (as returned, in/cm) and rain + showers parts, omitted when they round to 0; freezing-code suffix (56/57 drizzle, 66/67 rain); gated on display values (pure)
│   ├── seasonalOutlook.ts   # get_forecast granularity "seasonal": SEAS5 monthly anomaly rows (K ×1.8, no +32; mm as length), signed display values, "near normal" at 0, not-covered predicate, 12-month bound (pure)
│   ├── ensoStatus.ts        # CPC ENSO discussion page: tag strip, entity decode, status allowlist (7 CPC statuses), synopsis ≤ 600 chars as escaped plain text, the ENSO line (pure)
│   ├── gridpointSeries.ts   # NWS gridpoint validTime → interval; value at an instant; interval length at an instant (`intervalSpanMsAt`); max over a window; all-zero predicate (`isAllZero`); unit guard (`gridpointToDisplayUnit`); per-period QPF total by overlap (`allocatePeriodPrecipitationMm`); bounded with a securityEvent warn (pure)
│   ├── connectionFailure.ts # Transport codes meaning "connection failed before any answer"; shared by the alert-feed services, NOAA and Open-Meteo (pure)
│   ├── fixedTextErrorMapper.ts # The one fixed-text request-failure mapper for the keyless garnish services: oversize → response (optional 3xx, then the service's own status rule) → timeout → connection → fallthrough, always a new plain Error; the one structural isAxiosLikeError (pure)
│   ├── circuitBreaker.ts    # One garnish product's circuit breaker and the failure classifier: three failures in a row (parallel ones count once) → rest 60 s or `Retry-After`, at most 10 min → one probe; a 4xx about one point, a proxy's refused CONNECT, our own cancel and an unknown error are neutral; per product, never per host, never on a contract source; acquire and settle synchronous (G20), no timer (pure, injected clock)
│   ├── garnishJsonReader.ts # The shared reader for keyless JSON garnish sources: one bounded client (maxRedirects 0, the service's byte limit, the deadline adapter), read = GET + parse outside the request's try (unusable → fixed text, `UNUSABLE_BODY` a log field only), pull = guarded cache read → sharedPull whose start writes the parsed value (G195); one warn of { service, operation, status, code } and markLogged on every failure; the service owns the cache, key, TTL and parser; an optional `breaker` skips the GET while the source rests (fixed text, marked logged, `debug`), and `read` settles its permit on every way out
│   ├── requestSpacer.ts     # Per-upstream request-start spacing by synchronous slot reservation; inside a tool call a wait the budget cannot cover reserves nothing and rejects with the spent-budget error (pure)
│   ├── httpDeadline.ts      # withRequestDeadline — one wall-clock deadline per axios request (proxy included), emitted as axios's own ECONNABORTED; every axios.create passes it; hands a tunnelled https request proxy: false and a per-request TunnelAgent on its own signal; gives a non-tunnelled `maxRedirects: 0` request a shared keep-alive agent with a 5 s connect cut (`CONNECT_TIMEOUT_MS`)
│   ├── toolBudget.ts        # Per-tool-call wall-clock budget (max(API_TIMEOUT_MS, 55 s)) carried in an AsyncLocalStorage; read by httpDeadline at the seam and by the lightning query, written by the dispatch; runWithFreshToolBudget nests a fresh budget of the same length for a shared pull (sharedPull.ts); `backoffFitsToolBudget` (+ `MIN_RETRY_ATTEMPT_MS`) gates every retry backoff; arms no timer (pure)
│   ├── sharedPull.ts        # The one single-flight join: a shared pull runs on a fresh budget of its own (runWithFreshToolBudget); each caller waits no longer than its own remainder, then gets the site's budgetSpent answer; one ref'd timer per waiting caller
│   ├── callerAudience.ts    # Per-tool-call caller audience (local owner or remote caller) in an AsyncLocalStorage; written by the dispatch, read by errorTextForCaller and the saved-location renders; "local" outside a scope (pure)
│   ├── proxyTunnel.ts       # Per-request CONNECT tunnel agent hooked on the deadline's signal; tunnelProxyFor mirrors axios's proxy-from-env selection (no logging)
│   ├── savedLocationShape.ts  # Saved-location record-shape contract — entry predicate, write-side validator, read-side describer and stored-field readers; the write-only size limits (pure)
│   ├── serviceStatusCoverage.ts  # check_service_status's probed/not-checked upstream lists; drift-guarded against src/services/ (pure)
│   ├── serviceStatusProbe.ts     # check_service_status probe outcome type + 200/429/other classification; both probes import it (pure)
│   ├── logger.ts            # Structured logging to stderr; LOG_LEVEL parsing; log redaction (coordinates, URLs, error text)
│   ├── loggedFailure.ts     # markLogged / wasLogged: a WeakSet mark a service sets on an error it already logged, read only by the degrading handlers (banner, SPC line, discussion, forecast thermal-stress lines, storm-report section, observed station-days section, drought line, snowpack section, space weather sections, the modelled marine section, the AQHI section, the EFFIS fire danger section, the German gauge section, the agricultural season total, the Australian wave buoy part, the Singapore readings section, the Singapore air quality section, the Canadian station section, the Malaysian district forecast section) to skip their own warn (pure)
│   ├── noaaProductFailure.ts# markNoaaProductFailure / isNoaaProductFailure: a WeakSet mark NOAAService sets on a grid-forecast, station-list or observations failure after the point resolved; read only by the get_forecast, get_current_conditions and get_historical_weather NOAA fallback arms to pick a product-failure note over the coverage note (pure)
│   ├── locationResolver.ts  # location_name / city_name / lat-lon → coordinates; shared country-code resolution
│   ├── geography.ts         # isInUS and region helpers
│   ├── timezone.ts          # Local-time formatting, formatObservationAge
│   ├── timezoneOverrides.ts # Point-override boxes for tz-lookup's date-line defects (AS, Tokelau, St Lawrence Is., Umnak); consulted first by guessTimezoneFromCoords (pure)
│   ├── normals.ts / records.ts / astronomy.ts        # Climate normals (US cascade, only at an isUsStationPoint: NCEI with a token → RCC ACIS station → Open-Meteo computed; garnish), US records (station filtered to the resolved country's class by ACIS `state`), almanac
│   ├── acisNormals.ts       # ACIS station normals: MultiStnData station list (by field name, both temperature normals to qualify, cap refuses), nearest within 25 km over the whole list, StnData leap-year table by row date, station line, station-list cap (5-20 s, from the tool budget) (pure)
│   ├── acisObserved.ts      # ACIS observed station days: MultiStnData smry_only coverage list (counts by field name, cap refuses), nearest temperature station within 25 km at 80 % of the usable days else nearest precipitation-only, StnData rows by expected date (row count and every date checked; T trace, S subsequent, <n>A accumulated, M missing) (pure)
│   ├── modelComparison.ts / ensembleSpread.ts        # Forecast agreement + member spread (pure)
│   ├── fireWeather.ts / thermalStress.ts             # Fire indices incl. Fosberg; wind chill, frostbite, WBGT; per-day published wind-chill and WBGT picks (`pickDailyPublishedWindChill`, `pickDailyPublishedWbgt` with `NWS_WBGT_MAX_INTERVAL_MS`) (pure)
│   ├── nwsHeatRisk.ts       # NWS gridpoint HeatRisk (0-4): level at an instant (1-4 only, else null), NWS's own level names and wording, the HeatRisk line (pure)
│   ├── firmsHotspots.ts / metarStation.ts / riverDischarge.ts  # FIRMS parse+cluster; METAR picker; GloFAS cell snap and the discharge text (`formatDischarge`, shared with the German gauge section) (pure)
│   ├── tafForecast.ts       # TAF airport pick (tier-accepted, nearest by distance), spherical-cap search box shared with PIREPs (every longitude when the cap reaches a pole; one or two slices at ±180°), forecast-group decode by field name (pure)
│   ├── gibsScanTime.ts      # NASA GIBS `layer-time-actual` scan time: exact `YYYY-MM-DDTHH:MM:SSZ` read by components, round-tripped, 5-minute future skew; window summary (single / range / none); the single-frame line and composite sentence (pure)
│   ├── zuluTime.ts          # `YYYY-MM-DD HH:MMZ` and range formatting from getUTC* accessors; non-finite → undefined (pure)
│   ├── aviationHazards.ts   # SIGMET / G-AIRMET containment at a point: validity before geometry, named untestable list, GD2 snapshot + cycle-change rule, antimeridian rings, G-AIRMET domain superset box, altitude text, hazard glosses (pure)
│   ├── pilotReports.ts      # PIREP selection: radius and age filter, newest first, cap and remainder, two-slice search box at ±180° (pure)
│   ├── firmsProducts.ts     # FIRMS product table (NOAA-20/21), freshness by clock, satellite names (pure)
│   ├── firePerimeter.ts     # NIFC perimeter distance: zero inside, nearest edge outside, even-odd over all rings (pure)
│   ├── eaGauges.ts          # EA station filter, measure selection, level banding (pure)
│   ├── eaFloodWarnings.ts   # EA flood warnings: /id/floods parse by field name (non-object envelope or non-array items refuses, G4; > 200 items refuses, G8; a non-object entry counted unreadable), levels 1-3 in force (unknown level listed first, level 4 never), times as published with no zone (G162), section copy and the EA/OGL attribution (pure)
│   ├── ecccAqhi.ts          # ECCC AQHI: community list parse by field name (unusable envelope, incomplete list and zero usable rows throw, G4/G8), nearest community within 25 km over the whole list, per-community observation and period-forecast classifiers (`value`/`stale`/`none`/`failed`; id check, newest row by stamp, 3 h / 24 h freshness, contradicted empty and nested nulls fail), the envelope validator the service runs before its cache write, 10+ value and band from the displayed integer, section copy with per-period local dates (pure)
│   ├── ecccGauges.ts        # ECCC hydrometric: national station list and latest-reading parse by field name (unusable envelope, zero-usable page and unparsable DATETIME throw; an incomplete list keeps no stations, G8), nearest-station select over the whole list with full-set count, reading age and staleness (pure)
│   ├── capParse.ts / pointInPolygon.ts  # CAP 1.2 XML → records, active filter, per-feed window and bounds, strict index shape (a checked parse that keeps members under a non-quiet envelope reports it under `reportUnquietEnvelope`; an unrecognised structured envelope member of a checked index is counted as `unknownMemberCount`, opt-in under `reportUnknownMembers`, so the list is never read as empty; the service refuses the empty view), SACHET HTML index reader, feed-URL allowlist; ray-casting point-in-ring with an antimeridian (sign-flip ring) matcher (pure)
│   ├── capActiveFilter.ts   # CAP lifecycle filter shared by MeteoAlarm and national CAP: status, expiry, Cancel and Update matched by message identity (sender, identifier, sent); bare or ambiguous references retire only a unique match; `collapseAgreeingCapCopies`, the shared collapse that merges copies of one message only when every copy has one lifecycle signature (expires, msgType, status, references, referenceIdentities, onset, responseType) (pure)
│   ├── jmaParse.ts          # JMA index + warning-document parsers; class10 level selection (pure); per area, counts the Kind entries it could not read (unreadKinds), and a reader treats that area as unconfirmed
│   ├── metnoParse.ts        # met.no timeseries → daily across the 1 h/6 h seam; symbol gloss (pure, SI in/SI out)
│   ├── jmaAreaResolver.ts   # Coordinate → class10 area (pure) + the artifact's one lazy load site
│   ├── jmaWarningNames.ts   # JMA warning-name English gloss and tier classification (pure)
│   ├── composite.ts         # PNG stitch/blend/marker/encode; satellite coverage test by alpha around the marker; outline visibility past the marker's clear zone (ΔRGB) (pure)
│   ├── webMercator.ts       # Web-Mercator tile index + clamp latitude, shared by RainViewer and GIBS tile URLs (pure)
│   ├── airQuality.ts / marine.ts / snow.ts / distance.ts / geohash.ts
│   ├── tides.ts             # CO-OPS index parse, the shared station-index refusal (error key, empty list, count mismatch;
│   │                        #   applied by the service before cache), skipped index rows counted (`dropped`), an incomplete
│   │                        #   index (`isIncompleteIndex`: trimmed or dropped) backs no claim, nearest station within 25 km,
│   │                        #   datum (MLLW / LWD), body classification (the `date=latest` water-level list has its own 2,000-row cap, which refuses), observed-section copy and tide / water-level lines
│   │                        #   (3 h staleness; the water-level newest unusable instant refuses an older reading), station
│   │                        #   labels through `singleLineText` (pure)
│   ├── coopsWaterTemp.ts    # CO-OPS observed water temperature: the `expand=sensors` water-temperature index parsed with a per-row sensor state (active / none / unknown; an explicit `sensors: null` is none, a missing block fails open), nearest non-`none` station within 25 km, `water_temperature` `date=latest` body classification (own 2,000-row cap refuses, station identity check, error beside data never data), newest-reading selection (3 h, 5 min future skew, -5..50 °C, all-zero flags; an unusable newest row refuses an older reading), part copy with `singleLineText` station labels (pure)
│   ├── modelledTide.ts      # Open-Meteo Marine sea level + SST: parse by field name (120-sample cap refuses, G8), UTC stamps via Date.UTC, high/low extrema (plateau = one, both neighbours finite) with 0.08 m display-value persistence pruning, 0.20 m small-range line, 48 h window, section copy (pure)
│   ├── buoyObs.ts           # NDBC latest_obs parse by header name, nearest fresh buoy within 50 km / 3 h, buoy lines (pure)
│   ├── imosBuoys.ts         # Australian wave buoys (IMOS/AODN WFS): box, request params, parse by field name (`TIME` only, never `time_end`; row cap and `numberMatched` check refuse, no usable height refuses, G4/G8; Bureau rows dropped; period 0 = no period and no direction), nearest buoy within 50 km (newest row per site decides, 6 h limit, stale over 3 h, no older row stands in), part and failure copy (pure)
│   ├── kmz.ts               # Bounded KMZ reader: first .kml entry, stored or Deflate, 1 MiB in / 4 MiB out, 16 entries (pure; unwired)
│   ├── tropicalCyclones.ts  # NHC feed and cone-KML parse, cone URL allowlist, containment across 180°, 1,000 km / 24 h
│   │                        #   qualification, the tropical cyclone line (pure; unwired)
│   ├── droughtMonitor.ts    # US Drought Monitor: Census county-FIPS parse, USDM cumulative-row parse (by field name, non-increasing D0-D4, 16-row cap refuses), 35-day window, worst category from categorical display values (derived from cumulative), 28-day trend, 14-day staleness, the drought line (pure)
│   ├── snowpack.ts          # SNOTEL: superset box, station-list parse by field name (cap; a trimmed list names no site), nearest site within 25 km, 8-day window, WTEQ/SNWD parse by elementCode (latest usable day), season gate, section copy (pure)
│   ├── spaceWeather.ts      # NOAA SWPC: OVATION grid parse (cap refuses, cells validated, 255 = no value), nearest 1° cell across 0/360, Kp rows by field name (now = latest non-predicted block containing now; complete predicted UTC days), scales classified by shape, R and S scales and probabilities (letters-only text, probability ≤ 100), NOAA G words, section copy (pure)
│   ├── swpcAlerts.ts        # NOAA SWPC message log (alerts.json): header lines by name (code, serial, Issue Time via a month table), kind by code prefix, watch day list with year rollover, cap refuses (G8), zero usable refuses (G4); in effect computed per call: warnings by validity window with extension supersession and cancellation, latest watch only, unreadable watch/warning named, ALT/SUM of the last 24 h less any a same-code cancel names by serial (the cancel lists as `Cancelled:`); section copy (pure)
│   ├── effisFireDanger.ts   # Copernicus EFFIS fire danger (Fire Weather Index): domain box (a request filter, never a claim), 2 dp point and WMS GetFeatureInfo params, three local dates through Luxon, single-day HTML parse by row label (one FWI row; exponent accepted; `-9999` masked, empty absent, anything else throws), EFFIS's six classes banded on the displayed number, section copy (pure)
│   ├── pegelGauges.ts       # PEGELONLINE river gauges (German federal waterways): Germany request box (a filter, never a claim), 2 dp point and request params (26 km, no page limit), station parse by field name (non-array, > 500 entries and a non-empty list with no readable station refuse, G4/G8), reading classifier at a handed clock (comment or `commented` state → notice; `out-dated` state, unit, offset stamp, 24 h age, −2 to 40 °C water temperature → else none; over 3 h stale), selection (true-point distance ≤ 25 km, seas dropped, a shown value required before the nearest gauge per waterway, then the nearest N, ties by name), section copy (pure)
│   ├── singaporeReadings.ts # NEA Singapore measured readings (WBGT, rain, air temperature, relative humidity): Singapore request box (a filter, never a claim), WBGT parse (newest `datetime` by stamp, `updatedTimestamp` never read) and station-file parse by field name (exact `readingType` / `readingUnit`, joined by id, plain-decimal numbers only, `"NA"` a station without a value; no usable envelope, > 500 entries and no joined station refuse, G4/G8), D3 value ranges, file age (60 min, 5 min skew) then nearest station with a value within 10 km (ties by name), NEA's own heat word from a closed list, section copy with the licence notice (pure)
│   ├── singaporeAirQuality.ts # NEA Singapore regional air quality (24-hour PSI, one-hour PM2.5): both files parsed by field name from the newest `timestamp` (`updatedTimestamp` and `regionMetadata` never read; no usable envelope, > 500 items, no `readings`, a missing product group and a group with none of the five region keys refuse, G4/G8), plain-decimal values 0 to 1000 checked in the parser so an unusable region is absent (G262), file age (2 h, 5 min skew) at read time then null when no region has a value, NEA's PSI words on the integer shown (PM2.5 has none), all five regions and none chosen for the point, section copy with the licence notice, reusing the readers of singaporeReadings.ts (pure)
│   ├── swobReadings.ts      # ECCC SWOB station readings (Canada): request params (23 `properties`, 26 km box at 2 dp, edges rounded outward, window 100 min), rows parsed by field name (provider `MSC` and hourly only; value usable at flag exactly 100, known unit and range; a station's unreadable newest row drops the station; refuses a non-collection, > 200 rows, a `numberMatched` above the rows, any `next` link and a non-empty list with no readable row, G4/G8/G238), selection (newest row per station id, 90 min and 5 min skew, temperature required, nearest within 25 km of the true point, ties by name then id), section copy with the licence notice (pure)
│   ├── malaysiaForecast.ts  # MET Malaysia district forecast. Area half: Malaysia request box (a filter, never a claim), ring decoder (types only from `data/`; the caller loads the file), district pick (bounding box first, holes honoured, first in file order, else nearest edge within 2 km; a district with no id is none). Forecast half: national list parsed by field name (non-array, empty, 3,000 rows or more checked before any row is read, and no readable row all refuse, G4/G8; real `YYYY-MM-DD` dates only, G162; a temperature is a finite number), day selection per call from today in `Asia/Kuala_Lumpur` through at most 7 dates (a date with two rows or a blank day left out; the parsed list holds no clock, G7), Malay-to-English translation built from parts (the whole value must be used up; unknown wording shown as published through `singleLineText`, cut, backslash and pipe escaped), section copy with the 10-45 °C temperature range (pure)
│   ├── strikeBuffer.ts      # Blitzortung message parser (size, JSON, typed coordinates/time, future skew) and the bounded strike buffer (pure)
│   └── version.ts
├── config/
│   ├── cache.ts             # Cache TTLs + CACHE_*/API_TIMEOUT_MS parsing
│   ├── units.ts             # WEATHER_UNITS and per-unit overrides
│   ├── tools.ts             # ENABLED_TOOLS presets (basic/standard/full), tool names,
│   │                        #   TOOL_METADATA (per-tool display title + MCP annotations, spread into TOOL_DEFINITIONS), and
│   │                        #   TOOLS_LIST_BYTE_BUDGET — the tools/list size ceiling per preset
│   ├── defaultLocation.ts   # WEATHER_DEFAULT_LOCATION
│   ├── http.ts              # WEATHER_HTTP_* / WEATHER_OAUTH_* parsing for the HTTP entry (pure; returns a result, never warns)
│   ├── api.ts               # Optional API keys (NCEI, FIRMS, Google)
│   ├── envFile.ts           # The only .env loader: DOTENV_CONFIG_PATH only, never cwd; first import of both entries; one stderr line if unreadable
│   ├── circuitBreaker.ts    # CIRCUIT_BREAKER: the switch, the failure count and the rest lengths for garnish sources; a constant by decision, no environment variable
│   └── displayThresholds.ts # Display logic constants
├── analytics/               # Opt-in usage analytics client (ANALYTICS_ENABLED=true; off by default, no default endpoint)
│   ├── config.ts            # Env parsing, endpoint validation; salt generated only at the detailed level
│   ├── transport.ts         # One bounded request with an absolute deadline, settle-once
│   └── anonymizer.ts        # Event anonymisation; session hashing at the detailed level
├── sources/                 # Reviewed definitions of weather products, read offline by `npm run sources:validate`, `sources:coverage` and `sources:routes`.
│   │                        #   Nothing else in `src/` imports this directory, and a test holds that, so it changes no answer
│   │                        #   The live check of each product is outside `src/`, in `scripts/sources/probe/` (`npm run sources:check`; needs the network; `npm test` and CI run it only with the network blocked): probes.ts (one entry per probe ID, through the real service and selector), observe.ts (status and `Retry-After` from Node's diagnostics channels), classify.ts and judge.ts (outcome and reason), run.ts (one at a time, 2 s between two asks on a host, no retry), report.ts (a report that can hold no upstream text); and `scripts/sources/history/` (`npm run sources:history`; no network): schema.ts (the history file and strict readers of it and of a check report), policy.ts (failure classes and when an incident opens and ends), advance.ts (one report → the next history and its proposed changes), render.ts (Markdown and JSON views), store.ts (one file, `wx` lock, atomic write, links refused), command.ts (init, record, report, restore); and `scripts/sources/schedule/` (`npm run sources:schedule`; only `base` uses the network): base.ts (which history artifact a run builds on, or why none), due.ts (which products are due, and the windows with no check), command.ts (base, due, missed); and `scripts/sources/scaffold/` (`npm run sources:add`; no network; previews by default, never activates a source): input.ts (reads and checks the candidate JSON, and compares it with the registry), generate.ts (the review files as text, from one read candidate), write.ts (all-or-nothing write, refuses a hand-edited set), command.ts (arguments, exit codes, output); and `scripts/sources/routes.mjs` with `scripts/sources/routes/` (`npm run sources:routes`; no network): report.ts (the 13 fixed points, the decision table and totals as text, with no I/O or clock), scale.ts (a 1,000-product synthetic registry and the selector's cold and warm time); `scripts/sources/scheduled-run.sh` runs one scheduled check from them
│   ├── schema.ts            # SourceProduct and registry types, the closed ID lists, the adapter families (`ADAPTER_FAMILIES`: `garnish-json`, `national-cap`; a label, nothing at runtime reads it), ISO 3166-1 codes, SOURCE_SCHEMA_VERSION (pure)
│   ├── references.ts        # What each ID points to: producers, adapters (service class and method, typed, and the optional family: `garnish-json` for ECCC SWOB and PEGELONLINE, `national-cap` for the national warning feeds, none for the rest), coverage predicates (request filters, never a claim), what each probe asks; REGISTRY_CONTEXT, with hosts from serviceStatusCoverage.ts. Constructs no service
│   ├── products.ts          # The nine product definitions (ECCC SWOB, four NEA, PEGELONLINE, Open-Meteo forecast, the AR and TC warning feeds) and UNMAPPED_SERVICES, every service file they do not fully cover
│   ├── validate.ts          # validateRegistry: every problem in one list, in a fixed order: IDs, references, coverage, bounds, rights, approval, ambiguous contract routes, the unmapped list, an adapter family outside `ADAPTER_FAMILIES` (pure)
│   ├── indexes.ts           # Lookup maps (ID and alias, capability, tool, service file, host) and the coverage report (with approved products by adapter family; a family with no product is left out), approved definitions only, code-unit order (pure)
│   └── routing.ts           # selectRoutes: the approved products of one capability and tool at a point, by ID in code-unit order, each with a decision (`outside-filter`, `global`, `needs-country`, `eligible`, `other-country`); the predicate is a request filter, never a coverage claim, looked up by own key (an unknown one throws); reads a readonly view of the registry; the server does not call it, the parity test and `sources:routes` do (pure)
├── vendor/                  # Third-party code transcribed in, with upstream licence + provenance
│   └── ngeohash.ts          # Geohash encode/decode/neighbor (ngeohash 0.6.4, MIT); proven by a differential test
└── errors/
    └── ApiError.ts          # Custom error hierarchy; ApiServiceName is a closed union
```
