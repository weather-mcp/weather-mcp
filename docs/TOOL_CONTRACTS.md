# Tool Contracts

What each tool must keep true, for people and assistants who change the code. It gathers the limits, the waits, the
routing and the failure rules of one tool in one place.

- **Before you change a tool, read its section here**: `grep -n '^## ' docs/TOOL_CONTRACTS.md`, then read from that line
  to the next `## `.
- Parameters, example output and the user's view are in [TOOLS.md](./TOOLS.md). Each section names the headings there.
  TOOLS.md stays short: how the server chooses, waits, counts and refuses stands here.
- How one module does it is in its row in [ARCHITECTURE.md](./ARCHITECTURE.md).
- Request limits, the time budget and the cache are in [REQUESTS_AND_CACHING.md](./REQUESTS_AND_CACHING.md).
- The general rules (garnish and contract, all-clears, privacy) are in [CLAUDE.md](../CLAUDE.md).

When a change moves a limit or a rule, change it here in the same commit.

## Words used here

- **Section**: text that a tool adds by itself, with no parameter.
- **Garnish section**: a section that is left out without a message when it fails. It has no retry, its absence asserts
  nothing, and `get_weather_summary` does not show it. A section for one country shows only when the place is resolved
  to that country, never on its box alone, and a place known to be in another country makes no request. This holds also
  where the text does not repeat it. Two kinds have no positive test, because they claim no country: the US sections (a
  point with no country code passes on the box alone, unless the text says otherwise) and the Australian wave buoy (its
  box alone). The text below names every other exception.
- **Contract**: a failure is said, never hidden, and never reads as "none".
- **Country `xx`**: shown only when the country is resolved to `xx` (a positive test). A place known to be in another
  country makes no request. "Looked up after …" says when a point with no country code is looked up.
- **Cap**: the timeout of one request. **Wait**: the longest time that a section can hold the answer.
- **No coordinate sent**: the server downloads a national file or asks by station number, and chooses here.
- **4 dp**, **2 dp**: the coordinate is sent with that many decimal places.
- **Unbanded**: the source publishes no flood level for it, and the answer gives none.
- **✅**: an all-clear line. "Never a ✅" is a safety rule, not a matter of layout.

## get_forecast

In TOOLS.md: `### 1. get_forecast`, and the sections from `## Forecast heat stress and frostbite` to
`## Singapore two-hour forecast section`, and `## Life-threatening alert banner`.

**Sources**

- NOAA or Open-Meteo, chosen by location; MET Norway is the fallback on `auto`.
- When another source answers for a NOAA forecast that failed or was slow, one line says that the NWS ice amounts are
  missing. With MET Norway, or on an hourly forecast, it names the snow amounts too. The line does not follow a coverage
  refusal.
- With `source: "noaa"`, a 404 of the forecast request after the point resolved (at sea, on the Great Lakes) is an error
  that says NWS gave no forecast there. It never says "outside coverage".
- A stored NOAA forecast starts at the hour or period that still runs (also in the summary).

**Life-threatening alert banner** (NWS-served points: the US and its territories)

- Positive assertion only: its absence is never an all-clear.
- Its end is the later of `ends` and `expires`,
  printed in the clock form of the call, else the server's.
- A flash flood warning with the damage threat `CATASTROPHIC` and the same urgency and certainty passes the gate with any
  severity. It comes after an alert that passes by the CAP fields.
- A message that NWS marks as a test never sets it off. Real alerts are looked at first. A test that alone passes the
  gate gives a "not a real alert" notice.

**Normals** (`include_normals`, global): a US point takes NCEI with a token, else the nearest RCC ACIS station within 25
km, else normals computed from Open-Meteo.

**`compare_models` and `ensemble_spread`**: five-model agreement, or ECMWF ENS member spread, instead of one forecast.
They exclude each other and are daily only.

- `Good` agreement is never given when all models are wet and their amounts are far apart (three times and 5 mm or 0.2 in).
- Nor when some of the models named under Conditions give rain and others snow (`compare_models`), also when one has no
  high or no amount. The day then says so beside its word. A model with an amount under the threshold does not count
  here, a thunderstorm is neither, and freezing rain counts as rain.
- Models or members with rain or snow in their weather code and an amount under the threshold are named on the
  precipitation line from a tenth of the set, so that it does not contradict the conditions line.

**`granularity: "minutely"`**

- 2 h of 15-minute precipitation from HRRR or ICON-D2, by name. The response decides the coverage; elsewhere the answer
  is a not-covered disclosure, with no MET Norway fallback.
- Each row is named by the start of its 15 minutes. Open-Meteo stamps the end.
- In Norway, Sweden, Finland and Denmark on `auto`, MET Norway's radar nowcast answers instead: 5-minute rates for about
  110 minutes. Contract. One request at 4 dp, 8 s cap, no retry; the country by a positive test before it, 4 s wait. Not
  on `source: "openmeteo"`.
- Only `radar_coverage` `ok` gives amounts. A missing rate is never dry.
- Where no radar reaches, the model answers as before; when the radar is out or failed, with a note. With no model
  either, the answer is a stated gap or, after a failure, an error.

**`granularity: "seasonal"`**

