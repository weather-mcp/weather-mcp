# Security Policy

## Supported Versions

Security fixes ship in a new release. Only the latest release is supported, and fixes are not backported.

| Version | Supported |
| ------- | --------- |
| Latest release | :white_check_mark: |
| Any older release | :x: Please upgrade |

## Reporting a Vulnerability

We take the security of the Weather MCP Server seriously. If you believe you have found a security vulnerability, please report it to us as described below.

### Where to Report

**Please do NOT report security vulnerabilities through public GitHub issues.**

Instead, use GitHub's private reporting form: [report a vulnerability](https://github.com/weather-mcp/weather-mcp/security/advisories/new). Only the maintainers can see it.

For a hardening idea that is not a vulnerability, a regular issue is fine.

### What to Include

Please include the following information in your report:

- Type of vulnerability (e.g., buffer overflow, SQL injection, cross-site scripting, etc.)
- Full paths of source file(s) related to the manifestation of the vulnerability
- The location of the affected source code (tag/branch/commit or direct URL)
- Any special configuration required to reproduce the issue
- Step-by-step instructions to reproduce the issue
- Proof-of-concept or exploit code (if possible)
- Impact of the issue, including how an attacker might exploit it

### Response Timeline

- **Acknowledgment**: We will acknowledge receipt of your vulnerability report within **48 hours**
- **Initial Assessment**: We will provide an initial assessment of the vulnerability within **7 days**
- **Fix Timeline**:
  - **Critical vulnerabilities**: Patch within 7-14 days
  - **High vulnerabilities**: Patch within 14-30 days
  - **Medium vulnerabilities**: Patch in next regular release
  - **Low vulnerabilities**: May be addressed in future releases

### Security Update Policy

- Security patches will be released as soon as possible after verification
- Security advisories will be published after patches are available
- CVE IDs will be requested for vulnerabilities when appropriate
- Security releases will be clearly marked in release notes

## Security Best Practices for Users

### The official package

