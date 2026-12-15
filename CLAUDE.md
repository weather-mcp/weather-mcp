# CLAUDE.md - AI Assistant Guide for Weather MCP Server

This document provides context and guidelines for AI assistants (Claude, etc.) working with this codebase.

## Project Overview

**Weather MCP Server** is a Model Context Protocol (MCP) server providing weather data from NOAA, Open-Meteo, and a set of other keyless public APIs. It enables AI assistants to fetch real-time weather forecasts, current conditions, historical data, air quality, marine conditions, severe weather alerts, river levels, wildfire activity, lightning, radar imagery, and aviation weather (TAF, METAR, SIGMETs, G-AIRMETs, pilot reports) — worldwide, with the best available authority per country.

- **Language:** TypeScript (Node.js)
- **Version:** 1.82.8 (Production Ready)
- **License:** MIT
- **MCP SDK:** `@modelcontextprotocol/sdk` (see `package.json` for the pinned range)
- **Data model:** zero-cost, zero-key by default — every tool works without any API key; a few optional keys extend coverage (see [Configuration](#configuration))
- **Entries:** `weather-mcp` (stdio, `src/index.ts`) and `weather-mcp-http` (Streamable HTTP behind OAuth, `src/http.ts`, for self-hosters; `docs/REMOTE_HOSTING.md`). The HTTP entry adds no tool and changes no weather output; it is a second way to reach the same factory. Its callers are remote, so error text and saved-location output carry no host path and no runtime error text (`src/utils/callerAudience.ts`)

## Architecture

### Core Components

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
│   ├── airQualityHandler.ts         # get_air_quality (+ CAMS pollen, Google pollen fallback, ECCC AQHI section; primary scale by country in the US–Canada overlap, box elsewhere)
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
│   ├── ecccSwob.ts          # ECCC real-time surface observations (SWOB, GeoMet OGC API `swob-realtime`) — the hourly `MSC` station rows in a box around one 2 dp point, one request (request shape and parse in utils/swobReadings.ts), read through utils/garnishJsonReader.ts; garnish: no retry, fixed messages, logs { service, operation, status, code }; parsed rows cached per 2 dp point on `ttl.swobReadings`, `[]` included, no clock stored, age and selection at read time, parse before the cache write, failures never; 5 s cap; keyless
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
│   ├── neaSingapore.ts      # NEA Singapore real-time readings on data.gov.sg (WBGT, rainfall, air temperature, relative humidity) — four national JSON files, one request each, no coordinate or date sent; garnish: no retry (a 429 included), fixed messages, logs { service, product, status, code }; each parsed file cached under its own key on `ttl.singaporeReadings`, age and selection at read time, parse before the cache write, failures never; keyless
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
│   ├── garnishJsonReader.ts # The shared reader for keyless JSON garnish sources: one bounded client (maxRedirects 0, the service's byte limit, the deadline adapter), read = GET + parse outside the request's try (unusable → fixed text, `UNUSABLE_BODY` a log field only), pull = guarded cache read → sharedPull whose start writes the parsed value (G195); one warn of { service, operation, status, code } and markLogged on every failure; the service owns the cache, key, TTL and parser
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
│   ├── loggedFailure.ts     # markLogged / wasLogged: a WeakSet mark a service sets on an error it already logged, read only by the degrading handlers (banner, SPC line, discussion, forecast thermal-stress lines, storm-report section, observed station-days section, drought line, snowpack section, space weather sections, the modelled marine section, the AQHI section, the EFFIS fire danger section, the German gauge section, the agricultural season total, the Australian wave buoy part, the Singapore readings section, the Canadian station section, the Malaysian district forecast section) to skip their own warn (pure)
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

### Design Patterns

1. **Handler Pattern:** Each MCP tool has a dedicated handler function in `src/handlers/`
2. **Service Layer:** API clients are abstracted into service classes with retry logic
3. **Validation First:** All user inputs validated before processing (see `src/utils/validation.ts`)
4. **Caching Strategy:** LRU cache with TTL based on data volatility (see `src/config/cache.ts`)
5. **Error Hierarchy:** Custom error classes for different failure scenarios
6. **Three-layer split for computed features:** service fetches → pure zero-I/O util computes → handler renders. The pure module owns constants; the service imports them from the util, never the reverse (e.g. `COMPARISON_MODELS`, `ENSEMBLE_MODEL`)
7. **Route by country, not by bounding box, for jurisdictional data** (alerts, wildfire): `NominatimService.reverseCountry` resolves the country once; saved/geocoded locations carry `country_code` through `ResolvedLocation` and skip the lookup (alerts also route to the national CAP feeds ahead of Google). US station sources (normals, the records station, observed days) read the resolved country too; raw coordinates pass on the box alone
8. **A rendered coverage claim needs both signals — country *and* geography.** OSM resolves every US territory to `us` at country zoom, so a country set alone cannot tell Puerto Rico (gauged) from Guam (not), and `isInUS` alone cannot tell the US from Toronto. `get_river_conditions` requires both. Promoting a routing heuristic to a claim the user reads also inherits every edge it was previously allowed to get wrong, so widen the boxes to the jurisdiction's real extent when you do it (`src/utils/geography.ts`, GOTCHAS G53). A failed country lookup supplies no country, so a box alone backs no coverage claim: the US authority still answers, and its empty answer is disclosed as unconfirmed (`get_wildfire_info` NIFC, `get_river_conditions` NWPS)
9. **The HTTP entry's stage stack is ordered, and the order is the security model.** `src/server/httpApp.ts` builds, in this order: `GET /healthz` (constant body, ahead of host validation so a proxy probe answers) → the SDK's host-header validation → `mcpAuthMetadataRouter` (RFC 9728, unauthenticated) → on the MCP route, every method: access log → missing-token classifier → `requireBearerAuth` → `POST` only: `express.json` with a 256 KB limit → a fresh `Server` and stateless transport per request → any other method 405 → a final error handler, so express never reaches its default handler (which prints `err.stack`). A new middleware goes into that order, or its plan says why
10. **Prompts are pure text templates.** `src/server/prompts.ts` builds the three MCP prompts and the `instructions` string with no I/O; the factory lists a prompt only when every tool it directs is enabled. A prompt never calls a tool or an upstream, so it runs outside the tool budget, and its wording never says a tool checks, monitors or guarantees alerts (a test locks that)

## Key Features (21 MCP Tools)

All location-based tools accept coordinates, a saved `location_name`, or a
free-text `city_name` (geocoded on demand) — see [Currently Supported Tools](#currently-supported-tools).
Every tool is reachable through both entries, stdio and `weather-mcp-http`, with the same
`ENABLED_TOOLS` set and the same weather output; a remote caller's error text and saved-location output carry no host path.
Full per-tool parameter reference: `docs/TOOLS.md`.

1. **get_forecast** - 7-day forecasts (NOAA/Open-Meteo, auto-select by location); surfaces a life-threatening NWS alert banner above the response for NWS-served points (the US and its territories) (positive-assertion-only — absence is never an all-clear); `detail` output control; `include_normals` (global; a US point takes NCEI with a token, else the nearest RCC ACIS station within 25 km, else Open-Meteo computed normals) and `include_astronomy`; `compare_models: true` returns a five-model agreement view and `ensemble_spread: true` returns ECMWF ENS member spread instead of a single forecast — the two flags are mutually exclusive and daily-only; `granularity: "minutely"` gives 2 h of 15-minute precipitation bands from HRRR / ICON-D2 by name, with coverage decided by the response (a not-covered disclosure elsewhere, no met.no fallback); `include_discussion` appends the local NWS office's latest Area Forecast Discussion and Hazardous Weather Outlook verbatim on every forecast path but seasonal (US NWS offices; each absence or failure is one stated line); an SPC convective outlook line appears automatically for each day in the requested range when the point is inside a Marginal-or-higher area (contiguous US; positive-assertion-only — absence is never an all-clear; not in `get_weather_summary`); a NOAA CPC 6-10 and 8-14 day outlook section appears automatically on daily and hourly forecasts with `days` ≥ 6 (the default 7 included) for points in the contiguous US, Alaska and Hawaii (four 2 dp point queries, 5 s cap each; a known non-US country or a point outside the boxes makes no request; "equal chances" only when the country is known to be `us`; a failed, stale or older-issue variable reads "not available"; garnish, silent omit when all four fail; not minutely, seasonal, compare_models, ensemble_spread or the summary); in Malaysia, on daily forecasts (Open-Meteo and MET Norway paths; not `source: "noaa"`), an automatic `## MET Malaysia district forecast` section: the official forecast for the named district (committed simplified DOSM boundaries, else the nearest district within 2 km), morning / afternoon / night in English with low and high, today through at most 7 days (one national data.gov.my file, no coordinate sent, 6 s cap, no retry, a failure never cached; country `my` by positive test, looked up only after days exist; districts MET forecasts separately are named in one line; no issue time, not a warning service; garnish, silent omit, 7 s section wait, absence asserts nothing; not hourly, minutely, seasonal, compare_models, ensemble_spread or the summary); per-day heat-stress and frostbite lines appear automatically on both forecast paths when a day's high or low passes a gate (Open-Meteo: one garnish hourly request; NOAA: the gridpoint the forecast already reads, published wind chill where present, NWS's published WBGT where usable (°C, peak interval ≤ 24 h), else the estimate; not the summary); on the NOAA path a per-day NWS HeatRisk line (levels 1–4 at local noon, NWS's words, contiguous US, ungated by temperature; positive-assertion-only — absence is never an all-clear); an automatic per-day precipitation-type line (snow, rain, freezing rain) on the Open-Meteo forecast path; per-period liquid precipitation amounts on the NOAA daily path (NWS gridpoint QPF, allocated by interval overlap; shown when the display value is non-zero; not hourly, not the summary); `include_solar` adds a `## Solar` section with daily solar radiation (kWh/m², peak sun hours) and sunshine hours on both forecast paths (one Open-Meteo garnish request; a failure is one stated line; validation error with minutely, seasonal, compare_models, ensemble_spread); `granularity="seasonal"` gives monthly temperature and precipitation anomalies for the next several months (ECMWF SEAS5 via Open-Meteo, against the model's own climatology; global, US included, no NOAA or met.no; contract) with the current ENSO status (NOAA CPC; garnish, silent omit); `source: "noaa"` and every other forecast option set away from its default are validation errors; banner kept, no SPC line; not in the summary
2. **get_current_conditions** - Current weather (NOAA stations in the US, Open-Meteo model data elsewhere, or worldwide METAR airport observations via `source="metar"`); `include_normals` as on `get_forecast`, on all three paths; surfaces the same life-threatening alert banner for NWS-served points (the US and its territories), gated on *location* not source (so a US `source="metar"` request gets it); `include_fire_weather` gives NOAA's published indices in the US and a server-computed Fosberg index on the Open-Meteo and METAR paths, plus, on every path, one US Drought Monitor line for a point in a US county (Census.gov county lookup at 4 dp, USDM by county code only; county-level shares of the weekly map, worst category ≥ 1% or the D1–D4 total when spread thin, four-week change; garnish, silent omit; not in the summary); on every path, an automatic `## Mountain Snowpack (SNOTEL)` section from the nearest active USDA NRCS SNOTEL site within 25 km (western US and Alaska box; site list fetched whole, data by station triplet only): latest SWE with percent of median, snow depth, median peak, labelled as the site's measurement, shown only when there is snow or a median of snow (garnish, silent omit; not in the summary); in Singapore, on the Open-Meteo and METAR paths, an automatic `## Measured in Singapore (NEA)` section, last in the answer: WBGT with NEA's own level word (no server band), 5-minute rain, air temperature and humidity, each from the nearest station with a value within 10 km and at most 60 min old (four national data.gov.sg files, no coordinate sent, 5 s cap each, no retry; a known non-`sg` country makes no request; country `sg` by positive test, looked up only after a reading exists; a failed file drops its one line; garnish, silent omit, 6 s section wait, absence asserts nothing; the estimated heat line above is unchanged; not in the summary); in Canada, on the Open-Meteo and METAR paths, an automatic `## Measured nearby (Environment Canada)` section, last in the answer: temperature, humidity, 10-minute wind and gust, and last-hour precipitation from one ECCC station, the nearest within 25 km whose newest hourly report has a usable temperature and is at most 90 min old, with its distance, elevation and age (one SWOB request for a box around the 2 dp point, 5 s cap, no retry; only ECCC's own `MSC` stations, some of them at airports; a value needs quality flag 100; a known non-`ca` country makes no request; country `ca` by positive test, looked up only after a reading exists; garnish, silent omit, 6 s section wait, absence asserts nothing; not in the summary); automatically adds a frostbite-risk or heat-stress (WBGT) line in extreme conditions — no parameter, gated so moderate output is unchanged
3. **get_alerts** - Weather alerts/warnings routed by country: NOAA (US; an NWS out-of-bounds refusal after a failed country lookup asks the keyed Google fallback, otherwise it is a not-covered answer), MSC GeoMet/ECCC (Canada), EUMETNET MeteoAlarm (38 European countries; entries the publisher marks green or all-clear are not listed or counted, one line states how many), and the national CAP feeds of India (NDMA SACHET), the Philippines (PAGASA), Indonesia (BMKG), Mexico (SMN-CONAGUA), Brazil (INMET), Argentina (SMN), Thailand (TMD), Colombia (IDEAM), Saudi Arabia (NCM), New Zealand (MetService), the Solomon Islands (Solomon Islands Meteorological Service) and the Turks and Caicos Islands (TCI Emergency Alerts) — matched by alert polygon where the feed publishes geometry inline (ID/MX/BR/AR/TH/CO/SA/NZ; Mexican text is Spanish, verbatim; Brazilian text is Portuguese, verbatim; Argentine text is Spanish, verbatim; Thai alerts are TMD's English feed; Colombia, Saudi Arabia and New Zealand render the English or first info variant), country-level with an explicit note otherwise (IN, whose geometry endpoint is not server-reachable; PH, SB and TC always, because their drawn areas leave out places that their warnings name, so no polygon is read and a ✅ means no warning in force in the whole country; the TC render omits the `**Sender:**` line) — and JMA (Japan), matched to the point by class10 warning area from a committed geometry artifact, with the Japanese name verbatim and an English gloss where known; for a point in Great Britain, below the MeteoAlarm answer, the Environment Agency's flood warnings and alerts in force for flood areas within 1 km (England only, as matched by EA, times as published; a failed fetch is one not-an-all-clear line, not an error result; a MeteoAlarm failure still fails the call); elsewhere the optional keyed Google Weather fallback (`GOOGLE_WEATHER_API_KEY`; a point whose country is not known gets no ✅ from Google and is told the national services were not checked) or a clean not-covered message; `detail` output control
4. **get_historical_weather** - Historical data 1940-present (Open-Meteo archive, global; NOAA for recent US dates); for US points and ranges up to 7 report days from 2011-10-01, an automatic section of nearby NOAA SPC preliminary storm reports (25 mi, per-day failure and not-published lines, never an implied all-clear); an automatic heating / cooling degree-day totals line on the Open-Meteo archive output (base 65°F / 18°C, (high + low) / 2, rounded once, N-of-M usable days); for US points (states and Puerto Rico) an automatic official daily station record from RCC ACIS (nearest station within 25 km covering 80 % of the days, temperature stations first, else a precipitation-only one; rows up to 31 days, totals always; `missing` and `trace` as words; garnish, silent omit) after the storm reports, on both paths
5. **get_weather_summary** - One-call overview: current + forecast + alerts (+ optional air quality, lightning); renders the life-threatening alert banner **once**, above its own header, never once per section
6. **check_service_status** - Reachability check for NOAA and Open-Meteo — each probe reads its own HTTP status, so a rate limit, an error answer, an empty answer and no answer render apart, and a no-answer on both points at the local network first; names the upstreams it does not probe; cache performance metrics
7. **search_location** - Location search/geocoding (Nominatim/OSM)
8. **get_air_quality** - AQI + pollutants (Open-Meteo, global); pollen keyless in Europe (CAMS grains/m³), worldwide as a Universal Pollen Index with the optional `GOOGLE_POLLEN_API_KEY`; near a Canadian AQHI community (nearest within 25 km, country `ca`), an automatic `## Air Quality Health Index (Canada)` section between the primary index and UV: ECCC's observed AQHI and its public period forecast (Québec and parts of the North publish no observation and say so; an observation over 3 h or a forecast over 24 h old is stated as such; garnish, silent omit, 6 s section wait; not in the summary)
9. **get_marine_conditions** - Wave height, swell, currents (Open-Meteo, global); near US coasts and the Great Lakes an automatic observed section — CO-OPS tide predictions, water level and observed water temperature (25 km; the nearest station with an active sensor), the nearest NDBC buoy (50 km), each part stating its own failure; for a point in the IMOS request box (8–48°S, 108–160°E) an automatic `### Wave buoy (Australia)` part, last in the observed section: the nearest IMOS/AODN wave buoy within 50 km whose newest reading has a height and is at most 6 h old (stale over 3 h), with operator and age (one national request, no coordinate sent, 30 s cap, no retry; Bureau of Meteorology buoys dropped; a failure is one stated line, no buoy in range is silent, and it has no say in the NOAA coverage line); worldwide, an automatic modelled section below it — sea surface temperature and the next 48 hours of high and low tide as hour windows (Open-Meteo Marine, against global mean sea level, not for navigation; tide list omitted where the CO-OPS list renders; garnish, silent omit)
10. **get_weather_imagery** - Radar/precipitation imagery (RainViewer, global) and GOES and Himawari-9 satellite imagery (NASA GIBS); `composite: true` returns a finished radar map over a NASA GIBS base map, or the latest GOES GeoColor scan (Americas, eastern Pacific) or Himawari-9 clean infrared scan (East Asia, Australia, western Pacific) (a no-coverage note elsewhere), as an MCP image block
11. **get_lightning_activity** - Real-time lightning detection (Blitzortung.org, global)
12. **get_river_conditions** - NOAA NWPS gauges in the US, Environment Agency observed levels in Great Britain, ECCC hydrometric station readings in Canada (level and discharge, unbanded: ECCC publishes no flood thresholds), Open-Meteo Flood/GloFAS modeled discharge elsewhere; `source` override, no cross-fallback; in Germany on `auto`, below the complete model answer, an automatic `## Measured River Gauges (Germany)` section (WSV PEGELONLINE, federal waterways only): the nearest gauge with a current reading on each of the nearest 3 waterways (6 at `full`) within a fixed 25 km, with level, discharge and water temperature, each with its own age (stale over 3 h, not shown over 24 h), an operator-noticed reading withheld with the notice verbatim; no flood level, unbanded; one request at 2 dp, country `de` by positive test; garnish, silent omit, 6 s section wait, absence asserts nothing; not on a forced source
13. **get_wildfire_info** - NIFC named incidents in the US, NASA FIRMS satellite heat detections elsewhere; `source` override, no cross-fallback; below a successful FIRMS answer, for a point in the EFFIS box (25–72°N, 25°W–50°E), an automatic `## Fire Danger Forecast (EFFIS)` section: Fire Weather Index and EFFIS's own class for today and the next two local days (ECMWF forecast, one request per day at 2 dp, 5 s cap each); a masked cell is stated as no value with no cause given; garnish, silent omit, absence is never an all-clear; not under a failed FIRMS answer, not in the summary
14. **save_location** / 15. **list_saved_locations** / 16. **get_saved_location** / 17. **remove_saved_location** - Saved-location management
18. **get_aviation_weather** - Aviation weather for an ICAO `station` or a location (never both): SIGMETs and G-AIRMETs whose area contains the point, the TAF (own or nearest, raw + decoded by field name), the TAF airport's raw METAR, PIREPs within 100 nm / 3 h; aviation units and Zulu times whatever the unit settings; hazards are contract (a failed, empty, oversize, cycle-changing or untestable feed is never "none"), METAR and PIREPs garnish; G-AIRMETs contiguous US only; `full`/`all` presets; not reached by `get_weather_summary`
19. **get_space_weather** - NOAA SWPC space weather at a location: planetary Kp for the current 3-hour period (observed or estimated; an ended or missing period is stated, never quiet) with NOAA's published G, R (radio blackout) and S (solar radiation storm) scales, the SWPC watches and warnings in effect (computed per call from the message log; an unreadable watch or warning is named, never "none in effect"; alerts and summaries of the last 24 h), a max-Kp outlook per complete predicted UTC day with NOAA's forecast G scale and its R1-R2 / R3+ / S1+ probabilities, and the OVATION probability of aurora overhead at the nearest 1° cell with a local darkness line (Sun below −12°); four global files, no coordinate sent, never retried; four independent sections, each failure a "not an all-clear" line, `isError` only when all four files fail; no visibility verdict, cloud cover excluded; UTC times; `full`/`all` presets (aliases `space_weather`, `aurora`, `kp`); not reached by `get_weather_summary`
20. **get_agricultural_weather** - Agricultural weather for the next 7 days at a point (DWD ICON via Open-Meteo, modelled for the grid cell, contract: a failed or unreadable forecast is an error result): daily GDD, ET0 and precipitation, daily mean soil temperature at four depths and soil moisture in five layers (a mean needs 24 distinct hours, none repeated, for the local date); `crop` (corn/soybean base 10 °C capped 30 °C, modified method; wheat 0 °C; cotton 15.6 °C; none → 10 °C; disclosed as project heuristics) or `base_temperature` (replaces the crop, no cap, −20…40 °C); `start_date` (UTC today − 366 … + 1, checked before any request) adds a season-to-date GDD total from the Open-Meteo archive through the day before the forecast's first date, or the forecast days only when it is not before that date; a failed season part is one fixed line, never `isError`; a grid cell whose soil moisture is all 0 in every layer gets one water-or-ice line instead of the soil tables; `full`/`all` presets (aliases `agriculture`, `agricultural_weather`, `farm`, `soil`, `gdd`); not reached by `get_weather_summary`
21. **get_climate_trend** - Observed trend per decade in annual mean temperature and annual total precipitation at a point (ERA5 reanalysis via the Open-Meteo archive, one grid cell; contract: any failure is an error result): `start_year` 1950 … last complete year − 29 (the previous UTC year; checked before any request), OLS over complete years only with a lag-1-adjusted 90 % range (Student t, real df), the range withheld below 10 effective years, fewer than 30 counted years → a not-enough line for that variable (not an error); verdict from the displayed bounds; four fixed disclosures (ERA5 not a station, before 1979, reanalysis precipitation, not a projection); one archive request of about 397 of Open-Meteo's 600 per minute (one attempt, never retried; its own rate-limit text); annual table cached per 2 dp cell and last year, sliced by `start_year` at read time, and kept on disk (`ArchiveTableStore`) once every year is complete and the last year is closed; `full`/`all` presets (aliases `climate_trend`, `climate`); not reached by `get_weather_summary`

## Development Guidelines

### Code Style

- **TypeScript Strict Mode:** All strict flags enabled (see `tsconfig.json`)
- **No `any` types:** Use proper typing or `unknown` with validation
- **Explicit returns:** All functions must return on all code paths
- **No unused variables:** Compiler enforces `noUnusedLocals` and `noUnusedParameters`

### Adding New Features

1. **Types First:** Define TypeScript interfaces in `src/types/` — every field of a third-party response optional
2. **Validation:** Add validators to `src/utils/validation.ts`
3. **Handler:** Create or extend a handler in `src/handlers/` following existing patterns
4. **Service (if needed):** Add API methods to an existing service or create a new one in `src/services/`
5. **Tool Registration:** Register in `src/server/weatherServer.ts` (`TOOL_DEFINITIONS` and the `CallToolRequestSchema` dispatch)
6. **Tests:** Write comprehensive tests (see Testing section below)
7. **Documentation:** `CHANGELOG.md` `[Unreleased]`, `docs/TOOLS.md`, `README.md` feature list, `.devdocs/ROADMAP.md` status row; this file only if architecture or a convention changed

### Error Handling

Always use custom error classes from `src/errors/ApiError.ts`:

```typescript
import { InvalidLocationError, RateLimitError, ServiceUnavailableError } from '../errors/ApiError.js';

// Bad
throw new Error('Invalid coordinates');

// Good
throw new InvalidLocationError('NOAA', 'Coordinates outside US coverage');
```

**Security:** All errors are sanitized via `formatErrorForUser()` before returning to users. **Any other site that puts a caught error's text into a tool result reads it through `errorTextForCaller(error)`, never `error.message`**: a remote caller (the HTTP entry) then gets a path-free `remoteMessage` where the error carries one, and one fixed sentence in place of a runtime or library error's text (`TypeError` and its siblings, or anything with a string `code` or `syscall`). A local caller gets the message unchanged. An error whose message names a host path gives it a `remoteMessage`, as the saved-location store's errors do. The `get_weather_summary` section line reads an `ApiError`'s `userMessage` (pre-written, no host detail) and passes every other error through `errorTextForCaller`.

A refusal that quotes a value the caller sent on this call throws `CallerInputError` (`src/errors/ApiError.ts`) with the value through `quoteCallerValue` (`src/utils/validation.ts`), and `formatErrorForUser` does not apply its network-code replacements to it.

`ApiServiceName` is a **closed union**. Newer, peripheral services (FIRMS, Google Pollen, Google Weather, ACIS, NIFC, GeoMet, MeteoAlarm, JMA) deliberately stay outside it and throw plain `Error`s with fixed, pre-written messages — see the conventions below for when that is right.

### Logging

Use structured logging from `src/utils/logger.ts`:

```typescript
import { logger } from '../utils/logger.js';

// Security events
logger.warn('Rate limit exceeded', {
  service: 'NOAA',
  securityEvent: true
});

// General logging
logger.info('Cache hit', { key: cacheKey });
logger.error('API request failed', { error: err.message });
```

**Important:** All logs go to `stderr` (MCP protocol requirement). Never log to `stdout`.

**Default logs carry no identifying location text and no coordinate finer than 2 dp, at any
`LOG_LEVEL`.** Identifying text is anything the user typed or the geocoder returned about a place:
a query, a saved name, an alias, notes, alternate names, a description. Coordinates go through
`redactCoordinatesForLogging`; identifying text is logged only behind `isPiiLoggingEnabled()`; an
error caught on a user-driven path is logged through `describeErrorForLogging` (class and code;
message and stack only under `LOG_PII`), never by passing the `Error` to `logger.error`, because its
message is the user-facing text and embeds what they typed. The dispatch catch in
`src/server/weatherServer.ts` logs `argKeys`, never `args`. The saved `name` is the geocoder's full
address and is not logged even under `LOG_PII`. `tests/unit/log-privacy.test.ts` holds the sentinel
contract. The `Error` argument of `logger.error` is an allowlisted channel, locked by
`tests/unit/logger-error-channel.test.ts`: a new `logger.error(…, error)` site needs an allowlist entry
with its reason there, and an entry that matches no call fails the test. `Failed to parse saved
locations` logs the error class and path only, even under `LOG_PII`, because a `JSON.parse` message
quotes the file.

## Project Conventions (hard-won rules)

These are the cross-cutting rules that recur across releases. Each was learned the hard way; the per-feature reasoning lives in `.devdocs/archive/completed/<feature>-plan.md` (D-numbered decisions) and `CHANGELOG.md`.

### Scope and output stability

- **Automatic enhancement over parameter proliferation.** If a new piece of context needs no new upstream input, gate it on conditions rather than adding a parameter (thermal stress, stale-observation notes).
- **Existing output must stay byte-identical when a new flag/key is absent.** Add new service parameters **optional and trailing**, so `undefined` ⇒ the old path *by construction*. New request variables get a new cache key; no-flag request URLs must not change.
- **Verify byte-identity by diffing built-dist output against the branch base** (md5 of the rendered text for a US point, a non-US point, imperial and metric), and treat the existing fixture tests for that path as the lock — they should pass **unedited**. Live feeds drift, so run keyed/keyless or before/after spawns back-to-back.
- **One render path per release.** A new computed feature ships on one path (NOAA or Open-Meteo or METAR) and the others get an honest "not available on this source" note; don't spread a half-verified computation across paths.
- **Nothing the caller can't use the regression of:** the `source` parameter (`auto`/`noaa`/`openmeteo`/`metar`/`nifc`/`firms`) never cross-falls-back between authorities that answer *different questions* (gauge vs model, station vs model, incident vs hotspot). An out-of-coverage forced source gets a coverage disclosure, not a fabricated all-clear.

### Garnish vs contract

- **Garnish** (records, normals, composited images, pollen, fire-weather dryness lines): wrapped in one try/catch, degrades silently to "no section" or a one-line note; **no retries** (must not add latency on failure); plain `Error`s. The only garnish failure that *must* surface is a **rejected API key** — silence would hide a misconfiguration from someone who deliberately configured one. All four keys do: Google Pollen and FIRMS by their own classes, Google Weather, and `NCEI_API_TOKEN` (`NceiTokenRejectedError`, a note under the normals; CDO answers a refused token with HTTP **400**, not 401/403).
- **Contract** (alerts, model comparison, ensemble spread, river/wildfire routing): failures **propagate** with the service's fixed sanitized message. A fabricated "✅ no alerts" from a failed fetch is a dangerous lie on safety data. Incompatible flag combinations are **validation errors thrown before any request**, never a silent downgrade to a different answer.
- **A positive-assertion-only element may fail silently; nothing that claims coverage may.** The critical-alert banner (`src/utils/criticalAlert.ts` for the gate and copy, `src/handlers/criticalAlertBanner.ts` for the one fetch) omits itself on any failure with a single `securityEvent` warn (or the service's own warn, when the service already logged that failure — `src/utils/loggedFailure.ts`) and no retry — safe *only* because its absence asserts nothing. The moment a description, schema or doc says these tools "check for alerts", absence becomes an implied all-clear and the posture is no longer defensible. Keep the failure posture in one module rather than at each render site.
- **A render that replaces the whole answer with an error block is an error result and carries `isError: true`; a note, caveat or disclosure on an answer is not.** The render returns whether its catch fired, and the handler sets the flag from that (`get_wildfire_info`, `get_river_conditions` NWPS). The flag is absent, not `false`, on success. Never infer it at the dispatch by matching text (G45).
- **Distinguish "empty" from "not covered."** HTTP 200 with all-null arrays, HTTP 404 for an uncovered region, and a real empty result mean different things; render them differently (honest-empty with a coverage caveat vs "no coverage here — not an all-clear") and cache the not-covered answer (typed null sentinel) so it isn't re-probed.
- **A runtime dependency may legitimately be absent, and the server must still boot.** A dependency reached by a single tool is declared `optionalDependencies` and loaded through a **memoised, single-flight dynamic `import()` at its one call site** — never statically, because `src/server/weatherServer.ts` imports every service unconditionally above the tool gate, and the entry imports it, so a static import turns a missing package into a server that cannot start rather than one unavailable tool. Its absence is a **contract** failure: a distinct error naming the package and the remedy, never an empty result. Only the "module not found" code counts as absent — any other import failure is a real fault, propagates unchanged, and is **not** memoised, so it is retried rather than cached as an absence. The resolution must happen before any connection state is touched: an `await` between a synchronously-set in-flight guard and the check that reads it silently lets every concurrent caller past (`mqtt`, v1.25.0).

### Upstream data hygiene

- **Never trust the HTTP 200 alone.** Open-Meteo and others return 200 with all-null series for uncovered points (pollen outside Europe, flood at sea, ensemble probability). Guard with `!= null`, not `!== undefined` — JSON `null` survives `!== undefined` and then coerces to 0 in arithmetic/conversion (the v1.20.0 F1 and normals-averaging bugs). The Open-Meteo series types declare this honestly (`field?: (number | null)[]`), and so do the `current.*` and geocoding scalars (`field?: number | null`), so the compiler now enumerates the guard sites rather than certifying their absence; `finiteSampleAt` (`src/utils/finiteSample.ts`) is the shared accessor for reading one sample. `finiteOrNull`, beside it, is the result-side twin: a derived value that reaches a render goes through it, and a `null` takes the module's own "no value" path rather than a new message.
- **An NWS gridpoint marine series of all zeros is a fill value for "not forecast", not a calm sea.** An office with no wave forecast for a cell fills the series with `0` rather than leaving it empty. A `0` inside a varying series is a reading; a wave period that displays as 0.0 s is absent, because zero is physically impossible for a period. `extractNOAAMarineConditions` checks `isAllZero` (`src/utils/gridpointSeries.ts`) before the unit guard, and returns `null` with no height, so the handler answers from Open-Meteo.
- **A dead feed and a quiet region both answer with zero rows; only the clock tells them apart.** FIRMS products are freshness-checked on every call, by clock (the flat file's `Last-Modified`, `data_availability`'s `max_date`), and a stale product is named and excluded, never merged; a missing signal fails open (`src/utils/firmsProducts.ts`).
- **A product fact lives in the module that uses it, and `src/sources/` references it.** A definition imports the radius, age limit, timeout, size limit or feed entry from its service or util. It does not repeat the number. A host or a credit that no module exports is written out, and `tests/unit/source-registry.test.ts` compares it with the code. Approval is a review decision. It says nothing about whether the upstream works today. The server does not import the registry.
- **Parse CSV/JSON by field name, never by position.** Two live shapes of the same feed have differed in column order and count.
- **A pushed feed is validated before it is buffered.** The Blitzortung strike buffer holds only strikes with finite, in-range coordinates and a time no later than ingest plus 5 minutes; `parseStrike` (`src/utils/strikeBuffer.ts`) is the only way in, and latitude or longitude 0 is valid. Rejects are counted per reason and warned at most once a minute, with no topic or payload text, because a per-message warn hands the broker the stderr write rate and copies its bytes into the log.
- **Verify documented shapes live before building on them.** Documented field names, enum casing, duration formats, and error codes have all been wrong upstream (Google Weather: six divergences; FIRMS Area API counts calendar UTC days while flat files are rolling 24 h). Record the verified shape in the plan doc.
- **Bands and categories are computed from the rounded display value** — via `displayValue` (`src/utils/displayBanding.ts`), which mirrors the render site's `toFixed` rather than `Math.round`, because the two disagree on negative halves — so the displayed number and its category can never disagree.
- **When a station publishes a value, band off the published value** (NOAA `windChill`) so the risk line never contradicts the "Feels Like" line above it; when computing, say what basis was used.
- **Heuristic bands are disclosed as project heuristics** (Fosberg categories, model-agreement bands, frostbite times, WBGT) — never presented as official ratings; mandatory inline caveats where the model's assumptions bite (WBGT full-sun).

### Keys, secrets, attribution

- **Key-in-URL services** (FIRMS, Google Pollen, Google Weather): never log or throw URLs or raw axios errors; every thrown error is a fixed pre-written string; logs carry only `{ status, code }`; unit tests assert the key appears in no thrown message and no logger argument.
- **The MQTT broker URL** (`BLITZORTUNG_MQTT_URL`) is in the same class: it can carry credentials in userinfo or the query, and `mqtt` forwards both. Never log it raw; `redactUrlForLogging` (`src/utils/logger.ts`) is the accessor, and it has no `LOG_PII` opt-in.
- **Default logs never identify a place.** No query, alias, saved name, notes or error message from a user-driven path, and no coordinate finer than 2 dp, at any level. `LOG_LEVEL` is verbosity; `LOG_PII` is identifiability; neither lifts the broker-URL redaction. See *Logging*.
- **Env vars are permanent and per-feature** — a new Google-backed feature gets its own var (key restrictions make a shared var break silently).
- **A general-purpose boolean env var reads through `parseEnvBoolean`** (`src/utils/envBoolean.ts`): `true`/`false`/`1`/`0`, trimmed, any case. The caller owns its warning channel and its default, so an unrecognized value warns and never silently means "on". Fail-closed privacy flags (`LOG_PII`, `ANALYTICS_ENABLED`) compare `=== 'true'` on purpose and do not move onto it without a separate decision.
- **Standing key policy:** no tool ever *requires* a key; a keyed feature needs a usable free tier; say plainly when a "free tier" still needs a billing account.
- **Attribution strings that a licence mandates are exact** (`Source: Includes weather data from Google`, `Source: Includes pollen data from Google`) — do not reword. Licensed alert text renders verbatim with issue times as published. Upstream raw text rendered in a code block (TAF, METAR, SIGMET, PIREP) goes through the one fence rule, `fenceRawText` (`src/utils/upstreamText.ts`): a fence of `max(3, longest backtick run + 1)` backticks, nothing escaped or trimmed inside (G116). **Upstream text never renders as Markdown block structure:** prose goes in `fenceRawText`, and a single-line field goes through `singleLineText` (same module).
- Persist nothing from Google APIs beyond the in-memory cache (ToS).
- **Vendored third-party code lives in `src/vendor/`**, carries its upstream licence and provenance (package, version, upstream commit) in the file header, and is proven equivalent by a differential test against the upstream package, which stays a devDependency for that test alone (`ngeohash` → `tests/unit/vendor-ngeohash.test.ts`). The small zero-dependency leaf packages (`tz-lookup`, `astronomy-engine`) are pinned **exactly** in `package.json`: the lockfile does not ship, so a range is what a consumer resolves.

### Caching and concurrency

- TTLs live in `CacheConfig.ttl.*` (`src/config/cache.ts`); reuse an existing entry when the data's volatility matches rather than adding one (Google alerts reuse `alerts`), and add a named entry when you'd otherwise hardcode `Infinity`. `tests/unit/cache-ttl-wiring.test.ts` fails on a numeric, literal-only or `Infinity` TTL at a `cache.set` call in `src/` (its allowlist is empty), and pins each rewired write to its own entry; it does not see a literal passed through a `pull(cacheKey, ttlMs, …)` wrapper.
- Cache the *table*, not the per-date slice, for anything derived from a bulk pull (normals).
- Dedupe concurrent same-key pulls with a `Map<string, Promise<T>>` joined **only** through `sharedPull` (`src/utils/sharedPull.ts`), which deletes the entry when the pull settles, so a rejected pull is never cached nor left behind. `tests/unit/shared-pull-wiring.test.ts` fails on any other use of such a map (two allowlisted `.has` reads keep the joining info logs). The test scans `src/services/` only: the shared garnish reader (`src/utils/garnishJsonReader.ts`) holds its own map outside that scan, and `tests/unit/garnish-json-reader.test.ts` covers its join.
- A per-upstream rate budget is one `RequestSpacer` (`src/utils/requestSpacer.ts`) per upstream, built in the composition root and passed to every client of that upstream. It reserves each start slot synchronously before any `await` (G20) and spaces **starts**, not completions, so a slow or failed request never stalls the next. On every wake it re-checks the last *actual* start against a monotonic clock (`performance.now`) and sleeps the remainder, so overdue timers delivered together after an event-loop stall still dispatch one interval apart; the read, compare and record after each wake are one synchronous run (G20). Nominatim's is shared by `NominatimService` and `GeocodingService`'s provider, and it is per process.
- Every `axios.create` passes `adapter: withRequestDeadline()` (`src/utils/httpDeadline.ts`), and so does the config constant of every direct `axios.get`-style call (the radar tile fetch, `RADAR_TILE_REQUEST_CONFIG`); `tests/unit/http-deadline-wiring.test.ts` fails on either without it. Every `axios.create` (and that config constant) also sets `maxRedirects: 0` and a measured `maxContentLength` named `<SERVICE>_MAX_RESPONSE_BYTES` beside it (≥ 8× the largest answer the design sweep measured), and every mapper turns an oversize (`ERR_BAD_RESPONSE` plus a `maxContentLength` message, checked before the `response` branch) and a 3xx into fixed, non-retried text (the keyless garnish services build it through `mapRequestFailure`, `src/utils/fixedTextErrorMapper.ts`, each keeping its own status rule in its own file; met.no and the keyed services keep their own mappers); `tests/unit/http-bounds-wiring.test.ts` fails on a site without both keys. The shared garnish reader (`src/utils/garnishJsonReader.ts`) is one such site: it takes the service's `<SERVICE>_MAX_RESPONSE_BYTES` as its `maxBytes` parameter, so the limit stays in the service's own module. axios's own `timeout` is an inactivity timer, and on the follow-redirects transport it never starts behind a proxy that does not answer the `CONNECT`. The wrapper races one wall-clock deadline at the merged config's `timeout` and rejects with axios's own `ECONNABORTED` / `timeout of <N>ms exceeded`, so no error mapper changes. Its timer is ref'd (G114). The deadline also releases the proxy socket: on an `https:` request that `proxy-from-env` routes through a proxy, the wrapper passes `proxy: false` and a per-request tunnel agent (`src/utils/proxyTunnel.ts`) hooked on **its own** signal, because Node emits nothing on a request destroyed before it has a socket. `tests/integration/http-deadline-proxy.test.ts` asserts the child exits and the proxy sees the socket close. The seam also pins the native transport's agent: a non-tunnelled `maxRedirects: 0` request with no caller agent gets a shared keep-alive agent with `timeout: CONNECT_TIMEOUT_MS` (5 s), which Node replaces with axios's request timeout once the socket connects, so it cuts the connect phase only, and only on a request that has a timeout (the agent's timeout destroys nothing without axios's timeout listener); no client in `src/` uses follow-redirects and every one sets a timeout, so every non-tunnelled request gets the cut (`tests/unit/http-deadline-native-agent.test.ts`, `tests/integration/http-deadline-native-agent.test.ts`). Every request of one tool call also settles within one budget, `max(API_TIMEOUT_MS, 55 s)` from dispatch (`src/utils/toolBudget.ts`, written by the `CallToolRequestSchema` dispatch): the wrapper clamps its deadline to the remainder, and a request that starts with the budget spent rejects at once with the same `ECONNABORTED` (`timeout of 0ms exceeded`), so no mapper changes. MQTT never passes the seam, so `getLightningStrikes` reads the same budget and bounds its own waits; the shared connection keeps its own timer. Retry backoffs and `RequestSpacer` waits read it too: a backoff is taken only when a retry can still run after it (`backoffFitsToolBudget`), else the ladder ends with its real error, and a spacer wait the remainder cannot cover reserves no slot. The same rule holds for a shared request: a single-flight pull runs on a fresh budget of its own (`runWithFreshToolBudget`), so it never takes the deadline of the call that started it, and each caller waits on it for no longer than its own remainder, then gets that site's request-timeout answer (`budgetSpent`). The `get_forecast` `auto` cascade arms one ref'd timer at `METNO_BUDGET_RESERVE_MS` (8 s) before the budget ends; if NOAA or Open-Meteo has not produced its core forecast by then, MET Norway starts beside it on the same budget and the first forecast wins, and a primary failure inside those 8 s starts MET Norway (if not started) and waits on it (`src/handlers/forecastHandler.ts`); it does not allocate time across `get_weather_summary` sections. National CAP's answer at that point is the refresh's view so far (loaded warnings as copies, the rest counted unavailable), and its refresh always runs to its own 40 s.
- Bound every upstream array (`securityEvent` warn + caveat when the cap trims): 5,000 FIRMS rows, 64 ensemble members, gridpoint series lengths.

### Process

- **Read real output, not just passing tests.** Several shipped-quality bugs were found only by reading rendered text (a percentage contradicting the words it labelled; a quantity mislabelled in a safety line; `**X** (X)` suffix duplication). Run the built dist against live points before tagging.
- Design → plan → run: `/design-plan` drafts `.devdocs/backlog/plan-<name>.md`; promoting it to the `.devdocs/` root (SETTLED) makes it valid input to `/impl-plan` → `/plan-review` → `/run-plan`, whose last step moves the whole plan set to `.devdocs/archive/completed/`. Update `.devdocs/ROADMAP.md` whenever an idea changes state.
- `scripts/update-docs-for-release.sh` rewrites this file's version, tool count, test count, `Last Updated`, and prepends one "New in" line (auto-pruned to the newest three; it refuses to run if no "New in" anchor line exists) — keep those anchors; **do not add per-release narrative here** (it belongs in `CHANGELOG.md` and the plan doc). It also maintains `CHANGELOG.md`'s link-reference block: emitting the new version's compare-link definition and re-pointing `[Unreleased]:` at it.

## Testing

### Test Structure

```
tests/
├── unit/          # Fast, no network. Fixture-based handler/service tests plus pure-module tests.
│                  #   Run under tests/setup/no-network.ts, which refuses every outbound socket
├── integration/   # Offline, loopback only. Run under tests/setup/loopback-only.ts, which
│                  #   refuses every non-loopback connect (local servers, child processes, a fixture MQTT broker)
└── live/          # Real upstreams. Never in `npm test`, CI or publish — run by hand with
                   #   `npm run test:live` (serial, retry 1, 120 s timeout); some can flake
```

`npm test` runs the `unit` and `integration` projects and makes no non-loopback connection. The
`integration` guard is in-process: a child that a test spawns is not covered, so give it loopback-only
targets. The documented test count is every declared test, `live` included, collected without running
any (`scripts/lib/collect-test-count.sh`).

Named by subject (`<feature>-handler.test.ts`, `<util>.test.ts`, `<feature>-routing.test.ts`). When a change must leave an existing path untouched, the existing test file for that path is the **lock** — it should pass unedited; if you have to edit it, the path changed.

### Testing Requirements

- **Framework:** Vitest (configured in `package.json`)
- **Coverage floors:** Eight files (`src/utils/cache.ts`, `validation.ts`, `units.ts`, `temperatureConversion.ts`, `unitFormat.ts`, `unitPreferences.ts`, `src/config/units.ts`, `src/errors/ApiError.ts`) each have a per-file floor at their 2026-12-09 coverage, rounded down (`vitest.config.ts` `coverage.thresholds`). `npm run test:coverage` enforces them on the Node 22 CI leg. A rise is not required
- **Performance:** `npm test` takes about 20 s. Unit tests make no network connection and may write temp files. The rule is enforced: a unit test that opens a socket fails with `EUNITNET`. A test that opens a loopback server goes in `tests/integration/`, where any other connect fails with `ENONLOOPBACK`. A test that must reach a real upstream belongs in `tests/live/`
- **No Flakiness:** Unit tests must be deterministic (pin percentile methods, clustering order, time zones)

### Running Tests

```bash
npm test                    # Offline gate: unit + integration (what CI and publish run)
npm run test:live          # Live upstreams: tests/live/ only, by hand (once per /release)
npm run test:watch         # Watch mode (unit + integration)
npm run test:coverage      # With coverage report (unit + integration)
npx vitest run tests/unit/cache.test.ts   # One file
npx vitest run --project unit             # Unit tests only, offline-guarded
```

### Writing Tests

Follow existing patterns in `tests/unit/`:

```typescript
import { describe, it, expect, beforeEach } from 'vitest';

describe('FeatureName', () => {
  beforeEach(() => {
    // Setup
  });

  it('should handle normal case', () => {
    // Arrange
    const input = 'test';

    // Act
    const result = myFunction(input);

    // Assert
    expect(result).toBe('expected');
  });

  it('should handle edge case', () => {
    // Test edge cases, nulls, empty values, boundaries
  });
});
```

## Security Considerations

### Input Validation

**All user inputs must be validated** using functions from `src/utils/validation.ts`:

```typescript
import { validateLatitude, validateLongitude } from '../utils/validation.js';

// Always validate coordinates
validateLatitude(latitude);   // Throws if invalid
validateLongitude(longitude);
```

### Security Event Logging

Log security-relevant events with `securityEvent: true`:

```typescript
logger.warn('Invalid request parameters', {
  service: 'NOAA',
  status: 400,
  securityEvent: true  // Enables security monitoring
});
```

### Bounds Checking

**Defense-in-depth:** Limit array processing to prevent resource exhaustion:

```typescript
// Example from forecastHandler.ts
if (series.values.length > maxEntries) {
  logger.warn('Gridpoint series exceeds max entries', {
    length: series.values.length,
    maxEntries,
    securityEvent: true
  });
  series.values = series.values.slice(0, maxEntries);
}
```

### No Hardcoded Secrets

- No API keys required (all default APIs are public); optional keys come only from environment variables
- Never commit `.env` files

## Configuration

### Environment Variables

```bash
# Cache Configuration
CACHE_ENABLED=true              # Enable/disable caching (default: true); true/false/1/0, any case — anything else
                               # warns and stays on. false reaches every service cache
WEATHER_ARCHIVE_DISK_CACHE=true # Keep the Open-Meteo normals and climate-trend tables on disk in ~/.weather-mcp/archive-cache/ (default: true;
                               # read in src/config/cache.ts as `diskEnabled`); true/false/1/0, any case — anything else warns and
                               # stays on. CACHE_ENABLED=false also turns it off. Files hold 2 dp keys: the directory records places asked about
CACHE_MAX_SIZE=1000            # Max entries per cache (100-10000, default: 1000; a whole number, else warn + default);
                               # the composite-map cache is fixed at 32 entries, the storm-report cache at 64, and GIBS base-map and satellite tiles above 32 KiB are not cached

# API Configuration
API_TIMEOUT_MS=30000           # API timeout in milliseconds (5000-120000, default: 30000; a whole number, else warn + default) — the requests of one tool call share max(API_TIMEOUT_MS, 55 s); a direct connection that does not open fails at 5 s

# Tool selection
ENABLED_TOOLS=basic            # Preset (basic | standard | full | all) and/or names,
                               # e.g. basic,+air_quality  or  all,-marine  (src/config/tools.ts)

# Default location (used when a tool is called with no location at all)
WEATHER_DEFAULT_LOCATION=home  # saved alias | "lat,lon" | free-text place name

# Lightning
WEATHER_LIGHTNING_PREWARM=true # Subscribe saved locations so lightning coverage accumulates
                               # before the first query, and keep them subscribed while they
                               # stay saved (re-read every 30 min; a removed one ages out within
                               # about an hour). Default: true. Set false (or 0, any case) to skip
                               # it and the MQTT connection it opens; anything else warns and pre-warms. No effect when get_lightning_activity
                               # is disabled (default basic preset: ENABLED_TOOLS=basic,+lightning).

# Units / Localization
WEATHER_UNITS=imperial         # imperial | metric (default: imperial)
# Optional per-unit overrides (follow WEATHER_UNITS if unset):
#   WEATHER_TEMPERATURE_UNIT (F|C), WEATHER_WIND_SPEED_UNIT (mph|kmh|ms|kn),
#   WEATHER_PRECIPITATION_UNIT (inch|mm), WEATHER_PRESSURE_UNIT (inHg|hPa),
#   WEATHER_DISTANCE_UNIT (mi|km), WEATHER_TIME_FORMAT (12h|24h)

# Optional API keys (all four are optional; every tool works without them —
# see the README "Optional API keys" section for the standing key policy)
# NCEI_API_TOKEN=...           # Free registration — NCEI's own normals API (US normals are keyless via RCC ACIS)
# FIRMS_MAP_KEY=...            # Free registration — targeted wildfire queries, 1-5 day history
# GOOGLE_POLLEN_API_KEY=...    # NOT a free registration: needs a Google Cloud billing
                               # account (free tier 5,000 lookups/month). Adds pollen
                               # outside Europe. docs/GOOGLE_POLLEN_KEY_SETUP.md
# GOOGLE_WEATHER_API_KEY=...   # Also NOT a free registration (same billing requirement,
                               # separate key — a Pollen-restricted key will not work).
                               # Adds official alerts beyond US/Canada/Europe/India/
                               # Philippines/Indonesia/Mexico/Brazil/Argentina/Thailand/Colombia/Saudi Arabia/New Zealand/Solomon Islands/Turks and Caicos/Japan.
                               # docs/GOOGLE_WEATHER_KEY_SETUP.md

# Remote hosting — weather-mcp-http only (src/config/http.ts; the stdio entry ignores them)
# WEATHER_HTTP_HOST=127.0.0.1           # Bind address (default 127.0.0.1)
# WEATHER_HTTP_PORT=3939                # Bind port, 1-65535 (default 3939)
# WEATHER_HTTP_PUBLIC_URL=https://weather.example.net/mcp
#                                       # Required. The MCP endpoint, the token audience and the
#                                       # Host every request must name; its path is the route
# WEATHER_OAUTH_ISSUER=https://auth.example.net/realms/home
#                                       # Required. Its RFC 8414 / OIDC metadata must name this
#                                       # exact issuer and publish a jwks_uri, or startup refuses
# WEATHER_OAUTH_REQUIRED_SCOPES=        # Comma-separated scopes every token must carry

# Logging
LOG_LEVEL=1                    # 0/DEBUG, 1/INFO, 2/WARN, 3/ERROR — number or name,
                               # names case-insensitive (default: 1). An unrecognized
                               # value warns on stderr and falls back to INFO.
# LOG_PII=false                # true logs full-precision coordinates, geocoding
                               # queries, saved-location aliases and failed-call error
                               # text. Never the saved name or broker credentials.

# .env file
# DOTENV_CONFIG_PATH=/path/to/.env   # The only .env the server reads; never ./.env (src/config/envFile.ts)
```

**The server's configuration comes from its process environment and an explicitly named file,
never from the directory it was started in.** An MCP client starts the server inside the open
project, so a `./.env` would let that project configure it. `src/config/envFile.ts` is the first
import of both entries. It passes every dotenv option explicitly, so no other `DOTENV_*` variable
changes its behaviour, and a variable the client set always wins over the file.

`DOTENV_CONFIG_PATH` is read in `src/config/envFile.ts`; cache and API variables are validated in `src/config/cache.ts`; `LOG_LEVEL` is parsed
in `src/utils/logger.ts`, which is also the one read site for `LOG_PII`
(`isPiiLoggingEnabled`); unit variables are parsed and validated in
`src/config/units.ts`; optional keys in `src/config/api.ts`.
Per-call unit parameters are resolved by `src/utils/unitPreferences.ts` and formatted
via `src/utils/unitFormat.ts`.

## Caching Strategy

### TTL Values (defined in `src/config/cache.ts`)

- **Grid coordinates:** Infinity (never change)
- **Weather stations:** 24 hours (rarely change)
- **Forecasts:** 2 hours (updated hourly)
- **Current conditions:** 15 minutes (update frequency)
- **Alerts:** 5 minutes (can change rapidly); the Environment Agency flood warning list at a point shares it
- **Historical data (range ending more than 7 days ago):** Infinity (finalized)
- **Recent historical (range ending within 7 days):** 1 hour (may be corrected; today's archive slice is model data) — chosen from the range end by `getHistoricalDataTTL`
- **NWPS gauge detail (flood-stage thresholds):** 24 hours (gauge metadata, revised ~annually)
- **NWPS gauge status (list + stage/flow series):** 30 minutes (per-refresh readings; observations are roughly hourly)
- **EA bulk latest readings:** 15 minutes (every EA gauge measure publishes on a 15-minute period)
- **EA station detail (typical-range thresholds):** 24 hours (gauge metadata; the threshold projection only — never a reading, see GOTCHAS G7)
- **ECCC hydrometric station list (`ecccStations`):** 24 hours (the national active real-time list, cached whole under one key; station metadata only, never a reading, G7)
- **ECCC latest reading per station (`ecccReading`):** 15 minutes (published at 5-minute steps but transmitted in batches)
- **ECCC AQHI community list (`aqhiStations`):** 24 hours (the whole parsed list under one key; community metadata only, never a reading)
- **ECCC AQHI latest observation (`aqhiObservation`):** 15 minutes (one reading an hour; the none-published answer shares the key)
- **ECCC AQHI latest period forecast (`aqhiForecast`):** 30 minutes (issued twice a day, plus amendments; the none-published answer shares the key)
- **GOES GeoColor and Himawari-9 tiles and satellite composites (`satelliteTiles`):** 10 minutes (the latest scan, republished about every 10 minutes; the tiles carry no freshness header)
- **Census county lookup (`countyLookup`):** 30 days (a coordinate to a county FIPS, or the not-covered null; county lines change rarely)
- **US Drought Monitor county rows (`droughtMonitor`):** 6 hours (weekly map; the key carries the UTC date)
- **SNOTEL active-site list (`snotelStations`):** 24 hours (cached whole; the list changes a few times a season)
- **SNOTEL site data (`snotelData`):** 3 hours (8 daily values with medians; the latest day often lags a day; the key carries the UTC end date; a site with no data is cached as a null sentinel)
- **SEAS5 seasonal anomalies (`seasonal`):** 12 hours (the model runs monthly; the not-covered null shares the key and TTL)
- **CPC ENSO discussion page (`ensoStatus`):** 6 hours (raw page cached whole; CPC updates it monthly, on the second Thursday)
- **CPC 6-10 / 8-14 day outlooks (`cpcOutlook`):** 3 hours (the four parsed layers of one 2 dp point as one entry, written only when all four parse; CPC issues daily at about 1500 ET, and the section prints the issue date)
- **EFFIS fire danger (`effisFireDanger`):** 3 hours (one parsed day per 2 dp point and local date; `value` and `masked` only, an empty answer or a failure is never written)
- **PEGELONLINE gauges (`pegelGauges`):** 10 minutes (the parsed stations near one 2 dp point, an empty list included; ages, staleness and selection computed per call; a failure is never written)
- **IMOS/AODN wave buoys (`imosWaveBuoys`):** 15 minutes (the parsed national last-7-hours rows under one key; the feed refreshes hourly; age, staleness and selection computed per call; a failure is never written)
- **NEA Singapore readings (`singaporeReadings`):** 5 minutes (each parsed national file under its own key; age and selection computed per call; a failure is never written)
- **ECCC station readings (`swobReadings`):** 10 minutes (the parsed hourly rows near one 2 dp point, an empty list included; age and selection computed per call; a failure is never written)
- **MET Malaysia district forecast (`malaysiaForecast`):** 60 minutes (the parsed national list under one key; the source allows four requests a minute; the dates shown are picked per call; a failure is never written)
- **SWPC OVATION aurora grid (`swpcAurora`):** 5 minutes (parsed grid cached whole; NOAA refreshes the nowcast every few minutes)
- **SWPC planetary Kp and NOAA scales (`swpcKp`, `swpcScales`):** 15 minutes (parsed files cached whole; Kp periods are 3 hours)
- **SWPC message log (`swpcAlerts`):** 5 minutes (the parsed 30-day log cached whole; in effect computed per call)
- **Climate normals (`normals`):** Infinity (the 1991-2020 period is closed); the whole table per location, also kept on disk through `ArchiveTableStore` (Open-Meteo computed normals only, complete 1991-2020 bodies only; NCEI and ACIS are memory only)
- **Climate trend annual table (`climate-trend-table`):** the history rule on 31 December of the last complete year, or `recentHistorical` when any year is incomplete; also kept on disk through `ArchiveTableStore` when every year is complete and the last year is closed (the `Infinity` TTL); a disk hit takes the same TTL in memory
- Newer entries (Google pollen, FIRMS, tiles, composites) are documented inline in `CacheConfig`

### Cache Implementation

- **Algorithm:** at max size, expired entries are swept first; a live entry is evicted (LRU) only if the cache is still full. `stats.evictions` counts live evictions only
- **Size limits:** Configurable max size (default 1000 entries)
- **Archive disk layer** (`src/services/archiveTableStore.ts`, `~/.weather-mcp/archive-cache/`): closed-period archive tables (the normals and climate-trend tables) survive a restart. **A disk entry is read only when it validates; an unreadable one is never replaced; the store is built only by the two entries, so no test or imported service reaches the real home directory.** An invalid entry is a miss and the next write replaces it. Bounds: 500 entries (oldest removed), 256 KiB per file; no expiry. Attached only when `CacheConfig.enabled` and `CacheConfig.diskEnabled` are both true (`WEATHER_ARCHIVE_DISK_CACHE`)
- **Automatic cleanup:** Every 5 minutes
- **Graceful shutdown:** on stdin EOF, transport close, SIGTERM or SIGINT — one bounded, idempotent run (`src/server/shutdown.ts`); housekeeping timers are `unref()`'d, so they never hold the process; the analytics flush runs under its own deadline inside that budget and never sets the exit code. The HTTP entry (`src/http.ts`) uses the same coordinator with **SIGTERM and SIGINT only** — never stdin, which is at EOF from the first tick in a container started without `-i` — and its first step stops accepting connections (`server.close()`, forced after 400 ms). **Errors nothing caught** (`src/server/processGuards.ts`, both entries): an unhandled rejection is logged (class and code) and the process keeps running; an uncaught exception is logged, takes the same run, and exits 1 even when every step completes

## Commit Conventions

Follow [Conventional Commits](https://www.conventionalcommits.org/):

```
feat: Add new feature
fix: Bug fix
perf: Performance improvement
refactor: Code refactoring
test: Add/update tests
docs: Documentation changes
chore: Tooling, dependencies, etc.
security: Security improvements
```

Body: a short description, then `**Changes:**` / `**Benefits:**` bullets when the
change warrants it, and `Addresses <issue/plan reference>.` when there is one.
**No `Co-Authored-By` or generated-with trailers.**

## Saved Locations Feature

### Overview

The saved locations feature allows users to save frequently used locations with simple aliases (e.g., "home", "work", "cabin") and reference them by name instead of coordinates in weather tools.

### Architecture

**Components:**
- `LocationStore` service - Manages persistent storage of locations in JSON file
- `locationResolver` utility - Resolves `location_name` or coordinates to lat/long
- `savedLocationsHandler` - Handlers for save/list/get/remove operations
- Storage location: `~/.weather-mcp/locations.json`

**Data Flow:**
1. User saves location → `save_location` tool → shared geocoding (`GeocodingService`, if a query is provided) → LocationStore → JSON file
2. User queries weather → `location_name` parameter → locationResolver → coordinates → weather API

### Using Location Names in Tools

Every location-based tool already accepts `location_name` / `city_name` / `latitude`+`longitude`
via the shared `resolveLocationAsync` helper and the `LOCATION_SCHEMA_PROPERTIES` schema
fragment in `src/server/weatherServer.ts`. A new tool follows the same pattern:

```typescript
// 1. Args interface
interface YourToolArgs {
  latitude?: number;
  longitude?: number;
  location_name?: string;
  city_name?: string;
  // ... other parameters
}

// 2. Resolve once at the top of the handler
import { resolveLocationAsync } from '../utils/locationResolver.js';
const resolved = await resolveLocationAsync(args as YourToolArgs, locationStore, geocodingService);
const { latitude, longitude } = resolved;

// 3. Spread LOCATION_SCHEMA_PROPERTIES into the tool's inputSchema.properties in src/server/weatherServer.ts
//    and leave `required: []`.
```

Name-based lookups echo the resolved place in a `**Location:**` header
(`formatLocationLine`/`prependLocationLine` in `src/utils/locationResolver.ts`).
`ResolvedLocation` also carries `country_code` when known, which country-routed
tools use to skip the reverse-geocode lookup.

### Storage Format

`~/.weather-mcp/locations.json`:
```json
{
  "home": {
    "name": "Seattle, WA",
    "latitude": 47.6062,
    "longitude": -122.3321,
    "timezone": "America/Los_Angeles",
    "country_code": "US",
    "admin1": "Washington",
    "saved_at": "2025-01-15T10:30:00.000Z",
    "updated_at": "2025-01-15T10:30:00.000Z"
  },
  "cabin": {
    "name": "Lake Tahoe, CA",
    "latitude": 39.0968,
    "longitude": -120.0324,
    "timezone": "America/Los_Angeles",
    "country_code": "US",
    "admin1": "California",
    "activities": ["boating", "fishing", "hiking"],
    "saved_at": "2025-01-15T11:00:00.000Z",
    "updated_at": "2025-01-15T11:00:00.000Z"
  }
}
```

### Implementation Notes

- **Aliases are normalized**: Always lowercased and trimmed for consistency
- **Max alias length**: 50 characters
- **Validation**: coordinates and every metadata field are type-checked before any write, on every branch, in the handler and again in `LocationStore.set()`; a malformed on-disk entry is named by the renderers and never dropped (`src/utils/savedLocationShape.ts`). The resolver refuses only a bad coordinate (`SavedLocationCoordinateError`, which `WEATHER_DEFAULT_LOCATION` must never fall through to geocoding)
- **Geocoding**: Uses the shared `GeocodingService` (Census.gov → Nominatim → Open-Meteo), the same lookup as `city_name`; the Nominatim leg is rate-limited to 1 req/sec
- **Error handling**: Helpful messages if location not found or invalid
- **No cache**: `load()` reads and parses the file on **every** operation and returns a fresh
  object. A save in one client is visible to the others with no restart. The store previously
  cached on first read and never refreshed, so an instance wrote "my stale copy plus my change"
  and deleted whatever another instance had saved meanwhile
- **Atomic replace**: writes go to a temp file in the same directory, are `fsync`ed, then
  `rename`d over the target — a reader sees the old file or the new one, never a partial. A fresh
  file is created `0600` and a fresh directory `0700`; an existing file's permission bits are
  carried across the rename and never migrated, and an existing directory is never touched. A
  symlinked `locations.json` stays a symlink and its target is replaced, resolved by walking the
  link chain (never `realpathSync`, which cannot distinguish an absent path from a dangling link).
  The buffer is written to completion before any `fsync` or `rename`, so a short write can never
  be published as a successful save
- **Refuse-on-unreadable**: `ENOENT`, and only `ENOENT`, means an empty store. Any other read
  failure, a parse failure, or a top level that is not a plain object throws
  `LocationStoreUnreadableError` from every read and every write, `clear()` included. **The
  invariant, in those words: the store never overwrites a file it could not parse.** A failed save
  leaves the previous file intact and leaves no temp residue
- **Last-writer-wins across processes**: there is no lockfile. The read-modify-write is one
  synchronous run, so the collision window is microseconds between two humans driving two clients;
  the loser loses one update and the file stays valid
- **Own keys only**: `load()` returns a null-prototype object on both of its return paths, and
  `get`/`has`/`set`/`remove` look an alias up by own key, so any lowercase alias round-trips,
  `__proto__` and `constructor` included. The two layers are redundant on purpose. Do not rebuild
  the object with spread: `{ ...parsed }` restores `Object.prototype`, and then
  `locations['__proto__'] = record` hits the setter and the entry is never written
- **Keep the store synchronous** (G20): the no-lockfile argument rests on the read and the write
  being one synchronous run. Do not make these methods `async`, and do not put an `await` between
  a caller's read and its `set` — `savedLocationsHandler.ts` re-reads its merge base *after* the
  geocoder await for exactly this reason
- **A stored alias that is not an object is present and broken on read, and absent on write.**
  The file is hand-editable, so an entry can be `null`, `0`, `""`, `false`, a string or an array.
  On every read it is refused by name and never treated as absent: the resolver throws
  `SavedLocationCoordinateError` (so `WEATHER_DEFAULT_LOCATION` is never geocoded instead),
  `get_saved_location` names it, the alternate-name scan and the lightning pre-warm skip it. On a
  write it is absent: `save_location` with location details replaces it, and a metadata-only save
  over it is refused. Presence is the own key, never truthiness. `isSavedLocationEntry`
  (`src/utils/savedLocationShape.ts`) is the one definition; no site writes its own `typeof` test
- **A malformed stored field is not carried forward.** A save reads stored optional fields through
  `readStoredMetadata`; a field of the wrong type is left out of the written record and named in
  the response, unless the call supplies it
- **Size limits are write-only constants in `savedLocationShape.ts`**
  (`SAVED_LOCATION_TEXT_LIMITS`, `SAVED_LOCATION_LIST_LIMITS`, `MAX_SAVED_LOCATIONS`), enforced by
  the handler (message names the parameter) and again by `LocationStore.set()` before the file is
  read. The describer applies none of them, so an oversize entry still lists, shows and resolves.
  The 100-location count binds **creation only**: an update, a replace and a remove work at any
  count. There is **no exemption for an unchanged field**: a write to an alias whose stored field
  is over its limit is refused until the same call shortens or clears it
- **Activities (optional)**: array of strings, lowercased/trimmed, ≤ 50 chars each, at most 20, empties dropped; helps the AI tailor weather context
- **Smart Updates**: if the alias exists and no location details are provided, only the specified fields change (`description`/`alternateNames`/`notes` preserved when omitted, cleared when explicitly `""`/`[]`); new locations still need `location_query` or lat/long — `name` cannot be cleared; empty means omitted

### Currently Supported Tools

**Every location-based weather tool** accepts `location_name` (saved) and `city_name`
(geocoded on demand) in addition to `latitude`/`longitude`:

- ✅ `get_forecast`, `get_current_conditions`, `get_alerts`, `get_historical_weather`
- ✅ `get_air_quality`, `get_marine_conditions`, `get_weather_imagery`
- ✅ `get_lightning_activity`, `get_river_conditions`, `get_wildfire_info`
- ✅ `get_weather_summary` (composite; resolves once, fans out to the above)
- ✅ `get_aviation_weather` (or an ICAO `station` instead, never both; the summary does not reach it)
- ✅ `get_space_weather` (the location picks the aurora grid cell and the darkness line; the summary does not reach it)
- ✅ `get_agricultural_weather` (the location picks the model grid cell; the summary does not reach it)
- ✅ `get_climate_trend` (the location picks the ERA5 grid cell; the summary does not reach it)

## Common Tasks

### Adding a New MCP Tool

1. Create handler: `src/handlers/newFeatureHandler.ts`
2. Define types: `src/types/<upstream>.ts`
3. Add service method if needed: `src/services/`
4. Register tool in `src/server/weatherServer.ts` (`TOOL_DEFINITIONS` + dispatch) and in `src/config/tools.ts` (`TOOL_NAMES`, presets).
   `TOOL_NAMES` is the single source — `ToolName` is derived from it and cannot be edited — and
   `tests/unit/tool-name-parity.test.ts` pins the registry and the dispatch to it. That test reads
   the dispatch **as text**, so write the arm as `case 'your_tool':` on one line, single-quoted:
   a reformatted label fails it (deliberately — a `switch` has no runtime representation to enumerate)
5. Write tests: `tests/unit/` and `tests/integration/` (offline, loopback only); a check against the real upstream goes in `tests/live/`
6. Update documentation: `docs/TOOLS.md`, `README.md`, `CHANGELOG.md`

### Adding External API Integration

1. Create type definitions in `src/types/` (all fields optional)
2. Add client methods to existing service or create new service class
3. Decide garnish vs contract (see conventions) — that decides retries, error class, and failure rendering
4. Add caching with an appropriate `CacheConfig.ttl` entry
5. Verify the live response shape before writing the parser; record what you saw in the plan doc
6. Write unit tests with fixture responses; never let a unit test hit the network

### Debugging

```bash
# Run in development mode (loads the repo .env through scripts/dev-entry.mjs,
# which names it in DOTENV_CONFIG_PATH unless one is already set; a spawned dist/ does not)
npm run dev

# Enable debug logging
LOG_LEVEL=0 npm run dev

# Run specific test
npx vitest run tests/unit/cache.test.ts

# Build and check for errors
npm run build
```

Note: MCP clients spawn `dist/index.js` at session start — a rebuild alone is invisible to an already-running client; restart the session to pick it up.

## Code Quality Standards

### Must Pass Before Commit

```bash
npm run build          # TypeScript compilation (0 errors)
npm run lint           # ESLint (0 problems)
npm run typecheck      # tsc over src/, scripts/ and tests/ via tsconfig.eslint.json (0 errors)
npm test              # All tests passing (100%)
npm audit             # Broad pre-commit check: all deps, moderate
```

The publish path enforces a stricter, narrower gate: `npm audit --omit=dev --audit-level=high`, in `publish.yml` and in `prepublishOnly`, with no bypass. CI runs the gate on Node 22, 24 and 26 (`engines` is `>=22.7.0`), and `./scripts/smoke-tarball.sh` (install the packed tarball into an empty project, start both entries) runs in CI and in `publish.yml` before `npm publish`, and `publish.yml` publishes the tarball it smoked. `./scripts/pack-mcpb.sh` and `./scripts/smoke-mcpb.sh` (pack the Claude Desktop bundle, unpack it and start it from its own manifest) run in CI on Node 22 and 24, and `bundle.yml` runs them again on a published release before it attaches `weather-mcp.mcpb`. Actions are pinned by SHA and npm by exact version in `publish.yml`, and the npm pin is the same in `ci.yml`, `publish.yml` and `bundle.yml`. `./scripts/smoke-image.sh IMAGE` (check a built container image: its files, user and labels, then stdio and HTTP) runs in the `image` job of `ci.yml` on amd64 and arm64, and in `publish.yml`'s `image` job on amd64 before the push; `publish.yml` then signs the pushed digest in `attest-image`. An identity token in any `publish.yml` job is a right to publish to npm, so only `attest-image` and the npm job hold one. The builder image in that file is pinned by digest and Dependabot does not move it. `./scripts/check-doc-versions.sh` also fails on a `src/` directory with no map row, on a module in an enumerated directory that the map does not name (`types/` and `analytics/` are excluded), and on a committed home path (only `/home/you/`, `/home/user/` and the image's `/home/node/` pass).

`.github/workflows/source-health.yml` runs the weather source checks hourly on `main`. It holds only `contents: read` and `actions: read`, publishes nothing, and writes only its own history artifact; no push or pull request starts it. It shares the npm pin with the three workflows above, so all four move together.

### Linting

`npm run lint` runs ESLint over `src/`, `tests/` and `scripts/` with the flat config in
`eslint.config.js`, which lists its own ignores (flat config reads no `.gitignore`). Four
rule families: `typescript-eslint`'s `recommended` preset, `no-console` in `src/` (off only in
the logger, `src/index.ts`'s fatal record, the three config parsers and the `.env` loader that
run before the logger exists — never a blanket `allow`), `import-x/no-cycle`, and the two type-aware promise
rules `@typescript-eslint/no-floating-promises` and `@typescript-eslint/no-misused-promises`
over `src/`, `scripts/**/*.ts` and `tests/`. The typed rules read types through `tsconfig.eslint.json`, a
program that `npm run typecheck` also checks and the build does not read: a linted file it omits
is a parse error, so a new test directory must be added to its `include`. They roughly double the lint's wall time
(about 18 s against about 9.5 s).
`@typescript-eslint/no-explicit-any` applies to `tests/` as it does to `src/`: a cast to reach a private member goes through a local structural type (`as unknown as { member: … }`), never `any`. A new `eslint-disable` needs a `-- reason`;
unused ones fail the run.

**The two TypeScript entries in `package.json` are deliberate.** `@typescript/native` is
TypeScript 7, the `tsc` that `npm run build` runs. `typescript` is
`npm:@typescript/typescript6` — the TS 6 API, which typescript-eslint needs to parse at all,
because TS 7 ships no JS API. Dependabot ignores `typescript` majors so the shim never jumps
to 7. Collapse the pair to one entry when typescript-eslint supports TS 7
(typescript-eslint#10940).

### Code Review Checklist

- [ ] TypeScript strict mode compliance
- [ ] Input validation on all user-facing functions
- [ ] Error handling with custom error classes (or fixed-message plain `Error` for garnish/keyed services)
- [ ] Security event logging where appropriate
- [ ] Tests for new functionality (unit + integration); existing lock tests pass unedited
- [ ] Documentation updated (inline comments + README + docs/TOOLS.md + CHANGELOG)
- [ ] No console outside the logger, the config parsers and the `.env` loader — enforced by `npm run lint`
- [ ] No hardcoded values (use config/)
- [ ] Rendered output read against live points, not just tests

## Project Status

- **Version:** 1.82.8 — Production Ready ✅
- **Test Coverage:** 18,889 tests, 100% pass rate
- **Security Rating:** A- (Excellent, 93/100) · **Code Quality:** A+ (Excellent, 97.5/100)

Recent releases (one line each; `scripts/update-docs-for-release.sh` prepends the new line and prunes the list to the newest three — detail lives in `CHANGELOG.md` and the plan docs under `.devdocs/archive/completed/`):

- **New in v1.82.8:** Current conditions skip Singapore's station files for a place known to be in another country
- **New in v1.82.7:** A national warning list with an unknown element name no longer reads as an all-clear
- **New in v1.82.6:** Removing a saved location no longer gives a false error after the change is saved

## Useful References

- **MCP Specification:** https://spec.modelcontextprotocol.io/
- **NOAA API Docs:** https://www.weather.gov/documentation/services-web-api
- **Open-Meteo Docs:** https://open-meteo.com/en/docs
- **Project Docs:**
  - `README.md` - User-facing documentation
  - `docs/TOOLS.md` - Per-tool parameter reference
  - `CHANGELOG.md` - Version history (the single source for what shipped when)
  - `.devdocs/ROADMAP.md` - Planning status index — single source of truth for feature-idea status (idea/planned/shipped/rejected); update it whenever an idea changes state
  - `.devdocs/archive/completed/` - Shipped design + implementation plans: the *why* behind each feature (D-numbered decisions, live-verification notes)
  - `.devdocs/reports/` - Code review, security audit, test coverage reports

## Getting Help

- **Issues:** https://github.com/weather-mcp/weather-mcp/issues
- **Discussions:** Use GitHub Discussions for questions
- **Security:** See SECURITY.md for vulnerability reporting

---

**Last Updated:** 2026-12-15 (v1.82.8)

This document should be updated whenever major architectural changes are made or new patterns are introduced — not for every release.

<!-- devwf:begin -->
## dev-workflow (installed)

This project runs the **dev-workflow** pipeline. `.claude/commands/` and
`.claude/scripts/` are symlinks into a shared checkout, so the slash commands
and the chaining scripts are the same in every project that uses it. The docs
root is **`.devdocs/`** — design plans, implementation plans, reviews, triage
briefs, the playbook (`orchestration-playbook.md`), the project's bindings
(`orchestration-bindings.md`), and a `README.md` that is the folder map.
**Read `.devdocs/README.md` before touching the pipeline**; the playbook is
the methodology and the bindings resolve every project-specific fact it names.

**The stages, in order.** `/design-plan` (a DRAFT in `.devdocs/backlog/`) →
the human promotes it to `.devdocs/` (SETTLED) →
`.claude/scripts/plan-pipeline.sh <plan>` (unattended: `/impl-plan` → reviews
across vendors → `/plan-triage`) → `/run-plan` (interactive, in a session; it
needs the Agent tool) → `.claude/scripts/post-run-pipeline.sh` (unattended
diff reviews + diff triage) → `/test-drive` → `/release`. Beside the chain:
`/quick-fix` for a change whose *risk* is trivial, `/quota-route` for
deciding where a piece of work should run and whether it should run now, and
occasionally `/converge` to find the item that makes the others cheap.

**Before launching any script** (`plan-pipeline.sh`, `plan-review-multi.sh`,
`post-run-pipeline.sh`):

- Run `/quota-route <the exact invocation>`, or by hand
  `.claude/scripts/plan-budget.sh <plan>`. It reads the live quota of every
  vendor CLI and prints the exact calls per vendor with a verdict. **Every
  percentage those print is used, not remaining.** Never hand-write a vendor
  quota table.
- Review breadth follows the plan's `Weight:` — one routed reviewer for
  `light` and `standard`, every vendor only for `heavy`. Omit `--agents` and
  the scripts apply that rule; `--all` on a standard plan is a choice, and the
  script says so.
- Scripts with interactive pickers need a TTY: run them with the `!` prefix,
  or pass the plan path and flags explicitly. Exit code **3** means the chain
  suspended itself on quota; its closing block carries the exact `--resume`
  command and the time to run it.
- **A session launching one of the pipeline scripts launches it with
  `run_in_background`, then waits once.** Launch the script with
  `run_in_background`. Then run `.claude/scripts/plan-status.sh --wait` in
  the background and do nothing else for this run until it returns. Check on
  progress only with `.claude/scripts/plan-status.sh` — never `ps`, `pgrep`, a
  hand-written Monitor, or an `until` loop; the same script path runs for every
  project on this machine. When `--wait` returns the run is over, and it exits
  with the run's own code: stop any monitor or shell you started for it before
  reading the results.

**Every stage ends with a `NEXT` block** — `PROCEED`, `FIX FIRST`, or `STOP`,
then the exact next action. Follow the verb. A `FIX FIRST` that arrives after
`/plan-triage` is that stage's own verdict (amend the plan, then `/run-plan`),
not a sign that triage was skipped.
<!-- devwf:end -->
