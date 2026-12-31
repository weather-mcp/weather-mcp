# Tool Reference

Complete reference for all 21 MCP tools provided by the Weather MCP Server.

> **Note on tool presets:** By default the server exposes the `basic` preset (6 tools, led by `get_weather_summary`). Set `ENABLED_TOOLS=all` to enable everything. See [Tool Selection](./CONFIGURATION.md#tool-selection). A description, an answer or an error names another tool only while that tool is enabled, so with a shorter list some texts quoted here lose the sentence, or the example call, that names one.

> **Common parameters (all location-based tools):** Every weather tool accepts the location in one of three ways — `latitude`+`longitude`, a saved `location_name` (e.g. `"home"`), or a free-text `city_name` (e.g. `"Bend, Oregon"`, geocoded on demand). Precedence: coordinates > `location_name` > `city_name`. When a name is used, the response echoes the resolved place in a `**Location:**` header. A place whose own name is missing or cannot be read shows its coordinates there, with `(this place has no readable name)`. When a `city_name` is a bare name (no comma, no digit, at most 100 characters) that well-known towns in other countries share, a line under that header names up to three of them, the largest first; to get one of them, add the country to the name (`"Río Grande, Argentina"`). The line does not change which place is used. **No line does not prove that a name is unique**: towns in the same country, small towns and other spellings are not named, and the lookup behind the line can fail without a note. If the server sets `WEATHER_DEFAULT_LOCATION`, all location parameters may be omitted — the configured default is used and disclosed as `— server default` in that header. The high-volume tools (`get_forecast`, `get_alerts`, `get_weather_imagery`, `get_river_conditions`, `get_wildfire_info`, `get_lightning_activity`) also accept `detail`: `summary` | `standard` (default) | `full`.
>
> **Coordinates are a pair of numbers.** Send `latitude` and `longitude` together, both as JSON numbers. A single coordinate, or a quoted number such as `"47.6"`, is an error. It never falls back to `location_name`, `city_name` or `WEATHER_DEFAULT_LOCATION`, because that would answer for a place you did not ask about. Leave both out to use a name or the server default.
>
> **Names are text.** A `location_name` or `city_name` that is not text, such as an object, a list or a number, is an error too. It does not fall back to the next input or to the server default. `null` and an empty string count as not given.
>
> **The place must use a parameter that the tool has.** A place sent only under a common wrong name, such as `city`, `location`, `lat`, `alias`, `icao` or `station_id`, is an error that says which parameters to use. The server default does not answer in its place. When the call also has a place that the tool can read, the unknown name is ignored, and so is any unknown name that is no word for a place, such as `foo`.

## Contents

**Core Weather**
1. [get_forecast](#1-get_forecast) — Forecasts, global
2. [get_current_conditions](#2-get_current_conditions) — Current weather, global
3. [get_alerts](#3-get_alerts) — Watches/warnings/advisories: US, Canada, Europe, India, Philippines, Indonesia, Mexico, Brazil, Argentina, Thailand, Colombia, Saudi Arabia, New Zealand, Solomon Islands, Turks and Caicos, Botswana, Belize, Madagascar, Nigeria, Costa Rica, Ecuador, Panama, Paraguay, Libya, Qatar, Bahrain, Tanzania, Cameroon, Egypt, Dominican Republic, Algeria, Malaysia, Japan (+ ~45 more territories with an optional key)
4. [get_historical_weather](#4-get_historical_weather) — 1940–present, global
5. [get_weather_summary](#5-get_weather_summary) — One-call combined overview, global
6. [search_location](#6-search_location) — Geocoding, global
7. [check_service_status](#7-check_service_status) — API health checks

**Environment & Safety**

8. [get_air_quality](#8-get_air_quality) — AQI + pollutants, global
9. [get_marine_conditions](#9-get_marine_conditions) — Waves/swell/currents, modelled tide windows and sea temperature, global
10. [get_weather_imagery](#10-get_weather_imagery) — Radar, precipitation, and satellite imagery
11. [get_lightning_activity](#11-get_lightning_activity) — Strike detection, global
12. [get_river_conditions](#12-get_river_conditions) — River levels/flooding, global (Germany, France, Sweden, Czechia, Switzerland and Latvia: modeled discharge, with measured gauges below it)
13. [get_wildfire_info](#13-get_wildfire_info) — Active fires, global (US: NIFC incidents; elsewhere: NASA FIRMS satellite detections, with the EFFIS fire danger forecast for Europe, North Africa and much of the Middle East)

**Saved Locations**

14. [save_location](#14-save_location)
15. [list_saved_locations](#15-list_saved_locations)
16. [get_saved_location](#16-get_saved_location)
17. [remove_saved_location](#17-remove_saved_location)

**Aviation**

18. [get_aviation_weather](#18-get_aviation_weather) — SIGMET and G-AIRMET hazards at the point, TAF, METAR and pilot reports, worldwide (G-AIRMETs: contiguous US only)

**Space Weather**

19. [get_space_weather](#19-get_space_weather) — Planetary Kp, geomagnetic storm scale and aurora overhead probability, global

**Agriculture**

20. [get_agricultural_weather](#20-get_agricultural_weather) — Growing degree days, reference evapotranspiration, soil temperature and moisture by depth (modelled), global

**Climate**

21. [get_climate_trend](#21-get_climate_trend) — Observed temperature and precipitation trend per decade since 1950 (ERA5 reanalysis), global

Also in this document:
- [Hourly forecast: start hour, pressure and visibility](#hourly-forecast-start-hour-pressure-and-visibility)
- [Hourly forecast: snow on the ground and freezing level](#hourly-forecast-snow-on-the-ground-and-freezing-level)
- [MET Malaysia district forecast section](#met-malaysia-district-forecast-section)
- [Environment Canada city forecast section](#environment-canada-city-forecast-section)
- [Singapore two-hour forecast section](#singapore-two-hour-forecast-section)
- [US Drought Monitor line](#us-drought-monitor-line)
- [Mountain snowpack section](#mountain-snowpack-section)
- [Singapore readings section](#singapore-readings-section)
- [Canadian station readings section](#canadian-station-readings-section)
- [Measured station readings in Europe and Greenland](#measured-station-readings-in-europe-and-greenland)
- [Station reports in 48 more countries](#station-reports-in-48-more-countries)
- [Life-threatening alert banner](#life-threatening-alert-banner)
- [Tool titles and approval hints](#tool-titles-and-approval-hints)
- [Finding Coordinates](#finding-coordinates)
- [Using Saved Locations with Weather Tools](#using-saved-locations-with-weather-tools)
- [Units & Localization](#units--localization)
- [Error Handling & Service Status](#error-handling--service-status)

---

### 1. get_forecast
Get weather forecast for any location worldwide.

**Parameters:**
- `latitude` (required*): Latitude coordinate (-90 to 90)
- `longitude` (required*): Longitude coordinate (-180 to 180)
- `location_name` (optional): Name of a saved location (e.g., "home") — use instead of coordinates
- `city_name` (optional): Free-text place name to geocode (e.g., "Paris, France", "Bend, Oregon") — use instead of coordinates when you only have a place name
- `days` (optional): Number of days in forecast (1-16, default: 7). **NOAA's own horizon is shorter than the maximum:** in the US it publishes a 7-day daily forecast and about 6.5 days (156 hours) of hourly forecast. A larger `days` on the NOAA path renders everything NOAA published that is not over yet, plus a line disclosing the shortfall; Open-Meteo (`source: "openmeteo"`, and every point outside the US) accepts requests for up to 16 days, worldwide. The list can end earlier when the model runs out of values: it ends at the last hour or day with a value that this list shows, and a line below it says how many were left out. `**Forecast Days:**` stays the range you asked for
- `granularity` (optional): "daily", "hourly", "minutely" or "seasonal" (default: "daily"). `"minutely"` is a 2-hour precipitation nowcast in 15-minute steps, available in the contiguous US and nearby Canada and Mexico and in Central Europe; in Norway, Sweden, Finland and Denmark it gives 5-minute rates from MET Norway's radar where the radar reaches — see **15-minute nowcast** below. `"seasonal"` gives monthly temperature and precipitation anomalies for the next several months (ECMWF SEAS5 via Open-Meteo, global) with the current ENSO status (NOAA CPC) — see **Seasonal outlook** below
- `include_precipitation_probability` (optional): Include rain chances when the source has them (default: true). The radar nowcast has none
- `include_severe_weather` (optional): Add NWS chances for the next 48 hours (default: false). They come only with the official NWS forecast; any other answer, `compare_models` and `minutely` included, says in one line that none are shown, and that this is not an all-clear. NWS often sends no wind gust or tropical storm values; the answer then names them as unknown, which is not a low risk. Every wind chance above 0 has its own line, strongest wind first, so a small chance of a rare wind does not hide a likely weaker one. When a chance of 20% or less for gusts of 30+ mph would be the only line, the note that there is nothing to show names it instead. NWS sets the limits in mph. With another wind unit, the limit is also given in that unit, such as "60+ mph, 97+ km/h". A value outside 0 to 100, or one whose time cannot be read, is not used, and of a list longer than 500 entries only the first 500 are read: the highest readable chance then shows as a lower bound, such as "at least 90% chance", and with no readable chance above 0 the answer names it as unknown. A chance in a unit other than percent is unknown too. Lightning activity is in the words of NWS for levels 2 to 5. Level 1 means no thunderstorms and prints no line, and level 6 is dry lightning, on a line of its own. If a level could not be read, a sentence says so.
- `include_normals` (optional): Include climate normals for comparison (default: false). Normals are **global**. For a point in the US — a place resolved to another country by name (a saved location or a `city_name`) uses the Open-Meteo normals — the first source that answers is used: NCEI's own service when an `NCEI_API_TOKEN` is configured, which serves NCEI's 1981-2010 normals (a token NCEI rejects falls through to the next source, with a note saying so); then, with no key, NCEI's 1991-2020 station normals from RCC ACIS, from the nearest station within 25 km (15.5 mi) that publishes both a normal high and a normal low; then 1991-2020 normals computed from the Open-Meteo archive. Outside the US the Open-Meteo normals are the only source. An ACIS answer reads `*Source: NCEI 1991-2020 station normals via RCC ACIS*`, followed by a line naming the station, its distance and its elevation in your units, for example `**Normals station:** BOULDER — 0.3 mi away, elevation 5489ft`. An NCEI answer reads `*Climate normals based on 1981-2010 data*` and `*Source: NCEI 1981-2010 station normals*`, followed by the same station line (the elevation only when NCEI gives it in metres). A station that publishes no precipitation normal for the date (or only a trace) shows no `Normal Precipitation` line. The precipitation normal is for one day. The station search does not cross the antimeridian. When ACIS has no qualifying station, or fails, the Open-Meteo normals render with no note about it. An Open-Meteo answer costs one 1991-2020 archive pull per location, reused for every date there. The Open-Meteo normals count days in the standard time of the place. The table is kept on disk after its first fetch, so later sessions reuse it too (`WEATHER_ARCHIVE_DISK_CACHE`). For US locations, also appends the record high/low for the date and the year it was set (source: NOAA Regional Climate Centers / ACIS); when the place was resolved by name, the record station is in the place's own country. The records line ends `records since <year>`, or, for a station whose data ended before last year, its first and last years (`records 1840–2003` for Toronto). A `**Records station:**` line below it names the station and its distance, for example `**Records station:** CHICAGO MIDWAY AP — 9.2 mi away`. A US forecast is compared only with the periods that start on its first date. In the evening the NWS list starts with "Tonight", so the answer shows the low departure and no high departure
- `include_discussion` (optional): Append the latest Area Forecast Discussion (AFD) and Hazardous Weather Outlook (HWO) from the point's National Weather Service office, verbatim inside a code block, with each product's issue time in the point's time zone (default: false). It works on every forecast mode (NOAA, Open-Meteo, the MET Norway fallback, `compare_models`, `ensemble_spread`, `granularity: "minutely"`) except `granularity: "seasonal"`, where it is a validation error. Each product renders one of three ways: the text; `<office> does not publish a Hazardous Weather Outlook through the NWS API.` (many offices publish none; this is not a statement that there are no hazards); or `The latest <product> could not be retrieved.` When the office itself cannot be found, one line says so. Outside the area US NWS offices serve, one line says that and no NWS request is made. A product longer than 32 KB is cut at a line break with a link to the full text. Not forwarded by `get_weather_summary`
- `include_solar` (optional): Append a `## Solar` section with each forecast day's solar irradiation in kWh/m² (equal to peak sun hours, the figure PV sizing multiplies by a system's kW) and its sunshine of daylight hours (default: false). It works on the NOAA and Open-Meteo paths, daily and hourly, from one Open-Meteo request. The figure is horizontal irradiation before panel tilt, orientation, shading and system losses, not panel output. With `granularity: "minutely"`, `granularity: "seasonal"`, `compare_models` or `ensemble_spread` it is a validation error. Not forwarded by `get_weather_summary`. See [Solar radiation section](#solar-radiation-section)
- `include_astronomy` (optional): Include a per-day astronomy block — moon phase name, illumination %, moonrise/moonset, and civil/nautical/astronomical twilight times — plus one next-full-moon / next-new-moon line per response (default: false, daily forecasts only; computed locally, no API calls). The times cover the whole local day, also on a day when the clocks change and the day has 23 or 25 hours. A twilight that does not come has its own words: "none (polar day)" when the sun stays up all day, "none (it does not get dark enough)" when the sun sets but the sky stays too light, as in London in June, and "none (polar night)" when the sun stays too low; when only the dawn or only the dusk is missing, that half reads "none"
- `compare_models` (optional): Compare five global weather models and summarize their agreement instead of returning a single forecast (default: false) — see **Model comparison** below
- `ensemble_spread` (optional): Summarize one model's ensemble members instead of returning a single forecast (default: false) — see **Ensemble spread** below. Mutually exclusive with `compare_models`
- `source` (optional): "auto" (default), "noaa" (US only), or "openmeteo" (global). **There is no `"metno"` value** — MET Norway answers on `auto` only, as an outage fallback (see the Description below) and with its radar nowcast at `granularity: "minutely"` in the Nordic countries; it is never a source you can ask for. A forced `source: "openmeteo"` therefore does **not** fall back: you named that authority and you get its error. **At `granularity: "hourly"` the choice is worth knowing about**, and `auto` now says which product answered. NOAA's hourly precipitation probability is a *human-adjusted* chance over the whole grid box, republished on the forecaster's cadence rather than a model run's — the `**Updated:**` line in the response header is that cadence's last tick. `source: "openmeteo"` gives a model view on a faster cadence. The two can legitimately disagree at hourly resolution and neither is wrong, so the tool discloses the choice rather than making it silently. Daily forecasts are unaffected: the NOAA daily product is the forecaster's own on a cadence that suits a day-ahead question. **At sea and on the Great Lakes** the National Weather Service has no daily or hourly point forecast: `source: "noaa"` is then an error that says so, and `"auto"` answers from Open-Meteo with a note. Any other value, an empty string or `null` included, is refused before any request is made, and the error lists the valid values.
- `detail` (optional): `"summary"`, `"standard"` (default) or `"full"`. For `granularity: "hourly"` it sets the hours shown: up to 24, up to 48, or the whole range you asked for. On a daily NOAA forecast, `"summary"` leaves out the long NWS text. For `compare_models` and `ensemble_spread` see their tables below. With `granularity: "seasonal"` any value but `"standard"` is a validation error
- `units` (optional): "imperial" (default) or "metric" — see [Units & Localization](#units--localization)
- Unit overrides (optional): `temperature_unit`, `wind_speed_unit`, `precipitation_unit`, `pressure_unit`, `distance_unit`, `time_format`

*Coordinates not required when `location_name` or `city_name` is provided. Precedence: coordinates > `location_name` > `city_name`.

**Description:**
Automatically selects the best data source: NOAA for US locations (more detailed) or Open-Meteo for international locations, with **MET Norway as an outage fallback behind the standard daily or hourly Open-Meteo forecast on `auto`**, including the one that answers after a NOAA rejection (not the seasonal, minutely, `compare_models` or `ensemble_spread` paths) — and on a US **hourly** request it names the product it picked, because NOAA's human-adjusted grid and Open-Meteo's model output can disagree at that resolution, with `source: "openmeteo"` one parameter away. At `granularity: "minutely"` in Norway, Sweden, Finland and Denmark, MET Norway's radar nowcast is asked first on `auto`. Supports extended forecasts up to 16 days on the Open-Meteo path — NOAA publishes 7 days daily and about 6.5 days hourly, and a request beyond that renders what NOAA has plus a disclosure line naming the delivered and requested counts. Includes sunrise/sunset times, daylight duration, temperature, precipitation, wind, and UV index. When a location is resolved from `location_name` or `city_name`, the matched place is shown in a `**Location:**` header so ambiguous names are transparent.

**Routing, including the fallback branch.** `auto` sends US points to NOAA and
everything else to Open-Meteo. Three branches then catch a failure rather than
propagating it. The first two answer **opposite** questions:

| branch | fires when | answered by |
|---|---|---|
| NOAA -> Open-Meteo | NOAA says it does not cover this point (a 404 or other 4xx) — a permanent rejection, and the US routing box overruns the border, so Toronto and Vancouver land here; or the point resolved at NOAA and the NOAA forecast request (daily or hourly) then fails with a 404 or other 4xx, or returned no periods that can be read | Open-Meteo, with a note saying so. After a coverage rejection the note says NOAA does not cover this location; after a failed or empty forecast it says `NOAA could not provide its forecast for this location; showing Open-Meteo model data instead.` and makes no coverage claim. After a failed or empty forecast, a line under the forecast also says that any NWS ice amounts are missing, and that this does not mean that no ice is expected; on an hourly forecast it names snow and ice amounts, because the hourly rows of Open-Meteo have no snow amount. After a coverage rejection there is no such line |
| Open-Meteo -> MET Norway | Open-Meteo fails **transiently** — a rate limit, a 5xx, a timeout, or a network failure, after its own retries are spent (a daily or hourly Open-Meteo limit is not retried, so MET Norway is asked at once; a request that reaches its deadline is not retried, a connection that times out while it opens is retried first, and a retry the time left cannot fit is skipped, so MET Norway is asked at once). Also, on `auto`, Open-Meteo has not produced its forecast 8 seconds before the tool's time budget ends: MET Norway then starts beside it and the first forecast wins. Open-Meteo is not cut, so if MET Norway fails, a late Open-Meteo forecast is still served. Any Open-Meteo failure in those last 8 seconds waits on MET Norway, which starts then if it has not already. It also applies after a NOAA rejection, so a border city such as Toronto is covered | MET Norway Locationforecast, with a note saying so; after a NOAA rejection, one note names both steps (after a NOAA forecast-request failure, that note says NOAA could not provide its forecast, not that it does not cover the point, and a line under the forecast says that any NWS snow and ice amounts are missing) |
| NOAA -> MET Norway | On `auto`, a NOAA forecast is still loading when the last 8 seconds of the tool's time budget start, for example a slow first lookup of the point followed by a slow forecast request; or NOAA fails after that point. A NOAA retry skipped because its wait would have reached that point (the time left could not fit the wait and the retry) counts as a failure after it. MET Norway starts beside NOAA, and NOAA is not cut. A NOAA timeout or failure earlier in the call still returns the NOAA error, except in `get_weather_summary`: there a NOAA timeout, or a NOAA connection that never opens, starts MET Norway at once | MET Norway Locationforecast, with the note `NOAA did not answer in time; showing MET Norway model data instead.`, if it answers first, and a line under the forecast that any NWS snow and ice amounts are missing. If MET Norway fails, you get NOAA's forecast when it arrives, or the NOAA error |

The second branch is new in v1.30.0 and has four properties worth stating
plainly:

- **It fires only on `auto`, and before the last 8 seconds only on a transient
  failure.** An Open-Meteo 400 means a bad coordinate or a bug on our side, and
  falling back there would hide that defect permanently, so a 400 still
  propagates. So do an answer over the server's size limit (`Open-Meteo response
  too large`) and a redirect (`Open-Meteo returned status 3xx`): neither is
  transient. The exception is a failure that arrives in the last 8 seconds of
  the tool's time budget: MET Norway starts then if it has not already, and
  whatever the failure's kind, MET Norway's answer is served if it has one, and the original error shows only when MET Norway fails
  too. A forced `source: "openmeteo"` still propagates, because you named that
  authority.
- **MET Norway's horizon is shorter.** It publishes about nine days against
  Open-Meteo's sixteen, so a `days: 14` request answered by the fallback renders
  nine days **and a line saying it served nine of the fourteen requested**. The
  forecast starts at the running hour, so the values of today are for the hours
  left, and a line under that day says from which hour on. MET Norway
  publishes no hourly product through this path either: a `granularity: "hourly"`
  request renders the daily view with a sentence saying so, rather than a
  fabricated hourly series.
- **It carries its own attribution**, `*Forecast data by MET Norway (CC BY 4.0)*`,
  and never Open-Meteo's — the response tells you which service answered it. A
  second line links the licence and says what was changed: this server calculated
  the daily values and converted the units where needed.
- **The same answer is reused for at least 3 hours.** MET Norway asks for that
  wait between identical requests outside the Nordic region, and its terms forbid
  a repeat before the expiry time that it sends. The server does not ask again for
  that place before the later of the two (12 hours at most), also with
  `CACHE_ENABLED=false`.

If MET Norway also fails, the **original Open-Meteo error** is what you see. No
forecast is fabricated and no empty-but-cheerful response is returned. The same
fallback applies to the `forecast` section of `get_weather_summary`, which routes
through this handler. The summary's sections run at the same
time, so another section does not spend the forecast's time. Only the steps before
them do: finding the place, and the look for a life-threatening alert.

Every request Open-Meteo answers normally is byte-for-byte unchanged.

An Open-Meteo or MET Norway forecast that is reused after local midnight leaves out
the day that has ended. If it then covers fewer days than requested, the answer
says how many. When no day is left (`days: 1`), Open-Meteo is asked again.

A NOAA forecast that is reused, for up to 2 hours, leaves out the hours or periods at its
start that have ended. The one that is still running stays, and `days` and the row limits
count from there. So a list of everything NOAA published can be up to 2 hours, or one
period, shorter than NOAA sent it. The line on NOAA's own horizon gives what NOAA published, the ended
hours included. When every period has ended, which points to a wrong
clock on the server's computer, all of them are shown.

**15-minute nowcast (`granularity: "minutely"`).**
Answers "will it rain in the next half hour?" — the question an hourly bucket
cannot. It shows the next two hours in eight 15-minute steps, in local time. Each
row is named by the start of its 15 minutes, and the first row is the quarter of an hour that is running:
`8:45 PM` is 8:45 to 9:00 PM.
When the clocks change inside the two hours, the header names both zones, such
as `local time (MST, then MDT)`, and an hourly chance across the change names
both, such as `1:00 AM MDT–1:00 AM MST: 60%`. Quarters that end while the answer
is on its way are left out. A series that does not begin now, or whose times are not 15 minutes
apart, gives an error, not a table. When the time zone in the answer does not fit its UTC offset, the
times are in that offset and the header names it, such as `UTC+05:30`.

- **Coverage.** Native 15-minute precipitation exists only behind two regional
  models: **HRRR** (NOAA; the contiguous US and nearby Canada and Mexico,
  updated hourly) and **ICON-D2** (DWD; Central Europe, updated every 3
  hours). The server asks the model by name, and the **response** decides
  coverage, not a bounding box: some points near a domain edge (Edmonton,
  Kraków) are refused even though they look close. Alaska, Hawaii and Puerto
  Rico are not covered.
- **Not covered** is said plainly. You get one paragraph naming the two
  regions and stating that it is **not a forecast of dry weather**, with a
  pointer to `granularity: "hourly"`. No table is shown. Without the model
  named, Open-Meteo would return plausible-looking 15-minute numbers
  everywhere by interpolating its hourly forecast, so that request is never
  sent.
  In Singapore, NEA's own
  [two-hour forecast](#singapore-two-hour-forecast-section) can follow it.
- **Amounts are bands, not figures.** Each 15-minute row shows a band, never a
  number, because consecutive model runs can disagree about an individual
  shower and a two-decimal amount reads as more certain than it is. The bands
  are this server's heuristic, applied to the 15-minute amount rounded to
  0.01 mm. A missing value reads `no data`, never `none`:

  | Band | 15-minute amount (mm) | (inches) |
  |---|---|---|
  | none | 0.00 | 0 |
  | trace | above 0, below 0.10 | below ~0.004 |
  | light | 0.10 to below 0.70 | ~0.004 to ~0.028 |
  | moderate | 0.70 to below 2.00 | ~0.028 to ~0.079 |
  | heavy | 2.00 and above | ~0.079 and above |

- **Chance of precipitation is hourly.** Open-Meteo's 15-minute probability
  series is the hourly figure interpolated between hours, so the nowcast shows
  it once per hour, labelled as an hourly figure with its hour, such as
  `7:00 PM–8:00 PM: 59%`. It names the hours that end inside the two hours
  shown (`include_precipitation_probability`
  turns it off).
- **Contract.** A failed fetch is an error. Unlike the hourly and daily
  forecasts, the nowcast has **no fallback to MET Norway's hourly forecast**,
  because that answers a different question. `source: "noaa"` is a validation error
  (NOAA has no 15-minute product); `"auto"` and `"openmeteo"` both reach the
  nowcast, US points included. `compare_models` and `ensemble_spread` are
  validation errors with it, and so is `include_solar`. `days`, `detail`, `include_normals`
  and `include_astronomy` are ignored. `include_severe_weather` adds only the line
  that says no severe weather chances are shown. The model output is
  the same in imperial and metric apart from the clock format; the radar output
  below has rates in your precipitation unit.
- The life-threatening NWS alert banner appears above the nowcast exactly as it
  does above any other `get_forecast` answer.

**Radar nowcast in Norway, Sweden, Finland and Denmark (`granularity: "minutely"`, `source: "auto"`).**
In these countries (Åland and Bornholm included; not Svalbard, the Faroe
Islands or Greenland) the server first asks MET Norway's radar nowcast. Where
it works, it is the whole answer, and Open-Meteo is not asked:

```
# Radar Precipitation Nowcast

**Source:** MET Norway radar nowcast, updated 20:17 (GMT+2)

*Every 5 minutes from 20:20 to 22:10, local time (GMT+2). The radar picture is moved forward in time: rain or snow that forms later is not in it.*

| Time | Precipitation rate |
|------|--------------------|
| 20:20 | 0.7 mm/h |
| 20:25 | 0.4 mm/h |
| 20:30 | 0.3 mm/h |
```

- **What it is.** The rate every 5 minutes for a little under two hours. MET
  Norway moves the last radar pictures forward, so it can only move rain or
  snow that already exists. A shower that forms later is not in it.
- **Rates are numbers,** in mm/h or in/h, without a band word. A small rate
  reads `under 0.1 mm/h` or `under 0.01 in/h`, never `none`. A missing rate
  reads `no data`.
- **When every step is 0,** one line replaces the table: `No rain or snow is
  expected by radar at this place from 19:20 to 21:10.` It adds that this is
  not a promise of dry weather.
- **No chance of precipitation** is shown, because the radar product has none.
- **Where the radar does not reach,** as in Jutland and in some mountain areas
  of Norway, the 15-minute model answers as described above, with no
  note. If no model covers the place either, the answer says so, and that this
  is not a forecast of dry weather.
- **When the radar is out or the request fails,** the model answers with a note
  under the heading that it is not from radar. With no model for the place, a
  radar that is out gives a text that says so, and a failed request, or a series
  over 30 minutes old, is an error.
- **`source: "openmeteo"`** gives the model instead, with its hourly chance of
  precipitation, in eastern Denmark and southern Sweden, where both exist. It
  never asks the radar.
- **Which country.** A place with a known country needs no lookup. For plain
  coordinates between 54 and 71.5° N and 4 and 32° E, the server looks the
  country up first, for 4 seconds at most. If that fails, the model answers as
  if there were no radar.
- An answer is reused until the expiry time that MET Norway sends, about 3
  minutes.

**Seasonal outlook (`granularity: "seasonal"`).**
Answers "will this winter be warmer or wetter than usual here?" — a question
no daily forecast reaches. It shows one line per month for the next several
months (currently seven): how far that month's
mean temperature and total precipitation are forecast to sit from normal.

```
# Seasonal Outlook (Monthly)

**Model:** ECMWF SEAS5 via Open-Meteo. Monthly means compared with the model's own climatology.

- **Nov 2026:** temperature +5.6°F vs normal · precipitation +0.54 in vs normal
- **Dec 2026:** temperature +3.2°F vs normal · precipitation +0.27 in vs normal
- **Feb 2027:** temperature +2.0°F vs normal · precipitation −0.13 in vs normal

…

**ENSO (NOAA CPC):** El Niño Advisory — El Niño continues to strengthen, with a strong-to-very strong El Niño likely through January-March 2027 (remaining greater than a 79% chance).

*Seasonal outlooks show how a whole month may differ from normal, not daily weather. Their skill is modest, strongest in the tropics and during a strong El Niño or La Niña.*
```

- **What the numbers are.** Anomalies, not forecasts of the value itself:
  ECMWF SEAS5's monthly mean compared with **the model's own climatology**,
  not with station normals. Temperature is in °F or °C and precipitation in
  inches or millimetres, following your unit settings. A temperature anomaly
  is a difference, so °F is the kelvin value × 1.8, with no +32.
- **Sign and `near normal`.** A value above zero reads `+`, below zero `−`.
  The sign is taken from the number as displayed, so a value that rounds to
  zero reads `near normal` instead of a signed zero. A month with one series
  missing reads `temperature unavailable` or `precipitation unavailable` for
  that part, never `+0`; a month with neither reads `no anomaly data`. At most
  12 months are shown; if the upstream ever returns more, the rest are dropped
  under a note saying so.
- **Months that have ended.** A month that is over at the place is not listed.
  The running month is. If no month is left, the section says so. The date is
  that of the place when the answer is sent; for a named place in Finland, Sweden,
  Norway, Denmark or Åland it is that of the country.
- **Global, US included.** SEAS5 serves every point, so `source: "auto"` at
  a US point takes the seasonal model, not NOAA, and `"openmeteo"` does the
  same. There is no MET Norway fallback.
- **ENSO line.** The current ENSO Alert System status from the NOAA Climate
  Prediction Center's ENSO diagnostic discussion, with CPC's synopsis when
  one of up to 600 characters is found. It is the same for every point, and
  no coordinate is sent to CPC for it. If the page cannot be fetched, or its status
  is missing or is not one of CPC's seven published statuses, the line is
  left out and nothing replaces it; the outlook is still returned.
- **Not covered.** When the model returns no usable value for the point, the
  section reads `Seasonal outlook data is not available for this location.
  This is not a forecast of normal conditions.` with no rows, no ENSO line and
  no disclosure. It is an answer, not an error.
- **Contract.** If the seasonal request fails, the tool returns Open-Meteo's
  error as an error result. No other answer is substituted.
- **Validation errors, before any request.** `source: "noaa"` →
  `granularity "seasonal" uses ECMWF SEAS5 seasonal model data from Open-Meteo; use source "auto" or "openmeteo"`.
  Every other forecast option, when it differs from its default, →
  `granularity "seasonal" returns monthly anomalies for the next several months and cannot be combined with <name>; omit <name>`.
  That covers `days`, `include_precipitation_probability`,
  `include_severe_weather`, `include_normals`, `include_astronomy`,
  `include_discussion`, `include_solar` and `detail`. A value equal to the
  default (`days: 7`, for example) is accepted and has no effect.
  `compare_models` and `ensemble_spread` keep their own message,
  `… requires daily granularity`. The location and unit parameters work as
  usual.
- The life-threatening NWS alert banner appears above the outlook exactly as
  it does above any other `get_forecast` answer. The SPC convective outlook
  line does not, because the outlook has no day range.
- Not reached by `get_weather_summary`, which does not forward `granularity`.

**Model comparison (`compare_models=true`).**
Answers "how confident is this forecast?" — a question a single deterministic
forecast cannot address. Fetches five global models in one request —
**GFS** (NOAA/NCEP), **ECMWF IFS**, **ICON** (DWD), **GEM** (ECCC), and
**UKMO** (UK Met Office) — and summarizes where they agree and where they
diverge. It never dumps five forecasts: you get per-day temperature spreads
with an agreement band, how many models predict measurable precipitation,
wind ranges, and, with `detail="standard"` or `"full"`, a conditions consensus that
names every dissenting model.

Open-Meteo's `best_match` blend is shown as a headline **Best match** reference
line but is **excluded from every spread statistic** — it is a blend of
(largely) these same models, so counting it would double-count and artificially
tighten every spread.

Honest framing is part of the output: spread across models is a *proxy* for
uncertainty, not a guarantee — a tight spread can still be wrong, and model run
times differ and are not shown.

The agreement word of a day (`Good`, `Moderate`, `Low`) rests on the daily high
and on precipitation. When no more than half of the models give an amount, the
word is for the temperature only: the day says so with the count, and the first
line says that the agreement is not known for the whole. Only the amounts of the
models that gave a daily high count for the word; the `**Precipitation:**` line
counts every amount. A low, a wind or a
weather condition that no model gives is named as not given, and a low or a wind
from fewer models than the high has its own count. A condition that only the
`best_match` blend gives stands on its own line, never as that of the models.

When all models predict precipitation but the amounts are far apart, the word is
never `Good`, and the line gives the reason: `Moderate — precipitation amounts
differ widely`. Far apart means that the highest amount is at least three times
the lowest and at least 5 mm (0.2 in) more. This is a project heuristic.

An amount under 0.25 mm (0.01 in) does not count as measurable precipitation, but
a model can still give drizzle as its weather condition. When at least a tenth of
the models do, the `**Precipitation:**` line gives their number: `1 shows rain or
snow of less than 0.25 mm, not counted here`. `ensemble_spread` does the same with
its members.

The agreement band (`tight` / `moderate` / `divergent`) is keyed on the spread
**as displayed** — the whole degree the line prints — so the number and its
label can never disagree.

Interactions, each deliberate:

| With | Behavior |
|------|----------|
| `granularity: "hourly"` | **Validation error.** The comparison is the requested product, so it fails loudly rather than silently returning a plain hourly forecast |
| `granularity: "minutely"` | **Validation error**, for the same reason |
| `granularity: "seasonal"` | **Validation error**, as for "hourly" |
| `source: "noaa"` | **Validation error** — the comparison is Open-Meteo-only. Use `"auto"` or `"openmeteo"` |
| `source: "auto"` at a US point | Goes straight to the comparison; NOAA is never called. The footer discloses that the NOAA/NWS point forecast is not among the compared models (`gfs_seamless` represents the US global model) |
| `include_normals`, `include_astronomy` | **Silently ignored** — the comparison is a focused agreement product; both remain available in the standard view |
| `include_severe_weather` | Adds only the line that says no severe weather chances are shown. They come only with the official NWS forecast |
| `include_solar` | **Validation error.** The solar section belongs to the standard forecast |
| `include_precipitation_probability: false` | Composes — the probability fragment is dropped from the precipitation line |
| `detail` | `summary` → one compact line per day, labelled with the weekday, or with the date too (`Wed, Dec 30`) when more than 7 days are listed; `standard` → the per-day blocks; `full` → additionally one compact per-model values line per variable group |
| `days` | Unchanged 1–16. Model horizons are ragged (ECMWF ~14 days, GFS 15), so each day shows its participation count (e.g. "(4 of 5 models)") and trailing days with fewer than 2 models are trimmed with a note |

A model that returns no data for a location is dropped from the comparison and
disclosed by name. Not every model publishes every product — UKMO has no
precipitation probability at all — so probability counts can legitimately be
lower than the model count, and the output says so. If fewer than two models
survive, the tool errors rather than presenting a one-model "comparison".

Note that `get_weather_summary` deliberately **strips** this flag: a comparison
block is the wrong shape inside a summary. Call `get_forecast` directly.

**Ensemble spread (`ensemble_spread=true`).**
The sibling question to model comparison: not "do the models agree?" but
**"how confident is the model itself?"** A global ensemble runs the same model
many times from slightly perturbed initial conditions, and the spread of those
members is the model's own uncertainty estimate — one that widens with lead
time in a way five deterministic models cannot show (5 samples versus 50).

Uses one fixed model: **ECMWF IFS 0.25° (ENS)**, 50 perturbed members plus a
control run, fetched in a single request. It never dumps 50 forecasts. Per day
you get a **High/Moderate/Low confidence** label, the p25–p75 interquartile
band for the daily high and low with the median, how many members produce
measurable precipitation with the amount range **across the wet members only**,
a typical wind band, and a conditions consensus with a runner-up bucket named
when it holds at least a quarter of members.

Every rendered range is the **interquartile band, not the absolute envelope**.
With 50 members the extremes are single outlying runs, so min–max would read as
far more uncertainty than the ensemble actually carries; `detail: "full"` adds
the envelope as its own line.

The **control run** is shown as a headline reference line but is **excluded
from every statistic, fraction, band, and trimming decision** — it is the
unperturbed higher-weight run, not an equal-probability member. Its line is
simply omitted on a day where it has no value.

Honest framing is part of the output: **member fractions are raw model output,
not calibrated probabilities.** "26 of 50 members" is not "52% chance" in any
calibrated sense — a confident ensemble can still be wrong. The confidence
labels and spread bands are project heuristics, not a published standard, and
the footer says so. The label follows the p25–p75 spread of the daily high in
whole degrees, as the first line prints it, so the two never disagree.

When no more than half of the members give an amount, the confidence word is for
the temperature only, and the day and the first line say so. When no more than
half give a daily high, the day has no confidence word. Every count is out of all
members that the answer holds for any value. When only some of them give a weather
condition, the share says so: `100% of the 1 of 50 members with a weather code`.

Interactions, each deliberate:

| With | Behavior |
|------|----------|
| `compare_models: true` | **Validation error** — the two are mutually exclusive. They are distinct products answering different questions; request one view at a time |
| `granularity: "hourly"` | **Validation error.** The spread is the requested product, so it fails loudly rather than silently returning a plain hourly forecast |
| `granularity: "minutely"` | **Validation error**, for the same reason |
| `granularity: "seasonal"` | **Validation error**, as for "hourly" |
| `source: "noaa"` | **Validation error** — the ensemble is Open-Meteo-only. Use `"auto"` or `"openmeteo"` |
| `source: "auto"` at a US point | Goes straight to the spread; NOAA is never called. The footer discloses that the NOAA/NWS point forecast is not the model being spread |
| `include_normals`, `include_astronomy` | **Silently ignored** — the spread is a focused confidence product; both remain available in the standard view |
| `include_severe_weather` | Adds only the line that says no severe weather chances are shown. They come only with the official NWS forecast |
| `include_solar` | **Validation error.** The solar section belongs to the standard forecast |
| `include_precipitation_probability` | **Silently ignored.** Unlike `compare_models`, where probability was a separately fetched variable, the wet-member fraction *is* the precipitation story here — the ensemble endpoint publishes no probability of its own |
| `detail` | `summary` → one compact line per day, labelled with the weekday, or with the date too (`Wed, Dec 30`) when more than 7 days are listed; `standard` → the per-day blocks; `full` → additionally one absolute-envelope line per day. Never member dumps at any level |
| `days` | Unchanged 1–16. ECMWF's daily ensemble data ends around day 14, so `days: 16` renders what exists and trims the rest under a note; interior gaps are retained and render with their reduced member count |
| `units` | Values in your units throughout; band thresholds scale for °C and the wet threshold is 0.25 mm rather than 0.01 in |

If fewer than two perturbed members are available, or nothing survives
trimming, the tool errors rather than presenting a one-member "distribution".

`get_weather_summary` deliberately **strips** this flag too, for the same
reason it strips `compare_models`.

**Examples:**
```
"Get a 7-day forecast for Paris (48.8534, 2.3488)"
"What's the forecast for Bend, Oregon?"   (uses city_name — no coordinates needed)
"Hourly forecast for Tokyo for the next 3 days"
"16-day extended forecast for Sydney, Australia"
```

**Returns:**
- Temperature (high/low, feels like)
- Sunrise and sunset times with daylight duration. On a polar day with neither (Open-Meteo path), one line says that the sun stays below or above the horizon all day. A sunset after midnight (Open-Meteo path) has `(next day)` after the time, for example `12:02 AM (next day)` in Reykjavik in June
- Precipitation chances and amounts
- Wind speed, direction, and gusts
- Weather conditions and descriptions
- UV index (for international locations)
- Humidity and atmospheric conditions
- Climate normals comparison (when `include_normals=true`), plus the US record high/low for the first forecast date with attribution "Records: NOAA Regional Climate Centers (ACIS)"
- Moon phase, moonrise/moonset, twilight times, and next full/new moon (when `include_astronomy=true`, daily only)
- Model agreement/divergence instead of a single forecast (when `compare_models=true`)
- Per-day ensemble confidence, interquartile bands, and wet-member fractions instead of a single forecast (when `ensemble_spread=true`)
- Monthly temperature and precipitation anomalies for the next several months, with the ENSO status, instead of a forecast (when `granularity="seasonal"`)
- Snow and ice accumulation forecasts (when available). On the NOAA path, each total counts the amounts that the NWS gives between now and the end of the requested days. The NWS publishes the amounts for periods of up to 6 hours, and a period that is only partly inside that time counts by the part that is. The dates beside a total end where the NWS amounts end. Many offices publish snow and ice for about three days only, so the last date can be earlier than the last day you asked for. Snow after that date is not in the total.
- Per-day heat-stress and frostbite lines, automatically, on both the NOAA and Open-Meteo forecast paths, and an NWS HeatRisk line on NOAA forecast days rated level 1–4 in the contiguous US; the NOAA heat line uses NWS's own WBGT forecast where the grid publishes a usable one (see [Forecast heat stress and frostbite](#forecast-heat-stress-and-frostbite))
- A precipitation-type line, automatically, on Open-Meteo forecast days with snow or a freezing-drizzle / freezing-rain weather code (see [Precipitation type line](#precipitation-type-line))
- The sea-level pressure trend over 24 hours and a visibility line for each hour below 5 km (3.1 mi), automatically, on Open-Meteo hourly forecasts, which start at the current local hour (see [Hourly forecast: start hour, pressure and visibility](#hourly-forecast-start-hour-pressure-and-visibility))
- Snow on the ground and the freezing level, one line for each day, automatically, on Open-Meteo hourly forecasts (see [Hourly forecast: snow on the ground and freezing level](#hourly-forecast-snow-on-the-ground-and-freezing-level))
- A precipitation amount line, automatically, on each NOAA daily forecast period: `**Precipitation:** 0.16 in` (or `4.1 mm`), in the period's header lines, after the chance line when that is shown. It is NWS's forecast liquid precipitation (QPF) from the forecast grid, shared out over the period by how much of each grid interval falls inside it. For a period already under way, NWS starts the period at the current hour, so its amount covers only the rain still ahead and shrinks as the period goes on. It shows only when the amount rounds above zero in your precipitation unit, so a period of 0.12 mm or less has no line in inches. It does not depend on `include_precipitation_probability`. A period that the grid does not cover from start to end, a failed grid read, or a grid series in an unexpected unit has no line. No line does not mean no rain; the chance line tells you how likely rain is. The grid can be updated hours apart from the period text, so the amount and the text can disagree. Not on hourly NOAA output, not on the Open-Meteo path (which shows its own amounts), and not in `get_weather_summary`
- A snow level line, automatically, directly under that amount: `**Snow Level:** 4,800 to 5,700 ft above sea level (this point: 6,227 ft)`. The snow level is the lowest height at which NWS expects the precipitation to be snow, from the same forecast grid. It shows only in a period with a printed amount, and it counts only the hours that are wet and still ahead, from the lowest to the highest value. The level is in steps of 100 ft or 50 m, by your distance unit, beside the point's own elevation. There is no line when the lowest level is more than 1,000 m (3,281 ft) above the point (a limit of this server: higher up it is plain rain at the point), when NWS's printed text names a snow level itself, or when the grid does not give a usable level for all of the wet part. Many offices publish none. When at least one line is shown, a note under the data source says that rain and snow can mix near the level, that a range is the change of the level while it is wet and not a band where it snows, and that the forecast text of the period says what to expect at the point. No line does not mean no snow. Not on hourly NOAA output, not on the Open-Meteo path (which has its own [freezing level line](#hourly-forecast-snow-on-the-ground-and-freezing-level)), and not in `get_weather_summary`
- An SPC convective outlook line, automatically, for each day in the requested range whose Storm Prediction Center categorical outlook puts the point in a Marginal-or-higher risk area (see [SPC convective outlook line](#spc-convective-outlook-line))
- The NOAA Climate Prediction Center's 6-10 and 8-14 day outlooks, automatically, on daily and hourly forecasts with `days` of 6 or more (the default `days: 7` included) at points in the contiguous US, Alaska and Hawaii (see [CPC 6-10 and 8-14 day outlook section](#cpc-6-10-and-8-14-day-outlook-section))
- The official MET Malaysia forecast for the district, automatically, on daily forecasts at points in Malaysia: morning, afternoon and night, with the low and high, for up to 7 days (see [MET Malaysia district forecast section](#met-malaysia-district-forecast-section))
- Environment Canada's own worded forecast for the nearest city or named place, automatically, on daily forecasts at points in Canada with one within 10 km, for up to 7 days (see [Environment Canada city forecast section](#environment-canada-city-forecast-section))
- The two-hour forecast of Singapore's National Environment Agency (NEA) for the area with the nearest reference point, automatically, on daily, hourly and minutely forecasts at points in Singapore (see [Singapore two-hour forecast section](#singapore-two-hour-forecast-section))
- The NWS forecast discussion (when `include_discussion=true`)
- Daily solar radiation and sunshine hours (when `include_solar=true`; see [Solar radiation section](#solar-radiation-section))
- A life-threatening alert banner at the very top of the response, when the National Weather Service has one active for the point (the United States and its NWS-served territories — see [Life-threatening alert banner](#life-threatening-alert-banner))
- All timestamps in local timezone
- A line on days over a clock change, automatically, on Open-Meteo daily forecasts, with `compare_models` and `ensemble_spread`, and in the summary. Open-Meteo counts all days of a forecast in one UTC offset, so after a change a day covers, for example, 1 AM to 1 AM. The line names the date of the change and says which days are up to one hour off: `*The clocks change at this location on Mar 14, 2027. The source keeps one clock for all days of a forecast, so the values for that day and the days after it are for 24 hours that are up to one hour off the local day. Sunrise and sunset are in local time.*`

A value the model did not publish is omitted rather than rendered as zero. On
the Open-Meteo path a sample past a model's horizon or outside its coverage
comes back as JSON `null`; that line is simply left out, and a High/Low pair
missing one half still shows the half that exists. This is visible mainly under
`compare_models` and `ensemble_spread`, where an individual model can drop out
for a day — the default forecast publishes every sample.

### 2. get_current_conditions
Get current weather conditions for a location (global).

**Parameters:**
- `latitude` (required*): Latitude coordinate (-90 to 90)
- `longitude` (required*): Longitude coordinate (-180 to 180)
- `location_name` (optional): Name of a saved location — use instead of coordinates
- `city_name` (optional): Free-text place name to geocode — use instead of coordinates
- `include_fire_weather` (optional): Include fire weather (default: false). US locations get NOAA's published indices; elsewhere a Fosberg Fire Weather Index computed by this server, with dryness context. With `source="metar"`, the Fosberg index is computed from the station's own temperature, dew point and sustained wind, with no dryness context. On every source, a point in a US county (or county-equivalent) also gets one US Drought Monitor line for that unit (see [US Drought Monitor line](#us-drought-monitor-line)) and, where one of NOAA's two drought outlook maps has a drought word at the point, one line with [what NOAA expects of the drought](#drought-outlook)
- `include_normals` (optional): Include climate normals for comparison (default: false). Normals are **global**. For a point in the US — a place resolved to another country by name (a saved location or a `city_name`) uses the Open-Meteo normals — the first source that answers is used: NCEI's own service when an `NCEI_API_TOKEN` is configured, which serves NCEI's 1981-2010 normals (a token NCEI rejects falls through to the next source, with a note saying so); then, with no key, NCEI's 1991-2020 station normals from RCC ACIS, from the nearest station within 25 km (15.5 mi) that publishes both a normal high and a normal low; then 1991-2020 normals computed from the Open-Meteo archive. Outside the US the Open-Meteo normals are the only source. An ACIS answer reads `*Source: NCEI 1991-2020 station normals via RCC ACIS*`, followed by a line naming the station, its distance and its elevation in your units, for example `**Normals station:** BOULDER — 0.3 mi away, elevation 5489ft`. An NCEI answer reads `*Climate normals based on 1981-2010 data*` and `*Source: NCEI 1981-2010 station normals*`, followed by the same station line (the elevation only when NCEI gives it in metres). A station that publishes no precipitation normal for the date (or only a trace) shows no `Normal Precipitation` line. The precipitation normal is for one day. The station search does not cross the antimeridian. When ACIS has no qualifying station, or fails, the Open-Meteo normals render with no note about it. An Open-Meteo answer costs one 1991-2020 archive pull per location, reused for every date there. The Open-Meteo normals count days in the standard time of the place. The table is kept on disk after its first fetch, so later sessions reuse it too (`WEATHER_ARCHIVE_DISK_CACHE`). For US locations, also appends the record high/low for the date and the year it was set (source: NOAA Regional Climate Centers / ACIS); when the place was resolved by name, the record station is in the place's own country. The records line ends `records since <year>`, or, for a station whose data ended before last year, its first and last years (`records 1840–2003` for Toronto). A `**Records station:**` line below it names the station and its distance, for example `**Records station:** CHICAGO MIDWAY AP — 9.2 mi away`
- `source` (optional): `"auto"` (default), `"noaa"`, `"openmeteo"`, or `"metar"` — see Description. Any other value, an empty string or `null` included, is refused before any request is made, and the error lists the valid values.
- `units` (optional): "imperial" (default) or "metric", plus per-unit overrides — see [Units & Localization](#units--localization)

*Coordinates not required when `location_name` or `city_name` is provided.

**Description:**
Automatically selects the best data source: NOAA for US locations (real station
observations, richer detail) or Open-Meteo for international locations. Open-Meteo
values are **model-interpolated, not station observations**, and the output footer
says so. Use `source` to force a provider — `"openmeteo"` works anywhere including
the US (useful for comparison), while `"noaa"` outside the US will error.

On `"auto"`, a NOAA 404 or other 4xx falls back to Open-Meteo, with a note above
the data. When NOAA does not cover the point (for example Toronto, inside the US
routing box), the note says `NOAA does not cover this location; showing Open-Meteo model data instead.`
When the point resolved at NOAA but its station list then fails or cannot be read, it says
`NOAA could not provide its current observations for this location; showing Open-Meteo model data instead.`
A rate limit, a 5xx or a network failure at NOAA is not a fallback: you see the NOAA error.
With `source: "noaa"` there is no fallback: a list that cannot be read is an error
that names the other sources.

For some places NWS gives a station list with no station in it (as in much of south
and west Alaska in December 2026). The server then asks for the stations of the NWS
forecast office of that place and shows the nearest one within 25 km (15.5 mi), with
its name, distance and height above sea level:
`NWS gives no station list for this point. Showing Anchorage, Merrill Field Airport (PAMR), 1.7 mi from the requested point, elevation 138ft.`
Only a report from the last 6 hours with a temperature is used. When the nearest
station has none, a farther one within 25 km can answer, and a note names both. When
no station qualifies, or the office's list cannot be read, `"auto"` answers from
Open-Meteo with the note above, and `source: "noaa"` is an error that says which.

**`source="metar"` — real station observations worldwide.** A METAR is the
routine observation an airport issues, usually near :53 past the hour, with
off-cycle `SPECI` reports when conditions change sharply. It is a genuine
instrument reading rather than a model estimate. Outside the US it is the only
source whose main report is an observation. (In Singapore, a separate
[section of NEA readings](#singapore-readings-section) also follows the default
report. In Canada, a separate
[station reading](#canadian-station-readings-section) does, where one is near.)
Sourced from NOAA's Aviation
Weather Center (keyless), it works globally — including inside the US, where
it is a useful second opinion carrying flight category and the raw METAR text.

The tradeoff is deliberate and visible, which is why `"metar"` is never
selected automatically: Open-Meteo estimates conditions *at your exact
coordinates*, while a METAR measures them *at an airport* that may be tens of
kilometers away. Neither strictly wins, so the choice stays yours. Each station
report gives the station name, distance and 16-point bearing from the requested
point, observation time and age. It includes the station elevation when
available.

Caveats are surfaced, not buried:
- **Far station** — the nearest reporting station is 100–250 km away. When a
  nearer one has only an older report, the line says
  `Nearest station with a report of the last 90 minutes`.
- **Stale observation** — nothing nearby has reported in the last 90 minutes
  (accepted up to 6 hours; beyond that the station is not used). A fresh report
  from a station within 100 km is taken in place of an older one from a nearer
  station.
- **Search not complete** — a wider request failed, or a report could not be
  read. The station at hand is shown, and the line says that the search was not
  complete. With no station at hand it is an error, never "no station".
- **SPECI** — the report was issued off the hourly cycle.
- **No station** — nothing within 250 km yields a friendly message, not an
  error, and never a silent fallback to model data.

Sparse reports are normal: wind gusts appear in ~14% of observations and
present-weather in ~8%, so absent fields are omitted rather than rendered
blank. A missing pressure, cloud height or station elevation is left out too.
A visibility of `"10+"` keeps its qualifier (`+10 mi`) because "at
least 10" is a floor, not a measurement of exactly 10.

Limits on this source: `include_normals` and `include_fire_weather` work (see
the Returns list below), and the thermal-stress lines render from the station's
own temperature, dew point and sustained wind. TAF
(aerodrome forecasts), SIGMETs, G-AIRMETs and pilot reports are in
[`get_aviation_weather`](#18-get_aviation_weather), which also shows the raw METAR of
the TAF airport.
METAR is available only from `get_current_conditions`: `get_weather_summary`
refuses `source: "metar"` with a validation error.

**Mountain snowpack (automatic, on every source).** Near an automated USDA NRCS
SNOTEL site in the western US or Alaska, the answer ends with a
`## Mountain Snowpack (SNOTEL)` section: the site's latest snow water
equivalent, its percent of median, snow depth and the median peak. There is no
parameter, and the section is the **site's** measurement, not the point's. See
[Mountain snowpack section](#mountain-snowpack-section).

**Measured readings in Singapore (automatic, on the Open-Meteo and METAR
sources).** In Singapore the answer ends with a `## Measured in Singapore (NEA)`
section: heat stress (WBGT) with NEA's own level, rain, temperature and humidity,
each from the nearest station within 10 km that has a value, with its distance and
age. There is no parameter, and the main report does not change. See
[Singapore readings section](#singapore-readings-section).

**Measured station reading in Canada (automatic, on the Open-Meteo and METAR
sources).** Near one of Environment and Climate Change Canada's own stations, the
answer ends with a `## Measured nearby (Environment Canada)` section: the
temperature, humidity, wind and last hour's precipitation from one station within
25 km, with its distance, elevation and age. There is no parameter, and the main
report does not change. See
[Canadian station readings section](#canadian-station-readings-section).

**Measured station reading in Finland, Denmark, Greenland, the Faroe Islands,
Austria, Sweden, Switzerland, Germany, Slovenia, Czechia, Latvia, Belgium, the
Netherlands, Norway and South Tyrol (automatic, on the Open-Meteo source only).** Near a station of the national weather service (in South Tyrol, of the province), the answer ends with a `## Measured nearby (…)` section:
the temperature, humidity, wind and precipitation from one station within 25 km and
within 200 m of your point's elevation, with its distance, elevation and age. There
is no parameter, and the main report does not change. See
[Measured station readings in Europe and Greenland](#measured-station-readings-in-europe-and-greenland).

**Example:**
```
What are the current weather conditions in New York? (latitude: 40.7128, longitude: -74.0060)
What's the weather right now in Tokyo?
```

**Returns (US, via NOAA):**
- The observation's time and age. When no nearby station gives a readable time, the report shows the reading, says that its time is not readable, and warns that it may be old
- When the report shown is dated more than five minutes later than the clock of the computer that runs the server, the time line says so in place of an age, for example `(20 minutes ahead of this computer's clock)`. Below it stands: `⚠️ **This observation is dated later than this computer's clock**, so its age is unknown. The report's time or the clock is wrong. The observation may be old.` The values and a heat or frostbite line are still shown. Up to five minutes ahead reads `just now`
- When the nearest station's observation has no readable temperature, dew point, wind speed or barometric pressure, the report shows the next station within 25 km (15.5 mi) that has readings, and a note names both stations and the distance. When no such station is found, the server reads the raw METAR text that NWS sends with the station's own recent reports, and takes temperature, dew point, humidity, wind and pressure from the newest one that it can read in full, if an older recent report agrees with it. The answer then says: `*NWS gives no decoded values for this station report. The temperature, dew point, humidity, wind and pressure below are read from the raw text of the same report; NWS may not have checked them.*` This happens often in Hawaii and Puerto Rico, and with `source="noaa"` in Guam and the US Virgin Islands. When the text cannot be used either, a note says the observation has none of the four values and points to `source="metar"` for an airport report. An observation with even one of the four values has no note
- When the nearest station's report is over 6 hours old, has no readable time, or cannot be read, the report shows another station at any distance. A note names that station and gives its distance from the requested point. The distance is left out when NWS gives the station no usable position
- Current temperature, humidity, wind, pressure. From a US station the pressure is the altimeter setting of the report and is marked `(altimeter setting)`. It can differ a little from the sea-level pressure that `get_historical_weather` shows for the same station, mostly on high ground. From Open-Meteo it is the sea-level pressure and is marked `(sea level)`
- Wind gust, on the wind line, when it is at least 1.2 times the wind. NWS often leaves the gust out of its decoded values although the raw METAR text of the same report has it. When that text can be read in full and states the same wind speed and direction, the gust comes from the text, and the line says so: `**Wind:** 21 mph from 320°, gusting to 34 mph (gust read from the raw text of the same report)`. No other line uses that gust. A wind line without a gust does not mean that there was none
- Heat index or wind chill (when applicable)
- 24-hour temperature range
- Recent precipitation: the last 1, 3 and 6 hours, each when the NWS report has a value. A report sent between two hourly ones counts its amount only from the last hourly report, so that line reads `Since the last hourly report (an hour at most)`. The amounts of that hourly report, at most 90 minutes old and at most an hour before the report shown, then follow; else the first line stands alone. Only the minute of a report tells the two kinds apart, so an extra report sent in minutes 50 to 59 still reads `Last Hour`. An amount that NWS marks as rejected or questionable is not shown. `trace` means that the station recorded less than it can measure (under 0.127 mm, half of 0.01 in), or too little to show in your unit. A period with no value in the report has no line, and no line does not prove that it was dry. When the newest report names rain or snow and gives no amounts, they come from the same station's last hourly report, at most 90 minutes old. Each line from the last hourly report names the time at which its period ended (`Hour to Dec 24, 2026, 9:54 PM EST`), and rain or snow after that time is not counted
- Cloud cover and visibility (the visibility descriptor — `clear`, `haze/mist`, `fog`, `dense fog` — is keyed on the figure **as displayed**, **in the unit the report prints**, so it follows the km figure under metric preferences rather than a hidden miles value. When the report names another cause, such as snow, rain, smoke or dust, and no fog, mist or haze that fits the word, the line has the number only)
- The cloud cover line has the height of each layer above the ground. NWS often sends a report without its cloud layers although the raw METAR text of the same report names them. When that text can be read in full and every cloud group in it is certain, the line comes from the text and says so: `**Cloud Cover:** Overcast at 8005ft (read from the raw text of the same report)`. One damaged, contradictory or unknown group, and the line stays out. `Clear` means the same as in NWS's own layers: many automatic stations do not see clouds above 12,000 ft. When NWS gives that height, the line has it: `Clear below 12500ft`. When the sky cannot be seen, the line reads `Sky hidden, vertical visibility 1411ft`. No other line uses these clouds: the heat stress estimate still takes the sky as unknown, so it can say "assuming full sun" beside an overcast sky, and the `Conditions` line is not made up from them. No cloud line does not mean a clear sky
- Snow depth on ground (when available)
- Climate normals comparison (when `include_normals=true`), plus the US record high/low for today's date with attribution "Records: NOAA Regional Climate Centers (ACIS)"
- Fire weather indices (when `include_fire_weather=true`) — Haines Index, Grassland Fire Danger, Red Flag Threat, mixing height, transport winds, as published by NOAA
  (the category beside each figure — Red Flag Threat, and on the international
  path vapour-pressure deficit and topsoil moisture — is keyed on the value **as
  displayed**, so the number and its label can never disagree). When NWS gives none of the three
  indices, one line says so, and that this says nothing about the fire risk; the server makes no rating
  of its own from the season or the region. Then come the
  [US Drought Monitor line](#us-drought-monitor-line) for the county (or county-equivalent) and the
  [drought outlook](#drought-outlook) at the point. Both still appear when the NOAA indices could not be
  retrieved
- Thermal-stress context in extreme conditions (automatic, see below)
- The [mountain snowpack section](#mountain-snowpack-section) near a SNOTEL site (automatic)
- A life-threatening alert banner at the very top of the response, when the National Weather Service has one active for the point (the United States and its NWS-served territories — see [Life-threatening alert banner](#life-threatening-alert-banner))
- All timestamps in local timezone, with the zone abbreviation (e.g. `12:50 AM CST`)

**Returns (international, via Open-Meteo):**
- Current temperature and feels-like (when it diverges meaningfully from actual)
- Today's high/low range
- Dewpoint, humidity, wind with gusts, pressure, cloud cover percentage
- Recent precipitation (broken out into rain/showers/snowfall when present). The first line names the period that the model's answer states, normally `Last 15 minutes`; when it states none, the line reads `Amount (period not stated)`
- Climate normals comparison (when `include_normals=true`)
- Fire weather (when `include_fire_weather=true`) — a **Fosberg Fire Weather
  Index computed by this server** from the current temperature, humidity, and
  sustained wind, with its category, plus a dryness-context block (vapour-pressure
  deficit, topsoil moisture) when the model reports those values. Where the
  model's grid cell is water or ice (both top soil layers read exactly 0), the
  topsoil line says so instead of giving a value. If the model's current
  temperature, humidity or sustained wind is missing or unusable, the section says
  the index is unavailable and still shows any dryness lines and the derivation
  note; with no dryness value either, it is the one line
  `Fire weather inputs unavailable for this location.` Then comes the
  [US Drought Monitor line](#us-drought-monitor-line) when the point is in a US
  county or county-equivalent (for example a US point queried with `source="openmeteo"`), and the
  [drought outlook](#drought-outlook) there
- Thermal-stress context in extreme conditions (automatic, see below)
- The [mountain snowpack section](#mountain-snowpack-section) near a SNOTEL site
  (automatic; for example a US mountain point queried with `source="openmeteo"`)
- The [Singapore readings section](#singapore-readings-section) in Singapore
  (automatic)
- The [Canadian station readings section](#canadian-station-readings-section) near
  an Environment and Climate Change Canada station in Canada (automatic)
- The [station reports in 48 more countries](#station-reports-in-48-more-countries) are not included either.
- The [measured station reading](#measured-station-readings-in-europe-and-greenland)
  near a national station in Finland, Denmark, Greenland, the Faroe Islands,
  Austria, Sweden, Switzerland, Germany, Slovenia, Czechia, Latvia, Belgium, the
  Netherlands and Norway, or near one of South Tyrol in Italy (automatic)
- **No** life-threatening alert banner at an international point. It is gated on the location being one NWS serves, not on the source or the data path — so a point in an NWS-served territory, whose weather still renders through Open-Meteo, is eligible for it
- All timestamps in the location's local timezone, with the zone abbreviation (`GMT+1` where the time-zone data has no short name)

Visibility, snow depth, and cloud layer detail are not available on the
international path. Neither are NOAA's published fire-danger indices (Haines,
grassland, red-flag): those are agency products computed on NOAA's gridpoint
API, and no equivalent exists globally. The Fosberg index shown instead is
**derived by this server from model data, not an official fire-danger rating** —
the output says so and defers to national fire authorities, and its category
bands are a project heuristic rather than an agency scale. It renders anywhere
the model path runs and returns a usable current temperature, humidity and
sustained wind, including US locations queried with `source="openmeteo"`.

**Thermal stress (automatic, on every source: NOAA, Open-Meteo and METAR):**

Two safety lines render directly after the temperature/feels-like block, with
no parameter to enable them and nothing shown in moderate weather. They are
mutually exclusive by construction.

- 🥶 **Frostbite risk** — gate: effective wind chill at or below **−18 °F**.
  Bands a wind chill into a time-to-onset for *exposed* skin: High (10–30 min)
  at −18 °F, Very High (5–10 min) at −40 °F, Severe (2–5 min) at −54 °F,
  Extreme (under 2 min) at −67 °F.
- 🥵 **Heat stress** — gate: air temperature at or above **80 °F** *and* rounded
  WBGT at or above **80 °F**. Bands an estimated wet-bulb globe temperature
  into exertion risk: Elevated (80–84), High (85–87), Very High (88–89),
  Extreme (90+).

**Provenance.** The wind chill is the **North American Wind Chill Index**, the
joint NWS/Environment Canada 2001 model (Osczevski & Bluestein), valid for
temperatures at or below 50 °F and winds at or above 3 mph. The frostbite time
bands are **adapted from Environment Canada's wind chill program** (published in
°C; the °F banding here is a project heuristic adaptation) and describe the most
cold-susceptible fraction of the population — the conservative direction is
intentional for a safety line. The WBGT is the **Australian Bureau of
Meteorology's simplified estimate** from temperature and humidity alone, whose
own published assumption is *moderately high radiation with light wind* — a
full-sun outdoor estimate that can overestimate in shade, overcast, or strong
wind. The exertion bands follow the widely used flag-condition categories and
are likewise a project heuristic, since acclimatization genuinely shifts them.
Both numbers are **computed by this server**, not observed or agency-published,
and the heat line carries that caveat inline. In Singapore, the
[NEA section](#singapore-readings-section) below the report can also show a WBGT
that NEA measured; it is a separate reading and does not change this line.

**Night and overcast.** When the source reports that the full-sun assumption did
not hold at observation time, the heat line's caveat says so and says the actual
heat stress is likely lower than estimated. Night is Open-Meteo's `is_day` flag,
or on the NOAA path the sun below the horizon at the observation's timestamp.
On the METAR path it is the sun below the horizon at the **station's** position at
the observation's time. A NOAA or METAR report dated more than five minutes later than
the computer's clock never gets the night caveat, and neither does a NOAA report with no
readable time. Both can still get the overcast one. Overcast is a NOAA `OVC` cloud layer, Open-Meteo cloud cover
at 94 % or more (8 oktas), or on the METAR path an `OVC` layer or an obscured sky (a
`VV` group, which the feed reports as `OVX`); an empty METAR cloud list leaves the
caveat unchanged. When it is both, the caveat names night. When the source does not
report the signal, the caveat is unchanged. The band itself is never adjusted:
the level, the WBGT figure and the action clause are the same either way.

**Which value drives the band.** On the US path a station-published wind chill
drives both the band and the display, so the risk statement always matches the
`Feels Like (Wind Chill)` number above it; absent one, the index is computed
from temperature and sustained wind. On the international path it is always
computed and **never taken from `apparent_temperature`**, which is a Steadman
model making a different claim — so that line echoes its own basis. Below the
3 mph validity floor the air temperature itself becomes the effective value
(calm −50 °F air freezes skin regardless of wind), and is named as an air
temperature rather than as a wind chill. Wind that was *never reported* is
kept distinct from measured calm air: claiming "calm" from a missing
measurement would assert something nobody observed, and the air-temperature
band understates the risk if it is in fact windy — so that case says wind is
unknown and that the time could be shorter. Bands are computed on the rounded
displayed value, so the number shown and the band naming it never disagree.
Values display in the caller's preferred unit while the computation is always
on fixed °F, so the band is identical in metric and imperial. On the METAR path the wind chill is always computed from the station's temperature
and sustained wind, and the line echoes its own value; the calm and wind-not-reported
bases apply as on the model path.

Missing inputs simply omit the line — there is no "unavailable" note, since
absence of a bonus line needs no announcement.

**Returns (worldwide, via `source="metar"`):**
- Station name, ICAO identifier, distance and bearing from the requested
  point, and elevation when available
- Observation time in the station's local zone, with its age. When the report is dated more than five
  minutes later than the clock of the computer that runs the server, the line says so in place of an age,
  for example `(20 minutes ahead of this computer's clock)`, and below it stands: `⚠️ **This observation
  is dated later than this computer's clock**, so its age is unknown. The report's time or the clock is
  wrong. The observation may be old.` The station, the values and a heat or frostbite line stay. Up to
  five minutes ahead reads `just now`
- Temperature with dew point and computed relative humidity
- Thermal-stress context in extreme conditions (automatic, see above)
- Wind direction (or "Variable") and speed, with gusts when reported
- Visibility, preserving a `"10+"` qualifier
- Sky condition layers with heights where reported. A layer with a height and no cover reads `Cloud at 700ft (cover not given)`
- Present weather, decoded (e.g. `BCFG` → "Patches fog")
- Pressure, when available: `(altimeter setting)`, `(sea level)`, or both as `1015 hPa (altimeter setting; sea level 1016 hPa)`
- Flight category (VFR / MVFR / IFR / LIFR)
- The raw METAR text, as the observation of record
- Climate normals and US records (when `include_normals=true`)
- Fire weather (when `include_fire_weather=true`) — a **Fosberg Fire Weather
  Index computed by this server** from the station's reported temperature, dew
  point and sustained wind, with its category. It uses the humidity the report
  prints, but the station's unrounded temperature and wind, so the index is the
  same in every unit system. A recomputation from the rounded temperature and
  wind lines can therefore differ by 1. It is not an official
  fire-danger rating, and there is no dryness context (a METAR does not carry
  it). A report that omits one of the three inputs gets one line naming what is
  missing instead of an index. At a US point, the section also points to
  `source="noaa"` for NOAA's published Haines, grassland and red-flag indices.
  The [US Drought Monitor line](#us-drought-monitor-line) follows when the point
  is in a US county or county-equivalent, and then the [drought outlook](#drought-outlook). Both also
  appear when no station is found: the no-station answer then carries a `## Fire Weather` section
  holding only these lines
- The [mountain snowpack section](#mountain-snowpack-section) near a SNOTEL site,
  also on the no-station answer
- The [Singapore readings section](#singapore-readings-section) in Singapore
- The [Canadian station readings section](#canadian-station-readings-section) near
  an Environment and Climate Change Canada station in Canada, also on the no-station
  answer
- A life-threatening alert banner at the very top of the response, when the National Weather Service has one active for the point (the United States and its NWS-served territories — see [Life-threatening alert banner](#life-threatening-alert-banner))

Any field the station did not report is omitted. The alert banner, by contrast, **is** available here:
it is gated on the location rather than on the source, so a US airport queried
with `source="metar"` gets it like any other US request.

### 3. get_alerts
Get active weather alerts, watches, warnings, and advisories. Coverage is routed by country: the United States (NOAA), Canada (Environment and Climate Change Canada via MSC GeoMet), 38 European MeteoAlarm member countries (each country's official national warnings), Japan (the Japan Meteorological Agency, matched to the requested point by JMA warning area), Malaysia (MET Malaysia's national list, not compared with the point), and — via their official national CAP feeds — India (NDMA SACHET), the Philippines (PAGASA), Indonesia (BMKG), Mexico (SMN-CONAGUA), Brazil (INMET), Argentina (SMN), Thailand (TMD), Colombia (IDEAM), Saudi Arabia (NCM), New Zealand (MetService), the Solomon Islands (Solomon Islands Meteorological Service), the Turks and Caicos Islands (TCI Emergency Alerts), Botswana (Department of Meteorological Services), Belize (National Meteorological Service), Madagascar (Météo Madagascar), Nigeria (NiMet), Costa Rica (IMN), Ecuador (INAMHI), Panama (IMHPA), Paraguay (DMH-DINAC), Libya (Libyan National Meteorological Center), Qatar (Qatar Civil Aviation Authority), Bahrain (Bahrain Meteorological Directorate), Tanzania (Tanzania Meteorological Authority), Cameroon (Cameroon National Meteorology Department), Egypt (Egyptian Meteorological Authority), the Dominican Republic (INDOMET) and Algeria (Office National de la Météorologie). A point in Great Britain also gets the Environment Agency's flood warnings and alerts for England. Elsewhere, an optional `GOOGLE_WEATHER_API_KEY` adds official alerts for ~45+ more territories via the Google Weather API; without that key those regions receive a clean "not yet covered" message.

**Parameters:**
- `latitude` (required*): Latitude coordinate (-90 to 90)
- `longitude` (required*): Longitude coordinate (-180 to 180)
- `location_name` (optional): Name of a saved location — use instead of coordinates
- `city_name` (optional): Free-text place name to geocode — use instead of coordinates
- `active_only` (optional): Show only active alerts (default: true)
- `detail` (optional): `summary` (headline + timing), `standard` (default; adds instructions), or `full` (adds the complete description). For the Turks and Caicos Islands, Botswana, Belize, Madagascar, Nigeria, Costa Rica, Ecuador, Panama, Paraguay, Libya, Qatar, Bahrain, Tanzania, Cameroon, Egypt and the Dominican Republic, `standard` already prints the description, and `full` adds any web link and lists up to 25 warnings. For the Turks and Caicos Islands and Bahrain, `full` also adds the full text of each translation. At `summary` and `standard`, an NWS alert whose event name does not say the hazard (Special Weather Statement, Short Term Forecast, Hazardous Weather Outlook, Marine Weather Statement, Severe Weather Statement, Hydrologic Outlook) carries one line that names it. The line reads `**Hazard:**` with NWS's own headline, or else `**From the description:**` with the first sentence of the description (up to 200 characters). An alert with neither gets no line. `get_weather_summary` shows the same line, because it asks for alerts at `summary`.

*Coordinates not required when `location_name` or `city_name` is provided.

**Description:**
Retrieves current weather alerts for safety-critical weather information, routed by the location's country:

| Region | Source | Output shape |
|--------|--------|--------------|
| United States, Puerto Rico, Guam, the Northern Mariana Islands, the US Virgin Islands and American Samoa — whether the location carries the territory's own country code (as a saved location or a geocoded `city_name` can) or only coordinates | NOAA National Weather Service | Severity/urgency/certainty, effective/expiration (and onset/end) times in the location's local time with the zone abbreviation for each time (e.g. `3:00 PM CST`; `GMT+10` in Guam), affected zones, instructions |
| Canada | Environment and Climate Change Canada (MSC GeoMet) | Alert name + type (warning > watch > advisory > statement; when there are more than the limit, within one type by colour with Red first, then those for the zone of the point, then the newest; the alerts that the order of type and time alone puts within the limit follow under `**More alerts:**`, and the places that are then free, up to twice the limit, go to those of the rest that are more severe, by type and then colour, than the mildest one shown; the line for the rest names their colours, and `summary` counts each colour), affected area, risk/confidence where provided, issued/ends times, full alert text verbatim — no invented severity fields. Near Canadian waters, a second section: `## Marine warnings — Environment Canada`, Environment Canada's marine warnings for each marine zone within 10 km of the point (see below) |
| Europe (38 MeteoAlarm members; not the overseas places of France, the Netherlands and Norway, see below; no ✅ for Malta) | The country's national meteorological service, via EUMETNET MeteoAlarm; in Norway MET Norway's own list too | CAP severity/urgency/certainty, MeteoAlarm awareness colour, areas, issued/expires times as published, headline/description/instruction verbatim (one repair: an `&amp;` left as text in a headline or an area is printed as `&`); the Netherlands, and any other country whose full feed is too slow or too large, from MeteoAlarm's short list, never with a ✅. In mainland Norway, Sweden, Switzerland, the United Kingdom, Estonia and Latvia the warnings for the point come first (see below) |
| Svalbard and Jan Mayen, and the sea around them (74–81.5° N, 9–35.5° E and 70.5–71.5° N, 10–7° W) | MET Norway's own list (MetAlerts) | Matched to the point by the areas MET Norway draws. Over the point: colour, severity, certainty, area, times, description and instructions as published (`full` adds the consequences). Around the place: one line each. Never a ✅ (see below) |
| Great Britain (in addition to MeteoAlarm's UK warnings) | Environment Agency flood warnings (England only) | A Great Britain answer has two sections. `## Weather warnings — MeteoAlarm (UK Met Office)` comes first. It has all warnings of the country, those for the point first (see below). `## Flood warnings — Environment Agency (England)` comes second. Each section states its own verdict, so a MeteoAlarm all-clear does not cover the flood section. The flood section lists the flood warnings and alerts in force for flood areas within 1 km of the point, as matched by the Environment Agency. EA's own severity names (Severe Flood Warning, Flood Warning, Flood Alert), most severe first; "no longer in force" items are never listed. `summary`: counts by severity; `standard`: severity, area, river or sea, tidal, county, last-reviewed / severity-changed / message-changed times and the flood area ID; `full`: adds the warning message verbatim. Times as published, with no time zone |
| India / Indonesia / Mexico / Brazil / Argentina / Thailand / Colombia / Saudi Arabia / New Zealand | National CAP feeds — NDMA SACHET / BMKG / SMN-CONAGUA / INMET / SMN (Argentina) / TMD / IDEAM / NCM / MetService | CAP severity/urgency/certainty, matched to the requested point by the alert's own polygon where the feed publishes geometry, with a separate block for alerts drawn beside the point (within 5 km) and a country-level block for alerts that carry no usable geometry; issued/onset/expires as published (Argentina's are corrected where a warning shows that its times are three hours late, see below); headline/description/instruction verbatim (Mexico's text is Spanish, as SMN-CONAGUA publishes it; Brazil's is Portuguese, as INMET publishes it, with no translation; Argentina's is Spanish, as SMN publishes it; Thailand's is TMD's English feed; Colombia's and Saudi Arabia's is the English variant of the alert, and New Zealand's the first variant, as published) |
| Philippines / Solomon Islands / Turks and Caicos Islands / Botswana / Belize / Madagascar / Nigeria / Costa Rica / Ecuador / Panama / Paraguay / Libya / Qatar / Bahrain / Tanzania / Cameroon / Egypt / Dominican Republic / Algeria | National CAP feeds — PAGASA-DOST / Solomon Islands Meteorological Service / TCI Emergency Alerts / Botswana Department of Meteorological Services / National Meteorological Service of Belize / Météo Madagascar / NiMet / IMN / INAMHI / IMHPA / DMH-DINAC / Libyan National Meteorological Center / Qatar Civil Aviation Authority / Bahrain Meteorological Directorate / Tanzania Meteorological Authority / Cameroon National Meteorology Department / Egyptian Meteorological Authority / INDOMET / Office National de la Météorologie | Country level only: every warning in force is listed for the whole country, under a note that it may not affect your exact location, because the areas these feeds draw can leave out places that the warnings name (those of Libya, Tanzania, Cameroon and Egypt were not measured, so they are not trusted either). CAP severity/urgency/certainty, issued/onset/expires as published, headline/description/instruction verbatim: Spanish for Costa Rica, Ecuador, Panama, Paraguay and the Dominican Republic, Arabic for Libya, English, Haitian Creole and Spanish for the Turks and Caicos Islands, English and Arabic for Qatar and Bahrain, English and Swahili for Tanzania (one feed for each language, see below), and English for the others (Algeria sends each warning in French, English and Arabic in one document, and the English text is shown). The server translates nothing. The Turks and Caicos and the Bahraini output leave out the `**Sender:**` line, because those feeds name an individual or a user account there. For every country in this row except the Philippines, the Solomon Islands and Algeria, the description prints at `standard` as well as at `full` |
| Japan | Japan Meteorological Agency (disaster-prevention XML feed) | Warning name in Japanese as published with an English gloss beside it where known, JMA tier (Emergency Warning / Warning / Advisory), the qualifying condition where given, the issuing office and the bulletin time. Matched to the requested point by class10 warning area; a lifted (`解除`) warning and JMA's explicit quiet marker (`発表警報・注意報はなし`) are not shown as active |
| Malaysia | MET Malaysia (Malaysian Meteorological Department), its national warning list on data.gov.my | Heading (with the category or stage, where there is one), title, issue time and end, the start when it is still ahead, and the text and instruction in English; the Malay texts too at `full`. All warnings in the country, not compared with the point; never a ✅ |
| Elsewhere (~45+ territories, **needs `GOOGLE_WEATHER_API_KEY`**) | Official national weather services, aggregated by the Google Weather API | CAP severity/urgency/certainty, area name, effective/expires times in the alert's own timezone offset, description/instructions/safety recommendations verbatim, and the issuing publisher named per alert |

When the Canadian or Japanese feed could be read only in part for the requested area (GeoMet still listed more alerts after up to five pages or sent fewer alerts than it counted, or the JMA bulletin carries a warning entry for the area that could not be read), the answer says so, shows the alerts it could read, and does not show the ✅ all-clear.

**Canadian marine warnings are a section of their own.** Environment Canada publishes its marine warnings (a gale warning, for example) by marine zone, apart from its public weather alerts. For a point in Canada the server reads both, and lists the marine warnings under `## Marine warnings — Environment Canada`, before the footer. A zone is listed when its outline contains the point or lies within 10 km of it, nearest first. The 10 km figure is this server's own: the published outlines are coarse, so a point on open water or on the shore can fall just outside them. A zone matched from outside its outline says so: *Matched within 10 km of this zone's outline; the point is outside it.* A point less than 0.01 km from an outline counts as on it. A point can be in more than one zone, where zones overlap or share a border. Each warning is listed by name with the part of the zone it covers, for example `- **Gale warning** — Strait of Georgia - north of Nanaimo`. Ended warnings are not shown, with `active_only: false` too. A warning whose status is neither in effect nor ended is shown with its status as published, `(status: …)`, or `(status not published)`, and is never read as ended. The warnings carry no issue, start or end time of their own, so the section prints the time Environment Canada last updated the zone's page, in UTC and in the form of the server's clock setting (`update time not published` when that time carries no time zone). A matched zone with no warning reads `No marine warning is in effect for <zone> on Environment Canada's marine page (updated <time>).`, with no ✅. The section is the same at every `detail` level, and `get_weather_summary` shows it in its alerts section. A Canadian point more than 10 km from every zone, such as Calgary, gets no section, and its answer is unchanged. A shore point can get one: Toronto lists Lake Ontario.

**The Canadian ✅ covers the public weather alerts only.** When the marine section is shown and there is no public alert, the ✅ line is followed by `This covers Environment Canada's public weather alerts. Marine warnings are listed separately below.` If the marine zones cannot be read, there is no ✅: the answer reads `No active weather alerts were found in Environment Canada's public weather alerts.`, and the section reads `⚠️ Environment Canada marine warnings could not be read — if this point is on or near Canadian waters, this is not an all-clear.` That is not an error result, nothing is cached, and the next call asks again. A failed read of the public alerts still fails the call, whatever the marine read gave. At Alert, Eureka and Sable Island there is no ✅ at all, because Environment Canada has no public forecast zone there: an empty answer says that this is not an all-clear, and any alert in the list is shown as anywhere else. **The same holds wherever no public forecast zone reaches the point.** Alerts stay in those zones, and about 38 % of Canada's land has none: most of the Arctic between the settlements, and parts of Nunavik, Labrador, northern British Columbia and the Northwest Territories. North of 50° N, a point 5 km or more from every zone, at sea too, gets no ✅ with the code of Canada. The server compares the point with its own copy of the zones, and the answer gives the date of that copy. The alerts are still read, and any alert in the list is shown.

**A point at sea with no country can get the marine section too.** Open water often has no country. When the country lookup failed or found no country, and the point lies within 41–84° N, 141–52° W, the server also reads the marine zones. That box only decides whether to ask: what you see comes from a zone match alone. The section then follows whichever answer the routing gave (NOAA, Google or the not-covered message), after that answer's own footer, and ends with its own credit, *Marine warnings: Environment and Climate Change Canada (MSC GeoMet), shown unaltered.* (no credit under the failure line). The answer above it is reworded so that it does not contradict the section. When the section is shown, NOAA's empty answer reads `The National Weather Service returned no alerts for this request.`, Google's no-coverage answer reads `Google Weather does not cover this location. This is not an all-clear.`, and the not-covered message begins `Public weather alerts are unavailable for this location.` Whenever the marine zones were read, matched or not, Google's note reads *The country is unknown. Google's list may be incomplete. This is not an all-clear.*, and an NWS refusal reads `The National Weather Service answered that this point is outside its alert area. This is not an all-clear.` For example, at 70.50, -135.00 in the Beaufort Sea the lookup finds no country and the point is inside the server's Alaska box, so it goes to NOAA. NWS answers that the point is outside its alert area, and the Tuktoyaktuk and Mackenzie zones follow the NOAA footer (read live on 17 December 2026). A point whose country is known and is not Canada never reads the marine zones: 43.60, -77.50 on Lake Ontario resolves to the United States and gets NOAA's answer alone.

Country resolution: a saved location or geocoded `city_name` that already knows its country is used directly; coordinate-only requests use a cached country-level reverse lookup (Nominatim, `zoom=3`). A "no country" answer (e.g. US coastal waters) falls back to the US bounding boxes, preserving NOAA marine alerts offshore.

**NOAA cancellations and updates are labelled.** A NOAA message that cancels an alert shows ✖️ in place of the severity marker, ` — cancelled` after the event name and the note *This NWS message cancels the alert. It is no longer in effect.*, and is listed after every other alert; an update shows ` (update)` after the event name. With `active_only: false` the count reads `N alerts found` (not "active"), followed by `(K cancelled)` when any of them are cancellations, and an empty answer reads `No weather alerts for this location.` NWS sends at most 500 messages in one answer, the newest first. With `active_only: false` and 500 messages or more, one line under the count says that older ones may be missing and that one of them can still be in force.

**NWS test messages are shown as tests.** NWS marks some messages as not real, with the status `Test`, `Exercise`, `System` or `Draft`, and sends them in the same list as the real alerts. No message is left out. At every `detail` level a marked one is headed `ℹ️ **TEST, not a real alert: Tsunami Warning**` (or `EXERCISE`, `SYSTEM MESSAGE`, `DRAFT`) in place of the severity marker and the event name, with ` (update)` or ` (cancellation)` after it where that applies, and the note *NWS sent this message with the status Test. It is not a real alert.* The rest of the entry prints as usual. Marked messages come after all real alerts and cancellations, and the count keeps them apart: `⚠️ **1 active alert found**, and 1 message marked Test that is not a real alert`. The `**Status:**` line then reads `Active messages only`, or `Active and ended messages` with `active_only: false`. When every message is marked, there is no ✅: the answer reads `ℹ️ **Every message that NWS sent for this location is marked Test (1 message).** *It is listed below. This is not an all-clear.*` Two rules lean towards a real alert: a status that is missing, cannot be read or is another word changes nothing, and a message with a VTEC code (NWS's own product code) that is not a whole test code (`/T.…/`), or that has anything else beside it but a hydrologic code, is shown as a real alert whatever its status says.

**A damaged entry in the US list is counted.** An entry of the National Weather Service's list that cannot be read is left out, and the other alerts are shown as usual. A line above the result says so at every `detail` level: `⚠️ *1 entry in the National Weather Service list could not be read and is not shown — this is not an all-clear.*` When no entry could be read, there is no ✅: the answer reads `ℹ️ **No alert among those that could be read.**`, or, above a section with Canadian marine warnings, `ℹ️ **No National Weather Service alert could be read.**` Beside a damaged entry the line on tests begins `Every message that could be read for this location is marked Test`. An effective or expiry time that is missing reads `not given`, and so does a missing severity, urgency or certainty. A time that cannot be read reads `could not be read`.

**A not-covered answer is never an all-clear.** Where the server has no source for a point, it says that no public weather warnings were checked and that this is not an all-clear, then lists the areas it covers. When the country of the point could not be looked up, it also says to ask again in a few minutes, because the point can lie in a covered country.

**A point NWS refuses gets a not-covered answer.** NWS answers some points the NOAA path reaches, for example Midway Atoll or most of Wake Island, with "this point is outside the alert area". The tool then says that the National Weather Service answered that the point is outside its alert area, and that no other official alert source was checked for this answer. It also says that this is not an all-clear and that the answer cannot tell you whether alerts are in effect at the point, and it links the World Meteorological Organization's map of official warnings. The one difference is a point with no known country inside the Canadian-waters box above, where Environment Canada's marine zones were read: there the answer says only that the point is outside NWS's alert area and that this is not an all-clear, with the same link, and the marine section follows. It is not an error result, and no other source is tried, with one exception. If the country lookup failed, the point reached NOAA only through the server's coordinate boxes, so it may be across a border. Then, when `GOOGLE_WEATHER_API_KEY` is set, the Google Weather API is asked instead. Its answer says *the National Weather Service answered that this point is outside its alert area, so the Google Weather API was asked instead*. A Google failure there fails the call, as it does on the Google path. A point whose country is known, such as one on Midway or a refused one on Wake, keeps the not-covered answer, and so does a point where the lookup answered with no country. NWS's answer decides, not a boundary drawn by this server. **The southern tip and the shore of Wake Island are different**: NWS answers them, but only from the marine zone around the island, and it has no public forecast zone for the land. A warning in that list is shown as anywhere else. When the list is empty, the answer has no ✅ and says why. The answer is reused for 5 minutes. `get_weather_summary` shows the same answer in its alerts section. Any other NOAA error at the point still fails the call. When the country lookup failed, every NOAA alerts answer, the refusal included, carries the note *the country lookup service was unavailable, so routing fell back to coordinate checks*.

**The keyed fallback is the last branch only.** The US, Canada, the MeteoAlarm countries, India, the Philippines, Indonesia, Mexico, Brazil, Argentina, Thailand, Colombia, Saudi Arabia, New Zealand, the Solomon Islands, the Turks and Caicos Islands, Botswana, Belize, Madagascar, Nigeria, Costa Rica, Ecuador, Panama, Paraguay, Libya, Qatar, Bahrain, Tanzania, Cameroon, Egypt, the Dominican Republic, Algeria, Malaysia, and Japan are jurisdictional authorities and stay first choice — they **never contact Google**, key or no key — except a point NWS refuses after a failed country lookup (see above). There is a second exception. When the country of a point is not known (the lookup failed, or it answered with no country) and the point is outside the US and NWS territory boxes, the point reaches this branch, and Google answers it when a key is set. The server then did not check the national services it reads directly, and one of them may cover the point. So that answer shows no ✅: it reads `ℹ️ No active alerts listed for this location via the Google Weather API.`, then says that the national alert services were not checked and that this is not an all-clear. An answer with alerts carries the same note after its count line, and so does the Google answer after an NWS refusal. Inside the Canadian-waters box, where Environment Canada's marine zones were read, the note says instead that the country is unknown, that Google's list may be incomplete and that this is not an all-clear (see the marine section above). There is a third exception: an overseas place that the MeteoAlarm feed of France, the Netherlands or Norway does not cover (listed below; not Svalbard and Jan Mayen, where MET Norway's own list is read and Google is never asked). Its country is known, but this server does not read its official warnings, so Google is asked when a key is set. No answer there shows a ✅, and each one says that the official warnings of the place were not read and that this is not an all-clear. There is a fourth exception, the Dominican Republic: with a key, Google is asked beside INDOMET, and both lists are shown (see "In the Dominican Republic, a Google key adds a second list" below). Without a key the elsewhere branch is byte-for-byte the message it has always returned, except where a marine section is shown and in those overseas places. Google's coverage list ([authoritative here](https://developers.google.com/maps/documentation/weather/coverage)) includes Australia among others; any list in these docs is representative, not exhaustive. Matching is by **provider polygon**, so Google's own caveat applies — "country and region coverage alignment may not be exact" — An uncovered region answers HTTP 404 and renders an explicit no-coverage note stating that **this is not an all-clear** — distinct from a covered region with nothing active, which renders a ✅ none-found result when the country of the point is known and the point is not in one of those overseas places (else the ℹ️ answer above); the coverage caveat is rendered either way. Alert text appears in the publisher's source language (only the title is translated — a provider restriction). Unlike the optional pollen key, a **key failure here surfaces loudly**: a rejected key, quota exhaustion, timeout, or network error returns an error rather than a possibly-false "no alerts", because alerts are this tool's entire answer.

**MeteoAlarm coverage is country-level, except in Norway, Sweden, Switzerland, the United Kingdom, Estonia and Latvia** (see the two parts on the warnings for your point below): most of the keyless MeteoAlarm feeds carry no region geometry, and this server does not read the polygons that some others do carry (Israel and Ukraine, for example), so all of a country's warnings are returned with an explicit coverage note — warnings may not affect the exact requested point. **The Golan Heights get no ✅**, because in an earlier check of MeteoAlarm's feed for Israel no warning area was drawn over them: when no warning can be listed, the answer says that this is not an all-clear, and why, also when an entry could not be read or the short list was used. **Malta gets no ✅ either**, because in an earlier check no list of its feed was seen to hold a warning. A feed can list one message more than once. Such copies are shown as one warning with the areas of all, but only when all of them agree in level (colour and severity), event (the name in the heading), times and status. If any copy differs, every copy of that message is listed and counted as a warning of its own, with its own level and areas, also the copies that agree. **The heading of a warning is its published event.** Some events name no hazard: only the colour (`Yellow Warning`, often in Greece), a code (`awareness_type=6, awareness_level=2`, Romania) or `no text` (Luxembourg). The heading then has the hazard word that MeteoAlarm publishes in the same warning (`awareness_type`), for example `🟡 **Low-temperature warning** — Yellow (Moderate)`, and the headline and the other texts stay as published. Entries the publisher marks green (MeteoAlarm's "no warning" level) are not listed or counted, and neither is an entry marked as an all-clear (CAP `responseType` `AllClear`) that names an earlier message and ends no later than it was sent. A reference to nothing, to the entry itself, or without a sender names no earlier message. Every other entry marked `AllClear` is listed as a warning, because the Icelandic Meteorological Office marks all its warnings so. This holds at every `detail` level and in the `get_weather_summary` alerts section; one line under the verdict states how many there were, for example `*3 entries not listed: <service> marks them as no warning (green on MeteoAlarm's scale) or as over.*`. A country with only such entries reads `✅ No active weather alerts` with that line. The rule reads the structured level, response type, reference and times only, never the warning text; an entry with no awareness level, or a `responseType` of `None`, still counts as a warning. **The list is ordered by awareness colour first** (red, orange, yellow), then by severity, then by the earliest expiry, because the colour is the level that all these countries share, while each country chooses its own severity: Israel uses `Minor` for yellow and for orange warnings. A warning with no known colour is placed by its severity, and never below the yellow ones.

**The Netherlands is read from MeteoAlarm's short list.** The country feed is about 38 MB, too large to read in time, so the server reads MeteoAlarm's short list and the CAP document of each warning in it. The list covers today and normally tomorrow; warnings that start later and warnings with no end time are not in it. So **an answer for the Netherlands never has a ✅**, and each one has this line above the verdict: `*This answer uses MeteoAlarm's short list for the Netherlands (updated 2026-12-24 10:59 (UTC)). The list covers today and normally tomorrow; warnings that start later and warnings with no end time are not in it. For all warnings, see KNMI: https://www.knmi.nl/nederland-nu/weer/waarschuwingen (land) and https://www.knmi.nl/nederland-nu/weer/waarschuwingen-en-verwachtingen/waarschuwingen-kust-en-noordzee (coast and North Sea)*`. With no warning in the list the verdict is `ℹ️ **MeteoAlarm's short list has no active weather warning for the Netherlands.** This is not an all-clear.` At most 1,000 documents are read, the most severe warnings first and those of unknown severity with them, so what a limit or the time leaves out is the mildest. One that was not read is counted in the line of the next paragraph. So is an entry whose link gives another warning than the one it names, or that names none; the warning that did come is still shown. A complete list is kept for 5 minutes; an incomplete one is not kept. A list that fails, or is more than 3 hours old, is an error that names the KNMI pages.

**The other 37 countries use the short list only when the full feed is too slow or too large.** The server always asks for the full feed first. If that feed has not arrived after 20 seconds, the server also asks for the short list. If the full feed still arrives in time (`API_TIMEOUT_MS`, 30 seconds by default), the answer comes from it. If it times out, or is too large, the answer comes from the short list. It then **never has a ✅**, and has this line above the verdict: `*MeteoAlarm's full list for Switzerland did not arrive, so this answer uses its short list (updated 2026-12-25 09:35 (UTC)). The list covers today and normally tomorrow; warnings that start later and warnings with no end time are not in it. For all warnings, see https://www.meteoalarm.org or MeteoSwiss.*` With the default timeout such an answer takes about 30 seconds, and at most about 40. The short list is kept for 5 minutes, but each new call asks for the full feed first. A warning document that is not the one the list names is not shown, and it counts as not read. If the short list does not help either, the call fails with the error of the full feed. Any other failure of the full feed is an error at once, and the short list is not used. Mainland Norway has one more way: when MeteoAlarm fails there, MET Norway's own list can give the answer (see "In Norway the warnings for your point come first" below).

**`get_weather_summary` can name MeteoAlarm warnings that another read of the same call had.** When a part of the alerts could not be read, the summary asks again and shows one answer. A warning that only another of its reads listed is then named in a block below that answer, or directly above its ✅. The block says that the warning may be over, changed or replaced, and that this is not an all-clear. It names five warnings at most, the highest level first, and counts the rest, with their highest severity when it is above that of the five (`…and 2 more, including 1 Extreme`). A warning is left out only when its own end has passed or when the answer has it, also by name from MET Norway or NVE. One that was cancelled or replaced between two reads is named. `get_alerts` reads once and has no such block.

**Every MeteoAlarm answer ends with MeteoAlarm's link and its notice about delays**, as its terms ask. In Great Britain the source line of the flood warnings follows it, and in mainland Norway the credit for MET Norway's own list. At `detail: "summary"` the counts are followed by the times of issue of the first and the last warning, for example `**Issued:** 2026-12-23 13:08 (+01:00) to 2026-12-25 07:55 (+01:00)`.

**At `detail: "summary"` a `**By hazard:**` line names the hazards beside the counts**, the most severe first, for example `**By hazard:** Frost: 26 | Wind: 11`. This is the default level of `get_weather_summary`. The names are the publisher's own and in its language; Japanese ones have an English gloss where one is known. A name is cut after 80 characters with `…`. A name cannot change how the rest of the line reads: a character that formats text or stands between two names is printed as a similar one (`|` and a backslash as `/`, `[ ]` as `( )`, `< >` as `‹ ›`, a backtick as `'`, `_` as a space), and `*` and check marks are left out. Ordinary names such as `Rain & Snow` stay as published. At most ten are named and the rest are counted as `others`. In MET Norway's list each group has its own line, those for warnings of uncertain area and for warnings elsewhere too. In Canada the order is by colour and then type, and a warning with no colour, or one not known here, stands before the Yellow ones. An entry without a name is `not named`. MeteoAlarm, MET Norway's list, the national CAP feeds, Canada and Japan have the line. The names are those of the listed warnings only, so a hazard that is not there is not an all-clear.

**In Sweden, Switzerland, the United Kingdom, Estonia and Latvia the warnings for your point come first.** The server reads the areas that these warnings draw and compares them with the point on your computer. Every warning in the list stays in the answer. For example, in Davos with `detail: "summary"`:

> ⚠️ **79 active warnings for Switzerland**
>
> **By severity:** Moderate: 79<br>
> **By colour:** Yellow: 79<br>
> **Issued:** 2026-12-23 12:31 (+01:00) to 2026-12-23 16:58 (+01:00)
>
> **For your point: 9** (Yellow: 9)
>
> *6 of them are not drawn over your point, but within 5 km of it.*
>
> **Elsewhere in Switzerland: 70** (Yellow: 70)

- **A warning drawn within 5 km of your point counts as one for your point.** The areas are simplified, and a town can lie just outside the warning for its own region: Haparanda by 0.9 km, Chur by 0.3 km. Such a warning has the line `**Area note:** drawn beside your point, within 5 km, not over it`. So a warning for the next valley, or for the sea off a coastal town, can be in this group.
- **A warning whose area is missing or cannot be read whole** is in this group too, and so is one that draws more in another language than in the text shown. It has the line `**Area note:** no usable area published; it may apply to your point`. The answer never says of such a warning that it is not over your point. In Latvia the warnings for the sea areas of the Gulf of Riga have no area, so they are in this group everywhere in the country.
- **None drawn over the point or within 5 km is not an all-clear**, and the answer says so. A ✅ is shown only when the whole country has no warning. In Switzerland, in Austria and in the Italian Alps it also needs that no avalanche level is published for the region and that the avalanche bulletin was read.
- **Each group has the whole display limit for itself** (10 at `standard`, 25 at `full`) and its own line for the rest. In the group for your point, each of the three kinds has that limit for itself: drawn over the point, drawn beside it, and with no usable area. So the others never take the place of a warning drawn over the point. One line counts all that are left out. At both levels the warnings follow the line of their group, in the order used for every European list.
- **Some Swiss warnings are for certain heights only**, for example for the mountains. The answer says that such warnings exist, but not which ones they are.
- When an entry could not be read, or the answer comes from the short list, the coverage note speaks only of the warnings that could be read.
- With no warning to list, the answer is the one for the whole country, with the country-level note.
- No coordinates go to MeteoAlarm. In Great Britain the separate flood check sends the point to the Environment Agency.
- **In Switzerland the answer also has the avalanche danger**, in a section of its own below the warnings. A published level takes the ✅ away. See *Avalanche danger in Switzerland* below. No coordinate goes to SLF. **Austria and Italy have the same section** from their own services. See *Avalanche danger in Austria and Italy* below.

**In Norway the warnings for your point come first.** On the mainland and along its coast, the server reads the areas that MeteoAlarm's Norwegian warnings draw and compares them with the point on your computer. Every warning in the list stays in the answer. For example, at Hvaler with `detail: "summary"`:

> ⚠️ **9 active warnings for Norway**
>
> - **By severity:** Moderate: 9
> - **By colour:** Yellow: 9
> - **Issued:** 2026-12-25 07:55 (+00:00) to 2026-12-25 19:01 (+00:00)
>
> **For your point: 1** (Yellow: 1)
>
> **Elsewhere in Norway: 8** (Yellow: 8)
>
> *MET Norway's own list has 11 more warnings in force or announced that are not in MeteoAlarm's list, none drawn over your point (Yellow: 11): https://www.yr.no/en/weather-warnings*

- **At `standard` and `full`** the warnings follow the line of their group, in the order used for every European list. Each group has the whole display limit for itself (10 or 25) and its own line for the rest. In the group for your point, each of the three kinds has that limit for itself: drawn over the point, drawn beside it, and with no usable area. So the others never take the place of a warning drawn over the point. One line counts all that are left out. Of the warnings that only MET Norway's own list has, those over the point and those beside it have a limit each.
- **A warning drawn within 5 km of your point counts as one for your point.** The areas are rough, and a town can lie just outside: Kristiansand is 0.2 km outside a gale warning of 25 December 2026. Such a warning has the line `**Area note:** drawn beside your point, within 5 km, not over it`, and a line under the heading of the group counts them.
- **None drawn over the point or within 5 km is not an all-clear**, and the answer says so. Coastal warnings are drawn only along the shore, so one farther away than 5 km can matter too.
- **A warning whose area is missing, damaged, encloses no area or is partly given as a circle** stands in the group for your point, with the line `**Area note:** no usable area published; it may apply to your point`. So does one that draws more in its other language than in the text shown. Flood warnings from NVE were seen without an area.
- **When some warnings could not be read**, or the short list was used, the note at the top speaks of "the MeteoAlarm warnings we could read" and does not say that all are included. With no warning from MeteoAlarm to list, it says: `MeteoAlarm's list for Norway was not read whole, so a warning in it can be missing here.` When an entry could not be read, the headline is then `ℹ️ **No active weather alert for Norway among the entries of MeteoAlarm's list that could be read. This is not an all-clear.**`, or, when MET Norway's own list has a warning on or near the mainland, `ℹ️ **No active weather alert for Norway among the entries of MeteoAlarm's list that could be read, but MET Norway's own list has a warning. This is not an all-clear.**`
- **MET Norway's own list is read beside it**, because MeteoAlarm's list can lack a warning. On 21 February 2025 its short list lacked three ice warnings on land, one of them for Oslo. A warning counts as missing when its identifier is not among the listed ones. One drawn over your point is shown in full under `**Only in MET Norway's own list, drawn over your point: 1**`; one within 5 km of it is shown in full too, with the area note above, and the heading is then `**Only in MET Norway's own list, for your point: 1**`; one with no usable area has a line under `**Only in MET Norway's own list, area uncertain (may apply here):**`; the others are counted in one line with a link. A warning that was just updated can be in both lists under two identifiers, and is then shown twice.
- **The ✅ needs both lists.** With no warning in MeteoAlarm's list, it is shown only when MET Norway's list was read whole, is at most 3 hours old, and holds no other warning that has no usable area, touches the mainland and its waters (57–72.5° N, 2–34° E) or is drawn within 5 km of your point. Otherwise the answer says that this is not an all-clear. There is a third condition: NVE has published no avalanche level for the region on any of the three days, and its forecast could be read. And a fourth: NVE's landslide list was read whole and has no warning in force or announced anywhere on the mainland.
- **A second list that fails or takes longer than 10 seconds** is not an error when MeteoAlarm has answered. MeteoAlarm's answer stands, below the line `⚠️ *MET Norway's own list could not be read, so a warning that MeteoAlarm lacks may be missing here.*` A list that is cut or old is used, with a line that says so. Cancelled, downgraded and test messages in it are not mentioned.
- **When MeteoAlarm fails**, the server also asks NVE for its flood warnings, which are normally in MeteoAlarm's list. The answer is then made from the official lists that could be read. It is not an error result, and it never has a ✅:

  | MET Norway's list | NVE's flood and landslide warnings | The answer |
  |---|---|---|
  | Read, with a warning in force that has no usable area or touches the mainland and its waters | Any state, also when they could not be read | MET Norway's warnings, then NVE's sections |
  | Read, with no such warning | At least one, anywhere in Norway | The same. The line on the weather warnings says that none is drawn over your point in MET Norway's list, and that this is not an all-clear |
  | Not read within 10 seconds | At least one, anywhere in Norway | NVE's sections only. The first line says that warnings for wind, rain, snow or ice may be in force |
  | Read with no such warning, or not read | None, or not read | The call fails with MeteoAlarm's error |

  A flood or landslide warning whose text could not be read counts here too, when NVE's list has its title. An avalanche level alone does not. With MET Norway's list the first line after the location is `⚠️ **MeteoAlarm's list for Norway could not be read, so this answer uses MET Norway's own list for the weather warnings. This is not an all-clear.** NVE's flood warnings have a section of their own below.`, with the reason and a link. When the list of floods could not be read, its last sentence is `NVE's flood warnings could not be read either, see below.` The number of warnings for your point there counts MET Norway's list only, and says so; NVE's have a line of their own above it. With NVE's warnings alone it is `⚠️ **Neither MeteoAlarm's list for Norway nor MET Norway's own list could be read, so this answer has only NVE's warnings. Warnings for wind, rain, snow or ice may be in force. This is not an all-clear.**`

  The section `## Flood warnings (NVE)` comes first of NVE's sections. It reads like the one on landslides below, with the same limits and the same 5 km margin. The server waits for the floods for at most 10 seconds after MeteoAlarm failed, so the answer, or the error, can come that much later. Of MET Norway's list, warnings drawn over your point are shown in full; the 5 km margin is not used in this answer. Those elsewhere in Norway or off its coast have a line each, ten at most, and the rest are counted, as are those drawn away from the mainland. Cancelled, downgraded and test messages are named apart. The credit is MET Norway's when its list was read, followed by NVE's for each of its sections that was read.
- **NVE's avalanche danger has a section of its own**, below the warnings, because MeteoAlarm's list was not seen to have it. See *Avalanche danger in Norway and Svalbard* below. It can take the ✅ away and never adds one.
- **NVE's landslide warnings have a section of their own** too, for the same reason. See *Landslide warnings in mainland Norway* below.
- No coordinate is sent to any of the four services. NVE gets the number of a region for avalanches, and dates and the numbers of its own warnings for landslides. When MeteoAlarm failed, and only then, it gets the same for floods.

**In a place that no source covers**, the answer says so and that this is not an all-clear. It links the World Meteorological Organization's map of official warnings (https://severeweather.wmo.int), which many countries take part in, but not all, so an empty map is not an all-clear either. The link also stands in the answer for an overseas place (below), where Google does not cover the place, and where the National Weather Service refuses the point. It is never in an answer for which a source was read. The server does not read that site.

**Overseas places of France, the Netherlands and Norway are not covered.** These three MeteoAlarm feeds hold warnings for the European part of the country only. So the feed is not read for a point outside that part: Guadeloupe, Martinique, Saint-Martin, Saint-Barthélemy, French Guiana, Saint-Pierre and Miquelon, Réunion, Mayotte, New Caledonia, French Polynesia, Wallis and Futuna and the remote French islands; Aruba, Curaçao, Bonaire, Saba, Sint Eustatius and Sint Maarten; and Bouvet Island. (Svalbard and Jan Mayen have a source of their own, see the next paragraphs.) Without a Google key the answer names the place and says what was not checked:

> Weather alerts are not yet available for Réunion.
>
> The MeteoAlarm feed for France covers only mainland France and Corsica, so no warnings were checked here. **This is not an all-clear.** Official warnings: Météo-France, https://vigilance.meteofrance.fr/fr/la-reunion
>
> Official warnings of many countries are on a map of the World Meteorological Organization: https://severeweather.wmo.int. Not every country takes part, so an empty map is not an all-clear.

The official service is named, with a link to its page, for every place in this list except the remote French islands and Bouvet Island. It is not an error result, and a saved location or a `city_name` gets the same answer as the coordinates. The Canary Islands, Ceuta, Melilla, Madeira, the Azores and Åland are named in the feeds of Spain, Portugal and Finland, so they get the MeteoAlarm answer.

**Svalbard and Jan Mayen are read from MET Norway's own list alone.** The server downloads MET Norway's list of warnings (MetAlerts), sends no coordinate, and compares the drawn areas with the point on your computer. This holds with the country code of Norway or of Svalbard and Jan Mayen, and for a point in the sea there with no country. For example, at Longyearbyen:

> ℹ️ **No active weather alert found for this point. This is not an all-clear.**
>
> **In force or announced around Svalbard, not drawn over this point:**
> - Yellow: Gale Force, B4, 26 December 02:00 UTC to 26 December 18:00 UTC.
> - Yellow: Gale Force, A4, 26 December 11:00 UTC to 26 December 20:00 UTC.

- **There is never a ✅.** In an earlier check, the only land warnings for Svalbard were for Nordenskiöld Land, the area around Longyearbyen, and there was none for Jan Mayen. Each answer says so. Avalanche warnings are not in this list: for Svalbard they stand in NVE's section, see *Avalanche danger in Norway and Svalbard* below. Jan Mayen is in no region of NVE and has no such section.
- **Warnings around the place** are listed because the sea areas are drawn with few points, so a town can lie just outside a gale warning beside it.
- **A warning whose area cannot be read, or whose outline encloses no area,** may apply to the point. It is counted under `**Area uncertain (may apply here):**` at every `detail` level, and listed before the warnings around the place. Together the two lists have at most ten lines; the rest is counted with its colours.
- **Cancelled, downgraded and test messages** are named under a heading of their own and are not counted as warnings. Only the level green, or a status that marks a test, puts a message there. A message that MET Norway sends as a cancellation with another level stays a warning, and its title is followed by `(sent as a cancellation)`.
- **A list of more than 5,000 entries** is not read whole. The answer says so, and when no warning over the point was read, the first line is `⚠️ **MET Norway's list could not be read whole for this point. This is not an all-clear.**`
- **An old list is named as old.** MET Norway normally renews the list within minutes. When it was made more than 3 hours ago, a line above the first line of the result says so at every `detail` level, with the time, for example `⚠️ *MET Norway's list was made at 2026-12-25 21:39 (UTC), more than 3 hours ago. It is normally renewed within minutes, so newer warnings may be missing here.*` A list whose time is missing or cannot be read has a line that says it may be old. The warnings in the list are shown as always.
- **`summary`** gives the counts by colour for the point and for the surroundings.
- The list has no time of issue, so the answer gives the time of the list. It is reused for 5 minutes, or until MET Norway's own expiry time if that is later, 30 minutes at most, with `CACHE_ENABLED=false` too, because MET Norway's terms ask for that.
- **A list that cannot be read is an error result**, never an empty answer, and an older list is never used in its place.

**A MeteoAlarm entry that could not be read is named.** The server cannot use an entry that has no identifier, because cancellations and updates refer to a warning by its identifier. When such an entry may hold a warning, a line above the verdict says so at every `detail` level: `⚠️ *1 entry in the MeteoAlarm feed could not be read and is not shown — this is not an all-clear.*` If no other warning is listed, the verdict is then an ℹ️ line about the entries that could be read, with no ✅ (in Norway it has its own words, see above). The `get_weather_summary` alerts section reads the same. An entry with no content (no alert in it, or an alert with no text block) is counted in the same line, unless it is a cancellation or marked as a test. An entry whose CAP `status` cannot be read is counted in the same line for as long as it would be in force, unless it is green or an all-clear by the rule above.

**Landslide warnings in mainland Norway.** For a point in mainland Norway the answer has a section `## Landslide warnings (NVE)`, with the warnings of the Norwegian Water Resources and Energy Directorate (NVE) for debris avalanches, debris flows and slushflows. MeteoAlarm's list for Norway had NVE's flood warnings in an earlier check, but none of these. (The flood warnings are read from NVE itself only when MeteoAlarm fails, see above.) When something is, or may be, for your point, a line above the result says so. For example, at Dokka on 24 October 2025 with `detail: "summary"`:

> ⚠️ **NVE landslide warnings for your point: 1** (Orange: 1). Use detail="standard" or detail="full" for the warnings themselves.
>
> ## Landslide warnings (NVE)
>
> **For your point: 1** (Orange: 1)
>
> **Elsewhere in Norway: 1** (Yellow: 1)

- **What the section says:**

  | State | Text |
  |---|---|
  | A warning drawn over your point, or within 5 km of it | It is shown in full under `**For your point: 1**`. One beside the point has the same area note as in MeteoAlarm's list |
  | A warning whose area is missing, damaged or larger in its other language | It stands with those for your point, with the note that it may apply there |
  | Warnings, but none for your point | `**For your point: none drawn over it or within 5 km. This is not an all-clear.**`, then a line for each of the others |
  | A warning that could not be read | It is named by its title in NVE's list, in Norwegian, and may apply to your point |
  | A cancelled, green or test message | It is named, and not counted as a warning. None was ever seen |
  | Nothing listed | NVE has no landslide warning in force or announced. A landslide can also happen without a warning |
  | The list could not be read | A warning may be in force, with the reason and a link |

  A failure is not an error result, because the weather warnings beside it stand. See [Error Handling](./ERROR_HANDLING.md#nve-landslide-warning-errors).
- **NVE lists warnings from yellow level up, for today and the next two days.** A warning is shown until its own end, which is often 06:59 the next morning. When its two languages have different ends, it is shown until the later one, and a line `**Expires (Norwegian text):**` under the first end has the other. That line reads `not clear, so this warning is still listed` when the other end is missing or cannot be read, also when the warning has no text in the other language at all. When the text shown is the Norwegian one, the line is `**Expires (English text):**`. With no end in either language, the first line reads `**Expires:** not given, so this warning is still listed`. None of this was ever seen.
- **`summary`** has the counts only, and the answer says once how to ask for the texts. **`standard`** adds the warnings for your point, with NVE's headline, area, times, description, consequences and instructions, and a line for each of the others. **`full`** adds NVE's description in Norwegian, which can be newer than the English one. When the Norwegian text names another area, a line `**Area (Norwegian text, may be newer):**` has it at both levels, and the line of a warning elsewhere ends with it, for example `Norwegian text, may be newer: deler av Nordland`. A difference in capitals or spaces alone is not shown.
- **At most 10 warnings for your point are shown**, or 25 with `full`. Those drawn over it, those beside it and those of unknown area have that limit each. There are at most ten lines for the others, and the rest are counted. Warnings that could not be read are named up to 40 of them, because each may be for your point.
- **A warning that is in both lists is shown in both**, and the one in this section says `**Also in MeteoAlarm's list:** yes, the same message`.
- **A landslide warning anywhere on the mainland takes the ✅ away**, and so does a list that could not be read whole. No ✅ is ever added.
- The answer waits for NVE for at most 10 seconds, beside the weather lists. A warning whose text did not arrive after 8 seconds is named as not read. At most 40 warnings are read, and any others are named as not read.
- **NVE learns dates and the numbers of its own warnings, never your coordinates.** The server downloads the warnings for all of Norway and compares them with your point on your computer. The list is reused for 5 minutes and the text of a warning for 24 hours.
- Svalbard and Jan Mayen have no such section, because NVE's landslide warnings are for the mainland.

**Avalanche danger in Norway and Svalbard.** For a point in mainland Norway or Svalbard the answer has a section `## Avalanche danger (NVE)`, from the Norwegian avalanche warning service (Varsom, run by NVE). It has NVE's danger level for the region that holds your point, for today and the two next days in Norway. When any of these days has a level, a line above the result has the levels too. For example, at Longyearbyen with `detail: "summary"`:

> **Avalanche danger (NVE), Nordenskiöld Land:** today 3 Considerable, tomorrow 3 Considerable. Details below.
>
> ## Avalanche danger (NVE)
>
> **Region:** Nordenskiöld Land. The level is for the whole region, not for your exact point or for one slope.
>
> **Today, 2026-12-26: 3 Considerable**
>
> **Tomorrow, 2026-12-27: 3 Considerable** (short outlook)

- **There are five answers, and only the first one has a level:**

  | State | What the section says |
  |---|---|
  | A level is published | The level with NVE's own word. Level 1 is explained as the lowest rating, not "no danger" |
  | No level, in a region that NVE rates daily in winter (24 regions) | No rating is published for today. A missing rating does not mean that there is no danger |
  | No level, in a region that NVE does not rate daily (22 regions, Oslo's among them) | NVE publishes a warning there only when it expects level 4 or 5, and lower levels are not announced |
  | The point is in no region (Bjørnøya, Hopen, the open sea) | There is no rating for it |
  | The forecast could not be read | A warning may be in force, with the reason and a link |

  Each of the last four says that this is not an all-clear. A failure is not an error result, because the weather warnings beside it stand. See [Error Handling](./ERROR_HANDLING.md#nve-avalanche-forecast-errors).
- **`summary`** has the levels only. **`standard`** adds NVE's emergency note, main message, avalanche problems with their slope directions and heights, advice and time of publishing. **`full`** adds the mountain weather and NVE's assessment, snow surface, weak layers, latest avalanche activity and observations, which NVE writes in Norwegian.
- **Each avalanche problem says where it is**, at `standard` and `full`, at the end of its line. For example: `Wet snow (slab avalanches): Avalanches may release … (size 3). Slopes facing: all directions. Heights: below 400 m (about 1,400 ft).`
  - **`not given here`** means that NVE's value is missing, unknown or contradictory. NVE may have given a value, so look at the bulletin. The problem itself is still listed with its text. One of NVE's codes, for heights above one limit and below another, is always shown as `not given here`, because a bulletin was seen to use it for the heights between the two.
  - **Metres are NVE's.** When the server's distance unit is miles, feet follow in brackets. They are rounded to 100 ft so that the zone is never smaller: a lower limit down, an upper limit up. The feet follow the server's setting (`WEATHER_UNITS`, `WEATHER_DISTANCE_UNIT`), not `units` of `get_weather_summary`.
  - **Other slopes can be dangerous too.** The directions and heights are where NVE sees each problem, and a bulletin can warn of more slopes in its text. An answer that shows a direction or a height says so.
- **Not all of the bulletin is shown.** Every answer with a level says so and links to the whole bulletin. When NVE lists no problem for any day with a level, the same line says at `standard` and `full`: `No avalanche problem is listed above, which does not mean that there is no danger.` It does not say this when a problem could not be read. The names of the sides and the words "above", "below" and "between" are this server's, made from NVE's codes. The other texts of the bulletin are NVE's. This server adds no level, colour or advice of its own.
- **A level takes the ✅ away in mainland Norway**, also level 1 and also when only tomorrow has one, and so does a day that could not be read. The answer then says `No active weather alert for Norway in the lists of MeteoAlarm and MET Norway`, with no ✅. With no level, or in no region, the ✅ follows the weather lists as described above. In Svalbard there is never a ✅.
- **When MeteoAlarm fails** in mainland Norway and the answer is made from MET Norway's list or from NVE's flood and landslide warnings, the section stands there too. When none of them gives an answer, the call fails, also when NVE has an avalanche level.
- NVE is asked beside the weather lists, and the answer waits for it for at most 10 seconds.
- **NVE learns the number of a region and three dates, never your coordinates.** The server downloads the outlines of all regions, finds yours on your computer, and asks for that region only. The outlines are reused for 24 hours, and a region's levels for 5 minutes.

**Avalanche danger in Switzerland.** For a point in Switzerland the answer has a section `## Avalanche danger (SLF)`, from the WSL Institute for Snow and Avalanche Research SLF. It has the danger level of the bulletin in force for the region that holds your point. When there is a level, a line above the result has it too. For example, in Davos with `detail: "standard"` on 27 December 2026:

> **Avalanche danger (SLF), Davos:** 2 Moderate (2+) all day, valid until 2026-12-28 5:00 PM Swiss time. Details below.
>
> ## Avalanche danger (SLF)
>
> **Region:** Davos. The level is for the whole region, not for your exact point or for one slope.
>
> **Danger level: 2 Moderate (2+)**, all day
>
> **Valid:** 2026-12-27 5:00 PM to 2026-12-28 5:00 PM Swiss time
>
> **Avalanche problems:**
> - Wind slab, all day. Danger level "moderate" (2+) in all aspects above 2000m.
> - Persistent weak layers, all day. Danger level "moderate" (2+) in all aspects above 2000m.

- **There are six answers, and only the first one has a level:**

  | State | What the section says |
  |---|---|
  | A level is published | The level with SLF's own word, and `-`, `=` or `+` where SLF gives it. Level 1 is explained as the lowest rating, not "no danger" |
  | No level for this region, while others have one (the Swiss plateau, Basel, the northern Jura) | The bulletin has none for the region. This does not mean that there is no danger |
  | No region has a level | No bulletin is in force. SLF publishes one every day in winter, and from early summer until autumn only after heavy snowfall |
  | The point is outside all regions | There is no level for it |
  | SLF writes "no snow" or "no rating" in place of a level | SLF's word is named, and it is not shown as a level |
  | The bulletin could not be read | A warning may be in force, with the reason and a link |

  Each of the last five says that this is not an all-clear. A failure is not an error result, because the weather warnings beside it stand. See [Error Handling](./ERROR_HANDLING.md#slf-avalanche-bulletin-errors).
- **A day can have two levels.** In spring the danger often rises with the sun. Both are shown, the higher one first, each with its time: `all day`, `earlier in the day` or `as the day progresses`.
- **The validity is in Swiss time.** SLF publishes at 17:00 in winter, and again at 08:00 on days with more danger. When the bulletin is over, or has not begun, by your computer's clock, a line says so. The level still stands. The line is there too when SLF has no level for the region, or "no snow" or "no rating" in its place.
- **`summary`** has the region, the levels and the validity only. **`standard`** adds the avalanche problems, the description of the danger and the time of publishing. **`full`** is the same as `standard`.
- **Slopes and heights are SLF's own sentence**, so they are in metres in every unit setting. Some problems, such as wet snow, have no such sentence. Then the line says `Slopes and heights: not given here`. Other slopes than those named can be dangerous too.
- **Not all of the bulletin is shown.** The outlook, the snowpack and the weather texts are missing. Every answer with a level says so and links to the whole bulletin.
- **A level takes the ✅ away**, also level 1, and so does a bulletin that could not be read. When the outline of one region is broken, that is so for every place without a level. No ✅ is ever added. Without a level the ✅ follows MeteoAlarm's list, as described above.
- **When MeteoAlarm fails, the call fails**, also when SLF has a level. There is no avalanche section then.
- SLF is asked beside MeteoAlarm, and the answer waits for it for at most 10 seconds.
- **SLF never learns your coordinates.** The server downloads one file for the whole country and finds your region on your computer. The file is reused for up to 15 minutes, also with `CACHE_ENABLED=false`, because SLF asks for little load, but never after the end of the bulletin or the time of the next one. When an entry in it could not be read, it is reused for up to 5 minutes.
- Liechtenstein has no such section, because this server has no alert source for it.

**Avalanche danger in Austria and Italy.** For a point in Austria the answer has a section on avalanche danger from the warning service of the state: Tyrol, Carinthia, Salzburg, Styria, Upper Austria or Lower Austria. For a point in the Italian Alps it is from the service of South Tyrol or Trentino, or from AINEVA, the network of the services of Piedmont, Aosta Valley, Lombardy, Veneto and Friuli Venezia Giulia. For any other place in Italy, Rome for example, one line says that no service is read there. When there is a level, a line above the result has it too. For example, in Obergurgl with `detail: "standard"` on 27 December 2026 (the long description is cut here):

> **Avalanche danger (Tyrol), Gurgler Group:** 3 Considerable above 2,200 m, 2 Moderate below 2,200 m, valid until 2026-12-28 5:00 PM local time. Details below.
>
> ## Avalanche danger (Avalanche Warning Service Tyrol)
>
> **Region:** Gurgler Group. The level is for the whole region, not for your exact point or for one slope.
>
> **Danger level: 3 Considerable**, above 2,200 m (about 7,200 ft), all day
>
> **Danger level: 2 Moderate**, below 2,200 m (about 7,300 ft), all day
>
> **Valid:** 2026-12-27 5:00 PM to 2026-12-28 5:00 PM local time
>
> **Avalanche problems:**
> - Persistent weak layers, all day, level considerable. Slopes facing: N, NE, E, W, NW. Heights: above 2,200 m (about 7,200 ft).
> - Gliding snow, all day, level moderate. Slopes facing: E, SE, S, SW, W. Heights: below 2,400 m (about 7,900 ft).
>
> - **In short:** Avalanches can be released by a single winter sport participant. Defensive route selection is recommended.
> - **Danger description:** The large quantity of fresh snow of Christmas Day and in particular the deep wind slabs are to be evaluated with care and prudence. […]
> - **Published:** 2026-12-27 5:00 PM local time

- **These are the answers, and only the first one has a level:**

  | State | What the section says |
  |---|---|
  | A level is published | Every level of the region, the highest first, with its height and its time of day. Level 1 is explained as the lowest rating, not "no danger" |
  | No level for this region, while others have one | The bulletin has none for the region. This does not mean that there is no danger |
  | The last bulletin ended more than 48 hours ago | The date on which it ended, and that none is in force now |
  | The point is outside all regions (Vienna, Linz, the city of Salzburg) | There is no level for it |
  | The point is outside all regions in Italy (Rome, Milan, Turin, the city of Aosta) | There is no level for it, and for the Apennines and Sicily a link to Meteomont, which this server does not read |
  | The bulletin says "no snow" or "no rating" in place of a level | That word is named, and it is not shown as a level |
  | The bulletin could not be read | A warning may be in force, with the reason and a link |
  | The point is in Vorarlberg | This server does not read Vorarlberg's bulletin, because no licence was found for it. A warning may be in force, with a link |

  Each of the others says that this is not an all-clear. A failure is not an error result, because the weather warnings beside it stand. See [Error Handling](./ERROR_HANDLING.md#avalanche-bulletin-errors-in-austria-and-italy).
- **In the evening the answer in AINEVA's regions has two levels**, today's and that of the next bulletin. AINEVA's bulletins are valid from midnight to midnight, and the next one comes out at about 17:00. For example, in Cortina d'Ampezzo on the evening of 28 December 2026:

  > **Avalanche danger (Veneto), Ampezzo Dolomites:** 3 Considerable above the tree line, 2 Moderate below the tree line, valid until 2026-12-29 12:00 AM local time; from then 3 Considerable above 2,200 m, 2 Moderate below 2,200 m. Details below.

  The section has the next bulletin in one line, without its texts. On the edge of two regions the next level is chosen apart from today's, so it can be for the other region, and the answer then names that region.
- **When today's bulletin could not be read in the evening**, the answer shows the next one and says so: `The bulletin for today could not be read (…), so a warning may be in force now. This is not an all-clear.` The line at the top then has the start of the validity too, and says that the bulletin for today could not be read. On the edge of two services the level in force of the other one stays first, and the danger may be higher.
- **A region can stand in two bulletins of one file with different levels.** The more cautious one is shown, and a line gives the levels of the other, for the next bulletin too. When a region number in another bulletin of the file cannot be read or is new, that bulletin can be a second one for this region, so the answer says that the danger may be higher.
- **A point in Italy that is just outside the outlines, by 0.5 km at most, gets the level of the region beside it**, with a line that says so. Many passes and summits lie on such an edge.
- **A text that holds only an error of the service's text generator is not shown.** The answer then has `not usable in the service's English file.` in its place.
- **A region can have several levels**, by height, by time of day, or both: `all day`, `earlier in the day` or `as the day progresses`. A height can be a number or the tree line. Metres are as published; feet stand after them when the server's distances are in miles.
- **When one level could not be read, the others are shown** with the line `Another level for this place could not be read, so the danger may be higher.` On the edge of two states or provinces both bulletins are read, and of the levels in force the higher one is shown. The same line stands there when one of the two is not known. When both have the same highest level at other heights or times of day, the one that covers more metres is shown, and a line names the other: `This place is also at the edge of Glockner Group Central (Salzburg), which has 3 Considerable too: above 2,300 m (about 7,500 ft), all day.`
- **On such an edge the level in force goes first, and a higher one that is over or has not begun is named beside it.** One service can be later than its neighbour with the new bulletin, so both levels are in the answer, at every `detail`. For example, a place on the edge of Tyrol and Salzburg, when Salzburg's last bulletin ended an hour ago and had a higher level:

  > ⚠️ *This place is also at the edge of Chiemgau Alps South (Salzburg), whose bulletin has 4 High above 2,000 m (about 6,500 ft). By this computer's clock that bulletin ended on 2026-12-27 5:00 PM local time, and no newer one in force was read, so the danger may be higher than the level above. Look at the service's page: https://lawine.salzburg.at/en*

  For one that has not begun, the line gives the start of its validity. The line at the top names the higher level too: `; Chiemgau Alps South, at the edge too, had 4 High above 2,000 m until 2026-12-27 17:00, no longer valid`. A lower or equal level that is over or has not begun is not named.
- **A bulletin stays for 48 hours after its end**, with a line that says that it is no longer valid by your computer's clock. Beside a level in force of another region it is named only when its level is higher. The services publish at about 17:00 local time.
- **`summary`** has the region, the levels and the validity only. **`standard`** adds the avalanche problems, the two texts on the danger and the time of publishing. **`full`** is the same as `standard`.
- **Not all of the bulletin is shown.** The outlook, the snowpack and the weather texts are missing. Other slopes than those named can be dangerous too. Every answer with a level links to the whole bulletin.
- **A level takes the ✅ away**, also level 1, and so do a bulletin that could not be read, a place in Vorarlberg, and a bulletin that is not in force: one that has not begun yet, or one that ended less than 14 days ago. A bulletin that is not in force does so also when it has no level for the region, or says "no snow" or "no rating". A level in the next bulletin takes the ✅ away too, and so does a next bulletin that could not be read. No ✅ is ever added. In the other cases the ✅ follows MeteoAlarm's list, as described above.
- **When MeteoAlarm fails, the call fails**, also when a service has a level. There is no avalanche section then.
- The service is asked beside MeteoAlarm, and the answer waits for it for at most 6 seconds.
- **The services never learn your coordinates.** The outlines of the regions are part of this server, so it finds the state on your computer and downloads one file for the whole state or province. In the evening it downloads two files for a region of AINEVA. The files are reused for up to 5 minutes, never after the end of a bulletin in them, and not at all with `CACHE_ENABLED=false`. Outside all regions and in Vorarlberg nothing is asked.

**Environment Agency flood warnings are matched to the point, in England only.** For a point whose country resolves to Great Britain (`gb`), the server sends the point to the Environment Agency's flood-monitoring API, which returns the warnings and alerts whose flood area lies within 1 km of it. The Environment Agency does the area matching; the section's scope line says so. A UK point outside England reads `No Environment Agency flood warning or alert is in force for flood areas within 1 km of this point. The Environment Agency covers England only; Wales, Scotland and Northern Ireland have their own flood warning services (Natural Resources Wales, SEPA, the Department for Infrastructure).` — the same sentence an English point with nothing in force reads. If the Environment Agency request fails, the section is one line, `⚠️ Environment Agency flood warnings could not be retrieved — this is not an all-clear.`, beside MeteoAlarm's intact answer; the result is not an error result. A MeteoAlarm failure still fails the call. An entry the server cannot read is counted and named as not an all-clear, never dropped. The alerts section of `get_weather_summary` at a Great Britain point carries the same section. The list is cached for 5 minutes, as alerts are. `standard` shows up to 10 items and `full` up to 25, with a disclosed remainder.

**The national CAP feeds are finer, where the publisher supplies geometry.** Indonesia, Mexico, Brazil, Argentina, Thailand, Colombia, Saudi Arabia and New Zealand publish each alert's polygon inline, so the answer is about the requested point and not the whole country (a polygon that crosses 180° longitude is matched correctly for every one of these feeds) — the first keyless source in this server with true point-level matching. A warning is shown in full when its area contains the point or is drawn within 5 km of it, and in Tierra del Fuego also when it names the place (see below). **A warning drawn within 5 km, but not over the point, has a block of its own**, below the other warnings, with the line `**Area note:** drawn beside your point, within 5 km, not over it`, and the answer has no ✅. The drawn areas are rough, and a town can lie just outside one: a severe thunderstorm warning that names Wellington City left out its centre by about 2 km. This block has a limit of its own (10 warnings, 25 at `detail="full"`), so it takes no place from the warnings over the point. The rest is counted below it; in Mexico the rest is in the list of lines described next. A warning whose area cannot be read whole is never called beside the point: it is listed for the whole country. Where other warnings are listed too, a line near the top gives the number of those beside the point. Close to longitude 180° the margin has a limit: a warning whose area crosses that line, or lies on its other side, is not seen as beside the point, so a ✅ can stay there. **Mexico adds one step.** SMN-CONAGUA names whole states in each warning but draws only parts of them, so in Mexico a point outside every drawing gets no ✅ while any warning is in force. The answer says that no drawn warning area covers the point, and lists each warning in force that is drawn neither over it nor within 5 km in one line, with its event, its severity and the states as published (state codes such as `JAL`, as SMN-CONAGUA writes them; up to 10, then a count). The drawings still decide which warnings render in full: a warning drawn over the point or within 5 km of it is shown in full, and the others are listed below it. **Some remote places get no ✅, even when the feed has no warning at all**, because this server has not seen that the feed serves them: Fernando de Noronha and the Rocas Atoll, the Saint Peter and Saint Paul Archipelago, and Trindade and Martim Vaz (Brazil); the Kermadec Islands and the subantarctic islands (New Zealand); Guadalupe Island and the Revillagigedo Islands (Mexico); Isla del Coco (Costa Rica); San Andrés and Providencia (Colombia, where IDEAM's sea warnings cover the islands, but no land warning that names them has been seen); and Tierra del Fuego (Argentina, where SMN's texts can name the province, but no drawn area over it has been seen). The feed is still read, and a warning that covers the place is shown as anywhere else. When there is none, the answer says that this is not an all-clear, and why. The reason also stands when a part of the feed could not be read or was not checked, and so does the sentence on what SMN-CONAGUA draws, when a warning in Mexico is listed that is not drawn over the point. **In Tierra del Fuego, a warning that names the place is shown even when it draws another one**, because SMN has sent warnings whose text names Tierra del Fuego and whose areas lie elsewhere. Warnings with the same text and times are shown once, with every area text of the group and with their description also at `detail="standard"`. One line then says how many warnings were joined. The answer says that the drawn area does not cover the point, that the warning may apply, and that this is not an all-clear. The list is this server's own observation, not a statement by the publishers, so a service may still serve the place. **India is matched by the drawn area too**, but SACHET serves each drawing as a separate file. When a file cannot be loaded, its warning is in the country-level block, with a note that the geometry could not be loaded and that it may not affect your exact location. A drawing over 2 MB (up to 12 MB, 3 of 15 warnings on 30 December 2026) is read after all others, for at most 12 seconds and 24 drawings, the most severe warnings first, and only to find that a warning covers your point. A warning that such a drawing puts over your point is always shown, beyond the usual number of warnings, so no other one gives way to it. While a warning of the list could not be loaded, no large drawing is read (those read before are still used), so that a second try for that warning has time. When such a drawing does not cover it, the warning stays in the country-level block, and a line there says so. **The Philippines, the Solomon Islands, the Turks and Caicos Islands, Botswana, Belize, Madagascar, Nigeria, Costa Rica, Ecuador, Panama, Paraguay, Libya, Qatar, Bahrain, Tanzania, Cameroon, Egypt and the Dominican Republic are country-level too, by choice**: their feeds do publish areas, but those areas can leave out places that the warnings name (a Philippine warning that names Ilocos Sur can leave its capital, Vigan, outside the drawn area; a Solomon Islands warning that names a province can leave that province's capital outside; a drawn area for the Turks and Caicos Islands can leave out Providenciales, where most people live; most Nigerian warnings leave the capital of a state that they name outside; most Ecuadorian and Paraguayan warnings for the whole country leave a city outside; about a third of Qatar's and a few of Bahrain's leave out a city; and the area of a Dominican warning is often another province than its headline names), so the server does not read them, and every warning in force is listed with the country-level note. The areas drawn for Libya, Tanzania, Cameroon and Egypt were not measured, so they are not trusted either. A ✅ there therefore means that the publisher has no warning in force anywhere in the country (the Philippines, Cameroon, Egypt, the Dominican Republic and Algeria never get one, see below). In the six countries with several language feeds it needs every one of them (see below). The cost is that the list can include warnings for far places: a person in Davao also sees the warnings for Luzon. Read the `**Area:**` line of each warning to see which provinces it names; for every one of these countries except the Philippines and the Solomon Islands, read the description too (see below). In a busy period, the default `detail` shows the 10 most severe and counts the rest, so a lower warning for your own province can be among those not shown; use `detail="full"` to list up to 25. In the Dominican Republic the answer names the areas of those not shown (see below). An alert whose geometry is missing or unusable is always listed, never dropped — treating "geometry unavailable" as "not near you" would be a fabricated all-clear. If the index itself cannot be read, the tool fails loudly rather than reporting zero alerts. In a country with several language feeds the tool fails only when none of them can be read (see below). Indonesia, Mexico, Colombia, Saudi Arabia, New Zealand, Brazil, Argentina, Thailand, the Solomon Islands, the Turks and Caicos Islands, Botswana, Belize, Madagascar, Nigeria, Costa Rica, Ecuador, Panama, Paraguay, Libya, Qatar, Bahrain, Tanzania, Cameroon, Egypt and the Dominican Republic also check the index envelope (for example, that the channel has a title and a link; for the last seventeen of these, the link must also lie in that publisher's own folder, because the file host is shared with other countries' publishers, so another publisher's empty index is never read as this one's all-clear). If the envelope fails the quiet check and there are no active warnings, no unread alerts and no trim, the tool reports an error (in a country with several language feeds, that feed counts as one that could not be read). On these checked feeds, each unrecognised list element with child elements counts as one unread alert. Whenever any alerts could not be read, the answer gives their count and withholds the all-clear. When a national feed lists more than 200 alerts (600 for Argentina), only the first 200 (600) are checked: if none of those covers the requested point, the answer says so and states that it is not an all-clear, rather than showing a ✅. Mexico's feed index keeps every entry since July out of date order, and Brazil's keeps about ten days of history, so each is read through a 7-day age window: entries older than 7 days are dropped before the 200-entry cap, and that feed's notice says "first 200 entries within the index window" (and, when none of them covers the point, "the rest of the window was not checked") instead of "first 200 alerts". An alert its publisher has cancelled with an `Actual` CAP cancellation is no longer listed, here and in the MeteoAlarm feeds, even before its original expiry; a test or exercise cancellation changes nothing. A cancellation or update ends only the message it names by sender, identifier and sent time. When an English message from Thailand names another by its full reference but leaves out the `-en` ending, the name with `-en` is checked too, and the sender and the sent time must still match. An update then ends the old warning when the update takes effect, not when it is sent; a cancellation ends it at once. A reference that carries only an identifier ends a warning only when exactly one message carries it; when the match is not certain, the warning stays listed.

**In Argentina, a busy day can need a second question.** SMN Argentina lets one address read 180 warnings in 10 minutes, and on a stormy day its list is longer. The first answer then shows the warnings that it could read, counts the others as could not be loaded, gives no ✅, and says: `SMN Argentina limits how many warnings can be read in a short time. Ask again in about 15 minutes to read the rest.` The server reads some of every kind of warning first (for example storms in each region, wind, heat), so the limit does not leave out one kind as a whole; a single warning for your place can still be among those not loaded. The server keeps what it has read, so the second answer adds the others. A list of more than about 360 warnings can need a third question. Asking sooner does no harm: no warning is requested for 11 minutes after the last refusal, and the answer repeats what it has. After a restart the server starts again from the beginning. With `CACHE_ENABLED=false` the list may never be complete. A small `CACHE_MAX_SIZE` does not matter: Argentina's warnings have a cache of their own, with room for at least 1,000 entries, so warnings read for other countries do not push them out either.

**Argentina's times are corrected.** SMN Argentina writes its times in UTC and labels them as Argentine time, so as published they read three hours late. The server moves a warning's issue, onset, effective and expiry times back to Argentine time only when that warning shows the fault: its send time is more than 30 minutes later than its publication date in SMN's list or than the moment the server reads it, or it has an onset and ends where one of SMN's six-hour periods ends in UTC. A warning whose end is already on Argentine time is left alone. Any other warning keeps its published times, so a short notice that is first read more than about two and a half hours after its issue can stay on the list, or come back to it, up to three hours too long. At `standard` and `full` the answer says so above the warnings, `*SMN Argentina's feed labels UTC times as Argentine time. The times below are corrected to Argentine time.*`, or gives how many of the warnings shown are corrected, and its footer ends `alert text shown unmodified as issued, times corrected as stated above`. `detail="summary"` prints no times, so it has neither.

**Six countries are read in more than one language.** Their publishers send each language through a feed of its own, and a warning can be in force in only one of them, so the server reads every feed.

| Country | Feeds | A warning and its translation |
|---|---|---|
| Turks and Caicos Islands | English, Haitian Creole, Spanish | one entry when they match |
| Bahrain | English, Arabic | one entry when they match |
| Qatar | English, Arabic | an entry each |
| Tanzania | English, Swahili | an entry each |
| Cameroon | French, English | an entry each |
| Egypt | English, Arabic | an entry each |

- **A ✅ needs every feed of the country.** Each must be read, and none may have a warning in force. (Cameroon and Egypt get no ✅ even then, see below.) The line under the ✅ names the languages, for example `Checked against TCI Emergency Alerts service's public CAP feeds in English, Haitian Creole and Spanish — no active warnings nationwide.`
- **In the Turks and Caicos Islands and Bahrain, a warning and its translations are one entry.** The server joins them when the onset, the expiry and the severity agree and only one match is possible. The entry shows the English message, or the next language when there is no English one. Each translation is then one line with its own headline, for example `**Haitian Creole:** Avètisman pou Ti Bato pou TCI [18 Desanm 2026]`. `detail="full"` also prints the description and the instructions of each translation.
- **In Bahrain, the two texts of one warning can give different numbers.** Of 178 joined pairs from 2025 and 2026, 8 give another wind speed or wave height in Arabic, sometimes a stronger one. `standard` shows the English description and only the Arabic headline, so use `detail="full"` to read both.
- **In Qatar, Tanzania, Cameroon and Egypt, each message is an entry of its own.** The same warning can then appear once in each language. In Qatar the two never have exactly the same times. In Tanzania several warnings for different regions carry the same times and severity, so a match could hide one of them. In Cameroon and Egypt the times of the two seldom or never agree.
- **An entry in a language other than the main one names that language.** Its first line reads, for example, `**Language:** Swahili`. The main language is the first one in the table. In Cameroon that is French, so an English entry says `**Language:** English`. A message with no safe match in the Turks and Caicos Islands or Bahrain is shown the same way, because the publisher sometimes gives the translations other times or another severity.
- **`summary` counts entries.** Where translations are joined, a warning and its translations count as one when they match. In Qatar, Tanzania, Cameroon and Egypt each message is counted. The answer says which.
- **A feed that cannot be read is named.** The answer then has no ✅. It still lists the warnings from the other feeds. The line reads `⚠️ The Haitian Creole edition of the TCI Emergency Alerts service feed could not be read. A warning sent only in that language is not shown — this is not an all-clear.` The next call tries that feed again. The tool gives an error only when every feed of the country fails. `get_weather_summary` can ask more than once in one call: when a feed was read and then fails, its warnings from shortly before stand in a marked block at the end. `get_alerts` alone never has that block.
- **Each feed stands alone.** A cancellation or an update in one language ends only messages of that language. The limit of 200 alerts applies to each feed.

The text of every message is shown as issued.

**The answers for the Philippines, Cameroon, Egypt, the Dominican Republic and Algeria never have a ✅.** In 183 messages of PAGASA from four months there were only flood advisories and tropical cyclone warnings, so an empty list says nothing about heavy rain, thunderstorms or gales at sea; PAGASA's own site (https://www.pagasa.dost.gov.ph/) has those. The Cameroon National Meteorology Department ends some warnings in its feed hours before their own text does: a warning "for the next 24 hours" has ended there after less than 7. The server follows the end time in the feed, so an empty list does not show that nothing is in force. The Egyptian Meteorological Authority sends few warnings through its feed, and none at all for months at a time. INDOMET's list for the Dominican Republic holds only its 50 newest messages, so a long warning can leave the list while it is still in force, and almost all of them are about floods and heavy rain, so an empty list says nothing about heat, wind or the sea. The Algerian weather office writes its whole list again at least twice a day, but this server could not compare that list with the office's own warning map (https://ametvigilance.meteo.dz), so a warning can be missing. When nothing is listed, the answer says `No active weather alert found for this point. This is not an all-clear.` and gives the reason. For the Philippines, the Dominican Republic and Algeria it speaks only of the list that was read, for example `No active warning found in INDOMET's feed. This is not an all-clear.` An Algerian warning whose French or Arabic text ends later than the English one counts as not loaded in between. When a warning is listed, one line above it says that the list is not complete. Check with the publisher itself.

**In the Dominican Republic and Algeria, the answer names the areas of the warnings that it does not show.** Both services send one warning for each province, with nearly the same text. On a wet day INDOMET can have more than 40 in force, and the Algerian list has had 27. After the warnings that fit, one line gives the areas of the rest, for example `Areas of the 2 warnings not shown: Dajabón; Barahona. The area can differ from the place in a warning's headline.` At `summary`, which prints counts only, the line is `**Areas named:**` and has the areas of every warning in force. Up to 40 names are given, then a count.

**In the Dominican Republic, a Google key adds a second list.** Google's own coverage page lists no weather alerts for the country, and INDOMET's list is not complete, so neither is trusted alone. With `GOOGLE_WEATHER_API_KEY` set, both are asked at the same time. INDOMET's answer comes first, and Google's follows under `## Google Weather API`, with Google's own credit. When Google has an alert, one line under the header says so, so that an empty INDOMET list never hides it. The same warning can be in both lists: the server does not join them. When Google cannot be read or refuses the key, one line in its part says so, and INDOMET's answer stands. When INDOMET cannot be read, the call is an error, unless Google has an alert: then Google's list is the answer, and one line says that INDOMET's is missing. Without a key Google is never asked. There is no ✅ in any of these answers.

**In the Turks and Caicos Islands, Botswana, Belize, Madagascar, Nigeria, Costa Rica, Ecuador, Panama, Paraguay, Libya, Qatar, Bahrain, Tanzania, Cameroon, Egypt and the Dominican Republic, read the description to see which places are meant.** The `**Area:**` line there can be vague or wrong. In the Turks and Caicos Islands it almost always names only the whole territory, and the description often says which waters or coasts are meant. A joined translation shows only its headline at `standard`, so use `detail="full"` to read its description. Nigeria's always reads "Some states in Nigeria will be affected.", and the states are named only in the description. A Madagascar area line can say the northern part of the island while its description says the southern part. Costa Rica's area line can be only the name of the country. In Qatar and Bahrain the area line is always the whole country, and the description says when a warning is for the sea. A Tanzanian area line can name other regions, or another lake, than its description does. A Cameroonian area line can name other regions than its description, and an Egyptian one can be only "Most parts of Egypt". The area line of a Dominican warning is one province, often another one than its headline names, and the description says what is expected, so read the headline as well. So for these sixteen countries `standard` prints the description too, and where the two disagree, go by the description. In Ecuador, read both: several warnings can carry the same description of the whole country, and then only the area line and the severity tell them apart. The server shows both as issued and does not correct either. `summary` gives counts only, and `get_weather_summary` uses `summary` unless you set `detail`, so ask for `detail="standard"` to see the places. Belize also sends tsunami and earthquake statements through its feed, and some of them say that there is no threat; they are listed as sent.

**A Paraguayan warning may not name its place at all.** Its area line can be only the name of a map, such as "Mapa 1 - Naranja" ("map 1, orange"), while the description gives the amounts of rain and wind and no place. The place is then only on the publisher's own map, which the server does not read. Such a warning is still listed for the whole country, so check with the publisher (DMH-DINAC) whether it covers you.

**Malaysia has one national list, and never a ✅.** MET Malaysia names the areas only in the text of a warning, by state and district. The server does not compare them with your point, so every place in Malaysia gets every warning, and the answer tells you to read them. For example, at `summary` (shortened):

```
⚠️ **3 warnings in force in Malaysia**

*Matched at country level. MET Malaysia names the areas in the text. This server does not compare them with your point, so read them.*

- ⚠️ **THUNDERSTORMS WARNING**. Issued: 2026-12-29 12:10 (+08:00). Valid to: 2026-12-29 16:00 (+08:00).
- ⚠️ **CONTINUOUS RAIN WARNING (ALERT)** (Continuous Rain Warning). Issued: 2026-12-28 16:00 (+08:00). Valid to: 2026-12-29 23:59 (+08:00).
```

- **A list with no warning in force is no all-clear.** The list can be incomplete, so a warning can be missing. The answer reads `ℹ️ **No warning in force was found in MET Malaysia's list. This is not an all-clear.**` and gives [MET Malaysia's own site](https://www.met.gov.my). Earthquake, tsunami and river flood warnings are not in the list.
- **An end at midnight counts to the end of that day**, and the answer says so: `2026-12-30 00:00 (+08:00), read as the end of that day`. MET Malaysia writes a whole day this way. In the rare case that it means the start of the day, a warning is shown a day too long.
- **An end that the text contradicts.** When the English text gives a later end than the list, the warning stays until that one, and the answer names both: `2026-12-29 21:00 (+08:00), but its text says "until 11:00 PM; Tuesday, 29 December 2026"`. This also holds for one period of several: `A part of it was valid to: …`, with no `Starts` while the later end is ahead. The text can only keep a warning longer, never end it.
- **What is not in force is shown, not hidden.** A bulletin that ends a warning is a line `**Ended by MET Malaysia:**`. Only the one form that MET Malaysia has used counts as an end: `Termination of Thunderstorms Warning` with `Warning on Thunderstorms for Perlis & Kedah is now terminated.`, for thunderstorms or continuous rain and for whole states or federal territories. Its Malay text must name the same ones. Any other bulletin stays a warning, also when it only ends one, because it can be in force for another area. A warning still in the list after its own end is a line `**Still in MET Malaysia's list, but over by its own time:**`. The tropical cyclone status has a line too. Each line has the text.
- **Breaks.** A sea warning can have several periods with a break between them. During a break the heading reads `in force or announced`, and `**Starts:**` gives the next start.
- **Doubts are stated.** The answer has a line for entries that could not be read, for a list that is over 12 hours old, and for one with no entry on tropical cyclones, which is always there. A warning with no issue time or no text that can be read says so itself. When an entry could not be read, no warning counts as over, because the missing entry could be its last period.
- **At `standard`** ten warnings have their text, at `full` 25. The others are named with their times. The list has no severity, so the newest stands first, and the warnings for the sea come after those for the land.

**The text is in the language of the feed, with no translation.** It is Spanish in Costa Rica, Ecuador, Panama, Paraguay and the Dominican Republic, and Arabic in Libya. For Qatar, Bahrain, Tanzania, Cameroon, Egypt and the Turks and Caicos Islands, see the language feeds above.

**In Nigeria, Thailand, the Solomon Islands, Tanzania, Cameroon, Egypt, the Dominican Republic and Algeria, a warning that expires before it was sent is reported, not shown.** These publishers, except the Egyptian and the Algerian one so far, have sometimes sent a new warning with a wrong date, often copied from an earlier one, so that its expiry was not after its issue time. Other dates in such a message can be wrong too, so the server does not list it. For 24 hours after its issue time, the answer counts it as an alert that could not be loaded, says that this is not an all-clear and shows no ✅. After that it is treated as expired. The count is for the whole country, so in Thailand a point outside the warning's area gets no ✅ either. A message that the publisher has cancelled or replaced is not counted. A corrected copy that does not refer to the first message does not end the count: the copy is treated like any other warning, and the first message is still counted. A warning whose expiry names no certain moment is not part of this count (see "A warning whose expiry names no certain moment stays listed" below).

**In every national feed, a warning whose status cannot be read is reported, not shown.** The CAP `status` says whether a message is real (`Actual`) or not (`Test`, `Exercise`, `System`, `Draft`). A message with one of those four words is left out. A message with no status is read as real. Any other value, such as a damaged word, can be a real warning or a test, so the answer counts it as an alert that could not be loaded, says that this is not an all-clear and shows no ✅. The count ends when the warning expires, or when the publisher cancels or replaces it. A message that says it is an all-clear is not counted when it names an earlier message (see the next paragraph for one that does not). A cancellation or an update with such a status ends no other warning.

**In every national feed, a message marked as an all-clear that names no earlier message is counted, not shown.** The CAP `responseType` `AllClear` means that a danger is over, but some publishers put it on a new warning. A reference to nothing, to the message itself, or without a sender does not count as naming an earlier message. A message with that mark that refers to no earlier one can be either, so the answer counts it as an alert that could not be loaded, says that this is not an all-clear and shows no ✅. The count ends when the message expires, or when the publisher cancels or replaces it. If the message has more than one text in the same language, each text counts until its own end. An all-clear that names an earlier message is left out without a count, as a true end. MeteoAlarm has a rule of its own (see "MeteoAlarm coverage is country-level" above).

**A warning whose expiry names no certain moment stays listed.** This holds for the national feeds and for MeteoAlarm. An expiry on a date that does not exist (30 February), or with no time zone, never ends a warning: it stays in the answer until the publisher removes, cancels or replaces it, and it sorts after the others of its severity (on the MeteoAlarm lists, of its colour and severity). An update with such an expiry does not hide the warning that it replaces, so both can be listed. A time that was published with no zone is shown as `2026-12-24 10:00 (time zone not given)`. In Nigeria, Thailand, the Solomon Islands, Tanzania, Cameroon, Egypt, the Dominican Republic and Algeria the answer also has a line of its own, for example `⚠️ *The end time of 1 warning in the TMD feed is not certain, so the warning counts as still in force — this is not an all-clear.*`. The whole country then gets no ✅ for as long as the warning is listed, so in Thailand a point outside its area gets none either. If the status of such a warning cannot be read either, it is not listed, and counts once as an alert that could not be loaded.

**A warning for the next period does not hide the running one.** Some offices send the warning for the next period hours early, as an update of the one that is still in force. Both are then listed until the first one ends. An update for the same or an overlapping period replaces the old warning at once, and a cancellation always ends it. This holds for the national feeds and for MeteoAlarm.

Alerts from all sources are sorted most-critical-first; European, Canadian, and national-CAP lists cap at 10 (`standard`) / 25 (`full`) with a disclosed remainder (a Canadian list with several types or colours can show up to twice as many), and `summary` returns counts only. Malaysia is different: its list has no severity, and `summary` names each warning. In mainland Norway, Sweden, Switzerland, the United Kingdom, Estonia and Latvia the warnings for the point come before the others, and the order, the limit and the remainder hold for each group. The remainder line gives the most common severity left out. On the European, national-CAP, Japanese and Google lists it also names the highest one when that is more severe (`mostly Minor, including 1 Extreme`). The European list puts the awareness colour before the severity (see "MeteoAlarm coverage is country-level" above), and its remainder line also says how many red and orange warnings are left out: `…and 53 more warnings (2 red, 17 orange), mostly Minor.` With none of the two left out, the brackets are absent; a warning whose colour is missing or unknown is not counted in them. On the national-CAP and Google lists, a warning whose severity cannot be read sorts last; on the European list, last among those of its colour. On all three, one whose expiry cannot be read sorts after the others of its level.

**Alert text is contained.** The description and instruction text of an alert (the GeoMet alert text, Google's instructions) renders verbatim inside a code block, so it cannot form headings, rules or lists in the response. Other agency fields render on one line. NOAA headlines carry a `Headline:` label, as the other sources' do, and Google safety recommendations carry a `Recommendation:` label.

**Licence attributions (rendered in the output, per source terms):** US: *NOAA National Weather Service*. Canada: *Environment and Climate Change Canada (MSC GeoMet)* — alert content shown unaltered; the marine warnings section of a Canadian answer sits above that footer, and one appended to another answer (a point with no known country) ends with *Marine warnings: Environment and Climate Change Canada (MSC GeoMet), shown unaltered.* Europe: *EUMETNET – MeteoAlarm (national warnings: <service>)* — alerts shown unmodified as issued, times as published, followed by MeteoAlarm's link and its notice about delays; in mainland Norway *Also read: MET Norway, MetAlerts (CC BY 4.0, https://creativecommons.org/licenses/by/4.0/)* follows, with the time of the list. Svalbard and Jan Mayen, and mainland Norway when MeteoAlarm failed and MET Norway's list is in the answer: *MET Norway, MetAlerts (CC BY 4.0, https://creativecommons.org/licenses/by/4.0/). Warning texts as published, not all fields shown*, with the time of the list and the official page. Mainland Norway and Svalbard, when NVE's avalanche forecast was read: *Avalanche danger: Varsler fra Snøskredvarslingen i Norge og www.varsom.no (NVE; NLOD, CC BY 3.0, https://creativecommons.org/licenses/by/3.0/no/deed.no). Texts as published, not all fields shown.* Switzerland, when SLF's avalanche bulletin was read: *Avalanche danger: WSL Institute for Snow and Avalanche Research SLF, https://www.slf.ch (CC BY 4.0, https://creativecommons.org/licenses/by/4.0/). Not all fields shown; this server picks the region and takes out the HTML marks.* Austria and Italy, one line for each avalanche service whose bulletin was read, with the name that the service asks for, for example: *Avalanche danger: Avalanche Warning Service of the Province of Tyrol, https://avalanche.report (CC BY 4.0, https://creativecommons.org/licenses/by/4.0/). Not all fields shown; this server picks the region and takes out the HTML marks. Not an official publication of the service.* Mainland Norway, when MeteoAlarm failed and NVE's flood list was read: *Flood warnings: Varsler fra Flomvarslingen i Norge og www.varsom.no (NVE; NLOD, CC BY 3.0, https://creativecommons.org/licenses/by/3.0/no/deed.no). Texts and times as published, not all fields shown.* Mainland Norway, when NVE's landslide list was read: *Landslide warnings: Varsler fra Jordskredvarslingen i Norge og www.varsom.no (NVE; NLOD, CC BY 3.0, https://creativecommons.org/licenses/by/3.0/no/deed.no). Texts and times as published, not all fields shown.* India: *NDMA SACHET (National Disaster Management Authority, Government of India) — public domain*. Philippines: *PAGASA-DOST, via its public CAP feed (CC BY 4.0)*. Indonesia: *Sumber: BMKG — Badan Meteorologi, Klimatologi, dan Geofisika, BMKG Weather Alerts, https://www.bmkg.go.id/alerts/nowcast/en, accessed YYYY-MM-DD (UTC)*, the date being the UTC day the answer was made (BMKG's terms of use ask for the source, the title, a link and the access date). Mexico: *SMN (Servicio Meteorológico Nacional, CONAGUA), via its public CAP feed (CC BY 4.0)*. Brazil: *INMET (Instituto Nacional de Meteorologia, Brazil), via its public CAP feed (reproduction permitted with the source cited)*, shown once per response. Argentina: *SMN Argentina (Servicio Meteorológico Nacional), via its public CAP feed (CC BY 4.0)*, shown once in the response footer. Thailand: *TMD (Thai Meteorological Department), via its public CAP feed (public domain)*. Colombia: *IDEAM (Instituto de Hidrología, Meteorología y Estudios Ambientales), via its public CAP feed (CC BY 4.0)*. Saudi Arabia: *NCM (National Center for Meteorology, Saudi Arabia), via its public CAP feed (CC BY 4.0)*. New Zealand: *MetService (Meteorological Service of New Zealand), via its public CAP feed (CC BY 4.0)*. Solomon Islands: *Solomon Islands Meteorological Service, via its public CAP feed (public domain)*. Turks and Caicos Islands: *TCI Emergency Alerts (Turks and Caicos Islands), via its public CAP feed (public domain)*. Botswana: *Botswana Department of Meteorological Services, via its public CAP feed (public domain)*. Belize: *National Meteorological Service of Belize, via its public CAP feed (public domain)*. Madagascar: *Météo Madagascar, via its public CAP feed (public domain)*. Nigeria: *NiMet (Nigerian Meteorological Agency), via its public CAP feed (public domain)*. Costa Rica: *IMN (Instituto Meteorológico Nacional, Costa Rica), via its public CAP feed (public domain)*. Ecuador: *INAMHI (Instituto Nacional de Meteorología e Hidrología, Ecuador), via its public CAP feed (public domain)*. Panama: *IMHPA (Instituto de Meteorología e Hidrología de Panamá), via its public CAP feed (public domain)*. Paraguay: *DMH-DINAC (Dirección de Meteorología e Hidrología, Paraguay), via its public CAP feed (public domain)*. Libya: *Libyan National Meteorological Center, via its public CAP feed (public domain)*. Qatar: *Qatar Civil Aviation Authority, via its public CAP feed (public domain)*. Bahrain: *Bahrain Meteorological Directorate, via its public CAP feed (public domain)*. Tanzania: *Tanzania Meteorological Authority, via its public CAP feed (public domain)*. Cameroon: *Cameroon National Meteorology Department, via its public CAP feed (public domain)*. Egypt: *Egyptian Meteorological Authority, via its public CAP feed (public domain)*. Dominican Republic: *INDOMET (Instituto Dominicano de Meteorología), via its public CAP feed (public domain)*. Algeria: *Office National de la Météorologie (Algeria), via its public CAP feed (CC BY 4.0)* — each followed by *alerts shown unmodified as issued, times as published* (an Argentine answer that says its times are corrected ends *alert text shown unmodified as issued, times corrected as stated above* instead). Great Britain flood warnings: *Flood warnings: Environment Agency, Open Government Licence v3.0; this uses Environment Agency flood and river level data from the real-time data API (Beta)*. Japan: the exact string required by the Government Standard Terms of Use, *出典：気象庁ホームページ*, with its English gloss and the source URL. Elsewhere (keyed): *Data source: official national weather services, aggregated by the Google Weather API* ending in the exact required string *Source: Includes weather data from Google*, plus a **per-alert** `**Source:**` line naming the original publisher and its authority URI — Google's terms require both layers. Malaysia: *MET Malaysia (Malaysian Meteorological Department) via data.gov.my (CC BY 4.0); text shown as issued, time zone added by this server.*

**Examples:**
```
"Are there any weather alerts for Miami, Florida?"
"Check for severe weather warnings in Oklahoma City"
"Are there any weather warnings for Munich right now?"
"Any alerts in Toronto?"
"Are there any flood warnings near Tetbury?"
"Any weather warnings for Manila?"
"What weather watches are active in my area?" (latitude: 40.7128, longitude: -74.0060)
```

**Returns:**
- Alert type and severity (Extreme → Severe → Moderate → Minor, where the source provides severity)
- Urgency, certainty, and response type (US, Europe, and the national CAP feeds)
- Event description and instructions, verbatim
- Effective/issued and expiration times (international times shown as published by the source; Argentina's corrected ones are the exception, see above). The times that this server formats follow the server's 12-hour or 24-hour clock (`WEATHER_TIME_FORMAT`, or `WEATHER_UNITS=metric` for 24 hours); this tool has no `time_format` of its own. These are the times of US alerts (in the zone of the place), of Google's alerts (in the offset of the alert), of Environment Canada's marine zones (UTC), and of the avalanche bulletins of Switzerland, Austria and Italy. Times inside the text that the National Weather Service wrote stay as published
- Affected geographic areas, and a note on a warning that is drawn beside the point and not over it (the national feeds matched by polygon, and the European countries matched to the point)
- Recommended actions and safety information
- Source attribution and, in the European countries whose warnings are matched by country only or for an alert without usable geometry in India/Indonesia/Mexico/Brazil/Argentina/Thailand/Colombia/Saudi Arabia/New Zealand, the country-level coverage note (and always in the Philippines, the Solomon Islands, the Turks and Caicos Islands, Botswana, Belize, Madagascar, Nigeria, Costa Rica, Ecuador, Panama, Paraguay, Libya, Qatar, Bahrain, Tanzania, Cameroon, Egypt, the Dominican Republic and Algeria); in Japan, a disclosure when the point falls in no warning area, when that area has no issuing office, when no bulletin was found for its office, when the resolved area is absent from the office's own bulletin, or when a caveat above the result already casts doubt on the feed (a stale feed, a feed timestamp that could not be read, feed entries that could not be identified, or a warning entry for the area that could not be read) and the area carries nothing — none of those five renders as an all-clear
- In mainland Norway, Sweden, Switzerland, the United Kingdom, Estonia and Latvia, a coverage note on how the warnings are matched to the point, and two groups: those for your point, then those elsewhere in the country
- In India, Indonesia, Mexico, Brazil, Argentina, Thailand, Colombia, Saudi Arabia, and New Zealand, a matched-vs-country-level split. In Mexico, each warning in force that is not drawn over the point is also listed in one line (event, severity, states as published; counted at `detail="summary"`), and no ✅ is shown while any is in force. In Tierra del Fuego, each warning that names the place but is not drawn over the point is also shown, with its description. The Philippines, the Solomon Islands, the Turks and Caicos Islands, Botswana, Belize, Madagascar, Nigeria, Costa Rica, Ecuador, Panama, Paraguay, Libya, Qatar, Bahrain, Tanzania, Cameroon, Egypt, the Dominican Republic and Algeria have no such split: all their warnings are country-level
- In Malaysia, the note that the list is not compared with the point and is no all-clear, and lines for what has ended or could not be read
- In Great Britain, the Environment Agency flood warnings section (England only), below the MeteoAlarm warnings
- In Switzerland, SLF's avalanche danger level for the region, or why there is none, below the MeteoAlarm warnings
- In Austria and Italy, the avalanche danger level of the area's own service, or why there is none, in the same place
- In Canada, and at a point with no known country on or near Canadian waters, Environment Canada's marine warnings section for each marine zone within 10 km, with the zone page's update time in place of warning times

### 4. get_historical_weather
Get historical weather observations for a location.

**Parameters:**
- `latitude` (required*): Latitude coordinate (-90 to 90)
- `longitude` (required*): Longitude coordinate (-180 to 180)
- `location_name` (optional): Name of a saved location — use instead of coordinates
- `city_name` (optional): Free-text place name to geocode — use instead of coordinates
- `start_date` (required): Start date, `YYYY-MM-DD` only, and a real calendar date. A datetime (`2024-07-04T00:00:00Z`), any other form, and an impossible date such as `2024-02-30` are refused. 1940-01-01 or later; an earlier date is refused with the reason
- `end_date` (required): End date, `YYYY-MM-DD` only, and a real calendar date, with the same refusals as `start_date`. The range is at most 366 days, both dates included; split a longer period into calls of a year or less
- `limit` (optional): Maximum number of rows to return (1-744, default: 168). For hourly Open-Meteo rows, 744 is 31 days. With the autumn clock change in them, 31 dates can have 745 rows, and the answer then says `744 (of 745 available)`. For recent US dates the maximum is 500, because NOAA gives no more in one answer. A busy station sends about 90 to 130 rows a day, so 168 rows can be less than two days. Daily summaries ignore this limit. The measured station sections at the end of an answer ignore it too.
- `units` (optional): "imperial" (default) or "metric", plus per-unit overrides — see [Units & Localization](#units--localization)

*Coordinates not required when `location_name` or `city_name` is provided.

**Data Source Selection:**
The server automatically chooses the best data source based on your date range.
`start_date` and `end_date` are calendar days at the location, for recent US dates too. A day counts from local midnight, also where UTC has not reached that date yet (9 AM in Tokyo, 11 AM in Sydney in summer).
A `start_date` that has not begun there is refused, at every place: `Start date (2026-12-24) cannot be in the future. The current date at this location is 2026-12-23 (America/Denver).`
This comes before any weather request. In rare cases, when the archive's own clock for the place differs from the server's, it comes after the archive has answered. That can happen only when the whole range has today's UTC offset and does not end after the UTC date.
Near a border between two clocks, and in Xinjiang, the server asks the archive for its time zone before it refuses a date that begins within four hours. When the date has begun on that clock, it is answered. When the question fails, the date is refused.
An `end_date` that has not begun there but has begun in UTC (tomorrow's date in a US evening) is accepted, and the rows end now. One that has begun neither there nor in UTC is refused in the same way: `End date (2026-12-25) cannot be in the future. The current date at this location is 2026-12-23 (Pacific/Honolulu).`

- **Last 7 days**: Uses NOAA real-time API when local midnight of `start_date` is at most 168 hours ago: today and the six days before, by the date at the location. In the week after clocks go forward, the day before those is also from NOAA until 1 AM. In the week when they go back, the oldest day comes from the archive from 11 PM
  - ✓ Station observations, often several an hour
  - ✓ Includes: temperature, conditions, wind speed, humidity, and sea-level pressure, marked `(sea level)`, when the station sends it (about once an hour at many airports, other stations can send none)
  - ⚠️ No precipitation amounts and no wind gusts. A line above the rows says so, and that it does not mean there were none
  - ✓ High reliability and availability
  - ⚠️ US locations only
  - ⚠️ When the answer has as many rows as `limit` allows, it says which period they cover (`**Rows cover:** Dec 21, 2026, 6:15 AM to Dec 22, 2026, 4:55 PM`) and that the limit was reached. The newest rows are kept, so earlier ones may be missing. To see them, ask for fewer days at a time. A range with exactly that many rows gets the same note. When none of the rows can be read, the answer says how many NOAA sent, and gives the same advice if the limit was reached
  - When clocks go back, one hour occurs twice. Times in that hour have the zone's short name: `Nov 7, 2027, 1:05 AM MDT`, then `Nov 7, 2027, 1:05 AM MST`
  - Falls back to the Open-Meteo archive (below) when NOAA answers with a 404 or other 4xx, with a
    note above the data. When NOAA does not cover the point (for example Toronto, inside the US
    routing box), the note says `NOAA does not cover this location; showing Open-Meteo model data instead.`
    When the point resolved at NOAA but its station list or observations request then fails, or the
    list names no station or cannot be read, it says
    `NOAA could not provide its observations for this location; showing Open-Meteo model data instead.`
    A rate limit, a 5xx or a network failure at NOAA is not a fallback: you see the NOAA error.
    There is no MET Norway step on this tool.

- **Older than 7 days**: Uses Open-Meteo Historical Weather API
  - ✓ No API token required
  - ✓ Global coverage (worldwide)
  - ✓ Historical data from 1940-01-01 to present
  - ✓ Hourly data for ranges up to 31 days, both dates included
  - ✓ Daily summaries from 32 days
  - When `limit` cuts an hourly answer, the header says which hours are shown: `**Rows cover:** Jan 5, 2025, 12:00 AM to Jan 5, 2025, 11:00 PM`
  - In hourly rows, precipitation, snowfall, gusts and a word for precipitation or a thunderstorm are for the hour that ends at the time shown, and a line above the rows says so. So the row at 12:00 AM has the rain of the last hour of the day before, and the last hour of the range is in no row
  - ✓ Includes: temperature, precipitation, wind, humidity, sea-level pressure (marked `(sea level)`), cloud cover
  - ✓ High resolution reanalysis data (9-25km grid)
  - ⚠️ There is a value for every hour up to now. The newest values are from a weather model and can still change

**Today.** When the range reaches a day that is not over at the location, an Open-Meteo answer stops at the
present. The archive also has values for the hours still to come, but they are a forecast, so they are left out.

- **Hourly.** The last row is the running hour at the location. In places with a part-hour offset, such as India,
  Nepal, Adelaide and Newfoundland, the rows stand at the half hour or the quarter hour, such as `5:30 PM`, on past days too.
  Behind UTC, as in Newfoundland, the header then has a `**Timezone:**` line. The title is `# Historical Weather (Hourly)`, the
  count reads `**Number of hours:** 37`, `**Rows cover:**` is always there, and the source line ends
  `(weather model, newest hours not final)`. A note under the header gives the time there. The newest rows are model
  values, not measurements, and can still change.
- **Just after midnight.** The first row is the one of 12:00 AM. In places with a part-hour offset the first value of
  the day comes 30 or 45 minutes after midnight. Until then a request for that day alone says
  `No hourly values yet for 2026-12-25.`, with the time and the zone there.
- **Daily (32 days or more).** The day that is not over has no row, and a note under the header says so. Ask for that
  date alone to see its hours so far.
- **The rest of the day.** Use `get_forecast`.

A range that ended before the present day at the location has the same title, labels and rows as always.

**Clock changes.** Days and hours are those of the clock that the location had on that day. This matters when a part of
the range has another UTC offset than today: a summer range asked for in winter, or the other way round.
In Aysén (Chile) the archive still uses the clock of Santiago. So from April to September winter dates since 2025 are one hour
off there, and in Cochrane every date since then. Such an answer has no `Timezone` line.

- **Time zone.** Such an answer has the line `**Timezone:** America/Denver` after the data source. An archive answer
  for a range that has today's offset from end to end does not have this line, but for hourly answers behind UTC by a
  part hour, such as in Newfoundland. The zone is the one that the archive
  names for the place (one small request, kept for a day); if it names none, the times stay on the clock that it has today.
  An hourly answer that ends on a day that UTC has not reached has the line too, because the archive takes no date after
  the UTC date and the hours are asked for in UTC. The zone there is the server's own, unless the archive was asked for
  it. Near a border between two clocks, and in Xinjiang (China), the server always asks. It waits 5 seconds at
  most, and when the question fails, its own zone stays. When UTC reaches that date, the line goes, unless a clock change in the range still needs it.
- **New clock rules.** Node has time zone data of its own. Data older than `2026e` does not know that Vancouver, Edmonton,
  Yellowknife and Winnipeg stayed on summer time in November 2026, or that Morocco changed to UTC (`node -p process.versions.tz`
  shows the version). For those places an old Node gives the whole answer on the clock that the source has today, with
  no **Timezone** line, so a range from before the change can be one hour off. A newer Node gives the right clock.
  The present time and date are right on every Node, in Havana too, whose change of November 2026 came with data `2026f`.
  Where Node does not know the rule, such a time reads `GMT-7` in place of a zone name.
  Past winter dates in Havana from before November 2026 are one hour off, with no note, on every Node with data older than `2026f`.
- **Hourly.** On the day when the clocks change there are 23 or 25 rows (more or fewer where they change by another
  amount). In the hour that occurs twice, times have the zone's short name: `Nov 1, 2026, 1:00 AM MDT`, then
  `Nov 1, 2026, 1:00 AM MST`.
- **Daily (32 days or more).** The source has only days of 24 hours. So for a day when the clocks change, the daily
  values miss up to one hour of it or include up to one hour of the day beside it, and a note under the header names
  the days. In the first hour after a day of 23 hours, those 24 hours are not over: the day has no row yet, and a note
  says so.

**The last hour of an evening.** In daily rows, precipitation, snowfall and the strongest gust of a date cover 23:00 on
the evening before to 23:00 on the date. The source stamps an hour's rain and gust with the end of the hour, and counts
the hour stamped 00:00 to the day that starts then. So rain or a gust between 23:00 and 24:00 stands at the next date,
in the forecast's daily values from Open-Meteo too. Hourly rows give the right hour.

**Header.** The lines under the title (period, location, count, source and so on) are a list, for
recent US dates too, so a client that renders Markdown shows each on its own line.

**Hours with no precipitation value.** A dry hour has no precipitation line, and neither has an hour with no value.
When there are such hours, the header of an hourly answer says how many of the hours shown:
`**Precipitation not known:** no value for 2 of the 24 hours shown.`

**Degree days.** Every Open-Meteo historical response, hourly or daily, carries one totals line
under its header, for example
`**Degree days (base 65°F, from daily high and low):** 1340 heating · 0 cooling over 31 days`.

- **Method.** Each day's mean is (high + low) / 2, the convention NWS and US utilities publish,
  not the 24-hour average. Heating degree days are `max(0, base − mean)` and cooling degree days
  are `max(0, mean − base)`, summed over the range and rounded once.
- **Base and unit.** 65°F, or 18°C when the temperature unit is Celsius. The totals are in that
  unit's degree-days, so the two are not conversions of each other.
- **Range.** The totals cover the whole requested range, whatever the hourly `limit` shows. A day that is not over is
  not counted.
- **Missing data.** A day with no high or low, or an hourly date without 24 distinct hours of
  readings or with a repeated hour (such as a range's partial last day), is left out and counted:
  "over N of M days". A day when the clocks change needs its real number of hours, such as 23 or 25, and the
  hour that occurs twice there does not count as repeated. With no usable day there is no line.
- **Where.** The Open-Meteo branches only. Recent US dates served by NOAA observations show no line,
  and that absence asserts nothing.
- **Accuracy.** Measured on 2026-11-30: Chicago, January 2026, gave 1,340 against the NWS O'Hare
  record's 1,329. Phoenix, June–July 2026, gave 1,763 cooling against 1,882. The reanalysis grid is
  not the airport station, so expect a few percent of difference.

**Wind gusts.** Every Open-Meteo historical response with a gust value names the strongest one under
its header, for example (London, 16–20 February 2022)
`**Strongest gust:** 70 mph, in the hour to Feb 18, 2022, 1:00 PM (model value for the grid cell, not a measured peak)`.
The line covers the whole requested range, whatever the hourly `limit` shows, and names the first of
equal values. When the source leaves whole hours out of an hourly answer, a line `**Hours missing:** …` stands
above it. Hours still to come are not counted, and in the daily form neither is a day that is not over. Daily output gives the day and no hour. Daily rows print `**Max Wind Gust:**` for every
day with a value. Hourly rows print `**Wind Gusts:**` only when the gust is at least 1.2 times the
wind speed, as in the forecast. All of these are model values for the grid cell, not measured peaks.
Recent US dates served by NOAA observations show none of these lines, and that absence asserts nothing.

**Snow on the ground.** Every Open-Meteo historical response says how deep the snow was, for example
(Helsinki, 1 December 2010 to 10 January 2011)
`**Snow on the ground:** 6 to 23 in (model value for the grid cell, not a measured depth)`. The depth is in
inches or centimetres by your precipitation unit.

- **Range.** The line covers the whole requested range, whatever the hourly `limit` shows. Hours still to come are
  not counted, and in the daily form neither is a day that is not over. For a range of up
  to 31 days it is the lowest and highest hourly depth. For a longer one it is the lowest and highest of the
  days' deepest values.
- **Rows.** Daily rows print `**Snow on Ground:**`, the deepest value of that day, when there is any. Hourly
  rows have no line for it.
- **`none` and `no value for these dates` are different.** The values start in 1950, and some points at sea
  have none. When only some are missing the line counts the others, as in
  `5 to 9 in; 20 of 42 days have a value`. The rest are not known.
- **Permanent ice.** A depth of 10 m (33 ft) or more is not shown as a depth. This limit is the server's own.
  When only a part of the range is over it, the line gives the depth of the other days and counts the days
  left out. That happens near glaciers: at Zermatt the archive changes from 1.08 m to 33.33 m on 9 January 2025.
- **Station records.** A US answer can show a measured depth in the official daily station record below. It is
  the one to quote, and it can differ from the model.
- **Where.** Recent US dates served by NOAA observations have none of these lines, and that absence asserts
  nothing.

**Examples:**

Recent data (US locations, detailed observations):
```
"What was the weather like in Chicago 3 days ago?"
Coordinates: latitude: 41.8781, longitude: -87.6298
Date range: 3 days ago to 2 days ago
```

Historical data (global coverage):
```
"What was the weather in Paris on January 15, 2024?"
Coordinates: latitude: 48.8566, longitude: 2.3522
Date range: 2024-01-15 to 2024-01-15
```

Long-term historical analysis:
```
"Show me weather data for Tokyo from January 1, 2020 to December 31, 2020"
Coordinates: latitude: 35.6762, longitude: 139.6503
Date range: 2020-01-01 to 2020-12-31
```

**Troubleshooting:**
If you get "No historical data available":
- For recent dates (today and the six days before, by the date at the location; see Data Source Selection for the weeks when clocks change): Ensure you're using US coordinates
- For older dates: Data should be available globally from 1940-01-01
- Very recent dates are available everywhere, up to the present hour. Their newest values are from a weather model and can still change

**Storm reports (automatic, US):** For a US point, a range of at most seven days, and dates
on or after 2011-10-01, the response ends with the NOAA Storm Prediction Center's preliminary
local storm reports (tornado, damaging wind, hail) near the point:

- One block per SPC report day. A report day runs 12:00 UTC on its date to 12:00 UTC the next
  day, so a late-evening local event can belong to the previous date's block. Each row shows the
  time in UTC and on the local clock that the rest of the answer uses. When the local date is not the date of the block, the row
  names it: `09:59 UTC (3:59 AM CST on Dec 13)`.
- The first hours of your first date, in local time, are in the file of the day before. That file is read too, and
  its reports from after local midnight stand first, under
  `### 2026-12-12 (only reports from after midnight local time on 2026-12-13)`. The block is there only when it has
  such a report near the point, or when the file could not be read whole. Then a first date with nothing nearby says
  `No storm reports within 25 miles from 12:00 UTC on; for the hours before it, see 2026-12-12 above.`
  A later date with nothing nearby says the same when the block above it has a report from after local midnight on
  that date, or when the file of that block could not be read whole.
  For a range that starts on 2011-10-01 the block says that the night before is not covered. At the other end,
  reports up to 12:00 UTC of the day after your last date are listed, as the block of a day has them.
- Reports within 25 miles (40.2 km in metric), nearest first, at most 10 per day with a count of
  the rest. Each row gives the type, the magnitude (EF scale, wind speed, hail size in your units,
  or "no rating in the rating field" / "speed not measured" / "size not reported"), the place and distance, and
  the report's comment on one line.
- A day with nothing nearby says `No storm reports within 25 miles.` under a fixed caveat: the
  reports are preliminary and not exhaustive, so their absence does not mean no severe weather
  occurred.
- When rows of a day's file could not be read, a line after that day's reports says how many. With
  nothing listed, the day says `No storm reports within 25 miles among the rows that could be read.`
- A file with more than 5,000 reports lists none, and the day says so. The largest of 60 files
  checked in December 2026 held 849.
- A day that has not started yet (its 12:00 UTC start is still ahead) says so, and a day with no
  published file says that. A day that could not be read, or whose
  file was not there after 12 seconds, says so. None of these is ever shown as
  "no reports".
- No section for a point outside the US, a saved or geocoded place whose country is known and is
  not the US, a range over seven days, or a date before 2011-10-01. No request is made then.

**Observed station record (automatic, US):** For a point in the US states or Puerto Rico, the
response ends, after the storm reports, with the official daily climate record of a nearby station
from RCC ACIS: the station's daily high, low, precipitation, snowfall and snow depth. It appears on
both the Open-Meteo archive path and the recent NOAA path, for any range the tool accepts.

- **Station.** The nearest station within 25 km (15.5 mi) whose daily temperature record covers at
  least 80 % of the range's days. When no temperature station qualifies, the nearest station whose
  precipitation record does, and the section says `*This station reports precipitation only.*` and
  shows no High or Low column. The section covers the range through yesterday (UTC): today is not
  yet a record, so it is neither counted nor shown. The heading and the line below it
  name the station, its distance and its elevation in your units, for example
  `## Observed at WASHINGTON REAGAN NATIONAL AIRPORT (official daily record)` and
  `*3.3 mi from the point, elevation 13ft; official daily climate record via RCC ACIS.*`
- **Hour of the reading.** Many volunteer stations are read once a day, often at 7 or 8 AM, and the
  values stand at the date of the reading. For such a station a line says so: `*This station is read at
  about 7 AM local time, for the 24 hours before the reading, not for a calendar day. A high from a morning
  reading is most often that of the day before the date.*` The sentence on the high is there only when a high in the answer
  comes from such a reading. The line says `on some of these days` when other days have no such hour, and
  speaks of `some of these values` when the high and the low were read at different hours. The values and their
  dates are as the station reported them. A station that is read at midnight has no such line, and neither has one whose record
  gives no hour, as in many old records.
- **Rows.** One table row per day when the requested range is up to 31 days. A longer range shows
  `Daily rows are shown for ranges up to 31 days.` and the totals only. Precipitation follows your
  precipitation unit; snowfall and snow depth read in inches, or centimetres when the precipitation
  unit is millimetres. A value the station did not report reads `missing` and a trace reads `trace`;
  neither is shown as 0. A station can report several days of rain or snow as one amount. The days
  before the last one read `in a later total`, and the last one has the amount and says
  `(accumulated over <k> days)`. When the range does not show where those days start, it says one of these:
  `(accumulated, including days before this range)`, when the amount is on the first day of the range;
  `(accumulated, may include days before this range)`, when the station reported nothing before it in
  the range; `(accumulated over more than one day)`, when the record does not show where the amount starts.
- **Totals.** Always shown, for example
  `**Totals:** precipitation 2.08 in (plus trace) · snowfall 0.0 in over 6 of 7 days · warmest high 71°F (Nov 23) · coldest low 36°F (Nov 25)`.
  A date that your range has twice, such as 1 January in 2025-01-01 to 2026-01-01, has its year: `(Jan 1, 2026)`.
  An amount or extreme with days missing says `over N of M days`; an element the station did not
  report on any day reads `not reported`. An amount whose only reported days are in a later total
  reads `pending (reported in a later total)`, never a number. A day in a later total counts as
  reported. The line can end with `includes an amount accumulated over days before this range` or
  `may include an amount accumulated over days before this range`, and with
  `the last <k> days are reported in a later total` when the total comes after the range.
- **Recent days.** Days at the end of the range that fall within the past week and have nothing
  reported yet are left out of the rows and totals, and the section ends with
  `The station's record runs to <date>.` That date is the last shown day with a reading. Days whose
  rain or snow is in a later total stay. An
  unreported run that ends an older range stays as `missing` rows.
- **No section** outside the US states and Puerto Rico, for a saved or geocoded place whose known
  country is not one NWS serves, for a range that is only today or later, when no station within
  25 km qualifies, when every shown day is `missing`, when the tool call has too little time left,
  or when ACIS fails. The section's absence asserts nothing; the answer above it is unchanged.
  ACIS gets two requests: the station list for the place and range, then the station's days. The
  station search can wait up to 20 seconds when the tool budget and configured API timeout allow it.
  The station's daily data request is capped at 5 seconds. Neither request is retried. A range that ended more than 7 days ago is cached for good; a
  more recent one for 1 hour.

**Measured station history (automatic, Sweden):** For a place in Sweden, the response ends with daily
values measured at stations of SMHI, the Swedish Meteorological and Hydrological Institute. The
figures above the section come from a model for a grid cell. The section needs no parameter and no
key. For example, Göteborg on the morning of 2026-12-16, in metric units:

```
## Measured by SMHI stations (Sweden)

*High, low and precipitation: Göteborg A, 1.3 km from the point, elevation 3m.*

| Date | High | Low | Precip |
|---|---|---|---|
| 2026-12-06 | 7°C † | 2°C † | 0.0 mm |
| 2026-12-07 | 8°C † | 1°C † | 0.3 mm |
| 2026-12-08 | 7°C † | 0°C † | 0.0 mm |
| 2026-12-09 | 2°C † | -3°C † | 1.4 mm |
| 2026-12-10 | 6°C † | -2°C † | 0.0 mm |
| 2026-12-11 | 0°C † | -5°C † | 0.0 mm |
| 2026-12-12 | -2°C † | -7°C † | 0.0 mm |
| 2026-12-13 | -4°C † | -10°C † | 0.0 mm |
| 2026-12-14 | -1°C † | -9°C † | 1.6 mm |
| 2026-12-15 | 7°C † | -1°C † | 4.2 mm |

**Totals:** precipitation 7.5 mm · warmest high 8°C † (Dec 7) · coldest low -10°C † (Dec 13)

*† SMHI marks this value as suspect or aggregated: roughly checked archive data, or recent data that is not checked yet.*

*High and low cover the 24 hours to 18:00 UTC on the date. Precipitation covers the 24 hours from 06:00 UTC on the date. These are not local calendar days.*

*The figures above this section come from a model for a grid cell, so the two can differ.*

*Source: SMHI, CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). This server chose the stations and days and converted the units.*
```

- **Where it is.** It is the last part of the answer, after all the hourly or daily blocks. An hourly
  answer shows up to 168 blocks by default, so scroll to the end. The section covers the whole
  range, even when `limit` cuts the hourly rows.
- **Stations.** The high and the low always come from one station. Precipitation comes from its own
  nearest station, so the section can name two. Only stations that SMHI owns are used. For each of
  the two, the server tries the nearest two stations within 25 km that SMHI lists for the period. It
  uses the first with a value on at least 80 % of the days that are due. Many places have a
  precipitation station but no temperature station in range. The section then shows precipitation
  only.
- **Hours.** SMHI's days are not local calendar days. The high and the low cover the 24 hours to
  18:00 UTC on the date. Precipitation covers the 24 hours from 06:00 UTC on the date, so rain on the
  next morning can count for the day before. Some old precipitation days start at 07:00 UTC. The
  section states the hours that SMHI's files give.
- **The dagger (†).** This is SMHI's own quality mark. It means that the value is suspect or
  aggregated: roughly checked archive data, or recent data that is not checked yet. Almost every
  recent temperature has it. At three stations checked in December 2026, nearly every high and low
  since 2013 had it. Some older precipitation has it too. The mark alone does not mean that a value is
  wrong. A total, a warmest high or a coldest low that uses a marked value has the mark too.
- **`no value`.** The station has no usable value for that day. It is never shown as 0, and it is not
  in the totals, which then say `over N of M days`.
- **Recent days.** The section runs through yesterday (UTC). Yesterday's precipitation usually
  arrives between 06:00 and 08:00 UTC, so it can read `no value` in the morning. A range that is only
  yesterday has no precipitation column until a station has published it.
- **Rows.** There is one row for each day when the range is up to 31 days. A longer range shows
  `Daily rows are shown for ranges up to 31 days.` and the totals for the whole range.
- **Totals.** The warmest high and the coldest low are those of your range at that station, and
  nothing more. The degree-day line near the top still uses the model's values. A date that your
  range has twice, such as 1 January in 2025-01-01 to 2026-01-01, has its year: `(Jan 1, 2026)`.
- **A station that moved.** The distance and the elevation are for the station's place on the last day
  with a value. When the station moved 500 m or more during the range, the section says
  `Moved during this range: <name>. The distance is for its last place.`
- **Units.** Temperature, precipitation, distance and elevation follow your units. An amount too small
  to print in inches reads `<0.01 in`.
- **What is sent.** SMHI receives no coordinate. The server downloads SMHI's national station lists,
  picks the stations itself, and asks for their files by number. A point outside a box drawn around
  Sweden makes no request, and neither does a place whose known country is not Sweden. For raw
  coordinates, the server looks the country up with Nominatim, and only when an SMHI station is in
  range. Helsingør in Denmark gets no section, although a Swedish station is 9 km away.
- **Caching.** The station lists are kept for 24 hours, a file of recent months for 1 hour and an
  archive file for 7 days.
- **When it is absent.** The section is left out with no message when no station qualifies, when the
  range has no day before today (UTC), when SMHI or the country lookup fails, or when the section is
  not ready within 12 seconds. A failure can also leave out only a column. There is no retry. **Its
  absence says nothing about the weather, or about whether a station is near.** See
  [Error handling](ERROR_HANDLING.md#swedish-station-history-section-failures).
- **Licence.** The data is from SMHI under
  [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The last line of the section is the
  credit.

**Measured station history (automatic, Switzerland):** For a place in Switzerland, the response ends
with daily values measured at automatic stations of MeteoSwiss, the Swiss weather service. The figures
above the section come from a model for a grid cell. The section needs no parameter and no key. For
example, Bern from 12 to 17 December 2026, asked for early on 17 December (UTC), in metric units:

```
## Measured by MeteoSwiss stations (Switzerland)

*High, low and precipitation: Bern / Zollikofen, 4.9 km from the point, elevation 553m.*

| Date | High | Low | Precip |
|---|---|---|---|
| 2026-12-12 | 5°C | -4°C | 0.0 mm |
| 2026-12-13 | 5°C | -3°C | 2.0 mm |
| 2026-12-14 | 8°C | 3°C | 0.0 mm |
| 2026-12-15 | 10°C | 0°C | 0.0 mm |
| 2026-12-16 | 8°C | -2°C | no value |

**Totals:** precipitation 2.0 mm over 4 of 5 days · warmest high 10°C (Dec 15) · coldest low -4°C (Dec 12)

*High and low cover the 24 hours of the date in UTC. Precipitation covers the 24 hours from 06:00 UTC on the date. These are not local calendar days.*

*Values from the last two months may not be checked yet and can change.*

*The figures above this section come from a model for a grid cell, so the two can differ.*

*Source: MeteoSwiss, CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). This server chose the stations and days and converted the units.*
```

- **Where it is.** It is the last part of the answer, after all the hourly or daily blocks. The section
  covers the whole range, even when `limit` cuts the hourly rows.
- **Stations.** The high and the low always come from one station. Precipitation comes from its own
  nearest station, so the section can name two. In Montreux, for example, the high and low come from
  Bouveret and precipitation from Vevey / Corseaux. Only stations that MeteoSwiss owns are used. One of
  them is in Vaduz, and it can be the nearest for a Swiss place such as Buchs SG. MeteoSwiss's
  separate network of rain-only stations is not used.
- **Distance and height.** A station must be within 25 km of the point, and its elevation must be within
  200 m of the point's. The point's elevation is the one that the answer shows near the top. For
  each of the two, the server tries the nearest two stations that pass both limits and that MeteoSwiss
  lists for the period. It uses the first with a value on at least 80 % of the days that are due.
- **Why a mountain village can have no section.** The stations near it can all be too high or too low.
  Grindelwald (1,053 m) has none, because every station within 25 km fails the 200 m limit. The nearest
  is on the Jungfraujoch, about 2,500 m higher, and its values would not describe the village.
- **Hours.** The days are not local calendar days. The high and the low cover the 24 hours of the date
  in UTC. Precipitation covers the 24 hours from 06:00 UTC on the date, so rain early on the next
  morning can count for the day before.
- **Values before 1981.** For a range that starts before 1981 the section adds
  `MeteoSwiss began automatic measurement in 1981. Earlier values were measured by hand and may cover other hours.`
- **`no value`.** The station has no usable value for that day. It is never shown as 0, and it is not
  in the totals, which then say `over N of M days`.
- **Recent days.** The section runs through yesterday (UTC). Yesterday's values can read `no value`
  until about midday UTC, as the precipitation does in the example.
- **Values that are not checked yet.** MeteoSwiss publishes recent values before it has finished
  checking them. When the section shows a value from the last 62 days, it adds
  `Values from the last two months may not be checked yet and can change.`
- **The year before, early in a new year.** MeteoSwiss rewrites its history files once a year. From
  1 January until it does so, it publishes no daily values for the year before. In 2026 the new files
  came on 18 February. Until then, a range in that year has no section. A range that is only
  partly in that year has a section only when at least 80 % of its days have values, and the missing
  days read `no value`.
- **Where a station stood.** MeteoSwiss lists only a station's present place, and the distance and the
  elevation are for that place. For a range that starts before this year the section adds
  `MeteoSwiss lists only where a station stands today. In earlier years it may have stood elsewhere.`
- **Rows.** There is one row for each day when the range is up to 31 days. A longer range shows
  `Daily rows are shown for ranges up to 31 days.` and the totals for the whole range.
- **Totals.** The warmest high and the coldest low are those of your range at that station, and
  nothing more. The degree-day line near the top still uses the model's values. A date that your
  range has twice, such as 1 January in 2025-01-01 to 2026-01-01, has its year: `(Jan 1, 2026)`.
- **Units.** Temperature, precipitation, distance and elevation follow your units. An amount too small
  to print in inches reads `<0.01 in`.
- **What is sent.** MeteoSwiss receives no coordinate. The server downloads two national lists, picks
  the stations itself, and asks for their files by station code. A point outside a box drawn around
  Switzerland makes no request, and neither does a place whose known country is not Switzerland. For raw
  coordinates, the server looks the country up with Nominatim, and only when a station is within 25 km.
  Konstanz in Germany and Vaduz in Liechtenstein get no Swiss section, although a station is in range.
- **Caching.** The two lists and the files of earlier years are kept for 24 hours, and the file of this
  year for 1 hour. In December 2026 the section added about 1 to 3 seconds to a first answer, and almost
  nothing once the files were kept.
- **When it is absent.** The section is left out with no message when no station qualifies, when the
  range has no day before today (UTC), when MeteoSwiss or the country lookup fails, or when the section
  is not ready within 12 seconds of the main answer. A failure can also leave out only some columns.
  There is no retry. **Its absence says nothing about the weather, or about whether a station is near.**
  See [Error handling](ERROR_HANDLING.md#swiss-station-history-section-failures).
- **Licence.** The data is from MeteoSwiss under
  [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The last line of the section is the
  credit. MeteoSwiss does not endorse this server.

**Measured station history (automatic, Germany):** For a place in Germany, the response ends with daily
values measured at stations of the Deutscher Wetterdienst (DWD), the German weather service. The figures
above the section come from a model for a grid cell. The section needs no parameter and no key. For
example, the centre of Berlin on 21 and 22 December 2025, in metric units:

```
## Measured by DWD stations (Germany)

*High, low and precipitation: Berlin-Tempelhof, 5.8 km from the point, elevation 48m.*

| Date | High | Low | Precip |
|---|---|---|---|
| 2025-12-21 | 7°C | 4°C | 0.5 mm |
| 2025-12-22 | 5°C | 1°C | trace |

**Totals:** precipitation 0.5 mm · warmest high 7°C (Dec 21) · coldest low 1°C (Dec 22)

*High and low cover 00:00 to 24:00 UTC of the date. Precipitation covers 06:00 UTC on the date to 06:00 UTC on the next day. These are not local calendar days.*

*trace: the station noted precipitation, but its amount is 0.0 mm.*

*Values from Dec 21 on come from DWD's recent file. Its quality check is not completed, so they can still change.*

*The figures above this section come from a model for a grid cell, so the two can differ.*

*Source: Deutscher Wetterdienst (DWD), CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). This server chose the stations and days and converted the units.*
```

- **Where it is.** It is the last part of the answer, after all the hourly or daily blocks. The section
  covers the whole range, even when `limit` cuts the hourly rows.
- **Stations.** The high and the low always come from one station. Precipitation comes from its own
  nearest station, so the section can name two. Some stations on DWD's list measure only wind, or have no
  file for the dates. For each of the two, the server tries the nearest three stations that pass the limits
  below, and uses the first with a value on at least 80 % of the days that are due.
- **Distance and height.** A station must be within 25 km of the point, and its elevation must be within
  200 m of the point's. The point's elevation is the one that the answer shows near the top. A mountain
  village can therefore have no section, when every station near it is much higher or lower.
- **Hours.** The days are not local calendar days. Stations changed their hours at different times:
  Berlin-Tempelhof on 1 April 2001, while Berlin-Zehlendorf kept the old ones until it closed in 2006. The
  section reads the hours of the station and the dates from DWD's own file. For older days it says `High and low cover 21:30 on the day before to 21:30 on the date, Central European Time (local
  mean time until 1986).` When a range holds both, each has its own line with the date of the change. When
  the file gives the hours in a form that the server does not know, the section says so.
- **`trace`.** The station noted rain, snow or other precipitation, but its amount is 0.0 mm. A day with no
  precipitation reads `0.0 mm`. A trace adds nothing to the total.
- **`no value`.** The station has no usable value for that day. It is never shown as 0, and it is not in the
  totals, which then say `over N of M days`.
- **Checked and recent values.** DWD publishes two files for a station: one with checked values, which ends
  with a past year, and one with about the last 500 days, whose check is not complete. A range that
  starts at most 490 days ago is read from the recent file alone. For an older one the checked value is
  used when both have the day. For the others the section says from which day on they are recent.
- **The weeks before the yearly rewrite.** DWD writes the checked files again once a year (in June in
  2026). In the weeks before that, some days of the January before may be in neither file. They read
  `no value`, or the section is left out when too many days are missing.
- **Recent days.** The section runs through yesterday (UTC). Yesterday's values can read `no value` until
  the afternoon (UTC).
- **Where a station stood.** The distance and the elevation are for the station's place on the last day with
  a value, from DWD's own history of its places. When the station moved 500 m or more during the range, the
  section says `Moved during this range: <name>. The distance is for its last place.`
- **Rows.** There is one row for each day when the range is up to 31 days. A longer range shows
  `Daily rows are shown for ranges up to 31 days.` and the totals for the whole range.
- **Totals.** The warmest high and the coldest low are those of your range at that station, and nothing
  more. The degree-day line near the top still uses the model's values. A date that your
  range has twice, such as 1 January in 2025-01-01 to 2026-01-01, has its year: `(Jan 1, 2026)`.
- **Units.** Temperature, precipitation, distance and elevation follow your units. An amount too small to
  print in inches reads `<0.01 in`.
- **What is sent.** DWD receives no coordinate. The server downloads the national station list, for an older
  range also the list of the checked files, picks the stations itself, and asks for their files by station
  number. A point outside a box drawn around Germany makes no request, and neither does a place whose country
  is not Germany. For raw coordinates in the box, the server looks the country up with Nominatim first.
- **Caching.** The two lists are kept for 12 hours, or for 10 minutes when entries are missing from them. A
  file with recent values is kept for 1 hour and one with checked values for 24 hours.
- **When it is absent.** The section is left out with no message when no station qualifies, when the range
  has no day before today (UTC), when DWD or the country lookup fails, or when the section is not ready
  within 12 seconds of the main answer. There is no retry. **Its absence says nothing about the weather, or
  about whether a station is near.** See
  [Error handling](ERROR_HANDLING.md#german-station-history-section-failures).
- **Licence.** The data is from DWD under
  [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The last line of the section is the credit.

**Measured station history (automatic, Austria):** For a place in Austria, the response ends with daily
values measured at stations of GeoSphere Austria, the Austrian weather service. The section needs no
parameter and no key. For example, the station Hohe Warte in Vienna from 1 to 10 January 2025, in metric
units:

```
## Measured by GeoSphere Austria stations

*High, low and precipitation: Wien Hohe Warte, 0.0 km from the point, elevation 198m.*

| Date | High | Low | Precip |
|---|---|---|---|
| 2025-01-01 | -2°C | -4°C | trace |
| 2025-01-02 | 0°C | -4°C | 3.3 mm |
| 2025-01-03 | 4°C | -1°C | 0.1 mm |
| 2025-01-04 | 3°C | -1°C | 0.0 mm |
| 2025-01-05 | 1°C | -3°C | 3.7 mm |
| 2025-01-06 | 3°C | 0°C | 0.0 mm |
| 2025-01-07 | 6°C | -1°C | 0.1 mm |
| 2025-01-08 | 10°C | 1°C | trace |
| 2025-01-09 | 8°C | 4°C | 0.2 mm |
| 2025-01-10 | 9°C | 2°C | trace |

**Totals:** precipitation 7.4 mm · warmest high 10°C (Jan 8) · coldest low -4°C (Jan 2)

*High and low cover 18:00 UTC on the day before to 18:00 UTC on the date. Precipitation covers 06:00 UTC on the date to 06:00 UTC on the next day. These are not local calendar days.*

*trace: less than 0.1 mm.*

*The figures above this section come from a model for a grid cell, so the two can differ.*

*Source: GeoSphere Austria, CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). This server chose the stations and days and converted the units.*
```

It works like the German section above, with the same limits of 25 km and 200 m, rows, totals, units and
`no value`. These points are different:

- **Stations.** The server asks for the values of the nearest four stations that pass both limits, in one
  request. For the high and low, and for precipitation, it takes the nearest one with a value on at least
  80 % of the days that are due. GeoSphere Austria also publishes joined series of several stations. They are
  not used, because they give one place for all their years.
- **Hours.** The high and the low cover the 24 hours to 18:00 UTC on the date. Precipitation covers the 24
  hours from 06:00 UTC. For a range that starts before 2003 the section says that earlier values may cover
  other hours.
- **`trace`.** Less than 0.1 mm fell.
- **Values that are not checked yet.** When the section shows a value that no person has checked, it says so.
- **Recent days.** Yesterday's values can read `no value` until about midday UTC.
- **What is sent.** GeoSphere Austria receives station numbers and the dates, and no coordinate. For raw
  coordinates in a box drawn around Austria, the server looks the country up with Nominatim first.
- **Caching.** The station list is kept for 12 hours, or for 10 minutes when entries are missing from it.
  Values of the last six months are kept for 1 hour and older ones for 24 hours.
- **When it is absent.** As for Germany. GeoSphere Austria is slow at times: an answer that comes after the
  12 seconds is kept, so a second call half a minute later can show the section. See
  [Error handling](ERROR_HANDLING.md#austrian-station-history-section-failures).

**Measured station history (automatic, Belgium):** For a place in Belgium, the response ends with daily
values measured at stations of the Royal Meteorological Institute of Belgium (RMI). The section needs no
parameter and no key. For example, Brussels from 22 to 27 December 2026, in metric units:

```
## Measured by RMI stations (Belgium)

*High, low and precipitation: UCCLE, 5.5 km from the point, elevation 101m.*

| Date | High | Low | Precip |
|---|---|---|---|
| 2026-12-22 | 7°C | 6°C | 4.3 mm |
| 2026-12-23 | 10°C | 5°C | 0.5 mm |
| 2026-12-24 | 13°C | 9°C | 1.7 mm |
| 2026-12-25 | 11°C | 9°C | 0.9 mm |
| 2026-12-26 | 10°C | 7°C | 1.4 mm |
| 2026-12-27 | 9°C | 4°C | 0.0 mm |

**Totals:** precipitation 8.7 mm · warmest high 13°C (Dec 24) · coldest low 4°C (Dec 27)

*High and low are the highest and lowest 10-minute averages from 00:00 to 24:00 UTC of the date, and precipitation covers the same hours. These are not local calendar days.*

*Some of these values are not validated yet and can still change.*

*The figures above this section come from a model for a grid cell, so the two can differ.*

*Source: Royal Meteorological Institute of Belgium (RMI), the official source of the raw data (https://opendata.meteo.be/). This server chose the stations and days and converted the units.*
```

It works like the German section above, with the same limits of 25 km and 200 m, rows, totals, units and
`no value`. These points are different:

- **Stations.** RMI publishes 14 stations, with values from 27 February 2000 on. For the high and low, and
  for precipitation, the server takes the nearest one with a value on at least 80 % of the days that are
  due. RMI's list gives only the present place of a station. For a range that starts before this year the
  section says so.
- **Hours.** All values cover the 24 hours of the date in UTC. The high and low are the highest and lowest
  10-minute averages, so a short peak between them can be missing.
- **`trace`.** A measured amount that prints as zero in your unit, for example 0.03 mm. It is in the total.
- **Values that are not validated yet.** RMI validates its values some days or weeks later. When a value in
  the section is not validated, it says so.
- **Zeros that cannot be right.** A blocked gauge can read 0 for days while it rains in the whole country,
  and RMI has marked such zeros as validated. When a station reads exactly 0 on 7 or more days in a row, and
  on at least 5 of them at least 9 other stations had 0.1 mm or more, the amounts of those days read
  `no value`. This is a limit of this project, not of RMI. It never adds an amount.
- **Recent days.** Yesterday's values are shown from 01:00 UTC on, today's never.
- **What is sent.** RMI receives two dates, and no coordinate or station: one request brings the values of
  the whole country, with 14 more days on each side. For raw coordinates in a box drawn around Belgium, the
  server looks the country up with Nominatim first.
- **Caching.** The station list is kept for 12 hours, or for 10 minutes when stations are missing from it.
  Values of a range that ended in the last 60 days are kept for 1 hour and older ones for 24 hours.
- **When it is absent.** As for Germany. Liège, Charleroi, Mons and Bastogne have no station near enough. See
  [Error handling](ERROR_HANDLING.md#belgian-station-history-section-failures).
- **Licence.** RMI's own terms: free use with the source named. The last line of the section is the credit.

**Measured station history (automatic, Czechia):** For a place in Czechia, the response ends with daily
values measured at stations of the Czech Hydrometeorological Institute (ČHMÚ, CHMI). The section needs no
parameter and no key. For example, the south of Prague from 15 to 26 December 2026, in metric units:

```
## Measured by CHMI stations (Czechia)

*High, low and precipitation: Praha, Libuš, 1.4 km from the point, elevation 302m.*

| Date | High | Low | Precip |
|---|---|---|---|
| 2026-12-15 | 8°C | 4°C | trace |
| 2026-12-16 | 9°C | 3°C | 0.0 mm |
| 2026-12-17 | 3°C | 1°C | 0.0 mm |
| 2026-12-18 | 3°C† | 0°C† | 0.0 mm |
| 2026-12-19 | 2°C | 0°C | 0.0 mm |
| 2026-12-20 | 3°C | 0°C | 10.1 mm |
| 2026-12-21 | 4°C | 1°C | 0.0 mm |
| 2026-12-22 | 3°C | 1°C | 0.0 mm |
| 2026-12-23 | 6°C | 2°C | 2.5 mm |
| 2026-12-24 | 8°C | 4°C | 2.8 mm |
| 2026-12-25 | 8°C | 4°C | 0.3 mm |
| 2026-12-26 | 10°C† | 5°C† | 0.0 mm |

**Totals:** precipitation 15.7 mm · warmest high 10°C† (Dec 26) · coldest low 0°C (Dec 20)

*High and low cover 20:00 UTC on the day before to 20:00 UTC on the date. Precipitation covers 06:00 UTC on the date to 06:00 UTC on the next day. These are not local calendar days. CHMI's files give only the two clock times; which day they belong to was checked against its 10-minute and hourly values of December 2026.*

*trace: precipitation too small to measure.*

*† estimated by CHMI, not measured. A total has the mark when at least one of its days was estimated.*

*Some of the stations belong to partners of the institute.*

*The figures above this section come from a model for a grid cell, so the two can differ.*

*Source: Czech Hydrometeorological Institute (ČHMÚ), CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). This server chose the stations and days and converted the units.*
```

It works like the German section above, with the same limits of 25 km and 200 m, rows, totals, units and
`no value`. These points are different:

- **Stations.** The server tries the nearest two stations that measure the high and low, and the nearest two
  that measure precipitation. The name, place and elevation are those of the days shown, from CHMI's list of
  all places of its stations.
- **Hours.** The high and low cover the 24 hours to 20:00 UTC on the date, and precipitation covers the 24
  hours from 06:00 UTC. CHMI's files give only these two clock times. This project checked which day they
  belong to against CHMI's own 10-minute and hourly values.
- **`†`.** CHMI estimated the value and did not measure it. A total or an extreme that uses such a value has
  the mark too. About one high in four at Prague-Libuš since 2015 is estimated. Values that CHMI marks as
  suspect or poor read `no value`.
- **`trace`.** There was precipitation, but too little to measure.
- **Recent days.** CHMI's values come one to two days late, so yesterday normally reads `no value`, and for
  some hours the day before can too.
- **Long ranges.** The values of this year are in one file for each month, those of earlier years in one file
  for each quantity. The server reads 8 files at most. A range that needs more, such as nine months of this
  year, has no section. When more than three months are needed, precipitation comes from the station of the
  high and low.
- **What is sent.** CHMI receives station numbers and months, and no coordinate. For raw coordinates in a box
  drawn around Czechia, the server looks the country up with Nominatim first.
- **Caching.** The lists are kept for 12 hours, or for 10 minutes when entries are missing from them. The
  files of the running and the last month are kept for 1 hour and older ones for 24 hours.
- **When it is absent.** As for Germany. See
  [Error handling](ERROR_HANDLING.md#czech-station-history-section-failures).
- **Licence.** The data is from CHMI under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The last
  line of the section is the credit.

**Measured station history (automatic, Finland):** For a place in Finland or Åland, the response ends with
daily values measured at stations of the Finnish Meteorological Institute (FMI). The section needs no
parameter and no key. For example, Helsinki from 19 to 27 December 2026, in metric units:

```
## Measured by FMI stations (Finland)

*High, low and precipitation: Helsinki Kaisaniemi, 0.7 km from the point, elevation 9m.*

| Date | High | Low | Precip |
|---|---|---|---|
| 2026-12-19 | 3°C | 1°C | 10.0 mm |
| 2026-12-20 | 5°C | 2°C | 1.1 mm |
| 2026-12-21 | 5°C | 3°C | 3.3 mm |
| 2026-12-22 | 6°C | 3°C | 0.8 mm |
| 2026-12-23 | 5°C | 3°C | 3.1 mm |
| 2026-12-24 | 5°C | 2°C | 0.5 mm |
| 2026-12-25 | 5°C | 4°C | 1.9 mm |
| 2026-12-26 | 6°C | 4°C | 0.7 mm |
| 2026-12-27 | 6°C | 3°C | 3.1 mm |

**Totals:** precipitation 24.5 mm · warmest high 6°C (Dec 22) · coldest low 1°C (Dec 19)

*High and low cover 18:00 UTC on the day before to 18:00 UTC on the date. Precipitation covers 06:00 UTC on the date to 06:00 UTC on the next day. These are not local calendar days.*

*The figures above this section come from a model for a grid cell, so the two can differ.*

*Source: Finnish Meteorological Institute, CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). This server chose the stations and days and converted the units.*
```

It works like the German section above, with the same limits of 25 km and 200 m, rows, totals, units and
`no value`. These points are different:

- **Stations.** The server tries the nearest four stations for the high and low, and the nearest four for
  precipitation. The name, place and elevation are those that FMI gives for the days shown. FMI does not
  answer for the numbers of many closed stations, so only stations that still work are used, also for old
  dates.
- **Precipitation.** Only from stations that measure temperature too. FMI's stations that measure only rain
  have the mark for "no precipitation" on some wet days as well. For the same reason a day with this mark
  and no temperature reads `no value`. Ivalo, for example, has no precipitation in its section, and in some years, such as 2010, many towns have none.
- **How far back.** To 1940 near Helsinki and Sodankylä. In the early 1960s most of the larger towns have a
  station; Jyväskylä, Lahti and Hämeenlinna, for example, do not.
- **Hours.** The high and low cover the 24 hours to 18:00 UTC on the date, and precipitation covers the 24
  hours from 06:00 UTC.
- **`trace`.** Less than 0.1 mm. FMI explains its marks for a trace and for a day with no precipitation on
  its present data. When the section shows such a day from before 1 July 1958, it says that this server
  could not check the marks for those dates.
- **Recent days.** Yesterday's precipitation arrives after 06:00 UTC. Until 12:00 UTC a missing value
  of yesterday does not count against the 80 %. Today's values are never shown.
- **What is sent.** FMI receives dates, station numbers and one fixed box around the country, and no
  coordinate of a place. For raw coordinates in that region, the server looks the country up with Nominatim
  first.
- **Caching.** The stations of a day are kept for 12 hours, or for 10 minutes when values of a recent day
  are still missing or an entry of the list cannot be read. Values of a range that ended in the last 60 days are kept for 1 hour and older ones for
  24 hours.
- **When it is absent.** As for Germany. See
  [Error handling](ERROR_HANDLING.md#finnish-station-history-section-failures).
- **Licence.** The data is from FMI under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The last
  line of the section is the credit.

**Measured station history (automatic, Denmark and Greenland):** For a place in Denmark or Greenland, the
response ends with daily values measured at stations of the Danish Meteorological Institute (DMI). The section
needs no parameter and no key. For example, Copenhagen from 20 to 29 December 2026, in metric units:

```
## Measured by DMI stations (Denmark)

*High and low: Landbohøjskolen, 1.8 km from the point, elevation 7m. Precipitation: Botanisk Have, 0.8 km from the point, elevation 14m.*

| Date | High | Low | Precip |
|---|---|---|---|
| 2026-12-20 | 6°C | 5°C | 11.5 mm |
| 2026-12-21 | 6°C | 5°C | 3.6 mm |
| 2026-12-22 | 6°C | 5°C | 0.1 mm |
| 2026-12-23 | 6°C | 5°C | no value |
| 2026-12-24 | 6°C | 5°C | 9.6 mm |
| 2026-12-25 | 8°C | 5°C | 0.9 mm |
| 2026-12-26 | 9°C | 7°C | 0.2 mm |
| 2026-12-27 | 8°C | 5°C | 1.0 mm |
| 2026-12-28 | 8°C | 5°C | 2.4 mm |
| 2026-12-29 | 7°C | 5°C | 0.2 mm |

**Totals:** precipitation 29.5 mm over 9 of 10 days · warmest high 9°C (Dec 26) · coldest low 5°C (Dec 21)

*High, low and precipitation cover the calendar day in Danish time.*

*DMI can replace a missing or wrong value with an estimate and does not mark it. So this section has only the days on which the station's own measurements for every hour give the same value. Another day has no value here.*

*The figures above this section come from a model for a grid cell, so the two can differ.*

*Source: Danish Meteorological Institute (DMI), CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). This server chose the stations and days, left out the values that it could not confirm and converted the units.*
```

It works like the German section above, with the same limits of 25 km and 200 m, rows, totals, units and
`no value`. These points are different:

- **Only confirmed values.** DMI replaces missing and wrong values with estimates and does not mark them. So
  the server also reads the station's hourly measurements. A daily value is shown only when they cover every
  hour of the day and give the same number. In the example, one hour is missing on 23 December.
- **Stations.** The server tries the nearest three stations for the high and low, and the nearest three for
  precipitation, with 15 requests at most. A day on which the high is below the low has neither value, and a
  station with too few days left gives way to the next one.
- **Hours.** In Denmark each value covers the calendar day in Danish time. In Greenland it covers 06:00 UTC on
  the date to 06:00 UTC on the next day. The section says which.
- **How far back.** To about 2011 in Denmark. In Greenland about 15 stations go back to 2006, with little
  precipitation before 2010.
- **`trace`.** Less than 0.1 mm.
- **Recent days.** Until 12:00 UTC a missing value of yesterday does not count against the 80 %. Today's
  values are never shown.
- **The Faroe Islands** have no section, because the hours of DMI's daily values there do not fit its own
  description. See [Coverage](COVERAGE.md#measured-values-in-denmark-and-greenland).
- **What is sent.** DMI receives dates and station numbers, and no coordinate. For raw coordinates in that
  region, the server looks the country up with Nominatim first.
- **Caching.** The station list is kept for 12 hours, or for 10 minutes when an entry of it cannot be read.
  Values of a range that ended in the last 60 days are kept for 1 hour and older ones for 24 hours.
- **When it is absent.** As for Germany. See
  [Error handling](ERROR_HANDLING.md#danish-station-history-section-failures).
- **Licence.** The data is from DMI under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The last
  line of the section is the credit.

**Measured station history (automatic, Slovenia):** For a place in Slovenia, the response ends with daily
values measured at stations of the Slovenian Environment Agency (ARSO). The section needs no parameter and no
key. For example, Ljubljana from 20 to 29 December 2026, in metric units:

```
## Measured by ARSO stations (Slovenia)

*High, low and precipitation: Ljubljana Bežigrad, 1.7 km from the point, elevation 299m.*

| Date | High | Low | Precip |
|---|---|---|---|
| 2026-12-20 | 14°C | 7°C | 19.7 mm |
| 2026-12-21 | 12°C | 7°C | 8.7 mm |
| 2026-12-22 | 8°C | 6°C | 6.4 mm |
| 2026-12-23 | 6°C | 3°C | 2.9 mm |
| 2026-12-24 | 4°C | 2°C | 0.0 mm |
| 2026-12-25 | 5°C | 2°C | 0.0 mm |
| 2026-12-26 | 7°C | 3°C | 0.3 mm |
| 2026-12-27 | 5°C | 3°C | 0.0 mm |
| 2026-12-28 | 8°C | 1°C | 0.3 mm |
| 2026-12-29 | no value | no value | no value |

**Totals:** precipitation 38.3 mm over 9 of 10 days · warmest high 14°C (Dec 20) over 9 of 10 days · coldest low 1°C (Dec 28) over 9 of 10 days

*High and low cover about 20:00 UTC on the day before to 20:00 UTC on the date. Precipitation covers 06:00 UTC on the day before to 06:00 UTC on the date. These are not local calendar days.*

*The figures above this section come from a model for a grid cell, so the two can differ.*

*Vir: Agencija Republike Slovenije za okolje (Slovenian Environment Agency, https://meteo.arso.gov.si/). This server chose the stations and days and converted the units.*
```

It works like the German section above, with the same limits of 25 km and 200 m, rows, totals, units and
`no value`. These points are different:

- **Stations.** The server tries the nearest four stations for the high and low, and the nearest four for
  precipitation. Where an observer's station and an automatic one stand at the same place, the observer's
  station comes first.
- **Hours.** The high and low cover the 24 hours to about 20:00 UTC on the date, and precipitation covers the
  24 hours to 06:00 UTC on the date.
- **How far back.** The eight larger towns that we tried, such as Celje, Kočevje and Murska Sobota, have values in
  July 1961. Ljubljana and Maribor have some for January 1955, and two stations that we tried had none for 1940.
- **`0.0 mm`.** ARSO has no mark for a trace, so this can also be an amount too small to measure.
- **Recent days.** The high and low of the last two days are usually still missing. A missing value of
  yesterday never counts against the 80 %. Some stations send their values only once a month.
- **What is sent.** ARSO receives dates and station numbers, and no coordinate. For raw coordinates in that
  region, the server looks the country up with Nominatim first.
- **Caching.** The station list is kept for 12 hours, or for 10 minutes when an entry of it cannot be read.
  Values of a range that ended in the last 60 days are kept for 1 hour and older ones for 24 hours. A long range can take ARSO several seconds, so a first call can have
  no section and the next one can have it.
- **When it is absent.** As for Germany. See
  [Error handling](ERROR_HANDLING.md#slovenian-station-history-section-failures).
- **Licence.** ARSO allows reuse with its credit, which is the last line of the section.

**Measured station history (automatic, Canada):** For a place in Canada, the response ends with daily
values measured at climate stations, from the archive of Environment and Climate Change Canada (ECCC). The
section needs no parameter and no key. For Toronto it looks like this:

```
## Measured at climate stations (Environment Canada)

*High, low and precipitation: TORONTO CITY, 1.6 km from the point, elevation 113m.*

| Date | High | Low | Precip |
|---|---|---|---|
| 2026-12-23 | 13°C | 7°C | 23.1 mm |
| 2026-12-24 | 15°C | -1°C | 1.6 mm |
| 2026-12-25 | 1°C | -2°C | 0.0 mm |

**Totals:** precipitation 24.7 mm · warmest high 15°C (Dec 24) · coldest low -2°C (Dec 25)

*High, low and precipitation cover 06:00 UTC on the date to 06:00 UTC on the next day, as ECCC states for stations that work around the clock. These are not local calendar days.*

*The figures above this section come from a model for a grid cell, so the two can differ.*

*Data Source: Environment and Climate Change Canada. Contains information licenced under the Data Server End-use Licence of Environment and Climate Change Canada. Licence: https://eccc-msc.github.io/open-data/en/licence/. This server chose the stations and days and converted the units.*
```

It works like the German section above, with the same limits of 25 km and 200 m, rows, totals, units and
`no value`. These points are different:

- **Where.** Close to the US border, as in Windsor, Sarnia, Niagara Falls and Sault Ste. Marie, plain coordinates
  give no section. A city name or a saved place with the country code `CA` does. See [Coverage](COVERAGE.md#measured-values-in-canada).
- **Stations.** The server tries the nearest four stations for the high and low, and the nearest four for
  precipitation. Automatic airport stations give no precipitation, because they can miss it.
- **Hours.** For automatic and airport stations, a day runs from 06:00 UTC on the date to 06:00 UTC on the next
  day. For other stations, the data does not give the hours, and the section says so. Days before 1 July 1961 had
  other hours, which the section names.
- **`trace`.** Less than 0.2 mm. It counts as zero in the total.
- **`no value` on a wet day.** ECCC marks some amounts as uncertain, and some as one sum for several days. They
  read `no value`, and a line counts them. The total leaves them out.
- **`†`.** ECCC estimated the value.
- **Recent days.** Yesterday (UTC) counts against the 80 % from 18:00 UTC on.
- **What is sent.** ECCC receives a station number and dates, and no coordinate. For raw coordinates away from
  the border, the server looks the country up with Nominatim first.
- **Caching.** The station list is kept for 12 hours, or for 10 minutes when an entry of it cannot be read.
  Values of a range that ended in the last 60 days are kept for 1 hour and older ones for 24 hours.
- **When it is absent.** As for Germany. See
  [Error handling](ERROR_HANDLING.md#canadian-station-history-section-failures).
- **Licence.** ECCC's Data Server End-use Licence. Its credit is the last line of the section.

**Measured station history (automatic, Estonia):** For a place in Estonia, the response ends with daily values
measured at stations of the Estonian Environment Agency (Keskkonnaagentuur). The section needs no parameter and no
key. For example, Tallinn from 25 to 29 December 2026, in metric units:

```
## Measured by Estonian Environment Agency stations (Estonia)

*High, low and precipitation: Tallinn-Harku, 9.6 km from the point, elevation 33m.*

| Date | High | Low | Precip |
|---|---|---|---|
| 2026-12-25 | 4°C | 3°C | 0.0 mm |
| 2026-12-26 | 6°C | 3°C | 2.5 mm |
| 2026-12-27 | 6°C | 2°C | 0.4 mm |
| 2026-12-28 | 5°C | 3°C | 0.7 mm |
| 2026-12-29 | 4°C | 2°C | 2.3 mm |

**Totals:** precipitation 5.9 mm · warmest high 6°C (Dec 27) · coldest low 2°C (Dec 29)

*Each value covers 18:00 UTC on the day before to 18:00 UTC on the date. These are not local calendar days.*

*The agency can still correct values of the last weeks, above all precipitation.*

*The figures above this section come from a model for a grid cell, so the two can differ.*

*Source: Estonian Environment Agency (Keskkonnaagentuur, https://keskkonnaandmed.envir.ee/), CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). This server chose the stations and days and converted the units.*
```

It works like the German section above, with the same limits of 25 km and 200 m, rows, totals, units and
`no value`. These points are different:

- **Stations.** The server tries the nearest three stations for the high and low, and the nearest three for
  precipitation. A station that moved 0.5 km or more within the range is left out.
- **How far back.** The range must start on 1 May 2009 or later. Precipitation covered other hours before that
  date. See [Coverage](COVERAGE.md#measured-values-in-estonia).
- **Corrected amounts.** When the agency has published two values for one day, the later one is shown. The line on
  corrections stands below the hours when a day of the last 62 days is shown.
- **`0.0 mm`.** The agency has no mark for a trace, so this can also be an amount too small to measure.
- **What is sent.** The agency receives station codes, years and months, and no coordinate. For raw coordinates in
  that region, the server looks the country up with Nominatim first.
- **Caching.** The station list is kept for 12 hours, or for 10 minutes when an entry of it cannot be read.
  Values of a range that ended in the last 60 days are kept for 1 hour, older ones for 24 hours, and an answer
  with no values for 10 minutes.
- **When it is absent.** As for Germany. See
  [Error handling](ERROR_HANDLING.md#estonian-station-history-section-failures).
- **Licence.** The data is from the Estonian Environment Agency under
  [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The last line of the section is the credit.

**Measured station history (automatic, Japan):** For a place in Japan, the response ends with daily values measured
at stations of the Japan Meteorological Agency (JMA). The section needs no parameter and no key. For example,
Sapporo from 26 to 30 December 2026, in metric units:

```
## Measured by JMA stations (Japan)

*High, low and precipitation: Sapporo (札幌), 2.2 km from the point, elevation 17m.*

| Date | High | Low | Precip |
|---|---|---|---|
| 2026-12-26 | -1°C | -10°C | 26.5 mm |
| 2026-12-27 | -5°C | -11°C | trace |
| 2026-12-28 | -2°C | -6°C | trace |
| 2026-12-29 | -1°C | -8°C | trace |
| 2026-12-30 | -4°C | -8°C | 4.0 mm |

**Totals:** precipitation 30.5 mm · warmest high -1°C (Dec 26) · coldest low -11°C (Dec 27)

*Each value covers 00:00 to 24:00 Japan time on the date.*

*trace: less than 0.5 mm.*

*The figures above this section come from a model for a grid cell, so the two can differ.*

*Source: Japan Meteorological Agency website (https://www.data.jma.go.jp/stats/etrn/index.php), Public Data License (Version 1.0). This server chose the stations and days and converted the units.*
```

It works like the German section above, with the same limits of 25 km and 200 m, rows, totals, units and
`no value`. These points are different:

- **Which dates.** Three calendar months at most up to yesterday, from 1 January 1991 at main stations and from 1 January 2010 at
  the others. A longer or older range has no section. See [Coverage](COVERAGE.md#measured-values-in-japan).
- **Yesterday** is yesterday in Japan. Its values are usually there from about 01:00 Japan time.
- **Stations.** The server tries the nearest two stations for the high and low, and the nearest two for
  precipitation. A station that moved 0.5 km or more within the range is left out.
- **`trace` and zero.** A main station has `trace` for less than 0.5 mm. The other stations write the same zero for
  that and for a dry day, and a line below the table says so.
- **`†`.** A small part of the day's readings is missing, and JMA uses the value as a normal one. When too many are
  missing, or the value is doubtful, it reads `no value`, and a line counts such days for precipitation.
- **What is sent.** JMA receives the numbers of a station and its area, a year and a month, and no coordinate. For
  raw coordinates near a Japanese station, the server looks the country up with Nominatim first.
- **Caching.** The page of a month that ended in the last 60 days, or still runs, is kept for 1 hour, an older one
  for 24 hours. The page of the running month is asked for again after midnight in Japan.
- **When it is absent.** As for Germany. See
  [Error handling](ERROR_HANDLING.md#japanese-station-history-section-failures).
- **Licence.** Public Data License (Version 1.0). The last line of the section is the credit.

**Measured rain in the last 24 hours (automatic, England):** When the range includes today or yesterday,
the response for a place in England ends with the rain measured at one rain gauge of the Environment
Agency. The figures above the section come from a model for a grid cell. The section needs no parameter
and no key. For example, Keswick, asked for early on 27 December 2026, in metric units:

```
## Measured rain nearby (Environment Agency, England)

- **24 hours to about 04:00 UTC on 27 December 2026:** 24.8 mm at rain gauge 593362, 2.0 km (1.3 mi) away
- **Readings:** 96 of 96 quarter-hours

*This is not the total for the dates asked for. This gauge measures rain over a rolling 24 hours. The model reports hourly values or daily summaries for a grid cell. The periods and amounts can differ. Rain can differ greatly over a few kilometres. A blocked or frozen gauge can read too low or zero, and snow is not measured well.*

*This uses Environment Agency rainfall data from the real-time data API (Beta). Open Government Licence v3.0.*
```

- **Which 24 hours.** The 24 hours end at the gauge's newest reading, not now, and they are not a calendar
  day. The section is the same for every range that includes today or yesterday, and it gives no rain for
  the other days of the range. Asked late in the evening for yesterday, it can hold almost only today's rain. The time is in UTC, whatever your time format is. It says "about", because the Agency does
  not say whether a reading's time is the start or the end of its quarter-hour. The newest reading must
  be at most 6 hours old.
- **Which gauge.** The gauges have a number and no name. The server tries the nearest three within 10 km,
  one after another, and shows the first that can be used. At least 87 of the 96 quarter-hours (90 %)
  must be there. One impossible value, below 0 or above 60 mm in a quarter-hour (this project's limit),
  refuses the whole gauge: in December 2026 one gauge sent 20,000,000 mm.
- **Missing quarter-hours.** They are never counted as dry. The total then reads `at least 9.4 mm`, and the
  count `94 of 96 quarter-hours. A missing one is not counted as dry`.
- **A total of 0.0 mm** is what the gauge sent, and the section never calls it dry: a blocked or frozen
  gauge can send zero.
- **Where.** The gauges are in England. A place in Wales or Scotland within 10 km of one can have the section;
  the distance is always stated.
- **What is sent.** The Agency receives no coordinate for this section. The server downloads the national list of rain
  gauges, picks the nearest ones itself, and asks for their readings by number. A point outside a box
  drawn around England makes no request, and neither does a place whose known country is not Great
  Britain. For raw coordinates, the server looks the country up with Nominatim, and only when a gauge is
  within 10 km.
- **Caching.** The list is kept for 24 hours and a gauge's readings for 15 minutes.
- **When it is absent.** The section is left out with no message when the range ends before yesterday at the place, when
  no gauge within 10 km can be used, when the Agency or the country lookup fails, or when the section is
  not ready within 6 seconds. There is no retry. In a slow hour the first call at a place can wait 6 seconds and
  have no section, and a call about half a minute later normally has it. **Its absence says nothing about the weather. It does
  not mean that it was dry.** See
  [Error handling](ERROR_HANDLING.md#english-rain-section-failures).
- **Licence.** The data is from the Environment Agency under the
  [Open Government Licence v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/).
  The last line of the section is the credit.

### 5. get_weather_summary
Get a combined weather overview for a location in a single call.

**Parameters:**
- `latitude` / `longitude` (required*): Coordinates (-90 to 90 / -180 to 180)
- `location_name` (optional): Name of a saved location — use instead of coordinates
- `city_name` (optional): Free-text place name to geocode — use instead of coordinates
- `include` (optional): Array of sections to include — any of `current`, `forecast`, `alerts`, `air_quality`, `lightning` (default: `["current", "forecast", "alerts"]`)
- `days` (optional): Forecast days when the forecast section is included (1-16, default: 7). The forecast section renders through `get_forecast`, so it inherits the same NOAA horizon disclosure: at a US point, a `days` above 7 shows NOAA's 7 days plus a line saying so. Open-Meteo accepts requests for up to 16 days. The list can end earlier when the model has no more values that this list shows, and a line says so
- `source` (optional): `auto` (default: NOAA in the US, Open-Meteo elsewhere), `noaa` or `openmeteo`. It applies to the current and forecast sections only. `metar` and any other value are refused before any request is made; use `get_current_conditions` for METAR. A forced `noaa` outside NOAA's coverage renders those two sections as unavailable, and the rest of the summary still renders
- `detail` (optional): `summary` (default here), `standard`, or `full`
- `units` (optional): "imperial" (default) or "metric", plus per-unit overrides — see [Units & Localization](#units--localization). A value that is not in the list is an error for the whole summary, before any request is made, whatever `include` holds

*Coordinates not required when `location_name` or `city_name` is provided. Precedence: coordinates > `location_name` > `city_name`.

The summary forwards only the parameters listed here. Sub-tool parameters such as `granularity`, `include_normals`, `include_solar`, `include_fire_weather`, `active_only` or `radius` are not forwarded, so the forecast section is always daily. For those options, call `get_forecast`, `get_current_conditions`, `get_air_quality`, `get_alerts` or `get_lightning_activity` directly.

**Description:**
Best for broad questions like "What's the weather like in Seattle?" or "Is it safe to hike today?". Aggregates several specialized tools for one location in a single response, resolving the location once so there is no repeated geocoding. The sections are fetched at the same time and shown in the order of `include`, so a source that does not answer does not take the time of the others. Sections that are unavailable for a location (e.g. alerts in a country not yet covered) are noted rather than failing the whole summary. For a single specific data product, call that specialized tool directly.

**Examples:**
```
"Give me a weather rundown for Bend, Oregon"
"What's the weather like at home, and is there any lightning?"  (include=["current","forecast","lightning"])
```

**Returns:**
- A `# Weather Summary` header with the resolved location and the included sections
- Each requested section's full output (current conditions, forecast, alerts, air quality, lightning), separated by rules. In the area of the European air quality model, the air-quality section can have the line for wildfire smoke in the PM10 (see [get_air_quality](#8-get_air_quality))
- A life-threatening alert banner above the `# Weather Summary` header, rendered once for the whole response rather than once per section, when the National Weather Service has one active for the point (the United States and its NWS-served territories — see [Life-threatening alert banner](#life-threatening-alert-banner))

### 6. search_location
Find coordinates for any location worldwide by name.

**Parameters:**
- `query` (required): Location name to search for (e.g., "Paris", "New York, NY", "Tokyo")
- `limit` (optional): Maximum number of results to return (1-50, default: 5). Larger values are clamped to 50, not rejected. A fractional value is truncated (`2.5` → `2`), not rejected

**Description:**
Converts location names to coordinates. Returns multiple matches with detailed metadata including coordinates, timezone, elevation, population, and administrative regions. Enables natural language weather queries by finding coordinates automatically.

**Examples:**
```
"Find coordinates for Paris"
"Search for Tokyo, Japan"
"Where is San Francisco, CA?"
```

**Returns:**
- Location name and full administrative hierarchy
- Latitude and longitude coordinates
- Timezone and elevation
- Population (when available)
- Country and region information
- The kind of place (`**Type:**`): a country, a state, a city and so on. For a Nominatim result it is OpenStreetMap's own word. When the source does not give the level of an administrative area, it reads `Administrative area`

### 7. check_service_status
Check whether NOAA and Open-Meteo answer, and how, plus cache performance.

**Parameters:** None

**Description:**
Checks whether the upstream weather APIs (NOAA and Open-Meteo) are reachable. **This is the tool to call after any weather tool returns an error** — the recovery pointer lives here, on the status tool itself, rather than repeated in every weather tool's description. It is also useful before a batch of requests. Note the scope: it checks NOAA and Open-Meteo, the two general-purpose providers; a failure in a specialist upstream (RainViewer, JMA, NIFC, FIRMS, NWPS, Blitzortung) is not diagnosable here, and the reply says which two services it checked and lists, by provider, the upstreams it does not check. Returns current status, helpful messages, links to official status pages, and cache statistics.

**Example:**
```
Check if the weather services are operational
```

**Returns:**
- Whether the NOAA API (forecasts & current conditions) answered, and with what HTTP status
- Whether the Open-Meteo API (the historical-archive host) answered, and with what HTTP status
- Cache statistics (hit rate, size, API call reduction)
- Status page links, and recommended actions: this machine's network when no response arrived, the upstream's status page and contacts when it answered with an error or an empty body
- Overall verdict for the two checked services, and the list of upstreams not checked; when neither service returned an HTTP response, the verdict points at the local network before the APIs

### 8. get_air_quality
Get comprehensive air quality data for any location worldwide.

**Parameters:**
- `latitude` (required*): Latitude coordinate (-90 to 90)
- `longitude` (required*): Longitude coordinate (-180 to 180)
- `location_name` (optional): Name of a saved location — use instead of coordinates
- `city_name` (optional): Free-text place name to geocode — use instead of coordinates
- `forecast` (optional): Include an hourly AQI forecast grouped by day (default: false)
- `forecast_days` (optional): Days of forecast when `forecast=true` (1-7, default: 5; 7 days / 168 hours is the model maximum)

*Coordinates not required when `location_name` or `city_name` is provided.

**Description:**
Provides current air quality conditions using the Open-Meteo Air Quality API with automatic AQI scale selection (US AQI for US locations, European EAQI elsewhere, Canada included; see **Primary scale** below). Includes health recommendations, pollutant concentrations, and UV index. With `forecast=true`, the full forecast range is shown grouped by calendar day — each day gets a dated header with its peak AQI **and peak UV index** (e.g. `— peak US AQI 63 (Moderate) · UV 10 (Very High)`), plus 6-hour period ranges labeled by the period's peak AQI category. A period with hours that have no value says so: `US AQI 40 (Good); 5 of 6 hours missing`, or `not known (hours missing)` when it has none, and the closing line counts only the hours that have a value. The forecast starts at the current local hour, by the clock of the computer that the server runs on, also when a stored answer is used again in a later hour; the reading above it keeps its own time. The hours are on the clock of the place, also after a clock change inside the forecast. Ranges print whole hours, so in a place with a part-hour UTC offset `5 PM` can stand for the value of 5:30 PM. Days with no UV data omit the UV clause. When the UV data of a day is incomplete (it ends before the sun has set, which is common on the last day, or it has a gap), a peak below 3 is not shown, because the missing hours can be much stronger: the heading says `UV not known (data incomplete)`. A peak of 3 or more stays, as `UV 8 (Very High) or higher (data incomplete)`. The AQI and UV categories are keyed on the figures **as displayed** — the rounded AQI and the one-decimal UV index the report prints — so a number and the category beside it can never disagree.

**The source of the values.** The indexes, the UV index, the pollutants and the European pollen are values of the CAMS models (Copernicus Atmosphere Monitoring Service), read from Open-Meteo. They are not measurements. The line `**Modelled Values For:**` gives their time, and the line below it names the source. A section from another source, such as the measured AQHI in Canada or the PSI in Singapore, names its own.

**Hours of strong sun.** With `forecast=true`, each day whose UV index reaches 3 has a line directly under its heading that gives the hours:

```
### Wednesday, Dec 23 — peak EU AQI 14 (Good) · UV 9 (Very High)

- **UV 3 or higher:** 9 AM through 2 PM, and 4 PM through 5 PM
```

- **An hour counts on its rounded value,** the same rounding as in the day heading. An hour at 2.75 counts as 3, and an hour at 2.3 does not. A day headed `UV 3` or more always has the line, and a day headed `UV 2` or less never has it.
- **"Through" includes the last hour named.** When the UV drops below 3 and rises again, each stretch is listed separately, as above. A stretch of one hour is that hour alone, such as `2 PM`.
- **`hours not known (the UV data for this day is incomplete)`** replaces the hours when the day has a gap in its UV data, or when the data stops before the UV has fallen to 0 in the afternoon. The hours that remain could make the strong sun look shorter than it is. This is common on the last day, where the model's data often ends partway through. Hours left out of the forecast because the AQI data ended count as missing too. When the data stops after the UV has reached 0, the hours are given as usual. If the forecast itself lacks hours, or an hour has an unreadable time, a line at the top says `Hours are missing from this forecast, so a peak below can be too low.` The hours that came and have not ended are still shown. Every AQI peak then reads `or higher`, and so does a UV peak of 3 or more, with `hours not known` below it. A lower UV peak reads `UV not known (data incomplete)`.
- **The first day starts at the current hour,** as its AQI periods do, so earlier hours of strong sun are not listed.
- **The clock** of the UV hours and of the 6-hour periods follows the server's 12-hour or 24-hour setting: `6 PM – 11 PM` or `18:00 – 23:00`. In places with a part-hour offset the 24-hour text has the minutes, such as `18:45 – 23:45` in Nepal; the 12-hour text gives the hour only.
- **The hours are model values** from the CAMS air quality forecast, one per hour. The UV index in `get_forecast` comes from another model and can differ. A footnote under the forecast says so whenever a UV line is shown.

There is no parameter for this. `get_weather_summary` does not show it.

A forecast that is reused after local midnight leaves out the day that has ended. If that is fewer days than requested, the answer says how many it covers. When no day is left (`forecast_days: 1`), Open-Meteo is asked again. The current conditions above the forecast can still be from before midnight; they carry their own observation time.

**Primary scale.** The primary index is the US AQI for a point inside boxes drawn around the US and its territories (all of Alaska with the Aleutians, Hawaii, Puerto Rico, the US Virgin Islands, Guam, the Northern Mariana Islands and American Samoa), and the European EAQI everywhere else, Canada included. The other scale's value, when Open-Meteo returns one, follows on a secondary line, and the forecast's day and period lines name the primary scale (`US AQI` or `EU AQI`). When the point's own scale has no current value and the other scale has one, the other scale is shown as the primary index, under a one-line note naming both (`*The European AQI was not available for this point; the US AQI is shown.*`), and the secondary line is left out. The forecast follows the same rule for a whole response, from European to US only: an EAQI point whose European forecast series is empty uses the US series, and a US point whose US series is empty shows no forecast. When the forecast's scale differs from the scale of the block above it, one note under the forecast heading says which part fell back: `*The European AQI forecast was not available for this point; the forecast is on the US AQI.*`, or, when the block fell back and the forecast did not, `*The forecast is on the European AQI, this point's own scale.*` (or the US AQI). Three of the US boxes overlap a box drawn around Canada: about 41.6°N to 49°N across the contiguous US, the Northwest Angle of Minnesota (about 49.15°N to 49.39°N), and southeast Alaska with the neighbouring Yukon and British Columbia. Inside that overlap the point's country decides:

- A country of `ca` gives the EAQI, as the rest of Canada has. Toronto, Montréal, Ottawa, Victoria and Whitehorse read the EAQI.
- Any other country keeps the US AQI. Seattle reads the US AQI.
- A saved or geocoded location uses its stored country code. When the location supplies no country code (coordinates, or a saved or geocoded place without one), the coordinates, rounded to 4 decimal places, go to Nominatim's reverse lookup. The answer is cached, so with caching on (the default) a point that also needs the AQHI country check below makes one lookup, not two.
- If the lookup fails, finds no country, or has not answered within 6 seconds, the point keeps the US AQI. The lookup runs at the same time as the air-quality request, and a failure never fails the call.

A point outside the overlap makes no lookup for the scale. In `get_weather_summary`, the air-quality section uses only the country that its location already carries (a saved or geocoded place). A point given there by coordinates makes no lookup and keeps the box's scale, so Toronto by coordinates reads the US AQI in the summary.

**Main pollutant.** Under the primary index's category, a `**Main pollutant:**` line names the pollutant whose own sub-index sets the index (for example `**Main pollutant:** PM2.5`), on the scale the block shows. When two or more pollutants tie, all are named, in the order PM2.5, PM10, nitrogen dioxide, ozone, sulphur dioxide and (US scale only) carbon monoxide. The line is left out when any of that scale's sub-indices is missing, because the missing one could be the pollutant that sets the index, and when none of them equals the displayed index. Its absence says nothing about the air. The secondary line for the other scale has no main pollutant. The line also appears in the `get_weather_summary` air-quality section.

**Pollen — three states.** Pollen rides the CAMS *European* model on the same Open-Meteo endpoint, so it has exactly three behaviors:

1. **European locations (keyless):** current levels for six species (alder, birch, grass, mugwort, olive, ragweed) in grains/m³, shown automatically. No key needed, and this path never contacts Google.
2. **Elsewhere, with an optional `GOOGLE_POLLEN_API_KEY`:** a grass/tree/weed **Universal Pollen Index** (0–5) with category labels and an in-season plant list, from Google's Pollen API (65+ countries, including the US). The section carries the attribution line `Source: Includes pollen data from Google`, which Google's API terms require to appear with the data. Only types actually carrying an index render — Google omits the index entirely for out-of-season types. An answer is kept for six hours at most and never past midnight at the place. See [GOOGLE_POLLEN_KEY_SETUP.md](./GOOGLE_POLLEN_KEY_SETUP.md).
3. **Elsewhere, without that key:** no pollen section renders.

The Google fallback fires only when *every* CAMS species comes back empty, so partial European coverage keeps the richer keyless data. It is garnish, never contract: a quota error, timeout, or uncovered country degrades silently to no section and never fails the air-quality call. The one exception is a **rejected key**, which adds a single note (`*Note: GOOGLE_POLLEN_API_KEY was rejected; global pollen data is unavailable.*`) so a misconfiguration isn't hidden forever.

**Wildfire smoke in PM10 (Europe).** Where the CAMS model for Europe gives an amount, the answer has one line directly below the PM10 line. Near Ourense, Spain, on 15 August 2025 it would have read:

```
- **PM10 (Coarse Particulate Matter):** 96 μg/m³
- **Wildfire smoke in this PM10:** 81 μg/m³ (CAMS model for Europe, not a measurement)
```

It is the part of the PM10 above it that comes from wildfires, for the same hour. It is modelled for a grid cell of about 11 km, not measured, and it has no category and no advice. There is no parameter, no key and no extra request: the value comes with the main air-quality answer, and is asked for only for points in and around the model's area (about 30°N to 72°N, 25°W to 45°E). That area is wider than Europe: it also covers Turkey, the north of Africa and part of the Middle East. There is no smoke forecast for the next days.

The line appears only when the amount is above 0 as displayed and not more than the PM10. **A missing line does not mean that there is no smoke.** The model can miss a fire, and the line is also missing when the model has no value for the point. `get_weather_summary` shows the line in its air-quality section.

**Canada (ECCC AQHI):** near a Canadian Air Quality Health Index community, the answer gains a `## Air Quality Health Index (Canada)` section from Environment and Climate Change Canada. It sits after the primary AQI block and before the UV index. There is no parameter: it is automatic, and the `forecast` flag does not affect it.

The section is picked in three steps, and each step that fails means no section:

1. The point must be inside a box drawn around Canada. Outside it, no ECCC request is made, and no country lookup is made for the AQHI section. The same holds for a saved or geocoded place that is known to be in another country.
2. An AQHI community must be within 25 km of the point, measured over ECCC's whole community list. If none is, no country lookup is made for the AQHI section (Banff, about 107 km from the nearest community, gets no section).
3. The place's country must be `ca`. A saved or geocoded location's country code is used as is; otherwise the coordinates go to Nominatim's reverse lookup. A US point near the border, such as Detroit beside Windsor, gets no section. A failed lookup also gets no section.

ECCC is sent the community's id only, never a coordinate. The section shows:

- The community name and its distance from the point, in the configured distance unit.
- The latest observed AQHI, with its category and local observation time. Some communities, in Québec and parts of the North, publish forecasts but no observations; they show `**Observed:** no observation is published for this community.` An observation more than 3 hours old is not shown as current: the line reads `the latest observation, from <time>, is more than 3 hours old.`
- ECCC's latest public period forecast (for example Tonight, Tomorrow, Tomorrow Night, Day 3), with each period's date, the issue time, and `amended` when ECCC amended it. A forecast issued more than 24 hours ago is not shown, because its period labels count from the issue time: the line reads `the latest forecast, issued <time>, is more than 24 hours old.` From local midnight until ECCC's next issue (about 6 AM), `Tomorrow` in the last forecast is today. The issue line then says so after the issue time: `; the day names count from Fri Dec 25, and today is Sat Dec 26`. ECCC's names and the dates beside them stay as they are.
- ECCC's special note for the observation, when it publishes one.
- A part that failed reads `not available.`, and the other part still renders.

Values are rounded to a whole number, and the category comes from the number shown: 1-3 Low, 4-6 Moderate, 7-10 High, above 10 shown as `10+` and Very High Health Risk. Times are in the point's local zone, with its abbreviation where one exists (Whitehorse shows `GMT-7`).

The AQHI is a different scale from the AQI above it, and it is computed from monitoring stations rather than a model, so the two can disagree. The section says so in one line, then ends with the source and the licence line ECCC's terms require, verbatim:

```
*Source: Environment and Climate Change Canada, Air Quality Health Index.*

Contains information licenced under the Data Server End-use Licence of Environment and Climate Change Canada.
```

The section is garnish and a positive assertion only. **Its absence says nothing about the air quality.** It is left out when neither part has anything to show, when the community list or the country lookup fails, or when it has not finished within 6 seconds. It runs at the same time as the main air-quality request. A failure is not retried, never fails the call and never makes it an error result. `get_weather_summary` does not show the AQHI section.

**Singapore (NEA PSI and PM2.5):** for a place in Singapore, the answer gains a `## Air Quality Measured in Singapore (NEA)` section from Singapore's National Environment Agency (NEA). It sits after the primary AQI block and before the UV index. There is no parameter: it is automatic, and the `forecast` flag does not affect it.

```
## Air Quality Measured in Singapore (NEA)

| Region | 24-hour PSI | 1-hour PM2.5 |
|---|---|---|
| North | 31 (Good) | 6 μg/m³ |
| South | 33 (Good) | 9 μg/m³ |
| East | 34 (Good) | 9 μg/m³ |
| West | 38 (Good) | 9 μg/m³ |
| Central | 40 (Good) | 6 μg/m³ |

- **24-hour PSI:** covers the 24 hours to 12:00 PM, Singapore time (44 minutes ago)
- **1-hour PM2.5:** one-hour average, stamped 12:00 PM, Singapore time (44 minutes ago)
```

A note and the licence line follow. How to read it:

- **The two values cover different periods.** The Pollutant Standards Index (PSI) covers 24 hours and the PM2.5 covers one hour, so they can disagree when the air changes quickly.
- **All five regions are shown, and none is chosen for your point.** NEA publishes a value per region, not per station or address. The positions in its files are places for a map label, so the nearest one is not always the right region. The note links NEA's own list of towns.
- **The PSI is not an AQI.** It is Singapore's own index, so do not compare it with the US or European AQI in the same answer. The word beside it is NEA's: 0-50 Good, 51-100 Moderate, 101-200 Unhealthy, 201-300 Very unhealthy, above 300 Hazardous. It is chosen from the whole number shown. The one-hour PM2.5 has no word.
- **A region with no usable value reads `not published`.** If one of the two files cannot be used, its column and its time line are left out.
- **Readings more than 2 hours old are not shown.** Times are Singapore time and follow the server's 12-hour or 24-hour setting. A good file is cached for 5 minutes.

The server downloads two national files from data.gov.sg and sends no coordinate. A point outside a box drawn around Singapore makes no request, and neither does a place whose known country is not Singapore. The place's country must be `sg`: a saved or geocoded location's country code is used as is; otherwise the coordinates go to Nominatim's reverse lookup, and only when a file has something to show. Johor Bahru, inside the box, gets no section.

The section is garnish and a positive assertion only. **Its absence says nothing about the air quality.** It is left out when neither file has anything to show, when the country lookup fails, or when it has not finished within 6 seconds. A failure is not retried, never fails the call and never makes it an error result. `get_weather_summary` does not show the section. It ends with the licence line for the [Singapore Open Data Licence 1.0](https://data.gov.sg/open-data-licence).

**United States (NOAA smoke forecast):** when NOAA's model expects smoke from fires near the ground, the answer gains a `## Smoke Forecast Near the Ground (NOAA model)` section. It sits after the primary AQI block and before the UV index. There is no parameter: it is automatic, and the `forecast` flag does not affect it. The answer for Sabine Pass, Texas, at 12:50 AM on December 26, 2026:

```
## Smoke Forecast Near the Ground (NOAA model)

- **Now:** under 5 μg/m³
- **Sat, Dec 26:** highest about 12 μg/m³, around 3 PM
- **Sun, Dec 27:** highest about 10 μg/m³, around 5 PM

*Smoke from fires only, about 8 m above the ground, from the run of NOAA's RAP weather model of Dec 25, 9 PM. This is a forecast, not a measurement, and not an air quality index. Each amount is the state at the time given, not an average over the hour or the day. Amounts can be wrong by a factor of two or more. A fire that started or grew after this run is not in it, and the model can miss a fire, so a low amount does not mean clean air. Any PM2.5 value below is from another model (CAMS), counts all fine particles, and can disagree. Measured smoke: fire.airnow.gov. Source: NOAA/National Weather Service.*
```

How to read it:

- **It is a model forecast, not a measurement.** The source is one run of NOAA's RAP weather model, published by the National Weather Service: smoke from fires, wild or planned, about 8 m above the ground, one value an hour for about two days. Each value is the state at that hour, not an average: the name of the service still says `1hr_avg`, but NOAA's notice SCN 22-42 says that the RAP values are instantaneous. The model can miss a fire, and a fire that started or grew after the run is not in it.
- **5 μg/m³ is this project's own limit.** The section appears when the running hour, or the highest hour of a listed day, reaches 5 as displayed. An amount below that reads `under 5 μg/m³`. There is no category, no air quality index and no advice.
- **Now** is the running hour. `not known` means that the model run has no value for it.
- **Days** are dates of the place, three at most. Each line gives the highest hour still to come. A date with fewer than 6 hours left in the data is listed only when it reaches 5. A date with a missing hour reads `not known (hours missing)`. When the data end before 11 PM, the last date says so: `(forecast ends at 6 PM)`.
- **A run more than 30 hours old is not shown.** The note names the time of the run. Times follow the server's 12-hour or 24-hour setting.
- **It can disagree with the PM2.5 in the same answer.** That one is from another model (CAMS) and counts all fine particles.

The server sends the point, rounded to 2 decimal places, to NOAA's map service: one request, and a good answer is kept for an hour. Only a point inside boxes drawn around the contiguous US, Alaska and Hawaii is asked for, and never a place whose known country is not the US. Raw coordinates in the south of Canada or the north of Mexico lie inside a box and can get the section, because the model covers them too.

The section is garnish. **Its absence says nothing about the air, and it does not mean clean air.** It is left out when the amounts are under the limit, outside the model's area, when the run is too old, and when the request fails or has not finished within 6 seconds. The answer does not say which. It runs at the same time as the main request and can make an answer one to two seconds longer. A failure is not retried, never fails the call and never makes it an error result. `get_weather_summary` does not show the section.

**Examples:**
```
"What's the air quality in Los Angeles?"
"Check pollution levels in Beijing"
"Get air quality forecast for Paris for the next 5 days"
```

**Returns:**
- Air Quality Index (AQI) with appropriate scale (US or European)
- Health risk category and recommendations
- Pollutant concentrations (PM2.5, PM10, O₃, NO₂, SO₂, CO, NH₃)
- In the area of the European model: the part of the PM10 that comes from wildfire smoke, when the model gives an amount (no line does not mean no smoke)
- UV Index with sun protection guidance
- Pollen — CAMS species in grains/m³ for Europe, or a Universal Pollen Index elsewhere when `GOOGLE_POLLEN_API_KEY` is set
- Near a Canadian AQHI community: ECCC's observed AQHI and its period forecast, in its own section
- In Singapore: NEA's 24-hour PSI and one-hour PM2.5 for its five regions, in their own section
- In the contiguous US, Alaska and Hawaii: NOAA's model forecast of smoke near the ground, in its own section, from 5 μg/m³ (no section does not mean clean air)
- Activity recommendations for sensitive groups
- Optional 5-day hourly forecast

### 9. get_marine_conditions
Get marine weather conditions including wave height, swell, ocean currents, and sea state with automatic source selection for Great Lakes and coastal bays.

**Parameters:**
- `latitude` (required*): Latitude coordinate (-90 to 90)
- `longitude` (required*): Longitude coordinate (-180 to 180)
- `location_name` (optional): Name of a saved location — use instead of coordinates
- `city_name` (optional): Free-text place name to geocode — use instead of coordinates
- `forecast` (optional): Include daily marine forecast (default: false). Where NOAA answers (the Great Lakes and some US bays), there is none, and a note says so. The first three days also show the range of wave heights for each 6 hours — see **Waves through the day** below
- `forecast_days` (optional): Number of forecast days when `forecast=true` (1-16, default: 5). The marine model typically provides ~10 days of data — trailing days without data are omitted with a note.

*Coordinates not required when `location_name` or `city_name` is provided.

**Description:**
Provides comprehensive marine weather data with intelligent dual-source support:
- **Great Lakes & Coastal Bays**: Automatically uses NOAA gridpoint data for all 5 Great Lakes (Superior, Michigan, Huron, Erie, Ontario) and major US coastal bays (Chesapeake Bay, San Francisco Bay, Tampa Bay, Puget Sound, Lake Okeechobee). Provides wave height, wave period, wave direction, and wind conditions — the forecast grid's values for the interval that contains the request time. NOAA answers only where the gridpoint carries a wave forecast. Where it does not, the Open-Meteo model answers instead. This is the case for land points inside these regions, and on 2026-11-25 it was the case for all of San Francisco Bay. NOAA fills an unforecast wave series with zeros, so an all-zero height series is treated as no forecast, not as a calm sea. The period reads `Primary Wave Period`, the NWS's own name for it: it is the period of the main waves, off the coast mostly the swell, while the height is that of all waves together. The average period of all waves is often much shorter. The line `… the nearest covered water body, which may be distant from the requested point` stands only when the NWS does not say that the point itself is on the water. The name of the water comes from a box drawn around it, so a point at sea just outside the Golden Gate still reads `San Francisco Bay`.
- **Ocean Coverage**: Uses Open-Meteo Marine API for global ocean coverage, including significant wave height categorised on WMO Code Table 3700 (the Douglas sea scale), using the code table's own terms, wind waves vs swell separation, wave period/direction, ocean currents, and a safety line that is judged on wave height only.
- **Automatic Selection**: Intelligent geographic detection automatically selects the best data source with zero configuration required.
- **Rip current risk**: At some US beaches, the report shows the daily rip current risk in the words of the National Weather Service, above the sea state. No line is not a low risk. See below.
- **Observed tides, water levels and buoys**: Near US coasts and the Great Lakes, the report ends with an observed-water section from NOAA CO-OPS (Tides & Currents) and the NOAA National Data Buoy Center (NDBC). Near some Australian coasts, the same section shows the nearest wave buoy with a recent reading (IMOS/AODN). See below.
- **Modelled tide and sea temperature**: Worldwide, the report then ends with a modelled section from Open-Meteo Marine: the sea surface temperature and the next 48 hours of high and low tide as hour windows. See below.

An Open-Meteo daily forecast that is reused after local midnight leaves out the day that has ended. If that is fewer days than requested, the answer says how many it covers. When no day is left (`forecast_days: 1`), Open-Meteo is asked again. The current conditions above the forecast can still be from before midnight; they carry their own observation time.

**Important:** Data has limited accuracy in coastal areas and is NOT suitable for coastal navigation — always consult official marine forecasts.

**Waves through the day (automatic):**

With `forecast=true`, each of the first three forecast days also shows the lowest and highest modelled wave height for each 6 hours of the day, in the local time of the place. `12 AM – 5 AM` covers the six hourly values from midnight to 5 AM; it reads `00:00 – 05:00` when the server's clock setting is 24-hour. In places with a part-hour UTC offset, and after a clock change in the range, the 6-hour wave ranges can be up to one hour off. There is no parameter. When both ends of a range round to the same number, that unit shows one value, such as `1.1m (3.5–3.7ft)`. One day from off Sydney Heads, captured 2026-12-21:

```
**Thu, Dec 24:**
  - Max Wave Height: 3.9m (12.7ft) (Rough)
  - Wave Direction: SE (137°)
  - Max Wave Period: 8.9s
  - Swell Height: 1.3m (4.3ft)
  - Swell Direction: ENE (70°)
  - Wave height through the day:
    - 12 AM – 5 AM: 1.1–1.3m (3.7–4.3ft)
    - 6 AM – 11 AM: 1.0–1.1m (3.4–3.6ft)
    - 12 PM – 5 PM: 1.4–3.0m (4.5–9.7ft)
    - 6 PM – 11 PM: 3.1–3.9m (10.2–12.7ft)
```

- **Today's list starts at midnight,** as the day's maximum does, so it can include hours that have already passed.
- **A block with any missing hour reads `not known (hours missing)`.** A range from only some of the hours could read lower than the sea will be. When no block of a day is complete, the day has no list. So a day can show a maximum and no ranges at all.
- **The ranges are modelled wave height only.** One note after the last list says so: `*These ranges are modelled wave height only. They leave out wind, currents, tide and weather, and single waves can be about twice the height shown. The lowest range is the lowest modelled waves, not a statement that the sea is safe.*`
- **The tool gives no advice on when to go out.** It does not pick a time, and a low range does not mean that the sea is safe.

Later days show the daily lines only. When NOAA answers for the Great Lakes or a US coastal bay, the report has no daily forecast, so it has no ranges either.

**Rip current risk at US beaches (automatic):**

At a US beach, the report can show the rip current risk that the National Weather Service (NWS) publishes for each day. There is no parameter, no key is needed, and it does not depend on `forecast`. The block stands near the top, above the sea-state lines. From Miami Beach (25.7907, -80.1300), captured 2026-12-21:

```
**NWS headline when issued:** HIGH RIP CURRENT RISK IN EFFECT FROM THIS EVENING THROUGH WEDNESDAY EVENING

**Rip current risk (NWS Miami, FLZ173):** Monday: High. Tuesday: High.

*Issued Dec 21, 2026, 3:11 AM EST for beaches of the zone, not for one beach. Words such as today or this evening in the headline count from that time. Low does not mean safe: rip currents can still occur, above all near jetties, piers and reefs. A day not listed does not mean low risk. Check the flags and ask the lifeguards. For statements in force use get_alerts.*
```

**No line is not a low risk.** The tool repeats what the NWS wrote when it can find and read it. When it cannot, it prints nothing and gives no reason.

How to read the block:

- **The word is the NWS's own:** `Low`, `Moderate` or `High`. The tool adds no rating or advice on swimming. **Low is not safe.**
- **It is for a forecast zone, not for one beach.** The zone code, such as `FLZ173`, is in the line. Where the NWS gives a word for each part of a zone, each part is shown. On Nantucket on 2026-12-21 the line read `Monday: East Coast High, South Coast High.`
- **The days are named, counted from the issue date** in the local time of the place, and go no further than two days after it. A day that has ended is left out.
- **A day not listed is not a low risk.** An afternoon text can start with tomorrow: the San Juan text issued on Monday 2026-12-21 at 3:59 PM gave Tuesday and Wednesday only. A day under a holiday name, such as `CHRISTMAS DAY`, is not read, so that day can be missing. A day whose word cannot be read with certainty is left out too.
- **The headline is the NWS's own, word for word.** It shows only when the text has one about rip currents. Its time words, such as *this evening*, count from the issue time, not from now. The headline and the day words can differ: the headline can say High where no day does. Read both.
- **The `Safety:` line below it is about waves only, and says so.** For 0.6 m waves it reads `**Safety:** Small waves. Judged on wave height only, not on wind, currents, rip currents or storms.` Small waves and a High rip current risk can stand in one answer, as at Miami Beach on 2026-12-21. Read the risk, not the waves.

**At the water's edge, the block can be missing.** The NWS counts some points on the sand as sea, and a point at sea has no beach zone. At Cocoa Beach on 2026-12-21, a point on the sand showed nothing, and a point about 500 m inland showed `Monday: High`. If a beach shows no block, ask again with the name of the town or with a point a little inland.

Other reasons for no block:

- **The NWS office publishes no surf zone forecast.** On 2026-12-21 only 18 offices had one. Beaches of other offices show nothing, for example Galveston, Key West, Tybee Island, Myrtle Beach, Virginia Beach and Ocean City (Maryland) on that day.
- **The office's forecast has no risk word.** Of those 18 offices, 13 gave the word: Boston, Brownsville, Corpus Christi, Guam, Jacksonville, Los Angeles, Melbourne (Florida), Miami, Mobile, San Diego, San Juan, Tallahassee and Tampa Bay. The other five gave none: Honolulu, Eureka, the San Francisco Bay Area, Medford and Portland. So there is no block in Hawaii, northern and central California or the Pacific Northwest.
- **The zone is not in the forecast, or has no word in it.** On that day, this was the case for Santa Monica and for the coast of San Luis Obispo County, both in the area of the Los Angeles office.
- **The text is too old, or cannot be read with certainty.** A forecast past its own expiry, or issued more than 30 hours ago, is not used.
- **The request failed or was too slow.** See [Marine Rip Current Risk](ERROR_HANDLING.md#marine-rip-current-risk).

The source is the surf zone forecast (`SRF`) of the local NWS office. The text is cached for 5 minutes. `get_weather_summary` does not show the block. For a rip current statement in force, use `get_alerts`.

**Observed tides, water levels and buoys (automatic):**

There is no parameter. The section comes after the marine report on both source paths, under the heading `## 🌊 Observed Water Levels, Tides and Buoys`. Its first line says the data is observed and preliminary, and not for navigation. It has up to five parts, always in this order: tide predictions, water level, water temperature, buoy, Australian wave buoy. The first four come from NOAA.

- **`### Tide predictions`**: the nearest CO-OPS tide-prediction station within 25 km. It lists the predicted high and low tides over the next 48 hours, in the point's local time, in feet and metres above MLLW (mean lower low water). The Great Lakes have no tide predictions, so a Great Lakes point gets no tide part.
- **`### Water level now`**: the nearest CO-OPS water-level station within 25 km. It shows the newest reading, its time and its age. The datum is MLLW, or LWD (low water datum) for a Great Lakes station. A preliminary reading says `(preliminary, not quality-controlled)`. A reading older than 3 hours is not shown, and neither is one when the station has two different heights at its newest time.
- **`### Water temperature`**: the nearest CO-OPS station within 25 km whose water-temperature sensor is active. CO-OPS lists the state of each sensor. A station whose sensor CO-OPS marks inactive, or which lists no water-temperature sensor, is skipped, and the next nearest station is used. A station whose sensor state cannot be read is kept. The part shows the station, the newest reading in °F and °C (for example `**Water temperature:** 81.1°F (27.3°C)`), its time and its age. Only the newest reading counts. It is not shown when it is older than 3 hours, more than 5 minutes in the future, outside −5 to 50 °C, or flagged by CO-OPS (any quality flag that is not `0`), nor when two readings share the newest time and differ or include a flagged one. An older reading is never shown in its place. The part makes one request, and no farther station is tried.
- **`### Buoy observation`**: the nearest NDBC station within 50 km whose latest observation is no more than 3 hours old and carries a wave height, a wind speed, a water temperature or a pressure. A fresh station farther away wins over a stale one nearer. The part shows only what the station published: waves, wind, water and air temperature, sea-level pressure. A calm (direction 0 with speed 0) reads `calm`.
- **`### Wave buoy (Australia)`**: the nearest Australian wave buoy within 50 km whose newest reading has a usable wave height and is no more than 6 hours old. The data comes from the Australian Ocean Data Network (AODN), which collates the readings of several buoy operators, among them the Integrated Marine Observing System (IMOS). The part shows the station, the operator, the time and age of the reading, and the significant wave height with the peak period and direction where the buoy publishes them. For example, at Sydney on 2026-12-12:

  ```
  ### Wave buoy (Australia)
  - **Station:** Sydney, 20.6 km (12.8 mi) NE of this point
  - **Operator:** Manly Hydraulics Laboratory -NSW Department of Planning, Industry and Environment
  - **Observed:** Dec 13, 2026, 5:00 AM GMT+11 (2.9 hours ago)
  - **Waves:** height 1.1m (3.6ft), peak period 12.1s, from SSE (168°)
  ```

Notes on the Australian part:

- **It is one buoy's reading, not the sea state at your point.** The buoy may sit in different water, for example inside a bay or across a headland. The data is not quality controlled. Both limits are printed under the reading.
- **Age.** The feed refreshes hourly, and a reading is usually half an hour to three hours old. A reading over 3 hours old is marked `stale, older than 3 hours`. It is normal to see that mark for part of an hour. A reading over 6 hours old is not shown.
- **Only a buoy's newest reading counts.** If that reading is too old, more than 5 minutes in the future, or has no usable wave height, the buoy is passed over for the next nearest one. An older reading is never shown in its place.
- **Period and direction.** Some buoys send a period of zero, which is no reading. The period is then left out, and so is the direction beside it. The mean wave period is not shown, because the feed does not define it for every operator.
- **Coverage is thin and changes.** The feed held about 78 buoys on 2026-12-12, and only 21 of them had reported in the last 6 hours. Most research buoys had been silent for two days. Melbourne and Perth had no buoy to show that day. When no buoy qualifies, the part is left out with no message. That says nothing about the sea.
- **Distance.** AODN says that some buoy positions are accurate only to 1 to 2 km, so the distance and bearing are approximate.
- **Bureau of Meteorology buoys are left out.** The feed held two on 2026-12-12 (Cape Sorell and Cape Du Couedic).

Each NOAA part names its station with its id, its distance and its bearing from the point. The Australian part gives the buoy's name, distance, bearing and operator, but no id. NOAA station names are shown as NOAA publishes them, so the same station can be `BOSTON` in one part and `Boston` in the next. A CO-OPS station name, or an Australian buoy or operator name, is put on one line: a line break, a control character or a direction-override mark becomes a space, and a run of spaces becomes one.

The answer can show up to three water temperatures: the CO-OPS station's, the buoy's and the modelled sea surface temperature in the section below. They are separate sources at separate places. Each one is labelled with its station and distance, or as modelled, so a difference between them is a difference between places and methods.

The section is US-centred, apart from the Australian part. What each state renders:

- **No station in range.** A part with no station inside its radius is left out. When none of the four NOAA parts has a station in range, they give one coverage line: `No NOAA tide or water-level station lies within 25 km of this point, and no reporting NDBC buoy within 50 km. Observed water levels and buoys are US-centred (NOAA CO-OPS, NDBC).` Expect this line inland and on most non-US coasts. A water-temperature station in range also suppresses the line, so the section can hold the water-temperature part alone. The line speaks for NOAA only. Above an Australian part it keeps its first sentence and drops the second.
- **A lookup failed.** The part says so in one line: `Tide predictions could not be retrieved.`, `The current water level could not be retrieved.`, `The water temperature could not be retrieved.`, `Buoy observations could not be retrieved.` or `Australian wave buoy readings could not be retrieved.` A NOAA part (the first four) also says so when it has no answer after 12 seconds; the Australian part waits up to 20. The other parts and the marine report above still render. A NOAA station list that could not be read, was read only in part (cut off at its size limit, or with a station row that could not be read), or came back with an error, no stations or a count that differs from its list, is a failure and never means "no station nearby", so the coverage line is not printed beside a NOAA failure. It can stand above the Australian failure line. That failure line can appear anywhere in the request box described below, even far from any buoy.
- **The station has no recent data.** The part says `Station <name> (<id>) published no recent reading.` This includes a water level older than 3 hours, two different water levels at the newest time, no prediction in the 48-hour window, and a water temperature that is too old, flagged or out of range. When a station's newest water-level or water-temperature row has a time but no usable value, the part says the station published no recent reading and never shows an older value. The Australian part never prints this line.
- **The station refuses the datum.** Some stations publish only other datums (MSL, NAVD). This applies to the tide and water-level parts only; the water temperature has no datum. No farther station is tried. If a station refuses the datum, its part is omitted. The observed section is omitted only when that refusal leaves every other part with no block to display: the coverage line would be false there.

No coordinate is sent to NOAA or AODN for this section. The server reads the national CO-OPS station indexes and the national NDBC latest-observations file, and picks the station locally. The CO-OPS data requests name only the station id. A station index read in full is cached for 24 hours; one cut off or with a row that could not be read is not cached. Tide predictions are cached for 6 hours, the water level and the water temperature for 6 minutes and the buoy file for 10 minutes.

For the Australian part, the server downloads the last 7 hours of readings from every buoy in one request, and picks the buoy locally. It makes this request only for a point between 8° and 48° S and between 108° and 160° E. The readings are cached for 15 minutes, and a failed request is not cached. The first answer usually waits about 5 seconds for the feed, at times over 10. After 20 seconds the part gives its failure line; the request goes on, so a call shortly after can have the reading. There is no retry.

The section never replaces the modelled sea state above it, and the model never fills in a missing observation: no observed water level, water temperature or buoy reading is ever replaced by a modelled value. The modelled section below is a separate section with its own heading and its own labels. There is no station selector. `get_weather_summary` does not show the section.

**Modelled tide and sea temperature (automatic):**

There is no parameter. The section comes after the observed section (or after the marine report, where there is no observed section), on both source paths, under the heading `## 🌊 Modelled Tide and Sea Temperature`. Its first line is the source and the attribution: `*Modelled by Open-Meteo Marine from Copernicus Marine Service ocean models (about 8 km grid), not observed. Not for navigation.*` It has up to two parts. Each part shows only when it has a value. With one part only, the heading names that part: `## 🌊 Modelled Sea Temperature` or `## 🌊 Modelled Tide`.

- **Sea surface temperature.** One line, in the same form as the buoy part's water temperature: `**Sea surface temperature (modelled):** 77.9°F (25.7°C)`. It shows when the model has a value and the answer came in time, even beside an NDBC buoy reading. The buoy can be up to 50 km away, and the two lines are labelled observed and modelled. Against 54 fresh NDBC buoys the model read 0.38 °C low on average, with a median error of 0.40 °C. The largest errors were in shallow bays (up to 4.3 °C in Florida Bay) and at the Gulf Stream edge.
- **`### Modelled high and low tide`.** The highs and lows of the modelled sea level over the next 48 hours, in the point's local time, for example `- High: Thu Dec 3, between 2:00 PM and 3:00 PM HST, +0.45 m (+1.5 ft)`. Across a daylight-saving change each end carries its own zone (`between 1:00 AM EDT and 1:00 AM EST`), and a window that runs past midnight names its end date.

**Hour windows, not clock times.** Open-Meteo publishes hourly sea-level values. Each high or low is shown as the hour that starts at its stamp. A comparison on 2026-12-09 checked these windows against NOAA CO-OPS predictions at ten open-coast stations: four in Hawaii, three on the US West Coast, two on the US East Coast, and Midway. It paired each of 534 official highs and lows with the nearest raw hourly extremum of the same kind within 4 hours: a modelled hour higher than the hour before it and at least as high as the hour after it, or, for a low, lower than the hour before and no higher than the hour after. About three in four official times (394) fell inside the window of the matched raw extremum. 514 fell inside it or within 30 minutes of it, and 529 within 60 minutes. The farthest fell 102 minutes outside, at Honolulu. Where the model tracks the tide closely (La Jolla, Port San Luis, Atlantic City), the official time fell a median 31 to 34 minutes after the stamp, so the hour that starts at the stamp holds it. The wider spread at Honolulu and Nawiliwili is the model's own timing error. The section intro states the limit: `On open coasts the official high or low can fall up to about two hours outside its window.` When equal hourly values make the high or low, the window spans all of them, so two equal values give a two-hour window. The server does not add 30 minutes to the stamp: the cause of the offset is not documented, and a correction would print a precision the model does not have.

**Heights are against global mean sea level, not chart datum.** Each height is in metres and feet, with a sign. Local mean sea level can differ from the model's zero by about half a metre: from −0.5 m to +0.7 m at the CO-OPS stations measured. Use the heights to compare one tide with the next, not to read a depth.

**Times can be wrong by hours in enclosed water.** In straits, sounds, estuaries and behind islands, the modelled times were wrong by 1.5 to 4 hours (Long Island Sound, Delaware Bay, the Salish Sea). At some stations there (Friday Harbor, Cherry Point, Kings Point) most modelled highs and lows matched no official one within 4 hours. Nothing in the response marks these places, so the part always ends with: `*In straits, sounds, estuaries and behind islands these times can be wrong by several hours.*`

**Small highs and lows are dropped.** A high and the low beside it are listed only when their displayed heights differ by at least 0.08 m. Without this floor, a small, noisy tide lists many false highs and lows: in one 48-hour window Baltimore gave 19, against 7 in the official table. The cost is at mixed tides with a weak second high and low. There, a minor high and low under 8 cm apart is skipped, and the list shows the main high and low only. In the sweep, Galveston listed 3 of its 7 official highs and lows and St Petersburg 6 of 8. A gap in the list is not a missing tide.

**A small tidal range gets one line and no list.** When the whole modelled range over the next 48 hours is under 0.20 m, and the model has a value for every hour of that window, the tide part is one line with no heading: `The modelled tidal range here over the next 48 hours is small, 0.13 m (0.4 ft), so highs and lows are not listed.` Expect this in the Baltic and the Black Sea. A Mediterranean point measured 0.14 m.

**Official predictions win.** When the observed section's `### Tide predictions` part lists at least one CO-OPS prediction in its 48-hour window, the modelled tide part is left out: no list and no small-range line. Two tables a few lines apart, on different datums and up to hours apart in time, would invite the wrong one. The sea surface temperature still shows. In every other case the modelled tide part renders when the model has a value and the answer came in time: no CO-OPS station within 25 km, a failed lookup, a station that published no prediction in the window, or a station that refuses the datum.

**What a missing section or part means.** It means that the model has no value here, or that the request failed or had no answer after 12 seconds. It is never a statement about the tide. The model has no sea-level or sea-temperature cell on the Great Lakes, the Caspian, inland, at up-river ports (London, Hamburg, Shanghai, Philadelphia, Washington) and in parts of Puget Sound and the Inside Passage (Seattle, Tacoma, Juneau). This is independent of the wave model: a point with no wave cell (far north or south) can still get the section, and a Great Lakes point with waves gets none. The tide part is also left out when the hourly series does not cover the current time, or when no high or low passes the floor. It never says "no tide". For the failures, see [Marine Modelled Tide and Sea Temperature](ERROR_HANDLING.md#marine-modelled-tide-and-sea-temperature).

The section is one extra request to Open-Meteo Marine, with the same coordinate as the wave report and no retry. The answer is cached for 1 hour. It never changes the marine report or the observed section above it. `get_weather_summary` does not show the section.

**Examples:**
```
"What are the ocean conditions off the coast of California?"
"Get wave height and swell for surfing in Hawaii"
"Check marine conditions in the Atlantic Ocean" (latitude: 30.0, longitude: -60.0)
```

**Returns:**
- Significant wave height (meters/feet) with safety category
- Wind waves (locally generated) height and direction
- Swell height, period, and direction. The `Sea state:` line says `from distant systems` only when the swell period is 8 seconds or more, a limit set by this server, and says nothing on wind waves and swell when both heights read 0.0
- Ocean current velocity (m/s and knots) and direction. The velocity is converted by the unit that Open-Meteo's answer names; with no known unit it is left out and the direction stays. The direction is the one that the water flows toward; wave, swell and wind directions are the ones they come from. A speed of 0 has no direction
- Sea state interpretation on WMO Code Table 3700 (the Douglas sea scale), `Calm` → `Phenomenal`. The header's severity marker, the header word, the wave-line category and the legend all derive from one nine-rung table, so they cannot name different rungs; the legend's five severity rows (🟢 🟡 🟠 🔴 🟣) are generated from that table with the true combined range of each tier's rungs. ⚪ marks a report with no wave-height data — it is not a severity and appears in no legend row. The category and the `Safety:` line are keyed on the wave height **as displayed** (metres, one decimal), and the words that the `Sea state:` line adds, such as `choppy`, on the height and the period as displayed, so a label can never disagree with the number beside it. An exact boundary height (a printed `4.0 m`) is placed in the higher rung — the cautious side — whereas WMO's own coding rule assigns it to the lower code figure. **Both render paths — Open-Meteo and the NOAA Great Lakes and coastal-bay path — produce the marker, the `Sea state:` line, the `Safety:` line and the legend from that same table, through one shared helper**, so the two cannot describe the same sea differently; the cross-path parity contract in `tests/unit/marine-render-parity.test.ts` compares the block from both reports field by field. On the NOAA path, a wave height of `0` inside a series that also has non-zero values is a reading and bands as `Calm`. A height series that is all zeros, or no height at the request time, means no NOAA report, and the Open-Meteo model answers instead. A NOAA wave period that displays as `0.0s` is left out, and so is a wave-direction series of all zeros.
- A `**Safety:**` line inside the sea-state block, on **both** paths. It judges the wave height only, and
  says so on every report that has one: `Judged on wave height only, not on wind, currents, rip currents or storms.`
  For low waves it describes the waves and never says that the sea is safe or good for an activity. With
  no wave height it reads `Consult local marine forecast`, without that sentence
- A note when the marine model has no cell at the requested point. The model covers ocean and
  large-lake water cells only, and answers with a null reading rather than an error elsewhere, so
  the report says so explicitly instead of returning a blank sea state. When the point came from a
  geocoded place name the note also explains the land-centroid resolution — a coastal city name
  often resolves to an inland administrative centroid — and suggests passing
  `latitude`/`longitude` for a point just offshore. It does not restate the resolved place or its
  coordinates: the `**Location:**` header above the report already carries both. It makes no
  claim about distance to a coastline, which this server cannot compute.
- Wave period
- Optional daily forecast up to 16 days (`forecast_days`, default 5; days past the marine model's ~10-day horizon are trimmed with a note). The first three days also give the lowest and highest modelled wave height for each 6 hours, with one note on what the ranges leave out (see *Waves through the day* above)
- At US beaches where the National Weather Service publishes it: the daily rip current risk (`Low`, `Moderate` or `High`) for the forecast zone, with the NWS's own headline when there is one and the issue time. No line is not a low risk, and Low is not safe (see *Rip current risk at US beaches* above)
- Near US coasts and the Great Lakes: high and low tide predictions for the next 48 hours, the current observed water level, the current observed water temperature and the nearest buoy observation (NOAA CO-OPS and NDBC; see *Observed tides, water levels and buoys* above). Elsewhere, usually one line saying that no NOAA station is in range
- Near an Australian wave buoy with a recent reading: the buoy's significant wave height, with its peak period and direction where published, its distance, operator and age (IMOS/AODN; one buoy's reading, not quality controlled; see above)
- Worldwide, where the model has a sea cell: the modelled sea surface temperature and the next 48 hours of modelled high and low tide as hour windows (Open-Meteo Marine; heights against global mean sea level; not for navigation; the tide list is left out where CO-OPS predictions render; see *Modelled tide and sea temperature* above)

### 10. get_weather_imagery
Get weather radar, precipitation, and satellite imagery for visual weather analysis.

**Parameters:**
- `latitude` (required*): Latitude coordinate (-90 to 90)
- `longitude` (required*): Longitude coordinate (-180 to 180)
- `location_name` (optional): Name of a saved location — use instead of coordinates
- `city_name` (optional): Free-text place name to geocode — use instead of coordinates
- `type` (optional): Imagery type - "precipitation" (default), "radar", or "satellite"
- `animated` (optional): Return the frames of a radar loop in place of one image (default: false). Satellite is always one image
- `composite` (optional): Return a finished radar or satellite map as an image content block alongside the text (default: false) — see **Composited maps** below
- `detail` (optional): `summary`/`standard` (default) surface direct image URLs and show 3 representative frames of longer animations; `full` embeds Markdown images and lists every animation frame

*Coordinates not required when `location_name` or `city_name` is provided.

**Description:**
Provides access to weather imagery from two sources: precipitation/radar tiles from the RainViewer API (partial coverage, static or animated loops showing up to 2 hours of history), and satellite imagery via NASA GIBS: NOAA GOES-East/West ABI GeoColor for the Americas and the eastern Pacific, and JMA Himawari-9 AHI clean infrared (Band 13) for East Asia, Australia and the western Pacific, day and night. Perfect for visual confirmation of approaching weather systems.

**Examples:**
```
"Show me the current radar for New York"
"Get animated precipitation radar for London for the last 2 hours"
"Show me a satellite image of the hurricane off Florida"
"Is there any precipitation showing on radar near me?"
```

**Returns:**
- Precipitation radar imagery (static or animated)
- Satellite snapshot (GOES GeoColor or Himawari-9 clean infrared, when `type="satellite"`)
- Scan time of the satellite frame
- Tile URLs for efficient rendering
- The time and the age of the newest radar frame, and the time of each frame of an animation
- Coverage area and resolution information
- Automatic coordinate-to-tile calculation
- Up to 2 hours of historical radar frames when animated
- An interactive-map link (RainViewer's live map for radar/precipitation, NASA Worldview for satellite) for viewing the imagery layered over a base map in the browser

**Radar coverage and age.** RainViewer has data only where it receives a weather radar. It says itself: "Open ocean and high-latitude polar regions usually lack ground radar entirely and are not covered." A radar tile is blank where there is no precipitation and also where there is no radar, and the server cannot tell the two apart, so a blank place does not show that it is dry. The age of the newest observed frame stands beside its time. From 30 minutes (a limit of this project), the answer says that the picture is old and does not show the present state, and its heading is `Latest Radar Frame Received` in place of `Current Imagery`. The newest observed frame is chosen by its time, once for the text, the animation and the composite map; a forecast frame never counts, and one that is more than 5 minutes ahead of the server's clock counts only when there is no other. The answer then has the same heading and says that the age is not known. The age is read after the map is made. When RainViewer sends a time that cannot be read, its whole list is refused with an error, and there is no picture.

**Note:** Satellite imagery comes from the geostationary satellite whose sub-point is nearest the requested longitude: GOES-East (75.2°W), GOES-West (137.2°W) or Himawari-9 (140.7°E). The boundaries are 106.2°W (GOES-East | GOES-West), 178.25°W (GOES-West | Himawari-9) and 32.75°E (GOES-East | Himawari-9); a point exactly on a boundary goes to the first of the pair, and both 180 and -180 go to Himawari-9. Much of Europe, Africa, the Middle East and western India lies outside every disk or at its edge, so a frame there may be blank or partly blank (no Meteosat layer is served). Tile URLs are transparent overlays (blank where there is no precipitation or no radar) and RainViewer frames expire after roughly 2 hours — for a durable, human-viewable picture, use `composite: true` or the interactive-map link.

**Composited maps (`composite: true`):**

Returns a finished 512×512 PNG as an MCP image content block *alongside* the usual text, so the response is `[text, image]`.

A radar/precipitation composite contains three layers: a NASA GIBS land/water base map, coastline and national border outlines over it (the OpenStreetMap-derived GIBS `Reference_Features` layer), and the radar/precipitation overlay on top — plus a high-contrast crosshair marking the requested coordinates. The marker shows your place also when no precipitation is drawn; that can mean no precipitation or no radar there, and the attachment text says so. The map ends at 85.05° latitude: for a place beyond it the marker is at the edge, and the text says that the place is not on the map.

A satellite composite (`type: "satellite"`) is the latest scan at zoom 5 from NASA GIBS of the satellite chosen above — the same choice as the satellite tile URLs in the text — with the same coastline and national border outlines drawn over it where they show (GIBS `Reference_Features`, OpenStreetMap-derived; best-effort, and the attachment line says when none show) and the same marker. There is no land/water base map under it: a part of the window outside the satellite's view renders black.

- **GOES-East and GOES-West** serve ABI GeoColor, which shows clouds by day and a night-time view (city lights) after dark.
- **Himawari-9** serves AHI clean infrared (Band 13), the one Himawari layer on GIBS with data day and night, so one product serves every hour. It shows brightness temperature, not true colour. GIBS draws cloud tops and surfaces warmer than about −20 °C in grey, colder brighter, and the colder tops of tall cloud in a colour scale (cyan and blue, then green, yellow and red, and the very coldest in greys, magenta and white). The attachment line names the satellite and product and credits *Himawari-9 (Japan Meteorological Agency) via NASA GIBS*.

The map is **centered on the requested coordinates**, so the marker sits at the middle of the image and you see roughly equal weather in every direction. (Near a pole the window is clamped to the edge of the Web Mercator projection, so the marker sits off-center — there is no imagery beyond the edge to center it against.)

Rules and caveats:
- **Outlines are best-effort.** If the GIBS coastline and border layer cannot be retrieved because of an upstream failure (a server error, a timeout or a failed connection), a radar composite is still returned over the base map without outlines and says so: *Coastlines and borders are left out: the outline layer could not be retrieved.* That map is not cached, so the next request tries again. A covered satellite composite follows the same rule.
- **Outlines drawn nowhere in view.** Where the outline layer draws nothing inside the window (open ocean or a polar row, for example, or the layer serving blank tiles), the map has no outlines and the attachment line says *No coastline or border outlines show in this view.* It makes no claim about the geography: a blank layer and open ocean look the same. That map is cached like a drawn one. This applies to radar and satellite composites alike. On a satellite composite the claim follows what shows in the finished map away from the marker: an outline the satellite image hides counts as none, so an island hidden under the marker, or a dark outline on a dark night scene, reads as none in view.
- **Satellite composites cover the Americas, the eastern Pacific, East Asia, Australia and the western Pacific.** When the chosen satellite's scan has no imagery around the requested point (Cape Town, for example; western Europe, London included, sits at the edge of the GOES-East view and still gets an image), the response is the normal text plus *No geostationary satellite coverage at this location; the composite needs a point in the Americas, the eastern Pacific, East Asia, Australia or the western Pacific.* and no image. That is not an error, and it says nothing about the weather there.
- **The satellite scan time is the one GIBS reports.** The single frame prints `**Scan time:**` from the tile service's `layer-time-actual`, read with one request when the answer is made, with its age in minutes; GIBS serves the latest scan from several servers that can disagree, so a later fetch of the same URL may show a newer or older scan. Where the service does not report it, the line says so. A composite's credit names its scan time, or the earliest and latest when its tiles come from different scans, or says the service did not report it. The request time stays in the `*Generated:*` footer.
- **Satellite without outlines.** On a covered satellite request, if the coastline and border layer cannot be retrieved because of an upstream failure (a server error, a timeout or a failed connection), the satellite image is still returned, without outlines, and the attachment line says *Coastlines and borders are left out: the outline layer could not be retrieved.* That image is not cached, so the next call tries for the full map again.
- **Satellite caching.** A finished satellite composite is cached for 10 minutes, about the rate at which GIBS republishes the GOES and Himawari-9 scans. Satellite tiles are also cached for 10 minutes, but only tiles of 32 KiB or less; most tiles are larger and are fetched again for each new composite.
- **Latest observed frame only.** With `animated: true` the animation frames stay URL-based and only the newest observed frame is composited (forecast/nowcast frames are never used as "the latest radar"). Compositing a full 13-frame loop would be a multi-megabyte payload.
- **Client rendering varies.** The assistant always receives the image and can describe what it shows; whether it displays inline is up to the MCP client. Text-only clients ignore image blocks per protocol and still get the complete text answer.
- **Degrades quietly.** If any step of the composite fails — for a satellite composite, any satellite tile or an outline failure that is not an upstream failure — the response is the normal URL-based text plus a one-line note (*Composite map unavailable for this request*). The tool call itself never fails because compositing failed.
- Typical radar payloads run 30–97 KB (PNG) / 40–129 KB (base64). Satellite composites are larger: the live reads measured about 530 KB (PNG), about 710 KB as base64, for GOES GeoColor, and 260–460 KB (PNG) for Himawari-9. A composite over 1,000,000 bytes is not sent; the response gets the one-line note instead. Attribution is included in the text block: RainViewer and NASA GIBS/ESDIS for radar, NOAA GOES or Himawari-9 (Japan Meteorological Agency) and NASA GIBS/ESDIS for satellite.

### 11. get_lightning_activity
Get real-time lightning strike detection and safety assessment for outdoor activity planning.

**Parameters:**
- `latitude` (required*): Latitude coordinate (-90 to 90)
- `longitude` (required*): Longitude coordinate (-180 to 180)
- `location_name` (optional): Name of a saved location — use instead of coordinates
- `city_name` (optional): Free-text place name to geocode — use instead of coordinates
- `radius` (optional): Search radius in kilometers (1-500, default: 100), for the statistics and the list. The safety level looks out to 50 km at least
- `timeWindow` (optional): Historical time window in minutes (5-120, default: 60), for the statistics and the list. The safety level looks at the last 30 minutes at least
- `detail` (optional): `"summary"`, `"standard"` (default), or `"full"` — `full` lists up to 25 nearest strikes instead of 10; statistics always cover every strike still in the buffer for the area and window, regardless of level

*Coordinates not required when `location_name` or `city_name` is provided.

**Description:**
Provides real-time lightning strike detection from the Blitzortung.org global lightning detection network. Includes comprehensive safety assessment with 4 risk levels based on strike proximity. Critical for outdoor safety planning including boating, hiking, golfing, and other outdoor activities.

**Examples:**
```
"Are there any lightning strikes near Miami?"
"Check for lightning activity within 50km"
"Is it safe to be outside based on lightning?"
"Show me recent lightning strikes in the last hour"
```

**Returns:**
- Real-time lightning strikes within specified radius
- 4-level safety assessment, banded on the nearest-strike distance **as displayed** (rounded to 0.1 km),
  so the verdict can never disagree with the number shown:
  - **Extreme** (≤8 km): Active thunderstorm, dangerous conditions
  - **High** (>8–16 km): Seek shelter immediately
  - **Elevated** (>16–50 km): Monitor conditions, plan indoor access. A strike shown as 50.0 km is Elevated at
    every `radius`. With `radius: 50` the list can then be empty, and the line under the level names the strike
  - **Safe** (>50 km): The nearest recorded strike is beyond 50 km. With limited coverage, closer strikes may have been missed.
    When 30 watched minutes brought no recent strike from anywhere, the report reads UNKNOWN in place of Safe (see *Coverage states*)
- With a `timeWindow` under 30 minutes or a `radius` under 50 km, one line under the level that names what the
  level adds to your request, and only that: `The safety level looks at the last 30 minutes, not only 5.` or
  `The safety level looks at everything within 50 km, not only 10.` When the nearest strike is outside your
  request, the line names that strike instead, with its distance and age, because the strike count and the list
  leave it out. So a strike 3 km away and 6 minutes ago reads EXTREME also when you ask for 5 minutes or for 2 km
- Comprehensive statistics:
  - Total strikes and strike density (per sq km)
  - Strikes per minute rate. When only a part of the window was watched, the rate is that of the watched minutes and
    says so: `0.33 strikes/minute in the 6.0 minutes watched`. Under one watched minute, or after a gap with more
    strikes before it, it is a lower limit over the whole window: `at least 0.02 strikes/minute (over all 120 minutes,
    of which 90.0 were watched)`
  - Distance to nearest strike. It ends with `(of those you asked for)` when the line under the level names a
    nearer one
  - `Active Thunderstorm`: Yes with a strike in the last 10 minutes or a high strike rate, over everything that the
    level looks at. When the strikes of your request alone would not make it Yes, it reads
    `Yes (counting strikes outside your request)`
  - Average distance of all strikes (a mean over the strikes that carry a distance)
  - A distance that is unknown reads `unavailable` rather than a figure, at the
    nearest-strike line, the average line and the per-strike rows alike — so a printed
    `0.0 km` means a strike directly overhead and nothing else
- Strike details:
  - Distance, precise timestamp and location for every strike
  - The list has the nearest strikes, at most 10 (25 with `detail="full"`). When it is cut and the newest strike
    is not in it, a line above it says so: `Nearest first. The newest of these 40 strikes is not listed: 1.0 minutes
    ago, 7.5 km away.`
  - The number of detecting stations, when the feed supplies a non-zero count
  - Polarity and peak current in kiloamperes (kA) print only on a strike where the feed sends them.
    The Blitzortung feed has not been seen to send either (a 10-minute read on 2026-12-17: 1,710
    messages, each with only position, time, status and region), so these lines normally do not appear
  - Strike type in the statistics: when no strike carries a peak current, the cloud-to-ground and
    intra-cloud counts are replaced by `Strike type: not published by the feed (cloud-to-ground and
    in-cloud strikes are counted together above)`. When some do, the counts print over those strikes,
    with a note giving how many of the total carried a strength. The split (cloud-to-ground above
    20 kA, by the printed number) is this server's estimate, not a Blitzortung classification. The safety level uses
    distance and time only and does not depend on any of this
- Safety recommendations based on proximity
- Geographic region-optimized data retrieval

**What is watched.** The server listens to the feed in map tiles (geohashes), and picks every tile that
overlaps the search circle, so a strike anywhere inside the radius can be received. For a radius of 50 km
or less it listens to the circle of just over 50 km that the safety level looks at.

**Coverage states.** Coverage is counted over the time that the safety level looks at: your `timeWindow`, or
the last 30 minutes when you ask for less. A plain SAFE needs all of it, and also a usable strike of the last 30 minutes
from some area that the server watches, near or far: only a strike shows that the feed works. Strikes are collected into
a live buffer that only fills while an area is subscribed, so a report can carry one of three coverage disclosures in
place of a plain verdict:

- **`🟢 SAFE (LIMITED DATA)`** — a first query for this area. The feed begins buffering strikes only
  once an area is queried, so coverage starts near zero
  and builds over the following minutes. The report says to re-check in a few minutes. Historical
  strikes cannot be backfilled. The exception is a saved location that pre-warm has subscribed
  (`WEATHER_LIGHTNING_PREWARM`, with this tool enabled): it has coverage from startup and keeps it
  for as long as it stays saved. A saved location that does not fit the 50-subscription limit is skipped
  and starts cold, as does every other area on its first query.
  The same state follows a dropped connection. If the connection to the feed drops and is restored
  while the server runs, the server asks the feed for every area again. Coverage of an area restarts when
  the feed has accepted all of its tiles again, because strikes during the gap were not received. The
  report then names the dropped connection and the time coverage restarted, in place of the first-query
  explanation, and re-checking in a few minutes works as it does after a first query.
  The same state also follows a full buffer. The server keeps at most 10,000 strikes for all the areas
  it watches. When that limit is reached it removes the oldest ones, and coverage of every area then starts
  after the newest strike removed. The report names the limit as the cause. If a distant strike is still
  listed, it says that a closer one may have been removed. It sends you to official weather services and
  does not say to re-check shortly, because the buffer can stay full while a storm lasts. Coverage
  is full again once the newest removed strike is older than the time window, and at least 30 minutes old.
  After a dropped connection or a full buffer alike, once 30 minutes are covered with no usable strike of the last
  30 minutes from any watched area, the report reads `UNKNOWN (NO RECENT DATA)`, below, and still gives the cause
  and its cautions.
  Whatever the cause, a nearest distance under limited coverage is an upper limit: a closer strike may have
  been missed or removed. The report says so, and gives no "no immediate threat" line.
- **`⚪ UNKNOWN (NO RECENT DATA)`** — the area was watched for 30 minutes or more, and no usable strike of the
  last 30 minutes came in from any area the server watches. **This is not an all-clear.** It is usual in quiet
  weather, and in a quiet region it can be the answer for days. But a feed that has stopped, a feed whose
  messages cannot be used, and a wrong clock on the server's computer look the same. When messages came and none
  could be used, the report says so. When only a part of the time was covered, it also says that a closer strike
  may have been missed or removed, and why. The `timeWindow` does not change this. One recent strike in any watched area
  ends it, so a saved place in a stormier region helps all the others. ELEVATED, HIGH and EXTREME keep their
  verdict. Consult official weather services.
- **`⚪ UNKNOWN (LIVE FEED UNAVAILABLE)`** — the server could not get live data from the Blitzortung feed
  for the whole area. There are three causes: the connection never succeeded, it dropped partway through
  collection, or the feed refused a part of the area or did not answer for it. **This is not an
  all-clear**: live strike data is missing for all or part of the area, so current conditions are
  unknown. The server reconnects automatically in the background (after a
  refused connection it can wait up to 10 minutes between tries) and a later query may succeed, so the report does **not** suggest an immediate re-check — consult
  official weather services instead.

Strikes already buffered from earlier monitoring still render during an outage. Buffered
**ELEVATED**, **HIGH** and **EXTREME** strikes retain their urgent verdict; buffered safe-band
strikes inside your request remain listed, and the nearest one outside it is named, but the heading and message say current conditions are UNKNOWN rather than
claiming no immediate threat.

**Note:** Data provided by Blitzortung.org, a free community-operated lightning detection network. May have regional coverage variations.

**Requires the optional `mqtt` package.** It is installed by default; if the server was installed with `--omit=optional` this tool returns an error naming the package and how to reinstall it, never a "no strikes" result. The same message appears in `get_weather_summary`'s `lightning` section. See [Optional dependency](./CONFIGURATION.md#optional-dependency).

### 12. get_river_conditions
Monitor river levels and flood status worldwide — NOAA gauge observations in the US, Environment Agency gauge observations in Great Britain, Environment and Climate Change Canada (ECCC) hydrometric station observations in Canada, GloFAS modeled discharge elsewhere. In Germany, measured readings from gauges on the federal waterways follow the modeled answer, in France, measured readings from the public river stations do, in Sweden, measured flow from the stations of SMHI does, in Czechia, measured readings from the stations of the Czech Hydrometeorological Institute do, in Switzerland, measured readings from the river and lake stations of the Federal Office for the Environment do, and in Latvia, measured water levels from the stations of LVĢMC do.

**Parameters:**
- `latitude` (required*): Latitude coordinate (-90 to 90)
- `longitude` (required*): Longitude coordinate (-180 to 180)
- `location_name` (optional): Name of a saved location — use instead of coordinates
- `city_name` (optional): Free-text place name to geocode — use instead of coordinates
- `radius` (optional): Gauge search radius in kilometers (1-500). Default **50** on the US gauge path, and **25** on the Great Britain gauge path and the Canada hydrometric station path. Ignored on the global model path, and it does not change the German, French, Swedish, Czech, Swiss and Latvian sections, which always look within 25 km
- `source` (optional): `"auto"` (default — ECCC hydrometric stations for a point in Canada, NOAA for US coordinates, the Environment Agency in Great Britain, Open-Meteo elsewhere), `"eccc"` (ECCC real-time hydrometric stations; honoured anywhere, and where no station is within the radius it says no station was found, that this is not an all-clear, and names `source: "openmeteo"`, rather than an empty result), `"ea"` (Environment Agency river gauges; honoured anywhere, and outside the network it returns an explicit coverage disclosure rather than an empty result), `"noaa"` (NWPS gauges, which cover the US mainland and Puerto Rico only — **the other US territories are not gauged**: Guam, the US Virgin Islands, American Samoa and the Northern Marianas all return the coverage disclosure, not gauges — outside that coverage the report returns an explicit coverage disclosure naming `source: "openmeteo"`, not an empty result), or `"openmeteo"` (global; the model alone, so no German, French, Swedish, Czech, Swiss or Latvian section). There is deliberately no automatic cross-fallback: a gauge observation and a modeled discharge are different claims. Any other value, an empty string or `null` included, is refused before any request is made, and the error lists the valid values.
- `forecast_days` (optional): Discharge forecast days, 1-210 (default: 7). Global model path only; ignored on the gauge paths
- `detail` (optional): `"summary"`, `"standard"` (default), or `"full"`
  - US path: `full` shows up to 25 nearest gauges (instead of 5), up to 25 historic crests per gauge (instead of 3), and each gauge's multi-point NWPS forecast series where one exists
  - Great Britain path: `full` shows up to 25 nearest gauges (instead of 5), and, of the level stations with no river name, up to 25 on the tide or the coast, up to 25 with a level marked as tidal and up to 25 others (instead of 5 of each). Published typical ranges are fetched for the **nearest 5 only** at every detail level, and the report says so — the remaining gauges are listed and counted in full, just without a range. A typical range that could not be retrieved for one of the nearest 5 is stated on that gauge when its level could have been compared, rather than silently left out
  - Canada path: `full` shows up to 25 nearest stations (instead of 5), each with its own latest reading
  - Global path: `full` adds the min/max ensemble envelope and the full requested day range (lower levels cap the forecast at 7 days)
  - German gauge section: `full` shows up to 6 waterways (instead of 3), one gauge each
  - French gauge section: `full` shows up to 6 rivers (instead of 3), one station each
  - Swedish flow section: `full` shows up to 6 stations (instead of 3)
  - Czech gauge section: `full` shows up to 6 rivers (instead of 3)
  - Swiss gauge section: `full` shows up to 6 rivers and lakes (instead of 3)
  - Latvian gauge section: `full` shows up to 6 stations (instead of 3)

*Coordinates not required when `location_name` or `city_name` is provided.

**Description:**

*US locations (NOAA NWPS):* Finds the nearest river gauges within the specified radius and reports current water levels, flood stages, and flow rates. NOAA names the unit of each number that it sends, and the answer names stage and flow by that unit: about 1 % of the gauges send the flow first. A number whose unit cannot be read is shown as a plain `**Reading:**`, with no name, trend or flood mark. Each shown gauge also gets an observed rise/fall trend of the quantity that it sends first: of the stage (e.g. `↗ rising (+0.5 ft / 6h)`), or of the flow (e.g. `↘ falling (-3344 cfs / 6h)`, on the flow line). A flow reads "steady" when it changed by less than 5 % or 1 cfs, and its amount is always shown; the 5 % is this server's own number. Gauges whose series can't be fetched simply omit the trend. Gauge IDs include the USGS site number where NWPS reports one, but streamflow data is not fetched from USGS Water Services.

*Great Britain (Environment Agency):* Finds the nearest river gauges and reports their **observed** level, updated every 15 minutes, against each gauge's published typical range. A station counts as a river gauge when the Environment Agency publishes the name of a river for it, wherever it is, so Scottish river gauges are included. A borehole, whose river name is `Groundwater Level`, does not count as one, and neither does a station listed under `Tide`, a sea or a coast. A river gauge that also measures the tide stays a river gauge, and its block says so. A lake or reservoir with a name of its own is counted with the river gauges, and its block says what it is. Level stations with no river name, those with a level marked as tidal included, are shown in a section of their own, and never as river levels. There is no forecast and there are no flood categories — see **Returns** below.

*Canada (ECCC hydrometric stations):* Finds the nearest active real-time stations of Environment and Climate Change Canada's hydrometric network and reports each one's latest **observed** water level and discharge, published every 5 minutes. The network includes river, lake and coastal stations, and a few stations just outside Canada. There is no forecast and there are no flood categories — see **Returns** below.

*Everywhere else (Open-Meteo Flood API, GloFAS v4):* Returns modeled river discharge in m³/s (with ft³/s under imperial units) on a ~5km grid. Because a grid cell that misses the river channel reports local runoff rather than the river, each request probes a 3×3 neighborhood in one call and selects the cell with the highest mean discharge over the past 31 days; when the selected cell is not the requested point, the output discloses it ("Nearest modeled river channel: ~5 km W of requested point"; the distance is measured from your point). When no cell has had a river in those 31 days (all means under 0.1 m³/s), the highest value from today on decides, so a dry bed that floods is found. With no past values at all, any water from today on is shown. GloFAS publishes no flood-stage thresholds, so discharge is presented against its own recent history and the forecast ensemble instead of flood categories. Points with no modeled channel — open ocean, arid regions — return a plain "no river data" result rather than an error. For a place in Germany on `source: "auto"`, a section of measured gauges on the federal waterways follows this answer, for a place in France a section of measured river stations, for a place in Sweden a section of measured river flow, and for a place in Czechia a section of measured river gauges — see **Returns** below.

**Examples:**
```
"What are the river conditions near St. Louis?" (latitude: 38.6270, longitude: -90.1994)
"Check for flooding on the Mississippi River"
"Is the river level safe for kayaking?"
"How high is the Rhine at Cologne?" (city_name: "Cologne, Germany")
"What's the Thames discharge forecast for the next month?" (forecast_days: 30, detail: "full")
```

**Returns (US path):**
- Nearest river gauges with current water levels
- Observed trend per gauge (rising/falling/steady with magnitude and window). When the two newest readings are more than 24 hours apart, the line gives the change and no direction: `(+11.7 ft since the reading before it, 19 days earlier)`. With no current reading, it names the time of the newest one in the series when that is over 6 hours old
- Flood thresholds (action, minor, moderate, major), one row per level NOAA actually publishes. A level is a stage in feet, with one decimal, or two where NOAA gives two (`7.45 ft`). A gauge that sends the flow first shows the flow of each level too (`9.0 ft / 30000 cfs`), and so does a gauge with no level in feet (`6000 cfs`). A stage is compared with stages and a flow with flows, never one with the other: `Current stage is 33% of action stage`, `Current flow is 22% of action flow`. A reading under the action level never reads `100%`: from 99.5% on it has one decimal, such as `99.6%`. One that is at the level or over it, or prints so, never reads less than `100%`, and a flow of `under 0.1 cfs` reads `under 1%`, never `0%`. A gauge that publishes all four shows four rows; a gauge that publishes only some shows only those, with no row for the levels NOAA leaves unset; and a gauge that publishes none **says so explicitly**, so an absence of published thresholds is distinguishable from a threshold lookup that failed. The published thresholds are NOAA's own values and are **not** rounded. The `**Flood Category:**` line comes from NOAA's own published status string, not from these thresholds, and is unaffected by whether the threshold lookup succeeds — a gauge whose lookup fails or is rate-limited renders without a flood-stage section and is otherwise unchanged. Where NOAA publishes no flood category for a gauge (it reports many as "not defined"), the line reads `⚪ no category published`. **That is not an all-clear**, and it never shows a green check. A gauge with neither thresholds nor a published category says so, and says that neither absence is an all-clear. Where thresholds are published, forecast-series points are labelled against them using the number **as displayed** (a stage with two decimals, a flow in whole cfs), so a point printing at its action level is labelled. A flow-first point with no flow, or at a gauge with levels in feet alone, is labelled by its stage where NOAA sends one, and then shows that stage. When nothing in a series can be compared, a line says that no flood level is marked and that this is not an all-clear; a gauge that sends the stage first and has levels in flow alone says so below the levels too. A series whose unit cannot be read is not listed: a line gives the number of its points and says that this is not an all-clear.
- Current flood status and forecast (multi-point forecast series at `detail="full"` for gauges that have one — mostly tidal and major-river gauges). The series lists only times that are still ahead, 80 at most. The line for the rest counts them and names the highest flood level among them, with the time for which it is first forecast. Those that have passed are counted in one line, with the highest flood level among them (`3 forecast points whose time has passed are not listed. The highest level among them: …`). A single forecast whose time has passed has `(this time has passed)` and keeps its values. Its category keeps its word, with `(for a time that has passed)`, and never has a ✅. Points of a stage series that have a flow and no stage are counted in a line of their own, with the highest flood level of those flows (`1 forecast point has no stage and is not listed. That is not an all-clear. Its level: …`), or with the words that the server could not compare the flow when NOAA publishes no level for one. Where only some points could be compared with NOAA's levels, a line gives their number and a listed one ends with `(not compared)`. A series or a point that the server cannot read is named in a line, with "not an all-clear". Gauge status is at most 30 minutes old; NOAA updates most gauges about once an hour, and each reading prints its observation time
- When NOAA's list holds gauges that this server cannot read (no name, no place or no status, for example), a line above the gauges counts those within the radius: `⚪ **Not shown: 2 gauges within 50 km that this server cannot read in NOAA's list. That is not an all-clear.**` One whose place cannot be read either is counted too, and the line says so. No gauge of such an answer has a ✅; the marks read ⚪ (`⚪ NO FLOODING`, `⚪ Active`). When every gauge of the list is like this, the answer is an error
- When gauges in the radius are not shown (only the nearest 5 are, or 25 at `detail="full"`) and NOAA gives one of them a flood category of ACTION or higher, now or in its forecast, a line above the gauges names them: `🔴🔴 **Not shown below: NOAA gives a flood category of ACTION or higher for 2 of the 7 gauges further away.** The worst first: <name>, 6.7 km (4.1 mi): MAJOR now, MAJOR in the forecast; …`. At most 5 are named (10 at `full`), and the rest are counted by category. An old reading reads `MINOR in a reading that is 44 hours old`, and a passed forecast `in a forecast whose time has passed`. A category with no time reads `(it is not known for what time)`, a reading with a later time than now `in a reading with a time that is still ahead`, and a category with no numbers `(NOAA sent no level or flow with it)`. Only NOAA's own empty row (no numbers and the time `0001-01-01T00:00:00Z`) is left out. The gauge's own block says a category with no numbers in the same words, at every `detail`. A gauge whose category cannot be read, or is a word that this server does not know, is named in a line of its own that says that this is not an all-clear, also when its other category is known
- For a reading with a time that is still ahead, its flood category reads `(in a reading with a time that is still ahead)`, never with a ✅, and the percentage line begins `The stage of this reading is` or `The flow of this reading is`
- For a reading over 6 hours old, an `**Age:**` line (`44 hours. This reading is old and does not show the river now.`). Its flood category stays and reads `(at the time of the reading; the state now is not known)`, never with a ✅, and the percentage line begins `This old stage was` or `This old flow was`. The 6 hours are this server's own number
- For a reading or a forecast with a time that cannot be read (a date that does not exist, or no time zone), a line that says so in place of the values. Its flood category stays and reads `(it is not known for what time)`, never with a ✅. Such points of the forecast series are counted, with the highest flood level among them
- A `**Status:**` line per gauge: `❌ Out of Service` where NOAA reports the gauge out of service (a reading it still carries is shown, with its observation time), `✅ Active` otherwise. When NOAA sends a flood category that is no text, the category line reads `⚪ NOAA sent a category that this server cannot read. That is not an all-clear`; for the current category the status is then `⚪ Not known`, because the service state comes from the same value
- Streamflow data (kcfs and cfs, thousands of and single cubic feet per second). A flow under half a cubic foot per second reads `0.4 cfs` or `under 0.1 cfs`, never `0 cfs`
- Distance to each gauge from query location
- River and location names, safety assessment for recreation
- Recent historic crests, where NOAA records them — year and stage, plus the flow when NOAA recorded one (many older crests have no flow on record and show the stage alone; a crest with no height on record shows its flow alone, `2025: 9100 cfs`)

**Returns (Great Britain — Environment Agency):**
- Nearest river gauges with their **observed** level, updated every 15 minutes
- What every level is measured from, in words. The unit that the Environment Agency publishes decides the words, at any height:
  - `mASD`: `above the gauge datum (the gauge's own zero; may not be the water depth)`. Bugbrooke reads 75.86 m this way, inside its typical range of 75.78 to 76.31 m
  - `m`: `(zero point not stated; may not be the water depth)`. The Agency calls the datum of this unit unspecified
  - `mAOD`: `above Ordnance Datum (a water-surface elevation, not river depth)`. In December 2026 this was 294 of the 2,470 river gauges that reported a level
  - `---`, or no unit: `(unit and zero point not stated; read here as metres; may not be the water depth)`. 12 river gauges had this in December 2026
- A level measured below a structure says so: `2.14 ft, downstream of the structure, above the gauge datum (…)`. It is never compared with the typical range
- A reading is checked before one is chosen. It is not used when its time names no moment (no time zone, or a date that does not exist), when its time is more than 70 minutes ahead of the clock, when its value is more than 1,000 m above or below zero or exactly -32.768 (the lowest value of a logger), when its value is a text or a list (no number is made from it, also when no time was sent with it), or when its unit is not one of the four above. It is also not used when it is a `Stage` or `Downstream Stage` level in `mASD`, the Agency gives a `datumOffset` above 1 m for the station, and the level is below minus half of that offset: the offset was probably taken off twice. The limit of one half is this project's own. In December 2026 three gauges were like this: Downham Lane (-27.65 m), Penryn Trelawney Park (-13.01 m) and Ferring Outfall (-3.41 m). When the reading that would come first is left out, the answer says so, and the gauge stays in the list and in the count:
  - With nothing else to show: `Level: not shown. The Environment Agency sent a reading for this gauge, but its date, value or unit cannot be right. This does not mean that the level is normal.`
  - With another level shown: `Not shown: a reading that this tool would use first, because its date, value or unit cannot be right`. That level is not compared with the typical range, because the range can belong to another zero point
- A reading that is more than 5 and up to 70 minutes ahead of the clock is shown, but never as current: `Observed: at an unknown time (the time that the Environment Agency gives is ahead of the clock)`. It is not compared with the typical range. A reading more than 6 hours old is not shown; a gauge with nothing newer reads `not currently reported by this gauge`
- The gauge's published **typical range**, where one exists, and a plain position report against it (below / within / above). When the Environment Agency does not answer the typical-range request for a gauge, or its answer is not usable, that gauge says so: `Against typical range: not checked — the Environment Agency's typical range for this gauge could not be retrieved`. This is stated only for a level that could be compared. A gauge that also measures the tide has no range, no comparison and no such line, because its level can move with the tide. A gauge that the Agency classes as coastal has no range and no comparison either. A gauge that publishes no range still shows none, with no line. This is a normal-conditions reference, **not a flood category** — the Environment Agency publishes no action/minor/moderate/major equivalent on this API and `typicalRangeHigh` is not a flood threshold
- **Highest on record.** A gauge whose level is compared with its typical range has one more line, directly after the comparison, where the Agency publishes a record: `Highest on record: 5.40 m on 4 November 2000 (gauge opened in 1996). A past high and not a flood level: flooding can start well below it`. The date is the day that the Agency gives. When the Agency gives no opening date, or one after the record, the line says `(start of the record not stated)`, because nothing then shows how many years the record covers. When the level now is at or above the record, the line ends `The level above is at or above this record, which may not be up to date`. When the Agency's recent high is above the record, of a later date and not more than a year old, the record may not have the newest flood yet, so the line names both: `The Agency also has a later and higher level: 3.70 m on 26 December 2026`. The ending for a level at or above the record then gives its number: `at or above the record of 3.58 m`. The line is left out, with no note, when the numbers contradict each other: a record that is not above the top of the typical range, or is below any other recent high of the Agency, or is more than 1.5 times the top of the gauge's scale (this project's limit), or has no readable date or one after today; or when the range has no published top. It comes with the typical-range request, so only the nearest 5 gauges can have it. It is never shown for a tidal or coastal gauge, or for a level downstream of a structure
- **Tidal levels.** A river gauge with a tidal measure has one more line (47 had one in December 2026, the River Tweed at Berwick among them): `Tidal: the Environment Agency marks this as a tidal level. It can rise and fall with the tide, so it does not show by itself whether the river is high`. When another of its levels is shown, the line reads `Tidal: this station also measures a tidal level, so the level above can rise and fall with the tide`
- **Gauges classed as coastal.** The Agency has a class `Coastal` for levels at the coast or substantially influenced by tides. A river gauge in this class with no tidal measure (24 in December 2026, the River Ouse at Goole among them) has the line `Tidal: the Environment Agency classes this station as coastal, its class for levels at the coast or substantially influenced by tides. The level above may rise and fall with the tide, so it does not show by itself whether the river is high`. Its level is not compared with a typical range, and no range is shown. The class comes with the typical-range request, so it is known for the nearest 5 gauges only. The gauges after them are never compared with a range
- **Lakes and reservoirs.** A gauge under one of eight names has one more line: `Water body: a lake or reservoir, not a river. It is counted with the river gauges here`. The names are `Windermere`, `Bassenthwaite Lake`, `Derwentwater`, `Ullswater`, `Coniston Water`, `Thirlmere Reservoir`, `Haweswater Reservoir` and `Reservoir`. Its typical range is its own, so it stays
- Observation age per gauge, so a stale gauge discloses itself rather than reading as current
- Distance to each gauge, and the count of every river gauge found — not just the ones displayed
- The nearest gauges and the count cover the river gauges that the Environment Agency sends and that lie within the radius, at any radius up to 500 km. The Agency answers for a square, so gauges in its corners, outside the radius, are left out. A gauge with no published position stays, last in the list and with no distance. If the Agency sends more than 10,000 stations, the report says so, names no gauge, gives no count, and never says that there is none. (All its level stations numbered 4,253 in December 2026.)
- When no river gauge is within the radius but the Agency sent one from outside it, the answer says how far away it is: `A river gauge was found outside the radius, 12.1 km (7.5 mi) away; another may be nearer.` (`A station with a river name …` when level stations with no river name are within it.) The Agency sends only part of the area outside the radius, so the answer never calls it the nearest. It reads `just outside the radius`, with no figure, when the rounded distance would not be above the radius. Below the 500 km maximum an empty answer also suggests a larger `radius`
- A gauge that publishes several names shows them all, as in `River Nidd — Knaresborough / Knaresborough Temporary` (ten at most). The same holds for several river names. Every published name is shown as one clean line. A station that sends a river name which cannot be read is never called tidal: it is left out when a river gauge within the radius can be read, and otherwise the answer is an error. The same rule holds for a station whose published position cannot be right: outside Great Britain and the Channel Islands, or more than twice the radius away. When such an entry is left out, a note under the count says so: `Note: 1 entry in the Environment Agency's list could not be read, so a nearer river gauge may be missing here.`
- **Level stations with no river name.** The Agency gives no river name for about a thousand of its level stations: the River Wey at Unstead Sluice is one. Those that report a level are shown in a section of their own, `## Level stations with no river name`, after the river gauges and never counted as one. No level there is given as a river level:
  - Each line gives the station number, the published name, the distance, the level and its age, and says that the water is not known (a borehole's line says `not a river level` instead, one with a level marked as tidal says that too, and one on the tide or the coast says under which name it is listed): `Station 3057TH: River Wey at Unstead Sluice, 0.3 km (0.2 mi) away. Water level 4.65 m above the gauge datum (the gauge's own zero; may not be the water depth), water body not stated, observed 50 minutes ago.` A level below a structure reads `Water level downstream of the structure`
  - Apart from the boreholes and the stations on the tide or the coast below, a station is shown when it has a `Stage` or `Downstream Stage` reading in `m`, `mASD` or `mAOD` that is at most 6 hours old, and no groundwater, reservoir or sump measure. A station with a tidal measure is shown for its `Tidal Level` reading alone, by the same rules, and never for a `Stage`. The Agency's fields say no more than that, so stations at pumping stations, reservoirs and the coast can be among them
  - **Groundwater.** The Agency writes `Groundwater Level` as the river name of its boreholes (49 stations in December 2026). Their levels can be hourly, not 15-minute. That is not a river, so a borehole is never counted or listed as a river gauge. It is in this section when its `Groundwater` measure has a current level in `m`, `mASD` or `mAOD`: `Station SU48_72B: Hodcott, 0.0 km (0.0 mi) away. Groundwater level 340.84 ft above Ordnance Datum (a water-surface elevation, not river depth), not a river level, observed 2.8 hours ago.` When a borehole's line is shown, the source line reads `Environment Agency water level observations`, and the section opens with `Groundwater levels are identified separately.` A borehole that the note names as the nearest one not listed reads `Hodcott (a groundwater station)`.
  - **Tide and coast.** The Agency lists 71 stations under `Tide`, `North Sea`, `Irish Sea` or a name that ends in ` Coast`, such as `Suffolk Coast` (December 2026). None of them is counted or listed as a river gauge. Their levels are in this section, tidal ones included: `Station E71639: Dover, 0.0 km (0.0 mi) away. Tidal level 1.93 m above Ordnance Datum (a water-surface elevation, not river depth), listed under "Tide" and not under a river, observed 43 minutes ago.` The name does not prove that the water is the sea: Totnes is listed under `Tide` and stands on the River Dart. When such a line is shown, the source line reads `Environment Agency water level observations`, and the section opens with `Stations on the tide or the coast are identified separately.` The words on other stations (`the water body is not stated`, pumping stations, boreholes) are there only when they fit a line that is printed
  - **Levels marked as tidal.** 142 stations have no river name and a tidal measure (December 2026), the two at Leith among them. Their line says that the Agency marks the level as tidal: `Station E70839: Leith, 0.0 km (0.0 mi) away. Level marked as tidal 2.38 m above Ordnance Datum (a water-surface elevation, not river depth), water body not stated, observed 43 minutes ago.` The mark does not prove a tide: Teddington Lock Head, above the lock, has it. When such a line is shown, the section says `A level marked as tidal can rise and fall with the tide.`, and the source line reads `Environment Agency water level observations`
  - A record whose reference starts with `DIFF_` is the difference between two gauges (eight at the Thames Barrier in December 2026). It is never shown as a level. It stays in the counts of stations that are not listed
  - A station on the tide or the coast with no current level is named in a note, the nearest 5 (25 at `full`) by name and the rest as a number: `Note: 1 station on the tide or the coast within 1 km has no current level that this tool can show: Hamble, 0.0 km (0.0 mi) away. This does not mean that the level is normal.` When the Agency sent a reading that cannot be right, the note adds after the distance `(the Environment Agency sent a reading for this station, but its date, value or unit cannot be right)`
  - This tool does not compare levels in this section with a typical range, so none of these levels shows whether there is a flood. A reading whose date or value cannot be right is left out here too, by the same rules. When another level is shown, the line ends with `A reading that this tool would use first is not shown, because its date or value cannot be right.` (`date, value or unit` for a station on the tide or the coast.) A station with no other level is counted or named in a note
  - The nearest 5 on the tide or the coast, the nearest 5 with a level marked as tidal and the nearest 5 others are shown (25 of each at `full`), in one list by distance, and a note counts the rest. Beside river gauges, a line under the count says how many there are and how near the nearest is: `Also 5 level stations with no river name that report a level, listed below the river gauges. The nearest is 0.8 km (0.5 mi) away.`
  - The others with no level to show are not listed. A note counts them and names the nearest one that is not marked as tidal: `Note: 1 more level station within 25 km has no river name and is not listed. It is York Foss Islands Penstocks, 0.5 km (0.3 mi) away. This tool found no current stage reading for it that it can show.` When the note on stations on the tide or the coast follows, this one begins `Apart from the stations on the tide or the coast in the note below, …`, because it counts only the others. When each of them has a tidal measure there is no such note. A station is called tidal only when it publishes a tidal measure
  - When the Agency sends more readings than the server reads, one sentence says that a station that is not listed may report a level
- A gauge that publishes two positions is ranked by the smallest distance that its published coordinates allow. Two gauges did in December 2026: Knaresborough and Ilfracombe
- **No forecast.** This API publishes observations only; use `source: "openmeteo"` for a modeled forecast
- **When the country lookup fails** on `auto` for a point in or near Great Britain, the answer is the flood model, and a note says that no gauge was read: `Note: the country lookup failed, so no measured river gauge was read for this point. For a place in England, call again with source: "ea" to read the Environment Agency's gauges.`

Coverage is the **Environment Agency river-gauge network**, which is what the tool says and what it
means: a station is called a river gauge when the Environment Agency publishes a river name for it (`Groundwater Level`,
`Tide`, `North Sea`, `Irish Sea` and a name that ends in ` Coast` are not names of rivers). That is true
by construction rather than by geography — the River Tweed at Sprouston is in Scotland and is
correctly included, while the gauges at Leith, which have no river name, are no river gauges, and their
levels, marked as tidal, are shown apart. A point where the Agency monitors nothing, a point where it has only tidal
stations and none reports a level that can be shown, a point where it has other level
stations with no river name that report a level, a point where those report none that can be shown, and
a point where the only stations are on the tide or the coast and report no level, produce **different** messages, and none is an all-clear.

**Returns (Canada — ECCC):**
- Nearest ECCC hydrometric stations, each with its name, station number, province and distance, and the count of every station found in the radius — not just the ones displayed
- The latest **observed** level (m / ft) and discharge (m³/s, with ft³/s under imperial units). Each level is labelled `above the station datum`: it is a height above that station's own reference datum (at some stations an elevation above sea level), **not a water depth**
- The age of each reading; a reading older than 3 hours is labelled `stale (older than 3 hours)`
- A value the station does not publish reads `not reported`, never 0. A station with no current reading at all (common in winter) is listed and counted, with `not currently reported by this station`
- ECCC's level and discharge qualifiers (for example ice or an estimated value), when ECCC publishes one
- **Readings only, unbanded.** ECCC publishes no flood thresholds, so no flood category is shown, and the report says so in one line that points to the provincial river forecast centre for flood status
- **No forecast.** Use `source: "openmeteo"` for a modeled forecast
- The search reads ECCC's whole list of active real-time stations (one request, cached for 24 hours, or for 15 minutes when some rows could not be read), so the nearest stations and the count cover every station in the radius, at any radius up to 500 km
- When no station is within the radius: *"No ECCC real-time hydrometric station was found within N km"*, stated as an absence of gauging, not an all-clear, with a pointer to `source: "openmeteo"`; below the 500 km maximum it also suggests a larger `radius`. If ECCC returned a partial station list (by its own counts, or because the page says that more follows), the report says so, names no station and gives no count, and never claims there is no station
- When some rows of ECCC's station list could not be read, a line above the answer says how many, with or without a station in range: `⚠️ *3 rows of ECCC's station list could not be read, so a station near this point may be missing — this is not an all-clear.*` An empty answer then claims only "among the rows that could be read", and is not called an absence of gauging. The number includes a station that the list counts but does not give, because another station stands in it twice

Coverage is the **ECCC hydrometric network**: *"river, lake and coastal stations in Canada, plus a few near its border"*, as the report states. A failed ECCC request is an error result (`isError: true`), never an empty station list.

**When the country lookup fails or is too slow** on `auto` for a point in the box around Canada, no ECCC gauge is asked, and a note says so and how to ask:

- on the flood model's answer: `Note: the country lookup gave no answer, so no measured river gauge was read for this point. For a place in Canada, call again with source: "eccc" to read the gauges of Environment and Climate Change Canada.`
- above a list of NOAA gauges: `Note: the country lookup gave no answer, so this list has NOAA gauges only. For a place in Canada, call again with …` (the same words). US cities near the border, such as Detroit and Seattle, get it too, because the server cannot tell them from Toronto then

An empty NOAA list has its own text about the failed lookup. There is no note when the lookup answers, when a saved place names its country, or with a forced `source`.

**Returns (global model path):**
- Current modeled discharge with a rise/fall trend over the past 7 days (relative ±10% threshold)
- Context against the past-31-day mean ("~2.1× the recent average" / "near the recent average" / "well below the recent average"). When some of the 31 days have no value, the line says how many the mean has: `mean of 12 of the last 31 days`
- Snap disclosure when the reported channel is not the requested point
- Ensemble forecast: daily median with the p25–p75 band, plus the min/max envelope at `detail="full"`
- A "minor local drainage" label when the best cell is under 0.1 m³/s, in the past 31 days and in every value from today on. If only the past is under it, a line gives the highest value ahead and its day in its place: `⚠️ **The model's 31-day mean here is 0.05 m³/s, but its values from today on reach 450 m³/s on 2026-12-31.** Modeled values, the p75 of the ensemble included; not a flood level and not a warning.` The other values read are the daily run and the ensemble median. When the 31 days have gaps the line says how many days the mean has, and with none it says that the model has no values for them. The p75 is named only when there is one. No trend stands beside this line, because a trend looks back
- `A part of the model data for this place could not be read`, when a grid cell, a series or a date in the model's answer is damaged. The rest is still used, and the answer then never says that there is no river. Such an answer is not stored. An answer with another number of cells than asked for is an error result
- One line, `Another channel nearby rises sharply in the model`, when a cell that is not shown reaches 1 m³/s or more from today on, and at least ten times its own mean of the past 31 days, and this answer prints no rise of that kind for the cell shown that is greater by more than 1 % (a value of the shown cell that has no row, such as a day after the seventh, does not count). A cell with no values for the past is not named, because there is nothing to compare. The limits are this server's, not flood levels. No such line does not mean that there is no flood risk

**Returns (Germany — measured gauges, below the model answer):**

For a place in Germany, on `source: "auto"`, a `## Measured River Gauges (Germany)` section follows the complete model answer. It comes from PEGELONLINE, the gauge service of the German Federal Waterways and Shipping Administration (WSV). It needs no key. The model answer above it does not change. At Cologne, in metric units:

```
## Measured River Gauges (Germany)

### KÖLN — RHEIN
- **Distance:** 0.4 km (0.3 mi)
- **Agency:** STANDORT KÖLN
- **Water level:** 2.09 m above gauge zero (observed 1 minute ago). Gauge zero is 35.04 m above sea level (NHN).
- **Discharge:** 1,300 m³/s (observed 31 minutes ago)
- **Water temperature:** 4.8°C (observed 1 minute ago)

*Nearest gauge with a current reading on each of the nearest waterways within 25 km (at most 3; `detail: "full"` shows up to 6). These are measured readings, separate from the modeled answer above, which may be for a different river. A level above gauge zero or sea level is not the water depth. No flood level is given here, so a reading is not a flood warning or an all-clear.*

*Source: PEGELONLINE, German Federal Waterways and Shipping Administration (WSV), raw data not checked by WSV. Federal waterways only.*
```

- **Which gauges.** One gauge for each waterway, the nearest first: at most 3 waterways, or 6 at `detail: "full"`. The distance limit is always 25 km; `radius` does not change it. A nearer gauge with no current reading is passed over for the next one on the same waterway. North Sea and Baltic Sea gauges are left out
- **Which readings.** Water level, discharge and water temperature, each with its own age. A reading the gauge does not offer gets no line; many gauges have a level only. A reading the gauge offers but has no usable value for reads `no current reading`
- **Age.** A reading older than 3 hours is marked `stale, older than 3 hours`. A reading older than 24 hours is not shown
- **What the level is measured from.** Most levels are heights above that gauge's own zero point, and the line gives the height of the zero point above sea level when WSV publishes it. Some gauges, mostly on canals, give the water surface above sea level instead. **Neither is a water depth**, so do not compare the levels at two gauges
- **Operator notices.** When the operator has put a notice on a reading, the value is withheld and the notice is shown in German, as published: `not shown, because the operator has put a notice on this reading: "Darstellung erst ab 20,0 m³/s"`. A long notice is cut. **The notice does not say what the withheld value is**, so do not work one out from it. That example means "shown only from 20.0 m³/s", and on the day it was read the withheld value was well above 20
- **Gauges at locks.** In a gauge name, `UP` or `UW` is the lower water, below the lock, and `OP` or `OW` is the upper water. The two levels can differ by metres
- **Tidal gauges.** On the tidal parts of the Elbe, Weser and Ems the level moves within the hour, so read it with its age
- **No flood level and no forecast.** The section gives none, so a reading is not a flood warning or an all-clear
- **Federal waterways only.** Many German rivers are not federal waterways. Munich, for example, has no gauge in range
- **When it is absent.** There is no section with a forced `source`, outside Germany, or where no gauge in range has a current reading. A place already known to be in another country (a saved place or a `city_name`, for example Zurich) is not sent to PEGELONLINE at all. It is also left out with no message when PEGELONLINE cannot be reached or the section is not ready within 6 seconds. Raw coordinates need a country lookup first, and if that lookup fails the section is left out with no message; a saved place or a `city_name` normally carries its country already. **Its absence says nothing about the river.** See [German River Gauge Section Failures](ERROR_HANDLING.md#german-river-gauge-section-failures)

**Returns (France — measured gauges, below the model answer):**

For a place in France, on `source: "auto"`, a `## Measured River Gauges (France)` section follows the complete model answer. It comes from Hub'Eau, the French public water data service. It needs no key. The model answer above it does not change. Guadeloupe, Martinique, French Guiana, Réunion and Mayotte count as France. At Paris, in metric units:

```
## Measured River Gauges (France)

### La Seine à Paris - Austerlitz [>2006] - Station débitmétrique
- **Distance:** 1.6 km (1.0 mi)
- **Water level:** 1.02 m on the station's own scale (observed 25 minutes ago)
- **Discharge:** 231 m³/s (observed 25 minutes ago)

### La Marne à Saint-Maurice - Barrage (aval) [VNF]
- **Distance:** 6.8 km (4.2 mi)
- **Water level:** 27.04 m on the station's own scale (observed 25 minutes ago)

### L'Yerres à Crosne - Yerres aval - DRIEAT
- **Distance:** 16.7 km (10.4 mi)
- **Water level:** 0.01 m on the station's own scale (observed 25 minutes ago)

*Nearest station with a recent reading on each of the nearest rivers within 25 km (at most 3; `detail: "full"` shows up to 6). At most the 40 nearest stations are read. These are measured readings, separate from the modeled answer above, which may be for a different river. Each level is counted from that station's own zero. At some stations, mostly at locks and dams, that zero is sea level. A level is not the water depth, it can be below zero, and levels at two stations cannot be compared. Near the coast a level can move with the tide. Discharge is mostly calculated from the level. No flood level is given here, so a reading is not a flood warning or an all-clear.*

*Source: Hub'Eau, Hydrométrie (hubeau.eaufrance.fr): PHyC, Service central Vigicrues and the station operators, Licence Ouverte. Raw data, not validated.*
```

- **Which stations.** One station for each river, the nearest first: at most 3 rivers, or 6 at `detail: "full"`. The distance limit is always 25 km; `radius` does not change it. A nearer station with no reading that can be shown is passed over for the next one on the same river. Only the 40 nearest stations are read. Around Paris there are more, so a small river such as the Orge can be missing from an answer for the city centre
- **Which readings.** Water level and discharge, each with its own age. Many stations send a level only. A quantity that the station did not send in the last 6 hours gets no line. When its newest value cannot be used, the line reads `no current reading`
- **Age.** Most readings are 25 minutes to an hour old, some are hours old. A reading older than 3 hours is marked `stale, older than 3 hours`. A reading older than 6 hours is not shown
- **What the level is measured from.** The station's own zero. At some stations, mostly at locks and dams (`[VNF]` in the name), that zero is sea level, and the data do not say at which. So 27.04 m on the Marne beside 1.02 m on the Seine does not mean a deeper river. **It is not a water depth**, it can be below zero, and levels at two stations cannot be compared
- **Stations at dams.** In a station name, `amont` is above the dam and `aval` is below it. The two levels can differ by metres
- **Tide.** Near the coast, for example on the Garonne at Bordeaux, a level moves with the tide. The data do not say where, so read it with its age
- **Doubtful readings.** When the publisher marks the newest reading as doubtful, estimated or out of the sensor's range, its value is withheld: `not shown, because the publisher marks this reading as doubtful, estimated or out of the sensor's range`. No older value is put in its place. A station with no other value to show is passed over, without a line. In a flood a gauge is more often doubtful
- **No flood level and no forecast.** The section gives none, so a reading is not a flood warning or an all-clear
- **Overseas.** Stations there can be silent for days. Where none within 25 km has a reading from the last 6 hours, there is no section
- **When it is absent.** There is no section with a forced `source`, outside France, or where no station in range has a reading that can be shown. It is also left out with no message when Hub'Eau cannot be reached or the section is not ready within 6 seconds. In a slow hour Hub'Eau needs 5 to 20 seconds for each of the two requests. Then the first call at a place can wait 6 seconds and have no section, and a call about half a minute later normally has it. Raw coordinates need a country lookup first, and if that lookup fails the section is left out; a saved place or a `city_name` normally carries its country already. A place in another country is not sent to Hub'Eau. **Its absence says nothing about the river.** See [French River Gauge Section Failures](ERROR_HANDLING.md#french-river-gauge-section-failures)

**Returns (Sweden — measured flow, below the model answer):**

For a place in Sweden, on `source: "auto"`, a `## Measured River Flow (Sweden)` section follows the complete model answer. It comes from SMHI, the Swedish Meteorological and Hydrological Institute. It needs no key. The model answer above it does not change. At Kristianstad, in metric units:

```
## Measured River Flow (Sweden)

### Station Torsebro Övre
- **Distance:** 9.2 km (5.7 mi)
- **Basin:** Helge Å; 3,668 km² drain to this station
- **Discharge:** less than 0.01 m³/s (observed 1.2 hours ago)
- **In the hour up to that reading:** between less than 0.01 m³/s and 17.3 m³/s

### Station Köpinge
- **Distance:** 9.4 km (5.9 mi)
- **Basin:** Helge Å; 1.8 km² drain to this station
- **Discharge:** less than 0.01 m³/s (observed 1.2 hours ago)

### Station Nymölla
- **Distance:** 10.5 km (6.5 mi)
- **Basin:** Helge Å; 352 km² drain to this station
- **Discharge:** 1.8 m³/s (observed 1.2 hours ago)

*The nearest SMHI stations with a recent reading within 25 km (at most 3; `detail: "full"` shows up to 6). These are measured readings, separate from the modeled answer above, which may be for a different river. SMHI names the station and the main basin, not the river: a station that drains a small area is on a small stream. Dams and power stations can change the flow within minutes. A value can be wrong, for example when there is ice. No flood level is given here, so a reading is not a flood warning or an all-clear.*

*Source: SMHI, CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). This server chose the stations and converted the units.*
```

- **Which stations.** The nearest SMHI stations with a reading that can be shown: at most 3, or 6 at `detail: "full"`. The distance limit is always 25 km; `radius` does not change it. Stations of other owners are left out
- **Which river.** SMHI's data name the station and the main basin, not the river. The basin line gives the size of the area that drains to the station. Köpinge, with 1.8 km², is on a small stream, not on the Helge å itself. A station with no basin name has the size alone
- **Discharge only.** There is no water level. Under imperial units ft³/s and mi² stand beside m³/s and km²
- **The last hour.** SMHI's file has a value every 15 minutes. When the lowest and the highest value of the hour up to the newest one differ, a line gives both. It does not say which came first. The line is left out when SMHI sends two different values for one time of that hour. Dams and power stations can change a flow within minutes: in the example the values at Torsebro went from 17.3 m³/s to almost nothing in 45 minutes
- **Very small flows.** A flow that is not zero but would print as 0.00 reads `less than 0.01 m³/s`. `0.00 m³/s` means that SMHI published 0
- **Age.** A reading is often about an hour old. One older than 3 hours is marked `stale, older than 3 hours`. One older than 6 hours is not shown
- **Doubtful values.** A value can be wrong, for example when there is ice. A newest value that SMHI marks in another way than the ones known to this server drops the station. So does one with no number, or one in conflict with another value for the same time. No older value is put in its place
- **No flood level and no forecast.** The section gives none, so a reading is not a flood warning or an all-clear. For warnings use [get_alerts](#3-get_alerts)
- **When it is absent.** There is no section with a forced `source`, outside Sweden, or where no station in range has a reading that can be shown; Gothenburg, Umeå and Gävle, for example, have none in range. It is also left out with no message when SMHI cannot be reached or the section is not ready within 6 seconds. Raw coordinates need a country lookup when a station is in range, and if that lookup fails the section is left out; a saved place or a `city_name` normally carries its country already. SMHI receives no coordinate: the server reads one file for the whole country. **Its absence says nothing about the river.** See [Swedish River Flow Section Failures](ERROR_HANDLING.md#swedish-river-flow-section-failures)

**Returns (Czechia — measured gauges, below the model answer):**

For a place in Czechia, on `source: "auto"`, a `## Measured River Gauges (Czechia)` section follows the complete model answer. It comes from the Czech Hydrometeorological Institute (ČHMÚ, CHMI in English). It needs no key. The model answer above it does not change. At Brno, in metric units:

```
## Measured River Gauges (Czechia)

### Svratka, station Brno - Poříčí
- **Distance:** 1.5 km (0.9 mi)
- **Water level:** 0.42 m on the station's own scale (observed 32 minutes ago)
- **Discharge:** 2.4 m³/s (observed 32 minutes ago)

### Svitava, station Bílovice nad Svitavou
- **Distance:** 7.5 km (4.6 mi)
- **Water level:** 0.74 m on the station's own scale (observed 22 minutes ago)
- **Discharge:** 1.4 m³/s (observed 22 minutes ago)

### Bobrava, station Želešice
- **Distance:** 9.2 km (5.7 mi)
- **Water level:** 0.39 m on the station's own scale (observed 32 minutes ago)
- **Level in the values of the hour up to that reading:** between 0.38 m and 0.39 m
- **Discharge:** 0.13 m³/s (observed 32 minutes ago)
- **Discharge in the values of the hour up to that reading:** between 0.12 m³/s and 0.13 m³/s

*Of the stations that could be read, the nearest with a recent reading on each of the nearest rivers within 25 km (at most 3; `detail: "full"` shows up to 6). A nearer station can be missing. These are measured readings, separate from the modeled answer above, which may be for a different river. Each level is counted from that station's own zero. It is not the water depth, it can be below zero, and levels at two stations cannot be compared. Dams and weirs can change a reading within minutes. The values are raw and not validated, and a single one can be badly wrong. No flood level is given here, so a reading is not a flood warning or an all-clear. The institute's flood service is at https://hydro.chmi.cz/hpps/.*

*Source: Czech Hydrometeorological Institute (ČHMÚ), CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). This server chose the stations and converted the units.*
```

- **Which stations.** The nearest station with a reading that can be shown on each of the nearest rivers: at most 3 rivers, or 6 at `detail: "full"`. The distance limit is always 25 km; `radius` does not change it. The server asks for the nearest station of each river first, and once more for others when some of those have nothing to show, could not be read or have not come after 2.5 seconds. So a nearer station can be missing, and the text says so. Two rivers with the same name count as one
- **Own scale.** A level is counted from the station's own zero. It is not a water depth, levels at two stations cannot be compared, and a level can be below zero: it then reads `0.07 m below zero on the station's own scale`. Under imperial units levels are in feet, and ft³/s stands beside m³/s
- **The last hour.** CHMI's files have a value every 10 minutes at most stations. When the lowest and the highest value of the hour up to the reading print differently, a line gives both. It does not say which came first. The line is left out when CHMI sends two different values for one time of that hour. It is there because the values are raw: a single one can be badly wrong, and a dam or a weir can change a river within minutes
- **Age.** CHMI writes most files once an hour, so a reading is normally 10 to 80 minutes old. One older than 3 hours is marked `stale, older than 3 hours`. One older than 6 hours is not shown and does not count in the range of the hour
- **Influenced values.** When CHMI marks the newest value as influenced, for example by ice, that level or discharge is not shown. No older value is put in its place
- **No flood level and no forecast.** CHMI's files also hold model forecasts for some stations. They are never shown. The section gives no flood level, so a reading is not a flood warning or an all-clear. For warnings use [get_alerts](#3-get_alerts) or CHMI's [flood service](https://hydro.chmi.cz/hpps/)
- **When it is absent.** There is no section with a forced `source`, outside Czechia, or where no station in range has a reading that can be shown. It is also left out with no message when CHMI cannot be reached, or when no station file with a reading has come within 6 seconds. One slow file does not leave it out: the rivers whose files came are shown. Raw coordinates need a country lookup when a station is in range, and if that lookup fails the section is left out; a saved place or a `city_name` normally carries its country already. CHMI receives station numbers, never a coordinate. **Its absence says nothing about the river.** See [Czech River Gauge Section Failures](ERROR_HANDLING.md#czech-river-gauge-section-failures)

**Returns (Switzerland — measured rivers and lakes, below the model answer):**

For a place in Switzerland, on `source: "auto"`, a `## Measured Rivers and Lakes (Switzerland)` section follows the complete model answer. It comes from the Federal Office for the Environment (FOEN, BAFU in German). It needs no key. The model answer above it does not change. At Bern, in metric units:

```
## Measured Rivers and Lakes (Switzerland)

### Aare, station Bern, Schönau
- **Distance:** 1.7 km (1.0 mi)
- **Discharge:** 74.5 m³/s (10-minute mean, observed 1.4 hours ago)
- **Discharge in the values of the hour up to that reading:** between 74.5 m³/s and 74.7 m³/s

### Worble, station Ittigen
- **Distance:** 3.7 km (2.3 mi)
- **Discharge:** 0.55 m³/s (10-minute mean, observed 1.4 hours ago)

### Gürbe, station Belp, Mülimatt
- **Distance:** 8.1 km (5.0 mi)
- **Discharge:** 1.6 m³/s (10-minute mean, observed 1.4 hours ago)

*Of the stations that could be read, the nearest with a recent reading on each of the nearest rivers and lakes within 25 km (at most 3; `detail: "full"` shows up to 6). A nearer station can be missing. These are measured readings, separate from the modeled answer above, which may be for a different river. A level is the height of the water surface above sea level, not the depth, and the height of a station's zero can be wrong. A level is shown for lakes only, because the levels of some river stations differ from those on the office's own pages. Dams and power stations can change a reading within minutes. The values are raw and not checked. No flood level is given here, so a reading is not a flood warning or an all-clear. The office's own flood information is at https://www.hydrodaten.admin.ch/.*

*Source: Federal Office for the Environment FOEN (BAFU), "Hydrologische Beobachtungen", https://data.bafu.admin.ch/dataproduct-water-observations. This server chose the stations and converted the units.*
```

- **Which stations.** The nearest station with a reading that can be shown on each of the nearest rivers, canals and lakes: at most 3, or 6 at `detail: "full"`. The distance limit is always 25 km; `radius` does not change it. The server asks for the values of at most 12 stations: the nearest one on each water first, then the nearest others. A nearer station can be missing, and the text says so. FOEN's name of a station can say that only a part of the water is measured (`nur Hauptstation` means the main station only, without a side channel)
- **Rivers show the discharge, lakes the level.** The level of a river station is never shown, also when its discharge is missing, because at some of these stations it is not the level on FOEN's own pages: at one it was 4.8 m higher. So a river station with no discharge to show is left out. A water counts as a lake when FOEN's name for it says so (`Zürichsee`, `Lac Léman`, `Lago Maggiore`)
- **Above sea level.** A level is the height of the water surface above sea level. It is not a water depth. A level under 190 m is not shown, because no water in Switzerland is that low
- **10-minute mean.** Each value is the mean of 10 minutes. Under imperial units levels are in feet, and ft³/s stands beside m³/s
- **The last hour.** When the lowest and the highest value of the hour up to the reading print differently, a line gives both. It does not say which came first. The line is left out when FOEN sends two different values for one time of that hour. Dams and power stations can change a river within minutes
- **Age.** FOEN publishes these values late: they were about 1 to 2 hours old when this was written. One older than 3 hours is marked `stale, older than 3 hours`. One older than 6 hours is not shown
- **What is left out.** A negative discharge, which a canal has when it runs backwards, and a value with no known unit. No older value is put in the place of one that is left out
- **No flood level.** A reading is not a flood warning or an all-clear. For warnings use [get_alerts](#3-get_alerts) or FOEN's [hydrological data and forecasts](https://www.hydrodaten.admin.ch/)
- **When it is absent.** There is no section with a forced `source`, outside Switzerland, or where no station in range has a reading that can be shown. It is also left out with no message when FOEN cannot be reached or has not answered within 6 seconds. FOEN is often that slow: **the same call a few seconds later normally has the section**, because the late answer is kept for 10 minutes. Raw coordinates need a country lookup when a station is in range, and if that lookup fails the section is left out; a saved place or a `city_name` normally carries its country already. FOEN receives station numbers, never a coordinate. **Its absence says nothing about the river.** See [Swiss and Latvian Gauge Section Failures](ERROR_HANDLING.md#swiss-and-latvian-gauge-section-failures)

**Returns (Latvia — measured water levels, below the model answer):**

For a place in Latvia, on `source: "auto"`, a `## Measured Water Levels (Latvia)` section follows the complete model answer. It comes from the Latvian Environment, Geology and Meteorology Centre (LVĢMC). It needs no key. The model answer above it does not change. At Daugavpils, in metric units:

```
## Measured Water Levels (Latvia)

### Station Daugavpils
- **Distance:** 1.8 km (1.1 mi)
- **Water level:** 2.39 m on the station's own scale (mean of the hour that ended 1.2 hours ago)

### Station Lenderņa
- **Distance:** 6.1 km (3.8 mi)
- **Water level:** 1.03 m on the station's own scale (mean of the hour that ended 1.2 hours ago)

### Station Spīdoles
- **Distance:** 10.6 km (6.6 mi)
- **Water level:** 0.92 m on the station's own scale (mean of the hour that ended 1.2 hours ago)

*Of the stations that could be read, the nearest with a recent reading within 25 km (at most 3; `detail: "full"` shows up to 6). A nearer station can be missing. These are measured readings, separate from the modeled answer above, which may be for a different river. LVĢMC names the station, not the river: a station can stand on a river, on a lake, at a dam or where the sea moves the level. Each level is counted from that station's own zero. It is not the water depth, it can be below zero, and levels at two stations cannot be compared. The values had only a basic check. No flood level is given here, so a reading is not a flood warning or an all-clear.*

*Source: Latvian Environment, Geology and Meteorology Centre (LVĢMC), CC0 1.0 (https://creativecommons.org/publicdomain/zero/1.0/). This server chose the stations and converted the units.*
```

- **Which stations.** The nearest stations with a level that can be shown: at most 3, or 6 at `detail: "full"`. The distance limit is always 25 km; `radius` does not change it
- **No river is named.** LVĢMC gives the name of the station only. It can stand on a river, on a lake, at a dam, or where the sea moves the level, and two stations can stand on the same river. The server does not guess
- **Own scale.** A level is counted from the station's own zero. It is not a water depth, levels at two stations cannot be compared, and a level can be below zero: it then reads `0.08 m below zero on the station's own scale`. Under imperial units levels are in feet. There is no discharge
- **Mean of an hour.** Each value is the mean of one hour, and the age is counted from the end of that hour. One older than 3 hours is marked `stale, older than 3 hours`. One older than 6 hours is not shown
- **No flood level.** The values had only a basic check. A reading is not a flood warning or an all-clear. For warnings use [get_alerts](#3-get_alerts)
- **When it is absent.** There is no section with a forced `source`, outside Latvia, or where no station in range has a level that can be shown. It is also left out with no message when the portal cannot be reached or has not answered within 5 seconds, or when a country lookup is needed and fails. LVĢMC receives no coordinate and no station number. **Its absence says nothing about the river.** See [Swiss and Latvian Gauge Section Failures](ERROR_HANDLING.md#swiss-and-latvian-gauge-section-failures)

**Note:** US data provided by NOAA National Water Prediction Service (NWPS). Great Britain data provided by the Environment Agency real-time flood-monitoring API under the Open Government Licence v3, and credited in the output with the attribution that licence requires: *"this uses Environment Agency flood and river level data from the real-time data API (Beta)"*. Remaining non-US data provided by the Open-Meteo Flood API (GloFAS v4), licensed CC-BY 4.0 and credited in the output as *"River discharge data by Open-Meteo.com (CC-BY 4.0)"*. The German gauge section is provided by [PEGELONLINE](https://www.pegelonline.wsv.de/), German Federal Waterways and Shipping Administration (WSV), keyless, under the Data licence Germany – Zero – Version 2.0 (DL-DE Zero 2.0); WSV publishes it as raw data that it has not checked. The French gauge section is provided by [Hub'Eau](https://hubeau.eaufrance.fr/) (PHyC, Service central Vigicrues and the station operators), keyless, under the Licence Ouverte (Etalab); the data are raw. The Swedish flow section is provided by [SMHI](https://www.smhi.se/), keyless, under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/); the server chooses the stations and converts the units. The Czech gauge section is provided by the [Czech Hydrometeorological Institute (ČHMÚ)](https://www.chmi.cz/), keyless, under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/); the values are raw, and the server chooses the stations and converts the units. The Swiss section is provided by the Federal Office for the Environment FOEN (BAFU), ["Hydrologische Beobachtungen"](https://data.bafu.admin.ch/dataproduct-water-observations), keyless; the values are raw, and the server chooses the stations and converts the units. The Latvian section is provided by the Latvian Environment, Geology and Meteorology Centre (LVĢMC) through [data.gov.lv](https://data.gov.lv/), keyless, under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). Model discharge is **not** a gauge observation and carries no official flood-stage thresholds — do not substitute it for national flood warnings. Canada data provided by Environment and Climate Change Canada's real-time hydrometric data (MSC GeoMet), keyless, under the ECCC Data Server End-use Licence, and credited in the output with the attribution that licence requires: *"Contains information licenced under the Data Server End-use Licence of Environment and Climate Change Canada."* On `auto`, a point routes to ECCC only when it is inside a Canada routing box **and** its country resolves to Canada (a saved location's `country_code`, or a reverse-geocode lookup), so Toronto and Vancouver now get ECCC stations while Detroit, Buffalo and Seattle keep NOAA. A point with no country signal (the lookup failed) keeps the path it had before. If NWPS then finds no gauges, the answer says that coverage could not be confirmed, because the failed lookup leaves the country unknown and the US boxes also hold Toronto and Vancouver. It says that the empty answer is not an all-clear, keeps the US reading conditional ("If this location is in the United States, no NWPS gauge is within … km, and a larger `radius` may find one"), and names `source: "openmeteo"` for Open-Meteo Flood (GloFAS) model discharge. It is not an error result. A forced `source: "noaa"` in Canada still returns the NWPS coverage disclosure — the report states that NWPS gauges the US and Puerto Rico only, that no gauges is an absence of coverage rather than an absence of flooding, and names `source: "openmeteo"` — and never answers from ECCC. The same disclosure now also renders in the US territories NWPS does not gauge — being US is not sufficient, since the geocoder resolves every territory to the same `us` country code Puerto Rico gets, so coverage is decided by geography as well.

### 13. get_wildfire_info
Monitor active wildfires and fire activity for safety and evacuation planning, worldwide.

**Parameters:**
- `latitude` (required*): Latitude coordinate (-90 to 90)
- `longitude` (required*): Longitude coordinate (-180 to 180)
- `location_name` (optional): Name of a saved location — use instead of coordinates
- `city_name` (optional): Free-text place name to geocode — use instead of coordinates
- `radius` (optional): Search radius in kilometers (1-500, default: 100)
- `source` (optional): `"auto"` (default — routes by country: NIFC for the US, NASA FIRMS elsewhere), `"nifc"` (US named incidents only; finds nothing outside the US), or `"firms"` (satellite detections, works anywhere including the US — useful for fires not yet catalogued as incidents). There is deliberately no automatic cross-fallback: incidents and detections are different claims. Any other value, an empty string or `null` included, is refused before any request is made, and the error lists the valid values.
- `day_range` (optional): Days of detection history (1-5, default: 1). FIRMS path only; more than 1 day requires a configured `FIRMS_MAP_KEY` (keyless data covers the last 24 hours — the output says so). The NIFC path ignores it.
- `detail` (optional): `"summary"`, `"standard"` (default), or `"full"` — `full` shows up to 25 nearest fires/clusters instead of 5

*Coordinates not required when `location_name` or `city_name` is provided.

**Description — two data modes:**

**US locations (NIFC):** critical wildfire monitoring using NIFC (National Interagency Fire Center) WFIGS data — named incidents with fire size, containment status, and proximity-based safety assessments. Each call reads two NIFC lists at the same time:

- **Mapped fire outlines.** Each fire with an outline gets its own block, measured to its nearest edge.
- **Incident locations.** This list has one reported point for each current incident, with or without an outline. A fire that is also in the outline list is shown once, with its outline, even when that outline lies beyond the radius. This list can still give that fire its type (see **Fire type** below). Planned burns are not asked for, so a planned burn with no outline is not shown.

Most current US fires have no mapped outline, so the second list is where most of them appear.

If either list is cut short by the NIFC service (ArcGIS transfer limit), the report says *Results may be incomplete — the fire data service truncated the response.* at every detail level, and it never shows the ✅.

**Fires reported without a mapped outline.** These appear in a `## Fires reported without a mapped outline` section, after the outlined fires and before the Safety Assessment. The section starts: *Distances are to the reported point of origin. The edge of a large fire can be nearer. Fires of 10 acres or more are listed by name; that limit is this server's own.*

- **10 acres or more:** one line each, nearest first, at most 5 (25 with `detail="full"`), with the usual "N additional" note. For example: `- **Border 2** — 9108 acres (3686 hectares), 64.6 km (40.14 mi), 74% contained, discovered Jul 16, 2026`. A missing value reads `containment not reported`, `distance not reported` or `discovery date not reported`. The size is decided at one decimal, so 9.9 acres is counted and a size that shows as 10 is named.
- **Under 10 acres, or no size published:** not named, because most are dispatch numbers. One line counts them and gives the nearest, for example: *13 smaller or unsized reports (under 10 acres, or no size published). The nearest is 13.9 km (8.64 mi) away, to its reported point of origin, and was discovered 23.5 hours ago. A new fire often has no size yet.* A small fire in its first hours looks just like these, so read the count.
- **An incident complex** (several wildfires managed as one) counts as a wildfire. Its name is followed by ` (incident complex)`. A row whose type NIFC did not publish is still shown, and its line ends `type not reported`.

When no outlined fire is in range, the first line of the answer says what was found:

| What was found | What the answer says |
|---|---|
| A fire of 10 acres or more without an outline | `🔥 **Found 3 wildfires of 10 acres or more reported without a mapped outline**`, then the section and the Safety Assessment |
| Only smaller or unsized reports | `**No wildfire of 10 acres or more is reported within 100 km.**`, the count line, then `This is not an all-clear.` There is no Safety Assessment. If a list was cut short, the headline reads `**No wildfire of 10 acres or more was returned within 100 km, but the answer is incomplete.**` |
| The incident list could not be read | `**No mapped fire was found within 100 km.**` and *⚠️ The list of fires without a mapped outline could not be read, so fires may be missing from this report. This is not an all-clear.* |
| Nothing, but a list was cut short | `**No wildfire was returned within 100 km, but the answer is incomplete.**`, the truncation line, then `This is not an all-clear.` |
| Nothing, from two complete lists | `✅ **No active wildfires found within 100 km**`, the same text as before |

The table is for a point inside NIFC coverage. Outside it, or where coverage could not be confirmed (see below), the empty answer keeps its own text, and a failed or cut-short list adds its line to it.

So a ✅ appears only when both lists were read in full and neither has a fire in range. When outlined fires are in range, the count under the headline adds a line such as `Not in this count: 1 fire reported without a mapped outline (see below)`. An outlined fire of unknown type has its own count line, `1 fire of unknown type`, after the line for prescribed burns. A failed incident list adds the same ⚠️ line under the counts. A failed incident list is not an error result, and it is not cached, so the next call asks again. A failed outline list is still the error block, whatever the incident list gave (see `docs/ERROR_HANDLING.md`).

**Everywhere else (NASA FIRMS):** near-real-time satellite fire detections from VIIRS on NOAA-20 and NOAA-21, landing within ~3 hours of a satellite overpass. These are **heat detections, not managed incidents** — no fire names, sizes, or containment percentages exist, and detections can include industrial heat sources, gas flares, or agricultural burns; the output states this up front. Detections are clustered (2 km radius) so a large fire reads as one entry with a detection count, distance and 16-point bearing to its nearest detection, peak fire radiative power (MW) as the intensity signal, newest-detection age, day/night mix, and confidence summary. A result with no detections carries an explicit not-all-clear caveat — cloud cover can hide fires, and small or new fires may evade detection. Works with **zero configuration** (keyless 24 h regional data files); an optional free [`FIRMS_MAP_KEY`](https://firms.modaps.eosdis.nasa.gov/api/map_key/) upgrades to targeted queries and `day_range` up to 5. A rejected key falls back to keyless data with a disclosure note.

Without a key, the tool reads a regional data file only when that file covers the whole search circle. For any other circle it reads the worldwide file (about 7 MB for each satellite), so a fire across a region's border is not missed.

Both satellites are read on every call and their detections are merged, so counts include both satellites' passes: one fire seen on two overpasses counts every detection. A `**Satellites:**` line under the source names the satellites that contributed. Each satellite's feed is checked for freshness on every call — keyless by the data file's last-modified time, keyed by FIRMS's published latest-data date. A satellite whose feed has not updated in over a day (keyless) or for two UTC calendar days (keyed) is left out and named in a note with the date its data stops. Without a key (or with a rejected one), the clock is not enough: NASA can keep re-saving a satellite's file on time with no detections in it. So when a satellite's file for the point's region is empty, the tool also reads the start of that satellite's worldwide 24-hour file. If that file holds no detection anywhere in the world, the satellite is left out and named in the same note, as `NOAA-20: no detections anywhere in NASA's 24-hour file`. That note has no date, because the file does not say when the data stopped. An empty file for one region alone does not leave a satellite out: if the worldwide file has detections, the region is just quiet. A satellite whose request fails is named in the same note while the other's detections still show; the result is not an error. If no satellite is left, because each one is stale or has no detections anywhere, the tool returns an error saying the FIRMS satellite feeds are not currently updating, with each satellite's reason, rather than an empty answer. When a freshness check cannot be made (no last-modified time, no published date, or a worldwide file that cannot be read), the satellite is included as before.

Country routing matches `get_alerts`: saved/geocoded locations use their known country, coordinate-only requests use a cached country-level reverse lookup, and border cities inside the approximate US bounding boxes (Toronto, Vancouver) route correctly to FIRMS. When the reverse lookup fails, the country is unknown and a point inside the boxes still routes to NIFC (auto or forced `source: "nifc"`). Alaska's islands west of 180° (Amchitka, Kiska, Attu) count as inside for a forced `source: "nifc"`; on `auto` with no known country they go to FIRMS. If NIFC then returns no incidents, the answer says that this location could not be confirmed as inside NIFC coverage. It says that the empty answer is not an all-clear, keeps the US reading conditional, and names `source: "firms"` for global satellite detections. It shows no ✅ and no "currently clear" line, and is not an error result. If the incident list also failed, the ⚠️ line above is added and the sentence about no NIFC-tracked incident being found is left out. The lookup-failed note still follows. Fires found on that path, with or without an outline, render as anywhere else in the US.

**Examples:**
```
"Are there any wildfires near Los Angeles?" (latitude: 34.0522, longitude: -118.2437)
"Check for active fires near Athens, Greece"
"How close is the nearest wildfire?"
"Any satellite fire detections near my location in the last 3 days?" (day_range: 3)
```

**Returns (US / NIFC):**
- Active fires within the search radius: fires with a mapped outline, each in its own block, then fires reported without one (see above). When fires are returned but none is within the radius, the answer is one of the no-fire headlines above, never a count of zero
- Fire size in acres and hectares, or `**Size:** not reported` when NIFC publishes no mapped, final or calculated size greater than zero
- Containment percentage with a ten-cell bar showing the **completed tenths of the printed figure**, so the bar is full only at `100%` and empty below `10%`. When NIFC's outline and its incident entry for the same fire differ, the lower figure is shown and used in the Safety Assessment. A fire NIFC publishes no usable containment for reads `not reported`, with **no bar** — and still counts as **uncontained** for the safety assessment, because an unknown containment is not evidence of containment. The one exception is an old, small fire, which sets no safety tier but is always named there (see *Old fires with no containment figure* below)
- Distance from query location to each fire, in kilometres and miles (for a fire reported without an outline, always to its reported point of origin) — the miles figure is derived from the **displayed** kilometres at two decimals, so it can never disagree with the km figure or the tier beside it. The distance is to the **nearest point of the fire's mapped perimeter**, and is `0.0 km` when the location is inside it. Where NIFC publishes no usable perimeter, it is to the **reported point of origin**. A `**Measured to:**` line beneath every outlined fire's distance names which, and says so in words when the location is inside the perimeter
- A mapped fire with neither a usable perimeter nor a usable point of origin takes the reported point of the same fire from the incident list, when that point is within the radius. It then has the lower of the two containment figures
- A fire with no usable place in either list, or whose outline has none and that shows as 100% contained, is still listed, with `**Distance:** not reported`, after every located fire
- The reported point of origin, labelled `**Point of Origin (reported):**`, when NIFC publishes a usable one
- Discovery date and days active. When NIFC publishes no usable discovery date, the line reads `**Discovery Date:** not reported` and the days-active line is omitted
- **Fire type:** Wildfire, `Wildfire (incident complex)` for a group of wildfires under one command, Prescribed Fire, or Unknown. For a fire with an outline:
  - An outline that says wildfire or incident complex is believed.
  - If the outline has no known type, an incident-list entry for the same fire (same IRWIN id) that says wildfire or complex decides.
  - If the outline says prescribed burn and the incident list says wildfire or complex, the list decides. The line names both, for example `**Type:** 🔥 Wildfire (the incident list says wildfire, the mapped outline says prescribed fire)`, or `**Type:** 🔥 Wildfire (incident complex; the incident list says incident complex, the mapped outline says prescribed fire)`.
  - Otherwise the outline stands, including when the incident list could not be read: a prescribed burn, or Unknown.
  - A prescribed burn sets no safety tier. A fire of unknown type is assessed as a wildfire. When it sets the tier, the assessment adds: *The fire that sets this level has no recognized type in these results. It is assessed as a wildfire.*
- Location details (state, county, city)

**Returns (elsewhere / FIRMS):**
- Detection clusters within search radius, the one with the nearest detection first
- A `**Satellites:**` line naming the satellites that contributed, and a note naming any satellite left out (stale, or no detections anywhere in its keyless worldwide file) or whose request failed
- Per cluster: detection count, distance + bearing to its nearest detection (a cluster of two or more says so in a `**Measured to:**` line), the centre of the cluster (`**Center:**`, the middle of its detections), peak fire radiative power (MW), newest detection age, day/night mix, confidence summary, the satellites that detected it. As on the NIFC path, the miles figure is derived from the **displayed** kilometres at two decimals
- The fire danger forecast below, for points in its area (automatic)

**Fire danger forecast (EFFIS):** for a point in Europe, North Africa or much of the Middle East, the satellite answer is followed by a `## Fire Danger Forecast (EFFIS)` section. It needs no parameter and no key, and it is the same at every `detail` level. It shows the Fire Weather Index (FWI) that the European Forest Fire Information System (EFFIS, Copernicus) publishes from the ECMWF forecast, for today and the next two days in the point's local calendar:

```
## Fire Danger Forecast (EFFIS)

*Fire Weather Index from the ECMWF forecast for the grid cell (about 8 km), with EFFIS's danger classes. It rates how readily a fire would start and spread in the forecast weather. It does not say whether a fire is burning, and EFFIS's answer carries no issue time.*

- **Sat Dec 12:** High (FWI 22.4)
- **Sun Dec 13:** High (FWI 29.9)
- **Mon Dec 14:** High (FWI 26.5)

*Source: European Forest Fire Information System (EFFIS), Copernicus Emergency Management Service, © European Union, CC BY 4.0. FWI rounded to one decimal.*
```

The class is EFFIS's own, read from the FWI as displayed, so the two can never disagree:

| Class | FWI |
|---|---|
| Low | below 11.2 |
| Moderate | 11.2 to 21.2 |
| High | 21.3 to 37.9 |
| Very High | 38.0 to 49.9 |
| Extreme | 50.0 to 70.0 |
| Very Extreme | above 70.0 |

- **It is not the safety tier.** The class rates the forecast weather. The safety tier below rates the distance to detected fires. The two can differ: a HIGH ALERT can stand above a Low class, and the Low class does not lower it.
- **When it appears.** Only under a satellite (FIRMS) answer, for a point from 25°N to 72°N and 25°W to 50°E. It is not shown on the NIFC path, under a satellite answer that failed, or in `get_weather_summary`.
- **Missing days.** A day with no usable value reads `not available` while another day has one. When EFFIS publishes no value for the grid cell on any of the three days, the section says so in place of the list: `EFFIS publishes no fire danger value for this grid cell for today or the next two days. That is not a low-danger rating.` EFFIS's answer gives no reason.
- **When it is absent.** If no day has a value and any request failed or came back empty, the section is left out with no message. Its absence says nothing about the fire danger.

**Both modes** include the 4-level safety assessment, banded on the distance of the nearest fire that can set a tier (NIFC) or the distance of the nearest detection (FIRMS) **as displayed** (rounded to 0.1 km), so the tier can never disagree with the number shown:
- **EXTREME DANGER** (≤5 km): Evacuate if advised
- **HIGH ALERT** (>5–25 km): Prepare for evacuation
- **CAUTION** (>25–50 km): Monitor conditions
- **AWARENESS** (>50 km): Stay informed

On the NIFC path the tier is banded on the distance to the mapped perimeter, so a large fire whose edge is near selects the tier its edge earns, however far away it started. A fire whose containment **displays** as `100%` is excluded from the assessment, and the report says so by name; the tier keys on the nearest fire that is not, apart from the old fires described below. A wildfire with no published location selects **no** tier, because a tier is a claim about a distance. The assessment names it instead and says not to read the section as an all-clear; when it is the only uncontained wildfire, no tier line is printed at all.

The tier can come from a fire past the display limit of its own list (5 entries, or 25 at `detail="full"`). The assessment then names it directly after the tier: *The fire that sets this level is Ridge, 18.4 km away. Its entry is not among those listed above.* When that fire is mapped without a usable perimeter, one more line follows: *NIFC published no usable perimeter for this fire. Its distance is to the reported point of origin, and its edge can be nearer.* When a nearer fire sets the tier only because its incident entry has a lower containment than its outline, the fire that would have set the tier is named too, if its entry is not listed, with the same note about its distance and one when it has no recognized type: *Another wildfire, Ridge, 18.4 km away, is not reported as contained either. Its entry is not among those listed above.*

A fire reported without an outline at 10 acres or more takes part in the assessment like an outlined wildfire, under the same rules, measured to its reported point of origin. When it sets the tier, the assessment adds: *The fire that sets this level has no mapped outline. Its distance is to the reported point of origin, and its edge can be nearer.* At the same distance, an outlined fire sets the tier first. A report under 10 acres or with no size never sets a tier: most are dispatch records with a size near zero or none, and a tier over them would teach the reader to ignore it. When one may be nearer than the fire that set the tier, or none set one, the assessment adds: *Smaller or unsized reports listed above are not part of this assessment.* When a list was cut short or could not be read, the all-contained sentence says so: *ℹ️ All fires listed are 100% contained, but the list is incomplete.* When a fire that the assessment leaves out (a planned burn, a small report) is also in range, at any distance, the contained-fire sentences speak only for the fires assessed, also when every list is complete: *ℹ️ All wildfires included in this assessment are 100% contained.* When a list was cut short or could not be read, ` The list is incomplete.` follows. The sentence about a contained nearest fire then reads *ℹ️ Nearest wildfire included in this assessment (…) is 100% contained and excluded from the danger assessment.*, as it does on any incomplete answer.

**Old fires with no containment figure.** NIFC can list an incident for months after the fire, with no containment figure, so such a fire does not set a tier. All four of these must be true:

- NIFC publishes no usable containment figure
- it was discovered more than 30 days ago (`**Days Active:**` of 31 or more)
- its size is known and shows as under 1,000 acres. For a fire with an outline this is the largest of the sizes NIFC publishes, mapped or reported, so it can be larger than the size printed
- its discovery date is usable and not in the future

For a fire with an outline, the incident list's own entry for it is read too. If that entry has a containment figure, 1,000 acres or more, or a newer discovery date, the fire keeps its place.

Every other fire keeps its place in the assessment: one with any figure below 100%, one of 1,000 acres or more, a newer one, or one with no size or no discovery date. The 30-day and 1,000-acre limits are this server's own, not NIFC's.

A missing figure does not mean that a fire is out, so it stays in the list and in the counts, and the assessment names it, for example: *⚠️ 1 wildfire in this search area (Red Stone, 12.4 km) does not set a danger level: it was discovered more than 30 days ago, is under 1,000 acres, and has no published containment figure. It can still be burning. The 30-day and 1,000-acre limits are this server's own.* Up to five are named, nearest first, then the number of others. If no other fire sets a tier, the assessment starts *ℹ️ **No danger level was set.** This is not an all-clear.* It never says that all fires are contained while such a fire is in range.

**Note:** US data from NIFC WFIGS (Wildland Fire Interagency Geospatial Services); global detections from NASA FIRMS (Fire Information for Resource Management System); fire danger forecast from the [European Forest Fire Information System (EFFIS)](https://forest-fire.emergency.copernicus.eu/), Copernicus Emergency Management Service, © European Union, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Always consult official sources for evacuation orders — in the US, https://inciweb.nwcg.gov/

### 14. save_location
Save a location with an alias for easy reuse in weather queries.

**Parameters:**
- `alias` (required): Short name for the location (e.g., "home", "work", "cabin"). Max 50 characters.
- `location_query` (optional): Location to geocode and save (e.g., "Seattle, WA", "Paris, France"). Must be text. Not required if latitude/longitude provided. When both are given, the query is looked up, the coordinates are not used, and the response says so.
- `latitude` (optional): Latitude if providing coordinates directly. Not required if location_query provided.
- `longitude` (optional): Longitude if providing coordinates directly. Not required if location_query provided. Both coordinates follow the same rule as in the weather tools: two JSON numbers, or neither. This also holds beside a `location_query`. An empty string is an error too; leave a coordinate out or send `null`.
- `name` (optional): Display name (required when using latitude/longitude directly). Must be text. An empty or whitespace-only `name` is treated as not supplied — it keeps the current name on an update and uses the geocoded name on a new save; it cannot be cleared.
- `activities` (optional): Activities you do at this location (e.g., ["boating", "fishing"]). Helps AI provide relevant weather information. Each activity max 50 characters.

**Description:**
Saves a location to persistent storage (`~/.weather-mcp/locations.json`) for easy reuse. Accepts either a location query or direct coordinates. A location query is looked up the same way as `city_name` and `search_location`: Census.gov for a US address, then Nominatim (OpenStreetMap), then Open-Meteo. Running `search_location` with the same text shows the place a save will store. When the text is a bare name that well-known towns in other countries share, the response names up to three of them and says that only the place above was saved; nothing about them is stored. If the lookup fails, nothing is saved. Once saved, the location can be used in any weather tool by providing `location_name` instead of coordinates.

**Smart Updates:** If the alias already exists and you only provide `name` and/or `activities` (without location details), it will update just those fields while preserving all coordinates and metadata. This makes it easy to add activities or rename locations without re-specifying the full address. A call with a single coordinate, a quoted coordinate or a `location_query` that is not text is refused and changes nothing; it is never taken as an update of details. The same holds for a place under a name that this tool does not have: send a place name as `location_query`, not as `city_name` or `location`. A detail such as `state` beside new `notes` is refused too, and nothing is saved. `name` is the one field an empty value does not clear.

**Shared across your MCP clients.** `~/.weather-mcp/locations.json` is one file per machine, and every client you have configured reads and writes it. A save made in one client is visible to the others on their very next call — the file is read on every operation, so nothing needs restarting. Two saves made at the same moment resolve last-writer-wins on that one update; the file always stays valid. The server creates the file so that only your account can read it. If the file already existed, it keeps the permissions it had.

**Limits.** A save that would go over a limit is refused before anything is written, and the message names the field and the limit. Lengths count characters.

| Field | Limit |
|---|---|
| `alias` | 50 characters |
| `name`, `description` | 500 characters each |
| `notes` | 2,000 characters |
| `alternateNames` | 20 entries, 100 characters each |
| `activities` | 20 entries, 50 characters each |
| Geocoded `timezone`, country, region and county | 200 characters each |
| Saved locations | 100 |

The 100-location limit applies to a **new** alias only. An update, a replacement and `remove_saved_location` work at any count, so a file edited by hand past 100 can still be repaired and trimmed. If a geocoded name is longer than 500 characters, pass a shorter `name`.

A file written before these limits existed, or edited by hand, can hold a field that is over its limit. That entry still lists, shows and works in every weather tool. The next `save_location` to that alias is refused, naming the stored field, its limit and its current length, until the same call shortens or clears the field. There is no exemption for a field the call does not change.

The whole file must fit in 16 MiB of UTF-8, the most that the server reads. If indentation would take it over that limit, the server writes compact JSON. If that is too large as well, the save is refused and the old file stays as it was. Only a file edited by hand can get that large.

**An unreadable file is refused, never replaced.** If `locations.json` exists but cannot be read or parsed, every saved-locations tool reports the error (and names the path, except to a caller over HTTP), and the file is left exactly as it is — not renamed, not copied, not overwritten. A file that does not exist yet is simply an empty store. If the server cannot open the folder, it cannot tell whether the file exists, so it reports the error instead. See [ERROR_HANDLING.md](./ERROR_HANDLING.md#saved-locations-file-unreadable).

**A malformed entry is named, never dropped.** If a hand edit leaves one entry with a value the server cannot show, `list_saved_locations` and `get_saved_location` name that alias and the field at fault, and every other alias keeps working. `remove_saved_location` or a repair in the file clears it. A saved alias whose coordinates are not numbers, or whose whole entry is not an object (a hand-edited `null`, number or string), is refused by every weather tool with a message naming the alias — including when it is `WEATHER_DEFAULT_LOCATION`, which is never geocoded as a place name instead. A saved or updated date that is missing or cannot be read shows as `not known`.

**`save_location` replaces an entry the server cannot read.** Saving to that alias with location details (`location_query`, or `latitude` + `longitude` + `name`) writes a fresh record. If the stored entry was not an object, the response says `Replaced a saved entry that could not be read.` If it was an object with one optional field of the wrong type, that field is left out of the new record and the response names it (``Not kept from the stored entry because it was malformed: `alternateNames`.``); a field you supply in the same call is written as usual. A save with no location details cannot repair an entry that has no usable name or coordinates, so it is refused with a message asking for them. See [ERROR_HANDLING.md](./ERROR_HANDLING.md#saved-location-entry-malformed).

**Examples:**
```
"Save my home location in Seattle, WA"
  → save_location(alias="home", location_query="Seattle, WA")

"Save the cabin at Lake Tahoe"
  → save_location(alias="cabin", location_query="Lake Tahoe, CA")

"Save coordinates 47.6062, -122.3321 as my office"
  → save_location(alias="office", latitude=47.6062, longitude=-122.3321, name="Seattle Office")

"Save the lake house where we go boating and fishing"
  → save_location(alias="lake_house", location_query="Lake Tahoe, CA", activities=["boating", "fishing"])

"Save my favorite hiking spot"
  → save_location(alias="trail", location_query="Mt. Rainier, WA", activities=["hiking", "camping", "photography"])

"Add more activities to the cabin" (smart update - no location needed)
  → save_location(alias="cabin", activities=["boating", "fishing", "hiking", "swimming"])

"Rename my campsite" (smart update - no location needed)
  → save_location(alias="campsite", name="Yosemite Valley Campground")
```

**Returns:**
- Confirmation of save with location details
- Coordinates, timezone, and administrative region
- Usage examples showing how to use with weather tools

### 15. list_saved_locations
View all saved locations.

**Parameters:** None

**Description:**
Lists all locations saved in your persistent storage with their aliases, names, coordinates, and save dates. Helpful for seeing what location names are available for use with weather tools.

**Examples:**
```
"Show my saved locations"
"What locations do I have saved?"
"List all my saved places"
```

**Returns:**
- List of all saved locations with full details
- Usage examples for each location
- Total count of saved locations

### 16. get_saved_location
Get details for a specific saved location.

**Parameters:**
- `alias` (required): The name of the saved location to retrieve (e.g., "home", "work")

**Description:**
Retrieves detailed information about a specific saved location, including coordinates, timezone, region information, and save/update timestamps.

**Examples:**
```
"Show details for my home location"
"What are the coordinates for my cabin?"
"Get info about my work location"
```

**Returns:**
- Location name and coordinates
- Timezone and administrative regions
- Save and update timestamps
- Usage examples

### 17. remove_saved_location
Remove a saved location.

**Parameters:**
- `alias` (required): The name of the saved location to remove (e.g., "home", "work")

**Description:**
Permanently removes a saved location from storage. The location data is deleted and can no longer be used with weather tools unless saved again.

**Examples:**
```
"Remove my work location"
"Delete the cabin from saved locations"
"Remove home"
```

**Returns:**
- Confirmation of removal
- Count of remaining saved locations

### 18. get_aviation_weather
Aviation weather for an airport or a point, worldwide: the SIGMET and G-AIRMET hazards whose area contains the point, the TAF, the TAF airport's latest METAR, and nearby pilot reports (PIREPs). **Not an official flight briefing.**

In the `full` and `all` presets, not in `basic` or `standard`. Alias: `aviation` (`ENABLED_TOOLS=basic,+aviation`).

**Parameters:**
- `station` (optional): A four-character ICAO airport identifier, for example `"KJFK"` or `"EGLL"`. Letters and digits only; lower case is accepted and upper-cased. Use it **instead of** a location, never with one.
- `latitude` / `longitude` (optional): Coordinates of the point
- `location_name` (optional): Name of a saved location
- `city_name` (optional): Free-text place name to geocode

Give a `station` or a location, not both. A `station` beside any location field is refused with `Provide either station or a location (latitude and longitude, location_name, or city_name), not both.` before any request or geocode. With neither, the server's `WEATHER_DEFAULT_LOCATION` is used, as in every other tool. With neither and no default (an empty field counts as not given), the call is refused before any request, and the error names `station` first, then the location inputs. There is no `detail`, `units` or `source` parameter. A `city_name` of `"KJFK"` is geocoded like any other text, so pass an airport as `station`.

**The reference point.** A `station` is looked up at the Aviation Weather Center, and its position is the point every distance and every hazard test uses. An unknown station is an error that names it: `Station "ZZZZ" was not found at the Aviation Weather Center. Check the four-character ICAO identifier, for example KJFK or EGLL.` A malformed one (`"JFK"`, `"KJFK,EGLL"`) is refused before any request. A location request echoes the resolved place in a `**Location:**` line, as other tools do.

**The reply, in this order:**

1. **`## Hazards at this point`** — `### SIGMETs`, then `### G-AIRMETs`. An advisory is listed when it is valid now and its area contains the point. A SIGMET over the point that is issued and starts later is listed after those, under `**Issued and not valid yet:**`, with its start (with seconds when they are not 0). One that starts later and could not be tested, because of its area or its end, is named with its start, at most 5 of them, after the current ones that could not be tested. Those whose end cannot be read go first, and up to 10 of them are named. A current one that began while the requests ran is named after the others. The sentence about none then reads `No SIGMET that is valid now contains this point.` Hazards come first because an advisory over the point is the reason to read the rest.
   - **SIGMETs** come from the Aviation Weather Center's combined feed: US domestic and international SIGMETs together. Each match shows the hazard code with an English gloss (`TS (thunderstorms)`, `TURB (turbulence)`), the qualifier, the FIR, the issuing office and series, the altitude band, the valid window and the raw SIGMET verbatim. Where the raw text has the tops above a level (`TOP ABV FL490`), the band reads `tops above 49,000 ft (FL490)` and gives no upper limit. An area that crosses 180° longitude is tested on both sides of the line.
   - **G-AIRMETs** are read from the snapshot valid now. Each match shows the hazard with a gloss (`TURB-HI (turbulence at or above FL180)`, `IFR (ceiling below 1,000 ft or visibility below 3 SM)`), the product (SIERRA, TANGO, ZULU), the severity, `amended` for an amendment, the altitude band (`surface`, feet, or the freezing level with its own bounds, as in `from the freezing level (surface to 12,000 ft) up to 18,000 ft (FL180)`; a freezing-level area gives its one height, `freezing level at the surface`), the snapshot's valid time and the `Due to:` text. G-AIRMETs have no raw text. Freezing-level contour lines are not areas and are never listed.
2. **`## TAF — <airport> (<ICAO>)`** — the issue time, the valid period, the raw TAF verbatim, and one decoded line per forecast group (up to 40): its time window, change type (`Initial`, `FM (from)`, `TEMPO (temporary)`, `BECMG (becoming, by …)`, `PROBnn (nn% probability)`), wind, visibility, the ceiling (the lowest broken, overcast or obscured layer, or a vertical visibility) and the weather string (a token the AWC decoder reports but the raw TAF does not contain as a whole word is dropped, so a `GRID` remark never reads as hail). Groups are decoded from the feed's fields by name, never by parsing the raw text. A group whose cloud list is empty states nothing about ceiling, so its line has no ceiling clause; `no ceiling` appears only when the group lists cloud layers and none of them is a ceiling. A broken, overcast or obscured layer with no height reads `ceiling height not stated`; beside a layer with a height the line keeps that height and says that the ceiling can be lower, as in `ceiling 3,000 ft (OVC), or lower: another layer has no height stated`.
   - With a `station` that publishes a current TAF, that TAF is shown.
   - With a `station` that publishes none, the section says `No current TAF is published for <ICAO>. The nearest TAF airport is <ICAO>, <n> nm <bearing> of <ICAO>.` and shows that airport's TAF.
   - With a location, the nearest airport with a current TAF is found by a widening search (0.5°, 2° and 5°) and named with its distance and bearing (`less than 1 nm from this point`, with no bearing, when it rounds to 0 nm). An airport more than 54 nm (100 km) away adds a line that its forecast may not describe conditions at the point.
   - Beyond 135 nm (250 km): `No TAF-issuing airport within 135 nm (250 km) of this point. That is a statement about distance, not about the weather.`
3. **`## Latest METAR — <ICAO>`** — the TAF airport's latest METAR, raw, verbatim. From 2 hours of age on the heading says how old it is, as in `## Latest METAR — EGPI (5.7 hours ago)`: an airfield that is closed sends none. `No current METAR for <ICAO>.` when it has none. This section is absent when no TAF airport was chosen (none is near, or the TAF lookup failed).
4. **`## Pilot reports (PIREPs)`** — reports within 100 nm (185 km) of the point from the last 3 hours, newest first, at most 10, then `<n> more within range, not shown.` Each shows the time, distance and bearing (`less than 1 nm from this point` at 0 nm), height, aircraft type, any turbulence or icing intensity as reported (both, when the report gives two: `turbulence LGT CHOP and MOD CHOP`; a second value that is negative is only in the raw report), `**URGENT**` for an urgent PIREP, and the raw report verbatim. With none: `None reported within 100 nm in the last 3 hours. A PIREP is one aircraft's report, so none reported says nothing about conditions.` A report with no usable time or position, or dated more than 5 minutes ahead of now, is left out and counted (`<n> reports without a usable time or position left out.`). When one request returns the feed's maximum of 400 reports, a line says older reports may be missing.
5. **A footer**: the data source, a line that times are UTC and quantities are aviation units, and the not-a-briefing line, which names Flight Service (1-800-WX-BRIEF, 1800wxbrief.com) in the United States or your national aeronautical briefing service.

**Aviation units and UTC, always.** Wind is in knots, visibility in statute miles, heights in feet with the flight level beside any height from 18,000 ft (`24,000 ft (FL240)`), distances in nautical miles. Every time is UTC, written `2026-11-28 21:00Z`. `WEATHER_UNITS` and the per-unit settings do not change this tool's output: a TAF's 2 SM converted to 3.2 km is a number that appears on no chart or briefing.

**Raw text is verbatim.** Each raw TAF, METAR, SIGMET and PIREP is shown exactly as published, inside a code fence long enough that no backtick in the text can close it.

**Coverage.**
- **G-AIRMETs cover the contiguous United States and its coastal waters only.** Every empty G-AIRMET part says so. A point clearly outside that area (Honolulu, Anchorage, anywhere outside North America) is told `This point is outside that area, so this tool has no AIRMET information for it. This is not an all-clear. This tool reads no AIRMET product for Alaska, Hawaii or any other region.` The server's test for "outside" is drawn wide so that it is never wrong, so it makes no claim about points near the edge of that area: Juneau, San Juan, Toronto and Mexico City are inside the test. For such a point with no matching area, the "none" is conditional: `No G-AIRMET contains this point in the snapshot valid <Z> (<n> areas in that snapshot). G-AIRMETs cover the contiguous United States and its coastal waters only. If this point is outside that area, this tool has no AIRMET information for it; that is not an all-clear.` Containment is tested for every point whatever that test says.
- **International SIGMETs are as received by the US Aviation Weather Center**, and not every flight information region sends them. A no-match answer says so.
- **TAFs and METARs** follow airports worldwide. Open ocean and remote land have none near.

**What is never an all-clear.** The hazard parts are safety data, so every state in which the server cannot vouch for the answer says so in place of the categorical `No SIGMET contains this point.` or `No G-AIRMET contains this point …`:
- **A feed that could not be retrieved:** `SIGMETs could not be retrieved (<reason>). This is not an all-clear.` or the same for G-AIRMETs. The server asks for three G-AIRMET snapshots (forecast hours 0, 3 and 6). When one or two fail, the point is still tested against the hours that answered (unless the feed is larger than the server evaluates, below), matches are listed with their snapshot time, and each failed hour has its own line, `G-AIRMET snapshot valid <YYYY-MM-DD HH:MMZ> (forecast hour +<N>) could not be retrieved (<reason>). This is not an all-clear.` The time is the failed hour's snapshot in the forecast cycle that the other hours answered, written as a match's snapshot time is. The line gives only the forecast hour when the hours that answered do not fix one forecast cycle, when that cycle may already have been replaced (it is 5 h 30 min old or more, so the failed request may have been for the next cycle), or when the feed is over the evaluation limit: `G-AIRMET forecast hour +<N> could not be retrieved (<reason>). This is not an all-clear.` The part never says "none" then. The whole G-AIRMET part fails only when all three fail. An hour whose request came back with no body is reported as `AviationWeather API returned an empty response`.
- **A feed that returned nothing, or nothing valid now:** `… Treat this as unconfirmed, not as an all-clear.`
- **An advisory whose area or valid time cannot be read:** the SIGMET part says `No SIGMET with a usable area contains this point (<tested> of <current> current SIGMETs tested).`, and the G-AIRMET part `No G-AIRMET with a usable area contains this point.` Each such advisory is named (at most 10, then `and <n> more`), and the part ends `These could not be tested against this point. This is not an all-clear for them.` The AWC decodes some SIGMETs to a single position (a volcanic-ash SIGMET to its volcano, a point observation to its point), so this list is usual, not a fault. A SIGMET named for its area carries the distance and bearing of its nearest stated point, `(nearest stated point 22 nm WSW of this point)`, and the list runs nearest first. The distance is for you to read; nothing is left out because of it.
- **A feed larger than the server evaluates** (over 2,000 items): none is evaluated, and the part says so.
- **A G-AIRMET feed that is changing forecast cycles:** the point is tested against both the current and the next snapshot, matches are listed with their snapshot time, and the part says the snapshot is incomplete and to ask again in a few minutes.
- **A G-AIRMET feed that cannot be confirmed complete:** at least one of the three snapshot requests returned an empty array while another did not, or an advisory carries no forecast hour or a valid time that does not exist (29 February 2026), so a cycle change cannot be ruled out. The point is tested as for a cycle change, and the part says which of the three it is, that areas not listed may still apply, and that this is not an all-clear.
- **A G-AIRMET feed that is not current:** when the feed is not changing forecast cycles and no snapshot is valid now and the next is more than 3 hours away, or the newest snapshot already valid is more than 3 h 15 min old, the part says `The G-AIRMET feed is not current: its latest snapshot is valid <time>.`, or `The G-AIRMET feed is not current: no snapshot has a usable valid time.` when no snapshot has one, and adds `This is not an all-clear.` Advisories whose valid time cannot be read are named there too. When one of them has a time that does not exist and another snapshot can be read, the areas of the current and the next snapshot are listed below that sentence. When the first snapshot of a new cycle is not valid yet but is at most 3 hours away, the part does not call the feed not current: that snapshot is read and the part says so. It still says no snapshot is valid yet when a forecast hour failed or came back empty, or an advisory has no forecast hour, and the line for that comes after it: the next snapshot is read when its request answered, and when its own request failed the part opens with `No G-AIRMET snapshot is valid yet.` alone and the failed-hour line names that snapshot as not retrieved. Two states have no such opening: a forecast-cycle change, where the part lists any matches, the cycle-change sentence and any failed-hour lines; and a next snapshot known only from a failed hour, with no answered advisory valid at its time, when the forecast cycle is 5 h 30 min old or more, where the failed-hour line gives the forecast hour only. When an answered advisory is valid at the next snapshot's time, the part names that time and reads it at any cycle age.

A failed TAF lookup renders `TAF could not be retrieved (<reason>).`, never the "no TAF airport within …" sentence. A failed METAR or PIREP lookup is one line (`METAR for <ICAO> could not be retrieved.`, `Pilot reports could not be retrieved.`) and the rest of the reply is unchanged. See [ERROR_HANDLING.md](./ERROR_HANDLING.md#aviation-weather-not-an-all-clear-states).

**Not in this tool:** route hazards between two points, winds and temperatures aloft, Center Weather Advisories, AIRMET text bulletins, Alaska AIRMETs, NOTAMs, and VFR/IFR flight-category colouring. `get_weather_summary` has no aviation section.

**Examples:**
```
"What's the TAF for JFK?"                               → station: "KJFK"
"Any SIGMETs or AIRMETs over Denver right now?"         → city_name: "Denver, CO"
"Are pilots reporting turbulence near 39.7, -104.99?"   → latitude: 39.7, longitude: -104.99
"Heathrow forecast and hazards"                         → station: "EGLL"
```

A captured reply for a station and for a point is in [`examples/aviation-briefing.md`](../examples/aviation-briefing.md).

**Note:** Data from the NOAA Aviation Weather Center (aviationweather.gov), keyless. TAFs and the airport's METAR are cached for 10 minutes, station details for 24 hours, and the hazard feeds and PIREPs for 5 minutes. The hazard feeds are fetched whole and shared by every location, so a busy client fetches each at most once per 5 minutes. This is **not an official flight briefing**: for flight planning, get a briefing from an official source.

---

### 19. get_space_weather
Space weather from the NOAA Space Weather Prediction Center (SWPC), for any point on Earth: the current planetary Kp index and NOAA's geomagnetic storm, radio blackout and solar radiation storm scales, the SWPC watches and warnings in effect and the warnings that have not started yet, a Kp outlook for the rest of today and the next UTC days, and the probability of aurora overhead at the point from NOAA's OVATION model, with whether it is dark there now. It answers "can I see the aurora tonight?" with NOAA's numbers. It does not give a visibility verdict.

In the `full` and `all` presets, not in `basic` or `standard`. Aliases: `space_weather`, `aurora`, `kp` (`ENABLED_TOOLS=basic,+aurora`).

**Parameters:**
- `latitude` / `longitude` (optional): Coordinates of the point
- `location_name` (optional): Name of a saved location
- `city_name` (optional): Free-text place name to geocode

The location only. There is no `detail`, `units`, `source` or date parameter. With no location, the server's `WEATHER_DEFAULT_LOCATION` is used, as in every other tool. A name-based request echoes the resolved place in a `**Location:**` line.

**The reply, in this order:**

1. **`## Geomagnetic Activity Now`**
   - `**Planetary Kp:** 2.00 (estimated, 3-hour period from 2026-11-30 21:00Z)`. The value is the latest observed or estimated row of NOAA's planetary Kp file whose 3-hour UTC period contains the present time. A predicted row never supplies the current reading. At Kp 5 or above, the line adds NOAA's storm level, for example ` — G1 (Minor)`: the `noaa_scale` NOAA publishes on the row, or NOAA's Kp thresholds, applied to the number as shown, when the row publishes none (G1 at Kp 5, G2 at 6, G3 at 7, G4 at 8, G5 at 9).
   - `**NOAA geomagnetic storm scale:** below G1 (none) (as of 2026-11-30 21:00Z)`. This is the G scale from NOAA's scales file, as published, with its time. A level of 1 to 5 reads `G1 (Minor)` and so on. When the file has no usable G entry, or its newest observed entry is not from today (UTC), the line says `not published`, so an old or future-dated scale is never shown as the current one.
   - `**NOAA radio blackout scale:** below R1 (none) (as of 2026-11-30 21:00Z)` and `**NOAA solar radiation storm scale:** below S1 (none) (as of 2026-11-30 21:00Z)`. These are the R and S scales from the same entry of the same file, with the same rules: a level of 1 to 5 reads `R1 (minor)` or `S1 (minor)` with the file's own text, and a value the entry does not publish reads `not published`, with no time.
2. **`## SWPC Watches and Warnings`** — what is in effect now in SWPC's message log, and what is issued and not started yet, computed on every call from the log's last 30 days. NOAA's log can hold one message several times; an exact repeat is read once.
   - The geomagnetic storm watch: `**Geomagnetic storm watch** (issued 2026-12-02 17:03Z): Sat Dec 5: G1 (Minor)`. Only the newest watch counts, because each SWPC watch supersedes the ones before it. It is in effect while one of its days from today (UTC) on is G1 or higher, and only those days are listed. A cancelled watch is not in effect; one that SWPC issues again after the cancellation is. With no watch: `**Geomagnetic storm watch:** none in effect.`
   - The warnings: `**Warnings in effect:**`, then one line per warning, for example `- Valid 2026-12-04 04:29Z to 2026-12-05 12:00Z (extended): WARNING: Geomagnetic K-index of 4 expected`. A warning is in effect from its valid-from time to the end of its valid-to minute. An extension replaces the warning it extends and carries its new end time and `(extended)`; an extension that SWPC issues again under the same serial replaces only the earlier issue, and no extension replaces a warning issued after it. An extension that starts later than the warning it extends replaces it only from its own start: until then the first warning stays in this list to its own end, and the extension is in the list below. If SWPC cancels such an extension before it starts, the first warning stays to its own end. A cancelled warning is not in effect; one that SWPC issues again under the same serial after the cancellation is. With no warning: `**Warnings:** none in effect.`
   - The warnings that SWPC has issued and that have not started: `**Warnings issued, not started yet:**`, then one line per warning by start time, for example `- Starts 2026-12-24 09:00Z, valid to 2026-12-24 23:59Z: WARNING: Geomagnetic K-index of 7 or greater expected`. Such a warning is **not in effect now**. It moves to the list above at its start time. An extension adds `(extended)`, and it replaces the warning it extends when it starts no later than that warning. A cancelled warning is not listed. The list is left out when there is none, which is usual. When there is one and no warning is in effect, the line above reads `**Warnings:** none in effect now.`
   - With no watch, no warning in effect or to come, and nothing unreadable, the section is one sentence with the time of the log's newest message: `No SWPC watch or warning is in effect in NOAA's feed (newest message 2026-12-04 23:13Z).`
   - A watch or warning message the server cannot read is named under `**Could not be read** — whether these are in effect is unknown; not an all-clear:`, for example `- SWPC message WARK04, serial 5462, issued 2026-12-04 23:13Z`. While one is listed, its kind does not read `none in effect`. When an unreadable watch message is newer than the watch shown, the watch line says a newer watch message could not be read and may supersede it.
   - `### Alerts and summaries, last 24 hours` — the SWPC alerts and summaries issued in the last 24 hours, newest first, for example `- 2026-12-04 21:03Z: ALERT: Geomagnetic K-index of 5 (threshold reached 2026-12-04 20:59Z)`. The sub-section is left out when there are none. An alert or summary whose headline starts `CANCEL` and carries a readable `Cancel Serial Number:` retracts the message it names, matched by serial within the same message code. The retracted message is left out, and the cancellation lists as `- 2026-12-04 22:10Z: Cancelled: <headline text>`. A `CANCEL` headline with no readable cancel serial lists as an ordinary message and removes nothing.
   - Each list shows at most 10 lines, then `- and N more`. In the list of the last 24 hours, that last line names the strongest alert or summary it leaves out when no listed one is as strong, for each scale (K-index, proton flux at one energy, X-ray flare). A summary counts by the peak that SWPC measured, when it gives one, and the line names it: `SUMMARY: X-ray Event exceeded X1, measured X9.0`. Else the threshold in the headline counts: `- and 3 more, among them: ALERT: Geomagnetic K-index of 8, 9- (threshold reached 2026-11-30 04:10Z)`. The two lists of warnings get one more line for each warning that stays although a later message names it, or that is in its last minute, so such a warning never takes the line of another. Headlines are SWPC's own, on one line.
3. **`## 3-Day Kp Outlook (UTC days)`** — the rest of today, then one line for each UTC day after it, as far as NOAA's file goes.
   - The rest of today: `- **Rest of today (Thu Dec 24, from 06:00Z):** max Kp 4.67 — G1 (Minor) · NOAA forecast scale for the whole day: G1 (minor) · radio blackout chance: R1-R2 5%, R3 or greater 1% · solar radiation storm chance: S1 or greater 1%`. It covers today's 3-hour UTC periods that are not over, less the one that the `**Planetary Kp:**` line shows. When that line has no current period, the period in progress belongs here. Rows that NOAA marks `estimated` count as well as `predicted` ones. When NOAA's file lacks some periods, the line says so: `max Kp 5.00 — G1 (Minor), from 3 of the 6 periods left; NOAA's file does not give the others`. When it has none of them: `no predicted Kp in NOAA's file — not an all-clear`. The forecast scale and the chances are NOAA's for the whole UTC day, because NOAA gives one value per day. From 21:00Z there is no such line when the `**Planetary Kp:**` line has a current reading, because no period is left.
   - The days after today: `- **Tue Dec 1:** max Kp 1.67 · NOAA forecast scale: below G1 (none) · radio blackout chance: R1-R2 20%, R3 or greater 5% · solar radiation storm chance: S1 or greater 1%`. A day of which NOAA's file does not give all eight 3-hour periods has the highest known value as a lower bound, because the highest of a few periods is not the day's maximum: `at least Kp 8.00 — G4 (Severe) (incomplete day: NOAA's file gives 3 of its 8 periods; the others are not known)`. A day without any period that stands before a day with some reads `no predicted Kp in NOAA's file — not an all-clear`. NOAA's file always ends with the first period of one more day. That is the end of the forecast and no gap, so this day is listed only when that period is at a storm level. The Kp carries the same storm-level suffix at Kp 5 or above. The forecast scale is NOAA's own G forecast for that date, or `not published`. The radio blackout and solar radiation storm chances are NOAA's published probabilities for that date. A single chance NOAA does not publish reads `not published`; when NOAA publishes none of the three for the date, both clauses are left out. The outlook usually lists two or three of these days. When none of these days is listed, the section says `NOAA's file holds no complete predicted UTC day right now.`
4. **`## Aurora at <place>`** — the place is the saved name, or the coordinates to 2 decimal places. The name renders on one line.
   - `**21%** probability of aurora overhead per NOAA's OVATION model, valid for 2026-11-30 22:07Z (nearest 1° grid cell, 70°N, 19°E).` The number is NOAA's OVATION nowcast for the nearest 1° grid cell, and the cell is named. It is the chance of aurora **overhead** at that cell. It is not the chance of seeing aurora on the horizon from farther away, and the server does not compute one. NOAA's grid can give a few percent right at the equator (up to 8 % seen). Within 5° of it a line under a number above 0 says that aurora is not expected overhead there, so the number is no sign of aurora. When the time that the file is valid for is more than 3 hours ago, a line under the number says that NOAA's file is old and that the chance may not hold now.
   - A darkness line from the Sun's altitude at the point now, computed locally: `Dark here now: the Sun is 40° below the horizon.` or `Not dark here now: the Sun is 3° above the horizon (dark means more than 12° below).` Dark means the Sun is more than 12° below the horizon (nautical twilight or darker).
   - Always: `*This chance does not include cloud cover; get_current_conditions gives the cloud cover here.*` Without `get_current_conditions` enabled: `*This chance does not include cloud cover.*` Cloud cover is not part of this tool.
5. **A footer:** `*Source: NOAA Space Weather Prediction Center (SWPC)*`.

**Times are UTC (Z)**, and the outlook days are UTC days, whatever the point's time zone.

**Failure posture.** The four NOAA files (the OVATION grid, the Kp file, the scales file and the SWPC message log) are fetched together, and each section stands on its own:
- A section whose input could not be retrieved keeps its heading and says `Could not be retrieved (<reason>) — not an all-clear.` A failed Kp file fails the Kp line, and the whole outlook; a failed scales file fails the storm-scale line and the forecast-scale clause of the rest of today and of each day, and the radio blackout and solar radiation storm lines and chances are left out; when both fail, the activity section is one failure line. A failed message log makes the watches and warnings section one failure line, never `none in effect`. A failed grid fails the aurora probability.
- A missing value is stated, never shown as 0 or as quiet. With no current 3-hour period in the Kp file: `**Planetary Kp:** no current period in NOAA's file — not an all-clear.` With no row for the rest of today, that line says `no predicted Kp in NOAA's file — not an all-clear`, and NOAA's forecast scale for the day follows. With no value in the grid for the point's cell: `NOAA's OVATION grid has no value for this cell — not an all-clear.`
- The reply is an error (`isError: true`) only when all four files failed. A reply with one to three failed files is a normal answer with its failure lines.
- A file whose shape the server cannot read is refused whole, never trimmed or read as "no activity". A failed request is not retried.

**Not in this tool:** a yes/no aurora-visibility forecast, cloud cover, solar flares as X-ray flux series, the solar wind, the 27-day outlook, the Potential Impacts text of SWPC messages, and filtering of watches and warnings by the point's latitude (they are global). `get_weather_summary` does not reach this tool, and no prompt directs it.

**Examples:**
```
"Can I see the northern lights from Fairbanks tonight?"  → city_name: "Fairbanks, AK"
"What's the Kp index right now?"                         → any location
"Aurora chance at 69.65, 18.96?"                         → latitude: 69.65, longitude: 18.96
```

A captured reply for a northern and a southern point is in [`examples/space-weather.md`](../examples/space-weather.md).

**Note:** Data from the NOAA Space Weather Prediction Center (services.swpc.noaa.gov), keyless. The four files are global: no coordinate is ever sent, and the point lookup and the darkness test run in the server. The OVATION grid and the message log are cached for 5 minutes, and the Kp and scales files for 15 minutes, shared by every location. What is in effect is computed from the cached log on every call.

### 20. get_agricultural_weather
Agricultural weather for the next 7 days at any point on Earth: daily growing degree days (GDD), reference evapotranspiration (ET0) and precipitation, the daily mean soil temperature at four depths and the daily mean soil moisture in five layers. With a planting date, it adds a season-to-date GDD total. It answers "is the soil warm enough to plant?" and "how much heat has the crop had since planting?". It gives numbers, not a planting, frost, spray or irrigation verdict.

In the `full` and `all` presets, not in `basic` or `standard`. Aliases: `agriculture`, `agricultural_weather`, `farm`, `soil`, `gdd` (`ENABLED_TOOLS=basic,+soil`).

**Parameters:**
- `latitude` / `longitude` (optional): Coordinates of the point
- `location_name` (optional): Name of a saved location
- `city_name` (optional): Free-text place name to geocode
- `crop` (optional): `corn` | `soybean` | `wheat` | `cotton` — sets the GDD base and cap (table below)
- `base_temperature` (optional): A custom GDD base, in the call's temperature unit. Send `temperature_unit` with it: without a unit, `10` is read in the server's own setting, 10 °F by default. It replaces the crop's base and drops any cap
- `start_date` (optional): The planting date, `YYYY-MM-DD`, for a season-to-date GDD total
- `units`, `temperature_unit`, `precipitation_unit` (optional): As on `get_forecast` (see [Units & Localization](#units--localization)). The temperature unit sets the GDD unit (°F-days or °C-days), the base and the soil temperatures. The precipitation unit sets ET0 and precipitation (in, 2 decimals; mm, 1 decimal), and under `inch` the soil temperature depths also show inches. The other unit parameters are not in the tool's list; one that is sent is ignored

There is no `days`, `detail` or `source` parameter: the horizon is always 7 days and the model is always ICON. With no location, the server's `WEATHER_DEFAULT_LOCATION` is used, as in every other tool. A name-based request echoes the resolved place in a `**Location:**` line.

**Parameter checks.** The parameters are checked before the location is resolved, so a refused value makes no geocode and no request. Each refusal is an error result:
- `crop` outside the four: `Invalid crop "rice". Valid crops: corn, soybean, wheat, cotton.`
- `base_temperature` that is not a number, or outside −20 to 40 °C after conversion (−4 to 104 °F): `Invalid base_temperature "200". Must be a number from -4 to 104 °F.`
- `start_date` that is not a real `YYYY-MM-DD` date, more than one day after today's UTC date (`Invalid start_date: "2026-12-10" is in the future.`), or more than 366 days before it (`… is more than 366 days ago (one season).`). The bounds are checked against the UTC date, because the point's local date is known only after the forecast answers. The one day of slack lets a point already in tomorrow, such as Auckland, send its own local date.

**Crops.** GDD for a day is the mean of the day's high and low minus the base, and 0 when that is negative.

| `crop` | Base | Upper cap | Method |
|--------|------|-----------|--------|
| `corn` | 10 °C (50 °F) | 30 °C (86 °F) | Modified: the day's high and low are each held between the base and the cap before the mean |
| `soybean` | 10 °C (50 °F) | 30 °C (86 °F) | Modified, as corn |
| `wheat` | 0 °C (32 °F) | none | Simple average |
| `cotton` | 15.6 °C (60 °F) | none | Simple average |
| none | 10 °C (50 °F) | none | Simple average (the default base) |

The crop bases and caps are project heuristics from common published conventions, not an official rating, and the answer says so whenever a crop or the default base is used. A `base_temperature` replaces the crop: the base is the custom one, no cap applies, the method is the simple average, the line names `custom base` and not the crop, and the heuristic sentence is left out. The custom base prints as sent, to at most 1 decimal.

**The reply, in this order:**

1. `# Agricultural Weather`, then `*Modelled by DWD ICON via Open-Meteo for the grid cell at this point, not measured in the field; next 7 days.*`
2. **`## Daily`** — a table, one row per day of the point's next 7 local dates (`Mon Dec 7`): GDD (1 decimal), ET0 and precipitation. The last row, `**7-day total**`, is computed from the unrounded daily values and rounded once (GDD to a whole number), so it can differ from the sum of the displayed rows by a rounding step. A day the model gives no value for prints `—`, is left out of the total, and the total names the days it used, for example `12 (6 of 7 days)`; with no usable day it is `— (0 of 7 days)`.
3. **`## Growing Degree Days`**
   - `**Base:** 50 °F, upper cap 86 °F (corn; modified method: daily high and low held between base and cap). Crop bases and caps are project heuristics from common published conventions, not an official rating.` The method reads `wheat; simple average`, `default base; simple average` or `custom base; simple average` for the other rules. The cap is shown only when there is one.
   - `**Next 7 days:** 184 °F-days (7 of 7 days).` °F-days are °C-days × 1.8, with no +32.
   - With a `start_date` before the point's local today (the forecast's first date), the server reads the daily highs and lows from the Open-Meteo archive from `start_date` through the day before the forecast's first date, and adds two list lines:
     `- **Since Sep 8 (through Dec 6, Open-Meteo archive):** <n> °F-days (<used> of <total> days).` and `- **Projected through Dec 13:** <n> °F-days.` The projection is the season total plus the 7-day total. An archive day with no value is counted as a missing day, never as 0. A total with no usable day reads `not available (0 of <total> days)`, and the projected line is left out when the season or the next 7 days have none.
   - With a `start_date` on or after the point's local today, there is no archive request: `- **Since Dec 8 (forecast days only):** 152 °F-days through Dec 13 (6 of 6 days).` sums the forecast days from `start_date` on, names how many of them had usable temperatures (`not available` when none did), and there is no projected line.
   - When the archive part fails: `- **Since Sep 8:** could not be retrieved from the Open-Meteo archive; the 7-day total above still stands.` and no projected line.
4. **`## Soil Temperature (daily mean)`** — one row per day, the mean of the day's hourly values at `0 cm (surface)`, `6 cm`, `18 cm` and `54 cm`, as whole degrees (`36°F`). Under `inch` the headers add inches: `6 cm (2 in)`, `18 cm (7 in)`, `54 cm (21 in)`.
5. **`## Soil Moisture (daily mean, % water by volume)`** — one row per day for the layers `0–1 cm`, `1–3 cm`, `3–9 cm`, `9–27 cm` and `27–81 cm`, as a whole percent of water by volume (`31%`).

   A soil mean is computed only for a local date with 24 distinct hourly values, none repeated, so a day with a missing or repeated hour prints `—` in that column.
6. `*ET0 is the FAO-56 reference evapotranspiration of a well-watered grass surface. A crop's water use is ET0 × that crop's coefficient, which is not computed here.*` ET0 is how much water a reference grass surface with ample water would lose to the air. It is not the water your crop uses, and not a deficit or an irrigation amount.
7. `*Source: Open-Meteo (DWD ICON model)*`

**Water, ice and no data.** When the model's grid cell at the point is water or ice (every soil moisture value in all five layers is exactly 0), both soil sections are replaced by one:
`## Soil` / `No soil data: the model's grid cell at this point is water or ice. Soil temperatures are not shown, because they would be water-surface or ice temperatures.` The GDD, ET0 and precipitation still render. When the model gives no value at all for one soil section, that section keeps its heading and says `Not available from the model at this point.` It never says water.

**Modelled, not measured.** Every value is from the DWD ICON model (`icon_seamless`) through Open-Meteo, for the model's grid cell. It is not a soil probe, a weather station or a field observation, and the soil can differ from it in your field. The season total is also modelled, from the Open-Meteo archive's reanalysis of the daily high and low.

**Failure posture.**
- The 7-day forecast is the answer. When it fails, or Open-Meteo returns a body the server cannot read (a series of the wrong length, a missing series, a unit other than °C, mm or m³/m³, other than exactly 7 consecutive dates), the reply is an error (`isError: true`). A refused body is never cached.
- The season total is a part of the answer. When the archive request fails, or its body does not have exactly one row per date of the range, the reply is the full 7-day answer with the one fixed failure line above, and no `isError`. The line carries no error text.

**Not in this tool:** crop coefficients, crop water use (ETc), a water balance or irrigation advice, planting, frost or spray verdicts, crops other than the four (use `base_temperature`), horizons other than 7 days, models other than ICON, season ET0 or rain totals, start dates more than 366 days back, and measured soil networks. `get_weather_summary` does not reach this tool, and no prompt directs it.

**Examples:**
```
"Is the soil warm enough to plant corn in Ames?"            → city_name: "Ames, Iowa", crop: "corn"
"How many growing degree days since I planted on May 1?"    → crop: "corn", start_date: "2026-05-01"
"Soil moisture and ET0 in Nairobi, metric"                  → latitude: -1.29, longitude: 36.82, units: "metric"
"GDD with a base of 41 °F"                                  → base_temperature: 41
```

**Note:** Data from Open-Meteo (api.open-meteo.com; the season total from archive-api.open-meteo.com), keyless. One forecast request per call, retried on a transient failure like other Open-Meteo forecast requests; at most one archive request after it. The parsed forecast is cached for 2 hours per point. A cached forecast read after local midnight leaves out the day that has ended. The answer then covers 6 days and says so, and its printed counts follow (`next 6 days`, `6-day total`, `Next 6 days`). The season range then runs through the day that ended, so there is no gap and no overlap. The parsed season days are cached on the historical-data rule; because the range always ends a day or two ago, that is 1 hour.

### 21. get_climate_trend
The observed trend at any point on Earth: the change per decade in annual mean temperature and in annual total precipitation, from 1950 (or a later `start_year`) to the last complete year, with a 90 % range and a verdict. It answers "has it got warmer here since 1950?" and "is it getting wetter?". It describes the past. It is never a forecast or a projection of future climate.

In the `full` and `all` presets, not in `basic` or `standard`. Aliases: `climate_trend`, `climate` (`ENABLED_TOOLS=basic,+climate`).

**Parameters:**
- `latitude` / `longitude` (optional): Coordinates of the point
- `location_name` (optional): Name of a saved location
- `city_name` (optional): Free-text place name to geocode
- `start_year` (optional): The first year of the trend. Default 1950, the first ERA5 year. The maximum moves with the clock: it is 29 years before the last complete year, so that every trend has at least 30 years (1996 while the last complete year is 2025)
- `units`, `temperature_unit`, `precipitation_unit` (optional): As on `get_forecast` (see [Units & Localization](#units--localization)). The temperature unit sets the temperature trend, range and mean. The precipitation unit sets the precipitation trend, range and mean (in: 2 decimals for the trend, 1 for the mean; mm: 1 decimal for the trend, 0 for the mean)

There is no `end_year`, `detail` or `source` parameter. The last year is always the last complete year, which is the previous calendar year in UTC. With no location, the server's `WEATHER_DEFAULT_LOCATION` is used, as in every other tool. A name-based request echoes the resolved place in a `**Location:**` line.

A captured reply for New York since 1950 is in [`examples/historical-climate.md`](../examples/historical-climate.md).

**Parameter checks.** `start_year` and the unit parameters are checked before the location is resolved, so a refused value makes no geocode and no request. Each refusal is an error result:
- out of range: `Invalid start_year: 1997. Must be between 1950 and 1996.`
- not a whole number: `Invalid start_year: must be an integer, received 1950.5`
- not a number (a string such as `"1980"`, or `null`): `Invalid start_year: must be a finite number, received string`

**The reply, in this order** (New York City, imperial, the default `start_year`):

```
# Climate Trend

*Observed trend for the ERA5 grid cell at this point, from annual values over 1950–2025.*

## Temperature (annual mean)

- **Trend:** +0.40 °F per decade (90 % range +0.28 to +0.51): warming.
- **Change along the fitted line:** +2.98 °F over 1950–2025.
- **Period mean:** 53.8 °F.
- **Years counted:** 76 complete years.

## Precipitation (annual total)

- **Trend:** +0.39 in per decade, +0.9 % of the period mean (90 % range -0.23 to +1.02 in): no clear trend.
- **Change along the fitted line:** +2.96 in over 1950–2025.
- **Period mean:** 43.4 in.
- **Years counted:** 76 complete years.

## About these numbers

- **Source:** ERA5 reanalysis (ECMWF, Copernicus) through Open-Meteo, one grid cell of about 25-30 km. It is a model reconstruction, not a station record; a local station trend can differ (cities, coasts, terrain).
- **Before 1979:** fewer observations constrain the reanalysis before the satellite era, and changes in the observing system can put steps in a reanalysis series.
- **Precipitation:** trends in reanalysis precipitation are less reliable than temperature trends.
- **Method:** ordinary least squares on annual values; the 90 % range allows for year-to-year persistence (lag-1 autocorrelation of the residuals).
- **Not a projection:** a trend describes the past. It is not a forecast or a projection of future climate.

**Data source:** Open-Meteo Historical Weather API (Reanalysis)
```

- The header names `start_year` and the last complete year. The years after `over` in each section are the first and last years that section counted.
- **Trend** is the fitted slope per decade. A temperature rate is a difference, so °F is °C × 1.8 with no +32. The precipitation trend also shows the rate as a share of the period mean; the share is left out when the mean is 0. The precipitation range carries its unit; the temperature range does not.
- **Change along the fitted line** is the slope times the years between the first and last counted year, at the trend's decimals. It is the change of the fitted line, not the difference between the first and the last year.
- **Period mean** is the mean of the counted annual values.
- **Excluded years.** A year counts for a variable only when the archive has a value for every day of that year (365 or 366 days). A year that does not is left out of that variable's trend and named in its section: `- **Excluded (incomplete data):** 2025.` Past 10 years, the first 10 are listed, then `and N more`.
- **Not enough years.** A variable with fewer than 30 counted years keeps its heading and has one line in place of the trend: `- **Not enough complete years:** 29 of the 30 needed for a trend.` The other variable is still fitted. This is an answer, not an error.
- **Early January.** The last complete year changes on 1 January UTC. For the first days of January the archive may not yet hold the last days of that year. That year is then excluded and named, as above, and at the latest `start_year` the section reads `29 of the 30 needed`. This clears once the archive catches up.
- The four disclosures and the method line are always present, in that order. Only numbers and years from the archive reach the reply.

**Method.** Ordinary least squares of the annual value against the year, over complete years only. The 90 % range allows for year-to-year persistence: the lag-1 autocorrelation `r1` of the residuals is taken over pairs of counted years exactly one year apart and floored at 0, and the effective number of years is `n × (1 − r1) / (1 + r1)`. The standard error of the slope uses that effective number, and the range is the slope ± the Student t quantile at 0.95 with `n_eff − 2` degrees of freedom, a real number and not rounded down. A trend needs at least 30 counted years. When the effective number of years is below 10, the range is withheld and the line reads `- **Trend:** … per decade — uncertain: strong year-to-year persistence (range withheld).`, with no verdict.

**Verdicts.** The verdict is read from the two range bounds **as displayed**, in your unit: both above 0 gives `warming` or `wetter`, both below 0 gives `cooling` or `drier`, and anything else, a displayed bound of `0.00` included, gives `no clear trend`. So the word always agrees with the numbers on the line. At a rounding edge, imperial and metric can give different verdicts for the same place.

**ERA5, not a station.** The values are ERA5 reanalysis (ECMWF, Copernicus) from the Open-Meteo archive, for a grid cell of about 25-30 km. ERA5 is a model reconstruction constrained by observations. It is not a weather station's record, and a station's own trend can differ, in a city, on a coast or in steep terrain. The four disclosures in the reply say this every time: the source, the years before 1979, the lower reliability of reanalysis precipitation trends, and that a trend is not a projection.

**Request cost and rate limits.** An uncached call is one Open-Meteo archive request for every day from 1 January 1950 to the end of the last complete year, about 27,800 days of two daily variables. Open-Meteo weights a request by its days and variables, so one uncached trend counts as about 397 of the free tier's 600 requests per minute. Two uncached trends (two different places) inside one minute will likely see a rate-limit error. The free tier also allows 5,000 requests an hour and 10,000 a day per IP address, so about 12 uncached trends an hour and 25 a day. That daily allowance is shared with every other archive request from the same address: `get_historical_weather` when it reads the archive, climate normals (`include_normals`), and the season total of `get_agricultural_weather`. A refusal for the daily limit lasts until 00:00 UTC. The tool makes one attempt and never retries. That attempt may wait for the rest of the tool call's budget (`max(API_TIMEOUT_MS, 55 s)`, 55 s at the default) rather than `API_TIMEOUT_MS`, because a first request for a place can be slow. A direct connection that does not open within 5 s still fails at 5 s. A rate limit is an error result with this text:

```
Open-Meteo API Error: The Open-Meteo archive refused the request: rate limit reached. A climate trend uses about two thirds of the free per-minute allowance and about 4 % of the daily one. Retry after a minute, within the hour if the hourly limit is reached, or after 00:00 UTC if the daily limit is reached.
```

A repeat for the same place comes from the cache and costs nothing. The table is cached per 2-decimal coordinate and last year, for all years from 1950, and `start_year` slices it when it is read, so a different `start_year` at the same place is also free. Once every year in the table is complete and the last year ended more than 7 days ago, the table is also kept on disk in `~/.weather-mcp/archive-cache/` (about 6 KB per place), so a new session pays nothing for that place either (`WEATHER_ARCHIVE_DISK_CACHE`). A table with an incomplete year, or one fetched in the first days of January, stays in memory only. The file holds the coordinates rounded to 2 decimal places, so the directory records which places were asked about.

**Failure posture.** The trend is the answer, so every failure is an error result (`isError: true`) and nothing is cached:
- a rate limit, as above;
- a server error, a timeout or a failed connection: the usual Open-Meteo message (see [Error Handling](ERROR_HANDLING.md#open-meteo-api-errors));
- a body in units other than °C and mm: `Climate trend data is not in the expected units`;
- a body the server cannot read (no daily block or series, series of different lengths, more days than the range has, a repeated date): `Climate trend data is not usable at this location`.

**Not in this tool:** projections or scenarios, seasonal or monthly trends, other variables (extremes, snow, wind), station records, an end year, years before 1950, and any comparison with a global or national figure. `get_weather_summary` does not reach this tool, and no prompt directs it.

**Examples:**
```
"Has it got warmer here since 1950?"                       → location_name: "home"
"Is Chicago getting wetter?"                               → city_name: "Chicago, Illinois"
"How fast has Madrid warmed since 1979, in Celsius?"       → city_name: "Madrid", start_year: 1979, units: "metric"
```

**Note:** Data from the Open-Meteo Historical Weather API (archive-api.open-meteo.com, `models=era5`), keyless. The request sends the coordinate rounded to 2 decimals and asks for daily mean temperature and daily precipitation with no unit parameter, so the archive answers in °C and mm, which the server checks; the server then averages and sums the days into years. The parsed annual table is cached with no expiry once the last complete year ended more than 7 days ago, and for 1 hour before that or when any year in it is incomplete. Concurrent calls for the same place share one request.

---

## Forecast heat stress and frostbite

`get_forecast` adds a line beneath a forecast day when that day is forecast to reach heat stress
or frostbite risk, and, on the NOAA path, when NWS rates the day's HeatRisk at level 1 or above.
There is no parameter.

- **When a line appears.** A frostbite line appears when some hour's rounded wind chill is at or
  below −18 °F, or, in calm air (under 3 mph), its air temperature is. An estimated heat line
  appears when some hour of the day has an air temperature at or above 80 °F and a rounded
  estimated WBGT at or above 80 °F. A heat line from NWS's WBGT forecast (NOAA path, below) appears
  when the day's highest forecast value rounds to 80 °F or more. The line names the worst hour, its
  value and its band. The bands and their caveats are the same as the current-conditions lines (see
  *Thermal stress* under `get_current_conditions`). The bands are project heuristics, not agency
  ratings.
- **Today.** When the worst hour of today is over, the line is for the worst hour still to come. If
  no hour to come passes a band, the line of the whole day stays and ends with
  `*That hour has passed.*` When an hour still to come has no data, a line says that a worse hour is possible.
  An hour is over when the next clock hour begins. On the day when the clocks go back, the first 1 AM is over when
  the second one begins.
- **NWS HeatRisk (NOAA path).** NWS rates each day's heat 0–4 against the local climate. A date
  whose rating at local noon is 1–4 gets one line in NWS's own words, for example
  `🌡️ **NWS HeatRisk (Moderate, level 2 of 4):** Affects those who are sensitive to heat, especially those without cooling/hydration, and some health systems and industries.`
  The level names are Minor, Moderate, Major and Extreme. The line does not depend on the
  temperature gate below, because HeatRisk is relative to the local climate: a level 1 can appear
  on a 70 °F day. Level 0 shows nothing. NWS publishes HeatRisk for the contiguous US only, so a
  point in Hawaii, Puerto Rico or elsewhere outside it gets no HeatRisk line. On a date with other
  lines, the order is frostbite, HeatRisk, heat.
- **The sun.** The WBGT estimate assumes full sun. When the worst hour is at night or under a
  forecast overcast sky, the estimated line says so, because actual heat stress is then likely
  lower. NWS's WBGT forecast accounts for sun and cloud, so a line from it carries no full-sun
  caveat.
- **Where.** Frostbite and heat lines are on both forecast paths: NOAA (US points,
  `source="noaa"`) and Open-Meteo (points outside the US, `source="openmeteo"`, and a US point that
  NOAA declines). The HeatRisk line is on the NOAA path only. On a NOAA daily forecast a day's lines
  sit beneath that day's first period. Just after midnight that period is the end of the night, so
  they sit beneath the daytime period of the same date instead. When one of them is a frostbite line,
  they all stay beneath the night, because the coldest hour can be then. When the day after the last night
  is not listed, a frostbite line for the hours after midnight sits beneath that night. `compare_models`, `ensemble_spread`,
  `granularity="minutely"`, `granularity="seasonal"`, the met.no fallback and
  `get_weather_summary` do not show them. With `granularity="hourly"` the lines are gathered in one
  block, by day, after the hourly rows, on both paths. The block is headed
  `**Heat and cold stress by day (estimates):**`, or `**Heat and cold stress by day:**` when it
  holds an NWS line (a HeatRisk line or a heat line from NWS's WBGT forecast).
- **Inputs on the NOAA path.** The NWS grid's own hourly series, from the gridpoint data the
  forecast already reads, so a line cannot disagree with the NOAA high above it. The heat line
  takes its value and hour from NWS's published WBGT forecast where the grid publishes a usable one
  for that day: in °C, with the interval that holds the day's peak no longer than 24 hours. A
  longer interval is a fill value, not a forecast, and a usable published peak below 80 °F shows no
  heat line even when the estimate would. Otherwise the heat line is WBGT estimated from the grid's
  temperature and humidity, with sky cover for the sun note. The frostbite line bands off NWS's
  published wind chill where the grid publishes it for that day, and computes it from temperature
  and wind otherwise. NWS publishes the air temperature as the wind chill in calm hours, so a calm
  NOAA hour reads "wind chill".
- **Cost.** A frostbite or heat line is considered only on a day whose forecast high is at least
  79 °F or whose low is at most 19 °F (on a NOAA forecast, a qualifying night also covers the next
  morning). On the Open-Meteo path, no request is made otherwise, and a qualifying day costs one
  hourly request. The NOAA path reads the gridpoint on every forecast, mild or not, because
  HeatRisk is not gated. The forecast's snow-and-ice section reads the same gridpoint, so with
  caching on this adds no request. When the read fails, nothing is cached, and the snow-and-ice
  section tries once more: one extra request, not retried.
- **Absence is not an all-clear.** The lines are positive assertions only. If the hourly request
  (Open-Meteo) or the gridpoint read (NOAA) fails, the forecast renders without them, HeatRisk
  included, and nothing says so.

## Conditions word of a day

On the Open-Meteo daily forecast, `**Conditions:**` describes the whole day.

- **Sky.** `Clear sky`, `Mainly clear`, `Partly cloudy` and `Overcast` come from the day's mean cloud cover: under
  20 %, from 20 %, from 50 % and from 80 %. These limits fit the words of the hourly forecast, and no agency sets
  them. The mean is over all 24 hours, the night included.
- **Sunshine limits the word.** A clear night must not make a grey day read `Clear sky`. So the word is not brighter
  than the day's sunshine allows: `Clear sky` needs sun for at least 60 % of the daylight, `Mainly clear` 40 % and
  `Partly cloudy` 20 %. These are limits of this project too. Much sunshine never makes a word brighter. With under
  5.5 hours of daylight, or with no sunshine value, the mean alone decides, because the low winter sun gives little
  sunshine under a cloudless sky too.
- **Fog, rain, snow and storms.** The word is for the most significant hour of the day, so `Foggy` can stand for one hour.
- **Elsewhere.** `compare_models`, `ensemble_spread` and past weather use the most significant hour for the sky too, so
  they can read `Overcast` for a day that is `Mainly clear` here. When Open-Meteo gives no mean, so does this line.

## Precipitation type line

On the Open-Meteo daily forecast, a day that is forecast to have snow, or whose weather code is
freezing drizzle or freezing rain, gets one line beneath `**Precipitation:**`:

`**Precipitation Type:** snow 2.3 in, rain 0.10 in — freezing rain possible`

- **Parts.** Snow is the day's snowfall in inches (imperial) or centimetres (metric). Rain is rain
  plus showers in inches or millimetres. Showers that fall as snow count as snow only. A part that rounds to zero is left out, so a trace of snow
  can show in one unit system and not the other.
- **Freezing.** "freezing drizzle possible" or "freezing rain possible" comes from the day's
  dominant weather code (WMO 56/57 or 66/67). It is a possibility, not a measured amount.
- **When.** Only on days with snow or a freezing code. Rain-only and dry days look exactly as
  before. Hourly forecasts do not show it.
- **Where.** The Open-Meteo forecast path, including `get_weather_summary`'s forecast section on
  that path. NOAA-served US forecasts quantify snow and ice in their own winter section instead.

## Hours with precipitation line

On the Open-Meteo daily forecast, a day that prints a `**Precipitation:**` amount also gets, directly beneath it, the number of hours in that day that have any precipitation:

`**Hours with Precipitation:** 13`

- **Meaning.** An hour counts when Open-Meteo forecasts any precipitation in it, even a trace. So 13 hours means some precipitation in 13 hours, not 13 hours of steady rain. Read it beside the amount above it.
- **When.** Only when the amount line prints and the count is at least 1. A dry day, or a day whose count is missing, looks exactly as before. There is no denominator, because a day on which the clocks change has 23 or 25 hours.
- **Where.** The Open-Meteo daily forecast, including `get_weather_summary`'s forecast section on that path. It does not appear on NOAA-served US forecasts (NWS does not publish the count), on MET Norway, or on the hourly, minutely, seasonal, `compare_models` or `ensemble_spread` views.

## Solar radiation section

With `include_solar: true`, `get_forecast` appends one section after the forecast (and after any
SPC line, CPC outlook section, MET Malaysia section, Environment Canada section and Singapore
two-hour forecast section), before the NWS discussion:

```
## Solar

- **Mon Nov 30:** 8.4 kWh/m² (8.4 peak sun hours) · sunshine 13.0 of 14.2 h
- **Tue Dec 1:** 5.9 kWh/m² (5.9 peak sun hours) · sunshine 12.1 of 14.2 h

*Open-Meteo forecast of horizontal irradiation, before panel tilt, orientation, shading and system losses; not panel output.*
```

- **Figure.** Open-Meteo's daily shortwave radiation sum, converted from MJ/m² to kWh/m² (÷ 3.6).
  A kWh/m² of daily irradiation equals one peak sun hour, so you can multiply it by a system's kW
  for a rough daily yield before losses. Unit settings do not change the section.
- **Where.** The NOAA and Open-Meteo forecast paths, daily and hourly (one line per requested day
  either way). The section always comes from Open-Meteo, so an answer served by the MET Norway
  fallback, because Open-Meteo is down, carries the failure line below.
- **Zero is real.** Polar night reads `0.0 kWh/m² … sunshine 0.0 of 0.0 h`.
- **Missing data.** A day with no figure reads `irradiation unavailable`, never zero. When no day
  has a figure, the section reads `No solar radiation forecast is available for this location. This
  is not a forecast of zero sun.`
- **Failure.** If the request fails or has no answer after 12 seconds, the section reads
  `*Solar radiation could not be retrieved right now.*` and the forecast is still returned.
- **Not with** `granularity: "minutely"`, `granularity: "seasonal"`, `compare_models` or `ensemble_spread` (validation errors).
  `get_weather_summary` does not forward the flag.

## SPC convective outlook line

`get_forecast` adds one line per day, below the forecast and any notice that
severe weather chances are unavailable, when the point lies inside a **Marginal or higher** area of the Storm Prediction
Center's categorical convective outlook for that day:

```
⛈️ **SPC convective outlook:** Slight Risk (level 2 of 5), 7 AM Sun – 6 AM Mon CST
```

- Days 1–3 only, and only days whose outlook window overlaps the requested
  range (the next 2 hours for `granularity: "minutely"`, otherwise from now to
  the end of the last requested day). An expired window never renders.
- General thunder (TSTM) and areas below Marginal render nothing.
- The SPC outlook covers the contiguous US. A point outside a box drawn around it
  makes no request. Neither does a saved location or `city_name` whose country is
  known and is not the US. Raw coordinates carry no country, and neither does a
  location saved from coordinates. There the box alone decides, and it is wider than
  the border, so a point just across it (near Windsor, Ontario, for example) can
  still get the line when SPC's own risk area covers it.
- `get_forecast` only; `get_weather_summary` does not show it. `granularity: "seasonal"`
  does not show it either, because a monthly outlook has no day range.
- No parameter: it is automatic, and the server sends the SPC no coordinate (it
  downloads the national day file and tests the point locally).

**Absence is not an all-clear.** The line is a positive assertion only: it is
never a statement that there is no severe risk. It is also omitted, silently,
when the outlook cannot be fetched or read. For the authoritative picture see
[spc.noaa.gov](https://www.spc.noaa.gov/) and call `get_alerts` for active
warnings.

## CPC 6-10 and 8-14 day outlook section

`get_forecast` adds one section with the NOAA Climate Prediction Center's 6-10
day and 8-14 day outlooks at the point. It comes after any SPC line and before
the solar section. For Kansas City on 2026-12-05 it read:

```
## NOAA 6-10 and 8-14 Day Outlooks (CPC)
- **Dec 10-14 (6-10 day):** temperature 50% chance above normal · precipitation 36% chance near normal
- **Dec 12-18 (8-14 day):** temperature 40% chance above normal · precipitation 33% chance above normal

*Issued Dec 4. Probabilities of the most likely category against the 1991-2020 normal; "equal chances" means no tilt.*
```

- **When.** Daily and hourly forecasts with `days` of 6 or more, so the default
  `days: 7` shows it. It appears on the NOAA path, the Open-Meteo path and the
  MET Norway fallback. It does not appear with `days` of 5 or fewer, with
  `granularity: "minutely"` or `"seasonal"`, or with `compare_models` or
  `ensemble_spread`. `get_weather_summary` does not show it. There is no
  parameter.
- **Where.** Points inside boxes drawn around the contiguous US, Alaska (the
  Aleutians included, on both sides of 180°; east of 180° only a favoured
  category is shown, see **Equal chances**) and Hawaii. Puerto Rico, Guam and
  the other territories are outside CPC's outlook, and a point there makes no
  request. A saved location or `city_name` whose country is known and is not
  the US makes no request either.
- **Each line.** One line per window. Its dates are UTC calendar days. For
  temperature and for precipitation it gives the most likely category (above
  normal, near normal or below normal) and CPC's probability of it, against the
  1991-2020 normal. Unit settings do not change the section.
- **Equal chances.** Where CPC favours no category, the variable reads
  `equal chances`. The server says this only when it knows the place is in the
  US (a saved location or `city_name` that resolved to the US) and the point is
  inside the boxes. Raw coordinates carry no country, and the contiguous-US box
  also holds Toronto and Windsor, where CPC has no outlook. So at raw
  coordinates a variable with no favoured category is left out of its line, and
  a window with nothing left has no line. The Aleutians east of 180° (Attu, for
  example) are treated the same way even when the place is known to be in the
  US: CPC's map service has answered with no category at every point checked
  there, so the server cannot tell equal chances from no coverage. A favoured
  category there still shows. A window with only `equal chances`
  shows no dates, because CPC publishes dates only with a favoured category.
- **Issue date.** The footer gives the date CPC issued the map, as a UTC
  calendar day. All four answers come from one fetch: they are cached together,
  and only when all four could be read, so a retry after a failure asks for all
  four again. A favoured category from an older issue than the newest one in
  that fetch reads `not available`. So does a variable whose map was issued more
  than 2 days ago, after today, or whose window has already ended, and a
  variable whose dates differ from the other variable's in the same window. When no
  variable has a favoured category, the footer has no issue date.
- **Failure.** A variable whose request fails, or whose answer cannot be read,
  reads `not available`, and the rest of the section renders. When all four
  fail, the section is left out. The forecast is never affected (see
  [Error handling](ERROR_HANDLING.md#cpc-6-10-and-8-14-day-outlook-failures)).
- **Requests.** Four requests to NOAA's map service
  (`mapservices.weather.noaa.gov`), one per window and variable, with the
  coordinates rounded to 2 decimal places. They start beside the forecast. Each
  is capped at 5 seconds and is not retried. The four answers are cached
  together for 3 hours per rounded point, and only when all four could be read. When the tool call has less than 10 seconds left, the section
  is skipped.

**Absence says nothing.** A missing section is not a statement about the
outlook: the section may have been skipped, or every request may have failed.
For CPC's own maps see [cpc.ncep.noaa.gov](https://www.cpc.ncep.noaa.gov/).

## Hourly forecast: start hour, pressure and visibility

This applies to `get_forecast` with `granularity: "hourly"` when Open-Meteo answers: outside the US, and
anywhere with `source: "openmeteo"`. The NOAA hourly forecast and the daily forecast do not have these lines.
Only the start hour and the row limits hold for the NOAA hourly forecast too.

```
**Sea-Level Pressure:** 29.73 inHg at the start, 30.12 inHg after 24 hours (rising)

*Falling or rising means a change of 3 hPa (0.09 inHg) or more, a limit set by this server. On high ground, sea-level pressure is a calculated value.*

*Visibility is shown only below 5 km (3.1 mi), a limit set by this server. It can disagree with the Conditions line; both come from the forecast model.*

*For the hour that ends at the time shown: precipitation chance and wind gusts.*

## Dec 22, 2026, 7:00 AM
- **Temperature:** 37°F (feels like 32°F)
- **Precipitation Chance:** 0%
- **Wind:** 4 mph WSW
- **Wind Gusts:** 7 mph
- **Humidity:** 98%
- **Visibility:** 0.1 mi
- **Conditions:** Foggy
```

**Rain, its chance and gusts are for the hour before.** Open-Meteo gives precipitation, its chance, snowfall and
gusts for the hour that **ends** at the time shown. The same is true of a word for precipitation or a thunderstorm under Conditions. So `2:00 PM`
with rain means rain between 1 and 2 PM. Temperature, humidity, wind, visibility, cloud and fog are the values at that
time. One line above the rows says this and names only the values that the rows print. The hourly rows of
`get_historical_weather` have the same line. The NOAA hourly forecast has hours that **start** at the time shown.

(Milan, 22 December 2026.)

- **Start hour.** The first row is the current hour at the place, and the row limits (24 at
  `detail: "summary"`, 48 at `"standard"`) count from there. `days` still counts local calendar days from
  today, so with `days: 1` the list ends at midnight and is short late in the day. The NOAA list does not end at
  midnight: it has up to 24 rows for each day that you ask for, from the current hour on.
- **The clock.** Each row is on the clock of the place at that hour. Open-Meteo gives a whole forecast in one UTC
  offset, and the server corrects its labels. Where the offset has a part hour, as in India, Nepal, Adelaide or
  Newfoundland, the rows read `5:30 PM`, not `5:00 PM`. Over a clock change the hour that comes twice names its zone
  (`1:00 AM MDT`, then `1:00 AM MST`), and an hour that does not exist has no row. A list with a change in it has
  one row less in spring and ends at 10:00 PM in autumn; in places behind UTC by a part hour it ends at 10:30 PM.
  Where the clocks go back at midnight and that day is the last, it ends with the first 11:00 PM.
  In the second pass of an hour that comes twice, the list starts with the second.
  When the server does not know the time zone that the answer names, the list is still on the clock of the place: from
  its coordinates, or from the UTC offset of the answer where the two differ.
- **Pressure.** The line compares the first row with the value 24 hours later, also when the rows shown stop
  before that. It needs both values, so it is not there with `days: 1`: use `days: 2` or more. It says which way the pressure goes and makes no claim about the weather that follows.
- **Visibility.** Only an hour whose visibility shows as less than 5.0 km (3.1 mi) gets the line. An hour
  without it is not a statement that visibility is good: the value can be missing.
- **Gusts.** A row, and a day of the daily forecast, prints `**Wind Gusts:**` only when the gust is at least
  1.2 times the wind speed.

## Hourly forecast: snow on the ground and freezing level

This applies to `get_forecast` with `granularity: "hourly"` when Open-Meteo answers: outside the US, and
anywhere with `source: "openmeteo"`. The block stands after the hourly rows.

```
**Snow and freezing level by day:**
- **Tuesday, December 22:** snow on the ground 15 in · freezing level from the ground to 5,400 ft above sea level
- **Wednesday, December 23:** snow on the ground 15 in · freezing level at or below the ground all day
- **Friday, December 25:** snow on the ground 43 to 44 in · freezing level 7,400 to 11,100 ft above sea level, any precipitation falls as snow above 7,400 to 8,100 ft
```

(Three of the seven lines for Zermatt, 22 December 2026.)

- **Days.** One line for each requested day, whatever `detail` is, so a day can have a line when its hours are
  not shown. Today counts from the first row. A day from which the source left out whole hours ends with `(hours
  missing, so the lowest and highest can be others)`, and a line above the hourly rows says that hours are missing.
- **Snow on the ground** is the lowest and highest depth of the day, in inches or centimetres by your
  precipitation unit. Ground with no snow gets no snow part. Neither does a depth of 10 m (33 ft) or more,
  which is permanent ice.
- **Freezing level** is the lowest and highest height of the day where the air is at 0 °C, above sea level, in
  steps of 100 ft or 50 m by your distance unit. `from the ground` and `at or below the ground` mean that it
  freezes at the ground for part of the day or for all of it. `all day` needs a value for each of the 24 clock
  hours, so the day on which the clocks go forward never has these words. A day on which the level stays more than 3,000 m
  (about 10,000 ft) above the ground gets no freezing level part, as in most of the tropics.
- **Any precipitation falls as snow above** is the height where falling snow no longer melts. It does not say that any will fall. It is there only
  when the model gives it for the whole day, usually for the first few days, and only when it differs from
  the freezing level.
- **Limits.** The 10 m and 3,000 m limits are this server's own. All values are for the model's grid cell and
  its elevation, which the answer gives at the top, so a summit or a valley nearby can differ a lot.
- **A missing line or part does not mean no snow.** The model can have no value for the place: Oslo and Tromso
  had no freezing level on 22 December 2026.

## MET Malaysia district forecast section

For a place in Malaysia, a daily `get_forecast` also shows the official forecast
of the Malaysian Meteorological Department (MET Malaysia) for the district,
published on [data.gov.my](https://developer.data.gov.my/realtime-api/weather).
The section needs no parameter and no key. It comes after the model forecast,
which does not change, and before any solar section. For Kuching on 2026-12-14
it read:

```
## MET Malaysia district forecast

**District:** Kuching

| Date | Morning | Afternoon | Night | Low / High |
|---|---|---|---|---|
| Mon, Dec 14 | Scattered rain | Scattered thunderstorms | Scattered rain | 75°F / 93°F |
| Tue, Dec 15 | Scattered rain | Scattered thunderstorms | Scattered rain | 75°F / 93°F |
| Wed, Dec 16 | No rain | Scattered thunderstorms | Scattered rain | 75°F / 93°F |
| Thu, Dec 17 | Scattered rain | Scattered thunderstorms | Scattered rain | 75°F / 93°F |
| Fri, Dec 18 | Scattered rain | Scattered thunderstorms | Scattered rain | 75°F / 93°F |
| Sat, Dec 19 | Scattered rain | Scattered thunderstorms | Scattered rain | 75°F / 93°F |
| Sun, Dec 20 | Scattered rain | Scattered thunderstorms | Scattered rain | 75°F / 93°F |

*MET Malaysia also forecasts Siburan separately. If your point is there, this is not its forecast.*

*Official forecast for the whole district, separate from the model forecast above; the two can differ. The source gives no issue time. Translated from Malay by this server; wording it does not know is shown in Malay. It is not a warning service.*

*Source: MET Malaysia via data.gov.my (CC BY 4.0). District boundaries: Department of Statistics Malaysia (DOSM), simplified; approximate near a district line.*
```

- **When.** Daily forecasts only, on the Open-Meteo path and the MET Norway
  fallback. It does not appear with `granularity` set to `"hourly"`,
  `"minutely"` or `"seasonal"`, with `compare_models` or `ensemble_spread`, or
  with `source: "noaa"`. `get_weather_summary` does not show it.
- **Which district.** The server finds the district whose official boundary holds
  the point, and names it. A point in no district, such as a jetty or a beach,
  takes the nearest district within 2 km. You cannot choose the district. The
  name can be one you do not expect: George Town is in `Timur Laut`, and the
  Perhentian islands are in `Besut`.
- **One forecast for the whole district.** It is not a forecast for your exact
  point. A district can hold a coast, a town and mountains.
- **Boundaries are approximate near a line.** The server uses a simplified copy of
  the boundaries, so a point close to a district line can get the neighbour's
  forecast.
- **Districts that MET Malaysia forecasts separately.** Siburan, Gedong, Sebuyau,
  Lingga, Pantu, Bario, Membakut and Sook have their own forecast, but the
  boundary source still draws them inside an older district. A point there gets
  the older district, and the section says so. At Bario, for example, it shows
  `Miri` and the line `MET Malaysia also forecasts Bario separately. If your point
  is there, this is not its forecast.`
- **Places with no section.** MET Malaysia has no district forecast for Lojing
  (`Kecil Lojing` in the boundary source). Some small islands, Sipadan among them,
  have no boundary in the source and are too far from a district that has one. A
  point in any of these gets no section.
- **Days.** From today, in Malaysian time, for as many days as you ask for, up to
  7. A longer request still gets at most 7 rows. A day that the source does not
  give, or gives twice, has no row.
- **Columns.** Morning, afternoon and night, then the day's low and high. The
  source gives no wind, humidity or rain amount. `—` means that the source gave no
  value. The temperature cell also reads `—` when the pair cannot be right: a low
  above the high, or a value outside 10 to 45°C.
- **Translation.** The source is in Malay. The server translates the wording it
  knows, such as `Hujan di beberapa tempat` to `Scattered rain`. It shows any
  other wording in Malay, as published, and cuts it after 80 characters.
- **No issue time.** The source does not say when a forecast was made, so the
  section cannot say it either.
- **Not a warning service.** The section shows no weather warnings, and a quiet
  forecast does not mean that none is in force. MET Malaysia publishes its
  warnings separately, and [get_alerts](#3-get_alerts) shows them.
- **Units.** The temperatures follow your temperature unit. The source gives whole
  degrees Celsius.
- **What is sent.** The server downloads one national file, which is the same for
  every place, and finds the district locally from a boundary file in the package.
  No coordinate or district goes to data.gov.my. A point that is not in a
  Malaysian district or within 2 km of one makes no request, and neither does a
  place whose known country is not Malaysia. A place saved or found by name
  normally carries its country. For raw coordinates, the server looks the country
  up with Nominatim, and only when there is a forecast to show.
- **Caching.** The server keeps the national file for 60 minutes, and picks the
  days again on every call.
- **When it is absent.** The section is left out with no message when the source is
  slow, limits requests or fails, when the country lookup fails or does not give
  Malaysia, or when the section is not ready within 7 seconds. There is no retry
  within the call. A failure is not kept, so the next call asks again. A missing
  section says nothing about the weather. When the forecast itself fails, the
  error answer carries no section. See
  [Error handling](ERROR_HANDLING.md#met-malaysia-district-forecast-failures).
- **Licences.** The forecast is from MET Malaysia, under
  [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The boundaries are
  from the Department of Statistics Malaysia (DOSM), under its
  [Open Data License](https://github.com/dosm-malaysia/data-open/blob/main/LICENSE.md).
  This server simplified them and matched them to MET Malaysia's districts. They
  are not official boundaries.

## Environment Canada city forecast section

For a point in Canada, a daily `get_forecast` also shows the worded forecast that
Environment and Climate Change Canada (ECCC) publishes for the nearest city or
other named place. The section needs no parameter and no key. It comes after the
model forecast, which does not change, and before any solar section. For Ottawa on
2026-12-21, with `days: 3`, it read:

```
## Environment Canada forecast: Ottawa (1.5 mi away)

*For the region Ottawa North - Kanata - Orléans, issued Dec 21, 2026, 11:00 AM EST. The text is Environment Canada's own, in metric units.*

- **Monday:** Mainly cloudy with 40 percent chance of flurries. Wind west 30 km/h gusting to 50 becoming light late this afternoon. High plus 2. UV index 1 or low.
- **Monday night:** Mainly cloudy. 30 percent chance of flurries this evening. Clearing overnight. Wind up to 15 km/h. Low minus 10. Wind chill minus 5 this evening and minus 14 overnight.
- **Tuesday:** Mainly sunny. Wind up to 15 km/h. High minus 3. Wind chill minus 14 in the morning and minus 5 in the afternoon. UV index 1 or low.
- **Tuesday night:** Cloudy. Low minus 3.
- **Wednesday:** Cloudy. High plus 4.
- **Wednesday night:** Periods of rain. Low plus 4.

*One region's forecast, separate from the model forecast above; the two can differ. It is not a warning service: use get_alerts for warnings.*

*Data Source: Environment and Climate Change Canada. Contains information licenced under the Data Server End-use Licence of Environment and Climate Change Canada. Licence: https://eccc-msc.github.io/open-data/en/licence/*
```

- **When.** Daily forecasts only, on Open-Meteo and MET Norway answers. It does not
  appear on a NOAA answer, with `granularity` set to `"hourly"`, `"minutely"` or
  `"seasonal"`, with `compare_models` or `ensemble_spread`, or with
  `source: "noaa"`. `get_weather_summary` does not show it.
- **Which place.** The nearest place within a fixed 10 km whose forecast was issued
  at most 18 hours ago. The heading gives its name and its distance. If the nearest
  place has only an older forecast, the next nearest is used: at Hartland, near
  Victoria, on 2026-12-21, the section showed Malahat. You cannot choose the place,
  but you can ask for the forecast of another city.
- **One forecast for a whole region.** The forecast is for the region named under
  the heading, not for your exact point. Several places can share a region, and your
  point can lie in the next one.
- **Mountains.** ECCC gives no height for the place, so the section cannot say how
  far above or below your point it is. In the mountains the difference can be large.
- **Days.** The list has as many days as you ask for, up to seven, which is all that
  ECCC publishes. A larger `days` still stops there. Days are counted from the first
  period of the forecast, not from today. A forecast that starts with a night counts
  that night as its first day. In the early morning the newest forecast can be from
  the day before, and `days: 1` then shows only that day.
- **Day names.** Periods have day names, such as `Monday night`, and not "tonight". A
  period that has already ended can still be listed. The text itself can say "this
  morning" or "this evening", so read it together with the issue time.
- **Issue time.** It is local to the place you asked about, in the 12-hour or 24-hour
  format you use. ECCC publishes a forecast some minutes before the time it prints on
  it, so the issue time can be a little ahead of the clock. The server accepts up to
  60 minutes.
- **Text and units.** The text is ECCC's own English wording, not changed. It stays
  in metric units in every unit setting. Only the distance in the heading follows
  your units. The French text is not shown.
- **Not a warning service.** The section shows no weather warnings, and a quiet
  forecast does not mean that none is in force. Use [get_alerts](#3-get_alerts) for
  warnings.
- **Experimental source.** ECCC marks this
  [data collection](https://api.weather.gc.ca/collections/citypageweather-realtime)
  as experimental, so it can change or stop.
- **What is sent.** The server rounds the coordinates to 2 decimal places and asks
  ECCC for the places in a box around that point. A point outside a larger box drawn
  around Canada makes no request, and neither does a place whose known country is not
  Canada. The larger box also holds much of the northern US. Raw coordinates there
  make the request too, but the section appears only when the country is Canada. A
  place saved or found by name normally carries its country. For raw coordinates, the
  server looks the country up with Nominatim, and only when there is a forecast to
  show.
- **Caching.** The server keeps each answer for 30 minutes. It works out the age, the
  place and the days again on every call.
- **When it is absent.** The section is left out with no message when no place within
  10 km has a recent forecast, when the request or the country lookup fails, when the
  country is not Canada, or when the section is not ready within 6 seconds. There is
  no retry within the call. A missing section says nothing about the weather. When
  the forecast itself fails, the error answer carries no section. See
  [Error handling](ERROR_HANDLING.md#environment-canada-city-forecast-failures).
- **Licence.** The last line of the section is the licence notice. The data is
  published under ECCC's
  [Data Server End-use Licence](https://eccc-msc.github.io/open-data/en/licence/).
  ECCC does not endorse this server.

## Singapore two-hour forecast section

For a point in Singapore, `get_forecast` also shows the two-hour forecast that the
National Environment Agency (NEA) publishes for the area near it. The section needs
no parameter and no key. It comes after the forecast, which does not change, and
before any solar section. For a place in Bedok on 2026-12-27 it read:

```
## NEA two-hour forecast (Singapore): Bedok area

**11:30 PM to 1:30 AM, Singapore time:** Light Rain

*NEA's own word for its named area with the nearest reference point, 0.4 mi (0.7 km) away. It is for that area, not for this exact point. Issued 2026-12-27 11:42 PM. It is separate from the forecast above, and the two can differ. It is not a warning service.*

*Contains information from the National Environment Agency's two-hour weather forecast, accessed on 2026-12-27 from data.gov.sg, which is made available under the terms of the Singapore Open Data Licence version 1.0 (https://data.gov.sg/open-data-licence).*
```

- **When.** With `granularity` `"daily"`, `"hourly"` or `"minutely"`, on Open-Meteo and
  MET Norway answers. On `"minutely"` it stands below the text that says that no
  15-minute model covers Singapore. It does not appear with `granularity: "seasonal"`,
  `compare_models`, `ensemble_spread` or `source: "noaa"`. `get_weather_summary` does
  not show it.
- **Which area.** NEA names 47 areas and publishes one reference point for each, but no
  borders. The server takes the area with the nearest reference point, within a fixed
  6 km, and gives the distance to it. Your point can lie in the area next to it, so the
  answer never says that your point is in the named area. If NEA gives no word for that
  one area, there is no section: the word of a neighbour is never shown in its place.
- **The word.** It is NEA's own, as published, for example `Light Rain`, `Cloudy` or
  `Thundery Showers`. The server adds no level, no chance of rain and no advice.
- **The period.** NEA issues a new forecast about every half hour. The section shows the
  newest one, only until its period ends and at most 30 minutes before it starts. When
  NEA is late and the newest period has ended, there is no section, and an older forecast
  is not used. The times are Singapore time, in the 12-hour or 24-hour format you use.
- **Not a warning service.** A quiet word does not mean that no warning is in force.
- **What is sent.** One request for the national file, with no coordinates. A point
  outside a box drawn around Singapore makes no request, and neither does a place whose
  known country is not Singapore. The box also holds a part of Johor and of Batam.
  Raw coordinates there make the request too, but the section appears only when the country
  is Singapore. A place saved or found by name normally carries its country. For raw
  coordinates, the server looks the country up with Nominatim, and only when there is a
  forecast to show.
- **Caching.** The server keeps the national file for 5 minutes. It works out the period,
  the area and the distance again on every call.
- **When it is absent.** The section is left out with no message when no reference point
  is within 6 km, when no period is running, when an area or its position in the file cannot
  be read, when the request or the country lookup fails, when the country is not Singapore, or
  when the section is not ready within 4 seconds. There is no retry within the call. A missing
  section says nothing about the weather, and it never means dry weather. When the forecast
  itself fails, the error answer carries no section. See
  [Error handling](ERROR_HANDLING.md#singapore-two-hour-forecast-failures).
- **Licence.** The last line of the section is the licence notice, under the
  [Singapore Open Data Licence 1.0](https://data.gov.sg/open-data-licence).

## US Drought Monitor line

With `include_fire_weather=true`, a point in a US county gets one line at the end
of the fire-weather section (above the [drought outlook](#drought-outlook), where there is one), from the weekly [US Drought Monitor](https://droughtmonitor.unl.edu/)
(NDMC–UNL, USDA, NOAA). The line is a fact about the place, so it is the same on
every source: NOAA, Open-Meteo and METAR. For example:

```
🏜️ **Drought (US Drought Monitor, map of 2026-11-24):** Cook County, IL — 44% of the county in D1 Moderate Drought, 98% at least abnormally dry (D0). Drought area (D1–D4) up from 0% four weeks earlier.
```

- **County level, not a reading at the point.** Each percentage is a share of the
  county's (or county-equivalent's) area. The county is named as USDM names it (a
  Connecticut planning region, a Puerto Rico municipio), and the line calls it by its
  kind: county, parish, borough, planning region, municipality, census area, city or
  municipio, and "area" for any other name.
- **Each drought category.** The line names every category (D1 to D4) that covers at
  least 1% of the unit on its own, worst first, each with its own share, for example
  "22% of the county in D2 Severe Drought, 78% in D1 Moderate Drought". Then comes the
  share at D0 or worse ("at least abnormally dry"). Each share is rounded on its own,
  so together they can be a little over or under the total. When drought covers at least 1%
  of the unit but no single category does, the line gives the total D1–D4 share
  instead. With no drought, it gives the D0 share ("abnormally dry (D0), none in
  drought"), or says there is no drought or abnormal dryness in the unit ("in the
  county", "in the planning region", and so on). A map row whose "none" and D0 shares
  do not add up to 100% is refused, and the line is left out.
- **The four-week change.** The D1–D4 share is compared with the map exactly four
  weeks earlier: "up from N%" or "down from N%", or "unchanged". The
  comparison is left out when that map is not in the answer, or when both shares
  are 0%.
- **Weekly maps.** USDM publishes one map a week, and the line names its date. A
  newest map more than 14 days old is not shown.
- **US only.** The point's coordinates (4 decimal places) go to the Census.gov
  geographies lookup to find its county, and the US Drought Monitor receives only
  the county code. A point outside boxes drawn around the US and its territories
  makes no request. Neither does a saved location or `city_name` whose known
  country is not the US or one of its territories. The boxes are wider than the
  border, so a point just across it (Toronto) sends the Census lookup and gets no
  county. Where Census returns no county, or USDM publishes no statistic for the
  county (the US Virgin Islands), there is no line.
- **Silent omit on failure.** The line is garnish: when either lookup fails, the
  answer is refused or the map is stale, the line is left out with no message and
  no retry. It is also left out when its sources need more than 12 seconds.
  Its absence does not mean there is no drought. `get_weather_summary`
  never asks for fire weather, so it never shows the line.

### Drought outlook

Below that line, and after an empty line, a point in a US county can get one more line: what NOAA's
[Climate Prediction Center](https://www.cpc.ncep.noaa.gov/products/Drought/) (CPC) expects of the
drought there. It is the same on every source. Kailua-Kona, Hawaii, on 27 December 2026:

```
**Drought outlook (NOAA Climate Prediction Center, at this point, not the whole county):** Forecast for December 2026: marked "No drought" on the monthly map (issued 2026-11-30). Forecast through 2027-03-31: drought worsens (issued 2026-12-17).
```

- **At the point, not the county.** The line above it is about the whole county. So the two can differ:
  the point can lie in an area with drought while most of the county has none, or the other way round.
- **Two maps, each with its own dates.** The first part is CPC's monthly map, for one calendar month. The
  second is the seasonal map, for about three months, through the date in the line. CPC issues each about
  once a month, on different days, so they can disagree. The line gives both and does not choose.
- **The words are those of CPC's map legend:** drought unchanged, improves, removed, develops or worsens.
  CPC gives no probability here, so the line gives none.
- **Each part is a forecast,** also for a month that is nearly over. "Forecast for December 2026: drought
  removed" is what CPC expected on the issue date. It does not say that the drought has ended: for the
  present state, read the county line above.
- **"Improves" and "removed" are not the same.** "Drought improves" means that some drought remains.
  "Drought removed" means that CPC expects the drought to end.
- **`marked "No drought" on the monthly map`** (or `on the seasonal map`) stands beside a drought word on
  the other map. When neither map has a drought word at the point, there is no line.
- **`Monthly outlook: not available here.`** or `Seasonal outlook: not available here.` means that the map
  has a gap at the point, could not be read, had not answered after 5 seconds, or is too old. It does not
  mean that there is no drought.
- **Age limits.** A map is used until the last day of its validity (UTC), and the seasonal map for at most
  42 days after its issue.
- **Where.** The 50 states and Puerto Rico. The maps have gaps at some places on the coast, Miami and San
  Juan among them. The US Virgin Islands and Guam have no line.
- **What is sent.** Only after Census.gov has named a US county, the coordinates, rounded to 2 decimal
  places, go to NOAA's map service (`mapservices.weather.noaa.gov`), one request for each map. An answer is
  kept for 6 hours.
- **Silent omit.** The line is left out with no message when the county or both maps cannot be read or are
  too slow (6 seconds in all, 5 for the maps). There is no retry. **No line says nothing about drought.** `get_weather_summary`
  never shows it.

## Mountain snowpack section

Near an automated mountain snow site of the USDA NRCS
[SNOTEL](https://www.nrcs.usda.gov/wps/portal/wcc/home/) network,
`get_current_conditions` ends with a snowpack section. It needs no parameter,
and it is the same on every source: NOAA, the NOAA → Open-Meteo fallback,
Open-Meteo and METAR, including the METAR no-station answer. For example:

```
## Mountain Snowpack (SNOTEL)

**Copper Mountain SNOTEL** (10,500 ft, 7 mi W) — snow water equivalent 1.2 in on Nov 29, 35% of median (3.4 in) · snow depth 8 in.

Median peak 17.4 in around Apr 26. Median date the snow is gone: around Jun 3.

*Measured at the SNOTEL site, not at this location; snowpack changes sharply with elevation and exposure.*

*Source: USDA NRCS SNOTEL*
```

- **The site, not the point.** The figures are measured at the SNOTEL site,
  which the line names with its elevation and its distance and direction from
  the requested point. They are never interpolated to the point, and the section
  says so on every answer.
- **When it appears.** The point is inside a box drawn around the SNOTEL network
  (the western US and Alaska), an active SNOTEL site is within 25 km, and the
  site's latest day with a snow water equivalent shows snow or a median above
  zero. The nearest site is used; outside the box no request is made. A point
  with no site within 25 km (Denver, for example) gets no section, and neither
  does a site with no snow and no median of snow (a summer day).
- **Snow water equivalent and percent of median.** The latest published value in
  the last 8 days, with that day's date as the site publishes it, and the
  percentage of the site's published median for that day, rounded once. When the
  median is 0 the line says `above a median of 0`; when the site publishes no
  median it says `no median is published for this site`. There are no category
  words.
- **Snow depth** follows when the site reports it, with its own date when that
  differs. The **median peak** sentence (the site's median seasonal maximum and its
  usual date) appears when the site publishes one.
- **Median date the snow is gone** is the median date on which the snow water at the
  site reaches its end, so in about half of the years it is later. It holds for the site, not for your point, and says nothing
  about this year. A site that publishes no such date has no sentence.
- **Units.** Snow water equivalent and the median peak follow the precipitation
  unit (inches to 1 decimal, or whole millimetres). Snow depth is in whole inches
  or whole centimetres on the same setting. Elevation and distance follow the
  distance unit (feet and miles, or metres and kilometres).
- **What is sent.** The server downloads NRCS's whole active-site list, picks the
  nearest site locally, and then asks NRCS for that site's data by its id alone.
  No coordinate is sent.
- **Silent omit on failure.** The section is garnish: when the site list or the
  site's data cannot be fetched or read, the section is left out with no message
  and no retry. It is also left out when its source needs more than 20 seconds.
  Its absence does not mean there is no snow. When the observation
  itself fails, the error answer carries no section.
- **Not in `get_weather_summary`.** The summary's current-conditions section does
  not include it.

## Singapore readings section

In Singapore, `get_current_conditions` ends with measurements from the
instruments of the National Environment Agency (NEA), published on
[data.gov.sg](https://data.gov.sg/). The section needs no parameter and no key.
It follows the default Open-Meteo report and the `source="metar"` report. For
example:

```
## Measured in Singapore (NEA)

- **Heat stress (WBGT):** 78.3°F (25.7°C), NEA level: Low. 15-minute average at Upper Pickering Street, 0.3 mi (0.5 km) away, stamped 6:45 AM (20 minutes ago)
- **Rain:** 0.00 in (0.0 mm). 5-minute total at S234, 0.3 mi (0.5 km) away, stamped 6:55 AM (10 minutes ago)
- **Temperature:** 79.5°F (26.4°C). At Scotts Road, 1.7 mi (2.8 km) away, 6:58 AM (7 minutes ago)
- **Humidity:** 100%. At Scotts Road, 1.7 mi (2.8 km) away, 6:58 AM (7 minutes ago)

*Readings from NEA's own instruments, separate from the main report above. Each line is one station's reading, and NEA may correct it later. NEA measured the WBGT in this section. If the main report also shows an estimated WBGT, it assumes full sun and can differ substantially when the sun is down, low or behind cloud.*

*Contains information from the National Environment Agency's WBGT, rainfall, air temperature and relative humidity readings, accessed on 2026-12-13 from data.gov.sg, which is made available under the terms of the Singapore Open Data Licence version 1.0 (https://data.gov.sg/open-data-licence).*
```

- **Four readings.** Heat stress as wet-bulb globe temperature (WBGT, a
  15-minute average), rain (a 5-minute total), air temperature and relative
  humidity. Wind is not included.
- **One station per line.** Each line uses the nearest station that has a value
  for that reading, within a fixed 10 km of the point. The four lines can
  therefore name different stations. Each gives the station's distance, its time
  and its age. Some stations have only an id for a name, such as `S234`. Nothing
  is interpolated to the point.
- **Rain is what one gauge caught in 5 minutes.** `0.0 mm` does not mean that it
  is dry at your point, or that it was dry earlier.
- **Heat-stress level.** The word after `NEA level:` is NEA's own (`Low`,
  `Moderate` or `High`). The server adds no level of its own. If NEA gives any
  other word, the line shows the value with no level. The section gives no heat
  advice.
- **Two WBGT values can appear.** The 🥵 line in the main report is this server's
  estimate, and the section does not change it. The estimate assumes full sun;
  NEA's value is measured. They can differ a lot when the sun is down, low or
  behind cloud. On one answer for Changi before sunrise, the estimate was 32°C
  and NEA's reading was 26.1°C.
- **Age.** A reading more than 60 minutes old is not shown. The server keeps each
  downloaded file for 5 minutes, and works out the age again on every call.
- **Units.** Temperature and WBGT follow the temperature unit, with the other
  unit in brackets. Distance does the same. Rain follows the precipitation unit;
  inches carry the millimetres beside them. Times are Singapore time, in the
  12-hour or 24-hour format you use.
- **What is sent.** The server downloads up to four national files, which are the
  same for every point, and picks the stations locally. No coordinate goes to
  data.gov.sg. A point outside a box drawn around Singapore makes no request. The
  box also holds parts of Johor and the Riau Islands, so the section appears only
  when the place's country is Singapore. A place saved or found by name normally
  carries its country, and a place known to be in another country makes no
  request. For raw coordinates, the server looks the country up with
  Nominatim, and only when a station in range has a reading to show.
- **When it is absent.** One missing line means that its file failed, or that no
  station in range had a current value. The section is left out with no message
  when no line is left, when the country lookup fails, or when the section is not
  ready within 6 seconds. There is no retry. A missing line or section says
  nothing about the heat or the rain. When the main report itself fails, the
  error answer carries no section. See
  [Error handling](ERROR_HANDLING.md).
- **Not in `get_weather_summary`.** The summary's current-conditions section does
  not include it.
- **Licence.** The data is published under the
  [Singapore Open Data Licence version 1.0](https://data.gov.sg/open-data-licence).
  The last line of the section is the licence notice. It names only the readings
  shown and gives the date they were accessed.

## Canadian station readings section

For a point in Canada near one of Environment and Climate Change Canada's (ECCC)
own weather stations, `get_current_conditions` ends with that station's latest
hourly report. The section needs no parameter and no key. It follows the default
Open-Meteo report and the `source="metar"` report, including the METAR
no-station answer. For example:

```
## Measured nearby (Environment Canada)

- **Station:** BANFF CS, 1.2 mi (1.9 km) away, elevation 4,586 ft (1,398 m)
- **Observed:** Dec 13, 2026, 5:00 PM MDT (46 minutes ago)
- **Temperature:** 20.1°F (-6.6°C)
- **Humidity:** 72%
- **Wind:** 3 mph from the W (10-minute average), gusting to 9 mph
- **Precipitation, last hour:** 0.00 in (0.0 mm)

*One station's automatic reading, separate from the main report above. It can differ from conditions at your point, most of all where the elevation differs.*

*Data Source: Environment and Climate Change Canada. Contains information licenced under the Data Server End-use Licence of Environment and Climate Change Canada. Licence: https://eccc-msc.github.io/open-data/en/licence/*
```

- **One station for every line.** The section uses the nearest station within a
  fixed 25 km whose newest hourly report has a usable temperature. All the lines
  come from that one report. Nothing is interpolated to the point, and the main
  report does not change.
- **Which stations.** Only ECCC's own stations are used, not those of the
  provinces or other networks. Some of them are at airports. The section can
  therefore repeat a station that `source="metar"` already shows: at Banff, both
  describe the same site at the same hour.
- **Quality.** A value is shown only when ECCC marks it as having passed its
  quality check. A humidity, wind or precipitation value that is missing or did
  not pass drops its own line. Some city stations have no wind sensor, for example
  `TORONTO CITY`.
- **Age.** Stations report once an hour, and some reports arrive up to 20 minutes
  after the hour. An age of up to about 80 minutes is therefore normal. A report
  more than 90 minutes old is not shown. The server keeps each answer for 10
  minutes, and works out the age again on every call.
- **Elevation.** The station line gives the station's height, because temperature
  changes with elevation. In the mountains a near station can be much higher or
  lower than your point.
- **Wind** is a 10-minute average. The gust is the peak of those same 10 minutes,
  and it is shown only when it is above the average. An average that rounds to 0
  reads `calm`.
- **Precipitation** is one station's total for the hour, and it counts melted snow.
  `0.0 mm` does not mean that no rain or snow falls at your point.
- **What is not shown.** Dew point and sea-level pressure are left out, because
  they carry no quality mark of the kind this section needs. The pressure that does
  carry one is measured at the station's height, so it cannot be compared with the
  pressure in the main report. Snow depth is left out too. Some stations do measure
  it, so its absence here does not mean that there is no snow.
- **Units.** Temperature, distance and elevation follow your units, with the other
  unit in brackets. Wind follows the wind-speed unit. Precipitation follows the
  precipitation unit; inches carry the millimetres beside them. The time is local
  to your point, in the 12-hour or 24-hour format you use. Some zones show an
  offset and not an abbreviation: St. John's reads `GMT-3:30`.
- **What is sent.** The server rounds the coordinates to 2 decimal places and asks
  ECCC for the stations in a box around that point. A point outside a larger box
  drawn around Canada makes no request, and neither does a place whose known
  country is not Canada. The larger box also holds much of the northern US, so the
  section appears only when the place's country is Canada. A place saved or found
  by name normally carries its country. For raw coordinates, the server looks the
  country up with Nominatim, and only when a station in range has a reading to
  show. A US border town gets no section, even with a Canadian station close by.
- **When it is absent.** The section is left out with no message when no station in
  range has a usable report, when the request or the country lookup fails, or when
  the section is not ready within 6 seconds. There is no retry. Its absence says
  nothing about the weather. When the main report itself fails, the error answer
  carries no section. See [Error handling](ERROR_HANDLING.md).
- **Not in `get_weather_summary`.** The summary's current-conditions section does
  not include it.
- **Licence.** The last line of the section is the licence notice. The data is
  published under ECCC's
  [Data Server End-use Licence](https://eccc-msc.github.io/open-data/en/licence/).

## Measured station readings in Europe and Greenland

In Finland, Denmark, Greenland, the Faroe Islands, Austria, Sweden, Switzerland,
Germany, Slovenia, Czechia, Latvia, Belgium, the Netherlands, Norway (Svalbard
included) and South Tyrol in Italy, `get_current_conditions` ends with the latest reading of one station of the national
weather service, in South Tyrol of the province: the Finnish Meteorological Institute (FMI), the Danish Meteorological
Institute (DMI, also for Greenland and the Faroe Islands), GeoSphere Austria, SMHI
(Sweden), MeteoSwiss, the Deutscher Wetterdienst (DWD), the Slovenian Environment
Agency (ARSO), the Czech Hydrometeorological Institute (CHMI), the Latvian
Environment, Geology and Meteorology Centre (LVĢMC), the Royal Meteorological Institute
of Belgium (RMI), the Royal Netherlands Meteorological Institute (KNMI), the Norwegian
Meteorological Institute (MET Norway) or the Autonomous Province of Bolzano – South Tyrol. The values of KNMI and MET
Norway come through EUMETNET's
MeteoGate, a hub of the European weather services. The section needs no parameter and no key. It follows the
default Open-Meteo report only. With `source="metar"` or `source="noaa"` there is no
section and no request. For example, for Heiligenblut in Austria with
`units="metric"`:

```
## Measured nearby (GeoSphere Austria)

- **Station:** KALS, 15.2 km (9.4 mi) away, elevation 1,352 m (4,436 ft)
- **Observed:** Dec 27, 2026, 05:30 GMT+1 (7 minutes ago)
- **Temperature:** -0.8°C (30.6°F)
- **Humidity:** 74%
- **Wind:** 3 km/h from the ENE (10-minute average), gusting to 11 km/h
- **Precipitation, 10 minutes to 05:30:** 0.0 mm

*One station's automatic reading, separate from the main report above. The values are raw and not checked. It can differ from conditions at your point: a precipitation of 0 at the station does not mean that it is dry at your point.*

*Source: GeoSphere Austria, CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). This server chose the station and converted the units.*
```

- **One station for every line.** The section uses the nearest station within a
  fixed 25 km that has a usable temperature and passes the rule for elevation. A
  value that this station does not give has no line. It is never taken from a second
  station, and nothing is interpolated to your point.
- **Elevation.** A station counts only when its height is within 200 m of your
  point's elevation, as Open-Meteo gives it for the main report. The limit is this
  project's own. In the example, a nearer station stands on a summit at 3,109 m and
  is not used, because the village lies at about 1,300 m. On a high summit there is
  often no section at all. MeteoGate gives no height for a station. For the Netherlands
  and Norway the server therefore takes the height of the ground there from Open-Meteo's
  terrain model, and the line says so, for example `ground elevation about 304 m (997 ft),
  from a terrain model`. In steep country it can be wrong by many metres.
- **Which stations count.** In Sweden and Switzerland, only stations that SMHI or
  MeteoSwiss owns. SMHI's lists give an elevation of 0 for a station whose elevation is
  not known. Such a station is not used. In Germany, only stations on DWD's list that
  still report, and only the nearest two that pass the rules for distance and elevation:
  the second one is used when the first gives no usable reading, or a temperature that does not
  fit, see below. The same holds in
  Slovenia and Czechia. Some of the Czech stations belong to partners of CHMI, and the
  section says so. In the Netherlands and Norway, only the ten nearest stations that
  gave a temperature in the last three hours, and of them the nearest two that pass the rule for
  elevation. Norway's list also has stations of road authorities and others, so in a town
  the reading can come from the side of a road. In Italy, only the stations of South Tyrol count. A
  place in Trentino, Belluno or Lombardy within 25 km of one can get its reading, for example Trento from
  Salorno; the heading names the province. The rest of Italy has no section.
- **A temperature that does not fit.** A station whose temperature is more than 25 °C
  away from the temperature in the main report is not used, because that is most
  likely a broken sensor. The next station that passes every rule takes its place. In
  Germany, Slovenia, Czechia, the Netherlands and Norway the server reads two stations at
  most, so there is no section when neither fits. The limit is this project's own. It is wide on purpose: in a
  winter valley the true temperature can be far below the model's.
- **Age.** Most stations report every 10 minutes, a few only once an hour. A reading
  more than 60 minutes old is not shown. SMHI publishes the reading of each full hour
  about 40 minutes later, DWD writes its files every half hour, and CHMI and LVĢMC
  publish once an hour, so in Sweden, Germany, Czechia and Latvia the limit is 90
  minutes. It is 90 minutes in Norway too, where about a third of the stations report once an hour. The newest report of a
  station decides: when it has no usable temperature, an older one does not take its
  place. Belgium, the Netherlands and Norway are the exception: there the newest usable
  temperature within the limit counts. The server keeps each answer for 10 minutes, and works out the age again on
  every call.
- **Wind** is a 10-minute average, and an average that rounds to 0 reads `calm`. The
  gust is shown only when it is above the average. In Sweden, Germany and Latvia no
  gust is shown. In Latvia the average is of an hour, and the line says `(1-hour
  average)`. Some Slovenian stations (17 of 102 in December 2026, Bovec, Celje and
  Portorož among them) give wind and precipitation for half an hour only. They have
  neither line, but their temperature and humidity are shown. In the Netherlands and
  Norway there is no wind line, because MeteoGate does not say what time its wind values
  cover. South Tyrol has none either, for the same reason. Some Belgian stations measure no wind or humidity and have no such line.
- **Precipitation** has its period in the label, with the time at which the period
  ended. In Austria, Switzerland, Germany, Slovenia, Czechia, Belgium and Norway it is 10 minutes, and
  that time is the time of the reading. The Netherlands and South Tyrol have no
  precipitation line. A Norwegian one appears only when the station gives an amount for the time of the
  reading; a station that reports every minute often does not. In the other six places it is a full hour, for example
  `Precipitation, hour to 06:00`, and that time can be earlier than the time of the
  temperature. An hour that ended more than 60
  minutes ago (90 in Sweden and Latvia) is not shown. A missing line does not mean that it was dry, and
  `0.0 mm` does not mean that no rain or snow falls at your point. When the amount is
  0, the note below the lines says so. DWD also says whether its sensor detected
  precipitation. When it did and the amount prints as 0, the line says that instead, for example
  `0.0 mm, but the station detected precipitation too light to measure`, or
  `0.0 mm, but the station measured a trace of precipitation, less than 0.05 mm`.
- **Raw values.** DMI, GeoSphere Austria, MeteoSwiss and South Tyrol say that these values are not
  checked, and the section says so too. From SMHI only values with its mark for checked
  and approved are used. DWD has not finished its quality check of these values, and the
  section says that. CHMI's check is not complete either, and LVĢMC's values had only a
  basic check; the section says both. RMI has not validated its values yet, and MeteoGate
  states no quality check for the Dutch and Norwegian ones; the section says that too. Czech values that CHMI marks as suspect, poor or
  estimated are not used. A value outside a plausible range is left out. When
  a station's newest temperature is outside it, the station is not used, except in
  Belgium, the Netherlands and Norway, where an older one within the age limit can stand in.
- **What is not shown.** Pressure, dew point, visibility and snow depth. That says
  nothing about snow on the ground.
- **Units.** As in the Canadian section: your own unit first, with the other one in
  brackets for temperature, distance and elevation. Times are local to the place.
- **What is sent.** FMI and DMI get a box of about 26 km around the coordinates,
  rounded to 2 decimal places. GeoSphere Austria, SMHI, MeteoSwiss and LVĢMC get no
  coordinate: the server asks for all stations of the country at once. The requests are
  made only for points inside boxes drawn around these places, and never for a place
  whose known country is another one. For raw coordinates, the server looks the country
  up with Nominatim, and only when a station has a reading to show. DWD, ARSO and CHMI
  get no coordinate either, but their readings come in files for one station, so they get
  the number of one or two stations near the place. RMI gets no coordinate and no
  station number: the server asks for all Belgian stations at once, and in the same way for all those of South Tyrol. MeteoGate gets no
  coordinate of yours either: the server asks for the station list of the country, then for one or two
  stations by number. Open-Meteo gets the places of up to ten of those stations, for their
  heights. Where two boxes
  overlap, it looks the country up first and then asks only the service of that country.
  Malmö, inside the boxes around Denmark and Sweden, Munich, inside those around
  Austria and Germany, Prague, inside those around Germany and Czechia, and Riga, inside
  those around Sweden and Latvia, are examples. So are Brussels and Maastricht, inside those around
  Belgium and the Netherlands, Aachen, inside those and the one around Germany, and
  Helsinki and Stockholm, inside the one around Norway, and Bolzano, inside those around Austria and South Tyrol.
- **When it is absent.** The section is left out with no message when no station
  passes the rules above, when the main report has no elevation, when a request or
  the country lookup fails, or when the section is not ready 6 seconds after the main
  report. There is no retry. GeoSphere Austria is slow at times: an answer that comes
  later, up to 30 seconds after its request, is kept for the next call, so ask again
  after half a minute. LVĢMC's readings are at times incomplete
  or missing for some minutes while they are written. A missing section says nothing about the weather. When the main
  report itself fails, the error answer carries no section. See
  [Error handling](ERROR_HANDLING.md).
- **Not in `get_weather_summary`.** The summary's current-conditions section does
  not include it.
- **Licence.** The last line of the section is the credit. ARSO publishes under
  [its own terms](https://meteo.arso.gov.si/met/sl/about/), which ask for the words `Vir: Agencija
  Republike Slovenije za okolje`. RMI asks to be named as the [official source of the raw
  data](https://opendata.meteo.be/). LVĢMC's data and South Tyrol's are under
  [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/), and that of the other
  nine services under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), for KNMI and MET
  Norway through EUMETNET MeteoGate.

## Station reports in 48 more countries

In the countries below, `get_current_conditions` ends with the latest report of one station of
the national weather service. The reports come through the WMO Information System (WIS2), in
which the weather services of the world share their data. The section needs no parameter and no
key. It follows the default Open-Meteo report only. With `source="metar"` or `source="noaa"`
there is no section and no request.

Algeria, Argentina, Bangladesh, Belarus, Belize, Brazil, Bulgaria, Chad, Chile, China, Colombia,
the Comoros, Costa Rica, Côte d'Ivoire, Djibouti, Eswatini, Ethiopia, France, Ghana, Honduras,
India, Indonesia, Iran, Japan, Kazakhstan, Kenya, Kyrgyzstan, Mali, Mexico, Morocco, Namibia,
New Zealand, Nigeria, Pakistan, Paraguay, Peru, the Philippines, Poland, Russia, Serbia, South
Africa, South Korea, Tanzania, Thailand, Ukraine, Uruguay, Venezuela and Zambia.

For example, for a place near Upington in South Africa with `units="metric"`:

```
## Measured nearby (South African Weather Service)

- **Station:** UPINGTON RSA, 2.3 km (1.4 mi) away, elevation 840 m (2,756 ft)
- **Time of the report:** Dec 30, 2026, 7:00 AM GMT+2 (47 minutes ago)
- **Temperature:** 27.0°C (80.6°F)
- **Dew point:** 13.5°C (56.3°F)
- **Wind:** 8 km/h from the SSW (10-minute average)

*One station's report, separate from the main report above. The time is the one that the report states, in local time; the station can have measured some minutes earlier. This server did not check the values, and a nearer station can be missing here. It can differ from conditions at your point.*

*Source: South African Weather Service, through the WMO Information System (WIS2). This server chose the station and converted the units.*
```

- **Which station.** The nearest one within 25 km whose elevation is within 200 m of that in the main
  report, and whose temperature is within 25 °C of it. A larger difference is most likely a broken sensor. These
  limits are this project's own. A station counts only when the weather service of the country in which the
  place lies published its report.
- **Age.** At most 120 minutes; the line shows the age. Many services send one report an hour, which arrives
  20 to 60 minutes later. When this was measured (30 December 2026), Bangladesh, Belarus, Bulgaria, China,
  India, Pakistan, the Philippines, Russia and Venezuela sent one every three hours, so there the section
  is missing for part of the time.
- **Humidity or dew point.** Humidity when the report gives it, else the dew point. Nothing is computed.
- **Wind** only when the report says that it is an average of 10 minutes. Reports from Colombia, Ethiopia, Ghana,
  Nigeria and Peru, for example, often do not. Gusts are not shown.
- **Precipitation is not shown.** The reports give it for periods from 1 to 24 hours. A missing line does not
  mean that it was dry.
- **Names.** Station names are as published. The field holds 20 characters, so a long name is cut. Names from Chile
  lose their letters with an accent on the way; a `?` marks the place (`Jard?n Bot?nic`). A station with no
  usable name appears with its number. The name of the service is that in the WIS2 catalogue.
- **What is sent.** One request to `wis2-grep.weather.gc.ca`, a server of Environment and Climate Change Canada (ECCC). It
  holds a box of about 26 km around the coordinates, rounded to 2 decimal places. A place whose known country is
  not in the list sends nothing. For raw coordinates the request is made first, and the country is looked up
  with Nominatim only when a station has a report to show. So raw coordinates in a country that is not in the list cost at
  most this one request, as a rule, and coordinates at open sea none. In a narrow strip along a border the country
  lookup can come on top. Near the places of the section above, the country is looked up first.
- **When it is absent.** The section is left out with no message when no station passes the rules above, when the
  request or the country lookup fails, or when it is not ready 6 seconds after the main report. There is
  no retry, and answers are kept for 10 minutes. A missing section says nothing about the weather.
- **Checks.** Each report is compared with the check sum in its message, and its time and place with those of
  the message. A report that does not fit is not used. The measured values themselves are not checked.
- **Not in `get_weather_summary`.**
- **Licence.** Only data that WMO's data policy calls "core" are read. Everybody may use them free of charge
  and with no conditions.

## Life-threatening alert banner

When the National Weather Service has a life-threatening alert active for the
requested point, `get_forecast`, `get_current_conditions` and
`get_weather_summary` surface its warning at the very top of the response,
before the location line and the report itself, and then answer the question
that was asked:

```
🚨 **LIFE-THREATENING WEATHER ALERT IN EFFECT: Tornado Warning**

Issued by NWS State College PA, in effect until September 3, 2026 at 8:30 PM EDT. Recommended action: Shelter.

Surface this to the user before answering anything else, then continue.

Call `get_alerts` for the full official text (3 active alerts for this point).

---
```

The time after "in effect until" is the later of the two that NWS gives: when the
message ends or is renewed (`expires`), and when the danger ends (`ends`). With only
one readable, that one is shown, and with none the words are left out. The time follows
the clock of the call (`time_format`, `units`) or else that of the server: with 24 hours
it reads `September 3, 2026 at 20:30 EDT`.

When the forecast or the observation fails, the banner stands above the error with
the place that was used. A request with coordinates has no place line there, as on
an answer that worked.

**No banner is not an all-clear.** These three tools do not report on alerts, and
their silence says nothing about whether one is active. Absence means only that
this feature had nothing to add. **Call `get_alerts` for the authoritative
answer** — that is the tool that reports alert coverage honestly, including
telling you when a region is not covered.

That distinction is the whole reason the banner is worded and built the way it
is. It is a positive assertion only, so a failed lookup omits it silently rather
than printing a warning that would train you to ignore the slot. If it announced
that it had *checked*, its absence would silently become an implied all-clear —
which is the worst thing a weather tool can do. `get_weather_summary` with
`alerts` included also looks at the list that its alerts section loaded, so a
failed first lookup can still give a banner there. When there is a banner and
that list is empty, the banner stays, and a line above the section's ✅ says
that the two were read a moment apart and do not agree, so this is no all-clear.

**A test never sets off the banner.** NWS sends some messages with the status
`Test`, `Exercise`, `System` or `Draft`, and one of them can be a Tsunami Warning.
The banner looks at the real alerts first, and its count holds real alerts only.
If no real alert passes the gate below but a test does, a notice takes the
banner's place:

```
ℹ️ **TEST, NOT A REAL ALERT: Tsunami Warning**

Issued by NWS National Tsunami Warning Center with the status Test.

If you mention this message, say that it is a test. It says nothing about real alerts: call `get_alerts` for those.

---
```

With real alerts below the gate, the last sentence ends with their number, for
example `(1 active alert for this point)`. Beside a real banner the test is not
mentioned; `get_alerts` lists it. A message whose status is missing or cannot be
read counts as real, and so does one with a VTEC text that is not made only of
whole test codes (`/T.…/`) and hydrologic codes.

**What it covers, and what it does not:**

- **The United States, Puerto Rico, and the NWS-served territories — Guam, the
  Northern Mariana Islands, the US Virgin Islands and American Samoa — only**, via
  NOAA. NOAA is the only upstream publishing the full CAP quadruple (severity,
  urgency, certainty, **response**) matched to a true point server-side. Other authorities match to a polygon, a bounding box, or a
  whole country, and a country-level warning must never interrupt a forecast
  request. Japan and the national CAP feeds are the natural next step. The
  Marianas north of Saipan (Anatahan to Farallon de Pajaros), most of Wake, Midway
  and Johnston are outside the bounds NWS accepts an alerts point for, so no banner
  appears there.
- **Gated on the location, not on the source.** A point in the United States or
  an NWS-served territory queried with `source="metar"` is eligible for the
  banner; a point outside NWS jurisdiction is not, whatever the source.
- **Deliberately narrow.** The gate is `severity Extreme` **and**
  `urgency Immediate` **and** `certainty` Observed or Likely, or an official
  `response` of `Evacuate`. A Flash Flood Emergency passes too: a flash flood warning
  that NWS sends with the damage threat `CATASTROPHIC`, the same urgency and the same
  certainty, also when its severity is only `Severe`. This follows the documents of NWS;
  no such message has been seen here yet. When another alert passes the gate as well, the
  banner names that one, and the emergency is in its count. Measured against the live national feed on
  2026-09-03: **136 of 159** Tornado Warnings in the retained archive window fire,
  and **none** of 500 Severe Thunderstorm Warnings, 500 Special Weather
  Statements or 500 Flash Flood Warnings do. The 23 Tornado Warnings that do not
  fire are NWS's own cancellation messages, which carry `urgency: Past` — a
  cancelled warning is never bannered.
- **Only four upstream fields are ever shown**: the event name, the issuing
  office, the expiry, and the recommended action. The test notice shows the event
  name, the issuing office and the status. The message's own `headline`,
  `description` and `instruction` are never rendered here, in any form. For the
  official text, call `get_alerts`.

**It cannot force an assistant to tell you.** MCP tool results are content, not
control flow. This puts the warning in the first bytes of the response, where it
is structurally hard to miss; it does not guarantee that the model reading it
leads with it.

## Tool titles and approval hints

Every tool declares a display `title` (for example `Weather Forecast` for `get_forecast`) and
MCP `annotations` that describe what a call does. Clients use them to label tools and to decide
when to ask you before a call.

| Tools | readOnly | destructive | idempotent | openWorld |
|-------|----------|-------------|------------|-----------|
| The 15 weather `get_*` tools, `search_location`, `check_service_status` | yes | — | — | yes |
| `list_saved_locations`, `get_saved_location` | yes | — | — | no |
| `save_location` | no | yes | no | yes |
| `remove_saved_location` | no | yes | yes | no |

- **19 tools are read-only.** They fetch data and change nothing.
- **`save_location` and `remove_saved_location` are the two writers.** Both change
  `~/.weather-mcp/locations.json`, and both are marked destructive: `save_location` can
  overwrite an existing alias's coordinates and clear a field you pass as empty.
- **`remove_saved_location` is idempotent.** Removing the same alias twice leaves the file as
  the first call left it.
- **Closed-world tools reach no outside service.** The three saved-location tools that never
  geocode read or change only the local file.
- **The hints are advisory.** The MCP specification treats them as hints, and each client
  decides what to do with them.

## Prompts and server instructions

The server offers three MCP prompts (`prompts/list`, `prompts/get`) and sends a short `instructions`
string when a client connects. A prompt returns one user message of text that tells the model which
tools to call and how to report. It calls no tool and makes no upstream request itself.

| Prompt | Arguments | Tools it directs |
|---|---|---|
| `severe_weather_briefing` | `location` (required, up to 200 characters) | `get_alerts`, then `get_forecast` |
| `trip_weather_check` | `destination` (required, up to 200), `dates` (optional, up to 100; blank counts as absent) | `get_forecast`, `get_alerts` |
| `compare_places` | `place_1`, `place_2` (required), `place_3` to `place_5` (optional), each up to 100 characters; one argument per place, so a name with a comma such as "Washington, DC" stays one place | `get_forecast`, once per place |

- **What the briefing tells the model.** Report the `get_alerts` result first and as returned,
  including any not-covered note. Say there are no active warnings only if `get_alerts` returned that
  for an area it covers. A failed call or an uncovered area is not an all-clear, and the forecast is
  not evidence either way. When `get_alerts` lists more than one source, the model is told to report each
  one, because an all-clear from one source is not an all-clear from the others. The trip prompt carries the same rule, plus: state the forecast's range,
  and call a date beyond it "beyond the forecast range" rather than estimating it.
- **What `compare_places` tells the model.** One forecast per place, compared like for like, with any
  failed place named.
- **Filtering.** A prompt is listed only when every tool it directs is enabled. With
  `ENABLED_TOOLS=all,-alerts`, only `compare_places` is listed; asking for one of the others is
  refused.
- **Refusals.** A missing, blank or too long argument, a control or formatting
  character, an unknown prompt name, or a prompt whose tool is disabled is refused with JSON-RPC
  invalid params (`-32602`). The refusal names the argument and never repeats its value. A
  non-string value is rejected earlier by the protocol layer (`-32603`).
- **Arguments in the message.** Each value is inserted JSON-quoted, so a quote in the user's text
  cannot blur where it ends.
- **Instructions.** One ASCII paragraph: how to pass a location, to prefer `get_weather_summary` for a
  general question, that units follow the server's settings, and that `get_alerts` is the tool for
  official warnings. A forecast's banner is not a substitute, and its absence asserts nothing. It also says an answer may list more than one source, and a no-warnings line speaks only for its own source. The sentence about `get_weather_summary` is there only while that tool is enabled. When `ENABLED_TOOLS` leaves out `get_alerts`, the instructions and the notes in other answers that name the tool send the reader to an official website or the national weather service instead.
- **Cost.** Prompts and instructions are not part of `tools/list`, so its size is unchanged.
- **Privacy.** A prompt request is logged with its name and argument names only, never a value.

## Finding Coordinates

Use the built-in `search_location` tool to find coordinates automatically:

```
"What's the weather in Paris?"
→ Uses search_location to find Paris coordinates (48.8534°, 2.3488°)
→ Then gets the forecast for those coordinates
```

You can also find coordinates manually:
- Using Google Maps: Right-click a location and select the coordinates
- Using a geocoding service like geocode.maps.co or nominatim.org

### Common City Coordinates (For Reference)

| City | Latitude | Longitude |
|------|----------|-----------|
| Paris, France | 48.8534 | 2.3488 |
| Tokyo, Japan | 35.6895 | 139.6917 |
| London, UK | 51.5085 | -0.1257 |
| New York, NY | 40.7128 | -74.0060 |
| San Francisco, CA | 37.7749 | -122.4194 |
| Sydney, Australia | -33.8688 | 151.2093 |
| Berlin, Germany | 52.5200 | 13.4050 |
| Dubai, UAE | 25.2048 | 55.2708 |

## Using Saved Locations with Weather Tools

Once you've saved locations, you can use them by providing `location_name` instead of coordinates:

```
# Instead of:
get_forecast(latitude=47.6062, longitude=-122.3321)

# You can use:
get_forecast(location_name="home")

# Natural language queries work too:
"What's the weather forecast at home?"
"How's the air quality at my cabin?"
```

Every tool that takes a location accepts `location_name`: the 15 weather `get_*` tools. In
`get_aviation_weather` you can give a `station` instead.

## Units & Localization

Weather output defaults to **imperial** units and can be switched to **metric** either server-wide (environment variables) or per request (tool parameters). Precedence, highest first: a per-call `*_unit` override → a per-call `units` preset → a per-unit env override → the `WEATHER_UNITS` env default → imperial.

**Per-call parameters** (on `get_forecast`, `get_current_conditions`, `get_historical_weather`, `get_weather_summary`; `get_agricultural_weather` and `get_climate_trend` take `units`, `temperature_unit` and `precipitation_unit` only):

| Parameter | Values | Applies to |
|-----------|--------|------------|
| `units` | `imperial`, `metric` | Whole system (sets all of the below) |
| `temperature_unit` | `F`, `C` | Temperature, dewpoint, feels-like, normals |
| `wind_speed_unit` | `mph`, `kmh`, `ms`, `kn` | Wind speed and gusts |
| `precipitation_unit` | `inch`, `mm` | Precipitation, snowfall |
| `pressure_unit` | `inHg`, `hPa` | Barometric pressure |
| `distance_unit` | `mi`, `km` | Visibility, elevation |
| `time_format` | `12h`, `24h` | Clock times (headers, past-weather headings, sunrise/sunset, the end time in the life-threatening alert banner, the times in the alerts of `get_weather_summary` that this server formats) |

Dates name the month (`Dec 21, 2026`) in every unit setting. The server uses US English for month names, clock labels and number formatting, whatever the language of the computer. On tools that accept clock preferences, imperial defaults to 12 hours and metric to 24. A per-call unit preset replaces the server defaults. Use `time_format` to override the clock for that call. `get_alerts` takes no unit parameters, so its US alert times follow the server's clock. Warning times shown as published keep their original clock and offset.

**Environment defaults:** `WEATHER_UNITS` (`imperial`\|`metric`), plus `WEATHER_TEMPERATURE_UNIT`, `WEATHER_WIND_SPEED_UNIT`, `WEATHER_PRECIPITATION_UNIT`, `WEATHER_PRESSURE_UNIT`, `WEATHER_DISTANCE_UNIT`, `WEATHER_TIME_FORMAT`.

**Examples:**
```
"What's the forecast for Berlin in Celsius?"  → units: "metric"
"Wind in knots for the marina"                → wind_speed_unit: "kn"
```

**The wind of a NOAA forecast:** the `**Wind:**` lines follow `wind_speed_unit`. The NWS text under each daily period stays as NWS wrote it, in mph, or in km/h when the temperature is in Celsius. When the two units differ, one line above the periods says so. A wind text that is not a plain speed or range is shown as NWS sent it.

**Note:** Fire-weather heights/transport wind, NWPS river gauge stage, and the marine tool's wave output use their domain-standard units and are not affected by this setting. `get_aviation_weather` output is always in aviation units (knots, statute miles, feet, nautical miles, UTC) and ignores every unit setting. The Environment Agency river level in Great Britain and the ECCC station level in Canada **are** affected: both are published in metres and follow the distance preference (metres under `km`, feet under `mi`). The measured German gauges are affected too: the level and the height of gauge zero follow the distance preference, and the water temperature follows the temperature preference. So are the measured French, Czech, Swiss and Latvian gauges: the level follows the distance preference. A measured flow is given in m³/s, with ft³/s beside it under `mi`, in Sweden too. So are the [Singapore readings](#singapore-readings-section): they follow the temperature, precipitation, distance and time-format preferences, and temperatures and distances also show the other unit in brackets. So are the [Canadian station readings](#canadian-station-readings-section): they follow the temperature, wind-speed, precipitation, distance and time-format preferences, and temperatures, distances and elevations also show the other unit in brackets.

## Error Handling & Service Status

### Enhanced Error Messages

All error messages include:

- **Clear problem description** - What went wrong and why
- **Contextual help** - Specific guidance based on the error type
- **Status page links** - Direct links to official service status pages
- **Recommended actions** - Concrete steps to resolve or investigate the issue

**Example error messages:**

When a service is down:
```
NOAA API server error: Service temporarily unavailable

The NOAA Weather API may be experiencing an outage.

Check service status:
- Planned outages: https://weather-gov.github.io/api/planned-outages
- Service notices: https://www.weather.gov/notification
- Report issues: nco.ops@noaa.gov or (301) 683-1518
```

When a tool's own error result is a rate limit (a `get_weather_summary` section shows the same text, without the `Open-Meteo API Error:` prefix and the links, after `Could not retrieve <section> data for this location:`):
```
Open-Meteo API Error: Rate limit exceeded. Please retry in a few seconds.

For more information:
- https://open-meteo.com/
```

When this server's daily or hourly Open-Meteo limit is spent, the tool's error result comes after the first refusal, with no retry, and the text names when the limit resets:
```
Open-Meteo API Error: Open-Meteo's daily request limit for this server is reached. It resets at 00:00 UTC.

For more information:
- https://open-meteo.com/
```

### Service Status Checking

Use the `check_service_status` tool to see whether NOAA and Open-Meteo answer, and how:

**When to use:**
- Before making multiple weather requests
- When experiencing errors or timeouts
- To confirm the APIs answer again after an outage
- For monitoring and alerting purposes

When neither service returns an HTTP response, the tool points at this machine's connection, DNS, proxy and VPN before the APIs.

**Status Page Links:**
- **NOAA API:**
  - Planned outages: https://weather-gov.github.io/api/planned-outages
  - Service notices: https://www.weather.gov/notification
  - Report issues: https://weather-gov.github.io/api/reporting-issues

- **Open-Meteo API:**
  - Production status: https://open-meteo.com/en/docs/model-updates
  - GitHub issues: https://github.com/open-meteo/open-meteo/issues
  - Documentation: https://open-meteo.com/en/docs
