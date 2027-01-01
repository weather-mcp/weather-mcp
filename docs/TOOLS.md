# Tool Reference

Complete reference for all 21 MCP tools provided by the Weather MCP Server: what each tool does, its parameters, an example of the answer, what the parts of the answer mean, and what the answer does not say.

How the server gets its data (waits, retries, station choice, caching, failure rules) is in [TOOL_CONTRACTS.md](./TOOL_CONTRACTS.md), [ERROR_HANDLING.md](./ERROR_HANDLING.md) and [ARCHITECTURE.md](./ARCHITECTURE.md). Coverage by country is in [COVERAGE.md](./COVERAGE.md), licences and credits in [DATA_SOURCES.md](./DATA_SOURCES.md).

> **Tool presets:** By default the server exposes the `basic` preset (6 tools, led by `get_weather_summary`). Set `ENABLED_TOOLS=all` to enable everything. See [Tool Selection](./CONFIGURATION.md#tool-selection). A text names another tool only while that tool is enabled, so with a shorter list some answers quoted here lose a sentence.

## Common parameters

**Location.** Every weather tool accepts the place in one of three ways. Precedence: coordinates > `location_name` > `city_name`.

| Parameter | Meaning |
|---|---|
| `latitude`, `longitude` | Numbers, -90 to 90 and -180 to 180. Send both |
| `location_name` | Alias of a [saved location](#14-save_location), such as `"home"` |
| `city_name` | Free text to look up, such as `"Bend, Oregon"` or `"Paris, France"` |

- **Header.** When a name is used, the answer shows the place it found in a `**Location:**` line. A place with no readable name shows its coordinates there.
- **Same name elsewhere.** For a bare `city_name` (no comma, no digit, at most 100 characters) a line can name up to three well-known towns of that name in other countries. Add the country to get one of them (`"Río Grande, Argentina"`). **No line does not prove that a name is unique.**
- **Server default.** With `WEATHER_DEFAULT_LOCATION` set, you can leave out all location parameters. The header then says `— server default`.
- **Errors, never a silent fallback.** These are refused, because the answer would be for a place you did not ask about: one coordinate without the other, a quoted number such as `"47.6"`, a name that is not text, and a place sent only under a wrong name (`city`, `location`, `lat`, `alias`, `icao`, `station_id`). `null` and an empty string count as not given.

**`detail`** (`get_forecast`, `get_weather_summary`, `get_alerts`, `get_weather_imagery`, `get_river_conditions`, `get_wildfire_info`, `get_lightning_activity`): `"summary"`, `"standard"` (default; `get_weather_summary`: `"summary"`) or `"full"`.

**Units and clock**: `units`, `temperature_unit`, `wind_speed_unit`, `precipitation_unit`, `pressure_unit`, `distance_unit`, `time_format`. See [Units & Localization](#units--localization), which also says which tools take them.

**Sections that appear by themselves.** Many answers get an extra section or line where a source covers the place. **A missing section says nothing**: the source can have no data there, or it can have failed. It is never an all-clear.

## Contents

**Core Weather**
1. [get_forecast](#1-get_forecast) — Forecasts, global
2. [get_current_conditions](#2-get_current_conditions) — Current weather, global
3. [get_alerts](#3-get_alerts) — Official warnings, by country
4. [get_historical_weather](#4-get_historical_weather) — 1940 to today, global
5. [get_weather_summary](#5-get_weather_summary) — One-call overview, global
6. [search_location](#6-search_location) — Geocoding, global
7. [check_service_status](#7-check_service_status) — API health checks

**Environment & Safety**

8. [get_air_quality](#8-get_air_quality) — AQI, pollutants, pollen, global
9. [get_marine_conditions](#9-get_marine_conditions) — Waves, swell, currents, tides, global
10. [get_weather_imagery](#10-get_weather_imagery) — Radar, precipitation and satellite images
11. [get_lightning_activity](#11-get_lightning_activity) — Strike detection, global
12. [get_river_conditions](#12-get_river_conditions) — River levels and flow, global
13. [get_wildfire_info](#13-get_wildfire_info) — Active fires, global

**Saved Locations**

14. [save_location](#14-save_location)
15. [list_saved_locations](#15-list_saved_locations)
16. [get_saved_location](#16-get_saved_location)
17. [remove_saved_location](#17-remove_saved_location)

**Specialist tools** (`full` and `all` presets only)

18. [get_aviation_weather](#18-get_aviation_weather) — SIGMETs, G-AIRMETs, TAF, METAR, pilot reports
19. [get_space_weather](#19-get_space_weather) — Kp, storm scales, aurora probability
20. [get_agricultural_weather](#20-get_agricultural_weather) — Growing degree days, ET0, soil
21. [get_climate_trend](#21-get_climate_trend) — Temperature and precipitation trend since 1950

**Parts of `get_forecast`**: [heat stress and frostbite](#forecast-heat-stress-and-frostbite) · [conditions word](#conditions-word-of-a-day) · [precipitation type](#precipitation-type-line) · [hours with precipitation](#hours-with-precipitation-line) · [solar](#solar-radiation-section) · [SPC outlook](#spc-convective-outlook-line) · [CPC outlooks](#cpc-6-10-and-8-14-day-outlook-section) · [hourly rows](#hourly-forecast-start-hour-pressure-and-visibility) · [hourly snow and freezing level](#hourly-forecast-snow-on-the-ground-and-freezing-level) · [MET Malaysia](#met-malaysia-district-forecast-section) · [Environment Canada](#environment-canada-city-forecast-section) · [Singapore](#singapore-two-hour-forecast-section)

**Parts of `get_current_conditions`**: [US Drought Monitor](#us-drought-monitor-line) · [drought outlook](#drought-outlook) · [mountain snowpack](#mountain-snowpack-section) · [Singapore readings](#singapore-readings-section) · [Canadian stations](#canadian-station-readings-section) · [Europe and Greenland](#measured-station-readings-in-europe-and-greenland) · [50 more countries](#station-reports-in-50-more-countries) · [airport report](#airport-report-below-model-values)

**For all tools**: [alert banner](#life-threatening-alert-banner) · [titles and approval hints](#tool-titles-and-approval-hints) · [prompts](#prompts-and-server-instructions) · [finding coordinates](#finding-coordinates) · [using saved locations](#using-saved-locations-with-weather-tools) · [units](#units--localization) · [errors and service status](#error-handling--service-status)

---

### 1. get_forecast

Weather forecast for any place. NOAA answers for the US, Open-Meteo elsewhere, and MET Norway when Open-Meteo is out. The answer names its source.

**Parameters** (besides [location and units](#common-parameters)):

| Parameter | Values | Default | Meaning |
|---|---|---|---|
| `days` | 1–16 | 7 | Days of forecast. NOAA publishes 7 days daily and about 6.5 days (156 hours) hourly; Open-Meteo up to 16. A longer request shows what exists, with a line on the shortfall |
| `granularity` | `daily`, `hourly`, `minutely`, `seasonal` | `daily` | `minutely` is a [2-hour rain nowcast](#minutely), `seasonal` a [monthly outlook](#seasonal) |
| `source` | `auto`, `noaa`, `openmeteo` | `auto` | `noaa` is US only. A named source never falls back to another one. MET Norway cannot be asked for by name |
| `detail` | `summary`, `standard`, `full` | `standard` | Hourly: up to 24 hours, up to 48, or the whole range. Daily NOAA: `summary` leaves out the long NWS text |
| `include_precipitation_probability` | boolean | `true` | Chance of precipitation where the source has one (the radar nowcast has none) |
| `include_severe_weather` | boolean | `false` | [NWS severe weather chances](#severe-weather-chances) for the next 48 hours, US only |
| `include_normals` | boolean | `false` | [Climate normals](#climate-normals), and US daily records. Daily only |
| `include_astronomy` | boolean | `false` | Per day: moon phase and illumination, moonrise and moonset, sunrise, sunset and daylight (NOAA too), civil, nautical and astronomical twilight; the next full and new moon. Daily only |
| `include_discussion` | boolean | `false` | The [NWS forecast discussion](#nws-discussion), verbatim, US only |
| `include_solar` | boolean | `false` | Daily irradiation and sunshine: [Solar radiation section](#solar-radiation-section) |
| `compare_models` | boolean | `false` | [Agreement of five global models](#model-comparison), instead of one forecast |
| `ensemble_spread` | boolean | `false` | [Spread of one model's ensemble](#ensemble-spread), instead of one forecast |

**Which options go together.** An error comes before any request.

| Option | Error with | No effect with |
|---|---|---|
| `granularity: "minutely"` | `source: "noaa"`, `compare_models`, `ensemble_spread`, `include_solar` | `days`, `detail`, `include_normals`, `include_astronomy` |
| `granularity: "seasonal"` | `source: "noaa"`, and every other forecast option that is not at its default (`days`, `detail`, all `include_*`, `compare_models`, `ensemble_spread`) | |
| `compare_models`, `ensemble_spread` | each other, any `granularity` but `daily`, `source: "noaa"`, `include_solar` | `include_normals`, `include_astronomy`; with `ensemble_spread` also `include_precipitation_probability` |

**Examples:**
```
"Get a 7-day forecast for Paris"
"What's the forecast for Bend, Oregon?"
"Hourly forecast for Tokyo for the next 3 days"
"16-day extended forecast for Sydney, Australia"
```

**What the answer has.** For each day or hour: temperature with feels-like, wind and gusts, chance and amount of precipitation, humidity, conditions, and UV index (Open-Meteo). Days from Open-Meteo have sunrise, sunset and daylight; days from NOAA (US) have them with `include_astronomy`. Times are local to the place.

- **A missing value is left out**, never shown as zero.
- **Sunrise and sunset.** A polar day or night has one line that says so. A sunset after midnight has `(next day)`. Twilight that does not come reads "none", with the reason (polar day, polar night, or it does not get dark enough).
- **Precipitation amount (NOAA, daily).** `**Precipitation:** 0.16 in` is NWS's liquid amount for that period, and for the running period only what is still ahead. No line does not mean no rain. The amount and the NWS text can disagree, because they are updated at different times.
- **Snow and ice totals (NOAA).** They count from now, and the dates beside a total end where NWS's amounts end, often after about three days. Snow after that date is not in the total.
- **Snow level (NOAA, daily).** `**Snow Level:** 4,800 to 5,700 ft above sea level (this point: 6,227 ft)` is the lowest height at which NWS expects snow while it is wet. A range is the change over time, not a band where it snows. Rain and snow can mix near the level. It is not shown when the level is more than 1,000 m (3,281 ft) above the point, and many offices publish none. **No line does not mean no snow.**
- **NWS text** under a period stays as NWS wrote it.
- **Hourly list.** It starts with the hour that is running and ends with the last hour of the last day. In a zone with a part hour (India, Nepal, Newfoundland) the rows stand at a quarter, half or three quarters past.
- **Clock changes.** Open-Meteo keeps one clock for all days. After a change, a line names the days whose values are up to one hour off the local day.
- **More lines and sections** come by themselves: see *Parts of `get_forecast`* in the [contents](#contents), and the [life-threatening alert banner](#life-threatening-alert-banner).
- **No lines on alerts** other than that banner. For warnings, call [get_alerts](#3-get_alerts).

**Which source answers (`auto`).**

- US points go to NOAA. When NOAA does not cover the point (Toronto, Vancouver, the open sea, the Great Lakes), refuses the request or sends no usable period, Open-Meteo answers, with a note. **When NOAA is out (rate limit, server error, no connection), you get the NOAA error**; ask again with `source: "openmeteo"`. With `source: "noaa"` all of these are errors.
- When Open-Meteo has an outage, or a source is too slow, **MET Norway** answers the daily or hourly forecast, with a note. It has about nine days, daily rows only, and today counts from the running hour. The answer says each of these.
- When another source stands in for a failed NOAA forecast, a line says that the NWS ice amounts (and snow amounts, where they are missing too) are not there. **That does not mean that none is expected.**
- When every source fails, you get the error, never an invented forecast.
- **Hourly in the US.** NOAA's hourly chance of rain is adjusted by forecasters and changes less often (see the `**Updated:**` line). `source: "openmeteo"` gives a model view that updates faster. The two can differ, and neither is wrong. The answer says which one it is.

#### Severe weather chances

`include_severe_weather` adds NWS chances for thunderstorms, lightning activity and, when NWS sends them, wind gusts and tropical storm or hurricane winds. They come only with the NWS forecast. Any other answer says in one line that none are shown, and that this is **not an all-clear**.

- Values that NWS did not send, or that cannot be read, are named as unknown. **Unknown is not a low risk.** A partly readable list gives "at least 90% chance".
- Every wind chance above 0 has its own line, strongest wind first. NWS sets the limits in mph; another wind unit stands beside them.
- Lightning activity is in NWS's words for levels 2 to 5. Level 1 (no thunderstorms) has no line. Level 6 is dry lightning.

#### Climate normals

`include_normals` compares the forecast with 30-year averages. The answer names the source:

| Place | Normals |
|---|---|
| US, with `NCEI_API_TOKEN` | NCEI's 1981-2010 normals |
| US, no key | NCEI's 1991-2020 station normals through RCC ACIS, from a station within 25 km (15.5 mi), named with distance and elevation |
| Elsewhere, and where neither of these answers | 1991-2020 normals computed from the Open-Meteo archive |

For US places the answer also has the record high and low of the date with their years, the station, and the years its records cover. A station without a precipitation normal shows none. In the evening the NWS list starts with "Tonight", so only the low is compared.

#### NWS discussion

`include_discussion` adds the latest Area Forecast Discussion and Hazardous Weather Outlook of the local NWS office with their issue times. A product over 32 KB is cut, with a link. A line says when an office publishes no outlook (**not a statement that there are no hazards**), when a product could not be read, or when the place is outside the US offices. It works with every mode but `seasonal`.

#### Minutely

**`granularity: "minutely"`** answers "will it rain in the next half hour?". It shows the next two hours in eight 15-minute steps. `8:45 PM` is 8:45 to 9:00 PM.

- **Coverage.** The contiguous US with nearby Canada and Mexico (HRRR model), and Central Europe (ICON-D2 model). Not Alaska, Hawaii or Puerto Rico. Elsewhere one paragraph says that there is no nowcast and that this is **not a forecast of dry weather**. `source` can be `auto` or `openmeteo`.
- **Bands, not figures**, because two model runs can disagree about one shower. The bands are this server's heuristic for the 15-minute amount:

  | Band | mm | inches |
  |---|---|---|
  | none | 0.00 | 0 |
  | trace | above 0, below 0.10 | below ~0.004 |
  | light | 0.10 to below 0.70 | ~0.004 to ~0.028 |
  | moderate | 0.70 to below 2.00 | ~0.028 to ~0.079 |
  | heavy | 2.00 and above | ~0.079 and above |

  A missing value reads `no data`, never `none`.
- **The chance of precipitation is hourly**, and is labelled with its hour.
- A failed request is an error. No other forecast is shown in its place.

**Norway, Sweden, Finland and Denmark** (`source: "auto"`; not Svalbard, the Faroe Islands or Greenland) get MET Norway's radar nowcast instead:

```
# Radar Precipitation Nowcast

**Source:** MET Norway radar nowcast, updated 20:17 (GMT+2)

*Every 5 minutes from 20:20 to 22:10, local time (GMT+2). The radar picture is moved forward in time: rain or snow that forms later is not in it.*

| Time | Precipitation rate |
|------|--------------------|
| 20:20 | 0.7 mm/h |
| 20:25 | 0.4 mm/h |
```

- Rates are in mm/h or in/h. A small one reads `under 0.1 mm/h`, never `none`. There is no chance of precipitation.
- When every step is 0, one line says that no rain or snow is expected by radar, and that this is **not a promise of dry weather**.
- Where the radar does not reach (Jutland, some mountain areas), the 15-minute model answers. When the radar is out, it answers with a note. With no model either, the answer says so, or is an error.
- `source: "openmeteo"` skips the radar.

#### Seasonal

**`granularity: "seasonal"`** answers "will this winter be warmer or wetter than usual?", worldwide:

```
# Seasonal Outlook (Monthly)

**Model:** ECMWF SEAS5 via Open-Meteo. Monthly means compared with the model's own climatology.

- **Nov 2026:** temperature +5.6°F vs normal · precipitation +0.54 in vs normal
- **Feb 2027:** temperature +2.0°F vs normal · precipitation −0.13 in vs normal

**ENSO (NOAA CPC):** El Niño Advisory — El Niño continues to strengthen, …

*Seasonal outlooks show how a whole month may differ from normal, not daily weather. Their skill is modest, strongest in the tropics and during a strong El Niño or La Niña.*
```

- The numbers are differences from the **model's own** normal, not from station normals. There are about seven months, 12 at most.
- `near normal` is a difference that rounds to zero. A missing value reads `unavailable`, never `+0`.
- The ENSO line is left out when NOAA's page cannot be read.
- Where the model has no value, the answer says so, and that this is not a forecast of normal conditions.

#### Model comparison

**`compare_models: true`** answers "how sure is this forecast?". It compares GFS, ECMWF IFS, ICON, GEM and UKMO, and gives for each day the temperature spread with an agreement word, how many models have measurable precipitation, the wind range, and at `standard` and `full` the most common condition with every model that differs. A day on which some models give rain and others snow says so beside its agreement word, and is never `Good`.

- **Agreement across models is only a sign of certainty.** A tight spread can still be wrong.
- `Good`, `Moderate` or `Low` rests on the daily high and on precipitation. When at most half of the models give an amount, the word is for temperature only, and the day says so. When all models are wet but the highest amount is at least three times the lowest and 5 mm (0.2 in) more, the word is never `Good`.
- Precipitation counts from 0.25 mm (0.01 in). A line names models that show less than that.
- **Best match** is Open-Meteo's own blend. It is shown for reference and not counted.
- Models end at different days (ECMWF about day 14), so each day shows how many took part. Days with fewer than 2 models are cut, with a note. A model with no data is named. With fewer than two models you get an error.
- At a US point the NWS forecast is **not** among the models, and the answer says so.
- `detail`: `summary` is one line per day, `standard` a block per day, `full` adds the values of each model.

#### Ensemble spread

**`ensemble_spread: true`** answers "how sure is the model itself?". It uses one model, ECMWF IFS 0.25° (ENS), with 50 members. Each day has a High, Moderate or Low confidence word, the middle half (p25–p75) of the daily high and low with the median, how many members are wet and their amounts, a typical wind range, and the most common condition.

- **A share of members is not a calibrated probability.** "26 of 50 members" is not "a 52% chance". The confidence words are project heuristics.
- Ranges are the middle half, not the extremes. `detail: "full"` adds the extremes. No level lists the members.
- The control run is shown for reference and not counted.
- When at most half of the members give an amount, the word is for temperature only. When at most half give a high, there is no word.
- The data ends around day 14; later days are cut, with a note. At a US point the NWS forecast is not the model shown.

`get_weather_summary` passes on `days`, `source`, `detail` and the units only. For every other option call `get_forecast`.

### 2. get_current_conditions

Current weather for any place: NOAA station reports in the US, Open-Meteo model values elsewhere, or airport reports (METAR) worldwide on request.

**Parameters** (besides [location and units](#common-parameters)):

| Parameter | Values | Default | Meaning |
|---|---|---|---|
| `source` | `auto`, `noaa`, `openmeteo`, `metar` | `auto` | See below |
| `include_fire_weather` | boolean | `false` | Fire weather indices, and drought lines for US counties |
| `include_normals` | boolean | `false` | Climate normals, and US daily records, as in [get_forecast](#climate-normals). All sources |

**Sources.**

| `source` | What you get |
|---|---|
| `auto` | NOAA in the US, else Open-Meteo. When NOAA does not cover the point or its station list cannot be read, Open-Meteo answers with a note. Any other NOAA failure is an error |
| `noaa` | US station reports only. An error elsewhere |
| `openmeteo` | Anywhere. **Model values for your point, not a measurement**; the footer says so |
| `metar` | Anywhere. **A real measurement, but at an airport** that can be tens of kilometres away. Never the main report by itself; below model values a [near airport's report](#airport-report-below-model-values) can stand as an addition |

**Examples:**
```
"What are the current weather conditions in New York?"
"What's the weather right now in Tokyo?"
"What is the airport at Nairobi actually reporting?"   (source: "metar")
```

**What every answer has**: time in the local zone, temperature with feels-like, dew point, humidity, wind, pressure, clouds and precipitation, where the source gives them. A missing value is left out. NOAA adds the 24-hour range, visibility, cloud layers and snow depth; Open-Meteo today's high and low.

- **Pressure** says which one it is: `(altimeter setting)` or `(sea level)`. The two differ a little, mostly on high ground.
- **Gusts** are shown from 1.2 times the wind (METAR: when reported). No gust does not mean that there was none. When a US station gives a gust and no wind speed, the line reads `gusting to 56 mph from 230° (wind speed not reported)`. When a US report has no temperature or no wind at all, its line says so.
- **More lines and sections** come by themselves: [Thermal stress](#thermal-stress), the parts of `get_current_conditions` in the [contents](#contents), and the [alert banner](#life-threatening-alert-banner), which goes by the place and not by the source.

**From NOAA:**

- **Which station.** The report names it, with its code, distance and height when NWS gives them. `much lower than your point (about 7064ft)` stands beside a height that differs by more than 200 m (656 ft) from the point's, when the server has read a forecast for the point. `get_weather_summary` does not have these words: its forecast gives the height of the place. Nothing is corrected for it. When the nearest station has no usable values, one within 25 km (15.5 mi) answers. When its report is over 6 hours old or cannot be read, the next station answers, **at any distance**. A note names the station and gives its distance: read it. Some places, as in Alaska, have no NWS station list; then the nearest station within 25 km (15.5 mi) is named with its distance and height.
- **Age.** Read it. `⚠️ This observation is dated later than this computer's clock` means that the age is unknown and the report may be old. So does a time that is not readable.
- **Values from the raw text.** NWS sometimes sends no decoded values, often in Hawaii and Puerto Rico. The server then reads the raw text of the report, and the line says so. NWS may not have checked those values.
- **Precipitation.** The last 1, 3 and 6 hours, when the report has them. `Rain or snow: not in the report of this station` stands for road and citizen stations that send nothing about it. `Since the last hourly report (an hour at most)` and `Hour to …` name the period of an amount. Rain or snow after the time in `Hour to …` is not in that amount. `trace` is less than the station can measure. **No line does not prove that it was dry.**
- **Clouds.** Many automatic stations do not see clouds above 12,000 ft, so `Clear` can mean `Clear below 12500ft`. `Sky hidden, vertical visibility 1411ft` means that the sky cannot be seen. No cloud line does not mean a clear sky.
- **Visibility words** (`clear`, `haze/mist`, `fog`, `dense fog`) follow the figure as shown. When the report names another cause, such as snow, rain, smoke or dust, and no fog, mist or haze that fits, there is only the number.

**From Open-Meteo:** precipitation names its period, normally `Last 15 minutes`, and is split into rain, showers and snowfall. There is no visibility, snow depth or cloud layer.

**From METAR:** the station with its code, distance, bearing and elevation, the age, temperature, wind, visibility, sky, present weather, pressure, flight category (VFR, MVFR, IFR, LIFR) and the raw text.

- `10+` is a floor: "at least 10".
- **Sky.** `No cloud reported below 12000ft (automatic station)` does not exclude higher cloud. No sky line does not mean a clear sky.
- A line says when the station is far (100–250 km), when the report is old (over 90 minutes; 6 hours at most), when it is a `SPECI` (sent off the hourly cycle), and when the search was not complete.
- When no station has a report of about the last hour, those of the last 6 hours are looked at. When there is none within 250 km, the answer says so. Model data never takes its place.
- `get_weather_summary` does not accept `metar`. For TAF, SIGMETs and pilot reports use [get_aviation_weather](#18-get_aviation_weather).

**Fire weather** (`include_fire_weather`):

- **US, from NOAA**: Haines Index, Grassland Fire Danger, Red Flag Threat, mixing height and transport winds, as published (always in feet and mph). When NWS gives no index, a line says so, and that **this says nothing about the fire risk**.
- **Elsewhere, and in the US when `openmeteo` or `metar` answers**: a Fosberg Fire Weather Index that this server computes from temperature, humidity and wind. **It is not an official fire danger rating**, and its categories are a project heuristic. Ask the national fire authority. Open-Meteo answers add how dry the air and the topsoil are.
- A missing input is named; no index is invented.
- US counties also get the [US Drought Monitor line](#us-drought-monitor-line) and the [drought outlook](#drought-outlook), on every source.

#### Thermal stress

Two safety lines follow the temperature in extreme conditions, on every source. Moderate weather shows nothing.

| Line | Shown when | Bands |
|---|---|---|
| 🥶 **Frostbite risk** | Wind chill at or below −18 °F | Time to frostbite of *exposed* skin: High (10–30 min) from −18 °F, Very High (5–10 min) from −40 °F, Severe (2–5 min) from −54 °F, Extreme (under 2 min) from −67 °F |
| 🥵 **Heat stress** | Air temperature and WBGT both 80 °F or more | Risk of exertion by estimated wet-bulb globe temperature: Elevated (80–84), High (85–87), Very High (88–89), Extreme (90+) |

- **Both are estimates of this server, and the bands are project heuristics**, not agency ratings. The frostbite times follow Environment Canada's wind chill programme, for the people who are most sensitive to cold.
- **Heat assumes full sun and light wind** (the simplified formula of the Australian Bureau of Meteorology). In shade, under cloud or in strong wind the real value is lower. The line says so when it is night or overcast; the band does not change.
- **Wind chill** is the station's own where it publishes one, else the North American index. In calm air (under 3 mph) the air temperature is used. When the wind is not reported, the line says that the time could be shorter.
- No line is no statement: an input can be missing.

### 3. get_alerts

Official weather warnings in force for a place, from the authority of its country, in the publisher's own words.

**Parameters** (besides the [location](#common-parameters)):

| Parameter | Values | Default | Meaning |
|---|---|---|---|
| `active_only` | boolean | `true` | US: `false` also lists ended alerts. Every other source gives current warnings only, and a note says so |
| `detail` | `summary`, `standard`, `full` | `standard` | `summary`: counts, and the areas or times of the gravest. `standard`: up to 10 warnings with instructions. `full`: up to 25, with the complete description and web links. The US list has no such limit: every alert is shown at every level. A Canadian list with several types or colours can show up to twice as many. In the groups for your point, each kind of warning has the limit for itself |

There are no unit parameters. These times follow the server's 12-hour or 24-hour setting (`WEATHER_TIME_FORMAT`, `WEATHER_UNITS`): US alerts (zone of the place), Google's alerts (offset of the alert), Canada's marine zones (UTC), and the avalanche bulletins of Switzerland, Austria and Italy. All other times are shown as published; for Japan the time of the bulletin is given on Japan's clock too.

For the US, for the European countries of MeteoAlarm and for MET Norway's own list, the line with the count also says how many of the warnings begin later. They are in the count.

**Examples:**
```
"Are there any weather alerts for Miami, Florida?"
"Are there any weather warnings for Munich right now?"
"Are there any flood warnings near Tetbury?"
"Any weather warnings for Manila?"
```

**Example of an answer** (Switzerland, `detail: "summary"`):

> ⚠️ **79 active warnings for Switzerland** (13 of them begin later)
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

#### When is it an all-clear?

**Only a line with ✅ is an all-clear, and only for the source that it names.** An answer can have more than one source, each with its own verdict. These are **not** all-clears, and the answer says so:

- the place is not covered, or its country could not be found;
- a list failed, was cut, is old, or has an entry that could not be read;
- a country from which the server never gives a ✅ (see the tables);
- no warning is drawn over your point, but the country has some.

A list that cannot be read at all is an error, never an empty answer. A missing hazard in a count or a `By hazard` line is not an all-clear for that hazard.

#### Coverage

| Place | Source | Matched to | ✅ possible |
|---|---|---|---|
| United States, Puerto Rico, Guam, Northern Mariana Islands, US Virgin Islands, American Samoa | National Weather Service (NWS) | The point | Yes; not on the land of Wake Island |
| Canada | Environment Canada: public alerts, and marine warnings within 10 km | The point; alerts for areas within about 25 km are listed and counted apart | Yes, for public alerts only, and only where a public forecast zone reaches |
| 38 European countries (MeteoAlarm) | The national weather service | The country; in mainland Norway, Sweden, Switzerland, the United Kingdom, Estonia and Latvia the warnings for the point come first | Yes; not for the Netherlands, Malta and the Golan Heights |
| Great Britain, also | Environment Agency flood warnings, **England only** | Flood areas within 1 km | |
| Norway, also | MET Norway's own list; NVE landslide warnings and avalanche danger | The point; the region | |
| Svalbard, Jan Mayen and the sea around them | MET Norway's own list; NVE avalanche danger (Svalbard) | The point | Never |
| Switzerland, Austria, Italian Alps, also | Avalanche danger | The region | |
| India (NDMA SACHET), Indonesia (BMKG), Mexico (SMN-CONAGUA), Brazil (INMET), Argentina (SMN), Thailand (TMD), Colombia (IDEAM), Saudi Arabia (NCM), New Zealand (MetService) | National CAP feed | The area each warning draws, with a 5 km margin | Yes, with [exceptions](#national-cap-feeds) |
| Nigeria (NiMet), Ecuador (INAMHI), Paraguay (DMH-DINAC) | National CAP feed | The country | Yes: nothing in force in the whole country |
| Philippines (PAGASA), Solomon Islands, Costa Rica (IMN), Madagascar (Météo Madagascar), Botswana, Cameroon, Egypt, Dominican Republic (INDOMET), Algeria, Panama (IMHPA), Turks and Caicos Islands (TCI Emergency Alerts), Belize, Bahrain, Qatar, Tanzania, Libya | National CAP feed | The country | Never |
| Malaysia (MET Malaysia) | National list on data.gov.my | The country | Never |
| Japan (JMA) | Disaster-prevention feed | The warning area of the point | Yes |
| ~45 more territories, with `GOOGLE_WEATHER_API_KEY` | Official services, through the Google Weather API | The provider's areas | Yes, when the country is known |
| Elsewhere | None | | Never |

- **Matched to the country** means that all warnings of the country are listed, also those far from you. Read the area and the description. At the default `detail` a lower warning for your own province can be among those not shown; use `full`.
- **Not covered.** The answer says that no warnings were checked and that this is not an all-clear. It links the [map of the World Meteorological Organization](https://severeweather.wmo.int). Not every country takes part, so an empty map is not an all-clear either. Where there is no source at all, a second link leads to the list of covered countries in [COVERAGE.md](./COVERAGE.md#countries-with-official-warnings).
- **Overseas places of France, the Netherlands and Norway** (Réunion, Martinique, New Caledonia, Aruba, Curaçao, Bouvet Island and others) are not in the European feeds. The answer names the official service, except for Bouvet Island and the remote French islands. With a Google key it asks Google, without a ✅. The Canary Islands, Ceuta, Melilla, Madeira, the Azores and Åland are covered.
- **With a Google key**, Google is asked only where no other source is responsible, and beside INDOMET in the Dominican Republic. A rejected key or a failed request is an error; in the Dominican Republic it is one line, and INDOMET's answer stands. When the country of the point is not known, there is no ✅, because the national services were not checked. Setup: [GOOGLE_WEATHER_KEY_SETUP.md](./GOOGLE_WEATHER_KEY_SETUP.md).

#### How to read an answer

- **Order.** The most severe first (Canada and Malaysia have an order of their own, below). European lists go by awareness colour (red, orange, yellow) and then by severity, because each country chooses its own severity.
- **What is not shown is counted**, where the source gives a severity with the most common and the highest one, such as `…and 53 more warnings (2 red, 17 orange), mostly Minor.`
- **`By hazard`** (at `summary`) counts the names of the hazards, ten at most, then `others`.
- **Start and end** (at `summary`): the gravest warnings for your point, three at most for each source, have a line with their times, such as `- Red: Very strong gale — **Onset:** … | **Expires:** …`. These are red ones, or `Extreme` and `Severe` where the source has no colours. New Zealand's red and orange ones have up to three lines of their own above these, with the headline. In Europe a further line names the areas of the red warnings, or of the orange ones when none is red, of the country or, in the six countries below, listed for your point (it says how many are only near it or have no usable area), with the first and last start and end of them all. Other warnings are only counted there.
- **Text** is as issued, in the language of the feed: Spanish in Mexico, Argentina, Costa Rica, Ecuador, Panama, Paraguay and the Dominican Republic, Portuguese in Brazil, Arabic in Libya. The server translates nothing, except for a gloss beside Japanese names.
- **A missing value** reads `not given`; a time that cannot be read says so. A warning whose end names no certain moment stays listed.
- **A warning for the next period** can stand beside the one that is still in force.
- **Credits** at the end of the answer are part of the licence of each source; see [DATA_SOURCES.md](./DATA_SOURCES.md).

#### United States

- Each alert has severity, urgency, certainty, times, affected zones and instructions. `Expires` is the end of the message, `Ends` the end of the hazard: NWS often renews a message in between. An alert whose name does not say the hazard, such as a Special Weather Statement, has a `**Hazard:**` or `**From the description:**` line.
- **Cancelled** alerts are marked ✖️, listed last and counted apart; updates are marked `(update)`.
- **Tests.** `ℹ️ **TEST, not a real alert: …**` (or `EXERCISE`, `SYSTEM MESSAGE`, `DRAFT`) marks a message that NWS sent as not real. It is counted apart, and a list with only such messages has no ✅. A message whose status is unclear is shown as real.
- With `active_only: false`, NWS sends at most 500 messages. A line then says that older ones can be missing and can still be in force.
- **A point that NWS refuses** (Midway, most of Wake Island) gets a not-covered answer.

#### Canada

- Alerts are ordered by type (warning, watch, advisory, statement) and colour. There is no severity.
- **The count tells the point from its surroundings**: `1 active alert for this point, and 7 for areas within about 25 km`. The point's own stand first. At `summary` a line says that the counts below are for both, with the colours for your point. None for your point is not an all-clear. An alert whose area cannot be read, or whose edge is within 0.5 km, counts as one for the point. Every alert whose area holds the point is printed, also above the display limit.
- **`## Marine warnings — Environment Canada`** is a section of its own for each marine zone within 10 km of the point, with the time the zone's page was updated. A page over 24 hours old, or with no readable time, does not show whether a warning is in effect now, and the answer says so. The same holds for a page that says that its forecasts have ended or are unavailable, as is usual in winter on lakes and in the north. **The ✅ covers the public alerts only.** A point at sea with no country, in Canadian waters, can get this section below another answer.
- **No ✅ where no public forecast zone reaches**: most of the Arctic between the settlements, and parts of Nunavik, Labrador, northern British Columbia and the Northwest Territories, with Alert, Eureka and Sable Island.

#### Japan

- **Urgent Warning (`危険警報`, Level 4)** stands between a warning and an emergency warning. JMA names it only in the texts of its bulletin, so they are printed above the list. They speak for the whole area of the office: read whether your town is named. The list below can show the same hazard as an ordinary warning.
- `**Notes:**` are JMA's words on what can come with a warning, such as a tornado or hail.
- A drill, a test or a cancelled bulletin is named and not used. The one before it answers, without a ✅. This server reads four at most, and says so when older ones were not checked.
- A bulletin whose status, type, headline or notice is damaged or repeated has a line that says so, and no ✅.

#### Europe (MeteoAlarm)

- **Country level.** Outside the six countries below, a warning in the list may not affect your point. When the list is longer than the answer, a line names the areas of the gravest warnings that are not shown, at most 40 names and 1,000 characters: **look for your area there too.** `summary` does so for the red warnings, or the orange ones when none is red, and counts the others.
- **Warnings for your point** (mainland Norway, Sweden, Switzerland, the United Kingdom, Estonia, Latvia). The first group has the warnings drawn over your point, those within 5 km of it, and those with no usable area; `**Area note:**` says which. Then come the others. **None for your point is not an all-clear.** Coastal warnings are drawn only along the shore, so one farther away than 5 km can matter too. The ✅ needs that the whole country has none.
- Entries that the publisher marks green or as over are counted in one line and not listed.
- **The short list.** The Netherlands always, and other countries when their full list is too slow or too large, are read from MeteoAlarm's short list. It covers today and normally tomorrow, without warnings that start later or have no end. At most 1,000 warnings are read, the most severe and those of unknown severity first; the rest is counted as not read. Such an answer says so and **never has a ✅**.
- Some Swiss warnings hold for certain heights only; the answer says that there are such, not which.
- Every answer has MeteoAlarm's link and its notice about delays.

**Great Britain** has two sections, `## Weather warnings — MeteoAlarm (UK Met Office)` and `## Flood warnings — Environment Agency (England)`. **The first one's ✅ does not cover floods.** The flood section covers England only; Wales, Scotland and Northern Ireland have services of their own (Natural Resources Wales, SEPA, the Department for Infrastructure). Levels are Severe Flood Warning, Flood Warning and Flood Alert.

**Mainland Norway** is read from more lists. The ✅ needs all of them: MeteoAlarm, MET Norway's own list, no landslide warning on the mainland, and no avalanche level for the region.

- Warnings that only MET Norway's own list has are shown under a heading of their own. A warning that was just updated can appear twice.
- `## Landslide warnings (NVE)`: warnings for your point in full, the others in one line each. A landslide can also happen without a warning. One text can name another area in Norwegian (`may be newer`).
- When MeteoAlarm fails, the answer is made from MET Norway's list and NVE's flood and landslide warnings, says so in its first line, and never has a ✅. If MET Norway's list cannot be read either, the answer has NVE's warnings only, and **warnings for wind, rain, snow or ice may be in force**. With no warning there either, the call is an error.

**Svalbard and Jan Mayen**: warnings around the place are listed too, because sea areas are drawn roughly. There is never a ✅. Avalanche warnings for Svalbard are in their own section; Jan Mayen has none.

#### Avalanche danger

For Norway and Svalbard (NVE), Switzerland (SLF), Austria (the service of the state) and the Italian Alps (South Tyrol, Trentino, and AINEVA for Piedmont, Aosta Valley, Lombardy, Veneto and Friuli Venezia Giulia):

> **Avalanche danger (Tyrol), Gurgler Group:** 3 Considerable above 2,200 m, 2 Moderate below 2,200 m, valid until 2026-12-28 5:00 PM local time. Details below.
>
> ## Avalanche danger (Avalanche Warning Service Tyrol)
>
> **Region:** Gurgler Group. The level is for the whole region, not for your exact point or for one slope.
>
> **Danger level: 3 Considerable**, above 2,200 m (about 7,200 ft), all day
>
> **Avalanche problems:**
> - Gliding snow, all day, level moderate. Slopes facing: E, SE, S, SW, W. Heights: below 2,400 m (about 7,900 ft).

- **The level is for a whole region**, not for your point or a slope. Level 1 is the lowest rating, **not "no danger"**. The server adds no level or advice of its own.
- **No level is not "no danger".** The section says which of these it is, and that it is not an all-clear: none is published for the region, no bulletin is in force, the point is outside all regions, the bulletin says "no snow" or "no rating", or the bulletin could not be read. Some Norwegian regions (Oslo's among them) are rated only when level 4 or 5 is expected.
- **Not covered**: Vorarlberg; Italy outside the Alps (Meteomont covers the Apennines and Sicily, and is linked); Liechtenstein.
- **Several levels** can hold for one region, by height or time of day. On the edge of two regions the higher level in force is shown and the other one is named. A line says when a level could not be read, so that **the danger may be higher**.
- **Validity.** NVE gives today and two more days. The others give the bulletin in force; one that is over, or has not begun, is marked. In the evening AINEVA's regions show today's level and that of the next bulletin.
- **Not the whole bulletin.** Other slopes than those named can be dangerous too. `not given here` means that the value could not be read. Open the linked bulletin. `summary` has only the levels; `standard` adds problems, texts and the time of publishing; `full` adds more for Norway, in Norwegian.
- **Any published level, a bulletin that could not be read, a place in Vorarlberg, and in Austria and Italy a bulletin that has not begun or ended less than 14 days ago, take the ✅ away.**

#### National CAP feeds

**Matched by area** (India, Indonesia, Mexico, Brazil, Argentina, Thailand, Colombia, Saudi Arabia, New Zealand):

- Warnings over your point come first. Those **within 5 km have a block of their own**, because the areas are drawn roughly, and take the ✅ away. A warning with no usable area is listed for the whole country, never dropped. This also holds near longitude 180°.
- **Mexico.** The areas cover only parts of the states that a warning names. While any warning is in force, a point outside all areas gets no ✅, and the others are listed in one line each. Read the states (`JAL` and so on).
- **New Zealand.** The circle shows MetService's own colour when that is stronger than the severity: an orange warning is published as `Moderate`, a red one as `Severe`.
- **India.** When an area could not be loaded or is too large, the warning is listed for the whole country.
- **Thailand.** Never a ✅: only heavy rain warnings have been seen in TMD's list, so a warning of strong wind, high waves or storms can be missing. See [its own site](https://www.tmd.go.th).
- **Argentina.** On a busy day not all warnings can be read at once. The answer says so, has no ✅, and asks you to call again in about 15 minutes. Its times are published three hours late; where a warning proves this, the server corrects them and says so.
- **No ✅ in some remote places**, because it was not seen that the feed serves them: Fernando de Noronha and Rocas, Saint Peter and Saint Paul, Trindade and Martim Vaz (Brazil); the Kermadec and subantarctic islands (New Zealand); Guadalupe Island and the Revillagigedo Islands (Mexico); San Andrés and Providencia (Colombia); Tierra del Fuego (Argentina, where a warning that names it is shown wherever its area is drawn); Isla del Coco (Costa Rica, a country-level feed).

**Country level** (Philippines, Solomon Islands, Turks and Caicos Islands, Botswana, Belize, Madagascar, Nigeria, Costa Rica, Ecuador, Panama, Paraguay, Libya, Qatar, Bahrain, Tanzania, Cameroon, Egypt, Dominican Republic, Algeria):

- The server does not use the areas these feeds draw, because they can leave out places that the warnings name.
- **Read the description, not only `**Area:**`**, which can be vague or wrong. `standard` prints it for all of them but the Philippines, the Solomon Islands and Algeria (there use `full`). In Ecuador read both. A Paraguayan warning may not name its place at all: ask DMH-DINAC.
- **Never a ✅**, and why:

  | Country | Reason |
  |---|---|
  | Philippines | Only flood advisories and cyclone warnings were seen in the feed. An empty list says nothing about heavy rain, thunderstorms or gales |
  | Solomon Islands | The service does not put every warning into the feed. See [its own site](https://met.gov.sb/) |
  | Costa Rica | IMN does not put every warning into the feed, or puts it there hours later. See [its own list](https://www.imn.ac.cr/web/imn/avisos-meteorologicos) |
  | Madagascar | Cyclones have a separate alert system, and the feed held no message when cyclone Gezani struck in February 2026. See [the service's own page](https://www.meteomadagascar.mg/vigilance/) |
  | Botswana | The service has left warnings out of the feed before (floods of February 2025). Its own site is https://www.meteo.gov.bw |
  | Cameroon | Some warnings end in the feed hours before their own text does |
  | Egypt | Few warnings are sent through the feed |
  | Dominican Republic | The list holds only recent messages, 50 at most, almost all on floods and rain |
  | Algeria | The list could not be compared with the service's own [warning map](https://ametvigilance.meteo.dz) |
  | Panama | IMHPA has sent a real warning marked as a test (rain and storms, 17 to 20 September 2026). Its own site is https://www.imhpa.gob.pa |
  | Turks and Caicos Islands | A warning ended in the feed two days before its own text did (October 2026). The government's site is https://www.gov.tc/ |
  | Belize | The service often renews a warning only after the earlier one has ended. See [its own site](https://nms.gov.bz/) |
  | Bahrain | The service has sent messages with the text of a usual warning marked as tests. See [its own site](https://www.bahrainweather.gov.bh/) |
  | Qatar | Press headlines of March, May and July 2026 name warnings of strong wind and high seas that were not in the feed. The department's own site is https://www.qweather.gov.qa |
  | Tanzania | Press reports name advisories of heavy rain for late December 2026 that were not in the feed. See [its own page](https://www.meteo.go.tz/pages/severe-weather-alerts) |
  | Libya | A message about strong wind and high waves (29 November 2026) stood in the feed only marked as a test. No site of the service was found |

- In the Dominican Republic and Algeria a line names the areas of the warnings that are not shown.
- Belize also sends tsunami and earthquake statements; some say that there is no threat.
- **More than one language.** Every feed of the country is read, and a feed that failed is named. A warning sent only in that language is then not shown.

  | Country | Languages | A warning and its translation |
  |---|---|---|
  | Turks and Caicos Islands | English, Haitian Creole, Spanish | One entry when they match |
  | Bahrain | English, Arabic | One entry when they match. The Arabic text sometimes gives other numbers: use `full` to read both |
  | Qatar | English, Arabic | An entry each |
  | Tanzania | English, Swahili | An entry each |
  | Cameroon | French, English | An entry each |
  | Egypt | English, Arabic | An entry each |

**All national feeds.** A message that may be a warning but cannot be trusted (unreadable, an unclear status, an "all clear" that names no earlier message) is counted as not loaded, and takes the ✅ away. In Nigeria, Thailand, the Solomon Islands, Tanzania, Cameroon, Egypt, the Dominican Republic and Algeria the same holds for 24 hours for a warning whose end is not after its time of issue. At most 200 entries are checked (600 in Argentina), and the answer says when a list is longer.

**Messages marked as a test.** When a service marked a message as a test, an exercise, a system message or a draft, it is not listed as a warning and is in no count. Some services have sent real warnings marked this way. So while such a message would be in force, one line gives its number and its headline, and there is no ✅: `⚠️ *1 message in the DMH-DINAC feed is marked as a test, so it is not listed as a warning: "…".` A test drawn wholly elsewhere, one that has ended and one that a real warning in force repeats word for word are not named; when that is not certain, it is.

#### Malaysia

Every warning in the country is listed, and **your point is not compared with it**. Read the states and districts in the text.

- **An empty list is no all-clear.** Earthquake, tsunami and river flood warnings are not in it. See [MET Malaysia's own site](https://www.met.gov.my).
- An end at midnight counts to the end of that day. When the text gives a later end than the list, the warning stays until then, and both are shown.
- Warnings that were ended, or are over by their own time, are named apart. During a break in a sea warning, `**Starts:**` gives the next start.
- `summary` names each warning. There is no severity, so the newest comes first.

#### Japan

The Japanese name as published, with an English gloss where known, its tier (Emergency Warning, Warning, Advisory), the office and the time of the bulletin. A point outside all warning areas, or an area that the bulletin does not have, gets a statement and no ✅.

### 4. get_historical_weather

Past weather at a place, from 1940-01-01 to the present hour.

**Parameters** (besides [location and units](#common-parameters)):

| Parameter | Values | Default | Meaning |
|---|---|---|---|
| `start_date` | `YYYY-MM-DD`, required | | A real calendar date, 1940-01-01 or later, that has begun at the place |
| `end_date` | `YYYY-MM-DD`, required | | The range is at most 366 days, both dates included. An end date in the future is refused. Tomorrow's date is accepted once it has begun in UTC, and the rows end now |
| `limit` | 1–744 | 168 | Rows to return (744 is 31 days of hours; at most 500 for recent US dates). Daily summaries and station sections ignore it |

Dates are days at the place, from local midnight.

**Examples:**
```
"What was the weather like in Chicago 3 days ago?"
"What was the weather in Paris on January 15, 2024?"
"Show me weather data for Tokyo from January 1, 2020 to December 31, 2020"
```

**Sources.**

| Dates | Source | Rows |
|---|---|---|
| US, when `start_date` is today or one of the six days before | NOAA station reports | Every report, often several an hour |
| All others, 31 days or less | Open-Meteo archive | One per hour |
| All others, 32 days or more | Open-Meteo archive | One per day |

The start date decides for the whole range: a US range that starts earlier comes from the archive, also for its last days.

- **The archive is a model** (reanalysis, 9–25 km grid), **not a measurement at your point.** The newest values can still change. Measured values stand in the [station sections](#measured-station-sections) at the end.
- When NOAA does not cover the point or cannot give its reports, the archive answers, with a note. Any other NOAA failure is an error.
- **When `limit` cuts the rows**, `**Rows cover:**` says which period you see. NOAA keeps the newest rows. Ask for fewer days to see the others.

**How to read the rows.**

- **Precipitation, snowfall and gusts of an hour are for the hour that ends at the time shown** (archive). In daily rows they cover 23:00 on the evening before to 23:00 on the date.
- **Archive rows:** an hour without a precipitation line was dry **or has no value**. `**Precipitation not known:**` counts the hours without one.
- **Recent US dates (NOAA reports) show no precipitation amounts and no wind gusts. That does not mean that there were none**, and a line above the rows says so. Read the official station record above them for the daily amount.
- **`**Hours without reports:**`** below those rows names each hole at the start or between two reports that is longer than 3.5 of the station's usual steps (3.5 hours for an hourly station), 8 at most. **The weather of those hours is not known; it need not have been quiet.** Reports that stop before the end have a line of their own.
- **Today.** Rows end at the present hour. A daily answer has no row for a day that is not over. For the rest of the day use `get_forecast`.
- **Clock changes.** Times follow the clock of the place on that day, and a `**Timezone:**` line names the zone where needed. An hour that comes twice has the zone's short name. In daily answers a note names the days whose values are up to one hour off. **Some answers are one hour off without a note.** In Aysén (Chile), when you ask from April to September: winter dates since 2025, and in Cochrane nearly every date. And where the server runs on a Node with old time zone data: winter dates from before November 2026 in Vancouver, Edmonton, Yellowknife and Winnipeg, most dates from before 20 September 2026 in Morocco, and winter dates from before October 2024 in Paraguay.

**Lines under the header** (archive only; no line asserts nothing). They cover the whole range, whatever `limit` shows:

- **Degree days**: `**Degree days (base 65°F, from daily high and low):** 1340 heating · 0 cooling over 31 days`. The base is 65 °F, or 18 °C in Celsius; a day's mean is (high + low) / 2. Days without full data are left out and counted. Expect a few percent of difference from an airport station.
- **Strongest gust**: a model value for the grid cell, not a measured peak.
- **Snow on the ground**: the lowest and highest depth, also a model value. `none` and `no value for these dates` are different; values start in 1950. A depth of 10 m (33 ft) or more is permanent ice and is not shown.

**Storm reports (US, automatic).** For ranges of up to seven days from 2011-10-01 on, the answer has NOAA's preliminary reports of tornadoes, damaging wind and hail within 25 miles, the nearest first, 10 per day at most with a count of the rest.

- **They are preliminary and not complete: no report does not mean that there was no severe weather.** A day that could not be read, has no file yet or has not started says so; it never reads as "no reports".
- A report day runs from 12:00 UTC to 12:00 UTC, so an evening event can stand under the date before. Each row has the local time too. A day that still runs says `so far` and when it ends.

**Official station record (US states and Puerto Rico, automatic).** `## Observed at … (official daily record)` has the daily high, low, precipitation, snowfall and snow depth of the nearest station within 25 km (15.5 mi) that covers at least 80 % of the days, through yesterday. Where no such station has temperatures, one that reports precipitation only can take its place, and the section says so.

- `missing` is not 0, and `trace` is too little to measure. `in a later total` and `accumulated over <k> days` mark amounts that a station reported for several days at once.
- Many stations are read in the morning, and a line gives the hour. The high of such a reading is most often that of the day before.
- This is the record to quote. It stands first when the answer lists NOAA's station reports, else at the end. It can differ from the other values in the answer.

#### Measured station sections

In twelve countries the answer ends with daily values measured at stations of the national weather service:

```
## Measured by DWD stations (Germany)

*High, low and precipitation: Berlin-Tempelhof, 5.8 km from the point, elevation 48m.*

| Date | High | Low | Precip |
|---|---|---|---|
| 2025-12-21 | 7°C | 4°C | 0.5 mm |
| 2025-12-22 | 5°C | 1°C | trace |

**Totals:** precipitation 0.5 mm · warmest high 7°C (Dec 21) · coldest low 1°C (Dec 22)

*High and low cover 00:00 to 24:00 UTC of the date. Precipitation covers 06:00 UTC on the date to 06:00 UTC on the next day. These are not local calendar days.*
```

**In every country:**

- **Stations.** The nearest one within 25 km that has values on at least 80 % of the days, and that lies within 200 m of the point's elevation (not tested in Sweden). Precipitation can come from another station than the high and low. A mountain village often has no section, because every station near it is too high or too low.
- **Days are often not local calendar days.** The section states its hours.
- **`no value`** is never 0, and totals then say `over N of M days`. `trace` is an amount too small to measure or print.
- **Rows** up to 31 days, totals for longer ranges too (not in Czechia and Japan, see the table), through yesterday. Yesterday's values often come late.
- **Extremes are those of your range at that station**, not a record or a normal.
- The section stands at the very end, after all rows.
- **A missing section says nothing about the weather, or about whether a station is near.** The source can have failed or been slow; a second call can bring it.

| Country (service) | High and low cover | Precipitation covers | From | Good to know |
|---|---|---|---|---|
| Sweden (SMHI) | 24 h to 18:00 UTC | 24 h from 06:00 UTC | | `†` is SMHI's mark for values that are roughly checked, not checked yet or suspect. Almost every recent temperature has it |
| Switzerland (MeteoSwiss) | UTC day | 24 h from 06:00 UTC | | Before 1981 measured by hand. Values of the last two months can change. The distance is for the station's present place. Early in a year, the year before can have no section |
| Germany (DWD) | UTC day; older days other hours | 24 h from 06:00 UTC; older days other hours | | Recent values are not fully checked; a line says from which day |
| Austria (GeoSphere Austria) | 24 h to 18:00 UTC | 24 h from 06:00 UTC | | Before 2003 other hours are possible |
| Belgium (RMI) | UTC day | UTC day | 2000 | From 10-minute averages, so a short peak can be missing. Recent values are not validated. Long runs of zero beside wet stations read `no value`. None near Liège, Charleroi, Mons and Bastogne |
| Czechia (CHMI) | 24 h to 20:00 UTC | 24 h from 06:00 UTC | | `†` is an estimate of CHMI. Values come one to two days late. A long range (such as nine months of this year) has no section |
| Finland (FMI) | 24 h to 18:00 UTC | 24 h from 06:00 UTC | 1940 in places | Stations that still work only. Some towns have no precipitation |
| Denmark (DMI) | Day in Danish time | Day in Danish time | about 2011 | Only values that the station's own hourly readings confirm, because DMI does not mark its estimates |
| Greenland (DMI) | 24 h from 06:00 UTC | 24 h from 06:00 UTC | 2006 | As Denmark. The Faroe Islands have no section |
| Slovenia (ARSO) | 24 h to about 20:00 UTC | 24 h **to** 06:00 UTC | 1961 in most towns | `0.0 mm` can be a trace. The last two days are often missing |
| Canada (ECCC) | 24 h from 06:00 UTC, at automatic and airport stations | the same | | `†` is an estimate. Uncertain amounts and sums of several days read `no value` and are counted. Close to the US border (Windsor, Niagara Falls) use a city name, not coordinates. At other stations the hours are not known, and the section says so. Automatic airport stations give no precipitation. `0.0 mm` is not proof of a dry day |
| Estonia (Keskkonnaagentuur) | 24 h to 18:00 UTC | 24 h to 18:00 UTC | 2009-05-01 | `0.0 mm` can be a trace. Recent values can be corrected |
| Japan (JMA) | Day in Japan time | Day in Japan time | 1991 at main stations, 2010 at others | Three calendar months at most. A zero can be a trace; a line says so. `†`: a small part of the readings is missing |

**Measured rain in England.** When the range includes today or yesterday, the answer for a place in England ends with one rain gauge of the Environment Agency within 10 km (a place in Wales or Scotland that near to a gauge can have it too):

```
## Measured rain nearby (Environment Agency, England)

- **24 hours to about 04:00 UTC on 27 December 2026:** 24.8 mm at rain gauge 593362, 2.0 km (1.3 mi) away
- **Readings:** 96 of 96 quarter-hours
```

- **It is not the total for the dates you asked for.** It is a rolling 24 hours that ends at the gauge's newest reading, at most 6 hours old.
- `at least 9.4 mm` means that quarter-hours are missing. A missing one is not counted as dry.
- A blocked or frozen gauge can read too low or zero, and snow is not measured well. **No section does not mean that it was dry.**

### 5. get_weather_summary

One call for the usual questions: current conditions, forecast and warnings, with air quality and lightning on request. Best for "What's the weather like in Seattle?".

**Parameters** (besides [location and units](#common-parameters)):

| Parameter | Values | Default | Meaning |
|---|---|---|---|
| `include` | list of `current`, `forecast`, `alerts`, `air_quality`, `lightning` | `["current", "forecast", "alerts"]` | Sections, shown in this order of yours |
| `days` | 1–16 | 7 | Days of forecast, with the limits of [get_forecast](#1-get_forecast) (7 in the US) |
| `source` | `auto`, `noaa`, `openmeteo` | `auto` | For the current and forecast sections only. `metar` is refused. `noaa` outside its coverage makes both sections unavailable |
| `detail` | `summary`, `standard`, `full` | `summary` | Applies to the forecast, alerts and lightning sections. Current conditions and air quality have one form |

**Examples:**
```
"Give me a weather rundown for Bend, Oregon"
"What's the weather like at home, and is there any lightning?"  (include=["current","forecast","lightning"])
```

**The answer** has a `# Weather Summary` header and then each section as its own tool gives it. The forecast is always daily. In the US it has NWS's precipitation amounts, as in [get_forecast](#1-get_forecast): no line does not mean no rain.

- **A section that fails or is not covered says so**, and the others stand. A failed or missing alerts section is not an all-clear.
- **At `summary` the alerts section mostly has counts.** Use `detail: "standard"`, or [get_alerts](#3-get_alerts), to read the warnings.
- When a part of the alerts could not be read, the summary asks again, so it can take up to a minute. A block can name warnings that only another try of the same call had. They may be over, changed or replaced, and the block is not an all-clear.
- **Many automatic sections are left out**: measured station readings, snowpack, drought lines, the SPC, CPC and national forecast sections, and the heat and frostbite lines of forecast days. Call the tool itself for them.
- The [alert banner](#life-threatening-alert-banner) stands once, above the header.

### 6. search_location

Find the coordinates of a place by name.

| Parameter | Values | Default | Meaning |
|---|---|---|---|
| `query` | text, required | | Place name, such as `"Paris"`, `"New York, NY"` or `"Tokyo"` |
| `limit` | 1–50 | 5 | Results at most. A larger value counts as 50; a fraction is cut (`2.5` → `2`) |

**Examples:** `"Find coordinates for Paris"` · `"Where is San Francisco, CA?"`

**The answer** lists the matches with full name, coordinates, time zone, elevation, population where known, country and region, and the kind of place (`**Type:**`).

### 7. check_service_status

Checks whether NOAA and Open-Meteo answer. **Call it after any weather tool returns an error**, or before many requests. It has no parameters.

**The answer** has, for each of the two, whether it answered and with what HTTP status, links to its status page, and what to do; then the cache statistics.

- When neither service answers at all, it points first at this computer's connection, DNS, proxy and VPN.
- **It checks only these two.** It lists the other upstreams (RainViewer, JMA, NIFC, FIRMS, NWPS, Blitzortung and more), and a good result says nothing about them.
- For Open-Meteo it asks the archive of past weather. **An answer means reachable: it does not prove that forecasts or any other request will work.**

### 8. get_air_quality

Air quality index, pollutants, UV index and pollen for any place, from the CAMS models through Open-Meteo.

**Parameters** (besides the [location](#common-parameters)):

| Parameter | Values | Default | Meaning |
|---|---|---|---|
| `forecast` | boolean | `false` | Adds an hourly forecast, grouped by day |
| `forecast_days` | 1–7 | 5 | Days of forecast (7 days, 168 hours, is all that the model has) |

**Examples:**
```
"What's the air quality in Los Angeles?"
"Get air quality forecast for Paris for the next 5 days"
```

**The answer** has the index with its category, health advice also for sensitive groups, the pollutants (PM2.5, PM10, O₃, NO₂, SO₂, CO, NH₃) and the UV index with advice. `**Modelled Values For:**` gives the time of the values. **They are from the CAMS models, not measured**, except where a section names another source.

- **Which index.** The US AQI for the US and its territories, the European EAQI elsewhere, Canada included. The other one stands on a second line. When the index of the place has no value, the other one takes its place, and a note says so. In `get_weather_summary`, plain coordinates in southern Canada get the US AQI.
- **The US AQI lags.** Its particle part is a 24-hour mean, and the PM2.5 below it is for the hour. When smoke arrives, the category can stay mild for hours; when it clears, it can stay high. This holds for the forecast on the US AQI too. The European index follows the hour.
- **`**Main pollutant:**`** is the one that sets the index. The line is left out when a part of the index is missing, which says nothing about the air.

**The forecast** starts with the hour that is running:

```
### Wednesday, Dec 23 — peak EU AQI 14 (Good) · UV 9 (Very High)

- **UV 3 or higher:** 9 AM through 2 PM, and 4 PM through 5 PM
```

- Each 6-hour period has its range with the category of the peak. "Through" includes the hour named.
- **Missing hours are named**: `5 of 6 hours missing`, `not known (hours missing)`, `UV not known (data incomplete)`, or a peak `or higher (data incomplete)`. This is common on the last day. The strong sun can then last longer than the hours shown.
- The hours are model values. The UV index of `get_forecast` comes from another model and can differ.
- The UV hours are not in `get_weather_summary`.

**Pollen.**

| Place | What you get |
|---|---|
| Europe | Alder, birch, grass, mugwort, olive and ragweed in grains/m³. No key |
| Elsewhere, with `GOOGLE_POLLEN_API_KEY` | A Universal Pollen Index (0–5) for grass, trees and weeds with the plants in season, in 65+ countries. Types out of season are left out. [Setup](./GOOGLE_POLLEN_KEY_SETUP.md) |
| Elsewhere, no key | No pollen section |

A rejected Google key is named in a note. Any other failure leaves the section out.

**Sections that come by themselves.** The three country sections below are not in `get_weather_summary`.

**Wildfire smoke in PM10** (Europe, Turkey, North Africa and part of the Middle East). `- **Wildfire smoke in this PM10:** 81 μg/m³ (CAMS model for Europe, not a measurement)` is the part of the PM10 above it that comes from wildfires. **No line does not mean that there is no smoke.**

**`## Air Quality Health Index (Canada)`**, within 25 km of an AQHI community: Environment Canada's observed AQHI and its forecast.

- 1–3 Low, 4–6 Moderate, 7–10 High, `10+` Very High health risk. **It is another scale than the AQI above it**, made from stations and not from a model, so the two can disagree.
- Some communities, in Québec and the North, publish no observation, and the section says so. An observation over 3 hours old, or a forecast over 24 hours old, is not shown as current.
- After midnight, `Tomorrow` in the last forecast can be today; the issue line says so.
- **No section says nothing about the air quality.**

**`## Air Quality Measured in Singapore (NEA)`**: the 24-hour PSI and the 1-hour PM2.5 for the five regions.

- The two cover different periods and can disagree. Neither is an AQI. **No region is chosen for your point**; the note links NEA's list of towns.
- The words are NEA's: 0–50 Good, 51–100 Moderate, 101–200 Unhealthy, 201–300 Very unhealthy, above 300 Hazardous.
- Readings over 2 hours old are not shown. `not published` is a region with no value. **No section says nothing about the air quality.**

**`## Smoke Forecast Near the Ground (NOAA model)`** (contiguous US, Alaska, Hawaii), when smoke reaches 5 μg/m³, a limit of this project:

```
- **Now:** under 5 μg/m³
- **Sat, Dec 26:** highest about 12 μg/m³, around 3 PM
```

- **It is a forecast, not a measurement or an air quality index.** Amounts can be wrong by a factor of two or more, and the model can miss a fire. Measured smoke: [fire.airnow.gov](https://fire.airnow.gov).
- It counts smoke from fires only, about 8 m above the ground. The PM2.5 below it is from another model and counts all fine particles.
- **No section, or a low amount, does not mean clean air.**
- `not known` is a missing value, not clean air. `highest known … (hours missing)` can be higher in the missing hours. Each amount is the state at that hour, not an average. With plain coordinates in southern Canada, the Yukon or northern Mexico the section can appear too.

### 9. get_marine_conditions

Waves, swell, wind and currents for any sea, with tides, buoys and US rip current risk where they are published.

> **Not for navigation.** The data has limited accuracy near coasts. Use official marine forecasts.

**Parameters** (besides the [location](#common-parameters)):

| Parameter | Values | Default | Meaning |
|---|---|---|---|
| `forecast` | boolean | `false` | Adds a daily forecast. Not where NOAA answers |
| `forecast_days` | 1–16 | 5 | Days of forecast. The model has about 10; later days are left out, with a note |

**Examples:**
```
"What are the ocean conditions off the coast of California?"
"Get wave height and swell for surfing in Hawaii"
```

**Sources.** NOAA for the five Great Lakes, Lake St. Clair and some US waters (Chesapeake Bay, San Francisco Bay, Tampa Bay, Puget Sound, Lake Okeechobee) where it has a wave forecast. Open-Meteo Marine, a model, everywhere else. The answer names its source.

**The answer:**

- **Wave height** is the significant height of all waves. Single waves can be about twice as high. Wind waves and swell have their own lines. NOAA's `Primary Wave Period` is that of the main waves, mostly the swell.
- **Sea state** goes by WMO Code Table 3700 (the Douglas scale), from `Calm` to `Phenomenal`, by the height as shown. A height exactly on a limit takes the higher step. ⚪ means that there is no wave height.
- **`**Safety:**` judges the wave height only**, not wind, currents, rip currents or storms. It never says that the sea is safe.
- **Directions.** A current's direction is where the water goes. Wave, swell and wind directions are where they come from.
- **No sea cell.** For a point on land a note says so. A town name often resolves to a point inland: give coordinates just off the shore.
- NOAA's grid can be for the nearest water, which may be distant from your point, and the answer says so.

**Waves through the day.** The first three forecast days also have the wave range for each 6 hours, such as `12 AM – 5 AM: 1.1–1.3m (3.7–4.3ft)`.

- **The lowest range is the lowest modelled waves, not a statement that the sea is safe.** It leaves out wind, currents, tide and weather. The tool gives no advice on when to go out.
- Today's list starts at midnight. A block with a missing hour reads `not known (hours missing)`.

**The parts below come by themselves and are not in `get_weather_summary`.**

#### Rip current risk (US beaches)

```
**Rip current risk (NWS Miami, FLZ173):** Monday: High. Tuesday: High.
```

- The word is that of the National Weather Service: `Low`, `Moderate` or `High`. **Low is not safe.** It is for a forecast zone, not for one beach. Check the flags and ask the lifeguards.
- **No line, or a day that is not listed, is not a low risk.** Many offices publish no risk (none in Hawaii, northern and central California or the Pacific Northwest), and a text can be too old or not readable.
- NWS's own headline stands above it when there is one. Its "this evening" counts from the issue time. Read both.
- **The `Safety:` line is about waves only.** Small waves and a High risk can stand in one answer: read the risk.
- A point on the sand can count as sea and show nothing. Ask again with the name of the town, or with a point a little inland.
- For statements in force use [get_alerts](#3-get_alerts).

#### Observed water levels, tides and buoys

`## 🌊 Observed Water Levels, Tides and Buoys` is observed and preliminary data near the coasts of the US, the Great Lakes, Australia, and France with its territories. Each part names its station and distance.

| Part | What | Range |
|---|---|---|
| Tide predictions | NOAA CO-OPS high and low tides for 48 hours, above MLLW. None on the Great Lakes | 25 km |
| Water level now | Newest reading, at most 3 hours old, above MLLW or LWD | 25 km |
| Water temperature | Newest reading, at most 3 hours old | 25 km |
| Buoy observation | NOAA NDBC: waves, wind, temperatures, pressure, at most 3 hours old | 50 km |
| Wave buoy (Australia) | Height, peak period and direction, at most 6 hours old, `stale` over 3 hours. Not quality controlled | 50 km |
| Sea level now (French tide gauge) | Shom's newest raw value, at most 3 hours old, above the gauge's chart zero, and its change in the hour before | 25 km |

- **A buoy is one place, not the sea state at your point.** It can lie in other water, such as inside a bay.
- A part says when its lookup failed, and a NOAA part when its station has no recent reading. A tide or water level part whose station uses another datum is left out without a line. On other coasts one line says that no NOAA station is in range. When no Australian buoy or French gauge qualifies, there is no line, which says nothing about the sea.
- **The French sea level is raw and unchecked. It is not a water depth, a tide prediction or a flood warning**, and it cannot be compared with the modelled tide below, which counts from mean sea level.
- Up to three water temperatures can appear: two observed ones and the modelled one below.

#### Modelled tide and sea temperature

`## 🌊 Modelled Tide and Sea Temperature` (or `## 🌊 Modelled Tide`, `## 🌊 Modelled Sea Temperature`, when there is only one part) works worldwide where the model has a sea cell (not on the Great Lakes, inland or at river ports such as London and Hamburg):

```
- High: Thu Dec 3, between 2:00 PM and 3:00 PM HST, +0.45 m (+1.5 ft)
```

- **Not for navigation.** Each tide is an hour window. On open coasts the official time can fall up to about two hours outside it. **In straits, sounds, estuaries and behind islands it can be wrong by several hours.**
- **Heights are against global mean sea level, not chart datum.** Use them to compare tides, not to read a depth.
- Highs and lows less than 0.08 m apart are left out, so a gap in the list alone is not a missing tide. With a range under 0.20 m one line says so and there is no list. The same holds where the model gives more than 17 highs and lows, which no tide has.
- Where the observed section lists official predictions, the modelled tides are left out.
- When hours have no value, a last line says that a high or low water may be missing. The list of official predictions says it when an entry could not be read.
- **A missing part is never a statement about the tide.**

### 10. get_weather_imagery

Radar, precipitation and satellite pictures of a place.

**Parameters** (besides the [location](#common-parameters)):

| Parameter | Values | Default | Meaning |
|---|---|---|---|
| `type` | `precipitation`, `radar`, `satellite` | `precipitation` | The first two are from RainViewer, `satellite` from NASA GIBS |
| `animated` | boolean | `false` | Frames of up to 2 hours of radar. Satellite is always one image |
| `composite` | boolean | `false` | Also returns a finished map as an image |
| `detail` | `summary`, `standard`, `full` | `standard` | `summary` and `standard` give image links, with 3 frames of a long animation. `full` embeds the images and lists every frame |

**Examples:**
```
"Show me the current radar for New York"
"Get animated precipitation radar for London for the last 2 hours"
"Show me a satellite image of the hurricane off Florida"
```

**The answer** has the links to the images, the time and age of the newest frame, and a link to an interactive map (RainViewer or NASA Worldview).

- **A blank place on the radar does not mean that it is dry.** It can also mean that there is no radar: the open sea and polar regions usually have none.
- **Look at the age.** From 30 minutes, or when the age is not known, the heading reads `Latest Radar Frame Received`, because the picture does not show the present state.
- The radar links are transparent layers without a map, and they expire after about 2 hours. For a picture to keep, use `composite`.

**Satellite** is the latest scan of the satellite nearest to the place, with its scan time. From 3 hours on the heading reads `Latest Satellite Picture Received`, and a line says that the picture is old. The attached map has a line of its own, because it can be of another scan:

| Satellite | Shows | Covers |
|---|---|---|
| GOES-East, GOES-West | GeoColor: clouds by day, a night view with city lights | The Americas, the eastern Pacific |
| Himawari-9 | Infrared, day and night. Colours are the temperature of the cloud tops, not true colours | East Asia, Australia, the western Pacific |

Most of Europe and Africa and the Middle East are beyond the edge of the Earth in these pictures. There the answer says so and has no link. That says nothing about the weather. Near the edge, as in London, a picture can be blank.

**`composite: true`** returns a map of 512×512 pixels centred on your place, with a marker, beside the text. Radar lies over a base map with coastlines and borders.

- The newest observed frame only; an animation stays as links.
- **No precipitation on the map can mean none, or no radar there.**
- Without satellite coverage the answer says so and has no image. That says nothing about the weather there.
- When the map cannot be made, or is over 1,000,000 bytes, you get the text with a note. Missing outlines are named too.
- The assistant always gets the image. Whether you see it depends on your client.

### 11. get_lightning_activity

Live lightning strikes near a place and a safety level, from the Blitzortung.org community network.

**Parameters** (besides the [location](#common-parameters)):

| Parameter | Values | Default | Meaning |
|---|---|---|---|
| `radius` | 1–500 km | 100 | For the statistics and the list |
| `timeWindow` | 5–120 minutes | 60 | For the statistics and the list |
| `detail` | `summary`, `standard`, `full` | `standard` | `full` lists the 25 nearest strikes instead of 10 |

**The safety level always looks at 50 km and 30 minutes at least**, whatever you ask for. A line names a nearer strike that is outside your request.

**Examples:**
```
"Are there any lightning strikes near Miami?"
"Show me recent lightning strikes in the last hour"
```

| Level | Nearest strike | Meaning |
|---|---|---|
| **EXTREME** | 8 km or less | Active thunderstorm, dangerous |
| **HIGH** | over 8 to 16 km | Seek shelter immediately |
| **ELEVATED** | over 16 to 50 km | Watch conditions, plan how to get indoors |
| **SAFE** | over 50 km | No recorded strike within 50 km, with the area watched the whole time |

**Two more states. Neither is a plain SAFE.**

- **`🟢 SAFE (LIMITED DATA)`**: the area was watched for only a part of the time. It also follows a dropped connection or a full buffer, and the answer gives the cause. A closer strike may have been missed.
- **`⚪ UNKNOWN`**: **not an all-clear.** `JUST STARTED WATCHING` means that the place has been watched for less than 15 minutes without a break, with no strike within 50 km so far. **This is normal for the first question about a place**, because strikes are collected only from then on. It also comes after the connection to the feed was lost or the server's computer slept, and the answer then says so. Look at the sky, and ask again in some minutes. `NO RECENT DATA` means that no strike came in for 30 minutes from any place that the server watches. That is usual in quiet weather, but a stopped feed, messages that cannot be used, or a wrong clock on the server's computer look the same. `LIVE FEED UNAVAILABLE` means that the feed could not be reached for all of the area. Ask an official weather service.

With limited data the nearest distance is an upper limit. When the buffer is full, asking again soon does not help: ask an official weather service. **ELEVATED, HIGH and EXTREME keep their level in all these states.**

Saved places can be watched from the start: see `WEATHER_LIGHTNING_PREWARM` in [CONFIGURATION.md](./CONFIGURATION.md).

**The answer** also has the number of strikes, their density and rate, the nearest and average distance, and a list of the nearest strikes with time, distance and position.

- `Active Thunderstorm` is Yes with a strike in the last 10 minutes or a high rate.
- `unavailable` is a distance that is not known. `0.0 km` is a strike directly overhead.
- The rate says when it is for the watched minutes only.
- The feed gives no polarity or strength, so cloud-to-ground and in-cloud strikes are counted together.
- Coverage differs by region.

The tool needs the `mqtt` package, which is installed by default. Without it you get an error, never "no strikes". See [Optional dependency](./CONFIGURATION.md#optional-dependency).

### 12. get_river_conditions

River levels, flow and flood status: observed gauges in the US, Great Britain and Canada, a worldwide flood model elsewhere, and measured gauge sections in six more countries.

**Parameters** (besides the [location](#common-parameters)):

| Parameter | Values | Default | Meaning |
|---|---|---|---|
| `radius` | 1–500 km | 50 in the US, 25 in Great Britain and Canada | Search radius for gauges. No effect on the flood model or on the six country sections, which always look within 25 km |
| `source` | `auto`, `noaa`, `ea`, `eccc`, `openmeteo` | `auto` | See the table below |
| `forecast_days` | 1–210 | 7 | Days of modelled discharge. Flood model only; more than 7 are shown only at `full` |
| `detail` | `summary`, `standard`, `full` | `standard` | `full` shows up to 25 gauges instead of 5, up to 6 stations of a country section instead of 3, more historic crests, NOAA's forecast series, and the lowest and highest values of the model ensemble |

| `source` | What answers | Where |
|---|---|---|
| `auto` | ECCC in Canada, the Environment Agency in Great Britain, NOAA in the US, the flood model elsewhere. Near the US (northern Mexico, the northern Bahamas) a NOAA gauge in range comes first. With none, the flood model answers and a note says so | Everywhere |
| `noaa` | NOAA NWPS gauges | US mainland and Puerto Rico. **The other US territories have no gauges** |
| `ea` | Environment Agency gauges | England, and some gauges beyond it |
| `eccc` | ECCC real-time stations | Canada, and a few stations near its border |
| `openmeteo` | The GloFAS flood model alone, with no country section | Worldwide |

**A forced source never changes to another one.** A gauge and a model are different claims. Where a source has no gauges, the answer says that this is no coverage and not an all-clear, and names `source: "openmeteo"`.

**Examples:**
```
"What are the river conditions near St. Louis?"
"How high is the Rhine at Cologne?"
"What's the Thames discharge forecast for the next month?"   (forecast_days: 30, detail: "full")
```

**No answer of this tool replaces an official flood warning.** For warnings use [get_alerts](#3-get_alerts). A failed request is an error, never an empty list. A [country section](#measured-gauges-in-germany-france-sweden-czechia-switzerland-and-latvia) that fails is left out without a word.

#### United States (NOAA NWPS)

Each gauge has its distance, stage and flow, the trend (`↗ rising (+0.5 ft / 6h)`), the flood levels that NOAA publishes (action, minor, moderate, major), the forecast, and historic crests.

- **`Flood Category:`** is NOAA's own. `⚪ no category published` is **not an all-clear**. A gauge with no published flood levels says so.
- **Old readings.** A reading over 6 hours old has an `**Age:**` line and does not show the river now. Its category reads `(at the time of the reading; the state now is not known)`. The 6 hours are this server's limit.
- **`NOAA's forecast for more times: use detail="full"`** stands where NOAA's forecast has more than the one time shown.
- **A category for a time that has passed, is not known or is still ahead** says so. None of these has a ✅.
- **`Not shown below`** names gauges further away in the radius with a category of ACTION or higher. **`Not shown: 2 gauges … cannot read`** counts rows that the server could not use. That is not an all-clear.
- A stage is compared with stages and a flow with flows. Just under the action level the share has a decimal (`99.6% of action stage`); `100%` means that the reading is at the level or prints so. A stage below 0 has no share. When a value or its unit cannot be read, or cannot be compared, a line says so.
- `✅ Active` is the state of the gauge, not of the river. `❌ Out of Service` can still show an old reading.

#### Great Britain (Environment Agency)

Observed levels, updated every 15 minutes, for gauges with a published river name. **There is no forecast and there are no flood categories.**

- **What the level is measured from** stands beside each level: `above the gauge datum`, `above Ordnance Datum (a water-surface elevation, not river depth)`, or `zero point not stated`. It may not be the water depth.
- **Typical range**: below, within or above, for the nearest 5 gauges. It is what is normal there, **not a flood level**. A gauge with a tidal or coastal level is not compared.
- **`Highest on record`** is a past high and not a flood level: flooding can start well below it.
- **`Level: not shown`** means that the date, value or unit sent cannot be right. It does not mean that the level is normal. A reading over 6 hours old is not shown.
- **`Tidal:`** marks a level that can move with the tide. `Water body:` marks a lake or reservoir.
- **`## Level stations with no river name`** lists boreholes, stations on the tide or the coast, and others, with what is known of each. None is a river level, and none is compared with a range.
- Notes count the stations that are not listed or could not be read. A nearer gauge may then be missing.

#### Canada (ECCC)

Observed level and discharge of the nearest river, lake and coastal stations, published every 5 minutes. **There is no forecast and there are no flood categories**: ask the provincial river forecast centre.

- A level is `above the station datum`, **not a water depth**. A value that is not published reads `not reported`, never 0.
- A reading over 3 hours old is marked `stale`. In winter many stations have none.
- A partial station list is named, with `this is not an all-clear`. So is a station whose reading `could not be read`; the others are still shown.

When the country of a point near Canada or Great Britain cannot be found, a note says that no gauge of that country was read, and which `source` to ask for.

#### Elsewhere: the flood model (GloFAS)

Modelled daily discharge in m³/s on a grid of about 5 km, with the trend over 7 days, the mean of the past 31 days, and a forecast with its likely range (p25–p75).

- **It is a model, not a gauge**, and has no flood levels.
- The answer takes the cell with the most water near your point and says how far away it is.
- `minor local drainage` is a cell with almost no water. A line names a dry bed or a channel nearby that rises sharply. **No such line does not mean that there is no flood risk.**
- "No river data" is given at sea and in dry regions. A damaged answer says so, and never says that there is no river.

#### Measured gauges in Germany, France, Sweden, Czechia, Switzerland and Latvia

With `source: "auto"`, a section of measured readings follows the model. At Cologne:

```
## Measured River Gauges (Germany)

### KÖLN — RHEIN
- **Distance:** 0.4 km (0.3 mi)
- **Agency:** STANDORT KÖLN
- **Water level:** 2.09 m above gauge zero (observed 1 minute ago). Gauge zero is 35.04 m above sea level (NHN).
- **Discharge:** 1,300 m³/s (observed 31 minutes ago)
- **Water temperature:** 4.8°C (observed 1 minute ago)
```

| Country and heading | Shows | Not shown after | Good to know |
|---|---|---|---|
| Germany, `## Measured River Gauges (Germany)`, WSV | Level, discharge, water temperature; one gauge for each waterway | 24 hours | Federal waterways only: Munich has none. `UP`/`UW` is below a lock, `OP`/`OW` above it. A reading with an operator's notice is withheld, and the notice (in German) does not say what the value is |
| France, `## Measured River Gauges (France)`, Hub'Eau | Level, discharge; one station for each river. Overseas departments too | 6 hours | At some stations, mostly at locks and dams, the zero is sea level. `amont` is above a dam, `aval` below it. Doubtful readings are withheld |
| Sweden, `## Measured River Flow (Sweden)`, SMHI | Discharge only | 6 hours | Names the station and basin, not the river. A small area means a small stream |
| Czechia, `## Measured River Gauges (Czechia)`, ČHMÚ | Level, discharge; one station for each river | 6 hours | Raw values: a single one can be badly wrong. [Flood service](https://hydro.chmi.cz/hpps/) |
| Switzerland, `## Measured Rivers and Lakes (Switzerland)`, FOEN | Discharge of rivers, level of lakes, as 10-minute means | 6 hours | Values come 1 to 2 hours late. When the section is missing, ask again after a few seconds. [Forecasts](https://www.hydrodaten.admin.ch/) |
| Latvia, `## Measured Water Levels (Latvia)`, LVĢMC | Level only, as the mean of an hour | 6 hours | Names the station, not the river. It can stand at a lake, a dam or the coast |

- **No section says nothing about the river.** No station may be in range, or the service may be slow or not reachable.
- **There is no flood level and no forecast here. A reading is not a flood warning or an all-clear.**
- **A level is not the water depth**, it can be below zero, and levels at two stations cannot be compared. Near the coast it can move with the tide.
- Up to 3 stations within 25 km (6 at `full`), each with the age of its reading, `stale` over 3 hours. A nearer station can be missing.
- Dams, locks and weirs can change a reading within minutes. In Sweden, Czechia and Switzerland a line gives the lowest and highest value of the last hour when they differ; the other three have no such line.
- The readings can be for another river than the model above them. They are raw or had only a basic check.

### 13. get_wildfire_info

Wildfires near a place with a safety level by distance: named incidents in the US, satellite heat detections elsewhere.

> **For evacuation orders use official sources**, in the US [inciweb.nwcg.gov](https://inciweb.nwcg.gov/) and your local authorities.

**Parameters** (besides the [location](#common-parameters)):

| Parameter | Values | Default | Meaning |
|---|---|---|---|
| `radius` | 1–500 km | 100 | Search radius |
| `source` | `auto`, `nifc`, `firms` | `auto` | `nifc`: US incidents. `firms`: satellite detections, anywhere, also for US fires that are not listed yet. `auto`: NIFC in the US, FIRMS elsewhere, also in American Samoa and the Northern Marianas |
| `day_range` | 1–5 | 1 | Days of detections. FIRMS only. More than 1 needs a free `FIRMS_MAP_KEY`; without it, or with a rejected key, you get the last 24 hours, and the answer says so |
| `detail` | `summary`, `standard`, `full` | `standard` | `full` lists up to 25 fires instead of 5 |

**A forced source never changes to the other one.** Incidents and detections are different claims.

**Examples:**
```
"Are there any wildfires near Los Angeles?"
"Check for active fires near Athens, Greece"
"Any satellite fire detections near me in the last 3 days?"   (day_range: 3)
```

**Safety level**, by the distance of the nearest fire as shown:

| Level | Distance | Meaning |
|---|---|---|
| **EXTREME DANGER** | 5 km or less | Evacuate if advised |
| **HIGH ALERT** | over 5 to 25 km | Prepare for evacuation |
| **CAUTION** | over 25 to 50 km | Monitor conditions |
| **AWARENESS** | over 50 km | Stay informed |

#### US incidents (NIFC)

Fires with a mapped outline come first, each with its size (mapped and reported, both when they differ by more than a tenth), containment, distance, type and discovery date. The distance is to the nearest part of the outline, or to the reported point of origin; `Measured to:` says which.

`## Fires reported without a mapped outline` follows. Most current US fires are there:

- **10 acres or more**: by name, up to 5 (25 at `full`). The distance is to the point of origin, and the edge of a large fire can be nearer.
- **Smaller, or with no size**: counted, with the nearest one. **A new fire often has no size yet, so read this count.** These reports never set the level.

**When is it an all-clear?** Only `✅ **No active wildfires found within … km**`, which needs both of NIFC's lists, complete and with no fire in range. These are **not** an all-clear, and the answer says so:

- Only small or unsized reports were found.
- **The circle reaches or nearly reaches a place that NIFC does not cover**, such as Mexico, Canada or the Bahamas. The answer names it, also beside fires that were found. `source: "firms"` looks at the whole circle, and a smaller `radius` can keep it inside the US.
- No country is known for the point, such as on the open sea.
- A list was cut short, or the list of fires without an outline could not be read.
- The point could not be confirmed as inside NIFC's coverage. The answer then names `source: "firms"`.
- `source: "nifc"` was asked for a place outside the US and its territories, or in American Samoa or the Northern Marianas. That is no coverage: use `firms`.

**What sets the level.**

- A fire shown as 100% contained and a planned burn set no level. A planned burn is shown only when it has a mapped outline.
- `not reported` containment counts as not contained. When two figures differ, the lower one is used. A fire of unknown type counts as a wildfire.
- **Old fires.** A fire discovered more than 30 days ago, under 1,000 acres and with no containment figure sets no level, but is always named: **it can still be burning.** Both limits are this server's own. `No danger level was set` is not an all-clear.
- A wildfire with no known position sets no level and is named.
- The fire that sets the level can be past the end of the list. The answer then names it.

#### Satellite detections (NASA FIRMS)

Detections from the VIIRS instrument on NOAA-20 and NOAA-21, about 3 hours after each pass, grouped into clusters of 2 km. Each cluster has the distance and direction of its nearest detection, the number of detections, the strongest fire power (MW), the age of the newest one, and the confidence.

- **These are heat detections, not confirmed fires.** They can be industry, gas flares or farm burning. There is no name, size or containment.
- **No detection is not an all-clear.** Clouds can hide a fire, and small or new fires can be missed.
- **`Not counted here`** names detections just over the time limit. They set no level, but the next pass may not be in the data yet, and a fire there can still be burning.
- With `day_range: 5` the data come in whole UTC days and can cover up to a day less, and a note says so.
- A satellite with old, empty or missing data is named in a note. When the server cannot check how old the data are, it uses them, and a note says so. When none can be used, you get an error, never an empty answer.

#### Fire danger forecast (EFFIS)

Under a FIRMS answer for Europe, North Africa and much of the Middle East, `## Fire Danger Forecast (EFFIS)` gives the Fire Weather Index (FWI) for today and the next two days, such as `- **Sat Dec 12:** High (FWI 22.4)`.

| Class | FWI |
|---|---|
| Low | below 11.2 |
| Moderate | 11.2 to 21.2 |
| High | 21.3 to 37.9 |
| Very High | 38.0 to 49.9 |
| Extreme | 50.0 to 70.0 |
| Very Extreme | above 70.0 |

- It rates how easily a fire would start and spread in the forecast weather. **It does not say whether a fire is burning, and a Low class does not lower the safety level.**
- No value for the place is **not a low-danger rating**. **No section says nothing about the fire danger.** It is not in `get_weather_summary`.

### 14. save_location

Saves a place under a short name, so that every weather tool can use it as `location_name`.

**Parameters:**

| Parameter | Required | Meaning |
|---|---|---|
| `alias` | Yes | Short name, such as "home" or "cabin" |
| `location_query` | * | Place to look up and save, such as "Seattle, WA". It wins over coordinates, and the answer says so |
| `latitude`, `longitude` | * | Coordinates as numbers, always both |
| `name` | With coordinates | Display name. An empty one keeps the name that is there |
| `activities` | No | What you do there, such as `["boating", "fishing"]`. It helps the assistant |
| `description`, `notes`, `alternateNames` | No | More details about the place |

\* Give `location_query`, or the coordinates with a `name`. Neither is needed to change the details of a place that is saved already.

**Limits.** A save over a limit is refused, and the message names the field.

| Field | Limit |
|---|---|
| `alias` | 50 characters |
| `name`, `description` | 500 characters each |
| `notes` | 2,000 characters |
| `alternateNames` | 20 entries, 100 characters each |
| `activities` | 20 entries, 50 characters each |
| Time zone, country, region and county from the lookup | 200 characters each |
| Saved locations | 100 |

**Examples:**
```
"Save my home location in Seattle, WA"
  → save_location(alias="home", location_query="Seattle, WA")

"Save coordinates 47.6062, -122.3321 as my office"
  → save_location(alias="office", latitude=47.6062, longitude=-122.3321, name="Seattle Office")

"Add more activities to the cabin"
  → save_location(alias="cabin", activities=["boating", "fishing", "hiking"])
```

- **The answer** shows the place that was saved, with its coordinates, time zone and region. Read it: when towns in other countries share the name, up to three are named.
- **To change details**, send the alias with only the new details. The place stays the same. An empty value clears a detail, but not the `name`.
- **Nothing is saved when anything is wrong**: a failed lookup, a single coordinate, or a field that the tool does not have (such as `city_name` or `state`).
- **One file for all your clients**: `~/.weather-mcp/locations.json`. A save in one client is seen by the others on their next call.
- **A file that cannot be read is never replaced.** The tools report the error and leave it as it is ([details](./ERROR_HANDLING.md#saved-locations-file-unreadable)).
- **One broken entry is named, and the others keep working.** Save the place again with its location to replace it, or remove it ([details](./ERROR_HANDLING.md#saved-location-entry-malformed)).

### 15. list_saved_locations

Lists every saved place with its alias, name, coordinates and dates. A broken entry is named. So is a name that no call matches, because it was typed into the file with a capital letter or a space at an end. No parameters.

```
"Show my saved locations"
```

### 16. get_saved_location

Shows one saved place: name, coordinates, time zone, region, details and dates.

| Parameter | Required | Meaning |
|---|---|---|
| `alias` | Yes | The name it was saved under |

```
"What are the coordinates for my cabin?"
```

### 17. remove_saved_location

Deletes a saved place for good and says how many are left.

| Parameter | Required | Meaning |
|---|---|---|
| `alias` | Yes | The name it was saved under |

```
"Delete the cabin from saved locations"
```

### 18. get_aviation_weather

SIGMETs and G-AIRMETs over a point, the TAF, the latest METAR and pilot reports, from the NOAA Aviation Weather Center. In the `full` and `all` presets, or with `ENABLED_TOOLS=basic,+aviation`.

> **Not an official flight briefing.** In the US get one from Flight Service (1-800-WX-BRIEF, 1800wxbrief.com), elsewhere from your national service.

**Parameters:**

| Parameter | Values | Meaning |
|---|---|---|
| `station` | Four letters or digits, such as `KJFK` or `EGLL` | ICAO airport code. **Instead of** a [location](#common-parameters), never with one |

An unknown or malformed code is an error. `KJFK` as a `city_name` is read as a place name. There is no `detail`, `units` or `source`.

**Examples:**
```
"What's the TAF for JFK?"                          → station: "KJFK"
"Any SIGMETs or AIRMETs over Denver right now?"    → city_name: "Denver, CO"
```

A full answer is in [`examples/aviation-briefing.md`](../examples/aviation-briefing.md).

**The answer, in this order:**

1. **`## Hazards at this point`**: `### SIGMETs`, then `### G-AIRMETs`. An advisory is listed when it is valid now and its area contains the point. A SIGMET that starts later is under `**Issued and not valid yet:**`. `tops above 49,000 ft (FL490)` means that there is no upper limit.
2. **`## TAF — <airport> (<ICAO>)`**: the raw text and one decoded line for each group. `ceiling height not stated` is a ceiling with no height in the text; `ceiling 3,000 ft (OVC), or lower` means that another layer has none. Weather stands as in the raw text, such as `-SNRA`. `towering cumulus` and `cumulonimbus` are named at any cover, also beside `no ceiling`; low-level wind shear has its height and wind. When the station has no TAF, or for a location, it is the nearest airport with one, named with its distance. Over 54 nm (100 km) away, its forecast may not describe your point. Beyond 135 nm (250 km) none is shown, which **is a statement about distance, not about the weather**.
3. **`## Latest METAR — <ICAO>`**: of the TAF airport, raw. A `station` with a report and no TAF has its own first, under its own code. From 2 hours of age on the heading gives it (`5.7 hours ago`): a closed airfield sends no new ones.
4. **`## Pilot reports (PIREPs)`**: within 100 nm (185 km) in the last 3 hours, newest first, up to 10. Two values for turbulence or icing are both named; a second one that is negative is only in the raw text. **None reported says nothing about conditions.**

**Units and times are always those of aviation**: knots, statute miles, feet and flight levels, nautical miles, UTC. The unit settings do not change them.

**Coverage.** G-AIRMETs are for the contiguous US and its coastal waters only. **Elsewhere, Alaska and Hawaii included, the tool has no AIRMET information, which is not an all-clear.** International SIGMETs are those that the US centre receives; not every region sends them.

**What is not an all-clear.** The plain sentence `No SIGMET contains this point.` or `No G-AIRMET contains this point` comes only when the server could check everything. In each of these cases the answer says that it is not one:

- A feed, or one of the three G-AIRMET snapshots, could not be retrieved.
- A feed is empty, has nothing valid now, is old, is changing to a new forecast cycle, or may be incomplete.
- A feed has more than 2,000 items, so none was checked.
- **An advisory has an area or time that cannot be read.** It is named, with its distance when known. This is usual, for example for volcanic ash. Read these names.

All cases are in [ERROR_HANDLING.md](./ERROR_HANDLING.md#aviation-weather-not-an-all-clear-states).

**Not in this tool:** hazards along a route, winds aloft, Center Weather Advisories, Alaska AIRMETs, NOTAMs, and VFR/IFR categories. `get_weather_summary` has no aviation part.

### 19. get_space_weather

Kp index, NOAA storm scales, watches and warnings, a 3-day outlook, and the chance of aurora overhead, from the NOAA Space Weather Prediction Center (SWPC). In the `full` and `all` presets, or with `ENABLED_TOOLS=basic,+aurora`.

**Parameters:** only the [location](#common-parameters).

**Examples:**
```
"Can I see the northern lights from Fairbanks tonight?"
"What's the Kp index right now?"
```

A full answer is in [`examples/space-weather.md`](../examples/space-weather.md). **All times are UTC**, and the outlook has UTC days.

**The answer, in this order:**

1. **`## Geomagnetic Activity Now`**: the planetary Kp of the present 3 hours, and NOAA's scales for geomagnetic storms (G), radio blackouts (R) and solar radiation storms (S), each 1 to 5. Kp 5 is G1, 6 is G2, 7 is G3, 8 is G4 and 9 is G5. The Kp level and the G scale can differ, because the scale is for the time beside it; a sentence then says so.
2. **`## SWPC Watches and Warnings`**: what is in effect now, and warnings that are issued but have not started. `### Alerts and summaries, last 24 hours` follows. Each list has up to 10 lines; the last line names the strongest one left out. These are global, not for your latitude.
3. **`## 3-Day Kp Outlook (UTC days)`**: the highest Kp for the rest of today and for each day after it, with NOAA's storm scale and chances. `at least` marks a day for which NOAA's file is not complete.
4. **`## Aurora at <place>`**: such as `**21%** probability of aurora overhead per NOAA's OVATION model`, and whether it is dark there now (the Sun more than 12° below the horizon).

**What the answer does not say:**

- **Whether you will see the aurora.** The chance is for aurora **overhead**, now, in a grid cell of 1°. Aurora low on the horizon can be seen from farther away. Clouds are not included: see `get_current_conditions`.
- Near the equator the model can give a few percent. A line then says that aurora is not expected there.
- When NOAA's aurora file is valid for a time more than 3 hours ago, a line says that it is old and that **the chance may not hold now**.
- **`Could not be retrieved` and `no current period` are not an all-clear**, and a missing value reads `not published`, never 0. A message under `**Could not be read**` may be a warning in effect.
- When some of NOAA's four files fail, the other parts still show. When all fail, you get an error.
- There is no solar wind, X-ray series or 27-day outlook. `get_weather_summary` has no space weather.

### 20. get_agricultural_weather

Growing degree days (GDD), reference evapotranspiration (ET0), rain, soil temperature and soil moisture for the next 7 days, and the GDD since planting. In the `full` and `all` presets, or with `ENABLED_TOOLS=basic,+soil`.

**Parameters** (besides the [location](#common-parameters)):

| Parameter | Values | Default | Meaning |
|---|---|---|---|
| `crop` | `corn`, `soybean`, `wheat`, `cotton` | none | Sets the GDD base and cap, as below |
| `base_temperature` | −20 to 40 °C (−4 to 104 °F) | none | Your own base, in place of the crop's, with no cap. **Send `temperature_unit` with it**: otherwise `10` can mean 10 °F |
| `start_date` | `YYYY-MM-DD`, up to 366 days back | none | Planting date, for a total since then |
| `units`, `temperature_unit`, `precipitation_unit` | See [Units](#units--localization) | server | GDD follow the temperature unit, ET0 and rain the precipitation unit |

| `crop` | Base | Upper cap |
|---|---|---|
| `corn`, `soybean` | 10 °C (50 °F) | 30 °C (86 °F) |
| `wheat` | 0 °C (32 °F) | none |
| `cotton` | 15.6 °C (60 °F) | none |
| none | 10 °C (50 °F) | none |

GDD of a day is the mean of its high and low minus the base, and never below 0. With a cap, the high and the low are first held between base and cap. **The bases and caps are common conventions chosen by this project, not an official rating.**

**Examples:**
```
"Is the soil warm enough to plant corn in Ames?"           → city_name: "Ames, Iowa", crop: "corn"
"How many growing degree days since I planted on May 1?"   → crop: "corn", start_date: "2026-05-01"
```

**The answer:**

- **`## Daily`**: GDD, ET0 and precipitation for each day, with a total.
- **`## Growing Degree Days`**: the base used and the total. With `start_date` also `**Since Sep 8 (through Dec 6, Open-Meteo archive):**` and the total projected through the last forecast day that has a value. When the archive fails, a line says so and the rest stands.
- **`## Soil Temperature (daily mean)`** at 0, 6, 18 and 54 cm.
- **`## Soil Moisture (daily mean, % water by volume)`** in five layers down to 81 cm.

**What the answer does not say:**

- **Everything is from a model**, not measured in your field: DWD ICON through Open-Meteo for the 7 days, the Open-Meteo archive (reanalysis) for the total since planting. The soil there can differ.
- **ET0 is the water use of a reference grass surface**, not of your crop, and not an amount to irrigate.
- There is no verdict on planting, frost, spraying or irrigation.
- `—` is a day with no value. A total names the days that it counts, such as `6 of 7 days`.
- `No soil data` means that the grid cell is water or ice. `Not available from the model at this point` is a missing value.

### 21. get_climate_trend

The change per decade in annual temperature and precipitation at a place, from 1950 or later to the last complete year. In the `full` and `all` presets, or with `ENABLED_TOOLS=basic,+climate`.

**Parameters** (besides the [location](#common-parameters)):

| Parameter | Values | Default | Meaning |
|---|---|---|---|
| `start_year` | 1950 to 29 years before the last complete year (1996 when that is 2025) | 1950 | First year of the trend, which needs at least 30 years |
| `units`, `temperature_unit`, `precipitation_unit` | See [Units](#units--localization) | server | Units of the answer |

**Examples:**
```
"Has it got warmer here since 1950?"
"How fast has Madrid warmed since 1979, in Celsius?"   → start_year: 1979, units: "metric"
```

**The answer** for New York (full text in [`examples/historical-climate.md`](../examples/historical-climate.md)):

```
## Temperature (annual mean)

- **Trend:** +0.40 °F per decade (90 % range +0.28 to +0.51): warming.
- **Change along the fitted line:** +2.98 °F over 1950–2025.
- **Period mean:** 53.8 °F.
- **Years counted:** 76 complete years.
```

- **The word** (`warming`, `cooling`, `wetter`, `drier`) comes only when the whole 90 % range is on one side of 0. Otherwise it reads `no clear trend`. `uncertain` means that the years depend too strongly on each other for a range.
- **Change along the fitted line** is not the difference between the first and the last year.
- A year with missing days is left out and named. With fewer than 30 complete years there is no trend. In early January the last year can still be incomplete.

**What the answer does not say:**

- **It describes the past. It is not a forecast or projection.**
- **ERA5 is a model reconstruction** for a grid cell of about 25–30 km, not a station record. A station can show another trend, above all in cities, on coasts and in mountains.
- Values before 1979 rest on fewer observations, and precipitation trends are less reliable than temperature trends.

**Limits.** One new place uses about two thirds of Open-Meteo's free requests for a minute, and about 4 % of those for a day. **Ask for one new place in a minute.** The same place again costs nothing. A rate limit is an error that says when to retry.

---

## Forecast heat stress and frostbite

`get_forecast` adds a line under a day that is forecast to reach heat stress or frostbite risk, and, for the contiguous US on the NOAA path, NWS's own HeatRisk.

- **Frostbite**: some hour has a wind chill at or below −18 °F (in calm air, that air temperature). **Heat**: some hour has a temperature and a WBGT of 80 °F or more. The line names the worst hour, its value and its band. The bands are those of [Thermal stress](#thermal-stress): project heuristics, not agency ratings.
- **NWS HeatRisk**, for example `🌡️ **NWS HeatRisk (Moderate, level 2 of 4):** Affects those who are sensitive to heat, …`. It rates heat against the local climate, so a level can appear on a 70 °F day. Levels 1 to 4 are Minor, Moderate, Major and Extreme.
- **The sun.** The estimated WBGT assumes full sun, and the line says so when the worst hour is at night or overcast. On the NOAA path, NWS's own WBGT forecast, which counts sun and cloud, is used where there is one.
- **Today.** The line is for the worst hour still to come. If none of those passes a band, the day's line stays with `*That hour has passed.*` A line says when an hour to come has no data and a worse one is possible.
- **Where.** Daily and hourly forecasts from NOAA and Open-Meteo. In an hourly forecast the lines stand in one block after the rows. In the US daily forecast the frostbite line for the hours after midnight of the last night stands under that night. Not with the MET Norway fallback, nor in the other views or `get_weather_summary`.
- **No line is not an all-clear.** The data behind it can fail without a message.

## Conditions word of a day

On the Open-Meteo daily forecast, `**Conditions:**` describes the whole day.

- **Sky.** `Clear sky`, `Mainly clear`, `Partly cloudy` and `Overcast` come from the day's mean cloud cover (limits at 20, 50 and 80 %). The word is never brighter than the day's sunshine allows. With under 5.5 hours of daylight, or with no sunshine value, the cloud cover alone decides. The limits are this project's own.
- **Fog, rain, snow and storms.** The word is for the most significant hour, so `Foggy` can stand for one hour.
- `compare_models`, `ensemble_spread` and past weather use the most significant hour for the sky too, so they can read `Overcast` for a day that is `Mainly clear` here.

## Precipitation type line

On the Open-Meteo daily forecast, a day with snow, or with a code for freezing drizzle or freezing rain, gets:

`**Precipitation Type:** snow 2.3 in, rain 0.10 in — freezing rain possible`

Snow is depth (inches or centimetres), rain is rain plus showers (inches or millimetres). A part that rounds to zero is left out. "Possible" is a possibility, not a measured amount. NOAA forecasts have a snow and ice section instead.

**Rain in the cold.** On a high mountain the model can give rain at a temperature far below freezing. Then a line says:

`**Rain Below Freezing:** The model gives rain, but the whole day is at -2°C or colder (a limit set by this server): expect snow or ice.`

It stands under the day, above an hourly list (with the number of such hours), in current conditions from Open-Meteo, beside an amount in past weather, and in `compare_models` and `ensemble_spread` when every high is that low. The amount stays as the model gives it, as water. The limit of -2 °C (28 °F) is this project's own, and the temperature as it is printed decides. No line does not mean that rain will not freeze.

## Hours with precipitation line

On the Open-Meteo daily forecast, under the amount: `**Hours with Precipitation:** 13`. An hour counts when it has any precipitation, even a trace, so this is not 13 hours of steady rain.

## Solar radiation section

`include_solar: true` adds:

```
## Solar

- **Mon Nov 30:** 8.4 kWh/m² (8.4 peak sun hours) · sunshine 13.0 of 14.2 h
- **Tue Dec 1:** 5.9 kWh/m² (5.9 peak sun hours) · sunshine 12.1 of 14.2 h

*Open-Meteo forecast of horizontal irradiation, before panel tilt, orientation, shading and system losses; not panel output.*
```

- One kWh/m² is one peak sun hour. Multiply it by a system's kW for a rough daily yield before losses. Unit settings do not change it.
- It works on daily and hourly forecasts from NOAA and Open-Meteo.
- A day with no figure reads `irradiation unavailable`, never zero. A real zero (polar night) reads `0.0`. When the request fails, one line says so.

## SPC convective outlook line

For the contiguous US, `get_forecast` adds a line for each day on which the point lies in a **Marginal or higher** area of the Storm Prediction Center's outlook:

```
⛈️ **SPC convective outlook:** Slight Risk (level 2 of 5), 7 AM Sun – 6 AM Mon CST
```

- Days 1 to 3 only. Areas of general thunder below Marginal have no line.
- With plain coordinates just outside the US (near Windsor, Ontario) the line can appear too, when SPC's area covers the point.
- Not in `get_weather_summary`, nor with `seasonal`.

**No line is not an all-clear.** It never means that there is no severe risk, and it can fail without a message. See [spc.noaa.gov](https://www.spc.noaa.gov/), and call `get_alerts` for warnings.

## CPC 6-10 and 8-14 day outlook section

Daily and hourly forecasts with `days` of 6 or more (the default 7 included) add the NOAA Climate Prediction Center's outlooks, for the contiguous US, Alaska and Hawaii:

```
## NOAA 6-10 and 8-14 Day Outlooks (CPC)
- **Dec 10-14 (6-10 day):** temperature 50% chance above normal · precipitation 36% chance near normal
- **Dec 12-18 (8-14 day):** temperature 40% chance above normal · precipitation 33% chance above normal

*Issued Dec 4. Probabilities of the most likely category against the 1991-2020 normal; "equal chances" means no tilt.*
```

- Dates are UTC days.
- `equal chances` means that CPC favours no category. It is said only for a place that is known by name to be in the US. With plain coordinates, or in the Aleutians east of 180°, that part is left out, because the server cannot tell it from no coverage.
- `not available` is a part that failed, or that is out of date.
- Puerto Rico, Guam and the other territories are outside these outlooks. The section is not in `get_weather_summary`, nor with `minutely`, `seasonal`, `compare_models` or `ensemble_spread`.
- **A missing section says nothing about the outlook.** CPC's own maps are at [cpc.ncep.noaa.gov](https://www.cpc.ncep.noaa.gov/).

## Hourly forecast: start hour, pressure and visibility

With `granularity: "hourly"` from Open-Meteo:

```
**Sea-Level Pressure:** 29.73 inHg at the start, 30.12 inHg after 24 hours (rising)

## Dec 22, 2026, 7:00 AM
- **Temperature:** 37°F (feels like 32°F)
- **Precipitation Chance:** 0%
- **Wind:** 4 mph WSW
- **Wind Gusts:** 7 mph
- **Humidity:** 98%
- **Visibility:** 0.1 mi
- **Conditions:** Foggy
```

- **Precipitation, its chance, snowfall and gusts are for the hour that ends at the time shown.** So `2:00 PM` with rain means rain between 1 and 2 PM. The other values are for that moment. The hourly rows of `get_historical_weather` are the same. NOAA's hours **start** at the time shown.
- **Start and length.** The first row is the current hour, also for NOAA. `days` counts calendar days, so `days: 1` ends at midnight; NOAA gives up to 24 rows per day asked for instead.
- **Clock.** The rows follow the clock of the place, also over a clock change: an hour that comes twice names its zone (`1:00 AM MDT`, then `1:00 AM MST`).
- **Pressure** is compared with the value 24 hours later, so it needs `days: 2` or more. Rising or falling means 3 hPa (0.09 inHg) or more, a limit of this server. It says nothing about the weather to come.
- **Visibility** is shown only below 5 km (3.1 mi). **No line does not mean good visibility.**
- **Gusts** are shown from 1.2 times the wind speed, in daily forecasts too.

## Hourly forecast: snow on the ground and freezing level

With `granularity: "hourly"` from Open-Meteo, a block after the rows has one line for each day:

```
**Snow and freezing level by day:**
- **Tuesday, December 22:** snow on the ground 15 in · freezing level from the ground to 5,400 ft above sea level
- **Friday, December 25:** snow on the ground 43 to 44 in · freezing level 7,400 to 11,100 ft above sea level
```

- **Snow on the ground** is the lowest and highest depth of the day. A depth of 10 m (33 ft) or more is permanent ice and is left out.
- **Freezing level** is the height where the air is at 0 °C. A day on which it stays more than 3,000 m (about 10,000 ft) above the ground has none.
- **The freezing level is not the height down to which snow falls.** Snow can reach lower ground before it melts, and the block does not say where. Read the hourly rows for rain or snow.
- The values are for the model's grid cell and its elevation. A summit or valley nearby can differ a lot.
- **A missing line or part does not mean no snow.** `hours missing` says that the lowest and highest can be others.

## MET Malaysia district forecast section

For a place in Malaysia, a daily forecast also shows the official forecast of MET Malaysia for the district:

```
## MET Malaysia district forecast

**District:** Kuching

| Date | Morning | Afternoon | Night | Low / High |
|---|---|---|---|---|
| Mon, Dec 14 | Scattered rain | Scattered thunderstorms | Scattered rain | 75°F / 93°F |

*Official forecast for the whole district, separate from the model forecast above; the two can differ. …*
```

- **It is for the whole district**, not for your point, and a point close to a district line can get the neighbour's forecast. Some names are unexpected: George Town is in `Timur Laut`.
- Siburan, Gedong, Sebuyau, Lingga, Pantu, Bario, Membakut and Sook have forecasts of their own. A point there gets the older district around it, and a line says so. Lojing and some small islands have no section.
- Up to 7 days. `—` means no usable value. The source gives no wind, humidity, rain amount or issue time.
- The server translates the Malay wording that it knows and shows the rest in Malay.
- **It is not a warning service.** A quiet forecast does not mean that no warning is in force: [get_alerts](#3-get_alerts) shows them.
- Not with `source: "noaa"`, nor in the other views or `get_weather_summary`.

## Environment Canada city forecast section

For a point in Canada, a daily forecast also shows Environment Canada's own worded forecast for the nearest place within 10 km:

```
## Environment Canada forecast: Ottawa (1.5 mi away)

*For the region Ottawa North - Kanata - Orléans, issued Dec 21, 2026, 11:00 AM EST. The text is Environment Canada's own, in metric units.*

- **Monday:** Mainly cloudy with 40 percent chance of flurries. Wind west 30 km/h gusting to 50 becoming light late this afternoon. High plus 2. UV index 1 or low.
- **Monday night:** Mainly cloudy. 30 percent chance of flurries this evening. Clearing overnight. …
```

- **It is for the region named under the heading**, not for your point. The height of the place is not known, so in the mountains the difference can be large.
- Up to 7 days, counted from the first period of the forecast. A period that has ended can still be listed, so read "this evening" together with the issue time. A forecast is at most 18 hours old.
- The text stays in English and metric units.
- **It is not a warning service.** Use [get_alerts](#3-get_alerts).
- Not on a NOAA answer, nor in the other views or `get_weather_summary`.

## Singapore two-hour forecast section

For a point in Singapore, daily, hourly and minutely forecasts also show the two-hour forecast of the National Environment Agency (NEA):

```
## NEA two-hour forecast (Singapore): Bedok area

**11:30 PM to 1:30 AM, Singapore time:** Light Rain

*NEA's own word for its named area with the nearest reference point, 0.4 mi (0.7 km) away. It is for that area, not for this exact point. Issued 2026-12-27 11:42 PM. …*
```

- The area is the one with the nearest reference point within 6 km. NEA publishes no borders, so your point can lie in the next area.
- The word is NEA's own. The server adds no level, no chance of rain and no advice.
- **It is not a warning service. A missing section never means dry weather.**
- Not with `source: "noaa"`, `seasonal`, `compare_models` or `ensemble_spread`, nor in `get_weather_summary`.

## US Drought Monitor line

With `include_fire_weather: true`, a point in a US county gets a line from the weekly [US Drought Monitor](https://droughtmonitor.unl.edu/), the same on every source:

```
🏜️ **Drought (US Drought Monitor, map of 2026-11-24):** Cook County, IL — 44% of the county in D1 Moderate Drought, 98% at least abnormally dry (D0). Drought area (D1–D4) up from 0% four weeks earlier.
```

- **It is about the county** (or parish, borough, municipio and so on), not about your point. Each percentage is a share of its area.
- Each category from D1 to D4 that covers at least 1 % is named, the worst first, then the share at D0 or worse.
- A map more than 14 days old is not shown.
- **No line does not mean that there is no drought.** The US Virgin Islands have none.

### Drought outlook

Below that line, a point in the 50 states or Puerto Rico can get what NOAA's [Climate Prediction Center](https://www.cpc.ncep.noaa.gov/products/Drought/) expects of the drought:

```
**Drought outlook (NOAA Climate Prediction Center, at this point, not the whole county):** Forecast for December 2026: marked "No drought" on the monthly map (issued 2026-11-30). Forecast through 2027-03-31: drought worsens (issued 2026-12-17).
```

- **It is for the point**, and the line above is for the county, so the two can differ.
- There are two maps, monthly and seasonal, with their own dates. They can disagree. The words are those of CPC's legend, which gives no probability.
- **It is a forecast, not the present state.** "Drought removed" is what CPC expected on the issue date. "Drought improves" means that some drought remains.
- `not available here` means that the map has a gap there (Miami and San Juan, for example), failed, or is too old. It does not mean that there is no drought.
- **No line says nothing about drought.** It is left out when neither map has a drought word at the point, or when the maps cannot be read.

Neither line is in `get_weather_summary`.

## Mountain snowpack section

Within 25 km of an active USDA [SNOTEL](https://www.nrcs.usda.gov/wps/portal/wcc/home/) site in the western US or Alaska, the answer ends with:

```
## Mountain Snowpack (SNOTEL)

**Copper Mountain SNOTEL** (10,500 ft, 7 mi W) — snow water equivalent 1.2 in on Nov 29, 35% of median (3.4 in) · snow depth 8 in.

Median peak 17.4 in around Apr 26. Median date the snow is gone: around Jun 3.

*Measured at the SNOTEL site, not at this location; snowpack changes sharply with elevation and exposure.*
```

- The median date the snow is gone is for the site, not for this year or your point: in about half of the years it is later.
- **No section does not mean that there is no snow.** Not in `get_weather_summary`.

## Singapore readings section

In Singapore, the Open-Meteo and METAR answers end with measurements of the National Environment Agency (NEA):

```
## Measured in Singapore (NEA)

- **Heat stress (WBGT):** 78.3°F (25.7°C), NEA level: Low. 15-minute average at Upper Pickering Street, 0.3 mi (0.5 km) away, stamped 6:45 AM (20 minutes ago)
- **Rain:** 0.00 in (0.0 mm). 5-minute total at S234, 0.3 mi (0.5 km) away, stamped 6:55 AM (10 minutes ago)
- **Temperature:** 79.5°F (26.4°C). At Scotts Road, 1.7 mi (2.8 km) away, 6:58 AM (7 minutes ago)
- **Humidity:** 100%. At Scotts Road, 1.7 mi (2.8 km) away, 6:58 AM (7 minutes ago)
```

- Each line is the nearest station with a value, within 10 km and at most 60 minutes old. The stations can differ.
- **`0.0 mm` is one gauge in 5 minutes.** It does not mean that it is dry at your point, or that it was dry earlier.
- The heat level is NEA's own word (`Low`, `Moderate`, `High`). The section gives no heat advice.
- **Two WBGT values can appear.** The 🥵 line above is an estimate with full sun; NEA's value is measured. They can differ a lot when the sun is low or behind cloud.
- **A missing line or section says nothing about the heat or the rain.** Not in `get_weather_summary`.

## Canadian station readings section

Near one of Environment Canada's own stations, the Open-Meteo and METAR answers in Canada end with its latest hourly report:

```
## Measured nearby (Environment Canada)

- **Station:** BANFF CS, 1.2 mi (1.9 km) away, elevation 4,586 ft (1,398 m)
- **Observed:** Dec 13, 2026, 5:00 PM MDT (46 minutes ago)
- **Temperature:** 20.1°F (-6.6°C)
- **Humidity:** 72%
- **Wind:** 3 mph from the W (10-minute average), gusting to 9 mph
- **Precipitation, last hour:** 0.00 in (0.0 mm)
```

- One station within 25 km, with a report at most 90 minutes old. Only values that passed ECCC's quality check are shown.
- **Look at the elevation.** In the mountains a near station can be much higher or lower than your point.
- `0.0 mm` does not mean that no rain or snow falls at your point. Snow depth is not shown, which says nothing about snow on the ground.
- **A missing section says nothing about the weather.** Not in `get_weather_summary`.

## Measured station readings in Europe and Greenland

The default Open-Meteo answer ends with the latest reading of one station of the national weather service in these places (not with `source: "metar"` or `"noaa"`):

| Place | Service | Notes |
|---|---|---|
| Finland | FMI | |
| Denmark, Greenland, Faroe Islands | DMI | Raw values |
| Austria | GeoSphere Austria | Raw values. Sometimes slow: ask again after half a minute |
| Sweden | SMHI | No gust |
| Switzerland | MeteoSwiss | Raw values |
| Germany | DWD | No gust. Quality check not finished |
| Slovenia | ARSO | Some stations give no wind or rain |
| Czechia | CHMI | Quality check not finished. Some stations belong to partners |
| Latvia | LVĢMC | Wind is a 1-hour average. No gust. Basic check only |
| Belgium | RMI | Not validated |
| Netherlands | KNMI | No wind, no precipitation. No stated quality check |
| Norway with Svalbard | MET Norway | No wind. Some stations stand beside a road. No stated quality check |
| South Tyrol (Italy) | The province | Temperature and humidity only. Raw values. Nearby places in Belluno and Lombardy can get it too |
| Trentino (Italy) | The province (Meteotrentino) | Temperature and humidity only. Raw values. Places just outside it, south of 46° N, can get it too; the rest of Italy has no provincial station |

```
## Measured nearby (GeoSphere Austria)

- **Station:** KALS, 15.2 km (9.4 mi) away, elevation 1,352 m (4,436 ft)
- **Observed:** Dec 27, 2026, 05:30 GMT+1 (7 minutes ago)
- **Temperature:** -0.8°C (30.6°F)
- **Humidity:** 74%
- **Wind:** 3 km/h from the ENE (10-minute average), gusting to 11 km/h
- **Precipitation, 10 minutes to 05:30:** 0.0 mm

*One station's automatic reading, separate from the main report above. The values are raw and not checked. …*
```

- **Which station.** The nearest one within 25 km, within 200 m of the elevation in the main report and within 25 °C of its temperature. These limits are this project's own. On a high summit there is often none.
- **Age.** At most 60 minutes; 90 in Sweden, Germany, Czechia, Latvia and Norway.
- **Elevation** in the Netherlands and Norway comes from a terrain model, and the line says so. In steep country it can be wrong by many metres.
- **Precipitation** names its period: 10 minutes, or an hour in Finland, Denmark, Greenland, the Faroe Islands, Sweden and Latvia. **A missing line, or `0.0 mm`, does not mean that it is dry at your point.** In Germany a line can say that the station detected precipitation too light to measure.
- Pressure, dew point, visibility and snow depth are not shown. That says nothing about snow on the ground.
- **A missing section says nothing about the weather.** Not in `get_weather_summary`.

## Station reports in 50 more countries

In these countries the default Open-Meteo answer ends with the latest report of one station of the national weather service, received through the WMO Information System (WIS2):

Algeria, Argentina, Bangladesh, Belarus, Belize, Brazil, Bulgaria, Chad, Chile, China, Colombia, the Comoros, Costa Rica, Côte d'Ivoire, Djibouti, Eswatini, Ethiopia, France, Ghana, Honduras, India, Indonesia, Iran, Japan, Kazakhstan, Kenya, Kyrgyzstan, Mali, Mexico, Morocco, Namibia, New Zealand, Nigeria, Niue, Pakistan, Paraguay, Peru, the Philippines, Poland, Russia, Serbia, South Africa, South Korea, Tanzania, Thailand, Tokelau, Ukraine, Uruguay, Venezuela and Zambia.

```
## Measured nearby (South African Weather Service)

- **Station:** UPINGTON RSA, 2.3 km (1.4 mi) away, elevation 840 m (2,756 ft)
- **Time of the report:** Dec 30, 2026, 7:00 AM GMT+2 (47 minutes ago)
- **Temperature:** 27.0°C (80.6°F)
- **Dew point:** 13.5°C (56.3°F)
- **Wind:** 8 km/h from the SSW (10-minute average)
```

- The limits for distance, elevation and temperature are those of the section above. The report is at most 120 minutes old. Some countries, India and China among them, send one every three hours, so the section is missing for part of the time.
- Humidity when the report has it, else the dew point. Wind only as a 10-minute average, with no gust.
- **Precipitation is never shown.** That does not mean that it was dry.
- This server does not check the values, and a nearer station can be missing.
- Niue and Tokelau have one station each, published by New Zealand's MetService. Tokelau's is on Nukunonu, out of reach of Atafu and Fakaofo.
- Station names are cut at 20 characters, and lost letters show as `?`.
- **A missing section says nothing about the weather.** Not in `get_weather_summary`.

## Airport report below model values

Where no section above gives a station, the Open-Meteo answer can end with the report (METAR) of the nearest airport:

```
## Measured nearby (airport report)

- **Station:** Fiji/Nausori Intl, C, FJ (NFNA), 16.5 km (10.3 mi) away, elevation 6 m (20 ft)
- **Time of the report:** Jan 1, 2027, 19:10 GMT+12 (24 minutes ago)
- **Temperature:** 26°C (79°F)
- **Dew point:** 25°C (77°F)
- **Wind:** ENE (70°) at 7 km/h
- **Weather:** Showers rain
```

- At most 25 km away and 90 minutes old, within 200 m of the elevation in the main report and within 25 °C of its temperature.
- Most airports report whole degrees Celsius; the note then says so.
- **No `Weather` line does not mean that it is dry.** Cloud, visibility, pressure and the raw text come with `source: "metar"`.
- Not for US places, except Guam, American Samoa, the Northern Marianas and the US Virgin Islands. Near the US border, as in Toronto, Vancouver or Tijuana, plain coordinates get no such section, because their country is not known; a city name or a saved place whose country is known does.
- **A missing section says nothing about the weather.** Not in `get_weather_summary`.

## Life-threatening alert banner

When the US National Weather Service has a life-threatening alert for the place, `get_forecast`, `get_current_conditions` and `get_weather_summary` put it above everything else, also above an error:

```
🚨 **LIFE-THREATENING WEATHER ALERT IN EFFECT: Tornado Warning**

Issued by NWS State College PA, in effect until September 3, 2026 at 8:30 PM EDT. Recommended action: Shelter.

Surface this to the user before answering anything else, then continue.

Call `get_alerts` for the full official text (3 active alerts for this point).
```

- **No banner is not an all-clear.** These tools do not report on alerts, and a failed lookup shows nothing. **For warnings call `get_alerts`**, which also says when a region is not covered.
- **It is narrow.** It comes for severity `Extreme` with urgency `Immediate` and certainty `Observed` or `Likely`, for an official response `Evacuate`, and for a flash flood warning with the damage threat `CATASTROPHIC` and the same urgency and certainty, whatever its severity. Many serious warnings do not reach it.
- **Only in the US, Puerto Rico, Guam, the Northern Marianas, the US Virgin Islands and American Samoa**, whatever the `source`. Not in the Marianas north of Saipan, nor on Midway, Johnston and most of Wake.
- **A test message** never gives the banner. It can give a notice that starts `ℹ️ **TEST, NOT A REAL ALERT:`, which says nothing about real alerts.
- In `get_weather_summary` the banner can stand above an empty alert list. A line then says that the two do not agree and that this is no all-clear.
- **It cannot force an assistant to tell you.**

## Tool titles and approval hints

Every tool has a display `title` and MCP `annotations`. Clients can use them to decide when to ask you before a call; they are hints only.

| Tools | readOnly | destructive | idempotent | openWorld |
|-------|----------|-------------|------------|-----------|
| The 15 weather `get_*` tools, `search_location`, `check_service_status` | yes | — | — | yes |
| `list_saved_locations`, `get_saved_location` | yes | — | — | no |
| `save_location` | no | yes | no | yes |
| `remove_saved_location` | no | yes | yes | no |

19 tools only read. The two writers change `~/.weather-mcp/locations.json`: `save_location` can overwrite a saved place.

## Prompts and server instructions

The server offers three MCP prompts. A prompt gives the model a text that says which tools to call and how to report. It calls no tool itself.

| Prompt | Arguments | Tools it directs |
|---|---|---|
| `severe_weather_briefing` | `location` (required, up to 200 characters) | `get_alerts`, then `get_forecast` |
| `trip_weather_check` | `destination` (required, up to 200), `dates` (optional, up to 100) | `get_forecast`, `get_alerts` |
| `compare_places` | `place_1`, `place_2` (required), `place_3` to `place_5` (optional), up to 100 each | `get_forecast` for each place |

- The first two tell the model to report the alerts as returned, and that **a failed call or an area that is not covered is not an all-clear**. An all-clear from one source is not one from the others. A date beyond the forecast is called that, not estimated.
- A prompt is listed only when all its tools are enabled. A missing, blank or too long argument is refused.

On connecting, the server also sends a short `instructions` text: how to pass a location, that units follow the server's settings, and that `get_alerts` is the tool for official warnings.

## Finding Coordinates

You seldom need them: every weather tool takes a place name as `city_name`. [search_location](#6-search_location) gives the coordinates of a place, and so does a right-click in most online maps.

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

The 15 weather `get_*` tools take the alias of a [saved place](#14-save_location) as `location_name`:

```
get_forecast(location_name="home")
"How's the air quality at my cabin?"
```

## Units & Localization

The default is **imperial**. Set another default for the server with environment variables, or units for one call with parameters. The first of these that is set decides: the `*_unit` parameter, the `units` parameter, the variable of the unit, `WEATHER_UNITS`, imperial.

`get_forecast`, `get_current_conditions`, `get_historical_weather` and `get_weather_summary` take all of these. `get_agricultural_weather` and `get_climate_trend` take `units`, `temperature_unit` and `precipitation_unit`.

| Parameter | Values | Applies to | Variable |
|-----------|--------|------------|---|
| `units` | `imperial`, `metric` | All of the below | `WEATHER_UNITS` |
| `temperature_unit` | `F`, `C` | Temperature, dewpoint, feels-like, normals | `WEATHER_TEMPERATURE_UNIT` |
| `wind_speed_unit` | `mph`, `kmh`, `ms`, `kn` | Wind and gusts | `WEATHER_WIND_SPEED_UNIT` |
| `precipitation_unit` | `inch`, `mm` | Precipitation, snowfall (with `mm`, snowfall is in cm) | `WEATHER_PRECIPITATION_UNIT` |
| `pressure_unit` | `inHg`, `hPa` | Barometric pressure | `WEATHER_PRESSURE_UNIT` |
| `distance_unit` | `mi`, `km` | Visibility, elevation, levels of most river gauges | `WEATHER_DISTANCE_UNIT` |
| `time_format` | `12h`, `24h` | Clock times; imperial has 12 hours, metric 24 | `WEATHER_TIME_FORMAT` |

```
"What's the forecast for Berlin in Celsius?"  → units: "metric"
"Wind in knots for the marina"                → wind_speed_unit: "kn"
```

- **`get_alerts` takes no unit parameters.** The times that this server formats ([which ones](#3-get_alerts)) follow the server's clock; in `get_weather_summary` they follow `time_format` and `units` of the call. Times shown as published keep their own clock and offset.
- **`get_river_conditions` takes no unit parameters.** Its levels (not the US stages) follow the server's `WEATHER_DISTANCE_UNIT` or `WEATHER_UNITS`, and with miles a flow in m³/s also has ft³/s.
- **These keep their own units:** `get_aviation_weather`, the wave output of `get_marine_conditions`, US river stages (feet), and the mixing heights and transport wind of the fire weather section.
- **The text of NWS under a daily period** keeps its own wind unit. A line above the periods says so when it differs from yours.
- Dates name the month (`Dec 21, 2026`), in US English, in every setting.

## Error Handling & Service Status

All errors, with what to do, are in [ERROR_HANDLING.md](./ERROR_HANDLING.md).

### Enhanced Error Messages

An error says what went wrong and what to do, with links to the service:

```
Open-Meteo API Error: Open-Meteo's daily request limit for this server is reached. It resets at 00:00 UTC.

For more information:
- https://open-meteo.com/
```

**An error is never an answer about the weather**: a failed request does not mean that there is no warning, no fire or no flood.

### Service Status Checking

[check_service_status](#7-check_service_status) shows whether NOAA and Open-Meteo answer. Use it after errors or timeouts. The services' own pages:

- **NOAA:** [planned outages](https://weather-gov.github.io/api/planned-outages), [notices](https://www.weather.gov/notification), [reporting issues](https://weather-gov.github.io/api/reporting-issues)
- **Open-Meteo:** [status](https://open-meteo.com/en/docs/model-updates), [issues](https://github.com/open-meteo/open-meteo/issues), [documentation](https://open-meteo.com/en/docs)
