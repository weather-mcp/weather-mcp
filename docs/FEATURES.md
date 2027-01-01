# Features

What the server does beyond the basic forecast. The [README](../README.md#feature-highlights) has the short list, [TOOLS.md](./TOOLS.md) has every parameter, and [COVERAGE.md](./COVERAGE.md) has the limits of each feature.

This is not an official warning service. A missing banner, line or section is never an all-clear.

## Smart source selection

US queries use NOAA (detailed, includes forecaster narratives); everywhere else uses Open-Meteo. You never have to pick — and on a US *hourly* forecast the answer tells you which product you got and when NOAA last published it, so reaching for `source="openmeteo"` is a choice you can make rather than one made silently for you. If Open-Meteo is having an outage, or a NOAA or Open-Meteo forecast is still loading in the last seconds of the call, MET Norway answers instead, and the forecast says so. On auto, Nordic minutely forecasts (Norway, Sweden, Finland and Denmark) try MET Norway's radar first, which gives the rain rate every 5 minutes for almost two hours.

## International weather alerts

`get_alerts` routes by country:

- **United States:** NOAA (a message that NWS marks as a test is shown as a test, after the real alerts).
- **Canada:** Environment and Climate Change Canada alerts (with its marine warnings for each marine zone within 10 km of the point; a failed marine read is a stated line, never an all-clear; no ✅ north of 50° N at a point 5 km or more from every public forecast zone, which is most of the Arctic).
- **38 European countries:** the official national warnings of 38 European countries via EUMETNET MeteoAlarm (for the Netherlands, and for a country whose full list is too slow to load, from its short list, which leaves out warnings that start after tomorrow, so never with an all-clear; in Norway, Sweden, Switzerland, the United Kingdom, Estonia and Latvia the warnings for your point come first, and in Norway MET Norway's own list is read as well, with NVE's landslide warnings and its avalanche danger level for the region in sections of their own, the second as in Svalbard, and with NVE's flood warnings when MeteoAlarm's list, which normally has them, cannot be read; in Switzerland the avalanche danger level of SLF for the region is in a section of its own, and so is the level of the state's own service in Austria, Vorarlberg excepted, and of the area's own service in the Italian Alps).
- **National CAP feeds:** India (NDMA SACHET), the Philippines (PAGASA), Indonesia (BMKG), Mexico (SMN-CONAGUA), Brazil (INMET), Argentina (SMN), Thailand (TMD; only heavy rain warnings were seen in its list, so never an all-clear), Colombia (IDEAM), Saudi Arabia (NCM), New Zealand (MetService), the Solomon Islands (Solomon Islands Meteorological Service; not every warning is in its feed, so never an all-clear), the Turks and Caicos Islands (TCI Emergency Alerts; a warning has ended there two days before its own text did, so never an all-clear), Botswana (Department of Meteorological Services; it has left warnings out of its feed before, so never an all-clear), Belize (National Meteorological Service; it often renews a warning only after the earlier one has ended, so never an all-clear), Madagascar (Météo Madagascar; cyclones have a separate alert system, so never an all-clear), Nigeria (NiMet), Costa Rica (IMN; not every warning is in its feed, so never an all-clear), Ecuador (INAMHI), Panama (IMHPA; it has sent a real warning marked as a test, so never an all-clear), Paraguay (DMH-DINAC), Libya (Libyan National Meteorological Center; a message about strong wind stood in its feed only marked as a test, so never an all-clear), Qatar (Qatar Civil Aviation Authority; the press has named warnings that were not in its feed, so never an all-clear), Bahrain (Bahrain Meteorological Directorate; it has sent messages with the text of a usual warning marked as tests, so never an all-clear), Tanzania (Tanzania Meteorological Authority; the press has named advisories that were not in its feed, so never an all-clear), Cameroon (Cameroon National Meteorology Department), Egypt (Egyptian Meteorological Authority), the Dominican Republic (INDOMET; its list is never complete, so never an all-clear) and Algeria (Office National de la Météorologie; its list could not be checked for completeness, so never an all-clear).
- **Japan:** the Japan Meteorological Agency's own disaster-prevention feed.
- **Malaysia:** MET Malaysia's national warning list, for the whole country; never an all-clear, because the list can be incomplete.

All of these are shown unmodified, with the issuing service credited.

A European or national warning whose status cannot be read is counted as not loaded, never an all-clear. In the national CAP feeds, so is a message marked as an all-clear that names no earlier message, because some services put that mark on a new warning. In the national CAP feeds, a message that the service marked as a test is no warning; while it would be in force, a line names it and there is no all-clear.

A point in Great Britain also gets the Environment Agency's flood warnings and alerts for flood areas within 1 km (England only), below the MeteoAlarm warnings; a failed Environment Agency request is a stated line, never an all-clear.

Where a feed publishes geometry inline, warnings are matched to your exact point by the alert's own polygon rather than to the whole country, and one drawn within 5 km is listed as beside your point (Indonesia, Mexico, Brazil, Argentina, Thailand, Colombia, Saudi Arabia and New Zealand today; in Europe Norway, Sweden, Switzerland, the United Kingdom, Estonia and Latvia have the warnings for your point first; the other European countries, the Philippines, the Solomon Islands, the Turks and Caicos Islands, Botswana, Belize, Madagascar, Nigeria, Costa Rica, Ecuador, Panama, Paraguay, Libya, Qatar, Bahrain, Tanzania, Cameroon, Egypt, the Dominican Republic and Algeria are listed for the whole country).

Japanese warnings are matched to your point by JMA warning area, with the Japanese name shown as published and an English gloss beside it.

Border cities like Toronto get the right country's alerts, not the nearest bounding box's.

## Hourly forecasts that start now

An hourly forecast begins at the place's current hour, and a US daily forecast begins at the period that is still running. Outside the US, an hourly forecast also says whether the sea-level pressure rises or falls over the next 24 hours, names the hours with visibility below 5 km (3.1 mi), and gives the snow on the ground and the freezing level for each day. In Singapore, NEA's own word for the area near your place, for the two hours of its newest forecast, follows the hourly, daily and minutely forecasts.

## Real observations worldwide

Ask for what a station is *actually reporting* and `get_current_conditions` will read the nearest airport's METAR (`source="metar"`): a genuine instrument reading anywhere on earth, with the station, its distance, and the observation age always stated. Outside the US this is the difference between a measurement and a model estimate.

In Singapore, the answer also ends with measured readings from National Environment Agency stations, with no `source` to set.

In Canada, it ends with the latest hourly reading from a nearby Environment and Climate Change Canada station, where there is one within 25 km.

In Finland, Denmark, Greenland, the Faroe Islands, Austria, Sweden, Switzerland, Germany, Slovenia, Czechia, Latvia, Belgium, the Netherlands, Norway, South Tyrol and Trentino (Italy), the default answer ends with the latest reading of one national weather station (in South Tyrol and Trentino, one of the province) within 25 km and near the elevation of your point.

In [50 more countries](./TOOLS.md#station-reports-in-50-more-countries), Brazil, Japan, South Africa, Thailand and Poland among them, it ends with the latest report of such a station, at most 2 hours old, where there is one.

In many other places outside the US, Suva or Tbilisi for example, it ends with the latest [report of an airport](./TOOLS.md#airport-report-below-model-values) within 25 km, where there is one.

## Aviation weather

Ask *"what's the TAF for JFK, and is anyone reporting turbulence?"* and `get_aviation_weather` answers for an airport or any point: SIGMETs and G-AIRMETs whose area contains it, the TAF in raw and decoded form, the airport's METAR, and nearby pilot reports, in knots, statute miles, feet and UTC whatever your unit setting. A hazard feed that failed or could not be checked says so; it is never shown as "none". In the `full` preset. Not an official flight briefing.

## Aurora and space weather

Ask *"can I see the northern lights tonight?"* and `get_space_weather` gives NOAA's numbers for any point, in either hemisphere: the current planetary Kp and NOAA's geomagnetic storm, radio blackout and solar radiation storm levels, any SWPC geomagnetic storm watch or warning in effect, warnings that are issued and not started yet, the maximum Kp for the rest of today and the next days, the chance of aurora overhead at the nearest grid cell, and whether it is dark there now.

It does not include cloud cover, and it does not promise you will see anything. In the `full` preset.

## Farming and soil

Ask *"is the soil warm enough to plant?"* and `get_agricultural_weather` gives the next 7 days of daily mean soil temperature at four depths and soil moisture in five layers, growing degree days for corn, soybean, wheat or cotton (or a base you choose), and reference evapotranspiration (ET0) with precipitation. Give a planting date up to 366 days back and it adds the season-to-date degree-day total.

Everything is modelled (DWD ICON via Open-Meteo) for the grid cell, not measured in your field, and the crop bases are project heuristics, not an official rating. In the `full` preset.

## Climate trend

Ask *"has it got warmer here since 1950?"* and `get_climate_trend` gives the observed trend per decade in annual mean temperature and annual precipitation for any point, with a 90 % range and a verdict that matches the numbers shown: warming, cooling, wetter, drier, or no clear trend.

The data is ERA5 reanalysis (via Open-Meteo) for the grid cell of about 25-30 km, not a station record, and the answer says so, with notes on the years before 1979 and on reanalysis precipitation. It describes the past and is never a projection. In the `full` preset.

## Model agreement

Ask *"how confident is this forecast?"* and `compare_models=true` compares five global models (GFS, ECMWF, ICON, GEM, UKMO) in one request, summarizing where they agree and where they split rather than dumping five forecasts. Spread across models is a proxy for uncertainty, not a guarantee — a tight spread can still be wrong, and the output says so. When too few models give a rain amount, the answer says that the agreement on precipitation is not known.

## Ensemble spread

The sibling question: *"how confident is the model itself?"* `ensemble_spread=true` summarizes ECMWF ENS's 50 perturbed members — per-day High/Moderate/Low confidence, interquartile temperature bands, and how many members produce rain — instead of one deterministic forecast.

Member fractions are raw model output, **not calibrated probabilities**: a confident ensemble can still be wrong, and the output says so. Mutually exclusive with `compare_models`; the two answer different questions.

## Saved locations

Save "home", "work", or "cabin" once, then ask *"what's the weather at home?"* Locations persist in `~/.weather-mcp/locations.json` and can be tagged with activities ("boating", "skiing") so the AI highlights what matters to you.

## Climate context

Optional 30-year climate normals show how today compares: *"10°F warmer than normal for this date."* A difference that rounds to 0 reads `near normal`. For US locations (a place resolved to the US, or US coordinates) the normals are NCEI's official 1991-2020 station normals from the nearest qualifying station within 25 km, with no key needed (with an `NCEI_API_TOKEN`, NCEI's own service answers first with its 1981-2010 normals).

They also carry the record high/low for the date and the year it was set: *"is this a record high?"* The normals and the records each name their station and its distance, and a records station that stopped reporting shows its last year (`records 1840–2003`).

With `include_fire_weather`, a place in a US county also gets the share of the county in drought today and, where NOAA's maps have a drought word there, NOAA's forecast of the drought at the point for one month and for about three months: *"will the drought ease?"*

## Astronomy almanac

Opt-in moon phase, illumination, moonrise/moonset, sunrise/sunset, civil/nautical/astronomical twilight, and next full/new moon dates on daily forecasts (`include_astronomy`). Computed locally — accurate to the arcminute, works at the poles, costs zero API calls: *"when does it get fully dark?"*

## Safety-aware output

Lightning, wildfire, and flood tools include graded safety assessments and plain-language recommendations, not just raw numbers. The marine tool gives one line of advice, judged on wave height only.

## Winter weather

Snow depth, snowfall accumulation, and ice accumulation forecasts with sensible trace-amount filtering.

US daily forecasts also give the NWS snow level in wet periods, where NWS publishes it: the lowest height at which the precipitation is expected to be snow, beside the height of your point. It is shown up to 1,000 m (3,281 ft) above the point. A period without the line can still have snow.

Near a SNOTEL site in the western US or Alaska, current conditions also give the median date on which the snow at that site is gone.

## Timezone-aware

Every timestamp is rendered in the location's local time with DST handled correctly.

## Imperial or metric

Pick your units server-wide (`WEATHER_UNITS`) or per request (`units: "metric"`), with fine-grained overrides (wind in knots, pressure in hPa, 24-hour clock). Defaults to imperial. See [Units & Localization](./CONFIGURATION.md#units--localization).

## Built-in caching

An LRU cache with per-data-type TTLs (5 minutes for alerts, 2 hours for forecasts, forever for finalized historical data) makes repeat queries return in <10ms and cuts upstream API calls by 50–80%.

## Actionable errors

Failures explain what happened and link to the upstream status page instead of dumping a stack trace.

## Remote hosting

Besides the local stdio server, the package ships `weather-mcp-http`, which serves the same tools over Streamable HTTP so a claude.ai connector or a client on another machine can reach your own instance. It requires an OAuth authorization server you run (Keycloak, Authentik and similar) and checks every request's token, including its audience. For self-hosters; there is no public instance. See [docs/REMOTE_HOSTING.md](./REMOTE_HOSTING.md).
