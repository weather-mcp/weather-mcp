# Tool Contracts

What each tool must keep true, for people and assistants who change the code. It gathers the limits, the waits, the
routing and the failure rules of one tool in one place.

- **Before you change a tool, read its section here**: `grep -n '^## ' docs/TOOL_CONTRACTS.md`, then read from that line
  to the next `## `.
- Parameters, example output and the user's view are in [TOOLS.md](./TOOLS.md). Each section names the headings there.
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
- A flash flood warning with the damage threat `CATASTROPHIC` passes the gate with any severity. It comes after an alert
  that passes by the CAP fields.
- A message that NWS marks as a test never sets it off. Real alerts are looked at first. A test that alone passes the
  gate gives a "not a real alert" notice.

**Normals** (`include_normals`, global): a US point takes NCEI with a token, else the nearest RCC ACIS station within 25
km, else normals computed from Open-Meteo.

**`compare_models` and `ensemble_spread`**: five-model agreement, or ECMWF ENS member spread, instead of one forecast.
They exclude each other and are daily only.

- `Good` agreement is never given when all models are wet and their amounts are far apart (three times and 5 mm or 0.2 in).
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
- *Liquid precipitation amount*: per period on the NOAA daily path, from the NWS gridpoint, shared out by the overlap of
  the intervals, shown when the display value is not zero. Not hourly, not in the summary.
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

## get_current_conditions

In TOOLS.md: `### 2. get_current_conditions`, and the sections from `## US Drought Monitor line` to
`## Station reports in 48 more countries`.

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
- *Values from the raw text.* When `latest` and the last three reports have no decoded temperature, dew point, wind or
  pressure, and the 25 km search finds no decoded reading, the values are read from the raw text of the newest report
  that reads. All or nothing, same station and minute, and an older raw report must fit it. Never value by value, except
  the gust. Never for office stations. They go into `latest` when it is the same report, so its words, clouds and
  amounts stay. One line says so.
- *Gust.* A gust that NWS leaves out of a decoded report (`null`, flag `Z`) is read from that report's raw text when the
  text's wind speed and direction agree with NWS's. The wind line says so, nothing is computed from it, and a line
  without a gust says nothing about gusts.
- *Visibility word.* `fog`, `dense fog` and `haze/mist` come from the number, but never beside a report that names
  another cause (`presentWeather`, not the weather in the vicinity) and none that fits. No weather named: the number alone.
- *Clouds.* When NWS sends an empty list of layers, `Cloud Cover` is read from the raw text of that same report and says
  so. All or nothing: every group in a known form, heights rising, amounts not falling, all copies equal. `SKC` and a
  height of 000 are refused; remarks are never read. No other line uses these clouds, so the sun wording of the heat
  line stays that of an unknown sky, and no conditions are derived. A missing line asserts nothing.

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
Norway with Svalbard (MET Norway) and South Tyrol in Italy (its province).

- One station: the nearest within 25 km, within 200 m of the elevation in the main answer, and within 25 °C of its
  temperature. The last is a project limit against a broken sensor: compared unrounded in °C, off when the main answer
  has no temperature, one info line when it changes the choice.
- At most 60 min old; Sweden, Germany, Czechia, Latvia and Norway 90. The age is tested again after the last wait.
  Values are raw.
- Temperature, humidity, 10-minute wind and gust, and precipitation with its own period, named by its end. The note has
  a clause when the amount is 0. No gust from SMHI and DWD.
- In Germany, Slovenia, Czechia, the Netherlands and Norway, a station that the 25 °C rule refuses brings in the second
  one, never a third.
- 6 s wait, counted from the main answer. The country is looked up only after a station qualifies. Where boxes overlap,
  a point with no country code is looked up first, and only that country's provider is asked. A late station list starts
  no request for readings.
- FMI and DMI get a box around the 2 dp point, 5 s cap. The others get no user coordinate.

What is particular to one provider (its requests, caps, quality marks and refusals) stands in the rows of its two
modules: `grep -n '<name>.ts' docs/ARCHITECTURE.md` with `fmiObservations`, `dmiObservations`, `geosphereObservations`,
`smhiCurrent`, `meteoSwissCurrent`, `dwdObservations`, `arsoObservations`, `chmiObservations`, `lvgmcObservations`,
`rmiObservations`, `meteoGateObservations` (KNMI and MET Norway) or `southTyrolObservations`. The limits and the choice
are in `measuredNearby.ts`. Easy to break:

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
- South Tyrol: code `it` in two boxes, so places in Trentino, Belluno and Lombardy near its stations get it too. The
  stations are those of the province's own service, and the heading and credit name the province. Temperature and
  humidity only, because no period is stated for wind and rain. Two reads of the whole province, no coordinate sent. A
  stamp counts only when its `CET` or `CEST` is the one in force at that instant. The values are raw, and the text says
  so. The newest row decides, usable or not, so an older value never comes back. A station list under 100 stations or an
  answer under 50 temperatures is refused, and a list under 220 is held for 10 minutes only.

