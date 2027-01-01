# Weather MCP Server

[![npm version](https://badge.fury.io/js/@dangahagan%2Fweather-mcp.svg)](https://www.npmjs.com/package/@dangahagan/weather-mcp)
[![MCP Registry](https://img.shields.io/badge/MCP-Registry-blue)](https://registry.modelcontextprotocol.io/v0/servers?search=io.github.dgahagan/weather-mcp)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Tests](https://img.shields.io/badge/tests-43%2C846%20passing-brightgreen)](./docs/testing/TEST_SUITE_README.md)
[![Node](https://img.shields.io/badge/node-%3E%3D22.7-339933?logo=node.js&logoColor=white)](https://nodejs.org)

**Give your AI assistant real weather data — 21 tools, zero API keys, zero signup, zero cost.**

Weather MCP is a [Model Context Protocol](https://modelcontextprotocol.io) server that connects AI assistants (Claude, Cursor, Cline, Zed, and any other MCP client) to live weather data: forecasts, current conditions, alerts, air quality, marine conditions, lightning, radar, rivers, wildfires, aviation weather, and 85+ years of historical weather. It's built entirely on free public data sources, among them NOAA, Open-Meteo and the national weather services of many countries, so there is nothing to sign up for and no key to paste in. [All sources](./docs/DATA_SOURCES.md). (A few optional keys unlock extras — see [Optional API keys](#optional-api-keys) — but no tool ever requires one.)

> **This is not an official warning service.** Do not rely on it as your sole source for safety-critical decisions: always consult official warnings and forecasts. If an answer has no warning banner, or a section is missing, that is never an all-clear.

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

✅ **The official package is [`@dangahagan/weather-mcp`](https://www.npmjs.com/package/@dangahagan/weather-mcp)**, published from this repository. Copies under other npm scopes are not maintained here. [How to verify a release](./SECURITY.md#the-official-package)

## Why this server?

There are excellent commercial weather MCPs backed by paid APIs and full-time teams. If you need SLA-backed data, minute-level nowcasting, or premium global station coverage, they're worth a look — this project won't pretend otherwise.

Choose this one if you want:

- **Genuinely free** — every data source is a free public API. No trial that expires, no credit card, no rate-limited "free tier" bait.
- **No API keys** — install to first forecast in under a minute. Nothing to configure, nothing to leak into a repo. ([Four optional keys](#optional-api-keys) add extras if you want them; the default configuration needs none.)
- **Fully open source** — MIT licensed, readable TypeScript, 43,846 tests. Audit it, fork it, fix it.
- **Privacy-respecting** — your queries go directly from your machine to public weather APIs. No middleman server, and no telemetry unless you opt in. A bare place name (`London`) goes to Open-Meteo's geocoder as well as to the others, so that the answer can name other towns of that name; [SECURITY.md](SECURITY.md) lists what is sent where.
- **Breadth** — 21 tools covering weather, safety hazards (lightning, floods, wildfires), marine conditions, air quality, and historical data back to 1940. Most weather MCPs stop at forecasts.

The tradeoff is honest: US data (NOAA) is richer than international data (Open-Meteo), some tools are US-only, and free APIs come with fair-use rate limits. See [Coverage & Limitations](#coverage--limitations).

## Tools

All 21 tools, documented in detail in **[docs/TOOLS.md](./docs/TOOLS.md)**:

| Tool | What it does | Coverage |
|------|-------------|----------|
| `get_forecast` | Daily and hourly forecasts up to 16 days, a two-hour rain nowcast (North America, Central Europe, Nordic countries) and seasonal outlooks; optional climate normals, moon and twilight, solar, NWS discussion and model comparison | 🌍 Global |
| `get_current_conditions` | Temperature, wind, humidity and pressure now: NOAA stations in the US, model data elsewhere, or any airport's METAR worldwide; adds heat, cold, drought, snowpack and local station readings where they apply | 🌍 Global |
| `get_alerts` | Official warnings from the national service: US, Canada (marine warnings too), 38 European countries, Japan and 29 more countries and territories, plus flood warnings in England | [List of countries](./docs/COVERAGE.md#at-a-glance); more with an optional key |
| `get_historical_weather` | Hourly and daily weather from 1940 to now, with the snow on the ground from 1950; in the US, also official station records and storm reports; in Sweden, Switzerland, Germany, Austria, Belgium, Czechia, Finland, Denmark, Greenland, Slovenia, Estonia, Canada and Japan, also measured station values; in England, measured rain in the last 24 hours | 🌍 Global |
| `get_weather_summary` | Current conditions, forecast and alerts in one call (optionally air quality and lightning) | 🌍 Global |
| `search_location` | Geocode place names to coordinates ("Paris" → 48.85, 2.35) | 🌍 Global |
| `get_air_quality` | AQI, pollutants, UV and health guidance, with a forecast up to 7 days; pollen in Europe (worldwide with an optional key); Canada's official AQHI; Singapore's official PSI and measured PM2.5; in the US, NOAA's model forecast of smoke near the ground; in Europe, the wildfire smoke part of the modelled PM10 | 🌍 Global |
| `get_marine_conditions` | Waves, swell, currents, tides and sea surface temperature, up to 16 days; measured tides, water levels and buoys on US coasts and the Great Lakes, wave buoys in parts of Australia, and the sea level at French tide gauges; the daily rip current risk where the National Weather Service publishes it. Not for navigation | 🌍 Global |
| `get_weather_imagery` | Radar (static or a 2-hour loop) and GOES / Himawari-9 satellite imagery; `composite: true` returns a finished map image | 🌍 Where there is a radar or a satellite view |
| `get_lightning_activity` | Real-time strikes near a point, with a 4-level safety assessment | 🌍 Global |
| `get_river_conditions` | River levels and flow: gauges in the US (with flood stages and forecasts), Great Britain, Canada, Germany, France, Sweden, Czechia, Switzerland and Latvia; modelled discharge elsewhere | 🌍 Global |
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

Three MCP prompts give a client ready-made workflows. A prompt is listed only when the tools it uses are enabled. Details are in the [tool reference](./docs/TOOLS.md#prompts-and-server-instructions).

- **`severe_weather_briefing`**: the official warnings for a place first, then the hazards in the forecast.
- **`trip_weather_check`**: the forecast for a trip and any warnings.
- **`compare_places`**: the forecasts of two to five places, side by side.

## Feature highlights

- **[Best source for the place](./docs/FEATURES.md#smart-source-selection)** — NOAA in the US, Open-Meteo elsewhere, and MET Norway when one of them fails or is slow. On auto, Nordic minutely forecasts try MET Norway's radar first.
- **[Official warnings by country](./docs/FEATURES.md#international-weather-alerts)** — shown as the national service published them, with the service credited.
- **[Real station readings](./docs/FEATURES.md#real-observations-worldwide)** — NOAA stations in the US, and the nearest airport's report anywhere with `source="metar"`.
- **[How sure is the forecast?](./docs/FEATURES.md#model-agreement)** — compare five global models, or see the [spread inside one ensemble](./docs/FEATURES.md#ensemble-spread). A tight spread can still be wrong.
- **[Climate context](./docs/FEATURES.md#climate-context)** — how a day compares with normal, record highs and lows for the date in the US, and the [trend since 1950](./docs/FEATURES.md#climate-trend).
- **Special subjects** — [aviation](./docs/FEATURES.md#aviation-weather), [aurora and space weather](./docs/FEATURES.md#aurora-and-space-weather), [farming and soil](./docs/FEATURES.md#farming-and-soil), and [moon and twilight](./docs/FEATURES.md#astronomy-almanac).
- **[Saved locations](./docs/FEATURES.md#saved-locations)** — save "home" or "cabin" once, then ask by name.
- **Your units, local time** — imperial or metric, for the whole server or for one question. Times are in the local time of the place, except where a subject uses UTC, such as aviation.
- **[Remote hosting](./docs/REMOTE_HOSTING.md)** — run your own instance over HTTP, behind your own OAuth server. There is no public instance.

All features in detail: **[docs/FEATURES.md](./docs/FEATURES.md)**.

## Data sources

All free, all public, no authentication required.

| Topic | Main sources |
|-------|--------------|
| [Forecasts and history](./docs/DATA_SOURCES.md#worldwide-models-and-place-names) | NOAA, Open-Meteo, MET Norway |
| [National services](./docs/DATA_SOURCES.md#forecasts-and-observations-other-countries) | Environment and Climate Change Canada, MET Malaysia, Singapore's NEA, SMHI, MeteoSwiss, the Finnish and Danish Meteorological Institutes, GeoSphere Austria, Deutscher Wetterdienst, Slovenia's ARSO, Czechia's CHMI, Latvia's LVĢMC, Belgium's RMI, the Netherlands' KNMI, MET Norway, and the provinces of South Tyrol and Trento (Italy) |
| [Official warnings](./docs/DATA_SOURCES.md#official-warnings) | NOAA, Environment and Climate Change Canada, EUMETNET MeteoAlarm, the Japan Meteorological Agency and 29 more national feeds |
| [Rivers, coasts and sea](./docs/DATA_SOURCES.md#rivers-coasts-and-sea) | NOAA, Environment Agency, PEGELONLINE, Hub'Eau, SMHI, CHMI, FOEN, LVĢMC, IMOS/AODN, Shom, Open-Meteo |
| [Wildfires](./docs/DATA_SOURCES.md#wildfires) | NIFC, NASA FIRMS, Copernicus EFFIS |
| [Imagery and lightning](./docs/DATA_SOURCES.md#imagery-and-lightning) | RainViewer, NASA GIBS, Blitzortung.org |

Every source, with its licence and the credit it asks for: **[docs/DATA_SOURCES.md](./docs/DATA_SOURCES.md)**. More credits are at the [end of this page](#license).

**Licences that ask for a credit:**

- **[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/):** MET Norway (forecasts and warnings), MET Malaysia (forecasts and warnings), SMHI, MeteoSwiss, the Finnish Meteorological Institute, the Danish Meteorological Institute, GeoSphere Austria, Deutscher Wetterdienst (DWD), the Czech Hydrometeorological Institute (ČHMÚ), the Autonomous Province of Trento (Meteotrentino), IMOS / AODN, Copernicus EFFIS, the WSL Institute for Snow and Avalanche Research SLF (https://www.slf.ch), the avalanche warning services of Tyrol, Carinthia, South Tyrol and Trentino (https://avalanche.report), Salzburg, Styria, Upper Austria and Lower Austria, AINEVA (https://bollettini-en.aineva.it) with the services of Piedmont, Aosta Valley, Lombardy, Veneto and Friuli Venezia Giulia, GeoNames cities500 (time zones of border towns, simplified), and the warnings of PAGASA (Philippines), SMN-CONAGUA (Mexico), SMN (Argentina), IDEAM (Colombia), Office National de la Météorologie (Algeria), NCM (Saudi Arabia) and MetService (New Zealand).
- **Environment and Climate Change Canada:** contains information licenced under the [Data Server End-use Licence](https://eccc-msc.github.io/open-data/en/licence/) of Environment and Climate Change Canada.
- **Environment Agency (England):** [Open Government Licence v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/).
- **Hub'Eau (France):** Licence Ouverte (Etalab).
- **Shom (French tide gauges):** Licence Ouverte 2.0; `REFMAR. http://dx.doi.org/10.17183/REFMAR#RONIM` and `REFMAR. http://dx.doi.org/10.17183/REFMAR#PARTENAIRES`.
- **NVE Varsom (Norway):** [NLOD, compatible with CC BY 3.0](https://creativecommons.org/licenses/by/3.0/no/deed.no).
- **Japan Meteorological Agency:** Government Standard Terms of Use; `出典：気象庁ホームページ`.
- **BMKG (Indonesia):** `Sumber: BMKG`. **INMET (Brazil):** reproduction permitted with the source cited.

Open-Meteo allows 10,000 requests/day for non-commercial use; caching keeps typical AI usage far below that. Please respect the upstream providers' fair-use terms.

## Installation

**npx (recommended):** use the command or the config block [at the top of this page](#weather-mcp-server). It always runs the latest version. You need Node.js 22.7.0 or newer.

**Claude Desktop (macOS and Windows), no Node.js and no JSON:** download [`weather-mcp.mcpb`](https://github.com/weather-mcp/weather-mcp/releases/latest/download/weather-mcp.mcpb) and open it. Claude Desktop shows an install dialog. The file is checked with plain Node.js. It has not been tried in Claude Desktop itself. [Steps and settings](./docs/CLIENT_SETUP.md#install-the-bundle)

**Docker (Linux, macOS, Windows), no Node.js:**

```bash
docker run -i --rm \
  -v weather-mcp-data:/home/node/.weather-mcp \
  -e ENABLED_TOOLS=all \
  ghcr.io/weather-mcp/weather-mcp:latest
```

Your MCP client must start this command. Keep `-i`: without it the server exits at once and the client gets no reply. The volume keeps your saved locations. The client config, version tags, Podman and folders are in [docs/CLIENT_SETUP.md](./docs/CLIENT_SETUP.md#option-3-docker-or-podman).

**Global install:**

```bash
npm install -g @dangahagan/weather-mcp
```

Then set `weather-mcp` as the command in your client's config, with no arguments.

**From source:** see [docs/CLIENT_SETUP.md](./docs/CLIENT_SETUP.md#option-2-from-source).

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

**Most users need zero configuration.** Everything below is optional. Settings go in your MCP client config's `env` block:

```json
{
  "mcpServers": {
    "weather": {
      "command": "npx",
      "args": ["-y", "@dangahagan/weather-mcp@latest"],
      "env": {
        "ENABLED_TOOLS": "all",
        "WEATHER_UNITS": "metric"
      }
    }
  }
}
```

| Variable | Default | Purpose |
|----------|---------|---------|
| `ENABLED_TOOLS` | `basic` | Which tools the client sees. See [Tool Selection](#tool-selection) |
| `WEATHER_UNITS` | `imperial` | `imperial` or `metric`. See [Units & Localization](#units--localization) |
| `WEATHER_DEFAULT_LOCATION` | — | The place to use when a question names none: a saved alias, `lat,lon` or a place name |
| `HTTPS_PROXY` / `NO_PROXY` | — | Send the weather requests through a proxy |
| `LOG_LEVEL` | `1` | `0` (debug) to `3` (errors only). Logs go to stderr |

Every setting, with its limits (cache, timeouts, logging, lightning, a `.env` file): **[docs/CONFIGURATION.md](./docs/CONFIGURATION.md)**.

### Tool Selection

The default is a short list of tools, because every tool description takes up space in the model's context. [What each preset costs](./docs/CONFIGURATION.md#tool-selection)

| Preset | Tools |
|--------|-------|
| `basic` (default) | weather_summary, forecast, current_conditions, alerts, search_location, check_service_status |
| `standard` | basic + historical_weather, air_quality, and saved-location tools |
| `full` | everything — standard + marine, imagery, lightning, rivers, wildfire, aviation, space weather, agriculture, climate trend (same as `all`) |
| `all` | all 21 tools |

You can also add and remove single tools, for example `basic,+historical,+air_quality` or `all,-marine`.

### Units & Localization

The default is imperial (°F, mph, inHg, miles). Set `WEATHER_UNITS` to `metric` for °C, km/h, hPa and km. Each unit can also be set alone, such as wind in knots or a 24-hour clock, and you can ask for other units in a question. A few readings, such as US river stages in feet, keep their usual unit. [All unit settings](./docs/CONFIGURATION.md#units--localization)

## Optional API keys

**The default is the product.** Every one of the 21 tools works with zero keys, zero signup, and zero cost. Four optional keys each add one extra:

| Variable | Cost | What it adds |
|----------|------|--------------|
| [`NCEI_API_TOKEN`](https://www.ncdc.noaa.gov/cdo-web/token) | Free registration (email) | US climate normals from NCEI's own service (1981-2010). The newer 1991-2020 normals need no key |
| [`FIRMS_MAP_KEY`](https://firms.modaps.eosdis.nasa.gov/api/map_key/) | Free registration (email) | Targeted wildfire queries and up to 5 days of detection history |
| `GOOGLE_POLLEN_API_KEY` | Free tier, but needs a billing account. [Setup guide](./docs/GOOGLE_POLLEN_KEY_SETUP.md) | Pollen outside Europe, including the US |
| `GOOGLE_WEATHER_API_KEY` | Free tier, but needs a billing account. [Setup guide](./docs/GOOGLE_WEATHER_KEY_SETUP.md) | Official alerts for ~45+ more territories, Australia among them |

**The two Google keys are not free registrations:** Google requires a billing account with a payment method to issue them at all. No tool will ever require a key. Costs, the answer without each key, and the key policy: [docs/CONFIGURATION.md](./docs/CONFIGURATION.md#optional-api-keys).

## Optional dependency

Only `get_lightning_activity` needs the `mqtt` package, and you can [install without it](./docs/CONFIGURATION.md#optional-dependency).

## Coverage & Limitations

Free public data has limits. The most important ones:

- **Warnings:** `get_alerts` shows what the national service published. Many countries are listed as a whole, so a warning may not affect your exact place. Where the server has no source for a country, it says that the country is not covered. That is not an all-clear. [Weather alerts](./docs/COVERAGE.md#weather-alerts)
- **Missing sections:** many extra sections, such as station readings, smoke, rip current risk and snowpack, are left out without a message when their source fails or has nothing near. Their absence says nothing about the weather or the risk.
- **Model or measurement:** outside the US, current conditions are model values unless you ask for `source="metar"`; the report of a near station or airport follows them where there is one. Historical data older than 7 days is reanalysis on a 9–25 km grid, not a station record; in the US, Sweden, Switzerland, Germany, Austria, Belgium, Czechia, Finland, Denmark, Greenland, Slovenia, Estonia, Canada and Japan, station values follow it where a suitable station is near. [Current conditions](./docs/COVERAGE.md#current-conditions) · [Historical weather](./docs/COVERAGE.md#historical-weather)
- **Wildfires outside the US** are satellite heat detections, not managed incidents, and a clear result is not an all-clear. [Wildfires](./docs/COVERAGE.md#wildfires)
- **Rivers:** outside the US, Great Britain and Canada, the main answer is modeled flow with no official flood levels. Canadian readings, and the measured gauges in Germany, France, Sweden, Czechia, Switzerland and Latvia, have no flood levels either. [Rivers](./docs/COVERAGE.md#rivers)
- **Heat, frostbite and fire weather lines** are mostly this server's own estimates, not official ratings. [Details](./docs/COVERAGE.md#frostbite-and-heat-stress-lines)
- **Marine data** has limited coastal accuracy and is **not suitable for navigation**. A missing rip current line is not a low risk. [Marine conditions](./docs/COVERAGE.md#marine-conditions)
- **Lightning** coverage varies by region, because volunteers run the detectors.

The full table by capability and every limit by country: **[docs/COVERAGE.md](./docs/COVERAGE.md)**.

## Development

```bash
npm run build          # Compile TypeScript
npm run typecheck      # Typecheck src/ and every test file
npm run dev            # Run in development mode
npm test               # Offline tests: unit + integration (what CI runs)
npm run test:live      # Live-network tests against the real upstreams, by hand
npm test && npm run test:live   # Run all 43,846 tests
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
- **[Features](./docs/FEATURES.md)** — what each feature does, in detail
- **[Coverage & Limitations](./docs/COVERAGE.md)** — what the data can and cannot tell you, by topic and country
- **[Data sources](./docs/DATA_SOURCES.md)** — every source, with its licence and credit
- **[Configuration](./docs/CONFIGURATION.md)** — every setting and optional key
- **[Client Setup](./docs/CLIENT_SETUP.md)** — step-by-step for 8 MCP clients, and Docker
- **[Home Assistant, n8n and LangChain](./docs/INTEGRATIONS.md)** — how to connect each one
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

*Weather data provided by NOAA (including the Aviation Weather Center), the US Drought Monitor, USDA NRCS SNOTEL, the Regional Climate Centers (ACIS), [Open-Meteo](https://open-meteo.com/) ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)), MET Norway, the Norwegian Water Resources and Energy Directorate (NVE, www.varsom.no), USGS, NIFC, Copernicus EFFIS, the German Federal Waterways and Shipping Administration (WSV PEGELONLINE), the Environment Agency (England), Hub'Eau (hubeau.eaufrance.fr: PHyC, Service central Vigicrues and the station operators, Licence Ouverte), Shom and its REFMAR partners, Australia's Integrated Marine Observing System (IMOS) and the Australian Ocean Data Network (AODN), Singapore's National Environment Agency (NEA), MET Malaysia, Environment and Climate Change Canada, the Swedish Meteorological and Hydrological Institute (SMHI), the Swiss Federal Office of Meteorology and Climatology (MeteoSwiss), the [WSL Institute for Snow and Avalanche Research SLF](https://www.slf.ch), the avalanche warning services of six Austrian states, South Tyrol and Trentino, AINEVA with the services of five more areas of Italy, the Finnish Meteorological Institute, the Danish Meteorological Institute (DMI), GeoSphere Austria, the Deutscher Wetterdienst (DWD), the Slovenian Environment Agency (ARSO), the Czech Hydrometeorological Institute (ČHMÚ, CHMI in English), the Latvian Environment, Geology and Meteorology Centre (LVĢMC), the Royal Meteorological Institute of Belgium (RMI), the Royal Netherlands Meteorological Institute (KNMI), EUMETNET MeteoGate, the Autonomous Province of Bolzano – South Tyrol, the Autonomous Province of Trento (Meteotrentino), RainViewer, and Blitzortung.org. This project is not affiliated with or endorsed by any of these providers. Do not rely on this server as your sole source for safety-critical decisions — always consult official warnings and forecasts.*

*Place names and countries come from the U.S. Census Bureau's geocoder, from © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors (Open Database License) through Nominatim, and from Open-Meteo.*

*Australian wave buoy data was sourced from Australia's Integrated Marine Observing System (IMOS) - IMOS is enabled by the National Collaborative Research Infrastructure strategy (NCRIS). AODN, CC BY 4.0. The buoys belong to several operators, among them the University of Western Australia, Deakin University (with the Victorian Coastal Monitoring Program), the NSW Nearshore Wave Data Program, and Flinders University with the South Australian Research and Development Institute (SARDI). The [AODN metadata record](https://catalogue-imos.aodn.org.au/geonetwork/srv/api/records/b299cdcd-3dee-48aa-abdd-e0fcdbb9cadc) lists every contributor and the credit each one asks for.*

*Singapore readings: contains information from the National Environment Agency's WBGT, rainfall, air temperature, relative humidity, 24-hour PSI and one-hour PM2.5 readings and its two-hour weather forecast, accessed from data.gov.sg on the date shown in each answer, which is made available under the terms of the [Singapore Open Data Licence version 1.0](https://data.gov.sg/open-data-licence).*

*Swedish station values and river flow: SMHI, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). This server chooses the stations, days and hours and converts the units.*

*Swiss station values: Source: MeteoSwiss, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). This server chooses the stations, days and hours and converts the units.*

*Finnish, Danish, Greenlandic, Faroese, Austrian and German station readings, and Finnish, Danish, Greenlandic, Austrian and German daily station values: Finnish Meteorological Institute, Danish Meteorological Institute (DMI), GeoSphere Austria and Deutscher Wetterdienst (DWD), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). This server chooses the stations and days, leaves out the daily values of DMI that it cannot confirm, and converts the units.*

*Slovenian, Czech and Latvian station readings, Czech and Latvian river gauges, and Slovenian and Czech daily station values: Vir: Agencija Republike Slovenije za okolje; Czech Hydrometeorological Institute (ČHMÚ), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/); Latvian Environment, Geology and Meteorology Centre (LVĢMC), [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). This server chooses the stations and converts the units.*

*Estonian daily station values: Estonian Environment Agency (Keskkonnaagentuur), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). This server chooses the stations and days and converts the units.*

*Japanese daily station values: Source: Japan Meteorological Agency website (https://www.data.jma.go.jp/stats/etrn/index.php), [Public Data License (Version 1.0)](https://www.jma.go.jp/jma/en/copyright.html). This server chooses the stations and days and converts the units.*

*Swiss river and lake gauges: Source: Federal Office for the Environment FOEN (BAFU), "Hydrologische Beobachtungen", https://data.bafu.admin.ch/dataproduct-water-observations. This server chooses the stations and converts the units.*

*Belgian station readings and daily station values: Source: Royal Meteorological Institute of Belgium (RMI), the official source of the raw data (https://opendata.meteo.be/). This server chooses the station and converts the units.*

*Dutch station readings: Source: Royal Netherlands Meteorological Institute (KNMI), through EUMETNET MeteoGate, CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). This server chooses the station and converts the units.*

*Norwegian station readings: Source: Norwegian Meteorological Institute (MET Norway), through EUMETNET MeteoGate, CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). This server chooses the station and converts the units.*

*Station reports in 50 more countries: the national weather services named in each answer, through the WMO Information System (WIS2). This server chooses the station and converts the units.*

*Rain in England: this uses Environment Agency rainfall data from the real-time data API (Beta), [Open Government Licence v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/). This server chooses the gauge, adds up the readings and converts the units.*

*Malaysian district forecasts: MET Malaysia via data.gov.my, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), translated from Malay by this project. District boundaries: Department of Statistics Malaysia (DOSM), used under the [DOSM Open Data License](https://github.com/dosm-malaysia/data-open/blob/main/LICENSE.md). This project simplified the boundaries and matched them to MET Malaysia's districts. They are not official, and DOSM does not endorse this use.*