**The official package is [`@dangahagan/weather-mcp`](https://www.npmjs.com/package/@dangahagan/weather-mcp)**, published from this repository via npm [trusted publishing](https://docs.npmjs.com/trusted-publishers). Every release carries a signed provenance attestation tying the tarball to the exact commit and workflow that built it — verify any version without installing it:

```bash
npm view @dangahagan/weather-mcp@latest dist.attestations
```

Republished copies of this server exist under other npm scopes. They are MIT-licensed forks, which the license permits, but they are not maintained here and are usually many versions behind. This issue tracker covers `@dangahagan/weather-mcp` only — for anything installed from another scope, please report it to that package's publisher.

### Dependency Security

`tz-lookup` and `astronomy-engine` are pinned to exact versions, because
`package-lock.json` is not published and a range would let your install pick up a
release nobody here has reviewed. Geohash encoding for lightning subscriptions is
vendored in `src/vendor/ngeohash.ts` (from `ngeohash` 0.6.4, MIT, notice kept in
the file) rather than installed.

`tools/mcpb/` holds the tool that packs the Claude Desktop file. It is a build tool with its own `package.json` and lockfile. It is outside the published package and outside the bundle, and it never runs on a user's machine. `npm audit` at the repository root does not see it, but GitHub's dependency alerts may list it. On 2026-12-12 `npm audit` in that folder reported 6 vulnerabilities (3 low, 3 high), with no fix available. The root causes are `tmp` (GHSA-52f5-9888-hmc6, low; GHSA-ph9p-34f9-6g65, high) and `zod` below 4.6.6 (GHSA-mrhx-c7xc-m3w5, high). The other entries inherit these. They are accepted because the tool runs only in the build, on this project's own files. Re-check them when upstream ships a fix. The bundle itself is not signed.

These are the runtime dependencies `package.json` declares:

- `@modelcontextprotocol/sdk` - Official MCP SDK from Anthropic
- `axios` - HTTP client for every upstream request
- `dotenv` - Environment variable loader
- `luxon`, `tz-lookup` - Time zones and local-time formatting
- `astronomy-engine` - Sunrise, sunset and moon phase
- `pngjs` - Decoding and encoding composited radar and satellite images
- `mqtt` (optional dependency) - The lightning feed. The server starts without
  it; only `get_lightning_activity` needs it
- `fast-xml-parser` - The project's first XML dependency, added for the
  national CAP alert feeds. Every document is refused before parsing if it
  carries a `<!DOCTYPE` declaration (defence in depth against the
  entity-expansion class; these feeds never use one), and well-formedness is
  checked with `XMLValidator` rather than trusting the parser, which is
  lenient by design and would otherwise accept malformed input silently.
- `express` - The HTTP server of the remote entry (`weather-mcp-http`) only.
  The MCP SDK already depended on it; it is declared so the entry does not
  rely on a transitive copy. The stdio entry never loads it
- `jose` - JWT access-token verification and the authorization server's JWKS,
  for `weather-mcp-http` only. The stdio entry never loads it

**Which advisories are reachable.** The package has two entry points, and they
load different code:

- `weather-mcp` (stdio, the default) constructs only the SDK's stdio transport.
  It never imports `express`, `jose`, or the SDK's HTTP transport, so an
  advisory in the `express` / `hono` subtree under the SDK is **not reachable**
  from it.
- `weather-mcp-http` (remote hosting) runs `express`, the SDK's Streamable HTTP
  transport (which uses `hono`'s Node adapter) and `jose` on every request. An
  advisory in that subtree **is reachable** for anyone running the HTTP entry,
  and is triaged as such.

**Automated Scanning:**

Run dependency audits regularly:
```bash
npm run audit
```

To automatically fix vulnerabilities (when safe):
```bash
npm run audit:fix
```

### GitHub Dependabot

We recommend enabling GitHub Dependabot for automated dependency updates:

1. Dependabot is enabled by default for public GitHub repositories
2. Configure `.github/dependabot.yml` if you want to customize update frequency
3. Review and merge Dependabot PRs promptly

This repository's own configuration watches the server's packages, the bundle tool in `tools/mcpb`, the GitHub Actions and the Docker base image.

Example `.github/dependabot.yml`:
```yaml
version: 2
updates:
  - package-ecosystem: "npm"
    directory: "/"
    schedule:
      interval: "weekly"
    open-pull-requests-limit: 10
```

### Environment Security

- Never commit `.env` files or API keys to version control
- The server reads no `.env` from its working directory, only the file `DOTENV_CONFIG_PATH` names, so a project an MCP client opens cannot configure it
- No tool requires a credential. Four optional keys add coverage (see [Optional API keys](docs/CONFIGURATION.md#optional-api-keys)); set them only in the environment
- Use environment variables for configuration (see [docs/CONFIGURATION.md](docs/CONFIGURATION.md))

### Deployment Security

- Run the server with minimum necessary privileges
- Keep Node.js updated to the latest LTS version
- Use `npm ci` instead of `npm install` in production for reproducible builds
- Consider running in a containerized environment for isolation

## Known Security Considerations

### No Credentials Required

Every tool works with no API key, token or account. Four optional keys (NCEI, NASA FIRMS, Google Pollen, Google Weather) extend coverage; see [Optional API keys](docs/CONFIGURATION.md#optional-api-keys).

### What leaves your machine, and what stays on it

**Stays on your machine:**

- **Cache**: Weather responses are cached in memory, and that cache is gone when the server exits. The exceptions are the climate-normals and climate-trend tables below
- **Saved Locations**: Aliases you save are stored in `~/.weather-mcp/locations.json`. On Linux and macOS, the server creates the directory `0700` and the file `0600`, so only your account can read them. A directory or file that already exists keeps its permissions. An install from an earlier version stays as it was until you run `chmod 700 ~/.weather-mcp && chmod 600 ~/.weather-mcp/locations.json`
- **Logging**: By default the server's stderr log carries no saved names, aliases, geocoding queries or notes, and rounds coordinates to about 1 km. A failed tool call is logged by tool name, error class, the names of the arguments that the tool declares and the number of any others, not by its arguments or message. A tool name that the server does not have is logged as `unknown`. Setting `LOG_PII=true` lifts this for local debugging. The MQTT broker URL's credentials are never logged under any setting
- **Analytics salt**: Only when analytics is enabled at the `detailed` level, and unless `ANALYTICS_SALT` is set, the server generates a random salt and stores it in `~/.weather-mcp/analytics-salt` (a new file is `0600`, a new directory `0700`). At any other setting no salt is generated and no file is created. The salt is never sent anywhere; it only makes the detailed-level session hash one-way. If the file cannot be written, the server keeps the salt in memory and makes a new one at the next start. An empty salt file is replaced with a new salt. A salt file the server cannot read is left untouched, and the server keeps a new salt in memory for that run. `ANALYTICS_SALT` supplies the salt without creating the file. A file left by an earlier version is unused unless `detailed` is enabled, and you may delete it
- **Climate-normals tables**: When `include_normals` computes normals from the Open-Meteo archive, the server keeps that location's 1991-2020 table in `~/.weather-mcp/archive-cache/`, one file of about 38 KB per location. The period is closed, so the files do not expire. The server creates the directory `0700` and each file `0600`; a directory that already exists keeps its permissions. Each file is named by a hash, but it holds its key, which includes the coordinates rounded to 2 decimal places (about 1 km). So the directory records which places normals were asked for. At most 500 files are kept, the oldest removed first, and a file over 256 KiB is not used. A file that fails validation is ignored, fetched again and replaced. A file the server cannot read, or a link or other non-file in its place, is ignored and never overwritten. To remove the record, delete the directory. To stop it, set `WEATHER_ARCHIVE_DISK_CACHE=false`; `CACHE_ENABLED=false` also turns it off
- **Climate-trend tables**: `get_climate_trend` keeps a location's annual table (1950 to the last complete year) in the same directory, one file of about 6 KB per location and last year, under the same modes, limits and switches. Only a table with every year complete is kept, and only once the last year ended more than 7 days ago; in the first days of January the table stays in memory only. Each file holds the coordinates rounded to 2 decimal places, so the directory also records which places climate trends were asked for

**Sent to other services:**

- **Weather data sources**: The coordinates of each request go to the service that answers it (see [Data sources](docs/DATA_SOURCES.md)). Some services are the exception and receive no coordinate. For the NOAA Storm Prediction Center, the server downloads the national outlook file or a day's national storm-report file and tests the point locally. For NOAA CO-OPS (Tides & Currents) and NOAA NDBC (buoys), it downloads the national station indexes and the national latest-observations file, picks the nearest station locally, and then asks CO-OPS only for that station's id. For the Australian wave buoys (IMOS/AODN), used by `get_marine_conditions`, the server downloads the last 7 hours of readings from every buoy in the national feed and picks the nearest one locally. The request carries no coordinate. A point outside a box drawn around Australia makes no request to AODN. The buoy client and section log no coordinate, buoy name, operator or request URL. For the rip current risk in `get_marine_conditions`, the server asks the National Weather Service for a surf zone forecast by the code of the local forecast office, never by a coordinate, and finds the zone in the text locally. The office and zone come from the point lookup at the same service that this tool already makes for every request, so no other service learns the coordinates. If that lookup failed, or caching is off, it is made once more with the same coordinates. A point outside boxes drawn around the US and its territories asks for no surf zone forecast, and neither does a place whose known country is not served by the National Weather Service. The rip current section logs no coordinate, office, zone or text. For the NOAA Space Weather Prediction Center (`get_space_weather`), it downloads four global files (the OVATION aurora grid, the planetary Kp file, the NOAA scales file and the SWPC watches and warnings log), which are the same for every point, and reads the point's grid cell locally. The US Drought Monitor receives only a county code (see the county lookup below). For USDA NRCS SNOTEL, used by the mountain snowpack section of `get_current_conditions`, the server downloads the whole national active-site list, picks the nearest site locally, and then asks NRCS for that site's data by its id alone, never by a coordinate. A point outside a box drawn around the western US and Alaska makes no SNOTEL request. For Singapore's National Environment Agency (NEA), used by the Singapore sections of `get_current_conditions` and `get_air_quality`, the server downloads national files from data.gov.sg: up to four files of station readings for the first, from which it picks the nearest stations locally, and two files of regional PSI and PM2.5 for the second. For the two-hour forecast section of `get_forecast` it downloads one more national file and picks the area locally. The requests carry no coordinate. A point outside a box drawn around Singapore makes no request to data.gov.sg, and neither does a place whose known country is not Singapore. The box also holds parts of Johor and the Riau Islands. The NEA client and both sections log no coordinate, station name, region or request URL. For MET Malaysia, used by the Malaysian section of `get_forecast`, the server downloads one national forecast file from data.gov.my and picks the district locally, from a boundary file in the package. The request carries no coordinate and no district. A point that is not in a Malaysian district or within 2 km of one makes no district forecast request to data.gov.my, and neither does a place whose known country is not Malaysia. For a place identified as Malaysian, `get_alerts` and the alerts section of `get_weather_summary` download the national warning list from data.gov.my, with no coordinate and no district in the request; the distance limit of the forecast does not apply to them. The MET Malaysia clients and section log no coordinate, district name or request URL. For the Swedish Meteorological and Hydrological Institute (SMHI), used by the Swedish station section of `get_historical_weather`, the server downloads the national station lists, picks the stations locally, and then asks SMHI for their files by station number, never by a coordinate. Those stations are within 25 km of the place, so the numbers show SMHI roughly which area was asked about. A point outside a box drawn around Sweden makes no request to SMHI, and neither does a place whose known country is not Sweden. The box also holds parts of Denmark, Norway and Finland; for raw coordinates there, the station lists can be downloaded but no station file is. The SMHI client and section log no coordinate, station name, station number or request URL. For the Swiss weather service (MeteoSwiss), used by the Swiss station section of `get_historical_weather`, the server downloads the national station list and data inventory, picks the stations locally, and then asks MeteoSwiss for their files by station code, never by a coordinate. Those stations are within 25 km of the place and near its elevation, so the codes show MeteoSwiss roughly which area was asked about. A point outside a box drawn around Switzerland makes no request to MeteoSwiss, and neither does a place whose known country is not Switzerland. The box also holds Liechtenstein and parts of France, Germany, Austria and Italy; for raw coordinates there, the two lists can be downloaded but no station file is. The MeteoSwiss client and section log no coordinate, station name, station code or request URL. For the Deutscher Wetterdienst (DWD) and GeoSphere Austria, used by the German and Austrian station sections of `get_historical_weather`, the server downloads the national station list, and for an older range DWD's list of its historical files, and picks the stations locally. It then asks DWD for the files of up to three stations for each of two products by station number, and GeoSphere Austria for the values of up to four stations by station number and dates, never by a coordinate. Those stations are within 25 km of the place and near its elevation, so the numbers show each service roughly which area was asked about, and the dates show GeoSphere Austria the period. A point outside the boxes drawn around the two countries makes no request to them, and neither does a place whose known country is another one. These clients and sections log no coordinate, station name, station number, date or request URL. For the Royal Meteorological Institute of Belgium (RMI), used by the Belgian station section of `get_historical_weather`, the server asks for the station list and for the values of the whole country between two dates, and picks the stations locally. So RMI learns that somebody asked about Belgium and the period, 14 days longer on each side, but no station and no coordinate. For the Czech Hydrometeorological Institute (CHMI), used by the Czech station section of `get_historical_weather`, the server downloads the national table of station places and the pages that list the files, picks the stations locally, and then asks for the files of up to two stations for each of two products by station number, and by month for this year, never by a coordinate. Those stations are within 25 km of the place and near its elevation, so the numbers show CHMI roughly which area was asked about, and the months the period. For the Finnish Meteorological Institute (FMI), used by the Finnish station section of `get_historical_weather`, the server asks for the stations of the whole country on the last day of the range and on the newest day, with one fixed box around the country, picks the stations locally, and then asks for the values of up to eight stations by station number and date, never by a coordinate. Those stations are within 25 km of the place and near its elevation, so the numbers show FMI roughly which area was asked about, and the dates the period. For the Danish Meteorological Institute (DMI), used by the Danish and Greenlandic station section of `get_historical_weather`, the server asks for the list of all stations in the range, picks the stations locally, and then asks for the hourly and daily values of up to three stations for each of two products by station number and date, never by a coordinate. For the Slovenian Environment Agency (ARSO), used by the Slovenian station section of `get_historical_weather`, it does the same with up to four stations for each product. Those stations are within 25 km of the place and near its elevation, so the numbers show DMI or ARSO roughly which area was asked about, and the dates the period. A point outside the boxes drawn around the two countries makes no request to them, and neither does a place whose known country is another one. These clients and sections log no coordinate, station name, station number, date or request URL. For the Environment Agency's rain gauges, used by the English rain section of `get_historical_weather` when the range includes today or yesterday, the server downloads the national list of rain gauges, picks the nearest ones locally, and then asks the Agency for the readings of up to three of them, one after another, by gauge number, never by a coordinate. Those gauges are within 10 km of the place, so the numbers show the Agency roughly which area was asked about. A point outside a box drawn around England makes no rain request, and neither does a place whose known country is not Great Britain. The box also holds Wales and parts of Scotland, France and Belgium; for raw coordinates there, the list can be downloaded, but no readings are unless the country is Great Britain. The rain client and section log no coordinate, gauge number or request URL. (The Agency's river gauges and flood warnings are not an exception: those requests carry the coordinates.) For Environment and Climate Change Canada's Air Quality Health Index (the AQHI section of `get_air_quality`), the server downloads the national list of AQHI communities, picks the nearest community locally, and then asks ECCC for that community's observation and forecast by its id alone, never by a coordinate. A point outside a box drawn around Canada makes no AQHI request. The AQHI client and section log no coordinate, community name or request URL. The NOAA Climate Prediction Center is not an exception. Its ENSO discussion page is the same for every point, but for the 6-10 and 8-14 day outlooks on `get_forecast` (daily or hourly, `days` of 6 or more), the server sends the coordinates, rounded to 2 decimal places, to NOAA's map service (`mapservices.weather.noaa.gov`). A point outside boxes drawn around the contiguous US, Alaska and Hawaii, or a place whose known country is not the US, makes no outlook request. The same map service gets the coordinates, rounded to 2 decimal places, from `get_air_quality` for the US smoke forecast. A point outside boxes drawn around the contiguous US, Alaska and Hawaii, or a place whose known country is not the US, makes no smoke request; raw coordinates in Canada or Mexico that lie inside a box do. `get_weather_summary` never makes one. The smoke client and section log no coordinate or request URL. The same map service also gets the coordinates, rounded to 2 decimal places, from `get_current_conditions` with `include_fire_weather` true, for the two drought outlook maps, but only after the county lookup below has named a US county. A point in no US county makes no drought outlook request. The drought outlook client and line log no coordinate, county or request URL. Copernicus EFFIS is not an exception either. When `get_wildfire_info` uses satellite detections, a point inside a box drawn around Europe, North Africa and much of the Middle East has its coordinates, rounded to 2 decimal places, sent to `maps.effis.emergency.copernicus.eu` for the fire danger section. A point outside that box makes no EFFIS request, and neither does an answer from NIFC. The EFFIS client and section log no coordinate, date or request URL. PEGELONLINE, the German river gauge service, is not an exception either. When `get_river_conditions` runs with `source` on `auto` (the default), a point inside a box drawn around Germany has its coordinates, rounded to 2 decimal places, sent to `www.pegelonline.wsv.de`. The box also holds parts of the neighbouring countries. A point outside it makes no PEGELONLINE request, and neither does any other `source`. The PEGELONLINE client and section log no coordinate, gauge name or request URL. Hub'Eau, the French river gauge service, is not an exception either. When `get_river_conditions` runs with `source` on `auto`, a place whose country is known to be France or one of its five overseas departments has its coordinates, rounded to 2 decimal places, sent to `hubeau.eaufrance.fr`, and then the codes of the 40 nearest stations. Any other place makes no Hub'Eau request, and neither does any other `source`. The Hub'Eau client and section log no coordinate, station name, station code or request URL. SMHI's river flow is an exception: for the Swedish section of `get_river_conditions` the server downloads one national file from `opendata-download-hydroobs.smhi.se` and chooses the stations itself, so SMHI receives no coordinate and no station number. The file is asked for only with `source` on `auto`, for a point inside the box drawn around Sweden whose country is not known to be another one. The client and the section log no coordinate, station, basin or request URL. The Czech Hydrometeorological Institute (CHMI) is an exception too: for the Czech section of `get_river_conditions` the server downloads the national station list from `opendata.chmi.cz`, picks the stations locally, and then asks for their files by station number, never by a coordinate. One answer asks for at most 6 files (12 with `detail: "full"`), all of stations within 25 km of the place, so the numbers show CHMI roughly which area was asked about. The list is asked for only with `source` on `auto`, for a point inside the box drawn around Czechia whose country is not known to be another one; a file only when the country is Czechia. For the Swiss section of `get_river_conditions`, the Federal Office for the Environment (FOEN) gets no coordinate either: the server asks `data.bafu.admin.ch` for the national station list, and then for the values of at most 12 stations by their numbers. All of them are within 25 km of the place, so the numbers show FOEN roughly which area was asked about. The list is asked for only with `source` on `auto`, for a point inside the box drawn around Switzerland whose country is not known to be another one; the values only when the country is Switzerland. For the Latvian section of `get_river_conditions`, the server asks `data.gov.lv` for the station list and the levels of the whole country and picks the stations locally, so LVĢMC gets no coordinate and no station number. A point outside the box drawn around Latvia makes no such request, and neither does a place whose known country is not Latvia. The client and the section log no coordinate, station, river or request URL. Environment and Climate Change Canada's station readings, used by the Canadian station section of `get_current_conditions`, are not an exception either. The server rounds the coordinates to 2 decimal places and sends a box around that point to `api.weather.gc.ca`. The request is made for any point inside a larger box drawn around Canada. That larger box starts at 41.6°N, so raw coordinates in much of the northern US are sent too. A point outside it makes no station request, and neither does a place whose known country is not Canada. The station client and section log no coordinate, station name or request URL. The Finnish Meteorological Institute (FMI) and the Danish Meteorological Institute (DMI), used by the measured station section of `get_current_conditions`, are not exceptions either. The server rounds the coordinates to 2 decimal places and sends a box of about 26 km around that point to `opendata.fmi.fi` for a point inside a box drawn around Finland, or to `opendataapi.dmi.dk` for a point inside boxes drawn around Denmark, Greenland and the Faroe Islands. DMI's terms say that it keeps the IP address, the query and the time of a request for up to 60 months. GeoSphere Austria, used by the same section for a point inside a box drawn around Austria, is an exception: the server downloads the station list and the readings of all stations of the country from `dataset.api.hub.geosphere.at`, with no coordinate, and picks the station locally. SMHI and MeteoSwiss, used by the same section for a point inside the boxes drawn around Sweden and Switzerland, are exceptions too: the server downloads the latest readings of all their stations, and MeteoSwiss's station list and data inventory, with no coordinate and no station number, and picks the station locally. The Deutscher Wetterdienst (DWD), used by the same section for a point inside a box drawn around Germany, is an exception too: the server downloads the station list from `opendata.dwd.de`, picks the stations locally, and then asks for the files of one station, or of two when the first has no usable reading, by station number, never by a coordinate. Those stations are within 25 km of the place, so the numbers show DWD roughly which area was asked about. The Slovenian Environment Agency (ARSO, `meteo.arso.gov.si`) and the Czech Hydrometeorological Institute (CHMI, `opendata.chmi.cz`), used by the same section for a point inside the boxes drawn around Slovenia and Czechia, are exceptions in the same way: the server downloads the station lists, picks the stations locally, and asks for the file of one station, or of two, by station number, never by a coordinate. For the Latvian Environment, Geology and Meteorology Centre (LVĢMC), the server asks the national portal `data.gov.lv` for the station list and the newest readings of the whole country, with no coordinate and no station number. The Royal Meteorological Institute of Belgium (RMI, `opendata.meteo.be`) is asked in the same way for all Belgian stations. So is the Autonomous Province of Bolzano – South Tyrol (`geoservices.buergernetz.bz.it`) for all its stations, for a point inside the boxes drawn around the places in Italy near them. The Autonomous Province of Trento (Meteotrentino, `dati.meteotrentino.it`) is asked for its station list and then for the readings of one or two stations by number, with no coordinate, for a point in Trentino or in a box around it. In 48 other countries (listed in [Station reports in 48 more countries](docs/TOOLS.md#station-reports-in-48-more-countries)), a section of the same tool gets station reports from a server of Environment and Climate Change Canada (`wis2-grep.weather.gc.ca`). The request holds a box of about 26 km around the coordinates, rounded to 2 decimal places, and no exact place. Raw coordinates on land in a country outside that list make this request too, because the country is not known yet; a place with a known country outside it does not. This client and section log no coordinate, station or request URL. For the Netherlands and Norway, the same section uses EUMETNET's MeteoGate (`api.meteogate.eu`): the server asks for the station list of the country, picks the stations locally, and asks for the values of one station, or of two, by station number, never by a coordinate. Those stations are within 25 km of the place, so the numbers show MeteoGate roughly which area was asked about. Open-Meteo, which gets the coordinates of the same request for the main report, also gets the places of up to ten of those stations, for their heights. These boxes also hold parts of the neighbouring countries, so raw coordinates there make the request too. Where two of the boxes overlap, raw coordinates make no request until the country is known, and then only the service of that country gets one. A point outside them makes no such request, and neither does a place whose known country is another one, or a call with `source` set to `metar` or `noaa`. The clients and the section log no coordinate, station name or request URL. Environment and Climate Change Canada's city forecasts, used by the Environment Canada section of `get_forecast`, are not an exception either. For a daily forecast, unless `source` is `noaa` or `compare_models` or `ensemble_spread` is set, the server rounds the coordinates to 2 decimal places and sends a box around that point to `api.weather.gc.ca`. The same larger box around Canada applies, so raw coordinates in much of the northern US are sent too, although the section is never shown there. A point outside it makes no city forecast request, and neither does a place whose known country is not Canada. The city forecast client and section log no coordinate, place name, region or request URL. MET Norway's forecast is not an exception either. The server asks for it for an `auto` `get_forecast`, or for the forecast in `get_weather_summary`, when Open-Meteo fails for a temporary reason, or when NOAA or Open-Meteo is slow or fails near the end of the call's time limit. It then sends the coordinates, rounded to 4 decimal places, to `api.met.no`, even if another service's forecast is shown in the end. MET Norway's [terms of service](https://docs.api.met.no/doc/TermsOfService) say that it stores the IP address and the coordinates of a request in its logs, in Oslo, Norway. `source: "openmeteo"` or `source: "noaa"` on a `get_forecast` or `get_weather_summary` call avoids this forecast request. For a minutely `get_forecast` on `source: "auto"` in Norway, Sweden, Finland (Åland included) and Denmark, the server sends the coordinates, rounded to 4 decimal places, to `api.met.no` first, for the radar nowcast, also when a weather model answers in the end. `source: "openmeteo"` avoids this request, and `get_weather_summary` never makes it. MET Norway's warning list is an exception. For a point in Norway, in Svalbard, on Jan Mayen or in the sea around those two, `get_alerts` and the alerts section of `get_weather_summary` download one national list from `api.met.no`, whatever the forecast `source`, and compare it with the point locally. The request carries no coordinate, but it shows MET Norway that a place in one of these areas was asked about. The client logs no coordinate, warning text or request URL. NVE's avalanche forecast is an exception too. For a point in mainland Norway or Svalbard, the same two tools download the outlines of all avalanche regions from `api01.nve.no`, find the region of the point locally, and then ask for the forecast of that region by its number and three dates. NVE gets no coordinate, but it learns in which region a place was asked about. The client logs no coordinate, region, forecast text or request URL. SLF's avalanche bulletin sends less: for a point in Switzerland, the same two tools download one file for the whole country from `aws.slf.ch` and find the region locally. SLF gets no coordinate and no region, and learns only that a place in Switzerland was asked about. The client logs no coordinate, region, bulletin text or request URL. The avalanche bulletins of Austria and Italy work in the same way: the outlines of the regions are in the package, the state, province or region of Italy is found locally, and its one file is downloaded from `avalanche.report`, `lawinen-warnung.eu` or `bollettini.aineva.it`. In the evening a second file is downloaded from `bollettini.aineva.it`, whose address has the date of today in Italy. The service gets no coordinate and no avalanche region, but it learns that a place in that state, province or region was asked about. That client logs only the number of the service, a status and an error code. NVE's landslide warnings are one more. For a point in mainland Norway, the same two tools ask `api01.nve.no` for the list of landslide warnings of the whole country by date, and then for each warning by its number. When MeteoAlarm's list for Norway could not be read, and only then, they ask for NVE's flood warnings in the same way. NVE gets no coordinate, and learns only that a place in mainland Norway was asked about. The client logs no coordinate, warning text or request URL. Saved-location names, aliases and notes are not sent
- **Place-name lookup**: A `city_name`, a `location_query`, or a `WEATHER_DEFAULT_LOCATION` place name is sent as you typed it to the geocoders, tried in turn: Census.gov (for queries that look like US places), Nominatim (OpenStreetMap) and the Open-Meteo geocoding API. A bare name (no comma, no digit, at most 100 characters) goes to the Open-Meteo geocoding API on the normal path too, also when another geocoder has already answered, so that the server can name other towns of the same name. A name with a comma or a digit goes there only when the others fail or find nothing
- **County lookup**: When `get_current_conditions` is called with `include_fire_weather` true, a point inside boxes drawn around the US and its territories has its coordinates (rounded to 4 decimal places) sent to the Census.gov geographies lookup, which returns the county. Only that county code then goes to the US Drought Monitor. The same lookup serves NOAA's drought outlook line: a named county is the condition for its two requests, described above. `get_weather_summary` never asks for fire weather, so it never makes any of these requests
- **Country lookup**: Tools that route by country (alerts, wildfire, rivers) send the coordinates to Nominatim's reverse lookup, unless the location already carries a country code. `get_air_quality` does the same for a point inside a box drawn around Canada that is within 25 km of an AQHI community, to decide whether the AQHI section applies. Separately, a `get_air_quality` request for a point where the server's US and Canada boxes overlap (about 41.6°N to 49°N across the contiguous US, and southeast Alaska with the neighbouring Yukon and British Columbia) sends the coordinates, rounded to 4 decimal places, to the same lookup to choose the primary AQI scale, when the location supplies no country code: coordinates, a coordinate `WEATHER_DEFAULT_LOCATION`, or a saved or geocoded place stored without one. With caching on (the default), a point that needs both answers makes one lookup. `get_air_quality` also makes the lookup, rounded to 4 decimal places, for a point inside the box drawn around Singapore when NEA's PSI or PM2.5 file has a current value to show and the location supplies no country code. Any other point makes no lookup for `get_air_quality`. The air-quality section of `get_weather_summary` makes no lookup; it uses only the country code its location resolver supplies. For the German river gauges, `get_river_conditions` makes the lookup, with the coordinates rounded to 4 decimal places, only for a point inside the box drawn around Germany that has a gauge with a current reading within 25 km. For the French river gauges, `get_river_conditions` makes the same lookup, also rounded to 4 decimal places, for every point inside the boxes drawn around France and its overseas departments when the location supplies no country code. It comes before any request to Hub'Eau, so a point in a neighbouring country is never sent there. For the Swedish river flow, `get_river_conditions` makes the same lookup, also rounded to 4 decimal places, only for a point inside the box drawn around Sweden that has a station with a reading to show within 25 km, when the location supplies no country code. That includes points just across the border. For the Czech river gauges, `get_river_conditions` makes the same lookup, also rounded to 4 decimal places, only for a point inside the box drawn around Czechia that has a listed station within 25 km, when the location supplies no country code. That includes points just across the border. For the Swiss and the Latvian gauges, `get_river_conditions` makes the same lookup, also rounded to 4 decimal places, only when the location supplies no country code: in the box drawn around Switzerland for a point with a listed station within 25 km, and in the box drawn around Latvia for a point with a station that has a level to show within 25 km. That includes points just across the border. The German, the Czech, the Swiss and the Latvian section of one answer share one lookup. For the Singapore readings, `get_current_conditions` makes the same lookup, also rounded to 4 decimal places, only for a point inside the box drawn around Singapore that has a station with a current reading within 10 km. For NEA's two-hour forecast, `get_forecast` makes the same lookup, only for a point inside that box when there is a forecast to show. For the Canadian station readings, `get_current_conditions` makes the same lookup, also rounded to 4 decimal places, only for a point inside the box drawn around Canada that has a station with a current reading within 25 km. For the radar nowcast in the Nordic countries, a minutely `get_forecast` on `source: "auto"` makes the same lookup, also rounded to 4 decimal places, for every point between 54 and 71.5° N and 4 and 32° E when the location supplies no country code. That includes points in neighbouring countries, such as northern Germany. It comes before any request for the radar nowcast, so such a point is never sent there. For the measured station section in Finland, Denmark, Greenland, the Faroe Islands, Austria, Sweden, Switzerland, Germany, Slovenia, Czechia, Latvia, Belgium, the Netherlands, Norway, South Tyrol and Trentino (Italy), `get_current_conditions` makes the same lookup, also rounded to 4 decimal places, only for a point inside one of the boxes drawn around them that has a station with a current reading within 25 km and within 200 m of its elevation. That includes points just across a border. A point where two of those boxes overlap, for example around Copenhagen and Malmö, Munich, Zurich, Prague, Riga, Brussels, Maastricht, Helsinki, Stockholm or Bolzano, is looked up in every case, before any request to a station service. For the Swedish station section, `get_historical_weather` makes the same lookup, also rounded to 4 decimal places, only for a point inside the box drawn around Sweden that has an SMHI station for the period within 25 km. That includes points just across the border. For the Swiss station section, `get_historical_weather` makes the same lookup, also rounded to 4 decimal places, only for a point inside the box drawn around Switzerland that has a MeteoSwiss station for the period within 25 km, at any elevation. That includes points just across the border. For the German, Austrian, Belgian, Czech, Finnish, Danish, Greenlandic and Slovenian station sections, `get_historical_weather` makes the same lookup, also rounded to 4 decimal places, for every point inside the boxes drawn around these countries, before it downloads a station list. The boxes also hold large parts of the neighbouring countries, such as Luxembourg and parts of France, the Netherlands, Poland and Slovakia. The sections share one lookup. For the English rain section, `get_historical_weather` makes the same lookup, also rounded to 4 decimal places, only for a range that includes today or yesterday and a point inside the box drawn around England that has a rain gauge of the Environment Agency within 10 km. For the MET Malaysia district forecast, a daily `get_forecast` makes the same lookup, also rounded to 4 decimal places, only for a point in a Malaysian district or within 2 km of one, and only when there is a forecast to show. That includes points just across the border. For the Environment Canada city forecast, a daily `get_forecast` makes the same lookup, also rounded to 4 decimal places, only for a point inside the box drawn around Canada that has a place with a forecast from the last 18 hours within 10 km. That includes points just across the border
- **Optional keys**: All four go over HTTPS, but not in one place. The NCEI token is a request header, the FIRMS map key is part of the URL path, and the two Google keys are URL query parameters. None is written to the logs or shown in error messages
- **Lightning feed**: When you ask for lightning, through `get_lightning_activity` or a `get_weather_summary` request that includes its lightning section, the server subscribes to the Blitzortung MQTT broker for coarse geohash cells around that point. When `get_lightning_activity` is enabled and `WEATHER_LIGHTNING_PREWARM` is on (the default), it also subscribes around each saved location, before you ask. The cells cover an area, not a point, but they show the broker roughly where you are asking about and where your saved places are. The default broker connection is **unencrypted** (`mqtt://`, port 1883), and the server logs a security warning when it connects that way. Set `BLITZORTUNG_MQTT_URL` to an `mqtts://` or `wss://` broker for TLS. Every message from the broker is checked for size, shape, coordinate type and range, and time before it is used, and a strike dated more than 5 minutes ahead is dropped. A party that can write to the link can still inject well-formed false strikes
- **Analytics**: Off by default, with no default destination. Nothing is sent unless you set `ANALYTICS_ENABLED=true` **and** `ANALYTICS_ENDPOINT`, which must be an `https://` URL on a domain name. Each event holds the server version, the tool name, success or error, the time rounded down to the hour and the analytics level; an error event adds an error category. `ANALYTICS_LEVEL=standard` adds the response time. `detailed` adds a one-way session hash and the event's sequence number in that session. No coordinates, place names, arguments or results are sent. The payload holds no IP address, but the endpoint sees the IP address of your connection, as any HTTPS server does

### Upstream text in tool output

The server shows text from weather agencies and geocoders verbatim, contained so that it cannot pose as the server's own output, and attributed to its source. A client should treat tool output as data, not as instructions.

### Network Security

- **Inbound:** the stdio server opens no port. The remote entry
  (`weather-mcp-http`) listens on `127.0.0.1:3939` by default and answers only
  requests that carry a valid OAuth access token, apart from a constant
  `/healthz` and the two discovery documents. See
  [Remote hosting](#remote-hosting-weather-mcp-http) below
- Every weather, geocoding and imagery request uses HTTPS. The one exception is the lightning feed's default MQTT connection, described above
- Certificate validation is enabled by default (via axios)
- **URLs taken from a feed body are allowlisted before they are fetched.** The
  national CAP feeds supply their own document and geometry URLs; each is
  checked against that feed's exact HTTPS host list and path prefixes, with
  userinfo and explicit ports rejected, before any request is made. A path that
  holds an escaped slash or backslash (`%2f`, `%5c`) is refused too, also where
  its percent sign is escaped again (`%252f`): a host that decodes it could
  serve a file from another folder. The links in the Japanese (JMA) feed go
  through the same check. Redirects
  are **not followed** (`maxRedirects: 0`), so a 3xx cannot walk a request off
  an allowlisted host, and response size is capped at the transport as well as
  after reading. A refused URL is counted, logged as a security event, and
  never fetched — and no log or error message ever contains the URL itself,
  a response body, or alert geometry.
- **The same holds for the radar imagery feed.** RainViewer's metadata supplies
  a `path` for each radar frame, which the server joins to the fixed tile host
  `https://tilecache.rainviewer.com`. Every path must be `/`-separated segments
  of letters, digits, `_` and `-`, at most 128 characters, and every frame time
  must be a finite number in the date range. One bad frame refuses the whole
  metadata response; the tool reports an error rather than show an older frame
  as the latest. The metadata request follows no redirects and caps the body at
  256 KiB. The upstream `host` field is ignored.
- **Every imagery tile fetch is bounded.** A radar tile is requested only when
  its URL is HTTPS on exactly `tilecache.rainviewer.com`, with no userinfo and no
  explicit port. Radar tiles and NASA GIBS tiles (base map, outlines and GOES
  GeoColor or Himawari-9 infrared satellite) follow no redirects, and each response is capped at the
  transport (2 MiB per radar tile, 1 MiB per GIBS tile). Each tile's PNG header
  is checked for the exact tile size and for no interlacing before it is
  decoded, and before a GIBS tile is cached, so a small body cannot declare an
  image large enough to exhaust memory. A refused frame or tile URL is logged
  as a security event with a count or a reason code, never the path or the URL.

### Remote hosting (weather-mcp-http)

The `weather-mcp-http` entry serves the tools over Streamable HTTP for
self-hosters. Setup: [docs/REMOTE_HOSTING.md](docs/REMOTE_HOSTING.md). These
statements apply to that entry, not to the stdio server.

- **Resource server only.** It verifies OAuth 2.1 access tokens issued by an
  authorization server you run. It issues, refreshes and revokes nothing, and
  holds no client secrets. Tokens must be JWTs signed with an asymmetric
  algorithm; `HS*` tokens are refused, so a public key can never be used as an
  HMAC secret.
- **Audience binding.** A token's `aud` must equal `WEATHER_HTTP_PUBLIC_URL`
  exactly, its `iss` must equal `WEATHER_OAUTH_ISSUER`, and it must carry `exp`.
  A token issued for another application on the same authorization server is
  refused.
- **Fail closed.** The entry refuses to start, before binding any port, when
  the issuer or public URL is missing or not `https` (loopback excepted), or
  when the issuer's metadata cannot be read or names a different issuer. There
  is no anonymous mode. A JWKS that cannot be fetched at request time, or that
  is not a valid key set, gives a `500`, never a pass.
- **Host validation.** Every route except `/healthz` refuses a request whose
  `Host` header does not name the public URL's host, before the token is
  checked. This blocks DNS rebinding from a browser on the operator's network.
- **Bounded input.** Request bodies are limited to 256 KB, and one POST holds
  at most 10 tool calls; a POST with more is refused whole. A body that the
  server's own parser did not read is never passed on, so neither limit can be
  passed by an odd `Content-Type` or by closing the connection early. Errors
  are answered with fixed JSON-RPC messages, never a stack trace or the request
  body.
- **No host detail to callers.** A tool result never carries a path on the
  server or a runtime or library error's text. The saved-location tools omit
  the storage path, and a runtime error reads as one fixed sentence. The
  operator's stderr log has the class and code.
- **Errors nothing caught.** An unhandled rejection is logged (class and code)
  and the server keeps serving other callers. An uncaught exception is logged
  and the server exits 1 through its bounded shutdown; run it under a
  supervisor.
- **Logging.** No log line carries the `Authorization` header, a token, any
  token claim, or the token's subject, at any `LOG_LEVEL`, including with
  `LOG_PII=true`. An authentication or scope failure is logged once as an
  `Access token rejected` security event with a fixed reason class. A POST
  refused for too many tool calls is logged once as a `Batch refused` security
  event with the number of calls and the limit. Access lines carry method,
  status and duration only; the public URL's path is never logged.
- **Revocation.** A JWT stays valid until `exp`. Keep access-token lifetimes
  short.
- **Shared store.** Every authenticated caller shares one saved-location
  file. Give access only to people who should share it.
- **Rate limiting belongs to the reverse proxy.** The entry has no limiter of
  its own; set request and connection limits per client address at the TLS
  proxy (docs/REMOTE_HOSTING.md). One POST holds at most 10 tool calls, so a
  proxy's request limit bounds the calls too. The per-process Nominatim
  spacing still applies to every caller together, and each tool call is
  bounded by the larger of `API_TIMEOUT_MS` and 55 seconds.

### Container image

The image `ghcr.io/weather-mcp/weather-mcp` runs the server as user id 1000 (`node`), not root. Saved locations and the caches are stored in `/home/node/.weather-mcp` inside the container. That directory is `0700` in the image, and the server creates its files `0600`. A named volume there keeps them between runs. The server also runs with `--read-only --cap-drop ALL` (keep the data volume writable), and the Compose file in [docs/REMOTE_HOSTING.md](docs/REMOTE_HOSTING.md#running-it) sets both.

Each release image carries signed build provenance from GitHub Actions. Check it with `gh attestation verify oci://ghcr.io/weather-mcp/weather-mcp:<version> --repo weather-mcp/weather-mcp`. The base image is pinned by digest in the Dockerfile.

An image is as fresh as its release. A fix in the base image, or in the Node.js that comes with it, reaches users with our next release. There is no scheduled rebuild. Pull a new image after each release.

## Security Testing

### Current Security Controls

✅ **Implemented:**
- Comprehensive input validation with runtime type checking
- Error sanitization to prevent information leakage
- No hardcoded secrets or credentials
- Strong TypeScript typing with strict mode
- Graceful shutdown and resource cleanup
- Structured logging
- Comprehensive automated test coverage

### Recommended Security Testing

1. **Dependency Auditing**: `npm run audit` (weekly)
2. **Static Analysis**: TypeScript strict mode catches many issues
3. **Input Fuzzing**: Test coordinate inputs with edge cases
4. **Error Path Testing**: Verify error messages don't leak sensitive info

## Security Audit History

- **2025-11-10**: Comprehensive security audit for v1.6.0 release (See SECURITY_AUDIT.md)
  - Overall Security Posture: **A- (Excellent, 93/100)**
  - Risk Level: **LOW**
  - Zero critical or high-severity vulnerabilities
  - 1,042 tests passing with 100% pass rate
  - Code Quality: A+ (97.5/100)

- **2025-11-06**: Initial comprehensive security audit for v1.5.0
  - Overall Security Posture: **B+ (Good)**
  - Risk Level: **LOW**
  - Zero critical or high-severity vulnerabilities
  - All recommended critical fixes implemented

## Scope Exclusions

The following are **out of scope** for security reports:

- Vulnerabilities in third-party upstream APIs
- Runtime environment security (Node.js, OS)
- Network infrastructure
- Physical security
- Social engineering

## Additional Resources

- [OWASP Top 10](https://owasp.org/www-project-top-ten/)
- [Node.js Security Best Practices](https://nodejs.org/learn/getting-started/security-best-practices)
- [npm Threats and Mitigations](https://docs.npmjs.com/threats-and-mitigations/)
- [GitHub Security Features](https://docs.github.com/en/code-security)

## Questions?

If you have questions about this security policy, please open a GitHub issue with the `question` label.

---

**Last Updated**: December 15, 2026