- Monthly temperature and precipitation anomalies (ECMWF SEAS5 through Open-Meteo, against the model's own climatology),
  global, the US included, with no NOAA and no MET Norway. Contract.
- The ENSO status (NOAA CPC) is garnish.
- `source: "noaa"` and every other forecast option set away from its default are validation errors.
- The banner stays; there is no SPC line. Not in the summary.

**`include_discussion`**: the NWS office's latest Area Forecast Discussion and Hazardous Weather Outlook, verbatim, on
every path but seasonal. US offices. Each absence or failure is one stated line.

**`include_solar`**: daily radiation (kWh/m², peak sun hours) and sunshine hours on both paths. One Open-Meteo garnish
request, but a failure is one stated line. A validation error with minutely, seasonal, `compare_models` and
`ensemble_spread`.

**Automatic lines**

- *SPC convective outlook*: for each day in range when the point is in a Marginal or higher area (contiguous US).
  Positive assertion only. Not in the summary.
- *Heat stress and frostbite*: per day, on both paths, when the high or low passes a gate. Open-Meteo: one garnish
  hourly request. NOAA: the gridpoint that the forecast already reads, with the published wind chill where present, and
  NWS's published WBGT where usable (°C, peak interval 24 h at most), else the estimate. Not in the summary. Today's
  line is for the worst hour still ahead that passes a band; with none, the day's line stays and says that its hour has
  passed. NOAA daily: the hours after midnight of a last night with no day below it give their frostbite line, and no
  heat line, under that night.
- *NWS HeatRisk*: levels 1–4 at local noon, in NWS's words, on the NOAA path, contiguous US, whatever the temperature.
  Positive assertion only.
- *Sky word of a day* (Open-Meteo daily list): codes 0 to 3 come from the day's mean cloud cover (20, 50, 80 %), never
  from the daily code, which is the highest of any hour. The word is never brighter than the sunshine allows (60, 40,
  20 % of the daylight), and sunshine never makes it brighter. Under 5.5 h of daylight, or with no value, the mean alone
  decides. All are project limits. Every other code, and a day with no mean, keeps the published code. `compare_models`,
  `ensemble_spread`, past weather and the hourly list are not changed by this.
- *Precipitation type* (snow, rain, freezing rain): per day, on the Open-Meteo path.
- *Rain in the cold* (Open-Meteo): when the model gives rain or drizzle at -2 °C (28 °F) or colder, as the
  temperature is printed, one line says to expect snow or ice. Daily: the day's high is at or under the limit and the code is one for rain, or the rain part is
  not zero. Hourly: one line above the rows with the number of shown hours. Also in current conditions. The limit is of
  this project; no amount is changed. A code for freezing rain or drizzle gives no line, because its words say it. The
  line never says that a place is safe, and its absence says nothing. Past
  weather from the archive has it too: by day from the code and the high, by hour as a count of the shown hours. In
  `compare_models` and `ensemble_spread` it stands only when every high is at or under the limit and rain is named: by
  the blend or a model, by the control run, or by one of the kinds printed for the members. Past weather and these two views need
  an amount above zero on the same day or hour. Not in their `summary` lines, which show no
  amount. The minutely view names no kind of precipitation.
- *Today, late in the day* (Open-Meteo daily list): from 18:00 at the place, a line under today's heading says that the
  values are for the whole day. The hour is of this project. NOAA and MET Norway count only what is ahead, so there is
  no such line.
- *Sunrise, sunset and daylight*: from Open-Meteo on its daily list. NWS sends none, so the NOAA daily list has them
  only with `include_astronomy`, computed here, once per date. They are counted from solar noon, so a sunset after
  midnight belongs to the day before and has `(next day)`. A polar day or night has one line. On a day beside the polar
  day the sun can rise and not set; that side reads `none` and the day has no length.
- *Liquid precipitation amount*: per period on the NOAA daily path, from the NWS gridpoint, shared out by the overlap of
  the intervals, shown when the display value is not zero. Not hourly. Also in the summary, from the gridpoint read
  that the winter section makes anyway: no request more and no wait for it. When that read fails, no line and no word.
  A forecast whose periods print nothing else: `get_forecast` waits for the amounts before it gives up, the summary never
  does, because a longer forecast section makes the second try for the alerts later.
- *NWS snow level*, on the same periods: lowest and highest while it is wet and still ahead, above sea level, with the
  point's own elevation. All or nothing over the wet part. An all-zero series is a fill. Not shown above 1,000 m over
  the point (a project limit), nor where NWS's printed text names one. One note. Its absence never means no snow. Not
  hourly, not in the summary.

**CPC 6-10 and 8-14 day outlooks**: garnish section on daily and hourly forecasts with `days` ≥ 6 (the default
included), in the contiguous US, Alaska and Hawaii.

- Four point queries at 2 dp, 5 s cap each. A known non-US country or a point outside the boxes makes no request.
- "Equal chances" only when the country is known to be `us`.
- A failed, stale or older-issue variable reads "not available". The section is left out when all four fail.
- Not with minutely, seasonal, `compare_models` or `ensemble_spread`.

**MET Malaysia district forecast**: garnish section on daily forecasts from Open-Meteo or MET Norway. Not on `source:
"noaa"`.

- The official forecast for the named district (committed simplified DOSM boundaries, else the nearest district within 2
  km): morning, afternoon and night in English with low and high, from today, 7 days at most.
- One national data.gov.my file, no coordinate sent, 6 s cap, 7 s wait, a failure never cached. Country `my`, looked up
  only after days exist.
- Districts that MET forecasts separately are named in one line. There is no issue time, and it is not a warning
  service.
- Not with hourly, minutely, seasonal, `compare_models` or `ensemble_spread`.

**Environment Canada forecast**: garnish section under the same conditions and in the same place.

- ECCC's own worded forecast from the nearest place within 10 km whose issue is at most 18 h old and at most 60 min
  ahead of the clock (ECCC publishes before its own stamp). It has the distance, the forecast region and the local issue
  time, by day name for `days` days, 7 at most.
- One GeoMet `citypageweather-realtime` request for a box around the 2 dp point, 5 s cap, 6 s wait. Country `ca`, looked
  up only after a usable place exists.
- Verbatim English, metric in every unit setting. `warnings` is never read, and it is not a warning service.
- A NOAA answer neither shows it nor waits for it.

**NEA two-hour forecast (Singapore)**: garnish section on daily, hourly and minutely forecasts from Open-Meteo or MET
Norway. Not on `source: "noaa"`.

- NEA's own word, verbatim, for the named area with the nearest reference point within 6 km, with distance, period and
  issue time, only until the period ends. No word for that area means no section, never a neighbour's word.
- One national file from data.gov.sg's v1 address, which takes no place in the v2 allowance. No coordinate sent, 20 s
  cap, 4 s wait, a circuit breaker of its own. Country `sg`, looked up only after an area is chosen.
- An unreadable area or issue time makes the file unusable.
- Its absence is never dry weather. Not a warning service. Not with seasonal, `compare_models` or `ensemble_spread`.

### Details of the get_forecast answer

**Routing and fallback**

- NOAA to Open-Meteo: NOAA does not cover the point (a 404 or another 4xx; the US routing box also holds Toronto and
  Vancouver), or the point resolved and the forecast request then gave a 4xx or no readable period. A note says which.
- Open-Meteo to MET Norway: on `auto` only, on a transient failure, or in the last 8 seconds of the call; also after a
  NOAA rejection, with one note that names both steps. A 400 of Open-Meteo goes on as an error, so that a fault of this
  server is not hidden.
- MET Norway has about nine days. A longer request gets them with a line on the days that were served. It has no hourly
  product here: an hourly request gets the daily view and a sentence that says so.
- A stored NOAA list can be up to 2 hours, or one period, shorter than the one that NOAA sent.

**Wind chances (`include_severe_weather`)**

- NWS often sends no gust or tropical storm values. They are named as unknown, which is not a low risk.
- When a chance of 20 % or less for gusts of 30+ mph would be the only line, the note that there is nothing to show
  names it instead. Another wind unit stands beside the limit (`60+ mph, 97+ km/h`).

**`include_discussion`**: each product is the text, `<office> does not publish a Hazardous Weather Outlook through the
NWS API.` (not a statement that there are no hazards), or `The latest <product> could not be retrieved.` Over 32 KB it
is cut at a line break, with a link to the full text. An office that cannot be found has one line.

**Minutely**

- The model is asked for by name. Without a name Open-Meteo would interpolate its hourly forecast to 15 minutes
  everywhere, so that request is never sent. Points near a domain edge (Edmonton, Kraków) can be refused.
- The chance of precipitation is hourly, so it is shown once for each hour that ends inside the two hours.
- When the clocks change inside the two hours, the header and an hourly chance across the change name both zones.
- For the radar path, plain coordinates in 54–71.5° N, 4–32° E bring a country lookup first, 4 s at most.

**Seasonal**: 12 months at most, the rest dropped under a note. A month with one missing series names it as unavailable,
never `+0`; with neither it reads `no anomaly data`. A forecast option at its default value is accepted; another value
is refused by name.

**`compare_models`**

- The conditions line of `standard` and `full` names every model that differs. Days that could not be compared are
  counted in the first line (`Good on the 2 of 3 days that could be compared`), in `ensemble_spread` too.
- `best_match` is a reference line and is in no statistic, because it is a blend of the same models.
- An amount under 0.25 mm (0.01 in) is not measurable precipitation.
- A model with no data is dropped by name. With fewer than two models left the answer is an error.
- `summary`: one line per day, with the date when more than 7 days are listed. `full`: one more line per group of
  values, for each model.

**`ensemble_spread`**

- Every range is p25 to p75. `full` adds the lowest and highest member. The control run is a reference line and is in no
  statistic. The confidence label follows the spread of the daily high in whole degrees, as printed.
- The members' data ends near day 14; later days are cut with a note. Gaps inside stay, with the reduced count. When
  only some members give a weather code, the share says so.
- The second most common condition is named only when at least 25 % of the members have it.
- With fewer than two members, or nothing left, the answer is an error.
- `get_weather_summary` strips this flag and `compare_models`.

**Lines of a day**

- NOAA precipitation amount: for a running period NWS starts at the current hour, so the amount shrinks. A period of
  0.12 mm or less has no line in inches. Many offices publish snow and ice for about three days only.
- Clock change (Open-Meteo): all days of one forecast have one UTC offset. The line names the date and the days that are
  up to one hour off.
- A `null` value has no line; a high and low with one half missing shows the other half.
- Frostbite and heat lines: considered on a day with a high of at least 79 °F or a low of at most 19 °F; a qualifying
  NOAA night also covers the next morning. Just after midnight the lines stand beneath the daytime period of the date,
  but all stay beneath the night when one of them is frostbite. Hourly: one block by day after the rows. A published
  WBGT peak under 80 °F gives no line, also when the estimate would.
- Hourly list, zones with a part hour (Open-Meteo): it starts with the row that runs (3:45 at 4:06), but never with one
  of the day before, so just after midnight it starts with the next. Where the source's days end before the last local
  hour (Newfoundland, the Marquesas; every zone after its clock went back inside the range) the same request has one day
  more, which is not shown. With 16 days the source has no more: the last hour is missing and a line says so. The hours for the heat and
  cold lines are asked for in the same way.
- Hourly list, its two ends (Open-Meteo): from the running row to the end of the local days of the call, by the clock
  after the last wait, never by the daily series. When midnight passes while the answer is on its way, no row of the day
  before is shown, and a line says when fewer days are left, also when none is. No second request. The heat and
  frostbite lines are for the same days.
- Hourly list: 24 rows (`summary`) or 48 (`standard`); `full` has them all. In spring a list has one row less at the
  clock change, and in autumn one more. With 16 days it ends at 10:00 PM in autumn, and a line says so. Visibility has a line under 5.0 km (3.1 mi) as shown. The limits on
  hourly rows are of this project.
- Snow and freezing level by day (Open-Meteo): it must never say where precipitation falls as snow. `snowfall_height` of
  the source stood at or below the ground in hours with rain at 3 °C and warmer, and its meaning is not described, so it
  is not requested.
- End of both lists (Open-Meteo): the last rows without weather are cut, and a line counts them. A UV index or a chance of
  precipitation alone does not keep a row: both can go on after the model has ended, and the row would read dry. A row
  without values between two good ones stays.

**Outlooks and national forecasts**

- CPC: raw coordinates carry no country, and the box holds Toronto and Windsor, where CPC has no outlook. There a
  variable with no favoured category is left out. The same holds east of 180° in the Aleutians, where CPC gave no
  category at any point checked. With no favoured category there is no issue date.
- MET Malaysia: a low above the high, or a value outside 10 to 45 °C, reads `—`. Unknown wording is shown in Malay, cut
  after 80 characters.
- Environment Canada: when the nearest place has only an older forecast, the next nearest is used.

**Life-threatening alert banner**

- Only US alerts are used, because NOAA alone gives severity, urgency, certainty and response matched to a true point. A
  warning for a whole country must never interrupt a forecast.
- Four upstream fields are shown: event, office, end and recommended action. The test notice shows event, office and
  status. The message's headline, description and instruction are never shown here.
- Measured on the national feed on 2026-09-03: 136 of 159 Tornado Warnings passed the gate, and none of 500 Severe
  Thunderstorm Warnings, 500 Special Weather Statements and 500 Flash Flood Warnings. The other 23 were cancellations
  (`urgency: Past`), which are never shown. No flash flood message with `CATASTROPHIC` has been seen here yet.

## get_current_conditions

In TOOLS.md: `### 2. get_current_conditions`, and the sections from `## US Drought Monitor line` to
`## Airport report below model values`.

**Sources**

- NOAA stations in the US, Open-Meteo model data elsewhere, or METAR airport reports worldwide with `source: "metar"`.
- METAR is searched in circles of 0.5°, 2° and 5° of arc. A stale report costs one more circle, without a retry, for a
  fresh one within 100 km.
- `include_normals` works on all three paths, as on `get_forecast`.
- The alert banner is the one of `get_forecast`. It goes by *location*, not by source, so a US request with `source:
  "metar"` gets it.

**Every printed pressure says which one it is**, here and in `get_historical_weather`: `(altimeter setting)` for NWS
current and METAR `altim`; `(sea level)` for Open-Meteo, NWS history and METAR `slp`. The NDBC buoy of the marine tool
has `Sea-Level Pressure`.

**Frostbite and heat-stress (WBGT) line**: automatic in extreme conditions, gated so that moderate output is unchanged.

**Repairs on the NOAA path** (all also in the summary)

- *Amounts of the last hourly report.* When the newest report (at most 90 min old) names rain or snow and has no
  amounts, the amounts of the same station's last hourly report (at most 90 min old) follow, each with the time its
  period ended. They also follow the amount of a report sent between two hourly ones, which is labelled `Since the last
  hourly report (an hour at most)`, not `Last Hour`. An amount that NWS flags `X` or `Q` is none. One more NWS request,
  2 s cap, garnish; absence is never dry.
- *A station that is silent on rain and snow.* When the report has no weather text, no weather code, no amount and an
  empty raw text, `**Rain or snow:** not in the report of this station …` stands in the place of the conditions
  (`isSilentOnPrecipitation`), with a blank line around it. Road, snow and citizen stations are so. An airport that saw no rain leaves the same
  fields empty, but sends a raw text, so it gets no such line. No other line may read the silence as dry.
- *Values from the raw text.* When `latest` and the last three reports have no decoded temperature, dew point, wind or
  pressure, and the 25 km search finds no decoded reading, the values are read from the raw text of the newest report
  that reads. All or nothing, same station and minute, and an older raw report must fit it. Never value by value, except
  the gust. Never for office stations. They go into `latest` when it is the same report, so its words, clouds and
  amounts stay. One line says so.
- *Gust.* A gust that NWS leaves out of a decoded report (`null`, flag `Z`) is read from that report's raw text when the
  text's wind speed and direction agree with NWS's. The wind line says so, nothing is computed from it, and a line
  without a gust says nothing about gusts. A gust that NWS gives with no wind speed has the line alone, with
  `(wind speed not reported)`; the cold and fire weather lines do not use it.
  That line stands only for a unit of km/h or m/s and a figure that prints above 0.
- *No temperature, or no wind.* A report with some reading but no readable temperature says so in the temperature line
  and names `source: "openmeteo"`, without a tool name, so that it also holds in the summary. One with neither a wind speed nor such a gust says so in the wind line. Both speak of
  what NWS gives, because its raw text can have the value. Nothing is filled in. A report with no reading at all has its
  one note and neither line.
- *Visibility word.* `fog`, `dense fog` and `haze/mist` come from the number, but never beside a report that names
  another cause (`presentWeather`, not the weather in the vicinity) and none that fits. No weather named: the number alone.
- *Clouds.* When NWS sends an empty list of layers, `Cloud Cover` is read from the raw text of that same report and says
  so. All or nothing: every group in a known form, heights rising, amounts not falling, all copies equal. `SKC` and a
  height of 000 are refused; remarks are never read. No other line uses these clouds, so the sun wording of the heat
  line stays that of an unknown sky, and no conditions are derived. A missing line asserts nothing.

**METAR, a sky without cloud layers**: the `Sky` line comes from the one clear code in the raw text, never from the feed's
`cover`, which is `CLR` for `NCD` and `NSC` too. Each code says no more than it means. Heights are above the airport:

- `CLR` of a US station: `No cloud reported below 12000ft (automatic station)`. Elsewhere (Canada) no height, because the
  limit is another one; the same for `SKC` in an `AUTO` report. `SKC` by a person: `No cloud reported`.
- `CAVOK`: below 5,000 ft only. `NSC`: no significant cloud. `NCD`: none detected, automatic station.
- No code, two codes, a code beside a layer, `VV` or `//////`: no line. None either when the
  remarks name a cloud or a layer (Mexico: `SKC` with `RMK ISOL CI`), when the header is not that of the station shown, or
  when a second report header follows. The trend is not read. The sun wording of the heat line does
  not use this line.

**`include_fire_weather`**

- NOAA's published indices in the US; a Fosberg index computed here on the Open-Meteo and METAR paths.
- *US Drought Monitor line*, on every path, for a point in a US county: Census.gov county lookup at 4 dp, then USDM by
  county code only. County-level shares of the weekly map, each category ≥ 1 %, worst first, or the D1–D4 total when
  spread thin, and the four-week change. Garnish, 12 s wait, not in the summary.
- *CPC drought outlook line* below it: the monthly and seasonal map at the point, each worded as a forecast with its own
  dates, in CPC's legend words. Only `outlook` is read, never a `fid_*` flag. Asked only after Census names a county.
  Two map requests at 2 dp, 30 s cap, a circuit breaker for each map. A gap, a failure, an old map or one with no answer
  5 s after the start reads "not available here", never "No drought". No line without a drought word on either map.
  Garnish, 6 s wait, not in the summary.

**Mountain Snowpack (SNOTEL)**: garnish section on every path.

- The nearest active USDA NRCS site within 25 km (box: western US and Alaska). The site list is fetched whole, the data
  by station triplet only. 20 s wait.
- Latest snow water equivalent with percent of median, snow depth, median peak and the median date the snow is gone,
  labelled as the site's measurement. Shown only when there is snow or a median of snow.

**Measured in Singapore (NEA)**: garnish section, last in the answer, on the Open-Meteo and METAR paths.

- WBGT with NEA's own level word (no band of ours), 5-minute rain, air temperature and humidity, each from the nearest
  station with a value within 10 km and at most 60 min old.
- Four national data.gov.sg files, no coordinate sent, 5 s cap each, 6 s wait. Country `sg`, looked up only after a
  reading exists. A failed file drops its one line.
- The estimated heat line above stays unchanged.

**Measured nearby (Environment Canada)**: garnish section, last in the answer, on the Open-Meteo and METAR paths.

- Temperature, humidity, 10-minute wind and gust, and last-hour precipitation from one station: the nearest within 25 km
  whose newest hourly report has a usable temperature and is at most 90 min old. With distance, elevation and age.
- One SWOB request for a box around the 2 dp point, 5 s cap, 6 s wait. Country `ca`, looked up only after a reading
  exists.
- Only ECCC's own `MSC` stations, some of them at airports. A value needs quality flag 100.

**Measured nearby, Europe and Greenland**: garnish section, last in the answer, on the Open-Meteo path only. Finland
(FMI), Denmark, Greenland and the Faroe Islands (DMI), Austria (GeoSphere Austria), Sweden (SMHI), Switzerland
(MeteoSwiss), Germany (DWD), Slovenia (ARSO), Czechia (CHMI), Latvia (LVĢMC), Belgium (RMI), the Netherlands (KNMI),
Norway with Svalbard (MET Norway), and South Tyrol and Trentino in Italy (each its province).

- One station: the nearest within 25 km, within 200 m of the elevation in the main answer, and within 25 °C of its
  temperature. The last is a project limit against a broken sensor: compared unrounded in °C, off when the main answer
  has no temperature, one info line when it changes the choice.
- At most 60 min old; Sweden, Germany, Czechia, Latvia and Norway 90. The age is tested again after the last wait.
  Values are raw.
- Temperature, humidity, 10-minute wind and gust, and precipitation with its own period, named by its end. The note has
  a clause when the amount is 0. No gust from SMHI and DWD.
- In Germany, Slovenia, Czechia, the Netherlands, Norway and Trentino, a station that the 25 °C rule refuses brings in the
  second one, never a third.
- 6 s wait, counted from the main answer. The country is looked up only after a station qualifies. Where boxes overlap,
  a point with no country code is looked up first, and only that country's provider is asked. A late station list starts
  no request for readings.
- FMI and DMI get a box around the 2 dp point, 5 s cap. The others get no user coordinate.

What is particular to one provider (its requests, caps, quality marks and refusals) stands in the rows of its two
modules: `grep -n '<name>.ts' docs/ARCHITECTURE.md` with `fmiObservations`, `dmiObservations`, `geosphereObservations`,
`smhiCurrent`, `meteoSwissCurrent`, `dwdObservations`, `arsoObservations`, `chmiObservations`, `lvgmcObservations`,
`rmiObservations`, `meteoGateObservations` (KNMI and MET Norway), `southTyrolObservations` or `trentinoObservations`. The
limits and the choice are in `measuredNearby.ts`. Easy to break:

- GeoSphere Austria's one national request has a 30 s cap and is never repeated by the seam, so an answer after the wait
  fills the cache for the next call.
- SMHI's other four lists are asked for only when a station within 25 km has a current temperature.
- DWD's precipitation indicator 1 beside an amount that prints as 0 is said in the line.
- ARSO's national file serves as the station list only: the publisher serves a part of it while it rewrites it. A list
  under 80 stations is refused. What a list lacks, or a failed list, comes from the committed `src/data/arsoStations.ts`,
  and such a station whose file gives no reading is not asked again for an hour. Readings always come from the station's
  own file. A station that reports every 30 minutes gives no wind
  and no rain. Its credit `Vir: Agencija Republike Slovenije za okolje` is exact.
- LVĢMC's wind is an hourly mean and is labelled so. RMI's values are not validated, and the text says so. The query for
  RMI's values always has a time filter.
- KNMI and MET Norway give no wind, because the hub states no period, and there is no rain in the Netherlands. The Dutch
  temperature is `PT1M`, never `PT0S`, which is measured near the grass. Heights come from a terrain model, and the text
  says so.
- **One Italian province for each place.** South Tyrol and Trentino share the code `it`, so `measuredProvidersAt` leaves
  one where both boxes hold the point: Trentino inside its outline (`avalanchePlaceAt`), South Tyrol everywhere else and
  on the common edge. When that one has nothing or fails, the other is not asked.
- South Tyrol: code `it` in two boxes, so places in Belluno and Lombardy near its stations get it too. The
  stations are those of the province's own service, and the heading and credit name the province. Temperature and
  humidity only, because no period is stated for wind and rain. Two reads of the whole province, no coordinate sent. A
  stamp counts only when its `CET` or `CEST` is the one in force at that instant. The values are raw, and the text says
  so. The newest row decides, usable or not, so an older value never comes back. A station list under 100 stations or an
  answer under 50 temperatures is refused, and a list under 220 is held for 10 minutes only.
- Trentino (Meteotrentino): the list, then the values of one station, two at most, because the methods for all stations
  need a key. Temperature and humidity only: the values are "aggregated by 15 minutes", and nothing says how, nor what
  `wind10m` means. A stamp counts only when its offset is the one in force at that instant. The newest row decides, usable,
  damaged or not. A document with empty lists is "no reading": a silent station and an unknown number look the same. A
  temperature list with anything but rows is a failure, never "no reading". Only stations with an empty `enddate` count. A list
  under 60 is refused, and one under 105 is held for 10 minutes only. The values are raw, and the text says so.

**Station reports in 50 more countries (WIS2)**: the same garnish section, on the Open-Meteo path only. The country
table is in `src/utils/wis2Observations.ts`.

- The latest SYNOP report of one station from ECCC's Global Replay: one request with a box around the 2 dp point, 5 s
  cap, 6 s wait, a circuit breaker of its own. Core data only.
- The report must match the hash in its message, because BUFR has no check of its own.
- The publisher must be the resolved country (a positive test). Niue and Tokelau have centres of their own
  (`nu-metservice`, `tk-metservice`), so New Zealand's reports never stand for theirs, nor theirs for New Zealand's.
- At most 120 min old, within 25 km, 200 m and 25 °C.
- Humidity or dew point as sent, wind only as a 10-minute mean, no rain.
- A known other country, the open sea, and the US, Canadian and Singapore boxes make no request. A point with no country
  code, in a country outside the table, costs one request and, except in a border strip, no lookup.
- It shares one country lookup with the measured section above for each answer, a failed one included.

**Airport report below model values**: garnish section, last in the answer, on the Open-Meteo path only. The main report is
never an airport's unless the caller asks with `source: "metar"`.

- The newest METAR of the nearest airport within 25 km, 200 m and 25 °C (the limits and the choice of `measuredNearby.ts`), at
  most 90 min old. A station's older report never stands in for its newest one, also when that one is damaged: its station and
  time stay through the choice. A row with no well-formed code (four capitals or digits) or no time could be the newest of any
  station, so then there is no section; such a list is not cached and counts as a failure for the breaker. Only such a code is
  printed. Newest rows of one time that differ in what is shown, or of which one lacks what the choice needs, silence the station.
- The time of the report is in the zone of the main report's clock, not in one looked up again, and by the rules in force at that
  time, also on a Node with older zone data (`presentZone`).
- A wind of speed 0 gets no direction (direction 0 and no gust is calm). A gust prints only when it is above the wind, also as
  printed.
- **Only when Singapore, Canada, the measured section and WIS2 all print nothing.** One of them with text ends this one at once,
  and its answer stays byte-identical. When that text passes its age limit while the answer waits for something else, an
  airport report that came within its own wait takes its place. Nobody waits for it. Known limit: where the request starts only
  after the others gave nothing, there is no report then, and no section.
- Not asked: in the box of the US when the country is the US, Puerto Rico or not known, also with `source: "openmeteo"`, and at
  open sea with no known country. The other four US territories have model answers and get it.
- One request to aviationweather.gov, two at the date line, one after the other: a box of 26 km around the 2 dp point, 5 s cap (the client's own timeout when shorter), no retry, 10 min
  cache, no country lookup. Calls for one box at the same time share its request. It starts beside the main request. Where a country in `measuredNearby.ts` has a network of its own,
  where Canada or Singapore is asked, and where NOAA is tried first, it starts only after they gave nothing.
- 2 s wait, from the arrival of the main answer (not after the normals) or the end of the sections that the request waited for
  (Canada and Singapore too), and never beyond 6 s after the main answer. The clock decides as well as the timer: a report read after the wait is not shown.
- One log line for an omission, without the place. After an expired wait it comes when the request ends.
- A circuit breaker for this use alone. `source: "metar"` and `get_aviation_weather` never meet it. It reads the request's own error
  (`classifySourceFailure`): a refusal by a proxy and a caller with no time left say nothing about the source.
- Whole degrees print without a decimal, and the note says that they are rounded. Humidity is not computed. Present weather
  only when the report names some; nothing may say "dry" or "no rain". No country is claimed: the station's name has it.

### Details of the get_current_conditions answer

- **NOAA to Open-Meteo**: a note says whether NOAA does not cover the point, or could not give its observations after
  the point resolved. A rate limit, a 5xx or a network failure of NOAA is an error, not a fallback.
- **The US station line** has the name, the code, the distance and the height, each only when the NWS station list gives it.
  A report that names another station than the one asked, in either of its two fields, has what it names itself, here
  and in the note beside a substitute. When its two fields differ, no station is named.
- **A station much higher or lower than the point** (over 200 m, `MEASURED_ELEVATION_DIFFERENCE_M`, the limit at which the
  measured sections refuse a station) has the point's height beside its own, `about`, because it is that of the forecast
  cell. It is read only from NWS answers in the cache (`getKnownElevationM`), never by a request, so a first call without
  a forecast or fire weather has no note. Every height that the cache holds for the cell is read, and there is no note
  when two differ by more than 1 m, or when the cache is off.
  The summary never has it. No note says nothing about the heights, and no value is corrected.
- **Another US station**: when the nearest one has no usable report, the next is named with distance and elevation. Only
  a report of the last 6 hours with a temperature is used.
- **METAR**: `stale` from 90 minutes, not used after 6 hours. The usual requests give reports of about the last hour
  only (measured 2026-12-31). When they give no station, one more search, with `hours=6`, the box of 250 km and no
  retry, looks for a station that reports less often; the newest report of each counts. It is one request, or two
  halves at the date line. A station that it finds then gets its normal and its records as any station does, with the
  requests that these need. The answer says that no station within 250 km has reported in the last 6 hours only when
  that list was read whole. When it failed or had an unreadable row, it says `has a recent report`. When any list had
  400 rows, the most that the source sends, a station can be missing: no station is called the nearest, and the answer
  never says that there is none. Of two halves at the date line, one that fails does not cost the report of the other,
  and the search then counts as not complete. A fresh report within 100 km goes before an older one from a nearer
  station. Absent groups are left out (gusts are in about 14 % of reports, present weather in about 8 %). `10+` keeps
  its plus sign. A layer with a height and no cover reads `cover not given`.
- **NOAA precipitation**: an amount that NWS marks as rejected or questionable is not shown. `trace` is under 0.127 mm.
- **Fire weather index**: computed from the humidity as printed and the station's unrounded temperature and wind, so it
  is the same in every unit. A missing input is named in one line.
- **Thermal stress**
  - Wind chill: North American index (NWS and Environment Canada, 2001), for 50 °F or less and 3 mph or more. The
    frostbite times are adapted from Environment Canada for the most sensitive people. The WBGT bands follow the flag
    categories. Both are project heuristics.
  - A wind chill that the station publishes drives the band. Else it is computed, never taken from
    `apparent_temperature`. Under 3 mph the air temperature is used and named so. Wind that was not reported is never
    "calm": the line says that the time can be shorter.
  - Night (`is_day`, or the Sun below the horizon at the observation) and overcast (`OVC`, `OVX`, or 94 % of cloud)
    change the caveat of the heat line only, never its band.
  - A missing input omits the line.
- **Visibility words** follow the figure in the unit that is printed, but see *Visibility word* above.
- **US Drought Monitor line**: the unit is called by its kind (county, parish, borough, planning region, municipality,
  census area, city, municipio, else area). Shares are rounded one by one. A point just across the border sends the
  Census lookup and gets no line. A map row whose `none` and D0 shares do not add up to 100 % (0.5 tolerance) is
  refused.
- **Drought outlook**: the coordinates go to NOAA's map service at 2 dp, one request for each map, only after Census.gov
  has named a US county.
- **Mountain snowpack**: NRCS gets the site's id alone. No section when the site has no snow and no median of snow. A
  median of 0, or none, is stated.
- **Canadian station**: dew point and sea-level pressure are left out, because they have no quality mark of the kind
  that the section needs.
- **Europe and Greenland**: for the Netherlands and Norway the elevation comes from Open-Meteo's terrain model, and the
  line says so. There the ten nearest stations with a temperature in the last three hours are looked at. Norway's list
  has road stations. They have no wind line there, because MeteoGate does not say what time the wind covers. LVĢMC's
  readings can be incomplete for some minutes while they are written.
- **50 more countries**: names from Chile lose their accented letters (`Jard?n Bot?nic`). Raw coordinates cost at most
  one country lookup, and none at open sea.

## get_alerts

In TOOLS.md: `### 3. get_alerts`. In [COVERAGE.md](./COVERAGE.md): `## Weather alerts`.

Contract throughout. Alerts are routed by country, and each source below says when a ✅ is allowed. **No change may add
or widen a ✅, or hide a warning that is shown today.** The text is verbatim in the publisher's language unless a line
says otherwise. Everything here that `get_alerts` shows, the summary shows too.

**US (NWS) times**: Updated, Effective, Expires, Onset and Ends are formatted by the server in the zone of the place and
follow its 12-hour or 24-hour setting. `expires` is the end of the message and `ends` the end of the hazard (NWS API), so
`Expires` says so when `ends` is later; not on a cancellation or a test, or when one of the two cannot be read. The tool has no clock parameter, and the summary passes the clock of its call. No
decision reads the formatted text. NWS's own prose stays as published.

**Warnings that begin later**: behind the count of the headline, `(N of them begin later)` (`beginLaterClause`). The count,
the order, the blocks and every ✅ stay as they are, and only the line of the server has it. Only for sources whose start is
certain: NWS `onset` (not on a cancellation or a test), MeteoAlarm `onset` (not on a message with a second part), and the
interval of MET Norway's own list. A start that is missing or has no offset is not counted, and neither is
one whose own end (NWS `ends`, never `expires`) is not after it, so the number can be too low, never too high by it. Not for the national CAP feeds (some label their times wrongly, which could make a warning in force
look like a later one), Canada, Japan, Malaysia and Google, whose lists give no certain start.

**Other times that the server formats** follow the same setting, through `clockText`: Google's (moved to the offset of the
alert; with no usable offset the time stays as published, and a value that is not text is `not clear`), the update time of an ECCC marine zone (UTC), and the validity
and publication of the avalanche bulletins of SLF, Austria and Italy. The clock is a required argument on the way, so a
caller cannot forget it. All other times print as published (`formatPublishedTime`), in both settings.

**On every CAP source** (the national feeds and MeteoAlarm)

- An expiry that names no certain moment never ends a warning.
- On the national feeds, a warning with an unreadable `status` counts as not loaded while it would be in force. So does
  a message marked `AllClear` that names no earlier message. One that names an earlier message is an end: hidden, not
  counted.

**Messages marked Test, Exercise, System or Draft, on the national feeds** (`testMessagesInForce`, `testMessagesLine`)

- Never listed, in no count of warnings, and they end no real warning. What real warnings do is the same with and without
  the test line: it reads a field of its own (`furtherTexts`).
- One that would be in force now if it were real is named in one line: how many, marked as what, and three headlines at
  most. Any answer with the line has no ✅. Reason: IMHPA sent a real three-day warning as `Test` (September 2026).
- Same line at each `detail` and in `get_weather_summary`. Each language edition's message counts on its own, and the
  line says so.
- Not named: one whose texts have all ended, a `Cancel`, an `AllClear` that names an earlier message, one that a later
  message ended (a real one or a test), one that a real warning in force repeats in text, colour, area and drawing, and one with
  a whole drawing that is not within 5 km of the point. In Mexico the drawing leaves none out, because the drawings
  there are only parts.
- What is not known for certain leaves it named, for the whole country where that is the area: a drawing with a part that
  cannot be read (on the real side of a repeat too), a further text in force, or a translation with another end or
  drawing. An end that is not after the time of issue is none for 24 hours, on every feed.
- Only a message that was certainly sent later ends a test. A test marked `AllClear` is an end only when it names a message
  that was certainly sent before it.
- One whose texts are all empty is named without a headline and ends no other test. An empty text beside another one is an
  unclear text. One with no `info` at all, or no identifier, counts as not loaded, as any such message does. The further
  texts of one past the 200 that a read judges also count so (`countOtherBlocks`); none of these answers has a ✅.
- With a feed for each language, the tests of all feeds are judged at one moment, after the last feed is read.
- There is no rule for routine tests: in the saved documents of 2026 no feed has one always in force.
- No request is made for one: a linked area file (India) is not fetched, so there it is named for the whole country.
- MeteoAlarm, NWS, ECCC and JMA are not changed by this.

**`By hazard` line (`summary` only)**: MeteoAlarm, MET Norway (each group, those of uncertain area and elsewhere
too), national CAP, Canada and Japan

- The names of the listed warnings with counts, ten at most, then `others: N`. An entry with no name is `not named`.
- The caller gives the most severe first, so `others` never hides a severe one (Canada: the full colour rank, Red,
  Orange, none or unknown, Yellow; the type only on ties).
- Names are grouped complete and cut after 80 characters for printing. A name must not format or imitate anything outside
  itself: Markdown marks, `|` and entities are replaced by look-alikes, `*` and check marks are left out; ordinary names
  stay as published.
- The line is never in the private note, so it has no say in the summary's choice between tries. It changes no count,
  note or ✅.

**`By colour` line of a national feed (`summary` only)**: below the severities of a group, when the publisher's own colour of
one of its warnings is orange or red; one with no colour is `Unknown`.

**Start and end of the gravest (`summary` only)**: one line each for the highest levels at the point (`gravestWarnings`)

- Level: red; `Extreme` or `Severe` only where the source gives no colour known here (`isHighestLevel`). Three lines at
  most for each source, because each has its own part of the answer and its own credit: those drawn over the point first,
  then `…and N more Red`. Lines that print the same share one.
- *A national feed with a colour of its own* (`colourParameter`, New Zealand) has a list above that one for its red and
  orange warnings (`gravestOfOwnColour`): three lines at most, red first, then by severity, with the headline (the event when
  it has no letter or digit) and `not given` for a missing time, also when there is none at all. A severity above the
  colour is named: `Orange (Extreme)`. None of them stands again below. The list by severity never loses a warning to
  it, and its count of the rest has those without such a colour. `…and N more Orange` leaves out what has a line below; it has the words of the lines, so
  `Orange (Extreme)` is counted apart.
- Point: MeteoAlarm's and NVE's groups for the point (one beside it or of uncertain area says so), MET Norway's warnings
  for the point, the warnings matched to the location on the national feeds, Canada's alerts whose area holds the point, Google's.
  Never for a warning matched to the country alone, nor for MET Norway's group of uncertain area.
- Labels, times and clock are those of `standard`. Times corrected for Argentina say so above the lines and in the credit;
  Brazil's corrected issue time is not on the line. With no real time on any of them there is no line;
  an explanation (`not given, so …`) is none. A time that cannot be read is `not clear`, never the published text.
- **The lines never cost the answer anything.** The level is chosen before anything is formatted, and a fault while they are
  made means no lines: every count and every other warning stands.
- NWS and Malaysia show the times already. Japan's bulletin and England's flood list give no start or end.
- Like `By hazard` it is never in the private note, and it changes no count, note or ✅.

**No coverage**: every answer that says a place is not covered (no source, an overseas place after its own service's
link, Google's not-covered answer, a point that NWS refuses) links the World Meteorological Organization's map of warnings
and says that an empty map is not an all-clear. An answer for which a source was read never has the link. The server never
asks that site.

The answer for a place with no source does not list the covered countries. It has one line with a link to the table in
[COVERAGE.md](./COVERAGE.md#countries-with-official-warnings), so **a new country needs its row there**, and a test compares
the table with the routing. "This is not an all-clear", the official service of an overseas place and the map stand above that
line. After a failed country lookup the answer says to ask again, because the point may be in a covered country.

**NOAA (US)**

- An out-of-bounds refusal by NWS after a failed country lookup asks the keyed Google fallback; otherwise it is a
  not-covered answer.
- A message with the status `Test`, `Exercise`, `System` or `Draft` and no operational VTEC code is never left out. It
  is marked as not real, listed last and counted apart, and a list with only such messages gets no ✅. An absent or
  unreadable status counts as real.

**MSC GeoMet / ECCC (Canada)**

- An ECCC marine warnings section for each marine zone within 10 km. It is also appended, with its own credit, to the
  NOAA, Google or not-covered answer of a point with no country inside 41–84° N, 141–52° W, and the lines that would
  contradict it are reworded.
- The ✅ covers public alerts only. A failed marine read is a stated line, not `isError`.
- A list over the display limit is sorted by type, ECCC's colour, the zone of the point, then time. The alerts that type
  and time alone put within the limit follow with their text. Free places, up to twice the limit, go to those more
  severe than the mildest one shown. The line for the rest and `summary` count the colours.
- GeoMet is asked for a box of 0.25° around the point: a filter, not a match. `geoMetCountLine` counts the alerts for the
  point apart from the others. An alert counts as one for the point when its outline holds the point, has its edge within
  0.5 km, or is missing or damaged (a ring that is not closed, has no area or has an unusable point). None for the point
  has no ✅ and speaks only of the alerts found.
- **What is printed** (`arrangeGeoMetAlerts`): every alert whose outline holds the point, above the display limit too,
  first. The places of the limit are given out as they were before the event end counted. The alerts that are kept only
  for their event, and those that count by a doubtful outline, have as many places of their own. So none takes the place
  of another (G477). At `summary` the line of hazards and the lines of the gravest follow the same rule, and
  `Message ended, event goes on:` stands above the gravest of those kept for their event.
- An alert goes by time only when its message (`expiration_datetime`) and its event (`event_end_datetime`) are both past.
  Both are read by `capInstantMs`: a time that is damaged or has no zone keeps the alert. Where no event end is given, the
  message decides. `ended` goes at once.

**EUMETNET MeteoAlarm (38 European countries)**

- Entries that the publisher marks green are not listed or counted. Nor is an `AllClear` entry that names an earlier
  message and ends no later than its own `sent`. One line states how many. Any other `AllClear` entry is a warning,
  because Iceland marks all of its warnings so.
- An entry with a warning but no identifier, or with an unreadable CAP `status`, is counted in a not-an-all-clear line
  and takes the ✅ away.
- `headline` and `areaDesc` can hold one `&amp;` too many. `decodeDoubledAmpersand` (`src/utils/upstreamText.ts`) undoes
  exactly one, in one pass, only in those two fields, before `singleLineText`. Never run a general entity decoder there:
  it could write `<`, a backtick or a line break.
- *A list that is matched to the whole country* and is over the display limit: below the line on the rest, one line names
  the areas of the gravest warnings not shown (`gravestNotShownLine`), those of the highest level among them by the
  order of the list. 40 names and 1,000 characters at most, the rest counted. It says that they are in force or still to
  come, and how to see them. It changes no order, count or limit. Not at `summary`, which has the next line, and not in the
  countries with `nearKm`.
- *At `summary`*: one line on the red warnings of the list for the whole country, or on the orange ones when none is red
  (`gravestColourLine`). Where the warnings are grouped by the point (`pointGroups`) it speaks only of the group for the
  point, those beside it and those of uncertain area included. It says `for your point` only when all that it names are drawn
  over it, else `listed for your point` with the number drawn over it, within 5 km and not over it, and with no usable
  area, which may apply (by the same `areaNotes` as the blocks). With no red or orange one there, no line. It has their number, their areas with the limits above (`boundedAreas`), and the first and last onset and expiry.
  These times are for all of them together, not for one area. Only a time with a zone can be the first or the last. One
  without a zone, and one that is missing or cannot be read, is counted, never printed. By the colour alone, so none for a warning with no colour. It is never in the private note and changes no
  count, note or ✅.
- *Circle*: that of the severity, or of a red or orange colour when that is the stronger one (`strongerSeverity`); Germany
  sends red as `Severe`. Never milder than the severity. Yellow does not raise it: `Minor` with yellow stays 🔵.
- *Equal warnings are listed and counted once*, the one issued last (`newestOfEqual`; Austria can send two messages for one
  district in one version, and its next `Update` seems to name only one of them; Bosnia
  sends one again with no reference; so each stays in
  force). Equal is every field that an answer prints or that decides place, order, colour or count, and the `sender`; only
  the time of issue may differ. Anything else keeps them apart, and no identifier or reference is read for it. The
  lifecycle, the match with the lists of MET Norway and NVE, the choice between two tries and the block on what only
  another try had (`withOtherReads`) still have each message, so that block can name such a copy. Entries marked green are
  counted as published.
- An event with no hazard in it (a code, `no text`, only the colour) is replaced in the heading by the warning's own
  `awareness_type` word.
- *The Netherlands* is read from the short Atom list and its CAP documents, because its JSON feed is 38 MB. That list
  leaves out warnings that start after tomorrow or have no end time, so a Dutch answer says so and never has a ✅. An
  unread document is counted. A list that fails or is over 3 h old is an error that names the KNMI pages. There is no
  fallback.
- *Any other country* reads its short list only when its JSON feed ends in a timeout or an oversize. The list is asked
  20 s after the feed and waited for at most 20 s, with the same note and never a ✅ (`listUpdated`). The full feed
  always wins when it arrives. Any other error stands. The list's requests stop with the last answer that waits for it.
- *Every short list*: at most 1,000 documents. The extreme ones are read first, then the others, the most severe first, in
  turn with those of unknown or missing severity, so that neither kind can block the other and the limit or the clock
  leaves out mild ones. Each one left out is counted as unread. The order of the answer does not depend on the order of
  reading.
- *Sweden, Switzerland, the United Kingdom, Estonia and Latvia*: warnings drawn over the point or within 5 km
  (`nearKm`), and those with no whole outline, come first, then all others, each group with the full display limit. Here
  and in Norway, those over the point, those that may apply and those beside it each have that limit too. This never
  gives a ✅.
- *Malta* never gets a ✅: no list with a warning was ever seen.
- Every error says it is not an all-clear and where to look. Every answer has MeteoAlarm's link and notice. `summary`
  has the times of issue.

**Norway, Svalbard and Jan Mayen**

- *Svalbard, Jan Mayen and the sea around them* (`no`, `sj` or no country) read MET Norway's own MetAlerts list alone,
  matched by its drawn areas, before MeteoAlarm, and never Google. Never a ✅.
  - One line for a warning around the place. A count of its own at every `detail` for one with no usable outline; an
    outline that encloses no area counts as not usable.
  - Cancelled (green) and test messages are named apart. A `Cancel` that is not green is still a warning, with a mark.
  - A list cut at 5,000 entries never reads "none found". A list over 3 h old or of unknown age is named as such. A
    failed list is an error result.
- *Mainland*: the MeteoAlarm warnings drawn over the point or within 5 km come first, with those of no usable outline,
  then all others.
  - MET Norway's list is read beside it (10 s) for the warnings that MeteoAlarm lacks, by identifier, with the same 5
    km.
  - The ✅ needs both lists. A failed, cut or old second list is one stated line, not `isError`.
- *Landslide warnings (NVE)*, mainland: NVE's own CAP messages, which MeteoAlarm's list lacks. Those over the point or
  within 5 km are blocks, all others lines. Matched here, no coordinate sent; asked from yesterday, because a warning
  runs to 06:59. Contract, 10 s wait: a failed list or document is a stated line, not `isError`. A warning anywhere on
  the mainland, or a failure, takes the ✅ away. A duplicate in MeteoAlarm's list is marked, never removed.
- *Avalanche danger (NVE)*, mainland and Svalbard: the published level per day (today and two more) for the region that
  holds the point. The region is found here, so NVE gets a region number and dates, never a coordinate.
  - Each problem has its slope directions and heights at `standard` and `full`, decoded from NVE's codes (metres, with
    feet by the server's distance unit). An unknown, contradictory or unconfirmed code (3) reads "not given here" and
    never drops the problem.
  - Contract, 10 s wait. No rating, not rated daily, outside all regions and not read are four different texts, each
    "not an all-clear". Level 0 is never shown as a level. A failure is a stated line, not `isError`.
  - A published level (level 1 too), or any day that could not be read, takes the mainland ✅ away. Nothing there adds
    one.
- *When MeteoAlarm itself fails*, NVE's flood warnings are read too (`## Flood warnings (NVE)`, the landslide service
  with `hazard: 'flood'`, never asked otherwise, 10 s from the failure). A warning in force on or near the mainland in
  MET Norway's list, or a flood or landslide warning of NVE anywhere in Norway, makes an answer: not `isError`, never a
  ✅, with the failure first. With none, the error stands.

**Avalanche danger (SLF)**, Switzerland

- SLF's published level, or two for one day with the higher first, for the warning region that holds the point, with its
  validity in Swiss time and SLF's own sentence on slopes and heights. One national CAAML file, no coordinate sent.
  Contract, 10 s wait beside MeteoAlarm, no retry.
- No level for the region, no bulletin in force, outside all regions, "no snow" / "no rating", and not read are five
  different texts, each "not an all-clear".
- A bulletin that is over or not begun by the clock is a stated line in every state that has a validity, never "in
  force".
- A broken outline of any region makes every place without a level "not read". With two levels of which one cannot be
  read, or on an edge beside a region that cannot be read, the top line says so too.
- A failure is a stated line, not `isError`. A published level (level 1 too) or a failure takes the ✅ away. Nothing
  there adds one. A MeteoAlarm failure still fails the call.

**Avalanche danger**, Austria and the Italian Alps

- From the state's own service: Tyrol, Carinthia, Salzburg, Styria, Upper and Lower Austria; in Italy South Tyrol,
  Trentino and AINEVA's Piedmont, Aosta Valley, Lombardy, Veneto and Friuli Venezia Giulia. Vorarlberg is not read, and
  the answer says so.
- Every published level, the highest first, with height and time of day, for the region that holds the point, found in
  committed EAWS outlines. One file per service, two on an edge, no coordinate sent. Contract, 6 s wait beside
  MeteoAlarm, no retry.
- Of two regions with the same highest level, the one that covers more metres is shown and a line names the other. On an
  edge the level in force goes first, and a higher one that is over or not begun is named beside it, in the top line
  too. Of two bulletins for one region the more cautious is shown, and a line gives the other.
- No level for the region, bulletin not begun or over (shown for 48 h with a line), outside all regions, "no snow" / "no
  rating", not read, and Vorarlberg are different texts, each "not an all-clear". A file not read whole, or one that
  names a region the outlines lack, makes an unlisted region "not read".
- A published level (level 1 too), a failure, Vorarlberg, or a bulletin not in force (not begun, or ended less than 14
  days ago) takes the ✅ away. Nothing there adds one. A MeteoAlarm failure still fails the call.
- *AINEVA in the evening.* Its files are valid from midnight to midnight. When the latest file has not begun, today's
  dated file is read too (3 s cap). Today's level is the answer, and the next bulletin's level, chosen apart over all
  regions of the place, is one line. Today's file not read is a stated line and takes the ✅ away; so does a next
  bulletin that has a level or cannot be read.
- *Italy.* A point in no outline takes the regions within 0.5 km, with a line that says so. Elsewhere in Italy, Marche
  included, one line says that no service is read there and names Meteomont, and the ✅ stays.

**Environment Agency flood warnings**, a point in Great Britain, below the MeteoAlarm answer: warnings and alerts in
force for flood areas within 1 km (England only, as matched by the Agency, times as published). A failed fetch is one
not-an-all-clear line, not an error result. A MeteoAlarm failure still fails the call.

**National CAP feeds matched by the drawn area** (India, Indonesia, Mexico, Brazil, Argentina, Thailand, Colombia, Saudi
Arabia, New Zealand)

- A warning drawn within 5 km is listed in a block of its own and takes the ✅ away.
- When only country-level warnings are listed (their drawing is missing or not whole), a line above them counts the other
  warnings in force, which are drawn elsewhere, and says that this is not an all-clear. At every `detail`. Each is counted
  once; those that could not be read keep their own line. Not in Mexico, which lists them.
- *India*: the drawing is in a separate file for each alert. When that file fails, the warning is listed at country
  level. A drawing over 2 MB, up to 12 MB, is read last, 12 s at most, never while a listed document is missing, and
  only places a warning over the point: when it does not cover it, the warning stays listed at country level and a line
  says so. A file with a damaged or misplaced shape never leaves its warning out: that warning is always printed and
  takes no place in the limit (`isReread`).
- *Mexico*: Spanish. A point outside every drawing gets no ✅ while a warning is in force. The others are listed one line
  each (event, severity, states as published), because SMN draws only parts of the states it names.
- *New Zealand*: MetService sends its orange warnings as `Moderate` and its red ones as `Severe`. The circle takes its
  `ColourCode` (exactly `Yellow`, `Orange` or `Red`) when that is stronger than the circle of the severity, never a milder
  one. Equal copies of one warning keep the highest colour among them, in a summary also when they were read at different tries. The severity line, the order and the
  counts by severity stay as published; `summary` also counts the colours and has lines for orange and red.
- *Brazil*: Portuguese. *Argentina*: Spanish. *Thailand*: TMD's English feed. *Colombia, Saudi Arabia, New Zealand*: the
  English or first info variant.

**National CAP feeds at country level** (Philippines PH, Solomon Islands SB, Turks and Caicos TC, Botswana BW, Belize
BZ, Madagascar MG, Nigeria NG, Costa Rica CR, Ecuador EC, Panama PA, Paraguay PY, Libya LY, Qatar QA, Bahrain BH,
Tanzania TZ, Cameroon CM, Egypt EG, Dominican Republic DO, Algeria DZ)

- Always at country level, with an explicit note. Their drawn areas leave out places that their warnings name (those of
  LY, TZ, CM and EG were not measured, so not trusted). No polygon is read, and a ✅ means no warning in force in the
  whole country.

| Rule | Countries | Why |
|------|-----------|-----|
| Never a ✅ (`withholdAllClear`): a fully read, empty list prints the reason and says it is not an all-clear | PH, SB, CM, EG, DZ, DO | PH: only flood advisories and cyclone warnings were seen in its list. SB: the service does not put every warning into its feed (4 of 9 missing on 2027-01-01, one of them in force). CM ends some warnings hours before their own text does. EG sends few warnings through the feed. DZ: its list could not be compared with the service's own map. DO: its index holds only recent messages, 50 at most, almost all about floods and rain |
| The same two rules (`withholdAllClear`, `scopeEmptyAnswerToFeed`) | CR | IMN leaves warnings out of its feed or sends them hours later (December 2026: on eight days its warning was not there that day, and after that of 30 December the feed had nothing for about 23 hours). At Isla del Coco the reason of the place comes first |
| The same two rules | MG | Météo Madagascar has a separate alert system for cyclones, and the feed held no message from 31 January to 21 April 2026, when Gezani struck (10 February). Strong, not proven: no dated warning of the service from those days was read |
| The same two rules | BW | The service has left warnings out of its feed before. One case, from a press report: the floods of February 2025. The answer claims no more, and does not say that the service's site lists the warnings |
| The same two rules | PA | IMHPA sent a real warning with the status `Test` (17 to 20 September 2026): its next message calls itself the extension, and the press had the same end. 82.7 hours with no `Actual` message |
| The same two rules | TC | The advisory of 19 October 2026 runs "to 8 PM October 21st" and ended in the feed on 19 October at 20:00, in all three languages. One case in 88 messages |
| The same two rules | BZ | Renewals often come after the end: 88 gaps of 5 minutes to 2.5 hours in 2026. One message of such a run was marked `Test` (10 November) |
| The same two rules | BH | 42 messages in each language since January 2025 have the status `Test` and the text of a usual warning. Proven from the feed; the service's own page of those days was not seen |
| The same two rules | QA | Likely, not proven: headlines of 17 and 18 March, 6 May and 9 July 2026 name warnings of wind and sea; the feed had nothing in either language on those days. The articles were not read |
| The same two rules | TZ | Likely, not proven: search results on press articles name advisories of heavy rain for 25 to 30 December 2026; the newest message in either feed was of 12 December |
| The same two rules | LY | Likely, not proven: a full text on wind and waves was sent twice on 29 November 2026 as `Test`, never as `Actual`. Nothing outside the feed confirms it |
| The same two rules | Thailand (matched by the drawn area) | Likely, not proven: all 40 saved messages are about heavy rain. The press named a sea warning for 26 to 29 December 2026; the list of those days was not saved |
| The empty answer speaks of the publisher's feed alone (`scopeEmptyAnswerToFeed`) | PH, SB, DO, DZ | SB: "none nationwide" was false when a warning was missing |
| Warnings beyond the display limit are named by area (`nameAreasNotShown`) | DO, DZ | |
| A block that ends later in another language counts as not loaded in between (`countLongerTranslation`) | DZ, India, Colombia | DZ shows the English block of a three-language document |
| The description is printed at `standard` too | TC, BW, BZ, MG, NG, CR, EC, PA, PY, LY, QA, BH, TZ, CM, EG, DO | Their area line can be vague or wrong |
| An expiry not after the issue time counts as not loaded for 24 h, for the whole country, never a ✅. A corrected copy that does not name the first message does not end the count | NG, SB, Thailand, TZ, CM, EG, DO, DZ | |
| Spanish text | CR, EC, PA, PY, DO | A PY warning may not name its place |
| Arabic text | LY | |
| No `**Sender:**` line | TC, BH | |

- *Dominican Republic with a Google key*: both lists are asked together and shown, INDOMET first, because Google's
  coverage there is in doubt (`GOOGLE_UNCONFIRMED_COUNTRIES`). INDOMET's failure stays an error unless Google has an
  alert.
- *One feed per language*: TC (English, Haitian Creole, Spanish); QA, BH and EG (English, Arabic); TZ (English,
  Swahili); CM (French, English). None of them gives a ✅ (above). A failed one is named, and is not `isError` unless all fail.
  - In TC and BH, a translation is one headline line under its original when onset, expiry and severity agree, else an
    entry of its own.
  - In QA, TZ, CM and EG, every message is an entry of its own, because equal times there do not prove one warning.
    `matchTranslations` is set only after a replay of that publisher's history.

**JMA (Japan)**: matched to the point by class10 warning area from a committed geometry artifact, with the Japanese name
verbatim and an English gloss where known. The time of the bulletin stays as published, because the licence asks for it, and
the same moment on Japan's clock stands beside it in the 12-hour or 24-hour form; not when the stamp names no certain moment.

- **Urgent Warning** (`危険警報`, JMA's own English; Level 4, between the Level 3 Warning and the Level 5 Emergency
  Warning). VPWW53 has it in `Head/Headline/Text` and in `Body/Notice`, which lists the municipalities or `なし` (none).
  The entries keep the old names. Both texts stand verbatim in a fence above the list at every `detail`
  (`jmaBulletin.ts`). The line above them never says that it is for the point. A flood Emergency Warning in the notice
  is named in the same way. No ✅ beside either, nor beside a headline that lifts one. Where the headline
  only lifts one and the notice names none, the line does not say that one is in force. Each sentence is judged by itself,
  `解除されるまで` (until it is lifted) lifts nothing, and in doubt the level is in force. The line names the hazards in
  English only when every mark has a known one (`HAZARDS`).
- **A drill, a test or a cancellation** (`Control/Status` not `通常`, `InfoType` `取消`) is named and not used. The next
  older bulletin of the office answers, from the index already read, four bulletins at most. With none left the state is
  unknown, and the answer says when older bulletins were not checked. **With one set aside there is never a ✅**, also not from the older one, because a cancellation can mean that
  very bulletin. A bulletin with no status counts as real. A status,
  type or headline that is repeated, or one of them or the notice that holds other elements, is not absent: the warnings are shown, a line says it, and there
  is no ✅. The same word twice is that word, and every headline is printed. An old bulletin is normal (121 hours between two), so there
  is no age check.
- **Notes** (`Addition`, `Attention`) are verbatim, with English only for words that were seen (`glossJmaNote`).
- VPWW55 to VPWW61, one bulletin for each hazard since May 2026, are not read.

**MET Malaysia** (the national list on data.gov.my, no CAP)

- Country level, never a ✅, and never a word on whether a warning is for the point, because the areas stand in free
  text. An empty list is an error. Google is never asked.
- An end at midnight counts to the end of that day.
- A bulletin that is over, a termination, the cyclone status and each doubt have a line at every `detail`.
- Between two periods of one bulletin the next start is printed. When a period is over by its own time but the text
  gives a later end that is still ahead, that period is named in place of the next start. A later "until" in the text
  keeps a warning and is named.
- A bulletin counts as ended only in the one recorded form: heading, English text and any Malay text or instruction are
  the plain termination sentence of one kind for the same states, from closed lists.
- A bulletin with no text or no readable issue time is a doubt.

**Elsewhere**: the optional keyed Google Weather fallback (`GOOGLE_WEATHER_API_KEY`), or a clean not-covered message. A
point whose country is not known gets no ✅ from Google and is told that the national services were not checked. Nor does
the Dominican Republic.

### Details of the get_alerts answer

**Order and length.** The most critical first. European, Canadian and national lists show 10 (`standard`) or 25
(`full`); a Canadian list with several types or colours can show twice as many. The rest is counted, with its colours
and its highest severity when that is higher than most. The European list goes by colour, then severity, then the
earliest end.

**Text.** Description and instruction stand in a code block. In the `**By hazard:**` line, characters that format text
are printed as similar ones (`|` and a backslash as `/`, `[ ]` as `( )`, `< >` as `‹ ›`, a backtick as `'`, `_` as a
space), and `*` and check marks are left out.

**United States**

- A cancellation has ✖️ and ` — cancelled`. The count of the active list leaves it out: `N active alerts found, and K
  cancelled`. A list with only cancellations has a line of its own, no ✅. With `active_only: false` the count reads
  `N alerts found (K cancelled)`. Messages marked as tests beside them have a sentence of their own. NWS sends 500 messages at most, the newest first.
- A message marked Test, Exercise, System or Draft has its own heading in place of the severity, stands after the real
  ones and is counted apart. A status that is missing or unknown, or a VTEC code that is not a whole test code
  (hydrologic codes aside), counts as real.
- Entries that cannot be read are counted, with "not an all-clear". When none can be read there is no ✅.
- Wake Island: NWS answers the southern tip and the shore from the marine zone only, with no public zone for the land.
- After a failed country lookup every NOAA answer says that routing fell back to coordinate checks. A place in the US
  boxes is then not known to be in the US.

**Canada**

- A list that GeoMet gives only in part (five pages at most, or fewer than it counts) has no ✅. The same holds for a JMA
  bulletin with an unreadable entry for the area.
- Alert, Eureka and Sable Island never have a ✅: Environment Canada has no public forecast zone there. Nor does any
  point at 50° N or more that is 5 km or more from every public forecast zone (`ecccForecastZones.ts`). The answer gives
  the date of the server's copy of the zones.
- **Marine zones**: matched up to 10 km outside the outline (this server's limit, because the outlines are coarse), and
  the answer says so. The warnings have no times, so the zone page's last update is printed, in UTC.
  "No marine warning is in effect" needs a page of the last 24 hours (a project limit), dated at most 5 minutes ahead. One dated later has a line that says so. From an older one, or with no
  readable time, the line says only that it does not show the state now. 16 of 204 zones were older on 2027-01-01, by
  up to 4 months. `statusStatement` of the forecast is printed whenever no warning is listed, every different text. One that says
  that forecasts have ended or are unavailable (`FORECASTS_STOPPED`), for the zone or a part of it, takes that sentence
  away at any age of the page. Any other text stands below the sentence and never makes it firmer. An event is shown at any age.
  A box decides
  whether to ask; only a zone match shows a warning. A point whose known country is not Canada never reads the zones.
  With no known country the section follows the answer that the routing gave, with its own credit.

**Google fallback**: matched by the provider's polygons. HTTP 404 is no coverage and not an all-clear. A rejected key, a
spent quota, a timeout and a network error are errors, but in the Dominican Republic one line beside INDOMET's answer.
When the country is not known, or the point is in an overseas place that this server does not read, an empty list has no
✅.

**MeteoAlarm**

- What counts as a warning goes by level, response type, reference and times, never by the text. An entry with no
  awareness level, or `responseType` `None`, counts as one.
- 5 km margin: Haparanda lies 0.9 km and Chur 0.3 km outside the area of their own region, Kristiansand 0.2 km outside a
  gale warning. A warning with a missing or damaged area, or a circle, counts for the point, with an `**Area note:**`.
  In Latvia that is so for the Gulf of Riga.
- Outlines are read only for six countries (`readsOutlines`: Norway, Sweden, Switzerland, the United Kingdom,
  Estonia, Latvia). In every other country a polygon in the feed is not read, and the list stays at country level. Set
  `readsOutlines` only after a check of the feed over several months.
- The short list can lack warnings: on 2025-02-21 Norway's lacked three ice warnings, one of them for Oslo.
- An entry with no identifier cannot be used, because cancellations refer to it. It is named.

**Avalanches and landslides**

- NVE gets dates, warning numbers and region numbers, SLF and the services of Austria and Italy only a request for a
  whole file. None gets a coordinate.
- SLF publishes daily in winter; from early summer to autumn only after heavy snow.
- Austria and Italy: at an edge of two regions with the same highest level, the one that covers more metres is shown and
  the other is named. When the neighbour's bulletin has ended and had a higher level, a ⚠️ line says so.

**National CAP feeds**

- 200 alerts at most are checked (Argentina 600). When the list is longer and none of the checked ones covers the point,
  the answer says so and has no ✅. Mexico and Brazil are read through a window of 7 days before that cap.
- An index that cannot be read is an error. So is one that fails the quiet check with no warning, no unread alert and no
  cut; in a country with several feeds that feed counts as unread. Each unknown list element counts as one unread alert.
- An `Actual` cancellation removes its alert at once; a test or exercise cancellation changes nothing. An update for the
  same or an overlapping time replaces the old one. A message marked `AllClear` that names no earlier one counts as not
  loaded.
- An expiry on a date that does not exist, or with no time zone, never ends a warning. In NG, SB, Thailand, TZ, CM, EG,
  DO and DZ the ✅ is then withheld for the whole country as long as it is listed.
- The 5 km margin is measured across 180° longitude too, for an area that crosses the line or lies on its other side.
- Philippines: warnings are listed for the whole country, so Davao also gets those for Luzon.
- Thailand: a reference without the `-en` ending is also looked up with it, with the same sender and time.
- **Argentina**: SMN lets one address read 180 warnings in 10 minutes. The first answer reads some of every kind, counts
  the rest and asks for a second question in about 15 minutes; over about 360 warnings a third can be needed. No warning
  is requested for 11 minutes after a refusal. SMN labels UTC times as Argentine time; where the document proves it, the
  times are corrected and the answer and footer say so.
- **Brazil**: INMET labels the UTC issue time of its first messages as Brasília time, so it reads three hours late. The
  printed issue time is corrected only when the document is read while that time still lies more than 30 minutes ahead,
  that is in about the first two and a half hours, and the answer and footer say so. Read later, or in any other form
  than a date, a clock time to the second and `-03:00`, it is printed as published. An update is never corrected:
  INMET gives it only a date. No other time changes, and nothing is chosen, counted or ordered by the corrected one.
- **Several languages**: a translation joins its warning only on a safe match. Qatar, Tanzania, Cameroon and Egypt never
  join, because their times differ or are shared by several warnings; such an entry names its language. In Bahrain 8 of
  178 joined pairs gave another wind speed or wave height in Arabic, sometimes a stronger one.
- **Area lines that mislead**: the Turks and Caicos Islands name the whole territory, Nigeria "Some states in Nigeria",
  Qatar and Bahrain the whole country, Egypt sometimes "Most parts of Egypt". Those of Madagascar, Tanzania, Cameroon
  and the Dominican Republic can contradict the description. A Paraguayan one can be a map's name (`Mapa 1 - Naranja`).
  Both texts are shown as issued.
- Algeria: a warning whose French or Arabic text ends later than the English one counts as not loaded in between.
- **Malaysia**: only `Termination of Thunderstorms Warning` with its known sentence counts as an end, for thunderstorms
  or continuous rain and whole states or federal territories. There is no severity: the newest stands first, and
  warnings for the sea after those for the land.

**Credits** are printed as the sources ask; the list is in [DATA_SOURCES.md](./DATA_SOURCES.md). BMKG's has the title,
the link and the UTC access date. Google needs the exact footer and a `**Source:**` line for each alert. Argentina's
ends with `times corrected as stated above` when they are.

## get_historical_weather

In TOOLS.md: `### 4. get_historical_weather`, with one table for the measured station sections. In COVERAGE.md: `##
Historical weather`.

- **Sources**: the Open-Meteo archive from 1940, global; NOAA for recent US dates. The NOAA rows have no precipitation
  amounts and no gusts, and one line above them says so and that it does not mean there were none.
- **Snowfall** is a depth: cm with `mm`, inches with `inch`, in the hourly and daily rows, as in the forecast and in the
  station record. It is never printed in mm, which would read like water. Current conditions
  from Open-Meteo do the same, with the two decimals of the other amounts for inches.
- **Hours without reports** (NOAA rows): a hole at the start or between two reports is named below the rows, 8 at most,
  when it is longer than 3.5 usual steps of the station (`REPORT_GAP_RULE`, `src/utils/reportGaps.ts`; the step is the
  median, 1 to 3 hours). Only reports inside the asked range, up to now, count. Not at the start of an answer that `limit` can have cut. The end has its own older line, from 2
  hours before the end of the range or now.
- **SPC preliminary storm reports**: automatic for US points and ranges up to 7 report days, from 2011-10-01, within 25
  mi.
  - A day that still runs says `so far` and when it ends, also when it has reports or no file yet. When its file failed
    or was cut, it says only that the day is still in progress and when it ends.
  - A failed or not-published day has its own line. Never an implied all-clear.
  - A report day ends at 12:00 UTC on the next date, so the file of the day before the first date is read too, for the
    reports whose local date is in the range only: 8 files at most. That day has a block of its own only when it has a
    report or could not be read whole.
  - A report from the night names its local date. An empty day whose night stands in the block above speaks for the
    hours from 12:00 UTC on alone.
- **Degree days**: an automatic heating and cooling totals line on the Open-Meteo archive output. Base 65 °F / 18 °C,
  (high + low) / 2, rounded once, N-of-M usable days.
- **Official daily station record (RCC ACIS)**: garnish section on both paths, for US points (states and
  Puerto Rico). Above the heading of the NOAA reports when the answer lists any, so that their source and notes stay with
  them; else after the storm reports.
  - The nearest station within 25 km that covers 80 % of the days, temperature stations first, else a precipitation-only
    one. Rows up to 31 days, totals always. `missing` and `trace` are words. Values and dates as reported.
  - A station that is read during the day has a line with the hour, because a high from a morning reading is most often
    that of the day before the date.

**Measured station sections, all countries**: garnish sections, last in the answer, 12 s wait.

- Daily high and low from one station, and precipitation from its own nearest, through yesterday UTC (Japan: only days
  that were over in Japan). **Never called a record or a normal.**
- Within 25 km, and 80 % of the due days. Rows up to 31 days; totals always, over the whole range whatever `limit` is.
  `no value` is a word.
- No coordinate sent: station numbers (or codes) and dates only. No retry.
- In every country but Sweden, a station must also be within 200 m of the elevation in the main answer. With no
  elevation there is no section.
- A failed file: in Sweden and Switzerland it ends its product (in Sweden a failed low only its column). In the
  countries of the shared runner it uses up that station's try, and where one request serves several stations, the try
  of each of them; in Belgium, where one request serves the whole country, there is no section. See the row of
  `stationHistorySection.ts`.
- MeteoSwiss early in a year: `historical` ends with the year before last until its rewrite (18 February in 2026). When
  it does not reach the last asked day, `recent` is read too, for days of this year and last year (UTC), never for older
  ones. `recent` starts again in the new year; the days are then missing and never filled. One day
  decides, the range's end or the series' closing day when that is earlier: in this year a failed `recent` ends its
  product, in last year it was only a try, and the product goes on as if it had not been asked for. After a 429 on any
  file the section sends no further request and shows only what the cache holds.

Each country's hours, marks, station tries, request limits and first year stand under `### Measured values in …` in
COVERAGE.md, the short form in the table in TOOLS.md, and the detail in three places in ARCHITECTURE.md: the row of the shared
runner `stationHistorySection.ts` (Sweden has `smhiSection.ts`, Switzerland `meteoSwissSection.ts`), and the rows of the
country's service and parser (`smhi`, `meteoSwiss`, `dwdDaily`, `geosphereDaily`, `rmiDaily`, `chmiDaily`, `fmiDaily`,
`dmiDaily`, `arsoDaily`, `ecccDaily`, `estonianDaily`, `jmaDaily`). Easy to break:

- **Order of the country lookup.** Sweden, Switzerland and Japan look the country up only after a station is in reach.
  All others look it up *before* the station list, because their boxes hold large parts of other countries. One lookup
  is shared by the sections of one answer.
- **Values that are not what they seem.** RMI: a run of 7 or more exact zeros while 9 other stations had rain on 5 of
  the days is `no value` (project limit). DMI: a daily value counts only when the station's own hourly values cover
  every hour and give the same number, because DMI does not mark its estimates. FMI: `-1` is none only beside a usable
  temperature, and `0` is a trace. ECCC: amounts with the flags `C`, `L`, `A` and `F` are `no value` and counted, and
  automatic aviation stations give no precipitation. JMA: a zero at an AMeDAS station can be a trace, and the text says
  so. GeoSphere Austria: joined series are never used.
- **Fixed notes that a range can bring.** MeteoSwiss: for values from the last 62 days, for a range that starts before
  this year (the list gives only a station's present place) and for one that starts before 1981 (measured by hand). FMI:
  a line for marks before 1958-07-01. GeoSphere Austria: a line for ranges that start before 2003, and one for values
  not checked by hand.
- **CHMI**: a month file's 404 is `no value`; for last month's file, until the 7th only after its other folder was asked
  too.
- **Refused as a whole.** FMI refuses a request with one unknown station number, so only stations in the newest day are
  asked for. A JMA page counts only when its breadcrumb and every day link name the station, its kind and the month
  asked for.
- **Rations.** GeoSphere Austria allows 240 requests an hour, shared with the current readings. JMA's pages start one a
  second, six at most.
- **Places with no section.** The Faroe Islands, by box and code, because DMI's stated hours do not fit its data there.
  In Canada the area is boxes that hold no US land, so a point without a country code in the US or close to the border
  sends nothing; a place that brings the code `ca` itself is tested against one wide box (`boxWithCode`).
- **Exact credit** for Slovenia: `Vir: Agencija Republike Slovenije za okolje`.

**Measured rain nearby (Environment Agency, England)**: garnish section, last in the answer, when the range includes
today or yesterday.

- Rain in the 24 hours up to the newest reading (at most 6 h old) at one gauge within 10 km, three tried at most. 90 %
  of the quarter-hours are needed; a missing one is never counted as dry. The text says that it is not the total for the
  dates asked for.
- National list, no coordinate sent, gauge numbers only. Country `gb`. 30 s cap for each request, one circuit breaker
  for the rain readers alone.
- 6 s wait in all. After it, at most the readings request of the gauge at hand still runs, which fills the cache for the
  next call.

### Details of the get_historical_weather answer

- **Which source**: NOAA when local midnight of `start_date` is at most 168 hours ago, so today and the six days before.
  In the week in which the clocks go back, the oldest day comes from the archive from 11 PM. A 4xx or an unreadable
  station list of NOAA gives the model with a note; a rate limit, a 5xx or a network failure is an error.
- **`limit`**: a busy US station sends 90 to 130 rows a day, so 168 rows can be less than two days. In autumn 31 dates
  can have 745 hours, and the answer says `744 (of 745 available)`.
- **Hours**: in places with a part-hour offset the rows stand at the half or quarter hour. The archive stamps rain and
  gust with the end of the hour, and counts the hour stamped 00:00 to the day that starts then.
- **Time zone**: the archive names it, in one small request that is kept for a day. Near a border between two clocks and
  in Xinjiang the server always asks. In Aysén (Chile) the archive still uses Santiago's clock. So an answer asked for
  from April to September has winter dates since 2025 one hour off, and in Cochrane nearly every date. Node's own data
  must be `2026e` for western Canada, Winnipeg and Morocco, and `2025a` for Paraguay (`node -p process.versions.tz`);
  with older data the whole range is on the clock of today. Havana is right with older data too.
- **Degree days**: each unit has its own base, so the two totals are not conversions of each other. Measured on
  2026-11-30: Chicago, January 2026, 1,340 against 1,329 of NWS; Phoenix, June and July 2026, 1,763 against 1,882.
- **Snow on the ground** can jump near glaciers: at Zermatt from 1.08 m to 33.33 m on 2025-01-09.
- **SPC storm reports**: 849 was the largest of 60 files checked. The place's known country must be the US. A row can
  say `no rating in the rating field`, `speed not measured` or `size not reported`.
- **US daily station record**
  - A total over several days says `(accumulated, including days before this range)`, `(accumulated, may include days
    before this range)` or `(accumulated over more than one day)`, by what the record shows.
  - Totals name missing days (`over N of M days`), `not reported`, `pending (reported in a later total)` and an amount
    from before or after the range.
  - Days of the past week with nothing reported yet are left out, and the section says to which date the record runs.
  - The station search waits 20 s at most, when the budget allows it.
- **Measured station sections**: the high and low and the precipitation can come from two stations, one of them in Vaduz
  for a Swiss place. No section for Helsingør, Konstanz or Vaduz, although a foreign station is in range. The degree-day
  line above keeps the model's values. An amount too small for inches reads `<0.01 in`.
  - DWD: stations changed their hours at different times, so the older hours (21:30 to 21:30) have a line of their own
    with the date of the change.
  - CHMI: about one high in four at Prague-Libuš since 2015 is estimated. Suspect or poor values read `no value`.
  - ARSO: eight larger towns had values in July 1961.
- **Measured rain (England)**: a value under 0 or over 60 mm in a quarter-hour (project limit) refuses the gauge; one
  gauge sent 20,000,000 mm in December 2026.

## get_weather_summary

In TOOLS.md: `### 5. get_weather_summary`. The modules are `weatherSummaryHandler.ts`, `unreadParts.ts` and
`otherReads.ts`; read their rows in ARCHITECTURE.md before any change to the choice between tries.

- Current conditions, forecast and alerts, with air quality and lightning on request. The alert banner stands **once**,
  above the summary's own header, never once per section.
- The sections run at the same time, share NWS point and station lookups that overlap, and are joined in the order of
  `include`.
- A NOAA forecast that times out hands over to MET Norway. `get_forecast` is unchanged.
- The station line never has the note on a station much higher or lower than the point, whatever the cache holds
  (`shareNoaaLookups`): the forecast section prints the height of the place itself, and it can come from another source.

**Asking for the alerts again**

- An alerts read that failed, that lacks a part (a language edition, a second agency's list, documents not reached), or
  that followed a failed country lookup, is tried again later in the same call: when the sections before it would have
  ended in a row, or when the hanging request is over. Never with less than 5 s left. A refused or empty document once
  only, and not on Indonesia's and Argentina's feeds.
- An alert source that stalls can make the summary take about 30 s, one that never answers 55 s. A rare loss, when a
  source fails more than once, is stated in the answer.

**Choosing between tries**

- One answer is shown, never a mix. The choice (`src/utils/unreadParts.ts`) never prefers an earlier answer that hides a
  later one's warning.
- *Exception 1, marked.* In the six countries with one feed per language, the warnings that a feed gave to an earlier
  try of the same call, and that are still in force, stand in a block of their own at the end when that feed then fails.
  Such an answer is shown only when it prints every live warning that the choice without the block prints. Never a ✅,
  never in `get_alerts`.
- *Exception 2, not marked.* A national warning whose document an earlier try of the same call read and the newest one
  could not, while its list still names it with the same date and link, is shown as usual. Only when the answer gains a
  warning for the place by it and still prints every live warning that it printed without it. Every end read in the
  call, and the clock at the choice, can still take it away, and it never moves the choice between the tries. When one
  kept document would take a printed warning away, each is judged alone and only the harmless ones are added, 25 at
  most, the most severe first; the others stay counted (`withSomeKept`).
- The choice by v1.127.0's rule is kept beside it. Another answer is shown only when it has every warning of that choice
  that has not certainly ended, with the same printed fields and outline (`nextChoice`).
- A source added since (`isAddition`: SLF, and the avalanche services of Austria and Italy) can cause another try but
  has no say in that choice, so its level never costs a warning. One that failed is a reason to ask again; one left at
  the end of its wait is not (`additionBusy`).
- In Norway, NVE's level gives way only to an answer that has every live warning of the chosen one and one more for the
  point (over it, within 5 km or of unknown place) that no later try showed to be over. Never to an older level, or to
  the days from before midnight (`withLostWarning`).
- A MeteoAlarm warning that only another try of the call had is named in one block after the choice (`withOtherReads`:
  five at most, never called active, directly above a ✅). Nothing is merged.

- A forced `noaa` outside NOAA's coverage makes the current and forecast sections unavailable, and the rest still
  renders.
- Parameters of the single tools (`granularity`, `include_normals`, `include_solar`, `include_fire_weather`,
  `active_only`, `radius`) are not passed on, so the forecast is always daily.

## check_service_status

In TOOLS.md: `### 7. check_service_status`.

- A reachability check for NOAA and Open-Meteo. Each probe reads its own HTTP status, so a rate limit, an error answer,
  an empty answer and no answer render apart. No answer on both points at the local network first.
- It names the upstreams that it does not probe, and gives the cache metrics.
- For Open-Meteo it asks the archive of past weather (`/archive`) only. An answer means reachable: it does not prove
  that forecasts or any other request will work.

## search_location

In TOOLS.md: `### 6. search_location`. Location search with Nominatim (OSM).

- `limit` over 50 is cut to 50, and a fraction is cut (`2.5` is `2`); neither is refused.

## get_air_quality

In TOOLS.md: `### 8. get_air_quality`. AQI and pollutants from Open-Meteo, global.

- **Wildfire part of PM10**: a line under PM10 in Europe (`pm10_wildfires`, CAMS model), also in the summary. Shown when
  it prints above 0 and is not more than PM10. Without a line, nothing is said about smoke. The name is requested only
  in the CAMS Europe box, so the request elsewhere is unchanged.
- **Pollen**: keyless in Europe (CAMS, grains/m³); worldwide as a Universal Pollen Index with the optional
  `GOOGLE_POLLEN_API_KEY`.
- **Air Quality Health Index (Canada)**: garnish section between the primary index and UV, 6 s wait. The nearest AQHI
  community within 25 km, country `ca`.
  - ECCC's observed AQHI and its public period forecast. Once the local day has turned since the issue, the issue line
    says from which day the names count and what today is.
  - Québec and parts of the North publish no observation, and the section says so. An observation over 3 h old, or a
    forecast over 24 h old, is stated as such.
- **Air Quality Measured in Singapore (NEA)**: garnish section in the same place.
  - NEA's 24-hour PSI with its own word and the one-hour PM2.5 with none, for all five regions, at most 2 h old. No
    region is chosen for the point, and the PSI is never shown as an AQI.
  - Two national data.gov.sg files, no coordinate sent, 5 s cap each, 6 s wait. Country `sg`, looked up only after a
    reading exists. A failed file drops its column.
- **Smoke Forecast Near the Ground (NOAA model)**: garnish section before UV, in the contiguous US, Alaska and Hawaii.
  - A day with a missing hour and a later hour at the limit says `highest known … (hours missing)` and opens the section.
    With a low known peak it is `not known`.
  - RAP model smoke about 8 m above the ground, now and the highest hour per local day (three at most), shown only from
    5 μg/m³ (project limit), from a run at most 30 h old. No band, no advice.
  - One NWS map-service request at 2 dp, 5 s cap, 6 s wait. A known non-`us` country makes no request.
  - A 0 can also mean outside the grid, so it is never printed. Absence is never clean air.
  - A date with fewer than 6 hours left in the data is listed only when its peak reaches 5 μg/m³.
- **Model values are never called an observation**: Open-Meteo's values stand under `Modelled Values For`, with one line
  that names CAMS and Open-Meteo. It speaks only for values with no other source named, because AQHI and PSI are measured.

### Details of the get_air_quality answer

- **Scale**: US AQI inside boxes around the US and its territories, EAQI elsewhere. Boxes that also hold Canadian land
  bring a country lookup (4 dp, cached). In the summary there is no lookup, so Toronto by coordinates reads the US AQI
  there. The lookup is made only when the country is not known yet, and waits 6 s at most. When it fails or is late, the
  US AQI stays, with no note. Only the country `ca` gives the EAQI there.
- **When a scale has no value**: the other one is shown as the primary index with a note. The forecast falls back for
  the whole response and from European to US only; a US point with an empty US series has no forecast. A note says when
  block and forecast are on different scales.
- **Averaging time**: the PM2.5 part of the US AQI is a 24-hour mean (Open-Meteo), the European index follows the hour.
  One line says so under each US AQI with a PM2.5 part, as the main index and on the second line.
- **No index at all** is stated, with the words that this says nothing about the air.
- **Peak of a day** in the forecast: `or higher (data incomplete)` when an hour of the day from the first one shown has no
  AQI value. When the heading says that of its UV, the words on the AQI stand in a line below it. A last date
  whose last hours have no row at all (a part hour, a clock change, a short list) has a line of its own (`endsWithItsDate`).
- **Main pollutant**: ties are all named. No line when a sub-index is missing, or when none equals the index shown.
- **Bands** go by the figures as shown: the rounded AQI, and the UV index with one decimal.
- **Hours of the forecast in a zone with a part hour**: as in the hourly list of `get_forecast`. It starts with the row
  that runs. In Newfoundland, the Marquesas and every zone after its clock went back inside the range one day more is asked for in the
  same request, and it is not shown. With 7 days the model has no more, and the last line counts the missing hour. A
  midnight on the way is treated as there. A list that begins after today and after the reading counts as incomplete.
  Without a zone name that can be read, the offset and the coordinates give the clock; without a readable time of the
  reading, the clock alone chooses the first hour.
- **UV hours**: `hours not known` when the day has a gap, or when the data stops before the UV has fallen to 0. A peak
  under 3 of an incomplete day is not shown. When hours of the forecast are missing, a line at the top says that a peak
  can be too low.
- **AQHI below 1**, before rounding, is no value: that part is `not available`, and the answer is not cached.
- **AQHI**: with no community in range there is no country lookup (Banff, about 107 km away).
- **Singapore**: the positions in NEA's files are places for a map label, so the nearest is not always the right region.

## get_marine_conditions

In TOOLS.md: `### 9. get_marine_conditions`. Waves, swell and currents from Open-Meteo, global. NOAA where it has a wave
forecast.

- **NOAA path**: the wave period is NWS's primary period (main waves, not the mean). The note that the water may be
  distant is left out only when `/points` says `marine`. There is no daily forecast on this path.
- **An NWS gridpoint marine series of all zeros is a fill value for "not forecast", not a calm sea.** An office with no
  wave forecast for a cell fills the series with `0`. A `0` inside a varying series is a reading. A wave period that
  displays as 0.0 s is absent, because zero is physically impossible for a period. `extractNOAAMarineConditions` checks
  `isAllZero` (`src/utils/gridpointSeries.ts`) before the unit guard and returns `null` with no height, so the handler
  answers from Open-Meteo.
- **Ocean current**: Open-Meteo Marine sends it in km/h by default, and it was printed as m/s until 2026-12-30 (G434).
  It is read by the unit in the answer. Its direction is where the water goes, wave and wind directions are where they
  come from, and a speed of 0 has none (G445).
- **`forecast`**: the first three days also list the modelled wave height range for each 6 local hours, from midnight
  (same request). A block with any missing hour reads `not known (hours missing)`. A day with no complete block has no
  list. One caveat after the last list. No sea-state word and no verdict on when to go.
- **Rip current risk** (US beaches): garnish block above the sea-state block on both paths, 6 s wait. **Its absence is
  never a low risk.**
  - NWS's own word (Low, Moderate, High) per named day for the point's public zone, from the office's surf zone forecast
    (`SRF`). Each place of a split zone apart. The NWS rip current headline stands verbatim above the days, and the
    caveat always goes with the word. No band, score or advice of ours.
  - 13 of 18 offices gave the word on 2026-12-21; none in Hawaii, northern and central California or the Pacific
    Northwest.
  - An unreadable day is dropped; an unreadable headline drops the block. Limits: the product's expiry and an age of 30
    h. A marine point has none, and some points on the sand have none.
- **Observed section** (near US coasts and the Great Lakes, automatic): CO-OPS tide predictions, water level and
  observed water temperature (25 km; the nearest station with an active sensor), and the nearest NDBC buoy (50 km). Each
  part states its own failure.
- **Wave buoy (Australia)**: last part of the observed section, for a point in the IMOS request box (8–48°S, 108–160°E).
  - The nearest IMOS/AODN wave buoy within 50 km whose newest reading has a height and is at most 6 h old (stale over 3
    h), with operator and age. Bureau of Meteorology buoys are dropped.
  - One national request, no coordinate sent, 30 s cap, 20 s wait (the request goes on for the next call), no retry.
  - A failure is one stated line; no buoy in range is silent. It has no say in the NOAA coverage line.
- **French tide gauge** (Shom, REFMAR): last part of the observed section, for a point in a French box.
  - Order: a known other country stops it, the national list, a gauge within 25 km, the country by a positive test (`fr`,
    the territories' own codes, `mc`), then the gauges one after the other, four at most, until one has a level.
  - **A level is shown only when its own answer names the chart zero** (`zero_hydrographique`). With an unknown zero
    (Hiva Oa, Papeete UHSLC, Nice Vigicrues) the next gauge is asked. The answer never calls it a depth, a prediction or a
    warning, and never "the nearest gauge".
  - At most 3 h old. The newest row decides. One value for 30 minutes or more in at least 6 rows is a sensor that stands
    still and is not shown. The change is against the row nearest to one hour before (5 minutes at most). When that row is
    doubtful (two heights, no height, a sensor that stands still), the level stays and the change is left out.
  - The age limit is tested again when the answer is written, after the last wait, and the age shown is of that instant.
    The time is in the zone that the report prints.
    Rows of one minute are read as one, in any order; two heights or none make a hole, which neither ends the run of a
    sensor that stands still nor counts for it. No change from a run of one height with which the answer begins.
  - **A height more than 1.5 m from the median of the 15 minutes before it is doubtful**, as the level and as the row for
    the change: nobody checks these values. A 14 m tide moves 0.9 m at most in that time. A real jump of that size (a
    tsunami) shows no level either, which is the safe side; a false step under 1.5 m is not seen. With no height in those
    minutes the row cannot be judged and is not shown, because a sensor that comes back can send a false value first. The
    gauges send a row every 1 or 5 minutes, so the next one shows the level.
  - One header, before the rows. An answer with a second one is refused and not kept. So is one with a value more than 5
    minutes later than the clock at its arrival: kept, it would pass the same test some minutes later.
  - An answer that cannot be used is a fault of one gauge: the next one is asked, and the failure is stated only when none
    has a level. Any other failure ends the part.
  - 12 s wait, 10 s for each request, starts 1 s apart, no retry. The clock decides before each step, and a request that
    waits for its turn is not sent when no caller would still wait for it. A failed reading is one stated line. A failed list, no
    gauge in reach and no gauge with a level are silent.
  - The list is kept a day, but only 10 minutes when it is short or has a damaged row (a blank network or state too): a gauge missing from it must not be
    missed for a day. Its good rows are used meanwhile.
  - Shom's tide predictions have another licence and are never read.
- **Modelled section** (worldwide, below the observed one): garnish, 12 s wait. Sea surface temperature, and the next 48
  hours of high and low tide as hour windows (Open-Meteo Marine, against global mean sea level, not for navigation). The
  tide list is left out where the CO-OPS list renders.

### Details of the get_marine_conditions answer

- **NOAA path**: values are those of the grid interval that holds the time of the request. The name of the water comes
  from a box, so a point just outside the Golden Gate reads `San Francisco Bay`, and the Atlantic off Virginia
  Beach, out to 75.9°W, `Chesapeake Bay`: the same east side also holds the sounds on the Eastern Shore farther north,
  so the line of the capes is not one number. Lake St. Clair has a box of its own, before Lake Erie.
- **Sea state**: marker, heading, category, `Safety:` line and legend come from one table of nine steps, on both paths
  (`tests/unit/marine-render-parity.test.ts`). They go by the height as shown. A height exactly on a limit takes the
  higher step, while WMO gives it the lower one. `from distant systems` needs a swell period of 8 s (project limit).
- **No sea cell**: the note makes no claim about the distance to a coast. For a named place it explains that the name
  can resolve to a point inland. The model's source line, the glossary and the colour key stand only in an answer with a
  model value (a wave or current line, or a forecast day).
- **Rip currents**: the offices with the word on 2026-12-21 were Boston, Brownsville, Corpus Christi, Guam,
  Jacksonville, Los Angeles, Melbourne (Florida), Miami, Mobile, San Diego, San Juan, Tallahassee and Tampa Bay.
  Honolulu, Eureka, San Francisco Bay Area, Medford and Portland had none. Galveston, Key West, Tybee Island, Myrtle
  Beach, Virginia Beach and Ocean City (Maryland) showed nothing, and some zones of an office with the word have none
  (Santa Monica). An afternoon text can start with tomorrow.
- **Observed section**: a failed lookup has one line for each part, also far from any station. A NOAA part waits 12 s.
  Some stations refuse the datum (only MSL or NAVD). That part is then left out with no line, and no farther station is
  tried. Station lists and the buoy file are national, and the station is picked locally. Names are put on one line.
  Observed values are never filled in from the model.
- **Australian buoys**: the mean wave period is not shown, because the feed does not define it for each operator.
  Positions can be accurate only to 1 to 2 km. The last 7 hours of all buoys are read in one request.
- **French tide gauges** (read 2027-01-01): `state` is no proof. Pointe-à-Pitre (`KO`), Dunkerque and Île Royale (`ASYNC`)
  were live, and Le Havre and Fort-de-France (`KO`) silent. So it only puts the working ones first; `HIDDEN` and `OLD` are
  left out. Cancale sent 5.825 m for 95 minutes when the water was below its sensor. Gauges in rivers, such as Bordeaux
  and Nantes, show the river too. In almost tideless water the rule for a still sensor can hide a true level.
- **Modelled tide**
  - Checked on 2026-12-09 against CO-OPS at ten open-coast stations: of 534 official highs and lows, 394 fell inside the
    hour window, 514 within 30 minutes of it and 529 within 60. The farthest was 102 minutes outside, at Honolulu. The
    server does not shift the stamps, because the cause of the offset is not documented.
  - In enclosed water the times were 1.5 to 4 hours wrong (Long Island Sound, Delaware Bay, Salish Sea). At Friday
    Harbor, Cherry Point and Kings Point most matched no official one.
  - The floor of 0.08 m drops false highs and lows (Baltimore had 19 against 7 official ones) and also real small ones
    (Galveston listed 3 of 7). Mean sea level differed from the model's zero by −0.5 to +0.7 m.
  - A missing hour in the window, or one hour beside it, adds `TIDE_GAP_LINE`, also when the series ends too early or starts too late. A CO-OPS prediction row that could
    not be read has a line of its own (`TIDE_ROW_SKIPPED_LINE`).
  - Equal hourly values make a longer window. Across a clock change each end has its own zone.
  - A range under 0.20 m, with every hour known, is one line. It is usual in the Baltic and the Black Sea.
  - More than 17 highs and lows in the window (`MAX_TIDE_TURNS`) are not listed; one line says that the model shows no
    clear tide. This is a heuristic of this project. Semidiurnal and mixed tides give 9 at most, and shallow water that
    splits each high water in two 17 at most (computed with hourly samples). Every other saved series had 8 or fewer;
    the noise off Stavanger had 21 and 22 on 2027-01-01. Noise with fewer turns is still listed.
    With no list there is no `TIDE_GAP_LINE` either.
  - No cell: the Great Lakes, the Caspian, inland, London, Hamburg, Shanghai, Philadelphia, Washington, Seattle, Tacoma,
    Juneau.
- **Modelled sea temperature**: 0.38 °C low on average against 54 buoys, up to 4.3 °C off in shallow bays.
- **Unit of a temperature** (model, buoy, CO-OPS): both units always, the server's setting first. The tool has no unit
  parameter, but `units` or `temperature_unit` decide the order when a caller sends them. No other unit
  argument is read. One that cannot be read is ignored: it costs neither the answer nor the other one.

## get_weather_imagery

In TOOLS.md: `### 10. get_weather_imagery`.

- Radar and precipitation from RainViewer, partial: only where it receives a radar. GOES and Himawari-9 satellite
  imagery from NASA GIBS.
- `composite: true` returns an MCP image block: a finished radar map over a NASA GIBS base map, the latest GOES GeoColor
  scan (Americas, eastern Pacific), or the latest Himawari-9 clean infrared scan (East Asia, Australia, western
  Pacific). Elsewhere the satellite answer is a no-coverage note.

### Details of the get_weather_imagery answer

- **Satellite by longitude**: GOES-East (75.2°W), GOES-West (137.2°W) or Himawari-9 (140.7°E), whichever is nearest. The
  limits are 106.2°W, 178.25°W and 32.75°E. A point on a limit goes to the first of the pair; 180 and -180 go to
  Himawari-9.
- **Out of view**: a place more than 82° of arc from the point below its satellite gets one sentence, no link and no tile
  request (`isInSatelliteView`). The geometric edge is acos(6378.137 / 42164) = 81.3°; the margin keeps every picture
  that shows the place. The sentence says nothing about the weather. The Worldview link stays: it has polar satellites too.
- **Radar map**: base map, outlines (GIBS `Reference_Features`), radar, marker. Beyond 85.05° latitude the marker is at
  the edge and the text says that the place is not on the map.
- **Satellite map**: zoom 5, outlines and marker, no base map, so what the satellite does not see is black. Himawari's
  colours: warmer than about −20 °C grey, colder tops cyan and blue, then green, yellow and red, the coldest grey,
  magenta and white.
- **No outlines in view** is stated without a claim about the geography. On a satellite map it goes by what can be seen
  in the finished picture.
- **Radar times** are in the zone of the place and follow the server's 12-hour or 24-hour setting, because RainViewer
  gives a number and the server writes the time. Each frame has the offset of its own time. The scan time of a satellite and `Generated` stay in UTC.
- **Scan time** is the one that GIBS reports (`layer-time-actual`). Several servers can disagree, so the same link can
  later show another scan. From 3 hours on (`SATELLITE_OLD_AFTER_MINUTES`, a project limit) the heading is not `Current
  Imagery` and a ⚠️ line follows. A time that was not reported has no warning. The attached map
  has a ⚠️ line by its own scans (`compositeScanWarning`); all ages are read after the last wait. A map of tiles from several
  scans names the earliest and the latest.
- **Size**: radar maps 30 to 97 KB, GOES about 530 KB, Himawari 260 to 460 KB, as PNG. Finished satellite maps are kept
  for 10 minutes. With `animated: true` only the newest observed frame is drawn. A radar
  forecast frame has ` (forecast)` in its heading.

## get_lightning_activity

In TOOLS.md: `### 11. get_lightning_activity`. Live strikes from Blitzortung.org, global.

- **A quiet sky and a silent feed look the same.** After 30 minutes of watching with no usable strike of the last 30
  minutes from any watched tile (by the strike's own time and by its arrival on the monotonic clock), a safe level reads
  ⚪ UNKNOWN (NO RECENT DATA), never SAFE.
- ELEVATED and above, the first 30 minutes, and outages do not change by that rule.
- **A safe level in the first 15 minutes of an unbroken watch reads ⚪ UNKNOWN (JUST STARTED WATCHING), never SAFE.**
  - 15 minutes is the longest delay that the disclaimer names, and half of the shortest look-back. As a limit for the
    heading it is this project's own (`JUST_STARTED_MINUTES`), judged on the minutes as printed.
  - Only the minutes watched without a break count. A new acceptance after a lost connection starts them anew, and so does
    a sleep or a changed clock (below), whatever was watched before. The sentence then says which of them it was. An outage
    starts when the client sees that the connection is gone. A full buffer is no break (`watchedFrom`): the sentence then
    gives the minutes and the reason of the watch, and the coverage block those of the buffer.
  - A strike over 50 km away or in another area does not lift it: it says nothing about nearer ones. An area with no coverage start and no failed query counts as 0 minutes.
  - ELEVATED and above keep their heading from the first second. A far strike is named, and the text then never says
    that no strike was seen.
  - The advice to look at the sky is the first recommendation.
  - It stands before NO RECENT DATA, which comes back after the 15 minutes if no usable strike has come in.
  - From 15 minutes on, SAFE (LIMITED DATA) stands until the window is covered, or until the rule above applies.
- **Watched time is monotonic time**, from one sample of both clocks. The service takes it when it selects the strikes,
  also after a failure, and the whole answer counts and prints from it, so the strikes are those of the printed window.
  The wall clock gives the printed times and the age of strikes. No clock makes the watch longer.
  - When the wall clock has moved by over 60 seconds against the monotonic one since the first look or the last restart,
    either way, the computer slept (Linux) or its clock was changed. Coverage starts again when the server notices it:
    strikes of that time may not have come, or were refused or deleted by their time. Small steps add up.
  - The text says so for each such change inside the look-back, also when a reconnect or a full buffer came after it.
  - The 30 silent minutes count from the first acceptance of the newest tile. They go on over a reconnect, a sleep, a changed
    clock and a full buffer, by the clock that gives the longer silence; the wall clock counts from the earliest time that it
    showed at any acceptance. A tile that the broker refuses after a reconnect keeps its first acceptance for the next
    request. Only eviction, the removal of an idle tile and `disconnect()` end it: nobody watches the tile then.
    The longest silence that an answer has seen stays until a new usable strike comes in, also when the clock is set back:
    a strike that was too old once does not become a recent one. Only a strike up to 60 seconds ahead of the clock, which was
    set back by a small step, counts again when the clock is there.
- The sentence that saved locations are pre-warmed goes when `WEATHER_LIGHTNING_PREWARM` turns that off.
- When only a part of the window was watched, the strike rate is that of the watched minutes. It feeds `Active
  Thunderstorm` only, never the level.
- **The strike buffer** holds only strikes with finite, in-range coordinates and a time no later than ingest plus 5
  minutes. `parseStrike` (`src/utils/strikeBuffer.ts`) is the only way in, and latitude or longitude 0 is valid. Rejects
  are counted per reason and warned at most once a minute, with no topic or payload text, because a warning per message
  hands the broker the stderr write rate and copies its bytes into the log.
- **`mqtt` may be absent** (`optionalDependencies`), and the server must still boot. It is loaded through a memoised,
  single-flight dynamic `import()` at its one call site, never statically: `src/server/weatherServer.ts` imports every
  service unconditionally above the tool gate, so a static import turns a missing package into a server that cannot
  start.
  - Its absence is a **contract** failure: a distinct error that names the package and the remedy, never an empty
    result.
  - Only the "module not found" code counts as absent. Any other import failure is a real fault, goes on unchanged, and
    is **not** memoised, so it is retried.
  - The import must resolve before any connection state is touched: an `await` between a synchronously set in-flight
    guard and the check that reads it lets every concurrent caller past (v1.25.0).

### Details of the get_lightning_activity answer

- **What is watched**: the geohash tiles that overlap the search circle, or a circle of just over 50 km when the radius
  is smaller. Coverage starts again when the feed has accepted all tiles after a drop.
- **LIVE FEED UNAVAILABLE** has three causes: the connection never succeeded, it dropped while strikes were collected,
  or the feed refused a part of the area. The server reconnects by itself, 10 minutes apart at most after a refusal, so
  the text does not advise to ask again at once.
- **Rate**: under one watched minute, or after a gap with strikes before it, it is a lower limit over the whole window
  (`at least …`).
- **Strike list**: a line names the newest strike when it is not in the list.
- **Polarity, peak current and type** print only when the feed sends them. In 10 minutes on 2026-12-17 none of 1,710
  messages did. The split above 20 kA is this server's estimate.

## get_river_conditions

In TOOLS.md: `### 12. get_river_conditions`, with one table for the country sections. In COVERAGE.md: `## Rivers`.

The `source` override never falls back to another authority. The country sections below stand on `auto` only, never on a
forced source.

**NOAA NWPS (US)**. Contract.

- Gauges in the radius that cannot be read are counted in one not-an-all-clear line, and such an answer has no ✅.
- Gauges beyond the display limit that NOAA gives a category of ACTION or higher, now or in the forecast, are named
  above the blocks, the worst first: 5, or 10 at `full`, the rest counted. An unreadable or unknown category there has a
  line of its own, not an all-clear.
- Stage and flow go by the unit that NWPS sends, never by position: about 1 % of the gauges send flow first. Flood
  levels are compared stage with stage and flow with flow. A series or point that cannot be compared says that this is
  not an all-clear.
- Passed forecast points are counted, with the highest flood mark among them.
- A forecast point with a value and a time that cannot be used is counted at every `detail`, with its highest flood
  level. The ✅ goes when that level is a flood level or not known. At `full`, points of a stage-first series with a flow
  and no stage are counted too, with the level of the flow.
- A reading over 6 h old has its age, keeps its category and never has a ✅.
- A trend whose two readings are over 24 h apart gives the change and the span, with no direction word (project limit).
- A flood category that is no text is named as unreadable, never a ✅, and the service state is then not known.

- With `auto`, a point in the US boxes gets the flood model in place of NOAA's empty answer when its country is known, is
  not the US, one of its territories or Canada, and NOAA has no gauge in the radius, not even one that cannot be read. A
  note under the model caveat says that NOAA has none there and that this is not an all-clear. A failed or empty country
  lookup, a failed NOAA request and `source: "noaa"` keep the NOAA answer. No other lookup is made for it. When the
  model then fails, the NOAA answer stays, with the model's error under it, and the call is an error. A stored country
  that is no two-letter code counts as unknown here.

**Environment Agency (Great Britain)**: observed levels.

- A section of their own after the river gauges, never as a river level, each group with its own display limit where
  noted:
  - stations with no river name that report a level, marked `water body not stated`;
  - boreholes, whose river name is `Groundwater Level`, marked `not a river level`;
  - stations listed under `Tide`, a sea or a coast: a display limit of their own, and a note that names those with no
    level;
  - stations with no river name whose level the Agency marks as tidal: a limit of their own, and never a record that is
    a difference between two gauges.
- None of these counts as a river gauge.
- A river gauge with a tidal level says so and is never compared with a typical range. So does one that the Agency
  classes as coastal.
- A lake or reservoir is counted with the river gauges, and its block says what it is.
- A river gauge that is compared with its typical range also has the highest level on record with its date and the year
  the gauge opened (nearest 5 gauges), never as a flood level. A later and higher recent level of the last year is named
  beside it. It is left out when the Agency's own numbers contradict it or its date is after today.

**ECCC (Canada)**: hydrometric station readings, level and discharge. Unbanded, because ECCC publishes no flood
thresholds. A reading that cannot be read never fails the stations beside it, and never goes without a word.

**Open-Meteo Flood / GloFAS (elsewhere)**: modelled discharge from the cell with the highest 31-day mean. Under 0.1 m³/s
the highest value from today on decides. A sharp rise in another cell is one line, never a flood level. The
forecast says `starting today` only when today has a median, else it names the first day that has one.

**Measured sections below the complete model answer**: garnish sections, unbanded, 6 s wait. Each shows, within 25 km,
readings at most 6 h old with their age, marked stale over 3 h. "3 (6)" means the nearest 3, or 6 at `detail: "full"`.

| Country | Shows | Module rows in ARCHITECTURE.md |
|---------|-------|--------------------------------|
| Germany (WSV PEGELONLINE, federal waterways only) | The nearest gauge on each of 3 (6) waterways: level, discharge, water temperature. The age limit is **24 h**, not 6 h | `pegelonline`, `pegelGauges` |
| France and its overseas departments (Hub'Eau) | The nearest station on each of 3 (6) rivers: level and discharge | `hubeau`, `hubeauGauges` |
| Sweden (SMHI) | 3 (6) stations, discharge only | `smhiHydro`, `smhiFlow` |
| Czechia (CHMI) | The nearest readable station on each of 3 (6) rivers: level and discharge | `chmiRivers` |
| Switzerland (FOEN) | The nearest station on each of 3 (6) waters: discharge, or for lakes only the level | `foenRivers`, `nationalGauges` |
| Latvia (LVĢMC) | 3 (6) stations: hourly mean level | `lvgmcRivers`, `nationalGauges` |

Easy to break:

- A doubtful reading is never shown. Germany: one with an operator's notice is withheld, and the notice stands verbatim.
  France: one that the publisher marks doubtful. Sweden: a newest value with an unknown mark or in conflict drops the
  station, and so do copies of one station number that differ. Czechia: one marked as influenced.
- Czechia's file also holds forecast series. They are never read.
- A Swiss lake goes by the name that FOEN gives the water, never by missing discharge rows, because the levels of some
  river stations are not those on FOEN's own pages. FOEN's `data_live` is never read, because it mixes l/s and m³/s and
  names no unit.
- SMHI and LVĢMC do not name the river, and the text says so. In Czechia the text says that a nearer station can be
  missing.
- What is sent: Germany and France get the 2 dp point; the others get no coordinate, station numbers at most.
  Switzerland's request names at most 12 stations, the same at every `detail`, only after the country is known.
- France and Czechia look the country up before the request for values; Germany, Sweden, Switzerland and Latvia only
  after a gauge or station is in reach. The Czech lookup is shared with the German section.
- No retry, and a circuit breaker for Sweden, Czechia, Switzerland and Latvia each, and one for both French requests. A
  slow French or Swiss answer goes on after the wait and fills the cache for the next call.

### Details of the get_river_conditions answer

**NOAA NWPS**

- A trend is `steady` when a flow changed by less than 5 % or 1 cfs (project limit). When the two newest readings are
  over 24 hours apart, the change has no direction. A gauge whose series cannot be fetched has no trend.
- A reading under a flood level, as sent and as printed, never reads `100%` of it: from 99.5 % on it has one decimal,
  cut and not rounded. One at the level or over it, or printed so, never reads less. `under 0.1 cfs` reads `under 1%`.
- Flood levels are NOAA's own, not rounded, one row for each that is published. The category comes from NOAA's status
  and does not depend on them. A failed threshold lookup leaves the rows out. Forecast points are marked by the number
  as shown, in tenths under 0.5 cfs; one that reads `under 0.1 cfs` is compared as sent. Flow and level are
  compared to 0.001 cfs, so a level up to that much above the flow counts as met.
- The forecast series lists 80 future points at most. The rest is counted with its highest level. Below `full` one line
  says that it is there, only when those 80 have a time that is printed
  otherwise than the one shown (`hasMoreForecast`; both take their points from `splitAhead`).
- A flow under half a cubic foot per second reads `0.4 cfs` or `under 0.1 cfs`, never 0. A crest with no height shows
  its flow alone.
- When every gauge in the list is unreadable, the answer is an error. An empty NOAA list after a failed country lookup
  says that coverage could not be confirmed. A category that is no text makes the status `⚪ Not known`. NOAA's empty row
  (time `0001-01-01T00:00:00Z`) is left out.
- No streamflow is read from USGS.

**Environment Agency**

- **Units**: `mASD` is above the gauge datum, `m` has no stated zero, `mAOD` is above Ordnance Datum (294 of 2,470
  gauges), `---` or none is read as metres and says so.
- **A reading is not used** when its time is no moment or over 70 minutes ahead, its value is over 1,000 m from zero,
  exactly -32.768 or no number, its unit is another one, or an `mASD` stage is below minus half of a `datumOffset` over
  1 m (project limit; Downham Lane, Penryn Trelawney Park and Ferring Outfall). One that is 5 to 70 minutes ahead is
  shown with an unknown time and is not compared.
- **Highest on record** is left out when it is not above the typical range, is below another recent high, is over 1.5
  times the scale (project limit) or has no usable date. A later and higher recent high is named beside it.
- **Tidal and coastal** gauges (47 and 24) are never compared with the typical range. The class comes with the range
  request, so it is known for the nearest 5 only.
- **Lakes** are counted with the rivers, by eight names: `Windermere`, `Bassenthwaite Lake`, `Derwentwater`,
  `Ullswater`, `Coniston Water`, `Thirlmere Reservoir`, `Haweswater Reservoir`, `Reservoir`.
- **No river gauge** is a station under `Groundwater Level`, `Tide`, `North Sea`, `Irish Sea` or a name ending in `
  Coast`. They and the stations with no river name stand in their own section, 5 of each group (25 at `full`), and never
  as a river level. The names prove little: Totnes is under `Tide` and stands on a river, and Teddington Lock Head is
  marked tidal above the lock. `DIFF_` records are differences and never shown.
- Over 10,000 stations in one answer: no gauge, no count, and no claim that there is none. A gauge with two positions is
  ranked by the smaller distance. A station whose name or position cannot be right is left out with a note, or is an
  error when nothing else is left.
- The empty answers for no station, tidal stations only, stations with no river name, and none with a level all differ.
  None is an all-clear.

**ECCC**: a list that is partial names no station and gives no count. Rows that cannot be read are counted above the
answer. A station whose reading failed, cannot be read or is over 5 minutes ahead of the clock keeps its block, which says
so, and a line above the blocks counts these: not an all-clear. It is never shown as `not currently reported`. When no
station has a level or a discharge and one could not be read, the answer is an error. After a 429, or when all of up to 4 requests sent
together fail, no more is asked; the rest come from the cache or count as not read. A reading ahead of the clock is not cached. The value flags (ice, estimated) are shown. After a failed country lookup the note about `source: "eccc"` also
shows for Detroit and Seattle.

**Flood model**

- The cell with the highest 31-day mean of 3×3 is taken; when all are under 0.1 m³/s, the highest value from today on
  decides. The trend needs 10 %. When some of the 31 days have no value, the label says how many the mean has (`mean of
  12 of the last 31 days`).
- `Another channel nearby rises sharply`: a cell not shown with 1 m³/s or more ahead and ten times its own mean (project
  limits).
- A dry mean with water ahead is named with its day. A damaged cell, series or date is stated, and that answer is not
  stored. Another number of cells than asked for is an error.

**Country sections**: one station for each water (Sweden and Latvia: the nearest stations), always within 25 km.

- Germany: many rivers are not federal waterways. A withheld value cannot be worked out from the notice: one that says
  "from 20.0 m³/s" stood on a value well above it. Sea gauges are left out.
- France: 40 nearest stations are read, so a small river near Paris can be missing. In a flood a gauge is more often
  marked doubtful, and no older value is put in its place.
- Sweden: a flow that would print 0.00 reads `less than 0.01 m³/s`. A newest value in conflict with another for the same
  time drops the station.
- Switzerland: a river level is never shown, because at one station it was 4.8 m off FOEN's own page. A level under 190
  m is not shown, nor a negative discharge. A lake is one by FOEN's name (`See`, `Lac`, `Lago`). `nur Hauptstation` is
  the main station without a side channel.

## get_wildfire_info

In TOOLS.md: `### 13. get_wildfire_info`. NIFC named incidents in the US, NASA FIRMS satellite heat detections
elsewhere. The `source` override never falls back.

**NIFC (US)**. Contract.

- Two lists are read together, the mapped outlines and the incident locations, so a fire with no outline is shown too:
  10 acres or more by name and in the safety tier, smaller or unsized ones as one count.
- A fire with no containment figure, over 30 days old and under 1,000 acres, sets no tier, but is always named and never
  gives an all-contained text.
- An outline with no usable place takes the nearest reported point of its IRWIN id inside the radius, except one that
  stays at 100 %, which keeps its line that the distance is unknown. An outline takes the lower containment of the two
  lists.
- A failed incident list is one stated not-an-all-clear line, never cached, not `isError`. The ✅ needs both lists
  complete and empty in range.

**NASA FIRMS (elsewhere)**. A dead feed and a quiet region both answer with zero rows.

- Products are checked for freshness on every call, by clock: the flat file's `Last-Modified`, or `data_availability`'s
  `max_date`. A stale product is named and excluded, never merged. A missing signal fails open
  (`src/utils/firmsProducts.ts`): the data are used, and one line names the satellite whose age could not be checked.
- On the keyless path the clock can lie: NASA re-saves a dead product's files every hour, header only, so
  `Last-Modified` stays current. The second signal is the product's `Global` file. When the regional file is empty, one
  ranged read of `Global` (`FIRMSService.hasGlobalDetections`) decides, and a `Global` file with no row excludes the
  product as no-data, named without a date. A regional file can be honestly empty (Alaska in December), so only `Global`
  decides. A failed check fails open, with the same line.
- The FIRMS Area API counts calendar UTC days, while the flat files hold 25 to 45 h. Both are cut to the window that the
  answer names. The API gives 5 days at most, so `day_range: 5` can cover up to a day less, and a note says so. It gives
  no date: the rows can come from the cache, and the UTC day can change between the clock and the request.
- Detections inside the radius that the cut removes are named in one line (`olderDetections`): their number, the age of
  the newest, and that the next pass may not be in the data yet. It stands beside an empty answer too. They are never
  counted and set no level, and the line never says that a fire is over.

**Fire Danger Forecast (EFFIS)**: garnish section below a successful FIRMS answer, for a point in the box 25–72°N,
25°W–50°E. Never under a failed FIRMS answer.

- Fire Weather Index and EFFIS's own class for today and the next two local days (ECMWF forecast), one request per day
  at 2 dp, 5 s cap each.
- A masked cell is stated as no value, with no cause given. Absence is never an all-clear.

### Details of the get_wildfire_info answer

- **Territories without NIFC**: American Samoa with Swains, and the Marianas north of Guam. The place decides
  (`isInTerritoryWithoutNifc`) and the country is not looked up, because OSM answers `us` there. `auto` asks FIRMS, a
  forced `nifc` gets the text of no coverage, never a ✅. Fires that NIFC lists on Guam stay, beside one line that the
  place is not covered.
- **The border**: `foreignPlacesInCircle` (`src/utils/nifcBorder.ts`) says, with no request, which foreign places the
  circle reaches, with 10 km added so that an error falls on the side of the line. Then an empty list gives no ✅, and
  one line names them and `source: "firms"`. It stands beside fires, small reports and a failed or cut list too, and the
  "all contained" and "nearest fire" sentences speak only for the fires assessed. The texts for a place outside or
  not confirmed as inside the coverage do not change. Foreign sea alone gives no line, but on the Great Lakes the border counts.
- **No country**: the lookup answered, and named none (sea beyond all territorial waters). The boxes that chose NIFC also
  hold foreign sea, so there is no ✅, and a line says that the place could not be confirmed. It blames no lookup. A
  border in reach is named in its place.
- **Routing**: like `get_alerts`. After a failed country lookup a point in the US boxes goes to NIFC, and an empty
  answer is not confirmed as covered. Alaska's islands west of 180° count as inside for `source: "nifc"` only.
- **NIFC lists**: a cut list (ArcGIS transfer limit) is stated at every `detail` and has no ✅. A failed list of
  incidents is a ⚠️ line, not an error, and is not cached. A failed list of outlines is an error. Planned burns are not
  asked for.
- **A fire in both lists** is shown once, with its outline and the lower containment. A mapped fire with no usable place
  takes the point of its incident entry. The type is wildfire when either list says wildfire or complex, and the line
  names both.
- **Numbers**: miles come from the kilometres as shown. The containment bar shows full tenths. The size is decided at
  one decimal, so 9.9 acres is under the limit of 10. Mapped and reported size are both printed when the larger is more
  than 1.1 times the other, with a decimal when whole acres are the same. The reported one is the larger of the
  outline row and its incident entry, and stands alone, marked as reported, when there is no mapped size. A size above zero never prints as 0, and a discovery ahead of the clock has no day count. The level goes by the distance at 0.1 km.
- **Old fires** need all four: no containment figure, `Days Active` of 31 or more, the largest published size under
  1,000 acres, and a usable date. An incident entry with a figure, a larger size or a newer date keeps the fire in the
  assessment.
- **Sentences of the assessment**: it names a level-setting fire that is not listed, a distance to a point of origin, an
  unknown type, small reports that are not included, and an incomplete list in the "all contained" sentence. At the same
  distance an outlined fire goes first. When a nearer fire sets the level only because its incident entry has the lower
  containment, the fire that would have set it is named too (`Another wildfire, … is not reported as contained
  either.`).
- **FIRMS**: both satellites are read and merged, so a fire seen on two passes counts each detection. A circle that no
  regional file covers whole reads the worldwide file (about 7 MB for each satellite). A satellite is left out after a
  day (keyless) or two UTC days (keyed), or when its worldwide file is empty. When freshness cannot be checked, it is
  included and named.

## Saved-location tools

`save_location`, `list_saved_locations`, `get_saved_location` and `remove_saved_location`. In TOOLS.md: headings 14 to
17 and `## Using Saved Locations with Weather Tools`. The modules are `locationStore.ts`, `savedLocationsHandler.ts`,
`savedLocationShape.ts` and `locationResolver.ts`.

**The file** is `~/.weather-mcp/locations.json`, one object with an entry for each alias:

```json
{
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

**Saving**

- Aliases are lowercased and trimmed, 50 characters at most.
- Coordinates and every metadata field are type-checked before any write, on every branch, in the handler and again in
  `LocationStore.set()`.
- Geocoding uses the shared `GeocodingService` (Census.gov → Nominatim → Open-Meteo), the same lookup as `city_name`.
  The Nominatim leg is limited to 1 request a second. For a bare name, one optional Open-Meteo request finds other towns
  of that name, which the answer names and nothing stores.
- If the alias exists and no location details are given, only the given fields change: `description`, `alternateNames`
  and `notes` stay when omitted and are cleared by an explicit `""` or `[]`. A new location needs `location_query` or
  latitude and longitude. `name` cannot be cleared; empty means omitted.
- `activities` (optional): strings, lowercased and trimmed, 50 characters each and 20 at most, empties dropped.

**Reading and writing the file**

- *No cache.* `load()` reads and parses the file on **every** operation and returns a fresh object. A save in one client
  is visible to the others with no restart. The store once cached on first read; an instance then wrote its stale copy
  plus its change, and deleted what another instance had saved meanwhile.
- *Atomic replace.* A write goes to a temp file in the same directory, is `fsync`ed, then renamed over the target, so a
  reader sees the old file or the new one. The buffer is written to completion before any `fsync` or `rename`, so a
  short write is never published as a success.
- *Permissions.* A fresh file is `0600` and a fresh directory `0700`. An existing file's bits are carried across the
  rename and never migrated. An existing directory is never touched.
- *Symlinks.* A symlinked `locations.json` stays a symlink and its target is replaced. The link chain is walked, never
  `realpathSync`, which cannot tell an absent path from a dangling link.
- *Refuse on unreadable.* `ENOENT`, and only `ENOENT`, means an empty store. Any other read failure, a parse failure, or
  a top level that is not a plain object throws `LocationStoreUnreadableError` from every read and every write,
  `clear()` included. **The store never overwrites a file it could not parse.** A failed save leaves the previous file
  intact and no temp residue.
- *Regular files only.* The file is read through `readRegularFileSync` (`src/utils/regularFile.ts`). It follows a
  symlink but refuses anything that is not a regular file (a named pipe would block every tool) and a file over 16 MiB.
  The analytics salt uses it too (64 KiB). New code that reads a file in `~/.weather-mcp/` uses it.
- *The last writer wins across processes.* There is no lockfile. The read, change and write are one synchronous run, so
  the window is microseconds between two people with two clients. The loser loses one update and the file stays valid.
- *Keep the store synchronous* (G20). That argument rests on it. Do not make these methods `async`, and do not put an
  `await` between a caller's read and its `set`. `savedLocationsHandler.ts` reads its merge base again *after* the
  geocoder await for exactly this reason.
- *Own keys only.* `load()` returns a null-prototype object on both of its return paths, and `get`, `has`, `set` and
  `remove` look an alias up by own key, so any lowercase alias round-trips, `__proto__` and `constructor` included. The
  two layers are redundant on purpose. Do not rebuild the object with spread: `{ ...parsed }` restores
  `Object.prototype`, and then `locations['__proto__'] = record` hits the setter and the entry is never written.

**Damaged entries** (the file is edited by hand)

- An entry that is not an object (`null`, `0`, `""`, `false`, a string or an array) is present and broken on read, and
  absent on write. `isSavedLocationEntry` (`src/utils/savedLocationShape.ts`) is the one definition; no site writes its
  own `typeof` test. Presence is the own key, never truthiness.
- On a read it is refused by name and never treated as absent. The resolver throws `SavedLocationCoordinateError`, so
  `WEATHER_DEFAULT_LOCATION` is never geocoded instead. `get_saved_location` names it. The alternate-name scan and the
  lightning pre-warm skip it.
- On a write, `save_location` with location details replaces it, and a metadata-only save over it is refused.
- A key with a capital letter or an outer space is matched by no call (`isAddressableAlias`), though an alternate name can lead a
  weather tool to the place. The list says so, and the
  "not found" errors name it apart from the available ones (`storedAliasesText`). It is never changed or dropped.
- A malformed field of an entry is named by the renderers and the entry is never dropped. The resolver refuses only a
  bad coordinate.
- A malformed stored field is not carried forward. A save reads stored optional fields through `readStoredMetadata`; a
  field of the wrong type is left out of the written record and named in the response, unless the call supplies it.

**Size limits** are write-only constants in `savedLocationShape.ts` (`SAVED_LOCATION_TEXT_LIMITS`,
`SAVED_LOCATION_LIST_LIMITS`, `MAX_SAVED_LOCATIONS`).

- The handler enforces them (its message names the parameter), and `LocationStore.set()` again before the file is read.
  The describer applies none of them, so an oversize entry still lists, shows and resolves.
- The limit of 100 locations binds **creation only**. An update, a replace and a remove work at any count.
- There is **no exemption for an unchanged field**: a write to an alias whose stored field is over its limit is refused
  until the same call shortens or clears it.

### Details of the saved-location answers

- `name`: empty counts as not sent. It keeps the present name, or takes the one from the lookup, and cannot be cleared.
- An update of details is refused as a whole when a field beside it is unknown (`state`), a coordinate stands alone or
  is quoted, or the query is not text.
- The limit of 100 is for a new alias only. A stored field over its limit still works, but the next save to that alias
  is refused until the call shortens or clears it.
- A repair says `Replaced a saved entry that could not be read.`, or names the field that was not kept.
- An entry with no usable coordinates is refused by every weather tool by its alias, also as `WEATHER_DEFAULT_LOCATION`,
  and is never looked up as a place name. A date that cannot be read shows as `not known`.
- `remove_saved_location` is idempotent. The three tools that never geocode reach no outside service.

## get_aviation_weather

In TOOLS.md: `### 18. get_aviation_weather`. For an ICAO `station` or a location, never both. `full` and `all` presets.
The summary does not reach it.

- SIGMETs and G-AIRMETs whose area contains the point. A SIGMET that is issued and starts later is listed apart, never
  as valid now. G-AIRMETs cover the contiguous US only.
- The TAF (own or nearest, raw and decoded by field name), the TAF airport's raw METAR (its age in the heading from 2 h
  on), and PIREPs within 100 nm and 3 h.
- A `station` with no TAF has its own METAR before that of the TAF airport, each under its own code: one METAR request
  more, whatever the station's record says it sends. With no report of its own the answer is as without it; a failed request is one line. When
  the TAF lookup failed there is no METAR section, because nothing says that the station has no TAF.
- A decoded line never says less than the raw text beside it: tops "above" a level are not "up to" it, the second
  hazard value of a PIREP is named, and a ceiling layer with no height is never "no ceiling", nor left out beside a
  layer that has one.
- Aviation units and Zulu times, whatever the unit settings.
- **Hazards are contract**: a failed, empty, oversize, cycle-changing or untestable feed is never "none". METAR and
  PIREPs are garnish.

### Details of the get_aviation_weather answer

- **SIGMET block**: hazard code with an English gloss, qualifier, FIR, office, series, altitude band, valid times, raw
  text. An area across 180° is tested on both sides. One that starts later and cannot be tested is named with its start.
- **G-AIRMET block**: hazard with gloss, product (SIERRA, TANGO, ZULU), severity, `amended`, altitude band, snapshot
  time and `Due to:`. There is no raw text. Freezing-level contour lines are not areas and are never listed.
- **An advisory that cannot be tested** is named, 10 at most and the rest counted, the nearest first, with the distance
  of its nearest stated point. Nothing is left out because of the distance. Many have one position only (a volcano).
- **The area test** for G-AIRMET coverage is wide on purpose: Juneau, San Juan, Toronto and Mexico City are inside it,
  so their "none" is conditional.
- **TAF**: the nearest airport is searched in boxes of 0.5°, 2° and 5°. 40 decoded groups at most, read from the fields
  by name. AWC sends a mixed weather group in parts (`-SNRA` as `-SN -RA`) and can invent one (`GR` from the `GRID` of a
  remark). So the raw text is read into its groups first, up to its first `=`, remark or note on
  amendments (`AMD …`, `LAST …`), and the weather of a line comes from
  the one raw group with the same change, chance and times. That needs a certain forecast (`certainWeather`): station, issue
  time and period in the header, a text that is read in full, one row for each raw group and no other row, no row skipped or
  behind the limit of 40, and change, chance and times of their own type. Else, and where two groups are alike, a line has
  the words of AWC that stand whole in the body. Station, issue time and what follows such an ending are never weather, nor is
  a field that is no text. A change that is no text reads `change type not stated`.
  Wind shear (`wshearHgt`, `wshearDir`, `wshearSpd`) and layers of type `TCU` or `CB` are named in the line of
  their group, also beside `no ceiling`; only a known cover code is printed. A group with no cloud list, with a cover that is not
  known, or with a vertical visibility that cannot be read, never says `no ceiling`.
- **Weather in force (TAF)**: a BECMG that states no weather does not end it. AWC carries the words of the last initial, FM
  or BECMG group into its row (80 of 80 such rows with weather, in 907 bulletins of 2027-01-01), and the line has them in the
  raw form of that group. When AWC carries anything else, or nothing while there is
  weather, the forecast is not certain. AWC sends `NSW` for CAVOK, and it is
  shown. Into FM, TEMPO and PROB nothing is carried; INTER did not occur and is treated as TEMPO.
- **Weather left out (TAF)**: when a word of AWC is dropped in a forecast that is not certain, or a weather word of the body
  stands in fewer lines than groups, one line says that the decoded lines may leave out a part
  of the forecast (weather, wind or cloud; a slip in the text can cost any of them). It stands too when the
  text has weather and AWC did not carry it into a BECMG, or sent more or fewer rows than the text has groups. No other
  forecast has it. The `GR` that AWC makes of `GRID` and the `NSW` that it sends for CAVOK do not count.
- **PIREPs**: one with no usable time or place, or over 5 minutes ahead, is left out and counted. At 400 reports, the
  feed's maximum, a line says that older ones can be missing.
- **Cache**: TAF and METAR 10 minutes, station details 24 hours, hazard feeds and PIREPs 5 minutes, the feeds whole for
  all places.
- **Exact sentences.** Only a complete check gives `No SIGMET contains this point.` or `No G-AIRMET contains this point
  …`; with a SIGMET that starts later it is `No SIGMET that is valid now contains this point.` The others:
  - An unreadable area or time: `No SIGMET with a usable area contains this point (<tested> of <current> current SIGMETs
    tested).`, `No G-AIRMET with a usable area contains this point.`, and at the end `These could not be tested against
    this point. This is not an all-clear for them.`
  - A failed feed: `SIGMETs could not be retrieved (<reason>). This is not an all-clear.` A failed G-AIRMET hour has a
    line of its own, with its snapshot time, or with the forecast hour only when the answered hours do not fix one
    cycle, the cycle is 5 h 30 min old or more, or the feed is over 2,000 items.
  - An empty feed: `… Treat this as unconfirmed, not as an all-clear.`
  - Not current, when the next snapshot is over 3 hours away or the newest one is over 3 h 15 min old: `The G-AIRMET
    feed is not current: its latest snapshot is valid <time>.` or `… no snapshot has a usable valid time.`
  - Clearly outside the G-AIRMET area: `This point is outside that area, so this tool has no AIRMET information for it.
    This is not an all-clear. This tool reads no AIRMET product for Alaska, Hawaii or any other region.`

## get_space_weather

In TOOLS.md: `### 19. get_space_weather`. NOAA SWPC. `full` and `all` presets (aliases `space_weather`, `aurora`, `kp`).
The summary does not reach it.

- Four global files, no coordinate sent, never retried. Four independent sections, each failure a "not an all-clear"
  line. `isError` only when all four files fail.
- *Now*: planetary Kp for the current 3-hour period (observed or estimated), with NOAA's published G, R (radio blackout)
  and S (solar radiation storm) scales. An ended or missing period is stated, never quiet.
- *Watches and warnings*: those in effect, computed per call from the message log, and the alerts and summaries of the
  last 24 h. An unreadable watch or warning is named, never "none in effect". A warning that is issued and not started
  yet is in its own list, never in effect.
- *Outlook*: a max-Kp line for the rest of the current UTC day (missing periods stated, never quiet), then a row per
  later UTC day with NOAA's forecast G scale and its R1-R2, R3+ and S1+ probabilities. A day with missing periods reads
  `at least Kp …` with the count. A day with none, before a later row, is stated. The single period that ends every file
  shows only at storm level.
- *Aurora*: the OVATION probability of aurora overhead at the nearest 1° cell, with a local darkness line (Sun below
  −12°). Within 5° of the equator, a line under a number above 0 says that it is no sign of aurora. A grid valid for
  more than 3 hours ago keeps its number, with a line that it is old; one with an unreadable time is refused. No visibility
  verdict; cloud cover is not included. UTC times.

### Details of the get_space_weather answer

- **Kp now** is the observed or estimated row whose 3 hours hold the present time, never a predicted one. A scale whose
  entry is not of today (UTC) reads `not published`. When the level of the Kp and the published G differ, a sentence says
  that the first is for its 3 hours and the second for the time beside it. No value is changed.
- **Watches**: only the newest counts. **Warnings**: in effect to the end of the valid-to minute; an extension replaces
  its warning, from its own start when that is later; a cancelled one is not in effect. A `CANCEL` headline removes a
  message only by a readable serial.
- **Unreadable messages** are named, and their kind then never reads `none in effect`.
- **Last line of a full list** names the strongest entry left out, for each scale, by the measured peak or else the
  threshold.
- **Outlook**: a day with some of its eight periods has `at least`; a day with none before a known day reads `not an
  all-clear`. A last single period is listed only at a storm level. From 21:00Z there is no line for the rest of today.
- **Aurora**: within 5° of the equator the grid can give up to 8 %, and a line says that it is no sign of aurora.

## get_agricultural_weather

In TOOLS.md: `### 20. get_agricultural_weather`. `full` and `all` presets (aliases `agriculture`,
`agricultural_weather`, `farm`, `soil`, `gdd`). The summary does not reach it.

- The next 7 days from DWD ICON through Open-Meteo, modelled for the grid cell. Contract: a failed or unreadable
  forecast is an error result.
- Daily GDD, ET0 and precipitation; daily mean soil temperature at four depths and soil moisture in five layers. A mean
  needs 24 distinct hours, none repeated, for the local date.
- `crop`: corn and soybean base 10 °C capped at 30 °C (modified method); wheat 0 °C; cotton 15.6 °C; none 10 °C.
  Disclosed as project heuristics. `base_temperature` replaces the crop, with no cap, −20 to 40 °C.
- `start_date` (UTC today − 366 to + 1, checked before any request) adds a season-to-date GDD total from the Open-Meteo
  archive through the day before the forecast's first date, or the forecast days only when it is not before that date. The
  projection names the last day used and counts the days before it with no value. A
  failed season part is one fixed line, never `isError`.
- A grid cell whose soil moisture is all 0 in every layer gets one water-or-ice line instead of the soil tables.
- It takes `units`, `temperature_unit` and `precipitation_unit` only. Another unit option is ignored.

### Details of the get_agricultural_weather answer

- **Checks** come before the location, so a refused value makes no request. `start_date` is checked against the UTC date
  with one day of slack, for places that are already in tomorrow.
- **Totals** come from unrounded values and can differ from the sum of the rows. °F-days are °C-days × 1.8.
- **A soil mean** needs 24 different hours of the local day, else `—`.
- **Water or ice**: every moisture value in all five layers is exactly 0. A section with no values at all says `Not
  available`, never water.
- **Season**: the archive from `start_date` to the day before the forecast. With a date of today or later there is no
  archive request and no projected line. A failed archive is one fixed line and no `isError`.
- **After midnight** a stored forecast covers 6 days and says so; the season then runs through the day that ended.
- **Refused bodies**: a series of the wrong length, another unit than °C, mm or m³/m³, or not exactly 7 dates in a row.
  Never cached.
- Not in this tool: crop coefficients, a water balance, other crops, horizons or models, season totals of ET0 or rain,
  measured soil networks.

## get_climate_trend

In TOOLS.md: `### 21. get_climate_trend`. `full` and `all` presets (aliases `climate_trend`, `climate`). The summary
does not reach it.

- The observed trend per decade in annual mean temperature and annual total precipitation at a point: ERA5 through the
  Open-Meteo archive, one grid cell. Contract: any failure is an error result.
- `start_year`: 1950 to the last complete year − 29 (the last complete year is the previous UTC year). Checked before
  any request.
- OLS over complete years only, with a 90 % range adjusted for lag-1 autocorrelation (Student t, real df). The range is
  withheld below 10 effective years. Fewer than 30 counted years give a not-enough line for that variable, not an error.
  The verdict comes from the displayed bounds.
- Four fixed disclosures: ERA5 is not a station; the years before 1979; reanalysis precipitation; not a projection.
- One archive request of about 397 of Open-Meteo's 600 per minute: one attempt, never retried, with its own rate-limit
  text.
- The annual table is cached per 2 dp cell and last year, and sliced by `start_year` at read time. It is kept on disk
  (`ArchiveTableStore`) once every year is complete and the last year is closed.

### Details of the get_climate_trend answer

- **Method**: least squares over complete years. The 90 % range allows for persistence: lag-1 autocorrelation `r1` of
  the residuals over pairs one year apart, floored at 0; effective years `n × (1 − r1) / (1 + r1)`; Student t at 0.95
  with `n_eff − 2` degrees of freedom, not rounded. Under 10 effective years the range is withheld and there is no
  verdict.
- **Verdict** goes by the two bounds as shown, in the unit of the call, so imperial and metric can differ at a rounding
  edge. `0.00` is no clear trend.
- **Years**: 10 excluded ones are listed, then `and N more`. Fewer than 30 counted years is an answer, not an error.
- **Request**: at 2 dp with `models=era5` and no unit parameter; °C and mm are checked in the answer. One request counts
  as about 397 of 600 a minute, so about 12 new places an hour and 25 a day, shared with the other archive requests from
  the same address. One attempt, never repeated.
- **Cache**: one table for each place and last year, from 1950, cut by `start_year` when read.
- Not in this tool: projections, seasons or months, other variables, station records, an end year.

## Prompts and server instructions

In TOOLS.md: `## Prompts and server instructions`. The module is `src/server/prompts.ts`.

- `compare_places` compares like for like, with one forecast for each place, and names a place that failed. A blank
  `dates` counts as absent.
- A refusal is JSON-RPC `-32602` and names the argument, never its value: missing, blank or too long, a control or
  formatting character, an unknown prompt, or one whose tool is disabled. A value that is not a string is refused by the
  protocol layer (`-32603`).
- Each value is put in the message JSON-quoted. A prompt request is logged with its name and argument names only.
- The instructions are one ASCII paragraph. The sentence about `get_weather_summary` is there only while that tool is
  enabled. Without `get_alerts` they, and the notes that name the tool, send the reader to an official website or the
  national weather service.
- Prompts and instructions are not part of `tools/list`.
