# Weather MCP Server

[![npm version](https://badge.fury.io/js/@dangahagan%2Fweather-mcp.svg)](https://www.npmjs.com/package/@dangahagan/weather-mcp)
[![MCP Registry](https://img.shields.io/badge/MCP-Registry-blue)](https://registry.modelcontextprotocol.io/v0/servers?search=io.github.dgahagan/weather-mcp)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Tests](https://img.shields.io/badge/tests-33%2C093%20passing-brightgreen)](./docs/testing/TEST_SUITE_README.md)
[![Node](https://img.shields.io/badge/node-%3E%3D22.7-339933?logo=node.js&logoColor=white)](https://nodejs.org)

**Give your AI assistant real weather data — 21 tools, zero API keys, zero signup, zero cost.**

Weather MCP is a [Model Context Protocol](https://modelcontextprotocol.io) server that connects AI assistants (Claude, Cursor, Cline, Zed, and any other MCP client) to live weather data: forecasts, current conditions, alerts, air quality, marine conditions, lightning, radar, rivers, wildfires, aviation weather, and 85+ years of historical weather. It's built entirely on free public data sources — NOAA, the NOAA Aviation Weather Center, the NOAA Storm Prediction Center, the NOAA Climate Prediction Center, NOAA Tides & Currents (CO-OPS), the NOAA National Data Buoy Center, the US Drought Monitor, USDA NRCS SNOTEL, the Regional Climate Centers (RCC ACIS), Open-Meteo, MET Norway, Norway's avalanche, landslide and flood warning services (NVE Varsom), USGS, NIFC, NASA FIRMS, Copernicus EFFIS, the Environment Agency's river and rain gauges, Germany's PEGELONLINE river gauges, France's Hub'Eau river gauges, Australia's IMOS/AODN wave buoys, Singapore's National Environment Agency (NEA), MET Malaysia, Environment and Climate Change Canada, Sweden's SMHI, MeteoSwiss, RainViewer, and Blitzortung.org — so there is nothing to sign up for and no key to paste in. (A few optional keys unlock extras — see [Optional API keys](#optional-api-keys) — but no tool ever requires one.)

```bash
claude mcp add weather -- npx -y @dangahagan/weather-mcp@latest
```

That's the whole install for Claude Code. For Cursor or VS Code, use a button (you need Node.js 22.7.0 or newer). The editor asks you before it installs anything:

[![Install in Cursor](https://img.shields.io/badge/Install_in-Cursor-000000)](https://cursor.com/install-mcp?name=weather&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsIkBkYW5nYWhhZ2FuL3dlYXRoZXItbWNwQGxhdGVzdCJdfQ%3D%3D)
[![Install in VS Code](https://img.shields.io/badge/Install_in-VS_Code-007ACC)](https://vscode.dev/redirect?url=vscode%3Amcp%2Finstall%3F%257B%2522name%2522%253A%2522weather%2522%252C%2522command%2522%253A%2522npx%2522%252C%2522args%2522%253A%255B%2522-y%2522%252C%2522%2540dangahagan%252Fweather-mcp%2540latest%2522%255D%257D)
[![Install in VS Code Insiders](https://img.shields.io/badge/Install_in-VS_Code_Insiders-24BFA5)](https://vscode.dev/redirect?url=vscode-insiders%3Amcp%2Finstall%3F%257B%2522name%2522%253A%2522weather%2522%252C%2522command%2522%253A%2522npx%2522%252C%2522args%2522%253A%255B%2522-y%2522%252C%2522%2540dangahagan%252Fweather-mcp%2540latest%2522%255D%257D)

For any other MCP client, add this to its MCP config:

```json
{
  "mcpServers": {
    "weather": {
      "command": "npx",
      "args": ["-y", "@dangahagan/weather-mcp@latest"]
    }
  }
}
```

Then just ask:

> *"What's the weather in Tokyo this weekend?"*
> *"Is there any lightning near the lake right now?"*
> *"How does today compare to normal for this time of year?"*
> *"Are there wildfires within 50 miles of my cabin?"*
> *"Will there be a full moon this weekend?"*
> *"Is this a record high for today?"*
> *"How bad is the pollen in Berlin today?"*
> *"What was the weather in Paris on June 6, 1944?"*

👉 **[See it in action](./examples/)** — real prompts like these with the answers they produced, and the raw server output behind them.

📦 Listed in the [Official MCP Registry](https://registry.modelcontextprotocol.io/v0/servers?search=io.github.dgahagan/weather-mcp) as `io.github.dgahagan/weather-mcp`.

✅ **The official package is [`@dangahagan/weather-mcp`](https://www.npmjs.com/package/@dangahagan/weather-mcp)**, published from this repository via npm [trusted publishing](https://docs.npmjs.com/trusted-publishers). Every release carries a signed provenance attestation tying the tarball to the exact commit and workflow that built it — verify any version without installing it:

```bash
npm view @dangahagan/weather-mcp@latest dist.attestations
```

Republished copies of this server exist under other npm scopes. They are MIT-licensed forks, which the license permits, but they are not maintained here and are usually many versions behind. This issue tracker covers `@dangahagan/weather-mcp` only — for anything installed from another scope, please report it to that package's publisher.

## Why this server?

There are excellent commercial weather MCPs backed by paid APIs and full-time teams. If you need SLA-backed data, minute-level nowcasting, or premium global station coverage, they're worth a look — this project won't pretend otherwise.

Choose this one if you want:

- **Genuinely free** — every data source is a free public API. No trial that expires, no credit card, no rate-limited "free tier" bait.
- **No API keys** — install to first forecast in under a minute. Nothing to configure, nothing to leak into a repo. ([Four optional keys](#optional-api-keys) add extras if you want them; the default configuration needs none.)
- **Fully open source** — MIT licensed, readable TypeScript, 33,093 tests. Audit it, fork it, fix it.
- **Privacy-respecting** — your queries go directly from your machine to public weather APIs. No middleman server, and no telemetry unless you opt in. A bare place name (`London`) goes to Open-Meteo's geocoder as well as to the others, so that the answer can name other towns of that name; [SECURITY.md](SECURITY.md) lists what is sent where.
- **Breadth** — 21 tools covering weather, safety hazards (lightning, floods, wildfires), marine conditions, air quality, and historical data back to 1940. Most weather MCPs stop at forecasts.

The tradeoff is honest: US data (NOAA) is richer than international data (Open-Meteo), some tools are US-only, and free APIs come with fair-use rate limits. See [Coverage & Limitations](#coverage--limitations).

## Tools

All 21 tools, documented in detail in **[docs/TOOLS.md](./docs/TOOLS.md)**:

| Tool | What it does | Coverage |
|------|-------------|----------|
| `get_forecast` | Daily and hourly forecasts up to 16 days, a 15-minute rain nowcast (North America, Central Europe) and seasonal outlooks; optional climate normals, moon and twilight, solar, NWS discussion and model comparison | 🌍 Global |
| `get_current_conditions` | Temperature, wind, humidity and pressure now: NOAA stations in the US, model data elsewhere, or any airport's METAR worldwide; adds heat, cold, drought, snowpack and local station readings where they apply | 🌍 Global |
| `get_alerts` | Official warnings from the national service: US, Canada (marine warnings too), 38 European countries, Japan and 12 more countries and territories, plus flood warnings in England | 🇺🇸 🇨🇦 🇪🇺 🇮🇳 🇵🇭 🇮🇩 🇲🇽 🇧🇷 🇦🇷 🇹🇭 🇨🇴 🇸🇦 🇳🇿 🇸🇧 🇹🇨 🇯🇵 |
| `get_historical_weather` | Hourly and daily weather from 1940 to now, with the snow on the ground from 1950; in the US, also official station records and storm reports; in Sweden and Switzerland, also measured station values; in England, measured rain in the last 24 hours | 🌍 Global |
| `get_weather_summary` | Current conditions, forecast and alerts in one call (optionally air quality and lightning) | 🌍 Global |
| `search_location` | Geocode place names to coordinates ("Paris" → 48.85, 2.35) | 🌍 Global |
| `get_air_quality` | AQI, pollutants, UV and health guidance, with a forecast up to 7 days; pollen in Europe (worldwide with an optional key); Canada's official AQHI; Singapore's official PSI and measured PM2.5; in the US, NOAA's model forecast of smoke near the ground | 🌍 Global |
| `get_marine_conditions` | Waves, swell, currents, tides and sea surface temperature, up to 16 days; measured tides, water levels and buoys on US coasts and the Great Lakes, and wave buoys in parts of Australia; the daily rip current risk where the National Weather Service publishes it. Not for navigation | 🌍 Global |
| `get_weather_imagery` | Radar (static or a 2-hour loop) and GOES / Himawari-9 satellite imagery; `composite: true` returns a finished map image | 🌍 Global |
| `get_lightning_activity` | Real-time strikes near a point, with a 4-level safety assessment | 🌍 Global |
| `get_river_conditions` | River levels and flow: gauges in the US (with flood stages and forecasts), Great Britain, Canada, Germany and France; modelled discharge elsewhere | 🌍 Global |
| `get_wildfire_info` | Named fires with size and containment in the US; NASA satellite heat detections elsewhere, with a fire danger forecast for Europe, North Africa and much of the Middle East | 🌍 Global |
| `get_aviation_weather` | TAF, METAR, SIGMETs, G-AIRMETs and pilot reports for an airport or a point. Not an official flight briefing | 🌍 Global (G-AIRMETs: contiguous US) |
| `get_space_weather` | Kp index, NOAA storm scales, watches and warnings, and the chance of aurora overhead. Cloud cover is not included | 🌍 Global |
| `get_agricultural_weather` | 7 days of growing degree days, evapotranspiration, rain, soil temperature and soil moisture; season-to-date total from a planting date. Modelled, not measured in the field | 🌍 Global |
| `get_climate_trend` | Has it got warmer or wetter here? The observed trend per decade since 1950, with a 90 % range and a plain verdict. Reanalysis data, not a projection | 🌍 Global |
| `check_service_status` | Checks that NOAA and Open-Meteo are reachable; shows cache statistics | — |
| `save_location` | Save places as aliases ("home", "cabin") with optional activity tags | — |
| `list_saved_locations` | List all saved locations | — |
| `get_saved_location` | Details for one saved location | — |
| `remove_saved_location` | Delete a saved location | — |

> **Severe weather in the US:** a life-threatening National Weather Service alert is shown above the forecast, current conditions and summary. A test message from the service never sets off the banner. No banner does not mean no warnings: `get_alerts` gives the authoritative answer.

> **Default preset:** with no configuration, the server exposes the `basic` preset — `get_weather_summary` (one call covers most "what's the weather?" questions), plus `forecast`, `current_conditions`, `alerts`, `search_location`, and `check_service_status`. Enable everything with one environment variable — see [Tool Selection](#tool-selection).

> **Consistent location input:** every location-based tool accepts the same three forms — `latitude`+`longitude`, a saved `location_name` (e.g. `"home"`), or a free-text `city_name` (e.g. `"Bend, Oregon"`, geocoded automatically). When a name is used, the response echoes the resolved place and coordinates, and it can name other well-known towns of the same name in other countries.

> **Output verbosity:** high-volume tools (`get_forecast`, `get_alerts`, `get_weather_imagery`, `get_river_conditions`, `get_wildfire_info`, `get_lightning_activity`) accept `detail: "summary" | "standard" | "full"` (default `standard`) to trade completeness for token cost — e.g. `full` returns the complete alert text, uncapped hourly forecast, every radar animation frame, and up to 25 nearby gauges/fires/strikes instead of the default 5-10.

### Prompts

Three MCP prompts give a client ready-made workflows. Each is a text template that tells the model which tools to call and how to report; it calls nothing itself.

- **`severe_weather_briefing`** (`location`): official warnings from `get_alerts` first, reported as returned, then the forecast hazards. The model is told never to say "no warnings" unless `get_alerts` returned that for an area it covers.
- **`trip_weather_check`** (`destination`, optional `dates`): the forecast for the trip and any warnings. A date beyond the forecast range is said to be beyond it, never estimated.
- **`compare_places`** (`place_1` and `place_2`, optional `place_3` to `place_5`): one forecast per place, compared like for like, with any failed place named. One argument per place, so a name with a comma such as "Washington, DC" stays one place.

A prompt is listed only when the tools it uses are enabled. The server also sends a short orientation (`instructions`) when a client connects. Neither is part of `tools/list`, so the context-cost figures below are unchanged.

## Feature highlights

- **Smart source selection** — US queries use NOAA (detailed, includes forecaster narratives); everywhere else uses Open-Meteo. You never have to pick — and on a US *hourly* forecast the answer tells you which product you got and when NOAA last published it, so reaching for `source="openmeteo"` is a choice you can make rather than one made silently for you. If Open-Meteo is having an outage, or a NOAA or Open-Meteo forecast is still loading in the last seconds of the call, MET Norway answers instead, and the forecast says so.
- **International weather alerts** — `get_alerts` routes by country: NOAA in the US (a message that NWS marks as a test is shown as a test, after the real alerts), Environment and Climate Change Canada alerts in Canada (with its marine warnings for each marine zone within 10 km of the point; a failed marine read is a stated line, never an all-clear; no ✅ north of 50° N at a point 5 km or more from every public forecast zone, which is most of the Arctic), the official national warnings of 38 European countries via EUMETNET MeteoAlarm (for the Netherlands, and for a country whose full list is too slow to load, from its short list, which leaves out warnings that start after tomorrow, so never with an all-clear; in Norway, Sweden, Switzerland, the United Kingdom, Estonia and Latvia the warnings for your point come first, and in Norway MET Norway's own list is read as well, with NVE's landslide warnings and its avalanche danger level for the region in sections of their own, the second as in Svalbard, and with NVE's flood warnings when MeteoAlarm's list, which normally has them, cannot be read), the national CAP feeds of India (NDMA SACHET), the Philippines (PAGASA), Indonesia (BMKG), Mexico (SMN-CONAGUA), Brazil (INMET), Argentina (SMN), Thailand (TMD), Colombia (IDEAM), Saudi Arabia (NCM), New Zealand (MetService), the Solomon Islands (Solomon Islands Meteorological Service), the Turks and Caicos Islands (TCI Emergency Alerts), Botswana (Department of Meteorological Services), Belize (National Meteorological Service), Madagascar (Météo Madagascar), Nigeria (NiMet), Costa Rica (IMN), Ecuador (INAMHI), Panama (IMHPA), Paraguay (DMH-DINAC), Libya (Libyan National Meteorological Center), Qatar (Qatar Civil Aviation Authority), Bahrain (Bahrain Meteorological Directorate), Tanzania (Tanzania Meteorological Authority), Cameroon (Cameroon National Meteorology Department), Egypt (Egyptian Meteorological Authority) and the Dominican Republic (INDOMET; its list is never complete, so never an all-clear), and the Japan Meteorological Agency's own disaster-prevention feed in Japan — shown unmodified, with the issuing service credited. A European or national warning whose status cannot be read is counted as not loaded, never an all-clear. In the national CAP feeds, so is a message marked as an all-clear that names no earlier message, because some services put that mark on a new warning. A point in Great Britain also gets the Environment Agency's flood warnings and alerts for flood areas within 1 km (England only), below the MeteoAlarm warnings; a failed Environment Agency request is a stated line, never an all-clear. Where a feed publishes geometry inline, warnings are matched to your exact point by the alert's own polygon rather than to the whole country (Indonesia, Mexico, Brazil, Argentina, Thailand, Colombia, Saudi Arabia and New Zealand today; in Europe Norway, Sweden, Switzerland, the United Kingdom, Estonia and Latvia have the warnings for your point first; the other European countries, the Philippines, the Solomon Islands, the Turks and Caicos Islands, Botswana, Belize, Madagascar, Nigeria, Costa Rica, Ecuador, Panama, Paraguay, Libya, Qatar, Bahrain, Tanzania, Cameroon, Egypt and the Dominican Republic are listed for the whole country). Japanese warnings are matched to your point by JMA warning area, with the Japanese name shown as published and an English gloss beside it. Border cities like Toronto get the right country's alerts, not the nearest bounding box's.
- **Hourly forecasts that start now** — outside the US, an hourly forecast begins at the place's current hour, says whether the sea-level pressure rises or falls over the next 24 hours, names the hours with visibility below 5 km (3.1 mi), and gives the snow on the ground and the freezing level for each day
- **Real observations worldwide** — ask for what a station is *actually reporting* and `get_current_conditions` will read the nearest airport's METAR (`source="metar"`): a genuine instrument reading anywhere on earth, with the station, its distance, and the observation age always stated. Outside the US this is the difference between a measurement and a model estimate. In Singapore, the answer also ends with measured readings from National Environment Agency stations, with no `source` to set. In Canada, it ends with the latest hourly reading from a nearby Environment and Climate Change Canada station, where there is one within 25 km.
- **Aviation weather** — ask *"what's the TAF for JFK, and is anyone reporting turbulence?"* and `get_aviation_weather` answers for an airport or any point: SIGMETs and G-AIRMETs whose area contains it, the TAF in raw and decoded form, the airport's METAR, and nearby pilot reports, in knots, statute miles, feet and UTC whatever your unit setting. A hazard feed that failed or could not be checked says so; it is never shown as "none". In the `full` preset. Not an official flight briefing.
- **Aurora and space weather** — ask *"can I see the northern lights tonight?"* and `get_space_weather` gives NOAA's numbers for any point, in either hemisphere: the current planetary Kp and NOAA's geomagnetic storm, radio blackout and solar radiation storm levels, any SWPC geomagnetic storm watch or warning in effect, warnings that are issued and not started yet, the maximum Kp for the rest of today and the next days, the chance of aurora overhead at the nearest grid cell, and whether it is dark there now. It does not include cloud cover, and it does not promise you will see anything. In the `full` preset.
- **Farming and soil** — ask *"is the soil warm enough to plant?"* and `get_agricultural_weather` gives the next 7 days of daily mean soil temperature at four depths and soil moisture in five layers, growing degree days for corn, soybean, wheat or cotton (or a base you choose), and reference evapotranspiration (ET0) with precipitation. Give a planting date up to 366 days back and it adds the season-to-date degree-day total. Everything is modelled (DWD ICON via Open-Meteo) for the grid cell, not measured in your field, and the crop bases are project heuristics, not an official rating. In the `full` preset.
- **Climate trend** — ask *"has it got warmer here since 1950?"* and `get_climate_trend` gives the observed trend per decade in annual mean temperature and annual precipitation for any point, with a 90 % range and a verdict that matches the numbers shown: warming, cooling, wetter, drier, or no clear trend. The data is ERA5 reanalysis (via Open-Meteo) for the grid cell of about 25-30 km, not a station record, and the answer says so, with notes on the years before 1979 and on reanalysis precipitation. It describes the past and is never a projection. In the `full` preset.
- **Model agreement** — ask *"how confident is this forecast?"* and `compare_models=true` compares five global models (GFS, ECMWF, ICON, GEM, UKMO) in one request, summarizing where they agree and where they split rather than dumping five forecasts. Spread across models is a proxy for uncertainty, not a guarantee — a tight spread can still be wrong, and the output says so.
- **Ensemble spread** — the sibling question: *"how confident is the model itself?"* `ensemble_spread=true` summarizes ECMWF ENS's 50 perturbed members — per-day High/Moderate/Low confidence, interquartile temperature bands, and how many members produce rain — instead of one deterministic forecast. Member fractions are raw model output, **not calibrated probabilities**: a confident ensemble can still be wrong, and the output says so. Mutually exclusive with `compare_models`; the two answer different questions.
- **Saved locations** — save "home", "work", or "cabin" once, then ask *"what's the weather at home?"* Locations persist in `~/.weather-mcp/locations.json` and can be tagged with activities ("boating", "skiing") so the AI highlights what matters to you.
- **Climate context** — optional 30-year climate normals show how today compares: *"10°F warmer than normal for this date."* For US locations (a place resolved to the US, or US coordinates) the normals are NCEI's official 1991-2020 station normals from the nearest qualifying station within 25 km, with no key needed (with an `NCEI_API_TOKEN`, NCEI's own service answers first with its 1981-2010 normals). They also carry the record high/low for the date and the year it was set: *"is this a record high?"* The normals and the records each name their station and its distance, and a records station that stopped reporting shows its last year (`records 1840–2003`).
- **Astronomy almanac** — opt-in moon phase, illumination, moonrise/moonset, civil/nautical/astronomical twilight, and next full/new moon dates on daily forecasts (`include_astronomy`). Computed locally — accurate to the arcminute, works at the poles, costs zero API calls: *"when does it get fully dark?"*
- **Safety-aware output** — lightning, wildfire, and flood tools include graded safety assessments and plain-language recommendations, not just raw numbers. The marine tool gives one line of advice, judged on wave height only.
- **Winter weather** — snow depth, snowfall accumulation, and ice accumulation forecasts with sensible trace-amount filtering.
- **Timezone-aware** — every timestamp is rendered in the location's local time with DST handled correctly.
- **Imperial or metric** — pick your units server-wide (`WEATHER_UNITS`) or per request (`units: "metric"`), with fine-grained overrides (wind in knots, pressure in hPa, 24-hour clock). Defaults to imperial. See [Units & Localization](#units--localization).
- **Built-in caching** — an LRU cache with per-data-type TTLs (5 minutes for alerts, 2 hours for forecasts, forever for finalized historical data) makes repeat queries return in <10ms and cuts upstream API calls by 50–80%.
- **Actionable errors** — failures explain what happened and link to the upstream status page instead of dumping a stack trace.
- **Remote hosting** — besides the local stdio server, the package ships `weather-mcp-http`, which serves the same tools over Streamable HTTP so a claude.ai connector or a client on another machine can reach your own instance. It requires an OAuth authorization server you run (Keycloak, Authentik and similar) and checks every request's token, including its audience. For self-hosters; there is no public instance. See [docs/REMOTE_HOSTING.md](./docs/REMOTE_HOSTING.md).

## Data sources

All free, all public, no authentication required:

| Source | Provides | Coverage |
|--------|----------|----------|
| [NOAA Weather API](https://www.weather.gov/documentation/services-web-api) | US forecasts, current conditions, alerts, fire weather, and the daily rip current risk from surf zone forecasts (`get_marine_conditions`) | US |
| [Open-Meteo](https://open-meteo.com/) | Global forecasts, historical data (1940+), air quality, marine (waves, currents, modelled sea level and sea surface temperature; includes Copernicus Marine Service information), geocoding, climate normals, fire-weather inputs, seasonal outlooks (ECMWF SEAS5), reference evapotranspiration (ET0), soil temperature and moisture | Global |
| [MET Norway](https://api.met.no/weatherapi/locationforecast/2.0/documentation) | Global forecasts, used only when Open-Meteo fails transiently, or when NOAA or Open-Meteo has not answered a forecast by the last seconds of the call (about a nine-day horizon, daily only) — [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Global |
| [MET Norway MetAlerts](https://api.met.no/weatherapi/metalerts/2.0/documentation) | Official weather warnings — [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Norway: alone in Svalbard, on Jan Mayen and in the sea around them, beside MeteoAlarm on the mainland |
| [NVE Varsom](https://api.nve.no/) | Landslide warnings (mainland Norway only), flood warnings (there too, only when MeteoAlarm's list cannot be read) and avalanche danger levels by region — [NLOD, compatible with CC BY 3.0](https://creativecommons.org/licenses/by/3.0/no/deed.no) | Mainland Norway and Svalbard |
| [MET Malaysia](https://developer.data.gov.my/realtime-api/weather) via data.gov.my | Official district forecast: morning, afternoon and night, low and high, for up to 7 days (the `get_forecast` Malaysian section) — [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). District boundaries from the Department of Statistics Malaysia (DOSM), simplified — [DOSM Open Data License](https://github.com/dosm-malaysia/data-open/blob/main/LICENSE.md) | Malaysia |
| [NOAA Storm Prediction Center](https://www.spc.noaa.gov/) | Day 1–3 categorical convective outlooks (the `get_forecast` SPC line) and daily preliminary storm reports (the `get_historical_weather` section) | Contiguous US (reports: all US) |
| [NOAA Climate Prediction Center](https://www.cpc.ncep.noaa.gov/) | ENSO status and synopsis; the 6-10 and 8-14 day temperature and precipitation outlooks (the `get_forecast` CPC section) | ENSO: global context; outlooks: contiguous US, Alaska, Hawaii |
| [NWS smoke forecast](https://mapservices.weather.noaa.gov/raster/rest/services/air_quality/ndgd_smoke_sfc_1hr_avg_time/ImageServer) | Hourly smoke from fires about 8 m above the ground, from NOAA's RAP model (the `get_air_quality` smoke section) — public domain | Contiguous US, Alaska, Hawaii |
| [NOAA SWPC](https://www.swpc.noaa.gov/) | Planetary Kp, NOAA space weather scales, watches and warnings and the OVATION aurora nowcast (get_space_weather) | Global |
| [NOAA Aviation Weather Center](https://aviationweather.gov/data/api/) | METAR airport observations, TAFs, SIGMETs, G-AIRMETs and pilot reports | Global (G-AIRMETs: contiguous US) |
| [NOAA NWPS](https://water.noaa.gov/) | River levels, streamflow, flood stages | US |
| [NOAA CO-OPS Tides & Currents](https://tidesandcurrents.noaa.gov/) | High and low tide predictions, the current observed water level and observed water temperature (the `get_marine_conditions` observed section) | US coasts and Great Lakes |
| [NOAA NDBC](https://www.ndbc.noaa.gov/) | Latest buoy and coastal-station observations: waves, wind, water and air temperature, pressure (the `get_marine_conditions` observed section) | Mainly US waters |
| [IMOS / AODN](https://catalogue-imos.aodn.org.au/geonetwork/srv/api/records/b299cdcd-3dee-48aa-abdd-e0fcdbb9cadc) | Measured significant wave height, peak period and direction at Australian wave buoys (the `get_marine_conditions` observed section; near real time, not quality controlled; Bureau of Meteorology buoys left out) — CC BY 4.0 | Australia (coastal buoys) |
| [Environment Agency](https://environment.data.gov.uk/flood-monitoring/doc/reference) | Observed river levels from the real-time gauge network, with published typical ranges and the highest level on record; measured rain in the last 24 hours at a nearby gauge (the `get_historical_weather` rain section for England); flood warnings and alerts in force at a point (England) — Open Government Licence v3 | Great Britain |
| [ECCC real-time hydrometric data](https://api.weather.gc.ca/collections/hydrometric-realtime) | Observed water level and discharge at ECCC hydrometric stations (river, lake and coastal; readings only, no flood thresholds) — ECCC Data Server End-use Licence | Canada |
| [PEGELONLINE](https://www.pegelonline.wsv.de/) (WSV) | Measured water level, discharge and water temperature at river and canal gauges (the `get_river_conditions` section for Germany; raw data not checked by WSV, no flood levels) — Data licence Germany Zero 2.0 | Germany (federal waterways) |
| [Hub'Eau Hydrométrie](https://hubeau.eaufrance.fr/page/api-hydrometrie) (PHyC, Service central Vigicrues and the station operators) | Measured water level and discharge at river stations (the `get_river_conditions` section for France; raw data, no flood levels) — Licence Ouverte (Etalab) | France, with Guadeloupe, Martinique, French Guiana, Réunion and Mayotte |
| [RCC ACIS](https://www.rcc-acis.org/) | NCEI 1991-2020 daily station normals (normal high, low and, where the station publishes it, precipitation), daily record high/low temperatures, and observed daily station data (high, low, precipitation, snowfall, snow depth; the `get_historical_weather` section) | US |
| [US Drought Monitor](https://droughtmonitor.unl.edu/) (NDMC–UNL, USDA, NOAA) | Weekly county drought categories (the `include_fire_weather` drought line) | US counties and county-equivalents |
| [USDA NRCS SNOTEL](https://www.nrcs.usda.gov/wps/portal/wcc/home/) | Measured snow water equivalent, snow depth and the site's median at the nearest automated mountain site (the get_current_conditions snowpack section) | Western US and Alaska |
| [NEA](https://www.nea.gov.sg/) via [data.gov.sg](https://data.gov.sg/) | Measured heat stress (WBGT) with NEA's own level, 5-minute rain, air temperature and relative humidity at the nearest stations (the `get_current_conditions` Singapore section); the 24-hour PSI and one-hour PM2.5 for five regions (the `get_air_quality` Singapore section) — [Singapore Open Data Licence 1.0](https://data.gov.sg/open-data-licence) | Singapore |
| [EUMETNET MeteoAlarm](https://meteoalarm.org/) | Official national weather warnings (38 European countries) | Europe |
| [MSC GeoMet](https://api.weather.gc.ca/) | Environment and Climate Change Canada weather alerts and marine warnings, and a simplified copy of its public forecast zones | Canada and nearby waters |
| [ECCC Air Quality Health Index](https://api.weather.gc.ca/collections/aqhi-stations) | Observed AQHI and the public period forecast for the nearest AQHI community (the `get_air_quality` AQHI section) — ECCC Data Server End-use Licence | Canada |
| [ECCC surface weather observations](https://api.weather.gc.ca/collections/swob-realtime) | Hourly measured temperature, humidity, wind and precipitation at the nearest ECCC station (the `get_current_conditions` Canadian station section) — [ECCC Data Server End-use Licence](https://eccc-msc.github.io/open-data/en/licence/) | Canada |
| [ECCC city page weather](https://api.weather.gc.ca/collections/citypageweather-realtime) | Environment Canada's own worded forecast for the nearest city or named place, for up to 7 days (the `get_forecast` Environment Canada section; ECCC marks this collection experimental) — [ECCC Data Server End-use Licence](https://eccc-msc.github.io/open-data/en/licence/) | Canada |
| [SMHI](https://www.smhi.se/) open data | Measured daily high, low and precipitation at the nearest SMHI stations (the `get_historical_weather` Swedish station section) — [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Sweden |
| [MeteoSwiss](https://opendatadocs.meteoswiss.ch/) open data | Measured daily high, low and precipitation at nearby MeteoSwiss automatic stations (the `get_historical_weather` Swiss station section) — [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Switzerland |
| [NDMA SACHET](https://sachet.ndma.gov.in/) | Official Indian warnings (CAP; polygon geometry served from a separate endpoint, so alerts are matched at country level) — public domain | India |
| [PAGASA](https://publicalert.pagasa.dost.gov.ph/) | Official Philippine warnings (CAP, matched at country level) — CC BY 4.0 | Philippines |
| [BMKG](https://www.bmkg.go.id/) | Official Indonesian nowcast warnings (CAP, inline polygons) — attribution required: shown as `Sumber: BMKG` with a link to the warning index and the access date | Indonesia |
| [SMN-CONAGUA](https://smn.conagua.gob.mx/) | Official Mexican warnings (CAP, inline polygons; Spanish text shown as published) — [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Mexico |
| [INMET](https://portal.inmet.gov.br/) | Official Brazilian warnings (CAP, inline polygons; Portuguese text shown as published) — reproduction permitted with the source cited | Brazil |
| [SMN](https://www.smn.gob.ar/) | Official Argentine warnings (CAP, inline polygons; Spanish text shown as published) — CC BY 4.0 | Argentina |
| [TMD](https://www.tmd.go.th/en) | Official Thai warnings (CAP, inline polygons; English text shown as published) — public domain | Thailand |
| [IDEAM](https://www.ideam.gov.co/) | Official Colombian warnings (CAP, inline polygons; English text shown as published) — [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Colombia |
| [NCM](https://www.ncm.gov.sa/) | Official Saudi Arabian warnings (CAP, inline polygons; English text shown as published) — [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Saudi Arabia |
| [MetService](https://www.metservice.com/) | Official New Zealand warnings (CAP, inline polygons) — [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | New Zealand |
| Solomon Islands Meteorological Service | Official Solomon Islands warnings (CAP; listed at country level) — public domain | Solomon Islands |
| TCI Emergency Alerts | Official Turks and Caicos warnings (CAP; listed at country level; its English, Haitian Creole and Spanish feeds, text shown as published) — public domain | Turks and Caicos Islands |
| Botswana Department of Meteorological Services | Official Botswana warnings (CAP; listed at country level) — public domain | Botswana |
| National Meteorological Service of Belize | Official Belize warnings (CAP; listed at country level) — public domain | Belize |
| Météo Madagascar | Official Madagascar warnings (CAP; listed at country level) — public domain | Madagascar |
| NiMet (Nigerian Meteorological Agency) | Official Nigerian warnings (CAP; listed at country level) — public domain | Nigeria |
| IMN (Instituto Meteorológico Nacional) | Official Costa Rican warnings (CAP; listed at country level; Spanish text shown as published) — public domain | Costa Rica |
| INAMHI (Instituto Nacional de Meteorología e Hidrología) | Official Ecuadorian warnings (CAP; listed at country level; Spanish text shown as published) — public domain | Ecuador |
| IMHPA (Instituto de Meteorología e Hidrología de Panamá) | Official Panamanian warnings (CAP; listed at country level; Spanish text shown as published) — public domain | Panama |
| DMH-DINAC (Dirección de Meteorología e Hidrología) | Official Paraguayan warnings (CAP; listed at country level; Spanish text shown as published) — public domain | Paraguay |
| Libyan National Meteorological Center | Official Libyan warnings (CAP; listed at country level; Arabic text shown as published) — public domain | Libya |
| Qatar Civil Aviation Authority | Official Qatari warnings (CAP; listed at country level; its English and Arabic feeds are both read, shown as published) — public domain | Qatar |
| Bahrain Meteorological Directorate | Official Bahraini warnings (CAP; listed at country level; its English and Arabic feeds are both read, shown as published) — public domain | Bahrain |
| Tanzania Meteorological Authority | Official Tanzanian warnings (CAP; listed at country level; its English and Swahili feeds are both read, shown as published) — public domain | Tanzania |
| Cameroon National Meteorology Department | Official Cameroonian warnings (CAP; listed at country level; its French and English feeds are both read, shown as published; some warnings end there hours before their own text does, so an empty list is never shown as an all-clear) — public domain | Cameroon |
| Egyptian Meteorological Authority | Official Egyptian warnings (CAP; listed at country level; its English and Arabic feeds are both read, shown as published; the authority sends few warnings through them, so an empty list is never shown as an all-clear) — public domain | Egypt |
| INDOMET (Instituto Dominicano de Meteorología) | Official warnings of the Dominican Republic (CAP; listed at country level; Spanish, shown as published; the list holds only the 50 newest messages, almost all about floods and heavy rain, so an empty list is never shown as an all-clear) — public domain | Dominican Republic |
| [JMA](https://www.jma.go.jp/bosai/warning/) | Official Japanese weather warnings from the disaster-prevention XML feed, matched by class10 warning area — Government Standard Terms of Use; attribution `出典：気象庁ホームページ` | Japan |
| [NIFC WFIGS](https://data-nifc.opendata.arcgis.com/) | Active wildfire perimeters and incidents | US |
| [NASA FIRMS](https://firms.modaps.eosdis.nasa.gov/) | Satellite fire detections (VIIRS, near real-time) | Global |
| [Copernicus EFFIS](https://forest-fire.emergency.copernicus.eu/) | Fire Weather Index forecast and danger class for today and the next two days (the `get_wildfire_info` fire danger section) — [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Europe, North Africa and much of the Middle East |
| [RainViewer](https://www.rainviewer.com/api.html) | Precipitation radar imagery | Global |
| [NASA GIBS](https://www.earthdata.nasa.gov/engage/open-data-services-software/earthdata-developer-portal/gibs-api) | GOES GeoColor and Himawari-9 infrared satellite imagery; base map and outlines for composited maps | Americas, East Asia, Australia, Pacific (satellite), Global (base map) |
| [Blitzortung.org](https://www.blitzortung.org/) | Community lightning detection network | Global |
| [GeoNames](https://www.geonames.org/) cities500 | Time zones of border towns, simplified (a table in the package; no request is made) — [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Checked against [timezone-boundary-builder](https://github.com/evansiroky/timezone-boundary-builder) ([ODbL](https://opendatacommons.org/licenses/odbl/)) | Global |

Open-Meteo allows 10,000 requests/day for non-commercial use; caching keeps typical AI usage far below that. Please respect the upstream providers' fair-use terms.

Composited maps (`get_weather_imagery` with `composite: true`) carry the acknowledgment NASA requests for GIBS imagery, alongside the RainViewer radar credit or the satellite credit (NOAA GOES, or Himawari-9 from the Japan Meteorological Agency via NASA GIBS):

> Imagery provided by services from NASA's Global Imagery Browse Services (GIBS), part of NASA's Earth Science Data and Information System (ESDIS).

The `get_wildfire_info` fire danger section carries the EFFIS credit. The Fire Weather Index values are rounded to one decimal:

> Source: European Forest Fire Information System (EFFIS), Copernicus Emergency Management Service, © European Union, CC BY 4.0.

## Installation

**Recommended — npx (always latest, nothing to manage):**

```bash
# Claude Code
claude mcp add weather -- npx -y @dangahagan/weather-mcp@latest
```

Or in any MCP client's configuration:

```json
{
  "mcpServers": {
    "weather": {
      "command": "npx",
      "args": ["-y", "@dangahagan/weather-mcp@latest"]
    }
  }
}
```

**Claude Desktop (macOS and Windows), no Node.js and no JSON:** download [`weather-mcp.mcpb`](https://github.com/weather-mcp/weather-mcp/releases/latest/download/weather-mcp.mcpb) and open it. Claude Desktop shows an install dialog. The file is checked with plain Node.js. It has not been tried in Claude Desktop itself. Setup steps and the six settings are in [docs/CLIENT_SETUP.md](./docs/CLIENT_SETUP.md#install-the-bundle).

**Docker (Linux, macOS, Windows), no Node.js:**

```bash
docker run -i --rm \
  -v weather-mcp-data:/home/node/.weather-mcp \
  -e ENABLED_TOOLS=all \
  ghcr.io/weather-mcp/weather-mcp:latest
```

- **Keep `-i`.** The server talks to your client over standard input. Without `-i` it exits at once, and the client gets no reply. Nothing in the log names the flag.
- **The volume keeps your saved locations** between runs. `~/.weather-mcp` inside the image is `/home/node/.weather-mcp`. A named volume works with no other setup. The default tool set has no `save_location`, so `ENABLED_TOOLS=all` is in the example. Drop it if you do not save locations.
- **Settings go in with `-e`**, for example `-e WEATHER_UNITS=metric`. Any variable in [Configuration](#configuration) works.
- **Pin a tag if you want a fixed version.** `latest` is the newest release. A version tag such as `1.79.2` (no `v`) stays put. To pin by digest, use `ghcr.io/weather-mcp/weather-mcp@sha256:<digest>`.
- **Podman:** use `podman` in place of `docker`. With a named volume, no other flag is needed.
- **A folder on your machine instead of a named volume:** create the folder first, and make sure user id 1000 can write to it. Docker creates a missing folder as root, and saving a location then fails. `--user` with a named volume fails too. Details for Podman and SELinux are in [docs/CLIENT_SETUP.md](./docs/CLIENT_SETUP.md#option-3-docker-or-podman).
- **Check where it came from.** Each release image carries signed build provenance: `gh attestation verify oci://ghcr.io/weather-mcp/weather-mcp:<version> --repo weather-mcp/weather-mcp`.
- **Build it yourself:** `git clone https://github.com/weather-mcp/weather-mcp.git && cd weather-mcp && docker build -t weather-mcp .`, then run `weather-mcp` in place of the published name.

The image is about 220 MB, for `linux/amd64` and `linux/arm64`, and runs as user id 1000. It is built on `node:24-alpine`, the official Node.js image, with the digest written in the Dockerfile. The slim image is 61 MB larger. Node 26 became an LTS line only in late 2026. A distroless image has no shell or `wget`, which the smoke test and the documented health check use.

To serve the HTTP entry from a container instead, see [docs/REMOTE_HOSTING.md](./docs/REMOTE_HOSTING.md#running-it).

**Global install:**

```bash
npm install -g @dangahagan/weather-mcp
```

**From source:**

```bash
git clone https://github.com/weather-mcp/weather-mcp.git
cd weather-mcp
npm install
npm run build
```

Then point your MCP client at `node /absolute/path/to/weather-mcp/dist/index.js`.

Requires Node.js 22.7.0 or newer, except for the Claude Desktop file and the Docker image above, which need no separate Node.js install (the image needs Docker or Podman). No API keys, tokens, or accounts needed — see [Optional API keys](#optional-api-keys) for the four that add optional extras, and [Optional dependency](#optional-dependency) if you want a smaller install.

Clock rules come with Node.js. Node.js 22.23.5, 24.24.0 and newer know the changes of 2026 in western Canada and Morocco. On an older one the server corrects the present time there, and past dates can still be one hour off.

### Works with

Claude Desktop, Claude Code, Cline, Cursor, Zed, VS Code (GitHub Copilot), LM Studio, Postman — any client that speaks MCP. Per-client setup instructions: **[docs/CLIENT_SETUP.md](./docs/CLIENT_SETUP.md)**.

### Upgrading

- **npx users:** nothing to do — `@latest` always fetches the newest version.
- **Global install:** `npm install -g @dangahagan/weather-mcp@latest`
- **From source:** `git pull && npm install && npm run build`
- **Docker:** `docker pull ghcr.io/weather-mcp/weather-mcp:latest`. `docker run` keeps using the `latest` image it already has, so pull first. A pinned version tag does not change.
- **Claude Desktop file:** a file you installed by hand is not updated for you. Download the new file and install it the same way.

Restart your MCP client after upgrading. See [CHANGELOG.md](./CHANGELOG.md) for release notes.

**Running more than one MCP client on this machine? Restart every one of them.** All clients share a single `~/.weather-mcp/locations.json`, and a client still running a version before 1.31.2 writes that file from a stale in-memory copy — it will delete saved locations that an upgraded client has since written. The hazard is the un-upgraded instance, so the protection holds only once every client on the machine has been restarted onto the new version.

## Configuration

**Most users need zero configuration.** Everything below is optional.

Settings go in your MCP client config's `env` block:

```json
{
  "mcpServers": {
    "weather": {
      "command": "npx",
      "args": ["-y", "@dangahagan/weather-mcp@latest"],
      "env": {
        "ENABLED_TOOLS": "all",
        "CACHE_MAX_SIZE": "2000",
        "LOG_LEVEL": "1"
      }
    }
  }
}
```

You can also keep settings in a `.env` file (see [`.env.example`](./.env.example)). Name its absolute path in the client config, for example `"DOTENV_CONFIG_PATH": "/path/to/weather-mcp.env"`. That is the only `.env` the server reads. It never reads a `.env` from its working directory: an MCP client starts the server inside whatever project is open, and that project's `.env` could otherwise reconfigure the server. Settings in the `env` block win over the file.

### Tool Selection

Control which tools are exposed to reduce context overhead:

| Preset | Tools |
|--------|-------|
| `basic` (default) | weather_summary, forecast, current_conditions, alerts, search_location, check_service_status |
| `standard` | basic + historical_weather, air_quality, and saved-location tools |
| `full` | everything — standard + marine, imagery, lightning, rivers, wildfire, aviation, space weather, agriculture, climate trend (same as `all`) |
| `all` | all 21 tools |

**Context cost.** Every MCP client puts the `tools/list` result into model context on
every turn, so the preset you choose is a standing cost on every request. Measured on
the built server: `basic` **14,976 bytes** (~3.7k tokens), `standard` **23,945** (~6.0k),
`full`/`all` **41,995** (~10.5k). It scales with the number of **tools**, not the number of
data sources — adding Japan and India as alert authorities added zero tools and zero bytes.

Each tool also carries a display title ("Weather Forecast") and MCP behaviour hints: 19 tools
are marked read-only, and the two that change saved locations are marked destructive. Clients
use these to label tools and to decide when to ask before a call.

```bash
ENABLED_TOOLS=all                               # Use a preset
ENABLED_TOOLS=forecast,current,alerts,aqi       # Specific tools only
ENABLED_TOOLS=basic,+historical,+air_quality    # Add to a preset
ENABLED_TOOLS=all,-marine                       # Remove from a preset
```

Order does not matter between a preset and its `+`/`-` modifiers: `-marine,all` is the same as `all,-marine`. A value of only modifiers adjusts the default `basic` preset: `+marine` is `basic` plus marine. To expose a single tool, name it bare (`marine`).

Short aliases are supported: `forecast`, `current`, `alerts`, `historical`, `status`, `search`, `aqi`, `marine`, `radar`, `lightning`, and more.

### Units & Localization

Output defaults to **imperial** (°F, mph, inHg, miles) and can be switched to **metric** (°C, km/h, hPa, km) server-wide or per request. Precedence: a per-call parameter beats a per-unit env override, which beats the `WEATHER_UNITS` system default.

```bash
WEATHER_UNITS=metric            # switch everything to metric
WEATHER_WIND_SPEED_UNIT=kn      # ...but wind in knots
WEATHER_TIME_FORMAT=24h         # 24-hour clock
```

Or per call — the AI can honor "in Celsius" on the fly:

```jsonc
{ "latitude": 47.6, "longitude": -122.3, "units": "metric" }
{ "latitude": 47.6, "longitude": -122.3, "wind_speed_unit": "kn", "pressure_unit": "hPa" }
```

Supported on `get_forecast`, `get_current_conditions`, and `get_historical_weather`. Wind accepts `mph`/`kmh`/`ms`/`kn`; pressure `inHg`/`hPa`. Domain-specialized readings (fire-weather heights, NWPS river gauge stage, and the marine tool's dual-unit wave output) keep their conventional units — NWPS stage is always feet. The Environment Agency river level in Great Britain and the ECCC station level in Canada are the exceptions: both are published in metres and follow the distance preference, so they render in metres under `km` and feet under `mi`. The measured German gauges also follow your settings: the level and the height of gauge zero follow the distance preference, and the water temperature follows the temperature preference. The level at the French gauges follows the distance preference.

### Other settings

| Variable | Default | Purpose |
|----------|---------|---------|
| `ENABLED_TOOLS` | `basic` | Tool preset or list (see above) |
| `WEATHER_UNITS` | `imperial` | Default unit system: `imperial` or `metric` |
| `WEATHER_TEMPERATURE_UNIT` … | — | Per-unit overrides: `_TEMPERATURE_`(F/C), `_WIND_SPEED_`(mph/kmh/ms/kn), `_PRECIPITATION_`(inch/mm), `_PRESSURE_`(inHg/hPa), `_DISTANCE_`(mi/km), `_TIME_FORMAT`(12h/24h) |
| `CACHE_ENABLED` | `true` | Enable/disable response caching: `true`/`false`/`1`/`0`, any case. Any other value warns on stderr and leaves caching on. Exceptions: a MET Norway forecast is reused for 3 hours, or until the expiry time that MET Norway sends if that is later (12 hours at most), because MET Norway asks for that wait. For the same reason its warning list for Norway is reused for 5 minutes, or until a later expiry time, 30 minutes at most |
| `WEATHER_ARCHIVE_DISK_CACHE` | `true` | Keep each location's computed climate-normals table (`include_normals`, Open-Meteo source) and its climate-trend table (`get_climate_trend`, once every year is complete and the last year is more than 7 days past) in `~/.weather-mcp/archive-cache/`, so a new session does not fetch decades of archive data again. `true`/`false`/`1`/`0`, any case. Any other value warns on stderr and leaves it on. `CACHE_ENABLED=false` also turns it off. The directory records which places (to about 1 km) normals and climate trends were asked for |
| `CACHE_MAX_SIZE` | `1000` | Max entries per cache (100–10000; a whole number — anything else warns and uses the default). When a cache is full, expired entries are dropped before the least recently used live one. The composite-map cache has its own fixed bound of 32 entries, the SPC storm-report cache 64, the SMHI station-file cache 32, the MeteoSwiss station-file cache 32, the national warning documents at least 1000, the MeteoAlarm warning documents at least 7600, and GIBS base-map and satellite tiles above 32 KiB are used but not cached |
| `API_TIMEOUT_MS` | `30000` | Upstream request timeout, end to end on a wall clock — connect, proxy and response body (5000–120000; a whole number — anything else warns and uses the default). A few clients keep a timeout of their own, such as geocoding at 10 s. The requests of one tool call share a budget of `max(API_TIMEOUT_MS, 55 s)`, so a tool that makes several never outlives a 60 s client; a request that starts after the budget is spent fails at once with that service's timed-out message. A request two tool calls share keeps a budget of its own, and each call still answers within its own. One request is the exception to this timeout: `get_climate_trend`'s archive request waits up to the rest of its budget, because a first request for a place can be slow. A direct connection (not through a proxy) that does not open within 5 s fails at 5 s; once connected, the request gets this timeout |
| `HTTPS_PROXY` / `NO_PROXY` | — | Send the weather API requests through an HTTP CONNECT proxy (`ALL_PROXY` and lowercase names also work). Credentials go in the URL, percent-encoded: `http://user:p%40ss@proxy:3128` sends the password `p@ss`, so write a literal `%` as `%25` |
| `WEATHER_LIGHTNING_PREWARM` | `true` | Subscribe saved locations' geohashes at startup so lightning has coverage before the first query, and keep them subscribed for as long as they stay saved. The saved list is re-read every 30 minutes: a location saved from another client is picked up, and a removed one stops being watched within about an hour, with no restart. Follows the lightning tool (`get_lightning_activity`), not `get_weather_summary`: no effect when the lightning tool is disabled, as it is in the default `basic` preset — use `ENABLED_TOOLS=basic,+lightning` to opt in. A saved location that does not fit the 50-subscription limit is skipped rather than displacing an area you queried; a place usually needs about 6 subscriptions at the default radius (more at high latitudes), so about 8 places far apart fit. Set `false` (or `0`, any case) to skip pre-warm and the persistent MQTT connection it opens. An unrecognized value warns on stderr and pre-warms. |
| `LOG_LEVEL` | `1` | `0`/`DEBUG`, `1`/`INFO`, `2`/`WARN`, `3`/`ERROR` — number or name, names case-insensitive. An unrecognized value warns on stderr and falls back to `INFO`. Logs go to stderr. `0`/`DEBUG` adds detail, never location text |
| `LOG_PII` | — | Set `true` to log full-precision coordinates, geocoding queries, saved-location aliases, and the error text of failed tool calls. By default these are left out and coordinates are rounded to about 1 km. The saved place name and any MQTT broker credentials are never logged. For local debugging only — not for shared or centrally collected logs |
| `NCEI_API_TOKEN` | — | Optional [free NCEI token](https://www.ncdc.noaa.gov/cdo-web/token) for NCEI's own climate-normals service (US), which serves NCEI's 1981-2010 normals and names its station. Not needed for official US normals: without it, RCC ACIS gives NCEI's 1991-2020 normals keyless from the nearest qualifying station, then Open-Meteo. See [Optional API keys](#optional-api-keys) |
| `FIRMS_MAP_KEY` | — | Optional [free FIRMS key](https://firms.modaps.eosdis.nasa.gov/api/map_key/) for targeted wildfire queries and up to 5 days of detection history. See [Optional API keys](#optional-api-keys) |
| `GOOGLE_POLLEN_API_KEY` | — | Optional key for pollen outside Europe (incl. the US). **Requires a Google Cloud billing account** — free tier is 5,000 lookups/month. See [Optional API keys](#optional-api-keys) and [the setup guide](./docs/GOOGLE_POLLEN_KEY_SETUP.md) |
| `WEATHER_HTTP_PUBLIC_URL`, `WEATHER_OAUTH_ISSUER`, … | — | Remote HTTP server (`weather-mcp-http`) only: five variables for its address, public URL and OAuth issuer. See [docs/REMOTE_HOSTING.md](./docs/REMOTE_HOSTING.md#configuration) |
| `GOOGLE_WEATHER_API_KEY` | — | Optional key for official weather alerts beyond the US, Canada, Europe, India, the Philippines, Indonesia, Mexico, Brazil, Argentina, Thailand, Colombia, Saudi Arabia, New Zealand, the Solomon Islands, the Turks and Caicos Islands, Botswana, Belize, Madagascar, Nigeria, Costa Rica, Ecuador, Panama, Paraguay, Libya, Qatar, Bahrain, Tanzania, Cameroon, Egypt, the Dominican Republic, and Japan (~45+ more territories). **Requires a Google Cloud billing account.** See [Optional API keys](#optional-api-keys) and [the setup guide](./docs/GOOGLE_WEATHER_KEY_SETUP.md) |

For caching architecture details, see [.github/CACHING.md](./.github/CACHING.md).

## Optional API keys

**The default is the product.** Every one of the 21 tools works with zero keys,
zero signup, and zero cost — that is the configuration this project is built
around and the one most people should use. If that's you, you can skip this
section entirely.

Four optional keys each unlock one extra. Without them the corresponding tool
still works; it just returns the keyless answer.

| Variable | What it costs | What it adds | Without it |
|----------|---------------|--------------|------------|
| [`NCEI_API_TOKEN`](https://www.ncdc.noaa.gov/cdo-web/token) | Free registration (email) | US climate normals from NCEI's own service: its 1981-2010 normals (CDO `NORMAL_DLY`), from the nearest station, named under the normals | US normals (for a place resolved to the US, or US coordinates) come keyless from RCC ACIS: the same NCEI 1991-2020 period, from the nearest station within 25 km that publishes a normal high and low, with ACIS's daily station precipitation normal. The keyless values are the newer 1991-2020 period, so they differ from the keyed 1981-2010 values. With no such station, and outside the US, normals are computed from the Open-Meteo reanalysis archive. A rejected token falls back the same way and says so under the normals. The variable stays supported |
| [`FIRMS_MAP_KEY`](https://firms.modaps.eosdis.nasa.gov/api/map_key/) | Free registration (email) | Targeted wildfire bbox queries with 1–5 days of detection history | Keyless 24-hour regional detection files — `get_wildfire_info` still works globally |
| `GOOGLE_POLLEN_API_KEY` | **Free tier, but requires a Google Cloud billing account (credit card on file)** — 5,000 lookups/month free, ~$10/1,000 after. [Setup guide](./docs/GOOGLE_POLLEN_KEY_SETUP.md) | Grass/tree/weed Universal Pollen Index outside Europe, including the US (65+ countries) | European pollen via CAMS still works keyless; elsewhere no pollen section renders |
| `GOOGLE_WEATHER_API_KEY` | **Free tier, but requires a Google Cloud billing account (credit card on file)** — the Weather API bills under a Maps Platform Essentials SKU; check Google's current allowance. [Setup guide](./docs/GOOGLE_WEATHER_KEY_SETUP.md) | Official weather alerts for ~45+ more territories — Australia and others ([Google's coverage list](https://developers.google.com/maps/documentation/weather/coverage) is authoritative) | US, Canadian, European, Indian, Philippine, Indonesian, Mexican, Brazilian, Argentine, Thai, Colombian, Saudi Arabian, New Zealand, Solomon Islands, Turks and Caicos, Botswanan, Belizean, Malagasy, Nigerian, Costa Rican, Ecuadorian, Panamanian, Paraguayan, Libyan, Qatari, Bahraini, Tanzanian, Cameroonian, Egyptian, Dominican, and Japanese alerts still work keyless; elsewhere `get_alerts` returns today's not-covered message |

The NCEI and FIRMS keys are true free registrations. **The two Google keys are
not** — each has a free usage tier, but Google requires a billing account with
a payment method to issue them at all. That's why they aren't described as
simply "free" anywhere in these docs, and why they stay strictly optional. They
are separate variables on purpose: the recommended console restriction ties a
key to one specific API, so a Pollen-restricted key cannot serve alerts and
vice versa. If you prefer one unrestricted key, put the same string in both.

### Standing key policy

So the "genuinely free" promise above stays meaningful, this project holds to
three rules:

1. **Optional keys must always have a usable free tier.** A key that only makes
   sense once you're paying doesn't belong here.
2. **No tool will ever *require* a key.** Every feature has a keyless path, even
   if that path is "this data isn't available for your region".
3. **Features that would require a *paid* key are out of scope** unless there's
   significant user demand for that specific service.

## Optional dependency

Everything above installs by default and nothing here needs configuring — this section only
matters if you want a smaller install.

One dependency, `mqtt`, exists for a single tool: `get_lightning_activity` streams live strikes
from Blitzortung.org over MQTT, and nothing else in the server uses that transport. It is declared
as an `optionalDependency`, so a normal install still includes it and lightning works exactly as
described above. You can decline it:

```bash
npm install -g @dangahagan/weather-mcp --omit=optional
```

That installs **121 packages instead of 163** — 42 fewer, `mqtt` and its transitive tree.

**What you give up**, on both paths that reach lightning:

- `get_lightning_activity` returns an error naming the package and how to get it back, rather than
  a result. It never reports "no strikes" — a missing dependency rendering as an all-clear on
  lightning is precisely the kind of confidently wrong safety answer this project treats as its
  worst failure.
- `get_weather_summary` still works, but its optional `lightning` section renders as
  `## lightning (unavailable)` with the same message. Every other section is unaffected.

Nothing else changes: all 17 remaining tools behave identically, and `get_lightning_activity` still
appears in `tools/list`.

To get lightning back, reinstall without the flag.

> **Source builds still use a plain `npm install`.** TypeScript needs `mqtt`'s bundled type
> declarations at build time even though the emitted server loads the package only when lightning
> is actually requested, so `--omit=optional` belongs to the published package, not to a build from
> a clone.

## Coverage & Limitations

Being honest about what free public data can and can't do:

| Capability | Global | US-only |
|-----------|--------|---------|
| Forecasts (up to 16 days) | ✅ (in Malaysia, the official MET Malaysia district forecast below the model forecast, daily, up to 7 days; in Canada, Environment Canada's own worded forecast below the model forecast, daily, up to 7 days, where a listed place is within 10 km) | Richer detail via NOAA, but NOAA publishes only 7 days daily / ~6.5 days hourly — a longer request is disclosed, not silently truncated |
| Historical weather (1940+) | ✅ (>7 days old; in Sweden and Switzerland, measured SMHI or MeteoSwiss daily values below the model data, where a suitable station is near; in England, measured rain in the last 24 hours, where a rain gauge is near) | Station-level detail for last 7 days |
| Air quality, marine, radar, lightning | ✅ | — |
| Current conditions | ✅ (model data, or real station observations via `source="metar"`; in Singapore, measured NEA readings below either one; in Canada, a measured ECCC station reading below either one, where a station is near) | Station observations via NOAA (richer detail) |
| Weather alerts | ✅ US, Canada, 38 European countries, India, the Philippines, Indonesia, Mexico, Brazil, Argentina, Thailand, Colombia, Saudi Arabia, New Zealand, the Solomon Islands, the Turks and Caicos Islands, Botswana, Belize, Madagascar, Nigeria, Costa Rica, Ecuador, Panama, Paraguay, Libya, Qatar, Bahrain, Tanzania, Cameroon, Egypt, the Dominican Republic, and Japan keyless; ~45+ more territories with an optional key | NWS zone-level precision; Europe, India, the Philippines, the Solomon Islands, the Turks and Caicos Islands, Botswana, Belize, Madagascar, Nigeria, Costa Rica, Ecuador, Panama, Paraguay, Libya, Qatar, Bahrain, Tanzania, Cameroon, Egypt and the Dominican Republic country-level; Indonesia, Mexico, Brazil, Argentina, Thailand, Colombia, Saudi Arabia and New Zealand polygon-level; Japan warning-area level |
| River conditions | ✅ (GloFAS modeled discharge; Environment Agency gauge observations in Great Britain; ECCC hydrometric station observations in Canada, unbanded; measured gauges on the federal waterways in Germany and at the public stations in France, below the modeled answer) | Gauge observations + official flood stages via NWPS |
| Wildfires | ✅ (FIRMS satellite detections; EFFIS fire danger forecast in Europe, North Africa and much of the Middle East) | Named incidents with acreage + containment via NIFC |
| Fire weather (`get_current_conditions`) | ✅ (computed Fosberg index + dryness context) | NOAA-published Haines, grassland, red-flag indices; the county's (or county-equivalent's) weekly US Drought Monitor categories on every source |
| Aviation weather (TAF, METAR, SIGMETs, pilot reports) | ✅ (international SIGMETs as received by the Aviation Weather Center) | G-AIRMETs (contiguous US only) |
| Pollen | 🇪🇺 Europe keyless (CAMS, grains/m³); elsewhere needs an optional key | Universal Pollen Index with `GOOGLE_POLLEN_API_KEY` |

- **A US hourly forecast and a US daily forecast come from the same NOAA product, and that product is human-adjusted.** Its precipitation probability is a chance over the whole grid box, republished on the forecaster's cadence rather than a model run's, so at hourly resolution it can legitimately disagree with `source="openmeteo"`'s faster model view — neither is wrong. `source="auto"` picks NOAA on geography alone and now says so on every hourly response, with the `**Updated:**` header line showing when NOAA last published the grid. Daily forecasts are unaffected.
- European alerts are matched at **country level** — most of the keyless MeteoAlarm feeds carry no region polygons, and the server reads them for Norway, Sweden, Switzerland, the United Kingdom, Estonia and Latvia only, so warnings for a large country may not affect the requested point; the output says so. In mainland Norway, Sweden, Switzerland, the United Kingdom, Estonia and Latvia the warnings for the point come first and the others follow. The drawn areas are rough, so none for the point is not an all-clear, and a warning drawn within 5 km counts as one for the point. The Netherlands, and any other country whose full list is too slow or too large to load, is read from MeteoAlarm's short list, which leaves out warnings that start after tomorrow and warnings with no end time; the output says so and never gives an all-clear. The feeds of France, the Netherlands and Norway do not cover their overseas places (Réunion, Bonaire and others): there the answer says that no warnings were checked and that this is not an all-clear, and names the official service where there is one. For Svalbard and Jan Mayen the server reads MET Norway's own warnings and matches them to the point; it never gives an all-clear there, because land warnings were seen only for the area around Longyearbyen. The avalanche danger in Norway and Svalbard is NVE's level for a whole region, not for one slope; the heights and slope directions of each avalanche problem are shown at `standard` and `full`, but other slopes can be dangerous too; 22 of the 46 regions get a warning only at level 4 or 5, and no level does not mean no danger. Read the whole bulletin at varsom.no before you go. NVE's landslide warnings on the mainland start at yellow level and cover today and the next two days, and a landslide can also happen without a warning. When MeteoAlarm's list for Norway cannot be read, the answer comes from MET Norway and NVE, flood warnings included, and never has an all-clear. Malta gets no all-clear either, because its feed has not been seen to hold a warning. The Environment Agency flood warnings added for a point in England are different: the Environment Agency matches them to flood areas within 1 km of the point. Canadian alerts use a real bbox query with polygon-backed features.
- **Indonesian, Mexican, Brazilian, Argentine, Thai, Colombian, Saudi Arabian and New Zealand alerts are matched by the alert's own polygon** (Mexican alert text is Spanish, shown as SMN-CONAGUA published it; SMN-CONAGUA draws only parts of the states it names, so a Mexican point outside every drawing gets no ✅ while a warning is in force, and each warning not drawn over it is listed in one line with its event, severity and states as published; Brazilian alert text is Portuguese, shown as INMET published it, with no translation; Argentine alert text is Spanish, shown as SMN published it; Thai alerts show TMD's English text; Colombian alerts show IDEAM's English text; a New Zealand polygon that crosses 180° longitude is matched correctly), and **Japanese alerts by JMA warning area**, so a warning is shown in full only when it actually covers the requested point — finer than Europe's country-level matching. The one exception is Tierra del Fuego, where a warning that names the place is shown even when it draws another one. A few remote places, such as Fernando de Noronha, Tierra del Fuego, Isla del Coco and Sable Island, get no ✅ when nothing is listed for them, because this server has not seen that the national source serves them (full list in the [tool reference](./docs/TOOLS.md)). Japan resolves to one of the 143 areas JMA itself publishes warnings for; a point outside all of them, or one whose area is missing from the office's own bulletin, says so rather than reporting an all-clear. **Indian alerts are currently country-level**: SACHET publishes each alert's geometry from a separate endpoint that is not reliably reachable from servers, so Indian warnings are listed with an explicit note that they may not affect your exact location, exactly as Europe's are. **Warnings for the Philippines, the Solomon Islands, the Turks and Caicos Islands, Botswana, Belize, Madagascar, Nigeria, Costa Rica, Ecuador, Panama, Paraguay, Libya, Qatar, Bahrain, Tanzania, Cameroon, Egypt and the Dominican Republic are also listed for the whole country**, with the same note, because the areas their feeds draw can leave out places that the warnings name. The areas drawn for Libya, Tanzania, Cameroon and Egypt were not measured, so they are not trusted either. In every country in this list except the Philippines and the Solomon Islands, read the description to see which places are meant: the area line can be vague or wrong. In Ecuador, read both: several warnings can carry the same description. A Paraguayan warning may not name its place at all, because the place is only on the publisher's own map. Warnings are in Spanish for Costa Rica, Ecuador, Panama, Paraguay and the Dominican Republic and in Arabic for Libya, shown as published with no translation. Six countries send each language through a feed of its own: the Turks and Caicos Islands (English, Haitian Creole and Spanish), Qatar, Bahrain and Egypt (English and Arabic), Tanzania (English and Swahili) and Cameroon (French and English). The server reads every feed, a ✅ needs every feed, and a feed that could not be read is named. In Qatar, Tanzania, Cameroon and Egypt each message is listed on its own, so one warning can appear once in each language. Cameroon, Egypt and the Dominican Republic never get a ✅: Cameroon ends some warnings hours before their own text does, Egypt sends few warnings through its feeds, and INDOMET's list for the Dominican Republic holds only its 50 newest messages, almost all about floods and heavy rain. When more Dominican warnings are in force than an answer shows, it names the areas of the rest. Any alert whose geometry cannot be loaded is always listed rather than dropped — never silently treated as "not near you".
- Outside the US, Canada, Europe, India, the Philippines, Indonesia, Mexico, Brazil, Argentina, Thailand, Colombia, Saudi Arabia, New Zealand, the Solomon Islands, the Turks and Caicos Islands, Botswana, Belize, Madagascar, Nigeria, Costa Rica, Ecuador, Panama, Paraguay, Libya, Qatar, Bahrain, Tanzania, Cameroon, Egypt, the Dominican Republic, and Japan, alerts need an optional [`GOOGLE_WEATHER_API_KEY`](#optional-api-keys); without one `get_alerts` says plainly that the region isn't covered rather than guessing. With a key, Google aggregates official national feeds for roughly 45 more territories — Australia among them, with [Google's coverage page](https://developers.google.com/maps/documentation/weather/coverage) as the authoritative list. Matching is by **provider polygon**, so coverage alignment may not be exact and an empty answer means "no alerts found", not a guarantee of coverage; the output says so both ways. Alert text appears in the publisher's source language. **The US, Canada, Europe, India, the Philippines, Indonesia, Mexico, Brazil, Argentina, Thailand, Colombia, Saudi Arabia, New Zealand, the Solomon Islands, the Turks and Caicos Islands, Botswana, Belize, Madagascar, Nigeria, Costa Rica, Ecuador, Panama, Paraguay, Libya, Qatar, Bahrain, Tanzania, Cameroon, Egypt, the Dominican Republic, and Japan never contact Google** — those authorities stay first choice, key or no key — unless the country of the point is not known and the point is outside the US and NWS territory boxes; then Google answers with no ✅ and says the national services were not checked. The overseas places of France, the Netherlands and Norway are another exception, except Svalbard and Jan Mayen: Google is asked there too, with no ✅. The Dominican Republic is the last exception: INDOMET's warnings need no key, and with a key Google is asked at the same time and its list is shown below INDOMET's, because neither list is complete. Neither gives a ✅. Near Canadian waters (41–84° N, 141–52° W) Environment Canada's marine warnings are read as well and follow Google's answer, and the note says instead that the country is unknown and Google's list may be incomplete. A key failure surfaces loudly rather than degrading to a possibly-false all-clear.
- International current conditions default to **model-interpolated** values at the exact coordinates. `source="metar"` returns a **real instrument reading** instead — but from the nearest airport, which may be tens of km away and up to an hour old. The output always names the station, its distance and bearing, and the observation age, so the tradeoff is visible rather than assumed. METAR coverage follows airports, so remote land and open ocean have real gaps. In Singapore, and near an Environment and Climate Change Canada station in Canada, a separate section of measured readings follows either answer (see below).
- Historical data older than 7 days comes from reanalysis models (9–25km grid), not direct station observations. The newest values are from a weather model and can still change. The exceptions are the station sections at the end of an answer: the official daily station record in the US, the measured daily values of SMHI in Sweden and MeteoSwiss in Switzerland, and the measured rain of the Environment Agency in England (see below).
- Non-US wildfire results are **satellite heat detections, not managed incidents** — no fire names, sizes, or containment percentages exist in the data, detections can include industrial heat sources or agricultural burns, and a clear result is not an all-clear (cloud cover hides fires; small or new fires evade detection). The output frames all of this explicitly. Keyless data covers the last 24 hours; an optional free [`FIRMS_MAP_KEY`](https://firms.modaps.eosdis.nasa.gov/api/map_key/) unlocks targeted queries and up to 5 days of detection history (`day_range`).
- The EFFIS fire danger section on `get_wildfire_info` is a **forecast of fire weather for a grid cell of about 8 km, not a report of fires**. A Low class does not mean that nothing is burning, and it can appear under a detected fire nearby. EFFIS publishes no value for some cells, and for some cells only at some times of year; the section then says so and gives no class. It is left out silently when EFFIS cannot be reached, so its absence says nothing about the fire danger. `get_weather_summary` does not include it.
- Frostbite-risk and heat-stress (WBGT) lines, on current conditions (every source, including `source="metar"`) and on forecast days (both the NOAA and Open-Meteo paths), are **estimated by this server** from temperature, humidity, and wind — not agency-published ratings. The exception is the NOAA forecast's heat line: where the NWS grid publishes a usable WBGT forecast for the day, the line uses NWS's value, says `(NWS forecast)`, and carries no full-sun caveat; the estimate below applies where it does not. The NWS HeatRisk line on NOAA forecast days (contiguous US) is NWS's own rating, in NWS's words. The WBGT in the Singapore section on current conditions is also outside this: NEA measured it, the level word is NEA's, and it does not change the estimated line above it. Where NWS publishes a wind chill (a NOAA station on current conditions, the NWS grid on a NOAA forecast), the frostbite line bands off that published value; elsewhere the wind chill is computed with the standard 2001 North American model; the frostbite time bands are adapted from Environment Canada's published categories and the estimated WBGT is the Australian Bureau of Meteorology's *simplified* estimate, which assumes full sun and light wind and so can overestimate in shade or overcast; the heat line says so when the reading is at night or under an overcast sky. Exertion thresholds also genuinely shift with acclimatization. Treat both as context, not as an occupational-safety determination.
- Non-US fire weather on `get_current_conditions` is a **Fosberg Fire Weather Index computed by this server** from current model values — or, with `source="metar"`, from the station's reported values — not an agency-published rating — US locations get NOAA's own Haines/grassland/red-flag indices instead. The output says which it is and defers to national fire authorities; its category bands are a project heuristic. The fire danger forecast on `get_wildfire_info` is a different index: it uses EFFIS's own Fire Weather Index and EFFIS's own classes, so the two are not comparable.
- The US Drought Monitor line in the fire-weather section is **county level**: its percentages are shares of the county's (or county-equivalent's) area on the latest weekly map, not a reading at the point. It appears only where Census.gov returns a county and USDM publishes a statistic for it, and it is left out silently when either lookup fails, so its absence does not mean there is no drought.
- The mountain snowpack section on current conditions is **measured at the SNOTEL site, not at the requested point**, and snowpack changes sharply with elevation and exposure; the section names the site's elevation and its distance and direction from the point, and says so on every answer. It appears only within 25 km of an active SNOTEL site (western US and Alaska) and is left out silently when NRCS cannot be reached, so its absence does not mean there is no snow. `get_weather_summary` does not include it.
- The measured Singapore readings on current conditions are **single stations, not the requested point**. Each line uses the nearest station within 10 km that has a value, so the lines can name different stations, and NEA may correct a reading later. Rain is one gauge's total for 5 minutes, so `0.0 mm` does not mean it is dry where you are. The level word is NEA's own, and the section is not heat advice. Readings over 60 minutes old are not shown. A line or the whole section is left out silently when data.gov.sg cannot be reached, so a missing one says nothing about the heat or the rain. Wind is not included, and neither is the section in `get_weather_summary`.
- The Singapore air quality section on `get_air_quality` is **measured for five regions, not for the requested point**. The server does not choose a region for you, because the positions NEA publishes are map labels and not boundaries. The PSI covers 24 hours and the PM2.5 covers one hour. The PSI is Singapore's own index, with NEA's own words, and cannot be compared with the US or European AQI in the same answer, which comes from a model. Readings over 2 hours old are not shown. A column or the whole section is left out silently when data.gov.sg cannot be reached or the server cannot confirm that the place is in Singapore, so its absence says nothing about the air quality. `get_weather_summary` does not include it.
- The US smoke forecast on `get_air_quality` is **a model value, not a measurement**. It is smoke from fires only, from one run of NOAA's RAP model, and the amounts can be wrong by a factor of two or more. A fire that started after the run is not in it. The section appears only from 5 μg/m³, this project's own limit, and is left out silently below that, outside the model's area, when the run is more than 30 hours old and when the source cannot be reached. So **its absence does not mean clean air**. `get_weather_summary` does not include it. For measured smoke see [fire.airnow.gov](https://fire.airnow.gov/).
- The MET Malaysia section on daily forecasts is **one forecast for a whole district, not for the requested point**. The boundaries are simplified, so a point close to a district line can get the neighbour's forecast. A few districts that MET Malaysia forecasts separately, Bario among them, show the older district with a line that says so. Lojing and some small islands, such as Sipadan, have no section. The source gives no issue time. The wording is translated from Malay by this server. It is not a warning service. The section is left out silently when the source is slow, limits requests or fails, or when the server cannot confirm that the place is in Malaysia, so its absence says nothing about the weather. `get_weather_summary` does not include it.
- The Environment Canada section on daily forecasts is **one forecast for a whole region, not for the requested point**. It is for the nearest city or named place within 10 km with a forecast from the last 18 hours, and it names the place, its distance, the region and the issue time. In the mountains that place can be far above or below your point. The text is Environment Canada's own English, in metric units whatever your unit settings. A period that has already ended can still be listed. It is not a warning service: use `get_alerts` for warnings. The section is left out silently when no place qualifies, when ECCC is slow or cannot be reached, or when the server cannot confirm that the place is in Canada, so its absence says nothing about the weather. `get_weather_summary` does not include it.
- The measured Canadian reading on current conditions is **one station, not the requested point**. It is the nearest Environment and Climate Change Canada station within 25 km with a usable temperature, and it can be much higher or lower than your point, so the section gives its elevation. It can also repeat the station that `source="metar"` shows. Stations report once an hour, so an age of up to about 80 minutes is normal; a report over 90 minutes old is not shown. Precipitation is the hour's total at that station and counts melted snow, so `0.0 mm` does not mean it is dry where you are. The section is left out silently when no station has a usable report, when ECCC cannot be reached, or when the server cannot confirm that the place is in Canada, so its absence says nothing about the weather. `get_weather_summary` does not include it.
- The measured Swedish values on historical weather come from **stations, not the requested point**. The high and low come from one SMHI station within 25 km, and precipitation from its own nearest one. The days are not local calendar days: the high and low cover the 24 hours to 18:00 UTC, and precipitation covers the 24 hours from 06:00 UTC (07:00 UTC in some old data). Almost every recent temperature has a dagger (†), SMHI's mark for a value that is suspect or aggregated, such as recent data that is not checked yet. `no value` is a day with no usable value, not zero. The section comes after all the hourly blocks, covers the whole range whatever `limit` is, and has daily rows for ranges up to 31 days. It is left out silently when no station has enough days, when SMHI is slow or cannot be reached, or when the server cannot confirm that the place is in Sweden, so its absence says nothing about the weather.
- The measured Swiss values on historical weather also come from **stations, not the requested point**. A MeteoSwiss station is used only within 25 km of the point and within 200 m of its elevation, so a mountain village can have no section. The high and low come from one station, and precipitation from its own nearest one. The days are not local calendar days: the high and low cover the 24 hours of the date in UTC, and precipitation covers the 24 hours from 06:00 UTC. Values from the last two months may not be checked yet. **From 1 January until MeteoSwiss rewrites its history files (18 February in 2026), it publishes no daily values for the year before, so a range in that year has no section.** `no value` is a day with no usable value, not zero. The section comes after all the hourly blocks, covers the whole range whatever `limit` is, and has daily rows for ranges up to 31 days. It is left out silently when no station qualifies, when MeteoSwiss is slow or cannot be reached, or when the server cannot confirm that the place is in Switzerland, so its absence says nothing about the weather.
- The measured rain in England on historical weather comes from **one rain gauge, not the requested point**. It is there only when the range includes today or yesterday, and only from a gauge within 10 km. It covers the 24 hours up to the gauge's newest reading, not a calendar day, so it can differ from the model's figures above it. A blocked or frozen gauge can read too low or zero, and snow is not measured well. It is left out silently when none of the nearest three gauges has enough readings, when the Environment Agency is slow or cannot be reached, or when the server cannot confirm the country, so its absence does not mean that it was dry.
- The highest level on record at an English river gauge is **a past high, not a flood level**: flooding can start well below it. It is shown for the nearest 5 gauges only, beside the typical range, and it is left out when the Agency's own numbers contradict it.
- Canadian river readings come from ECCC hydrometric stations and are **observed but unbanded**: ECCC publishes no flood thresholds, so the output shows no flood category and points to the provincial river forecast centre. Each level is a height above the station's own datum, not a water depth, and the output says so.
- Outside the US, Great Britain and Canada, the main river answer is **modeled** discharge, not observed, and has no official flood-stage thresholds — levels are shown relative to recent history and the forecast ensemble. The ~5km model grid means the reported channel may be a few km from the requested point; the output says so when it is.
- The measured river gauges for Germany cover **federal waterways only**, within 25 km, so many rivers and places have none. The readings are raw data that WSV has not checked. A level is a height above the gauge's zero point or above sea level, not a water depth, and no flood level is given. The gauges can be on a different river from the modeled answer above them. The section is left out silently when PEGELONLINE cannot be reached, or when a country lookup is needed and fails, so its absence says nothing about the river.
- The measured river gauges for France come from the 40 stations nearest to the place, within 25 km. The readings are raw data. A level is counted from the station's own zero, which at some stations is sea level; it is not a water depth, and levels at two stations cannot be compared. No flood level is given. A reading over 6 hours old, or one that the publisher marks as doubtful, is not shown. In a flood a gauge is more often doubtful. The section is left out silently when Hub'Eau cannot be reached or is slow, or when a country lookup is needed and fails, so its absence says nothing about the river; when Hub'Eau is slow, a second call about half a minute later normally has it. For flood warnings on the main monitored rivers of mainland France, see [Vigicrues](https://www.vigicrues.gouv.fr/); in the overseas departments, ask the local services.
- Pollen is **Europe-only without a key**: it rides the CAMS European model on the air-quality endpoint, which returns real grains/m³ in Europe and nothing anywhere else. An optional [`GOOGLE_POLLEN_API_KEY`](#optional-api-keys) fills the gap for 65+ countries including the US, as a grass/tree/weed Universal Pollen Index (0–5) rather than per-species counts. Europe keeps the richer keyless data and never contacts Google.
- Marine data has limited coastal accuracy and is **not suitable for navigation**.
- The rip current risk on `get_marine_conditions` is **the National Weather Service's word for a zone, not for one beach**, and **no line is not a low risk**. Low is not safe, and a day not listed is not a low risk. On 2026-12-21 only 13 NWS offices published the word, and none of them in Hawaii, northern and central California or the Pacific Northwest. A point at the water's edge can show nothing, because the NWS counts some points on the sand as sea: use the name of the town or a point a little inland. The line is left out silently when there is no current text or the request fails. The sea-state line below it is about waves only. Check the flags and ask the lifeguards, and use `get_alerts` for statements in force.
- The Australian wave buoy on `get_marine_conditions` is **one buoy's reading, not the sea state at the requested point**. It can be up to 50 km away and in different water, for example inside a bay. The data is not quality controlled, and a reading can be up to 6 hours old; its age is always shown. Many buoys go silent for days: on 2026-12-12 only 21 of about 78 had reported in the last 6 hours, and Melbourne and Perth had none to show. Bureau of Meteorology buoys are left out. When no buoy qualifies, the part is left out, and that says nothing about the sea.
- Lightning coverage varies by region (community-operated detector network).
- Open-Meteo's fair-use limit is 10,000 requests/day; the built-in cache makes this hard to hit in normal use.

## Development

```bash
npm run build          # Compile TypeScript
npm run typecheck      # Typecheck src/ and every test file
npm run dev            # Run in development mode
npm test               # Offline tests: unit + integration (what CI runs)
npm run test:live      # Live-network tests against the real upstreams, by hand
npm test && npm run test:live   # Run all 33,093 tests
npm run test:coverage  # Coverage report
npm run audit          # Dependency vulnerability scan
```

**Quality bar:** TypeScript strict mode, no `any` types, 100% test coverage on critical utilities (cache, validation, unit conversion, errors), 100% pass rate, minimal runtime dependencies.

Project structure, patterns, and contribution guidance:
- [CONTRIBUTING.md](./CONTRIBUTING.md) — how to contribute
- [CLAUDE.md](./CLAUDE.md) — architecture and development guide
- [docs/README.md](./docs/README.md) — complete documentation index

## Security

- All inputs validated (coordinates, dates, ranges) before any API call
- Error messages sanitized — no internal details leak to output
- Zero secrets by design: no keys means nothing to steal or misconfigure
- Automated dependency scanning (npm audit + Dependabot), minimal dependency footprint
- Security policy and supported versions: see [SECURITY.md](./SECURITY.md)

To report a vulnerability, see [SECURITY.md](./SECURITY.md).

## Documentation

- **[Examples](./examples/)** — realistic sessions in cities around the world: prompt → assistant answer → verbatim server output
- **[Tool Reference](./docs/TOOLS.md)** — all 21 tools: parameters, examples, sample output
- **[Client Setup](./docs/CLIENT_SETUP.md)** — step-by-step for 8 MCP clients
- **[Remote Hosting](./docs/REMOTE_HOSTING.md)** — run `weather-mcp-http` behind your own OAuth authorization server
- **[Error Handling](./docs/ERROR_HANDLING.md)** — how failures are reported
- **[Testing Guide](./docs/testing/TESTING_GUIDE.md)** — manual testing procedures
- **[Changelog](./CHANGELOG.md)** — version history
- **[Full documentation index](./docs/README.md)**

## Contributing

Contributions are welcome — this is a single-maintainer project and issues, PRs, and feedback genuinely help. See [CONTRIBUTING.md](./CONTRIBUTING.md).

## License

[MIT](./LICENSE) — free to use, modify, and distribute.

---

*Weather data provided by NOAA (including the Aviation Weather Center), the US Drought Monitor, USDA NRCS SNOTEL, the Regional Climate Centers (ACIS), Open-Meteo, MET Norway, the Norwegian Water Resources and Energy Directorate (NVE, www.varsom.no), USGS, NIFC, Copernicus EFFIS, the Environment Agency (England), the German Federal Waterways and Shipping Administration (WSV PEGELONLINE), Hub'Eau (hubeau.eaufrance.fr: PHyC, Service central Vigicrues and the station operators, Licence Ouverte), Australia's Integrated Marine Observing System (IMOS) and the Australian Ocean Data Network (AODN), Singapore's National Environment Agency (NEA), MET Malaysia, Environment and Climate Change Canada, the Swedish Meteorological and Hydrological Institute (SMHI), the Swiss Federal Office of Meteorology and Climatology (MeteoSwiss), RainViewer, and Blitzortung.org. This project is not affiliated with or endorsed by any of these providers. Do not rely on this server as your sole source for safety-critical decisions — always consult official warnings and forecasts.*

*Australian wave buoy data was sourced from Australia's Integrated Marine Observing System (IMOS) - IMOS is enabled by the National Collaborative Research Infrastructure strategy (NCRIS). AODN, CC BY 4.0. The buoys belong to several operators, among them the University of Western Australia, Deakin University (with the Victorian Coastal Monitoring Program), the NSW Nearshore Wave Data Program, and Flinders University with the South Australian Research and Development Institute (SARDI). The [AODN metadata record](https://catalogue-imos.aodn.org.au/geonetwork/srv/api/records/b299cdcd-3dee-48aa-abdd-e0fcdbb9cadc) lists every contributor and the credit each one asks for.*

*Singapore readings: contains information from the National Environment Agency's WBGT, rainfall, air temperature, relative humidity, 24-hour PSI and one-hour PM2.5 readings, accessed from data.gov.sg on the date shown in each answer, which is made available under the terms of the [Singapore Open Data Licence version 1.0](https://data.gov.sg/open-data-licence).*

*Rain in England: this uses Environment Agency rainfall data from the real-time data API (Beta), [Open Government Licence v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/). This server chooses the gauge, adds up the readings and converts the units.*

*Swedish station values: SMHI, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). This server chooses the stations and days and converts the units.*

*Swiss station values: Source: MeteoSwiss, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). This server chooses the stations and days and converts the units.*

*Malaysian district forecasts: MET Malaysia via data.gov.my, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), translated from Malay by this project. District boundaries: Department of Statistics Malaysia (DOSM), used under the [DOSM Open Data License](https://github.com/dosm-malaysia/data-open/blob/main/LICENSE.md). This project simplified the boundaries and matched them to MET Malaysia's districts. They are not official, and DOSM does not endorse this use.*