**Station reports in 48 more countries (WIS2)**: the same garnish section, on the Open-Meteo path only. The country
table is in `src/utils/wis2Observations.ts`.

- The latest SYNOP report of one station from ECCC's Global Replay: one request with a box around the 2 dp point, 5 s
  cap, 6 s wait, a circuit breaker of its own. Core data only.
- The report must match the hash in its message, because BUFR has no check of its own.
- The publisher must be the resolved country (a positive test). At most 120 min old, within 25 km, 200 m and 25 °C.
- Humidity or dew point as sent, wind only as a 10-minute mean, no rain.
- A known other country, the open sea, and the US, Canadian and Singapore boxes make no request. A point with no country
  code, in a country outside the table, costs one request and, except in a border strip, no lookup.
- It shares one country lookup with the measured section above for each answer, a failed one included.

## get_alerts

In TOOLS.md: `### 3. get_alerts`. In [COVERAGE.md](./COVERAGE.md): `## Weather alerts`.

Contract throughout. Alerts are routed by country, and each source below says when a ✅ is allowed. **No change may add
or widen a ✅, or hide a warning that is shown today.** The text is verbatim in the publisher's language unless a line
says otherwise. Everything here that `get_alerts` shows, the summary shows too.

**US (NWS) times**: Updated, Effective, Expires, Onset and Ends are formatted by the server in the zone of the place and
follow its 12-hour or 24-hour setting; the tool has no clock parameter, and the summary passes the clock of its call. No
decision reads the formatted text. NWS's own prose stays as published.

**Other times that the server formats** follow the same setting, through `clockText`: Google's (moved to the offset of the
alert; with no usable offset the time stays as published), the update time of an ECCC marine zone (UTC), and the validity
and publication of the avalanche bulletins of SLF, Austria and Italy. The clock is a required argument on the way, so a
caller cannot forget it. All other times print as published (`formatPublishedTime`), in both settings.

**On every CAP source** (the national feeds and MeteoAlarm)

- An expiry that names no certain moment never ends a warning.
- On the national feeds, a warning with an unreadable `status` counts as not loaded while it would be in force. So does
  a message marked `AllClear` that names no earlier message. One that names an earlier message is an end: hidden, not
  counted.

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

