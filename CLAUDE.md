# CLAUDE.md - AI Assistant Guide for Weather MCP Server

This document provides context and guidelines for AI assistants (Claude, etc.) working with this codebase.

## Project Overview

**Weather MCP Server** is a Model Context Protocol (MCP) server providing weather data from NOAA, Open-Meteo, and a set of other keyless public APIs. It enables AI assistants to fetch real-time weather forecasts, current conditions, historical data, air quality, marine conditions, severe weather alerts, river levels, wildfire activity, lightning, radar imagery, and aviation weather (TAF, METAR, SIGMETs, G-AIRMETs, pilot reports) — worldwide, with the best available authority per country.

- **Language:** TypeScript (Node.js)
- **Version:** 1.152.0 (Production Ready)
- **License:** MIT
- **MCP SDK:** `@modelcontextprotocol/sdk` (see `package.json` for the pinned range)
- **Data model:** zero-cost, zero-key by default — every tool works without any API key; a few optional keys extend coverage (see [Configuration](#configuration))
- **Entries:** `weather-mcp` (stdio, `src/index.ts`) and `weather-mcp-http` (Streamable HTTP behind OAuth, `src/http.ts`, for self-hosters; `docs/REMOTE_HOSTING.md`). The HTTP entry adds no tool and changes no weather output; it is a second way to reach the same factory. Its callers are remote, so error text and saved-location output carry no host path and no runtime error text (`src/utils/callerAudience.ts`)

## Architecture

### Core Components

The annotated map, one row per module, is in `docs/ARCHITECTURE.md`. It is about 50 KB, so it is not
loaded here. **Before you change a module, read its row**: `grep -n '<module>.ts' docs/ARCHITECTURE.md`
(a row can continue on the lines below it). The row states the module's bounds, its failure posture and
what must stay true. A new module needs a row there, or `./scripts/check-doc-versions.sh` fails.

```
src/
├── index.ts     # Stdio entry point
├── http.ts      # Streamable HTTP entry (weather-mcp-http)
├── server/      # createWeatherServer() factory (TOOL_DEFINITIONS, dispatch), prompts, HTTP app, OAuth, shutdown, process guards
├── handlers/    # One handler per MCP tool, plus the sections and lines a tool adds to its answer
├── services/    # External API clients (one per upstream), the saved-location store and the archive disk cache
├── types/       # One file per upstream response shape (all fields optional for third-party JSON)
├── data/        # Generated, committed data artifacts; never hand-edited
├── utils/       # Shared utilities; prefer pure, I/O-free modules here
├── config/      # Cache TTLs, units, tool presets, default location, HTTP entry, optional keys, the only `.env` loader
├── analytics/   # Opt-in usage analytics client (off by default, no default endpoint)
├── sources/     # Reviewed definitions of weather products, for offline contributor commands; the server does not import it
├── vendor/      # Third-party code transcribed in, with upstream licence and provenance
└── errors/      # Custom error hierarchy; ApiServiceName is a closed union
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
9. **The HTTP entry's stage stack is ordered, and the order is the security model.** `src/server/httpApp.ts` builds, in this order: `GET /healthz` (constant body, ahead of host validation so a proxy probe answers) → the SDK's host-header validation → `mcpAuthMetadataRouter` (RFC 9728, unauthenticated) → on the MCP route, every method: access log → missing-token classifier → `requireBearerAuth` → `POST` only: `express.json` with a 256 KB limit (wrapped by `readJsonBody`, so a header or encoding that it cannot read answers 4xx) → a refusal (400) of more than 10 `tools/call` messages in one body → a fresh `Server` and stateless transport per request, given the parsed body or `null`, never `undefined` (the SDK would then read the request itself, past both limits) → any other method 405 → a final error handler, so express never reaches its default handler (which prints `err.stack`). A new middleware goes into that order, or its plan says why
10. **Prompts are pure text templates.** `src/server/prompts.ts` builds the three MCP prompts and the `instructions` string with no I/O; the factory lists a prompt only when every tool it directs is enabled. A prompt never calls a tool or an upstream, so it runs outside the tool budget, and its wording never says a tool checks, monitors or guarantees alerts (a test locks that)

## Key Features (21 MCP Tools)

All location-based tools accept coordinates, a saved `location_name`, or a
free-text `city_name` (geocoded on demand) — see [Currently Supported Tools](#currently-supported-tools).
Every tool is reachable through both entries, stdio and `weather-mcp-http`, with the same
`ENABLED_TOOLS` set and the same weather output; a remote caller's error text and saved-location output carry no host path.
Full per-tool parameter reference: `docs/TOOLS.md`.

1. **get_forecast** - 7-day forecasts (NOAA/Open-Meteo, auto-select by location); surfaces a life-threatening NWS alert banner above the response for NWS-served points (the US and its territories) (positive-assertion-only — absence is never an all-clear; its end is the later of `ends` and `expires`; a flash flood warning with the damage threat `CATASTROPHIC` passes the gate with any severity, and comes after an alert that passes by the CAP fields; a message NWS marks as a test never sets it off: real alerts are looked at first, and a test that alone passes the gate gives a "not a real alert" notice); `detail` output control; `include_normals` (global; a US point takes NCEI with a token, else the nearest RCC ACIS station within 25 km, else Open-Meteo computed normals) and `include_astronomy`; `compare_models: true` returns a five-model agreement view and `ensemble_spread: true` returns ECMWF ENS member spread instead of a single forecast — the two flags are mutually exclusive and daily-only; `granularity: "minutely"` gives 2 h of 15-minute precipitation bands from HRRR / ICON-D2 by name, with coverage decided by the response, each row named by the start of its 15 minutes (Open-Meteo stamps the end) (a not-covered disclosure elsewhere, no met.no fallback); in Norway, Sweden, Finland and Denmark on `auto`, MET Norway's radar nowcast answers instead (5-minute rates for about 110 minutes; contract; one request at 4 dp, 8 s cap, no retry; country by positive test before the request, 4 s wait; only `radar_coverage` `ok` gives amounts, a missing rate is never dry; where no radar reaches, the model answers as before, and with a note when the radar is out or failed; no model either is a stated gap or, after a failure, an error; not on `source: "openmeteo"`); `include_discussion` appends the local NWS office's latest Area Forecast Discussion and Hazardous Weather Outlook verbatim on every forecast path but seasonal (US NWS offices; each absence or failure is one stated line); an SPC convective outlook line appears automatically for each day in the requested range when the point is inside a Marginal-or-higher area (contiguous US; positive-assertion-only — absence is never an all-clear; not in `get_weather_summary`); a NOAA CPC 6-10 and 8-14 day outlook section appears automatically on daily and hourly forecasts with `days` ≥ 6 (the default 7 included) for points in the contiguous US, Alaska and Hawaii (four 2 dp point queries, 5 s cap each; a known non-US country or a point outside the boxes makes no request; "equal chances" only when the country is known to be `us`; a failed, stale or older-issue variable reads "not available"; garnish, silent omit when all four fail; not minutely, seasonal, compare_models, ensemble_spread or the summary); in Malaysia, on daily forecasts (Open-Meteo and MET Norway paths; not `source: "noaa"`), an automatic `## MET Malaysia district forecast` section: the official forecast for the named district (committed simplified DOSM boundaries, else the nearest district within 2 km), morning / afternoon / night in English with low and high, today through at most 7 days (one national data.gov.my file, no coordinate sent, 6 s cap, no retry, a failure never cached; country `my` by positive test, looked up only after days exist; districts MET forecasts separately are named in one line; no issue time, not a warning service; garnish, silent omit, 7 s section wait, absence asserts nothing; not hourly, minutely, seasonal, compare_models, ensemble_spread or the summary); in Canada, under the same conditions and in the same place, an automatic `## Environment Canada forecast: <place>` section: ECCC's own worded forecast from the nearest place within 10 km whose issue is at most 18 h old and at most 60 min ahead of the clock (ECCC publishes before its own stamp), with its distance, forecast region and local issue time, by day name for `days` days, 7 at most (one GeoMet `citypageweather-realtime` request for a box around the 2 dp point, 5 s cap, no retry; verbatim English, metric in every unit setting; `warnings` is never read; a known non-`ca` country makes no request; country `ca` by positive test, looked up only after a usable place exists; a NOAA answer neither shows it nor waits for it; not a warning service; garnish, silent omit, 6 s section wait, absence asserts nothing); in Singapore, on daily, hourly and minutely forecasts (Open-Meteo and MET Norway paths; not `source: "noaa"`), an automatic `## NEA two-hour forecast (Singapore): <area> area` section: NEA's own word, verbatim, for the named area with the nearest reference point within 6 km, with its distance, period and issue time, only until the period ends (one national file from data.gov.sg's v1 address, which takes no place in the v2 allowance; no coordinate sent, 20 s cap, no retry, a breaker of its own; no word for that area means no section, never a neighbour's; an unreadable area or issue time makes the file unusable; a known non-`sg` country makes no request; country `sg` by positive test, looked up only after an area is chosen; not a warning service; garnish, silent omit, 4 s section wait, absence asserts nothing and is never dry weather; not seasonal, compare_models, ensemble_spread or the summary); per-day heat-stress and frostbite lines appear automatically on both forecast paths when a day's high or low passes a gate (today's line is for the worst hour still ahead; with none, the day's line stays and says that its hour has passed; Open-Meteo: one garnish hourly request; NOAA: the gridpoint the forecast already reads, published wind chill where present, NWS's published WBGT where usable (°C, peak interval ≤ 24 h), else the estimate; not the summary); on the NOAA path a per-day NWS HeatRisk line (levels 1–4 at local noon, NWS's words, contiguous US, ungated by temperature; positive-assertion-only — absence is never an all-clear); an automatic per-day precipitation-type line (snow, rain, freezing rain) on the Open-Meteo forecast path; per-period liquid precipitation amounts on the NOAA daily path (NWS gridpoint QPF, allocated by interval overlap; shown when the display value is non-zero; not hourly, not the summary); on the same periods the NWS snow level (lowest and highest while it is wet and still ahead, above sea level, with the point's own elevation; all or nothing over the wet part; an all-zero series is a fill; not above 1,000 m over the point, a project limit, and not where NWS's printed text names one; one note; absence never means no snow; not hourly, not the summary); a stored NOAA forecast starts at the hour or period that still runs (also in the summary); when another source answers for a NOAA forecast that failed or was slow, one line says that the NWS ice amounts (with MET Norway, or on an hourly forecast, also the snow amounts) are missing (not after a coverage refusal); with `source: "noaa"`, a 404 of the forecast request after the point resolved (at sea, on the Great Lakes) is an error that says NWS gave no forecast there, never "outside coverage"; `include_solar` adds a `## Solar` section with daily solar radiation (kWh/m², peak sun hours) and sunshine hours on both forecast paths (one Open-Meteo garnish request; a failure is one stated line; validation error with minutely, seasonal, compare_models, ensemble_spread); `granularity="seasonal"` gives monthly temperature and precipitation anomalies for the next several months (ECMWF SEAS5 via Open-Meteo, against the model's own climatology; global, US included, no NOAA or met.no; contract) with the current ENSO status (NOAA CPC; garnish, silent omit); `source: "noaa"` and every other forecast option set away from its default are validation errors; banner kept, no SPC line; not in the summary; on the Open-Meteo daily list the sky word (codes 0 to 3) comes from the day's mean cloud cover (20, 50, 80 %, project limit), never brighter than the sunshine allows (60, 40, 20 % of the daylight; not under 5.5 h of daylight); other codes, and a day with no mean, keep the code; `compare_models`, `ensemble_spread` and past weather do not
2. **get_current_conditions** - Current weather (every printed pressure says which one it is, here and in `get_historical_weather`: `(altimeter setting)` for NWS current and METAR `altim`, `(sea level)` for Open-Meteo, NWS history and METAR `slp`; `Sea-Level Pressure` for the NDBC buoy of the marine tool; NOAA stations in the US, Open-Meteo model data elsewhere, or worldwide METAR airport observations via `source="metar"`, searched in circles of 0.5°, 2° and 5° of arc, where a stale report costs one more circle, without a retry, for a fresh one within 100 km); `include_normals` as on `get_forecast`, on all three paths; surfaces the same life-threatening alert banner for NWS-served points (the US and its territories), gated on *location* not source (so a US `source="metar"` request gets it); `include_fire_weather` gives NOAA's published indices in the US and a server-computed Fosberg index on the Open-Meteo and METAR paths, plus, on every path, one US Drought Monitor line for a point in a US county (Census.gov county lookup at 4 dp, USDM by county code only; county-level shares of the weekly map, each category ≥ 1%, worst first, or the D1–D4 total when spread thin, four-week change; garnish, silent omit, 12 s section wait; not in the summary), and below it one NOAA CPC drought outlook line at the point (monthly and seasonal map, each part worded as a forecast with its own dates, CPC's legend words; only `outlook` is read, never a `fid_*` flag; asked only after Census names a county, two map-service requests at 2 dp, 30 s cap, a circuit breaker for each map, no retry; a gap, a failure, an old map or one with no answer 5 s after the start is "not available here", never "No drought"; no line without a drought word on either map; garnish, silent omit, 6 s section wait, absence asserts nothing; not in the summary); on every path, an automatic `## Mountain Snowpack (SNOTEL)` section from the nearest active USDA NRCS SNOTEL site within 25 km (western US and Alaska box; site list fetched whole, data by station triplet only): latest SWE with percent of median, snow depth, median peak and the median date the snow is gone, labelled as the site's measurement, shown only when there is snow or a median of snow (garnish, silent omit, 20 s section wait; not in the summary); in Singapore, on the Open-Meteo and METAR paths, an automatic `## Measured in Singapore (NEA)` section, last in the answer: WBGT with NEA's own level word (no server band), 5-minute rain, air temperature and humidity, each from the nearest station with a value within 10 km and at most 60 min old (four national data.gov.sg files, no coordinate sent, 5 s cap each, no retry; a known non-`sg` country makes no request; country `sg` by positive test, looked up only after a reading exists; a failed file drops its one line; garnish, silent omit, 6 s section wait, absence asserts nothing; the estimated heat line above is unchanged; not in the summary); in Canada, on the Open-Meteo and METAR paths, an automatic `## Measured nearby (Environment Canada)` section, last in the answer: temperature, humidity, 10-minute wind and gust, and last-hour precipitation from one ECCC station, the nearest within 25 km whose newest hourly report has a usable temperature and is at most 90 min old, with its distance, elevation and age (one SWOB request for a box around the 2 dp point, 5 s cap, no retry; only ECCC's own `MSC` stations, some of them at airports; a value needs quality flag 100; a known non-`ca` country makes no request; country `ca` by positive test, looked up only after a reading exists; garnish, silent omit, 6 s section wait, absence asserts nothing; not in the summary); automatically adds a frostbite-risk or heat-stress (WBGT) line in extreme conditions — no parameter, gated so moderate output is unchanged; on the NOAA path, when the newest report (at most 90 min old) names rain or snow and gives no amounts, the amounts of the same station's last hourly report, at most 90 min old, each with the time its period ended; the same amounts follow the amount of a report sent between two hourly ones, which is labelled `Since the last hourly report (an hour at most)`, not `Last Hour`; an amount NWS flags `X` or `Q` is none (one more NWS request, 2 s cap, no retry; garnish, silent omit, absence asserts nothing and is never dry; also in the summary); on the same path, when `latest` and the last three reports of a station have no decoded temperature, dew point, wind or pressure and the 25 km search finds no decoded reading, those values are read from the raw text of the newest report that reads (all or nothing, same station and minute, and an older raw report must fit it; never value by value, but for the gust, and never for office stations; put into `latest` when it is the same report, so its words, clouds and amounts stay; one line says so; also in the summary); on the same path, a gust that NWS leaves out of a decoded report (`null`, flag `Z`) is read from the raw text of that report when the text's wind speed and direction agree with NWS's; the wind line says so; nothing is computed from it, and a line without a gust says nothing about gusts (also in the summary); on the same path, when NWS sends an empty list of cloud layers, the `Cloud Cover` line is read from the raw text of that same report and says so (all or nothing: every group in a known form, heights rising, amounts not falling, all copies equal; `SKC` and a height of 000 refused; remarks never read); no other line uses these clouds, so the sun wording of the heat line stays that of an unknown sky, no conditions are derived, and a missing line asserts nothing (also in the summary); in Finland, Denmark, Greenland, the Faroe Islands, Austria, Sweden, Switzerland, Germany, Slovenia, Czechia, Latvia, Belgium, the Netherlands and Norway (with Svalbard), on the Open-Meteo path only, an automatic `## Measured nearby (…)` section, last in the answer: temperature, humidity, 10-minute wind and gust, and precipitation with its own period, named by its end, with a clause in the note when it is 0, from one station of FMI, DMI, GeoSphere Austria, SMHI, MeteoSwiss, DWD, ARSO, CHMI, LVĢMC, RMI, KNMI or MET Norway, the nearest within 25 km, within 200 m of the elevation in the main answer and within 25 °C of its temperature (project limit against a broken sensor, compared unrounded in °C, off when the main answer has none; one info line when it changes the choice), at most 60 min old (Sweden, Germany, Czechia, Latvia and Norway 90), tested again after the last wait, raw values (FMI and DMI: a box around the 2 dp point, 5 s cap; GeoSphere: one national request, no coordinate, never repeated by the seam, 30 s cap, so that an answer after the section wait fills the cache for the next call; SMHI: national lists, own stations with quality G only, height 0 is none, two different entries of one newest time are no value, and the other four lists only when a station within 25 km has a current temperature; MeteoSwiss: one national file, owner by the inventory; DWD: the station list, then the files of at most two stations chosen by the main answer's elevation, joined by stamp, and its indicator 1 beside an amount that prints as 0 is said in the line; ARSO: the national file as the list only (refused under 80 stations, because the publisher serves a part while it rewrites the file; what it lacks, or a failed one, comes from the committed `src/data/arsoStations.ts`, and such a station whose file gives no reading is not asked again for an hour), then the file of at most two stations chosen by the main answer's elevation, no wind and rain from a 30-minute interval, credit `Vir: Agencija Republike Slovenije za okolje` exact; CHMI: two lists, then the file of at most two stations chosen the same way, the day in the name is that of 70 minutes ago, quality 0 and 5 only; LVĢMC: two national reads through data.gov.lv, hourly mean wind and labelled so, no gust; RMI: two national reads, the one for values always with a time filter, not validated and said so; KNMI and MET Norway through EUMETNET's MeteoGate hub: the station list of the country, the terrain heights of the ten nearest stations from Open-Meteo (named in the text as from a terrain model), then the values of at most two stations; no wind, because the hub states no period, no rain in the Netherlands, the Dutch temperature only from `PT1M` (`PT0S` is the one near the grass), a 404 for an empty window; no user coordinate to these nine; in South Tyrol (Italy; code `it` in two boxes, so places in Trentino, Belluno and Lombardy within 25 km of a station too) the province's own service: temperature and humidity only, because no period is stated for wind and rain; two reads of the whole province, no coordinate; a stamp counts only when its `CET` / `CEST` is the one in force at that instant; raw values and said so; in Germany, Slovenia, Czechia, the Netherlands and Norway a station that the 25 °C rule refuses brings in the second one, never a third; no gust from SMHI and DWD; where boxes overlap, a point with no country code is looked up first and only that country's provider is asked; a late station list starts no request for readings; no retry; a known other country makes no request; country by positive test, looked up only after a station qualifies; garnish, silent omit, 6 s section wait from the main answer, absence asserts nothing; not in the summary); in 48 more countries (table in `src/utils/wis2Observations.ts`), on the Open-Meteo path only, the same section from WIS2: the latest SYNOP report of one station from ECCC's Global Replay (one request with a box around the 2 dp point, 5 s cap, no retry, a circuit breaker of its own; core data only; the report must match the hash in its message, because BUFR has no check; publisher = resolved country by positive test; at most 120 min old, within 25 km, 200 m and 25 °C; humidity or dew point as sent, wind only as a 10-minute mean, no rain; a known other country, open sea and the US, Canadian and Singapore boxes make no request, a point with no country code in a country outside the table costs one request and, but for a border strip, no lookup; garnish, silent omit, 6 s section wait, absence asserts nothing; not in the summary); the measured and the WIS2 section share one country lookup for each answer, a failed one included
3. **get_alerts** - Weather alerts/warnings routed by country: NOAA (US; an NWS out-of-bounds refusal after a failed country lookup asks the keyed Google fallback, otherwise it is a not-covered answer; a message with the status `Test`, `Exercise`, `System` or `Draft` and no operational VTEC code is never left out: it is marked as not real, listed last and counted apart, and a list with only such messages gets no ✅; an absent or unreadable status counts as real), MSC GeoMet/ECCC (Canada; plus an ECCC marine warnings section for each marine zone within 10 km, also appended, with its own credit, to the NOAA, Google or not-covered answer of a no-country point inside 41–84° N, 141–52° W, where the lines that would contradict it are reworded; the ✅ covers public alerts only; a failed marine read is a stated line, not `isError`; a list over the display limit is sorted by type, ECCC's colour, the zone of the point, then time, the alerts that type and time alone put within the limit follow with their text, free places up to twice the limit go to those more severe than the mildest one shown, and the line for the rest and `summary` count the colours), EUMETNET MeteoAlarm (38 European countries; entries the publisher marks green are not listed or counted, nor is one marked `AllClear` that names an earlier message and ends no later than its own `sent`, one line states how many; any other `AllClear` entry is a warning, because Iceland marks all of its warnings so; an entry with a warning but no identifier, or with an unreadable CAP `status`, is counted in a not-an-all-clear line and takes the ✅ away; an event with no hazard in it (a code, `no text`, only the colour) is replaced in the heading by the warning's own `awareness_type` word; the Netherlands is read from MeteoAlarm's short Atom list and its CAP documents, because its JSON feed is 38 MB: that list leaves out warnings that start after tomorrow or have no end time, so a Dutch answer says so and never has a ✅, an unread document is counted, a list that fails or is over 3 h old is an error that names the KNMI pages, and there is no fallback; any other country reads its short list only when its JSON feed ends in a timeout or an oversize, asked 20 s after the feed and waited for at most 20 s, with the same note and never a ✅ (`listUpdated`); the full feed always wins when it arrives, any other error stands, and the list's requests stop with the last answer that waits for it; in Sweden, Switzerland, the United Kingdom, Estonia and Latvia warnings drawn over the point or within 5 km (`nearKm`), and those with no whole outline, come first, then all others, each group with the full display limit; here and in Norway those over the point, those that may apply and those beside it each have that limit too; this never gives a ✅; every error says it is not an all-clear and where to look, every answer has MeteoAlarm's link and notice, and `summary` has the times of issue), and the national CAP feeds of India (NDMA SACHET), the Philippines (PAGASA), Indonesia (BMKG), Mexico (SMN-CONAGUA), Brazil (INMET), Argentina (SMN), Thailand (TMD), Colombia (IDEAM), Saudi Arabia (NCM), New Zealand (MetService), the Solomon Islands (Solomon Islands Meteorological Service), the Turks and Caicos Islands (TCI Emergency Alerts), Botswana (Department of Meteorological Services), Belize (National Meteorological Service), Madagascar (Météo Madagascar), Nigeria (NiMet), Costa Rica (IMN), Ecuador (INAMHI), Panama (IMHPA), Paraguay (DMH-DINAC), Libya (Libyan National Meteorological Center), Qatar (Qatar Civil Aviation Authority), Bahrain (Bahrain Meteorological Directorate), Tanzania (Tanzania Meteorological Authority), Cameroon (Cameroon National Meteorology Department), Egypt (Egyptian Meteorological Authority), the Dominican Republic (INDOMET) and Algeria (Office National de la Météorologie) — matched by alert polygon where the feed publishes geometry inline (ID/MX/BR/AR/TH/CO/SA/NZ; a warning drawn within 5 km is listed in a block of its own, and takes the ✅ away; Mexican text is Spanish, verbatim; a Mexican point outside every drawing gets no ✅ while a warning is in force, and the others are listed one line each (event, severity, states as published), because SMN draws only parts of the states it names; Brazilian text is Portuguese, verbatim; Argentine text is Spanish, verbatim; Thai alerts are TMD's English feed; Colombia, Saudi Arabia and New Zealand render the English or first info variant), IN by the drawing in a separate file for each alert, and at country level when that file fails; a drawing over 2 MB, up to 12 MB, is read last, 12 s at most, never while a listed document is missing, and only places a warning over the point: when it does not cover it, the warning stays listed at country level and a line says so; a file with a damaged or misplaced shape never leaves its warning out, and that warning is always printed and takes no place in the limit (`isReread`); country-level with an explicit note otherwise (PH, SB, TC, BW, BZ, MG, NG, CR, EC, PA, PY, LY, QA, BH, TZ, CM, EG, DO and DZ always, because their drawn areas leave out places that their warnings name (those of LY, TZ, CM and EG were not measured, so not trusted), so no polygon is read and a ✅ means no warning in force in the whole country; PH, CM and EG never get a ✅ (`withholdAllClear`: a fully read, empty list prints the reason and says it is not an all-clear, because only flood advisories and cyclone warnings were seen in PH's list (`scopeEmptyAnswerToFeed` too), CM ends some warnings hours before their own text does and EG sends few warnings through the feed), nor does DZ (its list could not be compared with the service's own map; it shows the English block of a three-language document, and one that ends later in another language counts as not loaded in between, `countLongerTranslation`, which India and Colombia have too), nor DO (its index holds only the 50 newest messages, almost all about floods and rain; its empty answer speaks of INDOMET's feed alone, `scopeEmptyAnswerToFeed`; warnings beyond the display limit are named by area, `nameAreasNotShown`, for DZ too; with a Google key both lists are asked together and shown, INDOMET first, because Google's coverage there is in doubt (`GOOGLE_UNCONFIRMED_COUNTRIES`), and INDOMET's failure stays an error unless Google has an alert); CR, EC, PA, PY and DO text is Spanish and LY text Arabic, verbatim; a PY warning may not name its place; the TC and BH renders omit the `**Sender:**` line; six countries are read in one feed per language, TC (English, Haitian Creole, Spanish), QA, BH and EG (English, Arabic), TZ (English, Swahili) and CM (French, English): a ✅ needs every feed, a failed one is named and is not `isError` unless all fail; in TC and BH a translation is one headline line under its original when onset, expiry and severity agree, else an entry of its own; in QA, TZ, CM and EG every message is an entry of its own, because equal times there do not prove one warning (`matchTranslations`, set only after a replay of that publisher's history); TC, BW, BZ, MG, NG, CR, EC, PA, PY, LY, QA, BH, TZ, CM, EG and DO print the description at `standard` too, because their area line can be vague or wrong; an NG, SB, TH, TZ, CM, EG, DO or DZ warning whose expiry is not after its issue time counts as not loaded for 24 h, for the whole country, never a ✅; on every feed a warning with an unreadable `status` counts as not loaded while it would be in force, and so does a message marked `AllClear` that names no earlier message (one that names one is an end: hidden, not counted); here and on MeteoAlarm an expiry that names no certain moment never ends a warning) — and JMA (Japan), matched to the point by class10 warning area from a committed geometry artifact, with the Japanese name verbatim and an English gloss where known; and Malaysia (MET Malaysia's national list on data.gov.my, no CAP): contract, country level, never a ✅ and never a word on whether a warning is for the point, because the areas stand in free text; an end at midnight counts to the end of that day; a bulletin that is over, a termination, the cyclone status and each doubt have a line at every `detail`; between two periods of one bulletin the next start is printed; a bulletin counts as ended only in the one recorded form: heading, English text and any Malay text or instruction are the plain termination sentence of one kind for the same states, from closed lists; a period that is over while the text gives a later end is named in place of the next start; a later "until" in the text keeps a warning and is named; a bulletin with no text or no readable issue time is a doubt; an empty list is an error; Google is never asked; also in the summary; Svalbard, Jan Mayen and the sea around them (`no`, `sj` or no country) read MET Norway's own MetAlerts list alone, matched by its drawn areas, before MeteoAlarm and never Google: never a ✅, one line for a warning around the place, a count of its own at every `detail` for one with no usable outline, cancelled (green) and test messages named apart, a `Cancel` that is not green still a warning with a mark, a list cut at 5,000 entries never "none found", a list over 3 h old or of unknown age named as such, an outline that encloses no area counted as not usable, a failed list an error result; in mainland Norway the MeteoAlarm warnings drawn over the point or within 5 km come first, with those of no usable outline, then all others; MET Norway's list is read beside it (10 s) for the warnings MeteoAlarm lacks, by identifier, with the same 5 km; the ✅ there needs both lists, and a failed, cut or old second list is one stated line, not `isError`; in mainland Norway a section `## Landslide warnings (NVE)`: NVE's own CAP messages, which MeteoAlarm's list lacks, over the point or within 5 km as blocks and all others as lines; matched here, no coordinate sent; asked from yesterday, because a warning runs to 06:59; contract, 10 s wait: a failed list or document is a stated line, not `isError`; a warning anywhere on the mainland or a failure takes the ✅ away; a duplicate in MeteoAlarm's list is marked, never removed; also in the summary; in mainland Norway and Svalbard an automatic `## Avalanche danger (NVE)` section: NVE's published level per day (today and two more) for the region that holds the point, found here, so NVE gets a region number and dates, never a coordinate; each problem has its slope directions and heights at `standard` and `full`, decoded from NVE's codes (metres, with feet by the server's distance unit); an unknown, contradictory or unconfirmed code (3) reads "not given here" and never drops the problem; contract, 10 s wait: no rating, not rated daily, outside all regions and not read are four different texts, each "not an all-clear", level 0 is never shown as a level, and a failure is a stated line, not `isError`; a published level (level 1 too) or any day that could not be read takes the mainland ✅ away, and nothing there adds one; also in the summary; in Switzerland an automatic `## Avalanche danger (SLF)` section: SLF's published level, or two for one day with the higher first, for the warning region that holds the point, with its validity in Swiss time and SLF's own sentence on slopes and heights (one national CAAML file, no coordinate sent; contract, 10 s wait beside MeteoAlarm, no retry): no level for the region, no bulletin in force, outside all regions, "no snow" / "no rating" and not read are five different texts, each "not an all-clear"; a bulletin that is over or not begun by the clock is a stated line in every state that has a validity, never "in force"; a broken outline of any region makes every place without a level "not read"; a failure is a stated line, not `isError`; with two levels of which one cannot be read, or on an edge beside a region that cannot be read, the top line says so too; a published level (level 1 too) or a failure takes the ✅ away, and nothing there adds one; a MeteoAlarm failure still fails the call; also in the summary; in Austria and the Italian Alps an automatic `## Avalanche danger (…)` section from the state's own service (Tyrol, Carinthia, Salzburg, Styria, Upper and Lower Austria; in Italy South Tyrol, Trentino and AINEVA's Piedmont, Aosta Valley, Lombardy, Veneto and Friuli Venezia Giulia; Vorarlberg is not read and the answer says so): every published level, the highest first, with height and time of day, for the region that holds the point, found in committed EAWS outlines (one file per service, two on an edge, no coordinate sent; of two regions with the same highest level the one that covers more metres is shown and a line names the other; on an edge the level in force goes first, and a higher one that is over or not begun is named beside it, in the top line too; contract, 6 s wait beside MeteoAlarm, no retry): no level for the region, bulletin not begun or over (shown for 48 h with a line), outside all regions, "no snow" / "no rating", not read and Vorarlberg are different texts, each "not an all-clear"; a file not read whole, or one that names a region the outlines lack, makes an unlisted region "not read"; a published level (level 1 too), a failure, Vorarlberg or a bulletin not in force (not begun, or ended less than 14 days ago) takes the ✅ away, and nothing there adds one; AINEVA's files are valid from midnight to midnight, so in the evening, when the latest file has not begun, today's dated file is read too (3 s cap): today's level is the answer and the next bulletin's level, chosen apart over all regions of the place, is one line; today's file not read is a stated line and takes the ✅ away, and so does a next bulletin that has a level or cannot be read; of two bulletins for one region the more cautious is shown and a line gives the other; in Italy a point in no outline takes the regions within 0.5 km, with a line that says so; elsewhere in Italy, Marche included, one line says that no service is read there and names Meteomont, and the ✅ stays; a MeteoAlarm failure still fails the call; also in the summary; when MeteoAlarm itself fails, NVE's flood warnings are read too (`## Flood warnings (NVE)`, the landslide service with `hazard: 'flood'`, never asked otherwise, 10 s from the failure), and a warning in force on or near the mainland in MET Norway's list, or a flood or landslide warning of NVE anywhere in Norway, makes an answer, not `isError`, never a ✅, with the failure first; with none the error stands; Malta never gets a ✅ from MeteoAlarm (no list seen with a warning); for a point in Great Britain, below the MeteoAlarm answer, the Environment Agency's flood warnings and alerts in force for flood areas within 1 km (England only, as matched by EA, times as published; a failed fetch is one not-an-all-clear line, not an error result; a MeteoAlarm failure still fails the call); elsewhere the optional keyed Google Weather fallback (`GOOGLE_WEATHER_API_KEY`; a point whose country is not known gets no ✅ from Google and is told the national services were not checked; nor does the Dominican Republic, where Google is asked beside INDOMET) or a clean not-covered message; `detail` output control; at `summary` a `By hazard` line names the listed warnings (ten at most, most severe first) for MeteoAlarm, MET Norway, national CAP, Canada and Japan; a name there never formats or imitates anything outside itself, and the line is never in a note, so it has no say in the summary's choice; every answer that says a place is not covered links the WMO's map of warnings and says that an empty map is not an all-clear, and no answer for which a source was read has that link
4. **get_historical_weather** - Historical data 1940-present (Open-Meteo archive, global; NOAA for recent US dates); for US points and ranges up to 7 report days from 2011-10-01, an automatic section of nearby NOAA SPC preliminary storm reports (25 mi, per-day failure and not-published lines, never an implied all-clear; a report day ends at 12:00 UTC on the next date, so the file of the day before the first date is read too, for the reports whose local date is in the range only: 8 files at most, a block of its own only when it has a report or could not be read whole; a report from the night names its local date, and an empty day whose night stands in the block above speaks for the hours from 12:00 UTC on alone); an automatic heating / cooling degree-day totals line on the Open-Meteo archive output (base 65°F / 18°C, (high + low) / 2, rounded once, N-of-M usable days); for US points (states and Puerto Rico) an automatic official daily station record from RCC ACIS (nearest station within 25 km covering 80 % of the days, temperature stations first, else a precipitation-only one; rows up to 31 days, totals always; `missing` and `trace` as words; a station that is read during the day has a line with the hour, because a high from a morning reading is most often that of the day before the date; values and dates as reported; garnish, silent omit) after the storm reports, on both paths; in Sweden an automatic `## Measured by SMHI stations (Sweden)` section, last in the answer: SMHI's measured daily high and low from one station and precipitation from its own nearest, through yesterday UTC (SMHI-owned stations only, at most two tried per product within 25 km, 80 % of the due days; the file's own position table gives the place; high and low to 18:00 UTC, precipitation from 06:00 UTC, as the file states; `†` is SMHI's own yellow mark, on almost every recent temperature; `no value` as words; rows up to 31 days, totals always, whole range whatever `limit` is; no coordinate sent, station numbers only, one request at a time, 6 s cap each, no retry; a known non-`se` country makes no request; country `se` by positive test, looked up only after a station is in reach; a failed file drops its product, a failed low only its column; garnish, silent omit, 12 s section wait, absence asserts nothing; never called a record or a normal); in Switzerland an automatic `## Measured by MeteoSwiss stations (Switzerland)` section, last in the answer: MeteoSwiss's measured daily high and low from one station and precipitation from its own nearest, through yesterday UTC (MeteoSwiss-owned automatic stations only, within 25 km and within 200 m of the elevation in the main answer, the cut to two tries per product after both limits, 80 % of the due days; high and low 00:00 to 24:00 UTC, precipitation from 06:00 UTC; fixed notes for values from the last 62 days, for a range that starts before this year (the list gives only a station's present place) and for one that starts before 1981 (measured by hand); `no value` as words; rows up to 31 days, totals always, whole range whatever `limit` is; from 1 January until MeteoSwiss rewrites its history files the year before is in no file, so a range in it has no section; no coordinate sent, station codes only, one request at a time, 6 s cap each, no retry; a known non-`ch` country makes no request; country `ch` by positive test, looked up only after a station is within 25 km; the lists and the country start beside the main lookup, the files wait for its elevation, and no elevation means no section; a failed list ends the section, a failed file, a 403 or 404 included, its product; garnish, silent omit, 12 s wait from the main answer, absence asserts nothing; never called a record or a normal); in Germany an automatic `## Measured by DWD stations (Germany)` section, last in the answer: DWD's measured daily high and low from one station and precipitation from its own nearest, through yesterday UTC (within 25 km and within 200 m of the elevation in the main answer, both tested again with the station's place in the days shown, at most three tried per product because some listed stations measure only wind or have no file, 80 % of the due days; a range that starts at most 490 days ago reads the `recent` file alone; in an older one the checked `historical` file holds on a day of both files and a line names the first day from `recent`; hours read from the file per station and year, both named with the date when they changed in the range, an unknown form said; `trace` and `no value` as words; rows up to 31 days, totals always; the weeks before DWD's yearly rewrite in June can lack some days of January; no coordinate sent, station numbers only, one request at a time, 8 at most, 6 s cap each, no retry); in Austria an automatic `## Measured by GeoSphere Austria stations` section on the same limits: one request for up to four stations and both products (station numbers and dates sent, 30 s cap, never repeated by the seam, 240 an hour shared with the current readings; joined series never used; a line for ranges that start before 2003 and one for values not checked by hand); for both: a known other country makes no request, country by positive test **before** the station list, one lookup shared, garnish, silent omit, 12 s wait from the main answer, absence asserts nothing; never called a record or a normal; in Belgium and Czechia, on the same runner and limits (one shared country lookup), automatic `## Measured by RMI stations (Belgium)` and `## Measured by CHMI stations (Czechia)` sections, last in the answer: RMI: the station list and one national request with 14 days added on each side, dates only, from 2000-02-27, all values 00:00 to 24:00 UTC, unvalidated values said so, a run of 7 or more exact zeros while 9 other stations had rain on 5 of the days is `no value` (project limit); CHMI: three national lists, then at most 8 station files one at a time (CSV for past years, one JSON per month of this year; more needed means no section), two stations per product, precipitation from the high/low station beyond three months, high and low to 20:00 UTC, precipitation from 06:00 UTC, `†` is estimated by CHMI, a month file's 404 is `no value`, for last month's file until the 7th only after its other folder was asked too; no coordinate sent; garnish, silent omit, absence asserts nothing; in Finland and Åland an automatic `## Measured by FMI stations (Finland)` section on the same limits: the national day of the range's last due day and the newest one as station lists (a fixed country box), then one request for up to four stations per product; only stations in the newest day are asked for, because FMI refuses a request with one unknown number; `-1` is none only beside a usable temperature, `0` is a trace, rain-only stations are never used, a line for marks before 1958-07-01; no coordinate sent, 10 s and 6 s caps, no retry; country by positive test before the list, one lookup shared with the Swedish section; garnish, silent omit, 12 s wait, absence asserts nothing; never called a record or a normal; in Denmark and Greenland an automatic `## Measured by DMI stations (…)` section on the same runner and limits: a daily value only when the station's own hourly values cover every hour of DMI's day and give the same number, because DMI does not mark its estimates (three stations per product, 7 requests as a rule, 15 at most, 6 s cap each; Danish local day, Greenland 06:00 to 06:00 UTC; the Faroe Islands have none, by box and code, because DMI's stated hours do not fit its data there); in Slovenia an automatic `## Measured by ARSO stations (Slovenia)` section (the undocumented archive of ARSO's website, credit `Vir: Agencija Republike Slovenije za okolje` exact; two stations per request, four per product, 5 requests at most; high and low to about 20:00 UTC, precipitation to 06:00 UTC; an observer's station before an automatic one at the same place; no trace mark); for both: no coordinate sent, no retry, garnish, silent omit, 12 s wait, absence asserts nothing; never called a record or a normal; in Estonia an automatic `## Measured by Estonian Environment Agency stations (Estonia)` section on the same runner and limits: the station list, then one request per product and station, three stations per product, 7 reads at most; ranges from 2009-05-01 only, because precipitation covered 06:00 to 06:00 UTC before; all values 18:00 to 18:00 UTC, measured against the hourly table; of two values for one day the later publication counts; no trace mark; in Canada an automatic `## Measured at climate stations (Environment Canada)` section on the same runner and limits: ECCC's national station list, then one request per station with all three values (four stations per product, 9 reads at most, 10 s cap each); the area is boxes that hold no US land, so a point without a country code in the US or close to the border sends nothing, and a place that brings the code `ca` itself is tested against one wide box (`boxWithCode`), with no lookup; hours stated only for automatic and aviation stations on days that their hourly record covers (06:00 to 06:00 UTC since 1961-07-01); amounts with the flags `C`, `L`, `A` and `F` are `no value` and counted; no precipitation from automatic aviation stations; a station number that the list has twice is never used; in Japan an automatic `## Measured by JMA stations (Japan)` section on the same runner and limits: JMA's HTML month pages, read by their headers, six at most and one a second; a page counts only when its breadcrumb and every day link name the station, its kind and the month asked for; a range within three calendar months up to yesterday, main stations from 1991, AMeDAS from 2010; Japan's calendar day, only days that were over in Japan when the request started; station list in the code, a station in reach tested before the country lookup; `†` is a value with a few readings missing; a zero at an AMeDAS station can be a trace and the text says so; for all three: no coordinate sent, no retry, garnish, silent omit, 12 s wait, absence asserts nothing; never called a record or a normal; in England, when the range includes today or yesterday, an automatic `## Measured rain nearby (Environment Agency, England)` section, last in the answer: rain in the 24 hours up to the newest reading (at most 6 h old) at one gauge within 10 km, at most three tried, 90 % of the quarter-hours needed, a missing one never counted as dry, and the text says that it is not the total for the dates asked for; national list, no coordinate sent, gauge numbers only; country `gb` by positive test; 30 s cap for each request, one circuit breaker for the rain readers alone, no retry; garnish, silent omit, 6 s section wait in all (after it, at most the readings request of the gauge at hand, which fills the cache for the next call), absence asserts nothing
5. **get_weather_summary** - One-call overview: current + forecast + alerts (+ optional air quality, lightning); renders the life-threatening alert banner **once**, above its own header, never once per section; its sections run at the same time, share overlapping NWS point and station lookups and are joined in the order of `include`; an alerts read that failed, that lacks a part (a language edition, a second agency's list, documents not reached) or that followed a failed country lookup is tried again later in the same call, when the sections before it would have ended in a row or when the hanging request is over, never with less than 5 s left (a refused or empty document once only, and not on Indonesia's and Argentina's feeds); one answer is shown, never a mix (two exceptions, one marked: in the six countries with one feed per language, the warnings that a feed gave to an earlier try of the same call and that are still in force stand in a block of their own at the end when that feed then fails, and such an answer is shown only when it prints every live warning that the choice without the block prints; never a ✅, never in `get_alerts`; and one with no mark: a national warning whose document an earlier try of the same call read and the newest one could not, while its list still names it with the same date and link, is shown as usual, only when the answer gains a warning for the place by it and still prints every live warning that it printed without it; every end read in the call, and the clock at the choice, can still take it away, and it never moves the choice between the tries; when one kept document would take a printed warning away, each is judged alone and only the harmless ones are added, 25 at most, the most severe first, the others stay counted (`withSomeKept`)), and the choice (`src/utils/unreadParts.ts`) never prefers an earlier answer that hides a later one's warning; the choice by v1.127.0's rule is kept beside it, and another answer is shown only when it has every warning of that choice that has not certainly ended, with the same printed fields and outline (`nextChoice`); a source added since (`isAddition`: SLF and the avalanche services of Austria and Italy; one that failed is a reason to ask again, one left at the end of its wait is not, `additionBusy`) can cause another try but has no say in that choice, so its level never costs a warning; in Norway NVE's level gives way only to an answer that has every live warning of the chosen one and one more for the point (over it, within 5 km or of unknown place) that no later try showed to be over, and never to an older level or to the days from before midnight (`withLostWarning`); so an alert source that stalls can make the summary take about 30 s, one that never answers 55 s, and a rare loss when a source fails more than once is stated in the answer; a MeteoAlarm warning that only another try of the call had is named in one block after the choice (`withOtherReads`: five at most, never called active, directly above a ✅), and nothing is merged; a NOAA forecast that times out hands over to MET Norway (`get_forecast` is unchanged)
6. **check_service_status** - Reachability check for NOAA and Open-Meteo — each probe reads its own HTTP status, so a rate limit, an error answer, an empty answer and no answer render apart, and a no-answer on both points at the local network first; names the upstreams it does not probe; cache performance metrics
7. **search_location** - Location search/geocoding (Nominatim/OSM)
8. **get_air_quality** - AQI + pollutants (Open-Meteo, global); in Europe a line under PM10 gives its wildfire part (`pm10_wildfires`, CAMS model, shown when it prints above 0 and is not more than PM10, also in the summary; no line says nothing about smoke), the name requested only in the CAMS Europe box, so the request elsewhere is unchanged; pollen keyless in Europe (CAMS grains/m³), worldwide as a Universal Pollen Index with the optional `GOOGLE_POLLEN_API_KEY`; near a Canadian AQHI community (nearest within 25 km, country `ca`), an automatic `## Air Quality Health Index (Canada)` section between the primary index and UV: ECCC's observed AQHI and its public period forecast (once the local day has turned since the issue, the issue line says from which day the names count and what today is) (Québec and parts of the North publish no observation and say so; an observation over 3 h or a forecast over 24 h old is stated as such; garnish, silent omit, 6 s section wait; not in the summary); in Singapore, an automatic `## Air Quality Measured in Singapore (NEA)` section in the same place: NEA's 24-hour PSI with its own word and the one-hour PM2.5 with none, for all five regions (no region is chosen for the point, and the PSI is never shown as an AQI), at most 2 h old (two national data.gov.sg files, no coordinate sent, 5 s cap each, no retry; a known non-`sg` country makes no request; country `sg` by positive test, looked up only after a reading exists; a failed file drops its column; garnish, silent omit, 6 s section wait, absence asserts nothing; not in the summary); in the contiguous US, Alaska and Hawaii, an automatic `## Smoke Forecast Near the Ground (NOAA model)` section before UV: RAP model smoke about 8 m above the ground, now and the highest hour per local day (three at most), shown only from 5 μg/m³ (project limit), from a run at most 30 h old (one NWS map-service request at 2 dp, 5 s cap, no retry; a known non-`us` country makes no request; a 0 can also mean outside the grid, so it is never printed; no band, no advice; garnish, silent omit, 6 s section wait, absence asserts nothing and is never clean air; not in the summary)
9. **get_marine_conditions** - Wave height, swell, currents (Open-Meteo, global); on the NOAA path the wave period is NWS's primary period (main waves, not the mean), and the note that the water may be distant is left out only when `/points` says `marine`; with `forecast`, the first three days also list the modelled wave height range for each 6 local hours, from midnight (same request; a block with any missing hour reads `not known (hours missing)`, a day with no complete block has no list; one caveat after the last list, no sea-state word and no verdict on when to go; not on the NOAA path, which has no daily forecast); at US beaches, on both paths, an automatic **Rip current risk** block above the sea-state block: the NWS's own word (Low, Moderate, High) per named day for the point's public zone, from the office's surf zone forecast (`SRF`; 13 of 18 offices gave the word on 2026-12-21; none in Hawaii, northern and central California or the Pacific Northwest), each place of a split zone apart, the NWS rip current headline verbatim above the days, the caveat always with the word (no band, score or advice of ours; an unreadable day is dropped, an unreadable headline drops the block; expiry and 30 h age limits; a marine point has none, some points on the sand included; no retry; garnish, silent omit, 6 s section wait, absence asserts nothing and is never a low risk; not in the summary); near US coasts and the Great Lakes an automatic observed section — CO-OPS tide predictions, water level and observed water temperature (25 km; the nearest station with an active sensor), the nearest NDBC buoy (50 km), each part stating its own failure; for a point in the IMOS request box (8–48°S, 108–160°E) an automatic `### Wave buoy (Australia)` part, last in the observed section: the nearest IMOS/AODN wave buoy within 50 km whose newest reading has a height and is at most 6 h old (stale over 3 h), with operator and age (one national request, no coordinate sent, 30 s request cap, 20 s section wait (the request goes on for the next call), no retry; Bureau of Meteorology buoys dropped; a failure is one stated line, no buoy in range is silent, and it has no say in the NOAA coverage line); worldwide, an automatic modelled section below it — sea surface temperature and the next 48 hours of high and low tide as hour windows (Open-Meteo Marine, against global mean sea level, not for navigation; tide list omitted where the CO-OPS list renders; garnish, silent omit, 12 s section wait)
10. **get_weather_imagery** - Radar/precipitation imagery (RainViewer, global) and GOES and Himawari-9 satellite imagery (NASA GIBS); `composite: true` returns a finished radar map over a NASA GIBS base map, or the latest GOES GeoColor scan (Americas, eastern Pacific) or Himawari-9 clean infrared scan (East Asia, Australia, western Pacific) (a no-coverage note elsewhere), as an MCP image block
11. **get_lightning_activity** - Real-time lightning detection (Blitzortung.org, global); after 30 minutes of watching with no usable strike of the last 30 minutes from any watched tile (by the strike's own time and by its arrival on the monotonic clock), a safe level reads ⚪ UNKNOWN (NO RECENT DATA), never SAFE, because a quiet sky and a silent feed look the same; ELEVATED and above, the first 30 minutes and outages are unchanged; when only a part of the window was watched, the strike rate is that of the watched minutes, and it feeds `Active Thunderstorm` only, never the level
12. **get_river_conditions** - NOAA NWPS gauges in the US (gauges in the radius that cannot be read are counted in one not-an-all-clear line, and such an answer has no ✅; gauges beyond the display limit that NOAA gives a category of ACTION or higher, now or in the forecast, are named above the blocks, the worst first, 5, or 10 at `full`, the rest counted; an unreadable or unknown category there has a line of its own, not an all-clear; stage and flow by the unit NWPS sends, never by position: about 1 % of the gauges send flow first; flood levels compared stage with stage and flow with flow, and a series or point that cannot be compared says that is not an all-clear; passed forecast points are counted, with the highest flood mark among them; a forecast point with a value and a time that cannot be used is counted at every `detail`, with its highest flood level, and the ✅ goes when that level is a flood level or not known; at `full`, points of a stage-first series with a flow and no stage are counted too, with the level of the flow; a reading over 6 h old has its age, keeps its category and never has a ✅; a flood category that is no text is named as unreadable, never a ✅, and the service state is then not known), Environment Agency observed levels in Great Britain (stations with no river name that report a level are in a section of their own after the river gauges, each marked `water body not stated`, never as a river level; boreholes, whose river name is `Groundwater Level`, are there too, marked `not a river level` instead, and never count as river gauges; stations that the Agency lists under `Tide`, a sea or a coast are there too, never counted as river gauges, with a display limit of their own and a note that names those with no level; a river gauge with a tidal level says so and is never compared with a typical range, and so does one that the Agency classes as coastal; a station with no river name whose level the Agency marks as tidal is in that section too, with a limit of its own, never a record that is a difference between two gauges; a lake or reservoir is counted with the river gauges and its block says what it is), ECCC hydrometric station readings in Canada (level and discharge, unbanded: ECCC publishes no flood thresholds), Open-Meteo Flood/GloFAS modeled discharge elsewhere (the cell with the highest 31-day mean; under 0.1 m³/s the highest value from today on decides; a sharp rise in another cell is one line, never a flood level); `source` override, no cross-fallback; in Germany on `auto`, below the complete model answer, an automatic `## Measured River Gauges (Germany)` section (WSV PEGELONLINE, federal waterways only): the nearest gauge with a current reading on each of the nearest 3 waterways (6 at `full`) within a fixed 25 km, with level, discharge and water temperature, each with its own age (stale over 3 h, not shown over 24 h), an operator-noticed reading withheld with the notice verbatim; no flood level, unbanded; one request at 2 dp, country `de` by positive test; garnish, silent omit, 6 s section wait, absence asserts nothing; not on a forced source; an English river gauge whose level is compared with its typical range also has the highest level on record with its date and the year the gauge opened (nearest 5 gauges), never as a flood level; a later and higher recent level of the last year is named beside it; left out when the Agency's own numbers contradict it or its date is after today; in France (and Guadeloupe, Martinique, French Guiana, Réunion, Mayotte) on `auto`, below the complete model answer, an automatic `## Measured River Gauges (France)` section (Hub'Eau): the nearest station with a reading at most 6 h old on each of the nearest 3 rivers (6 at `full`) within 25 km, level on the station's own scale and discharge, each with its age (stale over 3 h), a reading the publisher marks doubtful withheld; no flood level, unbanded; country by positive test before any request, two requests at 2 dp, 30 s cap each, one circuit breaker for both, no retry; garnish, silent omit, 6 s section wait in all (the one readings request may still run after it and fills the cache for the next call), absence asserts nothing; not on a forced source; in Sweden on `auto`, below the complete model answer, an automatic `## Measured River Flow (Sweden)` section (SMHI, discharge only): the nearest 3 stations (6 at `full`) within 25 km with a reading at most 6 h old (stale over 3 h), each with basin, drained area and the lowest and highest value of the last hour when they print differently; SMHI does not name the river and the text says so; a newest value that SMHI marks in another way than the ones known to this server, or that is in conflict, drops the station, and so do copies of one station number that differ; one national file, no coordinate sent, 6 s cap, a circuit breaker of its own, no retry; a known non-`se` country makes no request; country `se` by positive test, looked up only after a station is in reach; no flood level, unbanded; garnish, silent omit, 6 s section wait, absence asserts nothing; not on a forced source; in Czechia on `auto`, below the complete model answer, an automatic `## Measured River Gauges (Czechia)` section (CHMI): of the stations that could be read, the nearest with a reading at most 6 h old on each of the nearest 3 rivers (6 at `full`) within 25 km (the text says that a nearer one can be missing), level on the station's own scale and discharge, each with its age (stale over 3 h) and, when it differs, the range of the hour (no value over 6 h old in it); the forecast series in the same file are never read; a value marked as influenced is not shown; national list, then one file per station, at most two rounds, no coordinate sent, 5 s cap each, a circuit breaker of its own, no retry; country `cz` by positive test before the files, one lookup shared with the German section; no flood degree, unbanded; garnish, silent omit, 6 s section wait, absence asserts nothing; not on a forced source; in Switzerland and Latvia on `auto`, below the complete model answer, an automatic section from one shared module: `## Measured Rivers and Lakes (Switzerland)` (FOEN: 10-minute mean discharge, or, for lakes only, the level above sea level: a lake by the name FOEN gives the water, never because discharge rows are missing, since the levels of some river stations are not those on FOEN's own pages; no range of the hour when two values of one time differ; the nearest station on each of the nearest 3 waters, 6 at `full`; national list, then one request with the numbers of at most 12 stations, the same at every detail, sent only after the country is known; 15 s cap each; often slower than the section wait, so a first call can have no section and the next one has it; `data_live` is never read, because it mixes l/s and m³/s and names no unit) and `## Measured Water Levels (Latvia)` (LVĢMC: hourly mean level on the station's own scale, the nearest 3 stations, 6 at `full`; no river is named and the text says so; two national reads, 5 s cap each); within 25 km, at most 6 h old (stale over 3 h), no coordinate sent, a circuit breaker each, no retry; country by positive test, looked up only after a station is in reach; no flood level, unbanded; garnish, silent omit, 6 s section wait, absence asserts nothing; not on a forced source
13. **get_wildfire_info** - NIFC named incidents in the US, NASA FIRMS satellite heat detections elsewhere; in the US two NIFC lists are read together, the mapped outlines and the incident locations, so a fire with no outline is shown too (10 acres or more by name and in the safety tier, smaller or unsized ones as one count; a fire with no containment figure, over 30 days old and under 1,000 acres, sets no tier but is always named, and never gives an all-contained text; contract: an outline with no usable place takes the nearest reported point of its IRWIN id inside the radius, but for one that stays at 100 %, which keeps its line that the distance is unknown; an outline takes the lower containment of the two lists; a failed incident list is one stated not-an-all-clear line, never cached, not `isError`, and the ✅ needs both lists complete and empty in range); `source` override, no cross-fallback; below a successful FIRMS answer, for a point in the EFFIS box (25–72°N, 25°W–50°E), an automatic `## Fire Danger Forecast (EFFIS)` section: Fire Weather Index and EFFIS's own class for today and the next two local days (ECMWF forecast, one request per day at 2 dp, 5 s cap each); a masked cell is stated as no value with no cause given; garnish, silent omit, absence is never an all-clear; not under a failed FIRMS answer, not in the summary
14. **save_location** / 15. **list_saved_locations** / 16. **get_saved_location** / 17. **remove_saved_location** - Saved-location management
18. **get_aviation_weather** - Aviation weather for an ICAO `station` or a location (never both): SIGMETs and G-AIRMETs whose area contains the point (a SIGMET that is issued and starts later is listed apart, never as valid now), the TAF (own or nearest, raw + decoded by field name), the TAF airport's raw METAR, PIREPs within 100 nm / 3 h; aviation units and Zulu times whatever the unit settings; hazards are contract (a failed, empty, oversize, cycle-changing or untestable feed is never "none"), METAR and PIREPs garnish; G-AIRMETs contiguous US only; `full`/`all` presets; not reached by `get_weather_summary`
19. **get_space_weather** - NOAA SWPC space weather at a location: planetary Kp for the current 3-hour period (observed or estimated; an ended or missing period is stated, never quiet) with NOAA's published G, R (radio blackout) and S (solar radiation storm) scales, the SWPC watches and warnings in effect (computed per call from the message log; an unreadable watch or warning is named, never "none in effect"; a warning issued and not started yet is in its own list, never in effect; alerts and summaries of the last 24 h), a max-Kp line for the rest of the current UTC day (missing periods stated, never quiet) and an outlook per later UTC day (one with missing periods as `at least Kp …` with the count, one with none before a later row stated; the single period that ends every file only at storm level) with NOAA's forecast G scale and its R1-R2 / R3+ / S1+ probabilities, and the OVATION probability of aurora overhead at the nearest 1° cell with a local darkness line (Sun below −12°); four global files, no coordinate sent, never retried; four independent sections, each failure a "not an all-clear" line, `isError` only when all four files fail; within 5° of the equator a line under a number above 0 says that it is no sign of aurora; no visibility verdict, cloud cover excluded; UTC times; `full`/`all` presets (aliases `space_weather`, `aurora`, `kp`); not reached by `get_weather_summary`
20. **get_agricultural_weather** - Agricultural weather for the next 7 days at a point (DWD ICON via Open-Meteo, modelled for the grid cell, contract: a failed or unreadable forecast is an error result): daily GDD, ET0 and precipitation, daily mean soil temperature at four depths and soil moisture in five layers (a mean needs 24 distinct hours, none repeated, for the local date); `crop` (corn/soybean base 10 °C capped 30 °C, modified method; wheat 0 °C; cotton 15.6 °C; none → 10 °C; disclosed as project heuristics) or `base_temperature` (replaces the crop, no cap, −20…40 °C); `start_date` (UTC today − 366 … + 1, checked before any request) adds a season-to-date GDD total from the Open-Meteo archive through the day before the forecast's first date, or the forecast days only when it is not before that date; a failed season part is one fixed line, never `isError`; a grid cell whose soil moisture is all 0 in every layer gets one water-or-ice line instead of the soil tables; takes `units`, `temperature_unit` and `precipitation_unit` only, another unit option is ignored; `full`/`all` presets (aliases `agriculture`, `agricultural_weather`, `farm`, `soil`, `gdd`); not reached by `get_weather_summary`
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
7. **Documentation:** `CHANGELOG.md` `[Unreleased]`, `docs/TOOLS.md`, the page of the topic (`docs/FEATURES.md`, `docs/COVERAGE.md`, `docs/DATA_SOURCES.md` or `docs/CONFIGURATION.md`), `README.md` only for a new tool, a main limit or a licence credit (npm shows its first 64 KB, so it stays short), `.devdocs/ROADMAP.md` status row, a `docs/ARCHITECTURE.md` row for each new module; this file only if architecture or a convention changed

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
`src/server/weatherServer.ts` logs `argKeys` (declared names only) and `extraArgCount`, never `args`; an unknown tool is `unknown`. The saved `name` is the geocoder's full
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
- **A clock time that the server formats follows the 12-hour or 24-hour setting; a time printed as published does not.** US alert times and the end in the alert banner take `timeFormat`. `get_alerts` has no unit parameters, so it uses the server's setting; `get_weather_summary` passes the clock of its call as a trailing argument, never through `args`.
- **One render path per release.** A new computed feature ships on one path (NOAA or Open-Meteo or METAR) and the others get an honest "not available on this source" note; don't spread a half-verified computation across paths.
- **Nothing the caller can't use the regression of:** the `source` parameter (`auto`/`noaa`/`openmeteo`/`metar`/`nifc`/`firms`) never cross-falls-back between authorities that answer *different questions* (gauge vs model, station vs model, incident vs hotspot). An out-of-coverage forced source gets a coverage disclosure, not a fabricated all-clear.

### Garnish vs contract

- **Garnish** (records, normals, composited images, pollen, fire-weather dryness lines): wrapped in one try/catch, degrades silently to "no section" or a one-line note; **no retries** (must not add latency on failure; the seam's one repeat on a closed reused connection is not a retry of the service); plain `Error`s. The only garnish failure that *must* surface is a **rejected API key** — silence would hide a misconfiguration from someone who deliberately configured one. All four keys do: Google Pollen and FIRMS by their own classes, Google Weather, and `NCEI_API_TOKEN` (`NceiTokenRejectedError`, a note under the normals; CDO answers a refused token with HTTP **400**, not 401/403). A circuit breaker (`src/utils/circuitBreaker.ts`) is for a garnish product only, one per product and never per host; a contract source never has one, because a request it skips would be a silent gap.
- **Contract** (alerts, model comparison, ensemble spread, river/wildfire routing): failures **propagate** with the service's fixed sanitized message. A fabricated "✅ no alerts" from a failed fetch is a dangerous lie on safety data. Incompatible flag combinations are **validation errors thrown before any request**, never a silent downgrade to a different answer.
- **A positive-assertion-only element may fail silently; nothing that claims coverage may.** The critical-alert banner (`src/utils/criticalAlert.ts` for the gate and copy, `src/handlers/criticalAlertBanner.ts` for the one fetch) omits itself on any failure with a single `securityEvent` warn (or the service's own warn, when the service already logged that failure — `src/utils/loggedFailure.ts`) and no retry — safe *only* because its absence asserts nothing. The moment a description, schema or doc says these tools "check for alerts", absence becomes an implied all-clear and the posture is no longer defensible. Keep the failure posture in one module rather than at each render site.
- **A render that replaces the whole answer with an error block is an error result and carries `isError: true`; a note, caveat or disclosure on an answer is not.** The render returns whether its catch fired, and the handler sets the flag from that (`get_wildfire_info`, `get_river_conditions` NWPS). The flag is absent, not `false`, on success. Never infer it at the dispatch by matching text (G45).
- **Distinguish "empty" from "not covered."** HTTP 200 with all-null arrays, HTTP 404 for an uncovered region, and a real empty result mean different things; render them differently (honest-empty with a coverage caveat vs "no coverage here — not an all-clear") and cache the not-covered answer (typed null sentinel) so it isn't re-probed.
- **A runtime dependency may legitimately be absent, and the server must still boot.** A dependency reached by a single tool is declared `optionalDependencies` and loaded through a **memoised, single-flight dynamic `import()` at its one call site** — never statically, because `src/server/weatherServer.ts` imports every service unconditionally above the tool gate, and the entry imports it, so a static import turns a missing package into a server that cannot start rather than one unavailable tool. Its absence is a **contract** failure: a distinct error naming the package and the remedy, never an empty result. Only the "module not found" code counts as absent — any other import failure is a real fault, propagates unchanged, and is **not** memoised, so it is retried rather than cached as an absence. The resolution must happen before any connection state is touched: an `await` between a synchronously-set in-flight guard and the check that reads it silently lets every concurrent caller past (`mqtt`, v1.25.0).

### Upstream data hygiene

- **Never trust the HTTP 200 alone.** Open-Meteo and others return 200 with all-null series for uncovered points (pollen outside Europe, flood at sea, ensemble probability). Guard with `!= null`, not `!== undefined` — JSON `null` survives `!== undefined` and then coerces to 0 in arithmetic/conversion (the v1.20.0 F1 and normals-averaging bugs). The Open-Meteo series types declare this honestly (`field?: (number | null)[]`), and so do the `current.*` and geocoding scalars (`field?: number | null`), so the compiler now enumerates the guard sites rather than certifying their absence; `finiteSampleAt` (`src/utils/finiteSample.ts`) is the shared accessor for reading one sample. `finiteOrNull`, beside it, is the result-side twin: a derived value that reaches a render goes through it, and a `null` takes the module's own "no value" path rather than a new message.
- **An NWS gridpoint marine series of all zeros is a fill value for "not forecast", not a calm sea.** An office with no wave forecast for a cell fills the series with `0` rather than leaving it empty. A `0` inside a varying series is a reading; a wave period that displays as 0.0 s is absent, because zero is physically impossible for a period. `extractNOAAMarineConditions` checks `isAllZero` (`src/utils/gridpointSeries.ts`) before the unit guard, and returns `null` with no height, so the handler answers from Open-Meteo.
- **A dead feed and a quiet region both answer with zero rows; the clock tells them apart, and on the keyless path the clock can lie.** FIRMS products are freshness-checked on every call, by clock (the flat file's `Last-Modified`, `data_availability`'s `max_date`), and a stale product is named and excluded, never merged; a missing signal fails open (`src/utils/firmsProducts.ts`). NASA re-saves a dead product's keyless files every hour, header only, so `Last-Modified` stays current. The second keyless signal is the product's `Global` file: when the regional file is empty, one ranged read of `Global` (`FIRMSService.hasGlobalDetections`) decides, and a `Global` file with no row excludes the product as no-data, named without a date. A regional file can be honestly empty (Alaska in December), so only `Global` decides. A failed check fails open.
- **A product fact lives in the module that uses it, and `src/sources/` references it.** A definition imports the radius, age limit, timeout, size limit or feed entry from its service or util. It does not repeat the number. A host or a credit that no module exports is written out, and `tests/unit/source-registry.test.ts` compares it with the code. Approval is a review decision. It says nothing about whether the upstream works today. The server does not import the registry.
- **An `&amp;` in text that is already decoded is one escape too many.** `decodeDoubledAmpersand` (`src/utils/upstreamText.ts`) undoes exactly one, in one pass, only in the fields where it was seen (MeteoAlarm `headline` and `areaDesc`), before `singleLineText`. Never run a general entity decoder there: it could write `<`, a backtick or a line break.
- **Parse CSV/JSON by field name, never by position.** Two live shapes of the same feed have differed in column order and count.
- **A pushed feed is validated before it is buffered.** The Blitzortung strike buffer holds only strikes with finite, in-range coordinates and a time no later than ingest plus 5 minutes; `parseStrike` (`src/utils/strikeBuffer.ts`) is the only way in, and latitude or longitude 0 is valid. Rejects are counted per reason and warned at most once a minute, with no topic or payload text, because a per-message warn hands the broker the stderr write rate and copies its bytes into the log.
- **A quantity whose unit the request does not set is read by the unit in the answer** (`*_units`). With a missing or unknown unit it is not printed. Open-Meteo Marine sends the ocean current in km/h by default, and it was printed as m/s until 2026-12-30 (G434). A current's direction is where the water goes, wave and wind directions are where they come from, and a speed of 0 has none (G445).
- **Verify documented shapes live before building on them.** Documented field names, enum casing, duration formats, and error codes have all been wrong upstream (Google Weather: six divergences; FIRMS Area API counts calendar UTC days while flat files are rolling 24 h). Record the verified shape in the plan doc.
- **No index from the authority is not a low risk.** Say that none is given and that this says nothing about the risk; never fill the gap from season, region or humidity.
- **Bands and categories are computed from the rounded display value** — via `displayValue` (`src/utils/displayBanding.ts`), which mirrors the render site's `toFixed` rather than `Math.round`, because the two disagree on negative halves — so the displayed number and its category can never disagree.
- **When a station publishes a value, band off the published value** (NOAA `windChill`) so the risk line never contradicts the "Feels Like" line above it; when computing, say what basis was used.
- **Heuristic bands are disclosed as project heuristics** (Fosberg categories, model-agreement bands, frostbite times, WBGT) — never presented as official ratings; mandatory inline caveats where the model's assumptions bite (WBGT full-sun).
- **A block of label lines may use single line breaks in a handler.** The dispatch passes every finished answer through `separateLines` (`src/utils/answerLines.ts`), which makes neighbouring `**Label:**` lines list items and puts an empty line between other lines, never inside a fence (G233). A test that compares dispatched text with a handler's text must apply it too.

### Keys, secrets, attribution

- **Key-in-URL services** (FIRMS, Google Pollen, Google Weather): never log or throw URLs or raw axios errors; every thrown error is a fixed pre-written string; logs carry only `{ status, code }`; unit tests assert the key appears in no thrown message and no logger argument.
- **The MQTT broker URL** (`BLITZORTUNG_MQTT_URL`) is in the same class: it can carry credentials in userinfo or the query, and `mqtt` forwards both. Never log it raw; `redactUrlForLogging` (`src/utils/logger.ts`) is the accessor, and it has no `LOG_PII` opt-in.
- **Default logs never identify a place.** No query, alias, saved name, notes or error message from a user-driven path, and no coordinate finer than 2 dp, at any level. `LOG_LEVEL` is verbosity; `LOG_PII` is identifiability; neither lifts the broker-URL redaction. See *Logging*.
- **Env vars are permanent and per-feature** — a new Google-backed feature gets its own var (key restrictions make a shared var break silently).
- **A general-purpose boolean env var reads through `parseEnvBoolean`** (`src/utils/envBoolean.ts`): `true`/`false`/`1`/`0`, trimmed, any case. The caller owns its warning channel and its default, so an unrecognized value warns and never silently means "on". Fail-closed privacy flags (`LOG_PII`, `ANALYTICS_ENABLED`) compare `=== 'true'` on purpose and do not move onto it without a separate decision.
- **Standing key policy:** no tool ever *requires* a key; a keyed feature needs a usable free tier; say plainly when a "free tier" still needs a billing account.
- **Attribution strings that a licence mandates are exact** (`Source: Includes weather data from Google`, `Source: Includes pollen data from Google`) — do not reword. Licensed alert text renders verbatim with issue times as published; the exception is a feed with `utcStampedAs` (Argentina), where each document proves the fault before its times are corrected and the answer says so. Upstream raw text rendered in a code block (TAF, METAR, SIGMET, PIREP) goes through the one fence rule, `fenceRawText` (`src/utils/upstreamText.ts`): a fence of `max(3, longest backtick run + 1)` backticks, nothing escaped or trimmed inside (G116). **Upstream text never renders as Markdown block structure:** prose goes in `fenceRawText`, and a single-line field goes through `singleLineText` (same module).
- Persist nothing from Google APIs beyond the in-memory cache (ToS).
- **Vendored third-party code lives in `src/vendor/`**, carries its upstream licence and provenance (package, version, upstream commit) in the file header, and is proven equivalent by a differential test against the upstream package, which stays a devDependency for that test alone (`ngeohash` → `tests/unit/vendor-ngeohash.test.ts`). The small zero-dependency leaf packages (`tz-lookup`, `astronomy-engine`) are pinned **exactly** in `package.json`: the lockfile does not ship, so a range is what a consumer resolves.

### Caching and concurrency

- TTLs live in `CacheConfig.ttl.*` (`src/config/cache.ts`); reuse an existing entry when the data's volatility matches rather than adding one (Google alerts reuse `alerts`), and add a named entry when you'd otherwise hardcode `Infinity`. `tests/unit/cache-ttl-wiring.test.ts` fails on a numeric, literal-only or `Infinity` TTL at a `cache.set` call in `src/` (its allowlist is empty), and pins each rewired write to its own entry; it does not see a literal passed through a `pull(cacheKey, ttlMs, …)` wrapper.
- Cache the *table*, not the per-date slice, for anything derived from a bulk pull (normals).
- Dedupe concurrent same-key pulls with a `Map<string, Promise<T>>` joined **only** through `sharedPull` (`src/utils/sharedPull.ts`), which deletes the entry when the pull settles, so a rejected pull is never cached nor left behind. `tests/unit/shared-pull-wiring.test.ts` fails on any other use of such a map (two allowlisted `.has` reads keep the joining info logs). The test scans `src/services/` only: the shared garnish reader (`src/utils/garnishJsonReader.ts`) holds its own map outside that scan, and `tests/unit/garnish-json-reader.test.ts` covers its join.
- A per-upstream rate budget is one `RequestSpacer` (`src/utils/requestSpacer.ts`) per upstream, built in the composition root and passed to every client of that upstream. It reserves each start slot synchronously before any `await` (G20) and spaces **starts**, not completions, so a slow or failed request never stalls the next. On every wake it re-checks the last *actual* start against a monotonic clock (`performance.now`) and sleeps the remainder, so overdue timers delivered together after an event-loop stall still dispatch one interval apart; the read, compare and record after each wake are one synchronous run (G20). Nominatim's is shared by `NominatimService` and `GeocodingService`'s provider, and it is per process. A client with a spacer sets `repeatOnReset: false`, because the seam's repeat would start outside the spacing.
- Every `axios.create` passes `adapter: withRequestDeadline()` (`src/utils/httpDeadline.ts`), and so does the config constant of every direct `axios.get`-style call (the radar tile fetch, `RADAR_TILE_REQUEST_CONFIG`); `tests/unit/http-deadline-wiring.test.ts` fails on either without it. Every `axios.create` (and that config constant) also sets `maxRedirects: 0` and a measured `maxContentLength` named `<SERVICE>_MAX_RESPONSE_BYTES` beside it (≥ 8× the largest answer the design sweep measured), and every mapper turns an oversize (`ERR_BAD_RESPONSE` plus a `maxContentLength` message, checked before the `response` branch) and a 3xx into fixed, non-retried text (the keyless garnish services build it through `mapRequestFailure`, `src/utils/fixedTextErrorMapper.ts`, each keeping its own status rule in its own file; met.no and the keyed services keep their own mappers); `tests/unit/http-bounds-wiring.test.ts` fails on a site without both keys. The shared garnish reader (`src/utils/garnishJsonReader.ts`) is one such site: it takes the service's `<SERVICE>_MAX_RESPONSE_BYTES` as its `maxBytes` parameter, so the limit stays in the service's own module. axios's own `timeout` is an inactivity timer, and on the follow-redirects transport it never starts behind a proxy that does not answer the `CONNECT`. The wrapper races one wall-clock deadline at the merged config's `timeout` and rejects with axios's own `ECONNABORTED` / `timeout of <N>ms exceeded`, so no error mapper changes. Its timer is ref'd (G114). The deadline also releases the proxy socket: on an `https:` request that `proxy-from-env` routes through a proxy, the wrapper passes `proxy: false` and a per-request tunnel agent (`src/utils/proxyTunnel.ts`) hooked on **its own** signal, because Node emits nothing on a request destroyed before it has a socket. `tests/integration/http-deadline-proxy.test.ts` asserts the child exits and the proxy sees the socket close. The seam also pins the native transport's agent: a non-tunnelled `maxRedirects: 0` request with no caller agent gets a shared keep-alive agent with `timeout: CONNECT_TIMEOUT_MS` (5 s), which Node replaces with axios's request timeout once the socket connects, so it cuts the connect phase only, and only on a request that has a timeout (the agent's timeout destroys nothing without axios's timeout listener); no client in `src/` uses follow-redirects and every one sets a timeout, so every non-tunnelled request gets the cut (`tests/unit/http-deadline-native-agent.test.ts`, `tests/integration/http-deadline-native-agent.test.ts`). A host that sends the wrong intermediate certificate is listed in `src/utils/missingIntermediate.ts` (one public certificate, one exact host, no added trust, never `ca` or a relaxed check) and gets an agent of its own with the same options. **The seam repeats a request once** when the server had closed the reused connection: only a GET on the seam's shared agent, only `ECONNRESET` or `EPIPE` on a reused socket with no byte of an answer read (`request.res` absent and `bytesRead` unchanged; `error.response` does not prove it), on a new connection, under the first try's timer, signal and budget, and the second result is final. A client or feed that is rationed sets `repeatOnReset: false`: both Nominatim clients, the Census geocoder, the Open-Meteo archive, both GeoSphere Austria readers, MET Malaysia's warnings, JMA's daily pages, and national CAP feeds with `requestsPerMinute` or `documentRefusalPauseMinutes`. Every request of one tool call also settles within one budget, `max(API_TIMEOUT_MS, 55 s)` from dispatch (`src/utils/toolBudget.ts`, written by the `CallToolRequestSchema` dispatch): the wrapper clamps its deadline to the remainder, and a request that starts with the budget spent rejects at once with the same `ECONNABORTED` (`timeout of 0ms exceeded`), so no mapper changes. MQTT never passes the seam, so `getLightningStrikes` reads the same budget and bounds its own waits; the shared connection keeps its own timer. Retry backoffs and `RequestSpacer` waits read it too: a backoff is taken only when a retry can still run after it (`backoffFitsToolBudget`), else the ladder ends with its real error, and a spacer wait the remainder cannot cover reserves no slot. The same rule holds for a shared request: a single-flight pull runs on a fresh budget of its own (`runWithFreshToolBudget`), so it never takes the deadline of the call that started it, and each caller waits on it for no longer than its own remainder, then gets that site's request-timeout answer (`budgetSpent`). The `get_forecast` `auto` cascade arms one ref'd timer at `METNO_BUDGET_RESERVE_MS` (8 s) before the budget ends; if NOAA or Open-Meteo has not produced its core forecast by then, MET Norway starts beside it on the same budget and the first forecast wins, and a primary failure inside those 8 s starts MET Norway (if not started) and waits on it (`src/handlers/forecastHandler.ts`); it does not allocate time across `get_weather_summary` sections. National CAP's answer at that point is the refresh's view so far (loaded warnings as copies, the rest counted unavailable), and its refresh always runs to its own 40 s.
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
targets. Both projects load `tests/setup/locale.ts`, so they give one result whatever the computer's
language. The documented test count is every declared test, `live` included, collected without running
any (`scripts/lib/collect-test-count.sh`).

Named by subject (`<feature>-handler.test.ts`, `<util>.test.ts`, `<feature>-routing.test.ts`). When a change must leave an existing path untouched, the existing test file for that path is the **lock** — it should pass unedited; if you have to edit it, the path changed.

### Testing Requirements

- **Framework:** Vitest (configured in `package.json`)
- **Coverage floors:** Seventeen files each have a per-file floor at their measured coverage, rounded down: eight measured on 2026-12-09 (`src/utils/cache.ts`, `validation.ts`, `units.ts`, `temperatureConversion.ts`, `unitFormat.ts`, `unitPreferences.ts`, `src/config/units.ts`, `src/errors/ApiError.ts`) and nine on 2026-12-24 (`src/handlers/alertsHandler.ts`, `lightningHandler.ts`, `wildfireHandler.ts`, `src/services/nationalCap.ts`, `noaa.ts`, `locationStore.ts`, `src/utils/capActiveFilter.ts`, `src/server/httpApp.ts`, `tokenVerifier.ts`) (`vitest.config.ts` `coverage.thresholds`). `npm run test:coverage` enforces them on the Node 22 CI leg. A rise is not required
- **Performance:** `npm test` takes about 20 s. Unit tests make no network connection and may write temp files. The rule is enforced: a unit test that opens a socket fails with `EUNITNET`. A test that opens a loopback server goes in `tests/integration/`, where any other connect fails with `ENONLOOPBACK`. A test that must reach a real upstream belongs in `tests/live/`
- **No Flakiness:** Unit tests must be deterministic (pin percentile methods, clustering order, time zones)

### Running Tests

```bash
npm test                    # Offline gate: unit + integration (what CI and publish run)
npm run test:live          # Live upstreams: tests/live/ only, by hand (once per /release); with no file named it runs them all
                            # LIVE_SKIP_RATIONED=true leaves out SMN Argentina and the lightning broker; other starts need a tests/live/ path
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
                               # warns and stays on. false reaches every service cache, except that a MET Norway
                               # forecast is held for 3 hours or until its `Expires`, and its warning list for 5 minutes or
                               # until a later `Expires`, 30 minutes at most, and its radar nowcast until its `Expires`, 15 minutes at most (its terms),
                               # SLF's avalanche bulletin for up to 15 minutes, FOEN's Swiss river values and station list for 10 minutes (their terms on load), and MET Malaysia's warning list for 60 seconds (its rate limit)
WEATHER_ARCHIVE_DISK_CACHE=true # Keep the Open-Meteo normals and climate-trend tables on disk in ~/.weather-mcp/archive-cache/ (default: true;
                               # read in src/config/cache.ts as `diskEnabled`); true/false/1/0, any case — anything else warns and
                               # stays on. CACHE_ENABLED=false also turns it off. Files hold 2 dp keys: the directory records places asked about
CACHE_MAX_SIZE=1000            # Max entries per cache (100-10000, default: 1000; a whole number, else warn + default);
                               # the composite-map cache is fixed at 32 entries, the storm-report cache at 64, the SMHI and MeteoSwiss station-file caches at 32 each, the two DWD station-file caches and GeoSphere Austria's daily values at 32 each, RMI's daily values, the two CHMI daily-file caches the two caches of FMI's daily values, the three of DMI's, the two of ARSO's, the Estonian and the ECCC daily values at 32 each, JMA's month pages at 64, the two national CAP document caches (Argentina's own, and the one the other feeds share) at 1000 or more each, the cache of the MeteoAlarm documents at 7600 or more, and GIBS base-map and satellite tiles above 32 KiB are not cached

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
# see "Optional API keys" in docs/CONFIGURATION.md for the standing key policy)
# NCEI_API_TOKEN=...           # Free registration — NCEI's own normals API (US normals are keyless via RCC ACIS)
# FIRMS_MAP_KEY=...            # Free registration — targeted wildfire queries, 1-5 day history
# GOOGLE_POLLEN_API_KEY=...    # NOT a free registration: needs a Google Cloud billing
                               # account (free tier 5,000 lookups/month). Adds pollen
                               # outside Europe. docs/GOOGLE_POLLEN_KEY_SETUP.md
# GOOGLE_WEATHER_API_KEY=...   # Also NOT a free registration (same billing requirement,
                               # separate key — a Pollen-restricted key will not work).
                               # Adds official alerts beyond US/Canada/Europe/India/
                               # Philippines/Indonesia/Mexico/Brazil/Argentina/Thailand/Colombia/Saudi Arabia/New Zealand/Solomon Islands/Turks and Caicos/
                               # Botswana/Belize/Madagascar/Nigeria/Costa Rica/Ecuador/Panama/
                               # Paraguay/Libya/Qatar/Bahrain/Tanzania/Cameroon/Egypt/Dominican Republic/Algeria/Japan/Malaysia.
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
- **Weather stations:** 24 hours (rarely change); an empty list 15 minutes; a damaged one is never written; the station list of an NWS office, asked for only after an empty list, 24 hours, one entry per office
- **Forecasts:** 2 hours (updated hourly); the Open-Meteo bodies behind `get_forecast`, and the marine, air-quality, agricultural (parsed) and current-conditions answers under their own TTLs, are stored whole with their time of receipt and lose ended local days at read (`src/utils/pastDays.ts`), and one with no day left is a miss; an answer that was on its way over local midnight is not stored, and neither is one whose time axis is empty, unreadable or out of order (`hasReusableTimeAxes`; agriculture's parsed answer excepted); an NWS forecast is stored whole too, and the hours and periods at its start that have ended are left out at read (`withoutEndedPeriods`)
- **MET Norway fallback forecast (`metnoForecast`):** kept 12 hours for conditional requests; fresh for the longer of 3 hours (`metnoRepeat`) and its `Expires`, 12 hours at most; with `CACHE_ENABLED=false` held for that fresh time only; ended local days are cut at read, counted from the local date in the last 200's `Date` header, with no early request
- **MET Norway radar nowcast (`metnoNowcast`):** fresh until its `Expires`, 3 minutes without one, 15 at most, with `CACHE_ENABLED=false` too; kept 30 minutes for conditional requests; steps, age and how far ahead the first step starts (15 minutes at most) tested per call; a failure is never written
- **MET Norway warning list (`metAlerts`, `metAlertsFreshMax`):** one national list under one key, kept 1 hour for conditional requests; fresh for the longer of 5 minutes (`alerts`) and its `Expires`, 30 minutes at most; with `CACHE_ENABLED=false` held for that fresh time only; a failure is never written and an older list never answers one; the groups for a point are computed per call
- **MET Malaysia warnings (`malaysiaWarningsHold`):** 5 minutes (`alerts`), never past the next certain end; 60 seconds for a list in doubt or with a bulletin that is over, and with `CACHE_ENABLED=false` too; at most three requests a minute for each process, because the forecast shares the source's limit of four; a failure is never written
- **NVE landslide warnings, and flood warnings when MeteoAlarm failed:** each list 5 minutes (`alerts`), its documents 24 hours (`capDocument`); a failure or a list with an unreadable entry is never written
- **SLF avalanche bulletin (`slfBulletin`):** 15 minutes, never past the next `endTime` or `nextUpdate` in it, with `CACHE_ENABLED=false` too (SLF's terms on load); one parsed national list under one key; 5 minutes (`alerts`) with the same limits when an entry could not be read or may have a higher level; the region and the validity are worked out per call; a failed request is never written
- **Avalanche bulletins of Austria and Italy:** 5 minutes (`alerts`), one entry per service (in the evening with AINEVA's two files), never past the next end of validity in it; not with `CACHE_ENABLED=false`; a failure, a file not read whole (cut, or with a damaged region number), one with a level that may be higher, or one whose bulletin for today could not be read is never written; region and validity are worked out per call
- **NVE avalanche regions (`avalancheRegions`):** 24 hours (the whole parsed list under one key; never written when an outline is unreadable); a region's days share `alerts` (5 minutes), keyed by region and first local date, written only when every day was read; a failure is never written
- **Current conditions:** 15 minutes (update frequency)
- **Alerts:** 5 minutes (can change rapidly); an NWS alert list with an entry that cannot be read is never written; the Environment Agency flood warning list at a point and the NWS text products (`AFD`, `HWO`, `SRF`) of an office share it, and so does a national CAP document whose index entry has no date (24 hours with one, `capDocument`; Argentina always 24); MeteoAlarm's Dutch list is kept only when every document was read and only until it is 3 hours old, and its documents are kept 24 hours by link (`capDocument`); the same holds for another country's short list, under a key of its own (`meteoalarm-list`), and the next call still asks for the full feed first
- **Historical data (range ending more than 7 days ago):** Infinity (finalized)
- **Recent historical (range ending within 7 days):** 1 hour (may be corrected; today's archive slice is model data) — chosen from the range end by `getHistoricalDataTTL`
- **NWPS gauge detail (flood-stage thresholds):** 24 hours (gauge metadata, revised ~annually)
- **NWPS gauge status (list + stage/flow series):** 30 minutes (per-refresh readings; observations are roughly hourly)
- **EA bulk latest readings:** 15 minutes (every EA gauge measure publishes on a 15-minute period)
- **EA station detail:** 24 hours (typical-range metadata and the optional coastal flag, never a reading, see GOTCHAS G7)
- **EA rain gauges:** the national list 24 hours (`stations`, metadata only); a gauge's readings 15 minutes (`eaLatestReadings`); a failure is never written
- **ECCC hydrometric station list (`ecccStations`):** 24 hours (the national active real-time list, cached whole under one key; station metadata only, never a reading, G7); 15 minutes (`ecccReading`) when `unreadableRows` is over 0, so that a corrected list is seen soon
- **ECCC latest reading per station (`ecccReading`):** 15 minutes (published at 5-minute steps but transmitted in batches)
- **ECCC AQHI community list (`aqhiStations`):** 24 hours (the whole parsed list under one key; community metadata only, never a reading)
- **ECCC AQHI latest observation (`aqhiObservation`):** 15 minutes (one reading an hour; the none-published answer shares the key)
- **ECCC AQHI latest period forecast (`aqhiForecast`):** 30 minutes (issued twice a day, plus amendments; the none-published answer shares the key)
- **GOES GeoColor and Himawari-9 tiles and satellite composites (`satelliteTiles`):** 10 minutes (the latest scan, republished about every 10 minutes; the tiles carry no freshness header)
- **Census county lookup (`countyLookup`):** 30 days (a coordinate to a county FIPS, or the not-covered null; county lines change rarely)
- **US Drought Monitor county rows (`droughtMonitor`):** 6 hours (weekly map; the key carries the UTC date)
- **NOAA CPC drought outlook maps (`cpcDroughtOutlook`):** 6 hours (one parsed map, monthly or seasonal, per 2 dp point, a gap included; validity and age tested per call; a failure is never written)
- **SNOTEL active-site list (`snotelStations`):** 24 hours (cached whole; the list changes a few times a season)
- **SNOTEL site data (`snotelData`):** 3 hours (8 daily values with medians; the latest day often lags a day; the key carries the UTC end date; a site with no data is cached as a null sentinel)
- **SEAS5 seasonal anomalies (`seasonal`):** 12 hours (the model runs monthly; the not-covered null shares the key and TTL)
- **CPC ENSO discussion page (`ensoStatus`):** 6 hours (raw page cached whole; CPC updates it monthly, on the second Thursday)
- **CPC 6-10 / 8-14 day outlooks (`cpcOutlook`):** 3 hours (the four parsed layers of one 2 dp point as one entry, written only when all four parse; CPC issues daily at about 1500 ET, and the section prints the issue date)
- **EFFIS fire danger (`effisFireDanger`):** 3 hours (one parsed day per 2 dp point and local date; `value` and `masked` only, an empty answer or a failure is never written)
- **PEGELONLINE gauges (`pegelGauges`):** 10 minutes (the parsed stations near one 2 dp point, an empty list included; ages, staleness and selection computed per call; a failure is never written)
- **Hub'Eau stations (`hubeauStations`) and readings (`hubeauReadings`):** 24 hours for the stations near one 2 dp point (metadata only), 10 minutes for the newest row per station and quantity; an empty answer is cached, a failure never; ages and selection computed per call
- **SMHI river flow (`smhiFlow`):** 10 minutes (the parsed national file under one key; age and choice computed per call; a failure is never written)
- **FOEN river and lake values (`foenRivers`):** 10 minutes, with `CACHE_ENABLED=false` too (FOEN's terms), one entry for each station, one with no rows included, so a call asks only for the stations that are missing; the station list 12 hours (`measuredStations`), 10 minutes when it has fewer than 240 stations or caching is off; age and choice per call; a failure is never written
- **LVĢMC river levels:** 10 minutes (`measuredReadings`), the station list 12 hours (`measuredStations`), 10 minutes under 80 stations
- **IMOS/AODN wave buoys (`imosWaveBuoys`):** 15 minutes (the parsed national last-7-hours rows under one key; the feed refreshes hourly; age, staleness and selection computed per call; a failure is never written)
- **NEA Singapore readings (`singaporeReadings`):** 5 minutes (each of the seven parsed national files under its own key, PSI, PM2.5 and the two-hour forecast included; age, period and selection computed per call; a failure is never written)
- **NWS smoke forecast (`smokeForecast`):** 1 hour (the parsed hours of one sector and 2 dp point, all zeros included; age, days and the display limit computed per call; a failure is never written)
- **ECCC station readings (`swobReadings`):** 10 minutes (the parsed hourly rows near one 2 dp point, an empty list included; age and selection computed per call; a failure is never written)
- **Measured station readings of FMI, DMI, GeoSphere Austria, SMHI, MeteoSwiss, DWD, ARSO, CHMI, LVĢMC, RMI, KNMI, MET Norway and South Tyrol, and the WIS2 reports of 48 countries (`measuredReadings`):** 10 minutes (the parsed readings near one 2 dp point for FMI and DMI, the whole country under one key for GeoSphere, MeteoSwiss, LVĢMC, RMI and South Tyrol and for each of SMHI's lists, each file of a station for DWD, for ARSO, KNMI and MET Norway by number and place and for CHMI by day, and each CHMI river station's file, an empty list included; age, choice, join, elevation and temperature test per call; a failure is never written)
- **DMI, GeoSphere, DWD, ARSO, CHMI, LVĢMC, RMI, KNMI, MET Norway and South Tyrol station lists, CHMI's river station list, and the terrain heights at KNMI and MET Norway stations, keyed by those stations (`measuredStations`):** 12 hours (ARSO's list when it lacks a committed station 10 minutes, South Tyrol's with fewer than 220 stations too, and one under 100 is refused; station metadata only; a list with no usable station, or one that says it is not whole, is refused; a failure is never written)
- **SMHI station lists (`smhiStations`):** 24 hours (the parsed list of one parameter; station metadata only; a failure is never written)
- **SMHI station files (`smhiRecent`, `smhiArchive`):** 1 hour for the latest-months file, 7 days for the corrected archive (one parsed file per parameter, station and period, in a cache fixed at 32 files; a 404 is cached as a null sentinel; days and place selected per call; a failure is never written)
- **MeteoSwiss station list and data inventory (`meteoSwissLists`, also read for the measured station readings):** 24 hours (each parsed list under its own key; metadata only; a failure is never written)
- **MeteoSwiss station files (`meteoSwissRecent`, `meteoSwissHistorical`):** 1 hour for this year's file, 24 hours for the earlier years, so the yearly rewrite is seen within a day (one parsed file per station and period, in a cache fixed at 32 files; a 403 or 404 is a failure, with no null sentinel; stations and days selected per call; a failure is never written)
- **DWD and GeoSphere Austria daily station lists (`measuredStations`, `measuredReadings`):** 12 hours, or 10 minutes when fewer than 1,300 stations, 1,200 files (DWD's index) or 1,050 entries (GeoSphere) are readable; a list under 700, 600 or 500 is refused; a failure is never written
- **DWD and GeoSphere Austria daily values (`stationHistoryRecent`, `stationHistoryClosed`):** 1 hour for DWD's `recent` file and for a GeoSphere range that ends in the last 183 days, 24 hours for DWD's `historical` file and an older range (each DWD period and GeoSphere in a cache fixed at 32 entries; places, days and stations chosen per call; a failure, a 404 included, is never written)
- **RMI and CHMI daily station values:** lists 12 hours (`measuredStations`; 10 minutes when entries are missing, and for CHMI's month page); RMI ranges that end in the last 60 days (an answer from the first UTC hour ends at 01:00, because it lacks yesterday) and CHMI's files of the running and last month 1 hour (`stationHistoryRecent`), the rest 24 hours (`stationHistoryClosed`); a failure or a 404 is never written
- **FMI national day and daily values (Finland):** the day 12 hours (`measuredStations`), 10 minutes when a day of the last three has under 150 highs or 135 amounts, or when an entry of any day cannot be read; the values 1 hour when the range ends in the last 60 days (`stationHistoryRecent`), else 24 hours (`stationHistoryClosed`); a failure is never written
- **JMA month pages (Japan):** 1 hour when the month ended in the last 60 days or still runs (`stationHistoryRecent`), else 24 hours (`stationHistoryClosed`), in a cache fixed at 64 pages; the key of the running month carries the date in Japan; a failure is never written
- **Estonian and Canadian (ECCC) daily station values:** lists 12 hours (`measuredStations`), 10 minutes when an entry cannot be read; values 1 hour when the range ends in the last 60 days (`stationHistoryRecent`), else 24 hours (`stationHistoryClosed`), an empty Estonian answer 10 minutes; a failure is never written
- **DMI and ARSO daily station values:** lists 12 hours (`measuredStations`), 10 minutes when an entry cannot be read; values 1 hour when the range ends in the last 60 days (`stationHistoryRecent`), else 24 hours (`stationHistoryClosed`); a failure is never written
- **MET Malaysia district forecast (`malaysiaForecast`):** 60 minutes (the parsed national list under one key; the source allows four requests a minute; the dates shown are picked per call; a failure is never written)
- **ECCC city forecasts (`cityForecast`):** 30 minutes (the parsed places near one 2 dp point, an empty list included; age, choice and days applied per call; a failure is never written)
- **SWPC OVATION aurora grid (`swpcAurora`):** 5 minutes (parsed grid cached whole; NOAA refreshes the nowcast every few minutes)
- **SWPC planetary Kp and NOAA scales (`swpcKp`, `swpcScales`):** 15 minutes (parsed files cached whole; Kp periods are 3 hours)
- **Other places of a name (`geocoding`):** Infinity, like the place lookup itself; the selection is keyed by the name, the chosen coordinates and the country code, "none" included; a failure is never written, so the next call asks again although the place is cached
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
(`formatLocationLine`/`prependLocationLine` in `src/utils/locationResolver.ts`). A named place with no readable name
shows its coordinates; only plain coordinates give no line. `get_forecast` and `get_current_conditions` put
the same line under a banner that an error carries.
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
- **Geocoding**: Uses the shared `GeocodingService` (Census.gov → Nominatim → Open-Meteo), the same lookup as `city_name`; the Nominatim leg is rate-limited to 1 req/sec; for a bare name one optional Open-Meteo request finds other towns of that name, which the answer names and nothing stores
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
  leaves the previous file intact and leaves no temp residue. The file is read through
  `readRegularFileSync` (`src/utils/regularFile.ts`), which follows a symlink but refuses anything
  that is not a regular file (a named pipe would block every tool) and a file over 16 MiB; the
  analytics salt uses it too (64 KiB). New code that reads a file in `~/.weather-mcp/` uses it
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
6. Update documentation: `docs/TOOLS.md`, `docs/ARCHITECTURE.md`, `docs/FEATURES.md`, `docs/COVERAGE.md`, `docs/DATA_SOURCES.md`, the tool table in `README.md`, `CHANGELOG.md`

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

The publish path enforces a stricter, narrower gate: `npm audit --omit=dev --audit-level=high`, in `publish.yml` and in `prepublishOnly`, with no bypass. CI runs the gate on Node 22, 24 and 26 (`engines` is `>=22.7.0`), and `./scripts/smoke-tarball.sh` (install the packed tarball into an empty project, start both entries) runs in CI and in `publish.yml` before `npm publish`, and `publish.yml` publishes the tarball it smoked. `./scripts/pack-mcpb.sh` and `./scripts/smoke-mcpb.sh` (pack the Claude Desktop bundle, unpack it and start it from its own manifest) run in CI on Node 22 and 24, and `bundle.yml` runs them again on a published release before it attaches `weather-mcp.mcpb`. Actions are pinned by SHA and npm by exact version in `publish.yml`, and the npm pin is the same in `ci.yml`, `publish.yml` and `bundle.yml`. `./scripts/smoke-image.sh IMAGE` (check a built container image: its files, user and labels, then stdio and HTTP) runs in the `image` job of `ci.yml` on amd64 and arm64, and in `publish.yml`'s `image` job on amd64 before the push; `publish.yml` then signs the pushed digest in `attest-image`. An identity token in any `publish.yml` job is a right to publish to npm, so only `attest-image` and the npm job hold one. The npm job (`publish-npm`) has no checkout and runs no build: it publishes the file that the `build` job packed and smoked, after a check of its hash, name and version. The builder image in that file is pinned by digest and Dependabot does not move it. `./scripts/check-doc-versions.sh` also fails on a `src/` directory with no row in the `docs/ARCHITECTURE.md` map, on a module in an enumerated directory that the map does not name (`types/` and `analytics/` are excluded), and on a committed home path (only `/home/you/`, `/home/user/` and the image's `/home/node/` pass).

`.github/workflows/source-health.yml` is scheduled four times an hour on `main` and checks the weather sources that are due. It holds only `contents: read` and `actions: read`, publishes nothing, and writes only its own history artifact; no push or pull request starts it. It shares the npm pin with the three workflows above, so all four move together.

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

- **Version:** 1.152.0 — Production Ready ✅
- **Test Coverage:** 43,549 tests, 100% pass rate
- **Security Rating:** A- (Excellent, 93/100) · **Code Quality:** A+ (Excellent, 97.5/100)

Recent releases (one line each; `scripts/update-docs-for-release.sh` prepends the new line and prunes the list to the newest three — detail lives in `CHANGELOG.md` and the plan docs under `.devdocs/archive/completed/`):

- **New in v1.152.0:** Hazards named beside the counts of warnings, and a sky word for the whole day
- **New in v1.151.0:** Measured readings from stations in South Tyrol
- **New in v1.150.1:** Heat and frostbite lines for the hours still ahead, 24-hour clocks on tides and US rivers, and snow showers no longer counted as rain

## Useful References

- **MCP Specification:** https://spec.modelcontextprotocol.io/
- **NOAA API Docs:** https://www.weather.gov/documentation/services-web-api
- **Open-Meteo Docs:** https://open-meteo.com/en/docs
- **Project Docs:**
  - `README.md` - User-facing documentation
  - `docs/TOOLS.md` - Per-tool parameter reference
  - `docs/FEATURES.md`, `docs/COVERAGE.md`, `docs/DATA_SOURCES.md`, `docs/CONFIGURATION.md` - The long text behind the README's short sections
  - `docs/ARCHITECTURE.md` - The annotated `src/` map, one row per module
  - `CHANGELOG.md` - Version history (the single source for what shipped when)
  - `.devdocs/ROADMAP.md` - Planning status index — single source of truth for feature-idea status (idea/planned/shipped/rejected); update it whenever an idea changes state
  - `.devdocs/archive/completed/` - Shipped design + implementation plans: the *why* behind each feature (D-numbered decisions, live-verification notes)
  - `.devdocs/reports/` - Code review, security audit, test coverage reports

## Getting Help

- **Issues:** https://github.com/weather-mcp/weather-mcp/issues
- **Discussions:** Use GitHub Discussions for questions
- **Security:** See SECURITY.md for vulnerability reporting

---

**Last Updated:** 2026-12-30 (v1.152.0)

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
deciding where a piece of work should run and whether it should run now,
`/import-docs` to sort documents that were never work out of the queue, and
occasionally `/converge` to find the item that makes the others cheap.
`/batch [N | ITEM…]` runs backlog items one at a time in one session, each to
the point the bindings' `<batch-release>` stops it; `/batch --dry-run` is the
boundary check alone. A person pauses every batch worker on the machine with
`.claude/scripts/batch-hold.sh set --until WHEN --reason TEXT`
and lifts it with `batch-hold.sh clear`. The lead may also set one, only
through its guarded form, capped, and it lifts only its own. A worker reads the
hold and never writes it. `/lead` is an optional session that supervises the
batch workers from disk; `.claude/scripts/lead-watch.sh` is its read-only watch.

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

**A commit may be checked before it runs.** Where `install.sh` wrote its hook
into `.claude/settings.json`, a session's `git commit` — and `merge`,
`cherry-pick`, `revert`, `am` or `rebase` — first runs
`.claude/scripts/commit-preflight.sh`. It checks the author and committer
identity against the bindings' `<commit-identity>`, and before a plain commit
in this repository it runs the bindings' `<commit-checks>`. A denied commit's
reason names what failed: fix that, then commit. Do not retry it unchanged.

**Every stage ends with a `NEXT` block** — `PROCEED`, `FIX FIRST`, or `STOP`,
then the exact next action. Follow the verb. A `FIX FIRST` that arrives after
`/plan-triage` is that stage's own verdict (amend the plan, then `/run-plan`),
not a sign that triage was skipped.
<!-- devwf:end -->
