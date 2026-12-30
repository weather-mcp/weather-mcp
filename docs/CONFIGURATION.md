# Configuration

**On this page:** [Where settings go](#where-settings-go) · [Tool Selection](#tool-selection) · [Units & Localization](#units--localization) · [Other settings](#other-settings) · [Optional API keys](#optional-api-keys) · [Optional dependency](#optional-dependency)

## Where settings go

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

You can also keep settings in a `.env` file (see [`.env.example`](../.env.example)). Name its absolute path in the client config, for example `"DOTENV_CONFIG_PATH": "/path/to/weather-mcp.env"`. That is the only `.env` the server reads.

It never reads a `.env` from its working directory: an MCP client starts the server inside whatever project is open, and that project's `.env` could otherwise reconfigure the server. Settings in the `env` block win over the file.

## Tool Selection

Control which tools are exposed to reduce context overhead:

| Preset | Tools |
|--------|-------|
| `basic` (default) | weather_summary, forecast, current_conditions, alerts, search_location, check_service_status |
| `standard` | basic + historical_weather, air_quality, and saved-location tools |
| `full` | everything — standard + marine, imagery, lightning, rivers, wildfire, aviation, space weather, agriculture, climate trend (same as `all`) |
| `all` | every tool |

**Context cost.** Every MCP client puts the `tools/list` result into model context on
every turn, so the preset you choose is a standing cost on every request. Measured on
the built server: `basic` **14,957 bytes** (~3.7k tokens), `standard` **23,928** (~6.0k),
`full`/`all` **41,493** (~10.4k). It scales with the number of **tools**, not the number of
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

## Units & Localization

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

Supported on `get_forecast`, `get_current_conditions`, and `get_historical_weather`. Wind accepts `mph`/`kmh`/`ms`/`kn`; pressure `inHg`/`hPa`.

Domain-specialized readings (fire-weather heights, NWPS river gauge stage, and the marine tool's dual-unit wave output) keep their conventional units — NWPS stage is always feet. The Environment Agency river level in Great Britain and the ECCC station level in Canada are the exceptions: both are published in metres and follow the distance preference, so they render in metres under `km` and feet under `mi`. The level at the French gauges follows the distance preference too. The measured Swedish flow is in m³/s and the drained area in km²; under `mi` the answer adds ft³/s and mi². The measured German gauges also follow your settings: the level and the height of gauge zero follow the distance preference, and the water temperature follows the temperature preference.

## Other settings

### Tools and units

| Variable | Default | Purpose |
|----------|---------|---------|
| `ENABLED_TOOLS` | `basic` | Tool preset or list (see [Tool Selection](#tool-selection)) |
| `WEATHER_UNITS` | `imperial` | Default unit system: `imperial` or `metric` |
| `WEATHER_TEMPERATURE_UNIT` … | — | Per-unit overrides: `_TEMPERATURE_`(F/C), `_WIND_SPEED_`(mph/kmh/ms/kn), `_PRECIPITATION_`(inch/mm), `_PRESSURE_`(inHg/hPa), `_DISTANCE_`(mi/km), `_TIME_FORMAT`(12h/24h) |
| `WEATHER_DEFAULT_LOCATION` | — | The place to use when a tool is called with no location at all: a saved alias, `lat,lon` or a place name |

### Cache

| Variable | Default | Purpose |
|----------|---------|---------|
| `CACHE_ENABLED` | `true` | Enable/disable response caching: `true`/`false`/`1`/`0`, any case. Any other value warns on stderr and leaves caching on. Exceptions: a MET Norway forecast is reused for 3 hours, or until the expiry time that MET Norway sends if that is later (12 hours at most), because MET Norway asks for that wait. For the same reason its warning list for Norway is reused for 5 minutes, or until a later expiry time, 30 minutes at most, and its radar nowcast until its expiry time, 15 minutes at most (3 minutes when it sends none). SLF's avalanche bulletin for Switzerland is reused for up to 15 minutes, because SLF asks for little load. The Swiss river readings and their station list are reused for 10 minutes, because FOEN asks that they be loaded no more often. MET Malaysia's warning list is reused for 60 seconds, because its source allows four requests a minute |
| `WEATHER_ARCHIVE_DISK_CACHE` | `true` | Keep each location's computed climate-normals table (`include_normals`, Open-Meteo source) and its climate-trend table (`get_climate_trend`, once every year is complete and the last year is more than 7 days past) in `~/.weather-mcp/archive-cache/`, so a new session does not fetch decades of archive data again. `true`/`false`/`1`/`0`, any case. Any other value warns on stderr and leaves it on. `CACHE_ENABLED=false` also turns it off. The directory records which places (to about 1 km) normals and climate trends were asked for |
| `CACHE_MAX_SIZE` | `1000` | Max entries per cache (100–10000; a whole number — anything else warns and uses the default). When a cache is full, expired entries are dropped before the least recently used live one. The composite-map cache has its own fixed bound of 32 entries, the SPC storm-report cache 64, the SMHI station-file cache 32, the MeteoSwiss station-file cache 32, the two DWD station-file caches 32 each, the cache of GeoSphere Austria's daily values 32, that of RMI's daily values 32, the two CHMI daily-file caches 32 each, the two caches of FMI's daily values 32 each, the three of DMI's 32 each, the two of ARSO's 32 each, that of ECCC's daily values 32, the two of the Estonian daily values 32 each, that of JMA's month pages 64, the national warning documents at least 1000, the MeteoAlarm warning documents at least 7600, the Swiss river values at least 1000, and GIBS base-map and satellite tiles above 32 KiB are used but not cached |

For caching architecture details, see [.github/CACHING.md](../.github/CACHING.md).

### Network

| Variable | Default | Purpose |
|----------|---------|---------|
| `API_TIMEOUT_MS` | `30000` | Upstream request timeout, end to end on a wall clock — connect, proxy and response body (5000–120000; a whole number — anything else warns and uses the default). A few clients keep a timeout of their own, such as geocoding at 10 s. The requests of one tool call share a budget of `max(API_TIMEOUT_MS, 55 s)`, so a tool that makes several never outlives a 60 s client; a request that starts after the budget is spent fails at once with that service's timed-out message. A request two tool calls share keeps a budget of its own, and each call still answers within its own. One request is the exception to this timeout: `get_climate_trend`'s archive request waits up to the rest of its budget, because a first request for a place can be slow. A direct connection (not through a proxy) that does not open within 5 s fails at 5 s; once connected, the request gets this timeout |
| `HTTPS_PROXY` / `NO_PROXY` | — | Send the weather API requests through an HTTP CONNECT proxy (`ALL_PROXY` and lowercase names also work). Credentials go in the URL, percent-encoded: `http://user:p%40ss@proxy:3128` sends the password `p@ss`, so write a literal `%` as `%25` |

### Lightning

| Variable | Default | Purpose |
|----------|---------|---------|
| `WEATHER_LIGHTNING_PREWARM` | `true` | Subscribe saved locations' geohashes at startup so lightning has coverage before the first query, and keep them subscribed for as long as they stay saved. The saved list is re-read every 30 minutes: a location saved from another client is picked up, and a removed one stops being watched within about an hour, with no restart. Follows the lightning tool (`get_lightning_activity`), not `get_weather_summary`: no effect when the lightning tool is disabled, as it is in the default `basic` preset — use `ENABLED_TOOLS=basic,+lightning` to opt in. A saved location that does not fit the 50-subscription limit is skipped rather than displacing an area you queried; a place usually needs about 6 subscriptions at the default radius (more at high latitudes), so about 8 places far apart fit. Set `false` (or `0`, any case) to skip pre-warm and the persistent MQTT connection it opens. An unrecognized value warns on stderr and pre-warms. |

### Logging

| Variable | Default | Purpose |
|----------|---------|---------|
| `LOG_LEVEL` | `1` | `0`/`DEBUG`, `1`/`INFO`, `2`/`WARN`, `3`/`ERROR` — number or name, names case-insensitive. An unrecognized value warns on stderr and falls back to `INFO`. Logs go to stderr. `0`/`DEBUG` adds detail, never location text |
| `LOG_PII` | — | Set `true` to log full-precision coordinates, geocoding queries, saved-location aliases, and the error text of failed tool calls. By default these are left out and coordinates are rounded to about 1 km. The saved place name and any MQTT broker credentials are never logged. For local debugging only — not for shared or centrally collected logs |

### Keys

| Variable | Default | Purpose |
|----------|---------|---------|
| `NCEI_API_TOKEN` | — | Optional [free NCEI token](https://www.ncdc.noaa.gov/cdo-web/token) for NCEI's own climate-normals service (US), which serves NCEI's 1981-2010 normals and names its station. Not needed for official US normals: without it, RCC ACIS gives NCEI's 1991-2020 normals keyless from the nearest qualifying station, then Open-Meteo. See [Optional API keys](#optional-api-keys) |
| `FIRMS_MAP_KEY` | — | Optional [free FIRMS key](https://firms.modaps.eosdis.nasa.gov/api/map_key/) for targeted wildfire queries and up to 5 days of detection history. See [Optional API keys](#optional-api-keys) |
| `GOOGLE_POLLEN_API_KEY` | — | Optional key for pollen outside Europe (incl. the US). **Requires a Google Cloud billing account** — free tier is 5,000 lookups/month. See [Optional API keys](#optional-api-keys) and [the setup guide](./GOOGLE_POLLEN_KEY_SETUP.md) |
| `GOOGLE_WEATHER_API_KEY` | — | Optional key for official weather alerts beyond the US, Canada, Europe, India, the Philippines, Indonesia, Mexico, Brazil, Argentina, Thailand, Colombia, Saudi Arabia, New Zealand, the Solomon Islands, the Turks and Caicos Islands, Botswana, Belize, Madagascar, Nigeria, Costa Rica, Ecuador, Panama, Paraguay, Libya, Qatar, Bahrain, Tanzania, Cameroon, Egypt, the Dominican Republic, Algeria, Malaysia, and Japan (~45+ more territories). **Requires a Google Cloud billing account.** See [Optional API keys](#optional-api-keys) and [the setup guide](./GOOGLE_WEATHER_KEY_SETUP.md) |

### Remote server

| Variable | Default | Purpose |
|----------|---------|---------|
| `WEATHER_HTTP_PUBLIC_URL`, `WEATHER_OAUTH_ISSUER`, … | — | Remote HTTP server (`weather-mcp-http`) only: five variables for its address, public URL and OAuth issuer. See [docs/REMOTE_HOSTING.md](./REMOTE_HOSTING.md#configuration) |

## Optional API keys

**The default is the product.** Every tool works with zero keys,
zero signup, and zero cost — that is the configuration this project is built
around and the one most people should use. If that's you, you can skip this
section entirely.

Four optional keys each unlock one extra. Without them the corresponding tool
still works; it just returns the keyless answer.

| Variable | What it costs | What it adds | Without it |
|----------|---------------|--------------|------------|
| [`NCEI_API_TOKEN`](https://www.ncdc.noaa.gov/cdo-web/token) | Free registration (email) | US climate normals from NCEI's own service: its 1981-2010 normals (CDO `NORMAL_DLY`), from the nearest station, named under the normals | US normals (for a place resolved to the US, or US coordinates) come keyless from RCC ACIS: the same NCEI 1991-2020 period, from the nearest station within 25 km that publishes a normal high and low, with ACIS's daily station precipitation normal. The keyless values are the newer 1991-2020 period, so they differ from the keyed 1981-2010 values. With no such station, and outside the US, normals are computed from the Open-Meteo reanalysis archive. A rejected token falls back the same way and says so under the normals. The variable stays supported |
| [`FIRMS_MAP_KEY`](https://firms.modaps.eosdis.nasa.gov/api/map_key/) | Free registration (email) | Targeted wildfire bbox queries with 1–5 days of detection history | Keyless 24-hour regional detection files — `get_wildfire_info` still works globally |
| `GOOGLE_POLLEN_API_KEY` | **Free tier, but requires a Google Cloud billing account (credit card on file)** — 5,000 lookups/month free, ~$10/1,000 after. [Setup guide](./GOOGLE_POLLEN_KEY_SETUP.md) | Grass/tree/weed Universal Pollen Index outside Europe, including the US (65+ countries) | European pollen via CAMS still works keyless; elsewhere no pollen section renders |
| `GOOGLE_WEATHER_API_KEY` | **Free tier, but requires a Google Cloud billing account (credit card on file)** — the Weather API bills under a Maps Platform Essentials SKU; check Google's current allowance. [Setup guide](./GOOGLE_WEATHER_KEY_SETUP.md) | Official weather alerts for ~45+ more territories — Australia and others ([Google's coverage list](https://developers.google.com/maps/documentation/weather/coverage) is authoritative) | US, Canadian, European, Indian, Philippine, Indonesian, Mexican, Brazilian, Argentine, Thai, Colombian, Saudi Arabian, New Zealand, Solomon Islands, Turks and Caicos, Botswanan, Belizean, Malagasy, Nigerian, Costa Rican, Ecuadorian, Panamanian, Paraguayan, Libyan, Qatari, Bahraini, Tanzanian, Cameroonian, Egyptian, Dominican, Algerian, Malaysian, and Japanese alerts still work keyless; elsewhere `get_alerts` returns today's not-covered message |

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

Everything installs by default and nothing here needs configuring — this section only
matters if you want a smaller install.

One dependency, `mqtt`, exists for a single tool: `get_lightning_activity` streams live strikes
from Blitzortung.org over MQTT, and nothing else in the server uses that transport. It is declared
as an `optionalDependency`, so a normal install still includes it and lightning works exactly as
described in the [tool reference](./TOOLS.md). You can decline it:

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

Nothing else changes: every other tool behaves identically, and `get_lightning_activity` still
appears in `tools/list`.

To get lightning back, reinstall without the flag.

> **Source builds still use a plain `npm install`.** TypeScript needs `mqtt`'s bundled type
> declarations at build time even though the emitted server loads the package only when lightning
> is actually requested, so `--omit=optional` belongs to the published package, not to a build from
> a clone.
