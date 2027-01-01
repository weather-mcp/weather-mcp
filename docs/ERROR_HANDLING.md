# Enhanced Error Handling & Service Status

This document describes the robust error handling and service status checking features added to the Weather MCP Server.

## Overview

The Weather MCP Server now provides comprehensive error handling with actionable guidance and proactive service health monitoring. These features help AI clients and users quickly diagnose and resolve issues, especially during API outages or service disruptions.

## Features

### 1. Enhanced Error Messages

All errors now include:
- **Clear problem description** - What went wrong and why
- **Contextual help** - Specific guidance based on error type
- **Status page links** - Direct links to official service status pages
- **Recommended actions** - Concrete next steps

When a tool refuses a value you sent, the error quotes the value as sent: at most 64 characters, followed by `…` when it was longer, on one line. Line breaks and other control or direction-changing characters are shown as escapes (`\n`, `\u202e`). Leading and trailing spaces are kept, because they are often why the value was refused. The text is never reworded as a network error: `source: "ETIMEDOUT"` answers `Invalid source "ETIMEDOUT"`, not `Connection timed out`.

An error names another tool only while the server has it (`ENABLED_TOOLS`). The messages below are quoted with every tool enabled. With a shorter list, the sentence that names a missing tool is left out: without `remove_saved_location`, for example, a broken saved entry shows only how to repair the file, and the 100-location error ends after its first sentence.

### 2. Service Status Checking

New `check_service_status` MCP tool performs health checks on both APIs:
- NOAA Weather API (forecasts & current conditions)
- Open-Meteo API (historical weather data)

Reports whether each API answered and how (normally, rate limited, with an error status, with an empty body, or not at all), with status-page links and recommendations that depend on the outcome.

## Error Message Examples

### NOAA API Errors

Each NOAA call retries a rate limit (429), a server error (5xx) or a failed
connection up to three times with backoff, waiting at most about 7 s in total,
before you see one of the messages below. Near the end of the tool call's budget a
retry can be skipped (see the budget paragraph below). A connection that times out while it
opens counts as a failed connection and is retried. A request that reaches its
deadline is not retried: it has used either its own timeout (`API_TIMEOUT_MS`) or
what remained of the tool call's budget. The critical-alert banner, fire-weather,
severe/winter-weather, period precipitation amount and timezone lookups make one
attempt only, since they never fail a response. The
river-gauge lookups for `get_river_conditions` (NOAA NWPS) also make one
attempt.

The winter-weather lines read NOAA's forecast-grid snowfall and ice series only
when the series says it is in millimetres. A series in any other unit, or with
no unit, leaves out its `**Snowfall Forecast:**` or `**Ice Accumulation:**`
line and logs one warning (`Unrecognised gridpoint unit; line omitted`) with the
field name and the unit. The forecast still answers, and a missing line is not a
statement that no snow or ice is forecast. A period with no readable amount or time
is skipped and the rest is still added, so a total can then be too low.

The daily NOAA forecast leaves out a period's `**Precipitation:**` amount line
when the forecast-grid read fails, or when the grid's liquid precipitation (QPF)
series does not give a complete, usable amount for that period. A non-empty QPF
series in a unit other than millimetres logs one warning
(`Unrecognised gridpoint unit; line omitted`) with the field name
`quantitativePrecipitation`. The grid read is not retried for this line, and the
forecast still answers from NOAA. A missing amount line is not a statement that
no rain is forecast: the `**Precipitation Chance:**` line gives the likelihood.

The `**Snow Level:**` line under that amount is left out when the grid's `snowLevel`
series has no usable value for all of the wet part that is still ahead (a gap, two
values for one hour, a missing value, an impossible date or height), holds only
zeros, or has more than 500 entries. A non-empty series in a unit other than metres
logs one warning (`Unrecognised gridpoint unit; line omitted`) with the field name
`snowLevel`. There is no retry, the amount line stays, and the forecast still
answers from NOAA. A missing line is not a statement that no snow is forecast.

The Open-Meteo hourly forecast leaves out its `**Sea-Level Pressure:**` line when the value for the first hour
or the one 24 hours later is missing. It leaves out a `**Visibility:**` line when the value is missing or the
answer gives it in a unit other than metres or feet. Neither writes a log line, and a missing visibility line
is not a statement that visibility is good. The snow depth and the freezing level under the hourly rows follow
the same rule, each on its own: with no value or an unknown unit that part is left out, with no log line, and
that is not a statement that there is no snow.

Past weather says `no value for these dates` when the archive has no snow depth for the range, and counts the
days or hours that have one when only some do. A depth in an unknown unit leaves the lines out, with no log
line. Neither is a statement that there was no snow.