**No coverage**: every answer that says a place is not covered (no source, an overseas place after its own service's
link, Google's not-covered answer, a point that NWS refuses) links the World Meteorological Organization's map of warnings
and says that an empty map is not an all-clear. An answer for which a source was read never has the link. The server never
asks that site.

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

**EUMETNET MeteoAlarm (38 European countries)**

- Entries that the publisher marks green are not listed or counted. Nor is an `AllClear` entry that names an earlier
  message and ends no later than its own `sent`. One line states how many. Any other `AllClear` entry is a warning,
  because Iceland marks all of its warnings so.
- An entry with a warning but no identifier, or with an unreadable CAP `status`, is counted in a not-an-all-clear line
  and takes the ✅ away.
- `headline` and `areaDesc` can hold one `&amp;` too many. `decodeDoubledAmpersand` (`src/utils/upstreamText.ts`) undoes
  exactly one, in one pass, only in those two fields, before `singleLineText`. Never run a general entity decoder there:
  it could write `<`, a backtick or a line break.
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
- *India*: the drawing is in a separate file for each alert. When that file fails, the warning is listed at country
  level. A drawing over 2 MB, up to 12 MB, is read last, 12 s at most, never while a listed document is missing, and
  only places a warning over the point: when it does not cover it, the warning stays listed at country level and a line
  says so. A file with a damaged or misplaced shape never leaves its warning out: that warning is always printed and
  takes no place in the limit (`isReread`).
- *Mexico*: Spanish. A point outside every drawing gets no ✅ while a warning is in force. The others are listed one line
  each (event, severity, states as published), because SMN draws only parts of the states it names.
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
| Never a ✅ (`withholdAllClear`): a fully read, empty list prints the reason and says it is not an all-clear | PH, CM, EG, DZ, DO | PH: only flood advisories and cyclone warnings were seen in its list. CM ends some warnings hours before their own text does. EG sends few warnings through the feed. DZ: its list could not be compared with the service's own map. DO: its index holds only the 50 newest messages, almost all about floods and rain |
| The empty answer speaks of the publisher's feed alone (`scopeEmptyAnswerToFeed`) | PH, DO, DZ | |
| Warnings beyond the display limit are named by area (`nameAreasNotShown`) | DO, DZ | |
| A block that ends later in another language counts as not loaded in between (`countLongerTranslation`) | DZ, India, Colombia | DZ shows the English block of a three-language document |
| The description is printed at `standard` too | TC, BW, BZ, MG, NG, CR, EC, PA, PY, LY, QA, BH, TZ, CM, EG, DO | Their area line can be vague or wrong |
| An expiry not after the issue time counts as not loaded for 24 h, for the whole country, never a ✅ | NG, SB, Thailand, TZ, CM, EG, DO, DZ | |
| Spanish text | CR, EC, PA, PY, DO | A PY warning may not name its place |
| Arabic text | LY | |
| No `**Sender:**` line | TC, BH | |

- *Dominican Republic with a Google key*: both lists are asked together and shown, INDOMET first, because Google's
  coverage there is in doubt (`GOOGLE_UNCONFIRMED_COUNTRIES`). INDOMET's failure stays an error unless Google has an
  alert.
- *One feed per language*: TC (English, Haitian Creole, Spanish); QA, BH and EG (English, Arabic); TZ (English,
  Swahili); CM (French, English). A ✅ needs every feed. A failed one is named, and is not `isError` unless all fail.
  - In TC and BH, a translation is one headline line under its original when onset, expiry and severity agree, else an
    entry of its own.
  - In QA, TZ, CM and EG, every message is an entry of its own, because equal times there do not prove one warning.
    `matchTranslations` is set only after a replay of that publisher's history.

**JMA (Japan)**: matched to the point by class10 warning area from a committed geometry artifact, with the Japanese name
verbatim and an English gloss where known.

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

## get_historical_weather

In TOOLS.md: `### 4. get_historical_weather`, with one `## Measured …` heading per country. In COVERAGE.md: `##
Historical weather`.

- **Sources**: the Open-Meteo archive from 1940, global; NOAA for recent US dates. The NOAA rows have no precipitation
  amounts and no gusts, and one line above them says so and that it does not mean there were none.
- **SPC preliminary storm reports**: automatic for US points and ranges up to 7 report days, from 2011-10-01, within 25
  mi.
  - A failed or not-published day has its own line. Never an implied all-clear.
  - A report day ends at 12:00 UTC on the next date, so the file of the day before the first date is read too, for the
    reports whose local date is in the range only: 8 files at most. That day has a block of its own only when it has a
    report or could not be read whole.
  - A report from the night names its local date. An empty day whose night stands in the block above speaks for the
    hours from 12:00 UTC on alone.
- **Degree days**: an automatic heating and cooling totals line on the Open-Meteo archive output. Base 65 °F / 18 °C,
  (high + low) / 2, rounded once, N-of-M usable days.
- **Official daily station record (RCC ACIS)**: garnish section after the storm reports, on both paths, for US points
  (states and Puerto Rico).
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

Each country's hours, marks, station tries, request limits and first year stand under its `## Measured …` heading in
TOOLS.md, under `### Measured values in …` in COVERAGE.md, and in three places in ARCHITECTURE.md: the row of the shared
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

## get_weather_summary

In TOOLS.md: `### 5. get_weather_summary`. The modules are `weatherSummaryHandler.ts`, `unreadParts.ts` and
`otherReads.ts`; read their rows in ARCHITECTURE.md before any change to the choice between tries.

- Current conditions, forecast and alerts, with air quality and lightning on request. The alert banner stands **once**,
  above the summary's own header, never once per section.
- The sections run at the same time, share NWS point and station lookups that overlap, and are joined in the order of
  `include`.
- A NOAA forecast that times out hands over to MET Norway. `get_forecast` is unchanged.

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

## check_service_status

In TOOLS.md: `### 7. check_service_status`.

- A reachability check for NOAA and Open-Meteo. Each probe reads its own HTTP status, so a rate limit, an error answer,
  an empty answer and no answer render apart. No answer on both points at the local network first.
- It names the upstreams that it does not probe, and gives the cache metrics.

## search_location

In TOOLS.md: `### 6. search_location`. Location search with Nominatim (OSM).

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
  - RAP model smoke about 8 m above the ground, now and the highest hour per local day (three at most), shown only from
    5 μg/m³ (project limit), from a run at most 30 h old. No band, no advice.
  - One NWS map-service request at 2 dp, 5 s cap, 6 s wait. A known non-`us` country makes no request.
  - A 0 can also mean outside the grid, so it is never printed. Absence is never clean air.
- **Model values are never called an observation**: Open-Meteo's values stand under `Modelled Values For`, with one line
  that names CAMS and Open-Meteo. It speaks only for values with no other source named, because AQHI and PSI are measured.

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
- **Modelled section** (worldwide, below the observed one): garnish, 12 s wait. Sea surface temperature, and the next 48
  hours of high and low tide as hour windows (Open-Meteo Marine, against global mean sea level, not for navigation). The
  tide list is left out where the CO-OPS list renders.

## get_weather_imagery

In TOOLS.md: `### 10. get_weather_imagery`.

- Radar and precipitation from RainViewer, global. GOES and Himawari-9 satellite imagery from NASA GIBS.
- `composite: true` returns an MCP image block: a finished radar map over a NASA GIBS base map, the latest GOES GeoColor
  scan (Americas, eastern Pacific), or the latest Himawari-9 clean infrared scan (East Asia, Australia, western
  Pacific). Elsewhere the satellite answer is a no-coverage note.

## get_lightning_activity

In TOOLS.md: `### 11. get_lightning_activity`. Live strikes from Blitzortung.org, global.

- **A quiet sky and a silent feed look the same.** After 30 minutes of watching with no usable strike of the last 30
  minutes from any watched tile (by the strike's own time and by its arrival on the monotonic clock), a safe level reads
  ⚪ UNKNOWN (NO RECENT DATA), never SAFE.
- ELEVATED and above, the first 30 minutes, and outages do not change by that rule.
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

## get_river_conditions

In TOOLS.md: `### 12. get_river_conditions`, with one `## Measured …` heading per country. In COVERAGE.md: `## Rivers`.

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
thresholds.

**Open-Meteo Flood / GloFAS (elsewhere)**: modelled discharge from the cell with the highest 31-day mean. Under 0.1 m³/s
the highest value from today on decides. A sharp rise in another cell is one line, never a flood level.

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
  (`src/utils/firmsProducts.ts`).
- On the keyless path the clock can lie: NASA re-saves a dead product's files every hour, header only, so
  `Last-Modified` stays current. The second signal is the product's `Global` file. When the regional file is empty, one
  ranged read of `Global` (`FIRMSService.hasGlobalDetections`) decides, and a `Global` file with no row excludes the
  product as no-data, named without a date. A regional file can be honestly empty (Alaska in December), so only `Global`
  decides. A failed check fails open.
- The FIRMS Area API counts calendar UTC days, while the flat files are a rolling 24 h.

**Fire Danger Forecast (EFFIS)**: garnish section below a successful FIRMS answer, for a point in the box 25–72°N,
25°W–50°E. Never under a failed FIRMS answer.

- Fire Weather Index and EFFIS's own class for today and the next two local days (ECMWF forecast), one request per day
  at 2 dp, 5 s cap each.
- A masked cell is stated as no value, with no cause given. Absence is never an all-clear.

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

## get_aviation_weather

In TOOLS.md: `### 18. get_aviation_weather`. For an ICAO `station` or a location, never both. `full` and `all` presets.
The summary does not reach it.

- SIGMETs and G-AIRMETs whose area contains the point. A SIGMET that is issued and starts later is listed apart, never
  as valid now. G-AIRMETs cover the contiguous US only.
- The TAF (own or nearest, raw and decoded by field name), the TAF airport's raw METAR (its age in the heading from 2 h
  on), and PIREPs within 100 nm and 3 h.
- A decoded line never says less than the raw text beside it: tops "above" a level are not "up to" it, the second
  hazard value of a PIREP is named, and a ceiling layer with no height is never "no ceiling", nor left out beside a
  layer that has one.
- Aviation units and Zulu times, whatever the unit settings.
- **Hazards are contract**: a failed, empty, oversize, cycle-changing or untestable feed is never "none". METAR and
  PIREPs are garnish.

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
  archive through the day before the forecast's first date, or the forecast days only when it is not before that date. A
  failed season part is one fixed line, never `isError`.
- A grid cell whose soil moisture is all 0 in every layer gets one water-or-ice line instead of the soil tables.
- It takes `units`, `temperature_unit` and `precipitation_unit` only. Another unit option is ignored.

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