All the requests of one tool call share one budget of `max(API_TIMEOUT_MS, 55 s)`,
counted from the moment the tool is called. This is 55 seconds at the default,
under the 60 seconds an MCP client usually waits. A request gets the smaller of
its own timeout and what is left. `get_forecast` on `auto` adds one step: if
its NOAA or Open-Meteo forecast has not arrived 8 seconds before the budget
ends, MET Norway starts then and runs beside it, and the first forecast wins (see
[Open-Meteo API Errors](#open-meteo-api-errors)). Once the budget is spent, each further request
fails at once with that service's timed-out message, the same text as a request
that timed out on its own, because at the tool's level it did. For example, behind
a proxy that never answers, `get_alerts` in the US answers at 55 s with:

```
NOAA API Error: The NOAA weather service is temporarily unavailable. Please try again in a few minutes.
```

A retry is not started when the time left could not fit its wait and the retry itself. You then
get the service's error at once, rather than a timeout after a wait that could not help. This holds
for every retry described in this document. For `get_forecast` on `auto`, a NOAA retry skipped
because its wait would have reached the last 8 seconds hands off to MET Norway, as a NOAA failure in
those 8 seconds does. An Open-Meteo retry skipped this way leaves a transient failure, which MET
Norway answers as described under [Open-Meteo API Errors](#open-meteo-api-errors).

When two tool calls need the same data at the same moment, the server sends one
request and both wait for it. That shared request has a budget of its own, the
same length, counted from when it starts, so it never takes on the deadline of
whichever call started it. Each call still answers within its own budget: a call
whose budget runs out first gets that service's timed-out message, while the
request goes on for the other calls and fills the cache. The alert feeds of
India, the Philippines, Indonesia, Mexico, Brazil, Argentina, Thailand, Colombia, Saudi Arabia, New Zealand, the Solomon Islands, the Turks and Caicos Islands, Botswana, Belize, Madagascar, Nigeria, Costa Rica, Ecuador, Panama, Paraguay, Libya, Qatar, Bahrain, Tanzania, Cameroon, Egypt, the Dominican Republic and Algeria are the one exception to "timed-out
message": a call whose budget ends while a feed is loading gets the alerts
loaded so far, with the rest counted as could-not-be-loaded and the note that
this is not an all-clear.

The same count and note also cover one case that is not a failed request. A
warning from Nigeria, Thailand, the Solomon Islands, Tanzania, Cameroon, Egypt, the Dominican Republic or Algeria whose expiry is not after
its own issue time is counted as could-not-be-loaded for 24 hours after that
issue time, and the answer shows no ✅ anywhere in that country. These publishers
(except Egypt and Algeria so far) have sent new warnings with a wrong date, often that of an earlier warning, and
the server cannot tell when such a warning ends. After 24 hours it is treated as
expired. It is not an error result.

A warning from any national feed whose CAP `status` cannot be read is counted in the same way for as
long as it would be in force, because it can be a real warning or a test. The answer shows no ✅, and
it is not an error result. The file is read again at the next refresh, so a corrected one is shown.
A message marked as an all-clear (`responseType` `AllClear`) that names no earlier message is counted in
the same way, because some publishers put that mark on a new warning.

They also cover warnings that SMN Argentina refuses because of its request limit. After
a refusal the server asks for no warning document for 11 minutes, because each request
during a refusal makes it last longer. The warnings that it did not ask for are counted
as could-not-be-loaded too, and the answer says when to ask again. It is not an error
result.

Six countries have one feed for each language: the Turks and Caicos Islands (English, Haitian
Creole and Spanish), Qatar, Bahrain and Egypt (English and Arabic), Tanzania (English and Swahili)
and Cameroon (French and English).
When some of a country's feeds cannot be read, for any reason, `get_alerts` and the alerts
section of `get_weather_summary` still answer from the others. It is not an error result. The
answer shows no ✅, and one line names each language that is missing:

```
⚠️ The Haitian Creole edition of the TCI Emergency Alerts service feed could not be read. A warning sent only in that language is not shown — this is not an all-clear.
```

With no warning in force in the feeds that were read, the answer then says:

```
ℹ️ No alert in force among those that could be read.

Checked against TCI Emergency Alerts service's public CAP feeds in English and Spanish. The Haitian Creole edition was not read, so this is not a full all-clear.
```

A summary can ask for the alerts more than once (see below). When a feed was read at one try and fails at a later one, its
warnings that are still in force stand at the end of the answer, under **Read shortly before, from the Arabic edition**. The line is then:

```
⚠️ The Arabic edition of the Bahrain Meteorological Directorate feed could not be read again. 1 warning message from a read of it shortly before stands at the end: it can have been withdrawn since, and another one can be missing — this is not an all-clear.
```

With no other warning in force, the headline is `⚠️ 1 active warning message from a read shortly before`. One warning can stand there twice, once in each
language. `get_alerts` alone never has this block.

The next call tries the missing feed again. Only when every feed of the country fails is the call an error,
with the message for the main feed (French in Cameroon, English in the other five), for example
`TCI Emergency Alerts service alert feed returned status 404`.

The answers for Cameroon and Egypt have no ✅ even when both feeds were read and hold no warning. Cameroon
ends some warnings hours before their own text does, and Egypt sends few warnings through its feeds. The
answer says so. It is not an error result. The same holds for the Dominican Republic, whose list has only
recent messages of INDOMET, 50 at most, almost all about floods and heavy rain, and for Algeria, whose list could
not be compared with the weather office's own warning map. The Solomon Islands service does not put every
warning into its feed, so its answers have no ✅ either and name its own site, https://met.gov.sb/.
The same holds for Costa Rica, where IMN leaves warnings out or sends them hours later.
It holds for Madagascar too, where cyclones have a separate alert system.
It also holds for Botswana, whose service has left warnings out of its feed before.
It holds for Panama, whose service has sent a real warning marked as a test.
It holds for the Turks and Caicos Islands, where a warning ended two days before its own text did.
It holds for Belize, whose service often renews a warning only after the earlier one has ended.
It holds for Bahrain, whose service has sent messages with the text of a usual warning marked as tests.
It holds for Thailand, in whose list only heavy rain warnings have been seen.

In any national feed, a message that the service marked as a test takes the ✅ away while it would be in force. It is not
an error result. The line above the headline is, for example:

```
⚠️ 1 message in the DMH-DINAC feed is marked as a test, so it is not listed as a warning: "Lluvias y tormentas". Some services have sent real warnings marked this way — this is not an all-clear.
```
It holds for Qatar, where press headlines name warnings that were not in the feeds.
It holds for Tanzania, where press reports name advisories that were not in the feeds.
It holds for Libya, where a message about strong wind and high waves stood in the feed only marked as a test.

When INDOMET's list cannot be read, `get_alerts` for the Dominican Republic is an error result, for example
`INDOMET alert feed returned status 403`. With `GOOGLE_WEATHER_API_KEY` set, Google is asked at the same time:

- **Google has an alert:** its list is the answer, and it is not an error result. The first line says
  `INDOMET's warning list could not be read, so only Google's alerts are shown. This is not a complete list.`
- **Google has no alert, does not cover the place, or cannot be read either:** the error of INDOMET stands,
  and the line above it says `This is not an all-clear. Check INDOMET at https://indomet.gob.do.`
- **INDOMET was read and Google was not:** INDOMET's answer stands, and Google's part says
  `The Google Weather API could not be checked. This is not an all-clear.` For a refused key it says instead
  what is wrong with the key.

One connection limit is shorter. On every upstream request made directly (not through a proxy), a
connection that does not open within 5 seconds fails at 5 seconds with that service's timed-out
message. Once the connection is open, the request gets its full timeout. An upstream that is down
outright therefore fails fast, rather than at `API_TIMEOUT_MS`. A request sent through
`HTTPS_PROXY` keeps the full timeout for its connection.

A source can close a connection that was kept open for the next request. When a GET is lost in
that way before any part of an answer arrives, it is sent once more on a new connection, inside the same
time limit. A request that goes to an `https:` source through a proxy is not repeated. If that fails too, its error is the one you get. This is not one of the retries that this
page describes: where it says "one attempt" or "no retry", that is still true of the service. Sources
that ration their requests are not asked twice: Nominatim, the Census address search, the Open-Meteo
archive, and the warning feeds of Indonesia, Argentina and Malaysia.

`get_weather_summary` shows each section it could not fetch as
`## <section> (unavailable)`, followed by the line
`⚠️ Could not retrieve <section> data for this location: <text>`. For a service
error, `<text>` is the text the tool itself shows for that error, without the
`<Service> API Error:` prefix and without the help links. For example, a NOAA rate limit
reads `Rate limit exceeded. Please retry in a few seconds.` Any other error's text
is unchanged, and a remote caller (`weather-mcp-http`) still gets text with no host path. The sections run at the same time, so a
source that does not answer does not take the time of the others. When the alerts fail, or a
part of them could not be read, and other sections stand before them in `include`, the alerts are asked again
at the time they would have been asked if the sections had run one after another. When that time is too near the end of
the call, they are asked when the other sections have ended, and once more 8 seconds before the end. So a warning can still be
shown after a short outage; a source that stays down longer than that is still a failure. A part can be one language of a feed, or
the warnings of a second agency for the same place; a failed lookup of the country counts too. Another
part is a document of a warning list that could not be reached, or that a Dutch list left unread because its time was over: only the
documents that are missing are asked for again, and for the Netherlands the short list too. A document that was refused or came empty is asked for
once more, so one that stays refused costs one more request in each summary; the feeds of Indonesia and Argentina are not asked again for it.
One answer is shown, never a mix. There are two exceptions. The first one is marked in the answer: for a country with one feed for each language, the block with the
warnings that a feed gave shortly before. The second one has no mark: a warning of a national feed whose document was read at an earlier try of the same call and could not be read at the newest one,
while the list of that try still names it with the same date and the same link. It is shown as usual, as it would be from the cache, and it is no longer counted as "could not be loaded". That is done only when
the answer gains a warning for the place and still prints every live warning that it printed without it, with the same time of issue, sender and link; so not for a warning elsewhere.
What the call has read decides, by the clock at the end of the call: a warning is not kept when it is over by then, when any try read a cancellation or an update of it (also when a later list lacks that message, and when the answer of that try was refused),
or when a later list left it out or named it with another date or link, even if the newest list names it as before again. Such a warning stays in the count, and the others are still shown.
When one of those that are left is a cancellation or an update of a warning that the newest try shows, or would turn a warning with an entry of its own into a line under another one, that one alone stays out and in the count, and the others are shown.
Each is judged alone, and at most 25 are added, the most severe first, so their order in the list decides nothing and none of them pushes out a warning that the answer shows; the rest stays in the count. When only one of two answers has a warning, that one is shown, unless that warning is over: the later one
read the whole source, or, for MeteoAlarm and the national feeds, its end time has passed; else the one that lacks less, or the later one. In Norway NVE's avalanche level does not count as a warning here:
an answer that has all warnings of another one, and one more for the point, is shown, also when the level could not be read in it. It then says so, and `get_alerts` gives the level. "For the point" is a warning that the answer
places over it, within 5 km of it, or in no clear area; one that it lists or counts as elsewhere is no reason. Neither is one that has ended or that a later try showed to be over (its source was read whole without it, or has a message that
cancels it), and an answer with an older level that differs from one read later, or with the days from before midnight, is not shown for a warning.
MeteoAlarm warnings are never mixed. When another read of the call listed one that the shown answer lacks, a block below that answer names it, or directly above its ✅:
`⚠️ **Another read of MeteoAlarm in this same call also listed 1 warning that this answer does not have in the same form. This is not an all-clear.** It may be over, changed or replaced by now. Check https://www.meteoalarm.org.`
Each warning has a line with its level, areas, time of issue and end: five at most, the highest level first, then the count of the rest, with their highest severity when it is above that of the five. A warning that was cancelled or replaced between two reads is named too.
It is left out only when its end has passed, or when a read after the last one that lists it has the same message as over (cancelled in the full feed, green, or a test): the identifier, the sender and the time of issue must agree. MET Norway and NVE
state an identifier alone, which counts when no other message has it. One that the shown answer prints by name from MET Norway or NVE is left out too, but not one that it only counts there. A cancellation in a short list does not count, so such a warning is named as one that may be over.
A short list of MeteoAlarm in place
of a country's full one counts as a whole answer, so the full list is not asked for again. A source that never answered is asked again when its request has ended (30 seconds
by default). So an alert source that stalls for only a second or more can make the summary take about 30 seconds, and one that never answers
up to 55 seconds. Rare cases remain in which a warning is not read, for example when its source is down at each try. The answer then says that the warnings, or a part of them, could not be read. A part that did not answer within its own wait
is asked again after 30 seconds too, but not an avalanche bulletin of SLF, or of a service in Austria or Italy: the summary does not wait for a level alone. Nothing is asked again when less than 5 seconds are left. A
summary makes no more requests than before when its sources answer; an alert source that keeps failing is asked with two rounds of
retries, or three when another source hangs as well. A lightning section whose time runs out
shows its *Live feed unavailable* note. A spent budget is never an all-clear on
alerts: the alerts section or tool shows the failure, never
`No active weather alerts`. An alert feed whose retry was skipped late in the call is no
different: the summary shows `## alerts (unavailable)`. A tool that makes one request, and every answer that
arrives in time, is unchanged.

#### Service Outage (5xx errors)
```
NOAA API server error: Service temporarily unavailable

The NOAA Weather API may be experiencing an outage.

Check service status:
- Planned outages: https://weather-gov.github.io/api/planned-outages
- Service notices: https://www.weather.gov/notification
- Report issues: nco.ops@noaa.gov or (301) 683-1518
```

#### Rate Limiting (429 error)
```
NOAA API Error: Rate limit exceeded. Please retry in a few seconds.

For more information:
- https://www.weather.gov/
```

The link is the home page of the service that was rate-limited.

#### Geographic Coverage (404 error)
```
NOAA API Error: Location not found

This location may be outside NOAA's coverage area (US only).
```

The text is fixed. The National Weather Service's own wording for the refusal is not
shown. It is written to the log only when `LOG_PII=true`.

#### No Forecast at a Point That NWS Knows (404 error)
```
NOAA API Error: NWS knows this location but gave no forecast for it. It has none for points at sea or on the Great Lakes. For model data, use source "openmeteo".
```

The National Weather Service resolved the point, so it is inside its area, and then answered
the request for the daily or hourly forecast with 404. This is the normal answer for points at
sea and on the Great Lakes. You see the text only with `source: "noaa"`, in `get_forecast` and
in the forecast section of `get_weather_summary`. On `"auto"`, Open-Meteo answers, with a note
that NOAA could not provide its forecast. The error is not cached, so the next call asks again.

#### No Weather Station Listed

For some places it covers, the National Weather Service answers with a station list
that has no station in it. In December 2026 this was so for every place tried in the
area of the Anchorage office, for example Anchorage, Kodiak and Bethel. The server then
asks NWS for the stations of the forecast office and uses the nearest one within 25 km
(15.5 mi) for current conditions. The answer names that station, its distance and its height.
Recent dates in `get_historical_weather` do not use it: the Open-Meteo archive answers, with a
note that NOAA could not provide its observations.

This step is two small requests with 6 seconds for both and no retry. The reads of the
stations have 6 seconds more, all together. On `"auto"`, both leave the fallback its whole request timeout and 5 seconds more
(35 seconds with the default `API_TIMEOUT_MS`). When a tool call has no more than that left,
they are skipped. So on `"auto"`, with `API_TIMEOUT_MS` at 50 seconds or more, they are always
skipped. `source: "noaa"` has no fallback, so there they are never skipped for its sake.
When it gives no reading, `get_current_conditions` on `"auto"` and the current section of
`get_weather_summary` answer from Open-Meteo, with a note that NOAA could not provide its observations. The note does not
say why; the log has one line. With `source: "noaa"`, `get_current_conditions` shows an
error, and its first sentence says what happened:

- The office's list was read, and no station is within 25 km:

```
NOAA API Error: NWS gave no weather station near this location. For model data, use source "openmeteo". For the nearest airport report, call get_current_conditions with source "metar".
```

- The office's list failed or could not be read whole:
  `NWS gave no station list for this point, and the station list of its forecast office could not be read.`
- There are stations near, but none that was asked gave a usable report. A usable report is
  at most 6 hours old, is not dated more than 5 minutes ahead, names no other station, and
  has a temperature in °C or °F:
  `NWS gave no station list for this point, and no station of its forecast office near it gave a recent temperature.`

`get_weather_summary` with `source: "noaa"` shows the same sentences, without
`NOAA API Error:`, under `## current (unavailable)`. The rest of the summary still answers.

When NWS answers with something that is not a station list, or with a list in which no
entry has a station code, the same tools fall back in the same way. With `source: "noaa"`
the first sentence is then `NWS sent a station list that cannot be read.` When only some
entries have no station code, the others are used. If the first entry, the nearest station,
is one of them, `get_current_conditions` says so in its note: `No report could be read from
the nearest station (no identifier); showing …`. `get_historical_weather` then answers from
the Open-Meteo archive with its note, because its rows name no station.

An empty list is kept for 15 minutes, a normal one for 24 hours. The stations of an
office are kept for 24 hours. A damaged list is not kept, so the next call asks again.

#### Empty Forecast (no periods)

NOAA can answer a forecast request normally and send no forecast in it. `get_forecast` treats that
as a failed forecast: no period in the answer has a temperature that can be read, or no period in the days you
asked for holds a value that your call prints. The hourly forecast does not print the long text, for example. With
`source: "noaa"` the tool's error result is:

```
NOAA API Error: NOAA returned no forecast periods for this location. Try again later, or use source "openmeteo".
```

What the empty page could still show stands above that text: a life-threatening alert, the SPC outlook
lines and, with `include_discussion`, the forecast discussion with the Hazardous Weather Outlook. When you sent
a name, the `**Location:**` line with the place that was used stands there too, under the alert. One line
names what is not shown and says that this is not an all-clear:

```
*There is no NOAA forecast to show, so any NWS snow and ice amounts and severe weather chances are not shown either. That is not an all-clear. Call get_alerts for official warnings, and see https://www.weather.gov for the NWS forecast.*
```

The line always names the snow and ice amounts. It names the severe weather chances and the CPC
outlook when the page would have had them, and the solar section, which comes from Open-Meteo, when you asked for it. The same text stands above the error when NOAA was empty on
`auto` and both fallbacks failed. `get_weather_summary` shows the line in its `## forecast (unavailable)` section.

On `auto` you get a forecast from Open-Meteo instead, or from MET Norway when Open-Meteo does not
respond, under a note that NOAA could not provide its forecast. One line under the forecast says what
only NWS gives there:

```
*This forecast is not from the National Weather Service (NWS), so any NWS ice amounts are missing here. That does not mean that no ice is expected.*
```

The line names ice alone on a daily Open-Meteo forecast, which has snow amounts of its own. On an hourly one,
and on a MET Norway forecast, it names snow and ice amounts. It says the same after a forecast request that failed
with a 404 or other 4xx. It does not say that ice is forecast. A place that NOAA does not cover has no such line.

The request is not retried. An
answer with no usable period at all is not kept, so the next call asks NOAA again. The server then logs one warning
(`NOAA forecast has no usable period; not cached`) with the product and the number of entries.

When only some of a forecast is missing, the rest is shown. A period with no wind, temperature,
rain chance, humidity or short forecast that can be read leaves out that line. A temperature with no
unit is left out too. A missing line is not a statement about the weather, and it writes no log line, with
one exception: when no period has a wind that can be read, the server logs one warning
(`NOAA forecast has no readable wind in any period`). A period with no name and no start time that can be read
has the heading `Time not given`. A time with no date, or a date that the calendar does not have, such as 30 February, counts
as one that cannot be read. An Open-Meteo day with such a date has the heading `Date not given`. An Open-Meteo hour with such a time keeps its values under the heading `Time not given`. An entry with nothing in it is left out, and one line gives the number of such entries.

#### Invalid Point (400 error)

`get_alerts` sends every request for Puerto Rico, Guam, the Northern Mariana
Islands, the US Virgin Islands and American Samoa to NOAA, and NOAA decides
which points it accepts. At a point that NWS answers is outside its alert area
(for example Midway Atoll, most of Wake Island or Farallon de Pajaros), NWS refuses the
request with `Parameter "point" is invalid: out of bounds`. That refusal is not
an error result. `get_alerts` and the alerts section of `get_weather_summary`
show a not-covered answer instead:

```
The National Weather Service answered that this point is outside its alert area. No other official alert source was checked for this answer.

⚠️ **This is not an all-clear.** This answer cannot tell you whether alerts are in effect at this point.

Official warnings of many countries are on a map of the World Meteorological Organization: https://severeweather.wmo.int. Not every country takes part, so an empty map is not an all-clear.
```

No other source is tried, and the answer is reused for 5 minutes. The one
exception is a point that reached NOAA because the country lookup failed: then,
when `GOOGLE_WEATHER_API_KEY` is set, the Google Weather API is asked, and its
answer says that the National Weather Service refused the point.

A point whose country is not known and that lies within 41–84° N, 141–52° W
(open water near Canada, such as 70.50, -135.00 in the Beaufort Sea) also has
Environment Canada's marine zones read for it (see
[MSC GeoMet (Canada) Errors](#msc-geomet-canada-errors)). There the refusal
does not say that no other source was checked. It reads:

```
The National Weather Service answered that this point is outside its alert area. This is not an all-clear.

Official warnings of many countries are on a map of the World Meteorological Organization: https://severeweather.wmo.int. Not every country takes part, so an empty map is not an all-clear.
```

and the marine warnings section follows the NOAA footer. Any other
400 from NOAA, with a different detail or on another endpoint, is still an
error result, `NOAA API Error: Invalid request`. It is never an empty alert list, so
it never reads as an all-clear. The same fixed text answers every other 4xx from NOAA
except a rate limit (429) and a not-found (404). The National Weather Service's own
detail is not shown. It is written to the log only when `LOG_PII=true`.

#### Damaged Alert List

If NWS answers an alerts request with a body that is not an alert list, `get_alerts` is an error result:

```
NOAA API Error: NWS answered, but its alert list could not be read. This is not an all-clear.
```

The request is not repeated in the same call. The answer is not kept, so the next call asks again.
`get_weather_summary` shows the alerts section as unavailable with the same sentence. A list in which only some
entries cannot be read is no error: the other alerts are shown, one line gives the number of damaged entries, and
there is no ✅. That list is not kept either.

#### Redirects

The server never follows a redirect. If NOAA answers a request with a 3xx, you see
`NOAA returned status 3xx, a redirect this server does not follow.`, and it is not
retried. No request the server makes is redirected today: the code always sends
coordinates at four decimals, which is the precision NOAA serves without a redirect.

#### Connection Issues
```
NOAA API Error: The NOAA weather service is temporarily unavailable. Please try again in a few minutes.

For more information:
- https://www.weather.gov/
```

You see this message for every failure to connect: an unreachable host or
network, a refused or dropped connection, or a temporary DNS failure. It comes
after the retries described at the top of this section. A request that reaches
its deadline shows the same message without a retry. For `get_forecast` on `auto`, if a NOAA
forecast is still loading when the last 8 seconds of the tool's time budget start, MET Norway
starts beside it. NOAA is not cut: the first forecast wins, and a MET Norway answer carries the
note `NOAA did not answer in time; showing MET Norway model data instead.` and the line on missing NWS snow and
ice amounts (see [Empty Forecast](#empty-forecast-no-periods)). A NOAA failure after
that point waits on MET Norway rather than showing this message at once. A NOAA timeout earlier
in the call still shows this message, except in `get_weather_summary`, where a NOAA timeout or a NOAA
connection that never opens starts MET Norway at once. A NOAA failure when MET Norway fails too shows
this message everywhere.
Possible causes are a problem with your own internet connection or DNS, or an outage at
NOAA. Check your connection, then the planned-outages page: https://weather-gov.github.io/api/planned-outages

`include_fire_weather` on `get_current_conditions` is an optional section. If its
gridpoint fetch fails, the section reads `Fire weather data could not be retrieved
right now; try again later.` and the rest of the response is unaffected. When NWS
gives none of the three fire indices, the section says that, and that it says nothing
about the fire risk. With no mixing height and no transport wind either, it also says
`No atmospheric monitoring data available for this location.`

On the Open-Meteo path, the section's dryness context (vapour-pressure deficit
and topsoil moisture) is best-effort. If Open-Meteo rejects the fire-weather
variables with a 400, the request is retried once without them, and the section
renders the Fosberg index with no dryness context when the index's inputs are
usable. The topsoil line names a
water or ice grid cell only when both of the top two soil layers read exactly 0.
A missing or non-finite 1-3 cm layer is not read as water: the line gives the
value as before. That is the case for a flagged answer cached before the 1-3 cm
layer was requested, until it expires (15 minutes).

The Fosberg index needs the model's current temperature, humidity and sustained
wind. If any of them is missing or unusable, the section reads `Fosberg fire
weather index unavailable — the model's current temperature, humidity or wind is
missing or unusable at this location.` and still shows any dryness lines and the
derivation note. If there is no dryness value either (the 400 retry above
included), the index and dryness part of the section is the one line `Fire
weather inputs unavailable for this location.` The US Drought Monitor line still
follows it when the point is in a US county. Neither case is an error result.

The US Drought Monitor line in that section is left out with no message when
its Census.gov county lookup or its US Drought Monitor request fails, when either
answer is refused (including a map row whose shares contradict each other), or when the newest map is more than 14 days old. There is no
retry, and the server logs one warning. It is also left out when the two lookups
together take more than 12 seconds: the answer waits no longer for it, the
server logs one `info` line (and the usual warning if a request fails later), and an answer
that still arrives is kept for the next call. The rest of the section, the NOAA failure line included, is
unaffected. The line's absence is not a statement that
the county is free of drought. See
[US Drought Monitor line](TOOLS.md#us-drought-monitor-line).

NOAA's drought outlook line below it is left out with no message when the county lookup fails or finds no
US county, when neither map has a drought word at the point, when both maps fail or are
slow, or when all of it takes more than 6 seconds. When one map fails, has a gap at the point, is out of date or has not answered 5 seconds after
the start, and the other one has a drought word, the line stays and says `Monthly outlook: not available here.` or `Seasonal outlook: not available here.`
An answer is refused, and counts as a failure, when it is an error body, is cut off, has an unknown word or a
date that cannot be right, or has two areas at the point that do not agree. There is no retry, and a failure is
not cached. Each map rests on its own: after three failures in a row the server does not ask for
that map for 60 seconds, and goes on asking for the other one.

The server logs `NOAA monthly drought outlook request failed` or `NOAA seasonal drought outlook request failed`
as a warning, `Drought outlook map is out of date` as a warning that names the map, and
`Drought outlook line omitted: wait expired` (no line) or `Drought outlook line incomplete: wait expired` (a slow map
beside a line) as an `info` line. A failed county lookup has one warning, the one
of the county line. No log line has a coordinate, a county or a URL. An answer that arrives after the wait
is kept for the next call. The line's absence says nothing about drought. See
[Drought outlook](TOOLS.md#drought-outlook).

The mountain snowpack section on `get_current_conditions` (USDA NRCS SNOTEL) is
left out with no message when the SNOTEL site list or the site's data cannot be
fetched or read: a timeout, a refused or oversize answer, a body of the wrong
shape, no data for the site, or a snow water equivalent in an unknown unit.
There is no retry, a failed request is not cached, and the server logs one
warning that carries no coordinate, site id or site name. The section is also
left out when the two requests together take more than 20 seconds: the answer
waits no longer for it, the server logs one `info` line (and the usual warning if a
request fails later), and an answer that still arrives is kept for the next call. A snow depth in an
unknown unit drops only the depth, with its own warning. A missing or impossible
median date for the end of the snow drops only that sentence, with no log line. The rest of the
response is unaffected, and when the observation itself fails, the error is the
same as before. The section's absence is not a statement that there is no snow.
See [Mountain snowpack section](TOOLS.md#mountain-snowpack-section).

The `## Measured in Singapore (NEA)` section on `get_current_conditions` comes
from four national files on data.gov.sg: heat stress (WBGT), rain, air
temperature and relative humidity. If one file fails, its line is left out with
no message and the other lines still show. A file fails when its request fails,
takes longer than 5 seconds, or returns an answer that is too large or not
usable. The whole section is left out with no message when all four files fail,
when the country lookup fails, or when the section is not ready within 6
seconds. It runs beside the main report, so the 6 seconds are a limit on the
section, not time added to every call. None of these is an error result, and the
main report is unaffected. A line is also absent, with no failure, when no
station within 10 km has a value or the newest reading is more than 60 minutes
old. A missing line or section says nothing about the heat or the rain. When the
main report itself fails, the error is the same as before and no readings are
shown.

There is no retry, and that includes a rate limit (HTTP 429). Without a key,
data.gov.sg allows 6 requests in 10 seconds, and a first call makes four. The
Singapore section of `get_air_quality` makes two more to the same host, so one
first call of each tool uses all six. A further request in those seconds, or a
second server that starts at the same time, can pass the limit, and some lines
are then missing. NEA's two-hour forecast in `get_forecast` comes from another
address of data.gov.sg and does not use this allowance (measured on 2026-12-27).
Wait a few seconds and ask again. A good file is cached for 5
minutes; a failed one is not cached, so the next call requests it again. Each
failed file is logged once to stderr as `NEA Singapore request failed`, with the
product, the status and the error code. A failed country lookup logs its own
warning. An expired wait is one info line, `Singapore readings section omitted:
wait expired`. The NEA lines carry no coordinate and no station name. See
[Singapore readings section](TOOLS.md#singapore-readings-section).

The `## Measured nearby (Environment Canada)` section on `get_current_conditions`
comes from one request to Environment and Climate Change Canada (ECCC). The whole
section is left out with no message when that request fails, takes longer than 5
seconds, or returns an answer that is too large or not usable. The same happens
when the country lookup fails, or when the section is not ready within 6 seconds.
It runs beside the main report, so the 6 seconds are a limit on the section, not
time added to every call. None of these is an error result, and the main report is
unaffected. The section is also absent, with no failure, when no ECCC station within
25 km has a usable temperature in a report at most 90 minutes old. A missing section
says nothing about the weather. When the main report itself fails, the error is the
same as before and no reading is shown.

There is no retry. A good answer is cached for 10 minutes; a failed one is not
cached, so the next call requests it again, until three requests in a row have
failed (see below). A failed request, or an answer that is
not usable, is logged once to stderr as `ECCC station readings request failed`, with
the status and the error code. Any other failure in the section is logged once as
`Canadian station section omitted`, with the error class and code. A failed country
lookup logs its own warning. An expired wait is one info line, `Canadian station
section omitted: wait expired`. The ECCC lines carry no coordinate, station name or
URL. See
[Canadian station readings section](TOOLS.md#canadian-station-readings-section).

The `## Measured nearby (…)` section on `get_current_conditions` for Finland (FMI),
Denmark, Greenland and the Faroe Islands (DMI), Austria (GeoSphere Austria), Sweden
(SMHI), Switzerland (MeteoSwiss), Germany (DWD), Slovenia (ARSO), Czechia (CHMI), Latvia
(LVĢMC), Belgium (RMI), the Netherlands (KNMI), Norway (MET Norway), and South Tyrol and Trentino in Italy (each its province) comes from one request to FMI, or from two to DMI or
GeoSphere Austria: the readings and the station list. SMHI gets one request for the
temperatures of all its stations and, when a station with a current one is near, one each for wind speed,
wind direction, humidity and precipitation. MeteoSwiss gets one request for the readings
of all its stations and one each for the station list and the data inventory, which
`get_historical_weather` uses too. DWD gets one request for the station list and, when the
main report has given its elevation, three for the files of one station: temperature with
humidity, wind, and precipitation. When the newest temperature of that station cannot be
read or used, or is too far from the main report's, the files of a second one follow. ARSO and the province of Trento get one request for the station list and
CHMI two, for the stations and for what each one measures; then each gets one for the file of one
station, and one more for a second station in the same case. LVĢMC, RMI and the province of South Tyrol get two each: all
readings and the station list. For the Netherlands and Norway, EUMETNET's MeteoGate gets one request for the
station list of the country, Open-Meteo then gets one for the terrain heights at the nearest
stations, and MeteoGate one for the values of one station, and one more for a second station in the same case as above. The whole section is left out with no message when a
request fails, takes too long, or returns an answer that is too large or not usable. One
exception: when SMHI's wind, direction, humidity or precipitation fails, or DWD's wind or
precipitation, only that value is missing. A request ends after 5 seconds, one for the two MeteoSwiss lists after 6, and
one to GeoSphere Austria, which is slow at times, after 30.
The same happens when the country lookup fails, or when the section is not ready 6
seconds after the main report. The first request starts beside the main report. A
request to GeoSphere Austria that is still on its way when the section is left out goes
on, and its answer serves the next call. None of these is an error result, and the main
report is unaffected. The section is also absent, with no failure, when no station
within 25 km has a temperature at most 60 minutes old (90 in Sweden, Germany, Czechia, Latvia and Norway), when none of them stands within
200 m of the point's elevation, when the temperature of each one that does (in Germany, Slovenia,
Czechia, the Netherlands, Norway and Trentino: of the two that are read at most) is more than
25 °C from the one in the main report, or when the main report has no elevation. A
missing section says nothing about the weather. When the main report itself fails, the
error is the same as before and no reading is shown.

Two of the sources have gaps of their own. ARSO rewrites its station list in place, so for some minutes at a
time, often about four in each ten, the list holds only a part of the stations. With fewer than 80 of about 100 it is refused as not
usable; with more it is used, and kept for 10 minutes while it lacks a station of the copy in this server.
The stations that are missing come from that copy, and so do all of them when the list is refused or its request fails. So the
section stays, with the nearest station. When such a station gives no reading, for example because ARSO has closed it, it is not
asked for again for an hour. The Latvian portal answers with status 404
while it loads new readings, for a minute or two. Ask again a few minutes later. MeteoGate answers with status 404
for a station that has nothing in the time asked for. That is logged as a failed request, and the second station is tried.

The times of South Tyrol are local, each with `CET` or `CEST`. A reading whose word is not the one in force on that date
is not used, because its age would be wrong by an hour. When that is so for all of them, the answer counts as not usable.
So does one with fewer than 50 stations with a usable temperature (98 were seen) and a station list with fewer than 100
stations (231 were seen). A list with 100 to 219 is used and kept for 10 minutes only, because the nearest station can be
missing from it; the answer names the station and its distance. For Trentino the numbers are 60 (refused) and 105 (kept
for 10 minutes only), of 112 seen. A Trentino station that sends nothing is no failure: the second one is tried.
A temperature list with an error or text in it counts as not usable. The Trentino times are local with their offset, and one
whose offset is not the one in force on that date is not used either.

There is no retry. Good readings are cached for 10 minutes and a station list for 12
hours, as are the terrain heights, the two MeteoSwiss lists for 24; a failed answer is not cached, so the next call requests it again, until three
requests of the same kind in a row have failed (see below). A failed request, or an
answer that is not usable, is logged once to stderr with the status and the error code:
`Finnish station readings request failed`, `Danish station readings request failed`,
`Danish station list request failed`, `Austrian station readings request failed`,
`Austrian station list request failed`, `Swiss station readings request failed`,
`MeteoSwiss request failed` (the two lists), or `Swedish station temperatures request
failed` and the same line for `winds`, `wind directions`, `humidities` and
`precipitation`, or `German station list request failed` and the same line for
`temperatures`, `winds` and `precipitation`, `Slovenian station list request failed`,
`Slovenian station readings request failed`, `Czech station list request failed`, `Czech station
quantities request failed`, `Czech station readings request failed`, `Latvian station list request
failed`, `Latvian station readings request failed`, `Belgian station list request failed`, `Belgian station
readings request failed`, `South Tyrolean station list request failed`, `South Tyrolean station readings
request failed`, `Trentino station list request failed`, `Trentino station readings request failed`, `Dutch station list request failed` and the same line for `heights` and
`readings`, or `Norwegian station list request failed` and the same for those two. Any other failure in the section is logged once
as `Measured station section omitted`, with the error class and code. A failed country
lookup logs its own warning. An expired wait is one info line, `Measured station section
omitted: wait expired`. None of these lines carries a coordinate, station name or URL.
See [Measured station readings in Europe and Greenland](TOOLS.md#measured-station-readings-in-europe-and-greenland).

After three failed requests in a row, the server stops asking ECCC for station
readings for 60 seconds, so a source that hangs does not slow every Canadian
answer. When ECCC names a longer wait (`Retry-After`), the server keeps to it, up
to 10 minutes. In that time the section is absent, as it is for any other failure,
and a reading that is still in the cache is still shown. Then one call asks again.
If it gets an answer, the section is back with no restart; if not, the source rests
again. Requests that fail at the same moment count as one failure. An answer with no
station, a refusal of one point, and a caller that ran out of time do not count. The
other Canadian sources, alerts included, are not affected. The server logs
`Optional source resting after repeated failures` once as a warning, with the kind
of failure and the length of the rest, and `Optional source answering again` once as
an info line.

A field in a NOAA station observation that cannot be read is left out, with no
message, the same as a field the station did not send. That is a value of the
wrong type, a number that is not finite, or a measurement with no unit: the server does not guess a unit,
because a wrong guess prints a wrong number. The rest of the observation still
shows, and the server logs one warning with the field names and no place. This
holds for `get_current_conditions`, `get_weather_summary` and the NOAA
observations in `get_historical_weather`.

The `## Measured nearby (…)` section for 50 more countries comes from one request to the
WIS2 Global Replay of Environment and Climate Change Canada. It is left out with no message
when the request fails, takes more than 5 seconds, or returns an answer that is too large
or not usable, when the country lookup fails, or when the section is not ready 6 seconds
after the main report. Single reports that cannot be read whole, or that do not match the check sum,
the time or the place in their message, are passed over. There is no retry. A good answer is
cached for 10 minutes, a failed one is not. A failure is logged once as `WIS2 station
reports request failed`, any other failure in the section as `WIS2 station section
omitted`. These lines carry no coordinate, station name or URL. After three failed requests
in a row the source rests for a while, as above. A missing section says nothing about the
weather. See [Station reports in 50 more countries](TOOLS.md#station-reports-in-50-more-countries).

The `## Measured nearby (airport report)` section comes from one request to the Aviation Weather
Center, or two near longitude 180°. It is left out with no message when a request fails, takes more than
5 seconds, or is not there 2 seconds after the main report (or after the national sections, and at most 6
seconds after the main report), or has a row that does not say which station it is from, or when. A newest
report that is damaged, or two newest ones that differ, leave their station out. There is no retry. A good answer is cached for 10 minutes, a
failed one is not. A failure is logged once, and after three failed requests in a row this section
rests for a while, as above; `source: "metar"` and `get_aviation_weather` go on. A missing section says
nothing about the weather. See [Airport report below model values](TOOLS.md#airport-report-below-model-values).

When the newest report of a US station names rain or snow and gives no amounts, the
server asks once for that station's recent reports, to show the amounts of its last
hourly report. When that request fails or takes longer than 2 seconds, or when
32 seconds or less of the call are left, the `Recent Precipitation` section is left out with no
message. The same request is made when the newest report was sent between two hourly ones and has an
amount of its own; without an answer, that amount then stands alone, with no message. There is no retry, it is not an error result, and after a failed request the
server logs `NOAA hourly precipitation lookup failed` as an info line with the station
and the kind of error. The missing section does not mean that it was dry.

When the nearest station's observation has no readable time, or a date that does not
exist, such as 31 November, `get_current_conditions` and `get_weather_summary`
first look for a dated reading: in that station's recent observations, then at
the next stations. If another station answers, a
note says `Nearest station (<id>) gave no readable observation time; showing
<name> (<id>), 7.5 mi from the requested point, instead.` If no station gives a
dated reading, the undated one is shown with `**Time:** not readable in the
station's report` and the warning `This observation has no readable time, so its
age is unknown. It may be old.`
Parts that need the date, such as climate normals, are left out.

When the report shown is dated more than five minutes later than the computer's
clock, the time line says how far ahead it is, for example `(20 minutes ahead of
this computer's clock)`, and a warning follows: `This observation is dated later
than this computer's clock, so its age is unknown. The report's time or the clock
is wrong. The observation may be old.` The server cannot tell which of the two is
wrong, so the values and a heat or frostbite line stay, and the date alone starts
no search for another station. For a US station report the usual search for decoded
values still applies. The heat line does not say that the sun was down. An airport
report (`source: "metar"`) has the same rule and the same words; there the text
stands in the `**Observed:**` line. If you see this warning often,
check the clock of the computer that runs the server.

Two more cases have a note like this:

- **The nearest station's newest report is over 6 hours old.** The note says
  `Nearest station (<id>) has not reported since <time>; showing <name> (<id>),
  7.5 mi from the requested point, instead.` If the nearest station could not be
  read and the next one's report is old, it says `has not reported recently`.
- **The nearest station could not be read.** The note says `No report could be
  read from the nearest station (<id>); showing <name> (<id>), 7.5 mi from the
  requested point, instead.` It gives no reason, because the server does not
  separate a missing station from a timeout.

In these three cases the station shown can be at any distance, so the note gives
it, in miles or kilometres to match your units. When NWS gives no usable position
for that station, the distance is left out.

NWS sometimes answers for a station with an observation that has no value for
temperature, dew point, wind speed or barometric pressure. `get_current_conditions`
and `get_weather_summary` first look in that station's recent observations for a
reading. If none has one, it looks at other stations near you, then at the raw text
of the reports. If that gives nothing either, the report shows the empty observation
with this note under the header: `ℹ️ **This station observation has no readable temperature, dew point, wind speed or barometric pressure.** For an airport report, call get_current_conditions with source "metar".`
The note gives no reason, because NWS gives none. Before it settles for that note,
the server looks at the next stations on the list. It uses only stations within
25 km (15.5 mi) of the requested point, and it reads at most three stations in
all; a station that fails after the empty report counts as one of the three. All
the extra reads together get at most 6 seconds, or what is left of the call if
that is less. If one of those stations has a fresh report with a reading, the
report shows it and says so, in one of two forms. When the empty report came from
the nearest station: `*Nearest station (KAAA) gave no temperature, dew point, wind
speed or pressure; showing Bravo Field (KBBB), 7.5 mi from the requested point,
instead.*` When the nearest station failed, so the empty report came
from a later one: `*A nearer station (KBBB) gave no temperature, dew point, wind
speed or pressure; showing Charlie Field (KCCC), 12.4 mi from the requested point,
instead.*` In metric, the distance reads like `12.0 km`. If no station in range has
a reading, the server reads the raw METAR text that NWS sends with the same reports:
first that of the station with the empty report, then that of the nearest station it
looked at. This needs no request. The report then shows the values with this line:
`*NWS gives no decoded values for this station report. The temperature, dew point, humidity, wind and pressure below are read from the raw text of the same report; NWS may not have checked them.*`
When temperature and dew point are more than 35 °C apart, the humidity sensor is taken
for broken. Dew point and humidity are then left out, and the line reads:
`*NWS gives no decoded values for this station report. The temperature, wind and pressure below are read from the raw text of the same report; NWS may not have checked them.*`
The text is used only when wind, temperature, dew point and pressure can all be read in
it, and an older report of the same station, at most 130 minutes earlier, is close to it
(4 °C, 5 °C dew point and 0.10 inHg; limits of this project). It is never used for a
report in which NWS decoded even one of the four values, because NWS may have left out
the others on purpose. The one exception is a wind gust: NWS often leaves it out beside a
wind that it did decode. The gust is then read from the raw text of the same report, when
the text can be read in full and states the same wind, and the wind line ends with
`(gust read from the raw text of the same report)`. The cloud cover is not one of the four
values. When NWS sends an empty list of cloud layers, the line comes from the raw text of the
same report, if every cloud group in it is certain, and ends with
`(read from the raw text of the same report)`; else there is no cloud line. When no text can
be used, the empty observation and the note above stay. A fresh report with no
readings is shown before an old report with readings, because an old reading shown
as current is the worse error. An observation with even one of the four values has
no note. When the note is shown, call `get_current_conditions` with
`source: "metar"` to get a reading, or ask again later. `get_weather_summary` does not accept `source: "metar"`.

`include_severe_weather` on `get_forecast` is an optional section too. If its
gridpoint fetch fails, the forecast shows the note `Severe weather probability
data could not be retrieved right now; try again later. This is not an
all-clear. Call get_alerts for official warnings.` and the rest of the
response is unaffected. When the fetch works but NWS sends no value for a
chance, the answer names that chance as unknown. A value outside 0 to 100, or
one whose time cannot be read, is not used. Of a list with more than 500 entries
only the first 500 are read, and the rest count as such values. The highest readable chance then
shows as a lower bound, such as `at least 90% chance`, with this sentence:
`Where it says "at least", one or more NWS values could not be read, so the
chance can be higher.` With no readable chance above 0, the chance is named as
unknown, and so is a chance in a unit other than percent. A lightning level that
is not a whole number from 0 to 6, or whose time cannot be read, is reported in
its own sentence: `At least one NWS lightning activity level could not be read.`
None of these is an error, and none is an all-clear.

When the answer does not use the official forecast of the National Weather
Service, the option adds one line and no chances: `Severe weather chances
(include_severe_weather) come only with the official forecast of the National
Weather Service (NWS), and this answer does not use it, so none are shown. That
is not an all-clear. Call get_alerts for official warnings.` That is not an error either.

### Open-Meteo API Errors

Most Open-Meteo calls retry a rate limit (429), a server error (5xx) or a failed
connection up to three times with backoff, waiting at most about 7 s in total. A
429 that names this server's daily or hourly limit is not retried: no retry inside one
call can outlast it, so the first refusal is the answer, with its own fixed text (quoted
under Rate Limiting below). The other
exception is `get_climate_trend`: its one archive request makes one attempt and never
retries (see [Climate trend](#climate-trend-get_climate_trend) below). A
connection that times out while it opens counts as a failed connection and is
retried; a request that reaches its deadline is not. Near the end of the tool call's budget a retry
can be skipped (see the budget paragraph under [NOAA API Errors](#noaa-api-errors)). The
climate-normals pull keeps its own single retry on a rate limit, skipped the same way, and
makes no retry on a daily or hourly limit. Place-name lookups that reach Open-Meteo's geocoder are not retried;
see [Location Lookup Errors](#location-lookup-errors).

`include_normals` on `get_forecast` and `get_current_conditions` is optional
context and never fails the tool. For a US point, RCC ACIS station normals are
tried before the archive (after NCEI, when `NCEI_API_TOKEN` is set). An ACIS
failure, or no qualifying station within 25 km, renders nothing of its own: the
section falls through to the Open-Meteo normals with no note, and the server logs
one line (`ACIS climate normals failed, falling back to Open-Meteo` as a warning,
or an info line when there is no station). ACIS is not retried. So for a US point
the two notes below appear only when ACIS gave no answer and the archive pull also
failed. If the archive pull fails, after that one
retry (or at once, on a daily or hourly limit), the Climate Context section reads `⚠️ Climate normals could not be
retrieved right now; try again later.` Nothing is cached, in memory or on disk,
so the next call tries again. If the 1991-2020 record has too few samples for the
date, it reads `⚠️ No climate normals for Jul 15 at this location — too few samples
in the 1991-2020 record.` That answer comes from the location's cached normals
table, which is also kept on disk (`WEATHER_ARCHIVE_DISK_CACHE`), so neither a
retry nor a new session will change it. A disk copy that fails validation is
ignored and the table is fetched again; it never fails the tool.

`include_solar` on `get_forecast` is requested context and never fails the tool.
If its one Open-Meteo request fails, or has no answer after 12 seconds, the `## Solar`
section reads `*Solar radiation could not be retrieved right now.*` and the forecast is
returned as usual. It is not retried and a failure is not cached, so the next call tries
again. An answer that comes after the 12 seconds is kept for the next call. The section
logs a failure once to stderr with the error class only.

**`get_forecast` outside the US does not show most of these.** A transient
Open-Meteo failure — a 5xx, a rate limit, a timeout, or a network failure, after
its own retries are spent — is answered by MET Norway instead, and you get a
forecast rather than an error. A request that reaches its deadline is not retried, and a
connection that times out while it opens is retried first. A daily or hourly Open-Meteo limit
goes to MET Norway at once, with no retries first. On `auto`, if Open-Meteo has not
produced its forecast 8 seconds before the tool's time budget ends, MET Norway starts beside it
and the first forecast wins; Open-Meteo is not cut, so a late Open-Meteo forecast is still served
when MET Norway fails. In `get_weather_summary` the sections run at
the same time, so only the steps before them can spend time that the forecast needs. The messages
below are what you see when that fallback does not apply or does not help:

- **Another tool asked.** Only `get_forecast` (and the forecast section of
  `get_weather_summary`) has this fallback. `get_historical_weather`,
  `get_air_quality` and `get_marine_conditions` surface the message directly.
- **You forced `source: "openmeteo"`.** Naming the authority means the error
  propagates; the server does not substitute a different one behind your back.
- **The failure is permanent, not transient.** A 400 on a bad coordinate is
  ours to fix, not an outage, so it is not retried elsewhere. The same holds
  for `Open-Meteo response too large` and `Open-Meteo returned status 3xx`
  (see [Response Too Large](#response-too-large)): neither is retried, and
  neither falls back to MET Norway. The one exception is a failure that arrives
  in the last 8 seconds of the tool's time budget: MET Norway starts then if it
  has not already, and its answer is served if it has one, whatever the failure
  was.
- **MET Norway also failed.** The **original Open-Meteo error** is what
  propagates — MET Norway's own message never surfaces.
- **You asked for the 15-minute nowcast (`granularity: "minutely"`).** The
  fallback is MET Norway's hourly forecast, which answers a different question.
  The Open-Meteo error propagates. (MET Norway's radar nowcast, in the Nordic
  countries, is asked before Open-Meteo and not after it; see below.)
- **You asked for the seasonal outlook (`granularity: "seasonal"`).** MET
  Norway publishes no seasonal product, so the Open-Meteo error propagates
  here too.

**The nowcast's "not covered" answer is not an error.** At a point no
15-minute model covers, `granularity: "minutely"` returns a short
disclosure: no 15-minute model covers the location, and this is not a forecast
of dry weather. Use `granularity: "hourly"` there. It is a successful answer,
not a failure, and it is never rendered as an empty or dry table. In Norway,
Sweden, Finland and Denmark the text says instead that MET Norway's radar
nowcast does not cover the place, or that the radar is temporarily unavailable,
and that no 15-minute model covers it either.

**`MET Norway's radar nowcast could not be used just now, and no 15-minute precipitation model covers this place. This is not a forecast of dry weather. Try again in a few minutes, or use granularity "hourly".`**
is an error result of `granularity: "minutely"` in the Nordic countries. The
request to MET Norway failed or took over 8 seconds, its answer could not be
read, its series was over 30 minutes old or had no rate left, or its first step
was over 15 minutes ahead. It is not retried. The log has one line, `MET Norway radar nowcast request failed`, with
the status or code, or `Radar nowcast not used: too old, too far ahead, or no rate left`. Where
a 15-minute model covers the place, you get the model's answer instead, with
one of these notes under its heading:

- `MET Norway's radar nowcast could not be used just now, so this answer is from a weather model, not from radar.`
- `MET Norway's radar is temporarily unavailable here, so this answer is from a weather model, not from radar.`

**`granularity "minutely" uses Open-Meteo 15-minute model data; use source "auto" or "openmeteo"`**
is a validation error, thrown before any request when `source: "noaa"` is
combined with `granularity: "minutely"`. NOAA has no 15-minute product.

**The seasonal outlook (`granularity: "seasonal"`).** The monthly anomalies
are the answer, so a failed seasonal request (after the retries above) is an
error result carrying the Open-Meteo message. A point the model returns no
values for is not an error: the section reads `Seasonal outlook data is not
available for this location. This is not a forecast of normal conditions.`
The ENSO line under the anomalies is context and never fails the tool. If the
NOAA CPC page cannot be fetched or read, the line is left out with no message,
and the outlook is returned as usual. A failed or empty fetch is not retried
and not cached, so the next call tries again. A page that arrives but cannot be
read is cached like any other for up to six hours, so the line stays absent
until CPC's page is fetched again. Each failure is logged once to stderr (the
HTTP status and error code, or the parse reason; no coordinate, URL or page
text). `source: "noaa"`, and any other forecast option set away from its
default, are validation errors thrown before any request (see
[`get_forecast`](TOOLS.md#1-get_forecast)).

#### Service Outage (5xx errors)
```
Open-Meteo API server error: Service temporarily unavailable

The Open-Meteo API may be experiencing an outage.

Check service status:
- Production status: https://open-meteo.com/en/docs/model-updates
- GitHub issues: https://github.com/open-meteo/open-meteo/issues
```

#### Rate Limiting (429 error)

This section shows a tool's own error result for a rate limit. Its text depends on which
limit Open-Meteo names. The server reads Open-Meteo's reason only to pick the text, and never
shows it. A `get_weather_summary` section shows the same rate-limit text, after the
summary line's `⚠️ Could not retrieve <section> data for this location:` prefix. The summary paragraph under [NOAA API Errors](#noaa-api-errors) describes
that section format. A daily or hourly `get_forecast` on `auto` answers from MET Norway
instead, when MET Norway answers.

This server's daily limit is spent. The tool's error result comes after the first refusal, with no
retry. The limit resets at 00:00 UTC:

```
Open-Meteo API Error: Open-Meteo's daily request limit for this server is reached. It resets at 00:00 UTC.

For more information:
- https://open-meteo.com/
```

This server's hourly limit is spent. The tool's error result comes after the first refusal,
with no retry:

```
Open-Meteo API Error: Open-Meteo's hourly request limit for this server is reached. Try again in the next hour.

For more information:
- https://open-meteo.com/
```

Any other 429, the per-minute limit and a refusal with no reason included, is retried
as described above. If the retries do not help, the text is:

```
Open-Meteo API Error: Rate limit exceeded. Please retry in a few seconds.

For more information:
- https://open-meteo.com/
```

`get_climate_trend` replaces all three with its own text (below).

##### Climate trend (`get_climate_trend`)

`get_climate_trend` reads every day since 1950 in one archive request, so it is the
heaviest Open-Meteo request this server makes. Open-Meteo weights a request by its days and
variables: one uncached trend counts as about 397 of the free tier's 600 requests per minute.
A second uncached trend (another place) inside the same minute will likely get a 429. The free
tier also allows 5,000 requests an hour and 10,000 a day per IP address, so about 12 uncached
trends an hour and 25 a day. That
daily allowance is shared with every other archive request from the same address:
`get_historical_weather` when it reads the archive, climate normals (`include_normals`), and
the season total of `get_agricultural_weather`. A refusal for the daily limit lasts until
00:00 UTC.

The request makes one attempt and is never retried. It waits up to the rest of the tool
call's budget (55 s at the default), not `API_TIMEOUT_MS`, because a first request for a
place can be slow. A 429 is an error result with this text:

```
Open-Meteo API Error: The Open-Meteo archive refused the request: rate limit reached. A climate trend uses about two thirds of the free per-minute allowance and about 4 % of the daily one. Retry after a minute, within the hour if the hourly limit is reached, or after 00:00 UTC if the daily limit is reached.
```

Wait a minute and ask again, or after 00:00 UTC if the daily limit was reached. Nothing is
cached from a failed request. A repeat for a place already answered comes from the cache and
costs nothing, whatever its `start_year`.

The trend is the whole answer, so every other failure is an error result too: a server error,
a timeout or a failed connection shows the messages in this section, once and without a retry;
an archive answer in units other than °C and mm shows `Climate trend data is not in the
expected units`; and an answer the server cannot read shows `Climate trend data is not usable
at this location`. A variable with fewer than 30 complete years is not an error: its section
says `Not enough complete years: <n> of the 30 needed for a trend.` and the other variable is
still shown.

#### Invalid Parameters (400 error)

Open-Meteo rejected the request. It is not retried, and `get_forecast` does not fall
back to MET Norway on it. Open-Meteo's own reason is not shown; the server logs it to
stderr only with `LOG_PII=true`:

```
Open-Meteo API Error: Invalid request parameters

Please verify:
- Coordinates are valid (latitude: -90 to 90, longitude: -180 to 180)
- Date range is valid (1940 to today)
- Parameters are correctly formatted
```

One reason has its own text: the place is valid and the model does not cover it, such as
waves at 85° S or river flow in Antarctica:

```
Open-Meteo API Error: Open-Meteo has no data for this place: its model does not cover it. This says nothing about the conditions there.
```

Any other refused status that is not a rate limit, a server error or a redirect reads
`Open-Meteo API Error: Request failed`, followed by links to the Open-Meteo
documentation and issue tracker. The server logs one warning with the status.

#### Connection Issues
```
Open-Meteo API Error: The Open-Meteo weather service is temporarily unavailable. Please try again in a few minutes.

For more information:
- https://open-meteo.com/
```

You see this message for every failure to connect: an unreachable host or
network, a refused or dropped connection, or a temporary DNS failure. It comes
after the retries described at the top of this section. A request that reaches
its deadline shows the same message without a retry. For `get_forecast` outside the US, MET Norway
usually answers instead, as described above. Possible causes are a problem with
your own internet connection or DNS, or an Open-Meteo outage. Check your
connection, then the model-updates page:
https://open-meteo.com/en/docs/model-updates

### MSC GeoMet (Canada) Errors

`get_alerts` for a Canadian point, and the alerts section of `get_weather_summary` there, read
Environment and Climate Change Canada's MSC GeoMet. Each GeoMet call retries a rate limit (429), a
server error (5xx) or a failed connection up to three times with backoff, waiting at most about
7 s in total, before you see one of the messages below. A timeout is not retried: it has used
either its own timeout (`API_TIMEOUT_MS`) or what remained of the tool call's budget. Near the end
of that budget a retry can be skipped (see the budget paragraph under
[NOAA API Errors](#noaa-api-errors)). Every message is fixed text written by this
server. Text from GeoMet's response body, or from a gateway in front of it, is never shown. A 200
answer whose body is not the alerts collection (a maintenance page, a gateway's error object, an
empty body, a list that also carries an error) is an error, never an empty answer, and it is not retried.

```
GeoMet API returned status 429 (rate limit)
GeoMet API returned status 503 (server error)
GeoMet API returned status 404
GeoMet API returned an unexpected shape
GeoMet request timed out
Unable to connect to GeoMet API
GeoMet response too large
GeoMet request failed
Unknown error occurred while contacting GeoMet API
```

`get_alerts` fails with the message. `get_weather_summary` keeps its other sections and renders
this one as `## alerts (unavailable)` with the same message. Alerts are safety data, so a failed
fetch is always an error and never an empty "no alerts" answer.

#### Marine warnings

Beside the public alerts, `get_alerts` reads Environment Canada's marine zones for a Canadian point,
and for a point whose country is not known within 41–84° N, 141–52° W. The read uses the same
retries as the alert read. A failed marine read does not fail the call and is not an error result:
the answer stands, and the marine section states the failure:

```
⚠️ Environment Canada marine warnings could not be read — if this point is on or near Canadian waters, this is not an all-clear.
```

On a Canadian answer with no public alert, the ✅ is then replaced by
`No active weather alerts were found in Environment Canada's public weather alerts.` A failed read is
never cached, so the next call asks again, and it is logged once to stderr as
`Environment Canada marine warnings unavailable` (error class and code only) unless the service already
logged it. A failed read of the public alerts still fails the call with its message above, whatever
the marine read gave. Besides the messages above, the marine read refuses with these fixed texts,
not retried:

```
GeoMet API returned an unexpected shape
GeoMet marine response incomplete
GeoMet marine request box crosses 180°
```

The first is an answer that is not the marine zone list, or a zone whose warning list cannot be
read, so a warning could be hidden. The second is an answer that says it holds more zones than it
returned, or that repeats a zone. The third cannot happen in Canadian waters.

### Canadian AQHI Section Failures

`get_air_quality`'s `## Air Quality Health Index (Canada)` section (ECCC, through the same GeoMet
host) is garnish. It never fails the call and never makes it an error result, and no ECCC request is
retried. When the community list or the country lookup fails, when neither the observation nor the
forecast has anything to show, or when the section has not finished within 6 seconds, **the section
is omitted silently**. The rest of the air-quality answer is unaffected, and nothing in the result
says so. The section is a positive assertion only, so its absence says nothing about the air
quality. When one part fails and the other renders, the failed part reads
`**Observed:** not available.` or `**Forecast:** not available.` An old part is named, not shown as
current: `the latest observation, from <time>, is more than 3 hours old.` and
`the latest forecast, issued <time>, is more than 24 hours old.` Each failed ECCC request is logged
once to stderr as `ECCC AQHI request failed`, with the status and error code only; a failure the
client did not log is logged once as `AQHI section omitted`, with the error class and code. An
expired 6-second wait is logged as one info line; the requests still running finish, and a
successful answer is cached for the next call.

### Singapore Air Quality Section Failures

`get_air_quality`'s `## Air Quality Measured in Singapore (NEA)` section reads two national files on
data.gov.sg, the 24-hour PSI and the one-hour PM2.5. It is garnish: it never fails the call and never
makes it an error result. A file fails when its request fails, takes longer than 5 seconds, or returns an
answer that is too large or not usable. **One failed file drops its column and its time line**, with no
message, and the other column still shows. **The whole section is omitted silently** when both files fail,
when the country lookup fails, or when the section has not finished within 6 seconds. A file whose newest
reading is more than 2 hours old is not shown, and that is not a failure. The section's absence says
nothing about the air quality. A region that reads `not published` had no usable value in a good file.

There is no retry, and that includes a rate limit (HTTP 429). Without a key, data.gov.sg allows 6 requests
in 10 seconds from one address. A first call of this tool makes two and a first call of
`get_current_conditions` in Singapore makes four, so the two together use the whole allowance, and a
further request can be refused. The effect is a missing column or section, never a wrong value.
NEA's two-hour forecast in `get_forecast` comes from another address of data.gov.sg and does not use this
allowance (measured on 2026-12-27). Wait a few
seconds and ask again. A good file is cached for 5 minutes; a failed one is not cached.

Each failed file is logged once to stderr as `NEA Singapore request failed`, with the product, the status
and the error code. A failure the client did not log is logged once as `Singapore air quality section
omitted`, with the error class and code. An expired wait is one info line, `Singapore air quality section
omitted: wait expired`. No line carries a coordinate, a region or a request URL. See
[get_air_quality](TOOLS.md#8-get_air_quality).

### Smoke Forecast Section Failures

`get_air_quality`'s `## Smoke Forecast Near the Ground (NOAA model)` section reads one answer of the National
Weather Service's map service. It is garnish: it never fails the call and never makes it an error result.
**The section is omitted silently** when the request fails, takes longer than 5 seconds, or returns an answer
that is too large or not usable, and when it has not finished within 6 seconds. The map service sometimes
answers HTTP 200 with an error body; that counts as not usable. An answer whose hours cannot be matched to
their values for certain is not usable either. A single value that is missing or impossible makes its hour
missing, and its day reads `not known (hours missing)`.

The section is also left out when it has nothing to show: amounts under 5 μg/m³, a point outside the model's
area, or a run more than 30 hours old. The answer does not tell these cases from a failure. **No section does
not mean clean air.**

There is no retry. A good answer is cached for 1 hour, one of only zeros included; a failed one is not cached,
so the next call asks again.

A failed request is logged once to stderr as `NWS smoke forecast request failed`, with the status and the error
code. A failure the client did not log is logged once as `Smoke forecast section omitted`, with the error class
and code. An expired wait is one info line, `Smoke forecast section omitted: wait expired`. No line carries a
coordinate or a request URL. See [get_air_quality](TOOLS.md#8-get_air_quality).

### MeteoAlarm (Europe) Errors

`get_alerts` for a point in a MeteoAlarm country, and the alerts section of `get_weather_summary`
there, read EUMETNET's MeteoAlarm country feed. The overseas places of France, the Netherlands and
Norway (Réunion, Bonaire, Bouvet Island and others) do not read it: without a Google key they get a
not-covered answer, which is not an error and not an all-clear. Svalbard and Jan Mayen read MET Norway's
own list alone, and mainland Norway reads it beside MeteoAlarm (see the next section). Each MeteoAlarm call retries a rate limit (429), a
server error (5xx) or a failed connection up to three times with backoff, waiting at most about
7 s in total, before you see one of the messages below. A timeout is not retried: it has used
either its own timeout (`API_TIMEOUT_MS`) or what remained of the tool call's budget. Near the end
of that budget a retry can be skipped (see the budget paragraph under
[NOAA API Errors](#noaa-api-errors)). A 200 answer
whose body is not the warnings feed (a maintenance page, a gateway's error object, an empty body,
or a warning entry whose `alert`, `identifier` or `info` has the wrong type) is an error, never an empty answer, and it is not
retried. Every message is fixed text written by this server. Text from the feed, or from a gateway
in front of it, is never shown. An entry with no `alert`, no `identifier` or no `info` (but a cancellation or a test) does not fail the
feed: the other warnings are listed, one line says how many entries could not be read, and an answer that
lists nothing gives no ✅.

```
MeteoAlarm API rate limit exceeded
MeteoAlarm API server error (status 503)
MeteoAlarm API returned status 404
MeteoAlarm request timed out
Unable to connect to the MeteoAlarm feed service
MeteoAlarm response too large
MeteoAlarm request failed
Unknown error occurred while contacting MeteoAlarm
MeteoAlarm feed returned an unexpected shape
```

Each message is followed by a sentence that says where to look. It names the national weather service where
the server knows its name, and says "the national weather service" where it does not:

```
MeteoAlarm request timed out. This is not an all-clear. For the official warnings, see https://www.meteoalarm.org or MeteoSwiss.
```

**The short list, for a feed that is too slow or too large.** After 20 seconds with no answer, or at once
after a timeout or an answer over the size limit, the server also asks for MeteoAlarm's short list of the
country and the warning documents that it names. If the country feed then ends in a timeout or is too large, the
answer comes from that list. It is not an error, it says what the list leaves out, and it never has a ✅. The
server does this after no other failure: after a 404, a server error, a failed connection or an unexpected
shape the short list is not asked for, and the failure stays an error (in mainland Norway see
[MET Norway Warning List Errors](#met-norway-warning-list-errors)). You see the timeout or the "too large" message only when the short list did not help: it failed, did
not come within 20 seconds, is more than 3 hours old, or none of the warnings that it names could be read. With the
default `API_TIMEOUT_MS`, the call then ends at most about 40 seconds after it began.

**The Netherlands.** This country is read from MeteoAlarm's short list and the warning documents that it
names, not from the country feed, which is too large to read in time. Every message for the Netherlands
ends by saying where to look:

```
MeteoAlarm request timed out. This is not an all-clear. See the official warnings of KNMI: https://www.knmi.nl/nederland-nu/weer/waarschuwingen (land) and https://www.knmi.nl/nederland-nu/weer/waarschuwingen-en-verwachtingen/waarschuwingen-kust-en-noordzee (coast and North Sea)
```

One more message exists for this country, with the same ending. The list is then more than 3 hours old:

```
MeteoAlarm's list for the Netherlands is out of date.
```

The retries above are for the list. A document is asked for once. One that fails, is refused, is too large
or holds no warning does not fail the call: it adds 1 to the number of entries that could not be read. The
list is then not kept, and the next call asks for the list and for that document again. For the Netherlands
the server does not fall back to the large feed.

`get_alerts` fails with the message. `get_weather_summary` keeps its other sections and renders
this one as `## alerts (unavailable)` with the same message. Alerts are safety data, so a failed
or unrecognised fetch is always an error and never an empty "no alerts" answer (except in mainland Norway,
where MET Norway's own warnings and NVE's flood and landslide warnings can take its place, see the next section;
that answer is never "no alerts" either).

An entry with no content or no identifier, or a warning with a status that cannot be read, does not fail the
call. It is counted in one line that says this is not an all-clear, and the answer shows no ✅ for
MeteoAlarm.

**Environment Agency flood warnings (Great Britain).** For a point in Great Britain, the
Environment Agency flood warnings request starts beside the MeteoAlarm request. It is not retried.
Its failure does not fail the call: the `## Flood warnings — Environment Agency (England)` section
is then one fixed line, and MeteoAlarm's answer above it is unchanged:

```
⚠️ Environment Agency flood warnings could not be retrieved — this is not an all-clear.
```

The same line covers a timeout, an error status, and an answer whose shape the server does not
recognise. No error text is shown, and the result is not an error result. An entry in the answer
that the server cannot read is named on its own line as not an all-clear. A MeteoAlarm failure
still fails `get_alerts` with its message above, whatever the Environment Agency answered.

### MET Norway Warning List Errors

`get_alerts` for a point in Svalbard, on Jan Mayen or in the sea around them, and the alerts section of
`get_weather_summary` there, read MET Norway's own list of warnings. A list that cannot be read is an
error result, never an empty answer. The message is fixed text written by this server:

```
MET Norway's warning list could not be read (timed out). This is not an all-clear. Official warnings: https://www.yr.no/en/weather-warnings
```

The words in brackets are one of these:

| Reason | What happened |
|---|---|
| `timed out` | No answer within `API_TIMEOUT_MS`, or within what was left of the tool call's time |
| `could not connect` | The connection failed |
| `too large` | The answer was over 4 MB |
| `rate limit` | MET Norway answered 429 |
| `not available` | Any other status, 403 included, or any other failure |
| `unreadable answer` | The answer was not a list of warnings, or it was "not modified" when the server had not asked for that |

There is no retry, Google is not asked, a failure is not cached, and an older list is never shown in its
place. Ask again in a few minutes, or open the page in the message. In the weather summary the alerts
section has the same text, and the other sections are not affected.

A list that MET Norway sends but no longer renews is not an error. When it was made more than 3 hours ago, or
does not say when it was made, its warnings are shown and a line above the result says that newer ones may be
missing.

**Mainland Norway.** There the same list is read beside MeteoAlarm's, and MeteoAlarm's answer stands without
it. So a list that cannot be read, or that has not come 10 seconds after both were asked for, is not an error
result. The answer has this line above its result, and no ✅:

```
⚠️ *MET Norway's own list could not be read, so a warning that MeteoAlarm lacks may be missing here.*
```

The reason is not shown; the server logs it to stderr. A list that is cut or old is used, with its own line, and
gives no ✅ either.

When MeteoAlarm fails, the server also asks NVE for its flood warnings. The answer is made from MET Norway's list
if that holds a warning on or near the mainland, or if NVE has a flood or landslide warning anywhere in Norway. When
MET Norway's list could not be read either, a flood or landslide warning of NVE is an answer on its own. None of
these is an error result, the first lines say what is missing, and there is never a ✅. Otherwise the call fails
with MeteoAlarm's message above, which does not mention the other lists. The error can then come up to 10 seconds
later than MeteoAlarm's failure, because the server waits for NVE's flood warnings.

### NVE Avalanche Forecast Errors

`get_alerts` for a point in mainland Norway or Svalbard, and the alerts section of `get_weather_summary`
there, read NVE's avalanche forecast beside the weather warnings. A forecast that cannot be read is not an
error result, because the weather warnings stand without it. The section says so:

```
⚠️ **NVE's avalanche forecast could not be read (timed out), so a warning may be in force. This is not an all-clear.** Look here: https://www.varsom.no/en/avalanches/avalanche-warnings/
```

The words in brackets are one of these:

| Reason | What happened |
|---|---|
| `timed out` | No answer within `API_TIMEOUT_MS`, or not within 10 seconds |
| `could not connect` | The connection failed |
| `too large` | The list of regions was over 3 MB, or the forecast over 1 MB |
| `rate limit` | NVE answered 429 |
| `not available` | Any other status or any other failure. NVE deletes an old version of its service without notice, and then every call has this reason until this server is updated |
| `unreadable answer` | The answer was not a list, or today's level or the region of the point could not be read from it |

When only a later day could not be read, that day has a line of its own that says so. In mainland Norway each of
these cases takes the ✅ away. There is no retry, a failure is not cached, and an older forecast is never shown in
its place.

An avalanche level alone never replaces the weather warnings. When no warning list gives an answer, the call fails
with the message of MeteoAlarm, or of MET Norway for Svalbard, also when NVE has published a level. On the mainland
MET Norway's list, or a flood or landslide warning of NVE, can still be an answer, and the avalanche section stands
in it.

### SLF Avalanche Bulletin Errors

`get_alerts` for a point in Switzerland, and the alerts section of `get_weather_summary` there, read SLF's
avalanche bulletin beside the weather warnings. A bulletin that cannot be read is not an error result, because the
weather warnings stand without it. The section says so:

```
⚠️ **SLF's avalanche bulletin could not be read (timed out), so a warning may be in force. This is not an all-clear.** Look here: https://www.slf.ch/en/avalanche-bulletin-and-snow-situation/
```

The words in brackets are one of these:

| Reason | What happened |
|---|---|
| `timed out` | No answer within `API_TIMEOUT_MS`, or not within 10 seconds |
| `could not connect` | The connection failed |
| `too large` | The file was over 20 MB |
| `rate limit` | SLF answered 429 |
| `not available` | Any other status or any other failure. It can mean that SLF has ended this version of its service, and then every call has this reason until this server is updated |
| `unreadable answer` | The answer was not a bulletin, or the level or the region of the point could not be read from it. When the outline of any region is broken, this is the answer for every place without a level, because the place could be in that region |

Each of these cases takes the ✅ away. There is no retry, a failed request is not cached, and an older bulletin is
never shown in its place. In the weather summary the server can ask again when the request failed, but not when SLF gave no answer within the 10 seconds. When SLF
was the only reason to ask, the later answer is shown only when it still has every weather warning in force of the one
before it. Otherwise that one stays, with the warnings and the line above, also when SLF has answered meanwhile.

A file that arrived with an entry that could not be read is kept for 5 minutes, but never past the end of the bulletin
or the time of the next one, also with `CACHE_ENABLED=false`. Without this, each question about a Swiss place would load
the whole file again. So for up to 5 minutes the answer stays the same, in the second try of the summary too.

When only one of several levels could not be read, the others are shown with the line `Another level for this region
could not be read, so the danger may be higher.` The line at the top of the answer says it too. When MeteoAlarm fails, the call fails with MeteoAlarm's message, also
when SLF has published a level.

### Avalanche Bulletin Errors in Austria and Italy

`get_alerts` for a point in one of six Austrian states or in the Italian Alps, and the alerts section of
`get_weather_summary` there, read the bulletin of the point's own avalanche warning service beside the weather warnings.
A bulletin that cannot be read is not an error result, because the weather warnings stand without it. The section says so:

```
⚠️ **The avalanche bulletin of the Avalanche Warning Service Tyrol could not be read (timed out), so a warning may be in force. This is not an all-clear.** Look here: https://avalanche.report
```

The words in brackets are one of these:

| Reason | What happened |
|---|---|
| `timed out` | No answer within `API_TIMEOUT_MS`, or not within 6 seconds |
| `could not connect` | The connection failed |
| `too large` | The file was over 1 MB |
| `rate limit` | The service answered 429 |
| `not available` | Any other status, a 404 too, or any other failure |
| `unreadable answer` | The answer was not a bulletin, or what it says for the region of the point could not be read. A region without a level is only absent from the file. So when a part of the file could not be read, or it names a region that this server does not know, "absent" proves nothing, and this is the answer for each region that is not in it. A file with more than 100 bulletins, or more than 200 regions in one, is cut, and the part that is gone can have a higher level. So this is the answer there too when the part that was read has no level in force or just ended for the region |

Each of these cases takes the ✅ away. There is no retry, a failed request is not cached, and an older bulletin is never
shown in its place. A file that was not read whole is not cached either. In the weather summary the server can ask again
when the request failed, but not when the service gave no answer within the 6 seconds. As for SLF, the later answer is
shown only when it still has every weather warning in force of the one before it.

AINEVA's bulletins, for five areas of Italy, run from midnight to midnight, and in the evening its latest file is for
tomorrow. The server then reads today's file too, and waits at most 3 seconds for it. When that fails, the answer has the
levels of the next bulletin and this line:

```
⚠️ **The bulletin for today could not be read (not available), so a warning may be in force now. This is not an all-clear.** Look here: https://bollettini-en.aineva.it
```

The reasons are those of the table. A 404 for today's file is `not available`. Here `timed out` means no answer within the
3 seconds, and `unreadable answer` also means that no bulletin in the file is in force. This line takes the ✅ away, the
answer is not cached, and the weather summary can ask again. On the edge of two services the level in force of the other
service is shown first, and the next bulletin of this one follows it.

On the edge of two states, provinces or regions the bulletins of all their services are read. When only one of them could be read and it has a level,
that level is shown with the line `Another level for this region could not be read, so the danger may be higher.` The line
is there too when one of several levels of a bulletin could not be read, when the file was cut, when a region number in another bulletin of the file cannot be read or is not known, and beside Vorarlberg, whose bulletin is not
read. When one region has a level in force and another has a higher one that is over (for up to 48 hours) or has not
begun, the level in force is shown first, and a line in the section and the line at the top name the higher one. When
MeteoAlarm fails, the call fails with MeteoAlarm's message, also when a service has published a level.

### MET Malaysia Warning List Errors

`get_alerts` for a place in Malaysia reads MET Malaysia's national warning list on data.gov.my. A list that cannot be
read is an error result:

```
MET Malaysia's warnings could not be read (timed out), so a warning may be in force. This is not an all-clear. Look here: https://www.met.gov.my
```

The words in brackets are one of these:

| Reason | What happened |
|---|---|
| `timed out` | No answer within 15 seconds, or within `API_TIMEOUT_MS` when that is less |
| `could not connect` | The connection failed |
| `too large` | The answer was over 512 KB |
| `rate limit` | The source answered 429, or this server had asked three times within the last 60 seconds |
| `not available` | Any other status or any other failure |
| `unreadable answer` | The answer was not a list of warnings. An empty list counts as this, because the list always has an entry on tropical cyclones |

data.gov.my allows four weather requests a minute, and the [district forecast](#met-malaysia-district-forecast-failures)
uses the same limit. So each server process asks for the warnings three times a minute at most. After three failures, a
further call fails at once with the reason of the last one. Wait a minute, then ask again. There is no retry within a
call, a failure is never cached, and an older list is never shown in its place.

In `get_weather_summary` the alerts section shows the same text, and the other sections stand. The summary asks again when
a read fails, as described [above](#noaa-api-errors). When the first try could not look up the country and the second
one finds Malaysia but cannot read the list, the summary keeps the first answer: it says that the country is not known, that no warnings were checked, and that this is not an all-clear.

A list that was read only in part is no error, and neither is a warning with no issue time or no text that can be read.
The answer shows what it has and states the doubt. Such a list is kept for 60 seconds, and a whole one for up to 5 minutes. The 60 seconds hold with `CACHE_ENABLED=false` too.

### NVE Landslide Warning Errors

`get_alerts` for a point in mainland Norway, and the alerts section of `get_weather_summary` there, read NVE's
landslide warnings beside the weather warnings: one list, then one document for each warning. A list that cannot be
read is not an error result, because the weather warnings stand without it. The section says so:

```
⚠️ **NVE's landslide warnings could not be read (timed out), so a warning may be in force. This is not an all-clear.** Look here: https://www.varsom.no/en/flood-and-landslide-warning-service/
```

The words in brackets are one of these:

| Reason | What happened |
|---|---|
| `timed out` | No answer within `API_TIMEOUT_MS`, or not within 10 seconds |
| `could not connect` | The connection failed |
| `too large` | The list was over 512 KB |
| `rate limit` | NVE answered 429 |
| `not available` | Any other status or any other failure. NVE deletes an old version of its service without notice, and then every call has this reason until this server is updated |
| `unreadable answer` | The answer was not a list of NVE's warnings |

When only the document of one warning failed, was over 1 MB, came later than 8 seconds or could not be read, the
other warnings are shown, and that one is named:

```
⚠️ **1 landslide warning could not be read, so it may apply to your point. This is not an all-clear.**
```

Each of these cases takes the ✅ away. There is no retry and a failure is not cached, so the next call asks again.

**Flood warnings.** NVE's flood warnings are normally in MeteoAlarm's list. Only when that list fails does the server
ask NVE for them, in the same way and with the same limits, and it waits at most 10 seconds from that failure. When
they cannot be read, an answer made from the other lists says so at the top and in their section, with one of the
same six reasons:

```
⚠️ **NVE's flood warnings could not be read (timed out), so a warning may be in force. This is not an all-clear.** Look here: https://www.varsom.no/en/flood-and-landslide-warning-service/
```

When MeteoAlarm's list cannot be read, a flood or landslide warning of NVE makes an answer, also when MET Norway's
list could not be read. A warning whose document failed counts too, when NVE's list has its title. When NVE has none
and MET Norway's list has none on or near the mainland, or when these lists could not be read either, the call fails
with MeteoAlarm's message.

### Google Weather (Elsewhere) Errors

With `GOOGLE_WEATHER_API_KEY` set, `get_alerts` for a point outside the keyless authorities, and
the alerts section of `get_weather_summary` there, read the Google Weather API. So does a point
that NWS refused after a failed country lookup (see Invalid Point above). So does a point whose
country is not known, outside the US and NWS territory boxes; an empty answer there is not an
all-clear, and it says so. So does a point in an overseas place of France, the Netherlands or Norway
(not Svalbard or Jan Mayen, which read MET Norway's own list),
where an empty answer is not an all-clear either. In the Dominican Republic Google is asked beside
INDOMET, and a failure of Google is one line there, not an error result (see
[NOAA API Errors](#noaa-api-errors), which also covers the national feeds). When a point with no known country is also
within 41–84° N, 141–52° W, Environment Canada's marine zones are read as well and their section
follows Google's answer; a failed marine read there is the failure line above, not an error result,
and a Google failure still fails the call. No call is retried.
A place Google does not cover is not an error: it renders "No alert coverage for this location",
which says it is not an all-clear. A 200 answer that is not the alerts list (a maintenance page, a
gateway's error object, an empty body, an answer with a region code and no alert list, or an alert
that is not a record) is an error, never an empty answer. Every message is fixed text written by
this server. Text from Google, or from a gateway in front of it, is never shown, and the key never
appears.

```
Invalid query parameters for Google Weather API.
Google Weather API quota exceeded. Please try again later.
Google Weather API request timed out. The service may be temporarily unavailable.
Google Weather API returned an error response.
Google Weather API response too large.
Failed to reach Google Weather API. Please check your network connection.
Failed to fetch weather alerts from Google Weather API.
Google Weather API returned an unexpected response.
```

A rejected key has its own message, given in
[`GOOGLE_WEATHER_KEY_SETUP.md`](./GOOGLE_WEATHER_KEY_SETUP.md#verifying-it-works).

`get_alerts` fails with the message. `get_weather_summary` keeps its other sections and renders
this one as `## alerts (unavailable)` with the same message. Alerts are safety data, so a failed
or unrecognised answer is always an error and never an empty "no alerts" answer.

### Aviation Weather Center Errors

Two tools read NOAA's Aviation Weather Center: `get_current_conditions` with `source="metar"` (and for the
[airport section](TOOLS.md#airport-report-below-model-values), whose failure is silent), and `get_aviation_weather`. `get_weather_summary` reaches neither: it does not accept the `metar`
source and has no aviation section.

Most requests retry a gateway error (502, 503 or 504) or a failed connection (refused or
unresolvable) up to three times with backoff, waiting at most about 7 s in total, before you see
one of the messages below. Near the end of the tool call's budget a retry can be skipped (see the
budget paragraph under [NOAA API Errors](#noaa-api-errors)). That covers the METAR search of `source="metar"` and, in
`get_aviation_weather`, the station lookup, the TAF requests and the SIGMET and G-AIRMET feeds.
Two `get_aviation_weather` requests make **one attempt and never retry**: the TAF airport's METAR
and the pilot-report search. Both are optional parts of the reply, so an outage costs them one
request rather than the backoff ladder. A timeout is not retried: it has
used either its own timeout (`API_TIMEOUT_MS`) or what remained of the tool call's budget. A call
that starts with its full budget fails at that timeout (30 s by default). Any other status fails at
once.

```
AviationWeather API request timed out
Unable to connect to AviationWeather API
AviationWeather API returned status 503
AviationWeather API returned status 301
AviationWeather API response too large
Unknown error occurred while contacting AviationWeather API
```

A redirect (3xx) and an answer over the size limit are not retried, and show only the fixed text
above. For any other status error, a short plain-text body or a JSON `message` field of 200
characters or fewer from the upstream is shown in place of `AviationWeather API returned status <N>`. An HTML page or a
longer body is never shown. Another network failure, such as a reset connection, is retried like a
failed connection and shows the HTTP client's own error text.

```
AviationWeather API Error: AviationWeather API request timed out

For more information:
- https://aviationweather.gov/
```

A timeout, a failed connection, another network failure, a gateway error (502, 503 or 504) and an
unknown error all end with this link. An error for any other status shows no link.

On `get_current_conditions` these messages are the error result. On `get_aviation_weather` they
appear inside the reply, as the next section describes, except when the station lookup itself
fails: there is then no point to report on, and the whole call is an error.

### Aviation Weather: Not-an-All-Clear States

`get_aviation_weather` renders four parts: hazards (SIGMETs, then G-AIRMETs), the TAF, the TAF
airport's METAR, and pilot reports. A failure in one part is shown **in that part**, and the other
parts still render. The hazard parts and the TAF are safety data, so a failure there is never shown
as "none".

**Errors that stop the call.** These come back as an error result (`isError: true`), with no
request made for anything else:

```
Invalid station: "JFK". Must be a four-character ICAO airport identifier, for example KJFK or EGLL.
Provide either station or a location (latitude and longitude, location_name, or city_name), not both.
Station "ZZZZ" was not found at the Aviation Weather Center. Check the four-character ICAO identifier, for example KJFK or EGLL.
Station "XXXX" was found at the Aviation Weather Center, but its record has no usable position.
```

The first two are checked before any request or geocode. A failed station lookup (a timeout, an
outage) is also an error result, with one of the transport messages above.

With no `station`, no location field (each absent or empty) and no `WEATHER_DEFAULT_LOCATION`, the
call is refused before any request, with a message that lists every accepted input, `station`
first, followed by examples:

```
Provide one of: an ICAO station, coordinates (latitude + longitude), a saved location_name, or a city_name.
```

**SIGMETs and G-AIRMETs (contract).** A failed feed renders, in its own part:

```
SIGMETs could not be retrieved (<reason>). This is not an all-clear.
G-AIRMETs could not be retrieved (<reason>). This is not an all-clear.
```

`<reason>` is the error's message, for example `AviationWeather API is currently unavailable` after
an outage, `AviationWeather API returned an empty response` when a feed answered with no body, or
`AviationWeather API returned an unexpected response` (below). The server asks for three G-AIRMET
snapshots (forecast hours 0, 3 and 6). When one or two of them fail, the point is still tested
against the hours that answered (unless the feed holds more than 2,000 advisories, below), any match
is listed with its snapshot time, and each failed hour gets its own line:

```
G-AIRMET snapshot valid <YYYY-MM-DD HH:MMZ> (forecast hour +<N>) could not be retrieved (<reason>). This is not an all-clear.
```

The time is the failed hour's snapshot in the forecast cycle that the other hours answered. It has
the same form as the `**Snapshot valid:**` line of a matched G-AIRMET, so you can see which part of a
flight window is unverified. The line gives only the forecast hour in three cases: the hours that
answered do not fix one forecast cycle; that cycle may already have been replaced (it is 5 h 30 min
old or more, so the failed request may have been for the next cycle); or the feed is over the
evaluation limit. The line is then:

```
G-AIRMET forecast hour +<N> could not be retrieved (<reason>). This is not an all-clear.
```

The part never says "none" while an hour is missing. The whole G-AIRMET part fails, with the
`G-AIRMETs could not be retrieved` line above, only when all three requests fail. Beyond a failure,
the categorical "No SIGMET contains this point." or "No G-AIRMET contains this point …" sentence is
also withheld when:

- the feed returned no advisories at all, or nothing valid now — *Treat this as unconfirmed, not as
  an all-clear.*;
- an advisory's area or valid time could not be read — the part names it (at most 10, then
  `and <n> more`) and says *These could not be tested against this point. This is not an all-clear
  for them.* Those that start later follow in a list of their own (at most 5, then `and <n> more that
  start later`), each with its start, and with `and has no end after that` when its end is not later, or
  `and has no readable end`. Those with no readable end go first, and up to 10 of them are named;
- a SIGMET over the point is issued and starts later — the sentence then reads *No SIGMET that is valid
  now contains this point.*, and the SIGMET follows with its start;
- the feed held more than 2,000 advisories — none is evaluated, and the part says so;
- the G-AIRMET feed is changing forecast cycles — matches in the current and the next snapshot are
  listed, and the part says the snapshot is incomplete and to ask again in a few minutes;
- at least one of the three G-AIRMET requests returned an empty array while another did not, or an advisory
  carries no forecast hour — the point is tested as for a cycle change, and the part says the
  snapshot may be incomplete;
- no G-AIRMET snapshot is valid yet and the next one is at most 3 hours away — the part says none is
  valid yet, names the next one's time and reads it (when that snapshot's own request failed, it names
  no time, and the failed-hour line names the snapshot as not retrieved). Two states have no such
  opening: a forecast-cycle change, where the part lists any matches, the cycle-change sentence and
  any failed-hour lines; and a next snapshot known only from a failed hour, with no answered advisory
  valid at its time, when the forecast cycle is 5 h 30 min old or more, where the failed-hour line
  gives the forecast hour only. When an answered advisory is valid at the next snapshot's time, the
  part names that time and reads it at any cycle age;
- otherwise, the G-AIRMET feed is not current and is not changing forecast cycles — the part says it is
  not current and names the latest snapshot's time, or says that no snapshot has a usable valid time.

For a point clearly outside the contiguous US, the G-AIRMET part says the tool has no AIRMET
information for it and that this is not an all-clear. For a point near that area's edge (Juneau, San Juan,
Mexico City), a G-AIRMET "none" adds that if the point is outside the area, the tool has no AIRMET
information for it and that is not an all-clear. The user's view is in
[TOOLS.md](./TOOLS.md#18-get_aviation_weather).

**TAF (contract).** A failed TAF request renders `TAF could not be retrieved (<reason>).` It never
falls through to a nearest-airport search after a failed request for the station's own TAF, and it never renders the
"No TAF-issuing airport within 135 nm (250 km)" sentence, which is a statement about distance that
only a completed search can make. With no TAF airport chosen, only a `station` with a
report of its own has a METAR section.

**METAR and pilot reports (optional parts).** A failure is one line, with no reason, and the rest of
the reply is unchanged:

```
METAR for KJFK could not be retrieved.
Pilot reports could not be retrieved.
```

A pilot report is one aircraft's account, so its absence asserts nothing, and the empty answer says
so: *None reported within 100 nm in the last 3 hours. A PIREP is one aircraft's report, so none
reported says nothing about conditions.*

**An unexpected answer.** An HTTP 200 whose body is not a JSON array of records (an error object,
an HTML page) fails with `AviationWeather API returned an unexpected response`. An empty body from
a hazard feed (the SIGMET or G-AIRMET feed answering 204, or 200 with nothing in it) fails with
`AviationWeather API returned an empty response`: the feed said nothing, which is not "no hazards".
Neither is retried or cached, so the next call asks again. In the TAF or a hazard part the message
appears as the `<reason>` above; for the METAR or pilot reports it is the one-line note. An empty body from the station, TAF, METAR or
pilot-report endpoints is the API's own "nothing here" answer and reads as none.

**When the reply is an error result.** `isError: true` is set only when the TAF, the SIGMETs, all
three G-AIRMET requests and the pilot reports all failed, because the reply is then nothing but
failure lines. One or two failed G-AIRMET hours do not count as a failed G-AIRMET part.
Otherwise the flag is absent. By default the stderr log line for a failure carries the error's class
and code, never the station identifier or a coordinate.

### Space Weather (SWPC): Per-Section Failures

`get_space_weather` reads four global files from the NOAA Space Weather Prediction Center: the
OVATION aurora grid, the planetary Kp file, the NOAA scales file and the SWPC message log of
watches and warnings. It requests all four together, and each request makes **one attempt and
never retries**. A failure in one file is shown in the
sections that use it, and the other sections still render. `get_weather_summary` does not reach
this tool.

A failed section keeps its heading and renders one line:

```
Could not be retrieved (<reason>) — not an all-clear.
```

`<reason>` is one of these fixed messages, where `<file>` is `aurora grid`, `Kp index`,
`space weather scales` or `watches and warnings`. None of them carries a URL or the upstream's text:

```
SWPC <file> request timed out
Unable to connect to SWPC
SWPC rate limit reached
SWPC <file> unavailable (server error)
SWPC <file> returned status <N>
SWPC <file> redirected
SWPC <file> response too large
SWPC <file> was empty
SWPC <file> request failed unexpectedly
SWPC aurora grid is not usable
SWPC Kp index is not usable
SWPC space weather scales is not usable
SWPC watches and warnings is not usable
```

The `is not usable` messages mean an HTTP 200 whose body the server could not read. That body is
refused whole, never trimmed and never read as "no activity", and it is not cached, so the next
call asks again.

Which file feeds which line:

- **Kp file failed:** the `**Planetary Kp:**` line carries the failure, and the whole
  `## 3-Day Kp Outlook (UTC days)` section is one failure line.
- **Scales file failed:** the `**NOAA geomagnetic storm scale:**` line, the `NOAA forecast scale for the
  whole day:` clause of the rest-of-today line and each later day's `NOAA forecast scale:` clause carry
  the failure. The radio blackout and solar radiation storm
  scale lines and each day's radio blackout and solar radiation storm chances are left out: the
  G line's failure is the one failure line for the file.
- **Both failed:** `## Geomagnetic Activity Now` is one failure line, naming both reasons when they
  differ.
- **Aurora grid failed:** `## Aurora at <place>` is one failure line. The cloud-cover line is not
  shown with it.
- **Message log failed:** `## SWPC Watches and Warnings` is one failure line. It never reads
  "none in effect" in place of the failure.

**A missing value is stated, never shown as 0 or as quiet.** When the Kp file has no observed or
estimated row for the current 3-hour period (for example, a file that stopped updating):

```
**Planetary Kp:** no current period in NOAA's file — not an all-clear.
```

When the Kp file has no row for the rest of the current UTC day, the first line of the outlook says
so, and NOAA's forecast scale for the day follows:

```
- **Rest of today (Thu Dec 24, from 03:00Z):** no predicted Kp in NOAA's file — not an all-clear · NOAA forecast scale for the whole day: G1 (minor) · …
```

When the file has only some of the 3-hour periods that are left, the line counts them: `max Kp 5.00 — G1
(Minor), from 3 of the 6 periods left; NOAA's file does not give the others`. From 21:00Z with a current
reading, no period is left and there is no such line.

When the OVATION grid holds no value for the point's 1° cell:

```
NOAA's OVATION grid has no value for this cell — not an all-clear.
```

When the time that the grid is valid for is more than 3 hours ago, the number stays, and a line says that NOAA's file is
old and that the chance may not hold now.

When the Kp file holds no complete predicted UTC day, the outlook says
`NOAA's file holds no complete predicted UTC day right now.` A scale or a chance that NOAA does not
publish reads `not published`.

**An unreadable watch or warning is named, never dropped.** The message log can parse while one
watch or warning message in it cannot be read (for example, no readable serial number, issue time
or validity). A message with no readable code at all is treated the same way. Each one is listed
under its own heading, and the list is not an all-clear:

```
**Could not be read** — whether these are in effect is unknown; not an all-clear:
- SWPC message WARK04, serial 5462, issued 2026-12-04 23:13Z
```

While an unreadable message of a kind is listed, that kind does not read `none in effect`. It
also removes nothing from the list of warnings issued and not started yet: an unreadable extension or
cancellation leaves the warning it names in place. When an
unreadable watch message is newer than the newest readable watch, the watch line adds that a newer
watch message could not be read and may supersede it. A log that is not a list, holds more
than 600 messages, or has no message with a readable code, serial number and issue time is refused
whole (`SWPC watches and warnings is not usable`).

**When the reply is an error result.** `isError: true` is set only when all four files failed,
because the reply is then nothing but failure lines. With one to three failed files, the reply is a
normal answer with the remaining sections, and the flag is absent. A location that cannot be resolved is an error result, as in
every other tool. By default the stderr log line for a failure carries the file, the status and the
error code, never a coordinate or a place name.

### Response Too Large

Every upstream answer has a size limit, so one unexpected, huge answer cannot exhaust the server's
memory. Each limit is at least eight times the largest answer that service gave in a measurement on
2026-11-27, so a normal answer, even on a busy storm or fire-season day, is far below it. An answer
over the limit fails with a fixed message naming the service:

```
NOAA response too large
Open-Meteo response too large
Nominatim response too large
AviationWeather API response too large
ACIS response too large
GeoMet response too large
MeteoAlarm response too large
NIFC service response too large.
Google Pollen API response too large.
Google Weather API response too large.
FIRMS service response too large.
<Provider> response too large        (a place-name lookup; the next provider is tried)
```

It means the service answered with more data than this server accepts. For MeteoAlarm the short list of the
country is tried first (see [MeteoAlarm (Europe) Errors](#meteoalarm-europe-errors)), and in mainland Norway
MET Norway's own warnings, or NVE's flood and landslide warnings, can then still give an answer. It is not a network fault,
and it is not retried, because the same request would get the same answer. On a safety path
(`get_alerts`, `get_wildfire_info`) it is an error, never an empty "no alerts" or "no fires" answer.
One exception is `get_wildfire_info`'s second NIFC list, the incident locations: an oversize answer
there gives the partial answer described in [Wildfire (NIFC) Errors](#wildfire-nifc-errors), which says
that fires may be missing and is not an all-clear. One language feed of a country that has several
(the Turks and Caicos Islands, Qatar, Bahrain, Tanzania, Cameroon, Egypt) that is too large also gives a partial answer, described under [NOAA API Errors](#noaa-api-errors): it names the
language and is not an all-clear. For the Netherlands, a short list that is too large is an error, and one warning
document that is too large adds 1 to the number of entries that could not be read.
The optional sections that use these services (climate records, the observed station record, pollen, FIRMS feed freshness) leave
themselves out, exactly as they do on any other failure. The EFFIS fire danger section has its own
limit and treats an oversize answer as a failed day
(see [EFFIS Fire Danger Section Failures](#effis-fire-danger-section-failures)). The German river gauge
section also has its own limit and is left out on an oversize answer
(see [German River Gauge Section Failures](#german-river-gauge-section-failures)). The French one has a
limit for each of its two requests, and an oversize answer to either leaves the section out
(see [French River Gauge Section Failures](#french-river-gauge-section-failures)). The Swedish flow section
has its own limit, with the same result
(see [Swedish River Flow Section Failures](#swedish-river-flow-section-failures)). The Czech gauge section
has one limit for its station list and one for a station's file: a list that is too large leaves the section
out, a file that is too large leaves out only that station
(see [Czech River Gauge Section Failures](#czech-river-gauge-section-failures)). The Swiss and the Latvian
gauge section have a limit for each of their two requests, and an oversize answer to either leaves the section out
(see [Swiss and Latvian Gauge Section Failures](#swiss-and-latvian-gauge-section-failures)). Each NEA Singapore
file has a limit too, and an oversize file drops only its own line of the Singapore readings section, or
its own column of the Singapore air quality section. The
Canadian station readings section has its own limit, and an oversize answer leaves the section out. Each
answer behind the measured station section for Finland, Denmark, Greenland, the Faroe Islands, Austria,
Sweden, Switzerland, Germany, Slovenia, Czechia, Latvia, Belgium, the Netherlands, Norway, South Tyrol and Trentino has a limit as well, with the same result, except that an oversize answer
of SMHI for wind, direction, humidity or precipitation, or of DWD for wind or precipitation, leaves out
only that value. The
MET Malaysia district forecast section does the same
(see [MET Malaysia District Forecast Failures](#met-malaysia-district-forecast-failures)), and so does
the Environment Canada city forecast section
(see [Environment Canada City Forecast Failures](#environment-canada-city-forecast-failures)) and the
Singapore two-hour forecast section
(see [Singapore Two-Hour Forecast Failures](#singapore-two-hour-forecast-failures)). Each SMHI
station list and file has a limit too, and an oversize one drops only its own columns of the Swedish
station section (see [Swedish Station History Section Failures](#swedish-station-history-section-failures)).
Each MeteoSwiss list and station file has a limit as well. An oversize list leaves the Swiss station
section out, and an oversize file drops only the columns that needed it
(see [Swiss Station History Section Failures](#swiss-station-history-section-failures)). For the German
section, an oversize list or index leaves the section out, and an oversize station file only makes the server
try the next station
(see [German Station History Section Failures](#german-station-history-section-failures)). An oversize
answer of GeoSphere Austria leaves the Austrian section out
(see [Austrian Station History Section Failures](#austrian-station-history-section-failures)). For the
Belgian section, an oversize station list or answer leaves the section out
(see [Belgian Station History Section Failures](#belgian-station-history-section-failures)). For the Czech
section, an oversize list or folder page leaves the section out, and an oversize station file only makes the
server try the next station
(see [Czech Station History Section Failures](#czech-station-history-section-failures)). For the Finnish
section, an oversize answer leaves the section out
(see [Finnish Station History Section Failures](#finnish-station-history-section-failures)). For the Danish,
Slovenian, Estonian and Canadian sections, an oversize station list leaves the section out, and oversize values only make the
server try the next station
(see [Danish Station History Section Failures](#danish-station-history-section-failures),
[Slovenian Station History Section Failures](#slovenian-station-history-section-failures),
[Estonian Station History Section Failures](#estonian-station-history-section-failures) and
[Canadian Station History Section Failures](#canadian-station-history-section-failures)). For the Japanese
section, an oversize page only makes the server try the next station
(see [Japanese Station History Section Failures](#japanese-station-history-section-failures)). The Environment
Agency's rain gauge list and each gauge's readings have limits too. An oversize list leaves the English
rain section out, and oversize readings only make the server try the next gauge
(see [English Rain Section Failures](#english-rain-section-failures)). The US smoke
forecast section has its own limit, and an oversize answer leaves the section out
(see [Smoke Forecast Section Failures](#smoke-forecast-section-failures)). Each of NOAA's two drought
outlook maps has a limit of 64 KiB, and an oversize answer counts as a failure of that map only.

The server also never follows a redirect. A 3xx answer fails with that service's fixed
`returned status <N>` message and is not retried.

### Optional Dependency Errors

Unlike everything above, this is a **configuration** state, not an upstream outage. No weather
service is down — the server was installed without an optional package, and the tool that needs it
says so rather than guessing.

#### Lightning package missing

```
This server was installed without the optional "mqtt" package, which lightning
detection requires. Reinstall without --omit=optional
(e.g. npm install -g @dangahagan/weather-mcp) to enable it.
```

Returned by `get_lightning_activity` as an error result. The same text appears inside
`get_weather_summary` when `lightning` is requested, under a `## lightning (unavailable)` heading —
there the summary still succeeds and its other sections are unaffected.

Check:
- Whether the server was installed with `--omit=optional` (`npm ls mqtt` in the install prefix
  resolves nothing if so)
- Reinstall without the flag to restore lightning: `npm install -g @dangahagan/weather-mcp`

This error is deliberately **not** a silent degradation. Reporting "no strikes" because a package
is missing would be a confidently wrong answer on safety data, so the absence is surfaced instead.

#### Lightning package present but unloadable

```
The optional "mqtt" package is installed but could not be loaded, so lightning
detection is unavailable. This usually means a damaged or partial install;
reinstalling the server (e.g. npm install -g @dangahagan/weather-mcp) repairs it.
```

A different state from the one above, with a different remedy: the package **is** installed, so
reinstalling without `--omit=optional` would not help. It usually means a damaged or partially
extracted `node_modules` — a package whose own dependencies are missing reports this, as does one
whose files were truncated.

Check:
- `node -e "import('mqtt').then(() => console.log('ok'), e => console.log(e.code, e.message))"`
  from the install prefix — it names what actually failed
- Reinstall the server, or clear the npm cache (`npm cache clean --force`) and reinstall

Like the case above, this reaches both surfaces and is never a silent degradation.

**Restart the server after repairing the install.** The server does not cache this failure — the
next lightning query genuinely re-attempts the load — but Node caches the failed module itself, so
within one process every retry replays the same error even once the files on disk are fixed. MCP
clients spawn the server per session, so reconnecting is usually enough.

#### Lightning feed unreachable

```
## ⚪ Safety Status: UNKNOWN (LIVE FEED UNAVAILABLE)

The live lightning feed could not be reached, so no strikes could be observed for
this area. This is not an all-clear.
```

**Unlike the two package cases above, this is not a tool error.** It arrives *inside* a normal
lightning report, and `get_lightning_activity` still returns a result. The two states differ in
what can be repaired: a missing or broken `mqtt` package is a permanent property of the install
that only the user can fix, so the tool refuses rather than answering. An unreachable broker is
transient — the client reconnects on its own — and the report still carries real information: the
location, the requested window, how much of the safety look-back was monitored (at least 30 minutes are
needed for full coverage), and any strikes already buffered from earlier monitoring.

Reporting it in-result also keeps `get_weather_summary` useful. The same ⚪ heading and explanation
render inline in the summary's `lightning` section; it does **not** collapse to
`## lightning (unavailable)` the way a thrown error would.

What the report will and will not claim:

- It never says "no strikes" as a finding. A feed that could not be reached observed nothing, and
  the report says so in those words.
- It does not tell you to re-check shortly. During an outage every re-check reads the same zero, so
  the advice is to consult official weather services — the NWS or your national authority.
- Strikes buffered before the outage keep their verdict. A buffered EXTREME strike still renders as
  EXTREME; a buffered strike beyond the safe-band threshold stays listed when it is inside the request,
  and is named when it is the nearest one and outside it, but under the UNKNOWN heading rather than an
  all-clear.

The cause (connect timeout, connection error, or a failed subscribe) is written to the **stderr log
only**, never to the report. Nothing about the broker — its URL included — reaches either surface.
The connect-time log line names the endpoint — scheme, host and port — so you can see which broker
the server is using. It never carries the username, password or query string of
`BLITZORTUNG_MQTT_URL`.

**When the broker refuses the connection itself,** the server keeps trying with the same client, but more slowly
than the 5 seconds after a lost connection:

- Return code 3 (server unavailable): it waits 15 seconds, then 30 seconds, then 1, 2, 4 and 8 minutes, and
  after that 10 minutes each time.
- Return codes 1, 2, 4 and 5 (protocol version, client id, login, no permission): it waits 10 minutes each time.
  For codes 4 and 5, check the login in `BLITZORTUNG_MQTT_URL`. A change of that variable needs a restart.

Each refused try logs one line with the return code as `code`, for example:

```
MQTT connection error { name: 'ErrorWithReasonCode', code: 5 }
```

A query during a wait does not start a try. It waits up to 30 seconds for the connection, and then reads UNKNOWN.
Once the broker accepts, the server asks for its areas and the usual 5 seconds apply again.

**The same report appears when the broker is connected but does not accept a part of the area.** The
server watches an area as a set of map tiles, and an area counts as watched only when the broker has
accepted all of them on the current connection. After a dropped connection the server asks for every
tile again. Other areas are not affected by a tile that fails. There are two cases:

- **The broker refuses a tile.** The server stops tracking that tile. The next query for the area asks for it
  again, and so does the pre-warm of a saved location, which runs every 30 minutes. A pre-warm can skip the
  place while the server is reconnecting or when the subscription limit is reached. If the broker refuses
  again, the report reads UNKNOWN. If it accepts, coverage starts at that time. A refusal after a reconnect
  logs one warning, with the number of tiles only:

  ```
  Lightning tiles refused by the broker after a reconnect { count: 2 }
  ```

- **The broker does not answer for a tile after a reconnect.** The tile stays tracked, and the server asks for
  it again at the next reconnect. Until then, reports for the area read UNKNOWN. When the request ends without
  a usable answer, the log says `Lightning tiles not confirmed by the broker after a reconnect`, with the
  number of tiles and the name and code of the error. If the connection closes while the server waits for the
  answer, you see this warning as well as `MQTT connection closed`.

No action is usually needed. If every lightning query reports an outage, check outbound access to
the broker on port 1883, or set `BLITZORTUNG_MQTT_URL` to a reachable one.

#### Lightning: just started watching

The report reads `⚪ Safety Status: UNKNOWN (JUST STARTED WATCHING)`. The server has watched the area for less than
15 minutes without a break and has seen no strike within 50 km. A farther one is named. **This is not an all-clear, and it is not a tool error** (`isError` is not
set). It is normal for the first question about a place, and for a saved place just after the server starts.
It also comes after the connection to the feed was lost, and after the computer slept or its clock was changed; the
report then says so. If you see it often, check the network of the computer. Look at the sky, ask again in some minutes,
and consult official weather services before a safety decision. A full buffer in these minutes does not end it. A strike within 50 km gives ELEVATED, HIGH or EXTREME at once.

A report can also say that **the computer that runs this server slept, or its clock was changed**. Strikes of that time
may be missing, so coverage starts again when the server notices it. It takes a change of over a minute, in one step or
several. If you see this often and the computer does not sleep, check its clock (NTP).

#### No recent lightning data

The report reads `⚪ Safety Status: UNKNOWN (NO RECENT DATA)`. The server has watched the area for 30 minutes
or more, and no usable strike of the last 30 minutes came in from **any** area it watches. The feed sends a
message only when a strike is detected, so the server cannot tell a quiet sky from a feed that has stopped.
**This is not an all-clear, and it is not a tool error** (`isError` is not set). There are two forms:

- **"… it has sent no strike of the last 30 minutes from any area this server watches"**: nothing recent came.
  This is usual in quiet weather, and in a quiet region it can last for days. When the report still lists an older
  strike, or strikes were removed from a full buffer, it says instead that a storm that ended and a feed that
  stopped look the same.
- **"Messages arrived from the live lightning feed, but none was a usable strike of the last 30 minutes"**: see
  *Lightning feed message rejected* below.

When only a part of the time that the safety level looks at was covered (a first lookup, a dropped connection or a
full buffer), the report keeps the cautions for that too: a closer strike may have been missed or removed, the
nearest distance is an upper limit, and the reason. "Recent" goes by the times that the strikes carry and the clock
of the server's computer.

What to do:

- Consult official weather services (the NWS or your national authority).
- If it stays while there are storms near a watched place, check the clock of the server's computer (NTP), and
  `BLITZORTUNG_MQTT_URL` if you set it.
- One recent strike in any watched area ends it, for all of them. A saved place in a stormier region is watched too.

An ELEVATED, HIGH or EXTREME verdict keeps its heading, and an outage is reported as an outage.

#### Lightning strike buffer full

The server keeps at most 10,000 strikes, for all the areas it watches together. When the limit is
reached, it removes the oldest tenth and logs:

```
Lightning strike buffer at capacity, removing oldest entries { currentSize: 10000, maxSize: 10000, securityEvent: true }
```

A removed strike cannot be counted any more, so coverage of **every** watched area starts after the
newest strike removed. When that falls inside the time that the safety level looks at
(the requested window, or the last 30 minutes when that is longer), a safe-band report reads
`🟢 Safety Status: SAFE (LIMITED DATA)` and gives the limit as the reason. **This is not an
all-clear.** In the first 15 minutes of watching an area, or after a break in the watch, it reads `UNKNOWN (JUST STARTED WATCHING)`.
An ELEVATED, HIGH or EXTREME verdict keeps its heading. The report sends you to official
weather services and does not say to re-check shortly, because the buffer can stay full while a storm lasts.

The report returns to full coverage when the newest removed strike is older than that time. SAFE also needs
a usable strike of the last 30 minutes from some watched area: with 30 minutes covered and none, the report
reads `UNKNOWN (NO RECENT DATA)` and still gives the limit as the reason for the missing minutes. If the
warning repeats, watch fewer places or use a smaller radius: every watched area shares the one buffer. A
radius under 50 km does not help more, because the server watches out to about 50 km for the safety level.

#### Lightning feed message rejected

**Nothing appears in the report while other strikes are usable.** A message from the broker that is malformed, larger than 4 KB,
not a JSON object, has a wrong-typed or out-of-range coordinate, a missing or non-positive time, or
a time more than 5 minutes ahead of the server's clock is dropped before it is buffered. The report
carries no per-message note, so one dropped strike is not named there. When no strike of the last 30 minutes
was usable, a report that would read SAFE after 30 watched minutes reads `UNKNOWN (NO RECENT DATA)` instead, and
says that messages arrived that could not be used. A
wrong-typed polarity, amplitude or station count does not drop the strike; that field reads as absent.

The stderr log carries at most one warning a minute:

```
Lightning feed messages rejected { rejected: { not_json: 3, future: 12 }, securityEvent: true }
```

It holds reason counts only — no topic, no message text, no parse error. The first reject warns at
once; later ones are counted and reported with the next reject after the minute is up, so counts
left when rejects stop are never printed.

- **Repeated `future` counts** mean the server's clock is behind. A clock more than 5 minutes slow
  rejects every real strike, and after 30 watched minutes the report then reads `UNKNOWN (NO RECENT DATA)`.
  Fix the host clock (NTP).
- **A clock more than 30 minutes fast gives no warning in the log.** Every strike is accepted, but looks old. The
  report then reads `UNKNOWN (NO RECENT DATA)` too, with the text for a feed that sent nothing recent. Fix the
  host clock (NTP).
- **Other reasons** point at the broker. Every message seen from the default public broker passes these checks. If you set
  `BLITZORTUNG_MQTT_URL`, check that broker's message format.
- **When reject counts rise and the report still gives a level**, some strikes were usable and others were
  not, so a strike can be missing. Consult official weather services — the NWS or
  your national authority — rather than reading the report as an all-clear.

### Life-Threatening Alert Banner Failures

The one failure on this page that renders **nothing at all**, deliberately.

`get_forecast`, `get_current_conditions` and `get_weather_summary` surface a banner when the
National Weather Service has a life-threatening alert active for a point in the
United States or an NWS-served territory (see
[Life-threatening alert banner](TOOLS.md#life-threatening-alert-banner)). When that lookup fails —
NOAA unreachable, a timeout, a malformed response — the banner is **omitted silently**. No note, no
placeholder, no "could not check". The weather report itself is unaffected and answers the question
as asked. The notice that takes the banner's place for an NWS test message comes from the same lookup,
so it is omitted in the same way.

The reverse case is different. When the banner was found and the forecast or the observation fails, the
banner is kept: it stands above the error message of `get_forecast` and `get_current_conditions`. When you
sent a name, the `**Location:**` line with the place that was used follows it, so a wrong match can be seen.
A failure with nothing above its message does not name the place.

`get_weather_summary` gets a second look when it includes `alerts`. If its first lookup gave no banner,
it reads the list that its own alerts section loaded, with no extra request. So a failed first lookup can
still give a banner there. When that section has no list either, the banner is omitted silently, as in the
other two tools. For all three, no banner is not an all-clear. When the first lookup gave a banner and the
section's list is empty, the banner stays, and a line above the section's ✅ says that the two were read a
moment apart, do not agree, and are no all-clear.

**This is the deliberate posture, not a swallowed error.** The banner is a *positive assertion
only*: it appears when there is something to say and is absent otherwise. A "could not check the
alerts" note would appear during every upstream hiccup and teach readers to skip the slot; worse,
announcing that the tool had *checked* would turn every silence into an implied all-clear. So the
banner's absence carries no information in either direction, whether the lookup succeeded and found
nothing or failed outright.

**Call `get_alerts` for the authoritative answer.** That tool reports alert coverage under full
contract rules — a fetch failure there *propagates* as an error rather than rendering an empty
result, and an uncovered region is reported as uncovered rather than as quiet.

The failure is recorded once to the **stderr log**: by the NOAA client's own warning when it
logged that answer (a rate limit or a rejected request), otherwise by the banner's `securityEvent`
warning carrying only the HTTP status and error type — never a URL and never the raw upstream
error. It is **not retried**,
so a slow or dead NOAA alerts endpoint never adds latency to a forecast. Nothing about the failure
reaches the tool result. The alerts section of `get_weather_summary` makes its own request, with its own
retries and its own error text.

When NWS answers that the alerts point is outside its area, the banner is omitted. A fresh refusal is logged at INFO. A cached refusal adds no log entry.

### Historical Storm-Report Section Failures

`get_historical_weather`'s storm-report section (US points) says what happened to each report
day, and never lets a day it could not read look like a quiet day:

- `Storm reports could not be retrieved for <date>.` — the request failed (timeout, outage, error
  answer, oversize or unreadable file), or the file was not there after 12 seconds. Each day has
  its own 12 seconds, so the other days are still shown. It is not retried. A file that comes
  later is kept for the next call. A request that fails is logged once, by the SPC client. A wait
  that ends first is logged by the section, and the client can log its own failure later.
- `SPC published no storm report file for <date>.` — the SPC answered that no file exists. For a day that still
  runs: `… for <date> so far; this report day ends at 12:00 UTC on <next date>.`
- `The SPC report day for <date> has not started yet; …` — no request is made.

- `*1 row of the SPC file for <date> could not be read, so a report near this point may be missing.*`:
  the other rows were read, and their reports are listed above this line. It is shown wherever the
  point is, because the position is part of what could not be read.
- `*The SPC file for <date> held more than 5,000 reports, so none of them is listed. This does not mean
  that there were no reports.*`: the file is over this server's limit.

For a day that still runs, a failed or cut file adds `The day is still in progress: this report day ends at 12:00 UTC
on <next date>.`

`No storm reports within 25 miles.` is shown only for a day whose file was read in full. When rows could
not be read, the sentence is `No storm reports within 25 miles among the rows that could be read.` For a day that still
runs it is `No storm reports within 25 miles so far; this report day ends at 12:00 UTC on <next date>.`

### Historical Observed-Station Section Failures

`get_historical_weather`'s observed station record (US points, from RCC ACIS) is optional context.
When ACIS fails (timeout, outage, error answer, oversize or unreadable answer), **the section is
omitted silently**: the main answer and the storm reports are unaffected, and nothing in the result
says so. The section is a positive assertion only, so its absence says nothing about the weather.
The failure is logged once to stderr as `ACIS observed section failed; omitted`, with the error
class only, and is not retried. No station within 25 km with a usable record, and too little time
left in the tool call, also omit the section, with one info line in the log.

### Swedish Station History Section Failures

`get_historical_weather`'s `## Measured by SMHI stations (Sweden)` section is an addition to the main
answer. A failure in it is never an error result, and the main answer is unaffected. Nothing in the
answer says that a part is missing:

- **A station list or a station file fails** (timeout, outage, error answer, rate limit, or an answer
  that is too large or not usable). That product is left out: the high and low columns, or the
  precipitation column. The server does not try a second station for it. The other product still shows.
- **The file of the low fails.** Only the low column is left out.
- **SMHI answers that a file does not exist** (HTTP 404). That is not a failure. The file adds no days,
  and the station is used only if it still has enough of them.
- **Both products fail, the country lookup fails or does not give Sweden, or the section is not ready
  within 12 seconds.** The whole section is left out. It runs beside the main answer, so the 12 seconds
  are a limit on the section, not time added to every call.

The section is also absent, with no failure, when no SMHI station within 25 km has enough days. A
missing section says nothing about the weather, or about whether a station is near. When the main
answer itself fails, the error is the same as before and no section is shown.

Each request is capped at 6 seconds. Nothing is retried within the call, and that includes a rate limit
(HTTP 429). A failure is not cached, so the next call asks again. After the 12 seconds no new request
starts, but a request already running can finish and is then cached. The next call can therefore show
the section.

A failed request, or an answer that is not usable, is logged once to stderr as `SMHI request failed`,
with the product, the status and the error code. Any other failure in the section is logged once as
`Swedish station section omitted`, with the error class and code. A failed country lookup logs its own
warning. An expired wait is one info line, `Swedish station section omitted: wait expired`. The SMHI
lines carry no coordinate, station name, station number or URL. See
[`get_historical_weather`](TOOLS.md#4-get_historical_weather).

### Swiss Station History Section Failures

`get_historical_weather`'s `## Measured by MeteoSwiss stations (Switzerland)` section is an addition to
the main answer. A failure in it is never an error result, and the main answer is unaffected. Nothing in
the answer says that a part is missing:

- **The station list or the data inventory fails** (timeout, outage, error answer, rate limit, or an
  answer that is too large or not usable). The whole section is left out.
- **A station file fails** in one of the same ways. One file holds the high, the low and the
  precipitation of a station. What that file was needed for is left out: the high and low columns, the
  precipitation column, or the whole section when both needed it. The server does not try a second
  station in its place. One exception: early in a year the file of recent values is also tried for days of
  the year before. When it fails and was asked for only because of that year, the server goes on as
  without it, and can take the next station.
- **MeteoSwiss answers a station file with a rate limit** (HTTP 429). The section sends no further request.
  It still uses station files that the server has in its cache.
- **MeteoSwiss answers that a file is not there** (HTTP 403 or 404). That is a failure like any other.
- **The country lookup fails or does not give Switzerland, or the main answer has no elevation.** The
  whole section is left out.
- **The section is not ready within 12 seconds of the main answer.** The whole section is left out. The
  lists and the country lookup start beside the main answer, but the station files wait for the
  elevation in it. The 12 seconds therefore start when the main answer is ready, and they are the most
  that the section can add to a call.

The section is also absent, with no failure, when no MeteoSwiss station within 25 km and within 200 m of
the point's elevation has enough days. Early in a year that can include ranges in the year before, from
the day on which the file of recent values starts again until MeteoSwiss rewrites its history files. A missing section says nothing about the weather, or about whether
a station is near. When the main answer itself fails, the error is the same as before, no section is
shown and no station file is requested.

Each request is capped at 6 seconds. Nothing is retried within the call, and that includes a rate limit
(HTTP 429). A failure is not cached, so the next call asks again. After the 12 seconds no new request
starts, but a request already running can finish and is then cached. The next call can therefore show
the section.

A failed request, or an answer that is not usable, is logged once to stderr as
`MeteoSwiss request failed`, with the product, the status and the error code. Any other failure in the
section is logged once as `Swiss station section omitted`, with the error class and code. A failed country
lookup logs its own warning. An expired wait is one info line,
`Swiss station section omitted: wait expired`. The MeteoSwiss lines carry no coordinate, station name,
station code or URL. See [`get_historical_weather`](TOOLS.md#4-get_historical_weather).

### German Station History Section Failures

`get_historical_weather`'s `## Measured by DWD stations (Germany)` section is an addition to the main
answer. A failure in it is never an error result, and the main answer is unaffected. Nothing in the answer
says that a part is missing:

- **The station list fails, or the index of the checked files when the range needs it** (timeout, outage,
  error answer, rate limit, or an answer that is too large, cut or not usable). The whole section is left
  out.
- **A station file fails** in one of the same ways, or is not there (HTTP 404). The server tries the next
  station. It tries three at most for the high and low, and three for precipitation. One file holds all
  three values, and no file is requested twice in a call.
- **The country lookup fails or does not give Germany, or the main answer has no elevation.** The whole
  section is left out.
- **The section is not ready within 12 seconds of the main answer.** The whole section is left out. The
  country lookup and the lists start beside the main answer, but the station files wait for the elevation in
  it. The 12 seconds are the most that the section can add to a call.

The section is also absent, with no failure, when none of the tried stations has enough days. A missing
section says nothing about the weather, or about whether a station is near. When the main answer itself
fails, the error is the same as before, no section is shown and no station file is requested.

A call sends at most eight requests to DWD, one after the other, each capped at 6 seconds. Nothing is retried
within the call, and that includes a rate limit (HTTP 429). A failure is not cached, so the next call asks
again, until three requests of one kind in a row have failed: then the server sends no request of that kind
for a minute or more. A file that is not there does not count as such a failure.

A failed request, or an answer that is not usable, is logged once to stderr, for example as
`German daily station list request failed` or `German daily station file (recent) request failed`, with the
status and the error code. Any other failure in the section is logged once as
`German station history section omitted`, with the error class and code. A failed country lookup logs its own
warning. An expired wait is one info line, `German station history section omitted: wait expired`. The DWD
lines carry no coordinate, station name, station number, date or URL. See
[`get_historical_weather`](TOOLS.md#4-get_historical_weather).

### Austrian Station History Section Failures

`get_historical_weather`'s `## Measured by GeoSphere Austria stations` section follows the same rules, with
two requests: the station list, and the values of up to four stations together. When either fails, the whole
section is left out.

GeoSphere Austria is slow at times, so a request to it can take 30 seconds, although the section waits only
12. An answer that comes later is cached, and the next call can show the section: wait about half a minute.
GeoSphere Austria allows 240 requests an hour for one address, and the measured section of
`get_current_conditions` uses the same allowance. The server never sends a request to it twice.

The log lines are `Austrian daily station list request failed`, `Austrian daily station values request
failed`, `Austrian station history section omitted` and
`Austrian station history section omitted: wait expired`, with the same content as the German ones.

### Belgian Station History Section Failures

`get_historical_weather`'s `## Measured by RMI stations (Belgium)` section follows the same rules as the
German one, with two requests: the station list (6 seconds at most), and the values of the whole country for
the range (10 seconds at most). When either fails, the whole section is left out. An answer of RMI that says
itself that it holds only a part of the rows is refused, never read as "no value".

A range that ends before 27 February 2000 makes no request, because RMI has no values for it.

The log lines are `Belgian daily station list request failed`, `Belgian daily station values request failed`,
`Belgian station history section omitted` and `Belgian station history section omitted: wait expired`, with
the same content as the German ones.

### Czech Station History Section Failures

`get_historical_weather`'s `## Measured by CHMI stations (Czechia)` section follows the same rules as the
German one:

- **The table of station places, the page of the temperature files or the page of the precipitation files
  fails.** The whole section is left out.
- **A station file fails.** The server tries the next station, two at most for the high and low and two for
  precipitation.
- **A month file is not there (HTTP 404).** CHMI has no such file, so its days read `no value`. This is not a
  failure of the station. When too few days are left, the server tries the next station.
- **The page of the month files fails.** It is read only on the first seven days of a month. The server then
  looks for the file of the last month in the folder of that month.

A call asks for at most eight station files, failed ones included, besides the three lists and that page. The
requests go one after the other. When a range needs more than eight files, there is no section. This is known
before the first file, except in the weeks in which the file of the last full year is not yet there (January and
February): then up to six files of past years can be read first. Lists and month files are capped at 6 seconds each, the files of past years at 10.

The log lines are `Czech daily station places request failed`, `Czech daily temperature file list request
failed`, `Czech daily precipitation file list request failed`, `Czech daily month file list request failed`,
`Czech daily history file request failed`, `Czech daily month file request failed` (also for a 404),
`Czech station history section omitted` and `Czech station history section omitted: wait expired`, with the
same content as the German ones.

### Finnish Station History Section Failures

`get_historical_weather`'s `## Measured by FMI stations (Finland)` section follows the same rules as the
German one, with two or three requests, one after the other: all stations of the country on the last day of the
range (10 seconds at most), the same for the newest day, when that is another one, and the values of the
chosen stations (6 seconds at most). When one fails, the whole section is left out.

FMI refuses a whole request (HTTP 400, `Unknown 'fmisid' value!`) when it does not know one of the station
numbers, and it does not know those of many closed stations. So the server asks only for stations that are in
the newest day too.

An answer with a row that cannot be read, with a station that was not asked for, or with a time that is no day
of the range is refused, never read as "no value". So is a day of the whole country with fewer than 100
stations (79 for days before 1959).

The log lines are `Finnish daily station list request failed`, `Finnish daily station values request failed`,
`Finnish station history section omitted` and `Finnish station history section omitted: wait expired`, with
the same content as the German ones.

### Danish Station History Section Failures

`get_historical_weather`'s `## Measured by DMI stations (Denmark)` or `(Greenland)` section follows the same
rules as the German one. The server asks for the station list, and then, one request after the other, for the
hourly and the daily values of the high, the low and the precipitation. That is 7 requests as a rule and 15 at
most, each with 6 seconds at most. When the list fails, the section is left out. When values of the high or the
precipitation fail, the next station is tried, three for each at most and fewer when the 15 requests would not
be enough. When values of the low fail, only that
column is left out.

A daily value that the hourly measurements do not confirm is not a failure: the day reads `no value`. An answer
that is cut, that has a time that cannot be read, or in which no row fits the request, is refused. A station with
an entry in the list that cannot be read, or whose period ends before it starts, is left out. When such an entry
has no station number, each station whose last known period ends in the range is left out. The list is then kept
for 10 minutes only. An hourly amount with a third decimal is no value, and a
row with a time a part of a second after the hour is not used for that hour.

The log lines are `Danish daily station list request failed`, `Danish hourly station values request failed`,
`Danish daily station values request failed`, `Danish station history section omitted` and
`Danish station history section omitted: wait expired`, with the same content as the German ones.

### Slovenian Station History Section Failures

`get_historical_weather`'s `## Measured by ARSO stations (Slovenia)` section follows the same rules as the
German one, with two requests as a rule and five at most: the station list (5 seconds at most) and the values
of two stations at a time (20 seconds at most). When the list fails, the section is left out. When a request for
values fails, the next stations are tried, four for each product at most.

ARSO's archive can take several seconds for a long range. The section waits 12 seconds in all. An answer that
comes later is kept, so the next call can show it.

The archive has no documented interface. An answer in another form, for another period than a day, with another
quantity or unit, with a value or day that stands twice, or with a station or day that was not asked for, is
refused, never read as "no value". A station whose entry in the list cannot be read is left out, and the list is
then kept for 10 minutes only.

The log lines are `Slovenian daily station list request failed`, `Slovenian daily station values request
failed`, `Slovenian station history section omitted` and `Slovenian station history section omitted: wait
expired`, with the same content as the German ones.

### Canadian Station History Section Failures

`get_historical_weather`'s `## Measured at climate stations (Environment Canada)` section follows the same rules
as the German one, with two reads as a rule and nine at most: the station list and the values of one station
at a time (10 seconds at most for each; one is repeated once when the server had closed the reused connection).
When the list fails, the section is left out. When a request for values
fails, the next station is tried, four for each product at most.

An answer that is not whole is refused, never read as "no value": the server compares the number of rows with the
number that the source states, and a link to a next page counts as cut. So is an answer with a day or station that
was not asked for, or with a day that stands twice. A station whose entry in the list cannot be read is left out,
and the list is then kept for 10 minutes only. A list with fewer than 5,000 usable stations is refused.

The log lines are `Canadian daily station list request failed`, `Canadian daily station values request failed`,
`Canadian station history section omitted` and `Canadian station history section omitted: wait expired`, with the
same content as the German ones.

### Estonian Station History Section Failures

`get_historical_weather`'s `## Measured by Estonian Environment Agency stations (Estonia)` section follows the
same rules as the German one, with two or three reads as a rule and seven at most: the station list (6 seconds
at most) and, one after the other, the values of one station and product (10 seconds at most). When the list
fails, the section is left out. When a request for values fails, the next station is tried, three for each product
at most. A range that starts before 1 May 2009 sends no request.

An answer with a station, value or month that was not asked for, with a date that does not exist, or with a text in
place of a number is refused, never read as "no value". So is an answer of 20,000 rows, because the source can have
cut it there, and an answer with a status other than 200. When a day has several values, the one published last
counts. Different values are `no value` when two of them share the latest time of publication, or when a time is not
a certain one. The server asks for the latest publications first, so an answer that is cut without a sign lacks days
and does not show an old value. A station with an entry in the list that cannot be read is left out, and the list is
then kept for 10 minutes only.

The log lines are `Estonian daily station list request failed`, `Estonian daily station values request failed`,
`Estonian station history section omitted` and `Estonian station history section omitted: wait expired`, with the
same content as the German ones.

### Japanese Station History Section Failures

`get_historical_weather`'s `## Measured by JMA stations (Japan)` section follows the same rules as the German
one, with one to three requests as a rule and six at most: one page for each station and month (6 seconds at most
for each). Two requests start at least one second apart, whichever call asks. There is no station list to ask for,
because it is part of the server. When a page fails, the next station is tried, two for each product at most. A
range that touches more than three calendar months up to yesterday, or starts before 1991, sends no request.

A page is read by the names of its columns. It is refused, never read as "no value", when its breadcrumb or the link
of one of its days names another station, month or day, when a value has markup in it, when a column is missing or stands twice, when a row has another number of cells, or when a day of
the month is missing. If JMA changes the form of its pages, the section is therefore left out.

The log lines are `Japanese daily station values request failed`, `Japanese station history section omitted` and
`Japanese station history section omitted: wait expired`, with the same content as the German ones.

### English Rain Section Failures

`get_historical_weather`'s `## Measured rain nearby (Environment Agency, England)` section is an addition
to the main answer. A failure in it is never an error result, and the main answer is unaffected. Nothing
in the answer says that the section is missing:

- **The national list of rain gauges fails** (timeout, outage, error answer, rate limit, or an answer
  that is too large or not usable). The section is left out.
- **The country lookup fails or does not give Great Britain.** The section is left out.
- **The readings of a gauge fail** in one of the same ways, or are cut at 500 rows, or belong to another
  measure. The server tries the next nearest gauge, three at most.
- **The section is not ready within 6 seconds**, all its requests included. It is left out. The wait runs
  beside the main answer.
- **The rain source is resting.** After three failed rain requests in a row, for any place, the server sends no
  rain request for a minute or more, and then tries one. The river levels and the flood warnings of the
  Agency are not affected.

The section is also absent, with no failure, when the range ends before yesterday at the place, when no rain
gauge is within 10 km, or when none of the nearest three can be used: a gauge that sent nothing, whose newest reading is
over 6 hours old, with fewer than 87 of its 96 quarter-hours, or with an impossible value. **A missing
section does not mean that it was dry.** When the main answer itself fails, the error is the same as
before and no section is shown.

Each request is capped at 30 seconds (`API_TIMEOUT_MS` when that is lower), because the Agency can need 16
seconds for the readings of one gauge. Nothing is retried within the call, and that includes a rate limit
(HTTP 429). A failure is not cached, so the next call asks again, unless the source is resting.

**When a call waits.** When the Agency is fast, or its answers are cached, the section adds little or nothing to
a call. In a slow hour a call can take 6 seconds and have no section. A request already running then
goes on and is cached. When only the list was late and the place is known to be in Great Britain, the server also
asks for the readings of the nearest gauge. Nothing else starts after the wait. So a call at the same place about
half a minute later normally has the section. When the nearest gauge sends nothing, the next one is asked
only then, so it can take one more call.

A failed request, or an answer that is not usable, is logged once to stderr as
`Environment Agency rainfall request failed`, with the operation, the status and the error code. Any
other failure in the section is logged once as `English rain section omitted`, with the error class and
code. A failed country lookup logs its own warning. An expired wait is one info line,
`English rain section omitted: wait expired`. A rest is one warning, `Optional source resting after repeated
failures`. None of the rain lines carries a coordinate, gauge number or URL.
See [`get_historical_weather`](TOOLS.md#4-get_historical_weather).

### Forecast Thermal-Stress Line Failures

`get_forecast`'s per-day heat-stress and frostbite lines, and the NWS HeatRisk line on the NOAA
path, are positive assertions only. On the Open-Meteo path, if the one hourly request behind them
fails, the forecast renders without the lines, and nothing says so. The failure is logged once to
stderr, by the Open-Meteo client when it logged that answer (a rate limit or a rejected request),
otherwise by one warning with the error class. On the NOAA path, if the gridpoint read fails, the
NOAA forecast still renders, without the lines (HeatRisk and the heat line from NWS's WBGT forecast
included) and without saying so; it never falls back to Open-Meteo because of it. One warning with
the error class is logged, unless the NOAA client already logged that failure. Neither path
retries. A failed gridpoint read caches nothing, so the forecast's snow-and-ice section, which
reads the same gridpoint, makes one more request of its own.

### SPC Convective Outlook Line Failures

`get_forecast`'s SPC line (see [SPC convective outlook line](TOOLS.md#spc-convective-outlook-line))
follows the banner's posture exactly. When a day's outlook file cannot be fetched (timeout,
connection failure, an error status, an oversize answer) or cannot be read (an unexpected shape or
category), **that day's line is omitted silently** and the forecast is unaffected. The line is a
positive assertion only, so its absence says nothing either way; a "could not check" note would
imply that its presence elsewhere was a check. Each failed day is logged once to stderr and is
not retried. A failed request is logged by the SPC client (an error-level line with the status and
code); a file that cannot be read is logged by the line's own `securityEvent` warning with the day
and the error class.

### CPC 6-10 and 8-14 Day Outlook Failures

`get_forecast`'s CPC outlook section (see
[CPC 6-10 and 8-14 day outlook section](TOOLS.md#cpc-6-10-and-8-14-day-outlook-section)) is optional
context, and its four requests (two windows, temperature and precipitation) settle one by one.
When one request fails (timeout, connection failure, an error status, a redirect, an oversize,
empty or unreadable answer), **that variable reads `not available`** and the rest of the section
renders. When all four fail, **the section is omitted silently**. The forecast is unaffected either
way, and the call is never an error result because of it. A map issued more than 2 days ago or
after today, a window that has already ended, a variable from an older issue than the others, and
a variable whose dates differ from the other variable's in the same window also read
`not available`. Nothing is retried. A failure is not cached, and neither are the other three
answers of that call, so the next call asks for all four again. Each failure is logged once to
stderr, with no coordinate: by the CPC outlook client (`CPC outlook request failed` with the
status and code, or `CPC outlook response unusable` with the error class), as
`CPC outlook is stale; variable omitted` for a stale map, or as
`CPC outlook dates disagree; variable omitted` for mismatched dates. When the tool
call has less than 10 seconds left, the section is skipped with one info line. The absence of the
section says nothing about the outlook.

### MET Malaysia District Forecast Failures

`get_forecast`'s MET Malaysia section (see
[MET Malaysia district forecast section](TOOLS.md#met-malaysia-district-forecast-section)) is an
addition to the model forecast. A failure in it is never an error result, and the forecast is
unaffected. **The section is omitted silently** when:

- the request to data.gov.my fails, takes longer than 6 seconds or is refused by the rate limit
  (HTTP 429);
- the answer is too large, empty or not usable;
- the country lookup fails, or does not give Malaysia;
- the section is not ready within 7 seconds. It runs beside the forecast, so the 7 seconds are a
  limit on the section, not time added to every call.

The section is also absent, with no failure, where the point has no district: Lojing and some small
islands, such as Sipadan. A missing section says nothing about the weather. When the forecast itself
fails, the error is the same as before and no section is shown.

Nothing is retried within the call, and that includes a rate limit. A good answer is cached for 60
minutes and serves every place in Malaysia. A failure is not cached, so the next call asks again.
data.gov.my allows 4 weather requests a minute. Several calls in a row while the source is slow can
pass that limit, and the section then stays absent for a short time. Wait a minute and ask again.

A failed request, or an answer that is not usable, is logged once to stderr as
`MET Malaysia request failed`, with the status and the error code. Any other failure in the section
is logged once as `Malaysian forecast section omitted`, with the error class and code. A failed
country lookup logs its own warning. An expired wait is one info line, `Malaysian forecast section
omitted: wait expired`. The MET Malaysia lines carry no coordinate, district name or URL.

### Environment Canada City Forecast Failures

`get_forecast`'s Environment Canada section (see
[Environment Canada city forecast section](TOOLS.md#environment-canada-city-forecast-section)) is an
addition to the model forecast. A failure in it is never an error result, and the forecast is
unaffected. **The section is omitted silently** when:

- the request to Environment and Climate Change Canada (ECCC) fails, takes longer than 5 seconds or
  is refused by a rate limit (HTTP 429);
- the answer is too large or not usable;
- the country lookup fails, or does not give Canada;
- the section is not ready within 6 seconds. It runs beside the forecast, so the 6 seconds are a
  limit on the section, not time added to every call.

The section is also absent, with no failure, when no place within 10 km has a forecast issued in the
last 18 hours. A missing section says nothing about the weather, and nothing about warnings. When the
forecast itself fails, the error is the same as before and no section is shown.

Nothing is retried within the call, and that includes a rate limit. A good answer is cached for 30
minutes. A failure is not cached, so the next call asks again, until three requests in a row have
failed. The server then stops asking ECCC for city forecasts for 60 seconds, or longer when ECCC
asks for it (`Retry-After`), up to 10 minutes. In that time the section is absent, unless the answer for the
point is still in the cache. Then one call asks again. The other Canadian sources, alerts included,
are not affected.

A failed request, or an answer that is not usable, is logged once to stderr as
`ECCC city forecast request failed`, with the status and the error code. Any other failure in the
section is logged once as `Canadian city forecast section omitted`, with the error class and code. A
failed country lookup logs its own warning. An expired wait is one info line, `Canadian city forecast
section omitted: wait expired`. The start of a rest is logged once as
`Optional source resting after repeated failures`. The ECCC lines carry no coordinate, place name,
region or URL.

### Singapore Two-Hour Forecast Failures

`get_forecast`'s NEA two-hour forecast section (see
[Singapore two-hour forecast section](TOOLS.md#singapore-two-hour-forecast-section)) is an addition to
the forecast. A failure in it is never an error result, and the forecast is unaffected. **The section is
omitted silently** when:

- the request to data.gov.sg fails or is refused by a rate limit (HTTP 429);
- the answer is too large or not usable. One area whose name or position cannot be read makes the whole
  file unusable, because it could be the area nearest to the point;
- the country lookup fails, or does not give Singapore;
- the section is not ready within 4 seconds. It runs beside the forecast, so the 4 seconds are a limit on
  the section, not time added to every call. The request itself may run for 20 seconds. Its late answer is
  kept, so the next call can show the section.

The section is also absent, with no failure, when the newest period has ended or starts more than 30
minutes ahead, when no reference point is within 6 km, or when NEA gives no word for the nearest area. A
missing section says nothing about the weather and nothing about warnings, and it never means dry weather.
When the forecast itself fails, the error is the same as before and no section is shown.

Nothing is retried within the call. A good file is cached for 5 minutes. A failure is not cached, so the
next call asks again, until three requests in a row have failed. The server then stops asking for this
file for 60 seconds, or longer when the source asks for it (`Retry-After`), up to 10 minutes. Then one
call asks again. An HTTP 404 does not count as such a failure. The other Singapore sections are not
affected: they read another address of data.gov.sg.

A failed request, or an answer that is not usable, is logged once to stderr as
`NEA two-hour forecast request failed`, with the status and the error code. Any other failure in the
section is logged once as `Singapore two-hour forecast section omitted`, with the error class and code. A
failed country lookup logs its own warning. An expired wait is one info line, `Singapore two-hour forecast
section omitted: wait expired`. The start of a rest is logged once as
`Optional source resting after repeated failures`. The NEA lines carry no coordinate, area name or URL.

### Forecast Discussion Failures

`include_discussion` is asked for, so its failures are **said**, one line per product, and never
fail the forecast:

- `The latest Area Forecast Discussion could not be retrieved.` (or `Hazardous Weather Outlook`)
  when that product's lookup fails;
- `The NWS office for this location could not be retrieved, so its forecast discussion is not shown.`
  when the point's office cannot be found;
- `<office> does not publish a Hazardous Weather Outlook through the NWS API.` is **not** a failure:
  the office's product list is empty. It is never a statement that there are no hazards.

Each failure is logged once to stderr, with no retry: by the NOAA client when it logged that
answer (a rate limit or a rejected request), otherwise by the discussion's own warning with the
product and error class (no office, no coordinate).

### Marine Observed Water Section

`get_marine_conditions` ends with observed tides, water levels, water temperature and buoys from NOAA CO-OPS and NDBC,
and near some Australian coasts with a wave buoy reading from IMOS/AODN, and near French coasts with a tide gauge reading from Shom (see [`get_marine_conditions`](TOOLS.md#9-get_marine_conditions)). The section is extra to the
marine report, so it **never fails the tool**. It is not silent, though: where it has no station
in range it prints a coverage line, and that line is a claim. So each part **states its own
failure**:

- `Tide predictions could not be retrieved.`
- `The current water level could not be retrieved.`
- `The water temperature could not be retrieved.`
- `Buoy observations could not be retrieved.`
- `Australian wave buoy readings could not be retrieved.`
- `French tide gauge readings could not be retrieved.`

A part fails when its request times out, cannot connect, answers with an error status, a redirect
or an oversize body, or answers with a body that cannot be read. A CO-OPS **403** is its throttle,
and a 429 is a rate limit: both show as "could not be retrieved", like any other failure. The
other parts and the marine report above still render.

Each of the four NOAA parts has 12 seconds for all its requests together. A part that is not ready
by then fails in the same way. Its requests go on, so a station list or a reading that comes later is
kept for the next call. The section logs one line for each part that failed; the client's own line on
the request can come later. The Australian part has 20 seconds, because its good answers can take
over 12. Its request also goes on, for 30 seconds at most, and a late answer is kept for the next call.

The water-level part also fails when the answer names another station than the one the server asked
for. The tide and water-level parts also fail when the answer is for the other product: a water level
instead of tide predictions, or the reverse. Such an answer is not cached, so the next call asks
again. CO-OPS does not name the station in a tide-prediction answer, so the server cannot check that
one.

The water-temperature part fails when its station list cannot be read, is cut off at its size
limit, skips a station row it could not read, carries an error, lists no station, or states a station count that differs from the list, when the reading request fails, is throttled or answers with an oversize body, or when the
answer cannot be read: an error answer, a body of the wrong shape, an answer for another station,
or more than 2,000 readings. It never fails the tool. It makes one request, and no farther station
is tried.

**The coverage line needs station lists that were read in full.** The coverage line appears only
when all four NOAA parts read their full station lists or buoy file and find no eligible station in
range. A list that failed, was cut off at its size limit, or skipped a station row it could not read
(a row that is not an object, or has no id or no usable position), makes that part a failure line, even when the retained
part of the list had a station in range: that station may not be the nearest. Such a list is not
cached, and the CO-OPS client logs one warning with the counts of skipped and total rows. The
coverage line is then never printed.

Not every empty part is a failure. A station with no recent data says
`Station <name> (<id>) published no recent reading.` For the water temperature, this also covers
a newest reading that is older than 3 hours, flagged by CO-OPS or outside −5 to 50 °C, and two
readings at the newest time that differ or include a flagged one: an older reading is never shown
in its place. For the water level, it also covers two different heights at the newest time. The water-level and water-temperature parts give the same line when the newest row has a time but
no usable value: the older reading behind that row is not shown. A station whose water-temperature sensor CO-OPS marks
inactive is skipped when the station is chosen, so it never produces this line.

The tide and water-level parts ask for a datum (MLLW, or LWD in the Great Lakes); the water
temperature has none. If a station refuses the datum, its part is omitted. The observed section is
omitted only when that refusal leaves every other part with no block to display, because the
coverage line would be false.

There is **no retry**: each lookup is one request, so a slow or dead upstream adds no repeated
latency. A failed request is not cached. Each failed NOAA part logs one stderr warning that names the
part only (no coordinate, no station id), and the CO-OPS or NDBC client may log its own line with
the HTTP status and error code.

**The Australian wave buoy part** fails when:

- it has no answer after 20 seconds;
- its request cannot connect, is rate limited, answers with an error status or a redirect, or takes
  longer than 30 seconds (or `API_TIMEOUT_MS`, if that is shorter);
- the answer is larger than 1 MiB, is not a list of readings, states a count that differs from its
  list, or holds more than 2,000 readings;
- no reading in the national list has a usable wave height.

The server asks for the buoys only for a point between 8° and 48° S and between 108° and 160° E. A
failure there prints the line even when no buoy is near. This part has no say in the coverage line,
which speaks for NOAA only, so the failure line can stand below the coverage line.

**No Australian buoy in range prints nothing.** The part is left out when no buoy within 50 km has a
newest reading with a usable wave height from the last 6 hours. This is common, because many
buoys go silent for days. It says nothing about the sea. `stale, older than 3 hours` beside a reading
is not a failure either: the feed refreshes hourly and can run that late.

Each failed buoy request is logged once to stderr as `IMOS wave buoy request failed`, with the status
and error code and no coordinate, buoy name or operator. The section adds no second warning. When the
wait of 20 seconds ends first, the section logs `Observed water section part failed`, and the line on
the request can come later. The failure is not cached, so the next call asks again, or joins the
request that is still under way.

**The French tide gauge part** prints its line when a reading request fails, or when the part has no answer after 12
seconds or cannot send its request in that time, for a place in France with a gauge within 25 km. When a gauge sends a
file that cannot be used, such as one with a value from the future, the next gauge is asked, and the line stands only when
none has a level. It prints nothing when:

- the national gauge list cannot be read, or the country lookup of plain coordinates fails;
- no gauge lies within 25 km, or none of the four that are asked has a level to show: no value in the last 3 hours, a
  zero that Shom does not know, one value that did not change for 30 minutes, or a newest row with no height, with two
  heights, with one outside −3 to 17 m, or with one that lies more than 1.5 m from the 15 minutes before or has none there.

Silence says nothing about the sea. Each failed request is logged once as `Shom tide gauge request failed`, with the
status and error code and no place or gauge. Nothing that failed is cached. A gauge list with damaged rows is logged as
`Shom tide gauge list has damaged rows; held for a short time`, and its good rows are used.

**An Open-Meteo failure still fails the tool.** When the marine model cannot be reached, the tool
returns its error as before, and no observed section is shown: the section is never a fallback for
the modelled report.

Missing hours in the daily marine forecast are not an error: a 6-hour block with a missing hour reads
`not known (hours missing)`, and a day with no complete block shows its maximum wave height and no
ranges.

### Marine Rip Current Risk

At US beaches, `get_marine_conditions` can show the daily rip current risk from the National Weather
Service (NWS) above the sea state (see [`get_marine_conditions`](TOOLS.md#9-get_marine_conditions)). The
block is extra to the marine report, so it **never fails the tool**. It **fails silently**: on any
failure no block renders, and nothing in the result says so.

**No block is not a low risk.** Silence is acceptable here only because the block's absence says
nothing about the beach. It is the same whether the NWS publishes no risk word there or a request failed.
A "could not be retrieved" line could be true only where a word was due, and the server does not know that
until it has read the text. For statements in force, use `get_alerts`, which reports its own failures.

What renders no block:

- A request to the NWS times out, cannot connect, answers with an error status, a redirect or an
  oversize body, or answers with a body that cannot be used.
- The block is not ready within 6 seconds. It runs beside the report, so the 6 seconds are a limit on
  the block, not time added to every call.
- The point is at sea for the NWS. This includes some points on the sand: use the name of the town or a
  point a little inland.
- The office publishes no surf zone forecast, or its forecast does not list the zone or has no risk word for it.
- The forecast is past its own expiry, was issued more than 30 hours ago, or is stamped more than 60
  minutes ahead of the clock.
- The text for the zone cannot be read with certainty. This includes a rip current headline that cannot
  be read cleanly, because the day words alone could understate the risk.

What renders part of the block: a day whose word cannot be read with certainty, or whose heading is not a
known form (a holiday name, for example), is left out, and the other days still show. The block then says, as always,
`A day not listed does not mean low risk.`

There is **no retry**. A text is cached for 5 minutes, and so is the answer that an office publishes none. A failed
request is not cached, so the next call asks again.

A failed request is logged once to stderr: by the NOAA client when it logged that answer (a rate limit
or a rejected request), otherwise as `Rip current section omitted`, with the error class and code. An
expired wait is one info line, `Rip current section omitted: wait expired`. A text over 256 KiB is
refused whole, with one `securityEvent` warning. The other reasons above log nothing, and a
404 from the NWS gives no warning. The block's own log lines carry no coordinate, office, zone or text.

### Marine Modelled Tide and Sea Temperature

`get_marine_conditions` ends with a modelled section from Open-Meteo Marine: the sea surface
temperature and the modelled high and low tide windows (see
[`get_marine_conditions`](TOOLS.md#9-get_marine_conditions)). The section is extra to the marine
report, so it **never fails the tool**. Unlike the observed section above it, it **fails
silently**: on any failure no section renders and the report reads as if the section did not
exist.

Silence is safe here because the section's absence asserts nothing. The report above it already
says whether the marine model has a cell at the point. No copy anywhere says the tool checks tides,
so a missing tide list is never an implied "no tide".

What renders no section:

- The request times out, cannot connect, answers with an error status, a redirect or an oversize
  body, or answers with a body that is not a JSON object.
- There is no answer after 12 seconds. The request goes on, and a late answer is still kept for an
  hour, so a call shortly after can have the section.
- The section's render throws.

When the marine report itself was given, these log **one** stderr warning with the error class and
code only: no coordinate, no URL and no message. For an expired wait the class is
`SectionWaitExpiredError`. When the Open-Meteo client already logged that failure (a rate limit or a
rejected request), the section adds no warning of its own. A rate limit or a rejected request that
ends after the wait can still add the client's own line.

What renders part of the section, or none of it, with **no** warning:

- An answer that is a JSON object but whose hourly sea-level series cannot be used: a missing
  array, arrays of different lengths, a time stamp in an unexpected form, or a gap between hours.
  The tide part is left out. The sea surface temperature still shows if the answer has one.
- A series of nulls, or no sea surface temperature. This is "not covered", and it is cached like
  any other answer.

A series longer than 120 hours is never used: the tide part is left out, and one `securityEvent`
warning is logged. The sea surface temperature still shows.

There is **no retry**: the section is one request, so a slow or dead upstream adds no repeated
latency, and a failed request is not cached. A failure here never changes the marine report or
the observed section.

### Radar Imagery Errors

**Malformed radar metadata.** `get_weather_imagery` for radar or precipitation reads RainViewer's
list of radar frames first. If any frame in that list has a path outside the expected character set,
or a time that is not a usable number, the whole list is refused and the tool reports:

```
RainViewer API Error: RainViewer returned radar frames in an unexpected format

For more information:
- https://www.rainviewer.com/
```

**This is contract, not garnish.** The tool fails rather than drop the bad frames, because dropping
the newest frame would show an older one labelled as the latest radar. A frame that fails the check is
evidence that the feed changed or was tampered with, so it is not worked around. The refusal is
recorded once to the **stderr log** as a `securityEvent` warning carrying a count and a reason code,
never the path.

**RainViewer unreachable or failing.** When the request for the radar frame list itself fails, the
tool reports a fixed message for the kind of failure. For a timeout:

```
RainViewer API Error: Failed to fetch radar data: the request timed out

For more information:
- https://www.rainviewer.com/
```

The message ends in one of four ways: `the request timed out`, `unable to connect to RainViewer`
(the connection was refused, reset, unreachable or never resolved), `RainViewer returned HTTP <status>`, or nothing
after `Failed to fetch radar data` for any other failure. A redirect gets the HTTP-status ending, because
redirects are not followed. An oversized metadata response gets the bare message. Neither RainViewer's
response text nor the network library's own wording is shown. The stderr log line
`RainViewer API request failed` carries the error type, its code and the HTTP status, and adds the
error's message and stack only under `LOG_PII`.

**A composite tile that fails a check is dropped quietly.** With `composite: true`, every radar,
base-map, outline and satellite tile (GOES GeoColor or Himawari-9 infrared) must come from its expected host, follow no
redirects, stay under its size cap, and carry exactly one PNG header (IHDR) of the exact tile size with
no interlacing, and it must decode to that size. If any tile fails, the composite image is left
out and the response is the normal URL-based text plus the one-line note *Composite map unavailable for
this request*. The tool call itself succeeds. The reason is logged to stderr, without the tile URL.

The coastline and border outlines are optional on both kinds of composite, under one rule. If any
outline tile fails upstream (a server error, a timeout or a failed connection), the map is still
returned without outlines: the radar map over the base map, or, on a covered satellite request, the
satellite image. Its attachment line says *Coastlines and borders are left out: the outline layer could
not be retrieved.*, and that map is not cached. One warning is logged to stderr, with the service, the
layer and the HTTP status or error code, and only when the map is returned. A missing outline tile
(a 404) is left blank on both. Any other outline failure (a rejected request, a redirect, an oversized
or undecodable tile) gives the unavailable note on a radar composite and on a covered satellite
request, as does any base-map or satellite tile failure.

A satellite composite for a point outside the chosen satellite's view (GOES-East, GOES-West or Himawari-9)
gives no image and the note *No geostationary satellite coverage at this location; the composite needs a
point in the Americas, the eastern Pacific, East Asia, Australia or the western Pacific.* That
is not a failure: nothing is logged, and the note says nothing about the weather at the point.

### Wildfire (NIFC) Errors

In the US, `get_wildfire_info` reads two lists from the National Interagency Fire Center: the mapped
fire outlines (perimeters) and the incident locations, which include fires with no outline. When the
**outline** request fails, the report still renders, with this section in place of the fire list,
whatever the incident list gave:

```
❌ **Error retrieving wildfire data**

Unable to fetch fire information. This may be due to:
- Temporary service unavailability
- Network connectivity issues
- Service maintenance

Error details: NIFC service request timed out. The service may be temporarily unavailable.
```

**The report does not say "no fires" when this happens.** It says the data could not be retrieved.
The `Error details:` line is one of eight fixed messages:

| Failure | Message |
|---|---|
| Timeout | `NIFC service request timed out. The service may be temporarily unavailable.` |
| Connection refused, reset, unreachable or unresolved | `Unable to connect to the NIFC service. The service may be unreachable from this network.` |
| HTTP 400 | `Invalid query parameters for NIFC service.` |
| HTTP 503 | `NIFC service is temporarily unavailable. Please try again later.` |
| HTTP 200 whose body is not a fire-perimeter list (an ArcGIS error object, a maintenance page, an empty answer) | `NIFC service returned an unexpected response.` |
| Any other HTTP status, including a redirect (the server never follows one) | `NIFC service returned HTTP <status>.` |
| An answer over the size limit (see [Response Too Large](#response-too-large)) | `NIFC service response too large.` |
| Anything else | `Failed to query NIFC fire perimeters.` |

No network-library text is shown. The stderr log line `NIFC query failed` carries the error type,
its code and the HTTP status, and adds the error's message and stack only under `LOG_PII`. An
unusable HTTP 200 logs a `NIFC returned an unexpected response` warning instead, with no text from
the body. It is not cached, so the next request asks again.

**A failed incident list is a partial answer, not this block.** The outlines still answer, so the
report shows them and adds one fixed line:

*⚠️ The list of fires without a mapped outline could not be read, so fires may be missing from this
report. This is not an all-clear.*

With no outline in range, the headline is `**No mapped fire was found within 100 km.**` (with the
radius asked for), followed by that line. The answer never shows the ✅ in this case. It does not carry
`isError`, and the failure is not cached, so the next call asks again. The line carries no error
detail; the stderr log has the same `NIFC query failed` or `NIFC returned an unexpected response`
entry as above, with `layer: "incidents"`.

The error block's response carries `isError: true`, so a client that checks the error flag sees the failure. The
text is the same as above. Outside the US, the same block on the satellite path (NASA FIRMS) is
flagged the same way. A rejected `FIRMS_MAP_KEY` whose keyless fallback succeeds is **not** an
error: the result is a normal report with the note
*FIRMS_MAP_KEY was rejected; showing keyless 24-hour data.*

The satellite path reads two satellites, NOAA-20 and NOAA-21. A partial answer — one satellite's
request failed, or its feed is stale — is **not** an error either. The report shows the other
satellite's detections and one note naming each satellite left out, for example
*Note: not every satellite is included — NOAA-21: no new data since 2026-11-12 (UTC).* or
*… NOAA-21: request failed.* Without a key (or with a rejected one), a satellite whose file holds no
detection anywhere in the world is left out the same way, with no date because the file gives none:
*Note: not every satellite is included — NOAA-20: no detections anywhere in NASA's 24-hour file.*
The tool reads the start of the worldwide file only when the file for the point's region is empty. If
that read fails, or its answer is not a FIRMS data file, the satellite is included, the
failure is logged, and a note says that its age is not known. The same goes for a file with no usable date, and with a key
for a failed or incomplete list of dates:
*Note: it could not be checked whether the data of NOAA-20 are up to date. They are included, and newer detections can be missing.*
A satellite whose answer is not a FIRMS data file (an error page, an
empty answer, or a file whose rows cannot be read) is treated like a failed request. The error block
above appears only when no satellite answered usably. It carries the first failed satellite's fixed
error: a rate limit (HTTP 429) reads `FIRMS service rate limit reached. Please try again later.`, any
5xx reads `FIRMS service is temporarily unavailable. Please try again later.`, and a 403 or a
redirect reads `FIRMS service returned an error response.`; when that failure is an unusable HTTP 200 body, the message is
`FIRMS returned an unexpected response.` Neither case is ever reported as "no satellite fire
detections". When
every satellite is stale or has no detections anywhere, the block carries `isError: true` and the message
`NASA FIRMS satellite feeds are not currently updating (NOAA-20: last data <date>; NOAA-21: last data <date>).`
A satellite with no detections anywhere appears in it as `NOAA-20: no detections anywhere in NASA's 24-hour file`,
after any stale satellite, for example
`NASA FIRMS satellite feeds are not currently updating (NOAA-21: last data <date>; NOAA-20: no detections anywhere in NASA's 24-hour file).`

### Wildfire Containment: `not reported`

`get_wildfire_info` renders `**Containment:** not reported` — with no percentage and no bar — for a
fire the National Interagency Fire Center published no usable containment for. NIFC leaves the field
empty for roughly a quarter of current perimeters, and an out-of-range value (a negative number, or
one above 100) is treated the same way.

**This is a gap in NIFC's data, not a server failure.** No fetch failed, nothing was swallowed, and
the rest of the report is complete and current. There is no error to act on and no retry that would
fill the field in.

**Such a fire is still treated as uncontained by the safety assessment.** An unknown containment is
not evidence of containment, so the fire sets the danger tier exactly as a 0%-contained fire would,
and the report never calls it contained. **One exception:** a fire discovered more than 30 days ago
and under 1,000 acres sets no tier, because NIFC can list an incident for months after the fire. The
assessment then names it and says why, and when nothing else sets a tier it says *No danger level was
set. This is not an all-clear.* Both limits are this server's own. See `get_wildfire_info` in
`docs/TOOLS.md`.

The value is **not clamped into range**. Clamping a `150` to `100` would print a figure NIFC never
published *and* drop the fire out of the assessment — the less cautious reading of a bad value. An
unusable value is recorded once to the **stderr log** as a data-quality warning carrying the incident
name and the raw value; a plain empty field logs nothing, because it is the normal shape for a
quarter of live rows.

Containment is one attribute of one fire, so a bad value never fails the report and never removes
any other fire's information. `0` is a real reading — a new fire is 0% contained — and renders as
`**Containment:** 0% ░░░░░░░░░░`, not as `not reported`.

On the FIRMS path (everywhere outside the US) containment does not exist at all: satellite heat
detections carry no containment, so no containment line is rendered in either form.

### Wildfire Size, Discovery Date and Distance: `not reported`

The same framing applies to three more lines on the NIFC path. Each is a **gap in NIFC's data, not
a server failure**: the rest of the report is complete, and there is nothing to retry.

- `**Size:** not reported` — none of NIFC's mapped, final or calculated acreage fields holds a number
  greater than zero. A zero-area perimeter is not a measurement, so `0` reads as `not reported`, not
  `0 acres`. The old-fire rule above also reads NIFC's reported incident size, which is not printed. A
  fire with no size in any of the four fields can still set the danger tier.
- `**Discovery Date:** not reported` — NIFC published no usable discovery timestamp. The
  `**Days Active:**` line is then left out, because a day count from a date nobody published has
  no honest value. Such a fire can still set the danger tier: it is never treated as old.
- `**Distance:** not reported` — NIFC published neither a usable fire perimeter nor a usable point
  of origin, so the fire cannot be placed. A point of origin at latitude or longitude `0` counts as
  unusable, because no fire NIFC covers sits on the equator or the prime meridian. The fire is
  **still listed**, after every located fire, and the safety assessment names it and says not to
  read the section as an all-clear. It selects no danger tier. Each such fire is recorded once to
  the **stderr log** as a data-quality warning carrying the incident name only.

### EFFIS Fire Danger Section Failures

`get_wildfire_info`'s `## Fire Danger Forecast (EFFIS)` section (Copernicus EFFIS, below a satellite
answer) is garnish. It never fails the call and never makes it an error result, and no EFFIS request
is retried. The section makes one request for each of its three days, each with a limit of 5 seconds
or less.

- **Some days fail.** When at least one day has a value, every other day reads `not available`.
- **No day has a value, and a request failed or came back empty.** **The section is omitted
  silently.** The satellite answer is unaffected, and nothing in the result says so.
- **EFFIS publishes no value for the grid cell on all three days.** This is not a failure. The section
  reads `EFFIS publishes no fire danger value for this grid cell for today or the next two days. That
  is not a low-danger rating.`
- **The satellite answer itself failed.** The error block stands alone, with `isError: true`. The
  section is not shown under it, because a low class there could read as an all-clear.

The section's absence says nothing about the fire danger. Each failed request is logged once to
stderr as `EFFIS request failed`, with the status and error code only. A section left out for a
reason the client did not log is logged once as `EFFIS fire danger section omitted`. Neither line
carries a coordinate or a date. A failed or empty answer is not cached, so the next call asks again.
See [get_wildfire_info](TOOLS.md#13-get_wildfire_info).

### River Gauge (NWPS) Errors

In the US, `get_river_conditions` reads gauges from the National Water Prediction Service. When the
gauge-list request fails for any reason — a rate limit (HTTP 429), a rejected request, a server error
or a timeout — the report still renders, with this section in place of the gauge list:

```
❌ **Error retrieving river gauge data**

Unable to fetch river conditions. This may be due to:
- Temporary service unavailability
- Network connectivity issues
- Location outside NOAA coverage area (US only)

Error details: NOAA API is currently unavailable
```

The response carries `isError: true`, so a client that checks the error flag sees the failure.
There is no fallback request: the server does not try a larger download in place of the failed one,
so a rate limit or an outage is reported at once rather than after the call's full deadline.

When NWPS refuses the request, `Error details:` shows this server's fixed NOAA text, never the
service's own wording: `Location not found` and the coverage sentence for a 404, and
`Invalid request` for any other 4xx except a rate limit.

An answer that is not a gauge list is the same error result, with the same section and the same
`isError: true`. This covers an empty body, a maintenance page, an error object, and a list in which
no entry is usable. Only a real empty list gives "No river gauges found". One unusable entry beside
usable ones is left out, and the other gauges render.

A single gauge whose detail or trend request fails is **not** a failure. That gauge renders without
its trend or flood-stage section, and the result is a normal report.

The same holds on the Environment Agency path (Great Britain) for a gauge's typical range. When that
request fails, runs past its limit (30 seconds, or `API_TIMEOUT_MS` when that is lower), or gets an answer
that is not usable, the gauge still renders its level, with `Against typical range: not checked — the Environment Agency's typical
range for this gauge could not be retrieved` in place of the comparison. The result is a normal report.
A gauge that publishes no typical range shows no comparison and no such line. The line is stated only for a level
that could be compared: a gauge that also measures the tide has no range, no comparison and no such line.
A gauge that the Environment Agency classes as coastal has no range and no comparison either. The class comes with
the same request, so when that request fails the class is not known and the line is stated.
The highest level on record comes with that request too. When the request fails, the `Highest on record` line is
absent, and no line says so. It is also absent when the Agency's own numbers contradict it, or when its date has not come yet.

If NOAA returns a gauge's details with a damaged list of recent crests, the report silently skips
entries that are not objects and crests with no readable date. If the list is missing or malformed, or no crest can be displayed, the
crest section is absent. The gauge's flood category and any published flood stages still appear as usual.

The Environment Agency path (Great Britain), the ECCC hydrometric path (Canada) and the Open-Meteo
path (elsewhere) also return an error response on failure. On the Environment Agency path that means a
failed station-list or readings request; a failed typical-range request does not, as above. A failed ECCC station-list request
is never rendered as "no station found".

One ECCC reading that fails does not fail the report. The other stations are shown, the block of that station
reads `**Level and discharge:** could not be read, so not known. That is not an all-clear.`, and a line above the
blocks counts such stations. The answer is an error when no station has a level or a discharge and at least one could not be read.
With `source: "auto"` near the US, in another country, the flood model answers where NOAA has no gauge; a failed NOAA
request there is still an error. When the model fails, the answer is an error that keeps the NOAA text (no gauge, not an
all-clear) and has the model's error under it.

When only some rows of ECCC's station list cannot be read, the result is a normal report with this line above
the answer: `⚠️ *1 row of ECCC's station list could not be read, so a station near this point may be missing — this
is not an all-clear.*` A list with no usable row is an error. A reading counts as unreadable when its time has no
`Z` or offset, or is not a real date and time; when a station's answer holds no other reading, that station's request has failed.

The Environment Agency can also answer with status 200 and no usable list, for example a maintenance
page. For the station list and the readings, that is an error response:
`Environment Agency flood-monitoring response is not usable`. It covers an empty body, an answer with no list, a list in
which no entry is usable, and a station list with unreadable entries in which no readable river gauge
is inside the search radius (a gauge with no position counts as inside). A station that sends a river name which
cannot be read is an unreadable entry too, and so is one whose published position cannot be right (outside
Great Britain and the Channel Islands, or more than twice the radius away). Such an answer is not kept, so the next call asks again. An empty station list is still a
real empty answer. One unreadable entry beside usable ones is left out, and the other gauges render; when the entry was in the station list, a note under the count says that a nearer gauge may be missing.

When the country lookup fails for a point in or near Great Britain and the source is `auto`, the answer is the flood model, not an error. A
note under the model's caveat says that no measured gauge was read, and names `source: "ea"`.

### German River Gauge Section Failures

`get_river_conditions`'s `## Measured River Gauges (Germany)` section (WSV PEGELONLINE, below the
modeled answer) is garnish. It never fails the call and never makes it an error result, and no
PEGELONLINE request is retried. **The section is omitted silently** when:

- the gauge request fails, takes longer than its limit of 5 seconds or less, or returns an answer that
  is too large or is not a usable gauge list;
- the country lookup fails. Raw coordinates need this lookup; a saved place or a `city_name` normally
  carries its country already;
- the section is not ready within 6 seconds. It runs beside the model request, so this is a limit on
  the section, not time added to every call.

For a place already known to be in another country, no request is made and there is no section.

The modeled answer is unaffected, and nothing in the result says that the section is missing. Its
absence says nothing about the river. It is also absent, with no failure, where no gauge within 25 km
has a current reading. When the model request itself fails, the call fails with the model's error and
no gauges are shown.

These lines in the section are normal output, not failures:

- `no current reading` — the gauge offers this reading, but there is no usable value from the last
  24 hours.
- `not shown, because the operator has put a notice on this reading: "<text>"` — the value is withheld.
  The text is the operator's own, in German. It does not say what the withheld value is.
- `stale, older than 3 hours` — the reading is shown with its age.

Each failed gauge request is logged once to stderr as `PEGELONLINE request failed`, with the status and
error code only. A failure the client did not log is logged once as
`German river gauge section omitted`, with the error class and code. An expired 6-second wait is logged
as one info line, `German river gauge section omitted: wait expired`. None of these lines carries a
coordinate or a gauge name. A failed answer is not cached, so the next call asks again. A request still
running when the wait expires can finish, and a successful answer is cached for the next call. See
[get_river_conditions](TOOLS.md#12-get_river_conditions).

### French River Gauge Section Failures

`get_river_conditions`'s `## Measured River Gauges (France)` section (Hub'Eau, below the modeled
answer) is garnish. It never fails the call and never makes it an error result, and no Hub'Eau request is
retried. It needs two requests, one after the other: the stations near the place, then their readings.
**The section is omitted silently** when:

- either request fails, takes longer than its limit of 30 seconds (`API_TIMEOUT_MS` when that is lower), or
  returns an answer that is too large or is not usable. A list of stations that is not complete is not usable, because it cannot show
  which station is the nearest. A part of the readings is usable, because the newest come first;
- the country lookup fails. Raw coordinates need this lookup, before anything is sent to Hub'Eau; a saved
  place or a `city_name` normally carries its country already;
- the section is not ready within 6 seconds, both requests and the country lookup included. It runs beside
  the model request;
- Hub'Eau is resting. After three failed requests in a row, of either kind and for any place, the server sends
  Hub'Eau nothing for a minute or more, and then tries one request.

**When a call waits.** When Hub'Eau is fast, or both answers are cached, the section adds little or nothing to a
call. Hub'Eau can also need 5 to 20 seconds for one request, as in the night of 27 December 2026. In such an hour
the first call at a place can take 6 seconds and have no section. The requests go on after the answer: the
stations, and then the readings. A call at the same place about half a minute later normally has the section, and
does not wait. The stations are kept for 24 hours and the readings for 10 minutes, so after 10 minutes a call can wait
again. While Hub'Eau is resting, a call does not wait for it.

For a place in another country, no request to Hub'Eau is made and there is no section.

The modeled answer is unaffected, and nothing in the result says that the section is missing. Its absence
says nothing about the river. It is also absent, with no failure, where no station within 25 km has a
reading that can be shown. When the model request itself fails, the call fails with the model's error and no
gauges are shown.

These lines in the section are normal output, not failures:

- `no current reading` — the station sent this quantity in the last 6 hours, but its newest value cannot be
  used: there is no number, its time cannot be read or is in the future, or two values have the same time.
- `not shown, because the publisher marks this reading as doubtful, estimated or out of the sensor's range` —
  the newest value is withheld, and no older value is put in its place. A station with no other value to show is
  passed over, with no line.
- `stale, older than 3 hours` — the reading is shown with its age.

A quantity that the station did not send in the last 6 hours has no line.

Each failed request is logged once to stderr as `Hub'Eau request failed`, with the status and error code
only. A failure the client did not log is logged once as `French river gauge section omitted`, with the
error class and code. An expired 6-second wait is logged as one info line, `French river gauge section
omitted: wait expired`. None of these lines carries a coordinate, a station name or a station code. A failed
answer is not cached, so the next call asks again, unless Hub'Eau is resting: that is one more line,
`Optional source resting after repeated failures`. A request still running when the wait expires can finish,
and a successful answer is cached for the next call. After the wait the server starts one new request at most:
the readings of the stations it has asked for. See
[get_river_conditions](TOOLS.md#12-get_river_conditions).

### Swedish River Flow Section Failures

`get_river_conditions`'s `## Measured River Flow (Sweden)` section (SMHI, below the modeled answer) is garnish. It
never fails the call and never makes it an error result, and the request is not retried. It needs one request,
for a file that holds the whole country. **The section is omitted silently** when:

- the request fails, takes longer than its limit of 6 seconds (`API_TIMEOUT_MS` when that is lower), or returns
  a file that is too large or is not usable. A file with no station that has a value is not usable;
- the country lookup fails. Raw coordinates need this lookup, but only when a station with a reading to show is
  within 25 km; a saved place or a `city_name` normally carries its country already;
- the section is not ready within 6 seconds, the country lookup included. It runs beside the model request;
- SMHI is resting. After three failed requests in a row the server sends this service nothing for a minute or
  more, and then tries one request.

For a place known to be in another country, no request is made and there is no section.

The modeled answer is unaffected, and nothing in the result says that the section is missing. Its absence
says nothing about the river. It is also absent, with no failure, where no station within 25 km has a reading
that can be shown. A station is passed over, with no line, when its newest value is over 6 hours old, has no
number or no readable time, is marked by SMHI in another way than the ones known to this server, or is in
conflict with another value for the same time. So is one that the file lists twice with different content. No older value is put in its place. When the model request itself fails, the call fails with the
model's error and no stations are shown.

`stale, older than 3 hours` in the section is normal output, not a failure: the reading is shown with its age.

A failed request is logged once to stderr as `SMHI river flow request failed`, with the status and error code
only. A failure the client did not log is logged once as `Swedish river flow section omitted`, with the error
class and code. An expired 6-second wait is logged as one info line, `Swedish river flow section omitted: wait
expired`. None of these lines carries a coordinate, a station or a basin. A failed answer is not cached, so the
next call asks again, unless SMHI is resting: that is one more line, `Optional source resting after repeated
failures`. A good file is kept for 10 minutes for every place, also when it arrives after the wait. See
[get_river_conditions](TOOLS.md#12-get_river_conditions).

### Czech River Gauge Section Failures

`get_river_conditions`'s `## Measured River Gauges (Czechia)` section (CHMI, below the modeled answer) is garnish.
It never fails the call and never makes it an error result, and no request is retried. It needs the national
station list and then one file for each station it tries. **The section is omitted silently** when:

- the station list fails, takes longer than its limit of 5 seconds (`API_TIMEOUT_MS` when that is lower), is too
  large or is not usable;
- every station file that was asked for fails in one of those ways;
- no station file with a reading that can be shown has come within 6 seconds, the time for the list and the country
  lookup included. The section runs beside the model request;
- the country lookup fails. Raw coordinates need this lookup, but only when a listed station is within 25 km; a
  saved place or a `city_name` normally carries its country already;
- CHMI's river service is resting. After three failed requests in a row the server sends this service nothing for
  a minute or more, and then tries one request.

**One failed station file** leaves out only that station. The server then tries another station, on the same river
when there is one in range, once. So a nearer station can be missing, and the text below the readings always says so.
One answer asks for at most 6 files, or 12 with `detail: "full"`.

**One slow station file** counts as a failed one for this answer when it has not come after 2.5 seconds. When no file
at all has come or failed by then, the server first waits for the ones it asked for, and then asks for another station
in place of each one with nothing to show, when time is left. The section stops waiting 5.95 seconds after its start and shows the rivers whose files came. Only when none of them has a reading does
it wait for the full 6 seconds. No request is stopped, so a file that comes later is still kept for the next call.

For a place known to be in another country, no request is made and there is no section.

The modeled answer is unaffected, and nothing in the result says that the section is missing. Its absence says
nothing about the river. It is also absent, with no failure, where no station that was tried has a reading that can
be shown. A level or a discharge is left out when its newest value is over 6 hours old, has no number or no readable
time, is outside the range that a river can have, is marked by CHMI as influenced, or is in conflict with another
value for the same time. No older value is put in its place. When the model request itself fails, the call fails with
the model's error and no gauges are shown.

`stale, older than 3 hours` in the section is normal output, not a failure: the reading is shown with its age.

A failed request is logged once to stderr by the client, with the status and error code only. A failure the client did
not log is logged once as `Czech river gauge section omitted`, with the error class and code. An expired 6-second wait
is logged as one info line, `Czech river gauge section omitted: wait expired`. None of these lines carries a
coordinate, a station or a river. A failed answer is not cached, so the next call asks again, unless the service is
resting: that is one more line, `Optional source resting after repeated failures`. The station list is kept for 12
hours and a station's file for 10 minutes, also when they arrive after the wait. See
[get_river_conditions](TOOLS.md#12-get_river_conditions).

### Swiss and Latvian Gauge Section Failures

`get_river_conditions`'s `## Measured Rivers and Lakes (Switzerland)` section (FOEN) and its
`## Measured Water Levels (Latvia)` section (LVĢMC), below the modeled answer, are garnish. They never fail the call and
never make it an error result, and no request is retried. Each needs a national station list and the readings: in
Latvia those of the whole country, in Switzerland those of at most 12 stations near the place. **The section is omitted
silently** when:

- the list or the readings fail, take longer than their limit (15 seconds each in Switzerland, 5 seconds each in
  Latvia, or `API_TIMEOUT_MS` when that is lower), are too large or are not usable. A table with rows of which none
  can be read is not usable, and is not kept as "no values";
- the list and the readings have not both come within 6 seconds, the time for the country lookup included. The section
  runs beside the model request;
- the country lookup fails. Raw coordinates need this lookup, but only when a station is within 25 km; a saved place or
  a `city_name` normally carries its country already;
- the service is resting. After three failed requests in a row the server sends it nothing for a minute or more, and
  then tries one request. Each of the two services has a rest of its own.

**FOEN's service is slow:** the values of 12 stations took about 5 seconds when this was written. So the first call for a
place in Switzerland often has no section. The request is not stopped, and its answer is kept for 10 minutes, so the same
call a few seconds later has the section.

For a place known to be in another country, no request is made and there is no section. For raw coordinates across the
border, FOEN gets a request for its station list only.

The modeled answer is unaffected, and nothing in the result says that the section is missing. Its absence says nothing
about the river. It is also absent, with no failure, where no station within 25 km has a reading that can be shown. A
level or a discharge is left out when its newest value is over 6 hours old, has no number, no readable time or no known
unit, is outside the range that it can have (a negative discharge, a Swiss level under 190 m), or is in conflict with
another value for the same time. No older value is put in its place. A Swiss river station never shows
its level, so one whose discharge is missing is left out. When the model request itself fails, the call fails with the model's error and no gauges are shown.

`stale, older than 3 hours` in the section is normal output, not a failure: the reading is shown with its age.

A failed request is logged once to stderr by the client, with the status and error code only. A failure the client did
not log is logged once as `Swiss river gauge section omitted` or `Latvian river gauge section omitted`, with the error
class and code. An expired 6-second wait is logged as one info line, with `: wait expired` after the same words. None of
these lines carries a coordinate, a station or a river. A failed answer is not kept, so the next call asks again, unless
the service is resting: that is one more line, `Optional source resting after repeated failures`. The station lists are
kept for 12 hours, or 10 minutes when one is short, and the readings for 10 minutes. The Swiss answers are kept for 10
minutes with `CACHE_ENABLED=false` too, because FOEN asks for no more than one load in 10 minutes. They
are kept by station, so a place nearby asks only for the stations that are missing. See
[get_river_conditions](TOOLS.md#12-get_river_conditions).

### Climate Normals: NCEI Token Rejected

With `NCEI_API_TOKEN` set, US climate normals come from NOAA's NCEI service. If NCEI refuses the
token, the normals still render from the next source that answers, and the section ends with a note
that names it. When RCC ACIS answered with station normals:

```
*Note: NCEI_API_TOKEN was rejected; these are RCC ACIS station normals.*
```

When ACIS had no qualifying station or failed, and the normals were computed from the Open-Meteo
archive:

```
*Note: NCEI_API_TOKEN was rejected; these are Open-Meteo normals.*
```

If neither ACIS nor the Open-Meteo archive gave normals, the section's failure note is followed by
`*Note: NCEI_API_TOKEN was rejected.*` The forecast or current conditions around it are unaffected.
The server logs `NCEI token rejected; using Open-Meteo normals` (the same text when ACIS answers) with `reason: "token-rejected"`,
never the token.

**Fix the token and restart the server.** The token is read once at startup, so after the first
refusal the server stops asking NCEI until it restarts. Get a free token at
https://www.ncdc.noaa.gov/cdo-web/token. Any other NCEI failure falls back silently, to RCC ACIS
station normals and then to Open-Meteo, as before: an outage is not your configuration. The log line
for that case still reads `NCEI climate normals failed, falling back to Open-Meteo`, even when ACIS
then answers.

### Saved Locations File Unreadable

Every saved-locations tool — and every weather tool called with `location_name`, and any
`WEATHER_DEFAULT_LOCATION` set to a saved alias — reports this when
`~/.weather-mcp/locations.json` cannot be read. The first line is always the same, with the path.
The rest depends on the cause:

- **The content cannot be used** (the file was read and is not a JSON object: it is bad JSON, an array,
  or empty; or the file is larger than 16 MiB, and then the server does not read it):

```
Saved locations file could not be read: /home/you/.weather-mcp/locations.json

The file was not modified. To recover, either repair it so it contains a valid JSON object,
or move it aside (rename or delete it) to start with an empty list. No restart is needed.
```

- **The server does not have permission to read it** (`EACCES` or `EPERM`). Below the path line:

```
The server does not have permission to read it. The file was not modified. To recover, check the owner
and the permissions of the file and of the folder that holds it: the account that runs the server must
be able to open the folder, and to read and write both. No restart is needed.
```

- **Another read failure** (for example, a directory or a named pipe at that path). Below the path line:

```
The file was not modified. To recover, check that the path is an ordinary file that can be opened.
The cause is in the server's error log. No restart is needed.
```

**Over the HTTP entry (`weather-mcp-http`) the message names no path.** Its callers are on other
machines and cannot reach the file, so they read:

```
The saved locations file on the server could not be read.

The file was not modified. The server's operator must repair it or move it aside.
Saved locations will work again as soon as that is done; no restart is needed.
```

For a permission failure it reads:

```
The saved locations file on the server could not be read.

The server does not have permission to read it. The file was not modified. The server's operator must
check the owner and the permissions of the file and of the folder that holds it.
Saved locations will work again as soon as that is done; no restart is needed.
```

For another read failure it reads:

```
The saved locations file on the server could not be read.

The file was not modified. The server's operator must check the file. The cause is in the server's log.
Saved locations will work again as soon as that is done; no restart is needed.
```

The operator finds the path and the cause in the server's stderr log, as below.

**A save that would make the file too large is refused.** The server reads at most 16 MiB, so it never
writes more. It writes compact JSON when indentation would take the file over that limit. When that is
too large as well, nothing is written and the old file stays as it was:

```
Saved locations were not changed: <path> would be larger than 16 MiB, the most that the server reads. Remove a location, or make the file smaller.
```

Over the HTTP entry:

```
Nothing was changed: the saved locations file on the server would be larger than the server reads. Remove a location, or ask the server's operator to make the file smaller.
```

The limits of `save_location` keep a normal file far below this. Only a file edited by hand can reach it.

**The file is never modified, renamed, copied, or replaced.** The server does not quarantine it,
does not write a `.corrupt` copy beside it, and does not overwrite it with an empty store. Your
bytes are exactly where you left them, which is what makes repairing them possible.

**A missing file is not this error.** If `locations.json` does not exist, that is an empty store
and every tool behaves normally — the first `save_location` creates the directory and the file.
For a content error, the file *is* there and the server will not guess at its contents. For a
permission error, the file may or may not be there: a folder the server cannot enter gives the same
error whether the file exists or not. The server cannot tell, so it refuses and does not report an
empty list. A zero-byte
file is unreadable like any other: a new instance that caught an older one mid-write would
otherwise read "empty", save, and replace the whole file with one entry.

**What triggers it:** the file is not valid JSON (truncated, or edited by hand into a syntax
error); the top level is not a JSON object (an array, `null`, a string, a number); the file is larger
than 16 MiB; or the path cannot be read at all (it is not an ordinary file, such as a directory or a
named pipe, or permissions deny it). The server never waits for a named pipe. The underlying cause is written
to the **stderr log** with the path. It is deliberately kept out of the message, which stays
fixed apart from the path and these three forms. For a file that is not valid JSON, the log names only the error type
(`SyntaxError`) and the path, never the parser's message, because that message can quote your saved
locations. This holds even with `LOG_PII=true`. A read-permission failure logs the system error, which
names the path and never the file's contents. A directory, a named pipe or a device logs
`Not a regular file`, a socket logs the system error `ENXIO`, and a file over the limit logs `File is larger than the limit of 16777216 bytes`,
each with the path beside it.

**Two remedies for a content error, both yours to choose:**

1. **Repair it.** Open the file and make it a valid JSON object — `{}` is a valid empty store.
   Your saved locations come back as soon as the JSON parses. If the log reports the size limit, also
   bring the file down to 16 MiB or less. The server's own files stay far below that.
2. **Move it aside.** Rename or delete it and start with an empty list.

**For a permission error, change the permissions, and do not delete the file:** its content may be
good. Run `ls -ld` on the file and on the folder that holds it, and check the owner and the mode. The
account that runs the server needs read and write permission on the file, and read, write and execute
permission on the folder (execute is what lets it open the folder). The server itself creates the
file with mode `0600` and the folder with `0700`. Each folder above it also needs execute permission.
In a container, see the notes in [Client Setup](./CLIENT_SETUP.md#option-3-docker-or-podman).

**For another read failure,** look in the stderr log. It names the path and the cause: the system error,
or `Not a regular file`.

**None of these needs a restart,** unless you change how a container starts (another `--user`, or a
`:z` mount): that starts the container again in any case. The server reads the file on every operation rather than caching it,
so the next tool call picks up your repair immediately. That same property is why a save made in
one MCP client is visible to the others without restarting them.

**This is contract, not garnish.** Saved locations are user data that only this server writes, so
"empty" and "unreadable" must never render as the same answer — reporting an unreadable file as
"No saved locations" is what previously let the next save overwrite it. The error propagates
rather than degrading to a plausible-looking empty result.

**The one place it is deliberately swallowed** is the lightning pre-warm, which subscribes saved
locations to the lightning feed before you ask — at startup, and again every 30 minutes so they stay
subscribed. It logs a single `Skipping lightning pre-warm: saved locations could not be read` warning
to stderr when the file becomes unreadable, not on every refresh, and continues, because an
unreadable file must not stop the server from booting — and because the pre-warm's absence asserts
nothing to you. While the file stays unreadable nothing is re-warmed, so existing saved-location
subscriptions age out through the ordinary idle prune rather than being extended from data that
could not be read. Every tool you actually call still reports the error.

**A save that cannot finish reports a different error, and also leaves the file alone.**
`save_location` and `remove_saved_location` report `Failed to save locations to <path>` when the
new file cannot be written or put in place. For example, the disk is full, the directory is not
writable, or the server cannot read the existing file's permissions for a reason other than the
file being missing. The previous file keeps its content and its permissions, and no temporary file
is left beside it. The cause goes to the stderr log. A new file is created readable by your account
only (`0600`, in a `0700` directory); an existing file keeps the permissions it had. Over the HTTP
entry the same failure reads `The server could not save to its saved locations file, so nothing was
changed. The server's operator must check that the file and its directory are writable.`, with no
path; so does a storage directory that could not be created.

Pre-warm also never displaces an area you queried: a saved location that does not fit the
50-subscription limit is skipped, with one
`Lightning pre-warm skipped saved locations: subscription limit reached` warning when the skipped
count changes.

### Saved Location Entry Malformed

The file parses, but one entry in it holds a value of the wrong type — a `name` that is a number, a
coordinate written as a string, an `alternateNames` that is not a list. That happens only through a
hand edit: `save_location` refuses a wrong-typed value before anything is written, and so does the
store itself, whatever wrote it.

`list_saved_locations` names the entry and the field, and renders every other entry as usual:

```
## `home`

⚠️ This entry cannot be shown: `name` is not text. Remove it with `remove_saved_location(alias="home")` or repair it in the file below.
```

`get_saved_location` on that alias refuses it with the same field and the file's path:

```
Error: Saved location "home" cannot be shown: name is not text.

Remove it with remove_saved_location or repair it in /home/you/.weather-mcp/locations.json.
```

Over the HTTP entry both messages end `or ask the server's operator to repair the saved-locations
file.` instead of naming the file, and the saved-location tools print no `*Storage location: …*`
line.

**Weather tools refuse only a bad coordinate.** Called with `location_name` — or through a
`WEATHER_DEFAULT_LOCATION` set to that alias — a saved entry whose coordinates are not usable
numbers is refused with its alias named, rather than sent to a weather service:

```
Error: Saved location "lake_cabin" has an invalid coordinate: Invalid latitude: must be a finite number, received string. Repair or remove it.
```

An entry that is not an object at all — a hand-edited `null`, a number, a string, a list — is
refused the same way, by alias. It is never treated as "not saved":

```
Error: Saved location "lake_cabin" cannot be used: the entry is not an object. Replace it with save_location, or remove it with remove_saved_location.
```

`get_saved_location` names it as `cannot be shown: entry is not an object`, and the lightning
pre-warm at startup skips it.

A default location in that state is **never** geocoded as a place name instead — that would
return the weather for wherever the geocoder puts the word "home". Any other malformed field does
not stop a weather tool: a bad `name` is never read on that path, and a country code that is not
text is ignored and looked up from the coordinates.

**Reading never modifies the file.** No tool that lists, shows or uses a saved location drops,
repairs or rewrites anything. Every other alias keeps working.

**Three remedies.** No restart is needed for any of them.

- `save_location` to the same alias **with location details** (`location_query`, or `latitude` +
  `longitude` + `name`). It writes a fresh record over the broken one. Over an entry that was not
  an object, the response adds:

  ```
  ⚠️ Replaced a saved entry that could not be read.
  ```

  Over an object entry with an optional field of the wrong type, that field is left out of the new
  record and named, unless the same call supplies it:

  ```
  ⚠️ Not kept from the stored entry because it was malformed: `country_code`, `alternateNames`.
  ```

- `remove_saved_location(alias="…")` — it never reads the broken field, so it always works — then
  save the location again.
- Repair the value in the file by hand.

A save **without** location details keeps the stored name and coordinates, so it cannot repair an
entry that has none. It is refused, and nothing is written:

```
Error: Saved location "lake_cabin" cannot be read: the entry is not an object. Provide location_query, or latitude + longitude + name, to replace it.
```

```
Error: Saved location "lake_cabin" has an unusable stored latitude. Provide location_query, or latitude + longitude + name, to replace it.
```

A wrong-typed value sent to `save_location` itself is refused before anything is written:

```
Error: name must be a string
```

The same holds for `location_query` (`location_query must be a string`), and for coordinates that are
not a pair of numbers ([the message](#input-validation-errors)). Such a call is never taken as an
update of details only, so the saved place does not change.

### Saved Location Limits

Every saved-location field has a size limit, and one file holds at most 100 locations
([the table](./TOOLS.md#14-save_location)). A save over a limit is refused before anything is
written. The message names the field and the limit:

```
Error: notes must be 2000 characters or less
```

```
Error: alternateNames must have 20 entries or fewer
```

```
Error: Each alternate name must be 100 characters or less
```

**The 100-location limit applies to a new alias only.** An update, a replacement and a remove
always work, at any count:

```
Error: Cannot save more than 100 locations. Remove one with remove_saved_location, then save again.
```

**A stored field that is already over its limit blocks the next save to that alias.** This happens
only to an entry written before the limits existed, or edited by hand. The entry still lists, shows
and works in every weather tool. A save that would carry the field forward unchanged is refused,
naming the field, its length and what to do:

```
Error: Stored notes is 2001 characters, over the 2000-character limit. Shorten it or clear it in this call.
```

Pass the field in the same call, shortened or as `""` / `[]` to clear it. For a stored `name` the
message asks for a shorter `name`. For a stored timezone, country or region — which have no
parameter — it asks for a full save with location details.

A geocoded place name longer than 500 characters is refused the same way:

```
Error: The geocoded name is 501 characters, over the 500-character limit. Pass a shorter name with the name parameter.
```

### Internal Errors on the HTTP Entry

Over `weather-mcp-http`, an error that comes from the runtime or a library rather than from this
server's own messages is replaced by one fixed sentence:

```
Error: The server could not complete this request because of an internal error. The server's log has the details.
```

That covers a programming error (`TypeError` and similar), a file-system error, a module that
failed to load, and a raw network error. Their own text can carry absolute paths on the server,
property names or internal addresses, which a remote caller has no use for. A tool's section-level
`Error details:` line (wildfire, river levels) and a `get_weather_summary` section note use the same
sentence. Every message this server writes itself — a service outage, a validation error, a feed
that could not be reached — reads the same over both entries, except the error for a
`WEATHER_DEFAULT_LOCATION` that cannot be resolved, which names the variable but not its value over
the HTTP entry (see [Location Lookup Errors](#location-lookup-errors)). The local (stdio) server shows the
original text, because its caller is the machine's owner. The operator finds the error's class and
code in the stderr log, under `Tool execution error`. That record also has the tool's name (`unknown`
when the server has no such tool), `argKeys`, the names of the arguments that the tool declares, and
`extraArgCount`, the number of the other arguments. The names of those others are the caller's own
words, so they are not logged unless `LOG_PII=true`.

### Errors Nothing Caught

Both entries log an error that no code caught as one JSON line on stderr, with its class and code
and no message or stack (unless `LOG_PII=true`):

- **`Unhandled promise rejection`** — the work that owned the promise has failed, and the server
  keeps running.
- **`Uncaught exception`** — the server runs its normal bounded shutdown (at most 1.5 seconds) and
  exits with code 1. On the HTTP entry, run it under a supervisor that restarts it (systemd,
  a container restart policy).

Before this, Node printed the raw error and stack and exited immediately in both cases.

**A closed stderr.** When the other end of stderr is closed, a log line that cannot be written is
dropped, and the server goes on answering. Nothing reports this, so missing logs do not mean that
the server has stopped. A closed stdout is different: on the local (stdio) server it is the protocol
channel, so the next answer that cannot be written is logged as an `Uncaught exception` and the
server exits with code 1.

### Input Validation Errors

The server refuses an input it cannot read exactly, before any request to a weather or geocoding
service. It never answers a different question in its place. Each message is plain text with
`isError: true`.

**Unknown `source`.** `get_forecast`, `get_current_conditions`, `get_weather_summary`,
`get_river_conditions` and `get_wildfire_info` accept a fixed list of values. A typo, a wrong case,
an empty string or `null` is refused:

```
Invalid source "nooa". Valid sources for get_forecast: auto, noaa, openmeteo.
```

Send one of the listed values, or leave `source` out for `auto`.

**Date not `YYYY-MM-DD`.** `get_historical_weather` takes a calendar date only. A datetime and
any other form are refused:

```
Invalid start_date: "2024-07-04T00:00:00Z" is not a valid date format; use YYYY-MM-DD (for example 2024-07-04).
```

Send `YYYY-MM-DD`. Drop the time part of a datetime. The same message names `end_date` when that
is the field at fault.

**Date that is not on the calendar.** A date in `YYYY-MM-DD` form that names no real day, such as
`2024-02-30` or `2024-13-01`, is refused:

```
Invalid start_date: "2024-02-30" is not a valid YYYY-MM-DD calendar date.
```

Check the day and the month. The same message names `end_date` when that is the field at fault.

**Start before 1940.** The archive starts on 1940-01-01. An earlier `start_date`, in any year, is
refused before any request is sent:

```
Invalid start_date: "1939-12-31" is before 1940-01-01, the earliest date get_historical_weather covers.
```

Start on 1940-01-01 or later.

**Range longer than 366 days.** One call returns at most 366 days, both dates included. A longer
range is refused before any request is sent:

```
Invalid date range: 2023-01-01 to 2024-01-02 is 367 days; get_historical_weather returns at most 366 days per call. Split the range into calls of a year or less.
```

Send one call per year, or per shorter period.

**Start date that has not begun at the location.** A date is a day at the location. In a US evening
the UTC date is already tomorrow, so tomorrow's date passes the checks above. It is then refused, at
every place where the date has not begun, inside and outside the US:

```
Start date (2026-12-24) cannot be in the future. The current date at this location is 2026-12-23 (America/Denver).
```

An `end_date` that has begun neither at the location nor in UTC is refused in the same way:

```
End date (2026-12-25) cannot be in the future. The current date at this location is 2026-12-23 (Pacific/Honolulu).
```

On a Node with older time zone data the text can name an offset, such as `(-07:00)` for Vancouver, in place of a zone.

Ask for a date that has begun there. In a US evening tomorrow's date is still accepted as `end_date`, and
the rows end now.

These two refusals need the location, so they come after the lookup, and before any weather request. In
rare cases the one for `start_date` comes after the archive has answered: when the archive's own clock
for the place differs from the server's and the date has not begun by it. That can happen only when the whole range has today's
UTC offset and does not end after the UTC date. The text is the same. It names the offset, for
example `(UTC-05:00)`, when no zone name fits.
Every other date refusal above, and the order refusal, is made before the location is looked up. So is the
refusal of a date after tomorrow in UTC, which has begun nowhere:

```
Start date (2026-12-26) cannot be in the future. Current date is 2026-12-24 (UTC).
```

A `city_name` request with such a date therefore costs no geocoder lookup. Tomorrow's date in UTC costs one, because
it can have begun at the place.

**An archive answer that is not the one asked for.** When a range has another UTC offset than today, or its
hours end on a day that UTC has not reached, the server asks the archive for the hours in UTC, or for the days in the offsets that they had. It then
checks that the answer has those offsets, and for days exactly those dates. If not, there is no partial answer:

```
Unable to retrieve historical data: The answer of the weather archive does not match the days asked for, so none of it is shown.
```

Try again later, or ask for a shorter range. A date that a place skipped, such as December 30, 2011 in Samoa,
gives `No historical weather data available for the specified date range`, with no request.

**Partial or non-numeric coordinates.** `latitude` and `longitude` must both be JSON numbers. One
without the other, or a quoted number, is refused. The server does not fall back to `location_name`,
`city_name` or `WEATHER_DEFAULT_LOCATION`:

```
Invalid coordinates: latitude and longitude must both be numbers (received latitude: string, longitude: string).
```

Send both as numbers (`47.6062`, not `"47.6062"`), or send neither and use a name. `save_location`
follows the same rule, also beside a `location_query`.

**A place name that is not text.** A `location_name` or `city_name` that is an object, a list, a number
or `true`/`false` is refused, and no other place answers in its stead:

```
Error: city_name must be a string (received: object).
```

Send the name as text (`"Paris, France"`). `null` and an empty string count as not given.

**A place under a parameter that the tool does not have.** A call that names its place only with a word such
as `city`, `location`, `lat` or `alias` is refused, and no other place answers in its stead:

```
Error: get_alerts has no parameter "city". Send the place as city_name (a place name), location_name (a saved alias), or latitude and longitude.
```

`save_location` takes a place name as `location_query`:

```
Error: save_location has no parameter "city_name". Send the place as location_query, or as latitude, longitude and name. Nothing was saved.
```

Send the place again under one of the parameters in the message.

### Location Lookup Errors

A place name has to be looked up before any weather service is called. This applies to
`search_location`, to `city_name` on every location tool, to `save_location` with a `location_query`,
and to a `WEATHER_DEFAULT_LOCATION` that is not a saved alias or a `"lat,lon"` pair. A failed lookup
in `save_location` saves nothing. The server tries up to three lookup services in turn:
Census.gov (skipped for a place that is clearly outside the US), Nominatim (OpenStreetMap), then
Open-Meteo. The first one that finds a match wins. When none does, you get one of two errors, and
they ask you to do different things.

**No match — check the input.** At least one service answered and found nothing:

```
Error: No locations found matching "Zzxqwplkjhg Nowhereville".

Tried 3 provider(s): Census.gov found no match; Nominatim found no match; Open-Meteo found no match

Suggestions:
- Add more detail (e.g., "Paris, France" instead of "Paris")
- Check spelling
- Use a nearby major city
- Try providing coordinates directly (latitude, longitude)
```

**Lookup unavailable — retry, or pass coordinates.** Every service tried failed to answer. It timed
out, refused the request for rate limiting, returned a server error, could not be reached, or sent
back something that could not be read. Nothing looked at your place name, so this error has no
spelling advice:

```
Error: Location lookup is unavailable right now, so the location could not be resolved.

Tried 3 provider(s): Census.gov timed out; Nominatim rate-limited the request; Open-Meteo rate-limited the request

Suggestions:
- Retry in a minute or two
- Pass latitude and longitude directly; that skips location lookup
```

Passing `latitude` and `longitude` skips the lookup completely. It works while every lookup
service is down.

**Each service is named for its own outcome.** The `Tried` line gives one of `found no match`,
`timed out`, `rate-limited the request` or `is unavailable` for each service, in the order they
were tried. A failure is always named for the service that failed.

Census.gov and Nominatim are spaced by this server's own rate limit. Near the end of a tool call, a
service whose rate-limit queue is longer than the time left is not waited for: it is named
`is unavailable` at once and the next service is tried.

**A "no match" can list a failed service.** If one service fails and another answers with no match,
the result is still "no match":

```
Tried 3 provider(s): Census.gov found no match; Nominatim is unavailable; Open-Meteo found no match
```

Open-Meteo and Nominatim both cover the whole world, so a service that answered "no match" has
looked at your input. Calling that an outage would make every typo look like downtime whenever one
service had a problem. The failed service stays listed, so you can see the answer rests on fewer
services than usual. A service that rejects the input as invalid (for example, Census.gov refuses
an address longer than 100 characters) counts as having answered.

**A default location during an outage.** If `WEATHER_DEFAULT_LOCATION` holds a place name and every
lookup service fails, the error says the lookup failed, not that the name is wrong. On the local
(stdio) server it reads:

```
Error: Could not resolve WEATHER_DEFAULT_LOCATION="Springfield, IL". It is not a saved location alias or a "lat,lon" pair, so it has to be geocoded, and geocoding failed:

Location lookup is unavailable right now, so the location could not be resolved.

Tried 3 provider(s): Census.gov is unavailable; Nominatim is unavailable; Open-Meteo is unavailable

Suggestions:
- Retry in a minute or two
- Pass latitude and longitude directly; that skips location lookup
```

When a service did answer, the default-location error keeps its usual wording. That wording says
the value is not a saved alias, a `"lat,lon"` pair, or a geocodable place name.

**Over the HTTP entry (`weather-mcp-http`) the default-location errors name
`WEATHER_DEFAULT_LOCATION` but not its value.** The value is the operator's own text and can be a
street address. During an outage the error says that geocoding failed and gives the same outage
text. For a place name that no service matched, or a `"lat,lon"` pair out of range, it says that
the server's operator must correct the setting. A default set to a saved alias whose entry is broken
is refused with the alias named, as on the local server.

**Neither error is cached, and neither is retried.** A successful lookup is cached. A failure is
not, so the next call tries the services again. The server does not retry a failed service within
one call, because trying the next service already covers that.

**The line that names other towns of the same name is optional.** For a bare name the server also asks
Open-Meteo's geocoder for them, after the place itself is known. If that request fails, the answer
comes without the line and without a note, and it is never an error result. The request takes 1.5
seconds at most and is not retried. It is not sent when less than 26.5 seconds of the tool call's
time are left, so that the weather sources keep theirs. A failure is not cached, so the next call
asks again. After three failures in a row the server sends no such request for 60 seconds. Looking up
the place itself is not affected by any of this.

## Service Status Tool

### Usage

Call the `check_service_status` tool with no parameters:

```javascript
// Example query to AI assistant
"Check if the weather services are working"
"What is the status of the weather APIs?"
"Are the weather services online?"
```

### Output Format

```markdown
# Weather API Service Status

**Check Time:** [timestamp]

## NOAA Weather API (Forecasts & Current Conditions)

- **Status:** ✅ Answered normally | ⚠️ Rate limited (HTTP 429) | ❌ Error status (HTTP nnn) | ❌ Empty answer (HTTP 200) | ❌ No response
- **Message:** [status message]
- **Status Page:** https://weather-gov.github.io/api/planned-outages
- **Coverage:** United States locations only

[Recommended Actions — this machine's network first when there was no response; the upstream's status page and contacts when it answered with an error or with an empty body; none when it answered normally]

## Open-Meteo API (Historical Weather Data)

- **Status:** ✅ Answered normally | ⚠️ Rate limited (HTTP 429) | ❌ Error status (HTTP nnn) | ❌ Empty answer (HTTP 200) | ❌ No response
- **Message:** [status message]
- **Status Page:** https://open-meteo.com/en/docs/model-updates
- **Coverage:** Global (worldwide locations)

[Recommended Actions — this machine's network first when there was no response; the upstream's status page and contacts when it answered with an error or with an empty body; none when it answered normally]

## Overall Status: ✅ NOAA and Open-Meteo Reachable | ⚠️ One Service Answered Normally | ❌ Neither Service Answered | ❌ Neither Service Answered Normally

[Summary and recommendations]
[When neither service returned an HTTP response, the summary points at this machine's connection, DNS, proxy and VPN before the APIs.]

**Not checked by this tool:** [every upstream it does not probe, by provider]
```

### When to Use

- **Before batch requests** - Verify NOAA and Open-Meteo answer before making multiple weather data requests
- **After errors** - Diagnose whether errors are due to service outages or other issues. The tool probes only NOAA and Open-Meteo; every other upstream (JMA, MeteoAlarm, FIRMS, NWPS and the rest) is listed as not checked, so for those the failing tool's own error message is the diagnostic
- **Monitoring** - Periodic health checks for uptime monitoring
- **Debugging** - Verify API connectivity during development and testing

### Health Check Implementation

The status checker performs two lightweight API requests, concurrently. They measure **reachability** — whether the service answered — not whether a given weather request will succeed:

Each probe reads the HTTP status and the response body itself (the request accepts every status), so a rate limit, an error answer, an empty answer and no answer at all render differently; when both probes get no answer the verdict names the local network first.

**NOAA API:**
- Tests: `/points/39.8283,-98.5795` (geographic center of US mainland)
- Timeout: 10 seconds
- Interprets: 200 with a body = answered normally (200 with an empty body = an empty answer); 429 = answered, rate limiting this caller; any other status = answered with an error (the status is shown); no HTTP response = no response — the connection, DNS, proxy or timeout, undifferentiated

**Open-Meteo API:**
- Tests: Historical data request for London, 30 days ago
- Timeout: 10 seconds
- Interprets: 200 with a body = answered normally (200 with an empty body = an empty answer); 429 = answered, rate limiting this caller; any other status = answered with an error (the status is shown); no HTTP response = no response — the connection, DNS, proxy or timeout, undifferentiated

## Implementation Details

### Error Handler Architecture

Both `NOAAService` and `OpenMeteoService` classes implement enhanced error handlers:

```typescript
private async handleError(error: AxiosError): Promise<never> {
  // Categorize error by status code and error type
  // Provide contextual help and status page links
  // Include recommended actions based on error category
}
```

### Status Check Methods

Both service classes expose public status check methods:

```typescript
async checkServiceStatus(): Promise<{
  operational: boolean;
  outcome: 'ok' | 'rate_limited' | 'http_error' | 'empty_body' | 'no_response';
  httpStatus?: number;
  message: string;
  statusPage: string;
  timestamp: string;
}>
```

The type is `ServiceProbeResult` from `src/utils/serviceStatusProbe.ts`. `operational` is `outcome === 'ok'`; `httpStatus` is present for every outcome except `no_response`. `empty_body` is a 200 with no body, so `httpStatus` is 200 on it. The probe never rejects.

### MCP Tool Integration

The `check_service_status` tool in `src/server/weatherServer.ts`:
- Calls both service status checkers in parallel
- Formats results with markdown for AI client display
- Provides overall system status summary
- Includes recommended actions that depend on the outcome: none for a normal answer, this machine's network first for no response, the upstream's status page and contacts for an error or empty answer

## Official Status Resources

### NOAA Weather API

- **Planned Outages:** https://weather-gov.github.io/api/planned-outages
- **Service Notices:** https://www.weather.gov/notification (with email subscription)
- **Report Issues:** nco.ops@noaa.gov or (301) 683-1518
- **API Documentation:** https://weather-gov.github.io/api/

### Open-Meteo API

- **Production Status:** https://open-meteo.com/en/docs/model-updates
- **GitHub Issues:** https://github.com/open-meteo/open-meteo/issues
- **Documentation:** https://open-meteo.com/en/docs
- **Pricing & Limits:** https://open-meteo.com/en/pricing

## Testing

Run the test suite:

```bash
# Unit and integration tests, offline (includes status checking and error handling)
npm test

# The check_service_status tool alone
npx vitest run tests/unit/status-handler.test.ts
```

## Benefits

1. **Faster Issue Resolution** - Users get immediate context about errors with links to status pages
2. **Reduced Support Load** - Self-service error messages reduce need for manual support
3. **Proactive Monitoring** - AI clients can check status before making requests
4. **Better UX** - Clear, actionable messages instead of cryptic error codes
5. **Operational Awareness** - Real-time visibility into API health during outages

## Future Enhancements

Potential improvements:
- Cache status check results for 1-2 minutes to reduce API calls
- Retry a whole tool response (each upstream call already retries a 429, 5xx or connection failure with exponential backoff; an Open-Meteo daily or hourly limit is not retried)
- Integration with external status monitoring services
- Historical uptime tracking and statistics
- Webhook notifications for status changes
